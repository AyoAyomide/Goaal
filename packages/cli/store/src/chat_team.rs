//! Who can do what, and who is on call, for one goal's chats. A team is JSON, in the format of the
//! team.json file of Goaal 1.4 or older:
//!   agents   skills of agents that joined or claimed a chat (labels the agent gave itself)
//!   tasks    which skills a task's next step needs, and which agent should take it
//!   onCall   agents that check this goal on a schedule while the user is away
use std::collections::HashSet;

use goaal_base::{Json, Text, list, object};

use crate::chat_schema::{check_chat, date, is_terminal, list_mut};
use crate::identity::parse_agent_id;
use crate::{Error, Result};

/// Standard skill names. Tasks can only need these; agents can also list free tags.
pub const SKILLS: [&str; 10] = ["code", "research", "vision", "image", "call", "browser", "computer", "writing", "business", "data"];
const MAX_TAGS: usize = 20;
const MAX_PROFILES: usize = 200;
const MINUTE: f64 = 60_000.0;

/// Hard limits that make every schedule end.
pub mod limits {
    pub const MIN_CHECK_MINUTES: i64 = 5;
    pub const DEFAULT_INTERVAL_MINUTES: i64 = 15;
    pub const DEFAULT_HOURS: i64 = 8;
    pub const MAX_HOURS: i64 = 24;
    pub const STALE_AFTER_INTERVALS: i64 = 2;
    pub const EMPTY_CHECKS_BEFORE_LEAVE: i64 = 6;
    pub const MAX_ENTRIES_PER_GOAL: usize = 50;
    /// A hand-off to a named agent is offered only to them for this long, then to any agent with
    /// the needed skills, so a task never waits for someone who does not come.
    pub const NEXT_AGENT_WAIT_MINUTES: i64 = 60;
}
/// How long an ended entry stays, so its agent learns it ended on its next check.
const KEEP_ENDED_MS: f64 = 24.0 * 3_600_000.0;

pub fn empty_team(goal_id: &str) -> Json {
    object! { "format": "goaal-team", "version": 1, "goalId": goal_id, "revision": 0, "agents": list![], "tasks": list![], "onCall": list![] }
}

pub fn parse_team(text: &str) -> Result<Json> {
    Ok(check_chat("team", &text.parse()?)?)
}

/// The team as text, without its revision, to see whether anything changed.
pub(crate) fn team_content(team: &Json) -> String {
    let mut team = team.clone();
    team.set("revision", 0);
    team.to_string()
}

/// TAG_PATTERN.
pub(crate) fn is_tag(text: &str) -> bool {
    let is_plain = |byte: u8| byte.is_ascii_lowercase() || byte.is_ascii_digit();
    (1..=32).contains(&text.len()) && is_plain(text.as_bytes()[0]) && text.bytes().all(|byte| is_plain(byte) || b".+#_-".contains(&byte))
}

/// Splits what an agent says it can do into standard skills (used for matching) and free tags:
/// `{"skills", "tags"}`.
pub fn split_skills(values: &[Json]) -> Result<Json> {
    let mut found = HashSet::new();
    let mut tags: Vec<String> = Vec::new();
    for raw in values.iter().filter_map(Json::as_text) {
        let value = raw.trim().to_lossy().to_lowercase();
        if value.is_empty() {
            continue;
        }
        if let Some(skill) = SKILLS.iter().find(|skill| **skill == value) {
            found.insert(*skill);
        } else if !is_tag(&value) {
            return Err(Error::new(format!("Invalid skill or tag: {raw}. Use lowercase letters, digits, dots or dashes, up to 32 characters, such as unity.")));
        } else if !tags.contains(&value) {
            tags.push(value);
        }
    }
    if tags.len() > MAX_TAGS {
        return Err(Error::new(format!("Too many tags: keep it to {MAX_TAGS}.")));
    }
    Ok(object! { "skills": SKILLS.iter().filter(|skill| found.contains(**skill)).copied().collect::<Json>(), "tags": tags })
}

