//! The commands for goals, tasks, files, work and chats. Each turns what was typed into the input of one
//! tool, and prints its answer.
use std::cell::RefCell;
use std::fs::{self, File};
use std::io::{ErrorKind, IsTerminal as _, Read as _, Write as _};
use std::path::Path;

use base64::Engine as _;
use base64::prelude::BASE64_STANDARD;
use goaal_base::{Json, Object, Text, object, random_uuid};
use goaal_store::{Repository, tabs};

use crate::command_line::Call;
use crate::output::{plain, print_json, write};
use crate::{App, Error};

/// The options of a command, for reading them by name.
struct Given<'a>(&'a Object);

impl<'a> Given<'a> {
    fn get(&self, name: &str) -> Option<&'a Json> {
        self.0.get(name)
    }

    fn text(&self, name: &str) -> Option<&'a str> {
        self.get(name).and_then(Json::as_str)
    }

    /// Text that is not empty.
    fn filled(&self, name: &str) -> Option<&'a str> {
        self.text(name).filter(|text| !text.is_empty())
    }

    fn is_on(&self, name: &str) -> bool {
        self.get(name).is_some_and(Json::is_truthy)
    }

    /// --done, --undone or neither.
    fn completion(&self) -> Result<Option<bool>, Error> {
        match (self.is_on("done"), self.is_on("undone")) {
            (true, true) => Err("Use either --done or --undone.".into()),
            (true, false) => Ok(Some(true)),
            (false, true) => Ok(Some(false)),
            (false, false) => Ok(None),
        }
    }

    /// --agent or --person. Also takes the full text that get_goal_map shows, such as
    /// member/<id>/agent:claude:max.
    fn person(&self) -> Result<Option<String>, Error> {
        let with_kind = |kind: &str, value: &str| {
            if ["member/", "agent:", "person:"].iter().any(|start| value.starts_with(start)) { value.to_owned() } else { format!("{kind}:{value}") }
        };
        match (self.text("agent"), self.text("person")) {
            (Some(_), Some(_)) => Err("Use either --agent or --person.".into()),
            (Some(agent), None) => Ok(Some(with_kind("agent", agent))),
            (None, Some(person)) => Ok(Some(with_kind("person", person))),
            (None, None) => Ok(None),
        }
    }

    /// The rules of a new goal or task, and who adds them.
    fn rules(&self, input: &mut Json) {
        if let Some(rules) = self.get("rule") {
            input.set("rules", rules);
            input.set("by", self.get("by").cloned().unwrap_or_default());
        }
    }

    /// `--followed ruleId=proof` and `--broken ruleId=reason`.
    fn answers(&self, input: &mut Json) -> Result<(), Error> {
        let mut rules = Vec::new();
        for (name, followed) in [("followed", true), ("broken", false)] {
            for answer in self.get(name).map(Json::items).unwrap_or_default() {
                let (rule, note) = pair(answer).ok_or("Answer a rule as \"ruleId=text\", such as \"rule_1a2b=Pushed to dev only\".")?;
                rules.push(object! { "ruleId": rule, "followed": followed, "note": note });
            }
        }
        if self.get("followed").or(self.get("broken")).is_some() {
            input.set("rules", rules);
        }
        if self.is_on("brokenAccepted") {
            input.set("brokenRulesAccepted", true);
        }
        Ok(())
    }
}

/// `name=text`, both with something in them.
fn pair(value: &Json) -> Option<(Text, Text)> {
    let (name, text) = value.as_str()?.split_once('=')?;
    let text = Text::from(text).trim();
    (!name.is_empty() && !text.is_empty()).then(|| (Text::from(name).trim(), text))
}

fn whole_number(value: &str, most: f64, message: &str) -> Result<Json, Error> {
    let number = value.parse::<f64>().ok().filter(|number| value.bytes().all(|byte| byte.is_ascii_digit()) && (1.0..=most).contains(number));
    number.map(Json::from).ok_or_else(|| message.into())
}

/// The size of a file that the user named, with plain errors for a missing path or a folder.
fn user_file(file: &str) -> Result<u64, Error> {
    let details = fs::metadata(file).map_err(|error| -> Error {
        if error.kind() == ErrorKind::NotFound { format!("File not found: {file}").into() } else { error.into() }
    })?;
    if details.is_dir() { Err(format!("{file} is a folder, not a file.").into()) } else { Ok(details.len()) }
}

