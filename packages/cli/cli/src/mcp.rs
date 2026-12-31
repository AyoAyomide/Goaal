//! `goaal mcp`: passes what an AI agent says on stdin to the server, and its answers back to stdout.
//! Two threads: one reads, and answers a ping at once. The other asks the server, one request after the
//! other, in the order in which the agent sent them. In local mode, a lightweight heartbeat keeps active
//! claims alive while the stdio pipe stays open (zero online/Cloudflare traffic).
use std::collections::{BTreeMap, HashSet};
use std::env;
use std::io::{self, BufRead as _, BufReader, Read as _, Write as _, stdin, stdout};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, channel};
use std::sync::{Mutex, PoisonError};
use std::thread;
use std::time::Duration;

use goaal_base::{Json, object};

use crate::hook::{self, ActiveClaim};
use crate::server::{self, Place};
use crate::{Error, runtime};

/// The longest message.
const LONGEST: u64 = 10 * 1024 * 1024;

/// The longest name of an agent that is passed on.
const LONGEST_NAME: usize = 100;

/// How often local `goaal mcp` refreshes active local claims while the stdio pipe is open.
const LOCAL_HEARTBEAT: Duration = Duration::from_secs(60);

/// Requests that the agent took back, by their ID as JSON: 1 and "1" are two IDs.
type Cancelled = Mutex<HashSet<String>>;

struct Request {
    id: Json,
    message: String,
    /// The name that the agent gives when it connects.
    client: Option<String>,
}

enum Message {
    Ask(Request),
    Ping(Json),
    Cancel(Json),
}

/// None for what gets no answer: text that is not a message, a batch, an answer, and notifications
/// other than a cancelled request.
fn read(line: &[u8]) -> Option<Message> {
    let is_id = |value: &Json| value.as_text().is_some() || value.as_integer().is_some();
    let message: Json = String::from_utf8_lossy(line).parse().ok()?;
    let method = message["method"].as_str().filter(|_| message["jsonrpc"] == "2.0")?;
    match message.get("id") {
        None if method == "notifications/cancelled" => Some(message["params"]["requestId"].clone()).filter(is_id).map(Message::Cancel),
        None => None,
        Some(id) if !is_id(id) => None,
        Some(id) if method == "ping" => Some(Message::Ping(id.clone())),
        Some(id) => {
            let client =
                (method == "initialize").then(|| message["params"]["clientInfo"]["name"].as_str().map(header_text)).flatten().filter(|name| !name.is_empty());
            Some(Message::Ask(Request { id: id.clone(), message: message.to_string(), client }))
        }
    }
}

/// The name as a header can hold it.
fn header_text(name: &str) -> String {
    name.chars().filter(|letter| matches!(letter, ' '..='~')).take(LONGEST_NAME).collect::<String>().trim().to_owned()
}

/// Each answer is one line, so only one thread writes at a time.
/// When the agent is gone nobody reads the error either, and stdin ends too.
fn send(answer: &str) {
    let mut out = stdout().lock();
    let _ = writeln!(out, "{}", answer.trim_end()).and_then(|()| out.flush());
}

type Claims = Mutex<BTreeMap<String, ActiveClaim>>;

