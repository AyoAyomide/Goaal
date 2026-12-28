//! Checks what an agent or a command sends to a tool, and brings it into its saved form: spaces cut,
//! defaults filled in, fields in the order of the tool. tools.json (in packages/cli/tools) says what each tool
//! takes, and chat-schemas.json what a saved chat holds. Both come from scripts/build-tools.ts. The
//! errors are word for word those of zod, which the TypeScript version uses.
use std::fmt;

use goaal_base::{Json, Object, Text, list, object, time};
use goaal_rules::Rules;

use crate::identity::{clean_name, is_agent_name, is_provider, parse_agent_id};
use crate::tree::is_safe_name;

const LARGEST: f64 = 9_007_199_254_740_991.0;

/// What is wrong with the input, as zod's list of issues.
#[derive(Debug, Clone, PartialEq)]
pub struct InputError {
    pub issues: Vec<Json>,
}

impl InputError {
    /// How the MCP server says it: one line for each issue, such as `Too big at tasks[0].title`.
    pub fn lines(&self) -> String {
        let line = |issue: &Json| {
            let mut path = String::new();
            for part in issue["path"].items() {
                match part {
                    Json::Text(name) if path.is_empty() => path.push_str(&name.to_lossy()),
                    Json::Text(name) => {
                        path.push('.');
                        path.push_str(&name.to_lossy());
                    }
                    index => path.push_str(&format!("[{index}]")),
                }
            }
            let message = issue["message"].as_text().map(Text::to_lossy).unwrap_or_default();
            if path.is_empty() { message.into_owned() } else { format!("{message} at {path}") }
        };
        self.issues.iter().map(line).collect::<Vec<_>>().join("\n")
    }
}

impl fmt::Display for InputError {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        out.write_str(&Json::from(self.issues.clone()).to_pretty())
    }
}

impl std::error::Error for InputError {}

struct Check<'a> {
    /// Only needed for people and for dates that people type. Saved chats have neither.
    rules: Option<&'a Rules>,
    path: Vec<Json>,
    issues: Vec<Json>,
}

/// `value` as `schema` (from tools.json) wants it.
pub fn check(schema: &Json, value: &Json, rules: &Rules) -> Result<Json, InputError> {
    run(schema, value, Some(rules))
}

/// The same for a schema without people or typed dates, so that no JavaScript has to start.
pub(crate) fn check_saved(schema: &Json, value: &Json) -> Result<Json, InputError> {
    run(schema, value, None)
}

fn run(schema: &Json, value: &Json, rules: Option<&Rules>) -> Result<Json, InputError> {
    let mut check = Check { rules, path: Vec::new(), issues: Vec::new() };
    let value = check.value(schema, Some(value));
    if check.issues.is_empty() { Ok(value) } else { Err(InputError { issues: check.issues }) }
}

fn kind_of(value: Option<&Json>) -> &'static str {
    match value {
        None => "undefined",
        Some(Json::Null) => "null",
        Some(Json::Bool(_)) => "boolean",
        Some(Json::Number(_)) => "number",
        Some(Json::Text(_)) => "string",
        Some(Json::List(_)) => "array",
        Some(Json::Object(_)) => "object",
    }
}

/// The patterns in tools.json and chat-schemas.json. A new one must be added here: a test checks every tool.
fn matches(pattern: &str, text: &Text) -> bool {
    let Some(text) = text.as_str() else { return false };
    match pattern {
        "^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$" => is_agent_name(text),
        "^@?[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$" => is_agent_name(text.strip_prefix('@').unwrap_or(text)),
        "^[a-z0-9][a-z0-9-]{0,31}$" => is_provider(text),
        "^[a-z0-9][a-z0-9.+#_-]{0,31}$" => crate::chat_team::is_tag(text),
        "^[A-Za-z0-9_-]{1,64}$" => text.len() <= 64 && is_safe_name(text),
        _ => unreachable!("a schema has a pattern that input.rs does not know: {pattern}"),
    }
}

