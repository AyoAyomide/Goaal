//! Reads and saves the workspace: all goals of this computer.
//!
//! Goals, chats and earlier versions are in a database (see goal_store.rs). A deleted goal is also
//! written to deleted/<goal-id>/goal.json. Its chats and versions stay in the database until someone
//! removes that folder.
use std::cell::{OnceCell, RefCell};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::thread::sleep;
use std::time::Duration;
use std::{env, fs};

use goaal_base::{Json, list, object, time};
use goaal_rules::Rules;

use crate::attachments::AttachmentStore;
use crate::files::{make_folder, names, remove, rename, temporary, write_atomic};
use crate::goal_store::{From, GOAL_FORMAT, GoalStore, StoredGoals};
use crate::goal_tables::{GoalEntry, GoalIndex};
use crate::history::{KEPT_VERSIONS, new_version, open_version};
use crate::layout_move::{DELETED_FOLDER, GOAL_FILE, GOALS_FOLDER, OLD_CHATS_FILE, OldFiles, backup_data_folder, move_old_files};
use crate::tree::{assign_short_ids, each_node, is_safe_id, last_number, needs_ids, tab, tab_mut, tabs, valid_workspace};
use crate::{Error, Lock, LockOptions, Result, Tables};

/// MAX_GOAL_BYTES in shared/attachments.ts.
pub(crate) const MAX_GOAL_BYTES: usize = 5 * 1024 * 1024;
const KEPT_BACKUPS: usize = 20;
/// Daily copies of the database: goals, chats and history.
const KEPT_DAYS: usize = 7;
const KEPT_DELETIONS: usize = 1000;

/// What [`Repository::read`] returns. `workspace` is None before anything has been saved.
#[derive(Debug, Clone, PartialEq)]
pub struct Snapshot {
    pub revision: i64,
    pub workspace: Option<Json>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Saved {
    pub revision: i64,
    pub workspace: Json,
}

/// Sent with a save from an older revision: the goal IDs it changed, and whether it reordered goals.
#[derive(Debug, Clone, Default)]
pub struct Changes {
    pub goals: Vec<String>,
    pub order: bool,
}

pub enum Swap {
    Saved(Saved),
    /// Someone else changed the same goals. Nothing was saved.
    Conflict(Snapshot),
}

struct State {
    revision: i64,
    workspace: Option<Json>,
    index: Option<GoalIndex>,
    /// The revision in the database, which the next save replaces.
    stored: i64,
    legacy: bool,
    /// Goals still in the JSON files of Goaal 1.4 or older.
    old: Option<StoredGoals>,
    /// Goals with a task whose ID is not saved yet, and the goals as they were read, as JSON.
    without_ids: Vec<String>,
    original: Option<String>,
}

/// The state before a change, as text, so that a change can't alter it.
struct Before {
    revision: i64,
    index: Option<GoalIndex>,
    stored: i64,
    legacy: bool,
    ids: HashSet<String>,
    shared: HashSet<String>,
    /// Goal and the highest task number it gave out.
    last_numbers: HashMap<String, i64>,
    /// Goals in their order, as JSON.
    goals: Vec<(String, String)>,
}

impl Before {
    fn new(state: &State) -> Self {
        let tabs = state.workspace.as_ref().map(tabs).unwrap_or_default();
        Self {
            revision: state.revision,
            index: state.index.clone(),
            stored: state.stored,
            legacy: state.legacy,
            ids: state.workspace.as_ref().map(node_ids).unwrap_or_default(),
            shared: tabs.iter().filter(|tab| tab["tree"]["sharedIds"].is_truthy()).map(id_of).collect(),
            last_numbers: tabs.iter().map(|tab| (id_of(tab), last_number(&tab["tree"]))).collect(),
            goals: tabs.iter().map(|tab| (id_of(tab), goal_json(tab))).collect(),
        }
    }

