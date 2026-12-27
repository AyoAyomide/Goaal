//! Work on a task: who does it now, how far it is, and how it is handed on. The task tools
//! (work_tools.rs) and the older chat tools (chat_tools.rs) both use these rules, on the same
//! record, so a task never has two owners. A chat is optional: if the task has one, it is told what
//! happens here.
use goaal_base::{Json, Text, list, object, random_uuid, time};

use crate::chat_on_call::{is_agent_of, new_agent_id};
use crate::chat_schema::{date, has_chat, is_terminal, list_mut};
use crate::chat_shared::{CLAIMED, RECOVERED, is_from_member, status_change_id, status_view};
use crate::chat_team::{agent_skills, needs_and_next, remember_skills, set_task_needs, split_skills};
use crate::identity::parse_agent_id;
use crate::tree::{find_node, find_node_mut, tabs};
use crate::{Chats, Error, GoalChats, Result};

pub const CLAIM_SECONDS: i64 = 120;
/// The longest text that a message can hold.
const MAX_BODY: usize = 20_000;

/// The tools that errors point to: those the agent is using.
pub struct ToolNames {
    pub read: &'static str,
    pub claim: &'static str,
    pub resume: &'static str,
}

#[derive(Clone, Copy)]
pub struct TaskPlace<'a> {
    pub goal_id: &'a str,
    pub root: &'a Json,
    pub node: &'a Json,
}

pub fn find_task<'a>(workspace: &'a Json, id: &Json) -> Option<TaskPlace<'a>> {
    let id = id.as_str()?;
    tabs(workspace).iter().find_map(|tab| {
        let root = &tab["tree"];
        find_node(root, id).map(|node| TaskPlace { goal_id: tab["id"].as_str().unwrap_or_default(), root, node })
    })
}

pub fn uses_review(root: &Json) -> bool {
    root["reviewStep"] == Json::Bool(true)
}

/// `open`, `review` or `complete`, in a goal with or without a review step.
pub fn state_of(chats: &Chats, node: &Json, review_on: bool) -> Result<String> {
    Ok(chats.rules()?.ask("measure", &[node, &review_on.into()])?["state"].as_str().unwrap_or_default().to_owned())
}

pub fn needs_ok(tools: &ToolNames) -> String {
    format!("Another member wants this work done. Ask your own user first. Only if they agree, call {}, then claim the task.", tools.resume)
}

/// `agent:<provider>:<name>`, as a task names who works on it.
fn agent_ref(provider: &Json, name: &Json) -> Json {
    let text = |value: &Json| value.as_text().map(|text| text.to_lossy().into_owned()).unwrap_or_default();
    format!("agent:{}:{}", text(provider), text(name)).into()
}

fn label_of(chats: &Chats, person: &Json) -> Result<Json> {
    Ok(chats.rules()?.ask("personLabel", &[person])?)
}

fn show(text: &Json) -> std::borrow::Cow<'_, str> {
    text.as_text().map(Text::to_lossy).unwrap_or_default()
}

/// A task that is assigned can only be worked on by its assignee.
pub fn require_assignee(chats: &Chats, node: &Json, person: &Json) -> Result<()> {
    let assignee = &node["assignee"];
    if !assignee.is_truthy() || chats.rules()?.ask("samePerson", &[assignee, person])?.is_truthy() {
        return Ok(());
    }
    let is_member = chats.rules()?.ask("parsePerson", &[assignee])?["memberId"].is_truthy();
    let member = if is_member { ", of another member of this shared goal" } else { "" };
    Err(Error::new(format!(
        "This task is assigned to {}{member}. Leave it to them. If your user wants you to do it, ask them to reassign it (assign_task, or goaal task assign in the CLI).",
        show(&label_of(chats, assignee)?)
    )))
}

/// What [`save_task`] writes on the task.
#[derive(Default)]
pub struct TaskChange {
    /// Who worked on it.
    pub worker: Option<Json>,
    pub finished: bool,
    pub reopened: bool,
    /// Finished work also completes the task in a goal without a review step.
    pub completes: bool,
}

