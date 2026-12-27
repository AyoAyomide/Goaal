//! What went wrong in a tool, ready to show to the agent or person who called it.
use std::fmt;

use goaal_rules::RuleError;

use crate::InputError;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToolError {
    pub message: String,
}

impl ToolError {
    pub fn new(message: impl Into<String>) -> Self {
        Self { message: message.into() }
    }
}

impl fmt::Display for ToolError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for ToolError {}

impl From<goaal_store::Error> for ToolError {
    fn from(error: goaal_store::Error) -> Self {
        Self::new(error.message)
    }
}

impl From<InputError> for ToolError {
    fn from(error: InputError) -> Self {
        Self::new(error.to_string())
    }
}

impl From<RuleError> for ToolError {
    fn from(error: RuleError) -> Self {
        Self::new(error.to_string())
    }
}
