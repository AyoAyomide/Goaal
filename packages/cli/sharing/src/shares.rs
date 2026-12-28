//! Shares single goals with people on other computers through a relay. Each computer keeps its own
//! copy; changes are encrypted, sent to the relay, and merged by task ID with the same rules that
//! the web app uses. The Rust form of packages/server/src/local/share-sync.ts.
//!
//! Storage blocks, and a `Repository` stays on its thread. Use [`crate::Sharing`] from elsewhere.
use std::cell::{OnceCell, RefCell};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::time::Duration;
use std::{env, fs};

use futures_util::future::join_all;
use goaal_base::{Json, Object, Text, list, object, random_uuid, time};
use goaal_rules::Rules;
use goaal_store::{Error, Lock, LockOptions, Repository, Result, each_node, make_folder, tab, tabs, valid_workspace};

use crate::chats::{Chats, MAX_CHAT_BYTES, MergeOptions};
use crate::code::{make_code, parse_invite, relay_url};
use crate::crypto::{
    EncryptedPayload, decrypt_goal, decrypt_member, derive_room_auth, encrypt_goal, encrypt_name, generate_key, generate_member_id, room_verifier,
};
use crate::net::{Answer, MAX_RELAY_BYTES, Net};
use crate::state::{Entry, State};
use crate::tree::{localize, outgoing, strip, with_images};

/// The hosted relay new shares use when no other relay is set: the Cloudflare relay in
/// packages/relay. Share codes for shares on this relay leave the relay out, so never change this
/// address: that would break those codes (not the shares).
pub const DEFAULT_RELAY_URL: &str = "https://relay.goaal.app";

/// As in the TypeScript version: other times would let one version take a lock that the other holds.
const LOCK: LockOptions = LockOptions {
    update: Duration::from_secs(10),
    stale: Duration::from_secs(30),
    retries: 60,
    first_wait: Duration::from_millis(50),
    longest_wait: Duration::from_millis(500),
};
/// How long the status waits for the member counts. It must be well under the 15 seconds that the
/// web app waits for the status, or a slow relay hides every share.
const COUNT_TIME: Duration = Duration::from_secs(5);
const REMOVED_NOTICE: &str = "The host removed you from this goal. Your copy is kept.";
const STOPPED_NOTICE: &str = "The host stopped sharing this goal. Your copy is kept.";
const NOT_SHARED: &str = "This goal is not shared.";
/// The digest when nothing is said about chats.
const NO_CHATS: &str = "none";

pub struct ShareOptions {
    /// The relay new shares use when none is set, and that share codes leave out. "" for none.
    pub default_relay: String,
    /// Goes before the relay that the user set: GOAAL_RELAY_URL.
    pub relay: Option<String>,
}

impl Default for ShareOptions {
    fn default() -> Self {
        Self { default_relay: DEFAULT_RELAY_URL.to_owned(), relay: env::var("GOAAL_RELAY_URL").ok() }
    }
}

/// Which shared goals to sync.
#[derive(Debug, Clone, Default)]
pub struct SyncPlan {
    /// Share IDs to sync with the relay now.
    pub full: Vec<String>,
    /// Share IDs to sync only when the goal changed here since the last sync.
    pub if_changed: Vec<String>,
}

/// What the watcher needs to open a room socket for one share. No `Debug`: `auth` is a secret.
#[derive(Clone, PartialEq, Eq)]
pub(crate) struct ShareConnection {
    pub share_id: String,
    pub relay: String,
    pub member_id: String,
    pub auth: String,
}

/// A goal, and the goal as others get it.
struct Found {
    title: Json,
    sent: Json,
}

/// What this computer would send of the chats.
#[derive(Clone)]
struct LocalChats {
    wire: Option<Rc<Json>>,
    digest: String,
    rebuild: bool,
}

