//! The check of tool input. It is in the store, which checks saved chats in the same way.
pub(crate) use goaal_store::without_extras;
pub use goaal_store::{InputError, check, is_timestamp, read_date};
