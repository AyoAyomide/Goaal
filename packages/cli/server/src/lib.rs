//! The background app: a web server for this computer only. It serves the web app, the local API and
//! live events, and is started and stopped by `goaal start` and `goaal stop`. It is the Rust form of
//! packages/server/src/local and packages/server/src/routes.
//!
//! One thread does all the network work. Another owns the goals (storage.rs), and a third watches for
//! changes (events.rs), so a save that has to wait never holds up another page.
mod app;
mod client;
mod events;
mod files;
mod http;
mod listen;
mod pairing;
pub mod preview;
mod routes;
mod serve;
mod settings;
mod sharing;
mod storage;
#[cfg(test)]
mod tests;
mod worker;

pub use events::watch;
pub use listen::listen_events;
pub use pairing::{Code, Pairing};
pub use serve::{DEFAULT_PORT, listen, serve, serve_beside};
pub use settings::{API_VERSION, DEFAULT_HOSTED_URL, Settings, valid_hosted_url};
pub use worker::run_worker;
