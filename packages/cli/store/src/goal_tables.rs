//! Goals and tasks in SQLite: one row per goal, per task and per attachment, so that a small
//! edit writes a few rows and not the whole goal. A goal comes back exactly as it was saved: also
//! fields this version of Goaal doesn't know, and the order of the fields. The web app compares
//! goals as text, so another order would look like an edit by someone else.
use std::collections::{HashMap, HashSet};
use std::path::Path;

use goaal_base::{Json, Object, Text, object};
use rusqlite::types::Value;
use rusqlite::{Row, params, params_from_iter};

use crate::tree::children;
use crate::{Access, Database, Error, Result};

/// The revisions that last changed and created a goal, and when it was last saved.
#[derive(Debug, Clone, PartialEq)]
pub struct GoalEntry {
    pub id: String,
    pub changed: i64,
    pub created: i64,
    pub saved_at: String,
}

/// The order of the goals, and the revisions used to merge saves made at the same time.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct GoalIndex {
    pub revision: i64,
    pub order_changed: i64,
    pub goals: Vec<GoalEntry>,
    /// Deleted goal ID and the revision that deleted it.
    pub deleted: Vec<(String, i64)>,
}

/// Task field and its column.
const TEXTS: [(&str, &str); 7] = [
    ("title", "title"),
    ("notes", "notes"),
    ("deadline", "deadline"),
    ("assignee", "assignee"),
    ("review", "review"),
    ("shortId", "short_id"),
    ("code", "code"),
];
const FLAGS: [&str; 2] = ["completed", "collapsed"];
const COLUMNS: &str = "id, parent_id, position, title, notes, deadline, assignee, review, short_id, code, completed, collapsed, number, workers, fields, extra";

#[derive(PartialEq)]
struct TaskRow {
    id: String,
    parent_id: Option<String>,
    position: i64,
    texts: [Option<String>; TEXTS.len()],
    flags: [Option<i64>; FLAGS.len()],
    number: Option<i64>,
    workers: Option<String>,
    fields: String,
    extra: Option<String>,
}

#[derive(PartialEq)]
struct FileRow {
    task_id: String,
    position: i64,
    sha256: Option<String>,
    content: Option<String>,
    details: String,
}

/// SQLite text can't hold half an emoji (a title cut in the middle of one), and may stop at a zero
/// character. JSON can hold both.
fn plain(value: &Json) -> Option<String> {
    value.as_text().filter(|text| text.is_plain()).and_then(Text::as_str).map(str::to_owned)
}

/// Values that fit their column go there. Any other goes to `extra`, which wins when reading.
/// `fields` lists the fields the task has, in their order, which also tells an empty one from a
/// missing one.
fn to_row(node: &Json, parent_id: Option<&str>, position: usize) -> Result<TaskRow> {
    let fields = node.as_object().ok_or_else(|| Error::new("A task is not an object."))?;
    let id = node["id"].as_str().ok_or_else(|| Error::new("A task has no ID."))?.to_owned();
    let mut left = Object::new();
    let mut row = TaskRow {
        id,
        parent_id: parent_id.map(str::to_owned),
        position: position as i64,
        texts: Default::default(),
        flags: Default::default(),
        number: None,
        workers: None,
        fields: fields.keys().map(Json::from).collect::<Json>().to_string(),
        extra: None,
    };
    for (name, value) in fields.iter() {
        let field_name = name;
        let name = name.as_str().unwrap_or_default();
        let fits = if let Some(place) = TEXTS.iter().position(|(field, _)| *field == name) {
            row.texts[place] = plain(value);
            row.texts[place].is_some() || (name == "deadline" && value.is_null())
        } else if let Some(place) = FLAGS.iter().position(|field| *field == name) {
            row.flags[place] = value.as_bool().map(i64::from);
            row.flags[place].is_some()
        } else if name == "number" {
            row.number = value.as_integer();
            row.number.is_some()
        } else if name == "workers" {
            row.workers = value.as_list().map(|_| value.to_string());
            row.workers.is_some()
        } else {
            matches!(name, "id" | "children" | "attachments")
        };
        if !fits {
            left.set(field_name, value);
        }
    }
    row.texts[0].get_or_insert_default();
    row.extra = (!left.is_empty()).then(|| Json::Object(left).to_string());
    Ok(row)
}

