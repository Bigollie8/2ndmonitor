use hub_marketplace::state::Config;
use hub_marketplace::{build_state, index, keys, ops};
use std::path::PathBuf;

/// A folder of its own for each test, removed when the test ends.
struct Folder(PathBuf);
impl Folder {
    fn new(name: &str) -> Folder {
        let dir = std::env::temp_dir().join(format!("hub-ops-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        Folder(dir)
    }
    fn cfg(&self) -> Config {
        Config { data_dir: self.0.join("data"), ..Config::test() }
    }
}
impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn a_wrong_data_folder_stops_the_server_and_leaves_nothing_behind() {
    let folder = Folder::new("wrong");
    let cfg = folder.cfg();
    assert!(ops::open(&cfg).unwrap_err().contains("SERVER_DATA_DIR"));
    // An existing but empty folder, which is what an unmounted volume is.
    std::fs::create_dir_all(&cfg.data_dir).unwrap();
    assert!(ops::open(&cfg).is_err());
    assert_eq!(std::fs::read_dir(&cfg.data_dir).unwrap().count(), 0);
}

#[test]
fn a_missing_database_is_not_replaced_by_an_empty_one() {
    let folder = Folder::new("nodb");
    let cfg = folder.cfg();
    ops::init(&cfg).unwrap();
    std::fs::remove_file(cfg.data_dir.join("marketplace.db")).unwrap();
    assert!(ops::open(&cfg).unwrap_err().contains("backup"));
    assert!(!cfg.data_dir.join("marketplace.db").exists());
}

#[test]
fn init_twice_keeps_the_key() {
    let folder = Folder::new("twice");
    let cfg = folder.cfg();
    let first = ops::init(&cfg).unwrap();
    assert_eq!(ops::init(&cfg).unwrap(), first);
    assert_eq!(ops::open(&cfg).unwrap().1, first);
}

#[test]
fn a_key_the_app_does_not_pin_is_refused() {
    let folder = Folder::new("pin");
    let mut cfg = folder.cfg();
    let seed = ops::init(&cfg).unwrap();
    cfg.expected_pubkey = Some(keys::pubkey_hex(&seed).to_uppercase());
    assert!(ops::open(&cfg).is_ok());
    cfg.expected_pubkey = Some(keys::pubkey_hex(&[1; 32]));
    assert!(ops::open(&cfg).unwrap_err().contains("EXPECTED_PUBKEY"));
    // And a new one is not made in its place.
    std::fs::remove_file(cfg.data_dir.join("signing.key")).unwrap();
    assert!(ops::init(&cfg).is_err());
    assert!(!cfg.data_dir.join("signing.key").exists());
}

#[cfg(unix)]
#[test]
fn only_the_owner_can_read_the_key_and_the_backups() {
    use std::os::unix::fs::PermissionsExt;
    let folder = Folder::new("mode");
    let cfg = folder.cfg();
    ops::init(&cfg).unwrap();
    let (copy, _) = ops::backup(&cfg, &folder.0.join("backups")).unwrap();
    for file in [cfg.data_dir.join("signing.key"), copy] {
        assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600, "{file:?}");
    }
}

/// The restore drill: back up a store that is in use, put the copy and the key
/// in a new folder, and serve from there.
#[test]
fn a_backup_taken_while_running_can_be_served() {
    let folder = Folder::new("restore");
    let cfg = folder.cfg();
    let seed = ops::init(&cfg).unwrap();
    let (conn, _) = ops::open(&cfg).unwrap();
    let running = build_state(cfg.clone(), conn, seed);
    running
        .db
        .lock()
        .execute_batch(
            "INSERT INTO users (id, email, pass_hash, created_at) VALUES (1, 'a@b.c', 'x', 1);
             INSERT INTO bundles (id, version, kind, name, author_id, status, manifest, created_at)
             VALUES ('bars', '1.0.0', 'visualizer', 'Bars', 1, 'approved', '{}', 1);",
        )
        .unwrap();

    let (copy, bundles) = ops::backup(&cfg, &folder.0.join("backups")).unwrap();
    assert_eq!(bundles, 1);

    let restored = Config { data_dir: folder.0.join("restored"), ..cfg.clone() };
    std::fs::create_dir_all(&restored.data_dir).unwrap();
    std::fs::copy(&copy, restored.data_dir.join("marketplace.db")).unwrap();
    std::fs::copy(cfg.data_dir.join("signing.key"), restored.data_dir.join("signing.key")).unwrap();
    let (conn, same) = ops::open(&restored).unwrap();
    assert_eq!(same, seed);
    let state = build_state(restored, conn, same);
    assert_eq!(index::index_entries(&state.db.lock()).unwrap().len(), 1);
}

#[test]
fn a_failed_backup_leaves_no_file_that_looks_like_one() {
    let folder = Folder::new("failed");
    let cfg = folder.cfg();
    let dest = folder.0.join("backups");
    assert!(ops::backup(&cfg, &dest).is_err());
    // A database without our tables is not a backup worth keeping either.
    std::fs::create_dir_all(&cfg.data_dir).unwrap();
    rusqlite::Connection::open(cfg.data_dir.join("marketplace.db"))
        .unwrap()
        .execute_batch("CREATE TABLE other (x)")
        .unwrap();
    assert!(ops::backup(&cfg, &dest).is_err());
    assert_eq!(std::fs::read_dir(&dest).unwrap().count(), 0);
}
