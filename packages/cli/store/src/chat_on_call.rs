//! Agents that keep work moving while the user is away: they go on call for a goal, check their
//! inbox on their own schedule, and leave when nothing is left. A check is a signal to look, not
//! permission to act: agents only claim tasks that are assigned to them, that were handed on, or that
//! the user asked for in a chat.
//!
//! `args` is the checked input of the tools, as JSON.
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::ErrorKind;
use std::path::Path;

use goaal_base::{Json, Object, Text, list, object, random_uuid, time};

use crate::chat_schema::{date, list_mut};
use crate::chat_shared::{is_from_member, status_view};
use crate::chat_team::{
    agent_skills, has_all, has_ended, identity_of, limits, mentions, on_call_view, remember_skills, reserved_for, split_skills, task_needs,
};
use crate::identity::{agent_session_id, parse_agent_id};
use crate::tree::{each_node, tab, tabs};
use crate::{Chats, Error, Result};

const MINUTE: i64 = 60_000;
const LOOK_BACK_MS: i64 = 24 * 3_600_000;
const SNIPPET: usize = 300;

const SIGN_OFF: &str = r#"Remove your schedule and post a short "signing off" message in the chats you worked in."#;

/// Whether another member may have written or assigned tasks in a goal, now or earlier: `sharedIds`
/// stays set after sharing ends, and so do their tasks. Unreadable sharing settings count as shared.
pub fn may_hold_others_tasks(directory: &Path, goal_id: &str, tree: Option<&Json>) -> bool {
    if tree.is_some_and(|tree| tree["sharedIds"] == Json::Bool(true)) {
        return true;
    }
    let text = match fs::read(directory.join("shares.json")) {
        Err(error) if error.kind() == ErrorKind::NotFound => return false,
        Err(_) => return true,
        Ok(bytes) => bytes,
    };
    match String::from_utf8_lossy(&text).parse::<Json>() {
        Ok(state @ Json::Object(_)) => match &state["shares"] {
            Json::Null => false,
            Json::List(shares) => shares.iter().any(|share| share.is_null() || share["tabId"] == *goal_id),
            _ => true,
        },
        _ => true,
    }
}

/// Goals whose team knows this agent. With `only_on_call`, only as an agent on call.
fn goals_of(chats: &Chats, agent_id: &Json, only_on_call: bool) -> Result<Vec<String>> {
    let mut found = Vec::new();
    for goal_id in chats.goal_ids()? {
        let team = chats.read_goal_team(&goal_id)?;
        let is_on_call = team["onCall"].items().iter().any(|entry| entry["agentId"] == *agent_id);
        if is_on_call || (!only_on_call && team["agents"].items().iter().any(|agent| agent["id"] == *agent_id)) {
            found.push(goal_id);
        }
    }
    Ok(found)
}

/// The goal in `args`, or every goal that knows the agent.
fn goals_for(chats: &Chats, args: &Json, only_on_call: bool) -> Result<Vec<String>> {
    match args["goalId"].as_text().filter(|goal| !goal.is_empty()) {
        Some(goal) => Ok(vec![chats.resolve_goal(goal)?]),
        None => goals_of(chats, &args["agentId"], only_on_call),
    }
}

pub fn set_skills(chats: &Chats, args: &Json) -> Result<Json> {
    let agent_id = &args["agentId"];
    let said = split_skills(args["skills"].items())?;
    let goals = goals_for(chats, args, false)?;
    if goals.is_empty() {
        return Err(Error::new("No goal knows this agent yet. Join a chat (goaal_chat_join) or go on call (goaal_chat_on_call) first, or pass goalId."));
    }
    for goal_id in &goals {
        chats.change(goal_id, |goal| {
            let identity = identity_of(&goal.team, agent_id)
                .ok_or_else(|| Error::new("This agentId was not made by Goaal. Join a chat with goaal_chat_join to get one."))?;
            remember_skills(&mut goal.team, agent_id, &identity["provider"], &identity["name"], &said, &time::iso(chats.now()));
            Ok::<_, Error>(())
        })?;
    }
    Ok(object! { "agentId": agent_id, "skills": &said["skills"], "tags": &said["tags"], "goals": goals })
}

