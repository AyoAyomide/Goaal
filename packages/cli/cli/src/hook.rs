//! Local session claim tracking and `goaal hook stop`: a fast check that reminds a coding agent before it
//! ends a turn while holding an open claimed task in Goaal. It reads small files. Only when they name a claim
//! of this agent, it also asks the server on this computer whether that is still true.
use std::collections::BTreeMap;
use std::env;
use std::fs;
use std::io::{self, Read as _, Write as _};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use goaal_base::{Json, Object, object};
use tokio::time::timeout;

use crate::output::{plain, print};
use crate::sign_in::now;
use crate::{Error, runtime, server};

/// Claims files older than this (without a local MCP heartbeat refresh) belong to an exited process.
const STALE_AFTER: Duration = Duration::from_secs(180);
/// CLI-started claims have no persistent stdio pipe; match the 15-minute server idle window.
const CLI_STALE_AFTER: Duration = Duration::from_secs(900);
/// Ignore `cli.json` timestamps further than this in the future (protects against clock tampering / bogus entries).
const MAX_FUTURE_SKEW: Duration = Duration::from_secs(300);
const MAX_TITLE_CHARS: usize = 160;
const CLAIMS_DIR: &str = "active-claims";
const CLI_FILE: &str = "cli.json";
const MAX_STDIN: u64 = 64 * 1024;
/// The agent waits for the hook. Without an answer by then, what the files say counts.
const LONGEST_CHECK: Duration = Duration::from_secs(1);
/// Claude Code gives this to all that it starts. Its hooks get the same ID as `session_id`.
const CLAUDE_SESSION: &str = "CLAUDE_CODE_SESSION_ID";

#[derive(Clone, Debug, PartialEq)]
pub struct ActiveClaim {
    pub task_id: String,
    pub short_id: Option<String>,
    pub title: String,
    pub agent_id: String,
    pub claim_id: String,
    /// The session of Claude Code that made the claim. Not known for other agents, and in files of older versions.
    pub session: Option<String>,
    /// When it was claimed or last renewed, in milliseconds since 1970. Files of older versions don't have it.
    pub claimed_at: Option<i64>,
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
        if let Some(session) = &self.session {
            entry.set("session", session);
        }
        if let Some(claimed_at) = self.claimed_at {
            entry.set("claimedAt", claimed_at);
        }
        Json::Object(entry)
    }

    fn from_json(value: &Json) -> Option<Self> {
        Some(Self {
            task_id: value["taskId"].as_str()?.to_owned(),
            short_id: value["shortId"].as_str().map(str::to_owned),
            title: value["title"].as_str().unwrap_or("Untitled").to_owned(),
            agent_id: value["agentId"].as_str()?.to_owned(),
            claim_id: value["claimId"].as_str()?.to_owned(),
            session: value["session"].as_str().map(str::to_owned),
            claimed_at: value["claimedAt"].as_integer(),
            last_summary: None,
            last_next_step: None,
        })
    }

    /// False when this is surely the claim of another agent than the one that asks: of another app, or of another session.
    fn may_be_of(&self, client: HookClient, session: Option<&str>) -> bool {
        let app = self.agent_id.split(':').next().unwrap_or_default();
        if HookClient::parse(app).is_ok_and(|other| other != client) {
            return false;
        }
        match (&self.session, session) {
            (Some(mine), Some(asking)) if client == HookClient::Claude => mine == asking,
            _ => true,
        }
    }
}

/// A task whose claim ended, or goes on, by a tool, as the server and the user name it.
pub struct NamedTask {
    resolved: Option<String>,
    asked: Option<String>,
}

impl NamedTask {
    /// `None` when this call ended no claim. `input` and `result`: of the tool.
    pub fn ended_by(tool: &str, input: &Json, result: &Json) -> Option<Self> {
        let is_ended = match tool {
            "finish_task" | "hand_off_task" | "set_work_status" | "delete_node" => true,
            "goaal_chat_complete_task" | "goaal_chat_release_task" | "goaal_chat_pause_task" | "goaal_chat_cancel_task" => true,
            "toggle_task" => result.get("completed").or(input.get("completed")).is_some_and(Json::is_truthy),
            "set_task_state" => matches!(input["state"].as_str(), Some("complete" | "review")),
            _ => false,
        };
        is_ended.then(|| Self::of(input, result))
    }

