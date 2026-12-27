//! Goaal share relay for running on your own machine or network (`goaal relay`), the Rust form of
//! packages/core/src/local/relay.ts. It speaks the same protocol as the hosted relay: every call is
//! a POST to /v2/share/<action> answered with `{"code", "data", "success"}`. It holds one encrypted
//! copy of each shared goal. The key never reaches this server, so it stores only ciphertext plus
//! who is connected. Only the host (who holds the host token) can see members, remove someone, or
//! stop sharing.
//!
//! Shares made with a verifier (Goaal 1.3 and later) also need the room proof on every call, so the
//! share ID alone is not enough. A wrong proof gets the same answer as a missing share.
use std::collections::HashMap;
use std::io::{self, ErrorKind};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;
use std::{fs, io::Write as _};

use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::header::{AUTHORIZATION, CACHE_CONTROL, CONTENT_TYPE, HeaderMap, X_CONTENT_TYPE_OPTIONS};
use axum::http::{Method, StatusCode};
use axum::response::Response;
use base64::Engine as _;
use base64::prelude::BASE64_STANDARD;
use futures_util::StreamExt as _;
use goaal_base::{Json, object, random_bytes, random_uuid, time};
use goaal_store::{make_folder, private_file};
use sha2::{Digest as _, Sha256};
use subtle::ConstantTimeEq as _;
use tokio::net::TcpListener;
use tokio::sync::oneshot;

use crate::code::{is_id, is_key};
use crate::crypto::{from_base64url, to_base64url};

pub const DEFAULT_PORT: u16 = 8787;
const MAX_BYTES: usize = 30 * 1024 * 1024;
const ONLINE_MS: i64 = 30 * 1000;
const MAX_MEMBERS: usize = 100;
/// The most ciphertext a member's encrypted name may have.
const MAX_NAME_CHARS: usize = 480;
/// As in Node's web server.
const REQUEST_TIME: Duration = Duration::from_secs(300);
const REMOVED: &str = "you were removed from this share";
const NOT_HOST: &str = "only the host can do this";
const SHARE_PAGE: &str = "This is a Goaal share link.\n\nTo work on this goal, open Goaal, choose More > Join shared goal, and paste the whole link, \
    including the part after #. Or run: goaal share join \"<link>\"\n";

/// What went wrong, for the one who asked.
struct Refused {
    status: u16,
    errors: String,
    version: Option<Json>,
}

type Answer = Result<Json, Refused>;

fn refuse<T>(status: u16, errors: impl Into<String>) -> Result<T, Refused> {
    Err(Refused { status, errors: errors.into(), version: None })
}

impl From<io::Error> for Refused {
    fn from(error: io::Error) -> Self {
        eprintln!("Goaal relay failed: {error}");
        Self { status: 500, errors: "try again".into(), version: None }
    }
}

struct Relay {
    folder: PathBuf,
    /// One change at a time per share, so versions never skip or repeat.
    turns: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    /// Last-seen times by share and member. Only in memory, so polling does not rewrite the share file.
    presence: Mutex<HashMap<String, HashMap<String, i64>>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().expect("no thread panics with the lock")
}

fn is_payload(payload: &Json) -> bool {
    let is_text = |text: &str| !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'));
    payload["iv"].as_str().is_some_and(|iv| iv.len() == 16 && is_text(iv)) && payload["data"].as_str().is_some_and(is_text)
}

fn is_name(name: &Json) -> bool {
    is_payload(name) && name["data"].as_str().is_some_and(|data| data.len() <= MAX_NAME_CHARS)
}

/// Checks the room proof against the stored verifier, in the same time for every wrong one.
fn proof_matches(share: &Json, headers: &HeaderMap) -> bool {
    if !share["verifier"].is_truthy() {
        return true;
    }
    let proof = headers.get(AUTHORIZATION).and_then(|value| value.to_str().ok()?.strip_prefix("Goaal ")).filter(|proof| is_key(proof));
    let given = Sha256::digest(proof.and_then(from_base64url).unwrap_or_default());
    let expected = share["verifier"].as_str().and_then(from_base64url).unwrap_or_default();
    proof.is_some() && bool::from(given.as_slice().ct_eq(&expected))
}

fn is_host(share: &Json, headers: &HeaderMap) -> bool {
    let token = headers.get("x-host-token").map(|token| token.as_bytes()).filter(|token| !token.is_empty());
    let expected = share["hostTokenHash"].as_str().and_then(|hash| BASE64_STANDARD.decode(hash).ok()).unwrap_or_default();
    token.is_some_and(|token| Sha256::digest(token).as_slice().ct_eq(&expected).into())
}

