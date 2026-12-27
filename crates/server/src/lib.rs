//! The local web server: the app's own files, from memory. The /api routes come in phase 6 of
//! docs/rust-migration.md. The checks and headers match packages/core/src/local/app-server.ts.
use std::io;
use std::path::Path;

use axum::Router;
use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{HeaderValue, Method, StatusCode, header};
use axum::response::Response;
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use tokio::net::TcpListener;

pub const DEFAULT_PORT: u16 = 4317;

static FILES: &[(&str, &[u8])] = &include!(concat!(env!("OUT_DIR"), "/files.rs"));

/// Only the app's own files may run; workspace text can never become script.
const CONTENT_SECURITY_POLICY: &str = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; \
    img-src 'self' blob: data:; font-src 'self'; connect-src 'self'; worker-src 'self'; \
    object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

/// Listens on this computer only.
pub async fn listen(port: u16) -> io::Result<TcpListener> {
    TcpListener::bind(("127.0.0.1", port)).await
}

/// Serves the app until the program is asked to stop.
pub async fn serve(listener: TcpListener) -> io::Result<()> {
    let port = listener.local_addr()?.port();
    axum::serve(listener, Router::new().fallback(answer).with_state(port)).with_graceful_shutdown(async { drop(tokio::signal::ctrl_c().await) }).await
}

/// Tells when something in the data folder changes, for the app's live updates.
pub fn watch(folder: &Path, mut changed: impl FnMut() + Send + 'static) -> notify::Result<RecommendedWatcher> {
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        if event.is_ok() {
            changed();
        }
    })?;
    watcher.watch(folder, RecursiveMode::NonRecursive)?;
    Ok(watcher)
}

async fn answer(State(port): State<u16>, request: Request) -> Response {
    let own = |host: &str| ["localhost", "127.0.0.1", "[::1]"].iter().any(|name| host == format!("{name}:{port}"));
    let header = |name| request.headers().get(name).and_then(|value: &HeaderValue| value.to_str().ok());
    // Only answer loopback host names, so other sites cannot reach the workspace via DNS rebinding.
    if !header(header::HOST).is_some_and(own) {
        return text(StatusCode::MISDIRECTED_REQUEST, "Host not allowed.");
    }
    if request.headers().contains_key(header::ORIGIN) && !header(header::ORIGIN).is_some_and(|origin| own(origin.strip_prefix("http://").unwrap_or(origin))) {
        return json(StatusCode::FORBIDDEN, r#"{"error":"This site may not use Goaal on this computer."}"#);
    }
    let path = request.uri().path();
    if path.starts_with("/api/") {
        return json(StatusCode::NOT_IMPLEMENTED, r#"{"error":"This part of Goaal is not in the Rust version yet."}"#);
    }
    if !matches!(*request.method(), Method::GET | Method::HEAD) {
        let mut response = text(StatusCode::METHOD_NOT_ALLOWED, "");
        response.headers_mut().insert(header::ALLOW, HeaderValue::from_static("GET, HEAD"));
        return response;
    }
    let name = path.trim_start_matches('/');
    match find(name) {
        Some(file) => send(name, file, request.method()),
        // Unknown addresses without a file extension get the app itself.
        None if Path::new(name).extension().is_none() => match find("index.html") {
            Some(file) => send("index.html", file, request.method()),
            None => text(StatusCode::NOT_FOUND, ""),
        },
        None => text(StatusCode::NOT_FOUND, ""),
    }
}

/// The names come from the build, so no address can reach a file on disk.
fn find(name: &str) -> Option<&'static [u8]> {
    FILES.binary_search_by_key(&name, |(name, _)| name).ok().map(|at| FILES[at].1)
}

fn send(name: &str, file: &'static [u8], method: &Method) -> Response {
    let mut response = Response::new(if method == Method::HEAD { Body::empty() } else { Body::from(file) });
    let kind = match name.rsplit_once('.').map(|(_, extension)| extension) {
        Some("html") => "text/html; charset=utf-8",
        Some("js") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json") => "application/json",
        Some("webmanifest") => "application/manifest+json",
        Some("png") => "image/png",
        Some("svg") => "image/svg+xml",
        Some("ico") => "image/x-icon",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        Some("txt") => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    };
    // The service worker and page must revalidate so app updates are found; hashed assets can cache.
    let cache = if name.starts_with("assets/") { "public, max-age=31536000, immutable" } else { "no-cache" };
    for (name, value) in [
        (header::CONTENT_TYPE, kind),
        (header::CACHE_CONTROL, cache),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (header::X_FRAME_OPTIONS, "DENY"),
        (header::REFERRER_POLICY, "no-referrer"),
        (header::CONTENT_SECURITY_POLICY, CONTENT_SECURITY_POLICY),
    ] {
        response.headers_mut().insert(name, HeaderValue::from_static(value));
    }
    response
}

fn text(status: StatusCode, body: &'static str) -> Response {
    plain(status, "text/plain; charset=utf-8", body)
}

fn json(status: StatusCode, body: &'static str) -> Response {
    plain(status, "application/json", body)
}

fn plain(status: StatusCode, kind: &'static str, body: &'static str) -> Response {
    let mut response = Response::new(Body::from(body));
    *response.status_mut() = status;
    response.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static(kind));
    response
}
