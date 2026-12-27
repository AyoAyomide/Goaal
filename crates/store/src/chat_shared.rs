//! Task chats in shared goals: what is sent, and how chats from other members are added here.
//!
//! Shared: a chat's title, request, status and messages, with the poster's name.
//! Kept here: project context (paths, branch), checkpoints, claims, joined agents, skills and on-call list.
//!
//! Messages are matched by ID and only ever added. They go at the end of the chat in the order they
//! arrive, so a late message is still unread; the app sorts posts by time.
//! A chat that another member started is stored as paused, so no agent here can claim it until
//! the user resumes it.
//!
//! All values are JSON, as they are saved or sent:
//!   shared   `{"format", "version", "goalId", "revision", "members", "tasks", "rebuild"?}`: members' names
//!            and the last status change by another member, saved with the chats of the goal. One that
//!            can't be read counts as empty and is rebuilt from the relay before anything is sent
//!            (see [`needs_rebuild`]).
//!   wire     `{"shared", "members", "list"}`: what travels inside the encrypted goal, as `chats`.
//!   member   `{"id", "name", "kind"?, "providerHandle"?}`
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::path::Path;

use base64::Engine as _;
use base64::prelude::BASE64_URL_SAFE_NO_PAD;
use goaal_base::{Json, Text, list, object, random_uuid, time};
use sha2::{Digest as _, Sha256};

use crate::chat_schema::{check_chat, date, first_checkpoint, has_chat, is_terminal, list_mut};
use crate::identity::{member_author_id, parse_agent_id, parse_member_author};

/// The most chat text sent with one goal. Older messages stay on the computers that have them.
pub const MAX_CHAT_BYTES: usize = 4 * 1024 * 1024;

pub const CLAIMED: &str = "Claimed this task. Read the checkpoint and newer messages before starting.";
pub const RECOVERED: &str = "Recovered an expired claim. Review uncertain operations before repeating any actions.";

pub fn empty_shared(goal_id: &str) -> Json {
    object! { "format": "goaal-shared-chats", "version": 1, "goalId": goal_id, "revision": 0, "members": list![], "tasks": list![] }
}

/// None: nothing from other members yet.
pub fn parse_shared(saved: Option<&str>, goal_id: &str) -> Json {
    let Some(text) = saved else { return empty_shared(goal_id) };
    text.parse::<Json>().ok().and_then(|value| check_chat("shared", &value).ok()).unwrap_or_else(|| {
        let mut empty = empty_shared(goal_id);
        empty.set("rebuild", true);
        empty
    })
}

fn member_of_author(message: &Json) -> Option<(Text, Text)> {
    message["author"]["id"].as_text().and_then(parse_member_author)
}

/// Whether another member of a shared goal wrote this message.
pub fn is_from_member(message: &Json) -> bool {
    message["author"]["id"].as_str().is_some_and(|id| id.starts_with(crate::identity::MEMBER_PREFIX))
}

/// Whether members' names and statuses were lost here: they are damaged, or gone although members
/// have posted. Until they are read again, this computer's own older status must not be sent.
pub fn needs_rebuild(shared: &Json, threads: &[Json]) -> bool {
    match shared.get("rebuild") {
        Some(Json::Bool(rebuild)) => *rebuild,
        _ => shared["revision"].as_number() == Some(0.0) && threads.iter().any(|thread| thread["messages"].items().iter().any(is_from_member)),
    }
}

/// Reads `chats` from another member. Parts that are not valid are left out. None: the sender's
/// Goaal does not know about chats.
pub fn parse_wire(value: &Json) -> Option<Json> {
    let is_shared = value.get("shared")?.as_bool()?;
    let valid = |kind: &str, items: &Json| -> Json { items.items().iter().filter_map(|item| check_chat(kind, item).ok()).collect() };
    let chats = if is_shared { value["list"].items() } else { &[] };
    let list = chats.iter().filter_map(|item| {
        let mut chat = check_chat("wireChat", item).ok()?;
        item["messages"].as_list()?;
        chat.set("messages", valid("wireMessage", &item["messages"]));
        Some(chat)
    });
    Some(object! { "shared": is_shared, "members": valid("member", &value["members"]), "list": list.collect::<Json>() })
}

