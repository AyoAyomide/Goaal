//! Walking through a workspace, `{"tabs": [{"id", "tree"}]}`, and checking one.
use std::collections::HashSet;

use goaal_base::{Json, Text, object};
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
        // One goal at a time: they hold the text of files, and the rules engine keeps the memory it once took.
        let details = std::mem::take(&mut check.details);
        if !details.is_empty() && rules.ask("validDetails", &[&Json::List(details)])? != Json::Bool(true) {
            return Ok(false);
        }
    }
    Ok(true)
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

/// Whether `assignShortIds` of the shared rules would leave this goal as it is.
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

/// A goal without tasks that has or had all letters of these goals, so that no other goal gets them.
fn taken_letters(goals: &[Json]) -> Option<Json> {
    let codes = goals.iter().map(|tab| &tab["tree"]["code"]).filter(|code| is_code(code)).filter_map(Json::as_str).map(str::to_owned);
    let former =
        goals.iter().flat_map(|tab| tab["tree"]["formerIds"].items()).filter_map(|former| former["id"].as_str()?.strip_prefix("gl_").map(str::to_owned));
    let all: Vec<String> = codes.chain(former.filter(|code| is_code(&code.into()))).collect();
    let ids: Json = all.iter().map(|code| object! { "id": format!("gl_{code}") }).collect();
    Some(object! { "id": "taken", "tree": object! { "id": "taken", "title": "", "code": all.first()?, "formerIds": ids } })
}

/// Runs `assignShortIds`, but only on the goals that need it, and one at a time: all goals at once take
/// many times their size in the rules engine, which keeps that memory. The answers are the same.
pub(crate) fn assign_short_ids(workspace: &mut Json, rules: &Rules) -> Result<bool> {
    let Some(goals) = workspace.get_mut("tabs").and_then(Json::as_list_mut) else { return Ok(false) };
    let mut open: Vec<usize> = (0..goals.len()).filter(|place| !is_settled(&goals[*place]["tree"])).collect();
    // New letters go to shared goals first: they can't choose.
    open.sort_by_key(|place| is_code(&goals[*place]["tree"]["code"]) || !goals[*place]["tree"]["sharedIds"].is_truthy());
    let mut changed = false;
    for place in open {
        let taken = if is_code(&goals[place]["tree"]["code"]) { None } else { taken_letters(goals) };
        let mut only = object! { "tabs": taken.into_iter().chain([std::mem::take(&mut goals[place])]).collect::<Vec<_>>() };
        let answer = rules.change("assignShortIds", &mut [&mut only]);
        // Also put back when the rule failed.
        goals[place] = only.get_mut("tabs").and_then(Json::as_list_mut).and_then(Vec::pop).unwrap_or_default();
        changed |= answer? == Json::Bool(true);
    }
    Ok(changed)
}

#[cfg(test)]
mod tests {
    use goaal_base::list;

    use super::*;

    #[test]
    fn has_the_limits_of_the_shared_rules() {
        let limits = Rules::new().unwrap().ask("limits", &[]).unwrap();
        assert_eq!(limits["notes"].as_integer(), Some(MAX_NOTES as i64));
        assert_eq!(limits["goalBytes"].as_integer(), Some(crate::workspace::MAX_GOAL_BYTES as i64));
        assert_eq!(limits["imageBytes"].as_integer(), Some(crate::attachments::MAX_IMAGE_BYTES as i64));
    }

    /// Every mix of missing, wrong, repeated and right values, against the rules that the fast paths replace.
    #[test]
    fn knows_when_the_shared_rules_have_nothing_to_do() {
        let rules = Rules::new().unwrap();
        let codes = [Json::Null, "kfm".into(), "KFM".into(), "abc".into(), "kfmmm".into()];
        let numbers = [Json::Null, 1.into(), 2.into(), 0.into(), 1.5.into(), 1_000_000_000.into()];
        let short_ids = [Json::Null, "gl_kfm1".into(), "gl_kfm2".into()];
        let mut settled = 0;
        for code in &codes {
            for last in &numbers {
                for one in &numbers {
                    for two in &numbers {
                        for short_id in &short_ids {
                            let tree = object! { "id": "root", "title": "Goal", "code": code, "lastNumber": last, "shortId": "gl_kfm", "children": list![
                                object! { "id": "one", "title": "One", "number": one, "shortId": "gl_kfm1" },
                                object! { "id": "two", "title": "Two", "number": two, "shortId": short_id },
                            ] };
                            assert_eq!(Json::Bool(needs_ids(&tree)), rules.ask("needsIds", &[&tree]).unwrap(), "{tree}");
                            let mut fast = object! { "tabs": list![object! { "id": "tab", "tree": tree }] };
                            let mut slow = fast.clone();
                            let changed = rules.change("assignShortIds", &mut [&mut slow]).unwrap();
                            assert_eq!(Json::Bool(assign_short_ids(&mut fast, &rules).unwrap()), changed, "{slow}");
                            // New letters are partly random.
                            if is_code(code) {
                                assert_eq!(fast, slow);
                            }
                            settled += usize::from(changed == Json::Bool(false));
                        }
                    }
                }
            }
        }
        assert!(settled > 0);
    }

    /// Goals with and without letters, shared or not, that had the letters of each other.
    #[test]
    fn gives_ids_goal_by_goal_as_the_shared_rules_do_all_at_once() {
        let rules = Rules::new().unwrap();
        let state = std::cell::Cell::new(7_u32);
        let below = |limit: usize| {
            state.set(state.get().wrapping_mul(1_103_515_245).wrapping_add(12_345));
            (state.get() >> 16) as usize % limit
        };
        // The letters that the shared rules choose for these goals, so that they are often taken.
        let letters: Vec<String> = (0..6)
            .map(|goal| {
                let mut only = object! { "tabs": list![object! { "id": "tab", "tree": object! { "id": format!("root{goal}"), "title": "" } }] };
                rules.change("assignShortIds", &mut [&mut only]).unwrap();
                only["tabs"][0]["tree"]["code"].as_str().unwrap().to_owned()
            })
            .collect();
        for _ in 0..400 {
            let goals = (0..6).map(|goal| {
                let code = [Json::Null, "nope".into(), letters[below(6)].as_str().into()][below(3)].clone();
                let former = object! { "id": format!("gl_{}{}", letters[below(6)], ["", "", "5"][below(3)]) };
                let child = |number: usize| object! { "id": format!("n{goal}_{number}"), "title": "", "number": [Json::Null, 1.into(), 2.into()][below(3)].clone(), "shortId": "id_7" };
                let tree = object! {
                    "id": format!("root{goal}"), "title": "", "code": code, "sharedIds"?: (below(3) == 0).then_some(true), "shortId"?: (below(2) == 0).then_some("id_3"),
                    "formerIds"?: (below(2) == 0).then(|| list![former]), "children": (0..below(4)).map(child).collect::<Json>(),
                };
                object! { "id": format!("tab{goal}"), "tree": tree }
            });
            let mut ours = object! { "tabs": goals.collect::<Json>() };
            let mut theirs = ours.clone();
            let changed = rules.change("assignShortIds", &mut [&mut theirs]).unwrap();
            assert_eq!(Json::Bool(assign_short_ids(&mut ours, &rules).unwrap()), changed);
            assert_eq!(ours, theirs);
        }
    }
}
