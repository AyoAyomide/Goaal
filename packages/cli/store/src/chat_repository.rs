//! Work on tasks and task chats, saved in the database (see chat_tables.rs). Writers lock one
//! goal at a time, so agents working on different goals never wait for each other.
use std::path::Path;
use std::rc::Rc;

use goaal_base::{Json, Text, object, time};
use goaal_rules::Rules;

use crate::chat_shared::empty_shared;
use crate::chat_tables::{ChatPlace, FoundMessage, GoalChats, GoalPage, MessagePage, search_words};
use crate::chat_team::{empty_team, tidy_team};
use crate::layout_move::lock_goal_chats;
use crate::tree::is_safe_name;
use crate::{Error, Repository, Result, Tables};

/// What to do when a task is not found. For agents (MCP tool) and people (CLI command).
pub const FIND_TASK_HINT: &str = "Call search_tasks or get_goal_map (goaal search or goaal tree in the CLI) to find task IDs.";

/// Adds [`FIND_TASK_HINT`] to the "Task not found" error that a short ID lookup gives.
pub fn with_task_hint(error: Error) -> Error {
    if error.message.starts_with("Task not found") { Error::new(format!("{}. {FIND_TASK_HINT}", error.message)) } else { error }
}

/// A thread with what its goal says about it.
pub struct PlacedThread {
    pub thread: Json,
    pub deleted: bool,
    pub team: Rc<Json>,
    pub shared: Rc<Json>,
}

/// The chats of one data folder, with its goals.
pub struct Chats {
    workspace: Repository,
    clock: Box<dyn Fn() -> i64>,
}

impl Chats {
    pub fn new(directory: &Path) -> Result<Self> {
        Ok(Self::of(Repository::new(directory)?))
    }

    /// The chats next to goals that are open already.
    pub fn of(workspace: Repository) -> Self {
        Self { workspace, clock: Box::new(time::now) }
    }

    /// With another clock, for tests.
    pub fn with_clock(mut self, clock: impl Fn() -> i64 + 'static) -> Self {
        self.clock = Box::new(clock);
        self
    }

    /// The goals in the same folder.
    pub fn workspace(&self) -> &Repository {
        &self.workspace
    }

    pub fn directory(&self) -> &Path {
        self.workspace.directory()
    }

    pub fn now(&self) -> i64 {
        (self.clock)()
    }

    pub fn rules(&self) -> Result<Rc<Rules>> {
        self.workspace.rules()
    }

    /// The saved goals, or an empty workspace when nothing is saved.
    pub fn goals(&self) -> Result<Json> {
        Ok(self.workspace.read()?.workspace.unwrap_or_else(|| object! { "tabs": Json::List(Vec::new()) }))
    }

    /// The first of the goals whose chats from Goaal 1.4 or older can't be read.
    fn unread(&self) -> Result<Option<Error>> {
        Ok(self.workspace.move_old_data()?.into_iter().min_by(|a, b| a.0.cmp(&b.0)).map(|(_, error)| error))
    }

    /// None when nothing is saved yet. Those goals are left out, so they never get in the way of the others.
    fn tables(&self) -> Result<Option<Rc<Tables>>> {
        self.workspace.move_old_data()?;
        self.workspace.tables()
    }

    /// The same for one goal. Refused when its chats from Goaal 1.4 or older can't be read.
    fn tables_for(&self, goal_id: &str) -> Result<Option<Rc<Tables>>> {
        if !is_safe_name(goal_id) {
            return Err(Error::new(format!("Invalid goal ID: {goal_id}")));
        }
        if let Some(error) = self.workspace.move_old_data()?.remove(goal_id) {
            return Err(error);
        }
        self.workspace.tables()
    }

    pub fn read_goal(&self, goal_id: &str) -> Result<Vec<Json>> {
        self.tables_for(goal_id)?.map_or(Ok(Vec::new()), |tables| Ok(tables.chats().read(goal_id)?.threads))
    }

    pub fn read_goal_team(&self, goal_id: &str) -> Result<Json> {
        self.tables_for(goal_id)?.map_or_else(|| Ok(empty_team(goal_id)), |tables| tables.chats().team(goal_id))
    }

    pub fn read_goal_shared(&self, goal_id: &str) -> Result<Json> {
        self.tables_for(goal_id)?.map_or_else(|| Ok(empty_shared(goal_id)), |tables| tables.chats().shared(goal_id))
    }

    pub fn read_page(&self, goal_id: &str, page: &MessagePage) -> Result<Option<GoalPage>> {
        self.tables_for(goal_id)?.map(|tables| tables.chats().page(goal_id, page)).transpose()
    }

    /// Changes whenever the goal's chats do.
    pub fn read_saves(&self, goal_id: &str) -> Result<i64> {
        self.tables_for(goal_id)?.map_or(Ok(0), |tables| tables.chats().saves(goal_id))
    }

