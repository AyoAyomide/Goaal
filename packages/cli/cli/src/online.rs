//! Goals online: `goaal auth` and `goaal use`. After signing in, the same requests that go to the server on
//! this computer go to Goaal's server online, with a key that the web app makes.
//!
//! online.json in the home folder has the address and the key. Not in the data folder: that can come from
//! someone else, who could then choose where the commands go.
use std::io::{ErrorKind, IsTerminal as _, Read as _, Write as _, stdin};
use std::path::PathBuf;
use std::time::Duration;
use std::{fs, io};

use goaal_base::{Json, object};
use hyper::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, USER_AGENT};
use hyper::{Method, Uri};
use tokio::time::timeout;

use crate::command_line::Call;
use crate::http::CLIENT;
use crate::output::{print, print_json, write};
use crate::server::{COMMANDS, home_folder};
use crate::{App, Error, VERSION, http, runtime};

/// Where goaal.app keeps goals. `--server` names another one.
const SERVER: &str = "https://api.goaal.app";
const LONGEST_ANSWER: Duration = Duration::from_secs(120);

#[derive(Clone)]
pub struct Online {
    server: Uri,
    key: String,
}

struct Saved {
    online: Online,
    is_used: bool,
}

fn file() -> PathBuf {
    home_folder().join("online.json")
}

/// HTTPS only, because the key goes with every request. This computer needs none.
fn address(text: &str) -> Result<Uri, Error> {
    let server: Uri = text.trim().trim_end_matches('/').parse().map_err(|_| "Enter an address such as https://api.goaal.app.")?;
    let is_here = matches!(server.host(), Some("localhost" | "127.0.0.1" | "[::1]"));
    let is_safe = server.scheme_str() == Some("https") || (is_here && server.scheme_str() == Some("http"));
    let is_plain = server.path_and_query().is_none_or(|path| path == "/") && server.authority().is_some_and(|name| !name.as_str().contains('@'));
    if is_safe && is_plain { Ok(server) } else { Err("The address must look like https://api.goaal.app: with https, and nothing after the name.".into()) }
}

fn shown(server: &Uri) -> String {
    server.to_string().trim_end_matches('/').to_owned()
}

