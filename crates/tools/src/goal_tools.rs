//! The tools for goals and tasks. The TypeScript form is packages/core/src/tools/goal-tools.ts.
//!
//! The shared rules get one goal at a time, and only the fields they read: all goals at once would take
//! many times their size in memory.
use std::rc::Rc;

use goaal_base::{Json, Object, Text, list, object, random_uuid, time};
use goaal_rules::Rules;
use goaal_store::{Repository, children, each_node, find_node, find_node_mut, tab_mut, tabs};

use crate::short_ids::{find_task_hint, is_short_id, resolve_id_args, task_not_found};
use crate::{ToolError, catalog, check, read_date};

type Result<T> = std::result::Result<T, ToolError>;

const LIST_GOALS_HINT: &str = "Call list_goals (goaal list in the CLI) to see goal IDs.";
const REVIEW_NOTE: &str = "This goal has a review step. When you finish a task, move it to Review with set_task_state (state review) and tell your user. Complete a task only when your user asks.";
/// SAMPLE_TAB_PREFIX in shared/templates.ts. A test compares the two.
const SAMPLE_TAB: &str = "tab_sample_";

pub fn call_goal_tool(repository: &Repository, name: &str, input: &Json) -> Result<Json> {
    let goals = Goals { rules: repository.rules()? };
    let args = catalog().check(name, input, &goals.rules)?;
    let saved = || Ok::<_, ToolError>(repository.read()?.workspace.unwrap_or_else(|| object! { "tabs": Json::List(Vec::new()) }));
    // Backups carry image bytes inline so they can be imported on another machine.
    if name == "export_workspace" {
        let exported_at = time::now_iso();
        let mut workspace = saved()?;
        repository.attachments().inline_workspace(&mut workspace)?;
        return Ok(object! { "version": 2, "exportedAt": exported_at, "workspace": workspace });
    }
    if catalog().is_read_only(name) {
        return goals.read(&saved()?, name, &args);
    }
    repository.update_then(
        |workspace| {
            let args = resolve_id_args(workspace, &args)?;
            let result = goals.change(workspace, name, &args)?;
            goals.settle_reviews(workspace)?;
            Ok(result)
        },
        |mut result, saved| {
            // With the ID that the new task was given while saving.
            if name == "add_task"
                && let Some(added) = result["added"].as_str().and_then(|id| tabs(saved).iter().find_map(|tab| find_node(&tab["tree"], id)))
            {
                result.set("added", added);
            }
            result
        },
    )
}

struct Goals {
    rules: Rc<Rules>,
}

fn uses_review(root: &Json) -> bool {
    root["reviewStep"] == Json::Bool(true)
}

/// `value` in a template literal.
fn shown(value: &Json) -> String {
    value.as_text().map_or_else(|| "undefined".to_owned(), Text::to_string)
}

/// `String(value)`.
fn as_text(value: &Json) -> Text {
    match value {
        Json::Text(text) => text.clone(),
        Json::List(items) => {
            let mut joined = Text::new();
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    joined.push(',');
                }
                if !item.is_null() {
                    as_text(item).utf16().for_each(|unit| joined.push_unit(unit));
                }
            }
            joined
        }
        Json::Object(_) => "[object Object]".into(),
        other => other.to_string().into(),
    }
}

fn holds(text: &Json, part: &str) -> bool {
    text.as_text().is_some_and(|text| text.to_lossy().contains(part))
}

/// A task and those under it, with only these fields.
fn outline(node: &Json, fields: &[&str]) -> Json {
    let mut part = Object::new();
    for name in fields {
        if let Some(value) = node.get(name) {
            part.set(*name, value);
        }
    }
    part.set("children", children(node).iter().map(|child| outline(child, fields)).collect::<Json>());
    Json::Object(part)
}

/// What measure() reads. Notes without a checkbox count for nothing.
fn work_outline(node: &Json) -> Json {
    let mut part = object! {
        "id": &node["id"], "completed"?: node.get("completed"), "review"?: node.get("review"), "reviewStep"?: node.get("reviewStep"),
        "rules"?: node.get("rules"),
        "notes"?: node.get("notes").filter(|notes| holds(notes, "[")),
    };
    part.set("children", children(node).iter().map(work_outline).collect::<Json>());
    part
}

fn has_field(tree: &Json, name: &str) -> bool {
    let mut found = false;
    each_node(tree, &mut |node| found |= node[name].is_truthy());
    found
}

