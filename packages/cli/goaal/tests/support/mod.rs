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
    /// The header Sec-WebSocket-Key, when opening a WebSocket.
    pub ws_key: Option<String>,
    /// The header Sec-WebSocket-Protocol.
    pub protocols: String,
    pub body: String,
}

pub fn read_request(stream: TcpStream) -> (Request, TcpStream) {
    let mut input = BufReader::new(stream);
    let (mut first, mut token, mut workspace, mut ws_key, mut protocols, mut length) = (String::new(), String::new(), None, None, String::new(), 0);
    input.read_line(&mut first).unwrap();
    loop {
        let mut line = String::new();
        input.read_line(&mut line).unwrap();
        let Some((name, value)) = line.split_once(':') else { break };
        let value = value.trim();
        match name.to_lowercase().as_str() {
            "authorization" => token = value.trim_start_matches("Bearer ").to_owned(),
            "goaal-workspace" => workspace = Some(value.to_owned()),
            "sec-websocket-key" => ws_key = Some(value.to_owned()),
            "sec-websocket-protocol" => value.clone_into(&mut protocols),
            "content-length" => length = value.parse().unwrap(),
            _ => {}
        }
    }
    let mut body = vec![0; length];
    input.read_exact(&mut body).unwrap();
    let asked = first.rsplit_once(' ').map(|(asked, _)| asked.to_owned()).unwrap_or_default();
    (Request { asked, token, workspace, ws_key, protocols, body: String::from_utf8(body).unwrap() }, input.into_inner())
}

/// Computes RFC 6455 `Sec-WebSocket-Accept` for test WebSocket servers.
pub fn ws_accept(key: &str) -> String {
    let input = format!("{key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11");
    let mut msg = input.into_bytes();
    let bit_len = (msg.len() as u64) * 8;
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());
    let (mut h0, mut h1, mut h2, mut h3, mut h4) = (0x6745_2301u32, 0xefcd_ab89u32, 0x98ba_dcfeu32, 0x1032_5476u32, 0xc3d2_e1f0u32);
    for chunk in msg.as_chunks::<64>().0 {
        let mut w = [0u32; 80];
        for (i, word) in chunk.as_chunks::<4>().0.iter().enumerate() {
            w[i] = u32::from_be_bytes(*word);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let (mut a, mut b, mut c, mut d, mut e) = (h0, h1, h2, h3, h4);
        for (i, &word) in w.iter().enumerate() {
            let (f, k) = match i {
                0..20 => ((b & c) | ((!b) & d), 0x5a82_7999),
                20..40 => (b ^ c ^ d, 0x6ed9_eba1),
                40..60 => ((b & c) | (b & d) | (c & d), 0x8f1b_bcdc),
                _ => (b ^ c ^ d, 0xca62_c1d6),
            };
            let temp = a.rotate_left(5).wrapping_add(f).wrapping_add(e).wrapping_add(k).wrapping_add(word);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }
        h0 = h0.wrapping_add(a);
        h1 = h1.wrapping_add(b);
        h2 = h2.wrapping_add(c);
        h3 = h3.wrapping_add(d);
        h4 = h4.wrapping_add(e);
    }
    let mut digest = [0u8; 20];
    for (slot, word) in digest.as_chunks_mut::<4>().0.iter_mut().zip([h0, h1, h2, h3, h4]) {
        *slot = word.to_be_bytes();
    }
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut encoded = String::with_capacity(28);
    for chunk in digest.chunks(3) {
        let n = (u32::from(chunk[0]) << 16) | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8) | u32::from(*chunk.get(2).unwrap_or(&0));
        encoded.push(TABLE[((n >> 18) & 63) as usize] as char);
        encoded.push(TABLE[((n >> 12) & 63) as usize] as char);
        encoded.push(if chunk.len() > 1 { TABLE[((n >> 6) & 63) as usize] as char } else { '=' });
        encoded.push(if chunk.len() > 2 { TABLE[(n & 63) as usize] as char } else { '=' });
    }
    encoded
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
