//! What the tests with a fake server share: a home folder of their own, never the real one, and small HTTP.
#![allow(dead_code, reason = "each test file uses a part of it")]
use std::fs;
use std::io::{BufRead as _, BufReader, Read as _, Write as _};
use std::net::TcpStream;
use std::path::PathBuf;
use std::process::{Child, Command, Output, Stdio};
use std::thread::sleep;
use std::time::{Duration, Instant, SystemTime};

const GOAAL: &str = env!("CARGO_BIN_EXE_goaal");

/// What the program sent.
pub struct Request {
    /// `METHOD path`.
    pub asked: String,
    pub token: String,
    /// The header Goaal-Workspace.
    pub workspace: Option<String>,
    pub body: String,
}

pub fn read_request(stream: TcpStream) -> (Request, TcpStream) {
    let mut input = BufReader::new(stream);
    let (mut first, mut token, mut workspace, mut length) = (String::new(), String::new(), None, 0);
    input.read_line(&mut first).unwrap();
    loop {
        let mut line = String::new();
        input.read_line(&mut line).unwrap();
        let Some((name, value)) = line.split_once(':') else { break };
        let value = value.trim();
        match name.to_lowercase().as_str() {
            "authorization" => token = value.trim_start_matches("Bearer ").to_owned(),
            "goaal-workspace" => workspace = Some(value.to_owned()),
            "content-length" => length = value.parse().unwrap(),
            _ => {}
        }
    }
    let mut body = vec![0; length];
    input.read_exact(&mut body).unwrap();
    let asked = first.rsplit_once(' ').map(|(asked, _)| asked.to_owned()).unwrap_or_default();
    (Request { asked, token, workspace, body: String::from_utf8(body).unwrap() }, input.into_inner())
}

pub fn write_answer(stream: &mut TcpStream, status: u16, answer: &str) {
    let _ = write!(stream, "HTTP/1.1 {status} x\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{answer}", answer.len());
}

/// The text of a field in JSON.
pub fn field(json: &str, name: &str) -> String {
    let start = json.find(&format!("\"{name}\":\"")).unwrap_or_else(|| panic!("no {name} in {json}")) + name.len() + 4;
    json[start..].split('"').next().unwrap().to_owned()
}

pub fn milliseconds() -> u128 {
    SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap().as_millis()
}

/// Waits until something is so. Fails after some seconds.
pub fn wait_until(what: &str, is_so: impl Fn() -> bool) {
    let end = Instant::now() + Duration::from_secs(20);
    while !is_so() {
        assert!(Instant::now() < end, "{what}");
        sleep(Duration::from_millis(10));
    }
}

/// True when the program ended within this time. Stops it otherwise.
pub fn ends_within(child: &mut Child, time: Duration) -> bool {
    let end = Instant::now() + time;
    while Instant::now() < end {
        if child.try_wait().unwrap().is_some() {
            return true;
        }
        sleep(Duration::from_millis(10));
    }
    child.kill().unwrap();
    child.wait().unwrap();
    false
}

/// Sends a signal, such as `-TERM`, to a program, or to a whole group of them with a `-` before its ID.
#[cfg(unix)]
pub fn signal(name: &str, whom: &str) {
    assert!(Command::new("kill").args([name, "--", whom]).status().unwrap().success());
}

/// A home folder for one test, with no goals in it.
pub struct Home(pub PathBuf);

impl Home {
    pub fn new(name: &str) -> Self {
        let folder = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join(format!("goaal-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(folder.join(".goaal")).unwrap();
        Self(folder)
    }

    pub fn file(&self) -> PathBuf {
        self.0.join(".goaal").join("online.json")
    }

    pub fn saved(&self) -> String {
        fs::read_to_string(self.file()).unwrap()
    }

    /// A sign-in with the tokens `access-<number>` and `refresh-<number>`, which ends after `seconds`.
    pub fn save(&self, url: &str, user: &str, number: u32, seconds: i128) {
        let ends_at = milliseconds() as i128 + seconds * 1000;
        let text = format!(
            r#"{{"use":"cloud","server":"{url}","session":{{"signInUrl":"{url}","user":"{user}","accessToken":"access-{number}","refreshToken":"refresh-{number}","endsAt":{ends_at}}}}}"#
        );
        // As the program does it: another one can be reading.
        let new = self.file().with_extension("test");
        fs::write(&new, text).unwrap();
        fs::rename(new, self.file()).unwrap();
    }

    pub fn command(&self, args: &[&str]) -> Command {
        let mut command = Command::new(GOAAL);
        command.args(args).env("HOME", &self.0).env("USERPROFILE", &self.0);
        for name in ["GOAAL_MODE", "GOAAL_DATA_DIR", "GOAAL_SERVER", "CLAUDE_CODE_SESSION_ID"] {
            command.env_remove(name);
        }
        command.stdout(Stdio::piped()).stderr(Stdio::piped());
        command
    }

    pub fn start(&self, args: &[&str], stdin: Stdio) -> Child {
        self.command(args).stdin(stdin).spawn().unwrap()
    }

    pub fn run(&self, args: &[&str]) -> Said {
        Said::from(self.start(args, Stdio::null()).wait_with_output().unwrap())
    }

    pub fn run_with(&self, args: &[&str], stdin: &str) -> Said {
        let mut child = self.start(args, Stdio::piped());
        child.stdin.take().unwrap().write_all(stdin.as_bytes()).unwrap();
        Said::from(child.wait_with_output().unwrap())
    }

    pub fn login(&self, url: &str) -> Said {
        self.run(&["auth", "login", "--no-open", "--server", url])
    }
}

impl Drop for Home {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[derive(Debug)]
pub struct Said {
    pub is_ok: bool,
    pub out: String,
    pub error: String,
}

impl Said {
    /// Also checks that no token was printed.
    pub fn from(output: Output) -> Self {
        let text = |bytes: Vec<u8>| String::from_utf8(bytes).unwrap();
        let said = Self { is_ok: output.status.success(), out: text(output.stdout), error: text(output.stderr) };
        for secret in ["access-", "refresh-", "poll-secret", "goaal_key"] {
            assert!(!said.out.contains(secret) && !said.error.contains(secret), "{said:?}");
        }
        said
    }

    pub fn works(self) -> String {
        assert!(self.is_ok, "{self:?}");
        self.out
    }

    pub fn fails(self) -> String {
        assert!(!self.is_ok, "{self:?}");
        self.error
    }
}
