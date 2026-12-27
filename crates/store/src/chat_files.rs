//! The chat files of Goaal 1.4 or older, in each goal's folder. Only read, to move them into the database
//! (see layout_move.rs):
//!   task-status.json    who is working on each task, its progress and next step
//!   messages.jsonl      everything that was said, one JSON message per line
//!   team.json           skills and the on-call list
//!   shared-chats.json   what other members of a shared goal sent
use std::fs;
use std::io::ErrorKind;
use std::path::Path;

use goaal_base::Json;

use crate::chat_schema::{check_chat, validate_threads};
use crate::{Error, Result};

const STATUS_FILE: &str = "task-status.json";
const MESSAGES_FILE: &str = "messages.jsonl";
pub(crate) const TEAM_FILE: &str = "team.json";
pub(crate) const SHARED_FILE: &str = "shared-chats.json";
pub(crate) const CHAT_FILES: [&str; 4] = [STATUS_FILE, MESSAGES_FILE, TEAM_FILE, SHARED_FILE];

/// None when there is no such file. Bytes that are no text become U+FFFD, as in Node.
pub(crate) fn read_text(path: &Path) -> Result<Option<String>> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(String::from_utf8_lossy(&bytes).into_owned())),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

/// Messages by task, in the order their tasks came.
pub(crate) type Messages = Vec<(String, Vec<Json>)>;

pub(crate) struct OldChats {
    pub goal_id: String,
    pub threads: Vec<Json>,
    /// Also those of tasks without a chat, from one whose creation was cut off.
    pub messages: Messages,
}

fn read_status(folder: &Path) -> Result<Option<Json>> {
    let path = folder.join(STATUS_FILE);
    let read = || -> Result<Option<Json>> { read_text(&path)?.map(|text| Ok(check_chat("statusFile", &text.parse()?)?)).transpose() };
    read().map_err(|error| Error::new(format!("Could not read {}: {error}. The file was not changed.", path.display())))
}

/// A last line without its line break is a write that was cut off before it was confirmed, so it is skipped.
fn read_messages(folder: &Path) -> Result<Messages> {
    let path = folder.join(MESSAGES_FILE);
    let text = read_text(&path)?.unwrap_or_default();
    let mut messages = Messages::new();
    let complete = text.rfind('\n').map(|end| text[..end].split('\n'));
    for (index, line) in complete.into_iter().flatten().enumerate() {
        let parse = || -> Result<Json> { Ok(check_chat("messageLine", &line.parse()?)?) };
        let mut message =
            parse().map_err(|error| Error::new(format!("Could not read {} line {}: {error}. The file was not changed.", path.display(), index + 1)))?;
        let task_id = message.remove("taskId").and_then(|id| id.as_text().map(|id| id.to_lossy().into_owned())).unwrap_or_default();
        match messages.iter_mut().find(|(task, _)| *task == task_id) {
            Some((_, list)) => list.push(message),
            None => messages.push((task_id, vec![message])),
        }
    }
    Ok(messages)
}

pub(crate) fn read_old_chats(folder: &Path, goal_id: &str) -> Result<OldChats> {
    let status = read_status(folder)?;
    let messages = read_messages(folder)?;
    let mut threads = Vec::new();
    for task in status.as_ref().map(|status| status["tasks"].items()).unwrap_or_default() {
        let list = messages.iter().find(|(id, _)| task["taskId"] == **id).map(|(_, list)| list.clone()).unwrap_or_default();
        let mut thread = task.clone();
        let updated_at = list.last().map_or(&task["checkpoint"]["updatedAt"], |message| &message["createdAt"]).clone();
        thread.set("goalId", status.as_ref().map(|status| status["goalId"].clone()));
        thread.set("updatedAt", updated_at);
        thread.set("messages", list);
        threads.push(thread);
    }
    validate_threads(&threads).map_err(|error| Error::new(format!("Invalid chat files in {}: {error} The files were not changed.", folder.display())))?;
    let goal_id = status.and_then(|status| status["goalId"].as_text().map(|id| id.to_lossy().into_owned())).unwrap_or_else(|| goal_id.to_owned());
    Ok(OldChats { goal_id, threads, messages })
}