fn to_node(row: TaskRow, children: Vec<Json>, attachments: Vec<Json>) -> Result<Json> {
    let mut extra: Json = row.extra.map_or(Ok(Json::Null), |text| text.parse())?;
    let mut texts = row.texts;
    let mut children = Some(Json::List(children));
    let mut attachments = Some(Json::List(attachments));
    let Json::List(names) = row.fields.parse()? else { return Err(Error::new("A task has no list of fields.")) };
    let mut node = Object::new();
    for name in names {
        let Json::Text(name) = name else { continue };
        let key = name.as_str().unwrap_or_default();
        let value = if let Some(value) = extra.as_object_mut().and_then(|extra| extra.take(&name)) {
            value
        } else if let Some(place) = TEXTS.iter().position(|(field, _)| *field == key) {
            texts[place].take().into()
        } else if let Some(place) = FLAGS.iter().position(|field| *field == key) {
            row.flags[place].map(|flag| flag != 0).into()
        } else {
            match key {
                "id" => Json::from(&row.id),
                "number" => row.number.into(),
                "workers" => row.workers.as_ref().map_or(Ok(Json::Null), |text| text.parse())?,
                "children" => children.take().unwrap_or_default(),
                "attachments" => attachments.take().unwrap_or_default(),
                _ => continue,
            }
        };
        node.set(name, value);
    }
    Ok(Json::Object(node))
}

/// The text of a file is kept apart from its details, so that a list of files doesn't read it.
/// The details hold a null in its place, to keep the order of the fields.
fn to_file_row(task_id: &str, position: usize, attachment: &Json) -> FileRow {
    let (sha256, content) = (plain(&attachment["sha256"]), plain(&attachment["content"]));
    let details = attachment.as_object().into_iter().flat_map(|fields| fields.iter()).map(|(name, value)| {
        let is_apart = (*name == "sha256" && sha256.is_some()) || (*name == "content" && content.is_some());
        (name, if is_apart { Json::Null } else { value.clone() })
    });
    FileRow { details: Json::Object(details.collect()).to_string(), task_id: task_id.to_owned(), position: position as i64, sha256, content }
}

fn to_attachment(row: FileRow) -> Result<Json> {
    let mut attachment: Json = row.details.parse()?;
    if let Some(sha256) = row.sha256 {
        attachment.set("sha256", sha256);
    }
    if let Some(mut content) = row.content {
        // The Bun program of Goaal 1.5.0 dropped a byte order mark at the start of a text file, but
        // saved the right size: exactly those 3 bytes are missing. The next save repairs the row.
        if attachment["encoding"] == "utf8" && attachment["size"].as_integer() == Some(content.len() as i64 + 3) {
            content.insert(0, '\u{feff}');
        }
        attachment.set("content", content);
    }
    Ok(attachment)
}

fn read_task(row: &Row<'_>) -> rusqlite::Result<TaskRow> {
    let mut texts: [Option<String>; TEXTS.len()] = Default::default();
    for (place, text) in texts.iter_mut().enumerate() {
        *text = row.get(3 + place)?;
    }
    Ok(TaskRow {
        id: row.get(0)?,
        parent_id: row.get(1)?,
        position: row.get(2)?,
        texts,
        flags: [row.get(10)?, row.get(11)?],
        number: row.get(12)?,
        workers: row.get(13)?,
        fields: row.get(14)?,
        extra: row.get(15)?,
    })
}

fn read_file(row: &Row<'_>) -> rusqlite::Result<FileRow> {
    Ok(FileRow { task_id: row.get(0)?, position: row.get(1)?, sha256: row.get(2)?, content: row.get(3)?, details: row.get(4)? })
}

pub(crate) struct GoalTables<'a> {
    pub database: &'a Database,
    pub path: &'a Path,
}