/// The place of the goal that the input names.
fn select_goal(workspace: &Json, args: &Json) -> Result<usize> {
    let goals = tabs(workspace);
    if args["tabId"].is_truthy() {
        let place = goals.iter().position(|tab| tab["id"] == args["tabId"]);
        return place.ok_or_else(|| ToolError::new(format!("Goal not found: {}. {LIST_GOALS_HINT}", shown(&args["tabId"]))));
    }
    let node_id = if args["nodeId"].is_truthy() { &args["nodeId"] } else { &args["parentId"] };
    if node_id.is_truthy() {
        let place = node_id.as_str().and_then(|id| goals.iter().position(|tab| find_node(&tab["tree"], id).is_some()));
        return place.ok_or_else(|| task_not_found(shown(node_id)));
    }
    match goals.len() {
        0 => Err(ToolError::new("No goals yet. Call create_goal (goaal goal create in the CLI) first.")),
        1 => Ok(0),
        _ => Err(ToolError::new(format!("Several goals exist. Specify tabId (--tab in the CLI). {LIST_GOALS_HINT}"))),
    }
}

impl Goals {
    /// Whether a task is open, in review or complete, and how far it is.
    fn measure(&self, node: &Json, review_on: bool) -> Result<Json> {
        Ok(self.rules.ask("measure", &[&work_outline(node), &review_on.into()])?)
    }

    fn progress(&self, root: &Json) -> Result<Json> {
        self.measure(root, uses_review(root))
    }

    fn read(&self, workspace: &Json, name: &str, args: &Json) -> Result<Json> {
        let args = &resolve_id_args(workspace, args)?;
        match name {
            "list_goals" => {
                let goal = |tab: &Json| {
                    let tree = &tab["tree"];
                    let mut goal = object! {
                        "tabId": &tab["id"], "shortId"?: tree.get("shortId"), "rootId": &tree["id"], "title": &tree["title"],
                        "deadline": tree.get("deadline").filter(|deadline| deadline.is_truthy()), "reviewStep"?: uses_review(tree).then_some(true),
                    };
                    if let (Json::Object(goal), Json::Object(progress)) = (&mut goal, self.progress(tree)?) {
                        goal.assign(progress);
                    }
                    Ok(goal)
                };
                Ok(object! { "goals": tabs(workspace).iter().map(goal).collect::<Result<Vec<_>>>()? })
            }
            "search_tasks" => self.search(workspace, args),
            "get_goal_map" => {
                let tab = &tabs(workspace)[select_goal(workspace, args)?];
                let tree = &tab["tree"];
                let Json::List(standings) = self.rules.ask("standings", &[&work_outline(tree), &uses_review(tree).into()])? else {
                    return Err(ToolError::new("standings gave no list."));
                };
                Ok(object! {
                    "tabId": &tab["id"], "note"?: uses_review(tree).then_some(REVIEW_NOTE), "tree": self.summary(tree, &mut standings.into_iter())?,
                })
            }
            _ => Err(ToolError::new(format!("Unknown tool: {name}"))),
        }
    }

    fn search(&self, workspace: &Json, args: &Json) -> Result<Json> {
        const FIELDS: [&str; 9] = ["id", "title", "notes", "shortId", "formerIds", "assignee", "completed", "review", "reviewStep"];
        let is_given = |name: &str| args.get(name).filter(|value| value.is_truthy());
        if is_given("query").is_none() && is_given("assignee").is_none() && is_given("state").is_none() {
            return Err(ToolError::new("Pass query, assignee or state."));
        }
        let query = is_given("query").cloned().unwrap_or_else(|| "".into());
        let options = object! { "limit": &args["limit"], "assignee"?: is_given("assignee"), "state"?: is_given("state") };
        let wanted = query.as_text().filter(|_| is_short_id(&query)).map(|id| id.trim().to_lossy().to_lowercase());
        // As searchTasks ranks them. A task that has the ID now goes before one that had it earlier.
        let rank = |found: &Json| match found["match"].as_str() {
            Some("id") => u8::from(wanted.as_deref().is_none_or(|id| found["shortId"] != *id)),
            Some("title") => 2,
            Some("notes") => 4,
            _ => 3,
        };
        let mut found = Vec::new();
        for tab in tabs(workspace) {
            let goal = object! { "id": &tab["id"], "tree": outline(&tab["tree"], &FIELDS) };
            if let Json::List(more) = self.rules.ask("searchGoal", &[&goal, &query, &options])? {
                found.extend(more);
            }
        }
        // Stable, so the order of goals and tasks stays within each rank.
        found.sort_by_key(rank);
        found.truncate(args["limit"].as_integer().map_or(usize::MAX, |limit| limit.max(1) as usize));
        let results = found.iter().map(|task| {
            object! {
                "goal": &task["goal"], "tabId": &task["tabId"], "shortId"?: task.get("shortId"), "nodeId": &task["nodeId"], "title": &task["title"],
                "path": &task["path"], "completed": &task["completed"], "state": &task["state"], "match": &task["match"],
                "assignee"?: task.get("assignee").filter(|value| value.is_truthy()), "snippet"?: task.get("snippet").filter(|value| value.is_truthy()),
            }
        });
        Ok(object! { "query": &query, "results": results.collect::<Json>() })
    }

