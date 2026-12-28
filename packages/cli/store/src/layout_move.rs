//! Moves what Goaal 1.4 or older kept in files next to its goals into the database: chats, skills and
//! on-call lists, and earlier versions of goals. Goals go first (see goal_store.rs). Runs with the workspace
//! lock held, after a backup. Each goal is saved in one step before its files go, and what is in the
//! database already is left alone, so a move that stopped half-way goes on at the next start.
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};

use goaal_base::{Json, Text, list, object, time};

use crate::chat_files::{CHAT_FILES, Messages, SHARED_FILE, TEAM_FILE, read_old_chats, read_text};
use crate::chat_schema::{date, parse_old_database};
use crate::chat_shared::{old_status_at, parse_shared};
use crate::chat_team::parse_team;
use crate::files::{make_folder, modified, remove, rename, set_time};
use crate::history::{KEPT_VERSIONS, describe, open_version};
use crate::tree::is_safe_name;
use crate::{Access, Error, Lock, LockOptions, NewVersion, Result, Tables};

/// Every goal's chats, up to Goaal 1.0.
pub(crate) const OLD_CHATS_FILE: &str = "chats.json";
pub(crate) const GOAL_FILE: &str = "goal.json";
pub(crate) const GOALS_FOLDER: &str = "goals";
pub(crate) const DELETED_FOLDER: &str = "deleted";
const VERSIONS_FOLDER: &str = "versions";
const NOT_BACKED_UP: [&str; 4] = ["backups", "locks", "preview.json", "preview.log"];

/// Names and types, in the order of the names as Node lists them.
fn entries(folder: &Path) -> io::Result<Vec<(String, fs::FileType)>> {
    let mut found = fs::read_dir(folder)?
        .map(|entry| entry.and_then(|entry| Ok((entry.file_name().to_string_lossy().into_owned(), entry.file_type()?))))
        .collect::<io::Result<Vec<_>>>()?;
    found.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(found)
}

fn make_private_folder(path: &Path) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(path)
}

/// Copies a file, a link or a folder with all that is in it, with the times of the files.
fn copy(from: &Path, to: &Path) -> io::Result<()> {
    let info = fs::symlink_metadata(from)?;
    if info.is_symlink() {
        // A link to a place next to it would point into the backup.
        let target = from.parent().unwrap_or(from).join(fs::read_link(from)?);
        #[cfg(unix)]
        return std::os::unix::fs::symlink(target, to);
        #[cfg(windows)]
        return if target.is_dir() { std::os::windows::fs::symlink_dir(target, to) } else { std::os::windows::fs::symlink_file(target, to) };
    }
    if info.is_dir() {
        fs::create_dir(to)?;
        for (name, _) in entries(from)?.into_iter().filter(|(name, _)| !name.ends_with(".tmp")) {
            copy(&from.join(&name), &to.join(&name))?;
        }
        return fs::set_permissions(to, info.permissions());
    }
    // Reading a pipe or a socket would wait for ever.
    if !info.is_file() {
        return Err(io::Error::other(format!("{} is not a file or a folder", from.display())));
    }
    fs::copy(from, to)?;
    set_time(to, info.modified()?)
}

/// `only` names what to copy; without it, everything. Returns the folder of the backup.
pub(crate) fn backup_data_folder(data_directory: &Path, only: Option<&[&str]>) -> Result<PathBuf> {
    let backups = data_directory.join("backups");
    make_folder(&backups)?;
    let name = format!("before-database-{}", time::now_iso().replace([':', '.'], "-"));
    let target = backups.join(&name);
    let partial = backups.join(format!("{name}.partial"));
    make_private_folder(&partial)?;
    let copied = (|| {
        for (name, _) in entries(data_directory)? {
            let is_left_out = NOT_BACKED_UP.contains(&name.as_str()) || name.ends_with(".lock") || name.ends_with(".tmp");
            if is_left_out || only.is_some_and(|only| !only.contains(&name.as_str())) {
                continue;
            }
            copy(&data_directory.join(&name), &partial.join(&name))?;
        }
        rename(&partial, &target)
    })();
    if let Err(error) = copied {
        let _ = fs::remove_dir_all(&partial);
        return Err(Error::new(format!("Could not back up {} before moving it to the new layout: {error}. Nothing was changed.", data_directory.display())));
    }
    Ok(target)
}

/// Held while one goal's chats are written, or while its folder moves. It lives outside the
/// goal's folder so the folder can move while it is held. Take the workspace lock first when
/// both are needed.
pub(crate) fn lock_goal_chats(data_directory: &Path, goal_id: &str) -> Result<Lock> {
    let folder = data_directory.join("locks");
    make_folder(&folder)?;
    Lock::take(&folder.join(format!("chats-{goal_id}")), LockOptions::DATA)
}

