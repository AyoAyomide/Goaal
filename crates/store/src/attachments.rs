//! Images are stored once per content in <data>/attachments/<sha256>, so copies share a file.
use std::collections::HashSet;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use base64::Engine as _;
use base64::prelude::BASE64_STANDARD;
use goaal_base::{Json, Object, hex, time};
use sha2::{Digest as _, Sha256};

use crate::files::{make_folder, modified, names, remove, touch, write_atomic};
use crate::{Error, Result};

/// An upload is saved before the workspace that references it, so unreferenced files are kept this long.
const UNUSED_GRACE_MS: i64 = 24 * 60 * 60 * 1000;
const UNUSED_RECORD: &str = "unused.json";
/// MAX_IMAGE_BYTES in shared/attachments.ts.
pub(crate) const MAX_IMAGE_BYTES: usize = 1024 * 1024;

pub struct AttachmentStore {
    directory: PathBuf,
}

/// Calls `visit` with every list of attachments in a goal.
fn each_list(node: &mut Json, visit: &mut impl FnMut(&mut Vec<Json>) -> Result<()>) -> Result<()> {
    if let Some(list) = node.get_mut("attachments").and_then(Json::as_list_mut) {
        visit(list)?;
    }
    for child in node.get_mut("children").and_then(Json::as_list_mut).into_iter().flatten() {
        each_list(child, visit)?;
    }
    Ok(())
}

fn add_images(tree: &Json, used: &mut HashSet<String>) {
    crate::tree::each_node(tree, &mut |node| used.extend(node["attachments"].items().iter().filter_map(|file| file["sha256"].as_str()).map(str::to_owned)));
}

