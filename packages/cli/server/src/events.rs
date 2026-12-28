//! /api/events: tells open pages and agents when something is saved, also by another process.
//!
//! One thread looks at the data folder: soon after the system reports a change, and every second in
//! case a report was missed. It has its own connection to the database, so it never waits for a save.
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, mpsc};
use std::task::{Context, Poll};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use goaal_base::{Json, Object, list, object, random_uuid, time};
use goaal_store::{Result, Tables, make_folder};
use hyper::body::Bytes;
use hyper::header::{self, HeaderMap, HeaderName};
use hyper::{Method, Response, StatusCode};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use tokio::sync::mpsc as channel;

use crate::http::{Body, Reply, empty, header, reply};

/// workspace.json is touched with every goal edit (see goal_store.rs). The other two were files in
/// Goaal 1.4 or older. They are now the work and the messages of one goal in the database, and their
/// ticks name the goal. The names stay, because agents listen for them.
const WORKSPACE_FILE: &str = "workspace.json";
const STATUS_FILE: &str = "task-status.json";
const MESSAGES_FILE: &str = "messages.jsonl";
const DATABASE_FILE: &str = "goaal.db";
const HISTORY_LIMIT: usize = 128;
/// Events that may wait for one slow listener. After that it is cut off. It then connects again and
/// gets what it missed, so memory can't grow without end.
const MOST_WAITING: usize = 256;
/// One save makes several reports.
const SETTLE: Duration = Duration::from_millis(50);
const LOOK_EVERY: Duration = Duration::from_secs(1);
const HEARTBEAT_EVERY: Duration = Duration::from_secs(15);

/// Tells when something in a folder changes. The system may miss a change, or give an error.
pub fn watch(folder: &Path, mut changed: impl FnMut(notify::Result<()>) + Send + 'static) -> notify::Result<RecommendedWatcher> {
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| match event {
        // Reading a file is no change. Without this, our own look would lead to the next one.
        Ok(event) if event.kind.is_access() => {}
        event => changed(event.map(drop)),
    })?;
    watcher.watch(folder, RecursiveMode::NonRecursive)?;
    Ok(watcher)
}

pub struct Events {
    hub: Arc<Hub>,
    wake: mpsc::SyncSender<()>,
    thread: Mutex<Option<JoinHandle<()>>>,
}

/// Everyone who listens, and the last events for those who come back.
struct Hub {
    boot_id: String,
    state: Mutex<State>,
}

struct State {
    sequence: usize,
    history: VecDeque<(usize, Bytes)>,
    clients: HashMap<u64, channel::Sender<Bytes>>,
    next_client: u64,
    closed: bool,
    on_tick: Option<Box<dyn Fn() + Send>>,
}

impl Hub {
    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().expect("no thread panics with the lock")
    }

    fn event(&self, sequence: usize, kind: &str, details: Object) -> Bytes {
        let id = format!("{}:{sequence}", self.boot_id);
        let mut event = object! { "id": &id, "type": kind, "timestamp": time::now_iso() };
        for (name, value) in details {
            event.as_object_mut().expect("it was made as an object").set(name, value);
        }
        format!("id: {id}\nevent: {kind}\ndata: {event}\n\n").into()
    }

    fn publish(&self, kind: &str, details: Object) {
        let mut state = self.state();
        if state.closed {
            return;
        }
        state.sequence += 1;
        let event = self.event(state.sequence, kind, details);
        let sequence = state.sequence;
        state.history.push_back((sequence, event.clone()));
        if state.history.len() > HISTORY_LIMIT {
            state.history.pop_front();
        }
        state.send(&event);
        if let Some(on_tick) = state.on_tick.as_ref().filter(|_| kind == "tick") {
            on_tick();
        }
    }
}

impl State {
    fn send(&mut self, bytes: &Bytes) {
        self.clients.retain(|_, client| client.try_send(bytes.clone()).is_ok());
    }
}

/// One open event stream. It leaves the list when the connection ends.
pub struct Listener {
    first: Option<Bytes>,
    events: channel::Receiver<Bytes>,
    id: u64,
    hub: Arc<Hub>,
}

impl Listener {
    pub fn poll_next(&mut self, context: &mut Context<'_>) -> Poll<Option<Bytes>> {
        match self.first.take() {
            Some(first) => Poll::Ready(Some(first)),
            None => self.events.poll_recv(context),
        }
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        self.hub.state().clients.remove(&self.id);
    }
}

impl Events {
    #[cfg(test)]
    pub fn listeners(&self) -> usize {
        self.hub.state().clients.len()
    }

    pub fn start(directory: &Path) -> Result<Self> {
        make_folder(directory)?;
        let state = State { sequence: 0, history: VecDeque::new(), clients: HashMap::new(), next_client: 0, closed: false, on_tick: None };
        let hub = Arc::new(Hub { boot_id: random_uuid(), state: Mutex::new(state) });
        // Room for one: a second report before the first is handled adds nothing.
        let (wake, woken) = mpsc::sync_channel(1);
        let look = Look { directory: directory.to_owned(), hub: Arc::clone(&hub), seen: Vec::new(), open: None, unreadable: false };
        let sender = wake.clone();
        let (ready, is_ready) = mpsc::channel();
        let thread = thread::Builder::new().name("events".into()).spawn(move || look.run(&sender, &woken, &ready))?;
        // A change after this call must be seen as a change.
        let _ = is_ready.recv();
        Ok(Self { hub, wake, thread: Mutex::new(Some(thread)) })
    }