fn is_removed(share: &Json, member_id: &str) -> bool {
    share["removed"].items().iter().any(|id| *id == member_id)
}

fn is_member(share: &Json, member_id: &str) -> bool {
    share["members"].get(member_id).is_some()
}

fn remove_member(share: &mut Json, member_id: &str) {
    if let Some(members) = share.get_mut("members") {
        members.remove(member_id);
    }
}

impl Relay {
    fn file(&self, share_id: &str) -> PathBuf {
        self.folder.join(format!("{share_id}.json"))
    }

    fn load(&self, share_id: &str) -> io::Result<Option<Json>> {
        let text = match fs::read_to_string(self.file(share_id)) {
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
            text => text?,
        };
        text.parse().map(Some).map_err(|error| io::Error::other(format!("A share file is damaged: {error}")))
    }

    fn store(&self, share_id: &str, share: &Json) -> io::Result<()> {
        make_folder(&self.folder)?;
        let file = self.file(share_id);
        let temporary = self.folder.join(format!("{share_id}.json.{}.tmp", random_uuid()));
        let written = (|| {
            private_file().write(true).create_new(true).open(&temporary)?.write_all(share.to_string().as_bytes())?;
            fs::rename(&temporary, file)
        })();
        if written.is_err() {
            let _ = fs::remove_file(&temporary);
        }
        written
    }

    fn last_seen(&self, share_id: &str, member_id: &str, member: &Json) -> i64 {
        let seen = lock(&self.presence).get(share_id).and_then(|members| members.get(member_id).copied());
        seen.unwrap_or_else(|| member["joinedAt"].as_integer().unwrap_or(0))
    }

    fn forget(&self, share_id: &str, member_id: &str) {
        if let Some(members) = lock(&self.presence).get_mut(share_id) {
            members.remove(member_id);
        }
    }

    /// The client picks the share ID because it is sealed into the encrypted payload.
    fn create(&self, share_id: &str, input: &Json) -> Answer {
        let member_id = input["memberId"].as_str().unwrap_or_default();
        if !is_payload(&input["payload"]) || !is_id(member_id) {
            return refuse(400, "invalid share");
        }
        if self.load(share_id)?.is_some() {
            return refuse(409, "share already exists");
        }
        let host_token = to_base64url(random_bytes::<32>());
        let now = time::now();
        let verifier = input["verifier"].as_str().filter(|verifier| is_key(verifier));
        let share = object! {
            "hostTokenHash": BASE64_STANDARD.encode(Sha256::digest(&host_token)), "hostMemberId": member_id, "version": 1,
            "payload": &input["payload"], "members": object! {}, "createdAt": now, "updatedAt": now, "verifier"?: verifier,
        };
        self.store(share_id, &share)?;
        Ok(object! { "shareId": share_id, "hostToken": host_token, "version": 1 })
    }

    fn read(&self, share_id: &str, input: &Json, mut share: Json) -> Answer {
        let member_id = input["memberId"].as_str().unwrap_or_default();
        if !is_id(member_id) || input["knownVersion"].as_integer().is_none() {
            return refuse(400, "invalid read");
        }
        // A missing name keeps the stored one, null removes it.
        let name = input.get("name");
        if name.is_some_and(|name| !name.is_null() && !is_name(name)) {
            return refuse(400, "invalid name");
        }
        if is_removed(&share, member_id) {
            return refuse(403, REMOVED);
        }
        let is_new = share["hostMemberId"] != member_id && !is_member(&share, member_id);
        if is_new && share["members"].as_object().is_some_and(|members| members.len() >= MAX_MEMBERS) {
            return refuse(403, "this share is full");
        }
        let now = time::now();
        lock(&self.presence).entry(share_id.to_owned()).or_default().insert(member_id.to_owned(), now);
        let mut changed = is_new;
        if let Some(members) = share.get_mut("members") {
            if is_new {
                members.set(member_id, object! { "joinedAt": now });
            }
            if let (Some(member), Some(name)) = (members.get_mut(member_id), name) {
                let before = member.get("name").cloned();
                if name.is_null() {
                    member.remove("name");
                } else {
                    member.set("name", object! { "iv": &name["iv"], "data": &name["data"] });
                }
                changed |= before.as_ref() != member.get("name");
            }
        }
        if changed {
            self.store(share_id, &share)?;
        }
        let payload = if input["knownVersion"] == share["version"] { Json::Null } else { share.remove("payload").unwrap_or_default() };
        Ok(object! { "version": &share["version"], "payload": payload })
    }

