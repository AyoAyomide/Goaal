use goaal_store::open_database;

#[test]
fn opens_with_the_settings_of_the_typescript_version() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("goaal.db");
    let database = open_database(&path).unwrap();
    let text = |name: &str| database.query_row(&format!("PRAGMA {name}"), [], |row| row.get::<_, rusqlite::types::Value>(0)).unwrap();
    assert_eq!(text("journal_mode"), "wal".to_owned().into());
    assert_eq!(text("synchronous"), 2.into());
    assert_eq!(text("foreign_keys"), 1.into());
    assert_eq!(text("busy_timeout"), 10_000.into());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
    }
}

#[test]
fn many_can_open_a_new_database_at_once() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("goaal.db");
    std::thread::scope(|scope| {
        for _ in 0..16 {
            scope.spawn(|| {
                let database = open_database(&path).unwrap();
                database.execute_batch("CREATE TABLE IF NOT EXISTS seen (n INTEGER); INSERT INTO seen VALUES (1);").unwrap();
            });
        }
    });
    let count: i64 = open_database(&path).unwrap().query_row("SELECT count(*) FROM seen", [], |row| row.get(0)).unwrap();
    assert_eq!(count, 16);
}