/// What one agent should look at in one goal, since its last check.
#[derive(Default)]
struct GoalInbox {
    on_call: bool,
    too_soon: bool,
    ready: Vec<Json>,
    assigned: Vec<Json>,
    handoffs: Vec<Json>,
    mentions: Vec<Json>,
    empty: bool,
    open_work: bool,
    empty_checks: i64,
}

/// Every goal and task that a check looks at.
struct Known<'a> {
    /// Every task in the workspace, by ID.
    tasks: HashMap<&'a Text, &'a Json>,
    tree: Option<&'a Json>,
    is_shared: bool,
}

/// None when the time on call has ended.
fn goal_inbox(chats: &Chats, goal_id: &str, agent_id: &Json, known: &Known<'_>) -> Result<Option<GoalInbox>> {
    let rules = chats.rules()?;
    let same_person = |a: &Json, b: &Json| -> Result<bool> { Ok(a == b || (a.as_text().is_some() && rules.ask("samePerson", &[a, b])?.is_truthy())) };
    let task_of = |thread: &Json| thread["taskId"].as_text().and_then(|id| known.tasks.get(id)).copied();
    chats.change(goal_id, |goal| {
        let now = chats.now();
        let entry = goal.team["onCall"].items().iter().find(|entry| entry["agentId"] == *agent_id);
        if entry.is_some_and(|entry| has_ended(entry, now)) {
            if let Some(entries) = list_mut(&mut goal.team, "onCall")
                && let Some(place) = entries.iter().position(|entry| entry["agentId"] == *agent_id)
            {
                entries.remove(place);
            }
            return Ok(None);
        }
        let last_check = entry.map(|entry| date(&entry["lastCheckAt"])).filter(|at| !at.is_nan());
        let too_soon = last_check.is_some_and(|at| now as f64 - at < (limits::MIN_CHECK_MINUTES * MINUTE) as f64);
        let mut inbox = GoalInbox {
            on_call: entry.is_some(),
            too_soon,
            empty_checks: entry.and_then(|entry| entry["emptyChecks"].as_integer()).unwrap_or(0),
            ..GoalInbox::default()
        };
        let team = &goal.team;
        let identity = identity_of(team, agent_id);
        let name = identity.as_ref().and_then(|identity| identity["name"].as_str()).filter(|name| !name.is_empty());
        let me = identity.as_ref().map(|identity| Json::from(format!("agent:{}:{}", text(&identity["provider"]), text(&identity["name"]))));
        let skills = agent_skills(team, agent_id).map(|known| known["skills"].clone()).unwrap_or_default();
        let since = last_check.unwrap_or((now - LOOK_BACK_MS) as f64);
        // Work that waits in Review is the user's move, not an agent's, and a complete task needs nobody.
        let states = known.tree.map(|tree| rules.ask("statesById", &[tree])).transpose()?.unwrap_or_default();
        let state_of = |id: &Json| id.as_str().and_then(|id| states.get(id)).and_then(Json::as_str);
        let is_settled = |thread: &Json| state_of(&thread["taskId"]).is_some_and(|state| state != "open");

        for thread in goal.threads.iter().filter(|thread| thread["status"] == *"ready" && status_view(thread, &goal.shared).open) {
            let Some(task) = task_of(thread).filter(|_| !is_settled(thread)) else { continue };
            let needs = task_needs(team, &thread["taskId"]);
            let is_mine = if task["assignee"].is_truthy() {
                // An assigned task is offered to its assignee only, whoever a hand-off named.
                match &me {
                    Some(me) => same_person(&task["assignee"], me)?,
                    None => false,
                }
            } else {
                reserved_for(needs, now).is_none_or(|reserved| name.is_some_and(|name| reserved.to_lossy().eq_ignore_ascii_case(name)))
            };
            if is_mine && needs.is_none_or(|needs| has_all(&skills, &needs["needs"])) {
                inbox.ready.push(object! {
                    "goalId": goal_id, "taskId": &thread["taskId"], "shortId": &task["shortId"], "title": &thread["title"], "revision": &thread["revision"],
                    "needs": needs.map_or_else(|| list![], |needs| needs["needs"].clone()), "nextAgent": needs.map(|needs| &needs["nextAgent"]),
                });
            }
        }

        // Tasks assigned to this agent that nobody has started: the assignment is the user's request. In a
        // goal that is or was shared another member may have assigned them, so there they are not listed.
        if let (Some(me), Some(tree), false) = (&me, known.tree, known.is_shared) {
            let started: HashSet<&Text> = goal.threads.iter().filter_map(|thread| thread["taskId"].as_text()).collect();
            let mut with_assignee = Vec::new();
            each_node(tree, &mut |node| with_assignee.extend(node["assignee"].as_text().map(|_| node)));
            for node in with_assignee {
                let is_started = node["id"].as_text().is_some_and(|id| started.contains(id));
                if !is_started && state_of(&node["id"]) == Some("open") && same_person(&node["assignee"], me)? {
                    inbox.assigned.push(object! { "goalId": goal_id, "taskId": &node["id"], "shortId": &node["shortId"], "title": &node["title"] });
                }
            }
        }

        // Posts from other members of a shared goal never wake an agent here.
        for thread in &goal.threads {
            let to_me = |message: &&Json| {
                !is_from_member(message)
                    && date(&message["createdAt"]) >= since
                    && message["author"]["id"] != *agent_id
                    && name.is_some_and(|name| message["body"].as_text().is_some_and(|body| mentions(body, name)))
            };
            for message in thread["messages"].items().iter().filter(to_me) {
                let mut body = message["body"].as_text().cloned().unwrap_or_default();
                if body.length() > SNIPPET {
                    body = body.slice(0, SNIPPET);
                    body.push('…');
                }
                let post = object! {
                    "goalId": goal_id, "taskId": &thread["taskId"], "shortId": task_of(thread).map(|task| &task["shortId"]), "messageId": &message["id"],
                    "from": &message["author"]["id"], "type": &message["type"], "createdAt": &message["createdAt"], "body": body,
                };
                if post["type"] == *"handoff" { inbox.handoffs.push(post) } else { inbox.mentions.push(post) }
            }
        }

        inbox.empty = inbox.ready.is_empty() && inbox.assigned.is_empty() && inbox.handoffs.is_empty() && inbox.mentions.is_empty();
        let is_open = |status: &Json| ["ready", "in_progress", "blocked"].iter().any(|open| *status == **open);
        inbox.open_work = !inbox.assigned.is_empty()
            || goal.threads.iter().any(|thread| {
                is_open(&thread["status"]) && is_open(&status_view(thread, &goal.shared).status) && task_of(thread).is_some() && !is_settled(thread)
            });
        if inbox.on_call && !too_soon {
            inbox.empty_checks = if inbox.empty { inbox.empty_checks + 1 } else { 0 };
            if let Some(entry) = list_mut(&mut goal.team, "onCall").and_then(|entries| entries.iter_mut().find(|entry| entry["agentId"] == *agent_id)) {
                entry.set("lastCheckAt", time::iso(now));
                entry.set("emptyChecks", inbox.empty_checks);
            }
        }
        Ok(Some(inbox))
    })
}

