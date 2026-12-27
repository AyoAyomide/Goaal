use std::collections::HashMap;
use std::fmt;
use std::ops::Index;

use crate::Text;

/// A JSON value as JavaScript has it. Numbers are doubles, and objects keep the order of their fields.
#[derive(Clone, Default, PartialEq)]
pub enum Json {
    #[default]
    Null,
    Bool(bool),
    Number(f64),
    Text(Text),
    List(Vec<Json>),
    Object(Object),
}

/// The fields of an object, in JavaScript's order: names that are whole numbers first, by size, then
/// the others as they were added. Goals have few fields, so finding one is a walk through the list.
///
/// `==` needs the same order. Use [`Json::same`] to compare as `isDeepStrictEqual` does.
#[derive(Clone, Default, PartialEq)]
pub struct Object(Vec<(Text, Json)>);

static NULL: Json = Json::Null;

/// From this many fields on, look them up in a map. An object with a million fields, which someone
/// else can send, must not take a million walks through the list.
const MANY_FIELDS: usize = 32;

/// The number of a field such as "12", which JavaScript sorts before all others.
fn array_index(name: &Text) -> Option<u32> {
    let text = name.as_str()?;
    let number: u32 = text.parse().ok()?;
    (number != u32::MAX && !text.starts_with('+') && (text == "0" || !text.starts_with('0'))).then_some(number)
}

impl Object {
    pub const fn new() -> Self {
        Self(Vec::new())
    }

    /// The same as setting each field in turn, but quick for any number of them.
    pub(crate) fn from_fields(fields: Vec<(Text, Json)>) -> Self {
        if fields.len() < MANY_FIELDS {
            return fields.into_iter().collect();
        }
        let mut places: HashMap<Text, usize> = HashMap::new();
        let mut kept: Vec<(Text, Json)> = Vec::with_capacity(fields.len());
        for (name, value) in fields {
            match places.get(&name) {
                Some(place) => kept[*place].1 = value,
                None => {
                    places.insert(name.clone(), kept.len());
                    kept.push((name, value));
                }
            }
        }
        // Keeps the order of names that are not numbers.
        kept.sort_by_key(|(name, _)| array_index(name).unwrap_or(u32::MAX));
        Self(kept)
    }

    pub fn len(&self) -> usize {
        self.0.len()
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub fn get(&self, name: &str) -> Option<&Json> {
        self.0.iter().find(|(key, _)| key == name).map(|(_, value)| value)
    }

    pub fn get_mut(&mut self, name: &str) -> Option<&mut Json> {
        self.0.iter_mut().find(|(key, _)| key == name).map(|(_, value)| value)
    }

    pub fn contains(&self, name: &str) -> bool {
        self.get(name).is_some()
    }

    /// `object[name] = value`: a field that is there keeps its place.
    pub fn set(&mut self, name: impl Into<Text>, value: impl Into<Json>) {
        let (name, value) = (name.into(), value.into());
        if let Some(field) = self.0.iter_mut().find(|(key, _)| *key == name) {
            field.1 = value;
            return;
        }
        let place =
            array_index(&name).map(|index| self.0.iter().position(|(key, _)| array_index(key).is_none_or(|other| other > index)).unwrap_or(self.0.len()));
        self.0.insert(place.unwrap_or(self.0.len()), (name, value));
    }

    /// `delete object[name]`.
    pub fn remove(&mut self, name: &str) -> Option<Json> {
        self.0.iter().position(|(key, _)| key == name).map(|place| self.0.remove(place).1)
    }

    /// The same for a name that may hold half an emoji.
    pub fn take(&mut self, name: &Text) -> Option<Json> {
        self.0.iter().position(|(key, _)| key == name).map(|place| self.0.remove(place).1)
    }

    pub fn iter(&self) -> impl DoubleEndedIterator<Item = (&Text, &Json)> + ExactSizeIterator {
        self.0.iter().map(|(name, value)| (name, value))
    }

    pub fn values_mut(&mut self) -> impl Iterator<Item = &mut Json> {
        self.0.iter_mut().map(|(_, value)| value)
    }

    pub fn keys(&self) -> impl Iterator<Item = &Text> {
        self.0.iter().map(|(name, _)| name)
    }

    /// `Object.assign(this, other)`.
    pub fn assign(&mut self, other: Object) {
        for (name, value) in other.0 {
            self.set(name, value);
        }
    }

    pub fn retain(&mut self, mut keep: impl FnMut(&Text, &Json) -> bool) {
        self.0.retain(|(name, value)| keep(name, value));
    }
}

impl IntoIterator for Object {
    type Item = (Text, Json);
    type IntoIter = std::vec::IntoIter<(Text, Json)>;
    fn into_iter(self) -> Self::IntoIter {
        self.0.into_iter()
    }
}

impl<K: Into<Text>, V: Into<Json>> FromIterator<(K, V)> for Object {
    fn from_iter<I: IntoIterator<Item = (K, V)>>(fields: I) -> Self {
        let mut object = Self::new();
        for (name, value) in fields {
            object.set(name, value);
        }
        object
    }
}

impl Json {
    pub fn is_null(&self) -> bool {
        matches!(self, Self::Null)
    }

