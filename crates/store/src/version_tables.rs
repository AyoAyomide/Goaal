//! Earlier versions of goals, one row each. The goal itself is compressed JSON.
//! No link to the goals table: a deleted goal keeps its history, in case it comes back.
use std::collections::HashSet;

use goaal_base::{Json, object};
use rusqlite::params;

use crate::{Database, Result};

pub struct NewVersion {
    pub goal_id: String,
    pub id: String,
    pub title: String,
    pub saved_at: String,
    pub tasks: i64,
    pub images: Vec<String>,
    pub goal: Vec<u8>,
}

pub struct VersionTables<'a>(pub(crate) &'a Database);

impl VersionTables<'_> {
    /// Newest first, as `{"id", "title", "savedAt", "tasks"}`.
    pub fn list(&self, goal_id: &str) -> Result<Vec<Json>> {
        Ok(self.0.all("SELECT id, title, saved_at, tasks FROM versions WHERE goal_id = ? ORDER BY saved_at DESC, number DESC", [goal_id], |row| {
            Ok(object! { "id": row.get::<_, String>(0)?, "title": row.get::<_, String>(1)?, "savedAt": row.get::<_, String>(2)?, "tasks": row.get::<_, i64>(3)? })
        })?)
    }

    pub fn read(&self, goal_id: &str, id: &str) -> Result<Option<Vec<u8>>> {
        Ok(self.0.first("SELECT goal FROM versions WHERE goal_id = ? AND id = ?", [goal_id, id], |row| row.get(0))?)
    }

    /// The images that any version of any goal shows.
    pub fn images(&self) -> Result<HashSet<String>> {
        let mut images = HashSet::new();
        for list in self.0.all("SELECT images FROM versions WHERE images <> '[]'", [], |row| row.get::<_, String>(0))? {
            images.extend(list.parse::<Json>()?.items().iter().filter_map(Json::as_str).map(str::to_owned));
        }
        Ok(images)
    }

    /// Adds a version and removes the oldest ones over `kept`. One that is there already is left alone.
    pub fn add(&self, version: &NewVersion, kept: usize) -> Result<()> {
        let NewVersion { goal_id, id, title, saved_at, tasks, images, goal } = version;
        let images = Json::from(images.iter().collect::<Vec<_>>()).to_string();
        self.0.run(
            "INSERT OR IGNORE INTO versions (goal_id, id, title, saved_at, tasks, images, goal) VALUES (?, ?, ?, ?, ?, ?, ?)",
            params![goal_id, id, title, saved_at, tasks, images, goal],
        )?;
        Ok(self.0.run(
            "DELETE FROM versions WHERE goal_id = ? AND number NOT IN (SELECT number FROM versions WHERE goal_id = ? ORDER BY saved_at DESC, number DESC LIMIT ?)",
            params![goal_id, goal_id, kept as i64],
        )?)
    }

    pub fn remove_goal(&self, goal_id: &str) -> Result<()> {
        Ok(self.0.run("DELETE FROM versions WHERE goal_id = ?", [goal_id])?)
    }
}
