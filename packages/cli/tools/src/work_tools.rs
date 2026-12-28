//! The task tools for agents: start a task, save progress, hand it on and finish it. They work on the
//! task itself, so it needs no chat. The older chat tools share the same record and rules
//! (task_work.rs), so an agent with either kind sees the other's claim.
use goaal_base::{Json, Text, list, object, random_uuid, time};
use goaal_store::Chats;
use goaal_store::chat_on_call::may_hold_others_tasks;
use goaal_store::chat_schema::{first_checkpoint, has_chat};
use goaal_store::chat_shared::{is_from_member, status_view};
use goaal_store::chat_team::needs_and_next;
use goaal_store::identity::{MEMBER_PREFIX, parse_agent_id};
use goaal_store::task_work::{
    TaskPlace, ToolNames, WorkAction, change_work, claim_status, find_task, finish_work, renew_lease, require_owner, state_of, uses_review,
};

use crate::chat_tools::{extend, is_members_id, no_context, text_of};
use crate::{ToolError, catalog};

type Result<T> = std::result::Result<T, ToolError>;

const TOOLS: ToolNames = ToolNames { read: "get_task_work", claim: "claim_task", resume: "set_work_status with status ready" };
const WORK_TOOLS: [&str; 7] = ["get_task_work", "claim_task", "renew_claim", "save_progress", "hand_off_task", "finish_task", "set_work_status"];
const MAX_TITLE: usize = 20_000;

pub fn is_work_tool(name: &str) -> bool {
    WORK_TOOLS.contains(&name)
}

/// None: this tool does not change how the work stands.
fn work_action(name: &str, status: &Json) -> Option<WorkAction> {
    Some(match (name, status.as_str()) {
        ("claim_task", _) => WorkAction::Claim,
        ("save_progress", _) => WorkAction::Save,
        ("hand_off_task", _) => WorkAction::Handoff,
        ("finish_task", _) => WorkAction::Finish,
        ("set_work_status", Some("ready")) => WorkAction::Resume,
        ("set_work_status", Some("paused")) => WorkAction::Pause,
        ("set_work_status", Some("cancelled")) => WorkAction::Cancel,
        _ => return None,
    })
}

/// A task nobody has worked on yet.
fn new_work(chats: &Chats, task: TaskPlace<'_>, time: &str) -> Json {
    let title = task.node["title"].as_text().map(|title| title.trim().slice(0, MAX_TITLE)).filter(|title| !title.is_empty());
    let title = title.unwrap_or_else(|| "Untitled".into());
    let mut context = no_context();
    context.set("dataDirectory", Text::from(chats.directory().to_string_lossy()));
    object! {
        "id": format!("work_{}", random_uuid()), "goalId": task.goal_id, "taskId": &task.node["id"], "title": &title, "status": "ready", "revision": 0,
        "createdAt": time, "updatedAt": time, "agents": list![], "lease": Json::Null, "messages": list![],
        "request": object! { "messageId": Json::Null, "objective": title, "acceptanceCriteria": list![], "constraints": list![] },
        "context": context,
        "checkpoint": first_checkpoint(Json::Null, "Work has not started.", "Read the task and begin the first step.", time),
    }
}

/// Messages the agent has not read yet. The newest ones, short, so that a claim stays small.
fn chat_view(thread: &Json) -> Json {
    if !has_chat(thread) {
        return Json::Null;
    }
    let messages = thread["messages"].items();
    let read = messages.iter().position(|message| message["id"] == thread["checkpoint"]["throughMessageId"]).map_or(0, |read| read + 1);
    let unread = &messages[read..];
    let latest = unread[unread.len().saturating_sub(3)..].iter().map(|message| {
        object! {
            "id": &message["id"], "from": &message["author"]["id"], "type": &message["type"],
            "preview": message["body"].as_text().map(|body| body.slice(0, 300)), "fromMember"?: is_from_member(message).then_some(true),
        }
    });
    object! {
        "chatId": &thread["id"], "unreadCount": unread.len(), "latestMessageId": messages.last().map(|message| &message["id"]),
        "latest": latest.collect::<Json>(),
        "note"?: (!unread.is_empty()).then_some("Read the chat with goaal_chat_get_thread before you continue."),
    }
}