/// Tracks task claims opened, updated, or closed through this stdio MCP session so the local
/// heartbeat keeps them alive, `goaal hook stop` sees open claims, and stdio EOF releases abandoned ones.
fn track_claim(claims: &Claims, data_dir: &Path, cwd: &Path, pid: u32, is_local: bool, request_text: &str, answer_text: &str) {
    let Ok(req) = request_text.parse::<Json>() else { return };
    if req["method"].as_str() != Some("tools/call") {
        return;
    }
    let Some(tool) = req["params"]["name"].as_str() else { return };
    let Ok(ans) = answer_text.parse::<Json>() else { return };
    if ans["error"].as_object().is_some() || ans["result"]["isError"].is_truthy() {
        return;
    }
    let structured = &ans["result"]["structuredContent"];
    let mut map = claims.lock().unwrap_or_else(PoisonError::into_inner);
    let mut changed = false;
    if matches!(tool, "claim_task" | "goaal_chat_claim_task") {
        let task_id = structured["task"]["taskId"].as_str().or_else(|| structured["task"]["node"]["id"].as_str());
        let short_id = structured["task"]["shortId"].as_str().map(str::to_owned);
        let title = structured["task"]["title"].as_str().or_else(|| structured["task"]["node"]["title"].as_str()).unwrap_or("Untitled");
        let agent_id = structured["agentId"].as_str();
        let claim_id = structured["claim"]["id"].as_str().or_else(|| structured["thread"]["lease"]["id"].as_str());
        if let (Some(task_id), Some(agent_id), Some(claim_id)) = (task_id, agent_id, claim_id) {
            map.insert(
                task_id.to_owned(),
                ActiveClaim {
                    task_id: task_id.to_owned(),
                    short_id,
                    title: title.to_owned(),
                    agent_id: agent_id.to_owned(),
                    claim_id: claim_id.to_owned(),
                    last_summary: None,
                    last_next_step: None,
                },
            );
            changed = true;
        }
    } else if matches!(tool, "save_progress" | "goaal_chat_save_checkpoint") {
        let resolved = structured["task"]["taskId"].as_str().or_else(|| structured["task"]["node"]["id"].as_str());
        let asked = req["params"]["arguments"]["taskId"].as_str();
        let summary = structured["progress"]["summary"]
            .as_str()
            .or_else(|| req["params"]["arguments"]["summary"].as_str())
            .or_else(|| req["params"]["arguments"]["checkpoint"]["summary"].as_str());
        let next_step = structured["progress"]["nextStep"]
            .as_str()
            .or_else(|| req["params"]["arguments"]["nextStep"].as_str())
            .or_else(|| req["params"]["arguments"]["checkpoint"]["nextStep"].as_str());
        for (id, claim) in map.iter_mut() {
            if resolved.is_some_and(|target| id == target) || asked.is_some_and(|target| id == target || claim.short_id.as_deref() == Some(target)) {
                if let Some(summary) = summary {
                    claim.last_summary = Some(summary.to_owned());
                }
                if let Some(next) = next_step {
                    claim.last_next_step = Some(next.to_owned());
                }
            }
        }
    } else if matches!(
        tool,
        "finish_task"
            | "hand_off_task"
            | "set_work_status"
            | "goaal_chat_complete_task"
            | "goaal_chat_release_task"
            | "goaal_chat_pause_task"
            | "goaal_chat_cancel_task"
    ) {
        let resolved = structured["task"]["taskId"].as_str().or_else(|| structured["task"]["node"]["id"].as_str());
        let asked = req["params"]["arguments"]["taskId"].as_str();
        let before = map.len();
        map.retain(|id, claim| {
            let matches_resolved = resolved.is_some_and(|target| id == target);
            let matches_asked = asked.is_some_and(|target| id == target || claim.short_id.as_deref() == Some(target));
            !(matches_resolved || matches_asked)
        });
        changed = map.len() != before;
    }
    if changed && is_local {
        hook::write_session_claims(data_dir, pid, cwd, &map);
    }
}

/// Releases any claims still held by this stdio MCP session when the agent disconnects (stdin EOF
/// or SIGTERM), preventing ghost `in_progress` tasks in clients without native stop hooks.
async fn release_abandoned_claims_async(place: &Place, remaining: &[ActiveClaim]) {
    for claim in remaining {
        let summary = match &claim.last_summary {
            Some(prev) if !prev.trim().is_empty() => format!("{prev} (Agent session ended before finishing.)"),
            _ => "Agent session ended before finishing or handing off.".into(),
        };
        let next_step =
            claim.last_next_step.as_deref().filter(|text| !text.trim().is_empty()).unwrap_or("Review current progress and continue or finish the task.");
        let input = object! {
            "taskId": &claim.task_id,
            "agentId": &claim.agent_id,
            "claimId": &claim.claim_id,
            "status": "ready",
            "summary": summary,
            "nextStep": next_step,
        };
        let _ = tokio::time::timeout(Duration::from_secs(3), server::call(place, "hand_off_task", &input, Json::List(Vec::new()))).await;
    }
}

