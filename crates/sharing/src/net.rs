//! Secure connections to a relay: web requests and WebSockets, with one TLS setup. It trusts
//! the certificates that this computer trusts, so it also works behind a company's proxy.
use std::sync::Arc;
use std::time::Duration;

use rustls::ClientConfig;
use rustls_platform_verifier::BuilderVerifierExt;
use tokio::net::TcpStream;
use tokio_tungstenite::{Connector, MaybeTlsStream, WebSocketStream, connect_async_tls_with_config};

pub type Error = Box<dyn std::error::Error + Send + Sync>;
pub type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

pub struct Net {
    pub http: reqwest::Client,
    tls: Arc<ClientConfig>,
}

impl Net {
    pub fn new() -> Result<Self, Error> {
        let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
        let tls = ClientConfig::builder_with_provider(provider).with_safe_default_protocol_versions()?.with_platform_verifier()?.with_no_client_auth();
        let http = reqwest::Client::builder()
            .tls_backend_preconfigured(tls.clone())
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .build()?;
        Ok(Self { http, tls: Arc::new(tls) })
    }

    /// Opens a WebSocket at a `wss://` address, or `ws://` for a relay on this computer.
    pub async fn socket(&self, url: &str) -> Result<Socket, Error> {
        let (socket, _) = connect_async_tls_with_config(url, None, false, Some(Connector::Rustls(self.tls.clone()))).await?;
        Ok(socket)
    }
}
