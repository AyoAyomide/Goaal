//! The MCP server over stdin and stdout: one JSON message per line. It answers as the server of the
//! TypeScript version does, which uses the official SDK (packages/server/src/local/mcp.ts).
//!
//! It has its own small loop and not the rmcp crate, because goals must keep their exact text and field
//! order (goaal_base::Json), storage is blocking, and rmcp lacks protocol version 2024-10-07.
mod answer;
mod message;
mod server;

use std::io;
use std::path::Path;

/// Runs until the client closes stdin. stdout belongs to MCP, so nothing else may print there.
/// It blocks: run nothing else on this thread.
pub fn serve(directory: &Path, version: &str) -> io::Result<()> {
    server::run(directory, version)
}
