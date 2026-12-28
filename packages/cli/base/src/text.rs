use std::borrow::Cow;
use std::fmt;

/// JavaScript text. It can hold half an emoji (a lone surrogate), such as a title that was cut in
/// the middle of one, which a Rust `String` can't. Kept as UTF-8, with each half as the three bytes
/// that UTF-8 would use for it (WTF-8). Two halves that meet become one character.
#[derive(Clone, Default, PartialEq, Eq, Hash)]
pub struct Text(Vec<u8>);

impl Text {
    pub const fn new() -> Self {
        Self(Vec::new())
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// `None` when it holds half an emoji.
    pub fn as_str(&self) -> Option<&str> {
        std::str::from_utf8(&self.0).ok()
    }

    /// Half an emoji becomes U+FFFD, as when JavaScript writes text to a file.
    pub fn to_lossy(&self) -> Cow<'_, str> {
        match self.as_str() {
            Some(text) => Cow::Borrowed(text),
            None => Cow::Owned(char::decode_utf16(self.utf16()).map(|unit| unit.unwrap_or(char::REPLACEMENT_CHARACTER)).collect()),
        }
    }

    /// Whether SQLite can hold it: no half emoji and no zero character.
    pub fn is_plain(&self) -> bool {
        !self.0.contains(&0) && self.as_str().is_some()
    }

    /// `text.length`: UTF-16 units. The limits on what is saved count these.
    pub fn length(&self) -> usize {
        self.0
            .iter()
            .map(|byte| match byte {
                0x80..=0xbf => 0,
                0xf0.. => 2,
                _ => 1,
            })
            .sum()
    }

    /// `[...text].length`: whole characters. The limits on input count these.
    pub fn characters(&self) -> usize {
        self.0.iter().filter(|byte| !matches!(byte, 0x80..=0xbf)).count()
    }

    /// How many bytes it takes in a file.
    pub fn byte_length(&self) -> usize {
        self.0.len()
    }

    pub fn utf16(&self) -> impl Iterator<Item = u16> + '_ {
        let mut at = 0;
        let mut second = None;
        std::iter::from_fn(move || {
            if let Some(unit) = second.take() {
                return Some(unit);
            }
            let first = *self.0.get(at)?;
            let size = match first {
                0..=0x7f => 1,
                0x80..=0xdf => 2,
                0xe0..=0xef => 3,
                _ => 4,
            };
            let mask = [0x7f, 0x1f, 0x0f, 0x07][size - 1];
            let code = self.0[at + 1..at + size].iter().fold(u32::from(first & mask), |code, byte| code << 6 | u32::from(byte & 0x3f));
            at += size;
            Some(if code < 0x10000 {
                code as u16
            } else {
                second = Some(0xdc00 | ((code - 0x10000) & 0x3ff) as u16);
                0xd800 | ((code - 0x10000) >> 10) as u16
            })
        })
    }

    pub fn from_utf16(units: impl IntoIterator<Item = u16>) -> Self {
        let mut text = Self::new();
        for unit in units {
            text.push_unit(unit);
        }
        text
    }

    /// `text.slice(start, end)` for positions from the start. It may cut an emoji in half, as JavaScript does.
    pub fn slice(&self, start: usize, end: usize) -> Self {
        Self::from_utf16(self.utf16().take(end).skip(start))
    }

    /// `text.trim()`. JavaScript also removes a byte order mark, and keeps U+0085.
    pub fn trim(&self) -> Self {
        let is_space = |character: char| character == '\u{feff}' || (character.is_whitespace() && character != '\u{85}');
        match self.as_str() {
            Some(text) => text.trim_matches(is_space).into(),
            None => {
                let is_space = |unit: &u16| char::from_u32(u32::from(*unit)).is_some_and(is_space);
                let units: Vec<u16> = self.utf16().collect();
                let start = units.iter().position(|unit| !is_space(unit)).unwrap_or(units.len());
                let end = units.iter().rposition(|unit| !is_space(unit)).map_or(start, |last| last + 1);
                Self::from_utf16(units[start..end].iter().copied())
            }
        }
    }

    pub fn push(&mut self, character: char) {
        self.0.extend_from_slice(character.encode_utf8(&mut [0; 4]).as_bytes());
    }

    pub fn push_str(&mut self, text: &str) {
        self.0.extend_from_slice(text.as_bytes());
    }

    pub fn push_unit(&mut self, unit: u16) {
        match (unit, self.0.as_slice()) {
            // The second half of an emoji after its first half.
            (0xdc00..=0xdfff, [.., 0xed, high @ 0xa0..=0xaf, low]) => {
                let first = u32::from(high & 0x0f) << 6 | u32::from(low & 0x3f);
                let code = 0x10000 + (first << 10 | u32::from(unit & 0x3ff));
                self.0.truncate(self.0.len() - 3);
                self.push(char::from_u32(code).expect("two halves make a character"));
            }
            (0xd800..=0xdfff, _) => self.0.extend_from_slice(&[0xed, 0x80 | (unit >> 6 & 0x3f) as u8, 0x80 | (unit & 0x3f) as u8]),
            _ => self.push(char::from_u32(u32::from(unit)).expect("not half of a character")),
        }
    }

    pub(crate) fn push_utf8(&mut self, bytes: &[u8]) {
        self.0.extend_from_slice(bytes);
    }
}

impl From<&str> for Text {
    fn from(text: &str) -> Self {
        Self(text.as_bytes().to_vec())
    }
}

impl From<String> for Text {
    fn from(text: String) -> Self {
        Self(text.into_bytes())
    }
}

impl From<&String> for Text {
    fn from(text: &String) -> Self {
        text.as_str().into()
    }
}

impl From<&Text> for Text {
    fn from(text: &Text) -> Self {
        text.clone()
    }
}

impl From<Cow<'_, str>> for Text {
    fn from(text: Cow<'_, str>) -> Self {
        text.into_owned().into()
    }
}

impl PartialEq<str> for Text {
    fn eq(&self, other: &str) -> bool {
        self.0 == other.as_bytes()
    }
}

impl PartialEq<&str> for Text {
    fn eq(&self, other: &&str) -> bool {
        self.0 == other.as_bytes()
    }
}

/// As JavaScript sorts text: by UTF-16 units, not by character.
impl Ord for Text {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        self.utf16().cmp(other.utf16())
    }
}

impl PartialOrd for Text {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

impl fmt::Display for Text {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        out.write_str(&self.to_lossy())
    }
}

impl fmt::Debug for Text {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(out, "{:?}", self.to_lossy())
    }
}