/// Notes on the task itself who works on it and, in a goal with a review step, moves it: to Review when
/// its chat is finished, to Open when the user sends it back. It runs once the chat is saved, so the
/// goal and the chat are never locked together, and a failure here does not undo what the chat says.
/// Returns `{"taskState"?, "task"?}`, or `{"taskNotSaved"}` with the reason.
pub fn save_task(chats: &Chats, task_id: &Json, change: &TaskChange) -> Json {
    chats.workspace().update(|workspace| write_task(chats, workspace, task_id, change)).unwrap_or_else(|error: Error| object! { "taskNotSaved": error.message })
}

fn write_task(chats: &Chats, workspace: &mut Json, task_id: &Json, change: &TaskChange) -> Result<Json> {
    let rules = chats.rules()?;
    let deleted = || Error::new("The task was deleted.");
    let id = task_id.as_str().ok_or_else(deleted)?;
    let goals = list_mut(workspace, "tabs").ok_or_else(deleted)?;
    let goal = goals.iter_mut().find(|goal| find_node(&goal["tree"], id).is_some()).ok_or_else(deleted)?;
    let goal_id = goal["id"].clone();
    let root = goal.get_mut("tree").ok_or_else(deleted)?;
    if let Some(worker) = &change.worker {
        let node = find_node_mut(root, id).ok_or_else(deleted)?;
        rules.change("recordWorker", &mut [node, &mut worker.clone(), &mut time::iso(chats.now()).into(), &mut change.finished.into()])?;
    }
    // By its place in the goal: the rule changes the tasks around it too.
    let set_state = |root: &mut Json, state: &str| rules.change("onTask", &mut [&mut "setTaskState".into(), root, &mut id.into(), &mut state.into()]);
    let linked = |root: &Json, state: &str| -> Result<Json> {
        let node = find_node(root, id).ok_or_else(deleted)?;
        let task = TaskPlace { goal_id: goal_id.as_str().unwrap_or_default(), root, node };
        Ok(object! { "taskState": state, "task": linked_task(chats, Some(task), true)? })
    };
    if !uses_review(root) {
        if !change.finished || !change.completes {
            return Ok(Json::Object(Default::default()));
        }
        set_state(root, "complete")?;
        return linked(root, "complete");
    }
    let state_now = |root: &Json| state_of(chats, find_node(root, id).unwrap_or(&Json::Null), true);
    if change.finished && state_now(root)? == "open" {
        set_state(root, "review")?;
    }
    if change.reopened && state_now(root)? != "open" {
        set_state(root, "open")?;
    }
    rules.change("settleReview", &mut [root])?;
    if change.finished || change.reopened { linked(root, &state_now(root)?) } else { Ok(Json::Object(Default::default())) }
}

/// Makes a finished chat ready again, with what the user wants changed as its next step.
pub fn reopen(thread: &mut Json, user_id: &Json, reason: &Text, time: &str) -> Result<Option<Json>> {
    thread.set("status", "ready");
    thread.set("statusAt", time);
    if let Some(checkpoint) = thread.get_mut("checkpoint") {
        checkpoint.remove("rules");
        checkpoint.set("nextStep", with_text("The user sent this back: ", reason));
    }
    note(thread, by_user(user_id, with_text("ready: ", reason)), time)
}

/// Text that can hold half an emoji, after text that can't.
fn with_text(start: &str, end: &Text) -> Text {
    let mut text = Text::from(start);
    end.utf16().for_each(|unit| text.push_unit(unit));
    text
}

fn by_user(user_id: &Json, body: Text) -> NewMessage {
    NewMessage {
        author: object! { "kind": "user", "id": user_id },
        kind: "decision".into(),
        body: body.into(),
        reply_to: Json::Null,
        client_request_id: Some(status_change_id().into()),
    }
}

pub struct ClaimStatus {
    pub lease_expired: bool,
    pub claimable: bool,
}

/// `open`: nothing another member did stops an agent here (see [`status_view`]).
pub fn claim_status(chats: &Chats, thread: &Json, task_exists: bool, open: bool) -> ClaimStatus {
    let lease_expired = thread["lease"].is_truthy() && date(&thread["lease"]["expiresAt"]) <= chats.now() as f64;
    let status = &thread["status"];
    ClaimStatus { lease_expired, claimable: task_exists && open && (*status == *"ready" || (*status == *"in_progress" && lease_expired)) }
}

