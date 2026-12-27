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

pub struct Started {
    pub already_running: bool,
    /// An older Goaal was running, and this one took its place.
    pub updated: bool,
    pub url: String,
}

pub fn start_preview(_directory: &Path, _port: Option<u16>) -> Result<Started, Error> {
    missing("starting the background app")
}

pub fn stop_preview(_directory: &Path) -> Result<Json, Error> {
    missing("stopping the background app")
}

pub fn preview_status(_directory: &Path) -> Result<Json, Error> {
    missing("the status of the background app")
}

pub fn open_browser(_url: &str) -> Result<(), Error> {
    missing("opening a browser")
}

/// The background app itself, started by `start_preview` with this marker.
pub const WORKER_FLAG: &str = "__goaal-preview-worker";
pub fn run_worker(_config: &str) -> Result<(), Error> {
    missing("the background app")
}

pub fn settings(_directory: &Path) -> Result<Json, Error> {
    missing("settings")
}

pub fn change_settings(_directory: &Path, _change: &Json) -> Result<Json, Error> {
    missing("settings")
}

pub fn pairing_code(_directory: &Path) -> Result<String, Error> {
    missing("pairing")
}

pub fn unpair_all(_directory: &Path) -> Result<usize, Error> {
    missing("pairing")
}

pub fn listen_events(_directory: &Path, _once: bool) -> Result<(), Error> {
    missing("events")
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