    fn update(&self, share_id: &str, input: &Json, mut share: Json) -> Answer {
        let member_id = input["memberId"].as_str().unwrap_or_default();
        if !is_payload(&input["payload"]) || input["baseVersion"].as_integer().is_none() {
            return refuse(400, "invalid update");
        }
        if is_removed(&share, member_id) {
            return refuse(403, REMOVED);
        }
        if share["hostMemberId"] != member_id && !is_member(&share, member_id) {
            return refuse(403, "join the share before saving to it");
        }
        if let Some(members) = lock(&self.presence).get_mut(share_id) {
            members.insert(member_id.to_owned(), time::now());
        }
        if input["baseVersion"] != share["version"] {
            return Err(Refused { status: 409, errors: "someone saved first".into(), version: share.remove("version") });
        }
        let version = share["version"].as_integer().unwrap_or(0) + 1;
        share.set("version", version);
        share.set("payload", &input["payload"]);
        share.set("updatedAt", time::now());
        self.store(share_id, &share)?;
        Ok(object! { "version": version })
    }

    fn stop(&self, share_id: &str) -> Answer {
        fs::remove_file(self.file(share_id))?;
        lock(&self.presence).remove(share_id);
        Ok(object! { "stopped": true })
    }

    fn members(&self, share_id: &str, share: &Json) -> Answer {
        let now = time::now();
        let members = share["members"].as_object().into_iter().flat_map(|members| members.iter());
        let list: Vec<Json> = members
            .map(|(id, member)| {
                let online = now - self.last_seen(share_id, &id.to_lossy(), member) < ONLINE_MS;
                object! { "memberId": id, "joinedAt": &member["joinedAt"], "online": online, "name"?: member.get("name") }
            })
            .collect();
        let online = list.iter().filter(|member| member["online"].is_truthy()).count();
        Ok(object! { "joined": list.len(), "online": online, "list": list })
    }

    /// The removed member ID is refused from now on. Whoever holds the code can still join under a
    /// new member ID; stop sharing and share again to change the key.
    fn remove(&self, share_id: &str, input: &Json, mut share: Json) -> Answer {
        let member_id = input["memberId"].as_str().unwrap_or_default();
        if !is_id(member_id) || share["hostMemberId"] == member_id {
            return refuse(400, "invalid member");
        }
        let known = is_member(&share, member_id);
        remove_member(&mut share, member_id);
        if !is_removed(&share, member_id) {
            let removed: Vec<Json> = share["removed"].items().iter().cloned().chain([member_id.into()]).collect();
            share.set("removed", removed);
        }
        self.forget(share_id, member_id);
        self.store(share_id, &share)?;
        Ok(object! { "removed": known })
    }

    fn leave(&self, share_id: &str, input: &Json, mut share: Json) -> Answer {
        let member_id = input["memberId"].as_str().unwrap_or_default();
        remove_member(&mut share, member_id);
        self.forget(share_id, member_id);
        self.store(share_id, &share)?;
        Ok(object! { "left": true })
    }

    fn act(&self, action: &str, share_id: &str, input: &Json, headers: &HeaderMap) -> Answer {
        if action == "create" {
            return self.create(share_id, input);
        }
        let Some(share) = self.load(share_id)?.filter(|share| proof_matches(share, headers)) else { return refuse(404, "share not found") };
        if matches!(action, "stop" | "members" | "remove") && !is_host(&share, headers) {
            return refuse(403, NOT_HOST);
        }
        match action {
            "read" => self.read(share_id, input, share),
            "update" => self.update(share_id, input, share),
            "stop" => self.stop(share_id),
            "members" => self.members(share_id, &share),
            "remove" => self.remove(share_id, input, share),
            _ => self.leave(share_id, input, share),
        }
    }

    async fn in_turn(self: Arc<Self>, action: String, input: Json, headers: HeaderMap) -> Answer {
        let Some(share_id) = input["shareId"].as_str().filter(|id| is_id(id)).map(str::to_owned) else { return refuse(400, "invalid share ID") };
        let turn = Arc::clone(lock(&self.turns).entry(share_id.clone()).or_default());
        let held = Arc::clone(&turn).lock_owned().await;
        let relay = Arc::clone(&self);
        let id = share_id.clone();
        // Reading and writing a goal of 30 MB takes a while.
        let answer = tokio::task::spawn_blocking(move || {
            let _held = held;
            relay.act(&action, &id, &input, &headers)
        })
        .await;
        let mut turns = lock(&self.turns);
        // Only the map and this call have it: nobody waits. Made-up share IDs must not stay in memory.
        if Arc::strong_count(&turn) <= 2 {
            turns.remove(&share_id);
        }
        answer.unwrap_or_else(|_| refuse(500, "try again"))
    }
}