fn is_claim_note(message: &Json) -> bool {
    message["author"]["kind"] == *"agent" && (message["body"] == *CLAIMED || message["body"] == *RECOVERED)
}

/// Marks the message that a pause, resume or cancel posts.
const STATUS_CHANGE: &str = "status-change/";

pub(crate) fn status_change_id() -> String {
    format!("{STATUS_CHANGE}{}", random_uuid())
}

/// Goaal 1.4 saved no time for a change of status, but posted a message with every one. None: no
/// change here yet.
pub(crate) fn old_status_at(messages: &[Json]) -> Option<&Json> {
    let is_change = |message: &&Json| {
        let kind = &message["type"];
        let is_by_user = message["author"]["kind"] == *"user"
            && *kind == *"decision"
            && message["clientRequestId"].as_text().is_some_and(|id| id.to_lossy().starts_with(STATUS_CHANGE));
        !is_from_member(message) && (*kind == *"handoff" || *kind == *"completion" || is_claim_note(message) || is_by_user)
    };
    messages.iter().rfind(is_change).map(|message| &message["createdAt"])
}

/// When the status last changed on this computer; 0 when it never did.
fn local_status_time(thread: &Json) -> f64 {
    if thread["statusAt"].is_truthy() {
        date(&thread["statusAt"])
    } else if started_by_member(thread).is_some() {
        0.0
    } else {
        date(&thread["createdAt"])
    }
}

/// The ID of the member who started this chat. None when it was started here, or there is no chat.
pub fn started_by_member(thread: &Json) -> Option<Text> {
    let id = &thread["request"]["messageId"];
    let request = if has_chat(thread) { thread["messages"].items().iter().find(|message| message["id"] == *id) } else { None };
    request.and_then(member_of_author).map(|(member, _)| member)
}

pub struct StatusView {
    /// The latest status, whoever set it.
    pub status: Json,
    /// The member who set it; None when it was set here.
    pub by: Option<Text>,
    /// A member says there is work to do, but the user here has not said yes.
    pub needs_user_ok: bool,
    /// Nothing another member did stops an agent here from starting.
    pub open: bool,
}

fn shared_task<'a>(shared: &'a Json, thread: &Json) -> Option<&'a Json> {
    shared["tasks"].items().iter().find(|task| task["taskId"] == thread["taskId"])
}

pub fn status_view(thread: &Json, shared: &Json) -> StatusView {
    let local = local_status_time(thread);
    let theirs = shared_task(shared, thread).map(|task| &task["status"]).filter(|theirs| date(&theirs["at"]) >= local);
    let status = theirs.map_or(&thread["status"], |theirs| &theirs["value"]).clone();
    StatusView {
        by: theirs.and_then(|theirs| theirs["member"].as_text().cloned()),
        open: theirs.is_none() || status == *"ready",
        needs_user_ok: thread["status"] == *"paused" && !is_terminal(&status) && (theirs.is_some() || local == 0.0),
        status,
    }
}

/// A member with the name they gave, or with null as name when it is not known.
pub fn member_of(shared: &Json, id: &Text) -> Json {
    let known = shared["members"].items().iter().find(|member| member["id"].as_text() == Some(id));
    known.cloned().unwrap_or_else(|| object! { "id": id, "name": Json::Null })
}

/// Whether older messages of this task's chat stayed on the computers that have them.
pub(crate) fn is_trimmed(shared: &Json, thread: &Json) -> bool {
    shared_task(shared, thread).is_some_and(|task| task["trimmed"].is_truthy())
}

fn oldest_first(a: &Json, b: &Json) -> Ordering {
    date(&a["createdAt"]).total_cmp(&date(&b["createdAt"])).then_with(|| a["id"].as_text().cmp(&b["id"].as_text()))
}