/// The task of a chat, as chat tools show it.
pub fn linked_task(chats: &Chats, task: Option<TaskPlace<'_>>, include_notes: bool) -> Result<Json> {
    let Some(task) = task else { return Ok(object! { "exists": false }) };
    let state = state_of(chats, task.node, uses_review(task.root))?;
    let is_complete = state == "complete";
    Ok(object! {
        "exists": true, "goalId": task.goal_id,
        "node": object! {
            "id": &task.node["id"], "title": &task.node["title"], "notes"?: task.node.get("notes").filter(|_| include_notes),
            "state": state, "completed": is_complete,
        },
    })
}

pub struct NewMessage {
    /// `{"kind", "id"}`
    pub author: Json,
    /// `type` in the saved message.
    pub kind: Json,
    pub body: Json,
    pub reply_to: Json,
    /// None: a new one.
    pub client_request_id: Option<Json>,
}

/// Adds a message to a chat, and returns it.
pub fn append(thread: &mut Json, new: NewMessage, time: &str) -> Result<Json> {
    let messages = thread["messages"].items();
    if new.reply_to.is_truthy() && !messages.iter().any(|message| message["id"] == new.reply_to) {
        return Err(Error::new("Reply message not found in this chat. Call goaal_chat_get_thread to see its message ids."));
    }
    let message = object! {
        "id": format!("msg_{}", random_uuid()), "clientRequestId": new.client_request_id.unwrap_or_else(|| random_uuid().into()),
        "sequence": messages.len() + 1, "author": new.author, "type": new.kind, "createdAt": time, "replyTo": new.reply_to, "body": new.body,
    };
    if let Some(messages) = list_mut(thread, "messages") {
        messages.push(message.clone());
    }
    thread.set("updatedAt", time);
    Ok(message)
}

/// Tells the chat, if the task has one, what happened to the work. It only informs: the work record is
/// what counts.
pub fn note(thread: &mut Json, message: NewMessage, time: &str) -> Result<Option<Json>> {
    thread.set("updatedAt", time);
    if !has_chat(thread) {
        return Ok(None);
    }
    let reply_to = thread["request"]["messageId"].clone();
    append(thread, NewMessage { reply_to, ..message }, time).map(Some)
}

pub fn require_owner(chats: &Chats, thread: &Json, agent_id: &Json, lease_id: &Json, tools: &ToolNames) -> Result<()> {
    let lease = &thread["lease"];
    let is_owner = thread["status"] == *"in_progress" && lease.is_truthy() && lease["agentId"] == *agent_id && lease["id"] == *lease_id;
    if !is_owner || date(&lease["expiresAt"]) <= chats.now() as f64 {
        return Err(Error::new(format!(
            "You need a current lease for this task: your claim ended, or was never made. Call {}, then {}, before you continue.",
            tools.read, tools.claim
        )));
    }
    Ok(())
}

/// Keeps a claim for another [`CLAIM_SECONDS`].
pub fn renew_lease(thread: &mut Json, now: i64) {
    if let Some(lease) = thread.get_mut("lease") {
        lease.set("heartbeatAt", time::iso(now));
        lease.set("expiresAt", time::iso(now + CLAIM_SECONDS * 1000));
    }
}

fn has_joined(thread: &Json, agent_id: &Json) -> bool {
    thread["agents"].items().iter().any(|agent| agent["id"] == *agent_id)
}

/// Agents and tools speak for an agent that joined or claimed this chat.
pub fn require_joined(thread: &Json, agent_id: &Json) -> Result<()> {
    if has_joined(thread, agent_id) { Ok(()) } else { Err(Error::new("Join this chat first (goaal_chat_join) and post with the agentId it returns.")) }
}

fn push_agent(thread: &mut Json, agent_id: &Json, time: &str) {
    if let Some(agents) = list_mut(thread, "agents") {
        agents.push(object! { "id": agent_id, "joinedAt": time });
    }
}

