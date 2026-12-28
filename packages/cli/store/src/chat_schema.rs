//! The work on a task and its chat, as saved, and what must fit together.
//!
//! A thread is JSON, `{"id", "goalId", "taskId", "title", "status", "revision", "createdAt", "statusAt"?,
//! "request", "context", "checkpoint", "agents", "lease", "updatedAt", "messages"}`: tools return it, so
//! its fields must keep their order. `request.messageId` is null when work started without a chat.
//! chat-schemas.json says what each field may hold (see input.rs).
use std::cell::OnceCell;
use std::collections::HashSet;

use goaal_base::{Json, Text, list, object, time};

use crate::input::{InputError, check_saved};
use crate::{Error, Result};

impl From<InputError> for Error {
    fn from(error: InputError) -> Self {
        Self::new(error.to_string())
    }
}

thread_local! {
    static SCHEMAS: OnceCell<Json> = const { OnceCell::new() };
}

/// `value` in its saved form: spaces cut and fields in their order. `kind` is a name in chat-schemas.json.
pub fn check_chat(kind: &str, value: &Json) -> std::result::Result<Json, InputError> {
    SCHEMAS.with(|schemas| {
        let schemas = schemas.get_or_init(|| include_str!("chat-schemas.json").parse().expect("chat-schemas.json is JSON"));
        check_saved(schemas.get(kind).expect("a kind in chat-schemas.json"), value)
    })
}

/// `Date.parse`: NaN when it is no date, so that every comparison with it is false.
pub(crate) fn date(value: &Json) -> f64 {
    value.as_str().and_then(time::parse).map_or(f64::NAN, |time| time as f64)
}

/// The items of a list inside a value, to change them. None when there is no such list.
pub(crate) fn list_mut<'a>(value: &'a mut Json, name: &str) -> Option<&'a mut Vec<Json>> {
    value.get_mut(name).and_then(Json::as_list_mut)
}

pub fn has_chat(thread: &Json) -> bool {
    thread["request"].get("messageId") != Some(&Json::Null)
}

pub fn is_terminal(status: &Json) -> bool {
    *status == *"done" || *status == *"cancelled"
}

/// A checkpoint in which nothing was done yet.
pub fn first_checkpoint(through: Json, summary: &str, next_step: &str, time: &str) -> Json {
    object! {
        "throughMessageId": through, "summary": summary, "completedSteps": list![], "nextStep": next_step, "blockers": list![], "decisions": list![],
        "checks": list![], "artifacts": list![], "pendingOperations": list![], "updatedAt": time,
    }
}

/// Checked before every save, and for the files of Goaal 1.4 or older.
pub fn validate_threads(threads: &[Json]) -> Result<()> {
    fn unique<'a>(ids: &mut HashSet<&'a Text>, id: &'a Json) -> Result<()> {
        match id.as_text() {
            Some(text) if !ids.insert(text) => Err(Error::new(format!("Duplicate chat ID: {text}"))),
            _ => Ok(()),
        }
    }
    let wrong = |condition: bool, message: &str| if condition { Err(Error::new(message)) } else { Ok(()) };
    let mut ids = HashSet::new();
    let mut tasks = HashSet::new();
    for thread in threads {
        unique(&mut ids, &thread["id"])?;
        if let Some(task) = thread["taskId"].as_text().filter(|task| !tasks.insert(*task)) {
            return Err(Error::new(format!("Duplicate task chat: {task}")));
        }
        let (status, lease, checkpoint) = (&thread["status"], &thread["lease"], &thread["checkpoint"]);
        wrong((*status == *"in_progress") != lease.is_truthy(), "Chat owner does not match status.")?;
        wrong(lease.is_truthy() && date(&lease["expiresAt"]) <= date(&lease["heartbeatAt"]), "Invalid chat lease dates.")?;
        wrong(is_terminal(status) != checkpoint["nextStep"].is_null(), "Chat next step does not match status.")?;
        wrong(*status == *"blocked" && checkpoint["blockers"].items().is_empty(), "Blocked chat has no blocker.")?;
        wrong(*status == *"ready" && !checkpoint["blockers"].items().is_empty(), "Ready chat still has blockers.")?;
        let messages = thread["messages"].items();
        let mut earlier: HashSet<&Text> = HashSet::new();
        let mut requests = HashSet::new();
        for (index, message) in messages.iter().enumerate() {
            unique(&mut ids, &message["id"])?;
            wrong(message["sequence"].as_number() != Some((index + 1) as f64), "Invalid chat message sequence.")?;
            let reply_to = &message["replyTo"];
            wrong(reply_to.is_truthy() && !reply_to.as_text().is_some_and(|id| earlier.contains(id)), "Chat reply points to a missing or later message.")?;
            let author = &message["author"];
            let key = list![&author["kind"], &author["id"], &message["clientRequestId"]].to_string();
            wrong(!requests.insert(key), "Duplicate chat request ID.")?;
            earlier.extend(message["id"].as_text());
        }
        if has_chat(thread) {
            let request = messages.iter().find(|message| message["id"] == thread["request"]["messageId"]);
            let is_request = request.is_some_and(|request| request["author"]["kind"] == *"user" && request["type"] == *"request");
            wrong(!is_request, "Chat needs an original user request.")?;
        } else {
            wrong(!messages.is_empty(), "Work without a chat cannot have messages.")?;
        }
        let through = &checkpoint["throughMessageId"];
        wrong(!through.is_null() && !through.as_text().is_some_and(|id| earlier.contains(id)), "Chat checkpoint references a missing message.")?;
    }
    Ok(())
}

/// The threads in the text of chats.json, which held every goal's chats up to Goaal 1.0.
pub(crate) fn parse_old_database(text: &str) -> Result<Vec<Json>> {
    let mut saved = check_chat("oldDatabase", &text.parse()?)?;
    let Some(Json::List(threads)) = saved.remove("threads") else { return Ok(Vec::new()) };
    validate_threads(&threads)?;
    Ok(threads)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// scripts/build-tools.ts asked zod the same.
    #[test]
    fn checks_saved_chats_like_zod() {
        let cases: Json = include_str!("../../generated/chat-input.json").parse().unwrap();
        // A Rust error message can't hold half an emoji.
        let lossy = |text: &Json| text.to_string().replace("\\\\udc00", "�").replace("\\\\ud83d", "�").replace("\\ud83d", "�").replace("\\udc00", "�");
        let mut different = Vec::new();
        for case in cases.items() {
            let (value, message) = match check_chat(case["name"].as_str().unwrap(), &case["input"]) {
                Ok(value) => (value, Json::Null),
                Err(error) => (Json::Null, error.to_string().into()),
            };
            if value.to_string() != case["value"].to_string() || lossy(&message) != lossy(&case["message"]) {
                let text = format!("{} {}\n  Rust: {value} {message}\n  zod:  {} {}", case["name"], case["input"], case["value"], case["message"]);
                different.push(text.chars().take(3000).collect::<String>());
            }
        }
        assert!(different.is_empty(), "{} of {} differ:\n{}", different.len(), cases.items().len(), different[..different.len().min(6)].join("\n"));
    }
}
