//! `goaal share` and `goaal relay`.
use std::path::Path;

use goaal_base::{Json, Object, object};
use goaal_sharing::{Sharing, relay::start_relay};

use crate::app_commands::start_app;
use crate::command_line::Call;
use crate::goal_commands::goal_id;
use crate::output::print_json;
use crate::{App, Error, runtime};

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
    let profile = || -> Result<Json, Error> {
        let kind = if option("provider").is_some() { "agent" } else { "person" };
        let profile = object! { "name"?: option("name"), "kind": kind, "providerHandle"?: option("provider") };
        Ok(store.rules()?.ask("memberProfile", &[&profile])?)
    };
    let sharing = Sharing::open(app.directory())?;
    let runtime = runtime()?;
    runtime.spawn(async {
        if tokio::signal::ctrl_c().await.is_ok() {
            goaal_store::release_held();
            std::process::exit(130);
        }
    });
    let result = match name {
        "create" => {
            let chats = call.options.get("chats").is_none_or(Json::is_truthy);
            runtime.block_on(sharing.share(goal(0)?, option("relay").map(str::to_owned), chats)).map(|mut result| {
                keep_syncing(app);
                result
                    .set("note", "Send the code only to people you trust: anyone with it can read and edit this goal. They join with: goaal share join <code>");
                result
            })
        }
        "join" => {
            let profile = if option("name").or(option("provider")).is_some() { Some(profile()?) } else { None };
            runtime.block_on(sharing.join(text(0), profile)).inspect(|_| keep_syncing(app))
        }
        "profile" => runtime.block_on(sharing.update_profile(goal(0)?, profile()?)),
        "chats" => {
            let on = match text(0) {
                "on" => true,
                "off" => false,
                _ => return Err("Use on or off, for example: goaal share chats off gl_kfm".into()),
            };
            runtime.block_on(sharing.set_chats(goal(1)?, on))
        }
        "relay" => {
            let is_reset = call.options.get("reset").is_some_and(Json::is_truthy);
            if is_reset || !text(0).is_empty() {
                runtime.block_on(sharing.set_relay((!is_reset).then(|| text(0).to_owned())))
            } else {
                runtime.block_on(sharing.status()).map(|status| object! { "relay": &status["relay"] })
            }
        }
        "status" => runtime.block_on(sharing.status()),
        "sync" => runtime.block_on(sharing.sync(None)),
        "members" => runtime.block_on(sharing.members(goal(0)?)),
        "remove" => runtime.block_on(sharing.remove(goal(1)?, text(0))),
        "stop" => runtime.block_on(sharing.stop(goal(0)?)),
        "leave" => runtime.block_on(sharing.leave(goal(0)?)),
        _ => return Ok(false),
    };
    runtime.block_on(sharing.close());
    print_json(&result?)?;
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
    runtime()?.block_on(async {
        let relay = start_relay(host, port as u16, Path::new(folder)).await?;
        eprintln!("Goaal relay listening on http://{host}:{port} (data in {folder}). Press Ctrl+C to stop.");
        Ok(relay.wait().await?)
    })
}
