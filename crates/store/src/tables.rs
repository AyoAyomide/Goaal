//! Everything in goaal.db: goals and tasks, the work and chats on them, and earlier versions.
use std::path::{Path, PathBuf};

use goaal_base::Json;

use crate::goal_tables::{GoalIndex, GoalTables};
use crate::version_tables::VersionTables;
use crate::{Access, Database, Error, Result};

const SCHEMA_VERSION: i64 = 1;
/// Word for word the tables that the TypeScript version makes.
const SCHEMA: &str = include_str!("schema.sql");

pub struct Tables {
    database: Database,
    path: PathBuf,
}

impl Tables {
    pub fn open(path: &Path) -> Result<Self> {
        let database = Database::open(path)?;
        let version = || Ok::<_, Error>(database.first("PRAGMA user_version", [], |row| row.get::<_, i64>(0))?.unwrap_or(0));
        if version()? != SCHEMA_VERSION {
            // Two processes can start together: look again once this one holds the lock.
            database.transaction(Access::Write, || match version()? {
                SCHEMA_VERSION => Ok(()),
                newer if newer > SCHEMA_VERSION => Err(Error::new("These goals were saved by a newer Goaal. Update Goaal to open them.")),
                _ => Ok(database.exec(&format!("{SCHEMA}PRAGMA user_version = {SCHEMA_VERSION};"))?),
            })?;
        }
        Ok(Self { database, path: path.to_owned() })
    }

    pub fn database(&self) -> &Database {
        &self.database
    }

    fn goals(&self) -> GoalTables<'_> {
        GoalTables { database: &self.database, path: &self.path }
    }

    pub fn versions(&self) -> VersionTables<'_> {
        VersionTables(&self.database)
    }

    pub fn read(&self) -> Result<(GoalIndex, Vec<Json>)> {
        self.goals().read()
    }

    pub fn revision(&self) -> Result<i64> {
        self.goals().revision()
    }

    pub(crate) fn save(&self, expected: i64, index: &GoalIndex, changed: &[&Json], also: impl FnOnce() -> Result<()>) -> Result<()> {
        self.goals().save(expected, index, changed, also)
    }

    /// Whether everything Goaal 1.4 or older kept in files is here too (see layout_move.rs).
    pub fn files_moved(&self) -> Result<bool> {
        Ok(self.database.first("SELECT files_moved FROM workspace", [], |row| row.get::<_, i64>(0))? == Some(1))
    }

    pub fn set_files_moved(&self) -> Result<()> {
        Ok(self.database.run("UPDATE workspace SET files_moved = 1", [])?)
    }

    /// Goals that have chats or versions here but are not saved.
    pub fn deleted_goal_ids(&self) -> Result<Vec<String>> {
        Ok(self.database.all("SELECT goal_id AS id FROM goal_chats UNION SELECT goal_id FROM versions EXCEPT SELECT id FROM goals", [], |row| row.get(0))?)
    }

    pub fn forget_goal(&self, goal_id: &str) -> Result<()> {
        self.database.transaction(Access::Write, || {
            for table in ["work", "messages", "goal_chats"] {
                self.database.run(&format!("DELETE FROM {table} WHERE goal_id = ?"), [goal_id])?;
            }
            self.versions().remove_goal(goal_id)
        })
    }

    /// Writes a complete copy to a new file.
    pub fn copy_to(&self, path: &Path) -> Result<()> {
        // SQLite keeps the rights of a file that is there, but it has to be empty.
        crate::files::private_file().write(true).create_new(true).open(path)?;
        let path = path.to_str().ok_or_else(|| Error::new("The backup folder has a name that SQLite can't use."))?;
        Ok(self.database.run("VACUUM INTO ?", [path])?)
    }
}