    /// `action` runs with every change. It must not wait.
    pub fn on_tick(&self, action: impl Fn() + Send + 'static) {
        self.hub.state().on_tick = Some(Box::new(action));
    }

    pub fn answer(&self, method: &Method, headers: &HeaderMap) -> Reply {
        if self.hub.state().closed {
            return empty(StatusCode::SERVICE_UNAVAILABLE);
        }
        if method != Method::GET {
            return reply(StatusCode::METHOD_NOT_ALLOWED, &[(header::ALLOW, "GET")], Bytes::new());
        }
        let origin = header(headers, &header::ORIGIN).filter(|origin| !origin.is_empty());
        if origin.is_some_and(|origin| Some(origin) != header(headers, &header::HOST).map(|host| format!("http://{host}"))) {
            return empty(StatusCode::FORBIDDEN);
        }
        let cursor = header(headers, &HeaderName::from_static("last-event-id")).filter(|cursor| !cursor.is_empty());
        let mut answer = Response::new(Body::Events(self.listen(cursor.as_deref())));
        for (name, value) in [
            (header::CONTENT_TYPE, "text/event-stream; charset=utf-8"),
            (header::CACHE_CONTROL, "no-cache, no-transform"),
            (HeaderName::from_static("x-accel-buffering"), "no"),
        ] {
            answer.headers_mut().insert(name, header::HeaderValue::from_static(value));
        }
        answer
    }

    /// `cursor`: the last event that a returning listener saw. It gets the ones after it, or is told
    /// to read everything again.
    fn listen(&self, cursor: Option<&str>) -> Listener {
        let mut state = self.hub.state();
        let mut first = b"retry: 1000\n\n".to_vec();
        let seen = cursor.and_then(|cursor| {
            let sequence = cursor.strip_prefix(&self.hub.boot_id)?.strip_prefix(':')?;
            let number: usize = sequence.parse().ok()?;
            // Everything after it is still there.
            (number.to_string() == sequence && number <= state.sequence && number + state.history.len() >= state.sequence).then_some(number)
        });
        match seen {
            Some(seen) => state.history.iter().filter(|(sequence, _)| *sequence > seen).for_each(|(_, event)| first.extend_from_slice(event)),
            None => {
                let files = list![WORKSPACE_FILE, STATUS_FILE, MESSAGES_FILE];
                let details = object! { "files": files, "reason"?: cursor.map(|_| "history_unavailable") };
                let Json::Object(details) = details else { unreachable!("it was made as an object") };
                first.extend_from_slice(&self.hub.event(state.sequence, if cursor.is_some() { "reset" } else { "ready" }, details));
            }
        }
        let (sender, events) = channel::channel(MOST_WAITING);
        let id = state.next_client;
        state.next_client += 1;
        if !state.closed {
            state.clients.insert(id, sender);
        }
        Listener { first: Some(first.into()), events, id, hub: Arc::clone(&self.hub) }
    }

    /// Ends every stream. The listeners connect again when Goaal is back.
    pub fn close(&self) {
        let on_tick = {
            let mut state = self.hub.state();
            state.closed = true;
            state.clients.clear();
            state.on_tick.take()
        };
        drop(on_tick);
        let _ = self.wake.try_send(());
    }

    /// Waits until the database is closed. It may be busy, so not on the server's thread.
    pub fn wait(&self) {
        self.close();
        if let Some(thread) = self.thread.lock().expect("no thread panics with the lock").take() {
            let _ = thread.join();
        }
    }
}

impl Drop for Events {
    fn drop(&mut self) {
        self.close();
    }
}

/// What there is to watch, each with a text that changes whenever it does.
type Signatures = Vec<(String, String)>;

struct Look {
    directory: PathBuf,
    hub: Arc<Hub>,
    seen: Signatures,
    open: Option<(Tables, String)>,
    unreadable: bool,
}

