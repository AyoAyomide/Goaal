//! Goaal's sign-in service (packages/auth), as far as this program needs it: connecting this computer to an
//! account in the browser, new tokens, and signing out. online.rs keeps the tokens.
use std::io::{IsTerminal as _, stdin};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant, SystemTime};
use std::{env, fmt, fs};

use goaal_base::{Json, object};
use hyper::header::{ACCEPT, CONTENT_TYPE, USER_AGENT};
use hyper::{Method, Uri};
use tokio::time::{sleep, timeout};

use crate::app_commands::open_in_browser;
use crate::output::{plain, print};
use crate::{Error, VERSION, http};

/// Two of these must fit in the minute in which the service repeats a lost answer. See `refresh`.
const LONGEST_ANSWER: Duration = Duration::from_secs(20);
const BETWEEN_ASKS: Duration = Duration::from_secs(3);
/// The service keeps no more of it.
const LONGEST_NAME: usize = 80;
const MINUTE: i64 = 60_000;

const UNREADABLE: &str = "The sign-in service gave an answer that this version of goaal can't read.";
const TOO_LATE: &str = "The code has ended before this computer was connected. For a new one, run: goaal auth login";

/// This computer's sign-in. It has no `Debug`, so that the tokens can't end up in a log by accident.
#[derive(Clone)]
pub struct Session {
    /// The address of the sign-in service.
    pub service: Uri,
    /// Whose goals these are.
    pub user: String,
    pub access_token: String,
    /// Works once: using it gives the next one.
    pub refresh_token: String,
    /// When the access token ends, in milliseconds since 1970.
    pub ends_at: i64,
}

pub enum Problem {
    /// The service said no, with this status and reason.
    Refused(u16, String),
    /// No answer, or none that says anything about the sign-in. It may work later.
    Later(String),
}

impl fmt::Display for Problem {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Refused(status, reason) => write!(out, "The sign-in service said no: {reason} ({status})."),
            Self::Later(text) => out.write_str(text),
        }
    }
}

/// Milliseconds since 1970.
pub fn now() -> i64 {
    SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map_or(0, |time| i64::try_from(time.as_millis()).unwrap_or(i64::MAX))
}

/// Something that can be sent as a token.
pub fn is_token(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_graphic())
}

async fn ask(service: &Uri, path: &str, body: &Json) -> Result<Json, Problem> {
    let agent = format!("goaal/{VERSION}");
    let headers = [(CONTENT_TYPE, "application/json"), (ACCEPT, "application/json"), (USER_AGENT, agent.as_str())];
    let asked = async {
        let answer = http::ask_online(service, Method::POST, path, &headers, body.to_string()).await?;
        Ok::<_, Error>((answer.status().as_u16(), http::text(answer, http::SMALL_MAX_BYTES).await?))
    };
    let name = service.host().unwrap_or_default();
    let (status, answer) = timeout(LONGEST_ANSWER, asked)
        .await
        .map_err(|_| Problem::Later(format!("The sign-in service {name} did not answer in time.")))?
        .map_err(|error| Problem::Later(format!("Could not reach the sign-in service {name}: {error}")))?;
    let mut answer: Json = answer.parse().unwrap_or_default();
    match status {
        200 if answer["success"].is_truthy() => Ok(answer.remove("data").unwrap_or_default()),
        // Only the service itself can say no. A proxy in between, or too many requests, says nothing about the sign-in.
        400..500 if status != 429 && answer["success"].as_bool() == Some(false) => {
            Err(Problem::Refused(status, plain(answer["data"]["errors"].as_str().unwrap_or("no reason given"))))
        }
        _ => Err(Problem::Later(format!("The sign-in service {name} could not answer ({status})."))),
    }
}

/// The tokens in an answer. `asked_at`: when it was asked, because the time that they work starts after that.
fn session(service: &Uri, answer: &Json, asked_at: i64) -> Result<Session, Problem> {
    let token = |name: &str| answer[name].as_str().filter(|token| is_token(token)).map(str::to_owned);
    let session = || {
        Some(Session {
            service: service.clone(),
            user: answer["user"]["id"].as_str().filter(|user| is_token(user))?.to_owned(),
            access_token: token("accessToken")?,
            refresh_token: token("refreshToken")?,
            ends_at: asked_at.saturating_add(answer["expiresIn"].as_integer()?.saturating_mul(1000)),
        })
    };
    session().ok_or_else(|| Problem::Later(UNREADABLE.into()))
}

/// New tokens. The old refresh token has been used after this, so save the new ones before anything else.
pub async fn refresh(old: &Session) -> Result<Session, Problem> {
    let body = object! { "refreshToken": &old.refresh_token };
    let asked_at = now();
    let answer = match ask(&old.service, "/v1/token/refresh", &body).await {
        // It may have worked, with an answer that got lost. For a minute, the service gives the same answer again.
        // Later, the old token would end the sign-in.
        Err(Problem::Later(_)) => ask(&old.service, "/v1/token/refresh", &body).await?,
        answer => answer?,
    };
    session(&old.service, &answer, asked_at)
}

/// Signs this computer out at the service.
pub async fn revoke(session: &Session) -> Result<(), Problem> {
    ask(&session.service, "/v1/token/revoke", &object! { "refreshToken": &session.refresh_token }).await.map(drop)
}

