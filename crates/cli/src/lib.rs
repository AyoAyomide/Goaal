//! The `goaal` commands. Phase 1 of docs/rust-migration.md has only what is needed to check the
//! program on each system; the rest come in phases 4 to 7.
mod background;
mod codex;
mod self_check;

use std::process::ExitCode;

use clap::{Parser, Subcommand};

type Error = Box<dyn std::error::Error + Send + Sync>;

const VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Parser)]
#[command(name = "goaal", version, about = "Plan your goals as a map of small steps.", disable_help_subcommand = true)]
struct Goaal {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Run the MCP server
    Mcp,
    /// Serve the web app on this computer
    #[command(hide = true)]
    Serve {
        #[arg(long, default_value_t = goaal_server::DEFAULT_PORT)]
        port: u16,
    },
    /// The commands for the background app, until they are part of the real command line
    #[command(name = "__background", hide = true)]
    Background {
        #[arg(allow_hyphen_values = true, trailing_var_arg = true)]
        args: Vec<String>,
    },
    /// Try every part of the program once, without your goals and without the internet
    #[command(hide = true)]
    SelfCheck,
}

pub fn run() -> ExitCode {
    // `goaal start` runs this program again with this flag. It needs no other command, and as little memory as possible.
    if std::env::args_os().nth(1).is_some_and(|flag| flag == goaal_server::preview::WORKER_FLAG) {
        return goaal_server::run_worker(VERSION);
    }
    let command = Goaal::parse().command;
    let result = tokio::runtime::Builder::new_current_thread().enable_all().build().map_err(Error::from).and_then(|runtime| {
        runtime.block_on(async {
            match command {
                Command::Mcp => goaal_mcp::serve(VERSION).await,
                Command::Serve { port } => {
                    let listener = goaal_server::listen(port).await?;
                    println!("http://{}", listener.local_addr()?);
                    Ok(goaal_server::serve(listener, &goaal_server::preview::resolve_directory(None)?, VERSION).await?)
                }
                Command::Background { args } => background::run(&args).await,
                Command::SelfCheck => self_check::run().await,
            }
        })
    });
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}
