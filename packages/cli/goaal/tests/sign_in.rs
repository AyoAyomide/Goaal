//! `goaal auth` and the tokens of a sign-in, with the built program. One small fake on 127.0.0.1 is both Goaal's
//! server and its sign-in service. Each test has its own home folder, never the real one.
mod support;

use std::collections::HashMap;
use std::fs;
use std::io::{BufRead as _, BufReader, Write as _};
use std::net::{TcpListener, TcpStream};
use std::process::{Child, Stdio};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread::{self, sleep};
use std::time::{Duration, Instant};

use support::{Home, Request, Said, ends_within, field, milliseconds, read_request, wait_until, write_answer};

const NOT_CONNECTED: &str = "This computer is not connected anymore. Run: goaal auth login";

/// What the fake does, and what it was asked.
struct State {
    sign_in_url: Option<String>,
    /// The answer of /v1/cli/poll, after this many times "pending".
    pending: u32,
    poll: (u16, &'static str),
    code_works_for: Duration,
    /// The number of the tokens that work now: access-1 and refresh-1, and so on.
    number: u32,
    is_ended: bool,
    is_down: bool,
    /// Answers with this status from in between, such as a proxy.
    proxy: Option<u16>,
    slow_refresh: Duration,
    refreshed: HashMap<String, u32>,
    revoked: Vec<String>,
    /// `METHOD path` of each request.
    asked: Vec<String>,
    labels: Vec<String>,
}

struct Fake {
    state: Arc<Mutex<State>>,
    url: String,
}

fn tokens(number: u32) -> String {
    format!(
        r#""accessToken":"access-{number}","refreshToken":"refresh-{number}","expiresIn":900,"tokenType":"Bearer","user":{{"id":"usr_sam","email":"sam@example.com"}}"#
    )
}

fn passed(data: &str) -> (u16, String) {
    (200, format!(r#"{{"code":200,"data":{data},"success":true}}"#))
}

fn refused(status: u16, reason: &str) -> (u16, String) {
    (status, format!(r#"{{"code":{status},"data":{{"message":"unable to perform operation","errors":"{reason}"}},"success":false}}"#))
}

impl State {
    fn answer(&mut self, url: &str, asked: &str, token: &str, body: &str) -> (u16, String) {
        self.asked.push(asked.to_owned());
        match asked {
            "GET /api/info" => {
                let sign_in = self.sign_in_url.as_ref().map_or("null".to_owned(), |url| format!("\"{url}\""));
                (200, format!(r#"{{"app":"goaal","commands":99,"signIn":true,"workspaces":true,"signInUrl":{sign_in}}}"#))
            }
            "POST /api/call" | "POST /mcp" => {
                if token != "goaal_key" && (self.is_ended || token != format!("access-{}", self.number)) {
                    return (401, r#"{"error":"Your sign-in has ended. Sign in again."}"#.into());
                }
                let answer = match asked {
                    "POST /mcp" if body.contains("claim_task") => {
                        r#"{"jsonrpc":"2.0","id":1,"result":{"structuredContent":{"agentId":"max:Max:1","claim":{"id":"c"},"task":{"taskId":"node_1","title":"x"}}}}"#
                    }
                    "POST /mcp" => r#"{"jsonrpc":"2.0","id":1,"result":{}}"#,
                    _ => r#"{"result":{"goals":["Online"]}}"#,
                };
                (200, answer.into())
            }
            "POST /v1/cli/start" => {
                self.labels.push(field(body, "label"));
                let ends_at = milliseconds() + self.code_works_for.as_millis();
                passed(&format!(
                    r#"{{"sessionId":"cli_1","userCode":"ABCD-1234","pollSecret":"poll-secret","authorizeUrl":"{url}/auth/cli?code=ABCD-1234","expiresAt":{ends_at}}}"#
                ))
            }
            "POST /v1/cli/poll" => {
                assert_eq!((field(body, "sessionId").as_str(), field(body, "pollSecret").as_str()), ("cli_1", "poll-secret"));
                if self.pending > 0 {
                    self.pending -= 1;
                    return passed(r#"{"status":"pending"}"#);
                }
                match self.poll {
                    (200, "approved") => passed(&format!(r#"{{"status":"approved","grantId":"g","label":"Mac",{}}}"#, tokens(self.number))),
                    (200, status) => passed(&format!(r#"{{"status":"{status}"}}"#)),
                    (status, reason) => refused(status, reason),
                }
            }
            "POST /v1/token/refresh" => {
                let old = field(body, "refreshToken");
                *self.refreshed.entry(old.clone()).or_default() += 1;
                if self.is_ended || old != format!("refresh-{}", self.number) {
                    self.is_ended = true;
                    return refused(401, "this session has ended");
                }
                self.number += 1;
                passed(&format!("{{{}}}", tokens(self.number)))
            }
            "POST /v1/token/revoke" => {
                self.revoked.push(field(body, "refreshToken"));
                passed(r#"{"revoked":true}"#)
            }
            _ => refused(404, "not found"),
        }
    }
}

fn handle(stream: TcpStream, url: &str, state: &Mutex<State>) {
    let (Request { asked, token, body, .. }, mut stream) = read_request(stream);
    let is_service = asked.contains("/v1/");
    let mut now = state.lock().unwrap();
    if is_service && now.is_down {
        return;
    }
    let (status, answer) = match now.proxy {
        Some(status) if is_service => (status, "<h1>Not now</h1>".into()),
        _ => now.answer(url, &asked, &token, &body),
    };
    let wait = if asked.ends_with("/refresh") { now.slow_refresh } else { Duration::ZERO };
    drop(now);
    sleep(wait);
    write_answer(&mut stream, status, &answer);
}

impl Fake {
    fn new() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let state = Arc::new(Mutex::new(State {
            sign_in_url: Some(url.clone()),
            pending: 0,
            poll: (200, "approved"),
            code_works_for: Duration::from_secs(300),
            number: 1,
            is_ended: false,
            is_down: false,
            proxy: None,
            slow_refresh: Duration::ZERO,
            refreshed: HashMap::new(),
            revoked: Vec::new(),
            asked: Vec::new(),
            labels: Vec::new(),
        }));
        let fake = Self { state: Arc::clone(&state), url: url.clone() };
        thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let (url, state) = (url.clone(), Arc::clone(&state));
                thread::spawn(move || handle(stream, &url, &state));
            }
        });
        fake
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap()
    }
}

#[test]
fn connects_after_someone_approves_it() {
    let (fake, home) = (Fake::new(), Home::new("approved"));
    fake.state().pending = 1;
    let out = home.login(&fake.url).works();
    assert!(out.contains(&format!("{}/auth/cli?code=ABCD-1234", fake.url)) && out.contains("the same code: ABCD-1234"), "{out}");
    assert!(out.contains("Connected to"), "{out}");
    let label = fake.state().labels[0].clone();
    assert!((1..=80).contains(&label.chars().count()), "{label}");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        assert_eq!(fs::metadata(home.0.join(".goaal")).unwrap().permissions().mode() & 0o777, 0o700);
        assert_eq!(fs::metadata(home.file()).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(fs::metadata(home.0.join(".goaal").join("online.lock")).unwrap().permissions().mode() & 0o777, 0o600);
    }
    assert!(home.run(&["list"]).works().contains("Online"));

    let status = home.run(&["auth", "status"]).works();
    assert!(status.contains(r#""signedIn": true"#) && status.contains(r#""connectedWith": "browser""#), "{status}");
    home.run(&["use", "local"]).works();
    assert!(home.saved().contains("refresh-1") && home.saved().contains(r#""use": "local""#));

    // Another sign-in takes its place, and the old one ends.
    fake.state().number = 5;
    home.login(&fake.url).works();
    assert_eq!(fake.state().revoked, ["refresh-1"]);
    assert!(home.saved().contains("refresh-5"));
}

#[test]
fn says_why_it_did_not_connect() {
    let (fake, home) = (Fake::new(), Home::new("not-approved"));
    for (poll, expected) in [
        ((410, "cli session expired"), "The code has ended"),
        ((404, "cli session not found"), "The code has ended"),
        ((409, "too many active cli sessions"), "too many connected computers"),
        ((403, "invalid poll secret"), "invalid poll secret"),
        ((200, "refused"), "refused in the web app"),
    ] {
        fake.state().poll = poll;
        let error = home.login(&fake.url).fails();
        assert!(error.contains(expected), "{error}");
    }
    // The service keeps saying "pending".
    fake.state().poll = (200, "pending");
    fake.state().code_works_for = Duration::from_secs(1);
    assert!(home.login(&fake.url).fails().contains("The code has ended"));
    assert!(!home.file().exists());
}

#[test]
fn refuses_a_sign_in_address_that_is_not_safe() {
    let (fake, home) = (Fake::new(), Home::new("unsafe"));
    for bad in ["http://auth.example.com", "https://auth.example.com/path", "file:///tmp", ""] {
        fake.state().sign_in_url = Some(bad.into());
        assert!(home.login(&fake.url).fails().contains("not safe"), "{bad}");
    }
    assert!(!home.file().exists());
    // The same in the file.
    fs::write(
        home.file(),
        format!(
            r#"{{"use":"cloud","server":"{}","session":{{"signInUrl":"http://auth.example.com","user":"u","accessToken":"a","refreshToken":"r","endsAt":1}}}}"#,
            fake.url
        ),
    )
    .unwrap();
    assert!(home.run(&["list"]).fails().contains("is damaged"));
}

#[test]
fn a_key_still_works() {
    let (fake, home) = (Fake::new(), Home::new("key"));
    let login = ["auth", "login", "--server", &fake.url];
    let login_with_key = ["auth", "login", "--key", "--server", &fake.url];
    for args in [&login[..], &login_with_key[..]] {
        home.run_with(args, "goaal_key\n").works();
        assert!(home.saved().contains(r#""key": "goaal_key""#));
        assert!(home.run(&["auth", "status"]).works().contains(r#""connectedWith": "key""#));
        assert!(home.run(&["list"]).works().contains("Online"));
        assert!(home.run(&["auth", "logout"]).works().contains("Forgot your key"));
        assert!(!home.file().exists());
    }
    assert!(home.run_with(&login, "goaal_wrong").fails().contains("doesn't work anymore"));
    // A script without its key fails at once.
    assert!(home.run_with(&login, "\n").fails().contains("That is not a key"));
    assert!(home.run(&login_with_key).fails().contains("That is not a key"));
    // This server has no sign-in service.
    fake.state().sign_in_url = None;
    assert!(home.run(&login).fails().contains("That is not a key"));
    assert!(!fake.state().asked.iter().any(|asked| asked.contains("/v1/")));

    // A file of Goaal 2.3.
    fs::write(home.file(), format!(r#"{{"use":"cloud","server":"{}","key":"goaal_key"}}"#, fake.url)).unwrap();
    assert!(home.run(&["list"]).works().contains("Online"));
    assert!(home.run(&["use", "local"]).is_ok);
    assert!(home.saved().contains(r#""key": "goaal_key""#));
}

#[test]
fn asks_for_new_tokens_in_time() {
    let (fake, home) = (Fake::new(), Home::new("refresh"));
    // Almost at its end.
    home.save(&fake.url, "usr_sam", 1, 30);
    home.run(&["list"]).works();
    assert!(home.saved().contains("access-2") && home.saved().contains("refresh-2"));
    home.run(&["list"]).works();
    assert_eq!(fake.state().refreshed.len(), 1);

    // It should still work, but the server says no. This one was asked again, once.
    home.save(&fake.url, "usr_sam", 2, 900);
    fake.state().number = 3;
    let text = home.saved().replace("refresh-2", "refresh-3");
    fs::write(home.file(), text).unwrap();
    fake.state().asked.clear();
    home.run(&["list"]).works();
    assert_eq!(fake.state().asked, ["POST /api/call", "POST /v1/token/refresh", "POST /api/call"]);
    assert!(home.saved().contains("refresh-4"));
}

#[test]
fn many_programs_use_each_refresh_token_once() {
    let (fake, home) = (Fake::new(), Home::new("together"));
    home.save(&fake.url, "usr_sam", 1, 10);
    fake.state().slow_refresh = Duration::from_millis(500);
    let children: Vec<Child> = (0..6).map(|_| home.start(&["list"], Stdio::null())).collect();
    for child in children {
        Said::from(child.wait_with_output().unwrap()).works();
    }
    assert_eq!(fake.state().refreshed, HashMap::from([("refresh-1".to_owned(), 1)]));
    assert!(home.saved().contains("refresh-2"));
}

#[test]
fn saves_new_tokens_when_it_is_stopped() {
    let (fake, home) = (Fake::new(), Home::new("stopped"));
    home.save(&fake.url, "usr_sam", 1, 10);
    fake.state().slow_refresh = Duration::from_secs(1);
    let is_asked = |number: u32| fake.state().refreshed.contains_key(&format!("refresh-{number}"));
    let mut child = home.start(&["list"], Stdio::null());
    wait_until("it did not ask for new tokens", || is_asked(1));
    child.kill().unwrap();
    child.wait().unwrap();
    wait_until("the new tokens were not saved", || home.saved().contains("refresh-2"));

    // Ctrl-C goes to all programs of a group.
    #[cfg(unix)]
    {
        home.save(&fake.url, "usr_sam", 2, 10);
        let mut command = home.command(&["list"]);
        std::os::unix::process::CommandExt::process_group(&mut command, 0);
        let mut child = command.stdin(Stdio::null()).spawn().unwrap();
        wait_until("it did not ask for new tokens", || is_asked(2));
        support::signal("-INT", &format!("-{}", child.id()));
        assert!(!child.wait().unwrap().success());
        wait_until("the new tokens were not saved", || home.saved().contains("refresh-3"));
    }
    home.run(&["list"]).works();
}

#[test]
fn saves_new_tokens_when_an_agent_leaves() {
    let (fake, home) = (Fake::new(), Home::new("leaves"));
    home.save(&fake.url, "usr_sam", 1, 900);
    let mut child = home.start(&["mcp"], Stdio::piped());
    let (mut stdin, mut stdout) = (child.stdin.take().unwrap(), BufReader::new(child.stdout.take().unwrap()));
    stdin.write_all(b"{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/call\",\"params\":{\"name\":\"claim_task\",\"arguments\":{}}}\n").unwrap();
    stdout.read_line(&mut String::new()).unwrap();
    // It hands the task back, for which it needs new tokens. That takes longer than the 3 seconds it has.
    home.save(&fake.url, "usr_sam", 1, 10);
    fake.state().slow_refresh = Duration::from_secs(5);
    drop(stdin);
    assert!(ends_within(&mut child, Duration::from_millis(4500)));
    assert!(home.saved().contains("refresh-1"));
    wait_until("the new tokens were not saved", || home.saved().contains("refresh-2"));
}

#[test]
fn keeps_the_sign_in_when_the_service_is_down() {
    let (fake, home) = (Fake::new(), Home::new("down"));
    home.save(&fake.url, "usr_sam", 1, -5);
    let before = home.saved();
    fake.state().is_down = true;
    assert!(home.run(&["list"]).fails().contains("Could not reach the sign-in service"));
    fake.state().is_down = false;
    // Also a 401 that does not come from the service itself.
    for status in [500, 503, 429, 401, 302] {
        fake.state().proxy = Some(status);
        let error = home.run(&["list"]).fails();
        assert!(error.contains(&format!("could not answer ({status})")), "{error}");
        assert_eq!(home.saved(), before);
    }
    // The access token still works for some seconds.
    home.save(&fake.url, "usr_sam", 1, 30);
    home.run(&["list"]).works();
    fake.state().proxy = None;
    home.run(&["list"]).works();
    assert!(home.saved().contains("refresh-2"));
}

#[test]
fn says_when_the_sign_in_has_ended() {
    let (fake, home) = (Fake::new(), Home::new("ended"));
    home.save(&fake.url, "usr_sam", 1, 900);
    fake.state().is_ended = true;
    assert!(home.run(&["list"]).fails().contains(NOT_CONNECTED));
    let status = home.run(&["auth", "status"]).works();
    assert!(status.contains(r#""signedIn": false"#) && status.contains(NOT_CONNECTED), "{status}");
    // Never the goals on this computer without a word.
    assert!(home.file().exists());
}

#[test]
fn signs_out() {
    let (fake, home) = (Fake::new(), Home::new("logout"));
    home.save(&fake.url, "usr_sam", 1, 900);
    let out = home.run(&["auth", "logout"]).works();
    assert!(out.contains("not connected anymore") && !out.contains("web app"), "{out}");
    assert_eq!(fake.state().revoked, ["refresh-1"]);
    assert!(!home.file().exists());

    home.save(&fake.url, "usr_sam", 1, 900);
    fake.state().is_down = true;
    let out = home.run(&["auth", "logout"]).works();
    assert!(out.contains("You can remove it in the web app"), "{out}");
    assert!(!home.file().exists());
    assert!(home.run(&["auth", "logout"]).works().contains("was not connected"));
}

#[test]
fn never_writes_old_tokens_back() {
    let (fake, home) = (Fake::new(), Home::new("changed"));
    fake.state().slow_refresh = Duration::from_secs(1);
    let refresh_while = |change: &dyn Fn()| {
        let count = fake.state().refreshed.values().sum::<u32>();
        let child = home.start(&["list"], Stdio::null());
        let end = Instant::now() + Duration::from_secs(20);
        while fake.state().refreshed.values().sum::<u32>() == count {
            assert!(Instant::now() < end, "it did not ask for new tokens");
            sleep(Duration::from_millis(10));
        }
        change();
        Said::from(child.wait_with_output().unwrap()).fails()
    };
    // As an older goaal does it, without the lock.
    home.save(&fake.url, "usr_sam", 1, 10);
    assert!(refresh_while(&|| fs::remove_file(home.file()).unwrap()).contains(NOT_CONNECTED));
    assert!(!home.file().exists());

    home.save(&fake.url, "usr_sam", 2, 10);
    assert!(refresh_while(&|| home.save(&fake.url, "usr_kim", 7, 900)).contains("connected in another way"));
    assert!(home.saved().contains("usr_kim") && home.saved().contains("refresh-7"));
}

#[test]
fn a_running_mcp_follows_the_file() {
    let (fake, home) = (Fake::new(), Home::new("mcp"));
    home.save(&fake.url, "usr_sam", 1, 900);
    let mut child = home.start(&["mcp"], Stdio::piped());
    let (mut stdin, mut stdout) = (child.stdin.take().unwrap(), BufReader::new(child.stdout.take().unwrap()));
    let mut ask = || {
        stdin.write_all(b"{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/list\"}\n").unwrap();
        let mut answer = String::new();
        stdout.read_line(&mut answer).unwrap();
        answer
    };
    assert!(ask().contains("result"));

    // Another program got new tokens.
    fake.state().number = 2;
    home.save(&fake.url, "usr_sam", 2, 900);
    assert!(ask().contains("result"));
    assert!(fake.state().refreshed.is_empty());

    // Signed out, and connected again with the same account.
    fs::remove_file(home.file()).unwrap();
    assert!(ask().contains(NOT_CONNECTED));
    home.save(&fake.url, "usr_sam", 2, 900);
    assert!(ask().contains("result"));
    // Never the goals of another account.
    home.save(&fake.url, "usr_kim", 2, 900);
    assert!(ask().contains("connected in another way"));
    drop(stdin);
    assert!(child.wait().unwrap().success());
}

#[test]
fn keeps_the_workspace_for_the_same_person_only() {
    let (fake, home) = (Fake::new(), Home::new("login-workspace"));
    let save = |user: &str, seconds: i128| {
        home.save(&fake.url, user, 1, seconds);
        let text = home.saved().replace(r#"{"use":"#, r#"{"workspace":{"id":"ws_1","name":"Team"},"use":"#);
        fs::write(home.file(), text).unwrap();
    };
    save("usr_sam", 900);
    assert!(home.login(&fake.url).works().contains(r#"It works in the workspace "Team""#));
    assert!(home.saved().contains("ws_1"));
    // New tokens change nothing else.
    save("usr_sam", 30);
    home.run(&["list"]).works();
    assert!(home.saved().contains("refresh-2") && home.saved().contains("ws_1"), "{}", home.saved());
    assert!(home.run(&["use", "local"]).works().contains("on this computer"));
    assert!(home.run(&["use", "cloud"]).works().contains(r#"the workspace "Team""#));
    assert!(home.run(&["auth", "status"]).works().contains(r#""name": "Team""#));

    // Another person, and another way to connect.
    fake.state().number = 1;
    save("usr_kim", 900);
    assert!(!home.login(&fake.url).works().contains("Team"));
    assert!(!home.saved().contains("ws_1"));
    save("usr_sam", 900);
    home.run_with(&["auth", "login", "--server", &fake.url], "goaal_key").works();
    assert!(!home.saved().contains("ws_1"));
    assert!(home.run(&["auth", "status"]).works().contains(r#""name": "Drafts""#));

    save("usr_sam", 900);
    home.run(&["auth", "logout"]).works();
    home.login(&fake.url).works();
    assert!(!home.saved().contains("ws_1"));
}

#[cfg(unix)]
#[test]
fn fails_clearly_when_home_is_empty() {
    let home = Home::new("no-home");
    let mut cmd = home.command(&["auth", "status"]);
    cmd.env("HOME", "");
    let said = Said::from(cmd.stdin(Stdio::null()).output().unwrap());
    let err = said.fails();
    assert!(err.contains("Could not determine your home folder (HOME is not set)."), "{err}");
}
