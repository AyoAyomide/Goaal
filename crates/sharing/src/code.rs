//! Share codes: one text that holds everything needed to join, such as GOAAL-04F1…. They replace
//! share links, which still work.
//!
//! Bytes, before encoding:
//!   `[0]`       version (CODE_VERSION)
//!   `[1]`       share ID length (n)
//!   `[2]`       relay length (r); 0 means the default relay
//!   `[3..]`     share ID (n ASCII bytes), key (32 bytes), relay (r UTF-8 bytes)
//!   `[last 4]`  CRC-32 of all bytes before it, big-endian, to catch typos
//! The bytes are written in Crockford base32 (0-9, A-Z without I, L, O, U), with no dashes, so a
//! double-click selects the whole part after GOAAL-. Reading ignores case, spaces, line breaks and
//! dashes, and treats O as 0 and I or L as 1.
use goaal_base::Text;
use goaal_store::{Error, Result};
use url::{Url, form_urlencoded};

use crate::crypto::{decode_utf8, decode_utf8_strictly, from_base64url, to_base64url};

const CODE_PREFIX: &str = "GOAAL-";
const CODE_VERSION: u8 = 1;
const KEY_BYTES: usize = 32;
const CHECK_BYTES: usize = 4;
const HEADER_BYTES: usize = 3;
const ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";

const NOT_CODE: &str = "That is not a Goaal share code. Codes start with GOAAL-.";
const INCOMPLETE: &str = "This code is incomplete. Copy the whole code and try again.";
const TYPO: &str = "This code has a typo. Check it and try again.";
const NEWER: &str = "This code needs a newer version of Goaal. Update Goaal and try again.";
const INVALID: &str = "This share code is not valid. Ask for a new one.";
const NO_RELAY: &str = "This code uses the default relay, but none is set. Ask for a code that includes the relay.";

/// What a share code holds. It has no `Debug`, so that the key can't end up in a log.
#[derive(Clone, PartialEq, Eq)]
pub struct ShareLink {
    pub relay: String,
    pub share_id: String,
    pub key: String,
}

fn is_base64url(text: &str) -> bool {
    text.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

/// A share ID or a member ID.
pub(crate) fn is_id(text: &str) -> bool {
    (16..=64).contains(&text.len()) && is_base64url(text)
}

/// A key, a room proof or a verifier: 32 bytes.
pub(crate) fn is_key(text: &str) -> bool {
    text.len() == 43 && is_base64url(text)
}

fn trimmed(text: &str) -> String {
    Text::from(text).trim().to_lossy().into_owned()
}

/// Checks the address of a relay and gives it in its short form. Relays must use HTTPS unless they
/// run on this computer.
pub fn relay_url(value: &str) -> Result<String> {
    let url = Url::parse(&trimmed(value)).map_err(|_| Error::new("Enter a relay address such as https://relay.example.com."))?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if url.scheme() != "https" && !(local && url.scheme() == "http") {
        return Err(Error::new("The relay must use https:// (http:// is allowed only for localhost)."));
    }
    let has = |part: Option<&str>| part.is_some_and(|part| !part.is_empty());
    if !url.username().is_empty() || has(url.password()) || has(url.query()) || has(url.fragment()) {
        return Err(Error::new("The relay address must not include a login, query, or #."));
    }
    Ok(url.origin().ascii_serialization() + url.path().trim_end_matches('/'))
}

/// The share link of older versions of Goaal.
pub fn make_link(share: &ShareLink) -> String {
    format!("{}/v2/s/{}#k={}", share.relay, share.share_id, share.key)
}

pub fn parse_link(link: &str) -> Result<ShareLink> {
    let url = Url::parse(&trimmed(link)).map_err(|_| Error::new("That is not a Goaal share link."))?;
    let place = url.path().rsplit_once('/').and_then(|(before, id)| Some((before.strip_suffix("/v2/s")?, id)));
    let fragment = url.fragment().unwrap_or_default();
    let key = form_urlencoded::parse(fragment.strip_prefix('?').unwrap_or(fragment).as_bytes()).find(|(name, _)| name == "k").map(|(_, key)| key);
    match (place, key) {
        (Some((path, share_id)), Some(key)) if is_id(share_id) && is_key(&key) => {
            Ok(ShareLink { relay: relay_url(&(url.origin().ascii_serialization() + path))?, share_id: share_id.to_owned(), key: key.into_owned() })
        }
        _ => Err(Error::new("That is not a complete Goaal share link. Copy the whole link, including the part after #.")),
    }
}

fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = u32::MAX;
    for byte in bytes {
        crc ^= u32::from(*byte);
        for _ in 0..8 {
            crc = if crc & 1 == 1 { 0xedb8_8320 ^ (crc >> 1) } else { crc >> 1 };
        }
    }
    !crc
}

fn check_is_right(bytes: &[u8]) -> bool {
    bytes.len() > CHECK_BYTES && bytes.split_last_chunk().is_some_and(|(body, check)| crc32(body) == u32::from_be_bytes(*check))
}

