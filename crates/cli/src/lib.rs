//! The `goaal` commands. Phase 1 of docs/rust-migration.md has only what is needed to check the
//! program on each system; the rest come in phases 4 to 7.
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
    /// Try every part of the program once, without your goals and without the internet
    #[command(hide = true)]
    SelfCheck,
}

pub fn run() -> ExitCode {
    let command = Goaal::parse().command;
    let result = tokio::runtime::Builder::new_current_thread().enable_all().build().map_err(Error::from).and_then(|runtime| {
        runtime.block_on(async {
            match command {
                Command::Mcp => goaal_mcp::serve(VERSION).await,
                Command::Serve { port } => {
                    let listener = goaal_server::listen(port).await?;
                    println!("http://{}", listener.local_addr()?);
                    Ok(goaal_server::serve(listener).await?)
                }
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
