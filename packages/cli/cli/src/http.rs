//! Small requests to Goaal's server: plain HTTP on this computer, and HTTPS online.
use std::convert::Infallible;
use std::future::poll_fn;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;

use hyper::body::{Body, Bytes, Frame, Incoming, SizeHint};
use hyper::client::conn::http1;
use hyper::header::{HOST, HeaderName};
use hyper::rt::{Read, Write};
use hyper::{Method, Request, Response, Uri};
use hyper_util::rt::TokioIo;
use tokio::net::TcpStream;
use tokio::time::timeout;
use tokio_rustls::TlsConnector;
use tokio_rustls::rustls::crypto::ring;
use tokio_rustls::rustls::pki_types::ServerName;
use tokio_rustls::rustls::{ClientConfig, RootCertStore};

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

const LONGEST_CONNECT: Duration = Duration::from_secs(15);

/// Tells the server which agent asks.
pub const CLIENT: HeaderName = HeaderName::from_static("goaal-client");

type Headers<'a> = &'a [(HeaderName, &'a str)];

/// Asks the server on this computer.
pub async fn ask(port: u16, method: Method, path: &str, headers: Headers<'_>, body: impl Into<Bytes>) -> Result<Response<Incoming>, Error> {
    let stream = TcpStream::connect(("127.0.0.1", port)).await?;
    exchange(TokioIo::new(stream), &format!("127.0.0.1:{port}"), method, path, headers, body.into()).await
}

/// HTTPS, or HTTP to this computer: nobody in between can read or change what is sent.
pub fn is_safe(address: &Uri) -> bool {
    let is_here = matches!(address.host(), Some("localhost" | "127.0.0.1" | "[::1]"));
    address.scheme_str() == Some("https") || (is_here && address.scheme_str() == Some("http"))
}

/// Asks a server by its address: https://, or http:// for one on this computer.
pub async fn ask_online(server: &Uri, method: Method, path: &str, headers: Headers<'_>, body: impl Into<Bytes>) -> Result<Response<Incoming>, Error> {
    let authority = server.authority().ok_or("The address has no name.")?;
    let is_secure = server.scheme_str() != Some("http");
    // An IPv6 address has brackets in a URL only.
    let host = authority.host().trim_matches(['[', ']']).to_owned();
    let port = authority.port_u16().unwrap_or(if is_secure { 443 } else { 80 });
    let too_slow = |_| "It did not answer in time.";
    let stream = timeout(LONGEST_CONNECT, TcpStream::connect((host.as_str(), port))).await.map_err(too_slow)??;
    if !is_secure {
        return exchange(TokioIo::new(stream), authority.as_str(), method, path, headers, body.into()).await;
    }
    let secure = TlsConnector::from(Arc::new(tls()?)).connect(ServerName::try_from(host)?, stream);
    let stream = timeout(LONGEST_CONNECT, secure).await.map_err(too_slow)??;
    exchange(TokioIo::new(stream), authority.as_str(), method, path, headers, body.into()).await
}

/// Trusts what this computer trusts, so that a company's own server works too.
#[expect(deprecated, reason = "the other library is much bigger, and ring is still safe")]
pub fn tls() -> Result<ClientConfig, Error> {
    let mut roots = RootCertStore::empty();
    roots.add_parsable_certificates(rustls_native_certs::load_native_certs().certs);
    Ok(ClientConfig::builder_with_provider(Arc::new(ring::default_provider()))
        .with_safe_default_protocol_versions()?
        .with_root_certificates(roots)
        .with_no_client_auth())
}

/// A redirect is an answer like any other: it is not followed.
async fn exchange<S>(stream: S, host: &str, method: Method, path: &str, headers: Headers<'_>, body: Bytes) -> Result<Response<Incoming>, Error>
where
    S: Read + Write + Unpin + Send + 'static,
{
    let (mut sender, connection) = http1::handshake(stream).await?;
    // It ends when the answer was read, or is dropped.
    tokio::spawn(connection);
    let mut request = Request::builder().method(method).uri(path).header(HOST, host);
    for (name, value) in headers {
        request = request.header(name, *value);
    }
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
