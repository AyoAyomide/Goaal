//! Where goals are saved: goaal.db, a SQLite file (see tables.rs). Goals saved by Goaal 1.4 or
//! older, as JSON files, are moved into it once. Callers that write hold the workspace lock.
//!
//! workspace.json stays as a small marker. It names this layout, so that older versions stop and
//! ask for an update, and its file time changes with every save, so that listeners notice.
use std::cell::RefCell;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use goaal_base::{Json, object, time};

use crate::files::{identity, modified, remove, rename, temporary, touch, write_atomic};
use crate::goal_tables::{GoalEntry, GoalIndex};
use crate::layout_move::{GOAL_FILE, GOALS_FOLDER};
use crate::tree::is_safe_id;
use crate::{Error, Result, Tables};

const INDEX_FORMAT: &str = "goaal-workspace-index";
pub(crate) const GOAL_FORMAT: &str = "goaal-goal";
const DATABASE_FILE: &str = "goaal.db";
/// 1: goals/<goal-id>.json (Goaal 1.0). 2: goals/<goal-id>/goal.json. 3: goaal.db.
const LAYOUT_VERSION: i64 = 3;
/// Goaal 1.0 knows no layout numbers, but refuses an index without a list of goals.
const MARKER: &str = "{\n  \"format\": \"goaal-workspace-index\",\n  \"version\": 3,\n  \"database\": \"goaal.db\"\n}\n";

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum From {
    /// Nothing saved yet.
    None,
    Database,
    /// Goaal 1.4 or older files.
    Json,
    /// One workspace.json with everything, such as a backup copied back; it replaces what is in the
    /// database on the next save.
    Single,
}

pub(crate) struct StoredGoals {
    pub from: From,
    pub revision: i64,
    /// The revision in the database, which the next save replaces.
    pub stored: i64,
    /// Not checked yet.
    pub tabs: Vec<Json>,
    pub index: Option<GoalIndex>,
}

impl StoredGoals {
    const NONE: Self = Self { from: From::None, revision: 0, stored: 0, tabs: Vec::new(), index: None };
}

struct Open {
    tables: Rc<Tables>,
    identity: Option<(u64, u64)>,
}

pub(crate) struct GoalStore {
    /// workspace.json.
    pub file: PathBuf,
    pub database_path: PathBuf,
    goals_directory: PathBuf,
    /// Kept open between calls, and opened again when the file was replaced.
    open: RefCell<Option<Open>>,
}

fn revision(value: &Json) -> Option<i64> {
    value.as_integer().filter(|number| *number >= 0)
}

impl GoalStore {
    pub fn new(data_directory: &Path) -> Self {
        Self {
            file: data_directory.join("workspace.json"),
            database_path: data_directory.join(DATABASE_FILE),
            goals_directory: data_directory.join(GOALS_FOLDER),
            open: RefCell::new(None),
        }
    }

    fn invalid(&self) -> Error {
        Error::new(format!("Invalid workspace file: {}. Restore a valid backup from the backups folder before saving.", self.file.display()))
    }

    pub fn tables(&self) -> Result<Rc<Tables>> {
        let mut open = self.open.borrow_mut();
        if let Some(open) = open.as_ref().filter(|open| open.identity.is_some() && open.identity == identity(&self.database_path)) {
            return Ok(Rc::clone(&open.tables));
        }
        *open = None;
        let tables = Rc::new(Tables::open(&self.database_path)?);
        *open = Some(Open { tables: Rc::clone(&tables), identity: identity(&self.database_path) });
        Ok(tables)
    }

    /// None until something is saved: opening a missing database would make an empty one.
    pub fn existing(&self) -> Result<Option<Rc<Tables>>> {
        self.database_path.exists().then(|| self.tables()).transpose()
    }

    pub fn close(&self) {
        self.open.borrow_mut().take();
    }

    fn read_database(&self) -> Result<StoredGoals> {
        let (index, tabs) = self.tables()?.read()?;
        Ok(if index.revision == 0 {
            StoredGoals::NONE
        } else {
            StoredGoals { from: From::Database, revision: index.revision, stored: index.revision, tabs, index: Some(index) }
        })
    }

