//! Requests to a running server: bodies that are too large or cut off, and who may do what.
//! scripts/compare-server.ts compares many more answers with the TypeScript version.
use std::io::Write as _;
use std::sync::Arc;
use std::time::Duration;

use goaal_base::{Json, list, object};
use hyper::Method;
use hyper::header::{AUTHORIZATION, HeaderName, ORIGIN};
use tempfile::TempDir;
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpStream;
use tokio::task::JoinHandle;
use tokio::time::timeout;

use crate::app::App;
use crate::{Pairing, client, listen, serve};

const SITE: &str = "https://goaal.app";

struct Server {
    folder: TempDir,
    app: Arc<App>,
    port: u16,
    running: JoinHandle<()>,
}

impl Server {
    async fn start() -> Self {
        let folder = tempfile::tempdir().unwrap();
        let listener = listen(0).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let app = Arc::new(App::new(folder.path(), port, "2.0.0-test", None).unwrap());
        let running = tokio::spawn(serve::run(vec![listener], Arc::clone(&app)));
        Self { folder, app, port, running }
    }

    async fn stop(self) {
        self.app.stop();
        timeout(Duration::from_secs(5), self.running).await.expect("it stops soon").unwrap();
    }

    async fn get(&self, path: &str, headers: &[(HeaderName, &str)]) -> (u16, String) {
        let answer = client::ask(self.port, Method::GET, path, headers).await.unwrap();
        (answer.status().as_u16(), client::text(answer).await.unwrap())
    }

    async fn connect(&self) -> TcpStream {
        TcpStream::connect(("127.0.0.1", self.port)).await.unwrap()
    }

    fn request(&self, method: &str, path: &str, more: &str, body: &str) -> Vec<u8> {
        let mut request = Vec::new();
        write!(request, "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Type: application/json\r\n{more}", self.port).unwrap();
        write!(request, "Content-Length: {}\r\n\r\n{body}", body.len()).unwrap();
        request
    }

    async fn send(&self, method: &str, path: &str, more: &str, body: &str) -> (u16, Json) {
        exchange(&mut self.connect().await, &self.request(method, path, more, body)).await
    }
}

/// Sends a request, and reads its answer, on a connection that stays open.
async fn exchange(stream: &mut TcpStream, request: &[u8]) -> (u16, Json) {
    let (mut reader, mut writer) = stream.split();
    let answer = async {
        let mut bytes = Vec::new();
        loop {
            assert!(reader.read_buf(&mut bytes).await.unwrap() > 0, "the connection was closed");
            let text = String::from_utf8_lossy(&bytes);
            let Some((head, body)) = text.split_once("\r\n\r\n") else { continue };
            let length: usize = head.lines().find_map(|line| line.strip_prefix("content-length: ")).unwrap().parse().unwrap();
            if body.len() == length {
                return (head.split(' ').nth(1).unwrap().parse().unwrap(), body.parse().unwrap());
            }
        }
    };
    let (sent, answer) = tokio::join!(writer.write_all(request), answer);
    sent.unwrap();
    answer
}

fn goal(title: &str) -> Json {
    object! { "tabs": list![object! { "id": "tab_a", "tree": object! { "id": "node_a", "title": title } }] }
}