/// The text of a file, or of stdin for `-`. Bytes that are no text become U+FFFD, and a byte order
/// mark stays, as in Node.
fn read_text(file: &str) -> Result<String, Error> {
    let bytes = if file == "-" {
        let mut bytes = Vec::new();
        std::io::stdin().read_to_end(&mut bytes)?;
        bytes
    } else {
        fs::read(file).map_err(|error| format!("Could not read {file}: {error}"))?
    };
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

fn read_json(file: &str) -> Result<Json, Error> {
    read_text(file)?.parse().map_err(|error| format!("{file} is not valid JSON: {error}").into())
}

/// What was typed that can be a short ID: gl_kfm12, or an older id_12 or gabc-0123456789. The shared rule
/// decides; this only saves reading the goals for a command without one.
fn short_ids(call: &Call) -> Vec<&Json> {
    let may_be_id = |value: &&Json| {
        let id = value.as_str().unwrap_or_default().trim();
        id.len() <= 20 && id.starts_with(['g', 'G', 'i', 'I']) && id.contains(['_', '-'])
    };
    let args = call.args.iter().flat_map(|arg| arg.as_list().unwrap_or(std::slice::from_ref(arg)));
    args.chain(call.options.iter().map(|(_, value)| value)).filter(may_be_id).collect()
}

/// An ID from an old note or message can have changed. Say so on stderr, so that stdout stays JSON.
pub fn note_moved_ids(app: &App, call: &Call) -> Result<(), Error> {
    let ids = short_ids(call);
    if ids.is_empty() {
        return Ok(());
    }
    let store = app.repository()?;
    let Some(workspace) = store.read().ok().and_then(|snapshot| snapshot.workspace) else { return Ok(()) };
    let ids: Json = ids.into_iter().collect();
    for note in store.rules()?.ask("movedIdNotes", &[&workspace, &ids])?.items() {
        eprintln!("{}", note.as_text().map(Text::to_lossy).unwrap_or_default());
    }
    Ok(())
}

/// Runs the command if it is one of these. False when it is not.
pub fn run(app: &App, call: &Call) -> Result<bool, Error> {
    let given = Given(&call.options);
    let (group, name) = call.path.split_once(' ').unwrap_or((&call.path, ""));
    match (group, name) {
        ("chat", _) => return chat(app, call, name),
        ("attachment", _) => return attachment(app, call, name).map(|()| true),
        ("task", _) if work(app, call, name)? => return Ok(true),
        _ => {}
    }
    let arg = |index: usize| call.args.get(index).cloned().unwrap_or_default();
    // undefined in JavaScript: left out of the input.
    let tab = given.get("tab");
    let mut input = match call.path.as_str() {
        "list" | "export" => object! {},
        "tree" => return tree(app, call).map(|()| true),
        "search" => {
            let words = call.args[0].items().iter().filter_map(Json::as_str).collect::<Vec<_>>();
            let assignee = given.person()?;
            if words.is_empty() && assignee.as_ref().is_none_or(String::is_empty) && given.filled("state").is_none() {
                return Err("missing required argument 'words'. Or pass --agent, --person or --state.".into());
            }
            let limit = given.filled("limit").map(|limit| whole_number(limit, 200.0, "--limit must be a whole number from 1 to 200.")).transpose()?;
            object! { "query"?: Some(words.join(" ")).filter(|query| !query.is_empty()), "assignee"?: assignee, "state"?: given.get("state"), "limit"?: limit }
        }
        "goal create" => {
            let mut input = object! { "title": arg(0), "template"?: given.get("template"), "deadline"?: given.get("deadline") };
            given.rules(&mut input);
            input
        }
        "goal rename" => object! { "title": arg(0), "tabId"?: tab },
        "goal review" => {
            if given.is_on("on") == given.is_on("off") {
                return Err("Use either --on or --off.".into());
            }
            object! { "tabId": arg(0), "on": given.is_on("on") }
        }
        "goal close" => object! { "tabId": arg(0) },
        "task add" => {
            let mut input = object! {
                "title": arg(0), "tabId"?: tab, "parentId"?: given.get("parent"), "completed": given.is_on("done"), "notes"?: given.get("notes"), "assignee"?: given.person()?,
            };
            given.rules(&mut input);
            input
        }
        "task assign" => {
            let assignee = given.person()?;
            if given.is_on("clear") == assignee.is_some() {
                return Err("Use one of --agent, --person or --clear.".into());
            }
            object! { "nodeId": arg(0), "tabId"?: tab, "assignee": assignee }
        }
        "task rename" => object! { "nodeId": arg(0), "title": arg(1), "tabId"?: tab },
        "task toggle" => object! { "nodeId": arg(0), "tabId"?: tab, "completed"?: given.completion()?, "by"?: given.person()? },
        "task review" => {
            if given.get("reason").is_some() && !given.is_on("back") {
                return Err("Use --reason together with --back.".into());
            }
            let state = if given.is_on("back") { "open" } else { "review" };
            object! { "nodeId": arg(0), "tabId"?: tab, "state": state, "by"?: given.person()?, "reason"?: given.get("reason") }
        }
        "task collapse" => object! { "nodeId": arg(0), "tabId"?: tab, "collapsed": !given.is_on("expand") },
        "task rule add" => object! { "nodeId": arg(0), "rules": arg(1), "by"?: given.get("by"), "tabId"?: tab },
        "task rule change" => object! { "nodeId": arg(0), "ruleId": arg(1), "text": arg(2), "by"?: given.get("by"), "tabId"?: tab },
        "task rule remove" => object! { "nodeId": arg(0), "ruleId": arg(1), "text": Json::Null, "tabId"?: tab },
        "task rule agree" => object! { "nodeId": arg(0), "ruleIds": arg(1), "tabId"?: tab },
        "task note add" => object! { "nodeId": arg(0), "text": arg(1), "checkbox": given.is_on("check"), "done": given.is_on("done"), "tabId"?: tab },
        "task note check" => {
            let item = whole_number(arg(1).as_str().unwrap_or_default(), 9_007_199_254_740_991.0, "Item must be a checkbox number, 1 or more.")?;
            object! { "nodeId": arg(0), "item": item, "done"?: given.completion()?, "tabId"?: tab }
        }
        "task note set" => {
            let notes = if arg(1) == *"-" { read_text("-")?.into() } else { arg(1) };
            object! { "nodeId": arg(0), "notes": notes, "tabId"?: tab }
        }
        "task delete" => object! { "nodeId": arg(0), "tabId"?: tab },
        "deadline set" => object! { "deadline": arg(0), "tabId"?: tab },
        "deadline clear" => object! { "deadline": Json::Null, "tabId"?: tab },
        "import" => {
            let file = arg(0);
            let file = file.as_str().unwrap_or_default();
            user_file(file)?;
            let data: Json = read_text(file)?.parse().map_err(|_| format!("Could not read {file}: it is not a Goaal JSON backup."))?;
            object! { "data": data, "mode": if given.is_on("replace") { "replace" } else { "append_tab" } }
        }
        _ => return Ok(false),
    };
    let tool = match call.path.as_str() {
        "list" => "list_goals",
        "export" => "export_workspace",
        "search" => "search_tasks",
        "goal create" => "create_goal",
        "goal rename" => "rename_goal",
        "goal review" => "set_review_step",
        "goal close" => "close_goal",
        "task add" => "add_task",
        "task assign" => "assign_task",
        "task rename" => "rename_node",
        "task toggle" => "toggle_task",
        "task review" => "set_task_state",
        "task collapse" => "set_collapsed",
        "task rule add" => "add_rules",
        "task rule change" | "task rule remove" => "change_rule",
        "task rule agree" => "agree_to_rules",
        "task note add" => "add_note",
        "task note check" => "check_note",
        "task note set" => "set_notes",
        "task delete" => "delete_node",
        "deadline set" | "deadline clear" => "set_deadline",
        _ => "import_workspace",
    };
    print_json(&app.goal_tool(tool, std::mem::take(&mut input))?)?;
    Ok(true)
}

fn tree(app: &App, call: &Call) -> Result<(), Error> {
    let id = call.args[0].as_str().filter(|id| !id.is_empty()).map(Json::from).or_else(|| call.options.get("tab").cloned());
    let map = app.goal_tool("get_goal_map", object! { "tabId"?: id })?;
    let rules = app.repository()?.rules()?;
    let lines = RefCell::new(String::new());
    let line = |text: String| {
        let mut lines = lines.borrow_mut();
        lines.push_str(&text);
        lines.push('\n');
    };
    let shown = |value: &Json| plain(&value.as_text().map(Text::to_lossy).unwrap_or_default());
    fn each(task: &Json, indent: &str, visit: &mut dyn FnMut(&Json, &str) -> Result<(), Error>) -> Result<(), Error> {
        visit(task, indent)?;
        task["children"].items().iter().try_for_each(|child| each(child, &format!("{indent}  "), visit))
    }
    each(&map["tree"], "", &mut |task, indent| {
        let mark = match task["state"].as_str() {
            Some("review") => "[r]",
            Some("complete") => "[x]",
            _ => "[ ]",
        };
        let assignee = match task.get("assignee").filter(|assignee| assignee.is_truthy()) {
            Some(assignee) => format!(" → {}", shown(&rules.ask("personLabel", &[assignee])?)),
            None => String::new(),
        };
        line(format!("{indent}{mark} {} ({}%) [{}]{assignee}", shown(&task["title"]), task["progress"], shown(&task["shortId"])));
        for rule in task["rules"].items() {
            let agreed = if rule["needsAgreement"].is_truthy() { " (not agreed yet)" } else { "" };
            line(format!("{indent}    Rule: {} [{}]{agreed}", shown(&rule["text"]), shown(&rule["ruleId"])));
        }
        for note in task["notes"].as_text().map(Text::to_lossy).iter().flat_map(|notes| notes.split('\n')) {
            line(if Text::from(note).trim().is_empty() { String::new() } else { format!("{indent}    {}", plain(note)) });
        }
        Ok(())
    })?;
    Ok(write(&lines.into_inner())?)
}

/// The commands that an agent uses while it works on a task.
fn work(app: &App, call: &Call, name: &str) -> Result<bool, Error> {
    let given = Given(&call.options);
    let task = call.args.first().cloned().unwrap_or_default();
    let (tool, input) = match name {
        "work" => ("get_task_work", object! { "taskId": task }),
        "start" => (
            "claim_task",
            object! {
                "taskId": task, "providerHandle"?: given.get("provider"), "agentName"?: given.get("name"), "agentId"?: given.get("agent"),
                "skills"?: given.get("skills"), "userAgreed"?: given.get("userAgreed"),
            },
        ),
        "renew" => ("renew_claim", object! { "taskId": task, "agentId"?: given.get("agent"), "claimId"?: given.get("claim") }),
        "progress" | "handoff" | "finish" => {
            let mut input = match given.filled("file") {
                Some(file) => read_json(file)?,
                None => object! {},
            };
            if !matches!(input, Json::Object(_)) {
                input = object! {};
            }
            input.set("taskId", task);
            for (field, option) in [("agentId", "agent"), ("claimId", "claim"), ("summary", "summary"), ("completedSteps", "done")] {
                if let Some(value) = given.get(option) {
                    input.set(field, value);
                }
            }
            if let Some(checks) = given.get("check") {
                let mut passed = Vec::new();
                for check in checks.items() {
                    let (name, evidence) = pair(check).ok_or("Write a check as \"name=evidence\", such as \"Tests pass=npm test: 40 passed\".")?;
                    passed.push(object! { "name": name, "command": Json::Null, "result": "passed", "evidence": evidence });
                }
                input.set("checks", passed);
            }
            if let Some(read) = given.filled("read") {
                input.set("readMessageId", read);
            }
            if let Some(next) = given.filled("next") {
                input.set("nextStep", next);
            }
            if let Some(blocked) = given.get("blocked") {
                input.set("status", "blocked");
                input.set("blockers", blocked);
            }
            if let Some(needs) = given.get("needs") {
                input.set("needs", needs);
            }
            if let Some(agent) = given.filled("to") {
                input.set("nextAgent", agent);
            }
            given.answers(&mut input)?;
            (
                if name == "progress" {
                    "save_progress"
                } else if name == "handoff" {
                    "hand_off_task"
                } else {
                    "finish_task"
                },
                input,
            )
        }
        "pause" | "resume" | "cancel" => {
            let status = if name == "pause" {
                "paused"
            } else if name == "resume" {
                "ready"
            } else {
                "cancelled"
            };
            ("set_work_status", object! { "taskId": task, "status": status, "userId"?: given.get("user"), "reason"?: given.get("reason") })
        }
        _ => return Ok(false),
    };
    print_json(&app.chat_tool(tool, input)?)?;
    Ok(true)
}

fn chat(app: &App, call: &Call, name: &str) -> Result<bool, Error> {
    let given = Given(&call.options);
    let first = call.args.first().cloned().unwrap_or_default();
    let get = |name: &str| given.get(name);
    let (tool, input) = match name {
        "protocol" => ("get_protocol", object! {}),
        "list" => ("list_threads", object! { "status"?: get("status") }),
        "search" => {
            let words = first.items().iter().filter_map(Json::as_str).collect::<Vec<_>>().join(" ");
            ("search", object! { "query": words, "goalId"?: get("goal"), "limit"?: get("limit") })
        }
        "show" => ("get_thread", object! { "taskId": first, "agentId"?: get("agent"), "limit"?: get("limit"), "beforeMessageId"?: get("before") }),
        "create" => {
            let context = given.filled("context").map(read_json).transpose()?;
            (
                "create_thread",
                object! {
                    "taskId": first, "userId"?: get("user"), "request"?: get("request"), "needs"?: get("needs"), "acceptanceCriteria"?: get("accept"),
                    "constraints"?: get("constraint"), "context"?: context,
                },
            )
        }
        "join" => ("join", object! { "taskId": first, "providerHandle"?: get("provider"), "agentName"?: get("name"), "skills"?: get("skills") }),
        "send" => {
            let (user, agent, tool) = (given.filled("user"), given.filled("agent"), given.filled("tool"));
            if user.is_some() && (agent.is_some() || tool.is_some()) {
                return Err("Choose a user author or an agent/tool author.".into());
            }
            if tool.is_some() && agent.is_none() {
                return Err("Tool messages require --agent.".into());
            }
            let kind = if tool.is_some() {
                "tool"
            } else if agent.is_some() {
                "agent"
            } else {
                "user"
            };
            let request = given.filled("requestId").map_or_else(random_uuid, str::to_owned);
            (
                "append_message",
                object! {
                    "taskId": first, "authorKind": kind, "authorId": tool.or(agent).or(user).unwrap_or("user"), "agentId"?: get("agent"), "clientRequestId": request,
                    "body"?: get("text"), "type"?: get("type"), "replyTo": given.filled("replyTo").map(str::to_owned),
                },
            )
        }
        "start" => (
            "claim_task",
            object! {
                "taskId": first, "expectedRevision"?: get("revision"), "providerHandle"?: get("provider"), "agentName"?: get("name"), "agentId"?: get("agent"),
                "skills"?: get("skills"),
            },
        ),
        "renew" | "checkpoint" | "handoff" | "complete" => {
            let mut input = object! { "taskId": first, "expectedRevision"?: get("revision"), "agentId"?: get("agent"), "leaseId"?: get("lease") };
            if name != "renew" {
                input.set("checkpoint", read_json(given.text("file").unwrap_or_default())?);
                given.answers(&mut input)?;
            }
            if name == "handoff" {
                input.set("status", if given.is_on("blocked") { "blocked" } else { "ready" });
                for (field, option) in [("needs", "needs"), ("nextAgent", "next")] {
                    if let Some(value) = get(option) {
                        input.set(field, value);
                    }
                }
            }
            if let Some(context) = given.filled("context") {
                input.set("context", read_json(context)?);
            }
            let tool = match name {
                "renew" => "renew_claim",
                "checkpoint" => "save_checkpoint",
                "handoff" => "release_task",
                _ => "complete_task",
            };
            (tool, input)
        }
        "pause" | "unpause" | "cancel" => {
            let tool = if name == "pause" {
                "pause_task"
            } else if name == "unpause" {
                "resume_task"
            } else {
                "cancel_task"
            };
            (tool, object! { "taskId": first, "expectedRevision"?: get("revision"), "userId"?: get("user"), "reason"?: get("reason") })
        }
        "skills" => ("set_skills", object! { "agentId": first, "skills"?: get("skills"), "goalId"?: get("goal") }),
        "inbox" => ("inbox", object! { "agentId"?: get("agent"), "goalId"?: get("goal") }),
        "on-call start" => (
            "on_call",
            object! {
                "action": "start", "goalId"?: get("goal"), "providerHandle"?: get("provider"), "agentName"?: get("name"), "agentId"?: get("agent"),
                "skills"?: get("skills"), "intervalMinutes"?: get("every"), "hours"?: get("hours"), "wakeMethod"?: get("wake"), "taskId"?: get("task"),
            },
        ),
        "on-call check" => ("on_call", object! { "action": "check", "agentId"?: get("agent"), "goalId"?: get("goal") }),
        "on-call leave" => ("on_call", object! { "action": "leave", "agentId"?: get("agent"), "goalId"?: get("goal") }),
        "on-call list" => ("on_call", object! { "action": "list", "goalId"?: get("goal") }),
        _ => return Ok(false),
    };
    print_json(&app.chat_tool(&format!("goaal_chat_{tool}"), input)?)?;
    Ok(true)
}

fn attachment(app: &App, call: &Call, name: &str) -> Result<(), Error> {
    let arg = |index: usize| call.args.get(index).cloned().unwrap_or_default();
    match name {
        "add" => {
            let path = arg(1);
            let path = path.as_str().unwrap_or_default();
            let size = user_file(path)?;
            let file_name = Path::new(path).file_name().and_then(|name| name.to_str()).unwrap_or_default();
            let store = app.repository()?;
            let rules = store.rules()?;
            let format = rules.ask("attachmentFormat", &[&file_name.into()])?;
            let limits = rules.ask("limits", &[])?;
            let longest = &limits[if format["kind"] == *"image" { "imageBytes" } else { "textBytes" }];
            if longest.as_number().is_some_and(|longest| size as f64 > longest) {
                return Err("File is too large. Images: 1 MB; text: 256 KB.".into());
            }
            let bytes = fs::read(path)?;
            let content = if format["encoding"] == *"base64" {
                BASE64_STANDARD.encode(bytes)
            } else {
                String::from_utf8(bytes).map_err(|_| "The encoded data was not valid for encoding utf-8")?
            };
            Ok(print_json(
                &app.goal_tool("add_attachment", object! { "targetId": arg(0), "name": file_name, "content": content, "encoding": &format["encoding"] })?,
            )?)
        }
        "list" => Ok(print_json(&app.goal_tool("list_attachments", object! { "targetId": arg(0) })?)?),
        "remove" => Ok(print_json(&app.goal_tool("remove_attachment", object! { "targetId": arg(0), "attachmentId": arg(1) })?)?),
        _ => {
            let result = app.goal_tool("get_attachment", object! { "targetId": arg(0), "attachmentId": arg(1) })?;
            let attachment = &result["attachment"];
            let content = attachment["content"].as_text().map(Text::to_lossy).unwrap_or_default();
            if name == "save" {
                let file = arg(2);
                let file = file.as_str().unwrap_or_default();
                let bytes = if attachment["encoding"] == *"base64" { BASE64_STANDARD.decode(content.as_bytes())? } else { content.into_owned().into_bytes() };
                save_new(file, &bytes)?;
                return Ok(print_json(&object! { "saved": file, "size": &attachment["size"] })?);
            }
            if !call.options.get("raw").is_some_and(Json::is_truthy) {
                return Ok(print_json(&result)?);
            }
            if attachment["encoding"] != *"utf8" {
                return Err("Use attachment save to download an image.".into());
            }
            Ok(write(&content)?)
        }
    }
}

/// Never writes over a file.
fn save_new(file: &str, bytes: &[u8]) -> Result<(), Error> {
    let mut options = File::options();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut saved = options.open(file).map_err(|error| -> Error {
        match error.kind() {
            ErrorKind::AlreadyExists => format!("EEXIST: file already exists, open '{file}'").into(),
            ErrorKind::NotFound => format!("ENOENT: no such file or directory, open '{file}'").into(),
            _ => error.into(),
        }
    })?;
    Ok(saved.write_all(bytes)?)
}

/// A yes or no from the person at the terminal. No when nobody is there to answer.
pub fn confirm(question: &str) -> Result<bool, Error> {
    if !std::io::stdin().is_terminal() {
        return Ok(false);
    }
    write(&format!("{question} [y/N] "))?;
    let mut answer = String::new();
    std::io::stdin().read_line(&mut answer)?;
    Ok(matches!(answer.trim().to_lowercase().as_str(), "y" | "yes"))
}

/// A goal can be named by its ID or the short ID of any task in it. With one goal, it is optional.
pub fn goal_id(store: &Repository, value: &Json) -> Result<String, Error> {
    let workspace = store.read()?.workspace.unwrap_or_else(|| object! { "tabs": Json::List(Vec::new()) });
    let Some(value) = value.as_str().filter(|value| !value.is_empty()) else {
        return match tabs(&workspace) {
            [only] => Ok(only["id"].as_str().unwrap_or_default().to_owned()),
            _ => Err("Several goals exist. Pass the goal ID (from goaal list).".into()),
        };
    };
    let id = store.rules()?.ask("resolveTabId", &[&workspace, &value.into()])?;
    let found = tabs(&workspace).iter().find(|tab| tab["id"] == id);
    found.and_then(|tab| tab["id"].as_str()).map(str::to_owned).ok_or_else(|| format!("Goal not found: {value}").into())
}