fn to_base32(bytes: &[u8]) -> String {
    let mut out = String::new();
    let (mut bits, mut value) = (0, 0_u32);
    let digit = |value: u32| char::from(ALPHABET[(value & 31) as usize]);
    for byte in bytes {
        value = value << 8 | u32::from(*byte);
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            out.push(digit(value >> bits));
        }
        value &= (1 << bits) - 1;
    }
    if bits > 0 {
        out.push(digit(value << (5 - bits)));
    }
    out
}

/// None when a character is not base32.
fn from_base32(text: &str) -> Option<Vec<u8>> {
    let mut bytes = Vec::new();
    let (mut bits, mut value) = (0, 0_u32);
    for character in text.bytes() {
        value = value << 5 | ALPHABET.iter().position(|digit| *digit == character)? as u32;
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            bytes.push((value >> bits) as u8);
        }
        value &= (1 << bits) - 1;
    }
    Some(bytes)
}

fn base32_length(bytes: usize) -> usize {
    (bytes * 8).div_ceil(5)
}

/// Makes a share code. The relay is left out when it is the default one, which keeps the code
/// shorter. With no default relay (""), it is always included.
pub fn make_code(share: &ShareLink, default_relay: &str) -> Result<String> {
    let key = from_base64url(&share.key).filter(|key| is_id(&share.share_id) && is_key(&share.key) && key.len() == KEY_BYTES);
    let key = key.ok_or_else(|| Error::new("Cannot make a share code from this share."))?;
    let relay = if !default_relay.is_empty() && share.relay == default_relay { "" } else { &share.relay };
    let relay_length = u8::try_from(relay.len()).map_err(|_| Error::new("The relay address is too long for a share code."))?;
    let mut bytes = vec![CODE_VERSION, share.share_id.len() as u8, relay_length];
    bytes.extend_from_slice(share.share_id.as_bytes());
    bytes.extend_from_slice(&key);
    bytes.extend_from_slice(relay.as_bytes());
    bytes.extend_from_slice(&crc32(&bytes).to_be_bytes());
    Ok(CODE_PREFIX.to_owned() + &to_base32(&bytes))
}

/// Reads a share code. The error is ready to show when it is not a code, is cut short, has a typo,
/// or comes from a newer Goaal.
pub fn parse_code(code: &str, default_relay: &str) -> Result<ShareLink> {
    let is_space = |character: char| character == '\u{feff}' || (character.is_whitespace() && character != '\u{85}');
    let compact = code.replace(is_space, "").to_uppercase();
    let text = compact.strip_prefix(CODE_PREFIX).ok_or_else(|| Error::new(NOT_CODE))?;
    let text = text.replace('-', "").replace('O', "0").replace(['I', 'L'], "1");
    let bytes = from_base32(&text).ok_or_else(|| Error::new(TYPO))?;
    let [version, id_length, relay_length, rest @ ..] = bytes.as_slice() else { return Err(Error::new(INCOMPLETE)) };
    if *version != CODE_VERSION {
        return Err(Error::new(if check_is_right(&bytes) { NEWER } else { TYPO }));
    }
    let (id_length, relay_length) = (usize::from(*id_length), usize::from(*relay_length));
    let length = base32_length(HEADER_BYTES + id_length + KEY_BYTES + relay_length + CHECK_BYTES);
    if text.len() < length {
        return Err(Error::new(INCOMPLETE));
    }
    // The unused bits at the end must be 0, so a typo in the last character is caught too.
    if text.len() > length || to_base32(&bytes) != text || !check_is_right(&bytes) {
        return Err(Error::new(TYPO));
    }
    let (share_id, rest) = rest.split_at(id_length);
    let (key, rest) = rest.split_at(KEY_BYTES);
    let share_id = decode_utf8(share_id);
    if !is_id(&share_id) {
        return Err(Error::new(INVALID));
    }
    let relay = match relay_length {
        0 if default_relay.is_empty() => return Err(Error::new(NO_RELAY)),
        0 => default_relay.to_owned(),
        length => decode_utf8_strictly(&rest[..length]).ok_or_else(|| Error::new(INVALID))?,
    };
    Ok(ShareLink { relay: relay_url(&relay)?, share_id, key: to_base64url(key) })
}

/// Joining accepts a share code, an invite link (`https://goaal.app/#join=GOAAL-…`), or a share link
/// from older versions of Goaal.
pub fn parse_invite(text: &str, default_relay: &str) -> Result<ShareLink> {
    let value = trimmed(text);
    if let Some((_, code)) = value.split_once("#join=") {
        return parse_code(code, default_relay);
    }
    let is_link = value.split_once("://").is_some_and(|(scheme, _)| {
        scheme.starts_with(|first: char| first.is_ascii_alphabetic()) && scheme.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"+.-".contains(&byte))
    });
    if is_link { parse_link(&value) } else { parse_code(&value, default_relay) }
}
