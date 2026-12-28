//! Share codes, links, relay addresses and names, with the answers of the TypeScript version
//! (scripts/rules/sharing.ts). Also packages/server/tests/source/share-code.test.ts in Rust.
use goaal_base::{Json, object};
use goaal_rules::Rules;
use goaal_sharing::DEFAULT_RELAY_URL;
use goaal_sharing::code::*;
use goaal_sharing::crypto::*;
use goaal_store::Result;

fn typescript() -> Json {
    include_str!("../../generated/sharing.json").parse().unwrap()
}

fn text(value: &Json) -> &str {
    value.as_str().unwrap()
}

/// The one known difference: Node takes a name such as `xn--a`, which stands for no letters at all.
/// Nobody can register it. Here it is no address.
fn is_broken_name(text: &str) -> bool {
    ["://xn--a", "://xn--c", "://xn--bcher-ka."].iter().any(|name| text.contains(name))
}

fn check<T: Into<Json>>(answer: Result<T>, expected: &Json, about: &Json) {
    if about["text"].as_str().is_some_and(is_broken_name) {
        assert!(answer.is_err(), "{about}");
        return;
    }
    match answer {
        Ok(value) => assert_eq!(value.into(), expected["value"], "{about}"),
        Err(error) => assert_eq!(Json::from(error.message), expected["error"], "{about}"),
    }
}

fn shown(share: ShareLink) -> Json {
    object! { "relay": share.relay, "shareId": share.share_id, "key": share.key }
}

fn share() -> ShareLink {
    ShareLink { relay: "https://relay.example.com".into(), share_id: "AbCdEfGhIjKlMnOpQrStUvWx_-1234".into(), key: generate_key() }
}

fn error<T>(answer: Result<T>) -> String {
    answer.err().expect("it is refused").message
}

#[test]
fn reads_every_invite_as_the_typescript_version_does() {
    let made = typescript();
    assert!(made["invites"].items().len() > 6000);
    for invite in made["invites"].items() {
        check(parse_invite(text(&invite["text"]), text(&invite["default"])).map(shown), invite, invite);
    }
}

#[test]
fn reads_every_relay_address_as_the_typescript_version_does() {
    for relay in typescript()["relays"].items() {
        check(relay_url(text(&relay["text"])), relay, relay);
    }
}

#[test]
fn makes_the_same_codes() {
    for code in typescript()["codes"].items() {
        let share = ShareLink { relay: text(&code["relay"]).into(), share_id: text(&code["shareId"]).into(), key: text(&code["key"]).into() };
        check(make_code(&share, text(&code["default"])), code, code);
    }
}

#[test]
fn reads_names_from_the_typescript_version_and_its_own() {
    let made = typescript();
    let rules = Rules::new().unwrap();
    let (key, share_id) = (text(&made["key"]), text(&made["shareId"]));
    for member in made["members"].items() {
        let id = text(&member["memberId"]);
        assert_eq!(decrypt_member(&rules, key, share_id, id, &member["payload"]), member["shown"]);
        let ours = encrypt_name(&rules, key, share_id, id, &member["name"]).unwrap();
        assert_eq!(ours.data.len(), text(&member["payload"]["data"]).len(), "the size does not show the length of the name");
        assert_eq!(decrypt_member(&rules, key, share_id, id, &ours.clone().into_json()), member["shown"]);
        // Not moved to someone else, and nothing broken.
        let nobody = object! { "name": Json::Null };
        assert_eq!(decrypt_member(&rules, key, share_id, "another_member_id", &ours.into_json()), nobody);
        for broken in [Json::Null, "x".into(), object! { "iv": 1 }, object! { "iv": "", "data": "" }] {
            assert_eq!(decrypt_member(&rules, key, share_id, id, &broken), nobody);
        }
    }
}

#[test]
fn the_default_relay_is_left_out_of_the_code() {
    assert_eq!(DEFAULT_RELAY_URL, "https://relay.goaal.app", "share codes depend on this address: never change it");
    let share = share();
    let (full, short) = (make_code(&share, "").unwrap(), make_code(&share, &share.relay).unwrap());
    assert!(short.len() < full.len());
    assert!(parse_code(&short, &share.relay).unwrap() == share);
    assert!(parse_code(&full, "https://other.example.com").unwrap() == share, "a code with its own relay ignores the default");
    assert!(error(parse_code(&short, "")).contains("default relay, but none is set"));
}

#[test]
fn case_spaces_and_lookalikes_do_not_matter() {
    let share = share();
    let code = make_code(&share, "").unwrap();
    assert!(parse_invite(&format!(" https://goaal.app/#join={code}\n"), "").unwrap() == share);
    let body = &code["GOAAL-".len()..];
    let grouped: Vec<&str> = body.as_bytes().chunks(5).map(|part| std::str::from_utf8(part).unwrap()).collect();
    for text in [
        format!("  goaal-{}\n", grouped.join("-").to_lowercase()),
        format!("GOAAL-{}\n  {}", &body[..40], &body[40..]),
        format!("GOAAL-{}", body.replace('0', "O").replace('1', "l")),
    ] {
        assert!(parse_code(&text, "").unwrap() == share, "{text}");
    }
}

#[test]
fn typos_and_cut_codes_are_caught() {
    let code = make_code(&share(), "").unwrap();
    for at in 6..code.len() {
        assert!(error(parse_code(&code[..at], "")).contains("incomplete"), "cut at {at}");
        for digit in "0123456789ABCDEFGHJKMNPQRSTVWXYZU".chars().filter(|digit| !code[at..].starts_with(*digit)) {
            let changed = format!("{}{digit}{}", &code[..at], &code[at + 1..]);
            let message = error(parse_code(&changed, ""));
            // A longer length in the first bytes looks like a cut code.
            assert!(message.contains("typo") || (at < 12 && message.contains("incomplete")), "{digit} at {at}: {message}");
        }
    }
    assert!(error(parse_code(&format!("{code}Q"), "")).contains("typo"));
    assert!(error(parse_code(&code.replace("GOAAL-", ""), "")).contains("not a Goaal share code"));
}

#[test]
fn a_code_from_a_newer_version_asks_to_update() {
    // Version 2 and a few bytes, with a right check.
    assert!(error(parse_code("GOAAL-080000820DBFEPD7", "")).contains("newer version of Goaal"));
    // Without one, the same change is a typo.
    assert!(error(parse_code("GOAAL-080000820DBFEPD6", "")).contains("typo"));
}

#[test]
fn the_room_proof_is_the_one_that_relays_know() {
    // The same fixed values as in the tests of the Cloudflare relay.
    let proof = derive_room_auth(&"A".repeat(43), "AbCdEfGhIjKlMnOpQrStUvWx").unwrap();
    assert_eq!(proof, "3nZCjw418XVRdzFZiVVUHJj-yM8coqxON8PDD_q7TsQ");
    assert_eq!(room_verifier(&proof).unwrap().len(), 43);
    assert_ne!(derive_room_auth(&"A".repeat(43), "AbCdEfGhIjKlMnOpQrStUvWy").unwrap(), proof, "bound to the share");
    assert_ne!(derive_room_auth(&generate_key(), "AbCdEfGhIjKlMnOpQrStUvWx").unwrap(), proof, "bound to the key");
}
