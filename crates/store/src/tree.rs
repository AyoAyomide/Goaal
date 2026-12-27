//! Walking through a workspace, `{"tabs": [{"id", "tree"}]}`, and checking one.
use std::collections::HashSet;

use goaal_base::{Json, Text};
use goaal_rules::Rules;

use crate::Result;

const MAX_GOALS: usize = 500;
const MAX_TASKS: usize = 20_000;
const MAX_DEPTH: usize = 100;
const MAX_TITLE: usize = 10_000;
/// MAX_NOTES_LENGTH in shared/task-notes.ts. A test compares the two.
pub(crate) const MAX_NOTES: usize = 20_000;

pub fn tabs(workspace: &Json) -> &[Json] {
    workspace["tabs"].items()
}

pub fn tab<'a>(workspace: &'a Json, id: &str) -> Option<&'a Json> {
    tabs(workspace).iter().find(|tab| tab["id"] == id)
}

pub fn tab_mut<'a>(workspace: &'a mut Json, id: &str) -> Option<&'a mut Json> {
    workspace.get_mut("tabs")?.as_list_mut()?.iter_mut().find(|tab| tab["id"] == id)
}

pub fn children(node: &Json) -> &[Json] {
    node["children"].items()
}

/// Every task, a parent before its children.
pub fn each_node<'a>(tree: &'a Json, visit: &mut impl FnMut(&'a Json)) {
    visit(tree);
    for child in children(tree) {
        each_node(child, visit);
    }
}

pub fn find_node<'a>(tree: &'a Json, id: &str) -> Option<&'a Json> {
    if tree["id"] == id { Some(tree) } else { children(tree).iter().find_map(|child| find_node(child, id)) }
}

pub fn find_node_mut<'a>(tree: &'a mut Json, id: &str) -> Option<&'a mut Json> {
    if tree["id"] == id { Some(tree) } else { tree.get_mut("children")?.as_list_mut()?.iter_mut().find_map(|child| find_node_mut(child, id)) }
}

pub(crate) fn is_safe_id(value: &Json) -> bool {
    value.as_str().is_some_and(is_safe_name)
}

pub(crate) fn is_safe_name(id: &str) -> bool {
    (1..=100).contains(&id.len()) && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

/// Whether a workspace can be saved. People, rules, reviews and files are checked by the shared rules.
pub fn valid_workspace(workspace: &Json, rules: &Rules) -> Result<bool> {
    struct Check<'a> {
        ids: HashSet<&'a Text>,
        tasks: usize,
        /// What the shared rules must look at.
        details: Vec<Json>,
    }
    const DETAILS: [&str; 6] = ["assignee", "workers", "review", "reviewStep", "rules", "attachments"];

    fn is_text(value: &Json, longest: usize) -> bool {
        // Counting is slow, and bytes are never fewer than characters.
        value.as_text().is_some_and(|text| text.byte_length() <= longest || text.length() <= longest)
    }
    fn check_node<'a>(node: &'a Json, depth: usize, check: &mut Check<'a>) -> bool {
        check.tasks += 1;
        let Some(fields) = node.as_object() else { return false };
        let id = &node["id"];
        if depth > MAX_DEPTH
            || check.tasks > MAX_TASKS
            || !is_safe_id(id)
            || !is_text(&node["title"], MAX_TITLE)
            || fields.get("notes").is_some_and(|notes| !is_text(notes, MAX_NOTES))
        {
            return false;
        }
        if !id.as_text().is_some_and(|id| check.ids.insert(id)) {
            return false;
        }
        if DETAILS.iter().any(|name| fields.contains(name)) {
            check.details.push(Json::Object(fields.iter().filter(|(name, _)| DETAILS.iter().any(|detail| *name == detail)).collect()));
        }
        match fields.get("children") {
            None => true,
            Some(Json::List(children)) => children.iter().all(|child| check_node(child, depth + 1, check)),
            Some(_) => false,
        }
    }

    let goals = tabs(workspace);
    if goals.is_empty() || goals.len() > MAX_GOALS {
        return Ok(false);
    }
    let mut check = Check { ids: HashSet::new(), tasks: 0, details: Vec::new() };
    for tab in goals {
        let is_new = is_safe_id(&tab["id"]) && tab["id"].as_text().is_some_and(|id| check.ids.insert(id));
        if !is_new || !check_node(&tab["tree"], 0, &mut check) {
            return Ok(false);
        }
    }
    Ok(check.details.is_empty() || rules.ask("validDetails", &[&Json::List(check.details)])? == Json::Bool(true))
}

fn is_code(value: &Json) -> bool {
    value.as_str().is_some_and(|code| (3..=4).contains(&code.len()) && code.bytes().all(|letter| b"bcdfghjkmnpqrstvwxyz".contains(&letter)))
}

fn task_number(value: &Json) -> Option<i64> {
    value.as_integer().filter(|number| (1..=999_999_999).contains(number))
}

/// `lastNumberOf` of the shared rules.
pub(crate) fn last_number(tree: &Json) -> i64 {
    task_number(&tree["lastNumber"]).unwrap_or(0)
}

/// `needsIds` of the shared rules: whether some task has no letters or number of its own yet.
pub(crate) fn needs_ids(tree: &Json) -> bool {
    fn below(node: &Json) -> bool {
        children(node).iter().any(|child| task_number(&child["number"]).is_none() || below(child))
    }
    !is_code(&tree["code"]) || below(tree)
}

/// Runs `assignShortIds`, unless every goal has what it would give. Asking the shared rules means
/// writing all goals as text and reading them again, and nearly always there is nothing to do.
pub(crate) fn assign_short_ids(workspace: &mut Json, rules: &Rules) -> Result<bool> {
    fn is_settled(tree: &Json) -> bool {
        fn below(node: &Json, code: &str, used: &mut HashSet<i64>) -> bool {
            children(node).iter().all(|child| {
                task_number(&child["number"]).is_some_and(|number| used.insert(number) && child["shortId"] == *format!("gl_{code}{number}"))
                    && below(child, code, used)
            })
        }
        let Some(code) = tree["code"].as_str().filter(|_| is_code(&tree["code"])) else { return false };
        let mut used = HashSet::new();
        tree["shortId"] == *format!("gl_{code}") && below(tree, code, &mut used) && used.iter().max().is_none_or(|most| last_number(tree) >= *most)
    }
    if tabs(workspace).iter().all(|tab| is_settled(&tab["tree"])) {
        return Ok(false);
    }
    Ok(rules.change("assignShortIds", &mut [workspace])? == Json::Bool(true))
}