fn release_abandoned_claims(place: &Place, remaining: &[ActiveClaim]) {
    if remaining.is_empty() {
        return;
    }
    let Ok(rt) = runtime() else { return };
    rt.block_on(release_abandoned_claims_async(place, remaining));
}

#[cfg(unix)]
fn watch_terminate(place: &Place, claims: &Claims, pid: u32, done: &AtomicBool) {
    let Ok(rt) = runtime() else { return };
    rt.block_on(async {
        use tokio::signal::unix::{SignalKind, signal};
        let Ok(mut terminate) = signal(SignalKind::terminate()) else { return };
        while !done.load(Ordering::Relaxed) {
            tokio::select! {
                _ = terminate.recv() => {
                    let remaining: Vec<ActiveClaim> = std::mem::take(&mut *claims.lock().unwrap_or_else(PoisonError::into_inner)).into_values().collect();
                    release_abandoned_claims_async(place, &remaining).await;
                    if place.online.is_none() {
                        hook::clear_session_claims(&place.directory, pid);
                    }
                    std::process::exit(0);
                }
                () = tokio::time::sleep(Duration::from_millis(50)) => {}
            }
        }
    });
}

/// Refreshes active local claims on a quiet background timer (only when `place.online.is_none()` and
/// at least one claim is held). Never sends any request to online/Cloudflare servers.
fn heartbeat_local(place: &Place, claims: &Claims, cwd: &Path, pid: u32, stop: Receiver<()>) {
    let Ok(rt) = runtime() else { return };
    loop {
        match stop.recv_timeout(LOCAL_HEARTBEAT) {
            Ok(()) | Err(RecvTimeoutError::Disconnected) => break,
            Err(RecvTimeoutError::Timeout) => {}
        }
        let active: Vec<ActiveClaim> = claims.lock().unwrap_or_else(PoisonError::into_inner).values().cloned().collect();
        if active.is_empty() {
            continue;
        }
        let mut stale = Vec::new();
        for claim in &active {
            let input = object! { "taskId": &claim.task_id, "agentId": &claim.agent_id, "claimId": &claim.claim_id };
            match rt.block_on(server::call(place, "renew_claim", &input, Json::List(Vec::new()))) {
                Ok((Err(_), _)) => stale.push(claim.task_id.clone()),
                Ok((Ok(_), _)) | Err(_) => {}
            }
        }
        let mut map = claims.lock().unwrap_or_else(PoisonError::into_inner);
        for id in stale {
            map.remove(&id);
        }
        // Touch mtime even when nothing changed so `goaal hook stop` sees this session is alive.
        hook::write_session_claims(&place.directory, pid, cwd, &map);
    }
}

fn answer(place: &Place, requests: &Receiver<Request>, cancelled: &Cancelled, claims: &Claims, cwd: &Path, pid: u32) -> io::Result<()> {
    let runtime = runtime()?;
    let is_cancelled = |id: &str| cancelled.lock().unwrap_or_else(PoisonError::into_inner).remove(id);
    // Goaal shows in Members who is connected, and the server keeps nothing between two requests. So each one has the name.
    let mut name = String::new();
    for Request { id, message, client } in requests {
        name = client.unwrap_or(name);
        let key = id.to_string();
        // One that has not started is not sent at all.
        if is_cancelled(&key) {
            continue;
        }
        let answer = runtime.block_on(server::mcp(place, message.clone(), &name)).unwrap_or_else(|error| {
            eprintln!("Goaal: {error}");
            object! { "jsonrpc": "2.0", "id": &id, "error": object! { "code": -32603, "message": error.to_string() } }.to_string()
        });
        track_claim(claims, &place.directory, cwd, pid, place.online.is_none(), &message, &answer);
        if !is_cancelled(&key) {
            send(&answer);
        }
    }
    Ok(())
}