    fn goal(&self, id: &str) -> Option<&str> {
        self.goals.iter().find(|(goal, _)| goal == id).map(|(_, json)| json.as_str())
    }
}

fn id_of(tab: &Json) -> String {
    tab["id"].as_str().unwrap_or_default().to_owned()
}

fn node_ids(workspace: &Json) -> HashSet<String> {
    let mut ids = HashSet::new();
    for tab in tabs(workspace) {
        each_node(&tab["tree"], &mut |node| ids.extend(node["id"].as_str().map(str::to_owned)));
    }
    ids
}

fn goal_json(tab: &Json) -> String {
    object! { "format": GOAL_FORMAT, "id": &tab["id"], "tree": &tab["tree"] }.to_pretty() + "\n"
}

fn workspace_json(revision: i64, workspace: Json) -> String {
    object! { "revision": revision, "workspace": workspace }.to_pretty() + "\n"
}

/// The goal without what is only a view of it: which branches are folded.
fn content(json: &str) -> Result<Json> {
    fn unfold(value: &mut Json) {
        match value {
            Json::Object(object) => {
                object.remove("collapsed");
                object.values_mut().for_each(unfold);
            }
            Json::List(items) => items.iter_mut().for_each(unfold),
            _ => {}
        }
    }
    let mut value: Json = json.parse()?;
    unfold(&mut value);
    Ok(value)
}

/// The oldest first: these names hold the time.
fn remove_oldest(folder: &Path, kept: usize, is_ours: impl Fn(&str) -> bool) -> Result<()> {
    let mut found: Vec<String> = names(folder)?.into_iter().filter(|name| is_ours(name)).collect();
    found.sort();
    for name in &found[..found.len().saturating_sub(kept)] {
        let _ = remove(&folder.join(name));
    }
    Ok(())
}

/// The folder with this user's goals, unless a command names another one.
pub fn default_data_directory() -> PathBuf {
    match env::var_os("GOAAL_DATA_DIR").filter(|directory| !directory.is_empty()) {
        Some(directory) => directory.into(),
        None => env::home_dir().unwrap_or_default().join(".goaal"),
    }
}

/// Makes a backup the first time it is needed, and gives the same one after that.
struct BackupOnce<'a> {
    data_directory: &'a Path,
    only: Option<&'a [&'a str]>,
    made: OnceCell<PathBuf>,
}

impl BackupOnce<'_> {
    fn folder(&self) -> Result<PathBuf> {
        if self.made.get().is_none() {
            let _ = self.made.set(backup_data_folder(self.data_directory, self.only)?);
        }
        Ok(self.made.get().cloned().unwrap_or_default())
    }
}

/// The goals of one data folder. It stays on the thread that made it.
pub struct Repository {
    directory: PathBuf,
    deleted_directory: PathBuf,
    store: GoalStore,
    attachments: AttachmentStore,
    rules: OnceCell<Rc<Rules>>,
    /// Goals that were shared before 1.4.0. Read once.
    shared_goals: OnceCell<HashSet<String>>,
    /// Goals whose IDs could not be saved, such as one with no room left. The next start tries again.
    skip_ids: RefCell<HashSet<String>>,
}

impl Repository {
    pub fn new(directory: &Path) -> Result<Self> {
        let directory = std::path::absolute(directory)?;
        Ok(Self {
            deleted_directory: directory.join(DELETED_FOLDER),
            store: GoalStore::new(&directory),
            attachments: AttachmentStore::new(&directory),
            directory,
            rules: OnceCell::new(),
            shared_goals: OnceCell::new(),
            skip_ids: RefCell::default(),
        })
    }

    pub fn directory(&self) -> &Path {
        &self.directory
    }

    /// workspace.json, whose time changes with every save.
    pub fn file(&self) -> &Path {
        &self.store.file
    }

    pub fn deleted_directory(&self) -> &Path {
        &self.deleted_directory
    }

    pub fn attachments(&self) -> &AttachmentStore {
        &self.attachments
    }

    /// The shared rules. The engine starts when they are first asked.
    pub fn rules(&self) -> Result<Rc<Rules>> {
        if self.rules.get().is_none() {
            let _ = self.rules.set(Rc::new(Rules::new()?));
        }
        Ok(Rc::clone(self.rules.get().expect("it was just set")))
    }

    /// None until something is saved.
    pub fn tables(&self) -> Result<Option<Rc<Tables>>> {
        self.store.existing()
    }

    /// Whether a saved task has this short ID (in lower case) now. A quick look: false can also mean "not sure".
    pub fn has_short_id(&self, short_id: &str) -> Result<bool> {
        self.store.has_short_id(short_id)
    }

    /// Closes the database. The next call opens it again.
    pub fn close(&self) {
        self.store.close();
    }