fn text(value: &Json) -> std::borrow::Cow<'_, str> {
    value.as_text().map(Text::to_lossy).unwrap_or_default()
}

/// The cheap check an on-call agent runs on its schedule. Counts as a check-in.
pub fn inbox(chats: &Chats, args: &Json) -> Result<Json> {
    let agent_id = &args["agentId"];
    let goals = goals_for(chats, args, false)?;
    if goals.is_empty() {
        let note = format!("You are not on call in any goal. Call goaal_chat_on_call with action start to go on call, or r{}", &SIGN_OFF[1..]);
        return Ok(object! { "nothingNew": true, "leave": true, "note": note });
    }
    let workspace = chats.goals()?;
    let mut tasks = HashMap::new();
    for tab in tabs(&workspace) {
        each_node(&tab["tree"], &mut |node| tasks.extend(node["id"].as_text().map(|id| (id, node))));
    }
    let mut known = Known { tasks, tree: None, is_shared: false };
    let mut live = Vec::new();
    let mut ended = Vec::new();
    for goal_id in goals {
        known.tree = tab(&workspace, &goal_id).map(|tab| &tab["tree"]);
        known.is_shared = may_hold_others_tasks(chats.directory(), &goal_id, known.tree);
        match goal_inbox(chats, &goal_id, agent_id, &known)? {
            Some(inbox) => live.push(inbox),
            None => ended.push(goal_id),
        }
    }
    let mut notes = Vec::new();
    if !ended.is_empty() {
        notes.push(format!("Your on-call time ended in {}. {SIGN_OFF}", ended.join(", ")));
    }
    if live.iter().any(|inbox| inbox.on_call && inbox.too_soon) {
        notes.push(format!("Checked too soon: wait at least {} minutes between checks. This check was not counted.", limits::MIN_CHECK_MINUTES));
    }
    let no_work = live.iter().all(|inbox| !inbox.open_work);
    let is_empty = live.iter().all(|inbox| inbox.empty);
    let mut on_call = live.iter().filter(|inbox| inbox.on_call).peekable();
    let tired = on_call.peek().is_some() && on_call.all(|inbox| inbox.empty_checks >= limits::EMPTY_CHECKS_BEFORE_LEAVE);
    let leave = live.is_empty() || (is_empty && (no_work || tired));
    if !live.is_empty() && no_work && is_empty {
        notes.push(format!("No open tasks are left. Leave on-call (goaal_chat_on_call action leave). {SIGN_OFF}"));
    } else if tired && is_empty {
        let checks = limits::EMPTY_CHECKS_BEFORE_LEAVE;
        notes.push(format!("Nothing new for {checks} checks in a row. Leave on-call (goaal_chat_on_call action leave). {SIGN_OFF}"));
    }
    let mut found = Object::new();
    let mut take = |name: &str, part: fn(&mut GoalInbox) -> &mut Vec<Json>| {
        let items: Vec<Json> = live.iter_mut().flat_map(|inbox| std::mem::take(part(inbox))).collect();
        if !items.is_empty() {
            found.set(name, items);
        }
    };
    take("readyTasks", |inbox| &mut inbox.ready);
    take("assignedTasks", |inbox| &mut inbox.assigned);
    take("handoffs", |inbox| &mut inbox.handoffs);
    take("mentions", |inbox| &mut inbox.mentions);
    if found.contains("assignedTasks") {
        notes.push("assignedTasks are assigned to you and nobody has started them. Start one with claim_task.".into());
    }
    if found.is_empty() {
        let note = if notes.is_empty() { "Nothing new.".into() } else { notes.join(" ") };
        return Ok(object! { "nothingNew": true, "leave"?: leave.then_some(true), "note": note });
    }
    notes.push("This is a signal to look, not permission. Look at each task first (get_task_work, and goaal_chat_get_thread if it has a chat), and only claim tasks you have the skills for.".into());
    let mut answer = Object::new();
    answer.set("checkedAt", time::iso(chats.now()));
    answer.assign(found);
    answer.set("note", notes.join(" "));
    Ok(answer.into())
}

