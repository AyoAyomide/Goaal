//! The `goaal` commands. They work with Goaal's server (packages/server) and never open the goals.
mod app_commands;
mod command_line;
mod connect;
mod events;
mod goal_commands;
mod hook;
mod http;
mod install_commands;
mod mcp;
mod online;
mod output;
mod self_check;
mod server;
mod share_commands;
mod sign_in;
mod workspace_commands;

use std::cell::RefCell;
use std::path::Path;
use std::process::ExitCode;

use goaal_base::{Json, Text};

use command_line::{Call, Outcome};
use server::Place;

type Error = Box<dyn std::error::Error + Send + Sync>;

const VERSION: &str = env!("CARGO_PKG_VERSION");

/// What the commands work with.
struct App {
    place: Place,
    /// What was typed that can be a short ID, until the server has seen it.
    ids: RefCell<Json>,
}

impl App {
    fn new(call: &Call) -> Result<Self, Error> {
        let directory = call.global.get("dataDir").and_then(Json::as_str).filter(|directory| !directory.is_empty()).map(Path::new);
        let cloud = call.global.get("cloud").is_some_and(Json::is_truthy);
        let local = call.global.get("local").is_some_and(Json::is_truthy);
        // Without a file that can be read, setup commands can still fix that.
        let is_setup = ["auth ", "use", "uninstall"].iter().any(|name| call.path.starts_with(name));
        let mut online = if is_setup { None } else { online::for_call(cloud, local, directory.is_some())? };
        if let Some(workspace) = call.global.get("workspace").and_then(Json::as_str) {
            online = Some(workspace_commands::for_one_command(call, online, workspace)?);
        }
        Ok(Self {
            place: Place { directory: server::resolve_directory(directory)?, online },
            ids: RefCell::new(goal_commands::short_ids(call).into_iter().collect()),
        })
    }

    fn directory(&self) -> &Path {
        &self.place.directory
    }

    /// Runs a tool or a command of the server, and starts the server when it does not run yet.
    fn call(&self, name: &str, input: &Json) -> Result<Json, Error> {
        let (result, notes) = runtime()?.block_on(server::call(&self.place, name, input, self.ids.replace(Json::List(Vec::new()))))?;
        // An ID from an old note or message can have changed. Say so on stderr, so that stdout stays JSON.
        for note in notes.items() {
            eprintln!("{}", output::plain(&note.as_text().map(Text::to_lossy).unwrap_or_default()));
        }
        result
    }
}

pub fn run() -> ExitCode {
    let args: Vec<String> = std::env::args_os().skip(1).map(|arg| arg.to_string_lossy().into_owned()).collect();
    match start(&args) {
        Ok(code) => code.into(),
        Err(error) => {
            eprintln!("Error: {error}");
            ExitCode::FAILURE
        }
    }
}

fn start(args: &[String]) -> Result<u8, Error> {
    if args == ["self-check"] {
        return self_check::run().map(|()| 0);
    }
    if args == [online::RENEW] {
        return online::run_renew().map(|()| 0);
    }
    if let Some(parsed) = hook::parse_args(args) {
        let (_, data_dir, client) = parsed?;
        return hook::run_stop(data_dir, client);
    }
    if args.first().is_some_and(|name| name == "relay") {
        return Err(
            "goaal relay is gone since Goaal 2.0. To run your own relay, see https://github.com/AyoAyomide/Goaal/blob/main/docs/self-hosting-relay.md".into()
        );
    }
    let width = terminal_size::terminal_size().map(|(width, _)| usize::from(width.0));
    let call = match command_line::read(args, VERSION, width) {
        Outcome::Run(call) => call,
        Outcome::Show(text) => return Ok(output::write(&text).map(|()| 0)?),
        Outcome::Wrong(text) => {
            eprint!("{text}");
            return Ok(1);
        }
    };
    run_command(&App::new(&call)?, &call)
}

fn run_command(app: &App, call: &Call) -> Result<u8, Error> {
    if call.path == "mcp" {
        return mcp::serve(&app.place).map(|()| 0);
    }
    if online::run(app, call)?
        || workspace_commands::run(app, call)?
        || goal_commands::run(app, call)?
        || app_commands::run(app, call)?
        || share_commands::run(app, call)?
    {
        return Ok(0);
    }
    install_commands::run(app, call)?.ok_or_else(|| format!("Goaal has no command {}.", call.path).into())
}

/// For the parts that wait for the network.
fn runtime() -> std::io::Result<tokio::runtime::Runtime> {
    tokio::runtime::Builder::new_current_thread().enable_all().build()
}
