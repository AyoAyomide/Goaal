use std::collections::HashSet;
use std::fs;
use std::path::Path;

use goaal_base::{Json, list, object, time};
use goaal_store::chat_schema::first_checkpoint;
use goaal_store::chat_shared::{MergeOptions, empty_shared, fit_chats, has_more, merge_wire, parse_wire};
use goaal_store::{Chats, Error};

const AT: &str = "2026-01-02T03:04:05.678Z";

/// A folder with one goal of two tasks.
fn chats_in(folder: &Path) -> Chats {
    let chats = Chats::new(folder).unwrap();
    let tree = object! { "id": "node_1", "title": "Goal", "children": list![object! { "id": "node_2", "title": "Task" }] };
    chats.workspace().compare_and_swap(0, object! { "tabs": list![object! { "id": "tab_1", "tree": tree }] }, None).unwrap();
    chats
}

/// Work on a task with its chat, as saved.
fn thread(task_id: &str, messages: Vec<Json>) -> Json {
    let request = messages[0]["id"].clone();
    object! {
        "id": format!("chat_{task_id}"), "taskId": task_id, "title": "Work", "status": "ready", "revision": 1, "createdAt": AT,
        "request": object! { "messageId": &request, "objective": "Work.", "acceptanceCriteria": list!["Done"], "constraints": list![] },
        "context": object! {
            "projectRoot": Json::Null, "dataDirectory": "/tmp", "branch": Json::Null, "baseCommit": Json::Null, "workingTreeSummary": Json::Null,
            "relatedFiles": list![],
        },
        "checkpoint": first_checkpoint(request, "Request recorded.", "Begin.", AT),
        "agents": list![], "lease": Json::Null, "messages": messages, "updatedAt": AT,
    }
}

fn message(id: &str, sequence: usize) -> Json {
    object! {
        "id": id, "clientRequestId": id, "sequence": sequence, "author": object! { "kind": "user", "id": "sam" },
        "type": "request", "createdAt": AT, "replyTo": Json::Null, "body": "Work.",
    }
}

#[test]
fn a_save_made_from_an_older_read_changes_nothing() {
    let folder = tempfile::tempdir().unwrap();
    let chats = chats_in(folder.path());
    chats
        .change("tab_1", |goal| {
            goal.threads.push(thread("node_1", vec![message("m1", 1)]));
            Ok::<_, Error>(())
        })
        .unwrap();
    let tables = chats.workspace().tables().unwrap().unwrap();
    let mut old = tables.chats().read("tab_1").unwrap();
    let mut stale = old.clone();
    old.threads[0].set("title", "First");
    tables.chats().save(&mut old, false).unwrap();
    stale.threads[0].set("title", "Second");
    let error = tables.chats().save(&mut stale, false).unwrap_err();
    assert!(error.message.contains("changed by another Goaal process"), "{error}");
    assert_eq!(tables.chats().read("tab_1").unwrap().threads[0]["title"], *"First");
}

#[test]
fn an_error_in_a_change_saves_nothing() {
    let folder = tempfile::tempdir().unwrap();
    let chats = chats_in(folder.path());
    let failed = chats.change("tab_1", |goal| {
        goal.threads.push(thread("node_1", vec![message("m1", 1)]));
        Err::<(), _>(Error::new("No."))
    });
    assert_eq!(failed.unwrap_err().message, "No.");
    assert!(chats.read_goal("tab_1").unwrap().is_empty());
}

fn wire_message(index: i64, reply_to: Json) -> Json {
    object! {
        "id": format!("m{index}"), "member": "a", "kind": "user", "type": if index == 0 { "request" } else { "answer" },
        "createdAt": time::iso(index * 1000), "replyTo": reply_to, "body": "x".repeat(100),
    }
}

fn wire(messages: Json) -> Json {
    let at = messages[0]["createdAt"].clone();
    object! { "shared": true, "members": list![], "list": list![object! {
        "taskId": "node_2", "title": "T", "createdAt": &at, "status": object! { "value": "ready", "at": &at, "member": "a" },
        "request": object! { "messageId": "m0", "acceptanceCriteria": list!["x"], "constraints": list![] }, "messages": messages,
    }] }
}

#[test]
fn two_computers_that_keep_a_different_number_of_old_messages_do_not_send_back_and_forth() {
    let all = wire((0..50).map(|index| wire_message(index, Json::Null)).collect());
    let (more, _) = fit_chats(&all, 6000);
    let (fewer, _) = fit_chats(&all, 3000);
    let count = |wire: &Json| wire["list"][0]["messages"].items().len();
    assert!(count(&more) > count(&fewer) && count(&fewer) > 0);
    assert!(has_more(&more, Some(&fewer), "a"));
    assert!(!has_more(&fewer, Some(&more), "b"));
    assert!(fit_chats(&all, 10).0["list"].items().is_empty());
}