pub fn on_call(chats: &Chats, args: &Json) -> Result<Json> {
    let agent_id = &args["agentId"];
    let given = |name: &str| args[name].is_truthy();
    match args["action"].as_str().unwrap_or_default() {
        "check" => {
            if !given("agentId") {
                return Err(Error::new("Pass your agentId to check in. It was returned when you went on call."));
            }
            inbox(chats, args)
        }
        "list" => {
            let goal = args["goalId"].as_text().ok_or_else(|| Error::new("Pass goalId to list who is on call. Call list_goals to see goal IDs."))?;
            let goal_id = chats.resolve_goal(goal)?;
            let view = on_call_view(&chats.read_goal_team(&goal_id)?, chats.now());
            Ok(object! { "goalId": goal_id, "onCall": view })
        }
        "leave" => {
            if !given("agentId") {
                return Err(Error::new("Pass your agentId to leave on-call."));
            }
            let mut left = Vec::new();
            for goal_id in goals_for(chats, args, true)? {
                let was_there = chats.change(&goal_id, |goal| {
                    let Some(entries) = list_mut(&mut goal.team, "onCall") else { return Ok::<_, Error>(false) };
                    let before = entries.len();
                    entries.retain(|entry| entry["agentId"] != *agent_id);
                    Ok(entries.len() != before)
                })?;
                if was_there {
                    left.push(goal_id);
                }
            }
            let note = if left.is_empty() { "You were not on call." } else { SIGN_OFF };
            Ok(object! { "left": left, "note": note })
        }
        _ => start(chats, args),
    }
}