    /// `standings` has every task in the same order: parents first.
    fn summary(&self, node: &Json, standings: &mut impl Iterator<Item = Json>) -> Result<Json> {
        const HIDDEN: [&str; 8] = ["localId", "formerIds", "code", "number", "lastNumber", "sharedIds", "review", "rules"];
        let standing = standings.next().unwrap_or_default();
        let mut task = Object::new();
        for (name, value) in node.as_object().into_iter().flat_map(|fields| fields.iter()) {
            if !HIDDEN.iter().any(|hidden| *name == *hidden) {
                // The children get their place now and their summary below.
                task.set(name, if *name == "children" { Json::Null } else { value.clone() });
            }
        }
        if standing["standing"]["state"] == "review" {
            task.set("completed", false);
        }
        if let Json::Object(standing) = &standing["standing"] {
            task.assign(standing.clone());
        }
        if !standing["items"].items().is_empty() {
            task.set("items", &standing["items"]);
        }
        let rules = node["rules"].items().iter().map(|rule| {
            let applies = self.rules.ask("ruleApplies", &[rule])?.is_truthy();
            let author = self.rules.ask("ruleAuthor", &[rule])?;
            Ok(object! { "ruleId": &rule["id"], "text": &rule["text"], "addedBy": author, "needsAgreement"?: (!applies).then_some(true) })
        });
        let rules = rules.collect::<Result<Vec<_>>>()?;
        if !rules.is_empty() {
            task.set("rules", rules);
        }
        let below = children(node).iter().map(|child| self.summary(child, standings)).collect::<Result<Vec<_>>>()?;
        task.set("children", below);
        Ok(Json::Object(task))
    }

    /// Runs a rule that changes these fields of a task, without handing over the tasks under it.
    fn change_fields(&self, node: &mut Json, fields: &[&str], rule: &str, args: &[Json]) -> Result<Json> {
        let mut part = Json::Object(fields.iter().filter_map(|name| Some((*name, node.get(name)?))).collect());
        let mut args = args.to_vec();
        let mut all: Vec<&mut Json> = std::iter::once(&mut part).chain(&mut args).collect();
        let answer = self.rules.change(rule, &mut all)?;
        for name in fields {
            match part.remove(name) {
                Some(value) => node.set(name, value),
                None => drop(node.remove(name)),
            }
        }
        Ok(answer)
    }

    /// Runs a rule that takes a goal and one of its tasks, and may change any task of the goal.
    fn change_goal(&self, tree: &mut Json, node_id: &str, rule: &str, arg: &Json) -> Result<Json> {
        Ok(self.rules.change("inGoal", &mut [tree, &mut node_id.into(), &mut rule.into(), &mut arg.clone()])?)
    }

    /// Rules say who added them, and nobody can write one in another member's name.
    fn rule_writer(&self, by: &Json) -> Result<Json> {
        if !by.is_truthy() {
            return Err(ToolError::new("Pass by with rules: who you are, such as agent:claude:max."));
        }
        if self.rules.ask("parsePerson", &[by])?["memberId"].is_truthy() {
            return Err(ToolError::new("Pass yourself in by, without a member ID."));
        }
        Ok(by.clone())
    }

    fn add_rules(&self, node: &mut Json, args: &Json) -> Result<()> {
        let by = self.rule_writer(&args["by"])?;
        self.change_fields(node, &["rules"], "addRules", &[args["rules"].clone(), by])?;
        Ok(())
    }