/// The chats of one goal as they are sent. `since`: leave out this computer's messages from before
/// then, except the request of a chat that has newer ones.
pub fn to_wire(threads: &[Json], shared: &Json, me: &Json, since: Option<&str>) -> Json {
    let mut used: HashSet<Text> = HashSet::new();
    let start = since.filter(|since| !since.is_empty()).map(|since| date(&since.into()));
    let mut list = Vec::new();
    for thread in threads {
        let is_recent = |message: &Json| start.is_none_or(|start| date(&message["createdAt"]) >= start);
        let all = thread["messages"].items();
        let mut kept: Vec<&Json> = all.iter().filter(|message| !is_claim_note(message) && (is_from_member(message) || is_recent(message))).collect();
        let request_id = &thread["request"]["messageId"];
        // A chat always has its request: see validate_threads.
        let Some(request) = all.iter().find(|message| message["id"] == *request_id).filter(|_| !kept.is_empty()) else { continue };
        if !kept.iter().any(|message| message["id"] == *request_id) {
            kept.push(request);
        }
        kept.sort_by(|a, b| oldest_first(a, b));
        let messages = kept.into_iter().map(|message| {
            let author = &message["author"];
            let (member, agent) = match member_of_author(message) {
                Some((member, agent)) => (Json::from(member), agent),
                None => (me["id"].clone(), author["id"].as_text().cloned().unwrap_or_default()),
            };
            used.extend(member.as_text().cloned());
            object! {
                "id": &message["id"], "member": member, "kind": &author["kind"],
                "agent"?: (author["kind"] == *"agent" && parse_agent_id(&agent).is_some()).then_some(agent),
                "type": &message["type"], "createdAt": &message["createdAt"], "replyTo": &message["replyTo"], "body": &message["body"],
            }
        });
        let messages: Json = messages.collect();
        let view = status_view(thread, shared);
        let known = shared_task(shared, thread);
        let status = match known.filter(|_| view.by.is_some()) {
            Some(known) => known["status"].clone(),
            None => object! { "value": view.status, "at": time::iso(local_status_time(thread) as i64), "member": &me["id"] },
        };
        list.push(object! {
            "taskId": &thread["taskId"], "title": &thread["title"], "createdAt": &thread["createdAt"],
            "request": object! { "messageId": request_id, "acceptanceCriteria": &thread["request"]["acceptanceCriteria"], "constraints": &thread["request"]["constraints"] },
            "status": status, "trimmed"?: is_trimmed(shared, thread).then_some(true), "messages": messages,
        });
    }
    // A name is sent only once that member has said something.
    let others = shared["members"].items().iter().filter(|member| member["id"] != me["id"]);
    let members: Json = std::iter::once(me).chain(others).filter(|member| member["id"].as_text().is_some_and(|id| used.contains(id))).collect();
    object! { "shared": true, "members": members, "list": list }
}

