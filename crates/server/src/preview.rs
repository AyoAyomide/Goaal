//! Starts, finds and stops the background app. preview.json in the data folder says where it runs, and
//! has the token that controls it. Goaal 1.5 and older use the same file and the same requests, so
//! each version can stop the other.
//!
//! How a start works: this program runs itself once more as the worker (worker.rs), with a pipe to
//! its stdin and one from its stdout. Pipes work the same on macOS, Linux and Windows.
//!
//!   this program -> worker   {"directory", "port", "token"}
//!   worker -> this program   {"type": "ready", "state": {...}} or {"type": "error", "error": "..."}
//!   this program             saves preview.json
//!   this program -> worker   {"type": "commit"}
//!
//! When the pipe closes before the commit, the worker ends by itself. So nothing is left running when
//! a start fails, also when this program was killed half-way.
use std::ffi::OsString;
use std::fs::{self, OpenOptions};
use std::io::{BufRead as _, BufReader, ErrorKind, Write as _};
use std::path::{Component, Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};
use std::{env, io};

use goaal_base::{Json, object, random_uuid};
use goaal_store::{Error, Lock, LockOptions, Result, default_data_directory, make_folder, private_file, write_atomic};
use hyper::Method;
use hyper::header::AUTHORIZATION;
use tokio::sync::oneshot;
use tokio::time::{sleep, timeout};

use crate::app::blocking;
use crate::client;
use crate::serve::DEFAULT_PORT;

/// The first argument of the program when it runs as the background app.
pub const WORKER_FLAG: &str = "__goaal-preview-worker";
const LONGEST_START: Duration = Duration::from_secs(if cfg!(test) { 1 } else { 15 });
const LONGEST_ANSWER: Duration = Duration::from_millis(1500);
/// How long a worker whose start failed may take to end by itself.
const LONGEST_END: Duration = Duration::from_secs(3);
const LOCK: LockOptions = LockOptions {
    update: Duration::from_secs(5),
    stale: Duration::from_secs(10),
    retries: 80,
    first_wait: Duration::from_millis(50),
    longest_wait: Duration::from_millis(250),
};

