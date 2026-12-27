//! The same locks as the TypeScript version, which uses the npm package proper-lockfile: a folder
//! `<file>.lock` that only one process can make. Its time is refreshed while it is held. One that
//! was not refreshed for a while belongs to a process that has ended, and may be taken.
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, SystemTime};

use goaal_base::random_bytes;

use crate::files::{modified, set_time};
use crate::{Error, Result};

#[derive(Clone, Copy)]
pub struct LockOptions {
    /// How often to refresh the time.
    pub update: Duration,
    /// How long without a refresh until others may take it.
    pub stale: Duration,
    pub retries: u32,
    /// The first wait doubles with every try, up to the longest one.
    pub first_wait: Duration,
    pub longest_wait: Duration,
}

impl LockOptions {
    /// For goals and data files.
    pub const DATA: Self = Self {
        update: Duration::from_secs(5),
        stale: Duration::from_secs(10),
        retries: 100,
        first_wait: Duration::from_millis(10),
        longest_wait: Duration::from_millis(150),
    };
}

/// The locks that this process holds, for [`release_held`].
static HELD: Mutex<Vec<(PathBuf, Arc<Shared>)>> = Mutex::new(Vec::new());

/// Releases every lock of this process. Only for a process that ends now without dropping them, such
/// as after Ctrl+C: otherwise others would wait until the locks are stale.
pub fn release_held() {
    let held = std::mem::take(&mut *HELD.lock().expect("no thread panics with the lock"));
    for (folder, state) in held {
        release(&folder, &state);
    }
}

fn release(folder: &Path, state: &Shared) {
    let mut inside = state.0.lock().expect("no thread panics with the lock");
    let was_released = std::mem::replace(&mut inside.released, true);
    state.1.notify_all();
    if !was_released && !inside.lost {
        let _ = fs::remove_dir(folder);
    }
}

/// Held until it is dropped.
pub struct Lock {
    folder: PathBuf,
    state: Arc<Shared>,
}

type Shared = (Mutex<State>, Condvar);

struct State {
    released: bool,
    /// Someone else took it, for example after this computer slept.
    lost: bool,
}

impl Lock {
    /// Waits for the lock on `file`, which does not have to exist.
    pub fn take(file: &Path, options: LockOptions) -> Result<Self> {
        let mut folder = file.as_os_str().to_owned();
        folder.push(".lock");
        let folder = PathBuf::from(folder);
        for attempt in 0.. {
            if try_take(&folder, options)? {
                break;
            }
            if attempt == options.retries {
                return Err(Error::new("Lock file is already being held"));
            }
            // Between one and two times the wait, so that two processes don't keep meeting.
            let wait = options.first_wait.saturating_mul(1 << attempt.min(16));
            let random = f64::from(u16::from_le_bytes(random_bytes())) / f64::from(u16::MAX);
            thread::sleep(wait.mul_f64(1.0 + random).min(options.longest_wait));
        }
        let state = Arc::new((Mutex::new(State { released: false, lost: false }), Condvar::new()));
        refresh(folder.clone(), modified(&folder)?, options, Arc::clone(&state));
        HELD.lock().expect("no thread panics with the lock").push((folder.clone(), Arc::clone(&state)));
        Ok(Self { folder, state })
    }

    /// An error when someone else has taken the lock meanwhile. Ask before a change that needs it.
    pub fn check(&self) -> Result<()> {
        if self.state.0.lock().expect("no thread panics with the lock").lost {
            Err(Error::new("Unable to update lock within the stale threshold"))
        } else {
            Ok(())
        }
    }
}

impl Drop for Lock {
    fn drop(&mut self) {
        HELD.lock().expect("no thread panics with the lock").retain(|(_, state)| !Arc::ptr_eq(state, &self.state));
        release(&self.folder, &self.state);
    }
}

fn try_take(folder: &Path, options: LockOptions) -> Result<bool> {
    // A second try after an old lock was removed.
    for is_first in [true, false] {
        match fs::create_dir(folder) {
            Ok(()) => return Ok(true),
            Err(error) if error.kind() == ErrorKind::AlreadyExists => {}
            // Windows says this while the folder is being removed.
            Err(error) if cfg!(windows) && error.kind() == ErrorKind::PermissionDenied => return Ok(false),
            Err(error) => return Err(error.into()),
        }
        if !is_first {
            break;
        }
        match modified(folder) {
            Ok(time) if SystemTime::now().duration_since(time).is_ok_and(|age| age > options.stale) => match fs::remove_dir(folder) {
                Err(error) if error.kind() != ErrorKind::NotFound => return Err(error.into()),
                _ => {}
            },
            Ok(_) => return Ok(false),
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
    }
    Ok(false)
}

fn refresh(folder: PathBuf, mut time: SystemTime, options: LockOptions, shared: Arc<Shared>) {
    thread::spawn(move || {
        let mut refreshed = SystemTime::now();
        let mut wait = options.update;
        let mut state = shared.0.lock().expect("no thread panics with the lock");
        loop {
            state = shared.1.wait_timeout_while(state, wait, |state| !state.released).expect("no thread panics with the lock").0;
            if state.released {
                return;
            }
            let too_late = refreshed.elapsed().unwrap_or_default() > options.stale;
            let result = modified(&folder)
                .and_then(|found| if found == time { set_time(&folder, SystemTime::now()).and_then(|()| modified(&folder)).map(Some) } else { Ok(None) });
            match result {
                Ok(Some(new)) => (time, refreshed, wait) = (new, SystemTime::now(), options.update),
                Err(error) if error.kind() != ErrorKind::NotFound && !too_late => wait = Duration::from_secs(1),
                _ => {
                    state.lost = true;
                    return;
                }
            }
        }
    });
}
