//! Two threads: one reads stdin and answers what needs no goals, such as a ping. The other runs the
//! tools, one after the other, and may wait for the disk or for another Goaal process.
use std::collections::HashMap;
use std::io::{self, BufRead as _, BufReader, BufWriter, Read as _, Write as _, stdin, stdout};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, channel};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread;

use goaal_base::{Json, object};
use goaal_rules::Rules;
use goaal_tools::{Catalog, STORED_CONTENT_NOTICE, Tools};

use crate::answer::{Answer, call};
use crate::message::{Message, asks_for_task, check, read};

/// The longest message, as in the TypeScript version, which also stops at a longer one.
const LONGEST: u64 = 10 * 1024 * 1024;
/// The rules engine takes up to 1 MB of it, and a goal can be 100 levels deep.
const TOOL_STACK: usize = 8 * 1024 * 1024;

/// The newest first. A client that asks for any other version is offered the newest.
const VERSIONS: [&str; 5] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05", "2024-10-07"];

const INSTRUCTIONS: &str = "Goaal is a goal board where you and your AI agents plan, chat and get things done. First calls: list_goals, then get_goal_map for the goal you work on; for agent chats, goaal_chat_get_protocol. To work on a task, call claim_task, then save_progress and finish_task; it needs no chat. Follow the rules it returns, and answer each one when you finish. While you plan with your user, turn what they ask for into short rules (rules in create_goal and add_task, or add_rules) and list them in your reply. Goaal stores goals, tasks, notes, chats, and attached files (scripts, Markdown, images). Goals are read by people, so keep tasks short, uniform and easy to scan: a new goal starts empty, and each task gets only the details it needs. The tool descriptions give the default task format; if the user asks for another one, use theirs. When you find more work while doing a task, add it as a subtask of that task with add_task, and say why in its notes. Do not do that work quietly, and do not drop it. To pick up work while the user is away, go on call with goaal_chat_on_call and check goaal_chat_inbox on your own schedule; a wake-up is a signal to look, not permission to act.";

struct Call {
    id: Json,
    name: String,
    input: Json,
    cancelled: Arc<AtomicBool>,
}

/// Calls that are not answered yet, by their ID as JSON: 1 and "1" are two IDs.
type Waiting = Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>;

fn failure(id: &Json, code: i64, message: &str) -> Json {
    object! { "jsonrpc": "2.0", "id": id, "error": object! { "code": code, "message": message } }
}

fn success(id: &Json, result: Json) -> Json {
    object! { "result": result, "jsonrpc": "2.0", "id": id }
}

/// Each answer is one line, so only one thread writes at a time.
/// When the client is gone nobody reads the error either, and stdin ends too.
fn send(answer: &Json) {
    let mut out = stdout().lock();
    let _ = writeln!(out, "{answer}").and_then(|()| out.flush());
}

fn initialized(version: &str, params: &Json) -> Json {
    let wanted = VERSIONS.iter().find(|known| params["protocolVersion"] == **known);
    object! {
        "protocolVersion": *wanted.unwrap_or(&VERSIONS[0]),
        "capabilities": object! { "tools": object! { "listChanged": true } },
        "serverInfo": object! { "name": "goaal", "version": version },
        "instructions": format!("{INSTRUCTIONS} {STORED_CONTENT_NOTICE}"),
    }
}

fn run_tools(directory: &Path, calls: &Receiver<Call>, waiting: &Waiting) {
    let tools = Tools::new(directory);
    for Call { id, name, input, cancelled } in calls {
        let answer = match &tools {
            Ok(tools) => call(tools, &name, &input),
            Err(error) => Answer::Failed(error.message.clone()),
        };
        // A cancelled call is done like any other, but nobody waits for its answer.
        if !cancelled.load(Ordering::Relaxed) {
            let mut out = BufWriter::with_capacity(64 * 1024, stdout().lock());
            let _ = answer.write(&mut out, &id).and_then(|()| out.flush());
        }
        let mut waiting = waiting.lock().unwrap_or_else(PoisonError::into_inner);
        let key = id.to_string();
        if waiting.get(&key).is_some_and(|latest| Arc::ptr_eq(latest, &cancelled)) {
            waiting.remove(&key);
        }
    }
}

/// Runs until stdin ends, and answers what was asked before that.
pub(crate) fn run(directory: &Path, version: &str) -> io::Result<()> {
    let waiting = Waiting::default();
    let (calls, queue) = channel::<Call>();
    let tools = {
        let (directory, waiting) = (directory.to_owned(), Arc::clone(&waiting));
        thread::Builder::new().name("tools".into()).stack_size(TOOL_STACK).spawn(move || run_tools(&directory, &queue, &waiting))?
    };
    // Only the checks of messages use it, and they ask no rule.
    let rules = Rules::new().map_err(io::Error::other)?;
    let mut input = BufReader::new(stdin().lock());
    loop {
        let mut line = Vec::new();
        input.by_ref().take(LONGEST + 1).read_until(b'\n', &mut line)?;
        if line.len() as u64 > LONGEST {
            eprintln!("Goaal MCP stopped: a message is larger than 10 MB.");
            break;
        }
        // The end of stdin. A last line without an end is not a whole message.
        if !line.ends_with(b"\n") {
            break;
        }
        let (id, method, params) = match read(&line) {
            Some(Message::Request { id, method, params }) => (id, method, params),
            Some(Message::Cancel { id }) => {
                if let Some(cancelled) = waiting.lock().unwrap_or_else(PoisonError::into_inner).get(&id.to_string()) {
                    cancelled.store(true, Ordering::Relaxed);
                }
                continue;
            }
            None => continue,
        };
        drop(line);
        if method == "tools/call" && asks_for_task(&params) {
            send(&failure(&id, -32603, "Server does not support task creation (required for tools/call)"));
            continue;
        }
        if let Err(message) = check(&method, &params, &rules) {
            send(&failure(&id, -32603, &message));
            continue;
        }
        match method.as_str() {
            "ping" => send(&success(&id, object! {})),
            "initialize" => send(&success(&id, initialized(version, &params))),
            // Asked once, so its copy of the list does not stay in memory.
            "tools/list" => send(&success(&id, object! { "tools": Catalog::new().listed() })),
            "tools/call" => {
                let cancelled = Arc::new(AtomicBool::new(false));
                waiting.lock().unwrap_or_else(PoisonError::into_inner).insert(id.to_string(), Arc::clone(&cancelled));
                let input = params.get("arguments").cloned().unwrap_or_else(|| object! {});
                let name = params["name"].as_text().map(ToString::to_string).unwrap_or_default();
                if calls.send(Call { id, name, input, cancelled }).is_err() {
                    break;
                }
            }
            _ => send(&failure(&id, -32601, "Method not found")),
        }
    }
    drop(calls);
    tools.join().map_err(|_| io::Error::other("The tools stopped."))
}
