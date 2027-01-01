//! `goaal workspace`, `goaal folder` and `goaal move`, for goals online. Goals are in Drafts, or in a workspace,
//! where they can be in folders. online.rs keeps which place is in use.
use std::io::{IsTerminal as _, stdin};

use goaal_base::{Json, object};

use crate::command_line::Call;
use crate::goal_commands::confirm;
use crate::online::{Online, Workspace, not_online, place_name, refusal};
use crate::output::{plain, print, print_json, write};
use crate::server::{self, Place};
use crate::{App, Error, runtime};

/// The word for your own Drafts, where everything starts.
const DRAFTS: &str = "drafts";
/// The commands that take `--workspace`. The others would leave it out without a word.
const WITH_WORKSPACE: [&str; 16] =
    ["list", "tree", "search", "goal", "task", "playbook", "deadline", "attachment", "share", "export", "import", "chat", "folder", "move", "mcp", "wait"];

fn text<'a>(value: &'a Json, name: &str) -> &'a str {
    value[name].as_str().unwrap_or_default()
}

/// Such as `1 goal` or `3 goals`.
fn count(number: i64, one: &str, many: &str) -> String {
    format!("{number} {}", if number == 1 { one } else { many })
}

/// The ID, or the exact name, which only one of them may have. `what`: such as `workspace`. `list`: the command
/// that shows them.
fn choose<'a>(items: &'a [Json], id: &str, typed: &str, what: &str, list: &str) -> Result<&'a Json, Error> {
    if let Some(item) = items.iter().find(|item| text(item, id) == typed) {
        return Ok(item);
    }
    let named: Vec<&Json> = items.iter().filter(|item| text(item, "name") == typed).collect();
    let typed = plain(typed);
    match named.as_slice() {
        [] => Err(format!("There is no {what} with the ID or name \"{typed}\". To see them, run: {list}").into()),
        [item] => Ok(item),
        many => {
            let ids = many.iter().map(|item| plain(text(item, id))).collect::<Vec<_>>().join(", ");
            Err(format!("{} {what}s have the name \"{typed}\". Use an ID instead: {ids}", many.len()).into())
        }
    }
}

/// The places of this person, their own Drafts first. Drafts get a name here, also those of someone else.
fn places(online: &Online) -> Result<Json, Error> {
    let mut answer = runtime()?.block_on(online.workspaces())?;
    for place in answer.get_mut("workspaces").and_then(Json::as_list_mut).into_iter().flatten() {
        if is_drafts(place) {
            place.set("name", "Drafts");
        } else if place["kind"] == *DRAFTS {
            let name = format!("{}'s Drafts", text(place, "owner"));
            place.set("name", name);
        }
    }
    Ok(answer)
}

/// Your own. Those of someone else work as a workspace does, without folders.
fn is_drafts(place: &Json) -> bool {
    place["kind"] == *DRAFTS && place["role"] == "owner"
}

/// `drafts` always means Drafts, also when a workspace has that name.
fn choose_place<'a>(places: &'a Json, typed: &str) -> Result<&'a Json, Error> {
    let places = places["workspaces"].items();
    match places.iter().find(|place| typed == DRAFTS && is_drafts(place)) {
        Some(drafts) => Ok(drafts),
        None => choose(places, "id", typed, "workspace", "goaal workspace list"),
    }
}

/// `None` for your own Drafts.
fn workspace(place: &Json) -> Result<Option<Workspace>, Error> {
    if is_drafts(place) {
        return Ok(None);
    }
    Workspace::new(text(place, "id"), text(place, "name")).map(Some).ok_or_else(|| "The server gave this workspace an ID that goaal can't use.".into())
}

/// A workspace to change. Drafts can't be renamed or deleted.
fn own_workspace(place: &Json) -> Result<Workspace, Error> {
    let workspace = workspace(place)?.ok_or("Drafts can't be renamed or deleted. That is only possible with a workspace.")?;
    check_owner(place, &workspace)?;
    Ok(workspace)
}

