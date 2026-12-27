//! Keeps shared goals in sync while the app runs. Relays that support sockets (the Cloudflare
//! relay) get one WebSocket per share: the relay says when someone saves, and only then does Goaal
//! read the new version. Local edits are pushed when the goal changes here (`local_change`, and a
//! cheap local check every `poll`). While a socket is down, Goaal reconnects with growing waits, and
//! checks the share over HTTP once a minute. Relays without sockets (from before Goaal 2.0) are polled.
use std::cell::{Cell, RefCell};
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use std::time::{Duration, Instant};

use futures_util::{SinkExt as _, StreamExt as _};
use goaal_base::{Json, random_bytes};
use tokio::sync::{oneshot, watch};
use tokio::task::{JoinHandle, spawn_local};
use tokio::time::{MissedTickBehavior, interval, sleep, timeout};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;

use crate::net::Socket;
use crate::shares::{ShareConnection, Shares, SyncPlan};

/// Close codes of the Cloudflare relay for removed, stopped and left. The share has ended for this
/// person, so one sync shows why.
const ENDED_CODES: [u16; 3] = [4003, 4004, 4005];

#[derive(Debug, Clone)]
pub struct WatcherOptions {
    /// How often relays without sockets are polled, and how often local edits are checked.
    pub poll: Duration,
    /// While a room socket is down, the share is checked over HTTP this often.
    pub fallback: Duration,
    /// Waits between reconnects grow from 1 s up to this.
    pub longest_wait: Duration,
    /// Keep-alive ping on open sockets.
    pub ping: Duration,
    /// How long a relay's /v2/status answer is trusted.
    pub support_cache: Duration,
}

impl Default for WatcherOptions {
    fn default() -> Self {
        Self {
            poll: Duration::from_secs(3),
            fallback: Duration::from_secs(60),
            longest_wait: Duration::from_secs(60),
            ping: Duration::from_secs(30),
            support_cache: Duration::from_secs(10 * 60),
        }
    }
}

type OnError = Box<dyn Fn(&str)>;

struct Room {
    connection: ShareConnection,
    open: Rc<Cell<bool>>,
    last_check: Instant,
    /// Dropping it closes the socket.
    _stop: oneshot::Sender<()>,
}

struct Inner {
    shares: Rc<Shares>,
    options: WatcherOptions,
    on_error: OnError,
    rooms: RefCell<HashMap<String, Room>>,
    support: RefCell<HashMap<String, (bool, Instant)>>,
    pending: RefCell<(HashSet<String>, HashSet<String>)>,
    /// Whether a sync is running.
    busy: watch::Sender<bool>,
    stopped: Cell<bool>,
    ticking: Cell<bool>,
}

/// Runs on the thread of its [`Shares`], inside a `LocalSet`.
pub(crate) struct Watcher {
    inner: Rc<Inner>,
    timer: JoinHandle<()>,
}

impl Watcher {
    pub fn start(shares: Rc<Shares>, options: WatcherOptions, on_error: OnError) -> Self {
        let inner = Rc::new(Inner {
            shares,
            options,
            on_error,
            rooms: RefCell::default(),
            support: RefCell::default(),
            pending: RefCell::default(),
            busy: watch::Sender::new(false),
            stopped: Cell::new(false),
            ticking: Cell::new(false),
        });
        let timer = spawn_local({
            let inner = Rc::clone(&inner);
            async move {
                let mut ticks = interval(inner.options.poll);
                ticks.set_missed_tick_behavior(MissedTickBehavior::Delay);
                loop {
                    ticks.tick().await;
                    // Not stopped half-way when the timer is.
                    spawn_local(Rc::clone(&inner).tick());
                }
            }
        });
        Self { inner, timer }
    }

    /// Pushes shared goals that changed here. Asks for the sync, and does not wait for it.
    pub fn local_change(&self) {
        let rooms = self.inner.rooms.borrow().keys().cloned().collect();
        self.inner.request(Vec::new(), rooms);
    }

    /// Share IDs with an open room socket.
    pub fn open_sockets(&self) -> Vec<String> {
        self.inner.rooms.borrow().iter().filter(|(_, room)| room.open.get()).map(|(id, _)| id.clone()).collect()
    }

    /// Waits for the sync that is running, if any.
    pub fn idle(&self) -> impl Future<Output = ()> + use<> {
        let mut busy = self.inner.busy.subscribe();
        async move {
            // The sender only goes away with the watcher.
            let _ = busy.wait_for(|busy| !busy).await;
        }
    }

    /// Closes the sockets and lets a running sync finish.
    pub async fn stop(self) {
        self.inner.stopped.set(true);
        self.timer.abort();
        self.inner.rooms.borrow_mut().clear();
        self.idle().await;
    }
}

impl Inner {
    /// One sync at a time; requests that arrive meanwhile are merged and run next.
    fn request(self: &Rc<Self>, full: Vec<String>, if_changed: Vec<String>) {
        {
            let mut pending = self.pending.borrow_mut();
            pending.0.extend(full);
            pending.1.extend(if_changed);
        }
        if !self.busy.send_replace(true) {
            spawn_local(Rc::clone(self).drain());
        }
    }

    async fn drain(self: Rc<Self>) {
        while !self.stopped.get() {
            let (full, if_changed) = self.pending.take();
            if full.is_empty() && if_changed.is_empty() {
                break;
            }
            let plan = SyncPlan { if_changed: if_changed.difference(&full).cloned().collect(), full: full.into_iter().collect() };
            if let Err(error) = self.shares.sync(Some(&plan)).await {
                (self.on_error)(&error.message);
            }
        }
        self.busy.send_replace(false);
    }

