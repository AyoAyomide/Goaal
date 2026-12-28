//! The work on tasks, and what was said about them:
//!   work         one row per task that an agent started or that has a chat: status, request, checkpoint
//!   claims       who is working on a task now; the key allows only one claim for each task
//!   messages     one row per message, only ever added
//!   goal_chats   per goal: skills and on-call list (chat_team.rs), what members sent (chat_shared.rs)
//! No links to the goals table: a deleted goal keeps its chats, in case it comes back.
//! Work, claims and checkpoints are never part of a goal, so sharing or exporting one can't include them.
use std::collections::{HashMap, HashSet};

use goaal_base::{Json, Text, object};
use rusqlite::types::Value;
use rusqlite::{Row, params, params_from_iter};

use crate::chat_schema::{check_chat, has_chat, validate_threads};
use crate::chat_shared::parse_shared;
use crate::chat_team::{empty_team, parse_team, team_content};
use crate::identity::is_space;
use crate::{Access, Database, Error, Result};

const MAX_MESSAGES_BYTES: i64 = 64 * 1024 * 1024;

/// The work and chats of one goal. See chat_schema.rs, chat_team.rs and chat_shared.rs for the JSON.
#[derive(Debug, Clone)]
pub struct GoalChats {
    pub goal_id: String,
    pub threads: Vec<Json>,
    /// Task and its messages, for tasks that have no chat here (one whose creation was cut off in
    /// Goaal 1.4 or older).
    pub earlier: Vec<(String, Vec<Json>)>,
    pub team: Json,
    pub shared: Json,
    /// Counts saves. The next save is refused when it is no longer this one.
    pub saves: i64,
}

impl GoalChats {
    /// The messages of a task that has no chat yet.
    pub fn earlier_of(&self, task_id: &Json) -> Vec<Json> {
        self.earlier.iter().find(|(task, _)| *task_id == **task).map(|(_, messages)| messages.clone()).unwrap_or_default()
    }

    pub fn thread(&self, task_id: &Json) -> Option<&Json> {
        self.threads.iter().find(|thread| thread["taskId"] == *task_id)
    }
}

/// How many messages of a goal to load: the newest `newest`, with `post` and the replies to it.
/// `search` leaves only messages with all of its words.
#[derive(Debug, Clone, Default)]
pub struct MessagePage {
    pub newest: i64,
    pub post: Option<String>,
    pub search: Option<String>,
}

/// Part of the messages of a goal, and what is not in them.
pub struct GoalPage {
    pub threads: Vec<Json>,
    pub team: Json,
    pub shared: Json,
    /// Task -> how many messages it has in all.
    pub totals: HashMap<String, i64>,
    /// Message -> how many direct replies it has in all.
    pub replies: HashMap<String, i64>,
    /// The newest messages. The others are those of `post`, chat requests, and posts that these answer.
    pub found: Vec<String>,
    pub more: bool,
}

pub struct FoundMessage {
    pub goal_id: String,
    pub task_id: String,
    pub title: String,
    pub message: Json,
}

/// Which goal holds the work or chat of a task.
#[derive(Debug, Clone, PartialEq)]
pub struct ChatPlace {
    pub goal_id: String,
    pub task_id: String,
    pub deleted: bool,
}

/// How often the work and the messages of a goal changed.
#[derive(Debug, Clone, PartialEq)]
pub struct ChatChanges {
    pub goal_id: String,
    pub work: i64,
    pub messages: i64,
}

/// `id` to `agents` of a row in `work`, in the order of [`WORK_COLUMNS`].
#[derive(PartialEq)]
struct Work {
    texts: [String; 8],
    status_at: Option<String>,
    revision: i64,
}
const WORK_TEXTS: [&str; 8] = ["id", "title", "status", "created_at", "request", "context", "checkpoint", "agents"];
const WORK_COLUMNS: [&str; 10] = ["id", "title", "status", "revision", "created_at", "status_at", "request", "context", "checkpoint", "agents"];

struct Claim {
    id: String,
    agent_id: String,
    heartbeat_at: String,
    expires_at: String,
}

struct WorkRow {
    goal_id: String,
    task_id: String,
    work: Work,
    claim: Option<Claim>,
}