    fn invalid(&self) -> Error {
        Error::new(format!("Invalid workspace: {}. Restore a valid backup from the backups folder before saving.", self.store.file.display()))
    }

    fn is_valid(&self, workspace: &Json) -> Result<bool> {
        valid_workspace(workspace, &*self.rules()?)
    }

    fn read_state(&self) -> Result<State> {
        let mut saved = self.store.read()?;
        let mut state = State {
            revision: saved.revision,
            workspace: None,
            index: None,
            stored: saved.stored,
            legacy: false,
            old: None,
            without_ids: Vec::new(),
            original: None,
        };
        if saved.from == From::None {
            return Ok(state);
        }
        let mut workspace = object! { "tabs": if saved.from == From::Json { saved.tabs.clone() } else { std::mem::take(&mut saved.tabs) } };
        if !self.is_valid(&workspace)? {
            return Err(self.invalid());
        }
        match saved.from {
            From::Single => {
                assign_short_ids(&mut workspace, &*self.rules()?)?;
                let tabs: Json = tabs(&workspace).iter().map(|tab| object! { "id": &tab["id"], "tree": &tab["tree"] }).collect();
                workspace = object! { "tabs": tabs };
                state.legacy = true;
            }
            From::Json => {
                state.index = saved.index.clone();
                state.old = Some(saved);
            }
            From::Database | From::None => {
                state.index = saved.index;
                state.without_ids = tabs(&workspace).iter().filter(|tab| needs_ids(&tab["tree"])).map(id_of).collect();
                state.original = (!state.without_ids.is_empty()).then(|| workspace_json(state.revision, workspace.clone()));
                assign_short_ids(&mut workspace, &*self.rules()?)?;
            }
        }
        state.workspace = Some(workspace);
        Ok(state)
    }

    /// One startup check for goals shared before 1.4.0. Only keep tab IDs,
    /// never share keys. This also works before the first online sync.
    fn shared_goals(&self) -> &HashSet<String> {
        self.shared_goals.get_or_init(|| {
            let state: Json = match fs::read_to_string(self.directory.join("shares.json")).map(|text| text.parse()) {
                Ok(Ok(state)) => state,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => Json::Null,
                // Damaged share settings must not block access to the local workspace.
                _ => {
                    eprintln!("Could not read shared goal IDs.");
                    Json::Null
                }
            };
            state["shares"].items().iter().map(|entry| &entry["tabId"]).filter(|id| is_safe_id(id)).filter_map(Json::as_str).map(str::to_owned).collect()
        })
    }

    fn goals_to_number(&self, state: &State) -> Vec<String> {
        let skip = self.skip_ids.borrow();
        let goals = state.workspace.as_ref().map(tabs).unwrap_or_default().iter();
        goals
            .map(|tab| (tab, id_of(tab)))
            .filter(|(tab, id)| {
                !skip.contains(id) && (state.without_ids.contains(id) || (!tab["tree"]["sharedIds"].is_truthy() && self.shared_goals().contains(id)))
            })
            .map(|(_, id)| id)
            .collect()
    }

    /// Saves the IDs that goals were given while reading, so that later changes can't alter them.
    fn save_ids(&self, state: State, ids: &[String], lock: &Lock) -> Result<State> {
        if let Some(original) = &state.original {
            self.save_backup(state.revision, original)?;
        }
        let attempt = |mut from: State, chosen: &[String]| -> Result<()> {
            let before = Before::new(&from);
            let Some(mut workspace) = from.workspace.take() else { return Ok(()) };
            for id in chosen.iter().filter(|id| self.shared_goals().contains(*id)) {
                if let Some(tree) = tab_mut(&mut workspace, id).and_then(|tab| tab.get_mut("tree")) {
                    tree.set("sharedIds", true);
                }
            }
            self.write(&mut Saved { revision: from.revision + 1, workspace }, &before, false, &chosen.iter().cloned().collect(), lock)
        };
        if attempt(state, ids).is_err() {
            // One goal that can't be saved must not lock people out of all of them.
            for id in ids {
                if let Err(error) = self.read_state().and_then(|state| attempt(state, std::slice::from_ref(id))) {
                    self.skip_ids.borrow_mut().insert(id.clone());
                    eprintln!("Could not save the task IDs of a goal: {error}");
                }
            }
        }
        self.read_state()
    }