impl GoalTables<'_> {
    pub fn revision(&self) -> Result<i64> {
        Ok(self.workspace_row()?.0)
    }

    fn workspace_row(&self) -> Result<(i64, i64)> {
        self.database
            .first("SELECT revision, order_changed FROM workspace", [], |row| Ok((row.get(0)?, row.get(1)?)))?
            .ok_or_else(|| Error::new("The database has no workspace."))
    }

    fn deleted(&self) -> Result<Vec<(String, i64)>> {
        Ok(self.database.all("SELECT id, revision FROM deleted_goals", [], |row| Ok((row.get(0)?, row.get(1)?)))?)
    }

    /// All goals, as `{"id", "tree"}`.
    pub fn read(&self) -> Result<(GoalIndex, Vec<Json>)> {
        self.database.transaction(Access::Read, || {
            let (revision, order_changed) = self.workspace_row()?;
            let goals = self.database.all("SELECT id, changed, created, saved_at FROM goals ORDER BY position", [], |row| {
                Ok(GoalEntry { id: row.get(0)?, changed: row.get(1)?, created: row.get(2)?, saved_at: row.get(3)? })
            })?;
            let tabs = goals.iter().map(|goal| self.read_goal(&goal.id)).collect::<Result<_>>()?;
            Ok((GoalIndex { revision, order_changed, goals, deleted: self.deleted()? }, tabs))
        })
    }

    fn read_goal(&self, id: &str) -> Result<Json> {
        type Files = HashMap<String, Vec<FileRow>>;
        type Tasks = HashMap<Option<String>, Vec<TaskRow>>;
        fn build(row: TaskRow, tasks: &mut Tasks, files: &mut Files) -> Result<Json> {
            let key = Some(row.id.clone());
            let children = tasks.remove(&key).unwrap_or_default().into_iter().map(|child| build(child, tasks, files)).collect::<Result<_>>()?;
            let attachments = files.remove(&row.id).unwrap_or_default().into_iter().map(to_attachment).collect::<Result<_>>()?;
            to_node(row, children, attachments)
        }
        let mut files = Files::new();
        for file in
            self.database.all("SELECT task_id, position, sha256, content, details FROM attachments WHERE goal_id = ? ORDER BY position", [id], read_file)?
        {
            files.entry(file.task_id.clone()).or_default().push(file);
        }
        let mut tasks = Tasks::new();
        for task in self.database.all(&format!("SELECT {COLUMNS} FROM tasks WHERE goal_id = ? ORDER BY position"), [id], read_task)? {
            tasks.entry(task.parent_id.clone()).or_default().push(task);
        }
        let mut roots = tasks.remove(&None).unwrap_or_default();
        let (Some(root), true) = (roots.pop(), roots.is_empty()) else {
            return Err(Error::new(format!("Goal {id} is damaged in {}. Restore a backup from the backups folder before saving.", self.path.display())));
        };
        Ok(object! { "id": id, "tree": build(root, &mut tasks, &mut files)? })
    }

    /// Saves the index and the goals that changed, or nothing at all. Goals missing from the index
    /// are removed. Refused when the saved revision is no longer `expected`. Every save needs a higher
    /// revision: with the same one, another process could not tell that its copy is old.
    /// `also` runs in the same step.
    pub fn save(&self, expected: i64, index: &GoalIndex, changed: &[&Json], also: impl FnOnce() -> Result<()>) -> Result<()> {
        let database = self.database;
        database.transaction(Access::Write, || {
            if self.revision()? != expected {
                return Err(Error::new("The goals were changed by another Goaal process. Read them again before saving."));
            }
            if index.revision <= expected {
                return Err(Error::new("A save needs a higher revision than the one before."));
            }
            let keep: HashSet<&str> = index.goals.iter().map(|goal| goal.id.as_str()).collect();
            for id in database.all("SELECT id FROM goals", [], |row| row.get::<_, String>(0))? {
                if !keep.contains(id.as_str()) {
                    database.run("DELETE FROM goals WHERE id = ?", [id])?;
                }
            }
            for (position, goal) in index.goals.iter().enumerate() {
                database.run(
                    "INSERT INTO goals (id, position, changed, created, saved_at) VALUES (?, ?, ?, ?, ?)
                     ON CONFLICT (id) DO UPDATE SET position = excluded.position, changed = excluded.changed, created = excluded.created, saved_at = excluded.saved_at
                     WHERE (position, changed, created, saved_at) IS NOT (excluded.position, excluded.changed, excluded.created, excluded.saved_at)",
                    params![goal.id, position as i64, goal.changed, goal.created, goal.saved_at],
                )?;
            }
            for tab in changed {
                self.save_goal(tab)?;
            }
            // One goal without tasks would make the whole workspace unreadable.
            let empty = database.first("SELECT id FROM goals WHERE NOT EXISTS (SELECT 1 FROM tasks WHERE goal_id = goals.id AND parent_id IS NULL)", [], |row| row.get::<_, String>(0))?;
            if let Some(id) = empty {
                return Err(Error::new(format!("Goal {id} is new, but its tasks were not given.")));
            }
            let old: HashMap<String, i64> = self.deleted()?.into_iter().collect();
            let new: HashMap<&str, i64> = index.deleted.iter().map(|(id, revision)| (id.as_str(), *revision)).collect();
            for id in old.keys().filter(|id| !new.contains_key(id.as_str())) {
                database.run("DELETE FROM deleted_goals WHERE id = ?", [id])?;
            }
            for (id, revision) in index.deleted.iter().filter(|(id, revision)| old.get(id) != Some(revision)) {
                database.run("INSERT OR REPLACE INTO deleted_goals (id, revision) VALUES (?, ?)", params![id, revision])?;
            }
            database.run("UPDATE workspace SET revision = ?, order_changed = ?", params![index.revision, index.order_changed])?;
            also()
        })
    }

    /// Writes only the rows that differ from the saved ones.
    fn save_goal(&self, tab: &Json) -> Result<()> {
        struct Saved {
            tasks: HashMap<String, TaskRow>,
            files: HashMap<(String, i64), FileRow>,
        }
        fn save(database: &Database, goal_id: &str, node: &Json, parent_id: Option<&str>, position: usize, old: &mut Saved) -> Result<()> {
            let row = to_row(node, parent_id, position)?;
            if old.tasks.remove(&row.id).as_ref() != Some(&row) {
                write_task(database, goal_id, row)?;
            }
            let id = node["id"].as_str().unwrap_or_default();
            for (index, attachment) in node["attachments"].items().iter().enumerate() {
                let file = to_file_row(id, index, attachment);
                if old.files.remove(&(file.task_id.clone(), file.position)).as_ref() != Some(&file) {
                    database.run(
                        "INSERT INTO attachments (goal_id, task_id, position, sha256, content, details) VALUES (?, ?, ?, ?, ?, ?)
                         ON CONFLICT (goal_id, task_id, position) DO UPDATE SET sha256 = excluded.sha256, content = excluded.content, details = excluded.details",
                        params![goal_id, file.task_id, file.position, file.sha256, file.content, file.details],
                    )?;
                }
            }
            for (index, child) in children(node).iter().enumerate() {
                save(database, goal_id, child, Some(id), index, old)?;
            }
            Ok(())
        }
        let database = self.database;
        let goal_id = tab["id"].as_str().ok_or_else(|| Error::new("A goal has no ID."))?;
        let tasks = database.all(&format!("SELECT {COLUMNS} FROM tasks WHERE goal_id = ?"), [goal_id], read_task)?;
        let files = database.all("SELECT task_id, position, sha256, content, details FROM attachments WHERE goal_id = ?", [goal_id], read_file)?;
        let mut old = Saved {
            tasks: tasks.into_iter().map(|row| (row.id.clone(), row)).collect(),
            files: files.into_iter().map(|row| ((row.task_id.clone(), row.position), row)).collect(),
        };
        save(database, goal_id, &tab["tree"], None, 0, &mut old)?;
        // What is left is no longer in the goal.
        for (task_id, position) in old.files.into_keys() {
            database.run("DELETE FROM attachments WHERE goal_id = ? AND task_id = ? AND position = ?", params![goal_id, task_id, position])?;
        }
        for id in old.tasks.into_keys() {
            database.run("DELETE FROM tasks WHERE goal_id = ? AND id = ?", [goal_id, &id])?;
        }
        Ok(())
    }
}

fn write_task(database: &Database, goal_id: &str, row: TaskRow) -> Result<()> {
    let mut values: Vec<Value> = vec![goal_id.to_owned().into(), row.id.into(), row.parent_id.into(), row.position.into()];
    values.extend(row.texts.into_iter().map(Value::from));
    values.extend(row.flags.into_iter().map(Value::from));
    values.extend([row.number.into(), row.workers.into(), row.fields.into(), row.extra.into()]);
    let updates: Vec<String> = COLUMNS.split(", ").skip(1).map(|column| format!("{column} = excluded.{column}")).collect();
    let sql = format!(
        "INSERT INTO tasks (goal_id, {COLUMNS}) VALUES (?{}) ON CONFLICT (goal_id, id) DO UPDATE SET {}",
        ", ?".repeat(values.len() - 1),
        updates.join(", ")
    );
    Ok(database.run(&sql, params_from_iter(values))?)
}
