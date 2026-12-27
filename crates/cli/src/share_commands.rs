//! `goaal share` and `goaal relay`.
use std::path::Path;

use goaal_base::{Json, Object, object};

use crate::app_commands::start_app;
use crate::command_line::Call;
use crate::goal_commands::goal_id;
use crate::output::print_json;
use crate::parts::{self, Share};
use crate::{App, Error};

/// Runs the command if it is one of these. False when it is not.
pub fn run(app: &App, call: &Call) -> Result<bool, Error> {
    if call.path == "relay" {
        return relay(call).map(|()| true);
    }
    let Some(name) = call.path.strip_prefix("share ") else { return Ok(false) };
    let option = |name: &str| call.options.get(name).and_then(Json::as_str);
    let text = |index: usize| call.args.get(index).and_then(Json::as_str).unwrap_or_default();
    let store = app.repository()?;
    let goal = |index: usize| goal_id(store, call.args.get(index).unwrap_or(&Json::Null));
    let share = |action: Share<'_>| parts::share(store, action);
    let profile = || -> Result<Json, Error> {
        let kind = if option("provider").is_some() { "agent" } else { "person" };
        let profile = object! { "name"?: option("name"), "kind": kind, "providerHandle"?: option("provider") };
        Ok(store.rules()?.ask("memberProfile", &[&profile])?)
    };
    let result = match name {
        "create" => {
            let chats = call.options.get("chats").is_none_or(Json::is_truthy);
            let mut result = share(Share::Create { goal: &goal(0)?, relay: option("relay"), chats })?;
            keep_syncing(app);
            result.set("note", "Send the code only to people you trust: anyone with it can read and edit this goal. They join with: goaal share join <code>");
            result
        }
        "join" => {
            let profile = if option("name").or(option("provider")).is_some() { Some(profile()?) } else { None };
            let result = share(Share::Join { code: text(0), profile })?;
            keep_syncing(app);
            result
        }
        "profile" => share(Share::Profile { goal: &goal(0)?, profile: profile()? })?,
        "chats" => {
            let on = match text(0) {
                "on" => true,
                "off" => false,
                _ => return Err("Use on or off, for example: goaal share chats off gl_kfm".into()),
            };
            share(Share::Chats { goal: &goal(1)?, on })?
        }
        "relay" => {
            let is_reset = call.options.get("reset").is_some_and(Json::is_truthy);
            if is_reset || !text(0).is_empty() {
                share(Share::Relay(if is_reset { "" } else { text(0) }))?
            } else {
                object! { "relay": &share(Share::Status)?["relay"] }
            }
        }
        "status" => share(Share::Status)?,
        "sync" => share(Share::Sync)?,
        "members" => share(Share::Members(&goal(0)?))?,
        "remove" => share(Share::Remove { goal: &goal(1)?, member: text(0) })?,
        "stop" => share(Share::Stop(&goal(0)?))?,
        "leave" => share(Share::Leave(&goal(0)?))?,
        _ => return Ok(false),
    };
    print_json(&result)?;
    Ok(true)
}

/// Shared goals sync in the background app, so keep it running.
fn keep_syncing(app: &App) {
    if let Err(error) = start_app(app, None) {
        eprintln!("Shared, but the background app could not start ({error}). Run goaal to keep it in sync.");
    }
}

fn relay(call: &Call) -> Result<(), Error> {
    // `--port` is also an option of `goaal` itself, so it can be there.
    let given = |options: &Object| options.get("port").map(|port| port.as_number().unwrap_or(f64::NAN));
    let port = given(&call.options).or_else(|| given(&call.global)).unwrap_or(8787.0);
    if port.fract() != 0.0 || !(0.0..=65535.0).contains(&port) {
        return Err("Port must be a number from 0 to 65535.".into());
    }
    let text = |name: &str| call.options.get(name).and_then(Json::as_str).unwrap_or_default();
    let (host, folder) = (text("host"), text("relayDir"));
    parts::run_relay(port as u16, host, Path::new(folder), || {
        eprintln!("Goaal relay listening on http://{host}:{port} (data in {folder}). Press Ctrl+C to stop.")
    })
}