/// Keeps the newest messages that fit in `budget` bytes, across all chats of the goal. The second
/// value says whether some were left out.
pub fn fit_chats(wire: &Json, budget: usize) -> (Json, bool) {
    let bytes = |value: &Json| value.to_string().len() as i64 + 1;
    let chats = wire["list"].items();
    let mut all: Vec<(usize, &Json)> =
        chats.iter().enumerate().flat_map(|(place, chat)| chat["messages"].items().iter().map(move |message| (place, message))).collect();
    all.sort_by(|a, b| oldest_first(b.1, a.1));
    // The messages to keep of each chat.
    let mut kept: Vec<Option<HashSet<&Text>>> = vec![None; chats.len()];
    let mut left = budget as i64 - bytes(&wire["members"]);
    let mut trimmed = false;
    for (place, message) in all {
        let chat = &chats[place];
        let Some(id) = message["id"].as_text() else { continue };
        if kept[place].as_ref().is_some_and(|ids| ids.contains(id)) {
            continue;
        }
        let mut cost = bytes(message);
        let mut ids = HashSet::from([id]);
        if kept[place].is_none() {
            // The first message of a chat also brings the chat's title and request.
            let mut empty = Json::Object(chat.as_object().into_iter().flat_map(|chat| chat.iter()).filter(|(name, _)| **name != *"messages").collect());
            empty.set("messages", list![]);
            cost += bytes(&empty);
            if let Some(request) = chat["messages"].items().iter().find(|item| item["id"] == chat["request"]["messageId"]) {
                if request["id"] != message["id"] {
                    cost += bytes(request);
                }
                ids.extend(request["id"].as_text());
            }
        }
        if cost > left {
            trimmed = true;
            break;
        }
        left -= cost;
        kept[place].get_or_insert_default().extend(ids);
    }
    if !trimmed {
        return (wire.clone(), false);
    }
    let list = chats.iter().zip(&kept).filter_map(|(chat, ids)| {
        let ids = ids.as_ref()?;
        let messages = chat["messages"].items();
        let mut chat = chat.clone();
        if ids.len() != messages.len() {
            chat.set("trimmed", true);
            chat.set("messages", messages.iter().filter(|message| message["id"].as_text().is_some_and(|id| ids.contains(id))).collect::<Json>());
        }
        Some(chat)
    });
    let list: Json = list.collect();
    let mut wire = wire.clone();
    wire.set("list", list);
    (wire, true)
}

/// Whether `mine` has anything `theirs` lacks. Only what is missing counts, so two computers that
/// keep a different number of old messages never send back and forth.
pub fn has_more(mine: &Json, theirs: Option<&Json>, me: &str) -> bool {
    let chats = mine["list"].items();
    let Some(theirs) = theirs else { return !chats.is_empty() };
    let ids: HashSet<&Text> = theirs["list"].items().iter().flat_map(|chat| chat["messages"].items()).filter_map(|message| message["id"].as_text()).collect();
    let statuses: HashMap<&Text, &Json> = theirs["list"].items().iter().filter_map(|chat| Some((chat["taskId"].as_text()?, &chat["status"]))).collect();
    let is_new = |message: &Json| !message["id"].as_text().is_some_and(|id| ids.contains(id));
    if chats.iter().any(|chat| chat["messages"].items().iter().any(is_new)) {
        return true;
    }
    let is_later = |chat: &Json| match chat["taskId"].as_text().and_then(|task| statuses.get(task)) {
        Some(other) => chat["status"]["value"] != other["value"] && date(&chat["status"]["at"]) > date(&other["at"]),
        None => true,
    };
    if chats.iter().any(is_later) {
        return true;
    }
    let own = |wire: &Json| {
        let found = wire["members"].items().iter().find(|member| member["id"] == *me)?;
        Some(list![&found["name"], &found["kind"], &found["providerHandle"]])
    };
    own(mine).is_some_and(|mine| own(theirs) != Some(mine))
}

/// A short fingerprint of what would be sent. The TypeScript version makes the same one.
pub fn wire_digest(wire: Option<&Json>, me: &str) -> String {
    let Some(wire) = wire else { return "none".into() };
    let mut chats: Vec<(Text, Json)> = wire["list"]
        .items()
        .iter()
        .map(|chat| {
            let mut ids: Vec<&Text> = chat["messages"].items().iter().filter_map(|message| message["id"].as_text()).collect();
            ids.sort();
            // JavaScript sorts lists by their text.
            let mut key = Text::default();
            let mut add = |text: &Text| text.utf16().for_each(|unit| key.push_unit(unit));
            chat["taskId"].as_text().into_iter().for_each(&mut add);
            add(&",[object Object],".into());
            for (place, id) in ids.iter().enumerate() {
                if place > 0 {
                    add(&",".into());
                }
                add(id);
            }
            (key, list![&chat["taskId"], &chat["status"], ids])
        })
        .collect();
    chats.sort_by(|a, b| a.0.cmp(&b.0));
    let members: Json = wire["members"].items().iter().filter(|member| member["id"] == *me).collect();
    let text = list![&wire["shared"], members, chats.into_iter().map(|chat| chat.1).collect::<Json>()].to_string();
    BASE64_URL_SAFE_NO_PAD.encode(Sha256::digest(text))
}

