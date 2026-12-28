//! The commands for the background app, its settings, and pairing with the hosted web app.
use std::env;
use std::process::{Command, Stdio};
use std::thread::sleep;
use std::time::{Duration, Instant};

use goaal_base::{Json, Object, Text, object};

use crate::command_line::Call;
use crate::events::listen_events;
use crate::output::{print, print_json};
use crate::server::{Port, Started, start, status, stop};
use crate::{App, Error, runtime};

const SETTINGS: [(&str, &str); 3] = [("open", "open"), ("hosted-url", "hostedUrl"), ("name", "name")];

/// Runs the command if it is one of these. False when it is not.
pub fn run(app: &App, call: &Call) -> Result<bool, Error> {
    let directory = app.directory();
    match call.path.as_str() {
        "" | "start" => launch(app, call)?,
        "pair" => {
            let started = start_app(app, port(call))?;
            let (code, link) = pairing_link(app, &started)?;
            print(&format!("Pairing code: {code} (works once, for 10 minutes)"))?;
            print(&format!("Or open: {link}"))?;
            if is_on(&call.options, "open") && open_in_browser(&link).is_err() {
                eprintln!("Could not open a browser.");
            }
        }
        "unpair" => {
            let count = app.call("unpair", &object! {})?["count"].as_integer().unwrap_or_default();
            print(&format!("Unpaired {count} browser{}.", if count == 1 { "" } else { "s" }))?;
        }
        "config get" => match call.args[0].as_str().filter(|key| !key.is_empty()) {
            None => print_json(&settings(app)?)?,
            Some(key) => {
                let name = setting(key)?;
                print(&settings(app)?[name].as_text().map(Text::to_lossy).unwrap_or_default())?;
            }
        },
        "config set" => {
            let mut change = Object::new();
            change.set(setting(call.args[0].as_str().unwrap_or_default())?, &call.args[1]);
            print_json(&app.call("settings_write", &object! { "change": change })?)?;
        }
        "status" => print_json(&runtime()?.block_on(status(directory))?)?,
        "stop" => print_json(&runtime()?.block_on(stop(directory))?)?,
        "events" => runtime()?.block_on(listen_events(directory, is_on(&call.options, "once")))?,
        _ => return Ok(false),
    }
    Ok(true)
}

fn settings(app: &App) -> Result<Json, Error> {
    app.call("settings_read", &object! {})
}

fn start_app(app: &App, port: Option<u16>) -> Result<Started, Error> {
    runtime()?.block_on(start(app.directory(), port.map_or(Port::Usual, Port::This)))
}

fn setting(key: &str) -> Result<&'static str, Error> {
    let found = SETTINGS.iter().find(|(name, _)| *name == key).map(|(_, name)| *name);
    found.ok_or_else(|| format!("Unknown setting {key}. Use: open, hosted-url, name").into())
}

fn is_on(options: &Object, name: &str) -> bool {
    options.get(name).is_some_and(Json::is_truthy)
}

/// `--port` can stand before or after the command.
fn port(call: &Call) -> Option<u16> {
    call.options.get("port").or(call.global.get("port")).and_then(Json::as_integer).and_then(|port| u16::try_from(port).ok())
}

fn launch(app: &App, call: &Call) -> Result<(), Error> {
    let (hosted, local) = (is_on(&call.options, "hosted"), is_on(&call.options, "local"));
    if hosted && local {
        return Err("Use either --hosted or --local.".into());
    }
    let state = start_app(app, port(call))?;
    let local_url = state.server.url();
    print(&format!("Goaal {} at {local_url}", if state.already_running { "is already running" } else { "is running in the background" }))?;
    if state.updated {
        print("An older Goaal was still running. This version replaced it.")?;
    }
    print("Use goaal status to check it, or goaal stop to shut it down.")?;
    let is_off = |options: &Object| options.get("open").is_some_and(|open| !open.is_truthy());
    if is_off(&call.options) || is_off(&call.global) {
        return Ok(());
    }
    let settings = settings(app)?;
    let hosted = hosted || (!local && settings["open"] == *"hosted");
    let url = if hosted { pairing_link(app, &state)?.1 } else { local_url.clone() };
    if open_in_browser(&url).is_err() {
        let shown = if hosted { settings["hostedUrl"].as_str().unwrap_or_default() } else { &local_url };
        eprintln!("Could not open a browser. Open {shown} yourself.");
    }
    Ok(())
}

/// The hosted site gets a one-time code after the #, which browsers never send to it.
fn pairing_link(app: &App, started: &Started) -> Result<(String, String), Error> {
    let settings = settings(app)?;
    let code = app.call("pair", &object! {})?["code"].as_str().unwrap_or_default().to_owned();
    let link = format!("{}#pair={code}&port={}", settings["hostedUrl"].as_str().unwrap_or_default(), started.server.port);
    Ok((code, link))
}

/// Opens the web app in the browser.
fn open_in_browser(url: &str) -> Result<(), Error> {
    let (program, args): (&str, &[&str]) = match env::consts::OS {
        "macos" => ("open", &[]),
        "windows" => ("rundll32.exe", &["url.dll,FileProtocolHandler"]),
        _ => ("xdg-open", &[]),
    };
    #[cfg(windows)]
    crate::server::keep_own_output();
    let mut child = Command::new(program).args(args).arg(url).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn()?;
    let end = Instant::now() + Duration::from_secs(10);
    while Instant::now() < end {
        if let Some(status) = child.try_wait()? {
            return if status.success() { Ok(()) } else { Err(format!("{program} ended with {status}.").into()) };
        }
        sleep(Duration::from_millis(20));
    }
    child.kill()?;
    child.wait()?;
    Err(format!("{program} did not finish.").into())
}
