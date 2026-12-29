//! Runs the built program. What it does with the server is tested in packages/server/tests.
use std::process::Command;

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
