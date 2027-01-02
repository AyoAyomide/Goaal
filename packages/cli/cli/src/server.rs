//! Goaal's server: finds the one on this computer, starts it and asks it. With `goaal use cloud`, asks the one
//! online instead (online.rs). The server (packages/server, in
//! TypeScript) keeps the goals and runs all tools. This program never opens the goals itself.
//!
//! preview.json in the data folder says where the server runs, and has the token that lets this
//! program use it. The server writes that file.
use std::fmt;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;
use std::{env, fs, io};

use goaal_base::{Json, Text, object};
use hyper::Method;
use hyper::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE};
use tokio::time::{sleep, timeout};

use crate::Error;
use crate::connect::find_program;
use crate::http::{self, CLIENT, SESSION, SESSION_ID};
use crate::online::{Online, refusal};
use crate::output::plain;

/// What this program needs from the server: COMMANDS_VERSION in packages/server/src/constants.
pub const COMMANDS: i64 = 2;
const INSTALL: &str = "Goaal needs its server to keep goals on this computer. Install Node.js from https://nodejs.org, then run: npm install -g goaal-server. Start it once with: goaal-server";
const NO_HOME: &str = "Could not determine your home folder (HOME is not set).";
/// Only one that hangs takes this long.
const LONGEST_STATUS: Duration = Duration::from_secs(10);
const LONGEST_BODY: Duration = Duration::from_secs(60);

/// preview.json: the running server and the token that controls it.
#[derive(Clone, PartialEq)]
pub struct Server {
    pid: i64,
    pub port: u16,
    token: String,
    directory: String,
    started_at: Option<String>,
}

impl fmt::Debug for Server {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Server")
            .field("pid", &self.pid)
            .field("port", &self.port)
            .field("token", &"[redacted]")
            .field("directory", &self.directory)
            .field("started_at", &self.started_at)
            .finish()
    }
}

/// Where the server should listen.
#[derive(Clone, Copy)]
pub enum Port {
    /// The user asked for this one.
    This(u16),
    /// The one where people look for the web app. An error when it is in use.
    Usual,
    /// The usual one, or any other when it is in use, such as by the server of another data folder.
    Any,
}

pub struct Started {
    pub server: Server,
    pub already_running: bool,
    /// An older Goaal was running, and this one took its place.
    pub updated: bool,
}

/// The data folder as the server writes it: complete, and without `.` and `..`.
pub fn resolve_directory(directory: Option<&Path>) -> Result<PathBuf, Error> {
    let chosen = match directory.map(Path::to_owned).or_else(|| env::var_os("GOAAL_DATA_DIR").filter(|directory| !directory.is_empty()).map(PathBuf::from)) {
        Some(directory) => directory,
        None => home_folder()?,
    };
    let mut path = PathBuf::new();
    for part in std::path::absolute(chosen)?.components() {
        match part {
            Component::ParentDir => drop(path.pop()),
            Component::CurDir => {}
            part => path.push(part),
        }
    }
    Ok(path)
}

fn home_dir_from(home: Option<PathBuf>) -> Result<PathBuf, Error> {
    home.filter(|dir| !dir.as_os_str().is_empty()).ok_or_else(|| NO_HOME.into())
}

pub fn home_dir() -> Result<PathBuf, Error> {
    #[cfg(unix)]
    if env::var_os("HOME").is_some_and(|home| home.is_empty()) {
        return Err(NO_HOME.into());
    }
    home_dir_from(env::home_dir())
}

pub fn home_folder() -> Result<PathBuf, Error> {
    Ok(home_dir()?.join(".goaal"))
}

/// Creates a directory accessible only to the current user (`0o700` on Unix).
pub fn create_private_dir(dir: &Path) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

/// Where the server says how to start it.
pub fn saved_place() -> Result<PathBuf, Error> {
    Ok(home_folder()?.join("server.json"))
}

