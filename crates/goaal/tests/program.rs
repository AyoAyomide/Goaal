//! Runs the built program the way a person or an AI app does.
use std::io::{BufRead, BufReader, Write};
use std::process::{Command, Stdio};

use serde_json::{Value, json};

const GOAAL: &str = env!("CARGO_BIN_EXE_goaal");

#[test]
fn prints_its_version() {
    let output = Command::new(GOAAL).arg("--version").output().unwrap();
    assert_eq!(String::from_utf8(output.stdout).unwrap().trim(), format!("goaal {}", env!("CARGO_PKG_VERSION")));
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
