//! Goals online: `goaal auth` and `goaal use`. After signing in, the same requests that go to the server on
//! this computer go to Goaal's server online. They have a key that the web app makes, or the tokens of a
//! sign-in that someone approved in the browser (sign_in.rs).
//!
//! online.json in the home folder has the address, the key or the sign-in, and the workspace in use. Not in the
//! data folder: that can come from someone else, who could then choose where the commands go.
//!
//! A refresh token works once, and several of these programs run at the same time. So only the one that has
//! online.lock asks for new tokens or changes the file, and all of them take the tokens from the file. Asking is the work
//! of a small program of its own, so that it always gets to save the answer. See `renew_apart`.
use std::fs::TryLockError;
use std::io::{ErrorKind, IsTerminal as _, Read as _, Write as _, stdin};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::OnceLock;
use std::thread::sleep;
use std::time::{Duration, Instant};
use std::{env, fmt, fs, io};

use goaal_base::{Json, object};
use hyper::body::Bytes;
use hyper::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, HeaderName, USER_AGENT};
use hyper::{Method, Uri};
use tokio::time::timeout;

use crate::app_commands::may_open;
use crate::command_line::Call;
use crate::http::{CLIENT, SESSION, SESSION_ID};
use crate::output::{plain, print, print_json, write};
use crate::server::{COMMANDS, create_private_dir, home_folder};
use crate::sign_in::{self, Problem, Session, is_token, now};
use crate::{App, Error, VERSION, http, runtime};

/// Where goaal.app keeps goals. `--server` names another one.
const SERVER: &str = "https://api.goaal.app";
const LONGEST_ANSWER: Duration = Duration::from_secs(120);
/// Longer than the slowest refresh.
const LONGEST_LOCK: Duration = Duration::from_secs(60);
/// New tokens are asked for this many milliseconds before the access token ends.
const EARLY: i64 = 60_000;

/// Says which place a request is about. Without it, that is Drafts.
const WORKSPACE: HeaderName = HeaderName::from_static("goaal-workspace");

const NOT_CONNECTED: &str = "This computer is not connected anymore. Run: goaal auth login";

/// The hidden command that gets new tokens. See `renew_apart`.
pub const RENEW: &str = "renew-sign-in";

/// An error that can be gone at the next try: no connection, no answer in time, or a server that is busy.
#[derive(Debug)]
struct Later(String);

impl fmt::Display for Later {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        out.write_str(&self.0)
    }
}

impl std::error::Error for Later {}

pub fn may_work_later(error: &Error) -> bool {
    error.is::<Later>()
}

/// What the server lets this program in with.
#[derive(Clone)]
enum Access {
    Key(String),
    Session(Session),
}

/// A workspace that the commands work in.
#[derive(Clone, PartialEq)]
pub struct Workspace {
    pub id: String,
    /// Only for what this program says. It can have changed.
    pub name: String,
}

impl Workspace {
    /// `None` when the ID can't be sent: it goes in a header and in addresses.
    pub fn new(id: &str, name: &str) -> Option<Self> {
        let is_id = id.starts_with(|first: char| first.is_ascii_alphanumeric())
            && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b':' | b'.'));
        is_id.then(|| Self { id: id.to_owned(), name: name.to_owned() })
    }

    fn shown(&self) -> String {
        format!("the workspace \"{}\"", plain(&self.name))
    }
}

/// Such as `the workspace "Team"`, or `Drafts`.
pub fn place_name(workspace: Option<&Workspace>) -> String {
    workspace.map_or_else(|| "Drafts".to_owned(), Workspace::shown)
}

#[derive(Clone)]
pub struct Online {
    server: Uri,
    access: Access,
    /// Where the commands work. `None` is your own Drafts.
    pub workspace: Option<Workspace>,
    /// Set when the server showed that it knows workspaces.
    knows_workspaces: OnceLock<()>,
}

struct Saved {
    online: Online,
    is_used: bool,
}

fn file() -> Result<PathBuf, Error> {
    Ok(home_folder()?.join("online.json"))
}

/// HTTPS only, because the key or a token goes with every request. This computer needs none.
fn address(text: &str) -> Result<Uri, Error> {
    let server: Uri = text.trim().trim_end_matches('/').parse().map_err(|_| "Enter an address such as https://api.goaal.app.")?;
    let is_plain = server.path_and_query().is_none_or(|path| path == "/") && server.authority().is_some_and(|name| !name.as_str().contains('@'));
    if http::is_safe(&server) && is_plain {
        Ok(server)
    } else {
        Err("The address must look like https://api.goaal.app: with https, and nothing after the name.".into())
    }
}

/// Validates a server-advertised `signInUrl` against `server`, preventing TLS downgrade or loopback SSRF
/// when connecting to a remote HTTPS server.
fn checked_sign_in_address(server: &Uri, raw: &str) -> Result<Uri, Error> {
    let service = address(raw)?;
    if http::is_remote_https(server) && !http::is_remote_https(&service) {
        return Err(format!("{} names a sign-in service with an address that is not safe, so goaal does not use it.", shown(server)).into());
    }
    Ok(service)
}

