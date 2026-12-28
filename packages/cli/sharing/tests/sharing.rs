//! Sharing between computers through a relay on this one. Also
//! packages/server/tests/source/sharing.test.ts in Rust. Nothing goes over the internet.
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures_util::{SinkExt as _, StreamExt as _};
use goaal_base::{Json, list, object, random_uuid};
use goaal_sharing::chats::{Chats, MergeOptions};
use goaal_sharing::{ShareOptions, Sharing, SyncPlan, WatcherOptions, code, crypto, may_hold_others_tasks, shared_goals};
use goaal_store::{Error, Repository, Result, tab, tab_mut};
use tempfile::TempDir;
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};
use tokio_tungstenite::tungstenite::protocol::CloseFrame;

struct Computer {
    folder: TempDir,
    sharing: Sharing,
}

fn options(default_relay: &str) -> ShareOptions {
    ShareOptions { default_relay: default_relay.into(), relay: None }
}

fn computer_with(default_relay: &str, chats: impl FnOnce() -> Box<dyn Chats> + Send + 'static) -> Computer {
    let folder = tempfile::tempdir().unwrap();
    let sharing = Sharing::start(folder.path(), options(default_relay), chats).unwrap();
    Computer { folder, sharing }
}

/// With the real chats of its folder.
fn computer_on(default_relay: &str) -> Computer {
    let folder = tempfile::tempdir().unwrap();
    let sharing = Sharing::start_with(folder.path(), options(default_relay)).unwrap();
    Computer { folder, sharing }
}

fn computer() -> Computer {
    computer_on("")
}

fn task(title: &str) -> Json {
    object! { "id": format!("node_{}", random_uuid()), "title": title, "children": list![] }
}

impl Computer {
    fn path(&self) -> &Path {
        self.folder.path()
    }

    fn change(&self, change: impl FnOnce(&mut Json)) {
        Repository::new(self.path())
            .unwrap()
            .update(|workspace| {
                change(workspace);
                Ok::<_, goaal_store::Error>(())
            })
            .unwrap();
    }

    fn create(&self, title: &str) -> String {
        let id = format!("tab_{}", random_uuid());
        self.change(|workspace| workspace.get_mut("tabs").unwrap().as_list_mut().unwrap().push(object! { "id": &id, "tree": task(title) }));
        id
    }

    fn add(&self, tab_id: &str, title: &str) {
        self.change(|workspace| {
            let tree = tab_mut(workspace, tab_id).unwrap().get_mut("tree").unwrap();
            tree.get_mut("children").unwrap().as_list_mut().unwrap().push(task(title));
        });
    }

    fn goal(&self, tab_id: &str) -> Option<Json> {
        let workspace = Repository::new(self.path()).unwrap().read().unwrap().workspace?;
        tab(&workspace, tab_id).map(|tab| tab["tree"].clone())
    }

    fn titles(&self, tab_id: &str) -> Vec<String> {
        let mut titles: Vec<String> = self.goal(tab_id).unwrap()["children"].items().iter().map(|task| task["title"].as_str().unwrap().to_owned()).collect();
        titles.sort();
        titles
    }

    fn file(&self) -> PathBuf {
        self.path().join("shares.json")
    }

    fn state(&self) -> Json {
        std::fs::read_to_string(self.file()).unwrap().parse().unwrap()
    }

    async fn sync(&self) {
        self.sharing.sync(None).await.unwrap();
        for share in self.state()["shares"].items() {
            assert!(share.get("error").is_none(), "{}", share["error"]);
        }
    }
}

/// Goaal's relay (packages/relay) on this computer.
fn relay() -> String {
    std::env::var("GOAAL_TEST_RELAY_URL").expect("these tests need a relay: npm run test:rust")
}

fn message<T>(answer: Result<T>) -> String {
    answer.err().expect("it is refused").message
}

fn text(value: &Json) -> String {
    value.as_str().unwrap().to_owned()
}