    pub fn as_bool(&self) -> Option<bool> {
        if let Self::Bool(value) = self { Some(*value) } else { None }
    }

    pub fn as_number(&self) -> Option<f64> {
        if let Self::Number(value) = self { Some(*value) } else { None }
    }

    /// The number when `Number.isSafeInteger` says yes.
    pub fn as_integer(&self) -> Option<i64> {
        self.as_number().filter(|value| value.fract() == 0.0 && value.abs() <= 9_007_199_254_740_991.0).map(|value| value as i64)
    }

    pub fn as_text(&self) -> Option<&Text> {
        if let Self::Text(value) = self { Some(value) } else { None }
    }

    /// The text when it is one, and holds no half emoji.
    pub fn as_str(&self) -> Option<&str> {
        self.as_text().and_then(Text::as_str)
    }

    pub fn as_list(&self) -> Option<&[Json]> {
        if let Self::List(items) = self { Some(items) } else { None }
    }

    pub fn as_list_mut(&mut self) -> Option<&mut Vec<Json>> {
        if let Self::List(items) = self { Some(items) } else { None }
    }

    pub fn as_object(&self) -> Option<&Object> {
        if let Self::Object(object) = self { Some(object) } else { None }
    }

    pub fn as_object_mut(&mut self) -> Option<&mut Object> {
        if let Self::Object(object) = self { Some(object) } else { None }
    }

    /// The items, or none when this is not a list: `value || []`.
    pub fn items(&self) -> &[Json] {
        self.as_list().unwrap_or_default()
    }

    /// `value?.[name]`: `None` when there is no such field, or no object.
    pub fn get(&self, name: &str) -> Option<&Json> {
        self.as_object().and_then(|object| object.get(name))
    }

    pub fn get_mut(&mut self, name: &str) -> Option<&mut Json> {
        self.as_object_mut().and_then(|object| object.get_mut(name))
    }

    /// Does nothing when this is not an object.
    pub fn set(&mut self, name: &str, value: impl Into<Json>) {
        if let Self::Object(object) = self {
            object.set(name, value);
        }
    }

    pub fn remove(&mut self, name: &str) -> Option<Json> {
        self.as_object_mut().and_then(|object| object.remove(name))
    }

    /// Whether `if (value)` holds.
    pub fn is_truthy(&self) -> bool {
        match self {
            Self::Null => false,
            Self::Bool(value) => *value,
            Self::Number(value) => *value != 0.0 && !value.is_nan(),
            Self::Text(text) => !text.is_empty(),
            Self::List(_) | Self::Object(_) => true,
        }
    }

    /// Equal apart from the order of fields: `isDeepStrictEqual`.
    pub fn same(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::List(a), Self::List(b)) => a.len() == b.len() && a.iter().zip(b).all(|(a, b)| a.same(b)),
            (Self::Object(a), Self::Object(b)) => {
                if a.len() != b.len() {
                    return false;
                }
                // Nearly always in the same place.
                if a.len() < MANY_FIELDS || a.keys().eq(b.keys()) {
                    return a.iter().zip(b.iter()).all(|((name, value), (other_name, other_value))| {
                        if name == other_name {
                            value.same(other_value)
                        } else {
                            b.0.iter().find(|(key, _)| key == name).is_some_and(|(_, other)| value.same(other))
                        }
                    });
                }
                let others: HashMap<&Text, &Json> = b.iter().collect();
                a.iter().all(|(name, value)| others.get(name).is_some_and(|other| value.same(other)))
            }
            _ => self == other,
        }
    }

    /// `JSON.stringify(value, null, 2)`.
    pub fn to_pretty(&self) -> String {
        let mut out = String::new();
        self.write(&mut out, Some(0));
        out
    }

    fn write(&self, out: &mut String, indent: Option<usize>) {
        match self {
            Self::Null => out.push_str("null"),
            Self::Bool(value) => out.push_str(if *value { "true" } else { "false" }),
            Self::Number(value) if value.is_finite() => out.push_str(ryu_js::Buffer::new().format(*value)),
            Self::Number(_) => out.push_str("null"),
            Self::Text(text) => write_text(text, out),
            Self::List(items) => write_all(out, indent, ['[', ']'], items.iter(), |item, out, indent| item.write(out, indent)),
            Self::Object(object) => write_all(out, indent, ['{', '}'], object.iter(), |(name, value), out, indent| {
                write_text(name, out);
                out.push_str(if indent.is_some() { ": " } else { ":" });
                value.write(out, indent);
            }),
        }
    }
}

fn write_all<T>(
    out: &mut String,
    indent: Option<usize>,
    ends: [char; 2],
    items: impl ExactSizeIterator<Item = T>,
    write: impl Fn(T, &mut String, Option<usize>),
) {
    let inner = indent.map(|depth| depth + 1);
    let new_line = |out: &mut String, depth: Option<usize>| {
        if let Some(depth) = depth {
            out.push('\n');
            out.extend(std::iter::repeat_n("  ", depth));
        }
    };
    let is_empty = items.len() == 0;
    out.push(ends[0]);
    for (index, item) in items.enumerate() {
        if index > 0 {
            out.push(',');
        }
        new_line(out, inner);
        write(item, out, inner);
    }
    if !is_empty {
        new_line(out, indent);
    }
    out.push(ends[1]);
}

