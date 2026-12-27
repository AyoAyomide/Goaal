//! `goaal events`: prints what happens, one JSON event per line, until it is stopped.
use std::io::{self, Write as _};
use std::path::Path;
use std::time::Duration;

use goaal_base::Json;
use goaal_store::{Error, Result};
use hyper::Method;
use hyper::header::{CONTENT_TYPE, HeaderName};
use tokio::time::sleep;

use crate::client;
use crate::preview::{Running, Status, status};
use crate::serve::wait_for_end;

/// With `once`, returns after the first change of a file. Otherwise it goes on until Ctrl-C, also
/// when Goaal stops and starts again.
pub async fn listen_events(directory: Option<&Path>, once: bool) -> Result<()> {
    let Status::Running(running) = status(directory).await? else {
        return Err(Error::new("Goaal is not running. Start it with goaal first."));
    };
    tokio::select! {
        result = follow(directory, running, once) => result,
        () = wait_for_end() => Ok(()),
    }
}

async fn follow(directory: Option<&Path>, running: Running, once: bool) -> Result<()> {
    let mut running = Some(running);
    let mut cursor: Option<String> = None;
    let mut waiting = false;
    loop {
        let result = match &running {
            Some(running) => read(running.port, &mut cursor, &mut waiting, once).await,
            None => Err(Problem::Connection(Error::new("Goaal is not running."))),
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
        running = match status(directory).await? {
            Status::Running(running) => Some(running),
            Status::Stopped { .. } => None,
        };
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
    let mut answer = client::ask(port, Method::GET, "/api/events", &headers).await.map_err(Problem::Connection)?;
    let is_stream = answer.headers().get(CONTENT_TYPE).is_some_and(|kind| kind.as_bytes().starts_with(b"text/event-stream"));
    if !answer.status().is_success() || !is_stream {
        return Err(Problem::Connection(Error::new("Event stream unavailable. Restart Goaal to load the latest server.")));
    }
    *waiting = false;
    let mut waiting_bytes: Vec<u8> = Vec::new();
    while let Some(chunk) = client::next(&mut answer).await.map_err(Problem::Connection)? {
        waiting_bytes.extend_from_slice(&chunk);
        while let Some(end) = waiting_bytes.windows(2).position(|two| two == b"\n\n") {
            let frame: Vec<u8> = waiting_bytes.drain(..end + 2).collect();
            let frame = String::from_utf8_lossy(&frame);
            let data: Vec<&str> = frame.lines().filter_map(|line| line.strip_prefix("data: ")).collect();
            if data.is_empty() {
                continue;
            }
            let event: Json = data.join("\n").parse().map_err(|_| Problem::Connection(Error::new("The event stream is damaged.")))?;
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