    pub fn read(&self) -> Result<Snapshot> {
        for attempt in 0.. {
            let read = self.read_state().and_then(|state| {
                if state.old.is_some() || !self.goals_to_number(&state).is_empty() { self.locked(|state, _, _| Ok(state)) } else { Ok(state) }
            });
            match read {
                Ok(state) => return Ok(Snapshot { revision: state.revision, workspace: state.workspace }),
                // A goal deleted or moved between reading the index and its file: read both again.
                Err(error) if attempt < 3 && error.message.starts_with("Missing goal file") => sleep(Duration::from_millis(50)),
                Err(error) => return Err(error),
            }
        }
        unreachable!("the last attempt returns")
    }

    /// Moves chats and versions of Goaal 1.4 or older into the database. Needs the workspace lock.
    /// Returns the goals whose chats could not be read.
    fn move_files(&self, state: &State, backup: &BackupOnce<'_>) -> Result<HashMap<String, Error>> {
        let tables = self.store.tables()?;
        let saved = state.workspace.as_ref().map(tabs).unwrap_or_default().iter().map(id_of).collect();
        let broken = move_old_files(&OldFiles { data_directory: &self.directory, saved, tables: &tables, backup: &|| backup.folder() })?;
        if broken.is_empty() {
            tables.set_files_moved()?;
        }
        Ok(broken)
    }

    /// Keeps deleted/ in step with the goals. One that came back (from a backup, or a shared goal
    /// joined again) leaves it. One whose folder someone removed is forgotten, with its chats.
    fn tidy_deleted(&self, workspace: &Json, tables: &Tables) -> Result<()> {
        // Only a missing folder counts as empty: one that can't be read must not look like one that someone cleared.
        let found = names(&self.deleted_directory)?;
        for id in found.iter().filter(|name| tab(workspace, name).is_some()) {
            remove(&self.deleted_directory.join(id).join(GOAL_FILE))?;
            let _ = fs::remove_dir(self.deleted_directory.join(id));
        }
        if tables.files_moved()? {
            for goal_id in tables.deleted_goal_ids()?.iter().filter(|id| !found.contains(id)) {
                tables.forget_goal(goal_id)?;
            }
        }
        Ok(())
    }

    /// Goals in deleted/, so their images are kept as long as they are.
    fn deleted_goals(&self) -> Result<Vec<Json>> {
        use std::io::ErrorKind::{NotADirectory, NotFound};
        let mut goals = Vec::new();
        for name in names(&self.deleted_directory)? {
            match fs::read(self.deleted_directory.join(name).join(GOAL_FILE)) {
                Ok(bytes) => goals.extend(String::from_utf8_lossy(&bytes).parse::<Json>().ok().filter(|goal| goal["tree"].is_truthy())),
                Err(error) if matches!(error.kind(), NotFound | NotADirectory) => {}
                // Any other problem may pass, so its images must stay until then.
                Err(error) => return Err(error.into()),
            }
        }
        Ok(goals)
    }

    /// Before a write that removes goals or tasks, or that takes over a single-file workspace, save
    /// the previous workspace as one file in backups/ (newest 20 kept). Copying a backup over
    /// workspace.json restores it.
    /// `replaced`: the goals in the database, when a backup was copied back over them.
    fn backup(&self, before: &Before, workspace: &Json, replaced: &[Json]) -> Result<()> {
        if !replaced.is_empty() {
            self.save_backup(before.stored, &workspace_json(before.stored, object! { "tabs": replaced.to_vec() }))?;
        }
        if before.ids.is_empty() || (!before.legacy && before.ids.is_subset(&node_ids(workspace))) {
            return Ok(());
        }
        let tabs = before.goals.iter().map(|(id, json)| Ok(object! { "id": id, "tree": &json.parse::<Json>()?["tree"] })).collect::<Result<Vec<_>>>()?;
        self.save_backup(before.revision, &workspace_json(before.revision, object! { "tabs": tabs }))
    }

    fn save_backup(&self, revision: i64, json: &str) -> Result<()> {
        let folder = self.directory.join("backups");
        make_folder(&folder)?;
        let stamp = time::now_iso().replace([':', '.'], "-");
        write_atomic(&folder.join(format!("workspace-{stamp}-r{revision}.json")), json)?;
        remove_oldest(&folder, KEPT_BACKUPS, |name| name.starts_with("workspace-") && name.ends_with(".json"))
    }

