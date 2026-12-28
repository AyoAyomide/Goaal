// Opens Goaal's database the way the TypeScript version does
// (packages/server/src/models/sqlite/database.ts), so both can use one folder at the same time.
use std::fs::OpenOptions;
use std::path::Path;
use std::thread::sleep;
use std::time::{Duration, Instant};

use rusqlite::{Connection, Error, ErrorCode, Params, Row};

/// How long to wait for another Goaal process that is writing.
const BUSY: Duration = Duration::from_secs(10);

/// One open database. Every statement is prepared once and kept.
pub struct Database(Connection);

#[derive(Clone, Copy, PartialEq)]
pub enum Access {
    Read,
    /// Takes the write lock at once, so what it reads can't change before it writes.
    Write,
}

impl Database {
    pub fn open(path: &Path) -> Result<Self, Error> {
        let database = open_database(path)?;
        database.set_prepared_statement_cache_capacity(100);
        Ok(Self(database))
    }

    pub fn exec(&self, sql: &str) -> Result<(), Error> {
        self.0.execute_batch(sql)
    }

    pub fn run(&self, sql: &str, values: impl Params) -> Result<(), Error> {
        self.0.prepare_cached(sql)?.execute(values).map(drop)
    }

    pub fn all<T>(&self, sql: &str, values: impl Params, read: impl FnMut(&Row<'_>) -> Result<T, Error>) -> Result<Vec<T>, Error> {
        self.0.prepare_cached(sql)?.query_map(values, read)?.collect()
    }

    pub fn first<T>(&self, sql: &str, values: impl Params, read: impl FnMut(&Row<'_>) -> Result<T, Error>) -> Result<Option<T>, Error> {
        self.0.prepare_cached(sql)?.query_map(values, read)?.next().transpose()
    }

    /// Runs all of `action` or none of it. A transaction can't hold another one.
    pub fn transaction<T, E: From<Error>>(&self, access: Access, action: impl FnOnce() -> Result<T, E>) -> Result<T, E> {
        self.exec(if access == Access::Write { "BEGIN IMMEDIATE" } else { "BEGIN" })?;
        let result = action().and_then(|value| self.exec("COMMIT").map(|()| value).map_err(E::from));
        if result.is_err() {
            // SQLite may have undone it already, such as when the disk is full.
            let _ = self.exec("ROLLBACK");
        }
        result
    }
}

fn open_database(path: &Path) -> Result<Connection, Error> {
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
