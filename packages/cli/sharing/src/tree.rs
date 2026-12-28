//! A goal as it is sent, and as it is kept here. All rules are the shared ones.
use goaal_base::{Json, list};
use goaal_rules::Rules;
use goaal_store::{Repository, Result, each_node, tab_mut};

use crate::state::Entry;

/// Takes out what is worked out on each computer. `cleanWireIds` checks the parts of an ID that do travel.
pub(crate) fn strip(value: &mut Json) {
    match value {
        Json::Object(object) => {
            object.retain(|name, _| {
                !["shortId", "localId", "sharedIds", "agreed", "unconfirmed"].iter().any(|local| *name == *local)
                    && name.utf16().next() != Some(u16::from(b'_'))
            });
            object.values_mut().for_each(strip);
        }
        Json::List(items) => items.iter_mut().for_each(strip),
        _ => {}
    }
}

/// Whether some note may link to a task. Asking the shared rules means writing all goals as text,
/// and they leave notes without a Markdown link as they are.
fn has_links(tree: &Json) -> bool {
    let mut found = false;
    each_node(tree, &mut |node| found = found || node["notes"].as_text().is_some_and(|notes| notes.to_lossy().contains("](")));
    found
}

/// The goal as others get it. The format is that of older clients.
pub(crate) fn outgoing(rules: &Rules, tree: &Json, workspace: &Json, me: &str) -> Result<Json> {
    let mut sent = tree.clone();
    strip(&mut sent);
    if has_links(&sent) {
        sent = rules.ask("linksToInternalIds", &[&sent, workspace])?;
    }
    sent = rules.ask("cleanWireIds", &[&sent])?;
    Ok(rules.ask("peopleToWire", &[&sent, &me.into()])?)
}

/// Makes a goal that came from others one of this computer. `before`: the goal as it was here.
pub(crate) fn localize(rules: &Rules, workspace: &mut Json, entry: &Entry, before: Option<&Json>) -> Result<()> {
    let tab_id = entry.tab_id();
    let Some(mut tree) = tab_mut(workspace, &tab_id).and_then(|tab| tab.remove("tree")) else { return Ok(()) };
    let mut before = Json::from(before.cloned());
    rules.change("peopleFromWire", &mut [&mut tree, &mut entry.get("memberId").clone(), &mut entry.get("pastIds").items().to_vec().into()])?;
    rules.change("checkArrivedRules", &mut [&mut tree, &mut before])?;
    tree.set("sharedIds", true);
    let put = |workspace: &mut Json, tree: Json| {
        if let Some(tab) = tab_mut(workspace, &tab_id) {
            tab.set("tree", tree);
        }
    };
    put(workspace, tree);
    rules.change("assignShortIds", &mut [workspace])?;
    let mut tree = tab_mut(workspace, &tab_id).map(|tab| tab["tree"].clone()).unwrap_or_default();
    if !before.is_null() {
        rules.change("rememberIds", &mut [&mut tree, &mut before])?;
        // Links look tasks up in the workspace, by these IDs too.
        put(workspace, tree.clone());
    }
    if has_links(&tree) {
        put(workspace, rules.ask("linksToShortIds", &[&tree, workspace])?);
    }
    Ok(())
}

/// The goal with its images inside it. Here they are files.
pub(crate) fn with_images(repository: &Repository, tree: &Json) -> Result<Json> {
    let mut workspace = goaal_base::object! { "tabs": list![goaal_base::object! { "id": "shared", "tree": tree }] };
    repository.attachments().inline_workspace(&mut workspace)?;
    Ok(tab_mut(&mut workspace, "shared").and_then(|tab| tab.remove("tree")).unwrap_or_default())
}
