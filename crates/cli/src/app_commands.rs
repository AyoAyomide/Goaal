//! The commands for the background app, its settings, and pairing with the hosted web app.
use goaal_base::{Json, Object, Text};

use crate::command_line::Call;
use crate::output::{print, print_json};
use crate::{App, Error, parts};

const SETTINGS: [(&str, &str); 3] = [("open", "open"), ("hosted-url", "hostedUrl"), ("name", "name")];

/// Runs the command if it is one of these. False when it is not.
pub fn run(app: &App, call: &Call) -> Result<bool, Error> {
    let directory = app.directory();
    match call.path.as_str() {
        "" | "start" => launch(app, call)?,
        "pair" => {
            let url = parts::start_preview(directory, port(call))?.url;
            let (code, link) = pairing_link(app, &url)?;
            print(&format!("Pairing code: {code} (works once, for 10 minutes)"))?;
            print(&format!("Or open: {link}"))?;
            if is_on(&call.options, "open") && parts::open_browser(&link).is_err() {
                eprintln!("Could not open a browser.");
            }
        }
        "unpair" => {
            let count = parts::unpair_all(directory)?;
            print(&format!("Unpaired {count} browser{}.", if count == 1 { "" } else { "s" }))?;
        }
        "config get" => match call.args[0].as_str().filter(|key| !key.is_empty()) {
            None => print_json(&parts::settings(directory)?)?,
            Some(key) => {
                let name = setting(key)?;
                print(&parts::settings(directory)?[name].as_text().map(Text::to_lossy).unwrap_or_default())?;
            }
        },
        "config set" => {
            let mut change = Object::new();
            change.set(setting(call.args[0].as_str().unwrap_or_default())?, &call.args[1]);
            print_json(&parts::change_settings(directory, &Json::Object(change))?)?;
        }
        "status" => print_json(&parts::preview_status(directory)?)?,
        "stop" => print_json(&parts::stop_preview(directory)?)?,
        "events" => parts::listen_events(directory, is_on(&call.options, "once"))?,
        _ => return Ok(false),
    }
    Ok(true)
}

fn setting(key: &str) -> Result<&'static str, Error> {
    let found = SETTINGS.iter().find(|(name, _)| *name == key).map(|(_, name)| *name);
    found.ok_or_else(|| format!("Unknown setting {key}. Use: open, hosted-url, name").into())
}

fn is_on(options: &Object, name: &str) -> bool {
    options.get(name).is_some_and(Json::is_truthy)
}

/// `--port` can stand before or after the command.
pub fn port(call: &Call) -> Option<u16> {
    call.options.get("port").or(call.global.get("port")).and_then(Json::as_integer).and_then(|port| u16::try_from(port).ok())
}

fn launch(app: &App, call: &Call) -> Result<(), Error> {
    let (hosted, local) = (is_on(&call.options, "hosted"), is_on(&call.options, "local"));
    if hosted && local {
        return Err("Use either --hosted or --local.".into());
    }
    let state = parts::start_preview(app.directory(), port(call))?;
    print(&format!("Goaal {} at {}", if state.already_running { "is already running" } else { "is running in the background" }, state.url))?;
    if state.updated {
        print("An older Goaal was still running. This version replaced it.")?;
    }
    print("Use goaal status to check it, or goaal stop to shut it down.")?;
    let is_off = |options: &Object| options.get("open").is_some_and(|open| !open.is_truthy());
    if is_off(&call.options) || is_off(&call.global) {
        return Ok(());
    }
    let settings = parts::settings(app.directory())?;
    let hosted = hosted || (!local && settings["open"] == *"hosted");
    let url = if hosted { pairing_link(app, &state.url)?.1 } else { state.url.clone() };
    if parts::open_browser(&url).is_err() {
        let shown = if hosted { settings["hostedUrl"].as_str().unwrap_or_default() } else { &state.url };
        eprintln!("Could not open a browser. Open {shown} yourself.");
    }
    Ok(())
}

/// The hosted site gets a one-time code after the #, which browsers never send to it.
fn pairing_link(app: &App, local_url: &str) -> Result<(String, String), Error> {
    let settings = parts::settings(app.directory())?;
    let code = parts::pairing_code(app.directory())?;
    let port = local_url.rsplit(':').next().unwrap_or_default().trim_end_matches('/');
    let link = format!("{}#pair={code}&port={port}", settings["hostedUrl"].as_str().unwrap_or_default());
    Ok((code, link))
}
