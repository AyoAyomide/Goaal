//! Starts and stops the background app as `goaal start` and `goaal stop` do. This test is itself the
//! program that runs in the background, so it has a `main` of its own.
use std::fs;
use std::io::{BufRead as _, BufReader, Write as _};
use std::net::{TcpListener, TcpStream};
use std::path::Path;
use std::process::{Command, ExitCode, Stdio};
use std::time::{Duration, Instant};

use goaal_base::{Json, object};
use goaal_server::preview::{Running, Started, Status, WORKER_FLAG, start, status, stop};

const VERSION: &str = "2.0.0-test";

fn main() -> ExitCode {
    if std::env::args().nth(1).is_some_and(|flag| flag == WORKER_FLAG) {
        return goaal_server::run_worker(VERSION);
    }
    // `cargo test -- --list` and names of other tests.
    if std::env::args().skip(1).any(|arg| arg == "--list" || !arg.starts_with('-')) {
        return ExitCode::SUCCESS;
    }
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    runtime.block_on(async {
        starts_once_and_stops().await;
        says_that_a_port_is_busy().await;
        replaces_an_older_version_only().await;
    });
    ends_when_the_start_is_cut_off();
    println!("The background app starts, stops and gives way as it should.");
    ExitCode::SUCCESS
}

fn is_open(port: u16) -> bool {
    TcpStream::connect(("127.0.0.1", port)).is_ok()
}

async fn running(folder: &Path) -> Option<Running> {
    match status(Some(folder)).await.unwrap() {
        Status::Running(running) => Some(running),
        Status::Stopped { .. } => None,
    }
}

async fn starts_once_and_stops() {
    let folder = tempfile::tempdir().unwrap();
    let folder = folder.path();
    assert_eq!(running(folder).await, None);
    let (one, two) = tokio::join!(start(Some(folder), Some(0), VERSION), start(Some(folder), Some(0), VERSION));
    let (one, two): (Started, Started) = (one.unwrap(), two.unwrap());
    assert_eq!(one.running, two.running);
    assert!(one.already_running != two.already_running, "only one of them started it");
    assert_eq!(running(folder).await, Some(one.running.clone()));

    let file = folder.join("preview.json");
    let saved = fs::read_to_string(&file).unwrap();
    let state: Json = saved.parse().unwrap();
    let names: Vec<String> = state.as_object().unwrap().keys().map(ToString::to_string).collect();
    assert_eq!(names, ["pid", "port", "directory", "startedAt", "token"], "as Goaal 1.5 writes it");
    assert_eq!(saved, format!("{state}\n"));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        for name in ["preview.json", "preview.log"] {
            assert_eq!(fs::metadata(folder.join(name)).unwrap().permissions().mode() & 0o777, 0o600);
        }
        let arguments = Command::new("ps").args(["-ww", "-o", "args=", "-p", &one.running.pid.to_string()]).output().unwrap();
        let arguments = String::from_utf8(arguments.stdout).unwrap();
        assert!(arguments.contains(WORKER_FLAG) && !arguments.contains(state["token"].as_str().unwrap()), "{arguments}");
    }

    let other = start(Some(folder), Some(one.running.port ^ 1), VERSION).await.unwrap_err();
    assert_eq!(other.message, format!("Goaal is already running at {}. Run goaal stop before changing ports.", one.running.url()));
    assert_eq!(stop(Some(folder)).await.unwrap().to_json()["running"], Json::Bool(false));
    assert!(!is_open(one.running.port) && !file.exists());
    assert_eq!(stop(Some(folder)).await.unwrap().to_json()["running"], Json::Bool(false));
}

async fn says_that_a_port_is_busy() {
    let folder = tempfile::tempdir().unwrap();
    let busy = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = busy.local_addr().unwrap().port();
    let error = start(Some(folder.path()), Some(port), VERSION).await.unwrap_err();
    assert!(error.message.starts_with(&format!("Port {port} is already in use. Try goaal start --port ")), "{error}");
    assert_eq!(running(folder.path()).await, None);
}

async fn replaces_an_older_version_only() {
    let folder = tempfile::tempdir().unwrap();
    let folder = folder.path();
    let first = start(Some(folder), Some(0), VERSION).await.unwrap().running;
    assert!(start(Some(folder), None, "1.5.0").await.unwrap().already_running, "an older program leaves it alone");
    let next = start(Some(folder), None, "2.1.0").await.unwrap();
    assert!(next.updated && !next.already_running && next.running.pid != first.pid);
    assert_eq!(next.running.port, first.port, "at the same address");
    stop(Some(folder)).await.unwrap();
}

/// The program that starts it can be killed at any moment.
fn ends_when_the_start_is_cut_off() {
    let folder = tempfile::tempdir().unwrap();
    let program = std::env::current_exe().unwrap();
    let mut worker = Command::new(program).arg(WORKER_FLAG).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    let config = object! { "directory": folder.path().to_str().unwrap(), "port": 0, "token": "t" };
    writeln!(worker.stdin.as_ref().unwrap(), "{config}").unwrap();
    let mut line = String::new();
    BufReader::new(worker.stdout.take().unwrap()).read_line(&mut line).unwrap();
    let ready: Json = line.parse().unwrap();
    assert_eq!(ready["type"], *"ready");
    assert!(is_open(ready["state"]["port"].as_integer().unwrap() as u16));
    drop(worker.stdin.take());
    let end = Instant::now() + Duration::from_secs(10);
    while worker.try_wait().unwrap().is_none() {
        assert!(Instant::now() < end, "it ends by itself");
        std::thread::sleep(Duration::from_millis(20));
    }
}
