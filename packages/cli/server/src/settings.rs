//! Per-computer Goaal settings, in settings.json in the data folder:
//!   open        which web app `goaal start` opens: the hosted site or this computer's copy
//!   hostedUrl   the hosted site's address (the default can be changed for self-hosting)
//!   name        default name for joined goals without a custom profile (encrypted on
//!               the relay). Not set by default: then the host sees only a member ID.
use std::path::{Path, PathBuf};
use std::{env, fs};

use goaal_base::{Json, Object, object};
use goaal_rules::Rules;
use goaal_store::{Error, Result, make_folder, write_atomic};
use url::Url;

/// The hosted web app. It holds no data: it talks to the goaal app on each user's computer.
/// To serve it from your own domain, change this (and the site's deploy workflow), or set
/// GOAAL_HOSTED_URL / `goaal config set hosted-url`.
pub const DEFAULT_HOSTED_URL: &str = "https://goaal.app/";
/// Bump when the local API changes in a way the hosted app must know about. The hosted
/// app asks users to update goaal when their computer's version is older than it needs.
/// 2: share codes ({ action: 'join', code }), member lists and removal in /api/shares.
/// 3 (Goaal 1.5): gl_ task IDs. An older Goaal would number every task again when the hosted app saves.
pub const API_VERSION: i64 = 3;

pub fn valid_hosted_url(value: &str) -> Result<String> {
    let mut url = Url::parse(value).map_err(|_| Error::new(format!("Not a valid address: {value}")))?;
    let host = url.host_str().unwrap_or_default();
    let is_loopback = ["localhost", "127.0.0.1", "[::1]"].contains(&host) || host.ends_with(".localhost");
    if url.scheme() != "https" && !(url.scheme() == "http" && is_loopback) {
        return Err(Error::new("The hosted address must use https:// (http:// only for localhost)."));
    }
    if !url.path().ends_with('/') {
        let path = format!("{}/", url.path());
        url.set_path(&path);
    }
    url.set_fragment(None);
    url.set_query(None);
    Ok(url.into())
}

#[derive(Clone)]
pub struct Settings {
    directory: PathBuf,
    file: PathBuf,
}

impl Settings {
    pub fn new(data_directory: &Path) -> Self {
        Self { directory: data_directory.to_owned(), file: data_directory.join("settings.json") }
    }

    /// What is saved. A missing or damaged file has no settings.
    fn stored(&self) -> Object {
        match fs::read(&self.file).ok().and_then(|bytes| String::from_utf8_lossy(&bytes).parse().ok()) {
            Some(Json::Object(settings)) => settings,
            _ => Object::new(),
        }
    }

    fn hosted_url(&self, stored: &Object) -> Result<String> {
        match env::var("GOAAL_HOSTED_URL") {
            Ok(url) if !url.is_empty() => valid_hosted_url(&url),
            _ => match stored.get("hostedUrl").filter(|url| url.is_truthy()) {
                Some(url) => valid_hosted_url(&url.as_text().map_or_else(|| url.to_string(), ToString::to_string)),
                None => Ok(DEFAULT_HOSTED_URL.to_owned()),
            },
        }
    }

    /// `{"open", "hostedUrl", "name"?}`.
    pub fn read(&self, rules: &Rules) -> Result<Json> {
        let stored = self.stored();
        let open = if stored.get("open").is_some_and(|open| *open == "hosted") { "hosted" } else { "local" };
        let name = clean_name(stored.get("name"), rules)?;
        Ok(object! { "open": open, "hostedUrl": self.hosted_url(&stored)?, "name"?: (!name.is_empty()).then_some(name) })
    }

    /// Changes `open`, `hostedUrl` or `name`, and keeps the rest. Returns all settings.
    pub fn write(&self, mut change: Object, rules: &Rules) -> Result<Json> {
        if change.get("open").is_some_and(|open| *open != "local" && *open != "hosted") {
            return Err(Error::new("open must be local or hosted."));
        }
        if let Some(url) = change.get_mut("hostedUrl") {
            *url = valid_hosted_url(url.as_str().unwrap_or_default())?.into();
        }
        let name = change.get("name").cloned();
        let mut next = self.stored();
        next.assign(change);
        if let Some(name) = name {
            if name.as_text().is_none() {
                return Err(Error::new("name must be text."));
            }
            // An empty name removes it.
            match clean_name(Some(&name), rules)? {
                name if name.is_empty() => drop(next.remove("name")),
                name => next.set("name", name),
            }
        }
        make_folder(&self.directory)?;
        write_atomic(&self.file, Json::Object(next).to_pretty() + "\n")?;
        self.read(rules)
    }

    /// Your name for shared goals, or `""` when none is set.
    pub fn name(&self, rules: &Rules) -> Result<String> {
        clean_name(self.stored().get("name"), rules)
    }

    /// The only other site that may call this computer's API.
    pub fn hosted_origin(&self) -> Result<String> {
        let url = self.hosted_url(&self.stored())?;
        Ok(Url::parse(&url).map_err(|error| Error::new(error.to_string()))?.origin().ascii_serialization())
    }
}

fn clean_name(name: Option<&Json>, rules: &Rules) -> Result<String> {
    // Nearly always there is none, and then there is no need to start the rules.
    let Some(name) = name.filter(|name| name.is_truthy()) else { return Ok(String::new()) };
    Ok(rules.ask("cleanName", &[name])?.as_text().map(ToString::to_string).unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hosted_addresses_must_be_https_except_on_localhost() {
        assert_eq!(valid_hosted_url("https://goals.example/app").unwrap(), "https://goals.example/app/");
        assert_eq!(valid_hosted_url("http://site.localhost:4396/Goaal/?a#x").unwrap(), "http://site.localhost:4396/Goaal/");
        assert_eq!(valid_hosted_url("http://[::1]:1/").unwrap(), "http://[::1]:1/");
        assert!(valid_hosted_url("http://goals.example/").unwrap_err().message.contains("https"));
        assert_eq!(valid_hosted_url("not a url").unwrap_err().message, "Not a valid address: not a url");
        assert_eq!(valid_hosted_url(DEFAULT_HOSTED_URL).unwrap(), DEFAULT_HOSTED_URL);
    }

    #[test]
    fn keeps_settings_it_does_not_know() {
        let folder = tempfile::tempdir().unwrap();
        let (settings, rules) = (Settings::new(folder.path()), Rules::new().unwrap());
        let file = folder.path().join("settings.json");
        fs::write(&file, "{\"later\":1,\"open\":\"hosted\"}").unwrap();
        let name = |name: &str| [("name", name)].into_iter().collect::<Object>();
        assert_eq!(settings.write(name("  Sam\n Lee "), &rules).unwrap().to_string(), r#"{"open":"hosted","hostedUrl":"https://goaal.app/","name":"Sam Lee"}"#);
        assert_eq!(fs::read_to_string(&file).unwrap(), "{\n  \"later\": 1,\n  \"open\": \"hosted\",\n  \"name\": \"Sam Lee\"\n}\n");
        settings.write(name(""), &rules).unwrap();
        assert_eq!(settings.name(&rules).unwrap(), "");
        assert_eq!(settings.hosted_origin().unwrap(), "https://goaal.app");
        fs::write(&file, "{broken").unwrap();
        assert_eq!(settings.read(&rules).unwrap()["open"], *"local");
    }
}
