//! QuickJS must give the same answers as Node. `npm run build:rules` writes both files.
use goaal_rules::Rules;
use serde_json::{Value, json};

const QUESTIONS: &str = include_str!("../../generated/parity.js");
const NODE_ANSWERS: &str = include_str!("../../generated/parity.json");

#[test]
fn quickjs_answers_like_node() {
    let rules = Rules::new().unwrap();
    rules.load(QUESTIONS).unwrap();
    let ours: Vec<(String, String)> = serde_json::from_str(&rules.run("goaalParity", ()).unwrap()).unwrap();
    let node: Vec<(String, String)> = serde_json::from_str(NODE_ANSWERS).unwrap();
    assert!(node.len() > 2500, "only {} questions were asked", node.len());
    assert_eq!(ours.len(), node.len());
    let different: Vec<String> = ours
        .iter()
        .zip(&node)
        .filter(|(ours, node)| ours != node)
        .map(|((name, ours), (_, node))| {
            let at = ours.char_indices().zip(node.chars()).find(|((_, a), b)| a != b).map_or(ours.len().min(node.len()), |((at, _), _)| at);
            let near = |text: &str| text.chars().skip(text[..text.floor_char_boundary(at)].chars().count().saturating_sub(40)).take(160).collect::<String>();
            format!("{name}\n  QuickJS: {}\n  Node:    {}", near(ours), near(node))
        })
        .collect();
    assert!(different.is_empty(), "{} of {} answers differ:\n{}", different.len(), node.len(), different[..different.len().min(12)].join("\n"));
}

#[test]
fn calls_a_rule_and_returns_the_changed_goal() {
    let rules = Rules::new().unwrap();
    let args = json!([{ "tabs": [{ "id": "tab_1", "tree": { "id": "node_1", "title": "Move", "children": [{ "id": "node_2", "title": "Pack" }] } }] }]);
    let answer: Value = serde_json::from_str(&rules.call("assignShortIds", &args.to_string()).unwrap()).unwrap();
    assert_eq!(answer["value"], true);
    let goal = answer["args"][0]["tabs"][0]["tree"]["shortId"].as_str().unwrap();
    assert_eq!(answer["args"][0]["tabs"][0]["tree"]["children"][0]["shortId"], format!("{goal}1"));
}

#[test]
fn half_an_emoji_survives() {
    let rules = Rules::new().unwrap();
    let answer = rules.call("mergeWorkspace", r#"[{}, {"title":"\ud83d"}, {}]"#).unwrap();
    assert!(answer.starts_with(r#"{"value":{"title":"\ud83d"}"#), "{answer}");
}

#[test]
fn errors_hold_the_message_of_the_rule() {
    let rules = Rules::new().unwrap();
    assert_eq!(rules.call("readPerson", r#"["nobody"]"#).unwrap_err().0.split(':').next(), Some("Not a person or agent"));
    assert_eq!(rules.call("missing", "[]").unwrap_err().0, "Goaal has no rule named missing.");
}

#[test]
fn a_goal_that_is_too_deep_fails_without_a_crash() {
    let rules = Rules::new().unwrap();
    let deep = format!("[{}{}]", "{\"children\":[".repeat(50_000), "]}".repeat(50_000));
    assert!(rules.call("validateTreeAttachments", &deep).is_err());
    assert!(rules.call("cleanName", r#"["still works"]"#).is_ok());
}