    /// Before the first save of each day, copies the whole database to backups/goaal-<date>.db. All goals
    /// are in one file, so one damaged file must not be the only copy.
    fn backup_today(&self) -> Result<()> {
        let folder = self.directory.join("backups");
        let target = folder.join(format!("goaal-{}.db", &time::now_iso()[..10]));
        if target.exists() {
            return Ok(());
        }
        make_folder(&folder)?;
        let temporary = temporary(&target);
        let copied = self.store.tables()?.copy_to(&temporary).and_then(|()| Ok(rename(&temporary, &target)?));
        remove(&temporary)?;
        copied?;
        remove_oldest(&folder, KEPT_DAYS, |name| {
            name.strip_prefix("goaal-").and_then(|name| name.strip_suffix(".db")).is_some_and(|date| date.len() == 10 && time::parse(date).is_some())
        })
    }

    fn write(&self, saved: &mut Saved, before: &Before, archive: bool, force: &HashSet<String>, lock: &Lock) -> Result<()> {
        let rules = self.rules()?;
        if !self.is_valid(&saved.workspace)? {
            return Err(Error::new("Invalid workspace: check goal IDs, titles, and task trees."));
        }
        self.attachments.externalize(&mut saved.workspace)?;
        for tab in saved.workspace.get_mut("tabs").and_then(Json::as_list_mut).into_iter().flatten() {
            let id = id_of(tab);
            let Some(tree) = tab.get_mut("tree") else { continue };
            // A stale browser save or undo must not make a shared goal private, or lose its IDs.
            if before.shared.contains(&id) {
                tree.set("sharedIds", true);
            }
            if let Some(old) = before.goal(&id).filter(|_| !tree["code"].is_truthy()) {
                rules.change("adoptIds", &mut [tree, &mut old.parse::<Json>()?["tree"].clone()])?;
            }
            let last = before.last_numbers.get(&id).copied().unwrap_or(0);
            if last > last_number(tree) {
                tree.set("lastNumber", last);
            }
        }
        assign_short_ids(&mut saved.workspace, &rules)?;
        let goals: Vec<(&Json, String, String)> = tabs(&saved.workspace).iter().map(|tab| (tab, id_of(tab), goal_json(tab))).collect();
        // Older pages can list the same fields in another order.
        let is_same = |id: &str, json: &str| -> Result<bool> {
            let Some(old) = before.goal(id).filter(|_| !force.contains(id)) else { return Ok(false) };
            Ok(old == json || old.parse::<Json>()?.same(&json.parse()?))
        };
        let mut changed = Vec::new();
        for goal in &goals {
            if before.index.is_none() || !is_same(&goal.1, &goal.2)? {
                changed.push(goal);
            }
        }
        for (tab, _, json) in &changed {
            if json.len() > MAX_GOAL_BYTES {
                let title = tab["tree"]["title"].as_text().map(|title| title.slice(0, 80)).unwrap_or_default();
                return Err(Error::new(format!("Goal \"{title}\" exceeds 5 MB. Remove an attachment or split the goal.")));
            }
        }
        let same_order = before.index.as_ref().filter(|_| goals.iter().map(|goal| &goal.1).eq(before.goals.iter().map(|goal| &goal.0)));
        // Nothing changed. A page from an earlier Goaal sends its own IDs on every check, and
        // must not make a new revision each time.
        if same_order.is_some() && changed.is_empty() {
            saved.revision = before.revision;
            return self.clean_up(&saved.workspace);
        }
        let replaced = if before.legacy && before.stored > 0 { self.store.read_stored()? } else { Vec::new() };
        self.backup(before, &saved.workspace, &replaced)?;
        // A full disk or a locked folder must not stop the save itself.
        if before.stored > 0
            && let Err(error) = self.backup_today()
        {
            eprintln!("Could not make the daily backup: {error}");
        }

        let revision = saved.revision;
        let old_entries: HashMap<&str, &GoalEntry> = before.index.iter().flat_map(|index| &index.goals).map(|goal| (goal.id.as_str(), goal)).collect();
        let kept: HashSet<&str> = goals.iter().map(|goal| goal.1.as_str()).collect();
        // The text of the goals that this save removes.
        let mut removed: HashMap<&str, String> = replaced.iter().filter_map(|tab| Some((tab["id"].as_str()?, goal_json(tab)))).collect();
        removed.extend(before.goals.iter().map(|(id, json)| (id.as_str(), json.clone())));
        removed.retain(|id, _| !kept.contains(id));
        let mut deleted: Vec<(String, i64)> = before
            .index
            .iter()
            .flat_map(|index| index.deleted.iter().cloned())
            .filter(|(id, _)| !kept.contains(id.as_str()) && !removed.contains_key(id.as_str()))
            .collect();
        deleted.extend(removed.keys().map(|id| ((*id).to_owned(), revision)));
        deleted.sort_by_key(|(_, revision)| std::cmp::Reverse(*revision));
        deleted.truncate(KEPT_DELETIONS);
        let saved_at = time::now_iso();
        let changed_ids: HashSet<&str> = changed.iter().map(|goal| goal.1.as_str()).collect();
        let entries = goals.iter().map(|(_, id, _)| match old_entries.get(id.as_str()) {
            Some(old) if !changed_ids.contains(id.as_str()) => (*old).clone(),
            old => GoalEntry { id: id.clone(), changed: revision, created: old.map_or(revision, |old| old.created), saved_at: saved_at.clone() },
        });
        let index = GoalIndex { revision, order_changed: same_order.map_or(revision, |index| index.order_changed), goals: entries.collect(), deleted };

        let mut versions = Vec::new();
        for (_, id, json) in changed.iter().filter(|_| archive) {
            // A single-file workspace is backed up as a whole before it is taken over.
            if let (Some(entry), Some(previous)) = (old_entries.get(id.as_str()), before.goal(id))
                && content(previous)? != content(json)?
            {
                versions.push(new_version(id, &entry.saved_at, previous)?);
            }
        }
        lock.check()?;
        // First, so that a deleted goal is never without its file. If the save fails, the next one tidies it.
        for (id, json) in &removed {
            let folder = self.deleted_directory.join(id);
            make_folder(&folder)?;
            write_atomic(&folder.join(GOAL_FILE), json)?;
        }
        // The first save on a computer that never had Goaal 1.4 or older: there is nothing to look for.
        let is_new = before.stored == 0 && !before.legacy && !self.directory.join(GOALS_FOLDER).exists() && !self.directory.join(OLD_CHATS_FILE).exists();
        let changed: Vec<&Json> = changed.iter().map(|goal| goal.0).collect();
        self.store.save(before.stored, &index, &changed, |tables| {
            if is_new {
                tables.set_files_moved()?;
            }
            versions.iter().try_for_each(|version| tables.versions().add(version, KEPT_VERSIONS))
        })?;
        self.clean_up(&saved.workspace)
    }

