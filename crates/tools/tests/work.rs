use std::cell::Cell;
use std::rc::Rc;

use goaal_base::{Json, list, object};
use goaal_store::Chats;
use goaal_tools::chat_tools::{call_chat_tool, call_goal_tool_with_chats, is_chat_tool};
use goaal_tools::work_tools::{call_work_tool, is_work_tool};

const START: i64 = 1_767_323_045_678;

fn chats_with(folder: &std::path::Path, tree: Json) -> (Chats, Rc<Cell<i64>>) {
    let clock = Rc::new(Cell::new(START));
    let time = Rc::clone(&clock);
    let chats = Chats::new(folder).unwrap().with_clock(move || time.get());
    chats.workspace().compare_and_swap(0, object! { "tabs": list![object! { "id": "tab_1", "tree": tree }] }, None).unwrap();
    (chats, clock)
}

fn claim(name: &str) -> Json {
    object! { "taskId": "node_1", "providerHandle": "claude", "agentName": name }
}

#[test]
fn a_task_has_one_owner_until_the_claim_ends() {
    let folder = tempfile::tempdir().unwrap();
    let (chats, clock) = chats_with(folder.path(), object! { "id": "node_1", "title": "Goal" });
    let first = call_work_tool(&chats, "claim_task", &claim("max")).unwrap();
    assert_eq!(first["workingNow"], *"max");
    assert!(call_work_tool(&chats, "claim_task", &claim("ann")).unwrap_err().message.starts_with("Task cannot be claimed: in_progress, owned by claude:max:"));
    clock.set(START + 121_000);
    let second = call_work_tool(&chats, "claim_task", &claim("ann")).unwrap();
    assert_eq!(second["workingNow"], *"ann");
    let finish = |claim: &Json| object! { "taskId": "node_1", "agentId": &claim["agentId"], "claimId": &claim["claim"]["id"], "summary": "Done." };
    assert!(call_work_tool(&chats, "finish_task", &finish(&first)).unwrap_err().message.starts_with("You need a current lease"));
    let done = call_work_tool(&chats, "finish_task", &finish(&second)).unwrap();
    assert_eq!((&done["status"], &done["task"]["state"]), (&"done".into(), &"complete".into()));
    assert_eq!(chats.goals().unwrap()["tabs"][0]["tree"]["completed"], Json::Bool(true));
}

#[test]
fn a_task_with_rules_needs_answers_before_it_is_complete() {
    let folder = tempfile::tempdir().unwrap();
    let rule = object! { "id": "rule_1", "text": "Test it", "by": "person:user" };
    let (chats, _) = chats_with(folder.path(), object! { "id": "node_1", "title": "Goal", "rules": list![rule] });
    let toggle = object! { "nodeId": "node_1", "tabId": "tab_1" };
    let error = call_goal_tool_with_chats(&chats, "toggle_task", &toggle).unwrap_err();
    assert!(error.message.starts_with("This task has rules, and nobody has answered them."), "{error}");
}

#[test]
fn knows_its_own_tools() {
    assert!(is_chat_tool("goaal_chat_inbox") && !is_chat_tool("goaal_chat_other") && !is_chat_tool("claim_task"));
    assert!(is_work_tool("claim_task") && !is_work_tool("add_task"));
    let folder = tempfile::tempdir().unwrap();
    let (chats, _) = chats_with(folder.path(), object! { "id": "node_1", "title": "Goal" });
    assert_eq!(call_chat_tool(&chats, "goaal_chat_other", &Json::Null).unwrap_err().message, "Unknown chat tool: goaal_chat_other");
    assert!(!call_chat_tool(&chats, "goaal_chat_get_protocol", &object! {}).unwrap()["quickStart"].is_null());
}
