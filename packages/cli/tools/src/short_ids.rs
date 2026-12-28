//! Finds tasks by their short ID, as packages/server/src/shared/short-ids.ts does. Nearly every call
//! looks through all goals for one, and handing 20,000 tasks to the shared rules each time is slow and
//! takes much memory. A test compares this copy with the original.
use std::collections::HashSet;

use goaal_base::{Json, Text};
use goaal_store::{each_node, tabs};

use crate::ToolError;

const FIND_TASK_HINT: &str = "Call search_tasks or get_goal_map (goaal search or goaal tree in the CLI) to find task IDs.";

pub(crate) fn task_not_found(id: impl std::fmt::Display) -> ToolError {
    ToolError::new(format!("Task not found: {id}. {FIND_TASK_HINT}"))
}

pub(crate) fn find_task_hint() -> &'static str {
    FIND_TASK_HINT
}

/// The ID as it is saved: without spaces around it, and in lower case.
pub(crate) fn wanted(value: &Text) -> String {
    value.trim().to_lossy().to_lowercase()
}

fn is_hash_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    bytes.len() == 15
        && bytes[0] == b'g'
        && bytes[4] == b'-'
        && bytes.iter().enumerate().all(|(place, byte)| place == 4 || byte.is_ascii_lowercase() || byte.is_ascii_digit())
}

fn is_goal_or_task_id(id: &str) -> bool {
    let Some(rest) = id.strip_prefix("gl_") else { return false };
    let number = rest.trim_start_matches(|letter: char| letter.is_ascii() && b"bcdfghjkmnpqrstvwxyz".contains(&(letter as u8)));
    let is_number = number.len() <= 9 && !number.starts_with('0') && number.bytes().all(|digit| digit.is_ascii_digit());
    (3..=4).contains(&(rest.len() - number.len())) && is_number
}

/// `isShortId`: an ID such as gl_kfm12, or one of the forms before it.
pub fn is_short_id(value: &Json) -> bool {
    let Some(text) = value.as_text() else { return false };
    let id = wanted(text);
    let is_number_id = id.strip_prefix("id_").is_some_and(|number| (1..=15).contains(&number.len()) && number.bytes().all(|digit| digit.is_ascii_digit()));
    is_goal_or_task_id(&id) || is_number_id || is_hash_id(&id)
}

/// `hashPart`: the part of a code of Goaal 1.4.0 that named the task.
fn hash_part(id: &Text) -> String {
    let mut hash = id.utf16().fold(14_695_981_039_346_656_037_u64, |hash, unit| (hash ^ u64::from(unit)).wrapping_mul(1_099_511_628_211));
    let mut digits = [b'0'; 10];
    for digit in digits.iter_mut().rev() {
        *digit = b"0123456789abcdefghijklmnopqrstuvwxyz"[(hash % 36) as usize];
        hash /= 36;
    }
    String::from_utf8_lossy(&digits).into_owned()
}

/// A task that an ID names, and its goal.
struct Named<'a> {
    node: &'a Json,
    tab: &'a Json,
}

/// The tasks a short ID names, now or before. `tab_id` is the goal to look in first.
fn named<'a>(workspace: &'a Json, value: &Text, tab_id: &Json) -> Vec<Named<'a>> {
    let wanted = wanted(value);
    let hash = is_hash_id(&wanted).then(|| &wanted[5..]);
    let mut all = Vec::new();
    for tab in tabs(workspace) {
        each_node(&tab["tree"], &mut |node| {
            let is_match = node["shortId"] == *wanted
                || node["formerIds"].items().iter().any(|former| former["id"] == *wanted)
                || hash.is_some_and(|hash| node["id"].as_text().is_some_and(|id| hash_part(id) == hash));
            if is_match {
                all.push(Named { node, tab });
            }
        });
    }
    if all.iter().any(|item| item.tab["id"] == *tab_id) {
        all.retain(|item| item.tab["id"] == *tab_id);
    }
    all
}

fn unclear(value: &Text, found: &[Named<'_>], id_of: impl Fn(&Named<'_>) -> Json) -> ToolError {
    let text = |value: &Json| value.as_text().map(Text::to_string).unwrap_or_default();
    let list: Vec<String> = found
        .iter()
        .map(|item| {
            let now = if item.node["shortId"] == *wanted(value) { String::new() } else { format!(", which is now {}", text(&item.node["shortId"])) };
            format!("\"{}\" in \"{}\"{now} ({})", text(&item.node["title"]), text(&item.tab["tree"]["title"]), text(&id_of(item)))
        })
        .collect();
    ToolError::new(format!("{} fits more than one task: {}. Work out which one is meant, or ask, and use the ID in brackets.", value.trim(), list.join("; ")))
}

/// Turns a short ID (gl_kfm40) into the internal ID of the task. Other values pass through unchanged.
/// `tab_id` is the goal to look in first, or null.
pub fn resolve_node_id(workspace: &Json, value: &Json, tab_id: &Json) -> Result<Json, ToolError> {
    let Some(text) = value.as_text().filter(|_| is_short_id(value)) else { return Ok(value.clone()) };
    match named(workspace, text, tab_id).as_slice() {
        [] => Err(task_not_found(text)),
        [found] => Ok(found.node["id"].clone()),
        found => Err(unclear(text, found, |item| item.node["id"].clone())),
    }
}

/// A goal can be named by its tab ID, or by the short ID of any task inside it.
pub fn resolve_tab_id(workspace: &Json, value: &Json) -> Result<Json, ToolError> {
    let Some(text) = value.as_text().filter(|_| is_short_id(value)) else { return Ok(value.clone()) };
    let found = named(workspace, text, &Json::Null);
    let Some(first) = found.first() else { return Err(task_not_found(text)) };
    if found.iter().any(|item| !std::ptr::eq(item.tab, first.tab)) {
        return Err(unclear(text, &found, |item| item.tab["id"].clone()));
    }
    Ok(first.tab["id"].clone())
}

/// A copy of `args` with the short IDs of a goal, task and parent replaced by internal IDs.
pub fn resolve_id_args(workspace: &Json, args: &Json) -> Result<Json, ToolError> {
    let mut resolved = args.clone();
    if args["tabId"].is_truthy() {
        resolved.set("tabId", resolve_tab_id(workspace, &args["tabId"])?);
    }
    for name in ["nodeId", "parentId"] {
        if args[name].is_truthy() {
            let id = resolve_node_id(workspace, &args[name], &resolved["tabId"])?;
            resolved.set(name, id);
        }
    }
    Ok(resolved)
}

/// "id_772 is now gl_kfm." for each of these values that is an ID a task had before.
pub fn moved_id_notes(workspace: &Json, values: &[&Json]) -> Vec<String> {
    let mut seen = HashSet::new();
    let ids = values.iter().filter(|value| is_short_id(value)).filter_map(|value| value.as_text());
    ids.filter(|id| seen.insert(*id))
        .filter_map(|id| match named(workspace, id, &Json::Null).as_slice() {
            [only] if only.node["shortId"] != *wanted(id) => Some(format!("{} is now {}.", id.trim(), only.node["shortId"].as_text()?)),
            _ => None,
        })
        .collect()
}
