//! End-to-end encryption for shared goals, the same as packages/core/src/local/share-crypto.ts.
//! The relay stores only what `encrypt_goal` returns, and never sees the key.
use aes_gcm::aead::{Aead, Generate, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Key, Nonce};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use hkdf::Hkdf;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const ROOM_AUTH_INFO: &[u8] = b"goaal-room-auth-v1";

/// The encrypted goal as the relay stores it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EncryptedPayload {
    pub iv: String,
    pub data: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CouldNotDecrypt;

impl std::fmt::Display for CouldNotDecrypt {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        out.write_str("Could not decrypt the shared goal. Check that the whole code was copied.")
    }
}

impl std::error::Error for CouldNotDecrypt {}

fn key_bytes(key: &str) -> Result<[u8; 32], CouldNotDecrypt> {
    URL_SAFE_NO_PAD.decode(key).ok().and_then(|bytes| bytes.try_into().ok()).ok_or(CouldNotDecrypt)
}

pub fn generate_key() -> String {
    URL_SAFE_NO_PAD.encode(Key::<Aes256Gcm>::generate())
}

/// `goal` is JSON text. The share ID is bound in, so a payload cannot be moved to another share.
pub fn encrypt_goal(key: &str, share_id: &str, goal: &str) -> Result<EncryptedPayload, CouldNotDecrypt> {
    let cipher = Aes256Gcm::new(&key_bytes(key)?.into());
    // New for every message. Using one twice would give the key away.
    let iv = Nonce::generate();
    let data = cipher.encrypt(&iv, Payload { msg: goal.as_bytes(), aad: share_id.as_bytes() }).map_err(|_| CouldNotDecrypt)?;
    Ok(EncryptedPayload { iv: URL_SAFE_NO_PAD.encode(iv), data: URL_SAFE_NO_PAD.encode(data) })
}

pub fn decrypt_goal(key: &str, share_id: &str, payload: &EncryptedPayload) -> Result<String, CouldNotDecrypt> {
    let cipher = Aes256Gcm::new(&key_bytes(key)?.into());
    let iv: [u8; 12] = URL_SAFE_NO_PAD.decode(&payload.iv).ok().and_then(|iv| iv.try_into().ok()).ok_or(CouldNotDecrypt)?;
    let data = URL_SAFE_NO_PAD.decode(&payload.data).map_err(|_| CouldNotDecrypt)?;
    let goal = cipher.decrypt(&iv.into(), Payload { msg: &data, aad: share_id.as_bytes() }).map_err(|_| CouldNotDecrypt)?;
    String::from_utf8(goal).map_err(|_| CouldNotDecrypt)
}

/// Proves to the relay that we have the key, without showing it.
pub fn derive_room_auth(key: &str, share_id: &str) -> Result<String, CouldNotDecrypt> {
    let mut proof = [0; 32];
    Hkdf::<Sha256>::new(Some(share_id.as_bytes()), &key_bytes(key)?).expand(ROOM_AUTH_INFO, &mut proof).map_err(|_| CouldNotDecrypt)?;
    Ok(URL_SAFE_NO_PAD.encode(proof))
}

/// What the relay keeps, to check the proof with.
pub fn room_verifier(auth: &str) -> Result<String, CouldNotDecrypt> {
    let proof = URL_SAFE_NO_PAD.decode(auth).map_err(|_| CouldNotDecrypt)?;
    Ok(URL_SAFE_NO_PAD.encode(Sha256::digest(proof)))
}