fn on_call_entry<'a>(team: &'a Json, agent_id: &Json) -> Option<&'a Json> {
    team["onCall"].items().iter().find(|entry| entry["agentId"] == *agent_id)
}

fn profile<'a>(team: &'a Json, agent_id: &Json) -> Option<&'a Json> {
    team["agents"].items().iter().find(|agent| agent["id"] == *agent_id)
}

/// The provider and name an agent gave: `{"provider", "name"}`.
pub(crate) fn identity_of(team: &Json, agent_id: &Json) -> Option<Json> {
    if let Some(known) = on_call_entry(team, agent_id).or_else(|| profile(team, agent_id)) {
        return Some(object! { "provider": &known["provider"], "name": &known["name"] });
    }
    agent_id.as_text().and_then(parse_agent_id).map(|agent| object! { "provider": agent.provider, "name": agent.name })
}

/// Saves what an agent says it can do, in its profile and in its on-call entry, so both agree.
/// `said` comes from [`split_skills`].
pub fn remember_skills(team: &mut Json, agent_id: &Json, provider: &Json, name: &Json, said: &Json, time: &str) {
    let new = object! { "id": agent_id, "provider": provider, "name": name, "skills": &said["skills"], "tags": &said["tags"], "updatedAt": time };
    if let Some(agents) = list_mut(team, "agents") {
        match agents.iter_mut().find(|agent| agent["id"] == *agent_id) {
            Some(existing) => *existing = new,
            None => agents.push(new),
        }
        // Profiles are labels: when the list is full, forget the oldest.
        if agents.len() > MAX_PROFILES {
            agents.sort_by(|a, b| date(&b["updatedAt"]).total_cmp(&date(&a["updatedAt"])));
            agents.truncate(MAX_PROFILES);
        }
    }
    if let Some(entry) = list_mut(team, "onCall").and_then(|entries| entries.iter_mut().find(|entry| entry["agentId"] == *agent_id)) {
        entry.set("skills", &said["skills"]);
        entry.set("tags", &said["tags"]);
    }
}

/// `{"taskId", "needs", "nextAgent", "updatedAt"}` for a task that needs something.
pub fn task_needs<'a>(team: &'a Json, task_id: &Json) -> Option<&'a Json> {
    team["tasks"].items().iter().find(|task| task["taskId"] == *task_id)
}

/// The `needs` and `nextAgent` of a task as tools show them: an empty list and null when there are none.
pub fn needs_and_next(team: &Json, task_id: &Json) -> (Json, Json) {
    task_needs(team, task_id).map_or((list![], Json::Null), |needs| (needs["needs"].clone(), needs["nextAgent"].clone()))
}

/// The agent a task is still reserved for, or None once the wait for them is over.
pub(crate) fn reserved_for(needs: Option<&Json>, now: i64) -> Option<&Text> {
    let needs = needs?;
    let is_waiting = now as f64 - date(&needs["updatedAt"]) < limits::NEXT_AGENT_WAIT_MINUTES as f64 * MINUTE;
    needs["nextAgent"].as_text().filter(|name| is_waiting && !name.is_empty())
}

pub fn set_task_needs(team: &mut Json, task_id: &Json, needs: Json, next_agent: Json, time: &str) {
    let Some(tasks) = list_mut(team, "tasks") else { return };
    let new = object! { "taskId": task_id, "needs": needs, "nextAgent": next_agent, "updatedAt": time };
    match tasks.iter_mut().find(|task| task["taskId"] == *task_id) {
        Some(existing) => *existing = new,
        None => tasks.push(new),
    }
}

