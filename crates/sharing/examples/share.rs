//! For scripts/compare-sharing.ts, which shares goals between this and the TypeScript version.
//! `share <folder>` reads one JSON request per line, and answers each with one line.
//! `share relay <folder> <port>` runs a relay and prints its address.
use std::io::{BufRead as _, Write as _, stdin, stdout};
use std::path::Path;

use goaal_base::{Json, object};
use goaal_rules::Rules;
use goaal_sharing::relay::start_relay;
use goaal_sharing::{NotPorted, ShareOptions, Sharing, WatcherOptions, code, crypto};
use goaal_store::{Repository, Result, Swap};

async fn answer(store: &Repository, sharing: &Sharing, rules: &Rules, request: &Json) -> Result<Json> {
    let text = |name: &str| request[name].as_str().unwrap_or_default().to_owned();
    let given = |name: &str| request[name].as_str().map(str::to_owned);
    Ok(match text("do").as_str() {
        "read" => {
            let snapshot = store.read()?;
            object! { "revision": snapshot.revision, "workspace": snapshot.workspace }
        }
        "swap" => match store.compare_and_swap(request["revision"].as_integer().unwrap_or(-1), request["workspace"].clone(), None)? {
            Swap::Saved(saved) => object! { "conflict": false, "revision": saved.revision },
            Swap::Conflict(saved) => object! { "conflict": true, "revision": saved.revision },
        },
        "share" => sharing.share(text("tabId"), given("relay"), request["chats"].is_truthy()).await?,
        "join" => sharing.join(text("code"), request.get("profile").cloned()).await?,
        "updateProfile" => sharing.update_profile(text("tabId"), request["profile"].clone()).await?,
        "setChats" => sharing.set_chats(text("tabId"), request["on"].is_truthy()).await?,
        "sync" => sharing.sync(None).await?,
        "members" => sharing.members(text("tabId")).await?,
        "remove" => sharing.remove(text("tabId"), text("memberId")).await?,
        "setRelay" => sharing.set_relay(given("relay")).await?,
        "stop" => sharing.stop(text("tabId")).await?,
        "leave" => sharing.leave(text("tabId")).await?,
        "status" => sharing.status().await?,
        "dismissNotices" => sharing.dismiss_notices().await?,
        "watch" => sharing.watch(WatcherOptions::default(), |error| eprintln!("{error}")).await.map(|()| Json::Null)?,
        "unwatch" => sharing.unwatch().await.map(|()| Json::Null)?,
        "localChange" => {
            sharing.local_change();
            sharing.idle().await?;
            Json::Null
        }
        "openSockets" => sharing.open_sockets().await?.into(),
        "encryptGoal" => crypto::encrypt_goal(&text("key"), &text("shareId"), &request["goal"].to_string())?.into_json(),
        "decryptGoal" => {
            let payload = crypto::EncryptedPayload::from_json(&request["payload"]).ok_or_else(|| goaal_store::Error::new("No payload"))?;
            crypto::decrypt_goal(&text("key"), &text("shareId"), &payload)?.parse()?
        }
        "encryptName" => crypto::encrypt_name(rules, &text("key"), &text("shareId"), &text("memberId"), &request["name"])?.into_json(),
        "decryptMember" => crypto::decrypt_member(rules, &text("key"), &text("shareId"), &text("memberId"), &request["payload"]),
        "auth" => {
            let auth = crypto::derive_room_auth(&text("key"), &text("shareId"))?;
            object! { "auth": &auth, "verifier": crypto::room_verifier(&auth)? }
        }
        "invite" => {
            let share = code::parse_invite(&text("code"), &text("default"))?;
            object! { "relay": &share.relay, "shareId": &share.share_id, "key": &share.key, "code": code::make_code(&share, &text("default"))?, "link": code::make_link(&share) }
        }
        other => return Err(goaal_store::Error::new(format!("Unknown request: {other}"))),
    })
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args[1] == "relay" {
        let relay = start_relay("127.0.0.1", args[3].parse().expect("a port"), Path::new(&args[2])).await.expect("a relay");
        println!("http://{}", relay.address);
        relay.wait().await.expect("the relay runs");
        return;
    }
    let folder = Path::new(&args[1]);
    let store = Repository::new(folder).expect("a store");
    // Never the real relay: a share without an address fails.
    let options = ShareOptions { default_relay: String::new(), relay: None };
    let sharing = Sharing::start(folder, options, || Box::new(NotPorted)).expect("sharing");
    let rules = Rules::new().expect("the rules");
    for line in stdin().lock().lines() {
        let request: Json = line.expect("a line").parse().expect("JSON");
        let reply = match answer(&store, &sharing, &rules, &request).await {
            Ok(value) => object! { "value": value },
            Err(error) => object! { "error": error.message },
        };
        println!("{reply}");
        stdout().flush().expect("the output is open");
    }
    sharing.close().await;
}
