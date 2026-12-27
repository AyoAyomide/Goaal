use std::{fmt, io};

use goaal_rules::RuleError;

pub type Result<T> = std::result::Result<T, Error>;

/// What went wrong, in words for the user.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Error {
    pub message: String,
    pub kind: Kind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Other,
    /// A file is not there.
    Missing,
}

impl Error {
    pub fn new(message: impl Into<String>) -> Self {
        Self { message: message.into(), kind: Kind::Other }
    }

    pub fn missing(message: impl Into<String>) -> Self {
        Self { message: message.into(), kind: Kind::Missing }
    }

    pub fn is_missing(&self) -> bool {
        self.kind == Kind::Missing
    }
}

impl fmt::Display for Error {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        out.write_str(&self.message)
    }
}

impl std::error::Error for Error {}

impl From<io::Error> for Error {
    fn from(error: io::Error) -> Self {
        Self { message: error.to_string(), kind: if error.kind() == io::ErrorKind::NotFound { Kind::Missing } else { Kind::Other } }
    }
}

impl From<rusqlite::Error> for Error {
    fn from(error: rusqlite::Error) -> Self {
        Self::new(error.to_string())
    }
}

impl From<RuleError> for Error {
    fn from(error: RuleError) -> Self {
        Self::new(error.0)
    }
}

impl From<goaal_base::ParseError> for Error {
    fn from(error: goaal_base::ParseError) -> Self {
        Self::new(error.to_string())
    }
}