fn check_owner(place: &Json, workspace: &Workspace) -> Result<(), Error> {
    if place["role"] == "owner" { Ok(()) } else { Err(refusal("owner-only", Some(workspace)).unwrap_or_default().into()) }
}

fn is_in_use(place: &Json, online: &Online) -> bool {
    match &online.workspace {
        Some(workspace) => place["id"] == *workspace.id,
        None => is_drafts(place),
    }
}

/// The place in use, as the server knows it.
fn place_in_use<'a>(places: &'a Json, online: &Online) -> Result<&'a Json, Error> {
    let found = places["workspaces"].items().iter().find(|place| is_in_use(place, online));
    found.ok_or_else(|| refusal("no-workspace", online.workspace.as_ref()).unwrap_or_default().into())
}

/// `--workspace`: another place for this command only.
pub fn for_one_command(call: &Call, online: Option<Online>, typed: &str) -> Result<Online, Error> {
    let group = call.path.split(' ').next().unwrap_or_default();
    if !WITH_WORKSPACE.contains(&group) {
        let command = format!("goaal {}", call.path);
        return Err(format!("--workspace does not work with {}. It is for commands that work with goals.", command.trim_end()).into());
    }
    let online = online.ok_or_else(not_online)?;
    if typed == DRAFTS {
        return Ok(online.at(None));
    }
    let places = match places(&online) {
        Ok(places) => places,
        // An agent starts this once, maybe before there is internet, and must not lose Goaal until it starts again. With
        // the ID there is nothing to look up. The server checks it with each request.
        Err(_) if group == "mcp" && is_workspace_id(typed) => return Ok(online.at(Workspace::new(typed, typed))),
        Err(error) => return Err(error),
    };
    let workspace = workspace(choose_place(&places, typed)?)?;
    Ok(online.at(workspace))
}

/// As the server makes them. A name must not count as one.
fn is_workspace_id(typed: &str) -> bool {
    typed.strip_prefix('w').is_some_and(|rest| rest.len() == 32 && rest.bytes().all(|byte| byte.is_ascii_hexdigit()))
}

/// Runs the command if it is one of these. False when it is not.
pub fn run(app: &App, call: &Call) -> Result<bool, Error> {
    let (group, name) = call.path.split_once(' ').unwrap_or((&call.path, ""));
    if !matches!(group, "workspace" | "folder" | "move") {
        return Ok(false);
    }
    let online = app.place.online.as_ref().ok_or_else(not_online)?;
    match group {
        "workspace" => workspace_command(online, call, name),
        "folder" => folder_command(app, online, call, name),
        _ => move_goals(app, online, call),
    }
    .map(|()| true)
}

fn workspace_command(online: &Online, call: &Call, name: &str) -> Result<(), Error> {
    let arg = |index: usize| call.args.get(index).and_then(Json::as_str).unwrap_or_default();
    match name {
        "" => print_json(place_in_use(&places(online)?, online)?)?,
        "list" => {
            let mut answer = places(online)?;
            for place in answer.get_mut("workspaces").and_then(Json::as_list_mut).into_iter().flatten() {
                let is_in_use = is_in_use(place, online);
                place.set("inUse", is_in_use);
            }
            print_json(&answer)?;
        }
        "create" => print_json(&runtime()?.block_on(online.create_workspace(arg(0)))?["workspace"])?,
        "rename" => {
            let workspace = own_workspace(choose_place(&places(online)?, arg(0))?)?;
            let renamed = runtime()?.block_on(online.rename_workspace(&workspace, arg(1)))?;
            let renamed = &renamed["workspace"];
            if is_in_use(renamed, online) {
                online.save_workspace(Workspace::new(&workspace.id, text(renamed, "name")))?;
            }
            print_json(renamed)?;
        }
        "delete" => delete_workspace(online, arg(0), call.options.get("confirm").and_then(Json::as_str))?,
        // `use`. Drafts are always there. Not asking for them helps when the server can't answer.
        _ => {
            let chosen = if arg(0) == DRAFTS { None } else { workspace(choose_place(&places(online)?, arg(0))?)? };
            let is_used = online.save_workspace(chosen.clone())?;
            print(&format!("The goaal command now works in {}.", place_name(chosen.as_ref())))?;
            if !is_used {
                print("That is for your goals online. Without --cloud it still works with the goals on this computer. To change that: goaal use cloud")?;
            }
            print("Agents that use goaal mcp follow after you restart them.")?;
        }
    }
    Ok(())
}

