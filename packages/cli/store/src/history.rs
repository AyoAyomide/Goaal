//! Earlier versions of a goal: what it was before a save, never chats or other goals. They are saved
//! with the goals (see version_tables.rs).
use std::io::{Read as _, Write as _};

use flate2::Compression;
use flate2::read::MultiGzDecoder;
use flate2::write::GzEncoder;
use goaal_base::{Json, Text, random_uuid};

use crate::tree::each_node;
use crate::{NewVersion, Result};

pub(crate) const KEPT_VERSIONS: usize = 100;

pub(crate) fn describe(goal_id: &str, id: String, saved_at: String, tree: &Json, goal: Vec<u8>) -> NewVersion {
    let mut images: Vec<String> = Vec::new();
    let mut count = 0;
    each_node(tree, &mut |node| {
        count += 1;
        for sha256 in node["attachments"].items().iter().filter_map(|file| file["sha256"].as_str()) {
            if !images.iter().any(|image| image == sha256) {
                images.push(sha256.to_owned());
            }
        }
    });
    let title = tree["title"].as_text().map(|title| title.slice(0, 160)).as_ref().map_or_else(String::new, Text::to_string);
    NewVersion { goal_id: goal_id.to_owned(), id, title, saved_at, tasks: count - 1, images, goal }
}

pub(crate) fn open_version(goal: &[u8]) -> Result<Json> {
    let mut text = String::new();
    MultiGzDecoder::new(goal).read_to_string(&mut text)?;
    Ok(text.parse()?)
}

/// `previous` is the goal as JSON, and `saved_at` when it was saved.
pub(crate) fn new_version(goal_id: &str, saved_at: &str, previous: &str) -> Result<NewVersion> {
    let mut packed = GzEncoder::new(Vec::new(), Compression::new(1));
    packed.write_all(previous.as_bytes())?;
    Ok(describe(goal_id, random_uuid(), saved_at.to_owned(), &previous.parse::<Json>()?["tree"], packed.finish()?))
}