    /// `None` when this call renewed no claim. The server renews one with each of these: see `touchActiveClaim` there.
    pub fn renewed_by(tool: &str, input: &Json, result: &Json) -> Option<Self> {
        let is_renewed = matches!(
            tool,
            "save_progress"
                | "renew_claim"
                | "goaal_chat_save_checkpoint"
                | "goaal_chat_renew_claim"
                | "check_note"
                | "set_notes"
                | "add_task"
                | "add_tasks"
                | "add_attachment"
        );
        is_renewed.then(|| Self::of(input, result))
    }

    fn of(input: &Json, result: &Json) -> Self {
        let first = |ids: &[&Json]| ids.iter().find_map(|id| id.as_str()).map(str::to_owned);
        Self {
            resolved: first(&[
                &result["task"]["taskId"],
                &result["task"]["node"]["id"],
                &result["taskId"],
                &result["nodeId"],
                &result["parentId"],
                &result["deletedNodeId"],
            ]),
            asked: first(&[&input["taskId"], &input["nodeId"], &input["parentId"], &input["targetId"]]),
        }
    }

    pub fn is(&self, claim: &ActiveClaim) -> bool {
        self.resolved.as_deref() == Some(&claim.task_id)
            || self
                .asked
                .as_deref()
                .is_some_and(|id| claim.task_id == id || claim.short_id.as_deref().is_some_and(|short| short.eq_ignore_ascii_case(id.trim())))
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

fn write_private_json(dir: &Path, file: &Path, payload: &str) {
    if server::create_private_dir(dir).is_err() {
        return;
    }
    let suffix = goaal_base::hex(&goaal_base::random_bytes::<8>());
    let tmp = dir.join(format!(".{suffix}.tmp"));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let written = options.open(&tmp).and_then(|mut out| out.write_all(payload.as_bytes()).and_then(|()| out.sync_all())).and_then(|()| fs::rename(&tmp, file));
    if written.is_err() {
        let _ = fs::remove_file(&tmp);
    }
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
    let list: Vec<Json> = claims.values().map(ActiveClaim::to_json).collect();
    let payload = object! {
        "pid": i64::from(pid),
        "cwd": cwd.to_string_lossy().into_owned(),
        "claims": list,
    }
    .to_string();
    write_private_json(&dir, &file, &payload);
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
        session: env::var(CLAUDE_SESSION).ok().filter(|session| !session.is_empty()),
        claimed_at: Some(now()),
        last_summary: None,
        last_next_step: None,
    })
}

fn milliseconds(time: SystemTime) -> i64 {
    time.duration_since(SystemTime::UNIX_EPOCH).map_or(0, |time| i64::try_from(time.as_millis()).unwrap_or(i64::MAX))
}

