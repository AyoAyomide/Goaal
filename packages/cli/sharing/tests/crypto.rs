//! Goals encrypted by one version must open in the other. scripts/build-rules.ts writes the file.
use goaal_sharing::crypto::*;
use serde_json::Value;

fn typescript() -> Value {
    serde_json::from_str(include_str!("../../generated/crypto.json")).unwrap()
}

#[test]
fn opens_a_goal_from_the_typescript_version() {
    let made = typescript();
    let text = |name: &str| made[name].as_str().unwrap().to_owned();
    let payload: EncryptedPayload = serde_json::from_value(made["payload"].clone()).unwrap();
    assert_eq!(decrypt_goal(&text("key"), &text("shareId"), &payload).unwrap(), text("goal"));
    assert_eq!(derive_room_auth(&text("key"), &text("shareId")).unwrap(), text("auth"));
    assert_eq!(room_verifier(&text("auth")).unwrap(), text("verifier"));
}

#[test]
fn only_opens_with_the_right_key_and_share() {
    let key = generate_key();
    let payload = encrypt_goal(&key, "share_1", r#"{"title":"Secret"}"#).unwrap();
    assert_eq!(decrypt_goal(&key, "share_1", &payload).unwrap(), r#"{"title":"Secret"}"#);
    assert_eq!(decrypt_goal(&key, "share_2", &payload), Err(CouldNotDecrypt));
    assert_eq!(decrypt_goal(&generate_key(), "share_1", &payload), Err(CouldNotDecrypt));
    assert_eq!(decrypt_goal("short", "share_1", &payload), Err(CouldNotDecrypt));
    assert_ne!(encrypt_goal(&key, "share_1", "{}").unwrap().iv, encrypt_goal(&key, "share_1", "{}").unwrap().iv);
}