/// Adds old chats to those of a goal. A task that has work or a chat there keeps it.
fn add_chats(tables: &Tables, goal_id: &str, threads: Vec<Json>, messages: Messages, team: Option<Json>, shared: Option<Json>) -> Result<()> {
    let mut chats = tables.chats().read(goal_id)?;
    let mut known: HashSet<Text> = chats.threads.iter().filter_map(|thread| thread["taskId"].as_text().cloned()).collect();
    let added: Vec<Json> = threads.into_iter().filter(|thread| !thread["taskId"].as_text().is_some_and(|id| known.contains(id))).collect();
    for mut thread in added {
        known.extend(thread["taskId"].as_text().cloned());
        if thread.get("statusAt").is_none()
            && let Some(at) = old_status_at(thread["messages"].items()).cloned()
        {
            thread.set("statusAt", at);
        }
        chats.threads.push(thread);
    }
    for (task_id, list) in messages {
        if !known.contains(&Text::from(&task_id)) && !chats.earlier.iter().any(|(task, _)| *task == task_id) {
            chats.earlier.push((task_id, list));
        }
    }
    // Nothing saved yet: also what the goal's team and members said.
    if chats.saves == 0 {
        chats.team = team.unwrap_or(chats.team);
        chats.shared = shared.unwrap_or(chats.shared);
    }
    tables.chats().save(&mut chats, true)
}

pub(crate) struct OldFiles<'a> {
    pub data_directory: &'a Path,
    /// The goals that are saved now. Any other goal was deleted.
    pub saved: HashSet<String>,
    pub tables: &'a Tables,
    /// Called only when there is something to move, before any file goes. Returns the backup's folder.
    pub backup: &'a dyn Fn() -> Result<PathBuf>,
}

fn move_old_chats(old: &OldFiles<'_>) -> Result<()> {
    let file = old.data_directory.join(OLD_CHATS_FILE);
    if !file.exists() {
        return Ok(());
    }
    // The same lock Goaal 1.0 takes, so a write it has started finishes first.
    let _lock = Lock::take(&file, LockOptions::DATA)?;
    if !file.exists() {
        return Ok(());
    }
    let threads = fs::read(&file)
        .map_err(Error::from)
        .and_then(|bytes| parse_old_database(&String::from_utf8_lossy(&bytes)))
        .map_err(|error| Error::new(format!("Could not read {}: {error}. The file was not changed.", file.display())))?;
    let folder = (old.backup)()?;
    let mut goals: Vec<(String, Vec<Json>)> = Vec::new();
    for mut thread in threads {
        let lease = &thread["lease"];
        let agents = if lease.is_truthy() { list![object! { "id": &lease["agentId"], "joinedAt": &lease["heartbeatAt"] }] } else { list![] };
        thread.set("revision", 1);
        thread.set("agents", agents);
        let goal_id = thread["goalId"].as_text().map(|id| id.to_lossy().into_owned()).unwrap_or_default();
        match goals.iter_mut().find(|(id, _)| *id == goal_id) {
            Some((_, list)) => list.push(thread),
            None => goals.push((goal_id, vec![thread])),
        }
    }
    for (goal_id, threads) in goals {
        if !is_safe_name(&goal_id) {
            return Err(Error::new(format!("Invalid goal ID in {}. The file was not changed.", file.display())));
        }
        if !old.saved.contains(&goal_id) {
            make_folder(&old.data_directory.join(DELETED_FOLDER).join(&goal_id))?;
        }
        add_chats(old.tables, &goal_id, threads, Messages::new(), None, None)?;
    }
    // From here on the database is the only copy in use. The backup gets the final version.
    Ok(rename(&file, &folder.join(OLD_CHATS_FILE))?)
}

/// Whether every task has the parts that a version is described by. A version without them is damaged.
fn is_goal_tree(node: &Json) -> bool {
    let is_list = |name: &str| matches!(node.get(name), None | Some(Json::Null | Json::List(_)));
    node.as_object().is_some() && is_list("attachments") && is_list("children") && node["children"].items().iter().all(is_goal_tree)
}

