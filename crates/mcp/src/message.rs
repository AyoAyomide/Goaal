//! Reads JSON-RPC messages, and says what is wrong with the ones that Goaal can't answer.
use goaal_base::{Json, Object, list, object};
use goaal_rules::Rules;

pub(crate) enum Message {
    Request { id: Json, method: String, params: Json },
    Cancel { id: Json },
}

fn is_id(value: &Json) -> bool {
    value.as_text().is_some() || value.as_integer().is_some()
}

/// `params` may be left out. Its `_meta` has two fields that MCP gives a meaning.
fn are_params(params: Option<&Json>) -> bool {
    let Some(params) = params else { return true };
    let is_meta = |meta: &Json| {
        let task = meta.get("io.modelcontextprotocol/related-task");
        meta.as_object().is_some() && meta.get("progressToken").is_none_or(is_id) && task.is_none_or(|task| task["taskId"].as_text().is_some())
    };
    params.as_object().is_some() && params.get("_meta").is_none_or(is_meta)
}

/// None for what gets no answer: text that is not a message, a batch (Goaal never took those), an answer
/// (Goaal asks nothing), and notifications other than a cancelled request.
pub(crate) fn read(line: &[u8]) -> Option<Message> {
    let mut message: Json = String::from_utf8_lossy(line).parse().ok()?;
    let is_known = |name: &str| ["jsonrpc", "id", "method", "params"].contains(&name);
    let is_message = message["jsonrpc"] == "2.0"
        && message.as_object()?.keys().all(|name| name.as_str().is_some_and(is_known))
        && message.get("id").is_none_or(is_id)
        && are_params(message.get("params"));
    let method = message["method"].as_text().filter(|_| is_message)?.to_string();
    let params = message.remove("params").unwrap_or_default();
    match message.remove("id") {
        Some(id) => Some(Message::Request { id, method, params }),
        None if method == "notifications/cancelled" => {
            let is_cancel = params.get("requestId").is_some_and(is_id) && params.get("reason").is_none_or(|reason| reason.as_text().is_some());
            // The TypeScript version can't cancel a request with ID 0 or "" either.
            is_cancel.then(|| params["requestId"].clone()).filter(Json::is_truthy).map(|id| Message::Cancel { id })
        }
        None => None,
    }
}

fn text() -> Json {
    object! { "type": "string" }
}

/// What a request must hold, in the form of tools.json.
fn schema(method: &str) -> Option<Json> {
    let (params, required) = match method {
        "initialize" => {
            let client = object! { "name": text(), "title": text(), "version": text(), "websiteUrl": text(), "description": text() };
            let client = object! { "type": "object", "properties": client, "required": list!["name", "version"] };
            let capabilities = object! { "type": "object", "properties": Object::new() };
            (object! { "protocolVersion": text(), "capabilities": capabilities, "clientInfo": client }, list!["protocolVersion", "capabilities", "clientInfo"])
        }
        "tools/list" => (object! { "cursor": text() }, list![]),
        "tools/call" => {
            let task = object! { "type": "object", "properties": object! { "ttl": object! { "type": "number" } } };
            (object! { "task": task, "name": text(), "arguments": object! { "type": "object" } }, list!["name"])
        }
        _ => return None,
    };
    let params = object! { "type": "object", "properties": params, "required": &required };
    let all = if required.items().is_empty() { list![] } else { list!["params"] };
    Some(object! { "type": "object", "properties": object! { "params": params }, "required": all })
}

/// Fields that the schema does not name are fine here, so they are left out before the check.
fn known(schema: &Json, value: &Json) -> Json {
    match (schema["properties"].as_object(), value) {
        (Some(fields), Json::Object(given)) => {
            let known = fields.iter().filter_map(|(name, field)| Some((name, known(field, given.get(name.as_str()?)?))));
            Json::Object(known.collect())
        }
        _ => value.clone(),
    }
}

/// The error for a request that lacks something or has a wrong value.
pub(crate) fn check(method: &str, params: &Json, rules: &Rules) -> Result<(), String> {
    let Some(schema) = schema(method) else { return Ok(()) };
    let request = object! { "params"?: (!params.is_null()).then_some(params) };
    goaal_tools::check(&schema, &known(&schema, &request), rules).map(drop).map_err(|error| error.to_string())
}

/// Whether the client wants the call to run as a task of its own, which Goaal does not offer.
pub(crate) fn asks_for_task(params: &Json) -> bool {
    params["task"].as_object().is_some() && params["task"].get("ttl").is_none_or(|ttl| ttl.as_number().is_some())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn answers_only_real_requests() {
        for line in [r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#, r#"{"jsonrpc":"2.0","id":"","method":"ping","params":{"_meta":{"progressToken":"a"}}}"#] {
            assert!(matches!(read(line.as_bytes()), Some(Message::Request { .. })), "{line}");
        }
        for line in [
            "",
            "{",
            "5",
            r#"[{"jsonrpc":"2.0","id":1,"method":"ping"}]"#,
            r#"{"jsonrpc":"1.0","id":1,"method":"ping"}"#,
            r#"{"jsonrpc":"2.0","id":1.5,"method":"ping"}"#,
            r#"{"jsonrpc":"2.0","id":null,"method":"ping"}"#,
            r#"{"jsonrpc":"2.0","id":1,"method":"ping","more":1}"#,
            r#"{"jsonrpc":"2.0","id":1,"method":"ping","params":[]}"#,
            r#"{"jsonrpc":"2.0","id":1,"result":{}}"#,
            r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
        ] {
            assert!(read(line.as_bytes()).is_none(), "{line}");
        }
    }

    #[test]
    fn cancels_by_id() {
        let cancel = |id: &str| read(format!(r#"{{"jsonrpc":"2.0","method":"notifications/cancelled","params":{{"requestId":{id}}}}}"#).as_bytes());
        assert!(matches!(cancel("7"), Some(Message::Cancel { id }) if id == Json::from(7)));
        assert!(matches!(cancel("\"7\""), Some(Message::Cancel { id }) if id == "7"));
        // As in the TypeScript version.
        assert!(cancel("0").is_none() && cancel("\"\"").is_none());
    }

    #[test]
    fn checks_what_a_request_holds() {
        let rules = Rules::new().unwrap();
        assert!(check("ping", &Json::Null, &rules).is_ok());
        assert!(check("tools/list", &Json::Null, &rules).is_ok());
        assert!(check("tools/call", &object! { "name": "x", "more": 1 }, &rules).is_ok());
        assert!(check("tools/call", &object! { "arguments": object! {} }, &rules).unwrap_err().contains("name"));
        assert!(check("initialize", &Json::Null, &rules).is_err());
        assert!(asks_for_task(&object! { "task": object! { "ttl": 5 } }) && !asks_for_task(&object! { "task": 5 }));
    }
}