const WORK: &str = "SELECT goal_id, task_id, work.id, title, status, created_at, request, context, checkpoint, agents, status_at, revision,
    claims.id AS claim_id, agent_id, heartbeat_at, expires_at FROM work LEFT JOIN claims USING (goal_id, task_id)";
const MESSAGE: &str = "task_id, messages.id, request_id, sequence, author_kind, author_id, type, messages.created_at, reply_to, body";

fn read_work(row: &Row<'_>) -> rusqlite::Result<WorkRow> {
    let mut texts: [String; 8] = Default::default();
    for (place, text) in texts.iter_mut().enumerate() {
        *text = row.get(2 + place)?;
    }
    let claim = match row.get::<_, Option<String>>(12)? {
        Some(id) => Some(Claim { id, agent_id: row.get(13)?, heartbeat_at: row.get(14)?, expires_at: row.get(15)? }),
        None => None,
    };
    Ok(WorkRow { goal_id: row.get(0)?, task_id: row.get(1)?, work: Work { texts, status_at: row.get(10)?, revision: row.get(11)? }, claim })
}

/// The task of a message, and the message.
fn read_message(row: &Row<'_>) -> rusqlite::Result<(String, Json)> {
    let text = |place: usize| row.get::<_, String>(place);
    let message = object! {
        "id": text(1)?, "clientRequestId": text(2)?, "sequence": row.get::<_, i64>(3)?, "author": object! { "kind": text(4)?, "id": text(5)? },
        "type": text(6)?, "createdAt": text(7)?, "replyTo": row.get::<_, Option<String>>(8)?, "body": text(9)?,
    };
    Ok((text(0)?, message))
}

fn to_thread(row: &WorkRow, messages: Vec<Json>) -> Result<Json> {
    let [id, title, status, created_at, request, context, checkpoint, agents] = &row.work.texts;
    let damaged = |error: &str| Error::new(format!("Could not read the work on \"{title}\" in the database: {error}. Nothing was changed."));
    let parse = |text: &String| text.parse::<Json>().map_err(|error| damaged(&error.to_string()));
    let checkpoint = parse(checkpoint)?;
    if checkpoint.is_null() {
        return Err(damaged("its checkpoint is empty"));
    }
    let updated_at = messages.last().map_or(&checkpoint["updatedAt"], |message| &message["createdAt"]).clone();
    Ok(object! {
        "id": id, "goalId": &row.goal_id, "taskId": &row.task_id, "title": title, "status": status, "revision": row.work.revision, "createdAt": created_at,
        "statusAt"?: row.work.status_at.as_ref(),
        "request": parse(request)?, "context": parse(context)?, "checkpoint": checkpoint, "agents": parse(agents)?,
        "lease": row.claim.as_ref().map(|claim| object! { "id": &claim.id, "agentId": &claim.agent_id, "heartbeatAt": &claim.heartbeat_at, "expiresAt": &claim.expires_at }),
        "updatedAt": updated_at, "messages": messages,
    })
}

/// SQLite text can't hold half an emoji. It becomes U+FFFD, as in the TypeScript version.
fn text_of(value: &Json) -> String {
    value.as_text().map(|text| text.to_lossy().into_owned()).unwrap_or_default()
}

fn to_work(thread: &Json) -> Result<Work> {
    let mut task = thread.clone();
    for name in ["goalId", "updatedAt", "messages"] {
        task.remove(name);
    }
    let task = check_chat("task", &task)?;
    let json = |name: &str| task[name].to_string();
    Ok(Work {
        texts: [
            text_of(&task["id"]),
            text_of(&task["title"]),
            text_of(&task["status"]),
            text_of(&task["createdAt"]),
            json("request"),
            json("context"),
            json("checkpoint"),
            json("agents"),
        ],
        status_at: task.get("statusAt").map(text_of),
        revision: task["revision"].as_integer().unwrap_or(0),
    })
}

fn like(word: &str) -> String {
    let mut pattern = String::from("%");
    for character in word.chars() {
        if matches!(character, '\\' | '%' | '_') {
            pattern.push('\\');
        }
        pattern.push(character);
    }
    pattern + "%"
}

fn with_words(count: usize) -> String {
    " AND body LIKE ? ESCAPE '\\'".repeat(count)
}

pub(crate) fn search_words(text: &str) -> Vec<String> {
    text.split(is_space).filter(|word| !word.is_empty()).take(10).map(str::to_owned).collect()
}

