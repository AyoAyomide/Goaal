//! Sharing goals with other computers: encryption, sync, and a relay of your own.
//!
//! [`Sharing`] is what the rest of Goaal uses. It has its own thread, its own async runtime and its
//! own `Repository`, because storage blocks and stays on one thread. Its methods can be called from
//! any thread and any async runtime. They give JSON with the same fields as the TypeScript version.
//! Every error has a message that is ready to show, and none of them holds a key or a share code.
pub mod chats;
pub mod code;
pub mod crypto;
pub mod net;
pub mod relay;
mod shares;
mod state;
mod tree;
mod watcher;

use std::path::Path;
use std::pin::Pin;
use std::rc::Rc;
use std::sync::Arc;
use std::thread;

use goaal_base::Json;
use goaal_store::{Error, Result};
use tokio::sync::{mpsc, oneshot};
use tokio::task::LocalSet;

pub use chats::{Chats, TaskChats};
pub use shares::{DEFAULT_RELAY_URL, ShareOptions, Shares, SyncPlan};
pub use state::{may_hold_others_tasks, shared_goals};
pub use watcher::WatcherOptions;

use watcher::Watcher;

/// Goals nest up to 100 levels, and the shared rules use up to 1 MB of the stack.
const STACK_BYTES: usize = 8 * 1024 * 1024;

struct Worker {
    shares: Rc<Shares>,
    watcher: std::cell::RefCell<Option<Watcher>>,
}

type Task = Box<dyn FnOnce(Rc<Worker>) -> Pin<Box<dyn Future<Output = ()>>> + Send>;

/// Shared goals of one data folder. Clones use the same thread, which ends after the last one is
/// dropped. Call [`Sharing::close`] before the program ends, so that a running sync can finish.
#[derive(Clone)]
pub struct Sharing {
    tasks: mpsc::UnboundedSender<Task>,
    ended: Arc<tokio::sync::Mutex<Option<oneshot::Receiver<()>>>>,
}

impl Sharing {
    /// With the usual relay and the chats of this data folder.
    pub fn open(directory: &Path) -> Result<Self> {
        Self::start_with(directory, ShareOptions::default())
    }

    /// With the chats of this data folder.
    pub fn start_with(directory: &Path, options: ShareOptions) -> Result<Self> {
        let folder = std::path::absolute(directory)?;
        // Made on the thread of sharing: a database connection stays on one thread.
        Self::start(directory, options, move || Box::new(TaskChats::new(&folder)))
    }

    /// `chats` is made on the thread of sharing, and stays there.
    pub fn start(directory: &Path, options: ShareOptions, chats: impl FnOnce() -> Box<dyn Chats> + Send + 'static) -> Result<Self> {
        let directory = std::path::absolute(directory)?;
        let (tasks, mut given) = mpsc::unbounded_channel::<Task>();
        let (end, ended) = oneshot::channel();
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build()?;
        thread::Builder::new().name("goaal-sharing".into()).stack_size(STACK_BYTES).spawn(move || {
            let shares = Shares::new(&directory, options, chats());
            LocalSet::new().block_on(&runtime, async move {
                let worker = match shares {
                    Ok(shares) => Rc::new(Worker { shares: Rc::new(shares), watcher: Default::default() }),
                    // Whoever asks next hears that sharing has stopped.
                    Err(error) => return eprintln!("Sharing could not start: {error}"),
                };
                let mut running = tokio::task::JoinSet::new();
                loop {
                    tokio::select! {
                        task = given.recv() => match task {
                            Some(task) => { running.spawn_local(task(Rc::clone(&worker))); }
                            None => break,
                        },
                        Some(_) = running.join_next() => {}
                    }
                }
                while running.join_next().await.is_some() {}
                let watcher = worker.watcher.take();
                if let Some(watcher) = watcher {
                    watcher.stop().await;
                }
            });
            let _ = end.send(());
        })?;
        Ok(Self { tasks, ended: Arc::new(tokio::sync::Mutex::new(Some(ended))) })
    }