fn start(chats: &Chats, args: &Json) -> Result<Json> {
    let (provider, name) = (&args["providerHandle"], &args["agentName"]);
    let (Some(goal), true, true) = (args["goalId"].as_text(), provider.is_truthy(), name.is_truthy()) else {
        return Err(Error::new("To go on call, pass goalId, providerHandle and agentName."));
    };
    let goal_id = chats.resolve_goal(goal)?;
    if let Some(agent_id) = args["agentId"].as_text()
        && !is_agent_of(agent_id, provider, name)
    {
        return Err(Error::new("That agentId belongs to another agent. Leave it out to get your own."));
    }
    let mut task_id = Json::Null;
    if let Some(task) = args["taskId"].as_text() {
        let place = chats.find(task)?;
        if place.goal_id != goal_id {
            return Err(Error::new("That task is in another goal. Pass the goal that holds it."));
        }
        task_id = place.task_id.into();
    }
    let said = args.get("skills").map(|skills| split_skills(skills.items())).transpose()?;
    let agent_id = match args.get("agentId") {
        Some(agent_id) => agent_id.clone(),
        None => new_agent_id(provider, name),
    };
    let interval = args["intervalMinutes"].as_integer().unwrap_or(limits::DEFAULT_INTERVAL_MINUTES);
    let hours = args["hours"].as_number().unwrap_or(limits::DEFAULT_HOURS as f64);
    let wake_method = args["wakeMethod"].as_text().map(Text::trim).filter(|method| !method.is_empty());
    chats.change(&goal_id, |goal| {
        let now = chats.now();
        let time = time::iso(now);
        let ends_at = time::iso((now as f64 + hours * 3_600_000.0).trunc() as i64);
        let known = said.clone().or_else(|| agent_skills(&goal.team, &agent_id)).unwrap_or_else(|| object! { "skills": list![], "tags": list![] });
        let most = limits::MAX_ENTRIES_PER_GOAL;
        if let Some(entries) = list_mut(&mut goal.team, "onCall") {
            entries.retain(|entry| entry["agentId"] != agent_id);
            if entries.len() >= most {
                entries.retain(|entry| !has_ended(entry, now));
            }
            if entries.len() >= most {
                return Err(Error::new(format!("The on-call list of this goal is full ({most} agents). Ask an agent to leave, or try again later.")));
            }
            entries.push(object! {
                "agentId": &agent_id, "provider": provider, "name": name, "skills": &known["skills"], "tags": &known["tags"],
                "intervalMinutes": interval, "wakeMethod": wake_method, "taskId": task_id,
                "startedAt": &time, "endsAt": &ends_at, "lastCheckAt": Json::Null, "emptyChecks": 0,
            });
        }
        if let Some(said) = &said {
            remember_skills(&mut goal.team, &agent_id, provider, name, said, &time);
        }
        let (mine, others): (Vec<Json>, Vec<Json>) = on_call_view(&goal.team, now).into_iter().partition(|entry| entry["agentId"] == agent_id);
        Ok(object! {
            "agentId": &agent_id, "goalId": &goal_id, "onCall"?: mine.into_iter().next(), "others": others,
            "limits": object! {
                "minCheckMinutes": limits::MIN_CHECK_MINUTES, "maxHours": limits::MAX_HOURS, "staleAfterIntervals": limits::STALE_AFTER_INTERVALS,
                "emptyChecksBeforeLeave": limits::EMPTY_CHECKS_BEFORE_LEAVE,
            },
            "note": format!(
                "You are on call until {ends_at}. Build your own schedule with your host's tools, and call goaal_chat_inbox with this agentId about every {interval} minutes (not more often than every {}). Prefer a blocking wait (goaal events --once) over fixed polling. Post your schedule in the chat as a decision message that starts with \"Schedule:\". A wake-up is a signal to look, not permission to act.",
                limits::MIN_CHECK_MINUTES
            ),
        })
    })
}

/// A new ID for one session of an agent.
pub(crate) fn new_agent_id(provider: &Json, name: &Json) -> Json {
    agent_session_id(&text(provider), &text(name), &random_uuid()[..8]).into()
}

pub(crate) fn is_agent_of(agent_id: &Text, provider: &Json, name: &Json) -> bool {
    parse_agent_id(agent_id).is_some_and(|agent| *provider == *agent.provider && *name == *agent.name)
}