    /// Runs with every save, also one that changes nothing: what deleted goals left, then old images.
    /// While chats and versions of Goaal 1.4 or older can't all be read, images they may show are kept.
    fn clean_up(&self, workspace: &Json) -> Result<()> {
        let tables = self.store.tables()?;
        if let Err(error) = self.tidy_deleted(workspace, &tables) {
            eprintln!("Could not tidy deleted goals: {error}");
        }
        if tables.files_moved()?
            && let Err(error) = self.attachments.sweep(workspace, || self.deleted_goals(), || tables.versions().images())
        {
            eprintln!("Attachment cleanup failed: {error}");
        }
        Ok(())
    }

    /// Runs `action` while no other Goaal process can save.
    fn locked<T>(&self, action: impl FnOnce(State, Before, &Lock) -> Result<T>) -> Result<T> {
        make_folder(&self.directory)?;
        let lock = Lock::take(&self.store.file, LockOptions::DATA)?;
        let mut state = self.read_state()?;
        if let Some(old) = &state.old {
            let backup = BackupOnce { data_directory: &self.directory, only: None, made: OnceCell::new() };
            self.store.move_json(old, &|| backup.folder())?;
            // Broken chats must not lock people out of their goals; opening the chats reports it.
            if let Err(error) = self.move_files(&state, &backup) {
                eprintln!("{error}");
            }
            state = self.read_state()?;
        }
        let ids = self.goals_to_number(&state);
        if !ids.is_empty() {
            state = self.save_ids(state, &ids, &lock)?;
        }
        let before = Before::new(&state);
        action(state, before, &lock)
    }