    /// Goals saved by Goaal 1.4 or older.
    fn read_json(&self, saved: &Json) -> Result<StoredGoals> {
        let index = self.old_index(saved).ok_or_else(|| self.invalid())?;
        let mut goals = Vec::new();
        let mut tabs = Vec::new();
        for goal in index.goals {
            let path = if saved["version"].as_integer() == Some(2) {
                self.goals_directory.join(&goal.id).join(GOAL_FILE)
            } else {
                self.goals_directory.join(format!("{}.json", goal.id))
            };
            let invalid = |what: &str| Error::new(format!("{what} goal file: {}. Restore a backup from the backups folder before saving.", path.display()));
            let bytes = fs::read(&path).map_err(|error| if error.kind() == ErrorKind::NotFound { invalid("Missing") } else { error.into() })?;
            let mut saved: Json = String::from_utf8_lossy(&bytes).parse().map_err(|_| invalid("Invalid"))?;
            if saved["format"] != *GOAL_FORMAT || saved["id"] != *goal.id {
                return Err(invalid("Invalid"));
            }
            tabs.push(object! { "id": &goal.id, "tree"?: saved.remove("tree") });
            goals.push(GoalEntry { saved_at: time::iso(time::millis(modified(&path)?)), ..goal });
        }
        Ok(StoredGoals { from: From::Json, revision: index.revision, stored: 0, tabs, index: Some(GoalIndex { goals, ..index }) })
    }

    fn old_index(&self, saved: &Json) -> Option<GoalIndex> {
        let goals = saved["goals"].as_list().filter(|goals| goals.len() <= 500)?.iter().map(|goal| {
            let id = goal["id"].as_str().filter(|_| is_safe_id(&goal["id"]))?;
            Some(GoalEntry { id: id.to_owned(), changed: revision(&goal["changed"])?, created: revision(&goal["created"])?, saved_at: String::new() })
        });
        // An old list of deleted goals may also be an empty JSON list.
        let deleted = match &saved["deleted"] {
            Json::Object(deleted) => deleted.iter().map(|(id, number)| Some((id.as_str()?.to_owned(), revision(number)?))).collect::<Option<_>>()?,
            Json::List(deleted) if deleted.is_empty() => Vec::new(),
            _ => return None,
        };
        Some(GoalIndex {
            revision: revision(&saved["revision"])?,
            order_changed: revision(&saved["orderChanged"])?,
            goals: goals.collect::<Option<_>>()?,
            deleted,
        })
    }

    pub fn read(&self) -> Result<StoredGoals> {
        let bytes = match fs::read(&self.file) {
            // The marker is written after the first save, so a crash in between leaves only the database.
            Err(error) if error.kind() == ErrorKind::NotFound => return if self.database_path.exists() { self.read_database() } else { Ok(StoredGoals::NONE) },
            bytes => bytes?,
        };
        if bytes == MARKER.as_bytes() && self.database_path.exists() {
            return self.read_database();
        }
        let mut saved: Json = String::from_utf8_lossy(&bytes).parse().map_err(|_| self.invalid())?;
        if saved["format"] == *INDEX_FORMAT {
            let version = saved["version"].as_number();
            if version.is_some_and(|version| version > LAYOUT_VERSION as f64) {
                return Err(Error::new("These goals were saved by a newer Goaal. Update Goaal to open them."));
            }
            if version != Some(LAYOUT_VERSION as f64) {
                return self.read_json(&saved);
            }
            // Opening a missing file would make an empty one, and all goals would seem gone.
            if !self.database_path.exists() {
                return Err(Error::new(format!("Missing database: {}. Restore a backup from the backups folder before saving.", self.database_path.display())));
            }
            return self.read_database();
        }
        let saved_revision = revision(&saved["revision"]).ok_or_else(|| self.invalid())?;
        let Some(Json::List(tabs)) = saved.get_mut("workspace").and_then(|workspace| workspace.remove("tabs")) else { return Err(self.invalid()) };
        let stored = if self.database_path.exists() { self.tables()?.revision()? } else { 0 };
        // Later than anything saved so far, so that open pages notice the restored goals.
        let revision = if stored > 0 { saved_revision.max(stored + 1) } else { saved_revision };
        Ok(StoredGoals { from: From::Single, revision, stored, tabs, index: None })
    }

