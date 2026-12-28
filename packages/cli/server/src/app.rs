//! Checks who may ask, and answers: the web app's files, and the /api routes (routes.rs).
use std::path::{Path, PathBuf};
use std::sync::Arc;

use goaal_base::{Json, object};
use goaal_store::{Error, Result};
use hyper::body::{Bytes, Incoming};
use hyper::header::{self, HeaderMap, HeaderName, HeaderValue};
use hyper::{Method, Request, StatusCode, Version};
use tokio::sync::watch;

use crate::events::Events;
use crate::files;
use crate::http::{BodyError, Reply, drain, empty, header, json, read_body, reply, target};
use crate::pairing::{Pairing, same_secret};
use crate::routes::{self, Caller};
use crate::settings::Settings;
use crate::sharing::{Sharing, open_sharing};
use crate::storage::Storage;

/// The longest body of /api/pair, in characters.
const MAX_PAIR_BODY: usize = 4096;

/// Everything the requests of one server work on.
pub struct App {
    pub(crate) port: u16,
    pub(crate) directory: PathBuf,
    pub(crate) version: &'static str,
    pub(crate) storage: Storage,
    pub(crate) events: Events,
    pub(crate) settings: Settings,
    pub(crate) sharing: Arc<dyn Sharing>,
    pairing: Pairing,
    control: Option<Control>,
    stop: watch::Sender<bool>,
    close: watch::Sender<bool>,
}

/// Lets `goaal status` and `goaal stop` reach the background app.
pub(crate) struct Control {
    pub token: String,
    /// `{"pid", "port", "directory", "startedAt"}`.
    pub state: Json,
}

/// Runs `action` on a thread that may wait for the disk.
pub(crate) async fn blocking<T: Send + 'static>(action: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tokio::task::spawn_blocking(action).await.unwrap_or_else(|error| Err(Error::new(error.to_string())))
}

fn failed(error: &Error) -> Reply {
    eprintln!("Goaal app server failed: {error}");
    json(StatusCode::INTERNAL_SERVER_ERROR, &object! { "error": "Goaal could not answer." })
}

fn refused(status: StatusCode, message: &str) -> Reply {
    json(status, &object! { "error": message })
}

impl App {
    /// It must be made inside the async runtime. `port` is the one it is reached at.
    pub(crate) fn new(directory: &Path, port: u16, version: &'static str, control: Option<Control>) -> Result<Self> {
        Ok(Self {
            port,
            directory: directory.to_owned(),
            version,
            storage: Storage::new(directory.to_owned()),
            events: Events::start(directory)?,
            settings: Settings::new(directory),
            sharing: open_sharing(directory),
            pairing: Pairing::new(directory),
            control,
            stop: watch::Sender::new(false),
            close: watch::Sender::new(false),
        })
    }

    /// Asks the server to stop. Answers that are on their way are finished first.
    pub fn stop(&self) {
        self.stop.send_replace(true);
    }

    pub(crate) fn stopped(&self) -> watch::Receiver<bool> {
        self.stop.subscribe()
    }

    /// No new work from now on. Only `goaal status` still gets an answer, until the program ends.
    pub(crate) fn close(&self) {
        self.close.send_replace(true);
    }

    pub(crate) fn closed(&self) -> watch::Receiver<bool> {
        self.close.subscribe()
    }

    pub(crate) async fn answer(&self, request: Request<Incoming>) -> Reply {
        let target = target(&request);
        let (head, mut body) = request.into_parts();
        // `GET index.html` has no slash: hyper takes that for the name of a computer.
        let is_address = target.starts_with('/') || target == "*" || target.contains("://");
        let reply = if !is_address || (head.version == Version::HTTP_11 && !head.headers.contains_key(header::HOST)) {
            // As HTTP demands. Node does the same.
            let mut reply = empty(StatusCode::BAD_REQUEST);
            reply.headers_mut().insert(header::CONNECTION, HeaderValue::from_static("close"));
            reply
        } else {
            self.route(&head.method, &target, &head.headers, &mut body).await
        };
        drain(body);
        reply
    }

    fn is_own(&self, host: &str) -> bool {
        host.strip_suffix(&format!(":{}", self.port)).is_some_and(|name| matches!(name, "localhost" | "127.0.0.1" | "[::1]"))
    }

    async fn route(&self, method: &Method, target: &str, headers: &HeaderMap, body: &mut Incoming) -> Reply {
        let path = target.split('?').next().unwrap_or_default();
        if let Some(control) = self.control.as_ref().filter(|_| path.starts_with("/api/goaal/")) {
            return self.control(control, method, path, headers);
        }
        if *self.close.borrow() {
            return empty(StatusCode::SERVICE_UNAVAILABLE);
        }
        // Only answer loopback host names, so other sites cannot reach the workspace via DNS rebinding.
        if !header(headers, &header::HOST).is_some_and(|host| self.is_own(&host)) {
            return reply(StatusCode::MISDIRECTED_REQUEST, &[(header::CONTENT_TYPE, "text/plain; charset=utf-8")], "Host not allowed.");
        }
        // Browsers send Origin on cross-site requests (and same-site writes); this computer's own pages pass.
        if let Some(origin) = header(headers, &header::ORIGIN).filter(|origin| !origin.is_empty())
            && !origin.strip_prefix("http://").is_some_and(|host| self.is_own(host))
        {
            return self.other_site(method, target, path, headers, body, &origin).await;
        }
        if path.starts_with("/api/") {
            return self.api(method, target, path, headers, body, Caller { paired: true, trusted: false }).await;
        }
        files::serve(method, target)
    }