    /// An agent answers the rules with finish_task. Ticking the task off must not be a way around that.
    fn require_answers(&self, root: &Json, node_id: &str, by: &Json) -> Result<()> {
        let is_agent = by.is_truthy() && self.rules.ask("parsePerson", &[by])?["kind"] == "agent";
        if is_agent && has_field(root, "rules") && self.rules.ask("inGoal", &[&work_outline(root), &node_id.into(), &"hasRules".into()])?.is_truthy() {
            return Err(ToolError::new(
                "This task has rules, and you must answer each one before it is finished. Call claim_task, then finish_task with rules. If you already answered them with goaal_chat_complete_task, leave out by.",
            ));
        }
        Ok(())
    }

    /// How far a task is, for [`Self::review_after_edit`]. Null in a goal without a review step.
    fn work_left(&self, tree: &Json, node_id: &str) -> Result<Json> {
        if !uses_review(tree) {
            return Ok(Json::Null);
        }
        Ok(self.rules.ask("inGoal", &[&work_outline(tree), &node_id.into(), &"workLeft".into()])?)
    }

    fn review_after_edit(&self, tree: &mut Json, node_id: &str, before: &Json) -> Result<()> {
        if uses_review(tree) {
            self.change_goal(tree, node_id, "reviewAfterEdit", before)?;
        }
        Ok(())
    }

    fn settle_reviews(&self, workspace: &mut Json) -> Result<()> {
        for tree in workspace.get_mut("tabs").and_then(Json::as_list_mut).into_iter().flatten().filter_map(|tab| tab.get_mut("tree")) {
            if uses_review(tree) && has_field(tree, "review") {
                self.rules.change("settleReview", &mut [tree])?;
            }
        }
        Ok(())
    }

    fn deadline(&self, value: &Json) -> Json {
        value.as_text().and_then(|text| read_date(text, &self.rules)).map(time::iso).into()
    }

    /// A task from outside, with a new ID and only what Goaal knows.
    fn fresh_tree(&self, node: &Json, depth: usize) -> Result<Json> {
        let field = |tool: &str, name: &str| &catalog().tool(tool).expect("a known tool")["inputSchema"]["properties"][name];
        let has_title = node["title"].as_text().is_some_and(|title| !title.trim().is_empty());
        if depth > 100 || !has_title || node.get("children").is_some_and(|children| children.as_list().is_none()) {
            return Err(ToolError::new("Invalid imported task tree."));
        }
        let mut fresh = Object::new();
        fresh.set("id", format!("node_{}", random_uuid()));
        fresh.set("title", check(field("rename_goal", "title"), &node["title"], &self.rules)?);
        fresh.set("completed", node["completed"].is_truthy());
        if node["notes"].is_truthy() {
            fresh.set("notes", check(field("set_notes", "notes"), &as_text(&node["notes"]).into(), &self.rules)?);
        }
        if node["assignee"].is_truthy() && self.rules.ask("parsePerson", &[&node["assignee"]])?.is_truthy() {
            fresh.set("assignee", &node["assignee"]);
        }
        for (name, rule) in [("workers", "keptWorkers"), ("rules", "importedRules")] {
            if node[name].is_truthy()
                && let Json::Object(kept) = self.rules.ask(rule, &[&node[name]])?
            {
                fresh.assign(kept);
            }
        }
        if let Some(attachments) = node.get("attachments") {
            fresh.set("attachments", self.rules.ask("cloneAttachments", &[attachments])?);
        }
        if node["review"].is_truthy() {
            let review = object! { "review": &node["review"], "reviewStep"?: node.get("reviewStep") };
            if self.rules.ask("validReview", &[&review])?.is_truthy() {
                fresh.set("review", &node["review"]);
            }
        }
        if uses_review(node) {
            fresh.set("reviewStep", true);
        }
        fresh.set("collapsed", node["collapsed"].is_truthy());
        let deadline =
            if node["deadline"].is_truthy() { self.deadline(&check(field("set_deadline", "deadline"), &node["deadline"], &self.rules)?) } else { Json::Null };
        fresh.set("deadline", deadline);
        fresh.set("children", children(node).iter().map(|child| self.fresh_tree(child, depth + 1)).collect::<Result<Vec<_>>>()?);
        Ok(Json::Object(fresh))
    }