/// `None` for a file that is missing, damaged, or copied from another folder.
fn read(directory: &Path) -> Result<Option<Server>, Error> {
    let saved: Json = match fs::read(directory.join("preview.json")) {
        Ok(bytes) => String::from_utf8_lossy(&bytes).parse().unwrap_or_default(),
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    let server = || {
        Some(Server {
            pid: saved["pid"].as_integer().filter(|pid| *pid > 0)?,
            port: saved["port"].as_integer().and_then(|port| u16::try_from(port).ok()).filter(|port| *port > 0)?,
            token: saved["token"].as_str().filter(|token| !token.is_empty())?.to_owned(),
            directory: saved["directory"].as_str().filter(|saved| *saved == directory.to_string_lossy())?.to_owned(),
            started_at: saved["startedAt"].as_str().map(str::to_owned),
        })
    };
    Ok(server())
}

impl Server {
    pub fn url(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    /// Its status code, and what it said.
    async fn ask(&self, action: &str, method: Method, body: String, client: &str) -> Result<(u16, String), Error> {
        let token = format!("Bearer {}", self.token);
        let headers = [
            (AUTHORIZATION, token.as_str()),
            (CONTENT_TYPE, "application/json"),
            (ACCEPT, "application/json, text/event-stream"),
            (CLIENT, client),
            (SESSION, SESSION_ID.as_str()),
        ];
        let answer = http::ask(self.port, method, &format!("/api/goaal/{action}"), &headers, body).await?;
        let status = answer.status().as_u16();
        let max_bytes = if matches!(action, "status" | "stop") { http::SMALL_MAX_BYTES } else { http::DEFAULT_MAX_BYTES };
        let body = timeout(LONGEST_BODY, http::text(answer, max_bytes)).await.map_err(|_| "Goaal's server did not answer in time.")??;
        Ok((status, body))
    }

    /// The server's own answer, or `None` when it is not running. Another program may have its port now,
    /// or its process ID.
    async fn check(&self) -> Option<Json> {
        let (status, answer) = timeout(LONGEST_STATUS, self.ask("status", Method::GET, String::new(), "")).await.ok()?.ok()?;
        let answer: Json = answer.parse().ok().filter(|_| status == 200)?;
        (answer["app"] == "goaal" && answer["pid"].as_integer() == Some(self.pid) && answer["directory"] == *self.directory).then_some(answer)
    }
}

/// The running server, and what it says about itself.
async fn find(directory: &Path) -> Result<Option<(Server, Json)>, Error> {
    let Some(server) = read(directory)? else { return Ok(None) };
    Ok(server.check().await.map(|answer| (server, answer)))
}

fn is_enough(answer: &Json) -> bool {
    answer["commands"].as_integer().is_some_and(|commands| commands >= COMMANDS)
}

/// Which goals the commands work with.
pub struct Place {
    pub directory: PathBuf,
    /// The server online, when it is used instead of the folder.
    pub online: Option<Online>,
}

/// What `goaal status` prints.
pub async fn status(directory: &Path) -> Result<Json, Error> {
    Ok(match find(directory).await? {
        Some((server, _)) => object! {
            "running": true, "pid": server.pid, "url": server.url(), "directory": &server.directory, "startedAt"?: server.started_at.as_ref(),
        },
        None => object! { "running": false, "directory": directory.to_string_lossy().into_owned() },
    })
}

pub async fn running(directory: &Path) -> Result<Option<Server>, Error> {
    Ok(find(directory).await?.map(|(server, _)| server))
}

pub async fn stop(directory: &Path) -> Result<Json, Error> {
    if let Some((server, _)) = find(directory).await? {
        if server.ask("stop", Method::POST, String::new(), "").await?.0 != 200 {
            return Err("Could not stop Goaal.".into());
        }
        // A sync that is running ends first. With a slow relay, that takes a while.
        let mut waits = 0;
        while server.check().await.is_some() {
            if waits == 400 {
                return Err("Goaal is still stopping. Try goaal status in a moment.".into());
            }
            waits += 1;
            sleep(Duration::from_millis(100)).await;
        }
    }
    status(directory).await
}

/// Starts the server, unless it runs already.
pub async fn start(directory: &Path, port: Port) -> Result<Started, Error> {
    if let Some((server, answer)) = find(directory).await?
        && is_enough(&answer)
        && !matches!(port, Port::This(port) if port != server.port)
    {
        return Ok(Started { server, already_running: true, updated: false });
    }
    let (program, script) = place()?;
    let mut command = Command::new(&program);
    command.args(script).args(["--json", "--data-dir"]).arg(directory);
    match port {
        Port::This(port) => drop(command.args(["--port", &port.to_string()])),
        Port::Usual => {}
        Port::Any => drop(command.arg("--any-port")),
    }
    #[cfg(windows)]
    keep_own_output();
    let output = command.stdin(Stdio::null()).output().map_err(|error| -> Error {
        if error.kind() == ErrorKind::NotFound { INSTALL.into() } else { format!("Could not start {}: {error}", program.display()).into() }
    })?;
    if !output.status.success() {
        let said = String::from_utf8_lossy(&output.stderr);
        let said = said.trim();
        return Err(match said.strip_prefix("Error: ") {
            Some(error) => error.into(),
            None => format!("Goaal's server did not start. {said}").trim_end().into(),
        });
    }
    let answer: Json = String::from_utf8_lossy(&output.stdout).parse().unwrap_or_default();
    // What a person should know, such as a goal that an update left too big.
    for note in answer["notes"].items() {
        eprintln!("{}", plain(&note.as_text().map(Text::to_lossy).unwrap_or_default()));
    }
    match find(directory).await? {
        Some((server, checked)) if is_enough(&checked) => {
            Ok(Started { server, already_running: answer["alreadyRunning"].is_truthy(), updated: answer["updated"].is_truthy() })
        }
        Some(_) => Err("Goaal's server is too old for this version of goaal. Update it with: npm install -g goaal-server@latest".into()),
        None => Err("Goaal's server ended right after it started. Check preview.log in your data folder.".into()),
    }
}

/// The program that starts the server, and the script it runs, if any. GOAAL_SERVER names one.
/// AI apps often start `goaal mcp` without the user's PATH, so the server also saves its place, in the
/// home folder only: a data folder can come from someone else.
fn place() -> Result<(PathBuf, Option<PathBuf>), Error> {
    if let Some(chosen) = env::var_os("GOAAL_SERVER").filter(|chosen| !chosen.is_empty()).map(PathBuf::from) {
        let is_script = chosen.extension().is_some_and(|end| ["js", "mjs", "ts"].iter().any(|script| end == *script));
        return Ok(if is_script { ("node".into(), Some(chosen)) } else { (chosen, None) });
    }
    if let Some(program) = find_program("goaal-server") {
        return Ok((program, None));
    }
    let saved: Json = saved_place().ok().and_then(|file| fs::read_to_string(file).ok()).and_then(|text| text.parse().ok()).unwrap_or_default();
    let file = |name: &str| saved[name].as_str().map(PathBuf::from).filter(|file| file.is_absolute() && file.is_file());
    match (file("node"), file("script")) {
        (Some(node), Some(script)) => Ok((node, Some(script))),
        _ => Err(INSTALL.into()),
    }
}

/// Sends a request that may change goals, so it is sent only once. Starts the server when needed.
async fn send(directory: &Path, action: &str, body: String, client: &str) -> Result<(u16, String), Error> {
    let server = start(directory, Port::Any).await?.server;
    server.ask(action, Method::POST, body, client).await.map_err(|error| format!("Goaal's server did not answer: {error}").into())
}

/// Runs a tool or a command of the server. `ids`: what was typed that can be a short ID. The notes say
/// which of those have changed.
pub async fn call(place: &Place, name: &str, input: &Json, ids: Json) -> Result<(Result<Json, Error>, Json), Error> {
    let request = object! { "name": name, "input": input, "ids": ids }.to_string();
    let (status, answer) = match &place.online {
        Some(online) => (200, online.call(request).await?),
        None => send(&place.directory, "call", request, "").await?,
    };
    let mut answer: Json = answer.parse().ok().filter(|_| status == 200).ok_or_else(|| format!("Goaal's server could not answer ({status})."))?;
    let notes = answer.remove("notes").unwrap_or_default();
    let result = match answer["error"].as_text() {
        Some(error) => {
            let refusal = place.online.as_ref().and_then(|online| refusal(answer["code"].as_str()?, online.workspace.as_ref()));
            Err(refusal.unwrap_or_else(|| plain(&error.to_lossy())).into())
        }
        None => Ok(answer.remove("result").unwrap_or_default()),
    };
    Ok((result, notes))
}

/// What a server that runs already knows about the work on a task: `result` or `error`. `None` without an answer.
/// Unlike `call`, this never starts one.
pub async fn work_if_running(directory: &Path, task_id: &str) -> Option<Json> {
    let server = running(directory).await.ok()??;
    let request = object! { "name": "get_task_work", "input": object! { "taskId": task_id } }.to_string();
    let (status, answer) = server.ask("call", Method::POST, request, "").await.ok()?;
    answer.parse().ok().filter(|_| status == 200)
}

/// The answer to an MCP message, as one line of JSON. `client`: the agent that asks, or "".
pub async fn mcp(place: &Place, message: String, client: &str) -> Result<String, Error> {
    if let Some(online) = &place.online {
        return online.mcp(message, client).await;
    }
    let (status, answer) = send(&place.directory, "mcp", message, client).await?;
    if status == 200 {
        return Ok(answer);
    }
    let answer: Json = answer.parse().unwrap_or_default();
    Err(answer["error"]["message"].as_str().map_or_else(|| format!("Goaal's server could not answer ({status})."), plain).into())
}

/// Windows gives a new program every handle that can be inherited. The server would hold on to the pipe
/// that reads the output of `goaal start`, and whoever reads it would wait until the server ends.
#[cfg(windows)]
#[allow(unsafe_code)]
pub fn keep_own_output() {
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
        let good = object! { "pid": 1, "port": 4317, "directory": path.to_string_lossy().into_owned(), "startedAt": "now", "token": "t" };
        let saved = |state: &str| {
            fs::write(path.join("preview.json"), state).unwrap();
            read(path).unwrap()
        };
        assert_eq!(read(path).unwrap(), None);
        assert_eq!(saved(&good.to_string()).unwrap().port, 4317);
        assert_eq!(saved("{broken"), None);
        for (name, value) in [("pid", Json::from(0)), ("pid", 1.5.into()), ("port", 65536.into()), ("token", "".into()), ("directory", "/other".into())] {
            let mut bad = good.clone();
            bad.set(name, value);
            assert_eq!(saved(&bad.to_string()), None, "{bad}");
        }
    }

    #[test]
    fn rejects_missing_or_empty_home_dir() {
        for missing in [None, Some(PathBuf::new())] {
            let err = home_dir_from(missing).unwrap_err().to_string();
            assert_eq!(err, NO_HOME);
        }
        assert_eq!(home_dir_from(Some(PathBuf::from("/Users/test"))).unwrap(), PathBuf::from("/Users/test"));
    }

    #[test]
    fn debug_redacts_server_token() {
        let server = Server { pid: 1, port: 4317, token: "super-secret-token".into(), directory: "/tmp/g".into(), started_at: None };
        let shown = format!("{server:?}");
        assert!(!shown.contains("super-secret-token"), "{shown}");
        assert!(shown.contains("[redacted]"), "{shown}");
    }
}
