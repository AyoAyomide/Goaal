//! End-to-end encryption for shared goals, the same as packages/server/src/local/share-crypto.ts.
//! The key travels only inside the share code (or, for older shares, the share link after `#`), so
//! the relay stores ciphertext that it cannot read. Share codes and links are in code.rs.
use aes_gcm::aead::{Aead, Generate, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Key, Nonce};
use base64::Engine as _;
use base64::alphabet;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig};
use goaal_base::{Json, object, random_bytes};
use goaal_rules::Rules;
use goaal_store::Error;
use hkdf::Hkdf;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const ROOM_AUTH_INFO: &[u8] = b"goaal-room-auth-v1";
/// Names are padded to this size, so the ciphertext does not show how long the name is.
const NAME_BYTES: usize = 256;
/// Node ignores the unused bits at the end, and a key from an old link may have some.
const FORGIVING: GeneralPurpose = GeneralPurpose::new(
    &alphabet::URL_SAFE,
    GeneralPurposeConfig::new().with_decode_padding_mode(DecodePaddingMode::Indifferent).with_decode_allow_trailing_bits(true),
);

/// The encrypted goal as the relay stores it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EncryptedPayload {
    pub iv: String,
    pub data: String,
}

impl EncryptedPayload {
    /// None when a relay sent something else.
    pub fn from_json(value: &Json) -> Option<Self> {
        Some(Self { iv: value["iv"].as_str()?.to_owned(), data: value["data"].as_str()?.to_owned() })
    }