/// How a sync of one goal went.
enum Synced {
    /// Nothing to do.
    No,
    Yes,
    /// The share is over. Without a reason the goal was deleted here.
    Ended(Option<(Json, &'static str)>),
}

/// Stops a save that would change nothing.
enum Stop {
    NoChange,
    Failed(Error),
}

impl From<Error> for Stop {
    fn from(error: Error) -> Self {
        Self::Failed(error)
    }
}

impl From<goaal_rules::RuleError> for Stop {
    fn from(error: goaal_rules::RuleError) -> Self {
        Self::Failed(error.into())
    }
}

pub struct Shares {
    file: PathBuf,
    repository: Repository,
    chats: Box<dyn Chats>,
    options: ShareOptions,
    net: OnceCell<Net>,
    /// The room proof of each share, by share ID and key.
    proofs: RefCell<HashMap<(String, String), String>>,
    /// The chats of each share, with a stamp that changes when they or a setting do.
    chat_cache: RefCell<HashMap<String, (String, LocalChats)>>,
    /// The lock on shares.json is for other processes. Waiting for it here, while a task of this
    /// thread holds it, would stop that task too.
    turn: tokio::sync::Mutex<()>,
}

/// The most that is shown and saved of what a relay says went wrong.
const RELAY_SAID_CHARS: usize = 300;

fn relay_error(answer: &Answer) -> Error {
    Error::new(match answer.data["errors"].as_text() {
        _ if answer.status == 413 => "This goal is too large for the relay.".to_owned(),
        // It goes to a terminal and into shares.json, and anyone can run a relay.
        Some(errors) => {
            let errors: String = errors.to_lossy().chars().filter(|letter| !letter.is_control()).take(RELAY_SAID_CHARS).collect();
            format!("The relay said: {errors}.")
        }
        None => format!("The relay returned {}.", answer.status),
    })
}

fn expect_ok(answer: &Answer) -> Result<()> {
    if answer.status == 200 { Ok(()) } else { Err(relay_error(answer)) }
}

fn was_removed(answer: &Answer) -> bool {
    answer.status == 403 && answer.data["errors"].as_text().is_some_and(|errors| errors.to_lossy().contains("removed"))
}

fn version_of(answer: &Answer) -> Result<i64> {
    answer.data["version"].as_integer().ok_or_else(|| Error::new("The relay gave an answer that Goaal does not understand."))
}

fn same(a: &Json, b: &Json) -> bool {
    a.same(b)
}

impl Shares {
    pub fn new(directory: &Path, options: ShareOptions, chats: Box<dyn Chats>) -> Result<Self> {
        let repository = Repository::new(directory)?;
        Ok(Self {
            file: repository.directory().join("shares.json"),
            repository,
            chats,
            options,
            net: OnceCell::new(),
            proofs: RefCell::default(),
            chat_cache: RefCell::default(),
            turn: tokio::sync::Mutex::new(()),
        })
    }

    pub fn repository(&self) -> &Repository {
        &self.repository
    }

    fn rules(&self) -> Result<Rc<Rules>> {
        self.repository.rules()
    }

    pub(crate) fn net(&self) -> Result<&Net> {
        if self.net.get().is_none() {
            let _ = self.net.set(Net::new().map_err(|_| Error::new("Secure connections could not be set up on this computer."))?);
        }
        Ok(self.net.get().expect("it was just set"))
    }

    /// Your name for goals others share with you (`goaal config set name`), or "".
    fn my_name(&self) -> Result<Text> {
        let settings = fs::read(self.repository.directory().join("settings.json")).ok();
        let settings: Json = settings.and_then(|bytes| String::from_utf8_lossy(&bytes).parse().ok()).unwrap_or_default();
        if !settings["name"].is_truthy() {
            return Ok(Text::new());
        }
        Ok(self.rules()?.ask("cleanName", &[&settings["name"]])?.as_text().cloned().unwrap_or_default())
    }

    fn read_state(&self) -> Result<State> {
        Ok(State::read(&self.file)?.0)
    }

    /// One process at a time changes shares.json, including the background sync.
    async fn with_state<T>(&self, action: impl AsyncFnOnce(&mut State) -> Result<T>) -> Result<T> {
        let held = || Error::new("Lock file is already being held");
        let _turn = tokio::time::timeout(LOCK.stale, self.turn.lock()).await.map_err(|_| held())?;
        make_folder(self.repository.directory())?;
        let file = self.file.clone();
        let lock = tokio::task::spawn_blocking(move || Lock::take(&file, LOCK)).await.map_err(|_| held())??;
        let (mut state, before) = State::read(&self.file)?;
        let result = action(&mut state).await?;
        lock.check()?;
        state.write(&self.file, before.as_deref())?;
        Ok(result)
    }

    fn proof_for(&self, share_id: &str, key: &str) -> Result<String> {
        let place = (share_id.to_owned(), key.to_owned());
        if let Some(proof) = self.proofs.borrow().get(&place) {
            return Ok(proof.clone());
        }
        let proof = derive_room_auth(key, share_id)?;
        self.proofs.borrow_mut().insert(place, proof.clone());
        Ok(proof)
    }

    async fn relay(&self, entry: &Entry, action: &str, body: Json) -> Result<Answer> {
        let auth = self.proof_for(&entry.share_id(), &entry.key())?;
        // Only these actions are the host's.
        let host_token = matches!(action, "stop" | "members" | "remove").then(|| entry.text("hostToken"));
        self.net()?.call(&entry.text("relay"), action, &auth, host_token.as_deref(), &body).await
    }

    /// The `name` field of a member's read: sent when the name changed since the last read, null
    /// when it was removed. Relays that do not know names ignore it.
    fn name_field(&self, entry: &Entry, name: &Text) -> Result<Option<Json>> {
        if !entry.is_member() || *name == entry.get("sentName").as_text().cloned().unwrap_or_default() {
            return Ok(None);
        }
        if name.is_empty() {
            return Ok(Some(Json::Null));
        }
        let shown = if entry.get("profile").is_truthy() { entry.get("profile").clone() } else { name.into() };
        self.encrypted_name(entry, &shown).map(Some)
    }

    fn encrypted_name(&self, entry: &Entry, name: &Json) -> Result<Json> {
        Ok(encrypt_name(&*self.rules()?, &entry.key(), &entry.share_id(), &entry.member_id(), name)?.into_json())
    }

    /// Images travel inside the encrypted goal. Goaal from before shared chats ignores `chats` and
    /// the version, and sends the goal without them; the next sync of a newer Goaal adds them again.
    fn to_payload(&self, entry: &mut Entry, tree: &Json, chats: Option<&Json>) -> Result<Json> {
        let inlined = with_images(&self.repository, tree)?;
        let sent = chats.map(|chats| self.fitted(entry, &inlined, chats));
        let goal = object! { "format": "goaal-shared-goal", "version": 2, "tree": inlined, "chats"?: sent };
        Ok(encrypt_goal(&entry.key(), &entry.share_id(), &goal.to_string())?.into_json())
    }

    /// The chats that fit next to the goal, newest messages first.
    fn fitted(&self, entry: &mut Entry, inlined: &Json, chats: &Json) -> Json {
        if chats["list"].items().is_empty() {
            entry.remove("chatsTrimmed");
            return chats.clone();
        }
        // The payload is base64, which is a third larger.
        let room = (MAX_RELAY_BYTES * 3 / 4) as i64 - inlined.to_string().len() as i64 - 4096;
        let (wire, trimmed) = self.chats.fit_chats(chats, MAX_CHAT_BYTES.min(room));
        if trimmed {
            entry.set("chatsTrimmed", true);
        } else {
            entry.remove("chatsTrimmed");
        }
        wire
    }

    /// Who you are in this share.
    fn me(&self, entry: &Entry) -> Result<Json> {
        let mut me = Object::new();
        me.set("id", entry.get("memberId"));
        match entry.get("profile").as_object() {
            Some(profile) => me.assign(profile.clone()),
            None => me.set("name", Some(self.my_name()?).filter(|name| !name.is_empty())),
        }
        Ok(Json::Object(me))
    }

    /// What this computer would send. Read again only when a chat or a setting changed.
    fn local_chats(&self, entry: &Entry) -> Result<LocalChats> {
        let Some(on) = entry.0.get("chats") else { return Ok(LocalChats { wire: None, digest: NO_CHATS.to_owned(), rebuild: false }) };
        let me = self.me(entry)?;
        let member_id = entry.member_id();
        if !on.is_truthy() {
            // Only the host decides this. A member passes it on, so that it reaches members who were offline.
            let wire = object! { "shared": false, "members": Json::List(Vec::new()), "list": Json::List(Vec::new()) };
            let digest = self.chats.wire_digest(&wire, &member_id);
            return Ok(LocalChats { wire: Some(Rc::new(wire)), digest, rebuild: false });
        }
        let tab_id = entry.tab_id();
        let stamp = list![self.chats.read_saves(&self.repository, &tab_id)?, &me, entry.get("chatsSince")].to_string();
        if let Some((_, chats)) = self.chat_cache.borrow().get(&entry.share_id()).filter(|(known, _)| *known == stamp) {
            return Ok(chats.clone());
        }
        let since = entry.text("chatsSince");
        let since = Some(since.as_str()).filter(|since| entry.is_member() && !since.is_empty());
        let (wire, rebuild) = self.chats.to_wire(&self.repository, &tab_id, &me, since)?;
        let chats = LocalChats { digest: self.chats.wire_digest(&wire, &member_id), wire: Some(Rc::new(wire)), rebuild };
        self.chat_cache.borrow_mut().insert(entry.share_id(), (stamp, chats.clone()));
        Ok(chats)
    }

    /// Takes in the chats from the relay. Nothing said here is lost or changed by it.
    fn receive_chats(&self, entry: &mut Entry, remote: Option<&Json>, rebuild: bool) -> Result<()> {
        let Some(remote) = remote else { return Ok(()) };
        if entry.is_member() && entry.0.get("chats") != Some(&remote["shared"]) {
            entry.set("chats", &remote["shared"]);
            if remote["shared"].is_truthy() {
                entry.set("chatsSince", time::now_iso());
            }
        }
        if !entry.get("chats").is_truthy() || (remote["list"].items().is_empty() && !rebuild) {
            return Ok(());
        }
        let tab_id = entry.tab_id();
        let mut other_tasks = HashSet::new();
        let workspace = self.repository.read()?.workspace.unwrap_or_default();
        for tab in tabs(&workspace).iter().filter(|tab| tab["id"] != *tab_id) {
            each_node(&tab["tree"], &mut |node| other_tasks.extend(node["id"].as_str().map(str::to_owned)));
        }
        let me = entry.member_id();
        self.chats.merge_wire(&self.repository, &tab_id, remote, MergeOptions { me: &me, now: time::now(), other_tasks, rebuild })
    }

    /// Whether the relay should get this computer's chats, given what it has now.
    fn chats_to_send(&self, entry: &mut Entry, tree: &Json, local: Option<&Json>, remote: Option<&Json>) -> Result<bool> {
        let Some(local) = local else { return Ok(false) };
        let shared = remote.map(|remote| remote["shared"].is_truthy());
        if !local["shared"].is_truthy() {
            // Off: correct a relay copy that does not say so.
            return Ok(shared != Some(false));
        }
        if entry.is_host() && shared != Some(true) {
            return Ok(true);
        }
        let me = entry.member_id();
        if !self.chats.has_more(local, remote, &me) {
            return Ok(false);
        }
        let inlined = with_images(&self.repository, tree)?;
        let fitted = self.fitted(entry, &inlined, local);
        Ok(self.chats.has_more(&fitted, remote, &me))
    }

    /// Opens a goal from the relay, and checks everything that another member could have made up.
    fn open_payload(&self, entry: &Entry, payload: &Json) -> Result<(Json, Option<Json>)> {
        let invalid = || Error::new("The shared goal from the relay is not valid.");
        let payload = EncryptedPayload::from_json(payload).ok_or_else(invalid)?;
        let mut goal: Json = decrypt_goal(&entry.key(), &entry.share_id(), &payload)?.parse().map_err(|_| crate::crypto::CouldNotDecrypt)?;
        let rules = self.rules()?;
        let mut tree = goal.remove("tree").unwrap_or_default();
        strip(&mut tree);
        rules.change("cleanWirePeople", &mut [&mut tree])?;
        rules.change("cleanWireRules", &mut [&mut tree])?;
        let mut workspace = object! { "tabs": list![object! { "id": "shared", "tree": tree }] };
        if goal["format"] != "goaal-shared-goal" || !valid_workspace(&workspace, &rules)? {
            return Err(invalid());
        }
        self.repository.attachments().externalize(&mut workspace)?;
        let tree = rules.ask("cleanWireIds", &[&workspace["tabs"][0]["tree"]])?;
        Ok((tree, self.chats.parse_wire(&goal["chats"])))
    }

    fn find(&self, tab_id: &str, me: &str) -> Result<Option<Found>> {
        let workspace = self.repository.read()?.workspace.unwrap_or_default();
        let Some(tab) = tab(&workspace, tab_id) else { return Ok(None) };
        Ok(Some(Found { title: tab["tree"]["title"].clone(), sent: outgoing(&*self.rules()?, &tab["tree"], &workspace, me)? }))
    }

    fn title(&self, tab_id: &str) -> Result<Json> {
        let workspace = self.repository.read()?.workspace.unwrap_or_default();
        Ok(tab(&workspace, tab_id).map(|tab| tab["tree"]["title"].clone()).unwrap_or_default())
    }

    /// Writes a merged tree into the local goal, merging again with any edit made meanwhile. Gives
    /// the merged goal as others get it, or None when the goal is not here any more.
    fn apply_remote(&self, entry: &Entry, remote: &Json) -> Result<Option<Json>> {
        let rules = self.rules()?;
        let tab_id = entry.tab_id();
        let me = entry.member_id();
        let mut result = None;
        let saved = self.repository.update(|workspace| {
            let Some(before) = tab(workspace, &tab_id).map(|tab| tab["tree"].clone()) else { return Err(Stop::NoChange) };
            let mut local = outgoing(&rules, &before, workspace, &me)?;
            let mut merged = rules.ask("mergeWorkspace", &[entry.get("base"), &local, remote])?;
            // IDs the others already have stay. A task added here with a number that is taken gets another.
            rules.change("adoptIds", &mut [&mut merged, &mut local])?;
            rules.change("adoptIds", &mut [&mut merged, &mut remote.clone()])?;
            if same(&merged, &local) {
                result = Some(merged);
                return Err(Stop::NoChange);
            }
            if let Some(tab) = goaal_store::tab_mut(workspace, &tab_id) {
                tab.set("tree", merged);
            }
            localize(&rules, workspace, entry, Some(&before))?;
            // With the numbers that tasks just got here, so they are sent.
            let tree = tab(workspace, &tab_id).map(|tab| tab["tree"].clone()).unwrap_or_default();
            result = Some(outgoing(&rules, &tree, workspace, &me)?);
            Ok(())
        });
        match saved {
            Err(Stop::Failed(error)) => Err(error),
            _ => Ok(result),
        }
    }

    /// `if_changed`: contact the relay only when the goal changed here since the last sync.
    async fn sync_entry(&self, entry: &mut Entry, if_changed: bool) -> Result<Synced> {
        let share_id = entry.share_id();
        let member_id = entry.member_id();
        let found = self.find(&entry.tab_id(), &member_id)?;
        // A new name counts as a change, so it reaches the host soon.
        let name = match entry.get("profile")["name"].as_text() {
            _ if !entry.is_member() => Text::new(),
            Some(name) => name.clone(),
            None => self.my_name()?,
        };
        let Some(Found { title, sent }) = found else {
            // The goal was deleted here: the host's deletion stops sharing; a member leaves.
            if entry.is_host() {
                self.relay(entry, "stop", object! { "shareId": share_id }).await?;
            } else {
                self.relay(entry, "leave", object! { "shareId": share_id, "memberId": member_id }).await?;
            }
            return Ok(Synced::Ended(None));
        };
        // Chats that can't be read must not stop the goal from syncing.
        let mut chat_error: Option<Error> = None;
        let mut chats = self.local_chats(entry).map_err(|error| chat_error = Some(error)).ok();
        let rebuild = chats.as_ref().is_some_and(|chats| chats.rebuild);
        let sent_digest = |entry: &Entry| entry.get("chatsSent").as_str().unwrap_or(NO_CHATS).to_owned();
        let same_chats = chats.as_ref().is_none_or(|chats| chats.digest == sent_digest(entry));
        let same_name = !entry.is_member() || name == entry.get("sentName").as_text().cloned().unwrap_or_default();
        if if_changed && !rebuild && same_chats && same_name && same(&sent, entry.get("base")) {
            return Ok(Synced::No);
        }

        let known = if rebuild { Json::from(0) } else { entry.get("version").clone() };
        let read = object! { "shareId": &share_id, "memberId": &member_id, "knownVersion": known, "name"?: self.name_field(entry, &name)? };
        let got = self.relay(entry, "read", read).await?;
        if got.status == 404 {
            return Ok(Synced::Ended(Some((title, if entry.is_host() { "Sharing was stopped." } else { STOPPED_NOTICE }))));
        }
        if was_removed(&got) {
            return Ok(Synced::Ended(Some((title, REMOVED_NOTICE))));
        }
        expect_ok(&got)?;
        if entry.is_member() {
            entry.set("sentName", &name);
        }

        let mut target = sent;
        let mut send_chats = chats.as_ref().is_some_and(|chats| chats.digest != sent_digest(entry));
        if got.data["payload"].is_truthy() && (rebuild || got.data["version"] != *entry.get("version")) {
            let version = version_of(&got)?;
            let (tree, remote_chats) = self.open_payload(entry, &got.data["payload"])?;
            if let Some(merged) = self.apply_remote(entry, &tree)? {
                target = merged;
            }
            entry.set("base", tree);
            entry.set("version", version);
            if let Err(error) = self.receive_chats(entry, remote_chats.as_ref(), rebuild) {
                chat_error = Some(error);
            }
            if chat_error.is_none() {
                chats = self.local_chats(entry).map_err(|error| chat_error = Some(error)).ok();
            }
            if chat_error.is_some() {
                // Send back what the relay had, so no one else loses it.
                let digest = if remote_chats.is_some() { sent_digest(entry) } else { NO_CHATS.to_owned() };
                chats = Some(LocalChats { wire: remote_chats.map(Rc::new), digest, rebuild: false });
                send_chats = false;
            } else {
                let local = chats.as_ref().and_then(|chats| chats.wire.clone());
                send_chats = self.chats_to_send(entry, &target, local.as_deref(), remote_chats.as_ref())?;
            }
        }
        if send_chats || !same(&target, entry.get("base")) {
            if chat_error.is_some() && chats.is_none() {
                // Only the goal is new. Fetch the chats the relay has, to send them back with it.
                let now = self.relay(entry, "read", object! { "shareId": &share_id, "memberId": &member_id, "knownVersion": 0 }).await?;
                if now.status != 200 || !now.data["payload"].is_truthy() {
                    return Err(relay_error(&now));
                }
                let (_, kept) = self.open_payload(entry, &now.data["payload"])?;
                let digest = if kept.is_some() { sent_digest(entry) } else { NO_CHATS.to_owned() };
                chats = Some(LocalChats { wire: kept.map(Rc::new), digest, rebuild: false });
            }
            let wire = chats.as_ref().and_then(|chats| chats.wire.clone());
            let payload = self.to_payload(entry, &target, wire.as_deref())?;
            let update = object! { "shareId": share_id, "baseVersion": entry.get("version"), "memberId": member_id, "payload": payload };
            let put = self.relay(entry, "update", update).await?;
            if put.status == 404 {
                return Ok(Synced::Ended(Some((title, STOPPED_NOTICE))));
            }
            if was_removed(&put) {
                return Ok(Synced::Ended(Some((title, REMOVED_NOTICE))));
            }
            if put.status == 200 {
                entry.set("version", version_of(&put)?);
                entry.set("base", target);
                if let Some(chats) = &chats {
                    entry.set("chatsSent", &chats.digest);
                }
            } else if put.status != 409 {
                // 409: someone else saved first; merge next time.
                return Err(relay_error(&put));
            }
        } else if let Some(chats) = &chats {
            entry.set("chatsSent", &chats.digest);
        }
        entry.set("lastSyncAt", time::now_iso());
        match chat_error {
            Some(error) => entry.set("error", error.message),
            None => entry.remove("error"),
        }
        Ok(Synced::Yes)
    }

    /// Syncs the share at this place, and takes it off the list when it is over. A goal that can't
    /// sync keeps its error, which the status shows. Says whether it synced, and whether the share is still there.
    async fn sync_place(&self, state: &mut State, place: usize, if_changed: bool) -> (bool, bool) {
        let mut entry = state.shares[place].clone();
        let result = self.sync_entry(&mut entry, if_changed).await;
        if let Err(error) = &result {
            entry.set("error", &error.message);
        }
        state.shares[place] = entry;
        match result {
            Ok(Synced::No) | Err(_) => (false, true),
            Ok(Synced::Yes) => (true, true),
            Ok(Synced::Ended(None)) => {
                state.drop_share(place);
                (true, false)
            }
            Ok(Synced::Ended(Some((title, reason)))) => {
                state.end(place, &title, reason);
                (true, false)
            }
        }
    }

    /// Off removes the chats from the relay; members keep the messages they already have.
    async fn switch_chats(&self, state: &mut State, place: usize, on: bool) -> Result<Entry> {
        let entry = &mut state.shares[place];
        if !entry.is_host() {
            return Err(Error::new("Only the person who shared this goal can turn chat sharing on or off."));
        }
        entry.set("chats", on);
        if !on {
            entry.remove("chatsTrimmed");
        }
        let before = entry.clone();
        // The choice is saved even when the relay is down; the next sync sends it.
        let (_, is_there) = self.sync_place(state, place, false).await;
        Ok(if is_there { state.shares[place].clone() } else { before })
    }

    /// Relay for new shares: GOAAL_RELAY_URL, then the one you set or last used, then the default.
    fn current_relay(&self, state: &State) -> Option<String> {
        let saved = state.relay.as_ref().and_then(Json::as_str).map(str::to_owned);
        [self.options.relay.clone(), saved, Some(self.options.default_relay.clone())].into_iter().flatten().find(|relay| !relay.is_empty())
    }

    fn summary(&self, entry: &Entry, title: &Json) -> Result<Json> {
        let member = entry.is_member();
        let or_null = |name: &str| Some(entry.get(name)).filter(|value| value.is_truthy()).cloned();
        Ok(object! {
            "tabId": entry.get("tabId"), "title": title, "role": entry.get("role"), "relay": entry.get("relay"),
            "chats": entry.get("chats").is_truthy(), "chatsTrimmed"?: entry.get("chatsTrimmed").is_truthy().then_some(true),
            "memberId"?: member.then(|| entry.get("memberId")), "profile"?: entry.0.get("profile").filter(|_| member),
            "code": make_code(&entry.link(), &self.options.default_relay)?, "lastSyncAt": or_null("lastSyncAt"), "error": or_null("error"),
        })
    }

    /// Shares a goal, or gives the code again when it is shared already.
    pub async fn share(&self, tab_id: &str, relay_address: Option<&str>, chats: bool) -> Result<Json> {
        let shared = self
            .with_state(async |state| {
                let member_id = generate_member_id();
                let found = self.find(tab_id, &member_id)?.ok_or_else(|| Error::new(format!("Goal not found: {tab_id}")))?;
                if let Some(place) = state.of_goal(tab_id) {
                    let mut entry = state.shares[place].clone();
                    if !chats && entry.get("chats").is_truthy() {
                        entry = self.switch_chats(state, place, false).await?;
                    }
                    return self.summary(&entry, &found.title);
                }
                let chosen = relay_address.filter(|address| !address.is_empty()).map(str::to_owned).or_else(|| self.current_relay(state));
                let chosen = chosen.ok_or_else(|| Error::new("No relay is set. Enter a relay address, or run goaal share relay <url>."))?;
                let address = relay_url(&chosen)?;
                let share_id = generate_member_id() + &generate_member_id()[..6];
                let fields = object! {
                    "tabId": tab_id, "role": "host", "relay": &address, "shareId": &share_id, "key": generate_key(), "memberId": &member_id,
                    "version": 0, "base": &found.sent, "chats": chats,
                };
                let Json::Object(fields) = fields else { unreachable!("object! makes an object") };
                let mut entry = Entry(fields);
                let verifier = room_verifier(&self.proof_for(&share_id, &entry.key())?)?;
                let local = self.local_chats(&entry)?;
                let payload = self.to_payload(&mut entry, &found.sent, local.wire.as_deref())?;
                let create = object! { "shareId": share_id, "memberId": member_id, "verifier": verifier, "payload": payload };
                let created = self.relay(&entry, "create", create).await?;
                expect_ok(&created)?;
                if let Some(token) = created.data.get("hostToken") {
                    entry.set("hostToken", token);
                }
                entry.set("version", version_of(&created)?);
                entry.set("chatsSent", local.digest);
                entry.set("lastSyncAt", time::now_iso());
                state.relay = Some(address.into());
                let summary = self.summary(&entry, &found.title)?;
                state.shares.push(entry);
                Ok(summary)
            })
            .await?;
        // The share key is saved first, so a failed local write can be tried again.
        self.repository.enable_shared_ids(tab_id)?;
        Ok(shared)
    }

    /// Takes a share code, or a share link from older versions of Goaal. `profile`: who you are in
    /// this goal. Without one, your name from the settings is used.
    pub async fn join(&self, code: &str, profile: Option<&Json>) -> Result<Json> {
        let rules = self.rules()?;
        let profile = profile.map(|profile| rules.ask("memberProfile", &[profile])).transpose()?;
        self.with_state(async |state| {
            let link = parse_invite(code, &self.options.default_relay)?;
            let share_id = link.share_id.as_str();
            if state.shares.iter().any(|entry| *entry.get("shareId") == share_id) {
                return Err(Error::new("This goal is already shared with you. Open it from your goals."));
            }
            let past: Vec<&Json> = state.past.iter().filter(|item| item["shareId"] == share_id).map(|item| &item["memberId"]).collect();
            let member_id = generate_member_id();
            let fields = object! {
                "role": "member", "profile"?: profile.clone(), "relay": &link.relay, "shareId": share_id, "key": &link.key, "memberId": &member_id,
                "pastIds"?: (!past.is_empty()).then_some(past), "version": 0,
            };
            let Json::Object(fields) = fields else { unreachable!("object! makes an object") };
            let mut entry = Entry(fields);
            let name = match &profile {
                Some(profile) => profile["name"].as_text().cloned().unwrap_or_default(),
                None => self.my_name()?,
            };
            let read = object! { "shareId": share_id, "memberId": member_id, "knownVersion": 0, "name"?: self.name_field(&entry, &name)? };
            let got = self.relay(&entry, "read", read).await?;
            // Relays that check the proof answer a wrong key like a share that does not exist.
            if got.status == 404 {
                return Err(Error::new("This share code no longer works. Check that you copied the whole code; the host may have stopped sharing."));
            }
            if was_removed(&got) {
                return Err(Error::new("The host removed you from this goal."));
            }
            expect_ok(&got)?;
            let version = version_of(&got)?;
            let (tree, chats) = self.open_payload(&entry, &got.data["payload"])?;
            entry.set("tabId", format!("tab_{}", random_uuid()));
            self.repository.update(|workspace| {
                if tabs(workspace).iter().any(|tab| tab["tree"]["id"] == tree["id"]) {
                    return Err(Error::new("You already have this goal in your workspace."));
                }
                if let Some(tabs) = workspace.get_mut("tabs").and_then(Json::as_list_mut) {
                    tabs.push(object! { "id": entry.get("tabId"), "tree": &tree });
                }
                localize(&rules, workspace, &entry, None)
            })?;
            let title = tree["title"].clone();
            entry.set("version", version);
            entry.set("base", tree);
            entry.set("sentName", name);
            entry.set("lastSyncAt", time::now_iso());
            // The goal is joined even if its chats can't be added.
            match self.receive_chats(&mut entry, chats.as_ref(), false).and_then(|()| self.local_chats(&entry)) {
                Ok(chats) => entry.set("chatsSent", chats.digest),
                Err(error) => entry.set("error", error.message),
            }
            let summary = self.summary(&entry, &title)?;
            state.shares.push(entry);
            Ok(summary)
        })
        .await
    }

    /// Sends only this member's profile. The version stays as it is, so the next sync still picks
    /// up edits made while the form was open.
    pub async fn update_profile(&self, tab_id: &str, profile: &Json) -> Result<Json> {
        let profile = self.rules()?.ask("memberProfile", &[profile])?;
        self.with_state(async |state| {
            let place = state.of_goal(tab_id).filter(|place| state.shares[*place].is_member());
            let place = place.ok_or_else(|| Error::new("You can only edit your own profile on a goal you joined."))?;
            let entry = &mut state.shares[place];
            let name = self.encrypted_name(entry, &profile)?;
            let read = object! { "shareId": entry.get("shareId"), "memberId": entry.get("memberId"), "knownVersion": entry.get("version"), "name": name };
            let got = self.relay(entry, "read", read).await?;
            if was_removed(&got) {
                return Err(Error::new(REMOVED_NOTICE));
            }
            expect_ok(&got)?;
            entry.set("profile", &profile);
            entry.set("sentName", &profile["name"]);
            Ok(object! { "tabId": tab_id, "memberId": entry.get("memberId"), "profile": profile })
        })
        .await
    }

    /// Turns chat sharing on or off. Only the host can.
    pub async fn set_chats(&self, tab_id: &str, on: bool) -> Result<Json> {
        self.with_state(async |state| {
            let place = state.of_goal(tab_id).ok_or_else(|| Error::new(NOT_SHARED))?;
            let entry = self.switch_chats(state, place, on).await?;
            self.summary(&entry, &self.title(tab_id)?)
        })
        .await
    }

    /// Syncs shared goals once: all of them, or those a plan names. Errors are kept per goal and
    /// shown in the status.
    pub async fn sync(&self, plan: Option<&SyncPlan>) -> Result<Json> {
        self.with_state(async |state| {
            let mut synced = 0;
            let mut place = 0;
            while place < state.shares.len() {
                let share_id = state.shares[place].share_id();
                let whole = plan.is_none_or(|plan| plan.full.contains(&share_id));
                if !whole && !plan.is_some_and(|plan| plan.if_changed.contains(&share_id)) {
                    place += 1;
                    continue;
                }
                let (did, is_there) = self.sync_place(state, place, !whole).await;
                synced += i32::from(did);
                place += usize::from(is_there);
            }
            Ok(object! { "synced": synced })
        })
        .await
    }

    /// The shares that the watcher should hold a room socket for.
    pub(crate) fn connections(&self) -> Result<Vec<ShareConnection>> {
        let entries = self.read_state()?.shares;
        entries
            .iter()
            .map(|entry| {
                let auth = self.proof_for(&entry.share_id(), &entry.key())?;
                Ok(ShareConnection { share_id: entry.share_id(), relay: entry.text("relay"), member_id: entry.member_id(), auth })
            })
            .collect()
    }

    fn hosted(&self, tab_id: &str, not_host: &str) -> Result<Entry> {
        let mut state = self.read_state()?;
        let place = state.of_goal(tab_id).ok_or_else(|| Error::new(NOT_SHARED))?;
        let entry = state.shares.swap_remove(place);
        if entry.is_host() { Ok(entry) } else { Err(Error::new(not_host)) }
    }

    /// People who joined a goal you host, with the names they set. Relays that only count members
    /// give no list.
    pub async fn members(&self, tab_id: &str) -> Result<Json> {
        let entry = self.hosted(tab_id, "Only the person who shared this goal can see who joined.")?;
        let result = self.relay(&entry, "members", object! { "shareId": entry.get("shareId") }).await?;
        expect_ok(&result)?;
        let rules = self.rules()?;
        let members = result.data["list"].as_list().map(|list| {
            list.iter()
                .map(|member| {
                    let id = crate::crypto::text_of(&member["memberId"]);
                    let mut shown = Object::new();
                    for name in ["memberId", "joinedAt", "online"] {
                        if let Some(value) = member.get(name) {
                            shown.set(name, value);
                        }
                    }
                    if let Json::Object(profile) = decrypt_member(&rules, &entry.key(), &entry.share_id(), &id, &member["name"]) {
                        shown.assign(profile);
                    }
                    Json::Object(shown)
                })
                .collect::<Json>()
        });
        let count = |name: &str| if result.data[name].is_null() { Json::from(0) } else { result.data[name].clone() };
        Ok(object! { "tabId": tab_id, "joined": count("joined"), "online": count("online"), "members": members })
    }

    /// Removes one person from a goal you host: the relay closes their connection and refuses their
    /// member ID. They keep their copy. They still hold the code, so to shut them out for good, stop
    /// sharing and share again (that makes a new code).
    pub async fn remove(&self, tab_id: &str, member_id: &str) -> Result<Json> {
        let entry = self.hosted(tab_id, "Only the person who shared this goal can remove people.")?;
        let result = self.relay(&entry, "remove", object! { "shareId": entry.get("shareId"), "memberId": member_id }).await?;
        // Older relays have no remove route; their 404 names the route, not the share.
        if result.status == 404 && result.data["errors"] != "share not found" {
            return Err(Error::new("This relay cannot remove people. Stop sharing and share again instead."));
        }
        expect_ok(&result)?;
        Ok(object! { "tabId": tab_id, "memberId": member_id, "removed": result.data["removed"] != Json::Bool(false) })
    }

    /// Sets the relay for new shares (existing shares keep theirs). None or "" goes back to the default.
    pub async fn set_relay(&self, address: Option<&str>) -> Result<Json> {
        self.with_state(async |state| {
            state.relay = match address.filter(|address| !address.is_empty()) {
                Some(address) => Some(relay_url(address)?.into()),
                None => None,
            };
            let default = Some(self.options.default_relay.as_str()).filter(|relay| !relay.is_empty());
            Ok(object! { "relay": self.current_relay(state), "default": default })
        })
        .await
    }

    pub fn has_shares(&self) -> Result<bool> {
        Ok(!self.read_state()?.shares.is_empty())
    }

    /// Stops sharing for everyone. Only the host can.
    pub async fn stop(&self, tab_id: &str) -> Result<Json> {
        self.with_state(async |state| {
            let place = state.of_goal(tab_id).ok_or_else(|| Error::new(NOT_SHARED))?;
            let entry = &state.shares[place];
            if !entry.is_host() {
                return Err(Error::new("Only the person who shared this goal can stop sharing. Use leave instead."));
            }
            let result = self.relay(entry, "stop", object! { "shareId": entry.get("shareId") }).await?;
            if result.status != 404 {
                expect_ok(&result)?;
            }
            state.drop_share(place);
            Ok(object! { "tabId": tab_id, "stopped": true })
        })
        .await
    }

    pub async fn leave(&self, tab_id: &str) -> Result<Json> {
        self.with_state(async |state| {
            let place = state.of_goal(tab_id).ok_or_else(|| Error::new(NOT_SHARED))?;
            let entry = &state.shares[place];
            if entry.is_host() {
                return Err(Error::new("You shared this goal. Use stop to end sharing for everyone."));
            }
            let leave = object! { "shareId": entry.get("shareId"), "memberId": entry.get("memberId") };
            let result = self.relay(entry, "leave", leave).await?;
            if result.status != 404 {
                expect_ok(&result)?;
            }
            state.drop_share(place);
            Ok(object! { "tabId": tab_id, "left": true })
        })
        .await
    }

    /// Shared goals, with how many people joined and are online for goals you host.
    pub async fn status(&self) -> Result<Json> {
        let state = self.read_state()?;
        let workspace = self.repository.read()?.workspace.unwrap_or_default();
        let shares = join_all(state.shares.iter().map(async |entry| {
            let title = tab(&workspace, &entry.tab_id()).map(|tab| tab["tree"]["title"].clone()).unwrap_or_default();
            let mut result = self.summary(entry, &title)?;
            // When the relay can't be reached, or is slow, the count is shown as unknown.
            if entry.is_host()
                && let Ok(Ok(answer)) = tokio::time::timeout(COUNT_TIME, self.relay(entry, "members", object! { "shareId": entry.get("shareId") })).await
                && answer.status == 200
            {
                result.set("members", object! { "joined"?: answer.data.get("joined"), "online"?: answer.data.get("online") });
            }
            Ok(result)
        }));
        let shares = shares.await.into_iter().collect::<Result<Vec<Json>>>()?;
        Ok(object! {
            "relay": self.current_relay(&state), "shares": shares, "notices": state.notices, "defaultName": self.my_name()?, "canShareChats": true,
        })
    }

    pub async fn dismiss_notices(&self) -> Result<Json> {
        self.with_state(async |state| {
            state.notices.clear();
            Ok(object! { "dismissed": true })
        })
        .await
    }
}