    async fn supports_sockets(&self, relay: &str) -> bool {
        if let Some((sockets, at)) = self.support.borrow().get(relay)
            && at.elapsed() < self.options.support_cache
        {
            return *sockets;
        }
        let sockets = match self.shares.net() {
            Ok(net) => net.supports_sockets(relay).await,
            Err(_) => false,
        };
        self.support.borrow_mut().insert(relay.to_owned(), (sockets, Instant::now()));
        sockets
    }

    async fn tick(self: Rc<Self>) {
        if self.stopped.get() || self.ticking.replace(true) {
            return;
        }
        if let Err(error) = self.look().await {
            (self.on_error)(&error.message);
        }
        self.ticking.set(false);
    }

    async fn look(self: &Rc<Self>) -> goaal_store::Result<()> {
        let connections = self.shares.connections()?;
        // A share that was left and joined again has another member ID, and needs another socket.
        self.rooms.borrow_mut().retain(|_, room| connections.contains(&room.connection));
        let (mut full, mut if_changed) = (Vec::new(), Vec::new());
        for connection in connections {
            let share_id = connection.share_id.clone();
            if !self.supports_sockets(&connection.relay).await {
                full.push(share_id);
                continue;
            }
            // It may have been stopped while the relay answered.
            if self.stopped.get() {
                return Ok(());
            }
            let mut rooms = self.rooms.borrow_mut();
            let room = rooms.entry(share_id.clone()).or_insert_with(|| self.open_room(connection));
            if room.open.get() {
                room.last_check = Instant::now();
            } else if room.last_check.elapsed() >= self.options.fallback {
                room.last_check = Instant::now();
                full.push(share_id.clone());
            }
            if_changed.push(share_id);
        }
        if !full.is_empty() || !if_changed.is_empty() {
            self.request(full, if_changed);
            let mut busy = self.busy.subscribe();
            let _ = busy.wait_for(|busy| !busy).await;
        }
        Ok(())
    }

    fn open_room(self: &Rc<Self>, connection: ShareConnection) -> Room {
        let (stop, stopped) = oneshot::channel();
        let open = Rc::new(Cell::new(false));
        spawn_local(Rc::clone(self).keep_room(connection.clone(), Rc::clone(&open), stopped));
        Room { connection, open, last_check: Instant::now(), _stop: stop }
    }

    /// Holds the socket of one share, and opens it again whenever it closes.
    async fn keep_room(self: Rc<Self>, connection: ShareConnection, open: Rc<Cell<bool>>, mut stopped: oneshot::Receiver<()>) {
        let mut attempts = 0;
        loop {
            let ShareConnection { relay, share_id, member_id, auth } = &connection;
            let Ok(net) = self.shares.net() else { return };
            let opened = tokio::select! {
                _ = &mut stopped => return,
                opened = net.room(relay, share_id, member_id, auth) => opened,
            };
            if let Ok(socket) = opened {
                open.set(true);
                attempts = 0;
                // Catch up on anything saved while this socket was closed.
                self.request(vec![share_id.clone()], Vec::new());
                let ended = self.listen(socket, share_id, &mut stopped).await;
                open.set(false);
                match ended {
                    None => return,
                    Some(code) if ENDED_CODES.contains(&code) => self.request(vec![share_id.clone()], Vec::new()),
                    Some(_) => {}
                }
            }
            // 1 s, 2 s, 4 s … up to the longest wait, each 50 to 100% of that.
            let wait = Duration::from_secs(1 << attempts.min(16)).min(self.options.longest_wait);
            attempts += 1;
            let part = 0.5 + f64::from(u16::from_le_bytes(random_bytes())) / f64::from(u16::MAX) / 2.0;
            tokio::select! {
                _ = &mut stopped => return,
                () = sleep(wait.mul_f64(part)) => {}
            }
        }
    }

    /// Follows an open socket until it closes, and gives its close code. None when it was closed here.
    async fn listen(self: &Rc<Self>, mut socket: Socket, share_id: &str, stopped: &mut oneshot::Receiver<()>) -> Option<u16> {
        const NO_CODE: u16 = 1006;
        let mut pings = interval(self.options.ping);
        pings.reset();
        loop {
            tokio::select! {
                _ = &mut *stopped => {
                    let done = CloseFrame { code: CloseCode::Normal, reason: "done".into() };
                    let _ = timeout(Duration::from_secs(1), socket.close(Some(done))).await;
                    return None;
                }
                _ = pings.tick() => {
                    // A relay that takes nothing any more must not stop this task.
                    if !matches!(timeout(self.options.ping, socket.send(Message::text("ping"))).await, Ok(Ok(()))) {
                        return Some(NO_CODE);
                    }
                }
                message = socket.next() => match message {
                    Some(Ok(Message::Text(text))) => {
                        let message: Json = text.as_str().parse().unwrap_or_default();
                        // Removed, stopped or left: one sync shows why and ends the share here.
                        if message["type"] == "version" || (message["type"] == "ended" && message["reason"] != "replaced") {
                            self.request(vec![share_id.to_owned()], Vec::new());
                        }
                    }
                    Some(Ok(Message::Close(frame))) => return Some(frame.map_or(NO_CODE, |frame| frame.code.into())),
                    Some(Ok(_)) => {}
                    Some(Err(_)) | None => return Some(NO_CODE),
                }
            }
        }
    }
}