    /// Removes the goal that the app adds the first time it opens, unless someone has changed it.
    fn drop_sample_goal(&self, goals: &mut Vec<Json>) -> Result<()> {
        for place in 0..goals.len() {
            if goals[place]["id"].as_str().is_some_and(|id| id.starts_with(SAMPLE_TAB)) {
                let mut only = object! { "tabs": list![&goals[place]] };
                self.rules.change("dropSampleGoal", &mut [&mut only])?;
                if tabs(&only).is_empty() {
                    goals.remove(place);
                    return Ok(());
                }
            }
        }
        Ok(())
    }

    fn create_goal(&self, workspace: &mut Json, args: &Json) -> Result<Json> {
        let mut tree = self.fresh_tree(&self.rules.ask("template", &[&args["template"]])?, 0)?;
        if args["title"].is_truthy() {
            tree.set("title", &args["title"]);
        }
        tree.set("deadline", self.deadline(&args["deadline"]));
        if args["rules"].is_truthy() {
            self.add_rules(&mut tree, args)?;
        }
        let tab_id = format!("tab_{}", random_uuid());
        let result = object! { "tabId": &tab_id, "rootId": &tree["id"], "title": &tree["title"], "deadline": &tree["deadline"] };
        let goals = workspace.get_mut("tabs").and_then(Json::as_list_mut).expect("a workspace has goals");
        self.drop_sample_goal(goals)?;
        goals.push(object! { "id": tab_id, "tree": tree });
        Ok(result)
    }

    /// Accepts a workspace backup, a single goal.json file from a deleted goal folder or an older
    /// Goaal, or a bare task tree.
    fn import(&self, workspace: &mut Json, args: &Json) -> Result<Json> {
        let data = &args["data"];
        let source = if data["workspace"].is_truthy() { &data["workspace"] } else { data };
        let originals: Vec<Json> = if let Json::List(tabs) = &source["tabs"] {
            tabs.iter().map(|tab| tab["tree"].clone()).collect()
        } else if source["tree"].is_truthy() {
            vec![source["tree"].clone()]
        } else if source["title"].is_truthy() {
            vec![source.clone()]
        } else {
            Vec::new()
        };
        if originals.is_empty() || originals.len() > 500 {
            return Err(ToolError::new("Expected a nonempty workspace or goal tree."));
        }
        let imported = originals.iter().map(|tree| Ok(object! { "id": format!("tab_{}", random_uuid()), "tree": self.fresh_tree(tree, 0)? }));
        let imported = imported.collect::<Result<Vec<_>>>()?;
        let ids: Json = imported.iter().map(|tab| &tab["id"]).collect();
        let mut has_links = false;
        for tab in &imported {
            each_node(&tab["tree"], &mut |node| has_links |= holds(&node["notes"], "]("));
        }
        let goals = workspace.get_mut("tabs").and_then(Json::as_list_mut).expect("a workspace has goals");
        if args["mode"] == "replace" {
            goals.clear();
        }
        goals.extend(imported);
        // Links within the import follow the copy. Saving gives the IDs when there are no links.
        if has_links {
            const FIELDS: [&str; 4] = ["id", "shortId", "localId", "formerIds"];
            let mut originals: Json = originals.iter().map(|tree| outline(tree, &FIELDS)).collect();
            self.rules.change("relinkImported", &mut [workspace, &mut originals, &mut ids.clone()])?;
        }
        Ok(object! { "tabCount": tabs(workspace).len(), "importedTabIds": ids })
    }

    fn change(&self, workspace: &mut Json, name: &str, args: &Json) -> Result<Json> {
        match name {
            "create_goal" => return self.create_goal(workspace, args),
            "import_workspace" => return self.import(workspace, args),
            _ => {}
        }
        let place = select_goal(workspace, args)?;
        let tab_id = tabs(workspace)[place]["id"].clone();
        if name == "close_goal" {
            let goals = workspace.get_mut("tabs").and_then(Json::as_list_mut).expect("a goal was selected");
            if goals.len() <= 1 {
                return Err(ToolError::new("Cannot close the last remaining goal."));
            }
            goals.remove(place);
            return Ok(object! { "closedTabId": tab_id });
        }
        let tree = tab_id.as_str().and_then(|id| tab_mut(workspace, id)).and_then(|tab| tab.get_mut("tree")).expect("a goal was selected");
        match name {
            "set_review_step" => {
                let on = &args["on"];
                let in_review = self.rules.change("setReviewStep", &mut [tree, &mut on.clone()])?;
                return Ok(object! {
                    "tabId": tab_id, "title": &tree["title"], "reviewStep": uses_review(tree), "movedOutOfReview"?: (!on.is_truthy()).then_some(in_review),
                });
            }
            "rename_goal" => {
                tree.set("title", &args["title"]);
                return Ok(object! { "tabId": tab_id, "title": &tree["title"] });
            }
            "set_deadline" => {
                tree.set("deadline", self.deadline(&args["deadline"]));
                return Ok(object! { "tabId": tab_id, "deadline": &tree["deadline"] });
            }
            "add_task" => return self.add_task(tree, &tab_id, args),
            _ => {}
        }
        let wanted = if name == "add_rules" && args.get("nodeId").is_none() { &tree["id"] } else { &args["nodeId"] };
        let node_id = wanted.as_str().filter(|id| find_node(tree, id).is_some()).ok_or_else(|| task_not_found(shown(wanted)))?.to_owned();
        self.change_task(tree, &tab_id, &node_id, name, args)
    }

