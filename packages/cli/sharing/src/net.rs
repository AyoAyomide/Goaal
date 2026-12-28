//! Secure connections to a relay: web requests and WebSockets, with one TLS setup. It trusts
//! the certificates that this computer trusts, so it also works behind a company's proxy.
//!
//! No error from here names an address, a header or what was sent.
use std::sync::Arc;
use std::time::Duration;

use goaal_base::{Json, object};
use reqwest::header::{AUTHORIZATION, CONTENT_TYPE, HeaderValue};
use rustls::ClientConfig;
use rustls_platform_verifier::BuilderVerifierExt;
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::client::IntoClientRequest as _;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::{Connector, MaybeTlsStream, WebSocketStream, connect_async_tls_with_config};

pub type Error = Box<dyn std::error::Error + Send + Sync>;
pub type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

/// Relays accept 30 MB requests; keep room for the envelope.
pub(crate) const MAX_RELAY_BYTES: usize = 30 * 1024 * 1024 - 64 * 1024;
/// The most an answer may have. A goal from the relay is never larger than what it accepts.
const MAX_ANSWER_BYTES: usize = 31 * 1024 * 1024;
const REQUEST_TIME: Duration = Duration::from_secs(20);
const STATUS_TIME: Duration = Duration::from_secs(10);
/// A relay only sends short notes over a socket.
const MAX_SOCKET_BYTES: usize = 64 * 1024;

pub struct Net {
    pub http: reqwest::Client,
    tls: Arc<ClientConfig>,
}

/// What a relay said: the status, and `data` of its answer.
pub(crate) struct Answer {
    pub status: u16,
    pub data: Json,
}

pub(crate) fn unreachable() -> goaal_store::Error {
    goaal_store::Error::new("The relay cannot be reached. Check your connection and try again.")
}

/// Marked as secret, so that no log of a library shows it.
fn secret(value: &str) -> goaal_store::Result<HeaderValue> {
    let mut value = HeaderValue::from_str(value).map_err(|_| goaal_store::Error::new("The settings of this shared goal are damaged."))?;
    value.set_sensitive(true);
    Ok(value)
}

impl Net {
    pub fn new() -> Result<Self, Error> {
        let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
        let tls = ClientConfig::builder_with_provider(provider).with_safe_default_protocol_versions()?.with_platform_verifier()?.with_no_client_auth();
        let http = reqwest::Client::builder()
            .tls_backend_preconfigured(tls.clone())
            .redirect(reqwest::redirect::Policy::none())
            // As the TypeScript version, which does not look at HTTP_PROXY.
            .no_proxy()
            .connect_timeout(Duration::from_secs(10))
            .build()?;
        Ok(Self { http, tls: Arc::new(tls) })
    }

    /// Opens a WebSocket at a `wss://` address, or `ws://` for a relay on this computer.
    pub async fn socket(&self, url: &str) -> Result<Socket, Error> {
        self.open_socket(url.into_client_request()?).await
    }

    async fn open_socket(&self, request: tokio_tungstenite::tungstenite::handshake::client::Request) -> Result<Socket, Error> {
        let config = WebSocketConfig::default().max_message_size(Some(MAX_SOCKET_BYTES)).max_frame_size(Some(MAX_SOCKET_BYTES));
        let (socket, _) = connect_async_tls_with_config(request, Some(config), false, Some(Connector::Rustls(self.tls.clone()))).await?;
        Ok(socket)
    }

    /// The socket of one share. The proof goes in the protocol header, not in the address, so it
    /// stays out of request logs.
    pub(crate) async fn room(&self, relay: &str, share_id: &str, member_id: &str, auth: &str) -> Result<Socket, Error> {
        let address = relay.strip_prefix("http").map_or_else(|| relay.to_owned(), |rest| format!("ws{rest}"));
        let mut request = format!("{address}/v2/share/socket/{share_id}").into_client_request()?;
        request.headers_mut().insert("Sec-WebSocket-Protocol", secret(&format!("goaal-v1, goaal-auth.{auth}, goaal-member.{member_id}"))?);
        tokio::time::timeout(REQUEST_TIME, self.open_socket(request)).await?
    }

    /// Every relay call is a POST to /v2/share/<action> that answers `{"code", "data", "success"}`.
    /// Each proves that it has the key; relays that do not check the proof ignore the header.
    pub(crate) async fn call(&self, relay: &str, action: &str, auth: &str, host_token: Option<&str>, body: &Json) -> goaal_store::Result<Answer> {
        let text = body.to_string();
        if text.len() > MAX_RELAY_BYTES {
            return Err(goaal_store::Error::new("This goal is too large to share (30 MB at most, including images)."));
        }
        let mut request = self
            .http
            .post(format!("{relay}/v2/share/{action}"))
            .timeout(REQUEST_TIME)
            .header(CONTENT_TYPE, "application/json")
            .header(AUTHORIZATION, secret(&format!("Goaal {auth}"))?)
            .body(text);
        if let Some(token) = host_token.filter(|token| !token.is_empty()) {
            request = request.header("x-host-token", secret(token)?);
        }
        let response = request.send().await.map_err(|_| unreachable())?;
        let status = response.status().as_u16();
        let data = read(response).await?["data"].clone();
        Ok(Answer {
            status,
            data: if data.is_truthy() {
                data
            } else {
                object! {}
            },
        })
    }

    /// Whether a relay can push changes over WebSockets.
    pub(crate) async fn supports_sockets(&self, relay: &str) -> bool {
        let Ok(response) = self.http.get(format!("{relay}/v2/status")).timeout(STATUS_TIME).send().await else { return false };
        response.status().is_success() && read(response).await.is_ok_and(|body| body["data"]["sockets"] == Json::Bool(true))
    }
}

/// The JSON of an answer, or null when it is something else.
async fn read(mut response: reqwest::Response) -> goaal_store::Result<Json> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| unreachable())? {
        if bytes.len() + chunk.len() > MAX_ANSWER_BYTES {
            return Err(goaal_store::Error::new("The relay sent more than a shared goal can have."));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(crate::crypto::decode_utf8(&bytes).parse().unwrap_or_default())
}