    /// A browser that saved from an older revision still succeeds when nobody else changed the
    /// goals it changed.
    fn merge_by_goal(&self, index: &GoalIndex, current: &Json, revision: i64, workspace: &Json, changes: &Changes) -> Result<Option<Json>> {
        let touched: HashSet<&str> = changes.goals.iter().map(String::as_str).collect();
        for id in &touched {
            let changed_at = if tab(current, id).is_some() {
                index.goals.iter().find(|goal| goal.id == *id).map(|goal| goal.changed)
            } else {
                index.deleted.iter().find(|(goal, _)| goal == id).map(|(_, revision)| *revision)
            };
            if changed_at.is_some_and(|changed| changed > revision) {
                return Ok(None);
            }
        }
        if changes.order && index.order_changed > revision {
            return Ok(None);
        }
        let ids = |workspace: &Json| tabs(workspace).iter().map(id_of).collect::<Vec<_>>();
        let (mine, theirs) = (ids(workspace), ids(current));
        let mut order = if changes.order { mine.clone() } else { theirs.clone() };
        if changes.order {
            order.extend(theirs.iter().filter(|id| !mine.contains(id) && !touched.contains(id.as_str())).cloned());
        } else {
            order.extend(mine.iter().filter(|id| !theirs.contains(id) && touched.contains(id.as_str())).cloned());
        }
        let mut seen = HashSet::new();
        order.retain(|id| seen.insert(id.clone()));
        let merged =
            object! { "tabs": order.iter().filter_map(|id| tab(if touched.contains(id.as_str()) { workspace } else { current }, id)).collect::<Json>() };
        Ok(self.is_valid(&merged)?.then_some(merged))
    }

    fn prepare_version(&self, workspace: &Json, id: &str, version: &str) -> Result<Option<Json>> {
        let rules = self.rules()?;
        let Some(saved) = self.store.tables()?.versions().read(id, version)? else { return Ok(None) };
        let original = open_version(&saved)?;
        if original["id"] != *id {
            return Ok(None);
        }
        let mut archived = original.clone();
        let others = || tabs(workspace).iter().filter(|tab| tab["id"] != *id).cloned();
        if !self.is_valid(&object! { "tabs": others().chain([archived.clone()]).collect::<Vec<_>>() })? {
            return Err(Error::new("This version conflicts with the current workspace."));
        }
        // Its tasks get the IDs they have now. A task that was deleted since gets its own back,
        // unless another has it. Links follow the tasks they were written for.
        if let (Some(current), Some(tree)) = (tab(workspace, id).map(|tab| &tab["tree"]), archived.get_mut("tree")) {
            rules.change("adoptIds", &mut [tree, &mut current.clone()])?;
            if current["sharedIds"].is_truthy() {
                tree.set("sharedIds", true);
            }
        }
        let mut restored = object! { "tabs": others().chain([archived]).collect::<Vec<_>>() };
        let changed = assign_short_ids(&mut restored, &rules)?;
        let mut tree = tab(&restored, id).map(|tab| tab["tree"].clone()).unwrap_or_default();
        if changed {
            rules.change("linksToInternalIds", &mut [&mut tree, &mut object! { "tabs": list![original] }])?;
            rules.change("linksToShortIds", &mut [&mut tree, &mut restored])?;
        }
        Ok(Some(tree))
    }

    pub fn enable_shared_ids(&self, id: &str) -> Result<()> {
        self.locked(|state, before, lock| {
            let Some(mut workspace) = state.workspace else { return Ok(()) };
            let Some(tree) = tab_mut(&mut workspace, id).and_then(|tab| tab.get_mut("tree")).filter(|tree| !tree["sharedIds"].is_truthy()) else {
                return Ok(());
            };
            tree.set("sharedIds", true);
            self.write(&mut Saved { revision: state.revision + 1, workspace }, &before, false, &HashSet::new(), lock)
        })
    }

    /// `{"versions"}`, or with a version `{"version", "revision", "tree"}`. None when there is no such goal or version.
    pub fn goal_history(&self, id: &str, version: Option<&str>) -> Result<Option<Json>> {
        self.locked(|state, _, _| {
            let Some(workspace) = state.workspace.filter(|workspace| tab(workspace, id).is_some()) else { return Ok(None) };
            let Some(version) = version else { return Ok(Some(object! { "versions": self.store.tables()?.versions().list(id)? })) };
            Ok(self.prepare_version(&workspace, id, version)?.map(|tree| object! { "version": version, "revision": state.revision, "tree": tree }))
        })
    }

