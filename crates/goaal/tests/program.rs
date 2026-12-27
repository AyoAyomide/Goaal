//! Runs the built program the way a person or an AI app does.
use std::io::{BufRead, BufReader, Write};
use std::process::{Command, Stdio};

use serde_json::{Value, json};

const GOAAL: &str = env!("CARGO_BIN_EXE_goaal");

#[test]
fn prints_its_version() {
    let output = Command::new(GOAAL).arg("--version").output().unwrap();
    assert_eq!(String::from_utf8(output.stdout).unwrap().trim(), env!("CARGO_PKG_VERSION"));
}

#[test]
fn passes_its_self_check() {
    let output = Command::new(GOAAL).arg("self-check").output().unwrap();
    assert!(output.status.success(), "{}{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
}

/// The versions that Goaal 1.5 accepts, and what it answers to one it does not know.
#[test]
fn agrees_on_an_mcp_version() {
    for (asked, answered) in [
        ("2024-10-07", "2024-10-07"),
        ("2024-11-05", "2024-11-05"),
        ("2025-03-26", "2025-03-26"),
        ("2025-06-18", "2025-06-18"),
        ("2025-11-25", "2025-11-25"),
        ("1999-01-01", "2025-11-25"),
    ] {
        // Its own folder: the server must not open the goals of the person who runs the tests.
        let home = env!("CARGO_TARGET_TMPDIR");
        let mut child = Command::new(GOAAL)
            .arg("mcp")
            .env("HOME", home)
            .env("GOAAL_DATA_DIR", format!("{home}/goaal-data"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let hello = json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
            "protocolVersion": asked, "capabilities": {}, "clientInfo": { "name": "test", "version": "1" },
        }});
        let mut stdin = child.stdin.take().unwrap();
        writeln!(stdin, "{hello}").unwrap();
        let mut line = String::new();
        BufReader::new(child.stdout.take().unwrap()).read_line(&mut line).unwrap();
        let answer: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(answer["result"]["protocolVersion"], answered);
        assert_eq!(answer["result"]["serverInfo"]["name"], "goaal");
        assert_eq!(answer["result"]["capabilities"], json!({ "tools": { "listChanged": true } }));
        drop(stdin);
        child.wait().unwrap();
    }
}

/// The installers read the output of `goaal start`. It must end while the background app runs on.
#[test]
fn starting_the_app_does_not_hold_the_output_open() {
    let home = tempfile::tempdir().unwrap();
    let goaal = |args: &[&str]| {
        let mut command = Command::new(GOAAL);
        command.args(args).env("HOME", home.path()).env("GOAAL_DATA_DIR", home.path().join("data")).stdin(Stdio::null()).stderr(Stdio::piped());
        command
    };
    let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port().to_string();
    let mut start = goaal(&["start", "--port", &port, "--no-open"]).stdout(Stdio::piped()).spawn().unwrap();
    let (sender, output) = std::sync::mpsc::channel();
    let mut pipes: (_, _) = (start.stdout.take().unwrap(), start.stderr.take().unwrap());
    std::thread::spawn(move || {
        let read = (std::io::read_to_string(&mut pipes.0), std::io::read_to_string(&mut pipes.1));
        let _ = sender.send(read);
    });
    let read = output.recv_timeout(std::time::Duration::from_secs(20));
    let is_running = goaal(&["status"]).output().unwrap();
    let stopped = goaal(&["stop"]).output().unwrap();
    let (text, errors) = read.expect("the output ends");
    assert!(start.wait().unwrap().success(), "{errors:?}");
    assert!(text.unwrap().contains("127.0.0.1"));
    assert!(String::from_utf8_lossy(&is_running.stdout).contains("\"running\": true"));
    assert!(stopped.status.success());
}
