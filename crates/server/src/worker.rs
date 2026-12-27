//! The background app itself: a program without a window that serves the web app and its API, and
//! keeps shared goals in sync. `start` in preview.rs runs it. Its stdout is a pipe to that program, and
//! closes after the start, so nothing here may print to it. stderr is preview.log.
use std::io::{self, BufRead as _, Write as _};
use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::Arc;
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

use goaal_base::{Json, object, time};
use goaal_store::{Error, Result};
use tokio::sync::oneshot;

use crate::app::{App, Control};
use crate::serve::{listen, run, wait_for_end};

/// Runs until it is asked to stop. `version` is what it tells the web app and other versions.
pub fn run_worker(version: &'static str) -> ExitCode {
    detach();
    match work(version) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            say(&object! { "type": "error", "error": error.message });
            ExitCode::FAILURE
        }
    }
}

/// Closing the terminal, or Ctrl-C in it, must not end the background app.
fn detach() {
    #[cfg(unix)]
    {
        use rustix::process::{Resource, Rlimit, getrlimit, setrlimit, setsid};
        let _ = setsid();
        // macOS allows a program 256 open files, and every open page takes one. Node asks for more too.
        let limit = getrlimit(Resource::Nofile);
        let most = limit.maximum.map_or(10_240, |most| most.min(10_240));
        if limit.current.is_some_and(|current| current < most) {
            let _ = setrlimit(Resource::Nofile, Rlimit { current: Some(most), maximum: limit.maximum });
        }
    }
}

fn say(message: &Json) {
    let mut output = io::stdout().lock();
    let _ = writeln!(output, "{message}").and_then(|()| output.flush());
}

fn work(version: &'static str) -> Result<()> {
    let (first, config) = mpsc::channel();
    let (committed, commit) = oneshot::channel();
    thread::spawn(move || {
        let mut lines = io::stdin().lock().lines();
        let _ = first.send(lines.next().and_then(io::Result::ok).unwrap_or_default());
        let is_committed = lines.next().and_then(io::Result::ok).and_then(|line| line.parse::<Json>().ok()).is_some_and(|line| line["type"] == "commit");
        let _ = committed.send(is_committed);
        if !is_committed {
            // The program that started this one is gone. Normally the server stops by itself now.
            thread::sleep(Duration::from_secs(5));
            std::process::exit(1);
        }
    });
    let config: Json = config.recv().unwrap_or_default().parse()?;
    let (Some(directory), Some(token)) = (config["directory"].as_str().map(PathBuf::from), config["token"].as_str()) else {
        return Err(Error::new("The background app is started with goaal start."));
    };
    let port = config["port"].as_integer().and_then(|port| u16::try_from(port).ok()).unwrap_or_default();

    // Few threads: they only read small files.
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().max_blocking_threads(4).build()?;
    runtime.block_on(async {
        let listener = listen(port).await.map_err(|error| match error.kind() {
            io::ErrorKind::AddrInUse => {
                Error::new(format!("Port {port} is already in use. Try goaal start --port {}.", if port < 65535 { port + 1 } else { crate::DEFAULT_PORT }))
            }
            _ => error.into(),
        })?;
        let port = listener.local_addr()?.port();
        let state = object! {
            "pid": std::process::id(), "port": u32::from(port), "directory": directory.to_string_lossy().into_owned(), "startedAt": time::now_iso(),
        };
        let app = Arc::new(App::new(&directory, port, version, Some(Control { token: token.to_owned(), state: state.clone() }))?);
        let stopping = Arc::clone(&app);
        tokio::spawn(async move {
            // Only a start that was completed may change shared goals.
            if commit.await.unwrap_or(false) {
                stopping.sharing.watch();
                let sharing = Arc::clone(&stopping.sharing);
                // Send changes made here right away instead of waiting for the next check.
                stopping.events.on_tick(move || sharing.local_change());
                wait_for_end().await;
            }
            stopping.stop();
        });
        say(&object! { "type": "ready", "state": state });
        run(vec![listener], app).await;
        Ok(())
    })
}