fn shown(server: &Uri) -> String {
    server.to_string().trim_end_matches('/').to_owned()
}

fn read() -> Result<Option<Saved>, Error> {
    let path = file()?;
    let text = match fs::read_to_string(&path) {
        Ok(text) => text,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    let saved: Json = text.parse().unwrap_or_default();
    let text = |value: &Json| value.as_str().filter(|text| is_token(text)).map(str::to_owned);
    let session = |server: &Uri, saved: &Json| {
        Some(Session {
            service: checked_sign_in_address(server, saved["signInUrl"].as_str()?).ok()?,
            user: text(&saved["user"])?,
            access_token: text(&saved["accessToken"])?,
            refresh_token: text(&saved["refreshToken"])?,
            ends_at: saved["endsAt"].as_integer()?,
        })
    };
    let workspace = |saved: &Json| Workspace::new(saved["id"].as_str()?, saved["name"].as_str()?);
    let online = || {
        let server = address(saved["server"].as_str()?).ok()?;
        let access = match saved.get("session") {
            Some(saved) => Access::Session(session(&server, saved)?),
            None => Access::Key(text(&saved["key"])?),
        };
        let workspace = match saved.get("workspace") {
            Some(saved) => Some(workspace(saved)?),
            None => None,
        };
        Some(Online { workspace, ..Online::new(server, access) })
    };
    // Never fall back to the goals on this computer, or to Drafts, without a word.
    let online = online().ok_or_else(|| format!("{} is damaged. Run goaal auth login again, or goaal auth logout.", path.display()))?;
    Ok(Some(Saved { online, is_used: saved["use"] == "cloud" }))
}

/// Only the user can read it. Complete or not there at all. Call it with the lock.
fn save(saved: &Saved) -> Result<(), Error> {
    let (key, session) = match &saved.online.access {
        Access::Key(key) => (Some(key), None),
        Access::Session(session) => (None, Some(session)),
    };
    let session = session.map(|session| {
        object! {
            "signInUrl": shown(&session.service), "user": &session.user,
            "accessToken": &session.access_token, "refreshToken": &session.refresh_token, "endsAt": session.ends_at,
        }
    });
    let place = if saved.is_used { "cloud" } else { "local" };
    let workspace = saved.online.workspace.as_ref().map(|workspace| object! { "id": &workspace.id, "name": &workspace.name });
    let text = object! { "use": place, "server": shown(&saved.online.server), "key"?: key, "session"?: session, "workspace"?: workspace }.to_pretty();
    let dir = home_folder()?;
    let file = dir.join("online.json");
    create_private_dir(&dir)?;
    let suffix = goaal_base::hex(&goaal_base::random_bytes::<8>());
    let new = file.with_extension(format!("{suffix}.new"));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    // On the disk before it gets its name, or a power cut could leave an empty file.
    let write = |mut out: fs::File| out.write_all(text.as_bytes()).and_then(|()| out.sync_all());
    let written = options.open(&new).and_then(write).and_then(|()| fs::rename(&new, &file));
    if written.is_err() {
        let _ = fs::remove_file(&new);
    }
    Ok(written?)
}

/// Only one program at a time asks for new tokens or changes online.json. The lock ends when the file that this
/// returns is closed, also when the program is stopped.
fn lock() -> Result<Option<fs::File>, Error> {
    let dir = home_folder()?;
    create_private_dir(&dir)?;
    let mut options = fs::OpenOptions::new();
    options.create(true).truncate(false).write(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let file = options.open(dir.join("online.lock"))?;
    let end = Instant::now() + LONGEST_LOCK;
    loop {
        match file.try_lock() {
            Ok(()) => return Ok(Some(file)),
            Err(TryLockError::WouldBlock) if Instant::now() < end => sleep(Duration::from_millis(50)),
            Err(TryLockError::WouldBlock) => return Err(Later("Another goaal is still busy with your sign-in. Try again in a moment.".into()).into()),
            // Some network drives have no locks. A key needs none, and the sign-in service forgives two at the same time.
            Err(TryLockError::Error(error)) if error.kind() == ErrorKind::Unsupported => return Ok(None),
            Err(TryLockError::Error(error)) => return Err(error.into()),
        }
    }
}

/// The sign-in with this refresh token, when it is still the one in the file.
fn saved_with(refresh_token: &str) -> Result<Option<(Session, Saved)>, Error> {
    Ok(read()?.and_then(|saved| match &saved.online.access {
        Access::Session(session) if session.refresh_token == refresh_token => Some((session.clone(), saved)),
        _ => None,
    }))
}

/// Uses this refresh token and saves the new tokens, unless another program did that just now.
async fn renew(refresh_token: &str) -> Result<(), Error> {
    let _lock = lock()?;
    let Some((old, _)) = saved_with(refresh_token)? else { return Ok(()) };
    let new = match sign_in::refresh(&old).await {
        Ok(new) => new,
        // The file stays. Without it, the commands would use the goals on this computer without a word.
        Err(Problem::Refused(401, _)) => return Err(NOT_CONNECTED.into()),
        Err(Problem::Later(problem)) => return Err(Later(problem).into()),
        Err(problem) => return Err(problem.to_string().into()),
    };
    // An older goaal doesn't know the lock. When it changed the file, that is what the user wants.
    let Some((_, saved)) = saved_with(refresh_token)? else { return Ok(()) };
    // Not the workspace of this program: the one in the file can be a newer choice.
    save(&Saved { online: Online { access: Access::Session(new), ..saved.online }, is_used: saved.is_used })
}

/// The command `RENEW`: the refresh token comes on stdin, where nobody else can see it.
pub fn run_renew() -> Result<(), Error> {
    let mut refresh_token = String::new();
    stdin().take(10_000).read_to_string(&mut refresh_token)?;
    let answer = match runtime()?.block_on(renew(&refresh_token)) {
        Ok(()) => object! { "renewed": true },
        Err(error) => object! { "error": error.to_string(), "mayWorkLater": may_work_later(&error) },
    };
    // Whoever asked can be gone by now.
    let _ = print(&answer.to_string());
    Ok(())
}

fn start_renewal(refresh_token: &str) -> io::Result<Child> {
    let mut command = Command::new(env::current_exe()?);
    command.arg(RENEW).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    // Ctrl-C in the terminal goes to a whole group of programs, and this one is not in it.
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    #[cfg(windows)]
    {
        // CREATE_NO_WINDOW: a program without a window does not hear it there.
        std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000);
        crate::server::keep_own_output();
    }
    let mut child = command.spawn()?;
    child.stdin.take().map_or(Ok(()), |mut stdin| stdin.write_all(refresh_token.as_bytes()))?;
    Ok(child)
}

/// Gets new tokens in a program of its own. A refresh token works once. If this program ends between using it and saving
/// the next one, by Ctrl-C or a time limit, the computer would be signed out. The other program goes on then. Its
/// requests and the lock have time limits, so it always ends.
async fn renew_apart(refresh_token: &str) -> Result<(), Error> {
    let Ok(mut child) = start_renewal(refresh_token) else { return renew(refresh_token).await };
    while child.try_wait()?.is_none() {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let mut said = String::new();
    child.stdout.take().map_or(Ok(0), |mut out| out.read_to_string(&mut said))?;
    let answer: Json = said.parse().unwrap_or_default();
    match answer["error"].as_str() {
        Some(error) if answer["mayWorkLater"].is_truthy() => Err(Later(error.to_owned()).into()),
        Some(error) => Err(error.into()),
        None if answer["renewed"].is_truthy() => Ok(()),
        // Such as an older goaal that was installed while this one runs. It is safe to try again: see `sign_in::refresh`.
        None => renew(refresh_token).await,
    }
}

fn remove() -> Result<(), Error> {
    fs::remove_file(file()?).or_else(|error| if error.kind() == ErrorKind::NotFound { Ok(()) } else { Err(error) })?;
    Ok(())
}

/// Removes all that `goaal auth` made.
pub fn forget() -> Result<(), Error> {
    if file()?.exists() {
        let _lock = lock()?;
        remove()?;
    }
    let _ = fs::remove_file(home_folder()?.join("online.lock"));
    Ok(())
}

/// Whether this command targets local goals, cloud goals, or the saved default in online.json.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Target {
    Auto,
    Cloud,
    Local,
}

fn resolve_target(cloud: bool, local: bool, has_data_dir: bool, env_mode: Option<&str>) -> Result<Target, Error> {
    if cloud && local {
        return Err("Use either --cloud or --local, not both.".into());
    }
    if cloud && has_data_dir {
        return Err("--cloud cannot be used with --data-dir.".into());
    }
    if local || has_data_dir {
        return Ok(Target::Local);
    }
    if cloud {
        return Ok(Target::Cloud);
    }
    if let Some(mode) = env_mode.map(str::trim).filter(|mode| !mode.is_empty()) {
        if mode.eq_ignore_ascii_case("cloud") {
            return Ok(Target::Cloud);
        }
        if mode.eq_ignore_ascii_case("local") {
            return Ok(Target::Local);
        }
        return Err("GOAAL_MODE must be cloud or local.".into());
    }
    Ok(Target::Auto)
}

/// The server online, when `goaal use cloud` is on.
pub fn used() -> Result<Option<Online>, Error> {
    Ok(read()?.filter(|saved| saved.is_used).map(|saved| saved.online))
}

/// Resolves whether a command runs against the online server or this computer, without changing online.json.
pub fn for_call(cloud: bool, local: bool, has_data_dir: bool) -> Result<Option<Online>, Error> {
    let env_mode = std::env::var("GOAAL_MODE").ok();
    match resolve_target(cloud, local, has_data_dir, env_mode.as_deref())? {
        Target::Local => Ok(None),
        Target::Cloud => match read()? {
            Some(saved) => Ok(Some(saved.online)),
            None => Err("Connect first: goaal auth login".into()),
        },
        Target::Auto => used(),
    }
}

/// For a command about workspaces, while the commands work with the goals on this computer.
pub fn not_online() -> Error {
    let how = if file().is_ok_and(|file| file.exists()) {
        "This computer is connected. To work with your goals online, run: goaal use cloud. Or add --cloud to one command."
    } else {
        "Sign in with: goaal auth login"
    };
    format!("Workspaces need a sign-in, and this command works with the goals on this computer. {how}").into()
}

/// Sends a request once: its status code, and the answer.
async fn send(
    server: &Uri,
    token: Option<&str>,
    method: Method,
    path: &str,
    body: Bytes,
    client: &str,
    workspace: Option<&Workspace>,
) -> Result<(u16, String), Error> {
    let token = token.map(|token| format!("Bearer {token}"));
    let agent = format!("goaal/{VERSION}");
    let mut headers: Vec<(HeaderName, &str)> = vec![
        (CONTENT_TYPE, "application/json"),
        (ACCEPT, "application/json, text/event-stream"),
        (USER_AGENT, &agent),
        (CLIENT, client),
        (SESSION, &SESSION_ID),
    ];
    headers.extend(token.as_deref().map(|token| (AUTHORIZATION, token)));
    headers.extend(workspace.map(|workspace| (WORKSPACE, workspace.id.as_str())));
    let max_bytes = if path == "/api/info" { http::SMALL_MAX_BYTES } else { http::DEFAULT_MAX_BYTES };
    let asked = async {
        let answer = http::ask_online(server, method, path, &headers, body).await?;
        Ok::<_, Error>((answer.status().as_u16(), http::text(answer, max_bytes).await?))
    };
    let server = shown(server);
    let answer = timeout(LONGEST_ANSWER, asked).await.map_err(|_| Later(format!("{server} did not answer in time.")))?;
    answer.map_err(|error| Later(format!("Could not reach {server}: {error}")).into())
}

/// The answer, or what to tell the user when there is none.
fn read_answer(server: &Uri, (status, answer): (u16, String)) -> Result<String, Error> {
    if (200..300).contains(&status) {
        return Ok(answer);
    }
    let said: Json = answer.parse().unwrap_or_default();
    let error = said["error"].as_str().map_or_else(|| format!("{} could not answer ({status}).", shown(server)), plain);
    Err(if status == 429 || status >= 500 { Later(error).into() } else { error.into() })
}

/// What a code of the server means, for the person who typed the command. `None` when its own text says it best.
pub fn refusal(code: &str, workspace: Option<&Workspace>) -> Option<String> {
    let place = place_name(workspace);
    Some(match code {
        "no-read" => format!("You don't have the read permission in {place}. Its owner can give it to you."),
        "no-write" => format!("You don't have the write permission in {place}. Its owner can give it to you."),
        "owner-only" => format!("Only the owner of {place} may do this. The read and write permissions are not enough."),
        "sign-in" => "This needs a sign-in with your account. A key for a guest is not enough. Run: goaal auth login".into(),
        "no-workspace" => format!(
            "You can't use {place} anymore. It was deleted, or you are not in it now. Goaal did not use Drafts instead. To work in Drafts from now on, run: goaal workspace use drafts"
        ),
        _ => return None,
    })
}

/// Refuses a server that this program can't work with.
fn check_info(server: &Uri, info: &Json) -> Result<(), Error> {
    if info["app"] != "goaal" || !info["signIn"].is_truthy() {
        return Err(format!("{} is not a Goaal server for goals online.", shown(server)).into());
    }
    if info["commands"].as_integer().is_none_or(|commands| commands < COMMANDS) {
        return Err(format!("{} is too old for this version of goaal.", shown(server)).into());
    }
    Ok(())
}

/// A command that shows whether the server lets this program in.
fn small_command() -> String {
    object! { "name": "list_goals", "input": object! {} }.to_string()
}

impl Online {
    fn new(server: Uri, access: Access) -> Self {
        Self { server, access, workspace: None, knows_workspaces: OnceLock::new() }
    }

    pub fn server(&self) -> String {
        shown(&self.server)
    }

    pub fn uri(&self) -> &Uri {
        &self.server
    }

    /// For the one request that does not go through `request`: a socket. A token goes with it in another way.
    /// `last`: the token that the server did not accept, if any.
    pub async fn socket_token(&self, last: Option<&str>) -> Result<String, Error> {
        self.token(last).await
    }

    /// The same account in another place.
    pub fn at(&self, workspace: Option<Workspace>) -> Self {
        Self { workspace, ..self.clone() }
    }

    /// Nobody can see here whose key a key is, so another key counts as another person.
    fn is_same_account(&self, other: &Self) -> bool {
        let is_same_person = match (&self.access, &other.access) {
            (Access::Key(mine), Access::Key(other)) => mine == other,
            (Access::Session(mine), Access::Session(other)) => mine.user == other.user,
            _ => false,
        };
        is_same_person && self.server == other.server
    }

    /// Works in this place from now on. True when the commands use the goals online without --cloud.
    /// A `goaal mcp` that runs keeps its own place: `saved_session` takes only the tokens from the file.
    pub fn save_workspace(&self, workspace: Option<Workspace>) -> Result<bool, Error> {
        let _lock = lock()?;
        let saved = read()?.filter(|saved| saved.online.is_same_account(self));
        let Saved { online, is_used } = saved.ok_or("The goaal command is connected in another way now. Try again.")?;
        save(&Saved { online: online.at(workspace), is_used })?;
        Ok(is_used)
    }

    /// The sign-in as it is in the file now. This program can run for days, while others change the file.
    fn saved_session(&self, mine: &Session) -> Result<Session, Error> {
        let Some(saved) = read()? else { return Err(NOT_CONNECTED.into()) };
        match saved.online.access {
            Access::Session(session) if session.user == mine.user && saved.online.server == self.server => Ok(session),
            // Never go on with the goals of someone else without a word.
            _ => Err("The goaal command is connected in another way now. Start this program again to use that.".into()),
        }
    }

    /// What to send with a request. `refused`: the token that the server did not accept.
    async fn token(&self, refused: Option<&str>) -> Result<String, Error> {
        let mine = match &self.access {
            Access::Key(key) => return Ok(key.clone()),
            Access::Session(session) => session,
        };
        let is_good = |session: &Session| Some(session.access_token.as_str()) != refused && now() + EARLY < session.ends_at;
        let session = self.saved_session(mine)?;
        if is_good(&session) {
            return Ok(session.access_token);
        }
        let renewed = renew_apart(&session.refresh_token).await;
        let last = self.saved_session(mine)?;
        match renewed {
            // The old one still works for a moment.
            Err(error) if may_work_later(&error) && refused.is_none() && now() < last.ends_at => Ok(last.access_token),
            Err(error) if !is_good(&last) => Err(error),
            _ => Ok(last.access_token),
        }
    }

    /// The status code, and the answer. `workspace`: what the request is about.
    async fn request(&self, method: Method, path: &str, body: String, client: &str, workspace: Option<&Workspace>) -> Result<(u16, String), Error> {
        let body = Bytes::from(body);
        let token = self.token(None).await?;
        let mut answer = send(&self.server, Some(&token), method.clone(), path, body.clone(), client, workspace).await?;
        // The server did nothing yet, so it is safe to ask again.
        if answer.0 == 401 && matches!(self.access, Access::Session(_)) {
            let token = self.token(Some(&token)).await?;
            answer = send(&self.server, Some(&token), method, path, body, client, workspace).await?;
        }
        if answer.0 == 401 {
            return Err(self.refused().into());
        }
        Ok(answer)
    }

    /// Asks about the goals in the place of this program.
    async fn ask(&self, method: Method, path: &str, body: String, client: &str) -> Result<String, Error> {
        // An older server would not look at the workspace, and change Drafts.
        if self.workspace.is_some() {
            self.check_workspaces().await?;
        }
        let answer = self.request(method, path, body, client, self.workspace.as_ref()).await?;
        self.read(answer, self.workspace.as_ref())
    }

    fn read(&self, answer: (u16, String), workspace: Option<&Workspace>) -> Result<String, Error> {
        if !(200..300).contains(&answer.0) {
            let said: Json = answer.1.parse().unwrap_or_default();
            if let Some(refusal) = said["code"].as_str().and_then(|code| refusal(code, workspace)) {
                return Err(refusal.into());
            }
        }
        read_answer(&self.server, answer)
    }

    /// Refuses a server that has only one place.
    pub async fn check_workspaces(&self) -> Result<(), Error> {
        if self.knows_workspaces.get().is_some() {
            return Ok(());
        }
        let info = send(&self.server, None, Method::GET, "/api/info", Bytes::new(), "", None).await?;
        let info: Json = read_answer(&self.server, info)?.parse().unwrap_or_default();
        if !info["workspaces"].is_truthy() {
            let more =
                if self.workspace.is_some() { " Goaal did not use Drafts instead. To work in Drafts from now on, run: goaal workspace use drafts" } else { "" };
            return Err(format!("{} is too old for workspaces. It needs a newer version of Goaal's server.{more}", self.server()).into());
        }
        let _ = self.knows_workspaces.set(());
        Ok(())
    }

    /// Asks about workspaces themselves. The place in use is not sent, so this also works when that one is gone.
    /// `about`: the workspace that a refusal is about.
    async fn ask_workspaces(&self, method: Method, path: &str, body: Option<&Json>, about: Option<&Workspace>) -> Result<Json, Error> {
        let body = body.map(Json::to_string).unwrap_or_default();
        let answer = self.request(method, path, body, "", None).await?;
        self.read_workspaces(answer, about).await
    }

    async fn read_workspaces(&self, answer: (u16, String), about: Option<&Workspace>) -> Result<Json, Error> {
        let said: Json = answer.1.parse().unwrap_or_default();
        let is_understood = if (200..300).contains(&answer.0) { said.as_object().is_some() } else { said["code"].as_str().is_some() };
        // An older server knows nothing about this address.
        if !is_understood {
            self.check_workspaces().await?;
        }
        self.read(answer, about)?;
        if said.as_object().is_none() {
            return Err(format!("{} gave an answer that this version of goaal can't read.", self.server()).into());
        }
        Ok(said)
    }

    /// `{ workspaces, max }`, with Drafts first.
    pub async fn workspaces(&self) -> Result<Json, Error> {
        let answer = self.ask_workspaces(Method::GET, "/api/workspaces", None, None).await?;
        if answer["workspaces"].as_list().is_none() {
            self.check_workspaces().await?;
            return Err(format!("{} gave an answer that this version of goaal can't read.", self.server()).into());
        }
        let _ = self.knows_workspaces.set(());
        Ok(answer)
    }

    pub async fn create_workspace(&self, name: &str) -> Result<Json, Error> {
        self.ask_workspaces(Method::POST, "/api/workspaces", Some(&object! { "name": name }), None).await
    }

    pub async fn rename_workspace(&self, workspace: &Workspace, name: &str) -> Result<Json, Error> {
        self.ask_workspaces(Method::PUT, &format!("/api/workspaces/{}", workspace.id), Some(&object! { "name": name }), Some(workspace)).await
    }

    /// The server deletes it only when `name` is its name.
    pub async fn delete_workspace(&self, workspace: &Workspace, name: &str) -> Result<Json, Error> {
        self.ask_workspaces(Method::DELETE, &format!("/api/workspaces/{}", workspace.id), Some(&object! { "name": name }), Some(workspace)).await
    }

    /// Moves goals from the place of this program to another one. When there is no answer, it asks once more,
    /// which is safe for this request.
    pub async fn move_goals(&self, input: &Json, to: Option<&Workspace>) -> Result<Json, Error> {
        let ask = || self.request(Method::POST, "/api/goals/move", input.to_string(), "", None);
        let answer = match ask().await {
            Ok(answer) if answer.0 < 500 => answer,
            _ => ask().await?,
        };
        // Moving needs the owner of the first place, and the write permission in the other one.
        let is_about_first = answer.1.parse::<Json>().is_ok_and(|said| said["code"] == "owner-only");
        self.read_workspaces(answer, if is_about_first { self.workspace.as_ref() } else { to }).await
    }

    fn refused(&self) -> String {
        let server = self.server();
        match self.access {
            Access::Key(_) => format!(
                "Your key for {server} doesn't work anymore. Make a new one in the web app, under More > Settings > MCP / CLI. Then run: goaal auth login --key"
            ),
            Access::Session(_) => format!("{server} does not accept the sign-in of this computer. Run: goaal auth login"),
        }
    }

    /// Runs a command: see `call` in server.rs.
    pub async fn call(&self, body: String) -> Result<String, Error> {
        self.ask(Method::POST, "/api/call", body, "").await
    }

    pub async fn mcp(&self, message: String, client: &str) -> Result<String, Error> {
        self.ask(Method::POST, "/mcp", message, client).await
    }

    /// Whether the server lets this program in. Everyone has Drafts, so it asks for those.
    async fn check(&self) -> Result<(), Error> {
        let drafts = self.at(None);
        let info = drafts.ask(Method::GET, "/api/info", String::new(), "").await?;
        check_info(&self.server, &info.parse().unwrap_or_default())?;
        drafts.call(small_command()).await.map(drop)
    }
}

fn read_key(text: &str) -> Result<Access, Error> {
    let key = text.trim();
    if is_token(key) { Ok(Access::Key(key.to_owned())) } else { Err("That is not a key. Copy the whole key, and try again.".into()) }
}

fn ask_for_key() -> Result<Access, Error> {
    let mut key = String::new();
    if stdin().is_terminal() {
        write("Paste your key. You make it in the web app, under More > Settings > MCP / CLI: ")?;
        stdin().read_line(&mut key)?;
    }
    read_key(&key)
}

/// What a script gives on stdin. `None` when that is nothing at all, such as /dev/null. An empty line is
/// something: a script whose key is missing must fail, and not wait for a person.
fn piped() -> Result<Option<String>, Error> {
    let mut text = String::new();
    if !stdin().is_terminal() {
        stdin().take(10_000).read_to_string(&mut text)?;
    }
    Ok(Some(text).filter(|text| !text.is_empty()))
}

/// Where people sign in for this server. `None` when it only takes keys.
async fn sign_in_service(server: &Uri) -> Result<Option<Uri>, Error> {
    let answer = send(server, None, Method::GET, "/api/info", Bytes::new(), "", None).await?;
    let info: Json = read_answer(server, answer)?.parse().unwrap_or_default();
    check_info(server, &info)?;
    if info["signInUrl"].is_null() {
        return Ok(None);
    }
    match info["signInUrl"].as_str().map(|raw| checked_sign_in_address(server, raw)) {
        Some(Ok(service)) => Ok(Some(service)),
        _ => Err(format!("{} names a sign-in service with an address that is not safe, so goaal does not use it.", shown(server)).into()),
    }
}

/// Uses this from now on. Gives back what was used before.
async fn start_using(online: &Online) -> Result<Option<Online>, Error> {
    // First a try: a sign-in that does not work must not take the place of one that does.
    match &online.access {
        Access::Key(_) => online.check().await?,
        // Not with `check`, which takes the tokens from the file.
        Access::Session(session) => {
            let answer = send(&online.server, Some(&session.access_token), Method::POST, "/api/call", small_command().into(), "", None).await?;
            if answer.0 == 401 {
                return Err(online.refused().into());
            }
            read_answer(&online.server, answer)?;
        }
    }
    let _lock = lock()?;
    // A damaged file is replaced too.
    let old = read().unwrap_or_default();
    // Another person can be in other workspaces, so they start in Drafts. For a key, see `go_on_in`.
    let workspace = old.as_ref().filter(|old| old.online.is_same_account(online)).and_then(|old| old.online.workspace.clone());
    save(&Saved { online: online.at(workspace), is_used: true })?;
    Ok(old.map(|old| old.online))
}

/// For tokens that nobody keeps. When the service can't be reached, the sign-in ends by itself some days later.
async fn end(access: Access) {
    if let Access::Session(session) = access {
        let _ = sign_in::revoke(&session).await;
    }
}

async fn use_or_end(online: Online) -> Result<Option<Online>, Error> {
    match start_using(&online).await {
        Ok(Some(old)) => {
            end(old.access.clone()).await;
            Ok(Some(old))
        }
        Ok(None) => Ok(None),
        Err(error) => {
            end(online.access).await;
            Err(error)
        }
    }
}

/// After connecting again: the workspace that was in use before, if this is not known to be someone else and they are in
/// it. Nobody goes to Drafts without a word.
async fn go_on_in(before: &Online) -> Result<(), Error> {
    let (Some(workspace), Some(Saved { online, .. })) = (&before.workspace, read()?) else { return Ok(()) };
    if online.workspace.is_some() {
        return Ok(());
    }
    let is_someone_else = matches!((&before.access, &online.access), (Access::Session(before), Access::Session(now)) if before.user != now.user);
    if !is_someone_else && before.server == online.server {
        // An answer that does not come is no reason to fail: this computer is connected.
        let answer = online.workspaces().await.unwrap_or_default();
        if answer["workspaces"].items().iter().any(|place| place["id"] == *workspace.id) {
            online.save_workspace(Some(workspace.clone()))?;
            return Ok(());
        }
    }
    // Without its name: this can be another person.
    Ok(print("It works in Drafts now, and not in the workspace from before. To see your workspaces: goaal workspace list")?)
}

fn login(call: &Call) -> Result<(), Error> {
    let server = address(call.options.get("server").and_then(Json::as_str).unwrap_or(SERVER))?;
    let wants_key = call.options.get("key").is_some_and(Json::is_truthy);
    let runtime = runtime()?;
    let access = match piped()? {
        Some(text) => read_key(&text)?,
        None if wants_key => ask_for_key()?,
        None => match runtime.block_on(sign_in_service(&server))? {
            Some(service) => Access::Session(runtime.block_on(sign_in::connect(&service, may_open(call)))?),
            None => ask_for_key()?,
        },
    };
    let name = shown(&server);
    let before = runtime.block_on(use_or_end(Online::new(server, access)))?;
    print(&format!("Connected to {name}. The goaal command now works with your goals online, and so do agents that use goaal mcp."))?;
    if let Some(before) = before {
        runtime.block_on(go_on_in(&before))?;
    }
    print_workspace()?;
    Ok(print("Your goals on this computer stay as they are. To go back to them: goaal use local")?)
}

/// Says which workspace is in use. Nothing for Drafts, where everyone starts.
fn print_workspace() -> Result<(), Error> {
    if let Some(workspace) = read()?.and_then(|saved| saved.online.workspace) {
        print(&format!("It works in {}. To change that: goaal workspace use drafts", workspace.shown()))?;
    }
    Ok(())
}

fn logout() -> Result<(), Error> {
    if !file()?.exists() {
        return Ok(print("This computer was not connected.")?);
    }
    let _lock = lock()?;
    // A damaged file goes too.
    let access = read().ok().flatten().map(|saved| saved.online.access);
    let Some(Access::Session(session)) = access else {
        remove()?;
        print("Forgot your key. The goaal command works with the goals on this computer.")?;
        return Ok(print("The key itself still works. To end it, use More > Settings > MCP / CLI in the web app.")?);
    };
    let ended = runtime()?.block_on(sign_in::revoke(&session));
    remove()?;
    print("This computer is not connected anymore. The goaal command works with the goals on this computer.")?;
    if let Err(problem) = ended {
        print(&format!("{problem}\nYour account may still list this computer. You can remove it in the web app."))?;
    }
    Ok(())
}

/// Runs the command if it is one of these. False when it is not.
pub fn run(app: &App, call: &Call) -> Result<bool, Error> {
    match call.path.as_str() {
        "auth login" => login(call)?,
        "auth logout" => logout()?,
        "auth status" => print_json(&match read()? {
            None => object! { "signedIn": false, "using": "local" },
            Some(Saved { online, is_used }) => {
                let problem = runtime()?.block_on(online.check()).err().map(|error| error.to_string());
                object! {
                    "signedIn": problem.is_none(), "using": if is_used { "cloud" } else { "local" }, "server": online.server(),
                    "connectedWith": if matches!(online.access, Access::Key(_)) { "key" } else { "browser" },
                    "workspace": match &online.workspace {
                        Some(workspace) => object! { "id": &workspace.id, "name": &workspace.name },
                        None => object! { "name": "Drafts" },
                    },
                    "problem"?: problem,
                }
            }
        })?,
        "use" => {
            let is_used = match call.args[0].as_str() {
                Some("cloud") => true,
                Some("local") => false,
                _ => return Err("Use cloud or local, for example: goaal use cloud".into()),
            };
            if file()?.exists() {
                let _lock = lock()?;
                if let Some(saved) = read()? {
                    save(&Saved { is_used, ..saved })?;
                }
            } else if is_used {
                return Err("Connect first: goaal auth login".into());
            }
            print(if is_used {
                "The goaal command now works with your goals online."
            } else {
                "The goaal command now works with the goals on this computer."
            })?;
            if is_used {
                print_workspace()?;
            }
            print("Agents that use goaal mcp follow after you restart them.")?;
        }
        "events" if app.place.online.is_some() => return Err("goaal events only works with the goals on this computer. For those: goaal use local".into()),
        _ => return Ok(false),
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sends_the_key_only_to_safe_addresses() {
        for good in ["https://api.goaal.app", "https://api.goaal.app/", "https://goals.example.com:8443", "http://127.0.0.1:4317", "http://localhost:80"] {
            assert_eq!(shown(&address(good).unwrap()), good.trim_end_matches('/'));
        }
        for bad in [
            "",
            "api.goaal.app",
            "http://api.goaal.app",
            "http://127.0.0.1.example.com",
            "https://me@example.com",
            "https://example.com/goaal",
            "https://example.com?x",
            "ftp://localhost",
        ] {
            assert!(address(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn resolves_target_from_flags_env_and_default() {
        assert_eq!(resolve_target(false, false, false, None).unwrap(), Target::Auto);
        assert_eq!(resolve_target(false, false, false, Some("  ")).unwrap(), Target::Auto);
        assert_eq!(resolve_target(true, false, false, None).unwrap(), Target::Cloud);
        assert_eq!(resolve_target(false, true, false, None).unwrap(), Target::Local);
        assert_eq!(resolve_target(true, false, false, Some("local")).unwrap(), Target::Cloud);
        assert_eq!(resolve_target(false, true, false, Some("cloud")).unwrap(), Target::Local);
        assert_eq!(resolve_target(false, false, true, Some("cloud")).unwrap(), Target::Local);
        assert_eq!(resolve_target(false, false, false, Some("CLOUD")).unwrap(), Target::Cloud);
        assert_eq!(resolve_target(false, false, false, Some("local")).unwrap(), Target::Local);
        assert!(resolve_target(true, true, false, None).is_err());
        assert!(resolve_target(true, false, true, None).is_err());
        assert!(resolve_target(false, false, false, Some("remote")).is_err());
    }

    #[test]
    fn parses_cloud_and_local_global_flags() {
        let args = |items: &[&str]| items.iter().map(|item| (*item).to_owned()).collect::<Vec<_>>();
        let cloud = match crate::command_line::read(&args(&["--cloud", "list"]), "2.2.0", None) {
            crate::command_line::Outcome::Run(call) => call,
            _ => panic!("expected Run"),
        };
        assert_eq!(cloud.path, "list");
        assert!(cloud.global.get("cloud").is_some_and(Json::is_truthy));
        assert!(!cloud.global.get("local").is_some_and(Json::is_truthy));

        let local_mcp = match crate::command_line::read(&args(&["--local", "mcp"]), "2.2.0", None) {
            crate::command_line::Outcome::Run(call) => call,
            _ => panic!("expected Run"),
        };
        assert_eq!(local_mcp.path, "mcp");
        assert!(local_mcp.global.get("local").is_some_and(Json::is_truthy));

        let trailing = match crate::command_line::read(&args(&["list", "--cloud"]), "2.2.0", None) {
            crate::command_line::Outcome::Run(call) => call,
            _ => panic!("expected Run"),
        };
        assert_eq!(trailing.path, "list");
        assert!(trailing.global.get("cloud").is_some_and(Json::is_truthy));
    }

    #[test]
    fn remote_server_rejects_loopback_or_http_sign_in_url() {
        let remote = address("https://api.goaal.app").unwrap();
        assert_eq!(shown(&checked_sign_in_address(&remote, "https://auth.goaal.app").unwrap()), "https://auth.goaal.app");
        for bad in [
            "http://127.0.0.1:4317",
            "http://localhost:4317",
            "https://127.0.0.1:8443",
            "https://localhost:8443",
            "https://[::1]:8443",
            "http://auth.goaal.app",
        ] {
            assert!(checked_sign_in_address(&remote, bad).is_err(), "{bad}");
        }
        let local = address("http://127.0.0.1:4317").unwrap();
        assert_eq!(shown(&checked_sign_in_address(&local, "http://127.0.0.1:4317").unwrap()), "http://127.0.0.1:4317");
    }

    #[test]
    fn read_answer_sanitizes_remote_error_control_codes() {
        let server = address("https://api.goaal.app").unwrap();
        let err = read_answer(&server, (400, "{\"error\":\"bad\\u001b[31m\\nmsg\\u202e\"}".into())).unwrap_err().to_string();
        assert_eq!(err, "bad[31mmsg");
    }
}
