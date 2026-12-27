//! The MCP server over stdin and stdout. The 52 tools come in phase 4 of docs/rust-migration.md.
use rmcp::model::{Implementation, ServerCapabilities, ServerConfig};
use rmcp::transport::stdio;
use rmcp::{ServerHandler, ServiceExt};

struct Goaal {
    version: &'static str,
}

impl ServerHandler for Goaal {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().enable_tool_list_changed().build())
            .with_server_info(Implementation::new("goaal", self.version))
    }
}

/// Runs until the client closes stdin. stdout belongs to MCP, so nothing else may print there.
pub async fn serve(version: &'static str) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    Goaal { version }.serve(stdio()).await?.waiting().await?;
    Ok(())
}