async fn body(request: Request) -> Result<Json, Refused> {
    if !request.headers().get(CONTENT_TYPE).is_some_and(|kind| kind.as_bytes().starts_with(b"application/json")) {
        return refuse(415, "JSON required");
    }
    let mut chunks = request.into_body().into_data_stream();
    let mut bytes = Vec::new();
    while let Some(chunk) = chunks.next().await {
        let Ok(chunk) = chunk else { return refuse(400, "invalid request body") };
        if bytes.len() + chunk.len() > MAX_BYTES {
            return refuse(413, "the shared goal is too large for this relay");
        }
        bytes.extend_from_slice(&chunk);
    }
    String::from_utf8_lossy(&bytes).parse().or_else(|_| refuse(400, "invalid request body"))
}

async fn answer(relay: Arc<Relay>, request: Request) -> Result<Json, Refused> {
    let path = request.uri().path().to_owned();
    let parts: Vec<&str> = path.split('/').filter(|part| !part.is_empty()).collect();
    match (request.method(), parts.as_slice()) {
        (&Method::GET, ["v2", "status"]) => Ok(object! { "status": "ok" }),
        (&Method::POST, ["v2", "share", action @ ("create" | "read" | "update" | "stop" | "members" | "remove" | "leave")]) => {
            let headers = request.headers().clone();
            let input = tokio::time::timeout(REQUEST_TIME, body(request)).await.unwrap_or_else(|_| refuse(408, "the request took too long"))?;
            relay.in_turn((*action).to_owned(), input, headers).await
        }
        _ => refuse(404, format!("route {path} was not found")),
    }
}

async fn handle(State(relay): State<Arc<Relay>>, request: Request) -> Response {
    let mut response = Response::new(Body::empty());
    response.headers_mut().insert(X_CONTENT_TYPE_OPTIONS, "nosniff".parse().expect("a plain header"));
    let parts: Vec<&str> = request.uri().path().split('/').filter(|part| !part.is_empty()).collect();
    if request.method() == Method::GET && matches!(parts.as_slice(), ["v2", "s", _]) {
        response.headers_mut().insert(CONTENT_TYPE, "text/plain; charset=utf-8".parse().expect("a plain header"));
        *response.body_mut() = SHARE_PAGE.into();
        return response;
    }
    // The same envelope as the hosted relay.
    let (status, text) = match answer(relay, request).await {
        Ok(data) => (200, object! { "code": 200, "data": data, "success": true }),
        Err(Refused { status, errors, version }) => {
            let data = object! { "message": "unable to perform operation", "errors": errors, "version"?: version };
            (status, object! { "code": i32::from(status), "data": data, "success": false })
        }
    };
    *response.status_mut() = StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    response.headers_mut().insert(CONTENT_TYPE, "application/json".parse().expect("a plain header"));
    response.headers_mut().insert(CACHE_CONTROL, "no-store".parse().expect("a plain header"));
    *response.body_mut() = text.to_string().into();
    response
}

/// A relay that listens. It stops when this is dropped.
pub struct RunningRelay {
    pub address: SocketAddr,
    task: tokio::task::JoinHandle<io::Result<()>>,
    stop: Option<oneshot::Sender<()>>,
}

impl RunningRelay {
    /// Runs until the listener fails.
    pub async fn wait(mut self) -> io::Result<()> {
        (&mut self.task).await.map_err(io::Error::other)?
    }

    /// Answers what was asked already, then stops.
    pub async fn stop(mut self) {
        self.stop.take();
        let _ = tokio::time::timeout(Duration::from_secs(2), &mut self.task).await;
    }
}

impl Drop for RunningRelay {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// Starts a relay in the current runtime. `host` is an address or a name such as `localhost`.
pub async fn start_relay(host: &str, port: u16, directory: &Path) -> io::Result<RunningRelay> {
    let folder = std::path::absolute(directory)?.join("shares");
    let relay = Arc::new(Relay { folder, turns: Mutex::default(), presence: Mutex::default() });
    let listener = TcpListener::bind((host, port)).await?;
    let address = listener.local_addr()?;
    let (stop, stopped) = oneshot::channel::<()>();
    let app = axum::Router::new().fallback(handle).with_state(relay);
    let task = tokio::spawn(async move {
        axum::serve(listener, app)
            .with_graceful_shutdown(async {
                let _ = stopped.await;
            })
            .await
    });
    Ok(RunningRelay { address, task, stop: Some(stop) })
}