fn delete_workspace(online: &Online, typed: &str, confirmed: Option<&str>) -> Result<(), Error> {
    let places = places(online)?;
    let place = choose_place(&places, typed)?;
    let workspace = own_workspace(place)?;
    let name = plain(&workspace.name);
    let goals = place["goals"].as_integer().map_or_else(|| "all its goals".to_owned(), |goals| count(goals, "goal", "goals"));
    let others = place["people"].as_integer().unwrap_or(1) - 1;
    let others = if others > 0 { format!(" {} can't use it anymore either.", count(others, "other person", "other people")) } else { String::new() };
    let what = format!("This deletes the workspace \"{name}\" with {goals}, and all files, chats and history in it. Nothing brings them back.{others}");
    let typed = match confirmed {
        Some(name) => name.to_owned(),
        None if stdin().is_terminal() => {
            write(&format!("{what}\nType the name of the workspace to delete it: "))?;
            let mut line = String::new();
            stdin().read_line(&mut line)?;
            line.trim_end_matches(['\r', '\n']).to_owned()
        }
        None => return Err(format!("{what}\nNothing was deleted. To delete it, add: --confirm \"{name}\"").into()),
    };
    if typed != workspace.name {
        return Err(format!("That is not the exact name of the workspace \"{name}\". Nothing was deleted.").into());
    }
    let mut answer = runtime()?.block_on(online.delete_workspace(&workspace, &typed))?;
    answer.set("name", &workspace.name);
    answer.set("goals", &place["goals"]);
    print_json(&answer)?;
    // Not Drafts by itself: a script would go on there without knowing it.
    if is_in_use(place, online) {
        eprintln!("The goaal command still works in this workspace, so other commands will fail. Choose another place, such as: goaal workspace use drafts");
    }
    Ok(())
}

fn folder_command(app: &App, online: &Online, call: &Call, name: &str) -> Result<(), Error> {
    let arg = |index: usize| call.args.get(index).cloned().unwrap_or_default();
    let Some(workspace) = &online.workspace else {
        runtime()?.block_on(online.check_workspaces())?;
        return Err("Drafts have no folders. Choose a workspace with --workspace <workspace>, or for all commands with: goaal workspace use <workspace>".into());
    };
    // The server also takes the exact name of a folder as its ID.
    let result = match name {
        "list" => {
            let list = app.call("list_goals", &object! {})?;
            let folders = list["folders"].items().iter().map(|folder| {
                let mut folder = folder.clone();
                let goals = goals_in(&list, &folder);
                folder.set("goals", goals as f64);
                folder
            });
            object! { "workspace"?: list.get("workspace"), "folders": folders.collect::<Json>() }
        }
        "create" => app.call("create_folder", &object! { "name": arg(0) })?,
        "rename" => app.call("rename_folder", &object! { "folderId": arg(0), "name": arg(1) })?,
        "put" => app.call("put_in_folder", &object! { "tabId": arg(0), "folderId": arg(1) })?,
        "out" => app.call("put_in_folder", &object! { "tabId": arg(0), "folderId": Json::Null })?,
        _ => {
            check_owner(place_in_use(&places(online)?, online)?, workspace)?;
            let list = app.call("list_goals", &object! {})?;
            let folder = choose(list["folders"].items(), "folderId", arg(0).as_str().unwrap_or_default(), "folder", "goaal folder list")?;
            let goals = count(goals_in(&list, folder), "goal", "goals");
            let what = format!("the folder \"{}\" and the {goals} in it", plain(text(folder, "name")));
            if !call.options.get("yes").is_some_and(Json::is_truthy) && !confirm(&format!("Delete {what}?"))? {
                if stdin().is_terminal() {
                    return Ok(print("Nothing was deleted.")?);
                }
                return Err(format!("This deletes {what}. Nothing was deleted. To delete them, add: --yes").into());
            }
            app.call("delete_folder", &object! { "folderId": &folder["folderId"] })?
        }
    };
    Ok(print_json(&result)?)
}

