//! `goaal events` and `goaal wait`: push-based notifications for bots and waiting agents.
//! Uses local `/api/events` SSE or online `/api/news` WebSockets (zero polling).
use std::future::poll_fn;
use std::io::{self, Write as _};
use std::path::Path;
use std::pin::Pin;
use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::prelude::BASE64_STANDARD;
use goaal_base::{Json, Object, object, random_uuid};
use hyper::Method;
use hyper::header::{CONTENT_TYPE, HeaderName};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::TcpStream;
use tokio::time::{sleep, timeout};
use tokio_rustls::TlsConnector;
use tokio_rustls::rustls::pki_types::ServerName;

use crate::online::{Online, may_work_later};
use crate::server::{self, Place, Server, running};
use crate::{Error, http};

const LONGEST_HANDSHAKE: Duration = Duration::from_secs(15);
/// A socket that is silent for this long gets a ping.
const BETWEEN_PINGS: Duration = Duration::from_secs(60);
const LONGEST_PONG: Duration = Duration::from_secs(15);

/// With `once`, returns after the first matching event (or `tick` when `types` is empty).
/// Otherwise it goes on until Ctrl-C, also when Goaal stops and starts again.
pub async fn listen_events(directory: &Path, once: bool, types: &[String]) -> Result<(), Error> {
    let server = running(directory).await?.ok_or("Goaal is not running. Start it with goaal first.")?;
    tokio::select! {
        result = follow(directory, server, once, types) => result,
        () = wait_for_end() => Ok(()),
    }
}

async fn follow(directory: &Path, mut server: Server, once: bool, types: &[String]) -> Result<(), Error> {
    let mut cursor: Option<String> = None;
    let mut waiting = false;
    loop {
        match read_sse(server.port, &mut cursor, &mut waiting, |event| {
            let kind = event["type"].as_str().unwrap_or("");
            if !types.is_empty() && !types.iter().any(|wanted| wanted == kind) {
                return Ok(false);
            }
            let mut out = io::stdout().lock();
            writeln!(out, "{event}").and_then(|()| out.flush()).map_err(Problem::Output)?;
            Ok(once && (if types.is_empty() { kind == "tick" } else { true }))
        })
        .await
        {
            Ok(true) => return Ok(()),
            Ok(false) => {}
            Err(Problem::Output(error)) => return Err(error.into()),
            Err(Problem::Connection(error)) => {
                if !waiting {
                    eprintln!("{error} Waiting to reconnect…");
                }
                waiting = true;
            }
        }
        sleep(Duration::from_secs(1)).await;
        server = match running(directory).await? {
            Some(next) => next,
            None => continue,
        };
    }
}

enum Problem {
    /// It may work later.
    Connection(Error),
    /// Nobody reads what is printed any more.
    Output(io::Error),
}

