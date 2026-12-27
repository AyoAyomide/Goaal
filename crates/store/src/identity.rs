//! Who wrote a message or worked on a task, as text. These are copies of small rules in
//! packages/core/src/shared (agent-identity.ts, member-profile.ts), because they run for every message.
//! A test compares them with the shared ones.
use goaal_base::Text;

/// Messages from other members of a shared goal have an author ID that starts with this.
pub const MEMBER_PREFIX: &str = "member/";
const MAX_NAME_LENGTH: usize = 60;

#[derive(Debug, Clone, PartialEq)]
pub struct AgentIdentity {
    pub provider: String,
    pub name: String,
}

/// `\s` in JavaScript.
pub(crate) fn is_space(character: char) -> bool {
    character == '\u{feff}' || (character.is_whitespace() && character != '\u{85}')
}

/// PROVIDER_PATTERN.
pub fn is_provider(text: &str) -> bool {
    (1..=32).contains(&text.len()) && !text.starts_with('-') && text.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

/// AGENT_NAME_PATTERN.
pub fn is_agent_name(text: &str) -> bool {
    (1..=40).contains(&text.len())
        && text.as_bytes()[0].is_ascii_alphanumeric()
        && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || b" ._-".contains(&byte))
}

pub fn agent_session_id(provider: &str, name: &str, session: &str) -> String {
    format!("{provider}:{name}:{session}")
}

/// None for IDs from before this template, which agents chose freely.
pub fn parse_agent_id(id: &Text) -> Option<AgentIdentity> {
    let id = id.to_lossy();
    let mut parts = id.split(':');
    let (provider, name, session) = (parts.next()?, parts.next()?, parts.next()?);
    (!session.is_empty() && parts.next().is_none() && is_provider(provider) && is_agent_name(name))
        .then(|| AgentIdentity { provider: provider.to_owned(), name: name.to_owned() })
}

pub fn member_author_id(member_id: &Text, agent_id: &Text) -> Text {
    format!("{MEMBER_PREFIX}{member_id}/{agent_id}").into()
}

/// The member and, for an agent, its ID. None for an author of this computer.
pub fn parse_member_author(id: &Text) -> Option<(Text, Text)> {
    let id = id.to_lossy();
    let rest = id.strip_prefix(MEMBER_PREFIX)?;
    let (member, agent) = rest.split_once('/').unwrap_or((rest, ""));
    Some((member.into(), agent.into()))
}

/// `cleanName`: no control characters, no double spaces, 60 characters at most.
pub fn clean_name(value: &Text) -> Text {
    let is_hidden = |unit: u16| matches!(unit, 0..=0x1f | 0x7f..=0x9f | 0x200b..=0x200f | 0x2028..=0x202e | 0x2060..=0x206f | 0xfeff);
    let mut text = Text::new();
    let mut gap = false;
    for unit in value.utf16() {
        if is_hidden(unit) || char::from_u32(unit.into()).is_some_and(is_space) {
            gap = !text.is_empty();
            continue;
        }
        if std::mem::take(&mut gap) {
            text.push(' ');
        }
        text.push_unit(unit);
    }
    // An emoji counts once here, and twice in UTF-16.
    let (mut units, mut characters) = (0, 0);
    let mut inside = false;
    for unit in text.utf16() {
        let ends_pair = inside && (0xdc00..=0xdfff).contains(&unit);
        if !ends_pair {
            if characters == MAX_NAME_LENGTH {
                break;
            }
            characters += 1;
        }
        inside = !ends_pair && (0xd800..=0xdbff).contains(&unit);
        units += 1;
    }
    text.slice(0, units).trim()
}

#[cfg(test)]
mod tests {
    use goaal_base::{Json, object};
    use goaal_rules::Rules;

    use super::*;

    #[test]
    fn agrees_with_the_shared_rules() {
        let rules = Rules::new().unwrap();
        let long = "x".repeat(41);
        let mut texts: Vec<Text> = [
            "",
            "a",
            "claude:max:1f9c04ab",
            "claude:max:",
            "claude:max",
            "claude:max:1:2",
            "Claude:max:1",
            "-c:max:1",
            "claude:-max:1",
            "claude:Max R. 2_b-c:x y",
            "claude: max:1",
            "member/",
            "member/a",
            "member/a/",
            "member/a/claude:max:1",
            "member/a/b/c",
            "Member/a/b",
            " Sam  Rivera ",
            "\u{feff}a\u{200b}b\u{2028}c",
            "a\u{85}b\u{a0}c",
            "\u{1}\u{2}",
            "日本語 👩‍👩‍👧",
            "tab\tand\nline",
        ]
        .map(Text::from)
        .to_vec();
        texts.push(format!("claude:{long}:1").into());
        texts.push(format!("{}:max:1", &long[..33]).into());
        texts.push("👍".repeat(61).into());
        texts.push(format!("{} b", "a".repeat(59)).into());
        texts.push(Text::from_utf16([0xd83d, 0x61, 0xdc00]));
        for text in &texts {
            let given = Json::from(text);
            let agent = parse_agent_id(text).map(|agent| object! { "provider": agent.provider, "name": agent.name });
            assert_eq!(Json::from(agent), rules.ask("parseAgentId", &[&given]).unwrap(), "{text}");
            let author = parse_member_author(text).map(|(member, agent)| object! { "memberId": member, "agentId": agent });
            assert_eq!(Json::from(author), rules.ask("parseMemberAuthor", &[&given]).unwrap(), "{text}");
            assert_eq!(Json::from(clean_name(text)), rules.ask("cleanName", &[&given]).unwrap(), "{text}");
        }
        assert_eq!(member_author_id(&"a".into(), &"b".into()), "member/a/b");
        assert_eq!(rules.ask("memberAuthorId", &[&"a".into(), &"b".into()]).unwrap(), "member/a/b");
    }
}