    async fn ask<T: Send + 'static>(&self, action: impl AsyncFnOnce(&Worker) -> Result<T> + Send + 'static) -> Result<T> {
        let (reply, answer) = oneshot::channel();
        let task: Task = Box::new(move |worker| {
            Box::pin(async move {
                // Nobody may be waiting any more. What was asked is still done.
                let _ = reply.send(action(&worker).await);
            })
        });
        let stopped = || Error::new("Sharing has stopped. Start Goaal again.");
        self.tasks.send(task).map_err(|_| stopped())?;
        answer.await.map_err(|_| stopped())?
    }

    /// Shares a goal and gives its share code. `relay`: None for the usual one.
    pub async fn share(&self, tab_id: impl Into<String>, relay: Option<String>, chats: bool) -> Result<Json> {
        let tab_id = tab_id.into();
        self.ask(async move |worker| worker.shares.share(&tab_id, relay.as_deref(), chats).await).await
    }

    /// Joins with a share code or an old share link. `profile` is `{"kind", "name", "providerHandle"?}`.
    pub async fn join(&self, code: impl Into<String>, profile: Option<Json>) -> Result<Json> {
        let code = code.into();
        self.ask(async move |worker| worker.shares.join(&code, profile.as_ref()).await).await
    }

    pub async fn update_profile(&self, tab_id: impl Into<String>, profile: Json) -> Result<Json> {
        let tab_id = tab_id.into();
        self.ask(async move |worker| worker.shares.update_profile(&tab_id, &profile).await).await
    }

    pub async fn set_chats(&self, tab_id: impl Into<String>, on: bool) -> Result<Json> {
        let tab_id = tab_id.into();
        self.ask(async move |worker| worker.shares.set_chats(&tab_id, on).await).await
    }

    /// Syncs now. None: all shared goals.
    pub async fn sync(&self, plan: Option<SyncPlan>) -> Result<Json> {
        self.ask(async move |worker| worker.shares.sync(plan.as_ref()).await).await
    }

    pub async fn members(&self, tab_id: impl Into<String>) -> Result<Json> {
        let tab_id = tab_id.into();
        self.ask(async move |worker| worker.shares.members(&tab_id).await).await
    }

    pub async fn remove(&self, tab_id: impl Into<String>, member_id: impl Into<String>) -> Result<Json> {
        let (tab_id, member_id) = (tab_id.into(), member_id.into());
        self.ask(async move |worker| worker.shares.remove(&tab_id, &member_id).await).await
    }

    /// Sets the relay for new shares. None goes back to the default.
    pub async fn set_relay(&self, address: Option<String>) -> Result<Json> {
        self.ask(async move |worker| worker.shares.set_relay(address.as_deref()).await).await
    }

    pub async fn has_shares(&self) -> Result<bool> {
        self.ask(async move |worker| worker.shares.has_shares()).await
    }

    pub async fn stop(&self, tab_id: impl Into<String>) -> Result<Json> {
        let tab_id = tab_id.into();
        self.ask(async move |worker| worker.shares.stop(&tab_id).await).await
    }

    pub async fn leave(&self, tab_id: impl Into<String>) -> Result<Json> {
        let tab_id = tab_id.into();
        self.ask(async move |worker| worker.shares.leave(&tab_id).await).await
    }

    pub async fn status(&self) -> Result<Json> {
        self.ask(async move |worker| worker.shares.status().await).await
    }

    pub async fn dismiss_notices(&self) -> Result<Json> {
        self.ask(async move |worker| worker.shares.dismiss_notices().await).await
    }

    /// Keeps shared goals in sync from now on, until [`Sharing::unwatch`] or the end. `on_error`
    /// gets messages for the log.
    pub async fn watch(&self, options: WatcherOptions, on_error: impl Fn(&str) + Send + 'static) -> Result<()> {
        self.ask(async move |worker| {
            let before = worker.watcher.take();
            if let Some(before) = before {
                before.stop().await;
            }
            worker.watcher.replace(Some(Watcher::start(Rc::clone(&worker.shares), options, Box::new(on_error))));
            Ok(())
        })
        .await
    }

    pub async fn unwatch(&self) -> Result<()> {
        self.ask(async move |worker| {
            let watcher = worker.watcher.take();
            if let Some(watcher) = watcher {
                watcher.stop().await;
            }
            Ok(())
        })
        .await
    }

    /// Call it when goals or chats changed here: sends them soon, if someone watches. It can be
    /// called from anywhere, and does not wait.
    pub fn local_change(&self) {
        let _ = self.tasks.send(Box::new(|worker| {
            if let Some(watcher) = &*worker.watcher.borrow() {
                watcher.local_change();
            }
            Box::pin(async {})
        }));
    }

    /// Share IDs with an open socket to the relay.
    pub async fn open_sockets(&self) -> Result<Vec<String>> {
        self.ask(async move |worker| Ok(worker.watcher.borrow().as_ref().map(Watcher::open_sockets).unwrap_or_default())).await
    }

    /// Waits until the watcher has nothing to sync.
    pub async fn idle(&self) -> Result<()> {
        self.ask(async move |worker| {
            let idle = worker.watcher.borrow().as_ref().map(Watcher::idle);
            if let Some(idle) = idle {
                idle.await;
            }
            Ok(())
        })
        .await
    }

    /// Lets what is running finish, closes the sockets and waits for the thread. The thread goes on
    /// while there are other clones.
    pub async fn close(self) {
        let Self { tasks, ended } = self;
        drop(tasks);
        if Arc::strong_count(&ended) > 1 {
            return;
        }
        let ended = ended.lock().await.take();
        if let Some(ended) = ended {
            let _ = ended.await;
        }
    }
}