/// The skills an agent has, from what it said last: `{"skills", "tags"}`.
pub fn agent_skills(team: &Json, agent_id: &Json) -> Option<Json> {
    let entry = on_call_entry(team, agent_id).map(|entry| (entry, date(last_seen(entry))));
    let profile = profile(team, agent_id).map(|profile| (profile, date(&profile["updatedAt"])));
    let latest = match (entry, profile) {
        (Some(entry), Some(profile)) => {
            if profile.1 > entry.1 {
                profile.0
            } else {
                entry.0
            }
        }
        (Some(only), None) | (None, Some(only)) => only.0,
        (None, None) => return None,
    };
    Some(object! { "skills": &latest["skills"], "tags": &latest["tags"] })
}

fn last_seen(entry: &Json) -> &Json {
    if entry["lastCheckAt"].is_null() { &entry["startedAt"] } else { &entry["lastCheckAt"] }
}

pub(crate) fn has_ended(entry: &Json, now: i64) -> bool {
    date(&entry["endsAt"]) <= now as f64
}

pub(crate) fn is_stale(entry: &Json, now: i64) -> bool {
    let interval = entry["intervalMinutes"].as_number().unwrap_or(f64::NAN);
    now as f64 - date(last_seen(entry)) > limits::STALE_AFTER_INTERVALS as f64 * interval * MINUTE
}

/// Whether `skills` has every one of `needs`.
pub(crate) fn has_all(skills: &Json, needs: &Json) -> bool {
    needs.items().iter().all(|skill| skills.items().contains(skill))
}

/// Needed skills that no agent in the chat, and no live on-call agent of the goal, has. `status` is the one
/// that is shown: the list of chats shows what other members set.
pub fn missing_skills(team: &Json, thread: &Json, status: &Json, now: i64) -> Json {
    let needs = task_needs(team, &thread["taskId"]).map(|needs| needs["needs"].items()).unwrap_or_default();
    if needs.is_empty() || is_terminal(status) {
        return list![];
    }
    let mut have: Vec<Json> = Vec::new();
    for agent in thread["agents"].items() {
        have.extend(agent_skills(team, &agent["id"]).iter().flat_map(|known| known["skills"].items().iter().cloned()));
    }
    for entry in team["onCall"].items().iter().filter(|entry| !has_ended(entry, now) && !is_stale(entry, now)) {
        have.extend(entry["skills"].items().iter().cloned());
    }
    needs.iter().filter(|skill| !have.contains(skill)).collect()
}

/// Everyone who joined or claimed a chat, with what they said they can do.
pub fn chat_agents(team: &Json, thread: &Json) -> Json {
    let describe = |agent: &Json| {
        let id = &agent["id"];
        let parsed = id.as_text().and_then(parse_agent_id);
        let (provider, name) = match (profile(team, id), parsed) {
            (Some(profile), _) => (profile["provider"].clone(), profile["name"].clone()),
            (None, Some(parsed)) => (parsed.provider.into(), parsed.name.into()),
            (None, None) => ("".into(), id.clone()),
        };
        let known = agent_skills(team, id).unwrap_or_else(|| object! { "skills": list![], "tags": list![] });
        object! { "id": id, "provider": provider, "name": name, "skills": &known["skills"], "tags": &known["tags"] }
    };
    thread["agents"].items().iter().map(describe).collect()
}

/// Live on-call entries, as the web app shows them.
pub fn on_call_view(team: &Json, now: i64) -> Vec<Json> {
    let live = team["onCall"].items().iter().filter(|entry| !has_ended(entry, now));
    live.map(|entry| {
        let mut shown = Json::Object(Default::default());
        for name in ["agentId", "provider", "name", "skills", "intervalMinutes", "wakeMethod", "startedAt", "lastCheckAt", "endsAt"] {
            shown.set(name, &entry[name]);
        }
        shown.set("stale", is_stale(entry, now));
        shown
    })
    .collect()
}

/// Grows with every save of the team and every time an entry turns stale or ends, so the web app
/// sees changes that come from the clock alone. A save adds 4; one entry can only take back 2.
pub fn team_revision(team: &Json, now: i64) -> f64 {
    let entries = team["onCall"].items().iter().map(|entry| if has_ended(entry, now) { 2 } else { i32::from(is_stale(entry, now)) });
    team["revision"].as_number().unwrap_or(0.0) * 4.0 + f64::from(entries.sum::<i32>())
}