    fn add_task(&self, tree: &mut Json, tab_id: &Json, args: &Json) -> Result<Json> {
        let parent_id = if args["parentId"].is_truthy() { args["parentId"].clone() } else { tree["id"].clone() };
        let Some(parent) = parent_id.as_str().and_then(|id| find_node_mut(tree, id)) else {
            return Err(ToolError::new(format!("Parent task not found: {}. {}", shown(&args["parentId"]), find_task_hint())));
        };
        let given = object! { "title": &args["title"], "completed": &args["completed"], "notes"?: args.get("notes"), "assignee"?: args.get("assignee") };
        let mut node = self.fresh_tree(&given, 0)?;
        if args["rules"].is_truthy() {
            self.add_rules(&mut node, args)?;
        }
        let id = node["id"].clone();
        if parent["children"].is_null() {
            parent.set("children", Json::List(Vec::new()));
        }
        parent.get_mut("children").and_then(Json::as_list_mut).expect("a list, as checked while reading").push(node);
        parent.set("collapsed", false);
        Ok(object! { "tabId": tab_id, "parentId": parent_id, "added": id })
    }

    fn change_task(&self, tree: &mut Json, tab_id: &Json, node_id: &str, name: &str, args: &Json) -> Result<Json> {
        const FOUND: &str = "the task was found above";
        let review_on = uses_review(tree);
        let by = &args["by"];
        // `{tabId, nodeId, shortId, title}`, which most answers start with.
        let about = |node: &Json| object! { "tabId": tab_id, "nodeId": &node["id"], "shortId"?: node.get("shortId"), "title": &node["title"] };
        let finished = |node: &mut Json| self.change_fields(node, &["workers"], "recordWorker", &[by.clone(), time::now_iso().into(), true.into()]);
        match name {
            "add_rules" | "change_rule" | "agree_to_rules" => {
                let node = find_node_mut(tree, node_id).expect(FOUND);
                let rule_id = || args["ruleId"].clone();
                match name {
                    "add_rules" => self.add_rules(node, args)?,
                    "agree_to_rules" => {
                        for id in args["ruleIds"].items() {
                            self.change_fields(node, &["rules"], "agreeToRule", std::slice::from_ref(id))?;
                        }
                    }
                    _ if args["text"].is_null() => drop(self.change_fields(node, &["rules"], "removeRule", &[rule_id()])?),
                    _ => {
                        let writer = self.rule_writer(by)?;
                        self.change_fields(node, &["rules"], "changeRule", &[rule_id(), args["text"].clone(), writer])?;
                    }
                }
                let mut result = about(node);
                result.set("rules", node["rules"].items().to_vec());
                Ok(result)
            }
            "assign_task" => {
                let node = find_node_mut(tree, node_id).expect(FOUND);
                if args["assignee"].is_truthy() {
                    node.set("assignee", &args["assignee"]);
                } else {
                    node.remove("assignee");
                }
                let mut result = about(node);
                result.set("assignee", &node["assignee"]);
                Ok(result)
            }
            "set_notes" | "add_note" | "check_note" => {
                let before = self.work_left(tree, node_id)?;
                let node = find_node_mut(tree, node_id).expect(FOUND);
                let items = self.change_fields(node, &["notes"], "editNotes", &[name.into(), args.clone()])?;
                self.review_after_edit(tree, node_id, &before)?;
                let node = find_node(tree, node_id).expect(FOUND);
                let standing = self.measure(node, review_on)?;
                let mut result = about(node);
                result.set("items", items);
                result.set("state", &standing["state"]);
                result.set("taskProgress", &standing["progress"]);
                result.set("goalProgress", &self.progress(tree)?["progress"]);
                Ok(result)
            }
            "toggle_task" => {
                let state = self.measure(find_node(tree, node_id).expect(FOUND), review_on)?["state"].clone();
                let completed = args["completed"].as_bool().unwrap_or(state != "complete");
                // Reopening a task in Review sends it back, which keeps its checkboxes.
                let sent_back = !completed && state == "review";
                if completed {
                    self.require_answers(tree, node_id, by)?;
                }
                if sent_back {
                    self.change_goal(tree, node_id, "setTaskState", &"open".into())?;
                } else {
                    self.rules.change("markSubtree", &mut [find_node_mut(tree, node_id).expect(FOUND), &mut completed.into()])?;
                }
                let node = find_node_mut(tree, node_id).expect(FOUND);
                if completed && by.is_truthy() {
                    finished(node)?;
                }
                let short_id = node.get("shortId").cloned();
                Ok(object! {
                    "tabId": tab_id, "nodeId": node_id, "shortId"?: short_id, "completed": completed, "sentBack"?: sent_back.then_some(true),
                    "goalProgress": &self.progress(tree)?["progress"],
                })
            }
            "set_task_state" => {
                let before = self.measure(find_node(tree, node_id).expect(FOUND), review_on)?;
                let wanted = &args["state"];
                let reopens = *wanted == "open";
                if !reopens {
                    self.require_answers(tree, node_id, by)?;
                }
                // Open again on an open task tries once more to reopen its chat, or says that Review is off.
                if before["state"] != *wanted || reopens {
                    self.change_goal(tree, node_id, "setTaskState", wanted)?;
                }
                let node = find_node_mut(tree, node_id).expect(FOUND);
                if !reopens && by.is_truthy() {
                    finished(node)?;
                }
                let standing = self.measure(node, review_on)?;
                let mut result = about(node);
                result.set("state", &standing["state"]);
                if reopens {
                    result.set("sentBack", true);
                }
                result.set("taskProgress", &standing["progress"]);
                result.set("goalProgress", &self.progress(tree)?["progress"]);
                Ok(result)
            }
            "delete_node" => self.delete_task(tree, tab_id, node_id),
            // rename_node and set_collapsed.
            _ => {
                let node = find_node_mut(tree, node_id).expect(FOUND);
                if name == "rename_node" {
                    node.set("title", &args["title"]);
                } else {
                    let collapsed = args["collapsed"].as_bool().unwrap_or(!node["collapsed"].is_truthy());
                    node.set("collapsed", collapsed);
                }
                let mut result = about(node);
                if let Some(collapsed) = node.get("collapsed") {
                    result.set("collapsed", collapsed);
                }
                Ok(result)
            }
        }
    }

