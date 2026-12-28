//! `goaal share`. The server shares and syncs, and goes on with it in the background.
use goaal_base::{Json, object};

use crate::command_line::Call;
use crate::output::print_json;
use crate::{App, Error};

/// Runs the command if it is one of these. False when it is not.
pub fn run(app: &App, call: &Call) -> Result<bool, Error> {
    let Some(name) = call.path.strip_prefix("share ") else { return Ok(false) };
    let option = |name: &str| call.options.get(name).and_then(Json::as_str);
    let arg = |index: usize| call.args.get(index).filter(|arg| !arg.is_null());
    let profile = || {
        let kind = if option("provider").is_some() { "agent" } else { "person" };
        object! { "name"?: option("name"), "kind": kind, "providerHandle"?: option("provider") }
    };
    let input = match name {
        "create" => object! { "goal"?: arg(0), "relay"?: option("relay"), "chats": call.options.get("chats").is_none_or(Json::is_truthy) },
        "join" => object! { "code"?: arg(0), "profile"?: option("name").or(option("provider")).map(|_| profile()) },
        "profile" => object! { "goal"?: arg(0), "profile": profile() },
        "chats" => {
            let on = match arg(0).and_then(Json::as_str) {
                Some("on") => true,
                Some("off") => false,
                _ => return Err("Use on or off, for example: goaal share chats off gl_kfm".into()),
            };
            object! { "goal"?: arg(1), "on": on }
        }
        "relay" => object! { "relay"?: arg(0), "reset": call.options.get("reset").is_some_and(Json::is_truthy) },
        "remove" => object! { "member"?: arg(0), "goal"?: arg(1) },
        "members" | "stop" | "leave" => object! { "goal"?: arg(0) },
        "status" | "sync" => object! {},
        _ => return Ok(false),
    };
    print_json(&app.call(&format!("share_{name}"), &input)?)?;
    Ok(true)
}