/// Drops what is no longer needed.
pub(crate) fn tidy_team(team: &mut Json, threads: &[Json], now: i64) {
    if let Some(entries) = list_mut(team, "onCall") {
        entries.retain(|entry| now as f64 - date(&entry["endsAt"]) < KEEP_ENDED_MS);
    }
    let finished: HashSet<&Text> = threads.iter().filter(|thread| is_terminal(&thread["status"])).filter_map(|thread| thread["taskId"].as_text()).collect();
    if let Some(tasks) = list_mut(team, "tasks") {
        tasks.retain(|task| !task["taskId"].as_text().is_some_and(|id| finished.contains(id)));
    }
}

/// Whether `body` addresses the agent as @name, in capitals or not. It must be the whole name.
pub fn mentions(body: &Text, agent_name: &str) -> bool {
    let body = body.to_lossy();
    let bytes = body.as_bytes();
    let name = agent_name.as_bytes();
    starts_of_mentions(bytes).any(|at| {
        let rest = &bytes[at..];
        let is_named = rest.len() >= name.len() && rest[..name.len()].eq_ignore_ascii_case(name);
        is_named
            && match &rest[name.len()..] {
                [b'.', next, ..] => !next.is_ascii_alphanumeric(),
                [next, ..] => !(next.is_ascii_alphanumeric() || matches!(next, b'_' | b'-')),
                [] => true,
            }
    })
}

/// Whether `body` addresses anyone.
pub fn mentions_anyone(body: &Text) -> bool {
    let body = body.to_lossy();
    let bytes = body.as_bytes();
    starts_of_mentions(bytes).any(|at| bytes.get(at).is_some_and(u8::is_ascii_alphanumeric))
}

/// The places after an @ that does not belong to a word before it, as in sam@example.com.
fn starts_of_mentions(bytes: &[u8]) -> impl Iterator<Item = usize> + '_ {
    let is_word = |byte: u8| byte.is_ascii_alphanumeric() || b"._-".contains(&byte);
    (0..bytes.len()).filter(move |at| bytes[*at] == b'@' && (*at == 0 || !is_word(bytes[at - 1]))).map(|at| at + 1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_whole_names_only() {
        let yes = ["@max", "Hi @Max!", "(@max)", "@max.", "@max. Next", "é@max", "@max\u{1f600}", "@@max", "a @maxi @max"];
        let no = ["max", "@maxi", "sam@max", "@max-2", "@max_b", "@max.b", "-@max", ".@max", "@ max", "@ma"];
        assert_eq!(yes.map(|body| mentions(&body.into(), "max")), [true; 9]);
        assert_eq!(no.map(|body| mentions(&body.into(), "max")), [false; 10]);
        assert!(mentions(&"ask @a.b c now".into(), "A.B c") && !mentions(&"ask @axb c".into(), "a.b c"));
        assert!(mentions_anyone(&"to @Bo".into()) && !mentions_anyone(&"a@b @ c @é".into()));
    }

    #[test]
    fn splits_skills_from_tags() {
        let said = split_skills(&["Vision".into(), " code ".into(), "unity".into(), "".into(), "UNITY".into()]).unwrap();
        assert_eq!(said.to_string(), r#"{"skills":["code","vision"],"tags":["unity"]}"#);
        assert_eq!(
            split_skills(&["a b".into()]).unwrap_err().message,
            "Invalid skill or tag: a b. Use lowercase letters, digits, dots or dashes, up to 32 characters, such as unity."
        );
        assert_eq!(
            split_skills(&(0..21).map(|number| Json::from(format!("t{number}"))).collect::<Vec<_>>()).unwrap_err().message,
            "Too many tags: keep it to 20."
        );
    }
}
