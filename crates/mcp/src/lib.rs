//! The MCP server over stdin and stdout: one JSON message per line. It answers as the server of the
//! TypeScript version does, which uses the official SDK (packages/cli/bin/mcp.ts).
//!
//! It has its own small loop and not the rmcp crate, because goals must keep their exact text and field
//! order (goaal_base::Json), storage is blocking, and rmcp lacks protocol version 2024-10-07.
mod answer;
mod message;
mod server;

type Error = Box<dyn std::error::Error + Send + Sync>;

/// Runs until the client closes stdin. stdout belongs to MCP, so nothing else may print there.
/// It blocks: run nothing else on this thread.
pub async fn serve(version: &'static str) -> Result<(), Error> {
    if std::env::var("GOAAL_APP_SERVER").is_ok_and(|value| value == "1") {
        start_app_server();
    }
    Ok(server::run(version)?)
}

/// `startAppServer()` of the TypeScript version: serves the web app from this process. Normally the
/// background app does that. To do when crates/server is ported: start it on a thread of its own, with its
/// own Repository, and print only to stderr.
fn start_app_server() {
    eprintln!("GOAAL_APP_SERVER=1 does not work in the Rust version of Goaal yet. Use goaal start.");
}