/// preview.json: the running worker and the token that controls it.
#[derive(Debug, Clone, PartialEq)]
struct State {
    pid: i64,
    port: u16,
    token: String,
    directory: String,
    started_at: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Running {
    pub pid: i64,
    pub port: u16,
    pub directory: String,
    pub started_at: Option<String>,
}

impl Running {
    pub fn url(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Status {
    Running(Running),
    Stopped { directory: String },
}

impl Status {
    /// What `goaal status` prints.
    pub fn to_json(&self) -> Json {
        match self {
            Self::Running(running) => object! {
                "running": true, "pid": running.pid, "url": running.url(), "directory": &running.directory, "startedAt"?: running.started_at.as_ref(),
            },
            Self::Stopped { directory } => object! { "running": false, "directory": directory },
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Started {
    pub running: Running,
    pub already_running: bool,
    /// An older Goaal was running, and this version took its place.
    pub updated: bool,
}

/// The data folder as every version of Goaal writes it: complete, and without `.` and `..`.
pub fn resolve_directory(directory: Option<&Path>) -> io::Result<PathBuf> {
    let absolute = std::path::absolute(directory.map_or_else(default_data_directory, Path::to_owned))?;
    let mut path = PathBuf::new();
    for part in absolute.components() {
        match part {
            Component::ParentDir => drop(path.pop()),
            Component::CurDir => {}
            part => path.push(part),
        }
    }
    Ok(path)
}

pub fn parse_port(value: &str) -> Result<u16> {
    let port = Some(value).filter(|value| value.bytes().all(|byte| byte.is_ascii_digit())).and_then(|value| value.parse().ok());
    port.filter(|port| *port > 0).ok_or_else(|| Error::new("Port must be a number from 1 to 65535."))
}

/// `asked`, or GOAAL_APP_PORT, or 4317.
pub fn port_or_default(asked: Option<u16>) -> Result<u16> {
    match (asked, env::var("GOAAL_APP_PORT")) {
        (Some(port), _) => Ok(port),
        (None, Ok(port)) => parse_port(&port),
        (None, Err(_)) => Ok(DEFAULT_PORT),
    }
}

/// Goaal 1.4.0 and older do not report a version. A newer worker is left alone. As in Semantic
/// Versioning, 2.0.0-beta.2 is older than 2.0.0-beta.10, and both are older than 2.0.0.
fn is_older_version(running: Option<&str>, own: &str) -> bool {
    /// A whole version is above each of its betas, and in a beta a word is above a number.
    #[derive(PartialEq, Eq, PartialOrd, Ord)]
    enum Part<'a> {
        Number(u64),
        Word(&'a str),
    }
    fn parts(version: &str) -> (Vec<u64>, bool, Vec<Part<'_>>) {
        let version = version.split('+').next().unwrap_or_default();
        let (release, beta) = version.split_once('-').map_or((version, None), |(release, beta)| (release, Some(beta)));
        let mut numbers: Vec<u64> = release.split('.').take(3).map(|part| part.parse().unwrap_or(0)).collect();
        numbers.resize(3, 0);
        let beta_parts = beta.unwrap_or_default().split('.').map(|part| part.parse().map_or(Part::Word(part), Part::Number)).collect();
        (numbers, beta.is_none(), beta_parts)
    }
    running.is_none_or(|running| parts(running) < parts(own))
}

fn state_path(directory: &Path) -> PathBuf {
    directory.join("preview.json")
}

fn text(directory: &Path) -> String {
    directory.to_string_lossy().into_owned()
}

/// `None` for a file that is missing, damaged, or copied from another folder.
fn read_state(directory: &Path) -> Result<Option<State>> {
    let saved: Json = match fs::read(state_path(directory)) {
        Ok(bytes) => String::from_utf8_lossy(&bytes).parse().unwrap_or_default(),
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    let state = || {
        Some(State {
            pid: saved["pid"].as_integer().filter(|pid| *pid > 0)?,
            port: saved["port"].as_integer().and_then(|port| u16::try_from(port).ok()).filter(|port| *port > 0)?,
            token: saved["token"].as_str().filter(|token| !token.is_empty())?.to_owned(),
            directory: saved["directory"].as_str().filter(|saved| *saved == text(directory))?.to_owned(),
            started_at: saved["startedAt"].as_str().map(str::to_owned),
        })
    };
    Ok(state())
}

fn forget_state(directory: &Path) -> Result<()> {
    match fs::remove_file(state_path(directory)) {
        Err(error) if error.kind() != ErrorKind::NotFound => Err(error.into()),
        _ => Ok(()),
    }
}

impl State {
    fn public(&self) -> Running {
        Running { pid: self.pid, port: self.port, directory: self.directory.clone(), started_at: self.started_at.clone() }
    }

    /// The answer of the background app, or `None` when it said no.
    async fn control(&self, action: &str, method: Method) -> Result<Option<String>> {
        let ask = async {
            let answer = client::ask(self.port, method, &format!("/api/goaal/{action}"), &[(AUTHORIZATION, &format!("Bearer {}", self.token))]).await?;
            if answer.status().is_success() { client::text(answer).await.map(Some) } else { Ok(None) }
        };
        timeout(LONGEST_ANSWER, ask).await.unwrap_or_else(|_| Err(Error::new("Goaal did not answer in time.")))
    }

    /// The running worker's own answer, or `None` when it is not running. Another program may have its
    /// port now, or its process ID.
    async fn worker(&self) -> Option<Json> {
        let answer: Json = self.control("status", Method::GET).await.ok()??.parse().ok()?;
        (answer["app"] == "goaal" && answer["pid"].as_integer() == Some(self.pid) && answer["directory"] == *self.directory).then_some(answer)
    }

    async fn stop(&self) -> Result<()> {
        if self.control("stop", Method::POST).await?.is_none() {
            return Err(Error::new("Could not stop Goaal."));
        }
        // A sync that is running ends first. With a slow relay, that takes a while.
        for _ in 0..400 {
            if self.worker().await.is_none() {
                return Ok(());
            }
            sleep(Duration::from_millis(100)).await;
        }
        Err(Error::new("Goaal is still stopping. Try goaal status in a moment."))
    }
}

/// Held while the background app is started or stopped, so that two commands don't both start one.
async fn lock(directory: &Path) -> Result<Lock> {
    let directory = directory.to_owned();
    blocking(move || {
        make_folder(&directory)?;
        Lock::take(&state_path(&directory), LOCK)
    })
    .await
}

pub async fn status(directory: Option<&Path>) -> Result<Status> {
    let directory = resolve_directory(directory)?;
    if let Some(state) = read_state(&directory)?
        && state.worker().await.is_some()
    {
        return Ok(Status::Running(state.public()));
    }
    Ok(Status::Stopped { directory: text(&directory) })
}

pub async fn stop(directory: Option<&Path>) -> Result<Status> {
    let directory = resolve_directory(directory)?;
    let _lock = lock(&directory).await?;
    if let Some(state) = read_state(&directory)?
        && state.worker().await.is_some()
    {
        state.stop().await?;
    }
    forget_state(&directory)?;
    Ok(Status::Stopped { directory: text(&directory) })
}

/// Starts the background app, unless it runs already. `port`: only when the user asked for one.
/// `version`: this program's own. Port 0 is for tests: any free port.
pub async fn start(directory: Option<&Path>, port: Option<u16>, version: &str) -> Result<Started> {
    let program = env::current_exe()?;
    start_program(&program, &[WORKER_FLAG.into()], directory, port, version).await
}

async fn start_program(program: &Path, args: &[OsString], directory: Option<&Path>, port: Option<u16>, version: &str) -> Result<Started> {
    let directory = resolve_directory(directory)?;
    let mut wanted = port_or_default(port)?;
    let lock = lock(&directory).await?;
    let mut updated = false;
    if let Some(current) = read_state(&directory)?
        && let Some(running) = current.worker().await
    {
        if port.is_some_and(|port| port != 0 && port != current.port) {
            return Err(Error::new(format!("Goaal is already running at {}. Run goaal stop before changing ports.", current.public().url())));
        }
        if !is_older_version(running["version"].as_str(), version) {
            return Ok(Started { running: current.public(), already_running: true, updated: false });
        }
        // After an update the old worker still runs, and it may not be able to open the goals. Keep its address.
        wanted = current.port;
        current.stop().await?;
        updated = true;
    }
    forget_state(&directory)?;
    lock.check()?;

    let token = random_uuid();
    let mut worker = Worker::spawn(program, args, &directory)?;
    let started = async {
        worker.send(&object! { "directory": text(&directory), "port": u32::from(wanted), "token": &token })?;
        let mut state = worker.ready().await?;
        let port = state["port"].as_integer().and_then(|port| u16::try_from(port).ok()).unwrap_or(wanted);
        state.set("token", token);
        write_atomic(&state_path(&directory), format!("{state}\n"))?;
        worker.send(&object! { "type": "commit" })?;
        Ok(Running {
            pid: state["pid"].as_integer().unwrap_or_default(),
            port,
            directory: text(&directory),
            started_at: state["startedAt"].as_str().map(str::to_owned),
        })
    };
    match started.await {
        Ok(running) => {
            worker.leave();
            Ok(Started { running, already_running: false, updated })
        }
        Err(error) => {
            let _ = tokio::task::spawn_blocking(move || worker.end()).await;
            // Nothing answers there any more.
            let _ = forget_state(&directory);
            Err(error)
        }
    }
}

/// A background app that was just started. It ends when this is dropped, unless it was told to stay.
struct Worker {
    child: Child,
    stdin: Option<ChildStdin>,
    /// Its first line, or `None` when it closed its output without one.
    answer: Option<oneshot::Receiver<Option<String>>>,
}

impl Worker {
    fn spawn(program: &Path, args: &[OsString], directory: &Path) -> Result<Self> {
        let mut options: OpenOptions = private_file();
        let log = options.append(true).create(true).open(directory.join("preview.log"))?;
        let mut command = Command::new(program);
        // The token goes through the pipe: other users of this computer can read the arguments.
        command.args(args).current_dir(directory).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(log);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt as _;
            const DETACHED_PROCESS: u32 = 0x8;
            const CREATE_NEW_PROCESS_GROUP: u32 = 0x200;
            command.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
            keep_own_output();
        }
        let mut child = command.spawn()?;
        let stdin = child.stdin.take();
        let output = child.stdout.take().expect("it was piped");
        let (sender, answer) = oneshot::channel();
        thread::spawn(move || {
            let mut line = String::new();
            let is_read = BufReader::new(output).read_line(&mut line).is_ok_and(|length| length > 0);
            let _ = sender.send(is_read.then_some(line));
        });
        Ok(Self { child, stdin, answer: Some(answer) })
    }

    fn send(&mut self, message: &Json) -> Result<()> {
        let stdin = self.stdin.as_mut().ok_or_else(|| Error::new("Goaal has stopped."))?;
        match stdin.write_all(format!("{message}\n").as_bytes()).and_then(|()| stdin.flush()) {
            // It ended. `ready` says how.
            Err(error) if error.kind() == ErrorKind::BrokenPipe && self.answer.is_some() => Ok(()),
            result => Ok(result?),
        }
    }

    /// What the worker says about itself once it listens.
    async fn ready(&mut self) -> Result<Json> {
        let answer = self.answer.take().ok_or_else(|| Error::new("Goaal has answered already."))?;
        let Ok(answer) = timeout(LONGEST_START, answer).await else {
            return Err(Error::new("Goaal did not start within 15 seconds. Check preview.log in your data folder."));
        };
        let answer: Json = answer.ok().flatten().and_then(|line| line.parse().ok()).unwrap_or_default();
        if answer["type"] == "ready" {
            return Ok(answer["state"].clone());
        }
        if let Some(error) = answer["error"].as_text() {
            return Err(Error::new(error.to_string()));
        }
        // Its output is closed, so it has ended or is about to.
        let end = Instant::now() + LONGEST_END;
        let code = loop {
            match self.child.try_wait()? {
                None if Instant::now() < end => sleep(Duration::from_millis(20)).await,
                status => break status.and_then(|status| status.code()),
            }
        };
        let code = code.map_or_else(|| "null".to_owned(), |code| code.to_string());
        Err(Error::new(format!("Goaal exited during startup ({code}). Check preview.log in your data folder.")))
    }

    /// Lets the worker go on by itself.
    fn leave(self) {
        let mut child = self.child;
        // For a program that goes on for long: an ended child stays in the system's list until someone asks about it.
        thread::spawn(move || child.wait());
    }

    /// Ends a worker whose start failed, and waits until it is gone. It ends by itself when the pipe
    /// closes. This is our own child, never a process ID from an old file.
    fn end(mut self) {
        self.stdin = None;
        let end = Instant::now() + LONGEST_END;
        while matches!(self.child.try_wait(), Ok(None)) && Instant::now() < end {
            thread::sleep(Duration::from_millis(20));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Opens the web app in the browser.
pub async fn open_in_browser(url: &str) -> Result<()> {
    let (program, args): (&str, &[&str]) = match env::consts::OS {
        "macos" => ("open", &[]),
        "windows" => ("rundll32.exe", &["url.dll,FileProtocolHandler"]),
        _ => ("xdg-open", &[]),
    };
    #[cfg(windows)]
    keep_own_output();
    let mut child = Command::new(program).args(args).arg(url).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn()?;
    let end = Instant::now() + Duration::from_secs(10);
    while Instant::now() < end {
        if let Some(status) = child.try_wait()? {
            return if status.success() { Ok(()) } else { Err(Error::new(format!("{program} ended with {status}."))) };
        }
        sleep(Duration::from_millis(20)).await;
    }
    child.kill()?;
    child.wait()?;
    Err(Error::new(format!("{program} did not finish.")))
}

/// Windows gives a new program every handle that can be inherited. The background app would hold on to
/// the pipe that reads the output of `goaal start`, and whoever reads it would wait until the app ends.
#[cfg(windows)]
#[allow(unsafe_code)]
fn keep_own_output() {
    use windows_sys::Win32::Foundation::{HANDLE_FLAG_INHERIT, SetHandleInformation};
    use windows_sys::Win32::System::Console::{GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE};
    for name in [STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE] {
        // SAFETY: these only read and mark a handle of this program. Without one, the call fails and changes nothing.
        unsafe { SetHandleInformation(GetStdHandle(name), HANDLE_FLAG_INHERIT, 0) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_older_running_goaal_is_replaced() {
        assert!(is_older_version(None, "2.0.0"));
        assert!(is_older_version(Some("1.9.10"), "1.10.0"));
        assert!(is_older_version(Some("1.5.0"), "2.0.0-dev"));
        assert!(!is_older_version(Some("2.0.0"), "2.0.0"));
        assert!(!is_older_version(Some("2.0.0-dev"), "2.0.0-dev"));
        assert!(!is_older_version(Some("2.1.0"), "2.0.0"));
        assert!(!is_older_version(Some("2.0.0"), "1.5.0"));
        let in_order = ["2.0.0-beta.2", "2.0.0-beta.10", "2.0.0-dev", "2.0.0", "2.0.1-beta.1"];
        for (index, own) in in_order.iter().enumerate() {
            for (other, running) in in_order.iter().enumerate() {
                assert_eq!(is_older_version(Some(running), own), other < index, "{running} and {own}");
            }
        }
    }

    #[test]
    fn reads_a_port() {
        assert_eq!(parse_port("4317").unwrap(), 4317);
        for value in ["0", "65536", "bad", "4.5", "", "+1", "-1", " 1", "99999999999999999999"] {
            assert_eq!(parse_port(value).unwrap_err().message, "Port must be a number from 1 to 65535.", "{value}");
        }
    }

    #[test]
    fn writes_a_folder_as_node_does() {
        let folder = |path: &str| resolve_directory(Some(Path::new(path))).unwrap();
        // On Windows, a path without a drive is on the current one.
        let root = env::current_dir().unwrap().ancestors().last().unwrap().to_owned();
        assert_eq!(folder("/a/./b/../c/"), root.join("a").join("c"));
        assert_eq!(folder("/../a"), root.join("a"));
        assert_eq!(folder("x/.."), env::current_dir().unwrap());
    }

    #[test]
    fn ignores_a_state_that_is_not_for_this_folder() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path();
        let good = object! { "pid": 1, "port": 4317, "directory": text(path), "startedAt": "now", "token": "t" };
        let read = |state: &str| {
            fs::write(state_path(path), state).unwrap();
            read_state(path).unwrap()
        };
        assert_eq!(read_state(path).unwrap(), None);
        assert_eq!(read(&good.to_string()).unwrap().port, 4317);
        assert_eq!(read("{broken"), None);
        for (name, value) in [("pid", Json::from(0)), ("pid", 1.5.into()), ("port", 65536.into()), ("token", "".into()), ("directory", "/other".into())] {
            let mut bad = good.clone();
            bad.set(name, value);
            assert_eq!(read(&bad.to_string()), None, "{bad}");
        }
    }
    /// A start with a program that is not Goaal. It writes down its process ID first.
    #[cfg(unix)]
    async fn start_script(script: &str) -> (String, bool) {
        let folder = tempfile::tempdir().unwrap();
        let args = ["-c".into(), format!("echo $$ > pid; {script}").into()];
        let error = start_program(Path::new("/bin/sh"), &args, Some(folder.path()), Some(0), "2.0.0").await.unwrap_err();
        assert!(!state_path(folder.path()).exists());
        let pid = fs::read_to_string(folder.path().join("pid")).unwrap();
        let is_left = Command::new("/bin/kill").args(["-0", pid.trim()]).stderr(Stdio::null()).status().unwrap().success();
        (error.message, is_left)
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn leaves_nothing_running_when_a_start_fails() {
        let ended = |code: &str| format!("Goaal exited during startup ({code}). Check preview.log in your data folder.");
        assert_eq!(start_script("exit 3").await, (ended("3"), false));
        assert_eq!(start_script("kill -9 $$").await, (ended("null"), false));
        assert_eq!(start_script("echo nonsense; exec sleep 60").await, (ended("null"), false));
        assert_eq!(start_script(r#"echo '{"type":"error","error":"No."}'; exec sleep 60"#).await, ("No.".into(), false));
        let late = "Goaal did not start within 15 seconds. Check preview.log in your data folder.";
        assert_eq!(start_script("exec sleep 60").await, (late.into(), false));
        // It says that it is ready, and ends before it hears that it may stay.
        let (error, is_left) = start_script(r#"exec 0<&-; echo '{"type":"ready","state":{"pid":1,"port":1}}'; exec sleep 60"#).await;
        assert!(error.contains("pipe") && !is_left, "{error}");
    }
}