    /// The goals that still exist and have work or chats.
    pub fn goal_ids(&self) -> Result<Vec<String>> {
        let goals = self.tables()?.map_or(Ok(Vec::new()), |tables| tables.chats().goal_ids())?;
        Ok(goals.into_iter().filter(|(_, deleted)| !deleted).map(|(goal_id, _)| goal_id).collect())
    }

    /// All work and every chat, including those of deleted goals.
    pub fn read_all(&self) -> Result<Vec<PlacedThread>> {
        // A list must not look complete when it is not.
        if let Some(error) = self.unread()? {
            return Err(error);
        }
        let Some(tables) = self.tables()? else { return Ok(Vec::new()) };
        let mut all = Vec::new();
        for (goal_id, deleted) in tables.chats().goal_ids()? {
            let GoalChats { threads, team, shared, .. } = tables.chats().read(&goal_id)?;
            let (team, shared) = (Rc::new(team), Rc::new(shared));
            all.extend(threads.into_iter().map(|thread| PlacedThread { thread, deleted, team: Rc::clone(&team), shared: Rc::clone(&shared) }));
        }
        Ok(all)
    }

    /// The internal ID for a task's short ID. Any other text comes back as it is. `goals` is a workspace.
    pub fn resolve_task(&self, goals: &Json, reference: &Text) -> Result<Text> {
        self.resolve("resolveNodeId", goals, reference)
    }

    fn resolve(&self, rule: &str, goals: &Json, reference: &Text) -> Result<Text> {
        // Every kind of short ID starts with one of these. Asking the shared rules means writing all goals as text.
        let start = reference.trim().slice(0, 1).to_lossy().to_lowercase();
        if start != "g" && start != "i" {
            return Ok(reference.clone());
        }
        let found = self.rules()?.ask(rule, &[goals, &reference.into()]).map_err(|error| with_task_hint(error.into()))?;
        Ok(found.as_text().cloned().unwrap_or_default())
    }

    /// The ID of a saved goal, from that ID or the short ID of any task in it.
    pub fn resolve_goal(&self, reference: &Text) -> Result<String> {
        let goals = self.goals()?;
        let goal_id = self.resolve("resolveTabId", &goals, reference)?;
        match goal_id.as_str().filter(|id| crate::tree::tab(&goals, id).is_some()) {
            Some(goal_id) => Ok(goal_id.to_owned()),
            None => Err(Error::new(format!("Goal not found: {reference}. Call list_goals (goaal list in the CLI) to see goal IDs."))),
        }
    }

    /// Finds a chat by its ID, its task's ID, or the task's short ID.
    pub fn find(&self, reference: &Text) -> Result<ChatPlace> {
        let tables = self.tables()?;
        let mut place = None;
        if let Some(tables) = &tables {
            place = tables.chats().find(&reference.to_lossy())?;
            if place.is_none() {
                let task_id = self.resolve_task(&self.goals()?, reference)?;
                place = tables.chats().find(&task_id.to_lossy())?;
            }
        }
        if let Some(place) = place {
            return Ok(place);
        }
        // It may be in a goal whose chats can't be read: say that instead.
        Err(self.unread()?.unwrap_or_else(|| {
            Error::new(format!("Chat not found for {reference}. Call goaal_chat_list_threads to see chats, or goaal_chat_create_thread to start one."))
        }))
    }

    pub fn read_thread(&self, place: &ChatPlace) -> Result<Json> {
        let thread = self.tables_for(&place.goal_id)?.map(|tables| tables.chats().thread(&place.goal_id, &place.task_id)).transpose()?.flatten();
        thread.ok_or_else(|| Error::new("The chat moved while it was being read. Try again."))
    }

    /// The newest messages with all of the words, in one goal or in every goal that is saved.
    pub fn search(&self, text: &str, limit: i64, goal_id: Option<&str>) -> Result<Vec<FoundMessage>> {
        let words = search_words(text);
        if words.is_empty() {
            return Err(Error::new("Enter words to search for."));
        }
        let tables = goal_id.map_or_else(|| self.tables(), |goal_id| self.tables_for(goal_id))?;
        tables.map_or(Ok(Vec::new()), |tables| tables.chats().search(&words, limit, goal_id))
    }

    /// Runs `action` on the work and chats of one goal and saves what it changed, all of it or nothing.
    pub fn change<T, E: From<Error>>(&self, goal_id: &str, action: impl FnOnce(&mut GoalChats) -> std::result::Result<T, E>) -> std::result::Result<T, E> {
        let tables = self.tables_for(goal_id)?.ok_or_else(|| Error::new("No goals are saved yet."))?;
        let lock = lock_goal_chats(self.directory(), goal_id)?;
        let mut chats = tables.chats().read(goal_id)?;
        let result = action(&mut chats)?;
        tidy_team(&mut chats.team, &chats.threads, self.now());
        lock.check()?;
        tables.chats().save(&mut chats, false)?;
        Ok(result)
    }
}
