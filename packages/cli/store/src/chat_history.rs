//! The chats of one goal, as the web app shows them. Lease IDs (which let an agent act as the
//! chat's owner) and local folder paths are left out.
use std::collections::HashSet;

use goaal_base::{Json, Text, list, object};

use crate::chat_schema::{date, has_chat};
use crate::chat_shared::{is_trimmed, member_of, started_by_member, status_view};
use crate::chat_team::{chat_agents, missing_skills, needs_and_next, on_call_view, team_revision};
use crate::identity::{parse_agent_id, parse_member_author};
use crate::tree::{each_node, tab};
use crate::{Chats, MessagePage, Result};

/// Who works on the goal's tasks, with or without a chat. Finished work is only there when it
/// answered rules; cancelled work is left out.
pub fn goal_work(chats: &Chats, goal_id: &str) -> Result<Json> {
    let threads = chats.read_goal(goal_id)?;
    let shared = chats.read_goal_shared(goal_id)?;
    let work = threads.iter().filter_map(|thread| {
        let status = if has_chat(thread) { status_view(thread, &shared).status } else { thread["status"].clone() };
        let (rules, lease) = (&thread["checkpoint"]["rules"], &thread["lease"]);
        if status == *"done" && !rules.items().is_empty() {
            return Some(object! { "taskId": &thread["taskId"], "status": status, "agent": Json::Null, "active": false, "rules": rules });
        }
        // Another member's agent has no claim here; its name is in the chat.
        if status == *"done" || status == *"cancelled" || (status == *"in_progress" && lease.is_null()) {
            return None;
        }
        let agent = lease["agentId"].as_text().map(|id| parse_agent_id(id).map_or_else(|| id.clone(), |agent| agent.name.into()));
        Some(object! { "taskId": &thread["taskId"], "status": status, "agent": agent, "active": date(&lease["expiresAt"]) > chats.now() as f64 })
    });
    Ok(work.collect())
}

/// Without a limit, all messages.
const EVERYTHING: i64 = 1_000_000;

/// Which part of the history to read (see [`MessagePage`]).
#[derive(Debug, Clone, Default)]
pub struct HistoryPage {
    pub newest: Option<i64>,
    pub post: Option<String>,
    pub search: Option<String>,
}

/// Without a goal, the history is empty.
pub fn read_chat_history(chats: &Chats, goal_id: Option<&str>, page: &HistoryPage) -> Result<Json> {
    let page = MessagePage { newest: page.newest.unwrap_or(EVERYTHING), post: page.post.clone(), search: page.search.clone() };
    let goal_id = goal_id.filter(|goal_id| !goal_id.is_empty());
    let saved = goal_id.map(|goal_id| chats.read_page(goal_id, &page)).transpose()?.flatten();
    let goals = chats.goals()?;
    let mut tasks: HashSet<&Text> = HashSet::new();
    if let Some(tab) = goal_id.and_then(|goal_id| tab(&goals, goal_id)) {
        each_node(&tab["tree"], &mut |node| tasks.extend(node["id"].as_text()));
    }
    let now = chats.now();
    let Some(saved) = saved else {
        return Ok(object! { "revision": 0, "threads": list![], "found": list![], "more": false, "onCall": list![] });
    };
    let (team, shared) = (&saved.team, &saved.shared);
    let mut threads: Vec<&Json> = saved.threads.iter().filter(|thread| has_chat(thread)).collect();
    threads.sort_by(|a, b| date(&b["updatedAt"]).total_cmp(&date(&a["updatedAt"])));
    let total = |thread: &Json| thread["taskId"].as_str().and_then(|id| saved.totals.get(id)).copied().unwrap_or(0) as f64;
    let changes: f64 = threads.iter().map(|thread| thread["revision"].as_number().unwrap_or(0.0) + total(thread)).sum();
    let message = |message: &Json| {
        let from = message["author"]["id"].as_text().and_then(parse_member_author);
        let replies = message["id"].as_str().and_then(|id| saved.replies.get(id)).copied().unwrap_or(0);
        object! {
            "id": &message["id"], "author": &message["author"], "type": &message["type"], "createdAt": &message["createdAt"],
            "replyTo": &message["replyTo"], "body": &message["body"], "replies": replies, "member"?: from.map(|(member, _)| member_of(shared, &member)),
        }
    };
    let shown = threads.iter().map(|thread| {
        let view = status_view(thread, shared);
        object! {
            "id": &thread["id"], "taskId": &thread["taskId"], "title": &thread["title"], "status": view.status, "updatedAt": &thread["updatedAt"],
            "messages": thread["messages"].items().iter().map(message).collect::<Json>(),
            "needs": needs_and_next(team, &thread["taskId"]).0,
            "missingSkills": missing_skills(team, thread, &thread["status"], now),
            "agents": chat_agents(team, thread),
            "startedBy"?: started_by_member(thread).map(|member| member_of(shared, &member)),
            "needsUserOk"?: view.needs_user_ok.then_some(true),
            "trimmed"?: is_trimmed(shared, thread).then_some(true),
            "taskDeleted"?: (!thread["taskId"].as_text().is_some_and(|id| tasks.contains(id))).then_some(true),
        }
    });
    let shown: Json = shown.collect();
    Ok(object! {
        // All parts only ever grow, so this changes with every message, change of state, change
        // of the team, and on-call entry that turns stale or ends.
        "revision": changes + team_revision(team, now) + shared["revision"].as_number().unwrap_or(0.0),
        "threads": shown,
        "found": saved.found,
        "more": saved.more,
        "onCall": on_call_view(team, now),
    })
}