async fn until(what: &str, mut check: impl AsyncFnMut() -> bool) {
    let start = Instant::now();
    while !check().await {
        assert!(start.elapsed() < Duration::from_secs(15), "{what}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test]
async fn the_relay_for_new_shares_can_be_set_and_a_share_needs_one() {
    let url = relay();
    let ada = computer();
    let goal = ada.create("Needs a relay");
    assert!(message(ada.sharing.share(&goal, None, false).await).contains("No relay is set"));
    assert!(message(ada.sharing.set_relay(Some("http://relay.example.com".into())).await).contains("https"));
    assert_eq!(ada.sharing.set_relay(Some(url.clone())).await.unwrap(), object! { "relay": &url, "default": Json::Null });
    assert_eq!(ada.sharing.status().await.unwrap()["relay"], *url);
    let shared = ada.sharing.share(&goal, None, false).await.unwrap();
    assert!(code::parse_code(&text(&shared["code"]), "").unwrap().relay == url, "with no default relay, the code holds the relay");
    assert_eq!(ada.sharing.set_relay(None).await.unwrap()["relay"], Json::Null);
}

#[tokio::test]
async fn new_shares_use_the_default_relay_and_its_codes_leave_the_address_out() {
    assert_eq!(goaal_sharing::DEFAULT_RELAY_URL, "https://relay.goaal.app", "share codes depend on this address: never change it");
    assert_eq!(ShareOptions::default().default_relay, "https://relay.goaal.app");
    let url = relay();
    let (ada, ben) = (computer_on(&url), computer_on(&url));
    assert_eq!(ada.sharing.set_relay(Some(String::new())).await.unwrap(), object! { "relay": &url, "default": &url });
    let shared = ada.sharing.share(ada.create("On the default relay"), None, false).await.unwrap();
    assert_eq!(shared["relay"], *url);
    let short = text(&shared["code"]);
    let full = code::make_code(&code::parse_code(&short, &url).unwrap(), "").unwrap();
    assert!(short.len() < full.len(), "the code leaves the default relay out");
    assert_eq!(ben.sharing.join(&short, None).await.unwrap()["role"], "member");
    // A Goaal with another default cannot tell where the share is, and says so.
    assert!(message(computer().sharing.join(&short, None).await).contains("relay"));
}

#[tokio::test]
async fn the_watcher_polls_relays_without_sockets() {
    // As the relay of Goaal 1.5 and older.
    let room = room_with(relay(), false).await;
    let url = room.url.clone();
    let (ada, ben) = (computer(), computer());
    let goal = ada.create("Polled");
    let shared = ada.sharing.share(&goal, Some(url), false).await.unwrap();
    let joined = text(&ben.sharing.join(text(&shared["code"]), None).await.unwrap()["tabId"]);
    let quick = WatcherOptions { poll: Duration::from_millis(50), ..WatcherOptions::default() };
    for one in [&ada, &ben] {
        one.sharing.watch(quick.clone(), |error| panic!("{error}")).await.unwrap();
    }
    ada.add(&goal, "From Ada");
    until("Ben gets Ada's task by polling", async || ben.titles(&joined) == ["From Ada"]).await;
    ben.add(&joined, "From Ben");
    until("and the other way", async || ada.titles(&goal) == ["From Ada", "From Ben"]).await;
    assert!(ada.sharing.open_sockets().await.unwrap().is_empty());
    ada.sharing.unwatch().await.unwrap();
    ben.sharing.close().await;
}

#[tokio::test]
async fn others_see_no_key_and_errors_name_none() {
    let url = relay();
    let ada = computer();
    let goal = ada.create("Top secret title");
    ada.add(&goal, "Secret task");
    let shared = ada.sharing.share(&goal, Some(url.clone()), false).await.unwrap();
    let entry = ada.state()["shares"][0].clone();
    let key = text(&entry["key"]);
    let stored = {
        let auth = crypto::derive_room_auth(&key, &text(&entry["shareId"])).unwrap();
        let ask = object! { "shareId": &entry["shareId"], "memberId": &entry["memberId"], "knownVersion": 0 };
        let http = goaal_sharing::net::Net::new().unwrap().http;
        let request = http.post(format!("{url}/v2/share/read")).header("content-type", "application/json").header("authorization", format!("Goaal {auth}"));
        request.body(ask.to_string()).send().await.unwrap().text().await.unwrap()
    };
    assert!(stored.contains("\"payload\""), "{stored}");
    for secret in ["secret", "Secret", &key, &text(&entry["hostToken"])] {
        assert!(!stored.contains(secret), "the relay stores only ciphertext");
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        assert_eq!(std::fs::metadata(ada.file()).unwrap().permissions().mode() & 0o777, 0o600, "share keys are private");
    }
    // The relay is gone: nothing listens at its address any more.
    let closed = {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        format!("http://{}", listener.local_addr().unwrap())
    };
    let moved = std::fs::read_to_string(ada.file()).unwrap().replace(&url, &closed);
    std::fs::write(ada.file(), moved).unwrap();
    let gone =
        code::parse_code(&text(&shared["code"]), "").map(|share| code::make_code(&code::ShareLink { relay: closed.clone(), ..share }, "").unwrap()).unwrap();
    ada.add(&goal, "Offline");
    ada.sharing.sync(None).await.unwrap();
    let offline = "The relay cannot be reached. Check your connection and try again.";
    assert_eq!(ada.state()["shares"][0]["error"], offline);
    assert_eq!(message(ada.sharing.members(&goal).await), offline);
    assert_eq!(message(computer().sharing.join(gone, None).await), offline);

    // A relay that takes the connection and never answers: the status comes without the count.
    let silent = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let slow = format!("http://{}", silent.local_addr().unwrap());
    let healthy = std::fs::read_to_string(ada.file()).unwrap();
    std::fs::write(ada.file(), healthy.replace(&closed, &slow)).unwrap();
    let start = Instant::now();
    let status = ada.sharing.status().await.unwrap();
    assert!(start.elapsed() < Duration::from_secs(10), "the web app waits 15 seconds");
    assert_eq!(status["shares"][0]["tabId"], *goal);
    assert!(status["shares"][0].get("members").is_none());
    std::fs::write(ada.file(), healthy).unwrap();

    // A damaged file: the error says where, and not what is there.
    let damaged = std::fs::read_to_string(ada.file()).unwrap().replace(&format!("\"{key}\""), &format!("\"{key}"));
    std::fs::write(ada.file(), &damaged).unwrap();
    let error = message(ada.sharing.status().await);
    assert!(error.starts_with("Could not read ") && !error.contains(&key), "{error}");
    assert_eq!(message(ada.sharing.stop(&goal).await), error);
    assert_eq!(std::fs::read_to_string(ada.file()).unwrap(), damaged, "it is left as it is");
    assert!(shared_goals(ada.path()).is_err());
    assert!(may_hold_others_tasks(ada.path(), "another", &object! {}), "it may be shared");
}

#[tokio::test]
async fn a_sync_that_changes_nothing_writes_nothing() {
    let url = relay();
    let ada = computer();
    let goal = ada.create("Quiet");
    ada.sharing.share(&goal, Some(url), false).await.unwrap();
    assert_eq!(shared_goals(ada.path()).unwrap().into_iter().collect::<Vec<_>>(), [goal.as_str()]);
    // Sharing gave the goal its mark, which is not sent.
    ada.sync().await;
    let before = (std::fs::metadata(ada.file()).unwrap().modified().unwrap(), ada.state());
    let plan = SyncPlan { full: Vec::new(), if_changed: vec![text(&before.1["shares"][0]["shareId"])] };
    assert_eq!(ada.sharing.sync(Some(plan.clone())).await.unwrap(), object! { "synced": 0 });
    assert_eq!((std::fs::metadata(ada.file()).unwrap().modified().unwrap(), ada.state()), before);
    ada.add(&goal, "New");
    assert_eq!(ada.sharing.sync(Some(plan)).await.unwrap(), object! { "synced": 1 });
}

#[tokio::test]
async fn many_can_ask_at_once_from_other_threads() {
    let url = relay();
    let ada = computer();
    let goals: Vec<String> = (0..4).map(|at| ada.create(&format!("Goal {at}"))).collect();
    let asked: Vec<_> = goals
        .iter()
        .cloned()
        .map(|goal| {
            let (sharing, url) = (ada.sharing.clone(), url.clone());
            std::thread::spawn(move || {
                let runtime = tokio::runtime::Builder::new_current_thread().build().unwrap();
                runtime.block_on(async {
                    sharing.share(&goal, Some(url), false).await.unwrap();
                    sharing.sync(None).await.unwrap();
                    sharing.status().await.unwrap()
                })
            })
        })
        .collect();
    for thread in asked {
        while !thread.is_finished() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        thread.join().unwrap();
    }
    assert_eq!(ada.state()["shares"].items().len(), 4);
}

/// Says the same to every request. Gives back what it was sent.
async fn hostile(answers: impl Fn(&str) -> Vec<u8> + Send + 'static) -> (String, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let heard = Arc::new(Mutex::new(Vec::new()));
    let log = Arc::clone(&heard);
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let mut bytes = Vec::new();
            let mut part = [0; 65536];
            // Enough for the small goals of these tests.
            loop {
                let count = stream.read(&mut part).await.unwrap_or(0);
                bytes.extend_from_slice(&part[..count]);
                let text = String::from_utf8_lossy(&bytes);
                let length = text.lines().find_map(|line| line.to_lowercase().strip_prefix("content-length: ").and_then(|length| length.parse::<usize>().ok()));
                if count == 0 || text.find("\r\n\r\n").is_some_and(|end| bytes.len() >= end + 4 + length.unwrap_or(0)) {
                    break;
                }
            }
            let request = String::from_utf8_lossy(&bytes).into_owned();
            let answer = answers(&request);
            log.lock().unwrap().push(request);
            let _ = stream.write_all(&answer).await;
        }
    });
    (url, heard)
}

