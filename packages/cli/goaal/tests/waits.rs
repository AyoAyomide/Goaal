//! `goaal wait` with goals online, with the built program and a small fake of Goaal's server and its socket.
mod support;

use std::fs;
use std::io::Write as _;
use std::net::{TcpListener, TcpStream};
use std::process::{Child, Stdio};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::Duration;

use support::{Home, Said, ends_within, read_request, wait_until, write_answer, ws_accept};

const OPEN: (u16, &str) = (200, r#"{"result":{"task":{"taskId":"node_1","title":"x","state":"open"}}}"#);
const COMPLETE: (u16, &str) = (200, r#"{"result":{"task":{"taskId":"node_1","title":"x","state":"complete"}}}"#);

struct State {
    /// What the server says about the task.
    task: (u16, &'static str),
    /// What it says from the moment that a socket opens.
    task_after_socket: Option<(u16, &'static str)>,
    /// Takes this many sockets without a word.
    silent: u32,
    sockets: Vec<TcpStream>,
    /// How often it was asked about the task.
    asked: u32,
}

struct Fake(Arc<Mutex<State>>);

impl Fake {
    fn new(name: &str) -> (Self, Home) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let home = Home::new(name);
        fs::write(home.file(), format!(r#"{{"use":"cloud","server":"http://{}","key":"goaal_key"}}"#, listener.local_addr().unwrap())).unwrap();
        let state = Arc::new(Mutex::new(State { task: OPEN, task_after_socket: None, silent: 0, sockets: Vec::new(), asked: 0 }));
        let fake = Self(Arc::clone(&state));
        thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let (request, mut stream) = read_request(stream);
                let mut state = state.lock().unwrap();
                if request.asked != "GET /api/news" {
                    state.asked += 1;
                    write_answer(&mut stream, state.task.0, state.task.1);
                    continue;
                }
                // The key is where it always is, and not in the list of protocols, which a log may keep.
                assert_eq!((request.token.as_str(), request.protocols.as_str()), ("goaal_key", "goaal-v1"));
                state.task = state.task_after_socket.unwrap_or(state.task);
                if state.silent > 0 {
                    state.silent -= 1;
                } else {
                    let accept = ws_accept(request.ws_key.as_deref().unwrap_or_default());
                    let hello = r#"{"type":"hello","goals":5}"#;
                    let header =
                        format!("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n");
                    let start = [header.as_bytes(), &[0x81, hello.len() as u8][..]].concat();
                    let _ = stream.write_all(&start).and_then(|()| stream.write_all(hello.as_bytes()));
                }
                state.sockets.push(stream);
            }
        });
        (fake, home)
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap()
    }

    /// `goaal wait`, when its socket is open and it has looked at the task.
    fn waiting(&self, home: &Home) -> Child {
        let child = home.start(&["wait", "gl_a1"], Stdio::null());
        wait_until("it did not look at the task after the socket opened", || self.state().asked == 2);
        child
    }

    fn close_sockets(&self) {
        self.state().sockets.clear();
    }
}

fn said(mut child: Child, time: Duration) -> Said {
    assert!(ends_within(&mut child, time), "it still waits");
    Said::from(child.wait_with_output().unwrap())
}

#[test]
fn stops_when_the_task_or_the_access_is_gone() {
    for (name, answer, expected) in [
        ("wait-task", (200, r#"{"error":"Task not found: node_1."}"#), "Task not found"),
        ("wait-access", (404, r#"{"error":"x","code":"no-workspace"}"#), "You can't use Drafts anymore"),
        ("wait-key", (401, r#"{"error":"x"}"#), "doesn't work anymore"),
    ] {
        let (fake, home) = Fake::new(name);
        let child = fake.waiting(&home);
        fake.state().task = answer;
        fake.close_sockets();
        let error = said(child, Duration::from_secs(10)).fails();
        assert!(error.contains(expected), "{error}");
    }
}

#[test]
fn goes_on_when_the_server_is_busy() {
    let (fake, home) = Fake::new("wait-busy");
    let child = fake.waiting(&home);
    for (count, status) in [(3, 503), (5, 429)] {
        fake.state().task = (status, r#"{"error":"Try again soon."}"#);
        fake.close_sockets();
        wait_until("it did not ask again", || fake.state().asked >= count);
    }
    fake.state().task = COMPLETE;
    fake.close_sockets();
    assert!(said(child, Duration::from_secs(20)).works().contains(r#""state": "complete""#));
}

#[test]
fn sees_a_change_from_before_the_first_message() {
    let (fake, home) = Fake::new("wait-early");
    fake.state().task_after_socket = Some(COMPLETE);
    // So many seconds are no limit.
    let child = home.start(&["wait", "gl_a1", "--timeout", "18446744073709551615"], Stdio::null());
    assert!(said(child, Duration::from_secs(10)).works().contains(r#""state": "complete""#));
}

#[test]
fn leaves_a_server_that_does_not_open_the_socket() {
    let (fake, home) = Fake::new("wait-silent");
    fake.state().task_after_socket = Some(COMPLETE);
    fake.state().silent = 1;
    let child = home.start(&["wait", "gl_a1"], Stdio::null());
    assert!(said(child, Duration::from_secs(30)).works().contains(r#""state": "complete""#));
}
