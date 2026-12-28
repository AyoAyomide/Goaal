//! shares.json: the goals that are shared, with their keys. It is readable only by this user, and
//! is never part of an export. Fields that this version does not know are kept.
use std::collections::HashSet;
use std::fs;
use std::io::ErrorKind;
use std::path::Path;

use goaal_base::{Json, Object, object, time};
use goaal_store::{Error, Result, write_atomic};

use crate::code::ShareLink;
use crate::crypto::text_of;

const KEPT_NOTICES: usize = 20;
const KEPT_MEMBERSHIPS: usize = 200;

/// One shared goal. `base` is the tree as last agreed with the relay. The other fields are
/// described at `ShareEntry` in packages/server/src/local/share-sync.ts. No `Debug`: it holds the key.
#[derive(Clone)]
pub(crate) struct Entry(pub Object);

impl Entry {
    pub fn text(&self, name: &str) -> String {
        self.0.get(name).map(text_of).unwrap_or_default()
    }

    pub fn get(&self, name: &str) -> &Json {
        static NULL: Json = Json::Null;
        self.0.get(name).unwrap_or(&NULL)
    }

    pub fn set(&mut self, name: &str, value: impl Into<Json>) {
        self.0.set(name, value);
    }

    pub fn remove(&mut self, name: &str) {
        self.0.remove(name);
    }

    pub fn is_host(&self) -> bool {
        *self.get("role") == "host"
    }

    pub fn is_member(&self) -> bool {
        *self.get("role") == "member"
    }

    pub fn share_id(&self) -> String {
        self.text("shareId")
    }

    pub fn member_id(&self) -> String {
        self.text("memberId")
    }

    pub fn tab_id(&self) -> String {
        self.text("tabId")
    }

    pub fn key(&self) -> String {
        self.text("key")
    }

    pub fn link(&self) -> ShareLink {
        ShareLink { relay: self.text("relay"), share_id: self.share_id(), key: self.key() }
    }
}

pub(crate) struct State {
    /// The relay for new shares. `None` leaves the field out: it was just reset.
    pub relay: Option<Json>,
    pub shares: Vec<Entry>,
    /// Why shared goals stopped syncing, shown once in the app.
    pub notices: Vec<Json>,
    /// Your member IDs in shares you are no longer in.
    pub past: Vec<Json>,
}

impl State {
    fn from_json(state: &Json) -> Self {
        let relay = &state["relay"];
        Self {
            relay: Some(if relay.is_truthy() { relay.clone() } else { Json::Null }),
            shares: state["shares"].items().iter().filter_map(Json::as_object).cloned().map(Entry).collect(),
            notices: state["notices"].items().to_vec(),
            past: state["past"].items().to_vec(),
        }
    }

    /// Also gives the text as it was read, to see later whether anything changed.
    pub fn read(file: &Path) -> Result<(Self, Option<String>)> {
        let failed = |error: &dyn std::fmt::Display| Error::new(format!("Could not read {}: {error}", file.display()));
        let text = match fs::read(file) {
            Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok((Self::from_json(&Json::Null), None)),
            Err(error) => return Err(failed(&error)),
        };
        // This error names a position, never the text, which holds keys.
        let state: Json = text.parse().map_err(|error: goaal_base::ParseError| failed(&error))?;
        Ok((Self::from_json(&state), Some(text)))
    }

    /// Unlike the TypeScript version, a file that would stay the same is not written again. The
    /// background app comes here every few seconds.
    pub fn write(&self, file: &Path, before: Option<&str>) -> Result<()> {
        let shares: Vec<Json> = self.shares.iter().map(|entry| Json::Object(entry.0.clone())).collect();
        let state = object! { "relay"?: self.relay.clone(), "shares": shares, "notices": self.notices.clone(), "past": self.past.clone() };
        let text = state.to_pretty() + "\n";
        if before != Some(text.as_str()) {
            write_atomic(file, text)?;
        }
        Ok(())
    }

    pub fn of_goal(&self, tab_id: &str) -> Option<usize> {
        self.shares.iter().position(|entry| *entry.get("tabId") == tab_id)
    }

    /// Takes a share off the list. A member may join again with a new ID, so the old ones are kept.
    pub fn drop_share(&mut self, place: usize) {
        let entry = self.shares.remove(place);
        if !entry.is_member() {
            return;
        }
        let share_id = entry.share_id();
        self.past.retain(|item| item["shareId"] != *share_id);
        for id in entry.get("pastIds").items().iter().chain([entry.get("memberId")]) {
            self.past.push(object! { "shareId": &share_id, "memberId": id });
        }
        self.past.drain(..self.past.len().saturating_sub(KEPT_MEMBERSHIPS));
    }

    pub fn end(&mut self, place: usize, title: &Json, reason: &str) {
        let tab_id = self.shares[place].get("tabId").clone();
        self.drop_share(place);
        self.notices.push(object! { "tabId": tab_id, "title": title, "reason": reason, "at": time::now_iso() });
        self.notices.drain(..self.notices.len().saturating_sub(KEPT_NOTICES));
    }
}

/// The goals that are shared now.
pub fn shared_goals(directory: &Path) -> Result<HashSet<String>> {
    let (state, _) = State::read(&directory.join("shares.json"))?;
    Ok(state.shares.iter().map(Entry::tab_id).collect())
}

/// Whether another member may have written or assigned tasks in a goal, now or earlier: `sharedIds`
/// stays set after sharing ends, and so do their tasks. Unreadable sharing settings count as shared.
pub fn may_hold_others_tasks(directory: &Path, goal_id: &str, tree: &Json) -> bool {
    tree["sharedIds"] == Json::Bool(true) || shared_goals(directory).map_or(true, |goals| goals.contains(goal_id))
}