/// Another member decides how long a chain of replies is, so it must not use up the stack.
#[test]
fn a_very_long_chain_of_replies_is_added_in_order() {
    let count = 100_000;
    // The newest answers come first, so that each one waits for the next.
    let messages = (0..count).map(|index| {
        let mut message = wire_message(index, if index == 0 { Json::Null } else { format!("m{}", index - 1).into() });
        message.set("createdAt", time::iso((count - index) * 1000));
        message
    });
    let wire = parse_wire(&wire(messages.collect())).unwrap();
    let (mut threads, mut shared) = (Vec::new(), empty_shared("tab_1"));
    let options = MergeOptions {
        goal_id: "tab_1",
        data_directory: Path::new("/tmp"),
        me: "me",
        now: time::now(),
        other_tasks: &HashSet::new(),
        earlier: &|_| Vec::new(),
    };
    merge_wire(&mut threads, &mut shared, &wire, &options);
    let messages = threads[0]["messages"].items();
    assert_eq!(messages.len(), count as usize);
    assert!(messages.iter().enumerate().all(|(index, message)| message["id"] == *format!("m{index}").as_str()));
    assert_eq!(threads[0]["status"], *"paused");
}

/// Puts the chats of a goal in the files that Goaal 1.4 kept them in.
fn write_old_chat(folder: &Path, goal_id: &str, task_id: &str, id: &str) -> std::path::PathBuf {
    let goal = folder.join("goals").join(goal_id);
    fs::create_dir_all(&goal).unwrap();
    let mut task = thread(task_id, vec![message(id, 1)]);
    task.remove("messages");
    task.remove("updatedAt");
    let status = object! { "format": "goaal-task-status", "version": 1, "goalId": goal_id, "tasks": list![task] };
    fs::write(goal.join("task-status.json"), status.to_pretty()).unwrap();
    let mut line = object! { "taskId": task_id };
    line.as_object_mut().unwrap().assign(message(id, 1).as_object().unwrap().clone());
    fs::write(goal.join("messages.jsonl"), format!("{line}\n")).unwrap();
    goal
}

#[test]
fn damaged_chats_stay_in_their_files_and_do_not_close_the_goals() {
    let folder = tempfile::tempdir().unwrap();
    {
        let chats = chats_in(folder.path());
        let mut workspace = chats.goals().unwrap();
        let other = object! { "id": "tab_2", "tree": object! { "id": "node_3", "title": "Other" } };
        workspace.get_mut("tabs").and_then(Json::as_list_mut).unwrap().push(other);
        chats.workspace().compare_and_swap(1, workspace, None).unwrap();
        chats.workspace().tables().unwrap().unwrap().database().exec("UPDATE workspace SET files_moved = 0").unwrap();
    }
    let good = write_old_chat(folder.path(), "tab_1", "node_1", "m1");
    let bad = write_old_chat(folder.path(), "tab_2", "node_3", "m2");
    let lines = fs::read_to_string(bad.join("messages.jsonl")).unwrap();
    let damaged = format!("not a message\n{lines}");
    fs::write(bad.join("messages.jsonl"), &damaged).unwrap();

    let chats = Chats::new(folder.path()).unwrap();
    assert_eq!(chats.goals().unwrap()["tabs"].items().len(), 2);
    assert_eq!(chats.read_goal("tab_1").unwrap()[0]["messages"].items().len(), 1);
    assert!(!good.exists());
    let error = chats.read_goal("tab_2").unwrap_err();
    assert!(error.message.contains("messages.jsonl line 1") && error.message.ends_with("The file was not changed."), "{error}");
    assert!(chats.change("tab_2", |_| Ok::<_, Error>(())).is_err());
    assert_eq!(fs::read_to_string(bad.join("messages.jsonl")).unwrap(), damaged);
    // All of it was copied before anything moved.
    let backup = fs::read_dir(folder.path().join("backups")).unwrap().map(|entry| entry.unwrap().path());
    let backup = backup.into_iter().find(|path| path.file_name().unwrap().to_string_lossy().starts_with("before-database-")).unwrap();
    assert!(backup.join("goals/tab_1/messages.jsonl").exists() && backup.join("goals/tab_2/messages.jsonl").exists());

    // Repaired by hand: the next start moves it.
    fs::write(bad.join("messages.jsonl"), lines).unwrap();
    let chats = Chats::new(folder.path()).unwrap();
    assert_eq!(chats.read_goal("tab_2").unwrap()[0]["messages"][0]["id"], *"m2");
    assert!(!folder.path().join("goals").exists());
}
