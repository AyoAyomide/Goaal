//! `goaal workspace`, `folder`, `move` and `--workspace`, with the built program and a small fake of Goaal's server.
mod support;

use std::fs;
use std::io::{BufRead as _, BufReader, Write as _};
use std::net::TcpListener;
use std::process::{ChildStdin, ChildStdout, Stdio};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;

use support::{Home, Request, field, read_request, write_answer};

const USE_DRAFTS: &str = "goaal workspace use drafts";

struct Goal {
    id: &'static str,
    short: &'static str,
    folder: Option<&'static str>,
}

struct Space {
    id: &'static str,
    name: String,
    role: &'static str,
    read: bool,
    write: bool,
    people: u32,
    goals: Vec<Goal>,
    folders: Vec<(&'static str, &'static str)>,
}

struct State {
    spaces: Vec<Space>,
    /// False for an older server, which knows only Drafts.
    knows_workspaces: bool,
    /// Answers `/api/call` with this status, code and text.
    refuses: Option<(u16, &'static str)>,
    /// Closes the connection of this many moves without an answer.
    lost_moves: u32,
    asked: Vec<Request>,
}

struct Fake {
    state: Arc<Mutex<State>>,
    url: String,
}

fn space(id: &'static str, name: &str, role: &'static str) -> Space {
    Space { id, name: name.into(), role, read: true, write: true, people: 1, goals: Vec::new(), folders: Vec::new() }
}

fn goal(id: &'static str, short: &'static str, folder: Option<&'static str>) -> Goal {
    Goal { id, short, folder }
}

fn joined(items: impl Iterator<Item = String>) -> String {
    items.collect::<Vec<_>>().join(",")
}

impl Space {
    fn json(&self) -> String {
        let kind = if self.id.starts_with("dr_") { "drafts" } else { "workspace" };
        // Only the Drafts of someone else say whose they are.
        let owner = if self.id == "dr_kim" { r#","owner":"Kim""# } else { "" };
        let goals = if self.read { self.goals.len().to_string() } else { "null".into() };
        format!(
            r#"{{"id":"{}","name":"{}","kind":"{kind}","role":"{}","read":{},"write":{},"people":{},"goals":{goals}{owner}}}"#,
            self.id, self.name, self.role, self.read, self.write, self.people
        )
    }

    fn list(&self) -> String {
        let folder = |goal: &Goal| goal.folder.map(|folder| format!(r#","folderId":"{folder}""#)).unwrap_or_default();
        let goals = joined(self.goals.iter().map(|goal| format!(r#"{{"tabId":"{}","shortId":"{}"{}}}"#, goal.id, goal.short, folder(goal))));
        let folders = joined(self.folders.iter().map(|(id, name)| format!(r#"{{"folderId":"{id}","name":"{name}"}}"#)));
        format!(r#"{{"workspace":{{"id":"{}","name":"{}","access":"{}"}},"folders":[{folders}],"goals":[{goals}]}}"#, self.id, self.name, self.role)
    }
}

fn refused(status: u16, code: &str) -> (u16, String) {
    (status, format!(r#"{{"error":"text of the server","code":"{code}"}}"#))
}

impl State {
    fn answer(&mut self, request: &Request) -> (u16, String) {
        let not_found = || (404, r#"{"error":"Not found."}"#.to_owned());
        let place = self.spaces.iter().find(|space| space.id == request.workspace.as_deref().unwrap_or("dr_1"));
        match request.asked.as_str() {
            "GET /api/info" => {
                let more = if self.knows_workspaces { r#","workspaces":true"# } else { "" };
                (200, format!(r#"{{"app":"goaal","commands":99,"signIn":true,"signInUrl":null{more}}}"#))
            }
            "POST /api/call" | "POST /mcp" => {
                if let Some((status, code)) = self.refuses {
                    return refused(status, code);
                }
                let Some(place) = place else { return refused(404, "no-workspace") };
                if request.asked == "POST /mcp" {
                    return (200, format!(r#"{{"jsonrpc":"2.0","id":1,"result":{{"place":"{}"}}}}"#, place.id));
                }
                let result = match field(&request.body, "name").as_str() {
                    "list_goals" => place.list(),
                    "get_task_work" => r#"{"task":{"taskId":"node_1","title":"x","state":"complete"}}"#.into(),
                    _ => r#"{"ok":true}"#.into(),
                };
                (200, format!(r#"{{"result":{result},"notes":[]}}"#))
            }
            _ if !self.knows_workspaces => not_found(),
            "GET /api/workspaces" => (200, format!(r#"{{"workspaces":[{}],"max":20}}"#, joined(self.spaces.iter().map(Space::json)))),
            "POST /api/workspaces" if request.token == "goaal_key" => refused(403, "sign-in"),
            "POST /api/workspaces" => {
                self.spaces.push(space("ws_new", &field(&request.body, "name"), "owner"));
                (200, format!(r#"{{"workspace":{}}}"#, self.spaces.last().unwrap().json()))
            }
            "POST /api/goals/move" => (200, format!(r#"{{"moved":{}}}"#, &request.body[request.body.find('[').unwrap()..=request.body.find(']').unwrap()])),
            asked => {
                let (method, path) = asked.split_once(' ').unwrap();
                let Some(index) = self.spaces.iter().position(|space| path == format!("/api/workspaces/{}", space.id)) else { return not_found() };
                match method {
                    "PUT" => {
                        self.spaces[index].name = field(&request.body, "name");
                        (200, format!(r#"{{"workspace":{}}}"#, self.spaces[index].json()))
                    }
                    "DELETE" => {
                        assert_eq!(field(&request.body, "name"), self.spaces[index].name);
                        self.spaces.remove(index);
                        (200, r#"{"deleted":true}"#.into())
                    }
                    _ => not_found(),
                }
            }
        }
    }
}

impl Fake {
    fn new() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let mut drafts = space("dr_1", "", "owner");
        drafts.goals = vec![goal("tab_1", "gl_kfm", None), goal("tab_2", "gl_abc", None)];
        let mut team = space("ws_team", "Team", "owner");
        team.goals = vec![goal("tab_3", "gl_xyz", Some("folder_1")), goal("tab_4", "gl_uvw", None)];
        team.folders = vec![("folder_1", "Clients"), ("folder_2", "Same"), ("folder_3", "Same")];
        team.people = 3;
        let mut club = space("ws_club", "Club", "member");
        club.write = false;
        let spaces = vec![drafts, team, club, space("ws_a", "Twin", "owner"), space("ws_b", "Twin", "member")];
        let state = Arc::new(Mutex::new(State { spaces, knows_workspaces: true, refuses: None, lost_moves: 0, asked: Vec::new() }));
        let fake = Self { state: Arc::clone(&state), url };
        thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let (request, mut stream) = read_request(stream);
                let mut state = state.lock().unwrap();
                let is_lost = request.asked.ends_with("/move") && state.lost_moves > 0;
                if is_lost {
                    state.lost_moves -= 1;
                } else {
                    let (status, answer) = state.answer(&request);
                    write_answer(&mut stream, status, &answer);
                }
                state.asked.push(request);
            }
        });
        fake
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap()
    }

    /// The requests since the last time, except those that only look at the server or the list of workspaces:
    /// `METHOD path`, and the workspace.
    fn asked(&self) -> Vec<(String, Option<String>)> {
        let asked = std::mem::take(&mut self.state().asked);
        let is_look = |asked: &str| matches!(asked, "GET /api/info" | "GET /api/workspaces");
        // These work when the place in use is gone, so they never name it.
        assert!(asked.iter().all(|request| request.workspace.is_none() || matches!(request.asked.as_str(), "POST /api/call" | "POST /mcp")));
        asked.into_iter().filter(|request| !is_look(&request.asked)).map(|request| (request.asked, request.workspace)).collect()
    }

    /// The last request, and what was in it.
    fn last(&self) -> (String, String) {
        let state = self.state();
        let request = state.asked.last().unwrap();
        (request.asked.clone(), request.body.clone())
    }
}

/// Signed in, with Drafts in use.
fn connected(name: &str) -> (Fake, Home) {
    let (fake, home) = (Fake::new(), Home::new(name));
    home.save(&fake.url, "usr_sam", 1, 900);
    (fake, home)
}

fn call_in(workspace: Option<&str>) -> Vec<(String, Option<String>)> {
    vec![("POST /api/call".into(), workspace.map(str::to_owned))]
}

#[test]
fn works_in_the_chosen_workspace() {
    let (fake, home) = connected("use");
    // A file from before workspaces means Drafts.
    assert!(home.run(&["workspace"]).works().contains(r#""name": "Drafts""#));
    home.run(&["list"]).works();
    assert_eq!(fake.asked(), call_in(None));

    assert!(home.run(&["workspace", "use", "Team"]).works().contains(r#"now works in the workspace "Team""#));
    #[cfg(unix)]
    assert_eq!(std::os::unix::fs::PermissionsExt::mode(&fs::metadata(home.file()).unwrap().permissions()) & 0o777, 0o600);
    let list = home.run(&["list"]).works();
    assert!(list.contains(r#""name": "Team""#) && list.contains("Clients"), "{list}");
    assert_eq!(fake.asked(), call_in(Some("ws_team")));
    assert!(home.run(&["workspace"]).works().contains(r#""id": "ws_team""#));
    let all = home.run(&["workspace", "list"]).works();
    assert_eq!(all.matches(r#""inUse": true"#).count(), 1, "{all}");

    // For one command, before or after it, by ID or name.
    for (args, place) in [
        (&["list", "--workspace", "drafts"][..], None),
        (&["list", "--workspace", "Drafts"], None),
        (&["list", "--workspace", "dr_1"], None),
        (&["--workspace", "ws_club", "search", "x"], Some("ws_club")),
        (&["task", "add", "x", "--workspace=Club"], Some("ws_club")),
        (&["chat", "list", "--workspace", "Club"], Some("ws_club")),
        (&["share", "status", "--workspace", "Club"], Some("ws_club")),
        (&["playbook", "list", "--workspace", "Club"], Some("ws_club")),
        (&["wait", "gl_kfm1", "--workspace", "Club"], Some("ws_club")),
        (&["list"], Some("ws_team")),
    ] {
        home.run(args).works();
        assert_eq!(fake.asked(), call_in(place), "{args:?}");
    }

    home.run(&["workspace", "use", "drafts"]).works();
    assert!(!home.saved().contains("workspace"));
    home.run(&["list"]).works();
    assert_eq!(fake.asked(), call_in(None));

    // Chosen for the goals online, while the commands use this computer.
    home.run(&["use", "local"]).works();
    assert!(home.run(&["--cloud", "workspace", "use", "Team"]).works().contains("goaal use cloud"));
    assert!(home.saved().contains(r#""use": "local""#));
    home.run(&["--cloud", "list"]).works();
    assert_eq!(fake.asked(), call_in(Some("ws_team")));
}

#[test]
fn needs_an_id_when_two_have_the_same_name() {
    let (fake, home) = connected("names");
    for args in [&["workspace", "use", "Twin"][..], &["list", "--workspace", "Twin"], &["move", "gl_kfm", "--to", "Twin"]] {
        let error = home.run(args).fails();
        assert!(error.contains("2 workspaces have the name") && error.contains("ws_a, ws_b"), "{error}");
    }
    for name in ["team", "", "Nothing"] {
        assert!(home.run(&["workspace", "use", name]).fails().contains("There is no workspace"), "{name}");
        assert!(home.run(&["list", "--workspace", name]).fails().contains("There is no workspace"), "{name}");
    }
    assert!(!home.saved().contains("workspace"));
    assert_eq!(fake.asked(), []);
    home.run(&["workspace", "use", "ws_b"]).works();
    assert!(home.saved().contains("ws_b"));

    // Commands that have no goals online.
    for command in ["status", "connect", "auth", "workspace"] {
        let args = if command == "auth" { vec!["auth", "status", "--workspace", "Team"] } else { vec![command, "--workspace", "Team"] };
        assert!(home.run(&args).fails().contains("--workspace does not work with goaal"), "{command}");
    }
}

#[test]
fn makes_renames_and_deletes_workspaces() {
    let (fake, home) = connected("manage");
    assert!(home.run(&["workspace", "create", "New one"]).works().contains(r#""id": "ws_new""#));
    home.run(&["workspace", "use", "Team"]).works();
    assert!(home.run(&["workspace", "rename", "Team", "Crew"]).works().contains("Crew"));
    assert!(home.saved().contains(r#""name": "Crew""#));
    fake.asked();

    // Without a terminal it needs the exact name.
    let error = home.run(&["workspace", "delete", "ws_team"]).fails();
    for expected in ["2 goals", "2 other people", "Nothing brings them back", r#"--confirm "Crew""#] {
        assert!(error.contains(expected), "{error}");
    }
    for wrong in ["crew", "Crew ", "", "ws_team"] {
        assert!(home.run(&["workspace", "delete", "ws_team", "--confirm", wrong]).fails().contains("Nothing was deleted"), "{wrong}");
    }
    // Text on stdin is no person at a terminal.
    home.run_with(&["workspace", "delete", "Crew"], "Crew\n").fails();
    for (place, reason) in [("drafts", "Drafts can't be"), ("Club", r#"Only the owner of the workspace "Club""#)] {
        assert!(home.run(&["workspace", "delete", place, "--confirm", "Club"]).fails().contains(reason));
        assert!(home.run(&["workspace", "rename", place, "x"]).fails().contains(reason));
    }
    assert_eq!(fake.asked(), []);

    let said = home.run(&["workspace", "delete", "Crew", "--confirm", "Crew"]);
    assert!(said.is_ok && said.out.contains(r#""deleted": true"#) && said.error.contains(USE_DRAFTS), "{said:?}");
    assert_eq!(fake.last().0, "DELETE /api/workspaces/ws_team");
    // Not Drafts without a word.
    assert!(home.run(&["list"]).fails().contains(USE_DRAFTS));

    home.run_with(&["auth", "login", "--server", &fake.url], "goaal_key").works();
    assert!(home.run(&["workspace", "create", "x"]).fails().contains("goaal auth login"));
}

#[test]
fn keeps_the_workspace_after_connecting_again() {
    let (fake, home) = connected("again");
    home.run(&["workspace", "use", "Team"]).works();
    let login = ["auth", "login", "--server", &fake.url];
    // Nobody can see whose key it is, but this one can use the workspace.
    assert!(home.run_with(&login, "goaal_key").works().contains(r#"It works in the workspace "Team""#));
    assert!(home.saved().contains("ws_team"));

    fake.state().spaces.retain(|space| space.id != "ws_team");
    home.save(&fake.url, "usr_sam", 1, 900);
    fs::write(home.file(), home.saved().replace(r#"{"use":"#, r#"{"workspace":{"id":"ws_team","name":"Team"},"use":"#)).unwrap();
    assert!(home.run_with(&login, "goaal_key").works().contains("in Drafts now, and not in the workspace from before"));
    assert!(!home.saved().contains("ws_team"));
}

#[test]
fn never_goes_to_drafts_by_itself() {
    let (fake, home) = connected("gone");
    home.run(&["workspace", "use", "Team"]).works();
    fake.state().spaces.retain(|space| space.id != "ws_team");
    fake.asked();
    for args in [&["list"][..], &["goal", "create", "x"], &["folder", "list"], &["export"]] {
        let error = home.run(args).fails();
        assert!(error.contains(r#"the workspace "Team""#) && error.contains(USE_DRAFTS), "{error}");
        assert_eq!(fake.asked(), call_in(Some("ws_team")));
    }
    for args in [&["workspace"][..], &["move", "gl_kfm", "--to", "Club"], &["folder", "delete", "Clients", "--yes"]] {
        assert!(home.run(args).fails().contains(USE_DRAFTS));
    }
    assert!(home.saved().contains("ws_team"));
    // The way out still works.
    home.run(&["workspace", "list"]).works();
    assert!(home.run(&["auth", "status"]).works().contains(r#""signedIn": true"#));
    home.run(&["workspace", "use", "drafts"]).works();
    home.run(&["list"]).works();

    // A place in the file that can't be read is not Drafts either.
    for damaged in ["null", "{}", r#"{"id":"a/b","name":"x"}"#, r#""ws_team""#] {
        home.save(&fake.url, "usr_sam", 1, 900);
        fs::write(home.file(), home.saved().replace(r#"{"use":"#, &format!(r#"{{"workspace":{damaged},"use":"#))).unwrap();
        assert!(home.run(&["list"]).fails().contains("is damaged"), "{damaged}");
    }
}

#[test]
fn names_the_permission_that_is_missing() {
    let (fake, home) = connected("codes");
    home.run(&["workspace", "use", "Team"]).works();
    // Also a refusal that comes as the answer of a command.
    for status in [403, 200] {
        for (code, expected) in [
            ("no-read", "the read permission in the workspace \"Team\""),
            ("no-write", "the write permission in the workspace \"Team\""),
            ("owner-only", "Only the owner of the workspace \"Team\""),
            ("sign-in", "goaal auth login"),
            ("other", "text of the server"),
            // About this computer, and the server says it best.
            ("limited", "text of the server"),
        ] {
            fake.state().refuses = Some((status, code));
            let error = home.run(&["list"]).fails();
            assert!(error.contains(expected), "{error}");
        }
    }
}

#[test]
fn works_in_the_drafts_of_someone_else() {
    let (fake, home) = connected("other-drafts");
    fake.state().spaces.push(space("dr_kim", "", "member"));
    assert!(home.run(&["workspace", "list"]).works().contains(r#""name": "Kim's Drafts""#));
    // `drafts` always means your own.
    home.run(&["list", "--workspace", "drafts"]).works();
    home.run(&["workspace", "use", "Kim's Drafts"]).works();
    home.run(&["list"]).works();
    assert_eq!(fake.asked().iter().map(|(_, place)| place.as_deref()).collect::<Vec<_>>(), [None, Some("dr_kim")]);
    assert!(home.run(&["workspace"]).works().contains("dr_kim"));
    assert!(home.run(&["workspace", "delete", "dr_kim", "--confirm", "Kim's Drafts"]).fails().contains("Only the owner"));
    assert!(home.run(&["move", "gl_kfm", "--workspace", "drafts", "--to", "dr_kim", "--folder", "x"]).fails().contains("Drafts have no folders"));
    assert_eq!(fake.asked(), []);
    home.run(&["move", "gl_kfm", "--workspace", "drafts", "--to", "dr_kim"]).works();
    assert_eq!(fake.last().1, r#"{"from":"dr_1","to":"dr_kim","goals":["tab_1"]}"#);
}

#[test]
fn sorts_goals_into_folders() {
    let (fake, home) = connected("folders");
    assert!(home.run(&["folder", "list"]).fails().contains("Drafts have no folders"));
    home.run(&["workspace", "use", "Team"]).works();
    let list = home.run(&["folder", "list"]).works();
    assert!(list.contains(r#""name": "Clients""#) && list.contains(r#""goals": 1"#) && !list.contains("gl_xyz"), "{list}");
    for (args, tool, input) in [
        (&["folder", "create", "New"][..], "create_folder", r#"{"name":"New"}"#),
        (&["folder", "rename", "Clients", "Work"], "rename_folder", r#"{"folderId":"Clients","name":"Work"}"#),
        (&["folder", "put", "gl_uvw", "Clients"], "put_in_folder", r#"{"tabId":"gl_uvw","folderId":"Clients"}"#),
        (&["folder", "out", "gl_xyz"], "put_in_folder", r#"{"tabId":"gl_xyz","folderId":null}"#),
        (&["folder", "delete", "Clients", "--yes"], "delete_folder", r#"{"folderId":"folder_1"}"#),
    ] {
        home.run(args).works();
        let body = fake.last().1;
        assert!(body.contains(&format!(r#""name":"{tool}","input":{input}"#)), "{body}");
    }
    fake.asked();
    let error = home.run(&["folder", "delete", "Clients"]).fails();
    assert!(error.contains("1 goal in it") && error.contains("--yes"), "{error}");
    assert!(home.run(&["folder", "delete", "Same", "--yes"]).fails().contains("folder_2, folder_3"));
    // Only looked: no folder was deleted.
    assert_eq!(fake.asked().len(), 2);
    assert!(home.run(&["folder", "delete", "x", "--yes", "--workspace", "Club"]).fails().contains("Only the owner"));
    assert_eq!(fake.asked(), []);
}

#[test]
fn moves_goals() {
    let (fake, home) = connected("move");
    let out = home.run(&["move", "GL_KFM", "tab_2", "gl_kfm", "--to", "Team", "--folder", "Clients"]).works();
    assert!(out.contains("tab_1") && out.contains(r#""name": "Team""#), "{out}");
    let moved = r#"{"from":"dr_1","to":"ws_team","goals":["tab_1","tab_2"],"folderId":"folder_1"}"#;
    assert_eq!(fake.last(), ("POST /api/goals/move".into(), moved.into()));

    // From another place, and back. An answer that got lost is asked for once more.
    fake.state().lost_moves = 1;
    home.run(&["move", "gl_xyz", "--workspace", "Team", "--to", "drafts"]).works();
    assert_eq!(fake.last().1, r#"{"from":"ws_team","to":"dr_1","goals":["tab_3"]}"#);
    assert_eq!(fake.asked().iter().filter(|(asked, _)| asked.ends_with("/move")).count(), 3);

    for (args, expected) in [
        (&["move", "gl_kfm", "gl_no", "--to", "Team"][..], "ID gl_no in Drafts. No goal was moved"),
        (&["move", "gl_kfm", "--to", "drafts"], "already"),
        (&["move", "gl_kfm", "--to", "Club"], "the write permission in the workspace \"Club\""),
        (&["move", "gl_kfm", "--to", "drafts", "--workspace", "Club"], "Only the owner of the workspace \"Club\""),
        (&["move", "gl_xyz", "--to", "drafts", "--workspace", "Team", "--folder", "x"], "Drafts have no folders"),
        (&["move", "gl_kfm", "--to", "Team", "--folder", "x"], "goaal folder list --workspace ws_team"),
        (&["move", "gl_kfm", "--to", "Team", "--folder", "Same"], "folder_2, folder_3"),
    ] {
        let error = home.run(args).fails();
        assert!(error.contains(expected), "{error}");
    }
    assert!(fake.asked().iter().all(|(asked, _)| !asked.ends_with("/move")));

    // With only the write permission nobody can look up a folder there.
    let mut state = fake.state();
    let club = &mut state.spaces[2];
    (club.read, club.write) = (false, true);
    drop(state);
    home.run(&["move", "gl_kfm", "--to", "Club", "--folder", "Inbox"]).works();
    assert!(fake.last().1.contains(r#""folderId":"Inbox""#));
    // The same for a computer of the owner that may only write there.
    let mut state = fake.state();
    let team = state.spaces.iter_mut().find(|space| space.id == "ws_team").unwrap();
    (team.read, team.write) = (false, true);
    drop(state);
    fake.asked();
    home.run(&["move", "gl_kfm", "--to", "Team", "--folder", "folder_1"]).works();
    let asked = fake.asked();
    assert!(asked.last().unwrap().0.ends_with("/move"), "{asked:?}");
    assert!(asked.iter().all(|(_, place)| place.as_deref() != Some("ws_team")), "{asked:?}");
}

#[test]
fn says_that_this_computer_has_no_workspaces() {
    let home = Home::new("local");
    let commands = [&["workspace"][..], &["workspace", "create", "x"], &["folder", "list"], &["move", "gl_kfm", "--to", "x"], &["list", "--workspace", "x"]];
    for args in commands {
        let error = home.run(args).fails();
        assert!(error.contains("need a sign-in") && error.contains("goaal auth login"), "{error}");
    }
    let (_fake, home) = connected("local-connected");
    for args in commands {
        let error = home.run(&[&["--local"], args].concat()).fails();
        assert!(error.contains("need a sign-in") && error.contains("goaal use cloud"), "{error}");
    }
}

#[test]
fn refuses_an_older_server() {
    let (fake, home) = connected("old");
    fake.state().knows_workspaces = false;
    for args in [
        &["workspace"][..],
        &["workspace", "list"],
        &["workspace", "create", "x"],
        &["workspace", "use", "Team"],
        &["folder", "list"],
        &["move", "gl_kfm", "--to", "Team"],
        &["goal", "create", "x", "--workspace", "Team"],
    ] {
        assert!(home.run(args).fails().contains("is too old for workspaces"), "{args:?}");
    }
    assert!(fake.asked().iter().all(|(asked, _)| asked == "POST /api/workspaces"));
    home.run(&["list"]).works();
    home.run(&["workspace", "use", "drafts"]).works();

    // It would not look at the workspace, and change Drafts.
    fake.state().knows_workspaces = true;
    home.run(&["workspace", "use", "Team"]).works();
    fake.state().knows_workspaces = false;
    fake.asked();
    let error = home.run(&["goal", "create", "x"]).fails();
    assert!(error.contains("is too old for workspaces") && error.contains(USE_DRAFTS), "{error}");
    assert_eq!(fake.asked(), []);
}

#[test]
fn mcp_starts_without_internet_in_the_right_workspace() {
    let (fake, home) = connected("offline");
    home.save("http://127.0.0.1:9", "usr_sam", 1, 900);
    let id = "w0123456789abcdef0123456789abcdef";
    let mut child = home.start(&["mcp", "--workspace", id], Stdio::piped());
    let (mut stdin, mut stdout) = (child.stdin.take().unwrap(), BufReader::new(child.stdout.take().unwrap()));
    assert!(ask(&mut stdin, &mut stdout).contains("error"));
    drop(stdin);
    assert!(child.wait().unwrap().success());
    // A name can't be looked up. And no other command goes on without an answer.
    home.run(&["mcp", "--workspace", "Team"]).fails();
    home.run(&["list", "--workspace", id]).fails();

    // With an ID that is not theirs, it never uses Drafts.
    home.save(&fake.url, "usr_sam", 1, 900);
    fake.state().spaces.clear();
    assert!(home.run(&["mcp", "--workspace", id]).fails().contains("no workspace"));
}

fn ask(stdin: &mut ChildStdin, stdout: &mut BufReader<ChildStdout>) -> String {
    stdin.write_all(b"{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/list\"}\n").unwrap();
    let mut answer = String::new();
    stdout.read_line(&mut answer).unwrap();
    answer
}

#[test]
fn a_running_mcp_stays_in_its_place() {
    let (fake, home) = connected("mcp-place");
    home.run(&["workspace", "use", "Team"]).works();
    let start = |args: &[&str]| {
        let mut child = home.start(args, Stdio::piped());
        let (stdin, stdout) = (child.stdin.take().unwrap(), BufReader::new(child.stdout.take().unwrap()));
        (child, stdin, stdout)
    };
    let mut in_team = start(&["mcp"]);
    let mut in_club = start(&["mcp", "--workspace", "Club"]);
    assert!(ask(&mut in_team.1, &mut in_team.2).contains("ws_team"));
    assert!(ask(&mut in_club.1, &mut in_club.2).contains("ws_club"));

    home.run(&["workspace", "use", "drafts"]).works();
    let mut in_drafts = start(&["mcp"]);
    assert!(ask(&mut in_drafts.1, &mut in_drafts.2).contains("dr_1"));
    home.run(&["workspace", "use", "ws_a"]).works();
    assert!(ask(&mut in_team.1, &mut in_team.2).contains("ws_team"));
    assert!(ask(&mut in_club.1, &mut in_club.2).contains("ws_club"));
    assert!(ask(&mut in_drafts.1, &mut in_drafts.2).contains("dr_1"));

    // Its workspace is gone: an error, and never another place.
    fake.state().spaces.retain(|space| space.id != "ws_team");
    assert!(ask(&mut in_team.1, &mut in_team.2).contains(USE_DRAFTS));
    for (mut child, stdin, _) in [in_team, in_club, in_drafts] {
        drop(stdin);
        assert!(child.wait().unwrap().success());
    }
}
