//! Listens for connections, and stops without cutting off answers that are on their way.
use std::convert::Infallible;
use std::io;
use std::net::Ipv6Addr;
use std::path::{Path, PathBuf};
use std::pin::pin;
use std::sync::Arc;
use std::time::Duration;

use goaal_store::Result;
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper_util::rt::{TokioIo, TokioTimer};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinSet;
use tokio::time::{sleep, timeout};

use crate::app::App;

/// Not Vite's default 4173: other local Vite apps installed from that origin would share
/// Goaal's app identity, so installing or opening Goaal could launch one of them instead.
pub const DEFAULT_PORT: u16 = 4317;
/// How long answers that are on their way may take when the server stops.
const LAST_ANSWERS: Duration = Duration::from_secs(2);
const RETRY: Duration = Duration::from_secs(5);
/// A connection that sends no (complete) request for this long is closed.
const LONGEST_WAIT: Duration = Duration::from_secs(60);
/// The longest first part of a request: the address and the headers. As in Node.
const MAX_HEAD: usize = 16 * 1024;
/// Far more than a browser with many extensions sends.
const MAX_HEADERS: usize = 500;

/// Listens on this computer only.
pub async fn listen(port: u16) -> io::Result<TcpListener> {
    TcpListener::bind(("127.0.0.1", port)).await
}

/// Serves the app and its API until something calls [`App::stop`]. Everything that was accepted is
/// saved when this returns.
pub(crate) async fn run(listeners: Vec<TcpListener>, app: Arc<App>) {
    let mut stopped = app.stopped();
    let mut connections = JoinSet::new();
    let mut accepting = JoinSet::new();
    let (sender, mut streams) = tokio::sync::mpsc::channel(16);
    for listener in listeners {
        let sender = sender.clone();
        accepting.spawn(async move {
            loop {
                match listener.accept().await {
                    Ok((stream, _)) => {
                        if sender.send(stream).await.is_err() {
                            return;
                        }
                    }
                    // Such as too many open files: wait until some are closed.
                    Err(error) => {
                        eprintln!("Goaal could not accept a connection: {error}");
                        sleep(Duration::from_millis(500)).await;
                    }
                }
            }
        });
    }
    loop {
        tokio::select! {
            _ = stopped.wait_for(|stopped| *stopped) => break,
            Some(stream) = streams.recv() => drop(connections.spawn(connection(stream, Arc::clone(&app), false))),
            Some(_) = connections.join_next() => {}
        }
    }
    // `goaal stop` waits until this port no longer answers. Keep it until everything is done, so that
    // nothing still syncs or saves when it says that Goaal has stopped.
    let mut late = JoinSet::new();
    let finishing = Arc::clone(&app);
    let mut finish = pin!(async move {
        finishing.sharing.stop().await;
        finishing.close();
        finishing.events.close();
        // Let current answers finish, but do not let idle or stalled clients block the end.
        let _ = timeout(LAST_ANSWERS, async { while connections.join_next().await.is_some() {} }).await;
        connections.shutdown().await;
        let _ = tokio::task::spawn_blocking(move || {
            finishing.storage.close();
            finishing.events.wait();
        })
        .await;
    });
    loop {
        tokio::select! {
            () = &mut finish => break,
            Some(stream) = streams.recv() => drop(late.spawn(connection(stream, Arc::clone(&app), true))),
            Some(_) = late.join_next() => {}
        }
    }
    accepting.shutdown().await;
    late.shutdown().await;
}

/// `is_late`: it came while the server was stopping. It ends with the program, not with the others.
async fn connection(stream: TcpStream, app: Arc<App>, is_late: bool) {
    let _ = stream.set_nodelay(true);
    let mut closed = app.closed();
    let service = service_fn(move |request| {
        let app = Arc::clone(&app);
        async move { Ok::<_, Infallible>(app.answer(request).await) }
    });
    let connection = http1::Builder::new()
        .timer(TokioTimer::new())
        .header_read_timeout(LONGEST_WAIT)
        .max_header_size(MAX_HEAD)
        .max_headers(MAX_HEADERS)
        .max_buf_size(64 * 1024)
        .serve_connection(TokioIo::new(stream), service);
    let mut connection = pin!(connection);
    // An error here means that the client went away, or did not speak HTTP. It got its answer.
    tokio::select! {
        _ = connection.as_mut() => return,
        _ = closed.wait_for(|closed| *closed), if !is_late => {}
    }
    connection.as_mut().graceful_shutdown();
    let _ = connection.await;
}

/// Serves until Ctrl-C, for trying things out. The background app is in worker.rs.
pub async fn serve(listener: TcpListener, directory: &Path, version: &'static str) -> Result<()> {
    let app = Arc::new(App::new(directory, listener.local_addr()?.port(), version, None)?);
    let stopping = Arc::clone(&app);
    let signals = tokio::spawn(async move {
        wait_for_end().await;
        stopping.stop();
    });
    run(vec![listener], app).await;
    signals.abort();
    Ok(())
}

/// Ctrl-C, or the system or another program asks this one to end.
pub(crate) async fn wait_for_end() {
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

/// The web app served by `goaal mcp`, only when GOAAL_APP_SERVER is 1. Several may run at once: the
/// first one takes the port, and the others keep trying, so that one takes over when it ends.
/// It has a thread of its own, which ends with the program.
pub fn serve_beside(directory: PathBuf, port: u16, version: &'static str) {
    std::thread::Builder::new()
        .name("app server".into())
        .spawn(move || {
            let runtime = tokio::runtime::Builder::new_current_thread().enable_all().max_blocking_threads(4).build();
            let served = runtime.map_err(Into::into).and_then(|runtime| runtime.block_on(take_port(&directory, port, version)));
            if let Err(error) = served {
                eprintln!("Goaal app server could not start: {error}");
            }
        })
        .map_or_else(|error| eprintln!("Goaal app server could not start: {error}"), drop);
}

async fn take_port(directory: &Path, port: u16, version: &'static str) -> Result<()> {
    let first = loop {
        match listen(port).await {
            Err(error) if error.kind() == io::ErrorKind::AddrInUse => sleep(RETRY).await,
            listener => break listener?,
        }
    };
    let app = Arc::new(App::new(directory, port, version, None)?);
    // IPv6 loopback is optional: some systems resolve localhost to ::1, others do not have it.
    let listeners = [Some(first), TcpListener::bind((Ipv6Addr::LOCALHOST, port)).await.ok()].into_iter().flatten().collect();
    eprintln!("Goaal app served at http://localhost:{port}/");
    run(listeners, app).await;
    Ok(())
}