fn work_view(chats: &Chats, task: TaskPlace<'_>, thread: Option<&Json>, team: &Json, shared: &Json) -> Result<Json> {
    let node = task.node;
    let rules = chats.rules()?;
    let lease = thread.map(|thread| &thread["lease"]).filter(|lease| lease.is_truthy());
    let is_expired = thread.is_some_and(|thread| claim_status(chats, thread, true, true).lease_expired);
    let active = lease.filter(|_| !is_expired).map(|lease| match lease["agentId"].as_text().and_then(parse_agent_id) {
        Some(agent) => agent.name.into(),
        None => lease["agentId"].clone(),
    });
    let (needs, next_agent) = needs_and_next(team, &node["id"]);
    let chat = thread.filter(|thread| has_chat(thread));
    let view = chat.map(|thread| status_view(thread, shared));
    let status = view.as_ref().map(|view| view.status.clone()).or_else(|| thread.map(|thread| thread["status"].clone()));
    let mut shown = object! { "task": object! {
        "taskId": &node["id"], "shortId": &node["shortId"], "goalId": task.goal_id, "title": &node["title"],
        "state": state_of(chats, node, uses_review(task.root))?,
    } };
    extend(&mut shown, rules.ask("rulesView", &[task.root, &node["id"]])?);
    let assignee = &node["assignee"];
    extend(
        &mut shown,
        object! {
            "assignedTo": if assignee.is_truthy() { rules.ask("personLabel", &[assignee])? } else { Json::Null },
            "workingNow": active.clone(),
            "status": status.unwrap_or_else(|| "not_started".into()),
            "claimExpired"?: (lease.is_some() && active.is_none()).then_some(true),
            "needsUserOk"?: view.is_some_and(|view| view.needs_user_ok).then_some(true),
            "progress"?: thread.map(|thread| &thread["checkpoint"]),
            "needs": needs, "nextAgent": next_agent,
            "request"?: chat.map(|thread| &thread["request"]),
            "chat": thread.map(chat_view),
        },
    );
    Ok(shown)
}

/// What still has to be done in the task, so that finishing never ticks something by itself.
fn open_parts(chats: &Chats, task: TaskPlace<'_>) -> Result<Vec<Text>> {
    let review_on = uses_review(task.root);
    let mut parts = Vec::new();
    let notes = &task.node["notes"];
    let stats = if notes.is_null() { Json::Null } else { chats.rules()?.ask("checklistStats", &[notes])? };
    let left = stats["total"].as_integer().unwrap_or(0) - stats["done"].as_integer().unwrap_or(0);
    if left > 0 {
        parts.push(format!("{left} open checkbox{}", if left == 1 { "" } else { "es" }).into());
    }
    let mut open = Vec::new();
    for child in task.node["children"].items() {
        if state_of(chats, child, review_on)? != "complete" {
            open.push(&child["title"]);
        }
    }
    if !open.is_empty() {
        let mut text = Text::from("open subtasks: ");
        for (index, title) in open.iter().take(5).enumerate() {
            text.push_str(if index > 0 { ", \"" } else { "\"" });
            title.as_text().into_iter().flat_map(Text::utf16).for_each(|unit| text.push_unit(unit));
            text.push('"');
        }
        if open.len() > 5 {
            text.push_str(&format!(" and {} more", open.len() - 5));
        }
        parts.push(text);
    }
    Ok(parts)
}

/// Whether the task itself allows this. Returns what is still open in it, when it is to be finished.
fn check_task(chats: &Chats, task: TaskPlace<'_>, action: Option<WorkAction>, args: &Json) -> Result<Vec<Text>> {
    let state = state_of(chats, task.node, uses_review(task.root))?;
    let refuse = |message: &str| Err(ToolError::new(message));
    match action {
        Some(WorkAction::Claim) if state == "review" => refuse("This task is in Review and waits for the user."),
        Some(WorkAction::Claim) if state != "open" => {
            refuse("This task is already complete. If your user wants more work on it, they need to reopen it first.")
        }
        Some(WorkAction::Claim) => {
            let is_new = || Ok::<_, ToolError>(!chats.read_goal(task.goal_id)?.iter().any(|thread| thread["taskId"] == task.node["id"]));
            if !args["userAgreed"].is_truthy() && may_hold_others_tasks(chats.directory(), task.goal_id, Some(task.root)) && is_new()? {
                return refuse(
                    "This goal is or was shared, and another member may have added this task. Ask your own user first. If they agree, call claim_task again with userAgreed true.",
                );
            }
            Ok(Vec::new())
        }
        Some(WorkAction::Resume) if state == "complete" => {
            refuse("This task is complete. Reopen the task itself first, if your user asks: set_task_state, or toggle_task in goals without a review step.")
        }
        Some(WorkAction::Finish) => {
            let left = open_parts(chats, task)?;
            if !uses_review(task.root) && !left.is_empty() {
                let left: Vec<_> = left.iter().map(Text::to_lossy).collect();
                return Err(ToolError::new(format!("Not finished yet: {}. Do or tick them first, or hand the task off with hand_off_task.", left.join("; "))));
            }
            Ok(left)
        }
        _ => Ok(Vec::new()),
    }
}

