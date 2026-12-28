//! Requests and answers, read the way Node's server reads them, because that is what the web app and
//! older versions of Goaal were written for.
use std::convert::Infallible;
use std::pin::Pin;
use std::task::{Context, Poll};
use std::time::Duration;
use std::{fmt, future};

use goaal_base::Json;
use hyper::body::{Body as _, Bytes, Frame, Incoming, SizeHint};
use hyper::header::{self, HeaderMap, HeaderName, HeaderValue};
use hyper::{Request, Response, StatusCode};

use crate::events::Listener;

/// A client that sends its body more slowly than this is cut off, as in Node.
const LONGEST_BODY: Duration = Duration::from_secs(300);

pub type Reply = Response<Body>;

/// What an answer holds: text that is ready, or events as they happen.
pub enum Body {
    Whole(Option<Bytes>),
    Events(Listener),
}

impl hyper::body::Body for Body {
    type Data = Bytes;
    type Error = Infallible;

    fn poll_frame(self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, Infallible>>> {
        match self.get_mut() {
            Self::Whole(bytes) => Poll::Ready(bytes.take().map(|bytes| Ok(Frame::data(bytes)))),
            Self::Events(listener) => listener.poll_next(context).map(|bytes| bytes.map(|bytes| Ok(Frame::data(bytes)))),
        }
    }

    fn is_end_stream(&self) -> bool {
        matches!(self, Self::Whole(None))
    }

    fn size_hint(&self) -> SizeHint {
        match self {
            Self::Whole(bytes) => SizeHint::with_exact(bytes.as_ref().map_or(0, Bytes::len) as u64),
            Self::Events(_) => SizeHint::default(),
        }
    }
}

/// An answer with these headers.
pub fn reply(status: StatusCode, headers: &[(HeaderName, &'static str)], body: impl Into<Bytes>) -> Reply {
    let body: Bytes = body.into();
    let mut reply = Response::new(Body::Whole((!body.is_empty()).then_some(body)));
    *reply.status_mut() = status;
    for (name, value) in headers {
        reply.headers_mut().insert(name, HeaderValue::from_static(value));
    }
    reply
}

pub fn empty(status: StatusCode) -> Reply {
    reply(status, &[], Bytes::new())
}

/// `value` as JSON. An answer of the server itself: the routes add one more header.
pub fn json(status: StatusCode, value: &Json) -> Reply {
    reply(status, &[(header::CONTENT_TYPE, "application/json"), (header::CACHE_CONTROL, "no-store")], value.to_string())
}

/// The value of a header. Of some, Node keeps only the first when a client sends several. It joins the others.
pub fn header(headers: &HeaderMap, name: &HeaderName) -> Option<String> {
    const FIRST: [HeaderName; 4] = [header::HOST, header::AUTHORIZATION, header::CONTENT_TYPE, header::USER_AGENT];
    // Each byte is one character, so that odd bytes can never be taken for something else.
    let text = |value: &HeaderValue| value.as_bytes().iter().copied().map(char::from).collect::<String>();
    let mut values = headers.get_all(name).iter().map(text);
    let first = values.next()?;
    if FIRST.contains(name) { Some(first) } else { Some(values.fold(first, |all, value| all + ", " + &value)) }
}

/// The address exactly as the client sent it.
pub fn target(request: &Request<Incoming>) -> String {
    request.uri().to_string()
}

#[derive(Debug, PartialEq)]
pub enum BodyError {
    TooLarge,
    CutOff,
}

impl fmt::Display for BodyError {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        out.write_str(match self {
            Self::TooLarge => "The request is too large.",
            Self::CutOff => "The request was cut off.",
        })
    }
}

/// Reads the whole body, and stops as soon as it is larger than allowed.
pub async fn read_body(body: &mut Incoming, most: usize) -> Result<Vec<u8>, BodyError> {
    if body.size_hint().lower() > most as u64 {
        return Err(BodyError::TooLarge);
    }
    let read = async {
        let mut bytes = Vec::with_capacity(body.size_hint().lower() as usize);
        while let Some(chunk) = next_chunk(body).await? {
            if bytes.len() + chunk.len() > most {
                return Err(BodyError::TooLarge);
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok(bytes)
    };
    tokio::time::timeout(LONGEST_BODY, read).await.unwrap_or(Err(BodyError::CutOff))
}

/// `None` at the end.
pub async fn next_chunk(body: &mut Incoming) -> Result<Option<Bytes>, BodyError> {
    loop {
        match future::poll_fn(|context| Pin::new(&mut *body).poll_frame(context)).await {
            None => return Ok(None),
            Some(Err(_)) => return Err(BodyError::CutOff),
            Some(Ok(frame)) => {
                if let Ok(chunk) = frame.into_data() {
                    return Ok(Some(chunk));
                }
            }
        }
    }
}

/// Reads and drops what is left of a body, so that the client can read the answer (such as "too large")
/// and go on with the same connection.
pub fn drain(mut body: Incoming) {
    if body.is_end_stream() {
        return;
    }
    tokio::spawn(async move { tokio::time::timeout(LONGEST_BODY, async { while let Ok(Some(_)) = next_chunk(&mut body).await {} }).await });
}

/// The text of a body, as `new TextDecoder().decode()` reads it.
pub fn decode(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    text.strip_prefix('\u{feff}').map(str::to_owned).unwrap_or_else(|| text.into_owned())
}