pub struct MergeOptions<'a> {
    pub goal_id: &'a str,
    pub data_directory: &'a Path,
    /// This computer's member ID.
    pub me: &'a str,
    pub now: i64,
    /// Tasks of other goals here: a member must not be able to add a chat to those.
    pub other_tasks: &'a HashSet<String>,
    /// Messages saved for a task that has no chat yet.
    pub earlier: &'a dyn Fn(&Json) -> Vec<Json>,
}

/// Adds what other members said to the local chats. Nothing that is already here changes.
pub fn merge_wire(threads: &mut Vec<Json>, shared: &mut Json, wire: &Json, options: &MergeOptions<'_>) {
    if let Some(members) = list_mut(shared, "members") {
        for member in wire["members"].items().iter().filter(|member| member["id"] != *options.me) {
            match members.iter_mut().find(|item| item["id"] == member["id"]) {
                Some(known) => *known = member.clone(),
                None => members.push(member.clone()),
            }
        }
    }
    let mut seen: HashSet<Text> = HashSet::new();
    for thread in threads.iter() {
        seen.extend(thread["id"].as_text().cloned());
        seen.extend(thread["messages"].items().iter().filter_map(|message| message["id"].as_text().cloned()));
    }
    for chat in wire["list"].items() {
        if chat["taskId"].as_str().is_some_and(|id| options.other_tasks.contains(id)) {
            continue;
        }
        merge_chat(threads, chat, &mut seen, options);
        // Our own status comes back with everyone's messages; the local chat already has it.
        let is_here = threads.iter().any(|thread| thread["taskId"] == chat["taskId"] && has_chat(thread));
        if is_here && chat["status"]["member"] != *options.me {
            merge_status(shared, chat, options.now);
        }
    }
}

/// Messages in the order they came, each added once and a reply after what it answers.
struct Arriving<'a> {
    messages: Vec<Json>,
    /// The IDs in `messages`.
    ids: HashSet<Text>,
    waiting: HashMap<&'a Text, &'a Json>,
    me: &'a str,
}

impl<'a> Arriving<'a> {
    fn add(&mut self, id: &Text, seen: &mut HashSet<Text>) {
        // A list and not a call within a call: another member decides how long a chain of replies is.
        let mut chain: Vec<&'a Json> = Vec::new();
        let mut next = self.waiting.remove(id);
        while let Some(message) = next {
            chain.push(message);
            next = message["replyTo"].as_text().filter(|id| !id.is_empty()).and_then(|id| self.waiting.remove(id));
        }
        for message in chain.into_iter().rev() {
            // Our own messages are always here already, so one that claims to be ours is not.
            let member = message["member"].as_text().filter(|member| **member != *self.me).cloned().unwrap_or_else(|| "unknown".into());
            let agent = message["agent"].as_text().cloned().unwrap_or_default();
            let reply_to = message["replyTo"].as_text().filter(|id| self.ids.contains(id));
            self.messages.push(object! {
                "id": &message["id"], "clientRequestId": &message["id"], "sequence": self.messages.len() + 1,
                "author": object! { "kind": &message["kind"], "id": member_author_id(&member, &agent) }, "type": &message["type"],
                "createdAt": &message["createdAt"], "replyTo": reply_to, "body": &message["body"],
            });
            self.ids.extend(message["id"].as_text().cloned());
            seen.extend(message["id"].as_text().cloned());
        }
    }
}

