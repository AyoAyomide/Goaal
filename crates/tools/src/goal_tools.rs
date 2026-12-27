//! A stand-in until the goal tools are merged: another branch ports tools/goal-tools.ts.
use goaal_base::Json;
use goaal_store::Repository;

use crate::ToolError;

pub fn call_goal_tool(_repository: &Repository, name: &str, _input: &Json) -> Result<Json, ToolError> {
    Err(ToolError::new(format!("{name} is not in this version yet.")))
}
