//! Runs a tool, and writes its answer.
use std::io::{self, Write};

use goaal_base::{Json, Text, object};
use goaal_tools::{STORED_CONTENT_NOTICE, Tools, catalog, returns_stored_content};

pub(crate) enum Answer {
    Failed(String),
    /// `result` is JSON. Agents get it twice: as text and as data.
    Done {
        notes: Vec<String>,
        result: String,
    },
    /// An image, which goes to the agent as one, and what is known about it.
    Image {
        about: String,
        data: Json,
        mime: Json,
        result: String,
    },
}

pub(crate) fn call(tools: &Tools, name: &str, input: &Json) -> Answer {
    try_call(tools, name, input).unwrap_or_else(Answer::Failed)
}

fn try_call(tools: &Tools, name: &str, input: &Json) -> Result<Answer, String> {
    if catalog().tool(name).is_none() {
        return Err(format!("MCP error -32602: Tool {name} not found"));
    }
    let rules = tools.repository().rules().map_err(|error| error.message)?;
    let args = catalog()
        .check(name, input, &rules)
        .map_err(|error| format!("MCP error -32602: Input validation error: Invalid arguments for tool {name}: {}", error.lines()))?;
    let moved = tools.moved_ids(&args).map_err(|error| error.message)?;
    let mut result = tools.call(name, &args).map_err(|error| error.message)?;
    if name == "get_attachment" && result["attachment"]["kind"] == "image" && result["attachment"]["content"].as_text().is_some() {
        let text = result.to_string();
        let mime = result["attachment"]["mime"].clone();
        let data = result.get_mut("attachment").and_then(|attachment| attachment.remove("content")).unwrap_or_default();
        return Ok(Answer::Image { about: result.to_string(), data, mime, result: text });
    }
    let mut notes = Vec::new();
    if !moved.is_empty() {
        notes.push(moved.join(" "));
    }
    // Mark stored scripts and notes as data before the agent reads them.
    if returns_stored_content(name, &result) {
        notes.push(STORED_CONTENT_NOTICE.to_owned());
    }
    Ok(Answer::Done { notes, result: result.to_string() })
}

/// Writes `text` as a JSON string, piece by piece: all goals at once are many megabytes.
fn write_quoted(out: &mut impl Write, text: &str) -> io::Result<()> {
    out.write_all(b"\"")?;
    let mut rest = text;
    while !rest.is_empty() {
        let mut end = rest.len().min(16 * 1024);
        while !rest.is_char_boundary(end) {
            end -= 1;
        }
        let quoted = Json::Text(Text::from(&rest[..end])).to_string();
        out.write_all(&quoted.as_bytes()[1..quoted.len() - 1])?;
        rest = &rest[end..];
    }
    out.write_all(b"\"")
}

impl Answer {
    pub(crate) fn write(&self, out: &mut impl Write, id: &Json) -> io::Result<()> {
        let text = |text: &str| object! { "type": "text", "text": text };
        out.write_all(b"{\"result\":{\"content\":[")?;
        match self {
            Self::Failed(message) => write!(out, "{}],\"isError\":true", text(message))?,
            Self::Done { notes, result } => {
                for note in notes {
                    write!(out, "{},", text(note))?;
                }
                out.write_all(b"{\"type\":\"text\",\"text\":")?;
                write_quoted(out, result)?;
                write!(out, "}}],\"structuredContent\":{result}")?;
            }
            Self::Image { about, data, mime, result } => {
                let image = object! { "type": "image", "data": data, "mimeType": mime };
                write!(out, "{},{image}],\"structuredContent\":{result}", text(about))?;
            }
        }
        writeln!(out, "}},\"jsonrpc\":\"2.0\",\"id\":{id}}}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn answer(tools: &Tools, name: &str, input: &Json) -> Json {
        let mut out = Vec::new();
        call(tools, name, input).write(&mut out, &1.into()).unwrap();
        assert!(out.ends_with(b"}\n") && !out[..out.len() - 1].contains(&b'\n'), "an answer is one line");
        String::from_utf8(out).unwrap().parse().unwrap()
    }

    #[test]
    fn gives_text_data_images_and_errors() {
        let folder = tempfile::tempdir().unwrap();
        let tools = Tools::new(folder.path()).unwrap();
        let made = answer(&tools, "create_goal", &object! { "title": "Zoë \"👩‍👧\"\n" });
        let result = &made["result"];
        assert_eq!(result["content"][0]["text"], *result["structuredContent"].to_string());
        let goal = &result["structuredContent"]["tabId"];

        let file = object! { "targetId": goal, "name": "dot.png", "encoding": "base64", "content": "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" };
        let added = answer(&tools, "add_attachment", &file);
        let id = &added["result"]["structuredContent"]["attachment"]["id"];
        let image = answer(&tools, "get_attachment", &object! { "targetId": goal, "attachmentId": id });
        assert_eq!(image["result"]["content"][1]["type"], "image");
        assert_eq!(image["result"]["content"][1]["data"], file["content"]);
        assert!(!image["result"]["content"][0]["text"].to_string().contains("iVBOR"), "the image is not in the text too");

        for (name, input) in [("nope", object! {}), ("rename_goal", object! { "tabId": goal }), ("rename_goal", object! { "tabId": "tab_none", "title": "x" })]
        {
            assert_eq!(answer(&tools, name, &input)["result"]["isError"], Json::Bool(true), "{name} {input}");
        }
    }

    #[test]
    fn quotes_long_text_in_pieces_as_at_once() {
        for text in [String::new(), "é\"\\\n".repeat(20_000), "👩".repeat(9_000)] {
            let mut out = Vec::new();
            write_quoted(&mut out, &text).unwrap();
            let quoted = Json::from(text.as_str()).to_string();
            assert_eq!(String::from_utf8(out).unwrap(), quoted);
        }
    }
}