/// The versions in a goal folder of Goaal 1.4 or older, oldest first: versions/<id>.json.gz, with a list in
/// index.json. A damaged version is left out, and named in the second list. Without a usable list, the file
/// times stand in for the save times.
fn read_old_versions(folder: &Path, goal_id: &str) -> Result<(Vec<NewVersion>, Vec<PathBuf>)> {
    let path = folder.join(VERSIONS_FOLDER);
    let names = match entries(&path) {
        Err(error) if error.kind() == ErrorKind::NotFound => Vec::new(),
        found => found?,
    };
    let listed = read_text(&path.join("index.json")).ok().flatten().and_then(|text| text.parse::<Json>().ok()).unwrap_or_default();
    // The list has the newest first, also for versions saved in the same moment.
    let mut times: Vec<(&str, &Json)> = Vec::new();
    for entry in listed.items() {
        let Some(id) = entry["id"].as_str() else { continue };
        match times.iter_mut().find(|(known, _)| *known == id) {
            Some(known) => known.1 = &entry["savedAt"],
            None => times.push((id, &entry["savedAt"])),
        }
    }
    let place = |id: &str| times.iter().position(|(known, _)| *known == id);
    let mut versions = Vec::new();
    let mut damaged = Vec::new();
    for (name, _) in names {
        let Some(id) = name.strip_suffix(".json.gz").filter(|id| is_safe_name(id)) else { continue };
        let file = path.join(&name);
        let read = || -> Result<NewVersion> {
            let goal = fs::read(&file)?;
            let saved_at = match place(id).and_then(|place| times[place].1.as_str()) {
                Some(saved_at) => saved_at.to_owned(),
                None => time::iso(time::millis(modified(&file)?)),
            };
            let tree = &open_version(&goal)?["tree"];
            if !is_goal_tree(tree) || tree["title"].as_text().is_none() {
                return Err(Error::new("This is not a goal."));
            }
            Ok(describe(goal_id, id.to_owned(), saved_at, tree, goal))
        };
        match read() {
            Ok(version) => versions.push(version),
            Err(_) => damaged.push(file),
        }
    }
    let saved_at = |version: &NewVersion| date(&Json::from(&version.saved_at));
    versions.sort_by(|a, b| saved_at(a).total_cmp(&saved_at(b)).then_with(|| place(&b.id).cmp(&place(&a.id))));
    Ok((versions, damaged))
}

fn move_goal_files(folder: &Path, name: &str, old: &OldFiles<'_>) -> Result<()> {
    let files: Vec<PathBuf> = CHAT_FILES.iter().chain([&VERSIONS_FOLDER]).map(|file| folder.join(file)).filter(|file| file.exists()).collect();
    if files.is_empty() {
        return Ok(());
    }
    let _lock = lock_goal_chats(old.data_directory, name)?;
    let chats = read_old_chats(folder, name)?;
    let (versions, mut damaged) = read_old_versions(folder, &chats.goal_id)?;
    (old.backup)()?;
    // The backup keeps what can't be read.
    let team = read_text(&folder.join(TEAM_FILE))?.and_then(|text| match parse_team(&text) {
        Ok(team) => Some(team),
        Err(_) => {
            damaged.push(folder.join(TEAM_FILE));
            None
        }
    });
    let shared = parse_shared(read_text(&folder.join(SHARED_FILE))?.as_deref(), &chats.goal_id);
    add_chats(old.tables, &chats.goal_id, chats.threads, chats.messages, team, Some(shared))?;
    old.tables.database().transaction(Access::Write, || versions.iter().try_for_each(|version| old.tables.versions().add(version, KEPT_VERSIONS)))?;
    for file in damaged {
        eprintln!("Could not read {}. It is only in the backups folder now.", file.display());
    }
    for file in files {
        if fs::symlink_metadata(&file).is_ok_and(|info| info.is_dir()) { fs::remove_dir_all(&file)? } else { remove(&file)? }
    }
    Ok(())
}

/// Returns the goals whose chats could not be read. Their files stay where they are.
pub(crate) fn move_old_files(old: &OldFiles<'_>) -> Result<HashMap<String, Error>> {
    move_old_chats(old)?;
    let goals = old.data_directory.join(GOALS_FOLDER);
    let deleted = old.data_directory.join(DELETED_FOLDER);
    for (name, kind) in entries(&goals).unwrap_or_default() {
        let path = goals.join(&name);
        // The goals themselves are in the database.
        if kind.is_file() && name.ends_with(".json") {
            (old.backup)()?;
            fs::remove_file(&path)?;
        }
        if !kind.is_dir() {
            continue;
        }
        if old.saved.contains(&name) {
            if path.join(GOAL_FILE).exists() {
                (old.backup)()?;
                remove(&path.join(GOAL_FILE))?;
            }
        } else if is_safe_name(&name) {
            make_folder(&deleted)?;
            let target = deleted.join(&name);
            rename(&path, &if target.exists() { deleted.join(format!("{name}-{}", time::now())) } else { target })?;
        }
    }
    let mut broken = HashMap::new();
    for parent in [&goals, &deleted] {
        for (name, _) in entries(parent).unwrap_or_default().into_iter().filter(|(_, kind)| kind.is_dir()) {
            let folder = parent.join(&name);
            if let Err(error) = move_goal_files(&folder, &name, old) {
                broken.insert(name, error);
            }
            if parent == &goals {
                // Only when it is empty.
                let _ = fs::remove_dir(&folder);
            }
        }
    }
    let _ = fs::remove_dir(&goals);
    Ok(broken)
}
