//! The `goaal` commands.
mod app_commands;
mod command_line;
mod connect;
mod goal_commands;
mod install_commands;
mod output;
mod parts;
mod self_check;
mod share_commands;

use std::cell::OnceCell;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use goaal_base::Json;
use goaal_server::preview::{WORKER_FLAG, resolve_directory};
use goaal_store::Repository;

use command_line::{Call, Outcome};

type Error = Box<dyn std::error::Error + Send + Sync>;

const VERSION: &str = env!("CARGO_PKG_VERSION");

/// What the commands work with. The goals are opened when a command needs them.
struct App {
    directory: PathBuf,
    repository: OnceCell<Repository>,
}

impl App {
    fn new(directory: Option<&str>) -> Result<Self, Error> {
        let directory = directory.filter(|directory| !directory.is_empty()).map(Path::new);
        Ok(Self { directory: resolve_directory(directory)?, repository: OnceCell::new() })
    }

    fn directory(&self) -> &Path {
        &self.directory
    }

    fn repository(&self) -> Result<&Repository, Error> {
        if let Some(repository) = self.repository.get() {
            return Ok(repository);
        }
        let repository = Repository::new(&self.directory)?;
        Ok(self.repository.get_or_init(|| repository))
    }

    fn goal_tool(&self, name: &str, input: Json) -> Result<Json, Error> {
        parts::goal_tool(&self.directory, name, &input)
    }

    fn chat_tool(&self, name: &str, input: Json) -> Result<Json, Error> {
        parts::chat_tool(&self.directory, name, &input)
    }
}

pub fn run() -> ExitCode {
    // `goaal start` runs this program again with this flag. That is the background app itself.
    if std::env::args_os().nth(1).is_some_and(|flag| flag == WORKER_FLAG) {
        return goaal_server::run_worker(VERSION);
    }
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
        return runtime()?.block_on(goaal_mcp::serve(VERSION)).map(|()| 0);
    }
    if goal_commands::run(app, call)? || app_commands::run(app, call)? || share_commands::run(app, call)? {
        return Ok(0);
    }
    install_commands::run(app, call)?.ok_or_else(|| format!("Goaal has no command {}.", call.path).into())
}

/// For the parts that wait for the network.
fn runtime() -> std::io::Result<tokio::runtime::Runtime> {
    tokio::runtime::Builder::new_current_thread().enable_all().build()
}
