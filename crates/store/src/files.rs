//! Small file helpers shared by the goal and chat storage.
use std::fs::{self, File, FileTimes, OpenOptions};
use std::io::{self, ErrorKind, Write as _};
use std::path::{Path, PathBuf};
use std::thread::sleep;
use std::time::{Duration, SystemTime};

use goaal_base::random_uuid;

pub fn exists(path: &Path) -> bool {
    path.exists()
}

/// A new name next to `path`. Goaal cleans up and never copies names that end in `.tmp`.
pub(crate) fn temporary(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(format!(".{}.tmp", random_uuid()));
    name.into()
}

/// Options for a file that only this user may read.
pub fn private_file() -> OpenOptions {
    let mut options = OpenOptions::new();
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options
}

/// Makes the folder and those above it, for this user only.
pub fn make_folder(path: &Path) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(path)
}

/// Readers see the old file or the new one, never a partly written one.
pub fn write_atomic(path: &Path, bytes: impl AsRef<[u8]>) -> io::Result<()> {
    let temporary = temporary(path);
    let written = (|| {
        let mut file = private_file().write(true).create_new(true).open(&temporary)?;
        file.write_all(bytes.as_ref())?;
        file.sync_all()?;
        drop(file);
        rename(&temporary, path)
    })();
    if written.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    written
}

/// Windows refuses to rename over a file, or to move a folder, while another process has it open.
pub(crate) fn rename(from: &Path, to: &Path) -> io::Result<()> {
    for attempt in 0.. {
        match fs::rename(from, to) {
            Err(error) if attempt < 20 && matches!(error.kind(), ErrorKind::PermissionDenied | ErrorKind::ResourceBusy) => sleep(Duration::from_millis(50)),
            result => return result,
        }
    }
    unreachable!("the last attempt returns")
}

pub fn modified(path: &Path) -> io::Result<SystemTime> {
    fs::metadata(path)?.modified()
}

/// Sets the time of a file or a folder to now.
pub fn touch(path: &Path) -> io::Result<()> {
    set_time(path, SystemTime::now())
}

pub(crate) fn set_time(path: &Path, time: SystemTime) -> io::Result<()> {
    open_for_times(path)?.set_times(FileTimes::new().set_accessed(time).set_modified(time))
}

#[cfg(unix)]
fn open_for_times(path: &Path) -> io::Result<File> {
    File::open(path)
}

#[cfg(windows)]
fn open_for_times(path: &Path) -> io::Result<File> {
    use std::os::windows::fs::OpenOptionsExt as _;
    const FILE_WRITE_ATTRIBUTES: u32 = 0x100;
    // Needed to open a folder.
    const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
    OpenOptions::new().access_mode(FILE_WRITE_ATTRIBUTES).custom_flags(FILE_FLAG_BACKUP_SEMANTICS).open(path)
}

/// Whether two looks at a path saw the same file, not one that was put in its place.
#[cfg(unix)]
pub(crate) fn identity(path: &Path) -> Option<(u64, u64)> {
    use std::os::unix::fs::MetadataExt as _;
    fs::metadata(path).ok().map(|info| (info.dev(), info.ino()))
}

/// Windows does not let anyone replace a database that is open, so its time of creation is enough.
#[cfg(windows)]
pub(crate) fn identity(path: &Path) -> Option<(u64, u64)> {
    use std::os::windows::fs::MetadataExt as _;
    fs::metadata(path).ok().map(|info| (info.creation_time(), 0))
}

/// The names in a folder. A folder that is not there has none; any other problem is an error.
pub(crate) fn names(folder: &Path) -> io::Result<Vec<String>> {
    match fs::read_dir(folder) {
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(Vec::new()),
        entries => entries?.map(|entry| Ok(entry?.file_name().to_string_lossy().into_owned())).collect(),
    }
}

/// Removes a file. One that is not there is fine.
pub(crate) fn remove(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(error) if error.kind() != ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}