/// `z.iso.datetime({ offset: true })`: with seconds, and `Z` or an offset.
pub fn is_timestamp(text: &str) -> bool {
    let bytes = text.as_bytes();
    let has_seconds = bytes.len() >= 20 && bytes[10] == b'T' && bytes[13] == b':' && bytes[16] == b':' && matches!(bytes[19], b'.' | b'Z' | b'+' | b'-');
    let offset = &text.get(19..).unwrap_or_default();
    let zone_is_real = offset
        .rfind(['+', '-'])
        .is_none_or(|sign| offset[sign + 1..].get(..2).is_some_and(|hours| hours < "24") && offset[sign + 1..].get(3..).is_some_and(|minutes| minutes < "60"));
    has_seconds && text.get(11..13).is_some_and(|hours| hours < "24") && zone_is_real && time::parse(text).is_some()
}

impl Check<'_> {
    fn issue(&mut self, mut issue: Json, message: impl Into<Text>) {
        issue.set("path", Json::List(self.path.clone()));
        issue.set("message", Json::Text(message.into()));
        self.issues.push(issue);
    }

    fn wrong_type(&mut self, expected: &str, value: Option<&Json>) -> Json {
        self.issue(object! { "expected": expected, "code": "invalid_type" }, format!("Invalid input: expected {expected}, received {}", kind_of(value)));
        Json::Null
    }

    fn size(&mut self, origin: &str, size: f64, least: &Json, most: &Json) {
        let unit = match origin {
            "string" => ("to have ", " characters"),
            "array" => ("to have ", " items"),
            _ => ("to be ", ""),
        };
        if let Some(least) = least.as_number().filter(|least| size < *least) {
            let least = Json::from(least);
            self.issue(
                object! { "origin": origin, "code": "too_small", "minimum": &least, "inclusive": true },
                format!("Too small: expected {origin} {}>={least}{}", unit.0, unit.1),
            );
        }
        if let Some(most) = most.as_number().filter(|most| size > *most) {
            let most = Json::from(most);
            self.issue(
                object! { "origin": origin, "code": "too_big", "maximum": &most, "inclusive": true },
                format!("Too big: expected {origin} {}<={most}{}", unit.0, unit.1),
            );
        }
    }

    fn value(&mut self, schema: &Json, value: Option<&Json>) -> Json {
        if value.is_none() && schema.get("default").is_some() {
            return schema["default"].clone();
        }
        // nullable(): one of two schemas, or two types.
        let (schema, kind, nullable) = match (&schema["anyOf"], &schema["type"]) {
            (Json::List(either), _) => (&either[0], &either[0]["type"], true),
            (_, Json::List(kinds)) => (schema, &kinds[0], true),
            (_, kind) => (schema, kind, false),
        };
        if nullable && value == Some(&Json::Null) {
            return Json::Null;
        }
        if let Json::List(options) = &schema["enum"] {
            return self.choice(options, value);
        }
        if let Some(wanted) = schema.get("const") {
            if value == Some(wanted) {
                return wanted.clone();
            }
            self.issue(object! { "code": "invalid_value", "values": list![wanted] }, format!("Invalid input: expected {wanted}"));
            return Json::Null;
        }
        match kind.as_str().unwrap_or_default() {
            "string" => self.text(schema, value),
            "integer" | "number" => self.number(schema, value, *kind == *"integer"),
            "boolean" => match value {
                Some(Json::Bool(value)) => (*value).into(),
                _ => self.wrong_type("boolean", value),
            },
            "array" => self.list(schema, value),
            "object" => self.object(schema, value),
            _ => value.cloned().unwrap_or_default(),
        }
    }

    fn choice(&mut self, options: &[Json], value: Option<&Json>) -> Json {
        if let Some(value) = value.filter(|value| options.contains(value)) {
            return value.clone();
        }
        let names = options.iter().map(Json::to_string).collect::<Vec<_>>().join("|");
        self.issue(object! { "code": "invalid_value", "values": options.to_vec() }, format!("Invalid option: expected one of {names}"));
        Json::Null
    }

    fn text(&mut self, schema: &Json, value: Option<&Json>) -> Json {
        let Some(Json::Text(text)) = value else {
            self.wrong_type("string", value);
            // zod's length checks also run on a list.
            if let Some(Json::List(items)) = value {
                self.size("array", items.len() as f64, &schema["minLength"], &schema["maxLength"]);
            }
            return Json::Null;
        };
        let extra = &schema["goaal"];
        let text = if extra["trim"].is_truthy() { text.trim() } else { text.clone() };
        let before = self.issues.len();
        if schema["format"] == *"date-time" {
            if !text.as_str().is_some_and(is_timestamp) {
                self.issue(object! { "origin": "string", "code": "invalid_format", "format": "datetime", "pattern": format!("/{}/", schema["pattern"].as_str().unwrap_or_default()) }, "Invalid ISO datetime");
            }
            return text.into();
        }
        let length = text.characters() as f64;
        self.size("string", length, &schema["minLength"], if extra["limits"].is_null() { &schema["maxLength"] } else { &Json::Null });
        for limit in extra["limits"].items() {
            self.size("string", length, &Json::Null, limit);
        }
        if let Some(pattern) = schema["pattern"].as_str().filter(|pattern| !matches(pattern, &text)) {
            let message = extra["message"].as_str().map_or_else(|| format!("Invalid string: must match pattern /{pattern}/"), str::to_owned);
            self.issue(object! { "origin": "string", "code": "invalid_format", "format": "regex", "pattern": format!("/{pattern}/") }, message);
        }
        match extra["check"].as_str() {
            Some("name") => return clean_name(&text).into(),
            Some("agent") if parse_agent_id(&text).is_none() => self.issue(object! { "code": "custom" }, "Invalid input"),
            Some("safe") if !text.as_str().is_some_and(is_safe_name) => self.issue(object! { "code": "custom" }, "Invalid input"),
            Some("date") if self.rules.is_some_and(|rules| read_date(&text, rules).is_none()) => {
                let message = extra["message"].as_str().unwrap_or("Invalid input");
                self.issue(object! { "code": "custom" }, message);
            }
            // Only for text that passed so far.
            Some("person") if self.issues.len() == before => match self.rules.map(|rules| rules.ask("readPerson", &[&Json::Text(text.clone())])) {
                None => {}
                Some(Ok(person)) => return person,
                Some(Err(error)) => {
                    let path = Json::List(self.path.clone());
                    self.issues.push(object! { "code": "custom", "message": error.to_string(), "path": path });
                }
            },
            _ => {}
        }
        text.into()
    }

    fn number(&mut self, schema: &Json, value: Option<&Json>, is_integer: bool) -> Json {
        let Some(number) = value.and_then(Json::as_number) else { return self.wrong_type("number", value) };
        if is_integer && number.fract() != 0.0 {
            self.issue(object! { "expected": "int", "format": "safeint", "code": "invalid_type" }, "Invalid input: expected int, received number");
            return Json::Null;
        }
        if is_integer && number.abs() > LARGEST {
            let note = "Integers must be within the safe integer range.";
            if number > 0.0 {
                self.issue(
                    object! { "code": "too_big", "maximum": LARGEST, "note": note, "origin": "int", "inclusive": true },
                    format!("Too big: expected int to be <={LARGEST}"),
                );
            } else {
                self.issue(
                    object! { "code": "too_small", "minimum": -LARGEST, "note": note, "origin": "int", "inclusive": true },
                    format!("Too small: expected int to be >=-{LARGEST}"),
                );
            }
        }
        if let Some(least) = schema["exclusiveMinimum"].as_number().filter(|least| number <= *least) {
            self.issue(
                object! { "origin": "number", "code": "too_small", "minimum": least, "inclusive": false },
                format!("Too small: expected number to be >{}", Json::from(least)),
            );
        }
        // JSON Schema also lists the ends of the safe integers, which were checked above.
        let limit = |name: &str| schema[name].as_number().filter(|limit| limit.abs() != LARGEST).map_or(Json::Null, Json::from);
        self.size("number", number, &limit("minimum"), &limit("maximum"));
        for limit in schema["goaal"]["limits"].items() {
            self.size("number", number, &Json::Null, limit);
        }
        number.into()
    }

    fn list(&mut self, schema: &Json, value: Option<&Json>) -> Json {
        let Some(Json::List(items)) = value else {
            self.wrong_type("array", value);
            if let Some(Json::Text(text)) = value {
                self.size("string", text.characters() as f64, &schema["minItems"], &schema["maxItems"]);
            }
            return Json::Null;
        };
        // Too many: they are not looked at one by one.
        if schema["maxItems"].as_number().is_some_and(|most| items.len() as f64 > most) {
            self.size("array", items.len() as f64, &Json::Null, &schema["maxItems"]);
            return Json::Null;
        }
        let mut checked = Vec::with_capacity(items.len());
        for (index, item) in items.iter().enumerate() {
            self.path.push(index.into());
            checked.push(self.value(&schema["items"], Some(item)));
            self.path.pop();
        }
        self.size("array", items.len() as f64, &schema["minItems"], &Json::Null);
        checked.into()
    }

    fn object(&mut self, schema: &Json, value: Option<&Json>) -> Json {
        let Some(fields) = schema["properties"].as_object() else {
            // z.record(): any names and values.
            return match value {
                Some(value @ Json::Object(_)) => value.clone(),
                _ => self.wrong_type("record", value),
            };
        };
        let Some(Json::Object(given)) = value else { return self.wrong_type("object", value) };
        let mut checked = Object::new();
        for (name, field) in fields.iter() {
            let key = name.as_str().unwrap_or_default();
            let item = given.get(key);
            let is_required = schema["required"].items().iter().any(|required| *required == *key);
            if item.is_none() && !is_required && field.get("default").is_none() {
                continue;
            }
            self.path.push(name.clone().into());
            let item = self.value(field, item);
            self.path.pop();
            checked.set(name.clone(), item);
        }
        let unknown: Vec<&Text> = given.keys().filter(|name| !name.as_str().is_some_and(|name| fields.contains(name))).collect();
        // z.object() without strict() leaves them out and says nothing.
        if !unknown.is_empty() && schema["additionalProperties"] == Json::Bool(false) {
            let mut message = Text::from(if unknown.len() > 1 { "Unrecognized keys: " } else { "Unrecognized key: " });
            for (index, name) in unknown.iter().enumerate() {
                message.push_str(if index > 0 { ", \"" } else { "\"" });
                name.utf16().for_each(|unit| message.push_unit(unit));
                message.push('"');
            }
            let keys: Json = unknown.iter().map(|name| Json::Text((*name).clone())).collect();
            self.issue(object! { "code": "unrecognized_keys", "keys": keys }, message);
        }
        Json::Object(checked)
    }
}

/// `Date.parse`: milliseconds. Dates that people type go to JavaScript.
pub fn read_date(text: &Text, rules: &Rules) -> Option<i64> {
    text.as_str().and_then(time::parse).or_else(|| rules.ask("parseDate", &[&Json::Text(text.clone())]).ok()?.as_integer())
}

/// A tool without what only this file reads. This is what agents see.
pub fn without_extras(value: &Json) -> Json {
    match value {
        Json::Object(fields) => {
            Json::Object(fields.iter().filter(|(name, _)| **name != *"goaal").map(|(name, value)| (name.clone(), without_extras(value))).collect())
        }
        Json::List(items) => items.iter().map(without_extras).collect(),
        other => other.clone(),
    }
}
