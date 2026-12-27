//! In a file of its own: it releases every lock of the process.
use goaal_store::{Lock, LockOptions, release_held};

#[test]
fn a_program_that_is_cut_off_leaves_no_lock() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("shares.json");
    let held = Lock::take(&file, LockOptions::DATA).unwrap();
    release_held();
    let quick = LockOptions { retries: 0, ..LockOptions::DATA };
    let next = Lock::take(&file, quick).expect("the next program does not have to wait");
    drop(held);
    assert!(Lock::take(&file, quick).is_err(), "the first one no longer owns the lock, so it leaves it alone");
    drop(next);
    assert!(Lock::take(&file, quick).is_ok());
}
