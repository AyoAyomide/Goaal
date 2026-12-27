//! Moves what Goaal 1.4 or older kept in files next to its goals into the database.
//! NOT PORTED YET: packages/core/src/models/layout-move.ts. Until then old files are refused, not lost.
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use crate::{Error, Result, Tables};

/// Every goal's chats, up to Goaal 1.0.
pub(crate) const OLD_CHATS_FILE: &str = "chats.json";
pub(crate) const GOAL_FILE: &str = "goal.json";
pub(crate) const GOALS_FOLDER: &str = "goals";
pub(crate) const DELETED_FOLDER: &str = "deleted";

/// `only` names what to copy; without it, everything. Returns the folder of the backup.
pub(crate) fn backup_data_folder(_data_directory: &Path, _only: Option<&[&str]>) -> Result<PathBuf> {
    Err(Error::new("This version can't move goals of Goaal 1.4 or older yet. Nothing was changed."))
}

pub(crate) struct OldFiles<'a> {
    pub data_directory: &'a Path,
    /// The goals that are saved now. Any other goal was deleted.
    pub saved: HashSet<String>,
    pub tables: &'a Tables,
    /// Called only when there is something to move, before any file goes. Returns the backup's folder.
    pub backup: &'a dyn Fn() -> Result<PathBuf>,
}

/// Returns the goals whose chats could not be read. Their files stay where they are.
pub(crate) fn move_old_files(old: &OldFiles<'_>) -> Result<HashMap<String, Error>> {
    let _ = (old.data_directory, &old.saved, old.tables);
    (old.backup)()?;
    Ok(HashMap::new())
}
