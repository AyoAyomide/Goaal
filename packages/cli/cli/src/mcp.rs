//! `goaal mcp`: passes what an AI agent says on stdin to the server, and its answers back to stdout.
//! Two threads: one reads, and answers a ping at once. The other asks the server, one request after the
//! other, in the order in which the agent sent them.
use std::collections::HashSet;
use std::io::{self, BufRead as _, BufReader, Read as _, Write as _, stdin, stdout};
use std::sync::mpsc::{Receiver, channel};
use std::sync::{Mutex, PoisonError};
use std::thread;

use goaal_base::{Json, object};

use crate::server::{self, Place};
use crate::{Error, runtime};

/// The longest message.
const LONGEST: u64 = 10 * 1024 * 1024;

/// The longest name of an agent that is passed on.
const LONGEST_NAME: usize = 100;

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

fn answer(place: &Place, requests: &Receiver<Request>, cancelled: &Cancelled) -> io::Result<()> {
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
        let answer = runtime.block_on(server::mcp(place, message, &name)).unwrap_or_else(|error| {
            eprintln!("Goaal: {error}");
            object! { "jsonrpc": "2.0", "id": &id, "error": object! { "code": -32603, "message": error.to_string() } }.to_string()
        });
        if !is_cancelled(&key) {
            send(&answer);
        }
    }
    Ok(())
}

/// Runs until stdin ends, and answers what was asked before that.
pub fn serve(place: &Place) -> Result<(), Error> {
    let cancelled = Cancelled::default();
    thread::scope(|scope| {
        let (requests, queue) = channel::<Request>();
        let answers = scope.spawn(|| answer(place, &{ queue }, &cancelled));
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
        Ok(answers.join().map_err(|_| "Goaal MCP stopped.")??)
    })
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