/// Streams SSE events from `/api/events`. Returns `Ok(true)` when `on_event` signals to stop.
async fn read_sse<F>(port: u16, cursor: &mut Option<String>, waiting: &mut bool, mut on_event: F) -> Result<bool, Problem>
where
    F: FnMut(&Json) -> Result<bool, Problem>,
{
    let headers: Vec<(HeaderName, &str)> = cursor.iter().map(|cursor| (HeaderName::from_static("last-event-id"), cursor.as_str())).collect();
    let mut answer = http::ask(port, Method::GET, "/api/events", &headers, "").await.map_err(Problem::Connection)?;
    let is_stream = answer.headers().get(CONTENT_TYPE).is_some_and(|kind| kind.as_bytes().starts_with(b"text/event-stream"));
    if !answer.status().is_success() || !is_stream {
        return Err(Problem::Connection("Event stream unavailable. Restart Goaal to load the latest server.".into()));
    }
    *waiting = false;
    let mut waiting_bytes: Vec<u8> = Vec::new();
    while let Some(chunk) = http::next(&mut answer).await.map_err(Problem::Connection)? {
        waiting_bytes.extend_from_slice(&chunk);
        while let Some(end) = waiting_bytes.windows(2).position(|two| two == b"\n\n") {
            let frame: Vec<u8> = waiting_bytes.drain(..end + 2).collect();
            let frame = String::from_utf8_lossy(&frame);
            let data: Vec<&str> = frame.lines().filter_map(|line| line.strip_prefix("data: ")).collect();
            if data.is_empty() {
                continue;
            }
            let event: Json = data.join("\n").parse().map_err(|_| Problem::Connection("The event stream is damaged.".into()))?;
            *cursor = event["id"].as_str().map(str::to_owned);
            if on_event(&event)? {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum WaitState {
    AnyDone,
    Complete,
    Review,
}

impl WaitState {
    pub fn parse(raw: Option<&str>) -> Result<Self, Error> {
        match raw.map(str::trim).filter(|value| !value.is_empty()) {
            None => Ok(Self::AnyDone),
            Some("complete") => Ok(Self::Complete),
            Some("review") => Ok(Self::Review),
            Some(other) => Err(format!("Unknown state \"{other}\". Use complete or review.").into()),
        }
    }

    fn matches(self, state: &str) -> bool {
        match self {
            Self::AnyDone | Self::Review => matches!(state, "complete" | "review"),
            Self::Complete => state == "complete",
        }
    }
}

fn compact_task(work: &Json) -> (String, Option<String>, String, Json) {
    let task_id = work["task"]["taskId"].as_str().unwrap_or_default().to_owned();
    let short_id = work["task"]["shortId"].as_str().map(str::to_owned);
    let state = work["task"]["state"].as_str().unwrap_or("open").to_owned();
    let mut out = Object::new();
    out.set("taskId", &task_id);
    if let Some(short) = &short_id {
        out.set("shortId", short);
    }
    out.set("title", work["task"]["title"].as_str().unwrap_or(""));
    out.set("state", &state);
    if let Some(summary) = work["progress"]["summary"].as_str().filter(|s| !s.is_empty() && *s != "Work has not started.") {
        out.set("summary", summary);
    }
    (task_id, short_id, state, Json::Object(out))
}

async fn check_task(place: &Place, task_arg: &str) -> Result<(String, Option<String>, String, Json), Error> {
    let ids = Json::List(vec![Json::from(task_arg)]);
    let (result, _) = server::call(place, "get_task_work", &object! { "taskId": task_arg }, ids).await?;
    Ok(compact_task(&result?))
}

/// Waits on push events until `task_arg` reaches `wanted` (`complete` or `review`), printing one
/// compact JSON line. Uses `/api/events` locally or `/api/news` WebSocket online (zero polling).
pub async fn wait_for_task(place: &Place, task_arg: &str, wanted: WaitState, timeout_secs: Option<u64>) -> Result<Json, Error> {
    let (task_id, short_id, state, compact) = check_task(place, task_arg).await?;
    if wanted.matches(&state) {
        return Ok(compact);
    }
    // One that is too far away to count is no limit.
    let deadline = timeout_secs.and_then(|secs| Instant::now().checked_add(Duration::from_secs(secs)));
    let runner = async {
        match &place.online {
            None => wait_local(place, &task_id, short_id.as_deref(), wanted).await,
            Some(online) => wait_online(place, online, &task_id, wanted).await,
        }
    };
    let future = async {
        tokio::select! {
            result = runner => result,
            () = wait_for_end() => Err("Stopped waiting.".into()),
        }
    };
    match deadline {
        Some(until) => {
            let remaining = until.saturating_duration_since(Instant::now());
            timeout(remaining, future).await.map_err(|_| format!("Timed out waiting for task {task_arg}."))?
        }
        None => future.await,
    }
}

async fn wait_local(place: &Place, task_id: &str, short_id: Option<&str>, wanted: WaitState) -> Result<Json, Error> {
    let mut cursor: Option<String> = None;
    let mut waiting = false;
    loop {
        let Some(server) = running(&place.directory).await? else {
            sleep(Duration::from_secs(1)).await;
            continue;
        };
        let mut should_check = false;
        let outcome = read_sse(server.port, &mut cursor, &mut waiting, |event| {
            let kind = event["type"].as_str().unwrap_or("");
            let is_match = match kind {
                "task.completed" | "task.review" => {
                    event["taskId"].as_str() == Some(task_id) || short_id.is_some_and(|short| event["shortId"].as_str() == Some(short))
                }
                "tick" => event["file"].as_str() == Some("workspace.json"),
                // `ready`: from now on no change is missed, but there may have been one before.
                "ready" | "reset" => true,
                _ => false,
            };
            if is_match {
                should_check = true;
                return Ok(true);
            }
            Ok(false)
        })
        .await;
        if matches!(outcome, Ok(true)) && should_check {
            let (_, _, state, compact) = check_task(place, task_id).await?;
            if wanted.matches(&state) {
                return Ok(compact);
            }
            continue;
        }
        if matches!(outcome, Err(Problem::Connection(_)) | Ok(false)) {
            sleep(Duration::from_secs(1)).await;
        }
    }
}

async fn wait_online(place: &Place, online: &Online, task_id: &str, wanted: WaitState) -> Result<Json, Error> {
    let mut retry = Duration::from_secs(1);
    let mut refused: Option<String> = None;
    loop {
        match watch_news_socket(place, online, task_id, wanted, &mut refused).await {
            Ok(Some(compact)) => return Ok(compact),
            Ok(None) | Err(_) => {
                sleep(retry).await;
                retry = (retry * 2).min(Duration::from_secs(30));
                // The change may have come in between. This also says why the socket ended, such as a task that is gone.
                match check_task(place, task_id).await {
                    Ok((_, _, state, compact)) if wanted.matches(&state) => return Ok(compact),
                    Ok(_) => {}
                    Err(error) if may_work_later(&error) => {}
                    Err(error) => return Err(error),
                }
            }
        }
    }
}

/// Opens an RFC 6455 WebSocket to `/api/news` with the user's key or sign-in, and wakes on goal changes.
/// `refused`: the token that the server did not accept, so that the next try asks for a new one.
async fn watch_news_socket(place: &Place, online: &Online, task_id: &str, wanted: WaitState, refused: &mut Option<String>) -> Result<Option<Json>, Error> {
    let token = online.socket_token(refused.take().as_deref()).await?;
    let workspace = online.workspace.as_ref().map(|workspace| workspace.id.as_str());
    let uri = online.uri();
    let authority = uri.authority().ok_or("The address has no name.")?;
    let is_secure = uri.scheme_str() != Some("http");
    let host = authority.host().trim_matches(['[', ']']).to_owned();
    let port = authority.port_u16().unwrap_or(if is_secure { 443 } else { 80 });
    let tcp = timeout(Duration::from_secs(15), TcpStream::connect((host.as_str(), port))).await??;
    if is_secure {
        let connector = TlsConnector::from(Arc::new(http::tls()?));
        let tls = timeout(Duration::from_secs(15), connector.connect(ServerName::try_from(host)?, tcp)).await??;
        read_news_frames(tls, authority.as_str(), (&token, workspace), place, task_id, wanted, refused).await
    } else {
        read_news_frames(tcp, authority.as_str(), (&token, workspace), place, task_id, wanted, refused).await
    }
}

async fn read_exact<S: AsyncRead + Unpin>(stream: &mut S, buf: &mut [u8]) -> io::Result<()> {
    let mut filled = 0;
    while filled < buf.len() {
        let n = poll_fn(|cx| {
            let mut rb = ReadBuf::new(&mut buf[filled..]);
            match Pin::new(&mut *stream).poll_read(cx, &mut rb) {
                std::task::Poll::Ready(Ok(())) => std::task::Poll::Ready(Ok(rb.filled().len())),
                std::task::Poll::Ready(Err(err)) => std::task::Poll::Ready(Err(err)),
                std::task::Poll::Pending => std::task::Poll::Pending,
            }
        })
        .await?;
        if n == 0 {
            return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "closed"));
        }
        filled += n;
    }
    Ok(())
}

async fn write_all<S: AsyncWrite + Unpin>(stream: &mut S, buf: &[u8]) -> io::Result<()> {
    let mut written = 0;
    while written < buf.len() {
        let n = poll_fn(|cx| Pin::new(&mut *stream).poll_write(cx, &buf[written..])).await?;
        if n == 0 {
            return Err(io::Error::new(io::ErrorKind::WriteZero, "closed"));
        }
        written += n;
    }
    poll_fn(|cx| Pin::new(&mut *stream).poll_flush(cx)).await
}

async fn read_news_frames<S>(
    mut stream: S,
    host: &str,
    (key, workspace): (&str, Option<&str>),
    place: &Place,
    task_id: &str,
    wanted: WaitState,
    refused: &mut Option<String>,
) -> Result<Option<Json>, Error>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let ws_key = BASE64_STANDARD.encode(random_uuid().as_bytes().get(..16).unwrap_or(b"goaal-wait-12345"));
    // `Workspace::new` lets only IDs through that can be in a header.
    let workspace = workspace.map(|id| format!("Goaal-Workspace: {id}\r\n")).unwrap_or_default();
    let handshake = format!(
        "GET /api/news HTTP/1.1\r\nHost: {host}\r\n{workspace}Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {ws_key}\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: goaal-v1, goaal-auth.{key}\r\n\r\n"
    );
    let header_buf = timeout(LONGEST_HANDSHAKE, async {
        write_all(&mut stream, handshake.as_bytes()).await?;
        let mut header_buf = Vec::new();
        let mut byte = [0u8; 1];
        while !header_buf.ends_with(b"\r\n\r\n") && header_buf.len() <= 8192 {
            read_exact(&mut stream, &mut byte).await?;
            header_buf.push(byte[0]);
        }
        Ok::<_, io::Error>(header_buf)
    })
    .await??;
    let header_text = String::from_utf8_lossy(&header_buf);
    if !header_text.starts_with("HTTP/1.1 101") {
        if header_text.starts_with("HTTP/1.1 401") {
            *refused = Some(key.to_owned());
        }
        return Err("News socket refused.".into());
    }

    let mut last_goals: Option<i64> = None;
    let mut asked_for_pong = false;
    loop {
        let longest = if asked_for_pong { LONGEST_PONG } else { BETWEEN_PINGS };
        let frame = match timeout(longest, read_ws_frame(&mut stream)).await {
            Ok(Ok(Some(frame))) => frame,
            Ok(Ok(None) | Err(_)) => return Ok(None),
            // The connection is gone, and nobody said so.
            Err(_) if asked_for_pong => return Ok(None),
            Err(_) => {
                // Keep-alive ping matching server's ping/pong protocol.
                write_ws_text(&mut stream, "ping").await?;
                asked_for_pong = true;
                continue;
            }
        };
        asked_for_pong = false;
        let (opcode, payload) = frame;
        if opcode == 8 {
            return Ok(None);
        }
        if opcode == 9 {
            write_ws_pong(&mut stream, &payload).await?;
            continue;
        }
        if opcode != 1 {
            continue;
        }
        let text = String::from_utf8_lossy(&payload);
        if text == "pong" {
            continue;
        }
        let Ok(news) = text.parse::<Json>() else { continue };
        let Some(goals) = news["goals"].as_integer() else { continue };
        // Also after the first message: there may have been a change before the socket was open.
        if last_goals != Some(goals) {
            last_goals = Some(goals);
            let (_, _, state, compact) = check_task(place, task_id).await?;
            if wanted.matches(&state) {
                return Ok(Some(compact));
            }
        }
    }
}

async fn read_ws_frame<S: AsyncRead + Unpin>(stream: &mut S) -> io::Result<Option<(u8, Vec<u8>)>> {
    let mut head = [0u8; 2];
    if read_exact(stream, &mut head).await.is_err() {
        return Ok(None);
    }
    let opcode = head[0] & 0x0f;
    let masked = (head[1] & 0x80) != 0;
    let len_code = head[1] & 0x7f;
    let len = match len_code {
        0..=125 => usize::from(len_code),
        126 => {
            let mut ext = [0u8; 2];
            read_exact(stream, &mut ext).await?;
            usize::from(u16::from_be_bytes(ext))
        }
        _ => {
            let mut ext = [0u8; 8];
            read_exact(stream, &mut ext).await?;
            usize::try_from(u64::from_be_bytes(ext)).unwrap_or(0)
        }
    };
    if len > 1024 * 1024 {
        return Ok(None);
    }
    let mut mask = [0u8; 4];
    if masked {
        read_exact(stream, &mut mask).await?;
    }
    let mut payload = vec![0u8; len];
    read_exact(stream, &mut payload).await?;
    if masked {
        for (i, b) in payload.iter_mut().enumerate() {
            *b ^= mask[i % 4];
        }
    }
    Ok(Some((opcode, payload)))
}

async fn write_ws_masked<S: AsyncWrite + Unpin>(stream: &mut S, opcode: u8, payload: &[u8]) -> io::Result<()> {
    let mask = [0x37u8, 0xfa, 0x21, 0x3d];
    let mut frame = Vec::with_capacity(6 + payload.len());
    frame.push(0x80 | (opcode & 0x0f));
    frame.push(0x80 | (payload.len().min(125) as u8));
    frame.extend_from_slice(&mask);
    for (i, b) in payload.iter().take(125).enumerate() {
        frame.push(*b ^ mask[i % 4]);
    }
    write_all(stream, &frame).await
}

async fn write_ws_text<S: AsyncWrite + Unpin>(stream: &mut S, text: &str) -> io::Result<()> {
    write_ws_masked(stream, 1, text.as_bytes()).await
}

async fn write_ws_pong<S: AsyncWrite + Unpin>(stream: &mut S, payload: &[u8]) -> io::Result<()> {
    write_ws_masked(stream, 10, payload).await
}

/// Ctrl-C, or the system or another program asks this one to end.
async fn wait_for_end() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        if let Ok(mut terminate) = signal(SignalKind::terminate()) {
            tokio::select! {
                _ = terminate.recv() => {}
                _ = tokio::signal::ctrl_c() => {}
            }
            return;
        }
    }
    let _ = tokio::signal::ctrl_c().await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_wait_states() {
        assert!(WaitState::parse(None).unwrap().matches("complete"));
        assert!(WaitState::parse(None).unwrap().matches("review"));
        assert!(!WaitState::parse(None).unwrap().matches("open"));
        assert!(WaitState::parse(Some("complete")).unwrap().matches("complete"));
        assert!(!WaitState::parse(Some("complete")).unwrap().matches("review"));
        assert!(WaitState::parse(Some("review")).unwrap().matches("review"));
        assert!(WaitState::parse(Some("review")).unwrap().matches("complete"));
        assert!(WaitState::parse(Some("invalid")).is_err());
    }
}
