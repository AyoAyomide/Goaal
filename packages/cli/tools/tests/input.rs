use goaal_base::Json;
use goaal_rules::Rules;
use goaal_tools::catalog;

/// scripts/build-tools.ts asked zod the same.
#[test]
fn answers_like_zod() {
    let cases: Json = include_str!("../../generated/tool-input.json").parse().unwrap();
    let rules = Rules::new().unwrap();
    let mut different = Vec::new();
    for case in cases.items() {
        // A Rust error message can't hold half an emoji.
        let lossy = |text: &Json| text.to_string().replace("\\\\udc00", "�").replace("\\\\ud83d", "�").replace("\\ud83d", "�").replace("\\udc00", "�");
        let (value, issues, message) = match catalog().check(case["name"].as_str().unwrap(), &case["input"], &rules) {
            Ok(value) => (value, Json::Null, Json::Null),
            Err(error) => (Json::Null, error.issues.clone().into(), error.to_string().into()),
        };
        // As text, because the order of the fields counts too.
        if value.to_string() != case["value"].to_string() || lossy(&issues) != lossy(&case["issues"]) || lossy(&message) != lossy(&case["message"]) {
            let input: String = case["input"].to_string().chars().take(300).collect();
            different.push(
                format!("{} {input}\n  Rust: {value} {issues}\n  zod:  {} {}", case["name"], case["value"], case["issues"])
                    .chars()
                    .take(1500)
                    .collect::<String>(),
            );
        }
    }
    assert!(different.is_empty(), "{} of {} differ:\n{}", different.len(), cases.items().len(), different[..different.len().min(12)].join("\n"));
}