/// Messages by task, in the order the tasks came.
fn by_task(rows: Vec<(String, Json)>) -> Vec<(String, Vec<Json>)> {
    let mut tasks: Vec<(String, Vec<Json>)> = Vec::new();
    for (task, message) in rows {
        match tasks.last_mut() {
            Some((last, messages)) if *last == task => messages.push(message),
            _ => tasks.push((task, vec![message])),
        }
    }
    tasks
}

struct GoalRow {
    saves: i64,
    team: Option<String>,
    shared: Option<String>,
}

pub struct ChatTables<'a>(pub(crate) &'a Database);

impl ChatTables<'_> {
    fn goal_row(&self, goal_id: &str) -> Result<Option<GoalRow>> {
        Ok(self.0.first("SELECT saves, team, shared FROM goal_chats WHERE goal_id = ?", [goal_id], |row| {
            Ok(GoalRow { saves: row.get(0)?, team: row.get(1)?, shared: row.get(2)? })
        })?)
    }

    /// Saves, team and shared.
    fn parts(&self, goal_id: &str) -> Result<(i64, Json, Json)> {
        let row = self.goal_row(goal_id)?.unwrap_or(GoalRow { saves: 0, team: None, shared: None });
        let team = row.team.filter(|team| !team.is_empty()).map_or_else(|| Ok(empty_team(goal_id)), |team| parse_team(&team))?;
        Ok((row.saves, team, parse_shared(row.shared.as_deref(), goal_id)))
    }

    fn work_rows(&self, goal_id: &str) -> Result<Vec<WorkRow>> {
        Ok(self.0.all(&format!("{WORK} WHERE goal_id = ? ORDER BY work.rowid"), [goal_id], read_work)?)
    }

    pub fn read(&self, goal_id: &str) -> Result<GoalChats> {
        self.0.transaction(Access::Read, || {
            let rows = self.0.all(&format!("SELECT {MESSAGE} FROM messages WHERE goal_id = ? ORDER BY task_id, sequence"), [goal_id], read_message)?;
            let mut messages = by_task(rows);
            let mut threads = Vec::new();
            for row in self.work_rows(goal_id)? {
                let mut thread = to_thread(&row, Vec::new())?;
                if has_chat(&thread)
                    && let Some(place) = messages.iter().position(|(task, _)| *task == row.task_id)
                {
                    thread = to_thread(&row, messages.remove(place).1)?;
                }
                threads.push(thread);
            }
            let (saves, team, shared) = self.parts(goal_id)?;
            Ok(GoalChats { goal_id: goal_id.to_owned(), threads, earlier: messages, team, shared, saves })
        })
    }

    pub fn page(&self, goal_id: &str, page: &MessagePage) -> Result<GoalPage> {
        self.0.transaction(Access::Read, || {
            let words = search_words(page.search.as_deref().unwrap_or_default());
            let sql =
                format!("SELECT id FROM messages WHERE goal_id = ?{} ORDER BY julianday(created_at) DESC, sequence DESC LIMIT ?", with_words(words.len()));
            let mut values: Vec<Value> = vec![goal_id.to_owned().into()];
            values.extend(words.iter().map(|word| like(word).into()));
            values.push((page.newest + 1).into());
            let mut found = self.0.all(&sql, params_from_iter(values), |row| row.get::<_, String>(0))?;
            let more = found.len() as i64 > page.newest;
            if more {
                found.pop();
            }
            let mut loaded = found.clone();
            if let Some(post) = page.post.as_deref().filter(|post| !post.is_empty()) {
                loaded.extend(self.0.all(
                    "WITH RECURSIVE thread (id) AS (
                       SELECT id FROM messages WHERE goal_id = ? AND id = ?
                       UNION SELECT messages.id FROM thread JOIN messages ON goal_id = ? AND reply_to = thread.id
                     ) SELECT id FROM thread",
                    [goal_id, post, goal_id],
                    |row| row.get::<_, String>(0),
                )?);
            }
            let rows = self.work_rows(goal_id)?;
            let wanted = Json::from(loaded).to_string();
            // Also the requests, which say who started each chat, and the posts that these ones answer.
            let requests = rows.iter().map(|row| Ok(row.work.texts[4].parse::<Json>()?["messageId"].clone())).collect::<Result<Vec<_>>>()?;
            let requests = Json::List(requests).to_string();
            let sql = format!(
                "SELECT {MESSAGE} FROM messages WHERE goal_id = ? AND id IN (
                   SELECT value FROM json_each(?) UNION SELECT value FROM json_each(?)
                   UNION SELECT reply_to FROM messages WHERE goal_id = ? AND id IN (SELECT value FROM json_each(?))
                 ) ORDER BY task_id, sequence"
            );
            let mut messages: HashMap<String, Vec<Json>> =
                by_task(self.0.all(&sql, [goal_id, &wanted, &requests, goal_id, &wanted], read_message)?).into_iter().collect();
            let last: HashMap<String, (i64, String)> = self
                .0
                .all(
                    "SELECT task_id, total, created_at AS at FROM
                     (SELECT task_id, count(*) AS total, max(sequence) AS sequence FROM messages WHERE goal_id = ? GROUP BY task_id)
                     JOIN messages USING (task_id, sequence) WHERE goal_id = ?",
                    [goal_id, goal_id],
                    |row| Ok((row.get(0)?, (row.get(1)?, row.get(2)?))),
                )?
                .into_iter()
                .collect();
            let replies = self.0.all(
                "SELECT reply_to AS id, count(*) AS count FROM messages WHERE goal_id = ? AND reply_to IS NOT NULL GROUP BY reply_to",
                [goal_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )?;
            let mut threads = Vec::new();
            for row in &rows {
                let mut thread = to_thread(row, messages.remove(&row.task_id).unwrap_or_default())?;
                if let Some((_, at)) = last.get(&row.task_id) {
                    thread.set("updatedAt", at);
                }
                threads.push(thread);
            }
            let (_, team, shared) = self.parts(goal_id)?;
            let totals = last.into_iter().map(|(task, (total, _))| (task, total)).collect();
            Ok(GoalPage { threads, team, shared, totals, replies: replies.into_iter().collect(), found, more })
        })
    }

    pub fn thread(&self, goal_id: &str, task_id: &str) -> Result<Option<Json>> {
        self.0.transaction(Access::Read, || {
            let Some(row) = self.0.first(&format!("{WORK} WHERE goal_id = ? AND task_id = ?"), [goal_id, task_id], read_work)? else { return Ok(None) };
            let sql = format!("SELECT {MESSAGE} FROM messages WHERE goal_id = ? AND task_id = ? ORDER BY sequence");
            let messages = self.0.all(&sql, [goal_id, task_id], read_message)?;
            to_thread(&row, messages.into_iter().map(|(_, message)| message).collect()).map(Some)
        })
    }

    pub fn team(&self, goal_id: &str) -> Result<Json> {
        Ok(self.parts(goal_id)?.1)
    }

    pub fn shared(&self, goal_id: &str) -> Result<Json> {
        Ok(self.parts(goal_id)?.2)
    }

    /// The goals with any work or chat, and whether each was deleted. Deleted ones come last.
    pub fn goal_ids(&self) -> Result<Vec<(String, bool)>> {
        let sql = "SELECT goal_id AS goalId, goal_id NOT IN (SELECT id FROM goals) AS deleted FROM goal_chats ORDER BY deleted, rowid";
        Ok(self.0.all(sql, [], |row| Ok((row.get(0)?, row.get(1)?)))?)
    }

    /// By the ID of a chat or a task. Of two, the one in a goal that still exists.
    pub fn find(&self, reference: &str) -> Result<Option<ChatPlace>> {
        let sql = "SELECT goal_id AS goalId, task_id AS taskId, goal_id NOT IN (SELECT id FROM goals) AS deleted
            FROM work WHERE id = ? OR task_id = ? ORDER BY deleted LIMIT 1";
        Ok(self.0.first(sql, [reference, reference], |row| Ok(ChatPlace { goal_id: row.get(0)?, task_id: row.get(1)?, deleted: row.get(2)? }))?)
    }

    /// The newest messages with all of the words, in one goal or in every goal that is saved.
    pub fn search(&self, words: &[String], limit: i64, goal_id: Option<&str>) -> Result<Vec<FoundMessage>> {
        let place = if goal_id.is_some() { "goal_id = ?" } else { "goal_id IN (SELECT id FROM goals)" };
        let sql = format!(
            "SELECT {MESSAGE}, goal_id, title FROM messages JOIN work USING (goal_id, task_id)
             WHERE {place}{} ORDER BY julianday(messages.created_at) DESC, sequence DESC LIMIT ?",
            with_words(words.len())
        );
        let mut values: Vec<Value> = goal_id.map(|goal_id| goal_id.to_owned().into()).into_iter().collect();
        values.extend(words.iter().map(|word| like(word).into()));
        values.push(limit.into());
        Ok(self.0.all(&sql, params_from_iter(values), |row| {
            let (task_id, message) = read_message(row)?;
            Ok(FoundMessage { goal_id: row.get(10)?, task_id, title: row.get(11)?, message })
        })?)
    }

    /// Saves all of it or nothing. Refused for a deleted goal, unless `into_deleted`. Afterwards the
    /// revisions in `chats` are the saved ones.
    pub fn save(&self, chats: &mut GoalChats, into_deleted: bool) -> Result<()> {
        validate_threads(&chats.threads)?;
        self.0.transaction(Access::Write, || self.write(chats, into_deleted))
    }

    fn write(&self, chats: &mut GoalChats, into_deleted: bool) -> Result<()> {
        let GoalChats { goal_id, threads, earlier, team, shared, saves } = chats;
        let goal_id = goal_id.as_str();
        let (saved_saves, saved_team, saved_shared) = self.parts(goal_id)?;
        if saved_saves != *saves {
            return Err(Error::new("This chat was changed by another Goaal process. Read it again before you change it."));
        }
        if !into_deleted && self.0.first("SELECT 1 FROM goals WHERE id = ?", [goal_id], |_| Ok(()))?.is_none() {
            return Err(Error::new("This goal was deleted. Its chats are kept but can no longer be changed."));
        }
        let old: HashMap<String, WorkRow> = self.work_rows(goal_id)?.into_iter().map(|row| (row.task_id.clone(), row)).collect();
        let counts: HashMap<String, i64> = self
            .0
            .all("SELECT task_id, count(*) AS count FROM messages WHERE goal_id = ? GROUP BY task_id", [goal_id], |row| Ok((row.get(0)?, row.get(1)?)))?
            .into_iter()
            .collect();
        let mut work_changed = false;
        let mut messages_changed = false;
        let mut add_messages = |task_id: &str, messages: &[Json]| -> Result<()> {
            for message in messages.iter().skip(counts.get(task_id).copied().unwrap_or(0) as usize) {
                let message = check_chat("message", message)?;
                self.0.run(
                    "INSERT INTO messages (goal_id, task_id, sequence, id, request_id, author_kind, author_id, type, created_at, reply_to, body) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    params![
                        goal_id, task_id, message["sequence"].as_integer(), text_of(&message["id"]), text_of(&message["clientRequestId"]),
                        text_of(&message["author"]["kind"]), text_of(&message["author"]["id"]), text_of(&message["type"]), text_of(&message["createdAt"]),
                        message["replyTo"].as_text().map(Text::to_lossy), text_of(&message["body"]),
                    ],
                )?;
                messages_changed = true;
            }
            Ok(())
        };
        for thread in threads.iter() {
            let work = to_work(thread)?;
            let task_id = text_of(&thread["taskId"]);
            let old = old.get(&task_id);
            if old.is_none_or(|old| old.work != work) {
                work_changed = true;
                self.write_work(goal_id, &task_id, &work)?;
            }
            let lease = &thread["lease"];
            let claim = old.and_then(|old| old.claim.as_ref());
            let is_same = claim.is_some_and(|claim| lease["id"] == *claim.id);
            if claim.is_some() && !is_same {
                work_changed = true;
                self.0.run("DELETE FROM claims WHERE goal_id = ? AND task_id = ?", [goal_id, &task_id])?;
            }
            let (heartbeat_at, expires_at) = (text_of(&lease["heartbeatAt"]), text_of(&lease["expiresAt"]));
            if lease.is_truthy() && !is_same {
                work_changed = true;
                // A plain INSERT: a second claim on the same task fails.
                self.0.run(
                    "INSERT INTO claims (goal_id, task_id, id, agent_id, heartbeat_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
                    params![goal_id, task_id, text_of(&lease["id"]), text_of(&lease["agentId"]), heartbeat_at, expires_at],
                )?;
            } else if claim.is_some_and(|claim| is_same && (claim.expires_at != expires_at || claim.heartbeat_at != heartbeat_at)) {
                work_changed = true;
                self.0.run(
                    "UPDATE claims SET heartbeat_at = ?, expires_at = ? WHERE goal_id = ? AND task_id = ?",
                    [&heartbeat_at, &expires_at, goal_id, &task_id],
                )?;
            }
            add_messages(&task_id, thread["messages"].items())?;
        }
        let with_work: HashSet<&Text> = threads.iter().filter_map(|thread| thread["taskId"].as_text()).collect();
        for (task_id, messages) in earlier.iter().filter(|(task_id, _)| !with_work.contains(&Text::from(task_id))) {
            add_messages(task_id, messages)?;
        }
        if messages_changed {
            let sql = "SELECT coalesce(sum(length(CAST(body AS BLOB))), 0) AS bytes FROM messages WHERE goal_id = ?";
            if self.0.first(sql, [goal_id], |row| row.get::<_, i64>(0))?.unwrap_or(0) > MAX_MESSAGES_BYTES {
                return Err(Error::new("This goal has more than 64 MB of chat messages, which is the most it can hold. Start a new goal for new chats."));
            }
        }
        let team_changed = team_content(team) != team_content(&saved_team);
        let shared_changed = shared.to_string() != saved_shared.to_string();
        if !(work_changed || messages_changed || team_changed || shared_changed) {
            return Ok(());
        }
        for (value, changed) in [(&mut *team, team_changed), (&mut *shared, shared_changed)] {
            if changed {
                value.set("revision", value["revision"].as_number().unwrap_or(0.0) + 1.0);
            }
        }
        let values = params![team.to_string(), shared.to_string(), i64::from(work_changed), i64::from(messages_changed), goal_id];
        let sql = if self.goal_row(goal_id)?.is_some() {
            "UPDATE goal_chats SET saves = saves + 1, team = ?, shared = ?, work_changes = work_changes + ?, message_changes = message_changes + ? WHERE goal_id = ?"
        } else {
            "INSERT INTO goal_chats (saves, team, shared, work_changes, message_changes, goal_id) VALUES (1, ?, ?, ?, ?, ?)"
        };
        self.0.run(sql, values)?;
        Ok(())
    }

    fn write_work(&self, goal_id: &str, task_id: &str, work: &Work) -> Result<()> {
        let mut values: Vec<Value> = vec![goal_id.to_owned().into(), task_id.to_owned().into()];
        for column in WORK_COLUMNS {
            values.push(match (column, WORK_TEXTS.iter().position(|name| *name == column)) {
                (_, Some(place)) => work.texts[place].clone().into(),
                ("status_at", None) => work.status_at.clone().into(),
                _ => work.revision.into(),
            });
        }
        let updates: Vec<String> = WORK_COLUMNS.iter().map(|column| format!("{column} = excluded.{column}")).collect();
        let sql = format!(
            "INSERT INTO work (goal_id, task_id, {}) VALUES (?, ?{}) ON CONFLICT (goal_id, task_id) DO UPDATE SET {}",
            WORK_COLUMNS.join(", "),
            ", ?".repeat(WORK_COLUMNS.len()),
            updates.join(", ")
        );
        Ok(self.0.run(&sql, params_from_iter(values))?)
    }

    pub(crate) fn remove_goal(&self, goal_id: &str) -> Result<()> {
        for table in ["work", "messages", "goal_chats"] {
            self.0.run(&format!("DELETE FROM {table} WHERE goal_id = ?"), [goal_id])?;
        }
        Ok(())
    }

    /// Changes whenever a goal's chats are saved.
    pub fn saves(&self, goal_id: &str) -> Result<i64> {
        Ok(self.goal_row(goal_id)?.map_or(0, |row| row.saves))
    }

    /// For each saved goal with chats.
    pub fn changes(&self) -> Result<Vec<ChatChanges>> {
        let sql = "SELECT goal_id AS goalId, work_changes AS work, message_changes AS messages FROM goal_chats WHERE goal_id IN (SELECT id FROM goals)";
        Ok(self.0.all(sql, [], |row| Ok(ChatChanges { goal_id: row.get(0)?, work: row.get(1)?, messages: row.get(2)? }))?)
    }
}
