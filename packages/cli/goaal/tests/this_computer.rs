//! `goaal hook stop`, `goaal mcp` and `goaal wait` with the goals on this computer: the built program, and a small fake of
//! Goaal's server.
mod support;

use std::fs;
use std::io::{BufRead as _, BufReader, Write as _};
use std::net::TcpListener;
use std::process::{Child, Stdio};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::Duration;

use support::{Home, Said, ends_within, field, read_request, write_answer};

const CLAIM: &str = r#"{"agentId":"claude-code:Claude Code:1","claim":{"id":"c"},"task":{"taskId":"node_1","shortId":"gl_a1","title":"Fix login"}}"#;

struct State {
    is_down: bool,
    /// Takes calls and never answers them.
    hangs: bool,
    /// The state of the task, and the status of its work.
    task: (&'static str, &'static str),
    /// The state from the moment that someone listens for events.
    after_events: Option<&'static str>,
    /// The tools that were used.
    used: Vec<String>,
}

struct Fake(Arc<Mutex<State>>);

impl State {
    fn result(&self, tool: &str) -> String {
        let (state, status) = self.task;
        match tool {
            "claim_task" => CLAIM.into(),
            "get_task_work" => format!(r#"{{"task":{{"taskId":"node_1","title":"Fix login","state":"{state}"}},"status":"{status}"}}"#),
            "toggle_task" => r#"{"nodeId":"node_1","completed":true}"#.into(),
            "delete_node" => r#"{"deletedNodeId":"node_1"}"#.into(),
            _ => "{}".into(),
        }
    }
}

impl Fake {
    fn new(name: &str) -> (Self, Home) {
        let (listener, home) = (TcpListener::bind("127.0.0.1:0").unwrap(), Home::new(name));
        let data = home.0.join(".goaal");
        let directory = format!("{:?}", data.to_str().unwrap());
        let port = listener.local_addr().unwrap().port();
        fs::write(data.join("preview.json"), format!(r#"{{"pid":1,"port":{port},"token":"t","directory":{directory}}}"#)).unwrap();
        let state = Arc::new(Mutex::new(State { is_down: false, hangs: false, task: ("open", "in_progress"), after_events: None, used: Vec::new() }));
        let fake = Self(Arc::clone(&state));
        thread::spawn(move || {
            let mut kept = Vec::new();
            for stream in listener.incoming().flatten() {
                let (request, mut stream) = read_request(stream);
                let mut state = state.lock().unwrap();
                match request.asked.as_str() {
                    _ if state.is_down => {}
                    "GET /api/goaal/status" => write_answer(&mut stream, 200, &format!(r#"{{"app":"goaal","pid":1,"commands":99,"directory":{directory}}}"#)),
                    "GET /api/events" => {
                        state.task.0 = state.after_events.unwrap_or(state.task.0);
                        let _ = stream.write_all(b"HTTP/1.1 200 x\r\nContent-Type: text/event-stream\r\n\r\ndata: {\"id\":\"1\",\"type\":\"ready\"}\n\n");
                        kept.push(stream);
                    }
                    asked => {
                        let tool = field(&request.body, "name");
                        state.used.push(tool.clone());
                        if state.hangs {
                            kept.push(stream);
                            continue;
                        }
                        let result = state.result(&tool);
                        let is_mcp = asked == "POST /api/goaal/mcp";
                        let result = if is_mcp {
                            format!(r#"{{"jsonrpc":"2.0","id":1,"result":{{"structuredContent":{result}}}}}"#)
                        } else {
                            format!(r#"{{"result":{result}}}"#)
                        };
                        write_answer(&mut stream, 200, &result);
                    }
                }
            }
        });
        (fake, home)
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap()
    }
}

/// Runs the Stop hook as a session of Claude Code does. True when the agent must go on.
fn is_held(home: &Home, session: &str) -> bool {
    let out = home.run_with(&["hook", "stop"], &format!(r#"{{"session_id":"{session}"}}"#)).works();
    assert!(out.is_empty() || (out.contains(r#""decision":"block""#) && out.contains("gl_a1")), "{out}");
    !out.is_empty()
}

fn claim(home: &Home, session: &str) {
    let child = home
        .command(&["task", "start", "gl_a1", "--provider", "claude-code", "--name", "Claude Code"])
        .env("CLAUDE_CODE_SESSION_ID", session)
        .stdin(Stdio::null())
        .spawn()
        .unwrap();
    Said::from(child.wait_with_output().unwrap()).works();
}

/// `goaal mcp` of a session, after it used these tools.
fn mcp(home: &Home, session: &str, tools: &[&str]) -> Child {
    let mut child = home.command(&["mcp"]).env("CLAUDE_CODE_SESSION_ID", session).stdin(Stdio::piped()).spawn().unwrap();
    let mut stdout = BufReader::new(child.stdout.take().unwrap());
    for tool in tools {
        ask(&mut child, tool);
        stdout.read_line(&mut String::new()).unwrap();
    }
    child.stdout = Some(stdout.into_inner());
    child
}

fn ask(child: &mut Child, tool: &str) {
    let message = format!(r#"{{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{{"name":"{tool}","arguments":{{"taskId":"gl_a1","nodeId":"gl_a1"}}}}}}"#);
    writeln!(child.stdin.as_mut().unwrap(), "{message}").unwrap();
}

#[test]
fn the_stop_hook_holds_only_the_session_with_the_claim() {
    let (_fake, home) = Fake::new("hook-session");
    claim(&home, "session-a");
    assert!(is_held(&home, "session-a"));
    assert!(!is_held(&home, "session-b"));
    // An entry of an older version does not say whose it is.
    let file = home.0.join(".goaal/active-claims/cli.json");
    let old = fs::read_to_string(&file).unwrap().replace("\"session\"", "\"other\"").replace("\"claimedAt\"", "\"another\"");
    fs::write(&file, old).unwrap();
    assert!(is_held(&home, "session-b"));
    fs::remove_file(file).unwrap();

    let mut child = mcp(&home, "session-a", &["claim_task"]);
    assert!(is_held(&home, "session-a"));
    assert!(!is_held(&home, "session-b"));
    drop(child.stdin.take());
    assert!(ends_within(&mut child, Duration::from_secs(10)));
    assert!(!is_held(&home, "session-a"));
}

#[test]
fn the_stop_hook_forgets_a_claim_that_ended() {
    let (fake, home) = Fake::new("hook-ended");
    // In another way, such as in the web app. The server knows.
    claim(&home, "a");
    for task in [("complete", "in_progress"), ("review", "completed"), ("open", "ready"), ("open", "paused")] {
        fake.state().task = task;
        assert!(!is_held(&home, "a"), "{task:?}");
    }
    fake.state().task = ("open", "in_progress");
    assert!(is_held(&home, "a"));
    // Without an answer in time, or without a server, what was saved counts.
    fake.state().hangs = true;
    assert!(is_held(&home, "a"));
    fake.state().hangs = false;
    fake.state().is_down = true;
    assert!(is_held(&home, "a"));

    // With a command, also when the server cannot say so later.
    for args in
        [&["task", "toggle", "gl_a1", "--done"][..], &["task", "delete", "gl_a1"], &["task", "review", "gl_a1"], &["task", "pause", "gl_a1", "--reason", "x"]]
    {
        fake.state().is_down = false;
        claim(&home, "a");
        home.run(args).works();
        fake.state().is_down = true;
        assert!(!is_held(&home, "a"), "{args:?}");
    }

    // With a tool, also for a claim that was made with a command. And it does not hand the task back when it ends.
    for tool in ["toggle_task", "delete_node"] {
        fake.state().is_down = false;
        claim(&home, "a");
        fake.state().used.clear();
        let mut child = mcp(&home, "a", &["claim_task", tool]);
        fake.state().is_down = true;
        // The answer comes after the files were changed.
        assert!(!is_held(&home, "a"), "{tool}");
        fake.state().is_down = false;
        drop(child.stdin.take());
        assert!(ends_within(&mut child, Duration::from_secs(10)));
        assert_eq!(fake.state().used, ["claim_task", tool]);
    }
}

#[test]
fn mcp_hands_back_what_is_left() {
    let (fake, home) = Fake::new("mcp-left");
    let mut child = mcp(&home, "a", &["claim_task"]);
    drop(child.stdin.take());
    assert!(ends_within(&mut child, Duration::from_secs(10)));
    assert_eq!(fake.state().used, ["claim_task", "hand_off_task"]);
}

#[cfg(unix)]
#[test]
fn mcp_ends_when_stdin_fails() {
    let (fake, home) = Fake::new("mcp-stdin");
    // A folder opens, but reading it is an error.
    let mut child = home.start(&["mcp"], fs::File::open(&home.0).unwrap().into());
    assert!(ends_within(&mut child, Duration::from_secs(10)));
    Said::from(child.wait_with_output().unwrap()).fails();
    assert!(fake.state().used.is_empty());
}

#[cfg(unix)]
#[test]
fn mcp_ends_by_sigterm_while_it_waits_for_an_answer() {
    let (fake, home) = Fake::new("mcp-term");
    let mut child = mcp(&home, "a", &["claim_task"]);
    fake.state().hangs = true;
    ask(&mut child, "list_goals");
    support::wait_until("it did not ask", || fake.state().used.len() == 2);
    drop(child.stdin.take());
    thread::sleep(Duration::from_millis(300));
    assert!(child.try_wait().unwrap().is_none());
    support::signal("-TERM", &child.id().to_string());
    assert!(ends_within(&mut child, Duration::from_secs(8)));
    assert_eq!(fake.state().used, ["claim_task", "list_goals", "hand_off_task"]);
    assert!(!home.0.join(".goaal/active-claims").join(format!("{}.json", child.id())).exists());
}

#[test]
fn wait_sees_a_change_from_before_it_listens() {
    let (fake, home) = Fake::new("wait-here");
    fake.state().after_events = Some("complete");
    let mut child = home.start(&["wait", "gl_a1"], Stdio::null());
    assert!(ends_within(&mut child, Duration::from_secs(10)));
    assert!(Said::from(child.wait_with_output().unwrap()).works().contains(r#""state": "complete""#));
}