    /// The local API, for this computer's own pages and (once paired) the hosted site.
    async fn api(&self, method: &Method, target: &str, path: &str, headers: &HeaderMap, body: &mut Incoming, caller: Caller) -> Reply {
        if path == "/api/events" { self.events.answer(method, headers) } else { routes::handle(self, method, target, headers, body, caller).await }
    }

    /// `goaal status` and `goaal stop`. A web page can't use it: it does not know the token.
    fn control(&self, control: &Control, method: &Method, path: &str, headers: &HeaderMap) -> Reply {
        let is_allowed = header(headers, &header::HOST).is_some_and(|host| host == format!("127.0.0.1:{}", self.port))
            && header(headers, &header::ORIGIN).is_none_or(|origin| origin.is_empty())
            && header(headers, &header::AUTHORIZATION).is_some_and(|given| same_secret(&given, &format!("Bearer {}", control.token)));
        if !is_allowed {
            return empty(StatusCode::FORBIDDEN);
        }
        let headers = [(header::CACHE_CONTROL, "no-store"), (header::CONTENT_TYPE, "application/json")];
        match (path, method) {
            ("/api/goaal/status", &Method::GET) => {
                let mut status = object! { "app": "goaal", "version": self.version };
                if let (Json::Object(status), Json::Object(state)) = (&mut status, control.state.clone()) {
                    status.assign(state);
                }
                reply(StatusCode::OK, &headers, status.to_string())
            }
            ("/api/goaal/stop", &Method::POST) => {
                self.stop();
                reply(StatusCode::OK, &headers, r#"{"stopping":true}"#)
            }
            _ => reply(StatusCode::NOT_FOUND, &headers, Bytes::new()),
        }
    }

    /// Requests from another site. Only the hosted Goaal site may call the API, and only
    /// with a pairing token, apart from /api/info (is Goaal running?) and /api/pair.
    async fn other_site(&self, method: &Method, target: &str, path: &str, headers: &HeaderMap, body: &mut Incoming, origin: &str) -> Reply {
        let settings = self.settings.clone();
        let hosted = match blocking(move || settings.hosted_origin()).await {
            Ok(hosted) => hosted,
            Err(error) => return failed(&error),
        };
        if origin != hosted || !path.starts_with("/api/") {
            return refused(StatusCode::FORBIDDEN, "This site may not use Goaal on this computer.");
        }
        let mut reply = if method == Method::OPTIONS {
            preflight(headers)
        } else {
            self.hosted_site(method, target, path, headers, body, origin).await.unwrap_or_else(|error| failed(&error))
        };
        if let Ok(origin) = HeaderValue::from_str(origin) {
            reply.headers_mut().insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
        }
        reply.headers_mut().insert(header::VARY, HeaderValue::from_static("Origin"));
        reply
    }

    async fn hosted_site(&self, method: &Method, target: &str, path: &str, headers: &HeaderMap, body: &mut Incoming, origin: &str) -> Result<Reply> {
        if path == "/api/pair" {
            if method != Method::POST {
                return Ok(refused(StatusCode::METHOD_NOT_ALLOWED, "Use POST."));
            }
            return self.pair(body, origin).await;
        }
        let token = header(headers, &header::AUTHORIZATION)
            .and_then(|value| value.strip_prefix("Bearer ").filter(|token| !token.contains(char::is_whitespace)).map(str::to_owned));
        let pairing = self.pairing.clone();
        let paired = blocking(move || pairing.verify(token.as_deref())).await?;
        if !paired && path != "/api/info" {
            return Ok(refused(StatusCode::UNAUTHORIZED, "not-paired"));
        }
        Ok(self.api(method, target, path, headers, body, Caller { paired, trusted: paired && path != "/api/info" }).await)
    }

    async fn pair(&self, body: &mut Incoming, origin: &str) -> Result<Reply> {
        // A character takes at most three bytes for each unit that JavaScript counts.
        let too_large = || refused(StatusCode::PAYLOAD_TOO_LARGE, "Request too large.");
        let bytes = match read_body(body, MAX_PAIR_BODY * 3).await {
            Err(BodyError::TooLarge) => return Ok(too_large()),
            bytes => bytes.map_err(|error| Error::new(error.to_string()))?,
        };
        let text = String::from_utf8_lossy(&bytes);
        if text.encode_utf16().count() > MAX_PAIR_BODY {
            return Ok(too_large());
        }
        let body: Json = match if text.is_empty() { Ok(Json::Null) } else { text.parse() } {
            Ok(body) => body,
            Err(_) => return Ok(refused(StatusCode::BAD_REQUEST, "Invalid JSON.")),
        };
        let code = body["code"].as_text().map(ToString::to_string);
        let (pairing, origin) = (self.pairing.clone(), origin.to_owned());
        let token = blocking(move || code.map_or(Ok(None), |code| pairing.redeem(&code, &origin))).await?;
        Ok(match token {
            Some(token) => json(StatusCode::OK, &object! { "token": token }),
            None => refused(StatusCode::FORBIDDEN, "That pairing code is wrong or has expired. Run goaal pair for a new one."),
        })
    }
}

/// What a browser asks before it sends a request to another site.
fn preflight(headers: &HeaderMap) -> Reply {
    let mut answer = vec![
        (header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, POST, PUT"),
        (header::ACCESS_CONTROL_ALLOW_HEADERS, "Authorization, Content-Type"),
        (header::ACCESS_CONTROL_MAX_AGE, "600"),
    ];
    // Chrome asks before a public site may reach this computer (Private Network Access).
    if header(headers, &HeaderName::from_static("access-control-request-private-network")).is_some_and(|asked| asked == "true") {
        answer.push((HeaderName::from_static("access-control-allow-private-network"), "true"));
    }
    reply(StatusCode::NO_CONTENT, &answer, Bytes::new())
}
