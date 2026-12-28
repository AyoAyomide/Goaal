//! What every part of Goaal shares: JSON, text, times and random IDs that behave as they do in
//! JavaScript. Goals are compared as text by the web app and by other computers, so a goal must
//! come out exactly as the TypeScript version writes it.
mod json;
mod parse;
mod text;
pub mod time;

pub use json::{Json, Object};
pub use parse::ParseError;
pub use text::Text;

/// `crypto.randomUUID()`.
pub fn random_uuid() -> String {
    let mut bytes = random_bytes::<16>();
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex = hex(&bytes);
    format!("{}-{}-{}-{}-{}", &hex[..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..])
}

pub fn random_bytes<const N: usize>() -> [u8; N] {
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes).expect("this computer gave no random numbers");
    bytes
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// A JSON object in the given order. `"name"?: value` takes an `Option` and leaves out `None`, as
/// JSON.stringify leaves out `undefined`.
#[macro_export]
macro_rules! object {
    ($($rest:tt)*) => {{
        #[allow(unused_mut)]
        let mut object = $crate::Object::new();
        $crate::object_fields!(object $($rest)*);
        $crate::Json::Object(object)
    }};
}

#[doc(hidden)]
#[macro_export]
macro_rules! object_fields {
    ($object:ident) => {};
    ($object:ident $key:literal : $value:expr $(, $($rest:tt)*)?) => {
        $object.set($key, $value);
        $crate::object_fields!($object $($($rest)*)?);
    };
    ($object:ident $key:literal ? : $value:expr $(, $($rest:tt)*)?) => {
        if let Some(value) = $value { $object.set($key, value); }
        $crate::object_fields!($object $($($rest)*)?);
    };
}

/// A JSON list of anything that turns into [`Json`].
#[macro_export]
macro_rules! list {
    ($($value:expr),* $(,)?) => { $crate::Json::List(vec![$($crate::Json::from($value)),*]) };
}