    pub fn into_json(self) -> Json {
        object! { "iv": self.iv, "data": self.data }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CouldNotDecrypt;

impl std::fmt::Display for CouldNotDecrypt {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        out.write_str("Could not decrypt the shared goal. Check that the whole code was copied.")
    }
}

impl std::error::Error for CouldNotDecrypt {}

impl From<CouldNotDecrypt> for Error {
    fn from(error: CouldNotDecrypt) -> Self {
        Self::new(error.to_string())
    }
}

pub(crate) fn from_base64url(text: &str) -> Option<Vec<u8>> {
    FORGIVING.decode(text).ok()
}

pub(crate) fn to_base64url(bytes: impl AsRef<[u8]>) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

/// `new TextDecoder().decode(bytes)`: a byte order mark goes, and broken characters become U+FFFD.
pub(crate) fn decode_utf8(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    text.strip_prefix('\u{feff}').unwrap_or(&text).to_owned()
}

/// The same with `fatal`: None for broken characters.
pub(crate) fn decode_utf8_strictly(bytes: &[u8]) -> Option<String> {
    std::str::from_utf8(bytes).ok().map(|text| text.strip_prefix('\u{feff}').unwrap_or(text).to_owned())
}

fn key_bytes(key: &str) -> Result<[u8; 32], CouldNotDecrypt> {
    from_base64url(key).and_then(|bytes| bytes.try_into().ok()).ok_or(CouldNotDecrypt)
}

pub fn generate_key() -> String {
    to_base64url(Key::<Aes256Gcm>::generate())
}

pub fn generate_member_id() -> String {
    to_base64url(random_bytes::<18>())
}

fn encrypt(key: &str, bound: &[u8], plain: &[u8]) -> Result<EncryptedPayload, CouldNotDecrypt> {
    let cipher = Aes256Gcm::new(&key_bytes(key)?.into());
    // New for every message. Using one twice would give the key away.
    let iv = Nonce::generate();
    let data = cipher.encrypt(&iv, Payload { msg: plain, aad: bound }).map_err(|_| CouldNotDecrypt)?;
    Ok(EncryptedPayload { iv: to_base64url(iv), data: to_base64url(data) })
}

fn decrypt(key: &str, bound: &[u8], payload: &EncryptedPayload) -> Result<Vec<u8>, CouldNotDecrypt> {
    let cipher = Aes256Gcm::new(&key_bytes(key)?.into());
    let iv: [u8; 12] = from_base64url(&payload.iv).and_then(|iv| iv.try_into().ok()).ok_or(CouldNotDecrypt)?;
    let data = from_base64url(&payload.data).ok_or(CouldNotDecrypt)?;
    cipher.decrypt(&iv.into(), Payload { msg: &data, aad: bound }).map_err(|_| CouldNotDecrypt)
}

/// `goal` is JSON text. The share ID is bound in, so a payload cannot be moved to another share.
pub fn encrypt_goal(key: &str, share_id: &str, goal: &str) -> Result<EncryptedPayload, CouldNotDecrypt> {
    encrypt(key, share_id.as_bytes(), goal.as_bytes())
}

pub fn decrypt_goal(key: &str, share_id: &str, payload: &EncryptedPayload) -> Result<String, CouldNotDecrypt> {
    decrypt(key, share_id.as_bytes(), payload).map(|goal| decode_utf8(&goal))
}

/// The share ID and member ID are bound in, so the relay cannot move a name to another member.
fn name_data(share_id: &str, member_id: &str) -> String {
    format!("goaal-member-name-v1:{share_id}:{member_id}")
}

/// A member's display name, so the host sees who joined. `name` is text, or a profile.
pub fn encrypt_name(rules: &Rules, key: &str, share_id: &str, member_id: &str, name: &Json) -> Result<EncryptedPayload, Error> {
    // Old hosts stop at the first zero byte. The profile is in the padding after it, so the name,
    // the encrypted size and the relay stay compatible.
    let text = if name.as_text().is_some() {
        text_of(&rules.ask("cleanName", &[name])?)
    } else {
        let profile = rules.ask("memberProfile", &[name])?;
        let kind = if profile["kind"] == "agent" { format!("@{}", text_of(&profile["providerHandle"])) } else { "person".to_owned() };
        format!("{}\0{kind}", text_of(&profile["name"]))
    };
    let mut padded = [0; NAME_BYTES];
    padded.get_mut(..text.len()).ok_or_else(|| Error::new("This name is too long."))?.copy_from_slice(text.as_bytes());
    Ok(encrypt(key, name_data(share_id, member_id).as_bytes(), &padded)?)
}

/// A profile, or `{"name"}` for older clients, where only the name is known. The name is null when
/// there is none, or when it can't be read.
pub fn decrypt_member(rules: &Rules, key: &str, share_id: &str, member_id: &str, payload: &Json) -> Json {
    let read = || -> Option<Json> {
        let plain = decrypt(key, name_data(share_id, member_id).as_bytes(), &EncryptedPayload::from_json(payload)?).ok()?;
        let plain = decode_utf8_strictly(&plain)?;
        let mut parts = plain.split('\0');
        let name = rules.ask("cleanName", &[&parts.next()?.into()]).ok()?;
        let name = if name.is_truthy() { name } else { Json::Null };
        match parts.next() {
            Some("person") => rules.ask("memberProfile", &[&object! { "kind": "person", "name": name }]).ok(),
            Some(handle) if handle.starts_with('@') => rules.ask("memberProfile", &[&object! { "kind": "agent", "name": name, "providerHandle": handle }]).ok(),
            // Do not guess what kind of member it is.
            _ => Some(object! { "name": name }),
        }
    };
    read().unwrap_or_else(|| object! { "name": Json::Null })
}

pub(crate) fn text_of(value: &Json) -> String {
    value.as_text().map(|text| text.to_lossy().into_owned()).unwrap_or_default()
}

/// Proves to the relay that we have the key, without showing it.
pub fn derive_room_auth(key: &str, share_id: &str) -> Result<String, CouldNotDecrypt> {
    let mut proof = [0; 32];
    Hkdf::<Sha256>::new(Some(share_id.as_bytes()), &key_bytes(key)?).expand(ROOM_AUTH_INFO, &mut proof).map_err(|_| CouldNotDecrypt)?;
    Ok(to_base64url(proof))
}

/// What the relay keeps, to check the proof with.
pub fn room_verifier(auth: &str) -> Result<String, CouldNotDecrypt> {
    Ok(to_base64url(Sha256::digest(from_base64url(auth).ok_or(CouldNotDecrypt)?)))
}
