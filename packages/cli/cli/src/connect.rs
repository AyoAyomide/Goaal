//! `goaal connect`: adds Goaal's MCP server to the settings of AI agents, pointing at this exact
//! program, so the path can't go stale the way a hand-written one can.
use std::env;
use std::ffi::OsString;
use std::io::{ErrorKind, Write as _};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};
use std::{fs, thread};

use goaal_base::{Json, Object, object};

use crate::Error;
use crate::server::home_dir;

const SERVER: &str = "goaal";

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Agent {
    ClaudeCode,
    ClaudeDesktop,
    Cursor,
    Codex,
    Gemini,
}

pub const AGENTS: [Agent; 5] = [Agent::ClaudeCode, Agent::ClaudeDesktop, Agent::Cursor, Agent::Codex, Agent::Gemini];

impl Agent {
    pub fn name(self) -> &'static str {
        match self {
            Self::ClaudeCode => "claude-code",
            Self::ClaudeDesktop => "claude-desktop",
            Self::Cursor => "cursor",
            Self::Codex => "codex",
            Self::Gemini => "gemini",
        }
    }
}

/// `claude` means both Claude apps, and no name means every agent found on this computer.
pub fn agents_named(name: Option<&str>) -> Result<Vec<Agent>, Error> {
    let Some(name) = name.filter(|name| !name.is_empty()) else { return Ok(AGENTS.to_vec()) };
    match name.to_lowercase().as_str() {
        "claude" => Ok(vec![Agent::ClaudeCode, Agent::ClaudeDesktop]),
        "claude-code" => Ok(vec![Agent::ClaudeCode]),
        "claude-desktop" => Ok(vec![Agent::ClaudeDesktop]),
        "cursor" => Ok(vec![Agent::Cursor]),
        "codex" => Ok(vec![Agent::Codex]),
        "gemini" | "gemini-cli" => Ok(vec![Agent::Gemini]),
        _ => {
            Err(format!("Unknown agent \"{name}\". Use one of: claude, claude-code, claude-desktop, cursor, codex, gemini; or --print for any other agent.")
                .into())
        }
    }
}

/// How an agent starts this Goaal's MCP server.
#[derive(Clone)]
pub struct McpCommand {
    pub command: String,
    pub args: Vec<String>,
}

impl McpCommand {
    pub fn new(data_directory: Option<&str>) -> Result<Self, Error> {
        let mut args = Vec::new();
        if let Some(directory) = data_directory {
            args.extend(["--data-dir".to_owned(), path_text(&absolute(Path::new(directory))?)?]);
        }
        args.push("mcp".into());
        Ok(Self { command: path_text(&this_program()?)?, args })
    }

    fn json(&self) -> Json {
        object! { "command": &self.command, "args": self.args.clone() }
    }

    /// Command string for an agent's Stop hook: `'<goaal>' [--data-dir '<dir>'] hook stop [--client <name>]`.
    fn stop_hook_command(&self, client: Option<&str>) -> Result<String, Error> {
        #[cfg(not(windows))]
        let quote = |value: &str| -> Result<String, Error> { Ok(format!("'{}'", value.replace('\'', "'\\''"))) };
        #[cfg(windows)]
        let quote = quote_windows_stop_arg;

        let mut parts = vec![quote(&self.command)?];
        if self.args.len() >= 3 && self.args[0] == "--data-dir" {
            parts.push("--data-dir".into());
            parts.push(quote(&self.args[1])?);
        }
        parts.push("hook".into());
        parts.push("stop".into());
        if let Some(client) = client {
            parts.push("--client".into());
            parts.push(client.into());
        }
        Ok(parts.join(" "))
    }

    /// What to paste into the settings of any other agent.
    pub fn snippet(&self) -> String {
        object! { "mcpServers": object! { "goaal": self.json() } }.to_pretty()
    }
}

/// The file of this program, without links that an update could change.
pub fn this_program() -> std::io::Result<PathBuf> {
    let program = env::current_exe()?;
    // On Windows the result would start with \\?\, which many programs can't use.
    if cfg!(windows) { Ok(program) } else { fs::canonicalize(program) }
}

fn path_text(path: &Path) -> Result<String, Error> {
    path.to_str().map(str::to_owned).ok_or_else(|| format!("This folder has a name that settings can't hold: {}", path.display()).into())
}