fn merge_chat(threads: &mut Vec<Json>, chat: &Json, seen: &mut HashSet<Text>, options: &MergeOptions<'_>) {
    let place = threads.iter().position(|thread| thread["taskId"] == chat["taskId"]);
    let is_chat = place.is_some_and(|place| has_chat(&threads[place]));
    let messages = match place.filter(|_| is_chat) {
        Some(place) => list_mut(&mut threads[place], "messages").map(std::mem::take).unwrap_or_default(),
        None => (options.earlier)(&chat["taskId"]),
    };
    let ids: HashSet<Text> = messages.iter().filter_map(|message| message["id"].as_text().cloned()).collect();
    seen.extend(ids.iter().cloned());

    let mut sorted: Vec<&Json> = chat["messages"].items().iter().filter(|message| message["id"].as_text().is_some_and(|id| !seen.contains(id))).collect();
    sorted.sort_by(|a, b| oldest_first(a, b));
    let mut order: Vec<&Text> = Vec::new();
    let mut waiting = HashMap::new();
    for message in sorted {
        let Some(id) = message["id"].as_text() else { continue };
        if waiting.insert(id, message).is_none() {
            order.push(id);
        }
    }
    let mut arriving = Arriving { messages, ids, waiting, me: options.me };
    let mut asked = None;
    if !is_chat {
        if let Some(id) = chat["request"]["messageId"].as_text() {
            arriving.add(id, seen);
        }
        // Already here when an earlier save stopped after the messages were written.
        let request = arriving.messages.iter().find(|message| message["id"] == chat["request"]["messageId"]);
        let Some(request) = request.filter(|request| request["author"]["kind"] == *"user" && request["type"] == *"request") else { return };
        asked = Some(object! {
            "messageId": &request["id"], "objective": &request["body"],
            "acceptanceCriteria": &chat["request"]["acceptanceCriteria"], "constraints": &chat["request"]["constraints"],
        });
    }
    for id in order {
        arriving.add(id, seen);
    }
    let messages = Json::List(arriving.messages);
    match (place, asked) {
        (Some(place), asked) => {
            let thread = &mut threads[place];
            thread.set("messages", messages);
            // Work started here before the member's chat came: that chat is added to it.
            if let Some(asked) = asked {
                thread.set("request", asked);
                thread.set("revision", thread["revision"].as_number().unwrap_or(0.0) + 1.0);
            }
        }
        (None, Some(asked)) => threads.push(new_thread(chat, asked, messages, options)),
        (None, None) => {}
    }
}

fn new_thread(chat: &Json, asked: Json, messages: Json, options: &MergeOptions<'_>) -> Json {
    let context = object! {
        "projectRoot": Json::Null, "dataDirectory": Text::from(options.data_directory.to_string_lossy()), "branch": Json::Null,
        "baseCommit": Json::Null, "workingTreeSummary": Json::Null, "relatedFiles": list![],
    };
    let checkpoint = first_checkpoint(
        asked["messageId"].clone(),
        "Another member of this shared goal started this chat. No work was done on this computer.",
        "Ask the user here before starting. If they agree, resume the task, then claim it.",
        &time::iso(options.now),
    );
    object! {
        "id": format!("chat_{}", random_uuid()), "goalId": options.goal_id, "taskId": &chat["taskId"], "title": &chat["title"], "status": "paused",
        "revision": 1, "createdAt": &chat["createdAt"], "updatedAt": &chat["createdAt"], "agents": list![], "lease": Json::Null, "messages": messages,
        "request": asked, "context": context, "checkpoint": checkpoint,
    }
}

fn merge_status(shared: &mut Json, chat: &Json, now: i64) {
    let mut status = chat["status"].clone();
    // A clock that runs ahead must not win over every later change.
    if date(&status["at"]) > now as f64 {
        status.set("at", time::iso(now));
    }
    let Some(tasks) = list_mut(shared, "tasks") else { return };
    match tasks.iter_mut().find(|task| task["taskId"] == chat["taskId"]) {
        None => tasks.push(object! { "taskId": &chat["taskId"], "trimmed": chat["trimmed"].is_truthy(), "status": status }),
        Some(task) => {
            if date(&status["at"]) > date(&task["status"]["at"]) {
                task.set("status", status);
            }
            if chat["trimmed"].is_truthy() {
                task.set("trimmed", true);
            }
        }
    }
}