/// Runs until stdin ends, and answers what was asked before that.
pub fn serve(place: &Place) -> Result<(), Error> {
    let cancelled = Cancelled::default();
    let claims = Claims::default();
    let done = AtomicBool::new(false);
    let pid = std::process::id();
    let cwd = env::current_dir().unwrap_or_default();
    let result = thread::scope(|scope| {
        let (requests, queue) = channel::<Request>();
        let (stop_tx, stop_rx) = channel::<()>();
        let answers = scope.spawn(|| answer(place, &{ queue }, &cancelled, &claims, &cwd, pid));
        let heartbeat = place.online.is_none().then(|| scope.spawn(|| heartbeat_local(place, &claims, &cwd, pid, stop_rx)));
        #[cfg(unix)]
        let terminate = scope.spawn(|| watch_terminate(place, &claims, pid, &done));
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
            match read(&line) {
                Some(Message::Ping(id)) => send(&object! { "result": object! {}, "jsonrpc": "2.0", "id": id }.to_string()),
                Some(Message::Cancel(id)) => drop(cancelled.lock().unwrap_or_else(PoisonError::into_inner).insert(id.to_string())),
                Some(Message::Ask(request)) => {
                    // An ID that is used again is a new request.
                    cancelled.lock().unwrap_or_else(PoisonError::into_inner).remove(&request.id.to_string());
                    if requests.send(request).is_err() {
                        break;
                    }
                }
                None => {}
            }
        }
        drop(requests);
        let _ = stop_tx.send(());
        done.store(true, Ordering::Relaxed);
        if let Some(handle) = heartbeat {
            let _ = handle.join();
        }
        #[cfg(unix)]
        let _ = terminate.join();
        Ok(answers.join().map_err(|_| "Goaal MCP stopped.")??)
    });
    let remaining: Vec<ActiveClaim> = std::mem::take(&mut *claims.lock().unwrap_or_else(PoisonError::into_inner)).into_values().collect();
    release_abandoned_claims(place, &remaining);
    if place.online.is_none() {
        hook::clear_session_claims(&place.directory, pid);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_only_messages() {
        let kind = |line: &str| match read(line.as_bytes()) {
            Some(Message::Ask(request)) => format!("ask {}", request.id),
            Some(Message::Ping(id)) => format!("ping {id}"),
            Some(Message::Cancel(id)) => format!("cancel {id}"),
            None => "nothing".into(),
        };
        assert_eq!(kind(r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#), "ask 1");
        assert_eq!(kind(r#"{"jsonrpc":"2.0","id":"1","method":"ping"}"#), "ping \"1\"");
        let client = |line: &str| match read(line.as_bytes()) {
            Some(Message::Ask(request)) => request.client,
            _ => None,
        };
        assert_eq!(
            client(r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":" claude-code\r\n"}}}"#).as_deref(),
            Some("claude-code")
        );
        assert_eq!(client(r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}"#), None);
        assert_eq!(client(r#"{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{"clientInfo":{"name":"other"}}}"#), None);
        assert_eq!(kind(r#"{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":7}}"#), "cancel 7");
        for line in [
            "",
            "hello",
            r#"[{"jsonrpc":"2.0","id":1,"method":"ping"}]"#,
            r#"{"id":1,"method":"ping"}"#,
            r#"{"jsonrpc":"2.0","id":1.5,"method":"ping"}"#,
            r#"{"jsonrpc":"2.0","id":1,"result":{}}"#,
            r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
        ] {
            assert_eq!(kind(line), "nothing", "{line}");
        }
    }
}