impl Look {
    fn run(mut self, wake: &mpsc::SyncSender<()>, woken: &mpsc::Receiver<()>, ready: &mpsc::Sender<()>) {
        let failed = Arc::new(AtomicBool::new(false));
        let (wake, has_failed) = (wake.clone(), Arc::clone(&failed));
        // Watch first, so that nothing falls between the first look and the first report.
        let mut watcher = watch(&self.directory, move |event| {
            if let Err(error) = event {
                eprintln!("Goaal can't be told about changed files: {error}. It looks every second instead.");
                has_failed.store(true, Ordering::Relaxed);
            }
            let _ = wake.try_send(());
        })
        .inspect_err(|error| eprintln!("Goaal can't be told about changed files: {error}. It looks every second instead."))
        .ok();
        // An error here comes again with the first look, which reports it.
        self.seen = self.current().unwrap_or_default();
        let _ = ready.send(());

        let mut next_look = Instant::now() + LOOK_EVERY;
        let mut next_heartbeat = Instant::now() + HEARTBEAT_EVERY;
        let mut settled: Option<Instant> = None;
        loop {
            let next = settled.map_or(next_look, |settled| settled.min(next_look)).min(next_heartbeat);
            let is_woken = woken.recv_timeout(next.saturating_duration_since(Instant::now())).is_ok();
            if self.hub.state().closed {
                return;
            }
            let now = Instant::now();
            if is_woken {
                settled.get_or_insert(now + SETTLE);
            }
            if failed.load(Ordering::Relaxed) && watcher.take().is_some() {
                self.reset("watcher_unavailable");
            }
            if next_look <= now || settled.is_some_and(|settled| settled <= now) {
                if next_look <= now {
                    next_look = now + LOOK_EVERY;
                }
                settled = None;
                self.look();
            }
            if next_heartbeat <= now {
                next_heartbeat = now + HEARTBEAT_EVERY;
                self.hub.state().send(&Bytes::from_static(b": heartbeat\n\n"));
            }
        }
    }

    fn reset(&self, reason: &str) {
        self.hub.publish("reset", [("reason", reason)].into_iter().collect());
    }

    /// Compares everything with the last look, including what is gone.
    fn look(&mut self) {
        let next = match self.current() {
            Ok(next) => next,
            Err(error) => {
                // Once, not with every look.
                if !self.unreadable {
                    eprintln!("Goaal could not look for changes: {error}");
                    self.reset("file_unreadable");
                }
                self.unreadable = true;
                return;
            }
        };
        self.unreadable = false;
        if next == self.seen {
            return;
        }
        let before: HashMap<&str, &str> = self.seen.iter().map(|(key, value)| (key.as_str(), value.as_str())).collect();
        let now: HashMap<&str, &str> = next.iter().map(|(key, value)| (key.as_str(), value.as_str())).collect();
        for (key, value) in &next {
            match before.get(key.as_str()) {
                None => self.tick(key, "created"),
                Some(old) if old != value => self.tick(key, "updated"),
                Some(_) => {}
            }
        }
        for (key, _) in self.seen.iter().filter(|(key, _)| !now.contains_key(key.as_str())) {
            self.tick(key, "deleted");
        }
        self.seen = next;
    }

    fn tick(&self, key: &str, change: &str) {
        let (goal_id, file) = key.split_once('/').map_or((None, key), |(goal_id, file)| (Some(goal_id), file));
        let details = object! { "file": file, "goalId"?: goal_id, "change": change };
        self.hub.publish("tick", details.as_object().cloned().unwrap_or_default());
    }

    fn current(&mut self) -> Result<Signatures> {
        let mut found = Signatures::new();
        if let Some(info) = info(&self.directory.join(WORKSPACE_FILE))? {
            found.push((WORKSPACE_FILE.into(), signature(&info)));
        }
        let path = self.directory.join(DATABASE_FILE);
        let identity = info(&path).ok().flatten().map(|info| identity(&info));
        if self.open.as_ref().is_some_and(|(_, opened)| Some(opened) != identity.as_ref()) {
            self.open = None;
        }
        // Opening a missing database would make an empty one.
        let Some(identity) = identity else { return Ok(found) };
        if self.open.is_none() {
            self.open = Some((Tables::open(&path)?, identity));
        }
        let (tables, _) = self.open.as_ref().expect("it was just opened");
        let changes =
            tables.database().all("SELECT goal_id, work_changes, message_changes FROM goal_chats WHERE goal_id IN (SELECT id FROM goals)", [], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?, row.get::<_, i64>(2)?))
            })?;
        for (goal_id, work, messages) in changes {
            for (file, count) in [(STATUS_FILE, work), (MESSAGES_FILE, messages)] {
                if count != 0 {
                    found.push((format!("{goal_id}/{file}"), count.to_string()));
                }
            }
        }
        Ok(found)
    }
}

fn info(path: &Path) -> Result<Option<fs::Metadata>> {
    match fs::metadata(path) {
        Ok(info) => Ok(Some(info)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

#[cfg(unix)]
fn identity(info: &fs::Metadata) -> String {
    use std::os::unix::fs::MetadataExt as _;
    format!("{}:{}", info.dev(), info.ino())
}

#[cfg(unix)]
fn signature(info: &fs::Metadata) -> String {
    use std::os::unix::fs::MetadataExt as _;
    format!("{}:{}:{}.{}:{}.{}", identity(info), info.size(), info.mtime(), info.mtime_nsec(), info.ctime(), info.ctime_nsec())
}

/// Windows does not let anyone replace a file that is open, so its time of creation is enough.
#[cfg(windows)]
fn identity(info: &fs::Metadata) -> String {
    use std::os::windows::fs::MetadataExt as _;
    info.creation_time().to_string()
}

#[cfg(windows)]
fn signature(info: &fs::Metadata) -> String {
    use std::os::windows::fs::MetadataExt as _;
    format!("{}:{}:{}", identity(info), info.file_size(), info.last_write_time())
}