    fn delete_task(&self, tree: &mut Json, tab_id: &Json, node_id: &str) -> Result<Json> {
        let mut parent_id = None;
        each_node(tree, &mut |node| {
            if children(node).iter().any(|child| child["id"] == *node_id) {
                parent_id = node["id"].as_str();
            }
        });
        let Some(parent_id) = parent_id.map(str::to_owned) else { return Err(ToolError::new("Cannot delete a goal root; use close_goal.")) };
        let before = self.work_left(tree, &parent_id)?;
        let siblings = find_node_mut(tree, &parent_id).and_then(|parent| parent.get_mut("children")).and_then(Json::as_list_mut).expect("it has this child");
        let place = siblings.iter().position(|child| child["id"] == *node_id).expect("it has this child");
        let removed = siblings.remove(place);
        self.review_after_edit(tree, &parent_id, &before)?;
        Ok(object! { "tabId": tab_id, "deletedNodeId": node_id, "deletedShortId"?: removed.get("shortId"), "parentId": parent_id })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_the_sample_goal() {
        assert_eq!(Rules::new().unwrap().ask("texts", &[]).unwrap()["sampleTab"], SAMPLE_TAB);
    }

    #[test]
    fn makes_text_as_javascript_does() {
        let value: Json = r#"[1, 1.50, true, null, ["a", {}], "b"]"#.parse().unwrap();
        assert_eq!(as_text(&value), "1,1.5,true,,a,[object Object],b");
    }
}