/// Each entry with its own time. In files of older versions, that is when the file was saved.
fn read_cli_entries(file: &Path) -> Vec<(String, ActiveClaim)> {
    let saved_at = fs::metadata(file).and_then(|meta| meta.modified()).ok().map(milliseconds);
    let Ok(text) = fs::read_to_string(file) else { return Vec::new() };
    let Ok(parsed) = text.parse::<Json>() else { return Vec::new() };
    parsed["entries"]
        .items()
        .iter()
        .filter_map(|item| {
            let cwd = item["cwd"].as_str().unwrap_or_default().to_owned();
            let mut claim = ActiveClaim::from_json(item)?;
            claim.claimed_at = claim.claimed_at.or(saved_at);
            Some((cwd, claim))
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
    write_private_json(&dir, &file, &payload);
}

/// Records a task claimed via the `goaal` CLI so `goaal hook stop` catches CLI-started work too.
pub fn record_cli_claim(data_dir: &Path, cwd: &Path, claim: ActiveClaim) {
    let file = claims_dir(data_dir).join(CLI_FILE);
    let mut entries = read_cli_entries(&file);
    entries.retain(|(_, existing)| existing.task_id != claim.task_id);
    entries.push((cwd.to_string_lossy().into_owned(), claim));
    write_cli_entries(data_dir, &entries);
}

/// Keeps what this call of a tool means for the claims that were made with the `goaal` CLI.
pub fn note_cli_call(data_dir: &Path, tool: &str, input: &Json, result: &Json) {
    if matches!(tool, "claim_task" | "goaal_chat_claim_task") {
        if let Some(claim) = claim_from_result(result) {
            record_cli_claim(data_dir, &env::current_dir().unwrap_or_default(), claim);
        }
    } else if let Some(ended) = NamedTask::ended_by(tool, input, result) {
        clear_cli_claims(data_dir, |claim| ended.is(claim));
    } else {
        renew_cli_claims(data_dir, tool, input, result);
    }
}

/// A claim counts from when the agent last did something on its task, as on the server.
pub fn renew_cli_claims(data_dir: &Path, tool: &str, input: &Json, result: &Json) {
    let Some(renewed) = NamedTask::renewed_by(tool, input, result) else { return };
    let mut entries = read_cli_entries(&claims_dir(data_dir).join(CLI_FILE));
    let mut is_changed = false;
    for (_, claim) in entries.iter_mut().filter(|(_, claim)| renewed.is(claim)) {
        claim.claimed_at = Some(now());
        is_changed = true;
    }
    if is_changed {
        write_cli_entries(data_dir, &entries);
    }
}

/// Removes entries from `cli.json`, such as of a task that was finished, handed off or deleted.
pub fn clear_cli_claims(data_dir: &Path, is_ended: impl Fn(&ActiveClaim) -> bool) {
    let file = claims_dir(data_dir).join(CLI_FILE);
    if !file.exists() {
        return;
    }
    let mut entries = read_cli_entries(&file);
    let before = entries.len();
    entries.retain(|(_, claim)| !is_ended(claim));
    if entries.len() != before {
        write_cli_entries(data_dir, &entries);
    }
}

fn normalize_path(path: &Path) -> String {
    let resolved = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    resolved.to_string_lossy().trim_end_matches(['/', '\\']).to_owned()
}

/// Collects live active claims from `<data_dir>/active-claims/*.json` whose session cwd matches
/// `cwd` (when available). Cleans up stale files left by crashed processes, and stale entries of `cli.json`.
pub fn find_open_claims(data_dir: &Path, cwd: Option<&Path>, now: SystemTime) -> Vec<ActiveClaim> {
    let Ok(entries) = fs::read_dir(claims_dir(data_dir)) else { return Vec::new() };
    let wanted_cwd = cwd.map(normalize_path).filter(|path| !path.is_empty());
    let mut found = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("json") {
            continue;
        }
        if path.file_name().and_then(|name| name.to_str()) == Some(CLI_FILE) {
            let now_ms = milliseconds(now);
            let oldest = now_ms.saturating_sub(CLI_STALE_AFTER.as_millis() as i64);
            let newest = now_ms.saturating_add(MAX_FUTURE_SKEW.as_millis() as i64);
            clear_cli_claims(data_dir, |claim| claim.claimed_at.is_some_and(|claimed_at| claimed_at < oldest));
            for (entry_cwd, claim) in read_cli_entries(&path) {
                if claim.claimed_at.is_some_and(|claimed_at| claimed_at > newest) {
                    continue;
                }
                let cwd_matches = match &wanted_cwd {
                    Some(wanted) => !entry_cwd.is_empty() && normalize_path(Path::new(&entry_cwd)) == *wanted,
                    None => true,
                };
                if cwd_matches {
                    found.push(claim);
                }
            }
            continue;
        }
        let is_stale =
            entry.metadata().and_then(|meta| meta.modified()).ok().and_then(|modified| now.duration_since(modified).ok()).is_some_and(|age| age > STALE_AFTER);
        if is_stale {
            let _ = fs::remove_file(&path);
            continue;
        }
        let Ok(text) = fs::read_to_string(&path) else { continue };
        let Ok(parsed) = text.parse::<Json>() else { continue };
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

/// Leaves out the claims that ended in a way that the files don't show, such as in the web app, by another program, or
/// with the task above it.
fn still_open(data_dir: &Path, claims: Vec<ActiveClaim>) -> Vec<ActiveClaim> {
    let Some(runtime) = (!claims.is_empty()).then(|| runtime().ok()).flatten() else { return claims };
    let check = async {
        let mut open = Vec::new();
        for claim in &claims {
            // An error: the task is not there anymore.
            let is_open = server::work_if_running(data_dir, &claim.task_id).await.is_none_or(|work| {
                let (state, status) = (&work["result"]["task"]["state"], &work["result"]["status"]);
                *state == *"open" && *status == *"in_progress"
            });
            if is_open {
                open.push(claim.clone());
            }
        }
        open
    };
    let open = runtime.block_on(async { timeout(LONGEST_CHECK, check).await });
    open.unwrap_or(claims)
}

/// Builds a concise, single-sentence reminder for any open claimed tasks.
pub fn stop_reason(claims: &[ActiveClaim]) -> Option<String> {
    let first = claims.first()?;
    let id = plain(first.display_id());
    let title: String = plain(&first.title).trim().chars().take(MAX_TITLE_CHARS).collect();
    let label = format!("{id} (\"{title}\")");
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
    let session = stdin_json.as_ref().and_then(|json| json["session_id"].as_str());
    let mut claims = find_open_claims(&directory, cwd.as_deref(), SystemTime::now());
    claims.retain(|claim| claim.may_be_of(client, session));
    let claims = still_open(&directory, claims);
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
            session: None,
            claimed_at: Some(now()),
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
        let ended = NamedTask::ended_by("finish_task", &object! { "taskId": "gl_cli2" }, &object! {}).unwrap();
        clear_cli_claims(dir.path(), |claim| ended.is(claim));
        assert!(find_open_claims(dir.path(), Some(&proj_a), SystemTime::now()).is_empty());
    }

    #[test]
    fn knows_whose_claim_it_is() {
        let of = |session: Option<&str>| ActiveClaim { session: session.map(str::to_owned), ..sample("node_1", "gl_abc1", "Fix login") };
        assert!(of(Some("a")).may_be_of(HookClient::Claude, Some("a")));
        assert!(!of(Some("a")).may_be_of(HookClient::Claude, Some("b")));
        // Not known, such as in a file of an older version.
        assert!(of(None).may_be_of(HookClient::Claude, Some("b")));
        assert!(of(Some("a")).may_be_of(HookClient::Claude, None));
        // The claim of another app, and of one that has no hook here.
        assert!(!of(None).may_be_of(HookClient::Codex, Some("b")));
        assert!(ActiveClaim { agent_id: "max:Max:1".into(), ..of(None) }.may_be_of(HookClient::Codex, Some("b")));
    }

    #[test]
    fn knows_which_calls_end_a_claim() {
        let claim = sample("node_1", "gl_abc1", "Fix login");
        let ends = |tool: &str, input: Json, result: Json| NamedTask::ended_by(tool, &input, &result).is_some_and(|ended| ended.is(&claim));
        let node = || object! { "nodeId": "GL_ABC1" };
        assert!(ends("toggle_task", node(), object! { "nodeId": "node_1", "completed": true }));
        assert!(!ends("toggle_task", node(), object! { "nodeId": "node_1", "completed": false }));
        assert!(!ends("toggle_task", object! { "nodeId": "gl_other" }, object! { "nodeId": "node_2", "completed": true }));
        assert!(ends("delete_node", node(), object! { "deletedNodeId": "node_1" }));
        assert!(ends("set_task_state", object! { "nodeId": "node_1", "state": "review" }, object! {}));
        assert!(!ends("set_task_state", object! { "nodeId": "node_1", "state": "open" }, object! {}));
        for tool in ["finish_task", "hand_off_task", "set_work_status", "goaal_chat_pause_task", "goaal_chat_cancel_task", "goaal_chat_release_task"] {
            assert!(ends(tool, object! { "taskId": "gl_abc1" }, object! {}), "{tool}");
        }
        assert!(!ends("save_progress", object! { "taskId": "gl_abc1" }, object! {}));
    }

    #[test]
    fn each_cli_entry_has_its_own_age() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(CLAIMS_DIR).join(CLI_FILE);
        let open = |now: SystemTime| find_open_claims(dir.path(), None, now).into_iter().map(|claim| claim.task_id).collect::<Vec<_>>();
        let minutes = |count: u64| Duration::from_secs(60 * count);
        let start = SystemTime::now();
        let at = |id: &str, time: SystemTime| ActiveClaim { claimed_at: Some(milliseconds(time)), ..sample(id, "", "Task") };
        record_cli_claim(dir.path(), dir.path(), at("old", start - minutes(14)));
        record_cli_claim(dir.path(), dir.path(), at("new", start));
        assert_eq!(open(start), ["old", "new"]);
        assert_eq!(open(start + minutes(2)), ["new"]);
        assert!(open(start + minutes(16)).is_empty());
        assert!(!file.exists());

        // A file of an older version has no times: then it counts when it was saved.
        fs::write(&file, r#"{"entries":[{"taskId":"older","title":"Task","agentId":"a:A:1","claimId":"c","cwd":""}]}"#).unwrap();
        fs::File::options().write(true).open(&file).unwrap().set_modified(start - minutes(14)).unwrap();
        record_cli_claim(dir.path(), dir.path(), at("new", start));
        assert_eq!(open(start), ["older", "new"]);
        assert_eq!(open(start + minutes(2)), ["new"]);
    }

    #[test]
    fn work_on_a_task_renews_its_cli_entry() {
        let dir = tempfile::tempdir().unwrap();
        let start = SystemTime::now();
        let later = start + Duration::from_secs(60 * 6);
        let claim = |id: &str, short: &str| ActiveClaim { claimed_at: Some(milliseconds(start) - 10 * 60 * 1000), ..sample(id, short, "Task") };
        let open = || find_open_claims(dir.path(), None, later).into_iter().map(|claim| claim.task_id).collect::<Vec<_>>();
        let nothing = || object! {};
        for (tool, input, result) in [
            ("save_progress", object! { "taskId": "gl_abc1" }, nothing()),
            ("renew_claim", object! { "taskId": "GL_ABC1" }, object! { "taskId": "node_1" }),
            ("check_note", object! { "nodeId": "gl_abc1" }, object! { "nodeId": "node_1" }),
            ("add_task", object! { "parentId": "gl_abc1" }, object! { "parentId": "node_1" }),
            ("add_tasks", object! { "parentId": "gl_abc1" }, object! { "parentId": "node_1" }),
            ("add_attachment", object! { "targetId": "gl_abc1" }, nothing()),
        ] {
            clear_cli_claims(dir.path(), |_| true);
            record_cli_claim(dir.path(), dir.path(), claim("node_1", "gl_abc1"));
            record_cli_claim(dir.path(), dir.path(), claim("node_2", "gl_abc2"));
            note_cli_call(dir.path(), tool, &input, &result);
            assert_eq!(open(), ["node_1"], "{tool}");
        }
        // Only looking at a task does not.
        clear_cli_claims(dir.path(), |_| true);
        record_cli_claim(dir.path(), dir.path(), claim("node_1", "gl_abc1"));
        note_cli_call(dir.path(), "get_task_work", &object! { "taskId": "gl_abc1" }, &nothing());
        assert!(open().is_empty());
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

    #[test]
    fn sanitizes_and_truncates_stop_reason_title() {
        let noisy = format!("Fix \x1b[31mlogin\n\u{202e} {}", "a".repeat(200));
        let claim = sample("node_1", "gl_abc1", &noisy);
        let reason = stop_reason(&[claim]).unwrap();
        assert!(!reason.contains('\x1b') && !reason.contains('\n') && !reason.contains('\u{202e}'), "{reason}");
        let start = reason.find("(\"").unwrap() + 2;
        let end = reason[start..].find("\")").unwrap();
        assert_eq!(reason[start..start + end].chars().count(), MAX_TITLE_CHARS);
    }

    #[test]
    fn ignores_far_future_and_empty_cwd_cli_entries() {
        let dir = tempfile::tempdir().unwrap();
        let proj = dir.path().join("proj");
        fs::create_dir_all(&proj).unwrap();
        let now = SystemTime::now();

        let future = ActiveClaim { claimed_at: Some(milliseconds(now + Duration::from_secs(600))), ..sample("future", "gl_f1", "Future") };
        let near = ActiveClaim { claimed_at: Some(milliseconds(now + Duration::from_secs(60))), ..sample("near", "gl_n1", "Near") };
        let empty_cwd = ActiveClaim { claimed_at: Some(milliseconds(now)), ..sample("empty", "gl_e1", "Empty cwd") };

        record_cli_claim(dir.path(), &proj, future);
        record_cli_claim(dir.path(), &proj, near);
        record_cli_claim(dir.path(), Path::new(""), empty_cwd);

        let ids: Vec<String> = find_open_claims(dir.path(), Some(&proj), now).into_iter().map(|claim| claim.task_id).collect();
        assert_eq!(ids, ["near"]);
        // Without a caller cwd, empty-cwd entries remain visible while far-future entries are still ignored.
        let ids_no_cwd: Vec<String> = find_open_claims(dir.path(), None, now).into_iter().map(|claim| claim.task_id).collect();
        assert_eq!(ids_no_cwd, ["near", "empty"]);
    }

    #[cfg(unix)]
    #[test]
    fn creates_active_claims_with_restrictive_permissions() {
        use std::os::unix::fs::PermissionsExt as _;

        let dir = tempfile::tempdir().unwrap();
        let mut claims = BTreeMap::new();
        claims.insert("node_1".into(), sample("node_1", "gl_abc1", "Fix login"));
        write_session_claims(dir.path(), 4242, dir.path(), &claims);
        record_cli_claim(dir.path(), dir.path(), sample("node_2", "gl_cli2", "Ship CLI"));

        assert_eq!(fs::metadata(claims_dir(dir.path())).unwrap().permissions().mode() & 0o777, 0o700);
        assert_eq!(fs::metadata(pid_file(dir.path(), 4242)).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(fs::metadata(claims_dir(dir.path()).join(CLI_FILE)).unwrap().permissions().mode() & 0o777, 0o600);
    }
}