    pub fn restore_goal(&self, id: &str, version: &str, revision: i64) -> Result<Option<Saved>> {
        self.locked(|state, before, lock| {
            let Some(mut workspace) = state.workspace.filter(|workspace| state.revision == revision && tab(workspace, id).is_some()) else { return Ok(None) };
            let Some(tree) = self.prepare_version(&workspace, id, version)? else { return Ok(None) };
            if let Some(goal) = tab_mut(&mut workspace, id) {
                goal.set("tree", tree);
            }
            let mut saved = Saved { revision: revision + 1, workspace };
            self.write(&mut saved, &before, true, &HashSet::new(), lock)?;
            Ok(Some(saved))
        })
    }

    /// Called before every chat operation. Does nothing once everything of Goaal 1.4 or older has moved.
    /// Returns the goals whose chats could not be read.
    pub fn move_old_data(&self) -> Result<HashMap<String, Error>> {
        if self.store.is_old() {
            self.read()?;
        }
        // Without a database: chats of Goaal 1.0, or a backup copied over workspace.json just before the update.
        let is_done = match self.store.existing()? {
            Some(tables) => tables.files_moved()?,
            None => !self.directory.join(OLD_CHATS_FILE).exists() && !(self.store.file.exists() && self.directory.join(GOALS_FOLDER).exists()),
        };
        if is_done {
            return Ok(HashMap::new());
        }
        let backup = BackupOnce { data_directory: &self.directory, only: Some(&[GOALS_FOLDER, DELETED_FOLDER, OLD_CHATS_FILE]), made: OnceCell::new() };
        self.locked(|state, _, _| self.move_files(&state, &backup))
    }

    /// Saves `workspace` when the saved revision is still `revision`, or when `changes` shows that
    /// nobody else changed the same goals.
    pub fn compare_and_swap(&self, revision: i64, workspace: Json, changes: Option<&Changes>) -> Result<Swap> {
        self.locked(|current, before, lock| {
            let mut next = Some(workspace);
            if revision != current.revision {
                next = match (changes, &current.index, &current.workspace, &next) {
                    (Some(changes), Some(index), Some(saved), Some(mine))
                        if revision < current.revision && changes.goals.len() <= 1000 && changes.goals.iter().all(|id| crate::tree::is_safe_name(id)) =>
                    {
                        self.merge_by_goal(index, saved, revision, mine, changes)?
                    }
                    _ => None,
                };
            }
            let Some(workspace) = next else { return Ok(Swap::Conflict(Snapshot { revision: current.revision, workspace: current.workspace })) };
            let mut saved = Saved { revision: current.revision + 1, workspace };
            self.write(&mut saved, &before, true, &HashSet::new(), lock)?;
            Ok(Swap::Saved(saved))
        })
    }

    /// Runs `change` on the saved workspace (an empty one if none) and saves the result. An error saves nothing.
    pub fn update<T, E: std::convert::From<Error>>(&self, change: impl FnOnce(&mut Json) -> std::result::Result<T, E>) -> std::result::Result<T, E> {
        self.update_then(change, |value, _| value)
    }

    /// The same, and `then` sees the workspace as it was saved: with the IDs that new tasks were given.
    pub fn update_then<T, R, E: std::convert::From<Error>>(
        &self,
        change: impl FnOnce(&mut Json) -> std::result::Result<T, E>,
        then: impl FnOnce(T, &Json) -> R,
    ) -> std::result::Result<R, E> {
        let done = self.locked(|current, before, lock| {
            let mut workspace = current.workspace.unwrap_or_else(|| object! { "tabs": Json::List(Vec::new()) });
            match change(&mut workspace) {
                Ok(value) => {
                    let mut saved = Saved { revision: current.revision + 1, workspace };
                    self.write(&mut saved, &before, true, &HashSet::new(), lock)?;
                    Ok(Ok(then(value, &saved.workspace)))
                }
                Err(error) => Ok(Err(error)),
            }
        });
        done.map_err(E::from)?
    }
}
