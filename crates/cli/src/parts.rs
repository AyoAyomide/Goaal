//! Parts that other branches port right now. Each says so until it is connected.
use std::path::Path;

use goaal_base::Json;
use goaal_store::Repository;

use crate::Error;

fn missing<T>(what: &str) -> Result<T, Error> {
    Err(format!("Not ported to Rust yet: {what}.").into())
}

/// `callGoalToolWithChats`
pub fn goal_tool(_directory: &Path, name: &str, _input: &Json) -> Result<Json, Error> {
    missing(name)
}

/// `callChatTool` and `callWorkTool`
pub fn chat_tool(_directory: &Path, name: &str, _input: &Json) -> Result<Json, Error> {
    missing(name)
}

pub enum Share<'a> {
    Create {
        goal: &'a str,
        relay: Option<&'a str>,
        chats: bool,
    },
    Join {
        code: &'a str,
        profile: Option<Json>,
    },
    Profile {
        goal: &'a str,
        profile: Json,
    },
    Chats {
        goal: &'a str,
        on: bool,
    },
    /// Empty goes back to the default.
    Relay(&'a str),
    Status,
    Sync,
    Members(&'a str),
    Remove {
        goal: &'a str,
        member: &'a str,
    },
    Stop(&'a str),
    Leave(&'a str),
}

pub fn share(_repository: &Repository, _action: Share<'_>) -> Result<Json, Error> {
    missing("sharing")
}

pub fn run_relay(_port: u16, _host: &str, _directory: &Path, _started: impl FnOnce()) -> Result<(), Error> {
    missing("the relay")
}
