//! The `goaal` commands.
mod app_commands;
mod command_line;
mod connect;
mod goal_commands;
mod install_commands;
mod output;
mod self_check;
mod share_commands;

use std::cell::OnceCell;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use goaal_base::Json;
use goaal_server::preview::{WORKER_FLAG, port_or_default, resolve_directory};
use goaal_server::serve_beside;
use goaal_store::Repository;
use goaal_tools::Tools;

use command_line::{Call, Outcome};

type Error = Box<dyn std::error::Error + Send + Sync>;

const VERSION: &str = env!("CARGO_PKG_VERSION");

/// What the commands work with. The goals are opened when a command needs them.
struct App {
    directory: PathBuf,
    tools: OnceCell<Tools>,
}

impl App {
    fn new(directory: Option<&str>) -> Result<Self, Error> {
        let directory = directory.filter(|directory| !directory.is_empty()).map(Path::new);
        Ok(Self { directory: resolve_directory(directory)?, tools: OnceCell::new() })
    }

    fn directory(&self) -> &Path {
        &self.directory
    }

    fn tools(&self) -> Result<&Tools, Error> {
        if let Some(tools) = self.tools.get() {
            return Ok(tools);
        }
        let tools = Tools::new(&self.directory)?;
        Ok(self.tools.get_or_init(|| tools))
    }

    fn repository(&self) -> Result<&Repository, Error> {
        Ok(self.tools()?.repository())
    }

    fn tool(&self, name: &str, input: &Json) -> Result<Json, Error> {
        Ok(self.tools()?.call(name, input)?)
    }
}

pub fn run() -> ExitCode {
    // `goaal start` runs this program again with this flag. That is the background app itself.
    if std::env::args_os().nth(1).is_some_and(|flag| flag == WORKER_FLAG) {
        return goaal_server::run_worker(VERSION);
    }
    // The rules engine needs room, and the first thread has only 1 MB on Windows.
    let commands = std::thread::Builder::new().stack_size(STACK).spawn(run_here);
    commands.map_or(ExitCode::FAILURE, |commands| commands.join().unwrap_or(ExitCode::FAILURE))
}

const STACK: usize = 8 * 1024 * 1024;

fn run_here() -> ExitCode {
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
        return runtime()?.block_on(self_check::run()).map(|()| 0);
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
    let app = App::new(call.global.get("dataDir").and_then(Json::as_str))?;
    goal_commands::note_moved_ids(&app, &call)?;
    run_command(&app, &call)
}

fn run_command(app: &App, call: &Call) -> Result<u8, Error> {
    if call.path == "mcp" {
        return serve_mcp(app);
    }
    if goal_commands::run(app, call)? || app_commands::run(app, call)? || share_commands::run(app, call)? {
        return Ok(0);
    }
    install_commands::run(app, call)?.ok_or_else(|| format!("Goaal has no command {}.", call.path).into())
}

fn serve_mcp(app: &App) -> Result<u8, Error> {
    // Some setups have no background app, and let this process serve the web app.
    if std::env::var("GOAAL_APP_SERVER").is_ok_and(|value| value == "1") {
        match port_or_default(None) {
            Ok(port) => serve_beside(app.directory().to_owned(), port, VERSION),
            Err(error) => eprintln!("Goaal app server could not start: {error}"),
        }
    }
    goaal_mcp::serve(app.directory(), VERSION)?;
    Ok(0)
}

/// For the parts that wait for the network.
fn runtime() -> std::io::Result<tokio::runtime::Runtime> {
    tokio::runtime::Builder::new_current_thread().enable_all().build()
}
