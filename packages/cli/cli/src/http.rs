//! Small requests to Goaal's server: plain HTTP on this computer, and HTTPS online.
use std::convert::Infallible;
use std::future::poll_fn;
use std::net::IpAddr;
use std::pin::Pin;
use std::sync::{Arc, LazyLock};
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
const LONGEST_LOCAL: Duration = Duration::from_secs(30);

/// Maximum response body size for small endpoints (auth, info, status).
pub const SMALL_MAX_BYTES: usize = 2 * 1024 * 1024;
/// Maximum response body size for general API calls (including workspace exports).
pub const DEFAULT_MAX_BYTES: usize = 64 * 1024 * 1024;

/// Tells the server which agent asks.
pub const CLIENT: HeaderName = HeaderName::from_static("goaal-client");

/// Tells two agents of the same app apart: each has its own `goaal mcp`.
pub const SESSION: HeaderName = HeaderName::from_static("goaal-session");

/// Another one each time that this program runs.
pub static SESSION_ID: LazyLock<String> = LazyLock::new(goaal_base::random_uuid);

type Headers<'a> = &'a [(HeaderName, &'a str)];

/// Asks the server on this computer.
pub async fn ask(port: u16, method: Method, path: &str, headers: Headers<'_>, body: impl Into<Bytes>) -> Result<Response<Incoming>, Error> {
    let too_slow = |_| "It did not answer in time.";
    let stream = timeout(LONGEST_CONNECT, TcpStream::connect(("127.0.0.1", port))).await.map_err(too_slow)??;
    timeout(LONGEST_LOCAL, exchange(TokioIo::new(stream), &format!("127.0.0.1:{port}"), method, path, headers, body.into())).await.map_err(too_slow)?
}

/// True when `address` points to a loopback or unspecified host on this computer.
pub fn is_loopback(address: &Uri) -> bool {
    let Some(host) = address.host() else { return false };
    let clean = host.trim_matches(['[', ']']).trim_end_matches('.');
    if clean.eq_ignore_ascii_case("localhost") || clean.to_ascii_lowercase().ends_with(".localhost") {
        return true;
    }
    match clean.parse::<IpAddr>() {
        Ok(IpAddr::V4(ip)) => ip.is_loopback() || ip.is_unspecified(),
        Ok(IpAddr::V6(ip)) => ip.is_loopback() || ip.is_unspecified() || ip.to_ipv4_mapped().is_some_and(|v4| v4.is_loopback() || v4.is_unspecified()),
        Err(_) => false,
    }
}

/// HTTPS, or HTTP to this computer: nobody in between can read or change what is sent.
pub fn is_safe(address: &Uri) -> bool {
    let is_here = matches!(address.host(), Some("localhost" | "127.0.0.1" | "[::1]"));
    address.scheme_str() == Some("https") || (is_here && address.scheme_str() == Some("http"))
}

/// True when `address` is a remote HTTPS server (not a loopback host on this computer).
pub fn is_remote_https(address: &Uri) -> bool {
    address.scheme_str() == Some("https") && !is_loopback(address)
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

pub async fn text(mut answer: Response<Incoming>, max_bytes: usize) -> Result<String, Error> {
    if answer.body().size_hint().lower() > max_bytes as u64 {
        return Err(format!("The server response exceeded the {max_bytes}-byte limit.").into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = next(&mut answer).await? {
        if bytes.len().saturating_add(chunk.len()) > max_bytes {
            return Err(format!("The server response exceeded the {max_bytes}-byte limit.").into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

#[cfg(test)]
mod tests {
    use std::io::{Read as _, Write as _};
    use std::net::TcpListener;
    use std::thread;

    use super::*;

    #[test]
    fn distinguishes_remote_https_from_loopback() {
        for remote in ["https://api.goaal.app", "https://auth.goaal.app:8443/v1", "https://127.0.0.1.example.com"] {
            let uri: Uri = remote.parse().unwrap();
            assert!(is_remote_https(&uri), "{remote}");
        }
        for local_or_http in [
            "http://api.goaal.app",
            "http://127.0.0.1:4317",
            "http://localhost:8080",
            "http://[::1]:4317",
            "https://localhost",
            "https://LOCALHOST:8443",
            "https://sub.localhost",
            "https://127.0.0.1",
            "https://127.0.0.2:8443",
            "https://[::1]:8443",
            "https://[::ffff:127.0.0.1]:8443",
            "https://0.0.0.0:8443",
        ] {
            let uri: Uri = local_or_http.parse().unwrap();
            assert!(!is_remote_https(&uri), "{local_or_http}");
        }
    }

    #[test]
    fn rejects_response_exceeding_max_bytes() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            for stream in listener.incoming().take(2).flatten() {
                let mut stream = stream;
                let mut request = [0u8; 1024];
                let _ = stream.read(&mut request);
                let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 10\r\nConnection: close\r\n\r\n0123456789");
                let _ = stream.flush();
            }
        });
        let rt = crate::runtime().unwrap();
        let ok = rt.block_on(async { text(ask(port, Method::GET, "/", &[], "").await?, 10).await }).unwrap();
        assert_eq!(ok, "0123456789");
        let err = rt.block_on(async { text(ask(port, Method::GET, "/", &[], "").await?, 9).await }).unwrap_err().to_string();
        assert!(err.contains("exceeded"), "{err}");
        server.join().unwrap();
    }
}
