//! What the local API needs from parts of Goaal that are ported on their own. Everything here
//! answers "not ported yet" until it is connected. The rest of this crate knows only this file.
//!
//! To connect:
//! - chats and work: fill in [`chat_history`], [`goal_work`] and [`reopen_chat`]. They run on the
//!   storage thread, with its repository, and may wait.
//! - sharing: return something real from [`open_sharing`]. It runs on a thread of its own.
use std::future::Future;
use std::path::Path;
use std::pin::Pin;
use std::sync::Arc;

use goaal_base::Json;
use goaal_store::{Error, Repository};

#[derive(Debug, Clone, PartialEq)]
pub enum PartError {
    NotPorted,
    Failed(Error),
}

impl From<Error> for PartError {
    fn from(error: Error) -> Self {
        Self::Failed(error)
    }
}

pub const NOT_PORTED: &str = "This part of Goaal is not in the Rust version yet.";

pub type PartResult<T> = Result<T, PartError>;

/// Which part of the chats to read. Without `newest`, all of it.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct HistoryPage {
    pub newest: Option<u32>,
    /// The ID of a post to include, with its replies.
    pub post: Option<String>,
    /// Only posts with all of these words.
    pub search: Option<String>,
}

/// `readChatHistory` of models/chat-history.ts. Without a goal, the history is empty.
pub fn chat_history(_repository: &Repository, _goal_id: Option<&str>, _page: &HistoryPage) -> PartResult<Json> {
    Err(PartError::NotPorted)
}

/// `goalWork` of models/chat-history.ts: a list with who works on the tasks of a goal.
pub fn goal_work(_repository: &Repository, _goal_id: &str) -> PartResult<Json> {
    Err(PartError::NotPorted)
}

/// `reopenChat` of tools/chat-tools.ts, with its default reason. Whether the chat was opened again.
pub fn reopen_chat(_repository: &Repository, _goal_id: &str, _task_id: &str) -> PartResult<bool> {
    Err(PartError::NotPorted)
}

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
    fn ask(&self, action: ShareAction) -> Pin<Box<dyn Future<Output = PartResult<Json>> + Send>>;
    /// Starts keeping shared goals in sync with their relays (`startShareWatcher`). Only the
    /// background app calls it, once.
    fn watch(&self) {}
    /// Something was saved on this computer: send it now, not at the next check.
    fn local_change(&self) {}
    /// Stops keeping in sync.
    fn stop(&self) {}
}

pub fn open_sharing(_data_directory: &Path) -> Arc<dyn Sharing> {
    Arc::new(NoSharing)
}

struct NoSharing;

impl Sharing for NoSharing {
    fn ask(&self, _action: ShareAction) -> Pin<Box<dyn Future<Output = PartResult<Json>> + Send>> {
        Box::pin(async { Err(PartError::NotPorted) })
    }
}
