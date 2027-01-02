//! The commands for goals, tasks, files, work and chats. Each turns what was typed into the input of one
//! tool, and prints its answer.
use std::fs::{self, File};
use std::io::{ErrorKind, IsTerminal as _, Read as _, Write as _};
use std::path::Path;

use base64::Engine as _;
use base64::prelude::BASE64_STANDARD;
use goaal_base::{Json, Object, Text, object, random_uuid};

use crate::command_line::Call;
use crate::hook;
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

/// The size of a file that the user named, with plain errors for a missing path, folder, or special file.
fn user_file(file: &str) -> Result<u64, Error> {
    let details = fs::metadata(file).map_err(|error| -> Error {
        if error.kind() == ErrorKind::NotFound { format!("File not found: {file}").into() } else { error.into() }
    })?;
    if details.is_dir() {
        Err(format!("{file} is a folder, not a file.").into())
    } else if !details.is_file() {
        Err(format!("{file} is not a regular file.").into())
    } else {
        Ok(details.len())
    }
}

/// The text of a file, or of stdin for `-`. Bytes that are no text become U+FFFD, and a byte order
/// mark stays, as in Node.
fn read_text(file: &str) -> Result<String, Error> {
    let bytes = if file == "-" {
        let mut bytes = Vec::new();
        std::io::stdin().read_to_end(&mut bytes)?;
        bytes
    } else {
        read_bytes(file)?
    };
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

fn read_bytes(file: &str) -> Result<Vec<u8>, Error> {
    Ok(fs::read(file).map_err(|error| format!("Could not read {file}: {error}"))?)
}

/// The text of an exported file. Windows PowerShell saves `goaal export > file` as UTF-16, and other programs
/// there put a byte order mark before UTF-8.
fn exported_text(bytes: &[u8]) -> String {
    let utf16 = |unit: fn([u8; 2]) -> u16| {
        let units = bytes[2..].as_chunks::<2>().0.iter().map(|pair| unit(*pair));
        char::decode_utf16(units).map(|unit| unit.unwrap_or(char::REPLACEMENT_CHARACTER)).collect()
    };
    match bytes {
        [0xff, 0xfe, ..] => utf16(u16::from_le_bytes),
        [0xfe, 0xff, ..] => utf16(u16::from_be_bytes),
        [0xef, 0xbb, 0xbf, rest @ ..] => String::from_utf8_lossy(rest).into_owned(),
        _ => String::from_utf8_lossy(bytes).into_owned(),
    }
}

/// JSON with only ASCII, which means the same. Windows PowerShell reads what a program prints in an old
/// encoding, so other characters would be lost in `goaal export > file`.
fn ascii_json(json: &str) -> String {
    let mut ascii = String::with_capacity(json.len());
    for character in json.chars() {
        if character.is_ascii() {
            ascii.push(character);
        } else {
            for unit in character.encode_utf16(&mut [0; 2]) {
                ascii.push_str(&format!("\\u{unit:04x}"));
            }
        }
    }
    ascii
}

/// Prints goals to keep in a file, or saves them in the file of --output.
fn export(data: &Json, output: Option<&str>) -> Result<(), Error> {
    if let Some(file) = output {
        save_new(file, format!("{}\n", data.to_pretty()).as_bytes())?;
        print_json(&object! { "saved": file })?;
    } else if cfg!(windows) && !std::io::stdout().is_terminal() {
        write(&format!("{}\n", ascii_json(&data.to_pretty())))?;
    } else {
        print_json(data)?;
    }
    for name in data["missingImages"].items() {
        eprintln!("This image is missing, so it is not in the file: {}", plain(&name.as_text().map(Text::to_lossy).unwrap_or_default()));
    }
    Ok(())
}

fn read_json(file: &str) -> Result<Json, Error> {
    read_text(file)?.parse().map_err(|error| format!("{file} is not valid JSON: {error}").into())
}

/// What was typed that can be a short ID: gl_kfm12, or an older id_12 or gabc-0123456789. The shared rule
/// decides; this only saves reading the goals for a command without one.
pub fn short_ids(call: &Call) -> Vec<&Json> {
    let may_be_id = |value: &&Json| {
        let id = value.as_str().unwrap_or_default().trim();
        id.len() <= 20 && id.starts_with(['g', 'G', 'i', 'I']) && id.contains(['_', '-'])
    };
    let args = call.args.iter().flat_map(|arg| arg.as_list().unwrap_or(std::slice::from_ref(arg)));
    args.chain(call.options.iter().map(|(_, value)| value)).filter(may_be_id).collect()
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
    let input = match call.path.as_str() {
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
        "goal close" | "goal export" => object! { "tabId": arg(0) },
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
        "task move" => {
            let position = given
                .filled("position")
                .map(|position| whole_number(position, 9_007_199_254_740_991.0, "--position must be a whole number, 1 or more."))
                .transpose()?;
            object! { "nodeId": arg(0), "parentId": arg(1), "position"?: position, "tabId"?: tab }
        }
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
        "playbook list" => object! {},
        "playbook save" => {
            let mut input = object! {
                "playbookId"?: given.get("id"),
                "title"?: Some(arg(0)).filter(|value| value.as_str().is_some_and(|s| !s.is_empty())),
                "notes"?: given.get("notes"),
                "fromTaskId"?: given.get("from"),
            };
            if let Some(steps) = given.get("step") {
                let items: Vec<Json> = steps.items().iter().filter_map(Json::as_str).map(|title| object! { "title": title }).collect();
                input.set("steps", items);
            }
            given.rules(&mut input);
            input
        }
        "playbook attach" => object! { "playbookId": arg(0), "taskId": arg(1), "update": given.is_on("update"), "tabId"?: tab },
        "playbook remove" => object! { "playbookId": arg(0), "taskId": arg(1), "tabId"?: tab },
        "playbook delete" => object! { "playbookId": arg(0) },
        "import" => {
            let file = arg(0);
            let file = file.as_str().unwrap_or_default();
            user_file(file)?;
            let data: Json = exported_text(&read_bytes(file)?).parse().map_err(|_| format!("Could not read {file}: it is not a Goaal JSON backup."))?;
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
        "goal export" => "export_goal",
        "task add" => "add_task",
        "task assign" => "assign_task",
        "task rename" => "rename_node",
        "task move" => "move_task",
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
        "playbook list" => "list_playbooks",
        "playbook save" => "save_playbook",
        "playbook attach" => "attach_playbook",
        "playbook remove" => "remove_playbook",
        "playbook delete" => "delete_playbook",
        _ => "import_workspace",
    };
    let result = app.call(tool, &input)?;
    note_claims(app, tool, &input, &result);
    if matches!(tool, "export_goal" | "export_workspace") {
        export(&result, given.text("output"))?;
    } else {
        print_json(&result)?;
    }
    Ok(true)
}

fn tree(app: &App, call: &Call) -> Result<(), Error> {
    let given = Given(&call.options);
    let (outline, finished) = (given.is_on("outline"), given.is_on("finished"));
    if finished && !outline {
        return Err("Use --finished together with --outline. Without --outline, finished tasks are always shown.".into());
    }
    let id = call.args[0].as_str().filter(|id| !id.is_empty()).map(Json::from).or_else(|| given.get("tab").cloned());
    let map = app.call(
        "get_goal_map",
        &object! { "tabId"?: id, "nodeId"?: given.filled("task"), "detail"?: outline.then_some("outline"), "finished"?: finished.then_some(true) },
    )?;
    let mut people = Vec::new();
    each(&map["tree"], "", &mut |task, _| people.extend(task.get("assignee").filter(|assignee| assignee.is_truthy()).cloned()));
    let mut labels = if people.is_empty() { Vec::new() } else { app.call("person_labels", &object! { "people": people })?.items().to_vec() }.into_iter();
    let mut lines = String::new();
    let mut hidden = 0.0;
    let mut line = |text: String| {
        lines.push_str(&text);
        lines.push('\n');
    };
    let shown = |value: &Json| plain(&value.as_text().map(Text::to_lossy).unwrap_or_default());
    each(&map["tree"], "", &mut |task, indent| {
        let mark = match task["state"].as_str() {
            Some("review") => "[r]",
            Some("complete") => "[x]",
            _ => "[ ]",
        };
        let assignee = task.get("assignee").filter(|assignee| assignee.is_truthy()).and_then(|_| labels.next());
        let assignee = assignee.map(|label| format!(" → {}", shown(&label))).unwrap_or_default();
        if outline {
            let count = |name: &str| task[name].as_number().unwrap_or_default();
            hidden += count("finishedLeftOut");
            let marks = [
                ("rules", "rule", "rules"),
                ("rulesToAgree", "rule not agreed yet", "rules not agreed yet"),
                ("finishedLeftOut", "finished task left out", "finished tasks left out"),
            ]
            .into_iter()
            .filter(|(name, ..)| count(name) > 0.0)
            .map(|(name, one, many)| format!("{} {}", count(name), if count(name) == 1.0 { one } else { many }))
            .collect::<Vec<_>>();
            let marks = if marks.is_empty() { String::new() } else { format!(" ({})", marks.join(", ")) };
            line(format!("{indent}{mark} {} [{}]{assignee}{marks}", shown(&task["title"]), shown(&task["taskId"])));
            return;
        }
        line(format!("{indent}{mark} {} ({}%) [{}]{assignee}", shown(&task["title"]), task["progress"], shown(&task["shortId"])));
        for rule in task["rules"].items() {
            let agreed = if rule["needsAgreement"].is_truthy() { " (not agreed yet)" } else { "" };
            line(format!("{indent}    Rule: {} [{}]{agreed}", shown(&rule["text"]), shown(&rule["ruleId"])));
        }
        for note in task["notes"].as_text().map(Text::to_lossy).iter().flat_map(|notes| notes.split('\n')) {
            line(if Text::from(note).trim().is_empty() { String::new() } else { format!("{indent}    {}", plain(note)) });
        }
    });
    if outline {
        lines.push_str("\nNotes, files and the text of rules are left out. Read one task in full: goaal task work <id>\n");
        if hidden > 0.0 {
            lines.push_str("Finished tasks are left out too. Show them with --finished.\n");
        }
    }
    Ok(write(&lines)?)
}

/// Every task, from the top down, with its indent.
fn each(task: &Json, indent: &str, visit: &mut dyn FnMut(&Json, &str)) {
    visit(task, indent);
    for child in task["children"].items() {
        each(child, &format!("{indent}  "), visit);
    }
}

/// For `goaal hook stop`, which only looks at work on this computer.
fn note_claims(app: &App, tool: &str, input: &Json, result: &Json) {
    if app.place.online.is_none() {
        hook::note_cli_call(app.directory(), tool, input, result);
    }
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
                "taskId": task, "providerHandle"?: given.get("provider"), "agentName"?: given.get("name"), "bot"?: given.get("bot"), "agentId"?: given.get("agent"),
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
    let result = app.call(tool, &input)?;
    note_claims(app, tool, &input, &result);
    print_json(&result)?;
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
        "join" => {
            ("join", object! { "taskId": first, "providerHandle"?: get("provider"), "agentName"?: get("name"), "bot"?: get("bot"), "skills"?: get("skills") })
        }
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
                "taskId": first, "expectedRevision"?: get("revision"), "providerHandle"?: get("provider"), "agentName"?: get("name"), "bot"?: get("bot"), "agentId"?: get("agent"),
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
                "action": "start", "goalId"?: get("goal"), "providerHandle"?: get("provider"), "agentName"?: get("name"), "bot"?: get("bot"), "agentId"?: get("agent"),
                "skills"?: get("skills"), "intervalMinutes"?: get("every"), "hours"?: get("hours"), "wakeMethod"?: get("wake"), "taskId"?: get("task"),
            },
        ),
        "on-call check" => ("on_call", object! { "action": "check", "agentId"?: get("agent"), "goalId"?: get("goal") }),
        "on-call leave" => ("on_call", object! { "action": "leave", "agentId"?: get("agent"), "goalId"?: get("goal") }),
        "on-call list" => ("on_call", object! { "action": "list", "goalId"?: get("goal") }),
        _ => return Ok(false),
    };
    let full = format!("goaal_chat_{tool}");
    let result = app.call(&full, &input)?;
    note_claims(app, &full, &input, &result);
    print_json(&result)?;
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
            let format = app.call("attachment_format", &object! { "name": file_name, "size": size as f64 })?;
            let bytes = fs::read(path)?;
            let content = if format["encoding"] == *"base64" {
                BASE64_STANDARD.encode(bytes)
            } else {
                String::from_utf8(bytes).map_err(|_| format!("{path} is not UTF-8 text. Save it as UTF-8 first."))?
            };
            let input = object! { "targetId": arg(0), "name": file_name, "content": content, "encoding": &format["encoding"] };
            let result = app.call("add_attachment", &input)?;
            note_claims(app, "add_attachment", &input, &result);
            Ok(print_json(&result)?)
        }
        "list" => Ok(print_json(&app.call("list_attachments", &object! { "targetId": arg(0) })?)?),
        "remove" => Ok(print_json(&app.call("remove_attachment", &object! { "targetId": arg(0), "attachmentId": arg(1) })?)?),
        _ => {
            let result = app.call("get_attachment", &object! { "targetId": arg(0), "attachmentId": arg(1) })?;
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
                return Err("Use attachment save to download a binary file.".into());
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_an_export_in_the_encodings_of_windows() {
        let json = "{\"title\":\"Zoë 👍\"}";
        let units = || std::iter::once(0xfeff).chain(json.encode_utf16());
        let little: Vec<u8> = units().flat_map(u16::to_le_bytes).collect();
        let big: Vec<u8> = units().flat_map(u16::to_be_bytes).collect();
        for bytes in [json.as_bytes(), format!("\u{feff}{json}").as_bytes(), &little, &big] {
            assert_eq!(exported_text(bytes), json);
        }
        assert_eq!(exported_text(&[0xff, 0xfe]), "");
    }

    #[test]
    fn writes_the_same_json_in_ascii() {
        let json = "{\"title\":\"Zoë 👍\"}";
        let ascii = ascii_json(json);
        assert_eq!(ascii, "{\"title\":\"Zo\\u00eb \\ud83d\\udc4d\"}");
        assert!(ascii.parse::<Json>().unwrap().same(&json.parse::<Json>().unwrap()));
    }

    #[test]
    fn user_file_accepts_regular_files_and_rejects_directories_and_devices() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("note.txt");
        fs::write(&file, "hello").unwrap();
        assert_eq!(user_file(file.to_str().unwrap()).unwrap(), 5);
        assert!(user_file(dir.path().to_str().unwrap()).unwrap_err().to_string().contains("folder"));
        #[cfg(unix)]
        {
            let err = user_file("/dev/null").unwrap_err().to_string();
            assert!(err.contains("not a regular file"), "{err}");
        }
    }
}
