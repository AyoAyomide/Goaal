//! Local session claim tracking and `goaal hook stop`: fast (<10ms), zero-network check that reminds
//! a coding agent before it ends a turn while holding an open claimed task in Goaal.
use std::collections::BTreeMap;
use std::env;
use std::fs;
use std::io::{self, Read as _};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use goaal_base::{Json, Object, object};

use crate::Error;
use crate::output::print;
use crate::server;

/// Claims files older than this (without a local MCP heartbeat refresh) belong to an exited process.
const STALE_AFTER: Duration = Duration::from_secs(180);
/// CLI-started claims have no persistent stdio pipe; match the 15-minute server idle window.
const CLI_STALE_AFTER: Duration = Duration::from_secs(900);
const CLAIMS_DIR: &str = "active-claims";
const CLI_FILE: &str = "cli.json";
const MAX_STDIN: u64 = 64 * 1024;

#[derive(Clone, Debug, PartialEq)]
pub struct ActiveClaim {
    pub task_id: String,
    pub short_id: Option<String>,
    pub title: String,
    pub agent_id: String,
    pub claim_id: String,
    pub last_summary: Option<String>,
    pub last_next_step: Option<String>,
}

impl ActiveClaim {
    pub fn display_id(&self) -> &str {
        self.short_id.as_deref().filter(|id| !id.is_empty()).unwrap_or(&self.task_id)
    }

    fn to_json(&self) -> Json {
        let mut entry = Object::new();
        entry.set("taskId", &self.task_id);
        if let Some(short_id) = &self.short_id {
            entry.set("shortId", short_id);
        }
        entry.set("title", &self.title);
        entry.set("agentId", &self.agent_id);
        entry.set("claimId", &self.claim_id);
        Json::Object(entry)
    }