/// Adds a new session of an agent to a chat, and returns its ID.
pub fn add_agent(thread: &mut Json, provider: &Json, name: &Json, time: &str) -> Json {
    let id = new_agent_id(provider, name);
    push_agent(thread, &id, time);
    id
}

/// `ending` comes after the summary in the message.
fn save_checkpoint(thread: &mut Json, checkpoint: &Json, time: &str, agent_id: &Json, kind: &str, ending: &Text) -> Result<Option<Json>> {
    let mut checkpoint = checkpoint.clone();
    if !has_chat(thread) {
        checkpoint.set("throughMessageId", Json::Null);
        checkpoint.set("updatedAt", time);
        thread.set("checkpoint", checkpoint);
        thread.set("updatedAt", time);
        return Ok(None);
    }
    let messages = thread["messages"].items();
    let position = |id: &Json| messages.iter().position(|message| message["id"] == *id);
    let read = position(&checkpoint["throughMessageId"]);
    // Empty: nothing in the chat was read yet.
    if read.is_none() && checkpoint["throughMessageId"].is_truthy() {
        return Err(Error::new("Checkpoint throughMessageId is not a message in this chat. Use the last message you have read."));
    }
    if read < position(&thread["checkpoint"]["throughMessageId"]) {
        return Err(Error::new("Checkpoint throughMessageId is older than the saved checkpoint. Read the newer messages first."));
    }
    let unread = &messages[read.map_or(0, |read| read + 1)..];
    if kind == "completion" && unread.iter().any(|message| message["author"]["kind"] == *"user" && !is_from_member(message)) {
        return Err(Error::new("Unread user messages: read the chat before completing it."));
    }
    let all_read = unread.is_empty();
    let summary = checkpoint["summary"].as_text().cloned().unwrap_or_default();
    let body = if ending.is_empty() {
        summary
    } else {
        let mut body = summary.slice(0, MAX_BODY - ending.length() - 1);
        body.push(' ');
        ending.utf16().for_each(|unit| body.push_unit(unit));
        body
    };
    let new = NewMessage {
        author: object! { "kind": "agent", "id": agent_id },
        kind: kind.into(),
        body: body.into(),
        reply_to: thread["request"]["messageId"].clone(),
        client_request_id: None,
    };
    let message = append(thread, new, time)?;
    // With nothing unread in between, the checkpoint also covers its own message.
    let through = if all_read { message["id"].clone() } else { checkpoint["throughMessageId"].clone() };
    checkpoint.set("throughMessageId", if through.is_truthy() { through } else { Json::Null });
    checkpoint.set("updatedAt", time);
    thread.set("checkpoint", checkpoint);
    Ok(Some(message))
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum WorkAction {
    Claim,
    Save,
    Handoff,
    Finish,
    Pause,
    Resume,
    Cancel,
}

#[derive(Default)]
pub struct WorkResult {
    pub message: Option<Json>,
    pub agent_id: Option<Json>,
    pub reopened: bool,
}

/// Changes the work record at `place` in `goal.threads`. Runs under the goal's chat lock.
///
/// `args` is the checked input of the tools: `providerHandle`, `agentName`, `agentId`, `skills`, `leaseId`,
/// `userId`, `reason`, `checkpoint`, `context`, `status` (ready or blocked), `needs` and `nextAgent`. When
/// finishing also `rules`, the answers to the task's rules, and `brokenRulesAccepted`. With `reopens`,
/// finished or cancelled work may be opened again, also without a review step.
pub fn change_work(chats: &Chats, goal: &mut GoalChats, place: usize, action: WorkAction, args: &Json, tools: &ToolNames) -> Result<WorkResult> {
    let result = match action {
        WorkAction::Claim => claim(chats, goal, place, args, tools)?,
        WorkAction::Pause | WorkAction::Resume | WorkAction::Cancel => set_status(chats, goal, place, action, args)?,
        WorkAction::Save | WorkAction::Handoff | WorkAction::Finish => save_progress(chats, goal, place, action, args, tools)?,
    };
    let thread = &mut goal.threads[place];
    thread.set("revision", thread["revision"].as_number().unwrap_or(0.0) + 1.0);
    Ok(result)
}

fn claim(chats: &Chats, goal: &mut GoalChats, place: usize, args: &Json, tools: &ToolNames) -> Result<WorkResult> {
    let now = chats.now();
    let time = time::iso(now);
    let GoalChats { threads, team, shared, .. } = goal;
    let thread = &mut threads[place];
    let (provider, name) = (&args["providerHandle"], &args["agentName"]);
    let workspace = chats.goals()?;
    let task = find_task(&workspace, &thread["taskId"]);
    let other = status_view(thread, shared);
    let current = claim_status(chats, thread, task.is_some(), other.open);
    let refuse = |message: String| Err(Error::new(message));
    let Some(task) = task else {
        return refuse("The linked task was deleted. Chat history is preserved, but this task cannot be claimed.".into());
    };
    if other.needs_user_ok {
        return refuse(format!("This task cannot be claimed yet. {}", needs_ok(tools)));
    }
    if !other.open {
        let status = show(&other.status);
        return refuse(format!("Another member set this task to {status}. Read the chat. If your user still wants it done here, call {} first.", tools.resume));
    }
    if !current.claimable {
        let owner = if thread["lease"].is_truthy() { format!(", owned by {}", show(&thread["lease"]["agentId"])) } else { String::new() };
        return refuse(format!("Task cannot be claimed: {}{owner}. Call {} to see its status.", show(&thread["status"]), tools.read));
    }
    require_assignee(chats, task.node, &agent_ref(provider, name))?;
    let said = args.get("skills").map(|skills| split_skills(skills.items())).transpose()?;
    let given = args["agentId"].as_text().filter(|id| !id.is_empty());
    let known = given.and_then(|_| agent_skills(team, &args["agentId"]));
    if let Some(agent_id) = given {
        if !is_agent_of(agent_id, provider, name) {
            return refuse("That agentId belongs to another agent. Leave it out to get your own.".into());
        }
        // An ID from going on call in this goal also counts as joined.
        if known.is_none() {
            require_joined(thread, &args["agentId"])?;
        }
    }
    let skills = said.as_ref().or(known.as_ref()).map(|known| known["skills"].clone()).unwrap_or_default();
    let (needs, _) = needs_and_next(team, &thread["taskId"]);
    let lacking: Vec<_> = needs.items().iter().filter(|skill| !skills.items().contains(skill)).map(show).collect();
    if !lacking.is_empty() {
        return refuse(format!(
            "This task needs skills you did not list: {}. Leave it for an agent that has them. If you can use them in this session, pass skills to {} or call goaal_chat_set_skills.",
            lacking.join(", "),
            tools.claim
        ));
    }
    let agent_id = match given {
        Some(_) => args["agentId"].clone(),
        None => add_agent(thread, provider, name, &time),
    };
    if !has_joined(thread, &agent_id) {
        push_agent(thread, &agent_id, &time);
    }
    if let Some(said) = &said {
        remember_skills(team, &agent_id, provider, name, said, &time);
    }
    thread.set("status", "in_progress");
    thread.set("lease", object! { "id": format!("lease_{}", random_uuid()), "agentId": &agent_id });
    renew_lease(thread, now);
    thread.set("statusAt", &time);
    let new = NewMessage {
        author: object! { "kind": "agent", "id": &agent_id },
        kind: "progress".into(),
        body: if current.lease_expired { RECOVERED } else { CLAIMED }.into(),
        reply_to: Json::Null,
        client_request_id: None,
    };
    Ok(WorkResult { message: note(thread, new, &time)?, agent_id: Some(agent_id), reopened: false })
}

/// Pauses, resumes or cancels, because the user asked.
fn set_status(chats: &Chats, goal: &mut GoalChats, place: usize, action: WorkAction, args: &Json) -> Result<WorkResult> {
    let time = time::iso(chats.now());
    let GoalChats { threads, team, shared, .. } = goal;
    let thread = &mut threads[place];
    let workspace = chats.goals()?;
    let reason = args["reason"].as_text().cloned().unwrap_or_default();
    let status = thread["status"].clone();
    let reopens = args["reopens"].is_truthy();
    if action == WorkAction::Resume
        && let Some(task) = find_task(&workspace, &thread["taskId"])
        && ((status == *"done" && (uses_review(task.root) || reopens)) || (status == *"cancelled" && reopens))
    {
        return Ok(WorkResult { message: reopen(thread, &args["userId"], &reason, &time)?, agent_id: None, reopened: true });
    }
    if is_terminal(&status) {
        return Err(Error::new(format!("Cannot change a {} task.", show(&status))));
    }
    if action == WorkAction::Resume && status != *"blocked" && status != *"paused" && status_view(thread, shared).open {
        return Err(Error::new("Only paused or blocked tasks can be returned to ready. Use claim to start ready work."));
    }
    let next = match action {
        WorkAction::Pause => "paused",
        WorkAction::Cancel => "cancelled",
        _ => "ready",
    };
    thread.set("status", next);
    thread.set("statusAt", &time);
    thread.set("lease", Json::Null);
    let message = note(thread, by_user(&args["userId"], with_text(&format!("{next}: "), &reason)), &time)?;
    let task_id = thread["taskId"].clone();
    if let Some(checkpoint) = thread.get_mut("checkpoint") {
        match next {
            "cancelled" => checkpoint.set("nextStep", Json::Null),
            "ready" => checkpoint.set("blockers", list![]),
            _ => {}
        }
    }
    // Agents on call for this task only stop when the user pauses or cancels it.
    if next != "ready"
        && let Some(entries) = list_mut(team, "onCall")
    {
        entries.retain(|entry| entry["taskId"] != task_id);
    }
    Ok(WorkResult { message, agent_id: args.get("agentId").cloned(), reopened: false })
}

fn save_progress(chats: &Chats, goal: &mut GoalChats, place: usize, action: WorkAction, args: &Json, tools: &ToolNames) -> Result<WorkResult> {
    let time = time::iso(chats.now());
    let GoalChats { threads, team, .. } = goal;
    let thread = &mut threads[place];
    let agent_id = &args["agentId"];
    require_owner(chats, thread, agent_id, &args["leaseId"], tools)?;
    let checkpoint = &args["checkpoint"];
    let blockers = checkpoint["blockers"].items();
    let checks = checkpoint["checks"].items();
    let is_blocked = args["status"] == *"blocked";
    let wrong = |condition: bool, message: &str| if condition { Err(Error::new(message)) } else { Ok(()) };
    let task_id = thread["taskId"].clone();
    let mut ending = Text::default();
    let mut rules = Json::Null;
    let kind = match action {
        WorkAction::Finish => {
            let is_unfinished = checkpoint["pendingOperations"].items().iter().any(|item| item["state"] != *"confirmed");
            wrong(
                !checkpoint["nextStep"].is_null() || !blockers.is_empty() || is_unfinished,
                "Completion requires no next step, blockers, or unfinished operations.",
            )?;
            let criteria = &thread["request"]["acceptanceCriteria"];
            let has_passed = |check: &Json| check["result"] == *"passed";
            let is_proven = |criterion: &Json| checks.iter().any(|check| check["name"] == *criterion && has_passed(check));
            if !checks.iter().all(has_passed) || !criteria.items().iter().all(is_proven) {
                return Err(Error::new(format!(
                    "Each acceptance criterion needs a passed check with evidence, named with the exact text of the criterion. All recorded checks must pass. Criteria: {criteria}"
                )));
            }
            if let Some(task) = find_task(&chats.goals()?, &task_id) {
                let options = object! { "reviewOn": uses_review(task.root), "accepted"?: args.get("brokenRulesAccepted") };
                // The rule takes an empty list and no list in the same way.
                let answers = args.get("rules").cloned().unwrap_or_else(|| list![]);
                rules = chats.rules()?.ask("answerRules", &[task.root, &task.node["id"], &answers, &options])?;
            }
            let broken: Vec<String> = rules
                .items()
                .iter()
                .filter(|answer| !answer["followed"].is_truthy())
                .map(|answer| format!("\"{}\" ({})", show(&answer["text"]), show(&answer["note"])))
                .collect();
            if !broken.is_empty() {
                ending = Text::from(format!("Rules not followed: {}", broken.join("; "))).slice(0, 10_000);
            }
            "completion"
        }
        _ => {
            wrong(!checkpoint["nextStep"].is_truthy(), "A checkpoint needs a concrete next step.")?;
            if action == WorkAction::Handoff {
                wrong(is_blocked && blockers.is_empty(), "A blocked handoff must explain its blockers.")?;
                wrong(!is_blocked && !blockers.is_empty(), "Resolve blockers or hand off with status blocked.")?;
                ending = hand_on(chats, team, &task_id, args, &time)?;
                "handoff"
            } else {
                "progress"
            }
        }
    };
    let message = save_checkpoint(thread, checkpoint, &time, agent_id, kind, &ending)?;
    if !rules.items().is_empty()
        && let Some(checkpoint) = thread.get_mut("checkpoint")
    {
        checkpoint.set("rules", rules);
    }
    if let Some(context) = args.get("context") {
        let mut context = context.clone();
        context.set("dataDirectory", Text::from(chats.directory().to_string_lossy()));
        thread.set("context", context);
    }
    if action != WorkAction::Save {
        thread.set("status", if action == WorkAction::Finish { "done".into() } else { args["status"].clone() });
        thread.set("statusAt", &time);
        thread.set("lease", Json::Null);
    }
    Ok(WorkResult { message, agent_id: Some(agent_id.clone()), reopened: false })
}

/// Notes what the next step needs and who should take it, and returns the words that say so.
fn hand_on(chats: &Chats, team: &mut Json, task_id: &Json, args: &Json, time: &str) -> Result<Text> {
    let needs = match args.get("needs") {
        Some(needs) => unique(needs),
        None => needs_and_next(team, task_id).0,
    };
    let next = args["nextAgent"].as_text().map(|name| name.to_lossy().trim_start_matches('@').to_owned());
    if let (Some(next), Some(task)) = (&next, find_task(&chats.goals()?, task_id)) {
        let assignee = &task.node["assignee"];
        if assignee.is_truthy() {
            let person = chats.rules()?.ask("parsePerson", &[assignee])?;
            if person.is_null() || show(&person["name"]).to_lowercase() != next.to_lowercase() {
                return Err(Error::new(format!(
                    "This task is assigned to {}, so it cannot go to {next}. Ask your user to reassign it (assign_task) first, or hand off without nextAgent.",
                    show(&label_of(chats, assignee)?)
                )));
            }
        }
    }
    let skills: Vec<_> = needs.items().iter().map(show).collect();
    let mut words = Vec::new();
    words.extend(next.as_ref().map(|next| format!("Next: @{next}.")));
    words.extend((!skills.is_empty()).then(|| format!("Needs: {}.", skills.join(", "))));
    let ending = words.join(" ").into();
    set_task_needs(team, task_id, needs, next.into(), time);
    Ok(ending)
}

/// The items of a list, each once.
pub fn unique(list: &Json) -> Json {
    let mut found: Vec<Json> = Vec::new();
    for item in list.items() {
        if !found.contains(item) {
            found.push(item.clone());
        }
    }
    found.into()
}

/// Writes the result on the task itself, once the work record is saved. `completes`: finished work also
/// completes the task in a goal without a review step. The older chat tools leave that to toggle_task.
pub fn finish_work(chats: &Chats, task_id: &Json, action: WorkAction, done: &WorkResult, completes: bool) -> Json {
    if done.reopened {
        return save_task(chats, task_id, &TaskChange { reopened: true, ..TaskChange::default() });
    }
    if action != WorkAction::Claim && action != WorkAction::Finish {
        return Json::Object(Default::default());
    }
    // Agent IDs from before names and providers say nothing about who it is.
    let worker = done.agent_id.as_ref().and_then(Json::as_text).and_then(parse_agent_id).map(|agent| agent_ref(&agent.provider.into(), &agent.name.into()));
    save_task(chats, task_id, &TaskChange { worker, finished: action == WorkAction::Finish, reopened: false, completes })
}
