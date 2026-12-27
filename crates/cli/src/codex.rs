//! Codex keeps its MCP servers in TOML. Used by `goaal connect codex` from phase 5.
use toml_edit::{Array, DocumentMut, Item, Table, TomlError, value};

/// Adds Goaal to the settings, or replaces it. Everything else keeps its place and comments.
pub fn with_server(settings: &str, command: &str, args: &[&str]) -> Result<String, TomlError> {
    let mut document: DocumentMut = settings.parse()?;
    let mut server = Table::new();
    server["command"] = value(command);
    server["args"] = value(args.iter().copied().collect::<Array>());
    let servers = document.entry("mcp_servers").or_insert_with(|| {
        let mut servers = Table::new();
        servers.set_implicit(true);
        Item::Table(servers)
    });
    servers["goaal"] = Item::Table(server);
    Ok(document.to_string())
}

#[cfg(test)]
mod tests {
    use super::with_server;

    #[test]
    fn keeps_the_other_settings() {
        let before = "# mine\nmodel = \"x\"\n\n[mcp_servers.other] # keep\ncommand = \"o\"\n";
        let after = with_server(before, "/usr/bin/goaal", &["mcp"]).unwrap();
        assert_eq!(after, format!("{before}\n[mcp_servers.goaal]\ncommand = \"/usr/bin/goaal\"\nargs = [\"mcp\"]\n"));
        assert_eq!(with_server(&after, "/usr/bin/goaal", &["mcp"]).unwrap(), after);
    }
}