    fn from_json(value: &Json) -> Option<Self> {
        Some(Self {
            task_id: value["taskId"].as_str()?.to_owned(),
            short_id: value["shortId"].as_str().map(str::to_owned),
            title: value["title"].as_str().unwrap_or("Untitled").to_owned(),
            agent_id: value["agentId"].as_str()?.to_owned(),
            claim_id: value["claimId"].as_str()?.to_owned(),
            last_summary: None,
            last_next_step: None,
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HookClient {
    Claude,
    Cursor,
    Codex,
    Gemini,
}

impl HookClient {
    pub fn parse(raw: &str) -> Result<Self, Error> {
        match raw.trim().to_lowercase().as_str() {
            "claude" | "claude-code" => Ok(Self::Claude),
            "cursor" => Ok(Self::Cursor),
            "codex" => Ok(Self::Codex),
            "gemini" | "gemini-cli" => Ok(Self::Gemini),
            other => Err(format!("Unknown hook client \"{other}\". Use claude, cursor, codex, or gemini.").into()),
        }
    }
}

fn claims_dir(data_dir: &Path) -> PathBuf {
    data_dir.join(CLAIMS_DIR)
}

fn pid_file(data_dir: &Path, pid: u32) -> PathBuf {
    claims_dir(data_dir).join(format!("{pid}.json"))
}

/// Writes the current local MCP session's active claims to `<data_dir>/active-claims/<pid>.json`,
/// or deletes the file when no claims remain.
pub fn write_session_claims(data_dir: &Path, pid: u32, cwd: &Path, claims: &BTreeMap<String, ActiveClaim>) {
    let file = pid_file(data_dir, pid);
    if claims.is_empty() {
        let _ = fs::remove_file(&file);
        return;
    }
    let dir = claims_dir(data_dir);
    if fs::create_dir_all(&dir).is_err() {
        return;
    }
    let list: Vec<Json> = claims.values().map(ActiveClaim::to_json).collect();
    let payload = object! {
        "pid": i64::from(pid),
        "cwd": cwd.to_string_lossy().into_owned(),
        "claims": list,
    }
    .to_string();
    let tmp = dir.join(format!("{pid}.tmp"));
    if fs::write(&tmp, payload).is_ok() {
        let _ = fs::rename(&tmp, &file);
    }
}

pub fn clear_session_claims(data_dir: &Path, pid: u32) {
    let _ = fs::remove_file(pid_file(data_dir, pid));
}

/// Extracts an ActiveClaim from a `claim_task` or `goaal_chat_claim_task` result payload.
pub fn claim_from_result(result: &Json) -> Option<ActiveClaim> {
    let task_id = result["task"]["taskId"].as_str().or_else(|| result["task"]["node"]["id"].as_str())?;
    let short_id = result["task"]["shortId"].as_str().map(str::to_owned);
    let title = result["task"]["title"].as_str().or_else(|| result["task"]["node"]["title"].as_str()).unwrap_or("Untitled");
    let agent_id = result["agentId"].as_str()?;
    let claim_id = result["claim"]["id"].as_str().or_else(|| result["thread"]["lease"]["id"].as_str())?;
    Some(ActiveClaim {
        task_id: task_id.to_owned(),
        short_id,
        title: title.to_owned(),
        agent_id: agent_id.to_owned(),
        claim_id: claim_id.to_owned(),
        last_summary: None,
        last_next_step: None,
    })
}

fn read_cli_entries(file: &Path) -> Vec<(String, ActiveClaim)> {
    let Ok(text) = fs::read_to_string(file) else { return Vec::new() };
    let Ok(parsed) = text.parse::<Json>() else { return Vec::new() };
    parsed["entries"]
        .items()
        .iter()
        .filter_map(|item| {
            let cwd = item["cwd"].as_str().unwrap_or_default().to_owned();
            Some((cwd, ActiveClaim::from_json(item)?))
        })
        .collect()
}

fn write_cli_entries(data_dir: &Path, entries: &[(String, ActiveClaim)]) {
    let dir = claims_dir(data_dir);
    let file = dir.join(CLI_FILE);
    if entries.is_empty() {
        let _ = fs::remove_file(&file);
        return;
    }
    if fs::create_dir_all(&dir).is_err() {
        return;
    }
    let list: Vec<Json> = entries
        .iter()
        .map(|(cwd, claim)| {
            let mut obj = match claim.to_json() {
                Json::Object(obj) => obj,
                _ => Object::new(),
            };
            obj.set("cwd", cwd);
            Json::Object(obj)
        })
        .collect();
    let payload = object! { "entries": list }.to_string();
    let tmp = dir.join(format!("cli-{}.tmp", std::process::id()));
    if fs::write(&tmp, payload).is_ok() {
        let _ = fs::rename(&tmp, &file);
    }
}

/// Records a task claimed via the `goaal` CLI so `goaal hook stop` catches CLI-started work too.
pub fn record_cli_claim(data_dir: &Path, cwd: &Path, claim: ActiveClaim) {
    let file = claims_dir(data_dir).join(CLI_FILE);
    let mut entries = read_cli_entries(&file);
    entries.retain(|(_, existing)| existing.task_id != claim.task_id);
    entries.push((cwd.to_string_lossy().into_owned(), claim));
    write_cli_entries(data_dir, &entries);
}

/// Removes a task from `cli.json` once finished, handed off, paused, cancelled, or toggled done.
pub fn clear_cli_claim(data_dir: &Path, task_id: Option<&str>, asked_id: Option<&str>) {
    let file = claims_dir(data_dir).join(CLI_FILE);
    if !file.exists() {
        return;
    }
    let mut entries = read_cli_entries(&file);
    let before = entries.len();
    entries.retain(|(_, claim)| {
        let matches_resolved = task_id.is_some_and(|id| claim.task_id == id);
        let matches_asked = asked_id.is_some_and(|id| claim.task_id == id || claim.short_id.as_deref() == Some(id));
        !(matches_resolved || matches_asked)
    });
    if entries.len() != before {
        write_cli_entries(data_dir, &entries);
    }
}

fn normalize_path(path: &Path) -> String {
    let resolved = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    resolved.to_string_lossy().trim_end_matches(['/', '\\']).to_owned()
}

/// Collects live active claims from `<data_dir>/active-claims/*.json` whose session cwd matches
/// `cwd` (when available). Cleans up stale files left by crashed processes.
pub fn find_open_claims(data_dir: &Path, cwd: Option<&Path>, now: SystemTime) -> Vec<ActiveClaim> {
    let Ok(entries) = fs::read_dir(claims_dir(data_dir)) else { return Vec::new() };
    let wanted_cwd = cwd.map(normalize_path);
    let mut found = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("json") {
            continue;
        }
        let is_cli = path.file_name().and_then(|name| name.to_str()) == Some(CLI_FILE);
        let max_age = if is_cli { CLI_STALE_AFTER } else { STALE_AFTER };
        let is_stale =
            entry.metadata().and_then(|meta| meta.modified()).ok().and_then(|modified| now.duration_since(modified).ok()).is_some_and(|age| age > max_age);
        if is_stale {
            let _ = fs::remove_file(&path);
            continue;
        }
        let Ok(text) = fs::read_to_string(&path) else { continue };
        let Ok(parsed) = text.parse::<Json>() else { continue };
        if is_cli {
            for item in parsed["entries"].items() {
                if let (Some(wanted), Some(entry_cwd)) = (&wanted_cwd, item["cwd"].as_str())
                    && !entry_cwd.is_empty()
                    && normalize_path(Path::new(entry_cwd)) != *wanted
                {
                    continue;
                }
                if let Some(claim) = ActiveClaim::from_json(item) {
                    found.push(claim);
                }
            }
            continue;
        }
        if let (Some(wanted), Some(session_cwd)) = (&wanted_cwd, parsed["cwd"].as_str())
            && !session_cwd.is_empty()
            && normalize_path(Path::new(session_cwd)) != *wanted
        {
            continue;
        }
        for item in parsed["claims"].items() {
            if let Some(claim) = ActiveClaim::from_json(item) {
                found.push(claim);
            }
        }
    }
    found
}

/// Builds a concise, single-sentence reminder for any open claimed tasks.
pub fn stop_reason(claims: &[ActiveClaim]) -> Option<String> {
    let first = claims.first()?;
    let label = format!("{} (\"{}\")", first.display_id(), first.title.trim());
    Some(if claims.len() == 1 {
        format!("Goaal task {label} is still claimed. Call finish_task if done, save_progress if waiting on the user, or hand_off_task if blocked.")
    } else {
        format!(
            "Goaal tasks {} (+{} more) are still claimed. Call finish_task if done, save_progress if waiting on the user, or hand_off_task if blocked.",
            label,
            claims.len() - 1
        )
    })
}

/// Formats the Stop hook response for the target client: `(exit_code, stdout, stderr)`.
pub fn stop_output(client: HookClient, claims: &[ActiveClaim]) -> (u8, Option<String>, Option<String>) {
    let Some(reason) = stop_reason(claims) else {
        return match client {
            HookClient::Cursor => (0, Some("{}".into()), None),
            HookClient::Claude | HookClient::Codex | HookClient::Gemini => (0, None, None),
        };
    };
    match client {
        HookClient::Claude | HookClient::Codex => (0, Some(object! { "decision": "block", "reason": reason }.to_string()), None),
        HookClient::Cursor => (0, Some(object! { "followup_message": reason }.to_string()), None),
        HookClient::Gemini => (2, None, Some(reason)),
    }
}

/// Auto-detects the hook client from stdin JSON when `--client` is omitted.
pub fn detect_client(stdin_json: Option<&Json>) -> HookClient {
    let Some(json) = stdin_json else { return HookClient::Claude };
    if json["workspace_roots"].as_list().is_some() || json["loop_count"].as_integer().is_some() || json["conversation_id"].as_str().is_some() {
        return HookClient::Cursor;
    }
    if json["hook_event_name"].as_str() == Some("AfterAgent") {
        return HookClient::Gemini;
    }
    HookClient::Claude
}

pub type ParsedHook<'a> = (&'a str, Option<&'a str>, Option<HookClient>);

/// Parses optional `--data-dir <dir>` and `--client <client>` around `hook stop`.
/// Returns `None` if `args` is not a hook call.
pub fn parse_args(args: &[String]) -> Option<Result<ParsedHook<'_>, Error>> {
    let mut data_dir: Option<&str> = None;
    let mut client: Option<&str> = None;
    let mut rest: Vec<&str> = Vec::new();
    let mut i = 0;
    while i < args.len() {
        let arg = args[i].as_str();
        if arg == "--data-dir" {
            let Some(val) = args.get(i + 1) else {
                return rest.first().is_some_and(|first| *first == "hook").then(|| Err("Missing value for --data-dir.".into()));
            };
            data_dir = Some(val.as_str());
            i += 2;
            continue;
        }
        if let Some(val) = arg.strip_prefix("--data-dir=") {
            data_dir = Some(val);
            i += 1;
            continue;
        }
        if arg == "--client" {
            let Some(val) = args.get(i + 1) else {
                return rest.first().is_some_and(|first| *first == "hook").then(|| Err("Missing value for --client.".into()));
            };
            client = Some(val.as_str());
            i += 2;
            continue;
        }
        if let Some(val) = arg.strip_prefix("--client=") {
            client = Some(val);
            i += 1;
            continue;
        }
        rest.push(arg);
        i += 1;
    }
    if rest.first().copied() != Some("hook") {
        return None;
    }
    let parsed_client = match client.map(HookClient::parse).transpose() {
        Ok(value) => value,
        Err(err) => return Some(Err(err)),
    };
    match rest.get(1).copied() {
        Some("stop") if rest.len() == 2 => Some(Ok(("stop", data_dir, parsed_client))),
        _ => Some(Err("Usage: goaal hook stop [--client claude|cursor|codex|gemini]".into())),
    }
}

/// Runs `goaal hook stop`. Always fails open (exit 0) when Goaal has no claimed tasks,
/// when loop protection flags are active, or on any read error.
pub fn run_stop(data_dir: Option<&str>, explicit_client: Option<HookClient>) -> Result<u8, Error> {
    let mut input = String::new();
    if !io::IsTerminal::is_terminal(&io::stdin()) {
        let _ = io::stdin().take(MAX_STDIN).read_to_string(&mut input);
    }
    let stdin_json = input.trim().parse::<Json>().ok();
    let client = explicit_client.unwrap_or_else(|| detect_client(stdin_json.as_ref()));
    let is_looping = stdin_json
        .as_ref()
        .is_some_and(|json| json["stop_hook_active"].is_truthy() || (client == HookClient::Cursor && json["loop_count"].as_integer().unwrap_or(0) > 0));
    if is_looping {
        if client == HookClient::Cursor {
            print("{}")?;
        }
        return Ok(0);
    }
    let Ok(directory) = server::resolve_directory(data_dir.map(Path::new)) else {
        if client == HookClient::Cursor {
            print("{}")?;
        }
        return Ok(0);
    };
    let cwd = stdin_json
        .as_ref()
        .and_then(|json| json["cwd"].as_str().filter(|value| !value.is_empty()).or_else(|| json["workspace_roots"].items().first().and_then(Json::as_str)))
        .map(PathBuf::from)
        .or_else(|| env::current_dir().ok());
    let claims = find_open_claims(&directory, cwd.as_deref(), SystemTime::now());
    let (code, stdout_line, stderr_line) = stop_output(client, &claims);
    if let Some(line) = stdout_line {
        print(&line)?;
    }
    if let Some(line) = stderr_line {
        eprintln!("{line}");
    }
    Ok(code)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(id: &str, short: &str, title: &str) -> ActiveClaim {
        ActiveClaim {
            task_id: id.into(),
            short_id: Some(short.into()),
            title: title.into(),
            agent_id: "claude-code:Claude Code:1234".into(),
            claim_id: "lease_1".into(),
            last_summary: None,
            last_next_step: None,
        }
    }

    #[test]
    fn writes_matches_by_cwd_and_clears_claims() {
        let dir = tempfile::tempdir().unwrap();
        let proj_a = dir.path().join("proj-a");
        let proj_b = dir.path().join("proj-b");
        fs::create_dir_all(&proj_a).unwrap();
        fs::create_dir_all(&proj_b).unwrap();

        let mut claims = BTreeMap::new();
        claims.insert("node_1".into(), sample("node_1", "gl_abc1", "Fix login"));
        write_session_claims(dir.path(), 4242, &proj_a, &claims);

        let open = find_open_claims(dir.path(), Some(&proj_a), SystemTime::now());
        assert_eq!(open.len(), 1);
        assert_eq!(find_open_claims(dir.path(), Some(&proj_b), SystemTime::now()).len(), 0);

        // Claude / Codex dialect
        let (code, out, err) = stop_output(HookClient::Claude, &open);
        assert_eq!((code, err), (0, None));
        let parsed: Json = out.unwrap().parse().unwrap();
        assert_eq!(parsed["decision"], "block");
        assert!(parsed["reason"].as_str().unwrap().contains("gl_abc1"));
        assert_eq!(stop_output(HookClient::Codex, &open), stop_output(HookClient::Claude, &open));

        // Cursor dialect
        let (code, out, err) = stop_output(HookClient::Cursor, &open);
        assert_eq!((code, err), (0, None));
        let parsed: Json = out.unwrap().parse().unwrap();
        assert!(parsed["followup_message"].as_str().unwrap().contains("gl_abc1"));
        assert_eq!(stop_output(HookClient::Cursor, &[]), (0, Some("{}".into()), None));

        // Gemini CLI dialect (exit 2 + stderr reason)
        let (code, out, err) = stop_output(HookClient::Gemini, &open);
        assert_eq!((code, out), (2, None));
        assert!(err.unwrap().contains("gl_abc1"));
        assert_eq!(stop_output(HookClient::Gemini, &[]), (0, None, None));

        // Auto-detect from stdin JSON
        assert_eq!(detect_client(Some(&object! { "workspace_roots": vec!["/tmp/p"] })), HookClient::Cursor);
        assert_eq!(detect_client(Some(&object! { "hook_event_name": "AfterAgent" })), HookClient::Gemini);
        assert_eq!(detect_client(Some(&object! { "cwd": "/tmp/p" })), HookClient::Claude);

        clear_session_claims(dir.path(), 4242);
        assert!(find_open_claims(dir.path(), Some(&proj_a), SystemTime::now()).is_empty());
        assert_eq!(stop_output(HookClient::Claude, &[]), (0, None, None));

        // CLI-started claims are tracked and cleared by cwd too.
        record_cli_claim(dir.path(), &proj_a, sample("node_2", "gl_cli2", "Ship CLI"));
        assert_eq!(find_open_claims(dir.path(), Some(&proj_a), SystemTime::now()).len(), 1);
        assert_eq!(find_open_claims(dir.path(), Some(&proj_b), SystemTime::now()).len(), 0);
        clear_cli_claim(dir.path(), None, Some("gl_cli2"));
        assert!(find_open_claims(dir.path(), Some(&proj_a), SystemTime::now()).is_empty());
    }

    #[test]
    fn parses_hook_stop_with_optional_data_dir() {
        let args = |parts: &[&str]| parts.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>();
        assert!(parse_args(&args(&["list"])).is_none());
        assert_eq!(parse_args(&args(&["hook", "stop"])).unwrap().unwrap(), ("stop", None, None));
        assert_eq!(parse_args(&args(&["--data-dir", "/tmp/g", "hook", "stop"])).unwrap().unwrap(), ("stop", Some("/tmp/g"), None));
        assert_eq!(
            parse_args(&args(&["hook", "stop", "--data-dir=/tmp/g", "--client", "cursor"])).unwrap().unwrap(),
            ("stop", Some("/tmp/g"), Some(HookClient::Cursor))
        );
        assert_eq!(parse_args(&args(&["hook", "stop", "--client=gemini"])).unwrap().unwrap(), ("stop", None, Some(HookClient::Gemini)));
        assert!(parse_args(&args(&["hook", "stop", "--client", "unknown"])).unwrap().is_err());
        assert!(parse_args(&args(&["hook", "unknown"])).unwrap().is_err());
    }
}
