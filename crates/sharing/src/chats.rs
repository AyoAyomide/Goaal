//! What sharing needs from the task chats of a goal. The rules for them are in
//! packages/core/src/models/chat-shared.ts, whose function names this trait keeps. `wire` is the
//! `chats` field inside the encrypted goal: `{"shared", "members", "list"}`.
use std::collections::HashSet;

use goaal_base::Json;
use goaal_store::{Error, Repository, Result};
use sha2::{Digest as _, Sha256};

use crate::crypto::to_base64url;

/// The most chat text sent with one goal. Older messages stay on the computers that have them.
pub const MAX_CHAT_BYTES: i64 = 4 * 1024 * 1024;

pub struct MergeOptions<'a> {
    /// Your member ID in this share.
    pub me: &'a str,
    /// Now, in milliseconds since 1970.
    pub now: i64,
    /// Tasks of other goals here: a member must not be able to add a chat to those.
    pub other_tasks: HashSet<String>,
    /// What was damaged has now come back from the relay: set `rebuild` to false.
    pub rebuild: bool,
}

pub trait Chats {
    /// `readSaves` of the chat repository: changes whenever the goal's chats do.
    fn read_saves(&self, repository: &Repository, goal_id: &str) -> Result<i64>;

    /// `readGoal` and `readGoalShared`, then `toWire` and `needsRebuild`. `me` is
    /// `{"id", "kind"?, "name", "providerHandle"?}`.
    fn to_wire(&self, repository: &Repository, goal_id: &str, me: &Json, since: Option<&str>) -> Result<(Json, bool)>;

    /// Reads `chats` from another member. Parts that are not valid are left out. None: the
    /// sender's Goaal does not know about chats.
    fn parse_wire(&self, value: &Json) -> Option<Json>;

    /// Keeps the newest messages that fit in `budget` bytes, and says whether some were left out.
    fn fit_chats(&self, wire: &Json, budget: i64) -> (Json, bool);

    /// Whether `mine` has anything that `theirs` lacks.
    fn has_more(&self, mine: &Json, theirs: Option<&Json>, me: &str) -> bool;

    /// A short fingerprint of what would be sent.
    fn wire_digest(&self, wire: &Json, me: &str) -> String;

    /// `change` of the chat repository with `mergeWire`: adds what other members said to the chats
    /// of this goal. Nothing that is already here changes.
    fn merge_wire(&self, repository: &Repository, goal_id: &str, wire: &Json, options: MergeOptions<'_>) -> Result<()>;
}

/// Stands in until the task chats are ported. It says so wherever chats would be read or saved.
/// Sharing then treats them like chats that can't be read: the goal still syncs, the chats that
/// the relay has are sent back as they are, and `goaal share status` shows the error.
pub struct NotPorted;

fn not_ported() -> Error {
    Error::new("This version of Goaal cannot share task chats yet. The goal itself is shared.")
}

impl Chats for NotPorted {
    fn read_saves(&self, _: &Repository, _: &str) -> Result<i64> {
        Err(not_ported())
    }

    fn to_wire(&self, _: &Repository, _: &str, _: &Json, _: Option<&str>) -> Result<(Json, bool)> {
        Err(not_ported())
    }

    /// Unchanged, because it is only sent back.
    fn parse_wire(&self, value: &Json) -> Option<Json> {
        value["shared"].as_bool().map(|_| value.clone())
    }

    fn fit_chats(&self, wire: &Json, _: i64) -> (Json, bool) {
        (wire.clone(), false)
    }

    /// Never asked: that needs chats that were read here.
    fn has_more(&self, _: &Json, _: Option<&Json>, _: &str) -> bool {
        false
    }

    /// Right for a goal whose chats are off, which is all that it is asked about.
    fn wire_digest(&self, wire: &Json, _: &str) -> String {
        to_base64url(Sha256::digest(format!("[{},[],[]]", wire["shared"])))
    }

    fn merge_wire(&self, _: &Repository, _: &str, _: &Json, _: MergeOptions<'_>) -> Result<()> {
        Err(not_ported())
    }
}