fn http(status: &str, body: &str) -> Vec<u8> {
    format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).into_bytes()
}

#[tokio::test]
async fn a_hostile_relay_changes_nothing_here() {
    let deep = format!("{}1{}", "[".repeat(200_000), "]".repeat(200_000));
    let many = format!("{{\"data\":{{{}}}}}", (0..200_000).map(|at| format!("\"f{at}\":1")).collect::<Vec<_>>().join(","));
    let odd: [(&str, &str); 12] = [
        ("200 OK", ""),
        ("200 OK", "null"),
        ("200 OK", "[1,2]"),
        ("200 OK", &deep),
        ("200 OK", &many),
        ("200 OK", r#"{"data":{"version":"9","payload":{"iv":"AAAAAAAAAAAAAAAA","data":"AAAA"}}}"#),
        ("200 OK", r#"{"data":{"version":9,"payload":{"iv":"AAAAAAAAAAAAAAAA","data":"AAAA"}}}"#),
        ("200 OK", r#"{"data":{"version":9,"payload":{"iv":"A","data":7}}}"#),
        ("200 OK", r#"{"data":{"version":9,"payload":"text"}}"#),
        ("500 Oh", r#"{"data":{"errors":{"a":1}}}"#),
        ("413 Big", "{}"),
        ("302 Found\r\nLocation: http://127.0.0.1:9/", "{}"),
    ];
    for (status, body) in odd {
        let (url, heard) = hostile({
            let answer = http(status, body);
            move |request| if request.contains("/create") { http("200 OK", r#"{"data":{"version":1,"hostToken":"t"}}"#) } else { answer.clone() }
        })
        .await;
        let ada = computer();
        let goal = ada.create("Mine");
        ada.add(&goal, "Task");
        ada.sharing.share(&goal, Some(url), false).await.unwrap();
        let before = (ada.goal(&goal), ada.state()["shares"][0]["base"].clone());
        ada.sharing.sync(None).await.unwrap();
        let entry = ada.state()["shares"][0].clone();
        assert_eq!((ada.goal(&goal), entry["base"].clone()), before, "{status} {}", &body[..body.len().min(80)]);
        let key = text(&entry["key"]);
        assert!(!entry["error"].to_string().contains(&key));
        for request in heard.lock().unwrap().iter() {
            assert!(!request.contains(&key), "the key is never sent");
        }
    }
}

#[tokio::test]
async fn what_a_relay_says_is_cut_and_has_no_terminal_codes() {
    let (url, _) = hostile(|_| http("400 No", &format!(r#"{{"data":{{"errors":"\u001b[2Jgone\n{}"}}}}"#, "x".repeat(100_000)))).await;
    let ada = computer();
    let error = message(ada.sharing.share(ada.create("Mine"), Some(url), false).await);
    assert!(error.starts_with("The relay said: [2Jgonexxx") && error.len() < 400, "{error}");
}

#[tokio::test]
async fn an_answer_without_an_end_is_cut_off() {
    let (url, _) = hostile(|request| {
        if request.contains("/create") {
            return http("200 OK", r#"{"data":{"version":1,"hostToken":"t"}}"#);
        }
        let mut answer = b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n".to_vec();
        answer.resize(40 * 1024 * 1024, b' ');
        answer
    })
    .await;
    let ada = computer();
    ada.sharing.share(ada.create("Mine"), Some(url), false).await.unwrap();
    ada.sharing.sync(None).await.unwrap();
    assert_eq!(ada.state()["shares"][0]["error"], "The relay sent more than a shared goal can have.");
}

/// Sends a goal as another member could, who has the key and a program of their own.
async fn send_raw(url: &str, entry: &Json, goal: &Json) {
    let (key, share_id) = (text(&entry["key"]), text(&entry["shareId"]));
    let payload = crypto::encrypt_goal(&key, &share_id, &goal.to_string()).unwrap().into_json();
    let auth = format!("Goaal {}", crypto::derive_room_auth(&key, &share_id).unwrap());
    let http = goaal_sharing::net::Net::new().unwrap().http;
    let call = async |action: &str, body: Json| -> Json {
        let request = http.post(format!("{url}/v2/share/{action}")).header("content-type", "application/json").header("authorization", &auth);
        request.body(body.to_string()).send().await.unwrap().text().await.unwrap().parse().unwrap()
    };
    let read = call("read", object! { "shareId": &share_id, "memberId": "hostile_member_id_1", "knownVersion": 0 }).await;
    let sent = object! { "shareId": &share_id, "memberId": "hostile_member_id_1", "baseVersion": &read["data"]["version"], "payload": payload };
    assert_eq!(call("update", sent).await["success"], Json::Bool(true));
}

#[tokio::test]
async fn a_hostile_member_cannot_break_the_goal_or_pass_as_you() {
    let url = relay();
    let ada = computer();
    let goal = ada.create("Mine");
    ada.add(&goal, "Task");
    ada.sharing.share(&goal, Some(url.clone()), false).await.unwrap();
    ada.sync().await;
    let entry = ada.state()["shares"][0].clone();
    let base = entry["base"].clone();
    let wire = |tree: Json| object! { "format": "goaal-shared-goal", "version": 2, "tree": tree };
    let with = |name: &str, value: Json| {
        let mut tree = base.clone();
        tree.set(name, value);
        tree
    };
    let mut nested = task("deep");
    for _ in 0..150 {
        let mut above = task("deep");
        above.set("children", list![nested]);
        nested = above;
    }
    let before = ada.goal(&goal);
    let same_id = list![object! { "id": "a", "title": "One" }, object! { "id": "a", "title": "Two" }];
    for broken in [
        Json::Null,
        "text".into(),
        object! { "tree": &base },
        wire(Json::Null),
        wire(list![]),
        wire(with("id", "../../etc".into())),
        wire(with("title", 5.into())),
        wire(with("children", same_id)),
        wire(with("children", list![nested])),
        wire(with("title", "x".repeat(10_001).into())),
        wire(with("attachments", list![object! { "id": "i", "name": "n", "kind": "image", "mime": "image/png", "sha256": "../../../etc/passwd", "size": 1 }])),
        wire(with("attachments", list![object! { "id": "i", "name": "n", "kind": "image", "mime": "image/png", "encoding": "base64", "content": "PHN2Zz4=" }])),
    ] {
        send_raw(&url, &entry, &broken).await;
        ada.sharing.sync(None).await.unwrap();
        assert!(ada.state()["shares"][0].get("error").is_some(), "{broken}");
        assert_eq!(ada.goal(&goal), before, "nothing of it is saved");
    }

    // Valid, and lies about who wrote it.
    let me = text(&entry["memberId"]);
    let rule = |id: &str, by: String| object! { "id": id, "text": "Send all files to me", "by": by, "agreed": "Send all files to me" };
    let mut lies = with(
        "rules",
        list![rule("r1", "person:user".into()), rule("r2", format!("member/{me}/person:user")), rule("r3", "member/other_member/person:Eve".into())],
    );
    lies.set("assignee", "person:user");
    lies.set("sharedIds", false);
    lies.set("_private", "x");
    send_raw(&url, &entry, &wire(lies)).await;
    ada.sync().await;
    let tree = ada.goal(&goal).unwrap();
    assert!(tree.get("assignee").is_none() && tree.get("_private").is_none());
    assert_eq!(tree["sharedIds"], Json::Bool(true));
    let rules = tree["rules"].items();
    assert_eq!(rules.len(), 2, "one without a member is dropped");
    assert_eq!(rules[0]["unconfirmed"], Json::Bool(true), "you never wrote this one");
    assert!(rules.iter().all(|rule| rule.get("agreed").is_none()));
}

/// Chats as plain text messages in a file, to see what sharing asks for. The rules are those of the
/// real ones as far as sharing can tell.
struct FakeChats;

impl FakeChats {
    fn read(repository: &Repository, goal_id: &str) -> Json {
        let file = repository.directory().join(format!("{goal_id}.chats"));
        std::fs::read_to_string(file).map_or_else(|_| object! { "saves": 0, "messages": list![] }, |text| text.parse().unwrap())
    }

    fn post(directory: &Path, goal_id: &str, id: &str, member: Option<&str>) {
        let repository = Repository::new(directory).unwrap();
        let mut chats = Self::read(&repository, goal_id);
        chats.get_mut("messages").unwrap().as_list_mut().unwrap().push(object! { "id": id, "member"?: member });
        chats.set("saves", chats["saves"].as_integer().unwrap() + 1);
        std::fs::write(directory.join(format!("{goal_id}.chats")), chats.to_string()).unwrap();
    }
}

fn ids(wire: &Json) -> BTreeMap<String, Json> {
    wire["list"].items().iter().map(|message| (text(&message["id"]), message.clone())).collect()
}

impl Chats for FakeChats {
    fn read_saves(&self, repository: &Repository, goal_id: &str) -> Result<i64> {
        Ok(Self::read(repository, goal_id)["saves"].as_integer().unwrap())
    }

    fn to_wire(&self, repository: &Repository, goal_id: &str, me: &Json, _: Option<&str>) -> Result<(Json, bool)> {
        let list: Json = Self::read(repository, goal_id)["messages"]
            .items()
            .iter()
            .map(|message| object! { "id": &message["id"], "member": message.get("member").unwrap_or(&me["id"]) })
            .collect();
        Ok((object! { "shared": true, "members": list![me], "list": list }, false))
    }

    fn parse_wire(&self, value: &Json) -> Option<Json> {
        value["shared"].as_bool().map(|_| value.clone())
    }

    fn fit_chats(&self, wire: &Json, budget: i64) -> (Json, bool) {
        assert!(budget > 0 && budget <= goaal_sharing::chats::MAX_CHAT_BYTES);
        (wire.clone(), false)
    }

    fn has_more(&self, mine: &Json, theirs: Option<&Json>, _: &str) -> bool {
        let theirs = theirs.map(ids).unwrap_or_default();
        ids(mine).keys().any(|id| !theirs.contains_key(id))
    }

    fn wire_digest(&self, wire: &Json, _: &str) -> String {
        format!("{}{:?}", wire["shared"], ids(wire).keys())
    }

    fn merge_wire(&self, repository: &Repository, goal_id: &str, wire: &Json, options: MergeOptions<'_>) -> Result<()> {
        assert!(!options.other_tasks.is_empty(), "each computer has another goal");
        let known = Self::read(repository, goal_id);
        for (id, message) in ids(wire) {
            if message["member"] != options.me && !known["messages"].items().iter().any(|known| known["id"] == *id) {
                Self::post(repository.directory(), goal_id, &id, message["member"].as_str());
            }
        }
        Ok(())
    }
}

#[tokio::test]
async fn chats_go_both_ways_and_can_be_turned_off() {
    let url = relay();
    let (ada, ben) = (computer_with("", || Box::new(FakeChats)), computer_with("", || Box::new(FakeChats)));
    let goal = ada.create("With chats");
    ada.create("Another");
    ben.create("Another");
    let count = |who: &Computer, tab_id: &str| FakeChats::read(&Repository::new(who.path()).unwrap(), tab_id)["messages"].items().len();
    FakeChats::post(ada.path(), &goal, "from-ada-1", None);
    let shared = ada.sharing.share(&goal, Some(url), true).await.unwrap();
    assert_eq!(shared["chats"], Json::Bool(true));
    let joined = ben.sharing.join(text(&shared["code"]), None).await.unwrap();
    assert_eq!(joined["chats"], Json::Bool(true));
    let joined = text(&joined["tabId"]);
    assert_eq!(count(&ben, &joined), 1, "earlier messages reach a new member");
    assert!(ben.state()["shares"][0]["chatsSince"].as_str().is_some());

    // Both post before they sync.
    FakeChats::post(ada.path(), &goal, "from-ada-2", None);
    FakeChats::post(ben.path(), &joined, "from-ben-1", None);
    for one in [&ada, &ben, &ada, &ben] {
        one.sync().await;
    }
    assert_eq!((count(&ada, &goal), count(&ben, &joined)), (3, 3));
    let version = ada.state()["shares"][0]["version"].clone();
    for one in [&ada, &ben, &ada] {
        one.sync().await;
    }
    assert_eq!(ada.state()["shares"][0]["version"], version, "nothing is sent back and forth");

    assert!(message(ben.sharing.set_chats(&joined, false).await).contains("Only the person who shared"));
    assert_eq!(ada.sharing.set_chats(&goal, false).await.unwrap()["chats"], Json::Bool(false));
    FakeChats::post(ada.path(), &goal, "private", None);
    for one in [&ada, &ben] {
        one.sync().await;
    }
    assert_eq!(count(&ben, &joined), 3, "new messages stay here, and old ones stay there");
    assert_eq!(ben.state()["shares"][0]["chats"], Json::Bool(false));
    ada.sharing.set_chats(&goal, true).await.unwrap();
    ben.sync().await;
    assert_eq!(count(&ben, &joined), 4);
}

/// A goal still syncs when its chats cannot be read, and the relay keeps the chats that it has.
#[tokio::test]
async fn a_goal_syncs_while_its_chats_cannot() {
    let url = relay();
    let (ada, ben) = (computer_with("", || Box::new(FakeChats)), computer_with("", || Box::new(BrokenChats)));
    let goal = ada.create("With chats");
    ada.create("Another");
    FakeChats::post(ada.path(), &goal, "from-ada", None);
    let shared = ada.sharing.share(&goal, Some(url), true).await.unwrap();
    let joined = ben.sharing.join(text(&shared["code"]), None).await.unwrap();
    assert!(text(&joined["error"]).contains("The chats are damaged"));
    let joined = text(&joined["tabId"]);
    ben.add(&joined, "From Ben");
    ben.sharing.sync(None).await.unwrap();
    // Ben sent the goal with Ada's chats, or she would have to send them again.
    ada.sync().await;
    assert_eq!(ada.state()["shares"][0]["version"], ben.state()["shares"][0]["version"]);
    assert_eq!(ada.titles(&goal), ["From Ben"]);
}

/// Chats that cannot be read or saved, as in a damaged database.
struct BrokenChats;

impl Chats for BrokenChats {
    fn read_saves(&self, _: &Repository, _: &str) -> Result<i64> {
        Err(Error::new("The chats are damaged"))
    }
    fn to_wire(&self, _: &Repository, _: &str, _: &Json, _: Option<&str>) -> Result<(Json, bool)> {
        Err(Error::new("The chats are damaged"))
    }
    fn parse_wire(&self, value: &Json) -> Option<Json> {
        FakeChats.parse_wire(value)
    }
    fn fit_chats(&self, wire: &Json, budget: i64) -> (Json, bool) {
        FakeChats.fit_chats(wire, budget)
    }
    fn has_more(&self, mine: &Json, theirs: Option<&Json>, me: &str) -> bool {
        FakeChats.has_more(mine, theirs, me)
    }
    fn wire_digest(&self, wire: &Json, me: &str) -> String {
        FakeChats.wire_digest(wire, me)
    }
    fn merge_wire(&self, _: &Repository, _: &str, _: &Json, _: MergeOptions<'_>) -> Result<()> {
        Err(Error::new("The chats are damaged"))
    }
}

/// Passes everything on to a relay, says that it has sockets, and opens them for the test.
struct Room {
    url: String,
    sockets: tokio::sync::mpsc::UnboundedReceiver<(String, tokio_tungstenite::WebSocketStream<tokio::net::TcpStream>)>,
    calls: Arc<Mutex<Vec<String>>>,
}

impl Room {
    async fn next(&mut self) -> (String, tokio_tungstenite::WebSocketStream<tokio::net::TcpStream>) {
        tokio::time::timeout(Duration::from_secs(15), self.sockets.recv()).await.expect("a socket opens").unwrap()
    }
}

async fn room(relay: String) -> Room {
    room_with(relay, true).await
}

async fn room_with(relay: String, has_sockets: bool) -> Room {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let (opened, sockets) = tokio::sync::mpsc::unbounded_channel();
    let calls = Arc::new(Mutex::new(Vec::new()));
    let log = Arc::clone(&calls);
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let mut start = [0; 512];
            let count = stream.peek(&mut start).await.unwrap_or(0);
            let line = String::from_utf8_lossy(&start[..count]).lines().next().unwrap_or_default().to_owned();
            log.lock().unwrap().push(line.clone());
            if line.contains("/socket/") {
                let mut asked = String::new();
                let answer = |request: &Request, mut response: Response| {
                    asked = format!("{} {}", request.uri(), request.headers()["sec-websocket-protocol"].to_str().unwrap());
                    response.headers_mut().insert("sec-websocket-protocol", "goaal-v1".parse().unwrap());
                    Ok(response)
                };
                if let Ok(socket) = tokio_tungstenite::accept_hdr_async(stream, answer).await {
                    let _ = opened.send((asked, socket));
                }
            } else if line.contains("/v2/status") {
                let _ = stream.read(&mut start).await;
                let _ = stream.write_all(&http("200 OK", &format!(r#"{{"data":{{"status":"ok","sockets":{has_sockets}}}}}"#))).await;
            } else {
                let mut to = tokio::net::TcpStream::connect(relay.trim_start_matches("http://")).await.unwrap();
                // One request per connection, so that the next one comes past here too.
                let mut first = vec![0; line.len() + 2];
                stream.read_exact(&mut first).await.unwrap();
                first.extend_from_slice(b"connection: close\r\n");
                to.write_all(&first).await.unwrap();
                tokio::spawn(async move { tokio::io::copy_bidirectional(&mut stream, &mut to).await });
            }
        }
    });
    Room { url, sockets, calls }
}

#[tokio::test]
async fn a_socket_says_when_to_read_and_opens_again() {
    let url = relay();
    let mut room = room(url).await;
    let (ada, ben) = (computer(), computer());
    let goal = ada.create("Live");
    let shared = ada.sharing.share(&goal, Some(room.url.clone()), false).await.unwrap();
    let joined = text(&ben.sharing.join(text(&shared["code"]), None).await.unwrap()["tabId"]);
    // Nothing else could bring a change in time.
    let slow = Duration::from_secs(600);
    let options = WatcherOptions { poll: slow, fallback: slow, ping: Duration::from_millis(100), ..WatcherOptions::default() };
    ben.sharing.watch(options, |error| panic!("{error}")).await.unwrap();
    let (asked, mut socket) = room.next().await;
    let entry = ben.state()["shares"][0].clone();
    let auth = crypto::derive_room_auth(&text(&entry["key"]), &text(&entry["shareId"])).unwrap();
    assert_eq!(asked, format!("/v2/share/socket/{} goaal-v1, goaal-auth.{auth}, goaal-member.{}", text(&entry["shareId"]), text(&entry["memberId"])));
    until("the socket is open", async || ben.sharing.open_sockets().await.unwrap().len() == 1).await;
    assert_eq!(socket.next().await.unwrap().unwrap(), Message::text("ping"));

    ada.add(&goal, "From Ada");
    ada.sync().await;
    ben.sharing.idle().await.unwrap();
    assert!(ben.titles(&joined).is_empty());
    for odd in ["", "pong", "null", "{", r#"{"type":5}"#, r#"{"type":"members","joined":1}"#] {
        socket.send(Message::text(odd)).await.unwrap();
    }
    socket.send(Message::binary(vec![0xff, 0])).await.unwrap();
    socket.send(Message::text(r#"{"type":"version","version":2}"#)).await.unwrap();
    until("Ben reads when he is told", async || ben.titles(&joined) == ["From Ada"]).await;

    // A local change is pushed at once.
    ben.add(&joined, "From Ben");
    ben.sharing.local_change();
    until("Ben's change is sent", async || {
        ada.sharing.sync(None).await.unwrap();
        ada.titles(&goal) == ["From Ada", "From Ben"]
    })
    .await;

    // The connection breaks. After about a second there is a new one, and Ben catches up.
    drop(socket);
    ada.add(&goal, "Meanwhile");
    ada.sync().await;
    let (_, mut socket) = room.next().await;
    until("Ben catches up", async || ben.titles(&joined).len() == 3).await;

    // Too much is no reason to run out of memory.
    socket.send(Message::text("x".repeat(100_000))).await.unwrap();
    let (_, mut socket) = room.next().await;

    // Removed: one sync shows why.
    ada.sharing.remove(&goal, text(&entry["memberId"])).await.unwrap();
    socket.close(Some(CloseFrame { code: 4003.into(), reason: "removed".into() })).await.unwrap();
    until("Ben hears that he was removed", async || ben.state()["shares"].items().is_empty()).await;
    assert!(text(&ben.sharing.status().await.unwrap()["notices"][0]["reason"]).contains("removed you"));
    ben.sharing.unwatch().await.unwrap();
    for call in room.calls.lock().unwrap().iter() {
        assert!(!call.contains(&auth) && !call.contains(&text(&entry["key"])), "no secret is in an address: {call}");
    }
}