/// What the person sees in the web app, such as "Sam's Mac".
fn computer_name() -> String {
    let name = if cfg!(target_os = "macos") {
        let output = Command::new("/usr/sbin/scutil").args(["--get", "ComputerName"]).stdin(Stdio::null()).stderr(Stdio::null()).output();
        output.ok().map(|output| String::from_utf8_lossy(&output.stdout).into_owned())
    } else if cfg!(windows) {
        env::var("COMPUTERNAME").ok()
    } else {
        fs::read_to_string("/proc/sys/kernel/hostname").ok()
    };
    short_name(&name.unwrap_or_default())
}

fn short_name(name: &str) -> String {
    let name: String = plain(name).trim().chars().take(LONGEST_NAME).collect();
    if name.is_empty() { "A computer with goaal".into() } else { name }
}

/// A web page. The system would also start programs for other kinds of addresses.
/// When the sign-in service is a remote HTTPS server, require `https://` and reject loopback hosts.
fn page(text: &str, require_remote_https: bool) -> Option<Uri> {
    text.parse().ok().filter(|page: &Uri| {
        let allowed = if require_remote_https { http::is_remote_https(page) } else { http::is_safe(page) };
        let no_userinfo = page.authority().is_some_and(|authority| !authority.as_str().contains('@'));
        allowed && no_userinfo && is_token(text)
    })
}

/// Connects this computer to the account of the person who approves it in the browser.
pub async fn connect(service: &Uri, may_open: bool) -> Result<Session, Error> {
    let started = ask(service, "/v1/cli/start", &object! { "label": computer_name() }).await.map_err(|problem| problem.to_string())?;
    let text = |name: &str| started[name].as_str().filter(|text| !text.is_empty());
    let (Some(id), Some(code), Some(secret), Some(ends_at)) = (text("sessionId"), text("userCode"), text("pollSecret"), started["expiresAt"].as_integer())
    else {
        return Err(UNREADABLE.into());
    };
    let page = text("authorizeUrl").and_then(|url| page(url, http::is_remote_https(service))).ok_or(UNREADABLE)?;
    // When the clock of this computer is wrong, this makes no sense. The service still says when it is too late.
    let left = Some(ends_at.saturating_sub(now())).filter(|left| (1..=60 * MINUTE).contains(left)).unwrap_or(5 * MINUTE);
    let end = Instant::now() + Duration::from_millis(left.unsigned_abs());

    print(&format!("To connect this computer to your account, open this page:\n\n  {page}\n"))?;
    print(&format!("Check that the page shows the same code: {}", plain(code)))?;
    print("Waiting until you approve it there. Press Ctrl+C to stop.")?;
    if may_open && stdin().is_terminal() && open_in_browser(&page.to_string()).is_err() {
        eprintln!("Could not open a browser. Open the page yourself.");
    }

    let body = object! { "sessionId": id, "pollSecret": secret };
    loop {
        sleep(BETWEEN_ASKS).await;
        let asked_at = now();
        let problem = match ask(service, "/v1/cli/poll", &body).await {
            Ok(answer) if answer["status"] == "approved" => return session(service, &answer, asked_at).map_err(|problem| problem.to_string().into()),
            Ok(answer) if answer["status"] == "pending" => None,
            Ok(_) => return Err("This computer was refused in the web app. Nothing has changed.".into()),
            Err(Problem::Refused(404 | 410, _)) => return Err(TOO_LATE.into()),
            Err(Problem::Refused(409, _)) => {
                return Err("Your account has too many connected computers. Remove one in the web app. Then run: goaal auth login".into());
            }
            Err(problem @ Problem::Refused(..)) => return Err(problem.to_string().into()),
            // Such as a moment without internet.
            Err(Problem::Later(problem)) => Some(problem),
        };
        if Instant::now() >= end {
            return Err(problem.unwrap_or_else(|| TOO_LATE.to_owned()).into());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opens_only_web_pages() {
        for good in ["https://goaal.app/auth/cli?code=ABCD-1234", "http://127.0.0.1:4317/auth/cli?code=ABCD-1234"] {
            assert_eq!(page(good, false).unwrap().to_string(), good);
        }
        assert_eq!(page("https://goaal.app/auth/cli?code=ABCD-1234", true).unwrap().to_string(), "https://goaal.app/auth/cli?code=ABCD-1234");
        for bad in [
            "http://127.0.0.1:4317/auth/cli?code=ABCD-1234",
            "https://127.0.0.1:8443/auth/cli?code=ABCD-1234",
            "https://localhost:8443/auth/cli?code=ABCD-1234",
            "https://[::1]:8443/auth/cli?code=ABCD-1234",
            "http://goaal.app/auth/cli?code=ABCD-1234",
            "https://user@goaal.app/auth/cli",
        ] {
            assert!(page(bad, true).is_none(), "{bad}");
        }
        for bad in ["", "file:///etc/passwd", "http://goaal.app/", "javascript:alert(1)", "/auth/cli", "https://goaal.app/\u{202e}x", "-a Calculator"] {
            assert!(page(bad, false).is_none(), "{bad}");
        }
    }

    #[test]
    fn names_the_computer_shortly() {
        assert_eq!(short_name("Sam\u{2019}s Mac\n"), "Sam\u{2019}s Mac");
        assert_eq!(short_name(&"é".repeat(100)).chars().count(), 80);
        assert_eq!(short_name(" \n"), "A computer with goaal");
        assert!(!computer_name().is_empty());
    }
}
