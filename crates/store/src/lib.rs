//! Goals, chats, files and earlier versions on this computer. It is the Rust form of
//! packages/server/src/models, and uses the same files, locks and database, so both versions of
//! Goaal can use one folder at the same time.
//!
//! Everything here waits for the disk, and for other Goaal processes. Keep it off a thread that
//! must answer at once.
mod attachments;
mod chat_files;
pub mod chat_history;
pub mod chat_on_call;
mod chat_repository;
pub mod chat_schema;
pub mod chat_shared;
mod chat_tables;
pub mod chat_team;
mod database;
mod error;
mod files;
mod goal_store;
mod goal_tables;
mod history;
pub mod identity;
mod input;
mod layout_move;
mod lock;
mod tables;
pub mod task_work;
mod tree;
mod version_tables;
mod workspace;

pub use attachments::{AttachmentStore, image_mime};
pub use chat_repository::{Chats, FIND_TASK_HINT, PlacedThread, with_task_hint};
pub use chat_tables::{ChatChanges, ChatPlace, ChatTables, FoundMessage, GoalChats, GoalPage, MessagePage};
pub use database::{Access, Database};
pub use error::{Error, Result};
pub use files::{exists, make_folder, modified, private_file, touch, write_atomic};
pub use goal_tables::{GoalEntry, GoalIndex};
pub use input::{InputError, check, is_timestamp, read_date, without_extras};
pub use lock::{Lock, LockOptions, release_held};
pub use tables::Tables;
pub use tree::{children, each_node, find_node, find_node_mut, is_safe_id, tab, tab_mut, tabs, valid_workspace};
pub use version_tables::NewVersion;
pub use workspace::{Changes, Repository, Saved, Snapshot, Swap, default_data_directory};