fn is_image_id(name: &str) -> bool {
    name.len() == 64 && name.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

/// `imageMime` of the shared rules.
pub(crate) fn image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 24 && bytes.starts_with(b"\x89PNG\r\n\x1a\n") && &bytes[12..16] == b"IHDR" {
        Some("image/png")
    } else if bytes.len() >= 4 && bytes.starts_with(&[255, 216, 255]) {
        Some("image/jpeg")
    } else if bytes.len() >= 13 && (bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a")) {
        Some("image/gif")
    } else if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

/// `storedImage` of the shared rules: the same order of fields everywhere.
fn stored_image(image: &Json, sha256: String) -> Json {
    let mut record = Object::new();
    for name in ["id", "name", "kind", "mime", "language", "encoding", "sha256", "size", "createdAt"] {
        if name == "sha256" {
            record.set(name, sha256.as_str());
        } else if let Some(value) = image.get(name) {
            record.set(name, value);
        }
    }
    Json::Object(record)
}

impl AttachmentStore {
    pub(crate) fn new(data_directory: &Path) -> Self {
        Self { directory: data_directory.join("attachments") }
    }

    pub fn directory(&self) -> &Path {
        &self.directory
    }

    pub fn path(&self, sha256: &str) -> Result<PathBuf> {
        if is_image_id(sha256) { Ok(self.directory.join(sha256)) } else { Err(Error::new("Invalid image ID.")) }
    }

    /// Returns the ID of the image: the SHA-256 of its content.
    pub fn save(&self, bytes: &[u8]) -> Result<String> {
        if bytes.len() > MAX_IMAGE_BYTES {
            return Err(Error::new("Image is too large (1 MB maximum)."));
        }
        if image_mime(bytes).is_none() {
            return Err(Error::new("Unsupported image. Use PNG, JPEG, GIF, or WebP."));
        }
        let sha256 = hex(&Sha256::digest(bytes));
        let file = self.path(&sha256)?;
        make_folder(&self.directory)?;
        // Refresh the time so a re-upload of a file awaiting cleanup is kept.
        match touch(&file) {
            Err(error) if error.kind() == ErrorKind::NotFound => write_atomic(&file, bytes)?,
            result => result?,
        }
        Ok(sha256)
    }

    pub fn read(&self, sha256: &str) -> Result<Vec<u8>> {
        fs::read(self.path(sha256)?).map_err(|error| {
            if error.kind() == ErrorKind::NotFound { Error::missing("Image file is missing from the attachments folder.") } else { error.into() }
        })
    }

    /// Moves inline base64 images (older files, CLI/MCP, imports) out to files.
    pub(crate) fn externalize(&self, workspace: &mut Json) -> Result<()> {
        for tab in workspace.get_mut("tabs").and_then(Json::as_list_mut).into_iter().flatten() {
            let Some(tree) = tab.get_mut("tree") else { continue };
            each_list(tree, &mut |list| {
                for image in list.iter_mut().filter(|item| item["kind"] == "image" && item["sha256"].as_text().is_none()) {
                    let content = image["content"].as_str().unwrap_or_default();
                    let bytes = BASE64_STANDARD.decode(content).map_err(|_| Error::new("Invalid base64 image data, or image exceeds 1 MB."))?;
                    *image = stored_image(image, self.save(&bytes)?);
                }
                Ok(())
            })?;
        }
        Ok(())
    }

    /// The inline form, for readers that expect base64 content.
    pub fn inline(&self, attachment: &Json) -> Result<Json> {
        let Some(sha256) = attachment["sha256"].as_str() else { return Ok(attachment.clone()) };
        let content = BASE64_STANDARD.encode(self.read(sha256)?);
        let mut inline: Object = attachment
            .as_object()
            .into_iter()
            .flat_map(Object::iter)
            .filter(|(name, _)| !["sha256", "size", "createdAt"].iter().any(|other| *name == other))
            .collect();
        inline.set("content", content);
        inline.set("size", &attachment["size"]);
        inline.set("createdAt", &attachment["createdAt"]);
        Ok(Json::Object(inline))
    }

    /// A missing image file keeps its record, so one lost file never blocks a backup.
    pub fn inline_workspace(&self, workspace: &mut Json) -> Result<()> {
        for tab in workspace.get_mut("tabs").and_then(Json::as_list_mut).into_iter().flatten() {
            let Some(tree) = tab.get_mut("tree") else { continue };
            each_list(tree, &mut |list| {
                for item in list {
                    match self.inline(item) {
                        Ok(inline) => *item = inline,
                        Err(error) if error.is_missing() => {}
                        Err(error) => return Err(error),
                    }
                }
                Ok(())
            })?;
        }
        Ok(())
    }

    /// Deletes images no goal uses once they have been unused for the grace period. The time an
    /// image first became unused is recorded, so deleting a task never removes old images at once.
    /// `other_goals` gives goals outside the workspace whose images must stay (deleted goals).
    pub(crate) fn sweep(
        &self,
        workspace: &Json,
        other_goals: impl FnOnce() -> Result<Vec<Json>>,
        historical_images: impl Fn() -> Result<HashSet<String>>,
    ) -> Result<()> {
        let files: Vec<String> = names(&self.directory)?.into_iter().filter(|name| is_image_id(name)).collect();
        let record = self.directory.join(UNUSED_RECORD);
        if files.is_empty() && !record.exists() {
            return Ok(());
        }
        let mut used = HashSet::new();
        for tab in crate::tree::tabs(workspace) {
            add_images(&tab["tree"], &mut used);
        }
        // Read only when some image looks unused.
        if files.iter().any(|name| !used.contains(name)) {
            for tab in other_goals()? {
                add_images(&tab["tree"], &mut used);
            }
        }
        let unused: Json = fs::read_to_string(&record).ok().and_then(|text| text.parse().ok()).unwrap_or_default();
        let now = time::now();
        let cutoff = now - UNUSED_GRACE_MS;
        let mut next = Object::new();
        // Consult the catalogues only when a file is actually due for removal.
        let mut retained: Option<HashSet<String>> = None;
        for name in files.into_iter().filter(|name| !used.contains(name)) {
            let since = unused[name.as_str()].as_number().map_or(now, |since| since as i64);
            let file = self.directory.join(&name);
            // A recent upload refreshes the file time, so it is kept too.
            if since < cutoff && time::millis(modified(&file)?) < cutoff {
                if retained.is_none() {
                    retained = Some(historical_images()?);
                }
                if !retained.as_ref().is_some_and(|images| images.contains(&name)) {
                    let _ = remove(&file);
                } else {
                    // Check again tomorrow, after old versions may have expired.
                    next.set(name, now);
                }
            } else {
                next.set(name, since);
            }
        }
        if !next.is_empty() || unused.as_object().is_some_and(|unused| !unused.is_empty()) {
            write_atomic(&record, Json::Object(next).to_string())?;
        }
        Ok(())
    }
}
