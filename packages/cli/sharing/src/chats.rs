//! What sharing needs from the task chats of a goal. The rules for them are in
//! packages/server/src/models/chat-shared.ts, whose function names this trait keeps. `wire` is the
//! `chats` field inside the encrypted goal: `{"shared", "members", "list"}`.
use std::cell::OnceCell;
use std::collections::HashSet;
use std::path::{Path, PathBuf};

use goaal_base::Json;
use goaal_store::{GoalChats, Repository, Result, chat_shared};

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

/// The task chats of this data folder. They have a connection of their own to the database.
pub struct TaskChats {
    directory: PathBuf,
    opened: OnceCell<goaal_store::Chats>,
}

impl TaskChats {
    pub fn new(directory: &Path) -> Self {
        Self { directory: directory.to_owned(), opened: OnceCell::new() }
    }

    fn chats(&self) -> Result<&goaal_store::Chats> {
        if let Some(chats) = self.opened.get() {
            return Ok(chats);
        }
        let chats = goaal_store::Chats::new(&self.directory)?;
        Ok(self.opened.get_or_init(|| chats))
    }
}

impl Chats for TaskChats {
    fn read_saves(&self, _: &Repository, goal_id: &str) -> Result<i64> {
        self.chats()?.read_saves(goal_id)
    }

    fn to_wire(&self, _: &Repository, goal_id: &str, me: &Json, since: Option<&str>) -> Result<(Json, bool)> {
        let chats = self.chats()?;
        let (threads, shared) = (chats.read_goal(goal_id)?, chats.read_goal_shared(goal_id)?);
        Ok((chat_shared::to_wire(&threads, &shared, me, since), chat_shared::needs_rebuild(&shared, &threads)))
    }

    fn parse_wire(&self, value: &Json) -> Option<Json> {
        chat_shared::parse_wire(value)
    }

    fn fit_chats(&self, wire: &Json, budget: i64) -> (Json, bool) {
        chat_shared::fit_chats(wire, usize::try_from(budget).unwrap_or(0))
    }

    fn has_more(&self, mine: &Json, theirs: Option<&Json>, me: &str) -> bool {
        chat_shared::has_more(mine, theirs, me)
    }

    fn wire_digest(&self, wire: &Json, me: &str) -> String {
        chat_shared::wire_digest(Some(wire), me)
    }

    fn merge_wire(&self, _: &Repository, goal_id: &str, wire: &Json, options: MergeOptions<'_>) -> Result<()> {
        let chats = self.chats()?;
        chats.change(goal_id, |goal| {
            let GoalChats { threads, earlier, shared, .. } = goal;
            let earlier = |task: &Json| earlier.iter().find(|(id, _)| *task == **id).map(|(_, messages)| messages.clone()).unwrap_or_default();
            let merge = chat_shared::MergeOptions {
                goal_id,
                data_directory: chats.directory(),
                me: options.me,
                now: options.now,
                other_tasks: &options.other_tasks,
                earlier: &earlier,
            };
            chat_shared::merge_wire(threads, shared, wire, &merge);
            if options.rebuild {
                shared.set("rebuild", false);
            }
            Ok(())
        })
    }
}