fn write_text(text: &Text, out: &mut String) {
    out.push('"');
    match text.as_str() {
        Some(text) => write_plain(text, out),
        None => {
            for unit in char::decode_utf16(text.utf16()) {
                match unit {
                    Ok(character) => write_plain(character.encode_utf8(&mut [0; 4]), out),
                    Err(half) => out.push_str(&format!("\\u{:04x}", half.unpaired_surrogate())),
                }
            }
        }
    }
    out.push('"');
}

fn write_plain(text: &str, out: &mut String) {
    let mut done = 0;
    for (at, byte) in text.bytes().enumerate() {
        if byte >= 0x20 && byte != b'"' && byte != b'\\' {
            continue;
        }
        out.push_str(&text[done..at]);
        done = at + 1;
        match byte {
            b'"' => out.push_str("\\\""),
            b'\\' => out.push_str("\\\\"),
            0x08 => out.push_str("\\b"),
            0x0c => out.push_str("\\f"),
            b'\n' => out.push_str("\\n"),
            b'\r' => out.push_str("\\r"),
            b'\t' => out.push_str("\\t"),
            _ => out.push_str(&format!("\\u{byte:04x}")),
        }
    }
    out.push_str(&text[done..]);
}

/// `JSON.stringify(value)`.
impl fmt::Display for Json {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        let mut text = String::new();
        self.write(&mut text, None);
        out.write_str(&text)
    }
}

impl fmt::Debug for Json {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Display::fmt(self, out)
    }
}

/// `value[name]`, or null when there is none.
impl Index<&str> for Json {
    type Output = Json;
    fn index(&self, name: &str) -> &Json {
        self.get(name).unwrap_or(&NULL)
    }
}

impl Index<usize> for Json {
    type Output = Json;
    fn index(&self, place: usize) -> &Json {
        self.items().get(place).unwrap_or(&NULL)
    }
}

impl PartialEq<str> for Json {
    fn eq(&self, other: &str) -> bool {
        self.as_text().is_some_and(|text| text == other)
    }
}

impl PartialEq<&str> for Json {
    fn eq(&self, other: &&str) -> bool {
        self == *other
    }
}

macro_rules! from {
    ($($type:ty => |$value:ident| $made:expr),* $(,)?) => { $(impl From<$type> for Json { fn from($value: $type) -> Self { $made } })* };
}
from! {
    bool => |value| Self::Bool(value),
    f64 => |value| Self::Number(value),
    i32 => |value| Self::Number(value.into()),
    u32 => |value| Self::Number(value.into()),
    // JavaScript's numbers have the same limits: 2^53.
    i64 => |value| Self::Number(value as f64),
    u64 => |value| Self::Number(value as f64),
    usize => |value| Self::Number(value as f64),
    &str => |value| Self::Text(value.into()),
    String => |value| Self::Text(value.into()),
    &String => |value| Self::Text(value.into()),
    Text => |value| Self::Text(value),
    &Text => |value| Self::Text(value.clone()),
    Object => |value| Self::Object(value),
    &Json => |value| value.clone(),
}

impl<T: Into<Json>> From<Vec<T>> for Json {
    fn from(items: Vec<T>) -> Self {
        Self::List(items.into_iter().map(Into::into).collect())
    }
}

/// `None` becomes null. To leave a field out, use `"name"?:` in [`crate::object!`].
impl<T: Into<Json>> From<Option<T>> for Json {
    fn from(value: Option<T>) -> Self {
        value.map_or(Self::Null, Into::into)
    }
}

impl<T: Into<Json>> FromIterator<T> for Json {
    fn from_iter<I: IntoIterator<Item = T>>(items: I) -> Self {
        Self::List(items.into_iter().map(Into::into).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn many_fields_come_out_as_when_each_is_set() {
        let fields: Vec<(Text, Json)> = (0..200)
            .map(|at| (if at % 3 == 0 { format!("{}", 500 - at) } else { format!("name{}", at % 70) }, at))
            .map(|(name, at)| (name.into(), at.into()))
            .collect();
        let mut slow = Object::new();
        for (name, value) in fields.clone() {
            slow.set(name, value);
        }
        let quick = Object::from_fields(fields);
        assert!(quick == slow);
        let turned = Json::Object(Object(quick.0.iter().rev().cloned().collect()));
        assert!(Json::Object(slow.clone()).same(&turned));
        slow.set("name1", "other");
        assert!(!Json::Object(slow).same(&turned));
    }

    #[test]
    fn a_huge_object_does_not_stop_the_program() {
        let text = format!("{{{}}}", (0..300_000).map(|at| format!("\"f{at}\":1")).collect::<Vec<_>>().join(","));
        assert_eq!(text.parse::<Json>().unwrap().as_object().unwrap().len(), 300_000);
    }
}
