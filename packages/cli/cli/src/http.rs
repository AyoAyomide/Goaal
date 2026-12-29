//! Small requests to the server on this computer: plain HTTP, and never anywhere else.
use std::convert::Infallible;
use std::future::poll_fn;
use std::pin::Pin;
use std::task::{Context, Poll};

use hyper::body::{Body, Bytes, Frame, Incoming, SizeHint};
use hyper::client::conn::http1;
use hyper::header::{HOST, HeaderName};
use hyper::{Method, Request, Response};
use hyper_util::rt::TokioIo;
use tokio::net::TcpStream;

use crate::Error;

/// What is sent: all of it at once.
struct Whole(Option<Bytes>);

impl Body for Whole {
    type Data = Bytes;
    type Error = Infallible;

    fn poll_frame(mut self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, Infallible>>> {
        Poll::Ready(self.0.take().map(|bytes| Ok(Frame::data(bytes))))
    }

    fn is_end_stream(&self) -> bool {
        self.0.is_none()
    }

    fn size_hint(&self) -> SizeHint {
        SizeHint::with_exact(self.0.as_ref().map_or(0, Bytes::len) as u64)
    }
}

/// A redirect is an answer like any other: it is not followed.
pub async fn ask(port: u16, method: Method, path: &str, headers: &[(HeaderName, &str)], body: impl Into<Bytes>) -> Result<Response<Incoming>, Error> {
    let stream = TcpStream::connect(("127.0.0.1", port)).await?;
    let (mut sender, connection) = http1::handshake(TokioIo::new(stream)).await?;
    // It ends when the answer was read, or is dropped.
    tokio::spawn(connection);
    let mut request = Request::builder().method(method).uri(path).header(HOST, format!("127.0.0.1:{port}"));
    for (name, value) in headers {
        request = request.header(name, *value);
    }
    let body: Bytes = body.into();
    Ok(sender.send_request(request.body(Whole((!body.is_empty()).then_some(body)))?).await?)
}

/// The next part of an answer, or `None` at its end.
pub async fn next(answer: &mut Response<Incoming>) -> Result<Option<Bytes>, Error> {
    while let Some(frame) = poll_fn(|context| Pin::new(answer.body_mut()).poll_frame(context)).await {
        if let Ok(bytes) = frame.map_err(|_| "The connection was closed.")?.into_data() {
            return Ok(Some(bytes));
        }
    }
    Ok(None)
}

pub async fn text(mut answer: Response<Incoming>) -> Result<String, Error> {
    let mut bytes = Vec::new();
    while let Some(chunk) = next(&mut answer).await? {
        bytes.extend_from_slice(&chunk);
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}
