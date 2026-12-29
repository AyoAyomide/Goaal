//! `goaal events`: prints what happens, one JSON event per line, until it is stopped.
use std::io::{self, Write as _};
use std::path::Path;
use std::time::Duration;

use goaal_base::Json;
use hyper::Method;
use hyper::header::{CONTENT_TYPE, HeaderName};
use tokio::time::sleep;

use crate::server::{Server, running};
use crate::{Error, http};

/// With `once`, returns after the first change of a file. Otherwise it goes on until Ctrl-C, also
/// when Goaal stops and starts again.
pub async fn listen_events(directory: &Path, once: bool) -> Result<(), Error> {
    let server = running(directory).await?.ok_or("Goaal is not running. Start it with goaal first.")?;
    tokio::select! {
        result = follow(directory, server, once) => result,
        () = wait_for_end() => Ok(()),
    }
}

async fn follow(directory: &Path, server: Server, once: bool) -> Result<(), Error> {
    let mut server = Some(server);
    let mut cursor: Option<String> = None;
    let mut waiting = false;
    loop {
        let result = match &server {
            Some(server) => read(server.port, &mut cursor, &mut waiting, once).await,
            None => Err(Problem::Connection("Goaal is not running.".into())),
        };
        match result {
            Ok(true) => return Ok(()),
            Ok(false) => {}
            Err(Problem::Output(error)) => return Err(error),
            Err(Problem::Connection(error)) => {
                if !waiting {
                    eprintln!("{error} Waiting to reconnect…");
                }
                waiting = true;
            }
        }
        sleep(Duration::from_secs(1)).await;
        server = running(directory).await?;
    }
}

enum Problem {
    /// It may work later.
    Connection(Error),
    /// Nobody reads what is printed any more.
    Output(Error),
}

/// Prints the events of one connection. Whether that was all: false when the connection ended.
async fn read(port: u16, cursor: &mut Option<String>, waiting: &mut bool, once: bool) -> std::result::Result<bool, Problem> {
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
            let mut output = io::stdout().lock();
            writeln!(output, "{event}").and_then(|()| output.flush()).map_err(|error| Problem::Output(error.into()))?;
            *cursor = event["id"].as_str().map(str::to_owned);
            if once && event["type"] == "tick" {
                return Ok(true);
            }
        }
    }
    Ok(false)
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
