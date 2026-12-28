//! The tools for files on a task or goal. The TypeScript form is packages/server/src/tools/attachment-tools.ts.
use goaal_base::{Json, object};
use goaal_store::{Repository, find_node, find_node_mut, tab, tabs};

use crate::short_ids::{find_task_hint, resolve_node_id};
use crate::{ToolError, catalog};

/// MAX_ATTACHMENTS in shared/attachments.ts. A test compares the two.
const MAX_ATTACHMENTS: usize = 32;

pub(crate) const NAMES: [&str; 4] = ["add_attachment", "list_attachments", "get_attachment", "remove_attachment"];

/// The ID of the task, or of the root of the goal, that `value` names.
fn target(workspace: &Json, value: &Json) -> Result<String, ToolError> {
    let goal = value.as_str().and_then(|id| tab(workspace, id)).map(|goal| &goal["tree"]);
    let node = match goal {
        Some(tree) => Some(tree),
        None => {
            let id = resolve_node_id(workspace, value, &Json::Null)?;
            id.as_str().and_then(|id| tabs(workspace).iter().find_map(|tab| find_node(&tab["tree"], id)))
        }
    };
    node.and_then(|node| node["id"].as_str()).map(str::to_owned).ok_or_else(|| {
        let value = value.as_text().map(ToString::to_string).unwrap_or_default();
        ToolError::new(format!("Task or goal not found: {value}. Call list_goals for goal IDs, or {}", find_task_hint().replace("Call ", "")))
    })
}

fn node<'a>(workspace: &'a Json, id: &str) -> &'a Json {
    tabs(workspace).iter().find_map(|tab| find_node(&tab["tree"], id)).expect("target() found it")
}

fn node_mut<'a>(workspace: &'a mut Json, id: &str) -> &'a mut Json {
    let tabs = workspace.get_mut("tabs").and_then(Json::as_list_mut).into_iter().flatten();
    tabs.filter_map(|tab| tab.get_mut("tree")).find_map(|tree| find_node_mut(tree, id)).expect("target() found it")
}

fn without_content(attachment: &Json) -> Json {
    let fields = attachment.as_object().into_iter().flat_map(|fields| fields.iter());
    Json::Object(fields.filter(|(name, _)| **name != "content").collect())
}

fn find<'a>(node: &'a Json, id: &Json) -> Result<&'a Json, ToolError> {
    node["attachments"]
        .items()
        .iter()
        .find(|item| item["id"] == *id)
        .ok_or_else(|| ToolError::new("Attachment not found on this task or goal. Call list_attachments to see its attachment IDs."))
}

pub fn call_attachment_tool(repository: &Repository, name: &str, input: &Json) -> Result<Json, ToolError> {
    if !NAMES.contains(&name) {
        return Err(ToolError::new(format!("Unknown attachment tool: {name}")));
    }
    let rules = repository.rules()?;
    let args = catalog().check(name, input, &rules)?;
    if catalog().is_read_only(name) {
        let workspace = repository.read()?.workspace.unwrap_or_default();
        let id = target(&workspace, &args["targetId"])?;
        let node = node(&workspace, &id);
        return Ok(if name == "list_attachments" {
            object! { "nodeId": id, "attachments": node["attachments"].items().iter().map(without_content).collect::<Json>() }
        } else {
            let attachment = repository.attachments().inline(find(node, &args["attachmentId"])?)?;
            object! { "nodeId": id, "attachment": attachment }
        });
    }
    repository.update(|workspace| {
        let id = target(workspace, &args["targetId"])?;
        let node = node_mut(workspace, &id);
        let mut attachments = node["attachments"].items().to_vec();
        if name == "remove_attachment" {
            let removed = find(node, &args["attachmentId"])?["id"].clone();
            attachments.retain(|item| item["id"] != removed);
            node.set("attachments", attachments);
            return Ok(object! { "nodeId": id, "removedAttachmentId": removed });
        }
        if attachments.len() >= MAX_ATTACHMENTS {
            return Err(ToolError::new(format!("A task or goal can have up to {MAX_ATTACHMENTS} attachments.")));
        }
        let attachment = rules.ask("createAttachment", &[&args])?;
        let metadata = without_content(&attachment);
        attachments.push(attachment);
        node.set("attachments", attachments);
        Ok(object! { "nodeId": id, "attachment": metadata })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn has_the_limit_of_the_shared_rules() {
        let limits = goaal_rules::Rules::new().unwrap().ask("limits", &[]).unwrap();
        assert_eq!(limits["attachments"].as_integer(), Some(MAX_ATTACHMENTS as i64));
    }
}
