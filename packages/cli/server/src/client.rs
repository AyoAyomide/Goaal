//! Small requests to the background app on this computer: plain HTTP, and never anywhere else.
use goaal_store::{Error, Result};
use hyper::body::{Body as _, Bytes, Incoming};
use hyper::client::conn::http1;
use hyper::header::{HOST, HeaderName};
use hyper::{Method, Request, Response};
use hyper_util::rt::TokioIo;
use tokio::net::TcpStream;

use crate::http::{Body, next_chunk};

/// A redirect is an answer like any other: it is not followed.
pub async fn ask(port: u16, method: Method, path: &str, headers: &[(HeaderName, &str)]) -> Result<Response<Incoming>> {
    let failed = |error: hyper::Error| Error::new(error.to_string());
    let stream = TcpStream::connect(("127.0.0.1", port)).await?;
    let (mut sender, connection) = http1::handshake(TokioIo::new(stream)).await.map_err(failed)?;
    // It ends when the answer was read, or is dropped.
    tokio::spawn(connection);
    let mut request = Request::builder().method(method).uri(path).header(HOST, format!("127.0.0.1:{port}"));
    for (name, value) in headers {
        request = request.header(name, *value);
    }
    let request = request.body(Body::Whole(None)).map_err(|error| Error::new(error.to_string()))?;
    sender.send_request(request).await.map_err(failed)
}

/// The next part of an answer, or `None` at its end.
pub async fn next(answer: &mut Response<Incoming>) -> Result<Option<Bytes>> {
    next_chunk(answer.body_mut()).await.map_err(|_| Error::new("The connection was closed."))
}

pub async fn text(mut answer: Response<Incoming>) -> Result<String> {
    let mut bytes = Vec::with_capacity(answer.body().size_hint().lower().min(4096) as usize);
    while let Some(chunk) = next(&mut answer).await? {
        bytes.extend_from_slice(&chunk);
        if bytes.len() > 64 * 1024 {
            return Err(Error::new("The answer is too long."));
        }
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}