/// `resolve()`: a full path without `.` and `..`.
fn absolute(path: &Path) -> std::io::Result<PathBuf> {
    let mut clean = PathBuf::new();
    for part in std::path::absolute(path)?.components() {
        match part {
            std::path::Component::ParentDir => {
                clean.pop();
            }
            part => clean.push(part),
        }
    }
    Ok(clean)
}

#[derive(PartialEq, Clone, Copy)]
pub enum Status {
    Connected,
    Removed,
    NotFound,
    Skipped,
}

pub struct Outcome {
    pub agent: Agent,
    pub status: Status,
    pub place: Option<String>,
    pub note: &'static str,
}

impl Outcome {
    pub fn line(&self) -> String {
        let label = match self.status {
            Status::Connected => "connected",
            Status::Removed => "removed",
            Status::NotFound => "not installed, skipped",
            Status::Skipped => "nothing to remove",
        };
        let place = self.place.as_ref().map(|place| format!(" ({place})")).unwrap_or_default();
        let note = if self.note.is_empty() { String::new() } else { format!(". {}", self.note) };
        format!("{}: {label}{place}{note}", self.agent.name())
    }
}

enum Change<'a> {
    Add(&'a McpCommand),
    Remove,
    /// Only an entry that starts this program: another Goaal on this computer keeps its own.
    RemoveOnly(&'a McpCommand),
}

pub fn connect(agents: &[Agent], command: &McpCommand) -> Result<Vec<Outcome>, Error> {
    agents.iter().map(|agent| apply(*agent, &Change::Add(command))).collect()
}

pub fn disconnect(agents: &[Agent], only: Option<&McpCommand>) -> Result<Vec<Outcome>, Error> {
    agents.iter().map(|agent| apply(*agent, &only.map_or(Change::Remove, Change::RemoveOnly))).collect()
}

fn variable(name: &str) -> Option<OsString> {
    env::var_os(name).filter(|value| !value.is_empty())
}

#[cfg(any(windows, test))]
fn quote_windows_stop_arg(value: &str) -> Result<String, Error> {
    if value.chars().any(|ch| matches!(ch, '%' | '"' | '&' | '|' | '<' | '>' | '^' | '\r' | '\n' | '\0')) {
        return Err(format!("Path contains characters that cannot be safely quoted for a Windows hook: {value}").into());
    }
    Ok(format!("\"{value}\""))
}

fn settings_file(agent: Agent) -> Result<PathBuf, Error> {
    let home = home_dir()?;
    Ok(match agent {
        Agent::ClaudeCode => home.join(".claude.json"),
        Agent::ClaudeDesktop => {
            let folder = if cfg!(target_os = "macos") {
                home.join("Library").join("Application Support")
            } else if cfg!(windows) {
                variable("APPDATA").map_or_else(|| home.join("AppData").join("Roaming"), PathBuf::from)
            } else {
                variable("XDG_CONFIG_HOME").map_or_else(|| home.join(".config"), PathBuf::from)
            };
            folder.join("Claude").join("claude_desktop_config.json")
        }
        Agent::Cursor => home.join(".cursor").join("mcp.json"),
        Agent::Codex => codex_dir()?.join("config.toml"),
        Agent::Gemini => home.join(".gemini").join("settings.json"),
    })
}

fn codex_dir() -> Result<PathBuf, Error> {
    variable("CODEX_HOME").map_or_else(|| Ok(home_dir()?.join(".codex")), |dir| Ok(PathBuf::from(dir)))
}

fn claude_hooks_file() -> Result<PathBuf, Error> {
    Ok(home_dir()?.join(".claude").join("settings.json"))
}

fn cursor_hooks_file() -> Result<PathBuf, Error> {
    Ok(home_dir()?.join(".cursor").join("hooks.json"))
}

fn codex_hooks_file() -> Result<PathBuf, Error> {
    Ok(codex_dir()?.join("hooks.json"))
}

fn matches_stop_hook_cmd(cmd: &str, only: Option<(&McpCommand, Option<&str>)>) -> bool {
    let is_ours = cmd.to_lowercase().contains("goaal") && (cmd.ends_with(" hook stop") || cmd.contains(" hook stop "));
    match only {
        Some((command, client)) => command.stop_hook_command(client).is_ok_and(|expected| cmd == expected),
        None => is_ours,
    }
}

/// The group without Goaal's hook. `None` when nothing else is in it. The user can have put their own hooks beside it.
fn without_stop_hook(group: &Json, only: Option<(&McpCommand, Option<&str>)>) -> Option<Json> {
    let is_ours = |hook: &Json| hook["command"].as_str().is_some_and(|cmd| matches_stop_hook_cmd(cmd, only));
    let hooks = group["hooks"].items();
    let others: Vec<Json> = hooks.iter().filter(|hook| !is_ours(hook)).cloned().collect();
    if others.len() == hooks.len() {
        return Some(group.clone());
    }
    if others.is_empty() {
        return None;
    }
    let mut kept = group.clone();
    kept.set("hooks", Json::List(others));
    Some(kept)
}

fn is_cursor_stop_hook(entry: &Json, only: Option<&McpCommand>) -> bool {
    entry["command"].as_str().is_some_and(|cmd| matches_stop_hook_cmd(cmd, only.map(|command| (command, Some("cursor")))))
}

/// Adds or removes a grouped Stop/AfterAgent hook entry in a JSON settings/hooks file
/// (`~/.claude/settings.json`, `~/.codex/hooks.json`, `~/.gemini/settings.json`) without touching
/// other user hooks or settings.
fn change_grouped_stop_hook(
    file: &Path,
    event: &str,
    client: Option<&str>,
    matcher: Option<&str>,
    name: Option<&str>,
    change: &Change<'_>,
) -> Result<bool, Error> {
    let make_entry = |command: &McpCommand| -> Result<Json, Error> {
        let mut hook = Object::new();
        if let Some(name) = name {
            hook.set("name", name);
        }
        hook.set("type", "command");
        hook.set("command", command.stop_hook_command(client)?);
        let mut group = Object::new();
        if let Some(matcher) = matcher {
            group.set("matcher", matcher);
        }
        group.set("hooks", Json::List(vec![Json::Object(hook)]));
        Ok(Json::Object(group))
    };
    let Some(text) = read(file)? else {
        let Change::Add(command) = change else { return Ok(false) };
        let mut hooks = Object::new();
        hooks.set(event, Json::List(vec![make_entry(command)?]));
        let config = object! { "hooks": Json::Object(hooks) };
        write(file, &(config.to_pretty() + "\n"))?;
        return Ok(true);
    };
    let mut config = if text.trim().is_empty() {
        Object::new()
    } else {
        match text.parse() {
            Ok(Json::Object(config)) => config,
            // Never overwrite malformed user settings.
            _ => return Ok(false),
        }
    };
    let mut hooks = config.get("hooks").and_then(Json::as_object).cloned().unwrap_or_default();
    let existing = hooks.get(event).map(Json::items).unwrap_or(&[]);
    let only = match change {
        Change::RemoveOnly(command) => Some((*command, client)),
        _ => None,
    };
    let mut kept: Vec<Json> = existing.iter().filter_map(|group| without_stop_hook(group, only)).collect();
    let removed = kept.as_slice() != existing;
    match change {
        Change::Add(command) => {
            kept.push(make_entry(command)?);
            hooks.set(event, Json::List(kept));
            config.set("hooks", Json::Object(hooks));
            write(file, &(Json::Object(config).to_pretty() + "\n"))?;
            Ok(true)
        }
        Change::Remove | Change::RemoveOnly(_) => {
            if !removed {
                return Ok(false);
            }
            if kept.is_empty() {
                hooks.remove(event);
            } else {
                hooks.set(event, Json::List(kept));
            }
            if hooks.is_empty() {
                config.remove("hooks");
            } else {
                config.set("hooks", Json::Object(hooks));
            }
            write(file, &(Json::Object(config).to_pretty() + "\n"))?;
            Ok(true)
        }
    }
}

fn change_claude_stop_hook(file: &Path, change: &Change<'_>) -> Result<bool, Error> {
    change_grouped_stop_hook(file, "Stop", None, None, None, change)
}

fn change_codex_stop_hook(file: &Path, change: &Change<'_>) -> Result<bool, Error> {
    change_grouped_stop_hook(file, "Stop", Some("codex"), Some(""), None, change)
}

fn change_gemini_stop_hook(file: &Path, change: &Change<'_>) -> Result<bool, Error> {
    change_grouped_stop_hook(file, "AfterAgent", Some("gemini"), Some("*"), Some("goaal-stop"), change)
}

/// Adds or removes Goaal's local Stop hook in `~/.cursor/hooks.json` (`version: 1`, `hooks.stop`)
/// without touching any other user hooks.
fn change_cursor_stop_hook(file: &Path, change: &Change<'_>) -> Result<bool, Error> {
    let make_entry = |command: &McpCommand| -> Result<Json, Error> { Ok(object! { "command": command.stop_hook_command(Some("cursor"))?, "loop_limit": 1 }) };
    let Some(text) = read(file)? else {
        let Change::Add(command) = change else { return Ok(false) };
        let config = object! { "version": 1, "hooks": object! { "stop": vec![make_entry(command)?] } };
        write(file, &(config.to_pretty() + "\n"))?;
        return Ok(true);
    };
    let mut config = if text.trim().is_empty() {
        Object::new()
    } else {
        match text.parse() {
            Ok(Json::Object(config)) => config,
            _ => return Ok(false),
        }
    };
    let mut hooks = config.get("hooks").and_then(Json::as_object).cloned().unwrap_or_default();
    let existing = hooks.get("stop").map(Json::items).unwrap_or(&[]);
    let only = match change {
        Change::RemoveOnly(command) => Some(*command),
        _ => None,
    };
    let mut kept: Vec<Json> = existing.iter().filter(|entry| !is_cursor_stop_hook(entry, only)).cloned().collect();
    let removed = kept.len() != existing.len();
    match change {
        Change::Add(command) => {
            if config.get("version").is_none() {
                config.set("version", 1);
            }
            kept.push(make_entry(command)?);
            hooks.set("stop", Json::List(kept));
            config.set("hooks", Json::Object(hooks));
            write(file, &(Json::Object(config).to_pretty() + "\n"))?;
            Ok(true)
        }
        Change::Remove | Change::RemoveOnly(_) => {
            if !removed {
                return Ok(false);
            }
            if kept.is_empty() {
                hooks.remove("stop");
            } else {
                hooks.set("stop", Json::List(kept));
            }
            if hooks.is_empty() {
                config.remove("hooks");
            } else {
                config.set("hooks", Json::Object(hooks));
            }
            write(file, &(Json::Object(config).to_pretty() + "\n"))?;
            Ok(true)
        }
    }
}

fn apply(agent: Agent, change: &Change<'_>) -> Result<Outcome, Error> {
    let file = settings_file(agent)?;
    let outcome = |status, place: Option<String>, note| Ok(Outcome { agent, status, place, note });
    // Claude Code rewrites its settings while it runs, so its own program makes the change when there is one.
    if agent == Agent::ClaudeCode
        && !matches!(change, Change::RemoveOnly(_))
        && let Some(claude) = find_program("claude")
    {
        let place = Some("claude mcp (user scope)".to_owned());
        run_claude(&claude, &["mcp", "remove", SERVER, "--scope", "user"]);
        let Change::Add(command) = change else {
            let _ = change_claude_stop_hook(&claude_hooks_file()?, change);
            return outcome(Status::Removed, place, "");
        };
        let mut args = vec!["mcp", "add", "--scope", "user", SERVER, "--", &command.command];
        args.extend(command.args.iter().map(String::as_str));
        if !run_claude(&claude, &args) {
            return Err("claude mcp add failed. Run goaal connect --print and add Goaal to Claude Code by hand.".into());
        }
        let _ = change_claude_stop_hook(&claude_hooks_file()?, change);
        return outcome(Status::Connected, place, "Restart Claude Code sessions to load it.");
    }
    let sign = if agent == Agent::ClaudeCode { &file } else { file.parent().unwrap_or(&file) };
    if !sign.exists() {
        return outcome(Status::NotFound, None, "");
    }
    let changed = if agent == Agent::Codex { change_codex(&file, change)? } else { change_json(&file, change)? };
    match agent {
        Agent::ClaudeCode => {
            let _ = change_claude_stop_hook(&claude_hooks_file()?, change);
        }
        Agent::Cursor => {
            let _ = change_cursor_stop_hook(&cursor_hooks_file()?, change);
        }
        Agent::Codex => {
            let _ = change_codex_stop_hook(&codex_hooks_file()?, change);
        }
        Agent::Gemini => {
            let _ = change_gemini_stop_hook(&file, change);
        }
        Agent::ClaudeDesktop => {}
    }
    let is_added = matches!(change, Change::Add(_));
    let note = if is_added && agent == Agent::ClaudeDesktop { "Quit and reopen Claude Desktop to load it." } else { "" };
    let status = match (is_added, changed) {
        (true, _) => Status::Connected,
        (false, true) => Status::Removed,
        (false, false) => Status::Skipped,
    };
    outcome(status, Some(file.display().to_string()), note)
}

/// None when there is no such file.
fn read(file: &Path) -> Result<Option<String>, Error> {
    match fs::read(file) {
        Ok(bytes) => Ok(Some(String::from_utf8_lossy(&bytes).into_owned())),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

fn write(file: &Path, text: &str) -> Result<(), Error> {
    if let Some(folder) = file.parent() {
        fs::create_dir_all(folder)?;
    }
    let suffix = goaal_base::hex(&goaal_base::random_bytes::<8>());
    let mut temporary = file.as_os_str().to_owned();
    temporary.push(format!(".goaal-{suffix}.tmp"));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    // These files can hold secrets of other servers: restrict permissions before writing any bytes.
    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt as _, PermissionsExt as _};
        let mode = fs::metadata(file).map_or(0o600, |details| {
            let restricted = details.permissions().mode() & 0o600;
            if restricted == 0 { 0o600 } else { restricted }
        });
        options.mode(mode);
    }
    let write_all = |mut out: fs::File| out.write_all(text.as_bytes()).and_then(|()| out.sync_all());
    let written = options.open(&temporary).and_then(write_all).and_then(|()| fs::rename(&temporary, file));
    if written.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    Ok(written?)
}

fn change_json(file: &Path, change: &Change<'_>) -> Result<bool, Error> {
    let text = read(file)?.unwrap_or_default();
    // Never write over a file that can't be read.
    let mut config = if text.trim().is_empty() {
        Object::new()
    } else {
        match text.parse() {
            Ok(Json::Object(config)) => config,
            _ => {
                return Err(
                    format!("{} is not valid JSON, so Goaal left it alone. Fix it, or add Goaal by hand (goaal connect --print).", file.display()).into()
                );
            }
        }
    };
    let mut servers = config.get("mcpServers").and_then(Json::as_object).cloned().unwrap_or_default();
    match change {
        Change::Add(command) => servers.set(SERVER, command.json()),
        Change::Remove | Change::RemoveOnly(_) => {
            let is_ours = |entry: &Json| match change {
                Change::RemoveOnly(only) => entry["command"] == *only.command,
                _ => true,
            };
            if !servers.get(SERVER).is_some_and(is_ours) {
                return Ok(false);
            }
            servers.remove(SERVER);
        }
    }
    config.set("mcpServers", Json::Object(servers));
    write(file, &(Json::Object(config).to_pretty() + "\n"))?;
    Ok(true)
}

/// `[mcp_servers.goaal]` or a table in it, such as `[mcp_servers."goaal".env]`.
fn is_our_table(line: &str) -> bool {
    let Some((name, rest)) = line.trim_start().strip_prefix('[').and_then(|line| line.split_once(']')) else { return false };
    let rest = rest.trim();
    let mut parts = name.splitn(3, '.').map(str::trim);
    parts.next() == Some("mcp_servers") && matches!(parts.next(), Some("goaal" | "\"goaal\"")) && (rest.is_empty() || rest.starts_with('#'))
}

/// Codex keeps its servers in TOML. Only the lines of ours change: comments and order stay.
fn change_codex(file: &Path, change: &Change<'_>) -> Result<bool, Error> {
    let text = read(file)?.unwrap_or_default();
    let (mut kept, mut ours) = (Vec::new(), Vec::new());
    let mut is_ours = false;
    for line in text.split('\n').map(|line| line.strip_suffix('\r').unwrap_or(line)) {
        if line.trim_start().starts_with('[') {
            is_ours = is_our_table(line);
        }
        if is_ours { &mut ours } else { &mut kept }.push(line);
    }
    let kept = kept.join("\n");
    let kept = kept.trim_end();
    // JSON text is also TOML text.
    let command_line = |command: &McpCommand| format!("command = {}", Json::from(&command.command));
    match change {
        Change::Add(command) => {
            let gap = if kept.is_empty() { "" } else { "\n\n" };
            write(file, &format!("{kept}{gap}[mcp_servers.{SERVER}]\n{}\nargs = {}\n", command_line(command), Json::from(command.args.clone())))?;
        }
        Change::RemoveOnly(command) if !ours.join("\n").contains(&command_line(command)) => return Ok(false),
        _ if ours.is_empty() => return Ok(false),
        _ => write(file, &format!("{kept}\n"))?,
    }
    Ok(true)
}

/// Finds a program the way a shell would.
pub fn find_program(name: &str) -> Option<PathBuf> {
    let endings: Vec<String> = if cfg!(windows) {
        env::var("PATHEXT").unwrap_or_else(|_| ".EXE;.CMD;.BAT".into()).to_lowercase().split(';').map(str::to_owned).collect()
    } else {
        vec![String::new()]
    };
    env::split_paths(&env::var_os("PATH")?)
        .filter(|folder| !folder.as_os_str().is_empty())
        .flat_map(|folder| endings.iter().map(move |ending| folder.join(format!("{name}{ending}"))).collect::<Vec<_>>())
        .find(|file| file.exists())
}

fn run_claude(claude: &Path, args: &[&str]) -> bool {
    // On Windows, Rust itself quotes the arguments of .cmd files safely.
    let Ok(mut child) = Command::new(claude).args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn() else { return false };
    let end = Instant::now() + Duration::from_secs(30);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) if Instant::now() < end => thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn command() -> McpCommand {
        McpCommand { command: "/bin/goaal \"x\"".into(), args: vec!["mcp".into()] }
    }

    fn hook_command() -> McpCommand {
        McpCommand { command: "/bin/goaal x".into(), args: vec!["mcp".into()] }
    }

    #[test]
    fn codex_keeps_everything_else() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("config.toml");
        let others = "# mine\nmodel = \"o\" # why\n\n[mcp_servers.other]\ncommand = \"x\"\n";
        fs::write(
            &file,
            format!(
                "{others}\n[ mcp_servers . \"goaal\" ] # old\ncommand = \"old\"\n[mcp_servers.goaal.env]\nA = \"1\"\n[mcp_servers.goaal2]\ncommand = \"y\"\n"
            ),
        )
        .unwrap();
        assert!(change_codex(&file, &Change::Add(&command())).unwrap());
        let expected =
            format!("{others}\n[mcp_servers.goaal2]\ncommand = \"y\"\n\n[mcp_servers.goaal]\ncommand = \"/bin/goaal \\\"x\\\"\"\nargs = [\"mcp\"]\n");
        assert_eq!(fs::read_to_string(&file).unwrap(), expected);
        let other = McpCommand { command: "/other".into(), args: Vec::new() };
        assert!(!change_codex(&file, &Change::RemoveOnly(&other)).unwrap());
        assert!(change_codex(&file, &Change::RemoveOnly(&command())).unwrap());
        assert_eq!(fs::read_to_string(&file).unwrap(), format!("{others}\n[mcp_servers.goaal2]\ncommand = \"y\"\n"));
        assert!(!change_codex(&file, &Change::Remove).unwrap());
    }

    #[test]
    fn json_settings_keep_their_order_and_broken_ones_are_left_alone() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("mcp.json");
        fs::write(&file, r#"{"z":1,"mcpServers":{"other":{"command":"x"}},"a":[1.50]}"#).unwrap();
        assert!(change_json(&file, &Change::Add(&command())).unwrap());
        let saved: Json = fs::read_to_string(&file).unwrap().parse().unwrap();
        assert_eq!(saved.to_string(), r#"{"z":1,"mcpServers":{"other":{"command":"x"},"goaal":{"command":"/bin/goaal \"x\"","args":["mcp"]}},"a":[1.5]}"#);
        assert!(change_json(&file, &Change::Remove).unwrap());
        assert!(!change_json(&file, &Change::Remove).unwrap());
        fs::write(&file, "{ not json").unwrap();
        assert!(change_json(&file, &Change::Add(&command())).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), "{ not json");
    }

    #[test]
    fn claude_stop_hook_preserves_other_hooks_and_cleans_up() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("settings.json");
        fs::write(&file, r#"{"theme":"dark","hooks":{"Stop":[{"hooks":[{"type":"command","command":"echo custom"}]}]}}"#).unwrap();
        assert!(change_claude_stop_hook(&file, &Change::Add(&hook_command())).unwrap());
        // Adding again replaces our hook without duplicating it.
        assert!(change_claude_stop_hook(&file, &Change::Add(&hook_command())).unwrap());
        let saved: Json = fs::read_to_string(&file).unwrap().parse().unwrap();
        assert_eq!(saved["theme"], "dark");
        assert_eq!(saved["hooks"]["Stop"].items().len(), 2);
        // RemoveOnly skips another binary's hook and removes ours cleanly.
        let other = McpCommand { command: "/other/goaal".into(), args: vec!["mcp".into()] };
        assert!(!change_claude_stop_hook(&file, &Change::RemoveOnly(&other)).unwrap());
        assert!(change_claude_stop_hook(&file, &Change::RemoveOnly(&hook_command())).unwrap());
        let after: Json = fs::read_to_string(&file).unwrap().parse().unwrap();
        assert_eq!(after["hooks"]["Stop"].items().len(), 1);
        assert_eq!(after["hooks"]["Stop"].items()[0]["hooks"].items()[0]["command"], "echo custom");
    }

    #[test]
    fn a_hook_beside_ours_in_the_same_group_stays() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("settings.json");
        let ours = hook_command().stop_hook_command(None).unwrap();
        let group =
            object! { "matcher": "", "hooks": vec![object! { "type": "command", "command": &ours }, object! { "type": "command", "command": "echo mine" }] };
        let settings = object! { "hooks": object! { "Stop": vec![group] } }.to_string();
        let commands = || {
            let saved: Json = fs::read_to_string(&file).unwrap().parse().unwrap();
            let groups = saved["hooks"]["Stop"].items().iter();
            groups.map(|group| group["hooks"].items().iter().map(|hook| hook["command"].as_str().unwrap().to_owned()).collect()).collect::<Vec<Vec<String>>>()
        };
        // Connecting again.
        fs::write(&file, &settings).unwrap();
        assert!(change_claude_stop_hook(&file, &Change::Add(&hook_command())).unwrap());
        assert_eq!(commands(), [vec!["echo mine".to_owned()], vec![ours.clone()]]);
        // Both ways to disconnect.
        for change in [Change::Remove, Change::RemoveOnly(&hook_command())] {
            fs::write(&file, &settings).unwrap();
            assert!(change_claude_stop_hook(&file, &change).unwrap());
            assert_eq!(commands(), [["echo mine"]]);
            assert!(!change_claude_stop_hook(&file, &change).unwrap());
        }
    }

    #[test]
    fn cursor_codex_and_gemini_stop_hooks_merge_and_clean_up() {
        let folder = tempfile::tempdir().unwrap();
        let other = McpCommand { command: "/other/goaal".into(), args: vec!["mcp".into()] };

        // Cursor: ~/.cursor/hooks.json
        let cursor = folder.path().join("cursor-hooks.json");
        fs::write(&cursor, r#"{"version":1,"hooks":{"stop":[{"command":"echo mine"}]}}"#).unwrap();
        assert!(change_cursor_stop_hook(&cursor, &Change::Add(&hook_command())).unwrap());
        assert!(change_cursor_stop_hook(&cursor, &Change::Add(&hook_command())).unwrap());
        let saved: Json = fs::read_to_string(&cursor).unwrap().parse().unwrap();
        assert_eq!(saved["version"].as_integer(), Some(1));
        assert_eq!(saved["hooks"]["stop"].items().len(), 2);
        assert_eq!(saved["hooks"]["stop"].items()[1]["loop_limit"].as_integer(), Some(1));
        assert!(saved["hooks"]["stop"].items()[1]["command"].as_str().unwrap().ends_with("hook stop --client cursor"));
        assert!(!change_cursor_stop_hook(&cursor, &Change::RemoveOnly(&other)).unwrap());
        assert!(change_cursor_stop_hook(&cursor, &Change::RemoveOnly(&hook_command())).unwrap());
        let after: Json = fs::read_to_string(&cursor).unwrap().parse().unwrap();
        assert_eq!(after["hooks"]["stop"].items().len(), 1);

        // Codex: ~/.codex/hooks.json
        let codex = folder.path().join("codex-hooks.json");
        assert!(change_codex_stop_hook(&codex, &Change::Add(&hook_command())).unwrap());
        let saved: Json = fs::read_to_string(&codex).unwrap().parse().unwrap();
        assert_eq!(saved["hooks"]["Stop"].items()[0]["matcher"], "");
        assert!(saved["hooks"]["Stop"].items()[0]["hooks"].items()[0]["command"].as_str().unwrap().ends_with("hook stop --client codex"));
        assert!(change_codex_stop_hook(&codex, &Change::Remove).unwrap());
        let after: Json = fs::read_to_string(&codex).unwrap().parse().unwrap();
        assert!(after.get("hooks").is_none());

        // Gemini: ~/.gemini/settings.json (shares file with mcpServers)
        let gemini = folder.path().join("gemini-settings.json");
        fs::write(&gemini, r#"{"mcpServers":{"goaal":{"command":"/bin/goaal","args":["mcp"]}}}"#).unwrap();
        assert!(change_gemini_stop_hook(&gemini, &Change::Add(&hook_command())).unwrap());
        let saved: Json = fs::read_to_string(&gemini).unwrap().parse().unwrap();
        assert_eq!(saved["mcpServers"]["goaal"]["command"], "/bin/goaal");
        assert_eq!(saved["hooks"]["AfterAgent"].items()[0]["matcher"], "*");
        assert!(saved["hooks"]["AfterAgent"].items()[0]["hooks"].items()[0]["command"].as_str().unwrap().ends_with("hook stop --client gemini"));
        assert!(change_gemini_stop_hook(&gemini, &Change::RemoveOnly(&hook_command())).unwrap());
        let after: Json = fs::read_to_string(&gemini).unwrap().parse().unwrap();
        assert!(after.get("hooks").is_none());
        assert_eq!(after["mcpServers"]["goaal"]["command"], "/bin/goaal");
    }

    #[cfg(not(windows))]
    #[test]
    fn stop_hook_command_single_quotes_shell_metacharacters() {
        let cmd = McpCommand {
            command: "/tmp/$(id)/`id`/$HOME/it's/goaal".into(),
            args: vec!["--data-dir".into(), "/var/data/$(whoami)/'q'/`uname`/$USER".into(), "mcp".into()],
        };
        let rendered = cmd.stop_hook_command(Some("cursor")).unwrap();
        assert_eq!(rendered, "'/tmp/$(id)/`id`/$HOME/it'\\''s/goaal' --data-dir '/var/data/$(whoami)/'\\''q'\\''/`uname`/$USER' hook stop --client cursor");
    }

    #[test]
    fn windows_stop_hook_quoting_rejects_cmd_metacharacters() {
        assert_eq!(quote_windows_stop_arg(r"C:\Program Files\Goaal\goaal.exe").unwrap(), "\"C:\\Program Files\\Goaal\\goaal.exe\"");
        for bad in ["%TEMP%\\goaal.exe", "a\"b", "a&b", "a|b", "a<b", "a>b", "a^b", "a\rb", "a\nb"] {
            assert!(quote_windows_stop_arg(bad).is_err(), "{bad}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn write_creates_settings_with_restrictive_permissions() {
        use std::os::unix::fs::PermissionsExt as _;

        let folder = tempfile::tempdir().unwrap();
        let new_file = folder.path().join("new.json");
        write(&new_file, "{}\n").unwrap();
        assert_eq!(fs::metadata(&new_file).unwrap().permissions().mode() & 0o777, 0o600);

        let existing = folder.path().join("existing.json");
        fs::write(&existing, "{}\n").unwrap();
        fs::set_permissions(&existing, fs::Permissions::from_mode(0o644)).unwrap();
        write(&existing, "{\"a\":1}\n").unwrap();
        assert_eq!(fs::metadata(&existing).unwrap().permissions().mode() & 0o777, 0o600);
    }
}