fn goals_in(list: &Json, folder: &Json) -> i64 {
    list["goals"].items().iter().filter(|goal| goal["folderId"].as_text().is_some() && goal["folderId"].same(&folder["folderId"])).count() as i64
}

fn move_goals(app: &App, online: &Online, call: &Call) -> Result<(), Error> {
    let option = |name: &str| call.options.get(name).and_then(Json::as_str);
    let places = places(online)?;
    let from = place_in_use(&places, online)?;
    let to = choose_place(&places, option("to").unwrap_or_default())?;
    let target = workspace(to)?;
    if from["id"].same(&to["id"]) {
        let place = place_name(target.as_ref());
        return Err(format!("The goals are in {place} already. To put a goal in a folder there, run: goaal folder put <goal> <folder>").into());
    }
    if let Some(workspace) = &online.workspace {
        check_owner(from, workspace)?;
    }
    if to["role"] != "owner" && !to["write"].is_truthy() {
        return Err(refusal("no-write", target.as_ref()).unwrap_or_default().into());
    }
    let folder = match (option("folder"), &target) {
        (Some(_), _) if to["kind"] == *DRAFTS => return Err("Drafts have no folders. Leave out --folder.".into()),
        (Some(folder), _) => Some(folder_in(app, &online.at(target.clone()), to, folder)?),
        (None, _) => None,
    };
    let list = app.call("list_goals", &object! {})?;
    let mut goals: Vec<Json> = Vec::new();
    for typed in call.args[0].items().iter().filter_map(Json::as_str) {
        let is_it = |goal: &&Json| text(goal, "tabId") == typed || text(goal, "rootId") == typed || text(goal, "shortId").eq_ignore_ascii_case(typed.trim());
        let Some(goal) = list["goals"].items().iter().find(is_it) else {
            let place = place_name(online.workspace.as_ref());
            return Err(format!("There is no goal with the ID {} in {place}. No goal was moved. To see the IDs, run: goaal list", plain(typed)).into());
        };
        if !goals.iter().any(|other| other.same(&goal["tabId"])) {
            goals.push(goal["tabId"].clone());
        }
    }
    let input = object! { "from": &from["id"], "to": &to["id"], "goals": goals, "folderId"?: folder };
    let mut answer = runtime()?.block_on(online.move_goals(&input, target.as_ref()))?;
    answer.set("to", object! { "id": &to["id"], "name": &to["name"] });
    Ok(print_json(&answer)?)
}

/// The ID of a folder in another place.
fn folder_in(app: &App, online: &Online, place: &Json, typed: &str) -> Result<Json, Error> {
    // Without the read permission nobody can look it up here, and a computer of the owner can lack it too. Then the server
    // says whether it is right.
    if !place["read"].is_truthy() {
        return Ok(typed.into());
    }
    let there = Place { directory: app.place.directory.clone(), online: Some(online.clone()) };
    let list = runtime()?.block_on(server::call(&there, "list_goals", &object! {}, Json::List(Vec::new())))?.0?;
    let see = format!("goaal folder list --workspace {}", text(place, "id"));
    Ok(choose(list["folders"].items(), "folderId", typed, "folder", &see)?["folderId"].clone())
}
