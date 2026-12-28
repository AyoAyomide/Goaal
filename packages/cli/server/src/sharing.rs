//! Sharing for the server: what `/api/shares` asks, and keeping shared goals in sync. Sharing itself
//! (packages/cli/sharing) has a thread of its own.
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, OnceLock};

use goaal_base::Json;
use goaal_store::Result;

/// What `/api/shares` can ask. Text that was missing or too long is empty.
#[derive(Debug, Clone, PartialEq)]
pub enum ShareAction {
    Status,
    Create {
        tab_id: String,
        relay: Option<String>,
        chats: bool,
    },
    Chats {
        tab_id: String,
        on: bool,
    },
    /// `code` may also be a link. `profile` is as it was sent, not checked: `None` when it was not
    /// sent, which is not the same as null.
    Join {
        code: String,
        profile: Option<Json>,
    },
    Profile {
        tab_id: String,
        profile: Option<Json>,
    },
    Stop {
        tab_id: String,
    },
    Leave {
        tab_id: String,
    },
    Members {
        tab_id: String,
    },
    Remove {
        tab_id: String,
        member_id: String,
    },
    Dismiss,
}

/// Sharing goals with other people. The methods must not wait: they run on the server's thread.
pub trait Sharing: Send + Sync {
    /// The answer to show, or an error in words for the user. For join, profile, members and remove, a
    /// relay that can't be reached is "The relay cannot be reached. Check your connection and try again."
    fn ask(&self, action: ShareAction) -> Pin<Box<dyn Future<Output = Result<Json>> + Send>>;
    /// Starts keeping shared goals in sync with their relays (`startShareWatcher`). Only the
    /// background app calls it, once.
    fn watch(&self) {}
    /// Something was saved on this computer: send it now, not at the next check.
    fn local_change(&self) {}
    /// Stops keeping in sync. Wait for the answer before the program ends: a sync that is running
    /// holds a lock, and may be saving.
    fn stop(&self) -> Pin<Box<dyn Future<Output = ()> + Send>> {
        Box::pin(async {})
    }
}

pub fn open_sharing(data_directory: &Path) -> Arc<dyn Sharing> {
    Arc::new(OnDemand { directory: data_directory.to_owned(), sharing: OnceLock::new() })
}

/// Starts the thread of sharing at the first question, so a server that nobody asks stays small.
struct OnDemand {
    directory: PathBuf,
    sharing: OnceLock<goaal_sharing::Sharing>,
}

impl OnDemand {
    fn sharing(&self) -> Result<goaal_sharing::Sharing> {
        if let Some(sharing) = self.sharing.get() {
            return Ok(sharing.clone());
        }
        let sharing = goaal_sharing::Sharing::open(&self.directory)?;
        Ok(self.sharing.get_or_init(|| sharing).clone())
    }
}

impl Sharing for OnDemand {
    fn ask(&self, action: ShareAction) -> Pin<Box<dyn Future<Output = Result<Json>> + Send>> {
        let sharing = self.sharing();
        Box::pin(async move {
            let sharing = sharing?;
            match action {
                ShareAction::Status => sharing.status().await,
                ShareAction::Create { tab_id, relay, chats } => sharing.share(tab_id, relay, chats).await,
                ShareAction::Chats { tab_id, on } => sharing.set_chats(tab_id, on).await,
                ShareAction::Join { code, profile } => sharing.join(code, profile).await,
                ShareAction::Profile { tab_id, profile } => sharing.update_profile(tab_id, profile.unwrap_or_default()).await,
                ShareAction::Stop { tab_id } => sharing.stop(tab_id).await,
                ShareAction::Leave { tab_id } => sharing.leave(tab_id).await,
                ShareAction::Members { tab_id } => sharing.members(tab_id).await,
                ShareAction::Remove { tab_id, member_id } => sharing.remove(tab_id, member_id).await,
                ShareAction::Dismiss => sharing.dismiss_notices().await,
            }
        })
    }

    fn watch(&self) {
        let sharing = self.sharing();
        tokio::spawn(async move {
            let log = |error: &str| eprintln!("Shared goal sync failed: {error}");
            let watching = match sharing {
                Ok(sharing) => sharing.watch(goaal_sharing::WatcherOptions::default(), log).await,
                Err(error) => Err(error),
            };
            if let Err(error) = watching {
                log(&error.message);
            }
        });
    }

    fn local_change(&self) {
        if let Some(sharing) = self.sharing.get() {
            sharing.local_change();
        }
    }

    fn stop(&self) -> Pin<Box<dyn Future<Output = ()> + Send>> {
        let sharing = self.sharing.get().cloned();
        Box::pin(async move {
            if let Some(sharing) = sharing {
                let _ = sharing.unwatch().await;
            }
        })
    }
}
