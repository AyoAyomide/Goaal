//! What agents, commands and the web app can do with goals. tools.json lists the tools: it comes from the
//! TypeScript version with `npm run build:tools`.
use std::cell::OnceCell;

use goaal_base::Json;
use goaal_rules::Rules;

pub mod chat_tools;
mod error;
pub mod goal_tools;
mod input;
pub mod work_tools;

pub use error::ToolError;
pub use input::{InputError, check, is_timestamp, read_date};

/// Every tool with its description and what it takes.
pub struct Catalog(Vec<Json>);

impl Default for Catalog {
    fn default() -> Self {
        Self::new()
    }
}

impl Catalog {
    pub fn new() -> Self {
        let Ok(Json::List(tools)) = include_str!("tools.json").parse() else { unreachable!("tools.json is a list") };
        Self(tools)
    }

    pub fn tool(&self, name: &str) -> Option<&Json> {
        self.0.iter().find(|tool| tool["name"] == *name)
    }

    /// The answer to `tools/list`.
    pub fn listed(&self) -> Json {
        self.0.iter().map(input::without_extras).collect()
    }

    /// Checked and completed input for a tool that exists.
    pub fn check(&self, name: &str, value: &Json, rules: &Rules) -> Result<Json, InputError> {
        check(&self.tool(name).expect("a known tool")["inputSchema"], value, rules)
    }

    pub fn is_read_only(&self, name: &str) -> bool {
        self.tool(name).is_some_and(|tool| tool["annotations"]["readOnlyHint"].is_truthy())
    }
}

thread_local! {
    static CATALOG: OnceCell<&'static Catalog> = const { OnceCell::new() };
}

/// The one catalog of this thread, read when it is first needed.
pub fn catalog() -> &'static Catalog {
    CATALOG.with(|catalog| *catalog.get_or_init(|| Box::leak(Box::new(Catalog::new()))))
}
