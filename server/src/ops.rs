//! What the binary does besides serving: set up a data folder, open an
//! existing one, and copy the database somewhere safe while it is in use.

use crate::state::Config;
use rusqlite::{Connection, OpenFlags};
use std::path::{Path, PathBuf};

fn db_path(cfg: &Config) -> PathBuf {
    cfg.data_dir.join("marketplace.db")
}

/// `hub-marketplace init`: make whatever is missing and leave the rest alone.
/// With only a rescued signing.key in the folder it adds an empty database.
pub fn init(cfg: &Config) -> Result<[u8; 32], String> {
    std::fs::create_dir_all(&cfg.data_dir)
        .map_err(|e| format!("cannot create {}: {e}", cfg.data_dir.display()))?;
    let seed = crate::keys::create(&cfg.data_dir, cfg.expected_pubkey.as_deref())?;
    let conn = Connection::open(db_path(cfg)).map_err(|e| format!("cannot open the database: {e}"))?;
    crate::db::init(&conn);
    Ok(seed)
}

/// Open what `init` made, and refuse to make anything: a missing database
/// means the wrong folder, and an empty store would hide that.
pub fn open(cfg: &Config) -> Result<(Connection, [u8; 32]), String> {
    let seed = crate::keys::load(&cfg.data_dir, cfg.expected_pubkey.as_deref())?;
    let path = db_path(cfg);
    let conn = Connection::open_with_flags(&path, OpenFlags::default() - OpenFlags::SQLITE_OPEN_CREATE)
        .map_err(|e| {
            format!(
                "cannot open {} ({e}). Restore it from a backup, or run `hub-marketplace init` for \
                 an empty store.",
                path.display()
            )
        })?;
    Ok((conn, seed))
}

/// `hub-marketplace backup <folder>`: a complete copy of the database, taken
/// while the server runs. Copying the file by hand misses whatever is still
/// in the write-ahead log. The copy is checked before it gets its final name,
/// so a file called marketplace-*.db is always a good one.
///
/// The signing key is deliberately not in it. It never changes, so it belongs
/// in a password manager once, not in every copy.
pub fn backup(cfg: &Config, dest: &Path) -> Result<(PathBuf, i64), String> {
    std::fs::create_dir_all(dest).map_err(|e| format!("cannot create {}: {e}", dest.display()))?;
    let src = Connection::open_with_flags(db_path(cfg), OpenFlags::default() - OpenFlags::SQLITE_OPEN_CREATE)
        .map_err(|e| format!("cannot open {}: {e}", db_path(cfg).display()))?;
    let stamp: String = src
        .query_row("SELECT strftime('%Y%m%d-%H%M%S', 'now')", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    let partial = dest.join(format!("marketplace-{stamp}.partial"));
    let done = dest.join(format!("marketplace-{stamp}.db"));

    // Holds email addresses and password hashes. SQLite accepts an existing
    // empty file as the target, and keeps the permissions it finds.
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(&partial).map_err(|e| format!("cannot write {}: {e}", partial.display()))?;

    let checked = (|| {
        let target = partial.to_str().ok_or("the backup folder's name is not readable text")?;
        src.execute("VACUUM INTO ?1", [target]).map_err(|e| format!("copying the database: {e}"))?;
        verify(&partial)
    })();
    match checked {
        Ok(bundles) => {
            std::fs::rename(&partial, &done).map_err(|e| e.to_string())?;
            Ok((done, bundles))
        }
        Err(e) => {
            let _ = std::fs::remove_file(&partial);
            Err(e)
        }
    }
}

/// Is this file a whole marketplace database? Answers with how many bundles
/// are on its shelf.
fn verify(file: &Path) -> Result<i64, String> {
    let copy = Connection::open_with_flags(file, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| format!("the copy cannot be opened: {e}"))?;
    let verdict: String = copy
        .query_row("PRAGMA integrity_check", [], |r| r.get(0))
        .map_err(|e| format!("checking the copy: {e}"))?;
    if verdict != "ok" {
        return Err(format!("the copy is damaged: {verdict}"));
    }
    copy.query_row("SELECT COUNT(*) FROM bundles WHERE status = 'approved'", [], |r| r.get(0))
        .map_err(|e| format!("reading the copy: {e}"))
}
