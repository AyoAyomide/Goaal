//! The few shared rules that Rust has a copy of, compared with the originals.
use goaal_base::{Json, Text, list, object};
use goaal_rules::Rules;
use goaal_tools::short_ids::{is_short_id, moved_id_notes, resolve_id_args, resolve_node_id, resolve_tab_id};
use goaal_tools::{STORED_CONTENT_NOTICE, catalog, returns_stored_content};

const IDS: [&str; 32] = [
    "gl_kfm",
    "gl_kfm1",
    " GL_KFM12\n",
    "gl_kfm0",
    "gl_kfm01",
    "gl_kfmb7",
    "gl_kfmbc7",
    "gl_kf1",
    "gl_kfm1234567890",
    "gl_kfm999999999",
    "gl_abc1",
    "gl_",
    "id_12",
    "ID_3",
    "id_",
    "id_1234567890123456",
    "id_1x",
    "g7k2-4nx81p9j3m",
    "G7K2-4NX81P9J3M",
    "g7k2_4nx81p9j3m",
    "g7k-4nx81p9j3mm",
    "",
    " ",
    "node_a1",
    "node_b",
    "tab_1",
    "tab_2",
    "gl_\u{212a}fm1",
    "id_\u{662}",
    "\u{feff}gl_kfm1",
    "gl_kfm1 2",
    "gl_bcd",
];

fn workspace() -> Json {
    let task = |id: &str, short_id: &str, former: &[&str], below: Json| {
        let former: Json = former.iter().map(|id| object! { "id": *id }).collect();
        object! { "id": id, "title": format!("Task {id}"), "shortId": short_id, "formerIds": former, "children": below }
    };
    object! { "tabs": list![
        object! { "id": "tab_1", "tree": task("node_a", "gl_kfm", &["id_12"], list![task("node_a1", "gl_kfm1", &["gl_bcd1", "id_3"], list![]), task("node_a2", "gl_kfm12", &["gl_kfmb7"], list![])]) },
        // The same letters, as in a goal that someone shared.
        object! { "id": "tab_2", "tree": task("node_b", "gl_kfm", &[], list![task("node_b1", "gl_kfm1", &["id_3"], list![]), object! { "id": "node_b2", "title": "Half" }]) },
        object! { "id": "tab_3", "tree": task("node_c", "gl_bcd", &[], list![]) },
    ] }
}

/// An answer, or the error without the hint that only the tools add.
fn text(answer: Result<Json, String>) -> String {
    match answer {
        Ok(value) => value.to_string(),
        Err(message) => message.replace(". Call search_tasks or get_goal_map (goaal search or goaal tree in the CLI) to find task IDs.", ""),
    }
}

#[test]
fn finds_tasks_by_short_id() {
    let rules = Rules::new().unwrap();
    let workspace = workspace();
    let ask = |name: &str, args: &[&Json]| text(rules.ask(name, args).map_err(|error| error.to_string()));
    // The code that Goaal 1.4.0 gave this task.
    let hash = rules.ask("hashPart", &[&"node_a2".into()]).unwrap();
    let hash_id = format!("g123-{}", hash.as_str().unwrap());
    let mut values: Vec<Json> = IDS.iter().map(|id| Json::from(*id)).collect();
    values.extend([hash_id.into(), 5.into(), Json::Null, Text::from_utf16([0xd83d]).into()]);
    for value in &values {
        assert_eq!(Json::Bool(is_short_id(value)), rules.ask("isShortId", &[value]).unwrap(), "{value}");
        assert_eq!(text(resolve_tab_id(&workspace, value).map_err(|error| error.message)), ask("resolveTabId", &[&workspace, value]), "{value}");
        for tab in ["tab_1", "tab_2", "tab_9"] {
            let ours = resolve_node_id(&workspace, value, &tab.into()).map_err(|error| error.message);
            assert_eq!(text(ours), ask("resolveNodeId", &[&workspace, value, &tab.into()]), "{value} in {tab}");
        }
        for other in &values {
            let args = object! { "tabId": value, "x": 1, "nodeId": other, "parentId": value };
            assert_eq!(text(resolve_id_args(&workspace, &args).map_err(|error| error.message)), ask("resolveIdArgs", &[&workspace, &args]), "{args}");
        }
    }
    let notes: Json = moved_id_notes(&workspace, &values.iter().chain(&values).collect::<Vec<_>>()).into();
    assert_eq!(notes, rules.ask("movedIdNotes", &[&workspace, &values.into()]).unwrap());
    assert_eq!(notes.items().len(), 3);
}

#[test]
fn marks_stored_content() {
    let rules = Rules::new().unwrap();
    assert_eq!(rules.ask("texts", &[]).unwrap()["storedContent"], STORED_CONTENT_NOTICE);
    let file = |id: Json, kind: &str, content: Json| object! { "a": list![object! { "id": id, "kind": kind, "content": content }] };
    let answers = [
        object! {},
        file("attachment_1".into(), "script", "x".into()),
        file("attachment_1".into(), "image", "x".into()),
        file("attachment_1".into(), "script", Json::Null),
        file("other".into(), "script", "x".into()),
        file(5.into(), "script", "x".into()),
    ];
    let listed = catalog().listed();
    for name in listed.items().iter().filter_map(|tool| tool["name"].as_str()).chain(["other"]) {
        for answer in &answers {
            assert_eq!(
                Json::Bool(returns_stored_content(name, answer)),
                rules.ask("returnsStoredContent", &[&name.into(), answer]).unwrap(),
                "{name} {answer}"
            );
        }
    }
}
