//! Pairing lets the hosted Goaal site use this computer's Goaal. `goaal pair` (or
//! `goaal start --hosted`) makes a one-time code that expires in 10 minutes; the hosted
//! page trades it for a long-lived token, kept in that browser, and sends the token with
//! every request. Only SHA-256 hashes are stored, in pairing.json in the data folder.
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::Duration;

use base64::Engine as _;
use base64::prelude::BASE64_URL_SAFE_NO_PAD;
use goaal_base::{Json, hex, object, random_bytes, time};
use goaal_store::{Lock, LockOptions, Result, make_folder, write_atomic};
use sha2::{Digest as _, Sha256};

const CODE_LASTS_MS: i64 = 10 * 60 * 1000;
const MAX_CODES: usize = 20;
const MAX_TOKENS: usize = 50;
/// No look-alike characters (0/O, 1/I/L), so a code can also be typed by hand.
const CODE_LETTERS: &[u8] = b"ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const LOCK: LockOptions = LockOptions {
    update: Duration::from_secs(5),
    stale: Duration::from_secs(10),
    retries: 40,
    first_wait: Duration::from_millis(25),
    longest_wait: Duration::from_millis(200),
};

#[derive(Clone)]
pub struct Pairing {
    directory: PathBuf,
    file: PathBuf,
}

/// A new one-time code, shown to the user once.
#[derive(Debug, Clone, PartialEq)]
pub struct Code {
    pub code: String,
    pub expires_at: String,
}

struct Saved {
    codes: Vec<Json>,
    tokens: Vec<Json>,
}

fn sha256(text: &str) -> String {
    hex(&Sha256::digest(text))
}

/// Takes as long for every wrong hash, so that the time tells nothing.
pub(crate) fn same_secret(a: &str, b: &str) -> bool {
    a.len() == b.len() && std::hint::black_box(a.bytes().zip(b.bytes()).fold(0, |all, (a, b)| all | (a ^ b))) == 0
}

fn has_hash(entry: &Json, hash: &str) -> bool {
    entry["hash"].as_str().is_some_and(|saved| same_secret(saved, hash))
}

/// Codes may be typed in small letters, and with spaces or dashes.
fn normal(code: &str) -> String {
    code.to_uppercase().chars().filter(char::is_ascii_alphanumeric).collect()
}

fn keep_last(list: &mut Vec<Json>, most: usize) {
    list.drain(..list.len().saturating_sub(most));
}

impl Pairing {
    pub fn new(data_directory: &Path) -> Self {
        Self { directory: data_directory.to_owned(), file: data_directory.join("pairing.json") }
    }

    fn read(&self) -> Result<Saved> {
        let saved: Json = match fs::read(&self.file) {
            Ok(bytes) => String::from_utf8_lossy(&bytes).parse().unwrap_or_default(),
            Err(error) if error.kind() == ErrorKind::NotFound => Json::Null,
            Err(error) => return Err(error.into()),
        };
        Ok(Saved { codes: saved["codes"].items().to_vec(), tokens: saved["tokens"].items().to_vec() })
    }

    fn update<T>(&self, now: i64, change: impl FnOnce(&mut Saved) -> T) -> Result<T> {
        make_folder(&self.directory)?;
        let lock = Lock::take(&self.file, LOCK)?;
        let mut saved = self.read()?;
        saved.codes.retain(|code| code["expires"].as_number().is_some_and(|expires| expires > now as f64));
        let result = change(&mut saved);
        lock.check()?;
        write_atomic(&self.file, object! { "codes": saved.codes, "tokens": saved.tokens }.to_pretty() + "\n")?;
        Ok(result)
    }

    pub fn create_code(&self) -> Result<Code> {
        self.create_code_at(time::now())
    }

    fn create_code_at(&self, now: i64) -> Result<Code> {
        let code: String = random_bytes::<8>().iter().map(|byte| char::from(CODE_LETTERS[usize::from(*byte) % CODE_LETTERS.len()])).collect();
        let expires = now + CODE_LASTS_MS;
        self.update(now, |saved| {
            saved.codes.push(object! { "hash": sha256(&code), "expires": expires });
            keep_last(&mut saved.codes, MAX_CODES);
        })?;
        Ok(Code { code, expires_at: time::iso(expires) })
    }

