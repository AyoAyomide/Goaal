//! The commands for the background app and its settings.
use std::env;
use std::process::{Command, Stdio};
use std::thread::sleep;
use std::time::{Duration, Instant};

use goaal_base::{Json, Object, Text, object};

use crate::command_line::Call;
use crate::events::{WaitState, listen_events, wait_for_task};
use crate::output::{print, print_json};
use crate::server::{Port, Started, start, status, stop};
use crate::{App, Error, runtime};

const SETTINGS: [&str; 1] = ["name"];

/// Runs the command if it is one of these. False when it is not.
pub fn run(app: &App, call: &Call) -> Result<bool, Error> {
    let directory = app.directory();
    match call.path.as_str() {
        "" | "start" => launch(app, call)?,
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
        "status" => {
            let mut state = runtime()?.block_on(status(directory))?;
            if let Some(online) = &app.place.online {
                state.set("using", "cloud");
                state.set("server", online.server());
            }
            print_json(&state)?;
        }
        "stop" => print_json(&runtime()?.block_on(stop(directory))?)?,
        "events" => {
            let types: Vec<String> =
                call.options.get("type").map(|list| list.items().iter().filter_map(Json::as_str).map(str::to_owned).collect()).unwrap_or_default();
            runtime()?.block_on(listen_events(directory, is_on(&call.options, "once"), &types))?;
        }
        "wait" => {
            let task = call.args.first().and_then(Json::as_str).unwrap_or_default();
            let wanted = WaitState::parse(call.options.get("state").and_then(Json::as_str))?;
            let timeout_secs = match call.options.get("timeout").and_then(Json::as_str) {
                None => None,
                Some(raw) => Some(raw.trim().parse::<u64>().map_err(|_| "Timeout must be a number of seconds.")?),
            };
            let result = runtime()?.block_on(wait_for_task(&app.place, task, wanted, timeout_secs))?;
            print_json(&result)?;
        }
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
    let found = SETTINGS.iter().find(|name| **name == key).copied();
    found.ok_or_else(|| format!("Unknown setting {key}. Use: {}", SETTINGS.join(", ")).into())
}

fn is_on(options: &Object, name: &str) -> bool {
    options.get(name).is_some_and(Json::is_truthy)
}

/// `--port` can stand before or after the command.
fn port(call: &Call) -> Option<u16> {
    call.options.get("port").or(call.global.get("port")).and_then(Json::as_integer).and_then(|port| u16::try_from(port).ok())
}

fn launch(app: &App, call: &Call) -> Result<(), Error> {
    let state = start_app(app, port(call))?;
    let url = state.server.url();
    print(&format!("Goaal {} at {url}", if state.already_running { "is already running" } else { "is running in the background" }))?;
    if state.updated {
        print("An older Goaal was still running. This version replaced it.")?;
    }
    print("Use goaal status to check it, or goaal stop to shut it down.")?;
    if app.place.online.is_some() {
        print("It shows the goals on this computer. The other commands work with your goals online. To change that: goaal use local")?;
    }
    if !may_open(call) {
        return Ok(());
    }
    if open_in_browser(&url).is_err() {
        eprintln!("Could not open a browser. Open {url} yourself.");
    }
    Ok(())
}

/// False with `--no-open`, which can stand before or after the command.
pub fn may_open(call: &Call) -> bool {
    [&call.options, &call.global].iter().all(|options| options.get("open").is_none_or(Json::is_truthy))
}

/// Opens a page in the browser.
pub fn open_in_browser(url: &str) -> Result<(), Error> {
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