#[tokio::test]
async fn a_path_without_a_route_is_not_found_and_a_wrong_method_says_what_to_use() {
    let server = Server::start().await;
    for path in ["/api/nope", "/api/", "/api/workspace/", "/api/attachments/a/b", "/api/shares/x"] {
        assert_eq!(server.get(path, &[]).await.0, 404, "{path}");
    }
    assert_eq!(server.send("DELETE", "/api/workspace", "", "").await, (405, object! { "error": "Use GET or PUT." }));
    assert_eq!(server.send("POST", "/api/shares", "", r#"{"action":"constructor"}"#).await.1, object! { "error": "Unknown action." });
    server.stop().await;
}

#[tokio::test]
async fn a_body_that_is_too_large_gets_an_answer_and_the_connection_keeps_working() {
    let server = Server::start().await;
    let mut stream = server.connect().await;
    let large = object! { "action": "join", "code": "x".repeat(5_000_000) }.to_string();
    for _ in 0..3 {
        let answer = exchange(&mut stream, &server.request("POST", "/api/shares", "", &large)).await;
        assert_eq!(answer, (413, object! { "error": "Request too large." }));
        assert_eq!(exchange(&mut stream, &server.request("GET", "/api/workspace", "", "")).await.0, 200);
    }
    server.stop().await;
}

#[tokio::test]
async fn a_save_that_is_cut_off_changes_nothing_and_later_saves_go_on() {
    let server = Server::start().await;
    let save = |revision: i64, title: &str| object! { "revision": revision, "workspace": goal(title) }.to_string();
    assert_eq!(server.send("PUT", "/api/workspace", "", &save(0, "A")).await.0, 200);
    let before = server.get("/api/workspace", &[]).await;
    let mut stream = server.connect().await;
    let whole = server.request("PUT", "/api/workspace", "", &save(1, "B"));
    stream.write_all(&whole[..whole.len() - 5]).await.unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;
    drop(stream);
    assert_eq!(server.get("/api/workspace", &[]).await, before);
    assert_eq!(server.send("PUT", "/api/workspace", "", &save(1, "C")).await.0, 200);
    server.stop().await;
}

#[tokio::test]
async fn another_site_needs_a_token_and_only_the_hosted_one_may_have_it() {
    let server = Server::start().await;
    let pairing = Pairing::new(server.folder.path());
    let token = pairing.redeem(&pairing.create_code().unwrap().code, SITE).unwrap().unwrap();
    let bearer = format!("Bearer {token}");
    let ask = async |origin: &str, token: &str| server.get("/api/workspace", &[(ORIGIN, origin), (AUTHORIZATION, token)]).await.0;
    assert_eq!(ask(SITE, &bearer).await, 200);
    assert_eq!(ask(SITE, "Bearer x").await, 401);
    assert_eq!(ask("https://other.example", &bearer).await, 403);
    let save = |origin: &str, token: &str| format!("Origin: {origin}\r\nAuthorization: {token}\r\n");
    let body = object! { "revision": 0, "workspace": goal("A") }.to_string();
    assert_eq!(server.send("PUT", "/api/workspace", &save(SITE, "Bearer x"), &body).await.0, 401);
    assert_eq!(server.send("PUT", "/api/workspace", &save("null", &bearer), &body).await.0, 403);
    assert_eq!(server.send("PUT", "/api/workspace", &save(SITE, &bearer), &body).await.0, 200);
    pairing.revoke_all().unwrap();
    assert_eq!(ask(SITE, &bearer).await, 401);
    server.stop().await;
}

#[tokio::test]
async fn only_a_whole_address_of_this_computer_is_its_own_page() {
    let server = Server::start().await;
    let port = server.port;
    let ask = async |origin: String| server.get("/api/workspace", &[(ORIGIN, origin.as_str())]).await.0;
    for host in ["127.0.0.1", "localhost", "[::1]"] {
        assert_eq!(ask(format!("http://{host}:{port}")).await, 200, "{host}");
        for refused in [
            format!("{host}:{port}"),
            format!("https://{host}:{port}"),
            format!("http://http://{host}:{port}"),
            format!("http://{host}:1"),
            format!("http://{host}"),
        ] {
            assert_eq!(ask(refused.clone()).await, 403, "{refused}");
        }
    }
    server.stop().await;
}

#[tokio::test]
async fn an_unexpected_error_is_not_sent_to_the_page() {
    let server = Server::start().await;
    std::fs::write(server.folder.path().join("goaal.db"), "not a database, and long enough to be read as one".repeat(100)).unwrap();
    let (status, body) = server.get("/api/workspace", &[]).await;
    assert!(status >= 500 && !body.contains(server.folder.path().to_str().unwrap()), "{status} {body}");
    server.stop().await;
}

#[tokio::test]
async fn a_save_that_waits_for_the_lock_holds_up_no_other_page() {
    let server = Server::start().await;
    let body = object! { "revision": 0, "workspace": goal("A") }.to_string();
    assert_eq!(server.send("PUT", "/api/workspace", "", &body).await.0, 200);
    // Another program that is in the middle of a save.
    let folder = server.folder.path().to_owned();
    let (held, is_held) = std::sync::mpsc::channel();
    let thread = std::thread::spawn(move || {
        goaal_store::Repository::new(&folder).unwrap().update(|_| {
            held.send(()).unwrap();
            std::thread::sleep(Duration::from_millis(800));
            Ok::<_, goaal_store::Error>(())
        })
    });
    is_held.recv().unwrap();
    let waiting = object! { "revision": 1, "workspace": goal("B") }.to_string();
    let save = server.send("PUT", "/api/workspace", "", &waiting);
    let others = async {
        tokio::time::sleep(Duration::from_millis(50)).await;
        timeout(Duration::from_millis(400), async {
            assert_eq!(server.get("/", &[]).await.0, 200);
            assert_eq!(server.get("/api/info", &[]).await.0, 200);
        })
        .await
        .expect("they do not wait");
    };
    tokio::join!(save, others);
    thread.join().unwrap().unwrap();
    server.stop().await;
}

/// Reads until the first tick has arrived completely.
async fn first_tick(stream: &mut TcpStream) -> String {
    let mut bytes = Vec::new();
    let read = async {
        while !String::from_utf8_lossy(&bytes).split_once("event: tick").is_some_and(|(_, tick)| tick.contains("\n\n")) {
            assert!(stream.read_buf(&mut bytes).await.unwrap() > 0, "the stream was closed");
        }
    };
    timeout(Duration::from_secs(5), read).await.expect("a tick comes soon");
    String::from_utf8(bytes).unwrap()
}

#[tokio::test]
async fn open_pages_hear_of_changes_by_another_program_and_leave_nothing_behind() {
    let server = Server::start().await;
    let mut pages = Vec::new();
    for _ in 0..50 {
        let mut stream = server.connect().await;
        stream.write_all(&server.request("GET", "/api/events", "", "")).await.unwrap();
        let mut some = [0; 512];
        assert!(stream.read(&mut some).await.unwrap() > 0);
        pages.push(stream);
    }
    assert_eq!(server.app.events.listeners(), 50);
    let other = goaal_store::Repository::new(server.folder.path()).unwrap();
    let new = goal("Made elsewhere");
    other
        .update(|workspace| {
            *workspace = new;
            Ok::<_, goaal_store::Error>(())
        })
        .unwrap();
    for page in &mut pages {
        let heard = first_tick(page).await;
        assert!(heard.contains(r#""file":"workspace.json""#), "{heard}");
    }
    drop(pages);
    timeout(Duration::from_secs(5), async {
        while server.app.events.listeners() > 0 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("closed pages are forgotten");
    server.stop().await;
}

#[tokio::test]
async fn an_open_page_does_not_hold_up_the_end() {
    let server = Server::start().await;
    let mut page = server.connect().await;
    page.write_all(&server.request("GET", "/api/events", "", "")).await.unwrap();
    let idle = server.connect().await;
    let half = server.connect().await;
    tokio::time::sleep(Duration::from_millis(50)).await;
    server.stop().await;
    let mut rest = Vec::new();
    page.read_to_end(&mut rest).await.unwrap();
    drop((idle, half));
}

#[tokio::test]
async fn the_server_beside_an_agent_takes_the_port_when_it_is_free() {
    let folder = tempfile::tempdir().unwrap();
    let first = listen(0).await.unwrap();
    let port = first.local_addr().unwrap().port();
    crate::serve_beside(folder.path().to_owned(), port, "2.0.0-test");
    tokio::time::sleep(Duration::from_millis(300)).await;
    drop(first);
    let answer = async {
        loop {
            match client::ask(port, Method::GET, "/api/info", &[]).await {
                Ok(answer) => return client::text(answer).await.unwrap(),
                Err(_) => tokio::time::sleep(Duration::from_millis(50)).await,
            }
        }
    };
    assert!(timeout(Duration::from_secs(10), answer).await.expect("it takes over").contains("2.0.0-test"));
}

/// Sharing with a sync that takes a while to end.
struct SlowSharing;

impl crate::sharing::Sharing for SlowSharing {
    fn ask(&self, _: crate::sharing::ShareAction) -> std::pin::Pin<Box<dyn Future<Output = goaal_store::Result<Json>> + Send>> {
        Box::pin(async { Ok(Json::Null) })
    }

    fn stop(&self) -> std::pin::Pin<Box<dyn Future<Output = ()> + Send>> {
        Box::pin(tokio::time::sleep(Duration::from_millis(600)))
    }
}

#[tokio::test]
async fn it_answers_until_a_running_sync_has_ended() {
    let folder = tempfile::tempdir().unwrap();
    let listener = listen(0).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let mut app = App::new(folder.path(), port, "2.0.0-test", None).unwrap();
    app.sharing = Arc::new(SlowSharing);
    let app = Arc::new(app);
    let running = tokio::spawn(serve::run(vec![listener], Arc::clone(&app)));
    app.stop();
    tokio::time::sleep(Duration::from_millis(200)).await;
    let answer = client::ask(port, Method::GET, "/api/info", &[]).await.unwrap();
    assert_eq!(answer.status(), 200, "the sync is not done, so it has not stopped");
    timeout(Duration::from_secs(5), running).await.expect("it stops soon").unwrap();
    assert!(client::ask(port, Method::GET, "/api/info", &[]).await.is_err());
}