    /// Trades a valid code (used once) for a new token. `None` when the code is wrong or old.
    pub fn redeem(&self, code: &str, origin: &str) -> Result<Option<String>> {
        self.redeem_at(code, origin, time::now())
    }

    fn redeem_at(&self, code: &str, origin: &str, now: i64) -> Result<Option<String>> {
        let hash = sha256(&normal(code));
        self.update(now, |saved| {
            let place = saved.codes.iter().position(|entry| has_hash(entry, &hash))?;
            saved.codes.remove(place);
            let token = BASE64_URL_SAFE_NO_PAD.encode(random_bytes::<32>());
            saved.tokens.push(object! { "hash": sha256(&token), "created": time::iso(now), "origin": origin });
            keep_last(&mut saved.tokens, MAX_TOKENS);
            Some(token)
        })
    }

    pub fn verify(&self, token: Option<&str>) -> Result<bool> {
        let Some(token) = token.filter(|token| !token.is_empty()) else { return Ok(false) };
        let hash = sha256(token);
        Ok(self.read()?.tokens.iter().any(|entry| has_hash(entry, &hash)))
    }

    /// Unpairs every browser; they must pair again. Returns how many there were.
    pub fn revoke_all(&self) -> Result<usize> {
        self.update(time::now(), |saved| {
            saved.codes.clear();
            std::mem::take(&mut saved.tokens).len()
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SITE: &str = "https://goals.example";

    #[test]
    fn codes_expire() {
        let folder = tempfile::tempdir().unwrap();
        let pairing = Pairing::new(folder.path());
        let now = time::now();
        let code = pairing.create_code_at(now).unwrap().code;
        assert_eq!(pairing.redeem_at(&code, SITE, now + CODE_LASTS_MS + 1).unwrap(), None);
        let code = pairing.create_code_at(now).unwrap().code;
        assert!(pairing.redeem_at(&code, SITE, now + CODE_LASTS_MS - 1).unwrap().is_some());
    }

    #[test]
    fn a_code_works_once_and_its_token_until_unpaired() {
        let folder = tempfile::tempdir().unwrap();
        let pairing = Pairing::new(folder.path());
        let code = pairing.create_code().unwrap().code;
        assert_eq!(pairing.redeem("WRONG234", SITE).unwrap(), None);
        let typed = format!(" {}-{} ", code[..4].to_lowercase(), &code[4..]);
        let token = pairing.redeem(&typed, SITE).unwrap().unwrap();
        assert_eq!(pairing.redeem(&code, SITE).unwrap(), None);
        assert!(pairing.verify(Some(&token)).unwrap());
        assert!(!pairing.verify(Some("made-up")).unwrap() && !pairing.verify(Some("")).unwrap() && !pairing.verify(None).unwrap());
        let saved = fs::read_to_string(folder.path().join("pairing.json")).unwrap();
        assert!(!saved.contains(&token) && !saved.contains(&code), "only hashes are saved");
        assert_eq!(pairing.revoke_all().unwrap(), 1);
        assert!(!pairing.verify(Some(&token)).unwrap());
    }

    #[test]
    fn keeps_the_newest_codes_and_tokens() {
        let folder = tempfile::tempdir().unwrap();
        let pairing = Pairing::new(folder.path());
        let first = pairing.create_code().unwrap().code;
        for _ in 0..MAX_CODES {
            pairing.create_code().unwrap();
        }
        assert_eq!(pairing.redeem(&first, SITE).unwrap(), None);
        for _ in 0..=MAX_TOKENS {
            let code = pairing.create_code().unwrap().code;
            pairing.redeem(&code, SITE).unwrap().unwrap();
        }
        assert_eq!(pairing.revoke_all().unwrap(), MAX_TOKENS);
    }
}