    fn is_marked(&self) -> bool {
        fs::read(&self.file).is_ok_and(|bytes| bytes == MARKER.as_bytes())
    }

    /// Whether a task has this short ID now, without reading the goals. Also false when that is not
    /// certain, such as for goals that are not in the database.
    pub fn has_short_id(&self, short_id: &str) -> Result<bool> {
        if !self.is_marked() || !self.database_path.exists() {
            return Ok(false);
        }
        Ok(self.tables()?.database().first("SELECT 1 FROM tasks WHERE short_id = ? LIMIT 1", [short_id], |_| Ok(()))?.is_some())
    }

    fn mark(&self) -> Result<()> {
        if self.is_marked() {
            touch(&self.file)?;
        } else {
            write_atomic(&self.file, MARKER)?;
        }
        Ok(())
    }

    /// Whether the goals are still in the JSON files of Goaal 1.4 or older.
    pub fn is_old(&self) -> bool {
        let saved: Json = fs::read_to_string(&self.file).ok().and_then(|text| text.parse().ok()).unwrap_or_default();
        saved["format"] == *INDEX_FORMAT && saved["version"].as_number().is_some_and(|version| version < LAYOUT_VERSION as f64)
    }

    /// What the database holds now, also when a backup was copied over workspace.json.
    pub fn read_stored(&self) -> Result<Vec<Json>> {
        Ok(if self.database_path.exists() { self.tables()?.read()?.1 } else { Vec::new() })
    }

    /// `also` is saved in the same step.
    pub fn save(&self, stored: i64, index: &GoalIndex, changed: &[&Json], also: impl FnOnce(&Tables) -> Result<()>) -> Result<()> {
        let tables = self.tables()?;
        tables.save(stored, index, changed, || also(&tables))?;
        self.mark()
    }

    /// Moves the goals of Goaal 1.4 or older into the database. `goals` was read under the same lock, and
    /// `backup` copies the data folder. The marker is what switches over: until it is written, the
    /// JSON files are the goals, and the next start begins again.
    pub fn move_json(&self, goals: &StoredGoals, backup: &dyn Fn() -> Result<PathBuf>) -> Result<()> {
        let folder = backup()?;
        let temporary = temporary(&self.database_path);
        let leftovers = |path: &Path| -> std::io::Result<()> {
            for end in ["", "-wal", "-shm"] {
                let mut name = path.as_os_str().to_owned();
                name.push(end);
                remove(Path::new(&name))?;
            }
            Ok(())
        };
        let copied = (|| {
            let index = goals.index.clone().ok_or_else(|| self.invalid())?;
            {
                let copy = Tables::open(&temporary)?;
                // An empty database is at revision 0.
                let next = GoalIndex { revision: index.revision.max(1), ..index };
                copy.save(0, &next, &goals.tabs.iter().collect::<Vec<_>>(), || Ok(()))?;
                let (mut moved_index, moved) = copy.read()?;
                let mut expected = next;
                moved_index.deleted.sort();
                expected.deleted.sort();
                if moved != goals.tabs || moved_index != expected {
                    return Err(Error::new("Could not move the goals to the new database: the copy is not the same. Nothing was changed."));
                }
            }
            self.close();
            leftovers(&self.database_path)?;
            Ok(rename(&temporary, &self.database_path)?)
        })();
        let cleaned = leftovers(&temporary);
        if copied.is_err() {
            // Nothing has changed, and the next read tries again: without this, each try would leave a full copy.
            let _ = fs::remove_dir_all(folder);
        }
        copied?;
        cleaned?;
        self.mark()
    }
}
