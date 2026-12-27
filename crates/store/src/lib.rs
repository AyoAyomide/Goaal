//! Opens Goaal's database the way the TypeScript version does
//! (packages/core/src/models/sqlite/database.ts), so both can use one folder at the same time.
use std::fs::OpenOptions;
use std::path::Path;
use std::thread::sleep;
use std::time::{Duration, Instant};

use rusqlite::{Connection, ErrorCode};

pub use rusqlite::Error;

/// How long to wait for another Goaal process that is writing.
const BUSY: Duration = Duration::from_secs(10);

pub fn open_database(path: &Path) -> Result<Connection, Error> {
    // Only this user may read it. SQLite gives its two helper files the same rights.
    let mut options = OpenOptions::new();
    options.append(true).create(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(path).map_err(|error| Error::ToSqlConversionFailure(Box::new(error)))?;

    let database = Connection::open(path)?;
    database.busy_timeout(BUSY)?;
    // Readers and a writer don't block each other, and a confirmed save survives a power cut.
    retry_while_busy(|| database.query_row("PRAGMA journal_mode = WAL", [], |_| Ok(())))?;
    database.pragma_update(None, "synchronous", "FULL")?;
    database.pragma_update(None, "foreign_keys", true)?;
    Ok(database)
}

/// SQLite does not wait by itself when several processes open a new file at the same moment
/// and each turns on WAL.
fn retry_while_busy(action: impl Fn() -> Result<(), Error>) -> Result<(), Error> {
    let end = Instant::now() + BUSY;
    loop {
        match action() {
            Err(Error::SqliteFailure(error, _)) if matches!(error.code, ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked) && Instant::now() < end => {
                sleep(Duration::from_millis(20));
            }
            result => return result,
        }
    }
}
