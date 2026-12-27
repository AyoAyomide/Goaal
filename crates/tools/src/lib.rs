//! What agents, commands and the web app can do with goals. tools.json lists the tools: it comes from the
//! TypeScript version with `npm run build:tools`.
use std::cell::OnceCell;
use std::path::Path;

use goaal_base::Json;
use goaal_rules::Rules;
use goaal_store::Repository;

pub mod attachment_tools;
mod content;
mod error;
pub mod goal_tools;
mod input;
pub mod short_ids;

pub use content::{STORED_CONTENT_NOTICE, returns_stored_content};
pub use error::ToolError;
pub use input::{InputError, check, is_timestamp, read_date};

const WORK_TOOLS: [&str; 7] = ["get_task_work", "claim_task", "renew_claim", "save_progress", "hand_off_task", "finish_task", "set_work_status"];

/// All 52 tools on one data folder. It stays on the thread that made it.
pub struct Tools {
    /// To become Chats, which holds a Repository, once the chat and work tools are here.
    repository: Repository,
}

impl Tools {
    pub fn new(directory: &Path) -> Result<Self, ToolError> {
        Ok(Self { repository: Repository::new(directory)? })
    }

    pub fn repository(&self) -> &Repository {
        &self.repository
    }

    /// Runs a tool. `input` is checked here.
    pub fn call(&self, name: &str, input: &Json) -> Result<Json, ToolError> {
        if catalog().tool(name).is_none() {
            return Err(ToolError::new(format!("Unknown tool: {name}")));
        }
        if WORK_TOOLS.contains(&name) {
            // work_tools::call_work_tool(&self.chats, name, input)
            return Err(not_ported(name));
        }
        if name.starts_with("goaal_chat_") {
            // chat_tools::call_chat_tool(&self.chats, name, input)
            return Err(not_ported(name));
        }
        if attachment_tools::NAMES.contains(&name) {
            return attachment_tools::call_attachment_tool(&self.repository, name, input);
        }
        // To become chat_tools::call_goal_tool_with_chats(&self.chats, name, input), which also reopens the
        // chat of a task that is sent back, and asks for the answers to its rules before it is complete.
        goal_tools::call_goal_tool(&self.repository, name, input)
    }

    /// Says so when an ID from an old note or message has changed: "id_12 is now gl_kfm3.". Ask before the
    /// call, because it may delete the task.
    pub fn moved_ids(&self, args: &Json) -> Result<Vec<String>, ToolError> {
        let mut ids = Vec::new();
        for value in args.as_object().into_iter().flat_map(|args| args.iter()).map(|(_, value)| value).filter(|value| short_ids::is_short_id(value)) {
            // Nearly always an ID that a task has now. Then nothing has moved, and the goals are not read twice.
            if !self.repository.has_short_id(&value.as_text().map(short_ids::wanted).unwrap_or_default())? {
                ids.push(value);
            }
        }
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        Ok(short_ids::moved_id_notes(&self.repository.read()?.workspace.unwrap_or_default(), &ids))
    }
}

fn not_ported(name: &str) -> ToolError {
    ToolError::new(format!("{name} is not ported to the Rust version of Goaal yet."))
}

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