/// The input of a tool as `change_work` takes it.
fn work_args(thread: &Json, args: &Json) -> Json {
    let last = &thread["checkpoint"];
    let mut work = args.clone();
    work.set("reopens", true);
    work.set("leaseId", &args["claimId"]);
    work.set("status", if args["status"] == *"blocked" { "blocked" } else { "ready" });
    if args.get("summary").is_some() {
        // What is left out stays as it was. Blockers do not: work goes on, so they are solved.
        let kept = |name: &str| args.get(name).unwrap_or(&last[name]).clone();
        // Without readMessageId, newer messages stay unread.
        let through = args.get("readMessageId").unwrap_or(&last["throughMessageId"]);
        work.set(
            "checkpoint",
            object! {
                "throughMessageId": if through.is_null() { "".into() } else { through.clone() }, "summary": &args["summary"], "nextStep": &args["nextStep"],
                "completedSteps": kept("completedSteps"), "decisions": kept("decisions"), "artifacts": kept("artifacts"), "checks": kept("checks"),
                "pendingOperations": kept("pendingOperations"), "blockers": args.get("blockers").cloned().unwrap_or_else(|| list![]),
            },
        );
    }
    if let Some(new) = args.get("context") {
        let mut context = thread["context"].clone();
        context.remove("dataDirectory");
        extend(&mut context, new.clone());
        work.set("context", context);
    }
    work
}

pub fn call_work_tool(chats: &Chats, name: &str, input: &Json) -> Result<Json> {
    if !is_work_tool(name) {
        return Err(ToolError::new(format!("Unknown task tool: {name}")));
    }
    let args = &catalog().check(name, input, &*chats.rules()?)?;
    if is_members_id(&args["userId"]) || is_members_id(&args["agentId"]) {
        return Err(ToolError::new(format!("IDs that start with {MEMBER_PREFIX} belong to other members of a shared goal. Use your own.")));
    }
    let workspace = chats.goals()?;
    let reference = text_of(args, "taskId");
    let task = find_task(&workspace, &chats.resolve_task(&workspace, &reference)?.into())
        .ok_or_else(|| ToolError::new(format!("Task not found: {reference}. Call search_tasks or get_goal_map to find task IDs.")))?;
    let (goal_id, task_id) = (task.goal_id, &task.node["id"]);
    if name == "get_task_work" {
        let threads = chats.read_goal(goal_id)?;
        let thread = threads.iter().find(|thread| thread["taskId"] == *task_id);
        return work_view(chats, task, thread, &chats.read_goal_team(goal_id)?, &chats.read_goal_shared(goal_id)?);
    }
    let action = work_action(name, &args["status"]);
    let left = check_task(chats, task, action, args)?;

    let mut done = None;
    let mut result = chats.change(goal_id, |goal| {
        let now = chats.now();
        let place = match goal.threads.iter().position(|thread| thread["taskId"] == *task_id) {
            Some(place) => place,
            None if !matches!(action, Some(WorkAction::Claim | WorkAction::Pause | WorkAction::Resume | WorkAction::Cancel)) => {
                return Err(ToolError::new("Nobody has started this task yet. Call claim_task first."));
            }
            None if action == Some(WorkAction::Resume) => {
                return Err(ToolError::new("Nobody has started this task yet, so there is nothing to reopen. Call claim_task to start it."));
            }
            None => {
                goal.threads.push(new_work(chats, task, &time::iso(now)));
                goal.threads.len() - 1
            }
        };
        let claim_of = |thread: &Json| object! { "id": &thread["lease"]["id"], "expiresAt": &thread["lease"]["expiresAt"] };
        let Some(action) = action else {
            let thread = &mut goal.threads[place];
            require_owner(chats, thread, &args["agentId"], &args["claimId"], &TOOLS)?;
            renew_lease(thread, now);
            return Ok(object! { "taskId": task_id, "claim": claim_of(thread), "chat": chat_view(thread) });
        };
        let work = work_args(&goal.threads[place], args);
        let changed = change_work(chats, goal, place, action, &work, &TOOLS)?;
        let thread = &goal.threads[place];
        let mut answer = object! { "agentId"?: changed.agent_id.clone(), "claim"?: thread["lease"].is_truthy().then(|| claim_of(thread)) };
        extend(&mut answer, work_view(chats, task, Some(thread), &goal.team, &goal.shared)?);
        if action == WorkAction::Claim {
            answer.set("notes", task.node.get("notes").filter(|notes| !notes.is_null()).cloned().unwrap_or_else(|| "".into()));
        }
        done = Some((action, changed));
        Ok(answer)
    })?;
    let Some((action, done)) = done else { return Ok(result) };
    let saved = finish_work(chats, task_id, action, &done, true);
    if !saved["taskState"].is_truthy() {
        extend(&mut result, saved);
        return Ok(result);
    }
    if let Some(shown) = result.get_mut("task") {
        shown.set("state", &saved["taskState"]);
    }
    if !left.is_empty() {
        result.set("stillOpen", left.into_iter().map(Json::from).collect::<Json>());
    }
    Ok(result)
}
