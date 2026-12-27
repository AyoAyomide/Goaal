//! QuickJS must give the same answers as Node. `npm run build:rules` writes both files.
use goaal_base::Json;
use goaal_rules::Rules;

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
    let mut workspace: Json = r#"{"tabs":[{"id":"tab_1","tree":{"id":"node_1","title":"Move","children":[{"id":"node_2","title":"Pack"}]}}]}"#.parse().unwrap();
    assert_eq!(rules.change("assignShortIds", &mut [&mut workspace]).unwrap(), Json::Bool(true));
    let tree = &workspace["tabs"][0]["tree"];
    assert_eq!(tree["children"][0]["shortId"], *format!("{}1", tree["shortId"].as_str().unwrap()));
}

#[test]
fn half_an_emoji_survives() {
    let rules = Rules::new().unwrap();
    let mine: Json = r#"{"title":"\ud83d"}"#.parse().unwrap();
    let empty: Json = "{}".parse().unwrap();
    assert_eq!(rules.ask("mergeWorkspace", &[&empty, &mine, &empty]).unwrap().to_string(), r#"{"title":"\ud83d"}"#);
}

#[test]
fn errors_hold_the_message_of_the_rule() {
    let rules = Rules::new().unwrap();
    assert_eq!(rules.ask("readPerson", &[&"nobody".into()]).unwrap_err().0.split(':').next(), Some("Not a person or agent"));
    assert_eq!(rules.ask("missing", &[]).unwrap_err().0, "Goaal has no rule named missing.");
}

#[test]
fn a_goal_that_is_too_deep_fails_without_a_crash() {
    let rules = Rules::new().unwrap();
    let deep = format!("[{}{}]", "{\"children\":[".repeat(50_000), "]}".repeat(50_000));
    assert!(rules.run("goaalCall", ("validateTreeAttachments", deep, false)).is_err());
    assert!(rules.ask("cleanName", &[&"still works".into()]).is_ok());
}
