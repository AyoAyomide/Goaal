//! Goals, chats, files and earlier versions on this computer. It is the Rust form of
//! packages/core/src/models, and uses the same files, locks and database, so both versions of
//! Goaal can use one folder at the same time.
//!
//! Everything here waits for the disk, and for other Goaal processes. Keep it off a thread that
//! must answer at once.
mod attachments;
mod database;
mod error;
mod files;
mod goal_store;
mod goal_tables;
mod history;
mod layout_move;
mod lock;
mod tables;
mod tree;
mod version_tables;
mod workspace;

pub use attachments::{AttachmentStore, image_mime};
pub use database::{Access, Database};
pub use error::{Error, Result};
pub use files::{exists, make_folder, modified, private_file, touch, write_atomic};
pub use goal_tables::{GoalEntry, GoalIndex};
pub use lock::{Lock, LockOptions};
pub use tables::Tables;
pub use tree::{children, each_node, find_node, find_node_mut, is_safe_id, tab, tab_mut, tabs, valid_workspace};
pub use version_tables::NewVersion;
pub use workspace::{Changes, Repository, Saved, Snapshot, Swap, default_data_directory};
