//! For scripts/compare-chats.ts, which gives the same work to this and to the TypeScript version.
//! `chats <folder>` reads one JSON request per line, and answers each with one line.
use std::cell::Cell;
use std::collections::HashSet;
use std::io::{BufRead as _, Write as _, stdin, stdout};
use std::path::Path;
use std::rc::Rc;

use goaal_base::{Json, list, object};
use goaal_store::Chats;
use goaal_store::chat_history::{HistoryPage, goal_work, read_chat_history};
use goaal_store::chat_shared::{MergeOptions, fit_chats, has_more, merge_wire, needs_rebuild, parse_wire, to_wire, wire_digest};
use goaal_tools::ToolError;
use goaal_tools::chat_tools::{call_chat_tool, call_goal_tool_with_chats, reopen_chat};
use goaal_tools::work_tools::call_work_tool;

fn answer(chats: &Chats, clock: &Cell<i64>, request: &Json) -> Result<Json, ToolError> {
    if let Some(now) = request["now"].as_integer() {
        clock.set(now);
    }
    let text = |name: &str| request[name].as_str().unwrap_or_default();
    let (goal_id, input) = (text("goalId"), &request["input"]);
    Ok(match text("do") {
        "chat" => call_chat_tool(chats, text("name"), input)?,
        "work" => call_work_tool(chats, text("name"), input)?,
        "goal" => call_goal_tool_with_chats(chats, text("name"), input)?,
        "reopen" => reopen_chat(chats, goal_id, &request["taskId"], None)?.into(),
        "goals" => chats.goals()?,
        "save" => {
            chats.workspace().compare_and_swap(chats.workspace().read()?.revision, request["workspace"].clone(), None)?;
            Json::Null
        }
        "history" => {
            let page = &request["page"];
            let page = HistoryPage {
                newest: page["newest"].as_integer(),
                post: page["post"].as_str().map(str::to_owned),
                search: page["search"].as_str().map(str::to_owned),
            };
            read_chat_history(chats, request["goalId"].as_str(), &page)?
        }
        "goalWork" => goal_work(chats, goal_id)?,
        "changes" => {
            let changes = chats.workspace().tables()?.map(|tables| tables.chats().changes()).transpose()?.unwrap_or_default();
            changes.iter().map(|change| list![&change.goal_id, change.work, change.messages]).collect()
        }
        "readGoal" => object! {
            "threads": chats.read_goal(goal_id)?, "team": chats.read_goal_team(goal_id)?, "shared": chats.read_goal_shared(goal_id)?,
            "saves": chats.read_saves(goal_id)?,
        },
        // What the sharing of goals does with chats.
        "merge" => {
            let Some(wire) = parse_wire(&request["wire"]) else { return Ok("no chats".into()) };
            let other_tasks: HashSet<String> = request["otherTasks"].items().iter().filter_map(Json::as_str).map(str::to_owned).collect();
            chats.change(goal_id, |goal| {
                let earlier = goal.earlier.clone();
                let earlier_of = |task: &Json| earlier.iter().find(|(id, _)| *task == **id).map(|(_, messages)| messages.clone()).unwrap_or_default();
                let options = MergeOptions {
                    goal_id,
                    data_directory: chats.directory(),
                    me: text("me"),
                    now: clock.get(),
                    other_tasks: &other_tasks,
                    earlier: &earlier_of,
                };
                merge_wire(&mut goal.threads, &mut goal.shared, &wire, &options);
                Ok::<_, ToolError>(object! { "wire": wire, "threads": goal.threads.clone(), "shared": &goal.shared })
            })?
        }
        "wire" => {
            let (threads, shared) = (chats.read_goal(goal_id)?, chats.read_goal_shared(goal_id)?);
            let threads: Vec<Json> = threads.into_iter().filter(goaal_store::chat_schema::has_chat).collect();
            let wire = to_wire(&threads, &shared, &request["me"], request["since"].as_str());
            let (fitted, trimmed) = fit_chats(&wire, request["budget"].as_integer().unwrap_or(0) as usize);
            let me = request["me"]["id"].as_str().unwrap_or_default();
            object! {
                "rebuild": needs_rebuild(&shared, &threads), "trimmed": trimmed, "more": has_more(&wire, Some(&fitted), me), "less": has_more(&fitted, Some(&wire), me),
                "all": has_more(&fitted, None, me), "wire": wire, "fitted": fitted,
            }
        }
        // With fixed IDs, so that both versions must make the same fingerprint.
        "digest" => wire_digest(parse_wire(&request["wire"]).as_ref(), text("me")).into(),
        other => return Err(ToolError::new(format!("Unknown request: {other}"))),
    })
}

fn main() {
    let folder = std::env::args().nth(1).expect("a folder");
    let clock = Rc::new(Cell::new(goaal_base::time::now()));
    let real_clock = std::env::var_os("GOAAL_COMPARE_CLOCK").is_some();
    let mut chats = Chats::new(Path::new(&folder)).expect("a store");
    if !real_clock {
        let clock = Rc::clone(&clock);
        chats = chats.with_clock(move || clock.get());
    }
    for line in stdin().lock().lines() {
        let request: Json = line.expect("a line").parse().expect("JSON");
        let reply = match answer(&chats, &clock, &request) {
            Ok(value) => object! { "value": value },
            Err(error) => object! { "error": error.message },
        };
        println!("{reply}");
        stdout().flush().expect("an open pipe");
    }
}
