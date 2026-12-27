//! For scripts/compare-store.ts, which gives the same work to this and to the TypeScript version.
//! `store <folder>` reads one JSON request per line, and answers each with one line.
use std::io::{BufRead as _, Write as _, stdin, stdout};
use std::path::Path;

use goaal_base::{Json, object};
use goaal_store::{Changes, Repository, Result, Swap};

fn answer(store: &Repository, request: &Json) -> Result<Json> {
    let text = |name: &str| request[name].as_str().unwrap_or_default();
    let revision = request["revision"].as_integer().unwrap_or(-1);
    Ok(match text("do") {
        "read" => {
            let snapshot = store.read()?;
            object! { "revision": snapshot.revision, "workspace": snapshot.workspace }
        }
        "swap" => {
            let changes = request.get("changes").map(|changes| Changes {
                goals: changes["goals"].items().iter().filter_map(Json::as_str).map(str::to_owned).collect(),
                order: changes["order"].is_truthy(),
            });
            match store.compare_and_swap(revision, request["workspace"].clone(), changes.as_ref())? {
                Swap::Saved(saved) => object! { "conflict": false, "revision": saved.revision, "workspace": saved.workspace },
                Swap::Conflict(saved) => object! { "conflict": true, "revision": saved.revision, "workspace": saved.workspace },
            }
        }
        // Many processes do this at once: no title may be lost.
        "add" => {
            store.update(|workspace| {
                let tree = workspace.get_mut("tabs").and_then(Json::as_list_mut).and_then(|tabs| tabs[0].get_mut("tree")).expect("a goal");
                if tree.get("children").is_none() {
                    tree.set("children", Json::List(Vec::new()));
                }
                tree.get_mut("children").and_then(Json::as_list_mut).expect("children").push(object! { "id": text("id"), "title": &request["title"] });
                Ok::<_, goaal_store::Error>(())
            })?;
            Json::Null
        }
        "history" => store.goal_history(text("id"), request["version"].as_str())?.into(),
        "restore" => {
            store.restore_goal(text("id"), text("version"), revision)?.map(|saved| object! { "workspace": saved.workspace, "revision": saved.revision }).into()
        }
        "share" => store.enable_shared_ids(text("id")).map(|()| Json::Null)?,
        "inline" => {
            let mut workspace = store.read()?.workspace.unwrap_or_default();
            store.attachments().inline_workspace(&mut workspace)?;
            workspace
        }
        _ => Json::Null,
    })
}

fn main() {
    let folder = std::env::args().nth(1).expect("a folder");
    let store = Repository::new(Path::new(&folder)).expect("a store");
    for line in stdin().lock().lines() {
        let request: Json = line.expect("a line").parse().expect("JSON");
        let reply = match answer(&store, &request) {
            Ok(value) => object! { "value": value },
            Err(error) => object! { "error": error.message },
        };
        println!("{reply}");
        stdout().flush().expect("an open pipe");
    }
}