fn read() -> Result<Option<Saved>, Error> {
    let text = match fs::read_to_string(file()) {
        Ok(text) => text,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    let saved: Json = text.parse().unwrap_or_default();
    let online = || Some(Online { server: address(saved["server"].as_str()?).ok()?, key: saved["key"].as_str().filter(|key| !key.is_empty())?.to_owned() });
    // Never fall back to the goals on this computer without a word.
    let online = online().ok_or_else(|| format!("{} is damaged. Run goaal auth login again, or goaal auth logout.", file().display()))?;
    Ok(Some(Saved { online, is_used: saved["use"] == "cloud" }))
}

/// Only the user can read it. Complete or not there at all.
fn save(saved: &Saved) -> Result<(), Error> {
    let text = object! { "use": if saved.is_used { "cloud" } else { "local" }, "server": shown(&saved.online.server), "key": &saved.online.key }.to_pretty();
    let file = file();
    fs::create_dir_all(home_folder())?;
    let new = file.with_extension(format!("{}.new", std::process::id()));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let written = options.open(&new).and_then(|mut out| out.write_all(text.as_bytes())).and_then(|()| fs::rename(&new, &file));
    if written.is_err() {
        let _ = fs::remove_file(&new);
    }
    Ok(written?)
}

/// Whether there was one.
pub fn forget() -> io::Result<bool> {
    match fs::remove_file(file()) {
        Ok(()) => Ok(true),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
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

impl Online {
    pub fn server(&self) -> String {
        shown(&self.server)
    }

    pub fn uri(&self) -> &Uri {
        &self.server
    }

    pub fn key(&self) -> &str {
        &self.key
    }

    async fn ask(&self, method: Method, path: &str, body: String, client: &str) -> Result<String, Error> {
        let key = format!("Bearer {}", self.key);
        let agent = format!("goaal/{VERSION}");
        let headers = [
            (AUTHORIZATION, key.as_str()),
            (CONTENT_TYPE, "application/json"),
            (ACCEPT, "application/json, text/event-stream"),
            (USER_AGENT, agent.as_str()),
            (CLIENT, client),
        ];
        let asked = async {
            let answer = http::ask_online(&self.server, method, path, &headers, body).await?;
            Ok::<_, Error>((answer.status().as_u16(), http::text(answer).await?))
        };
        let server = self.server();
        let (status, answer) = timeout(LONGEST_ANSWER, asked)
            .await
            .map_err(|_| format!("{server} did not answer in time."))?
            .map_err(|error| format!("Could not reach {server}: {error}"))?;
        if (200..300).contains(&status) {
            return Ok(answer);
        }
        let said: Json = answer.parse().unwrap_or_default();
        Err(match (status, said["error"].as_str()) {
            (401, _) => format!(
                "Your key for {server} doesn't work anymore. Make a new one in the web app, under More > Settings > MCP / CLI. Then run: goaal auth login"
            ),
            (_, Some(error)) => error.to_owned(),
            _ => format!("{server} could not answer ({status})."),
        }
        .into())
    }

    /// Runs a command: see `call` in server.rs.
    pub async fn call(&self, body: String) -> Result<String, Error> {
        self.ask(Method::POST, "/api/call", body, "").await
    }

    pub async fn mcp(&self, message: String, client: &str) -> Result<String, Error> {
        self.ask(Method::POST, "/mcp", message, client).await
    }

    async fn check(&self) -> Result<(), Error> {
        let info: Json = self.ask(Method::GET, "/api/info", String::new(), "").await?.parse().unwrap_or_default();
        if info["app"] != "goaal" || !info["signIn"].is_truthy() {
            return Err(format!("{} is not a Goaal server for goals online.", self.server()).into());
        }
        if info["commands"].as_integer().is_none_or(|commands| commands < COMMANDS) {
            return Err(format!("{} is too old for this version of goaal.", self.server()).into());
        }
        self.call(object! { "name": "list_goals", "input": object! {} }.to_string()).await.map(drop)
    }
}

fn read_key() -> Result<String, Error> {
    let mut key = String::new();
    if stdin().is_terminal() {
        write("Paste your key. You make it in the web app, under More > Settings > MCP / CLI: ")?;
        stdin().read_line(&mut key)?;
    } else {
        stdin().take(10_000).read_to_string(&mut key)?;
    }
    let key = key.trim();
    if key.is_empty() || !key.bytes().all(|byte| byte.is_ascii_graphic()) {
        return Err("That is not a key. Copy the whole key, and try again.".into());
    }
    Ok(key.to_owned())
}

/// Runs the command if it is one of these. False when it is not.
pub fn run(app: &App, call: &Call) -> Result<bool, Error> {
    match call.path.as_str() {
        "auth login" => {
            let server = address(call.options.get("server").and_then(Json::as_str).unwrap_or(SERVER))?;
            let online = Online { server, key: read_key()? };
            runtime()?.block_on(online.check())?;
            let server = online.server();
            save(&Saved { online, is_used: true })?;
            print(&format!("Connected to {server}. The goaal command now works with your goals online, and so do agents that use goaal mcp."))?;
            print("Your goals on this computer stay as they are. To go back to them: goaal use local")?;
        }
        "auth logout" => {
            let done = forget()?;
            print(if done { "Forgot your key. The goaal command works with the goals on this computer." } else { "There was no key." })?;
            if done {
                print("The key itself still works. To end it, use More > Settings > MCP / CLI in the web app.")?;
            }
        }
        "auth status" => print_json(&match read()? {
            None => object! { "signedIn": false, "using": "local" },
            Some(Saved { online, is_used }) => {
                let problem = runtime()?.block_on(online.check()).err().map(|error| error.to_string());
                object! { "signedIn": problem.is_none(), "using": if is_used { "cloud" } else { "local" }, "server": online.server(), "problem"?: problem }
            }
        })?,
        "use" => {
            let is_used = match call.args[0].as_str() {
                Some("cloud") => true,
                Some("local") => false,
                _ => return Err("Use cloud or local, for example: goaal use cloud".into()),
            };
            match read()? {
                Some(saved) => save(&Saved { is_used, ..saved })?,
                None if is_used => return Err("Connect first: goaal auth login".into()),
                None => {}
            }
            print(if is_used {
                "The goaal command now works with your goals online."
            } else {
                "The goaal command now works with the goals on this computer."
            })?;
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
}
