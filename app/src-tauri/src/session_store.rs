//! Where the Spotify and Discord sign-ins live between runs.
//!
//! The tokens go into the encrypted store (secrets.rs). The per-service JSON
//! file in the config folder keeps only the app ID the user pasted, which is
//! not a secret. Versions up to 0.9.23 kept the tokens in that file as plain
//! text; `load_session` moves them over the first time it sees them.

use crate::secrets;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, Runtime};

/// One service's file name and secret key. The keys are in
/// `secrets::RESERVED_KEYS`, so the webview can never read them.
pub struct Slot {
    pub file: &'static str,
    pub key: &'static str,
}

pub const SPOTIFY: Slot = Slot { file: "spotify.json", key: "spotify_session" };
pub const DISCORD: Slot = Slot { file: "discord.json", key: "discord_session" };

pub const UNREADABLE_MESSAGE: &str = "The saved sign-in can't be read on this PC. Please connect again.";

/// Everything about a sign-in that must not be readable on disk.
#[derive(Debug, Serialize, Deserialize, Default, Clone, PartialEq)]
pub struct Session {
    pub access_token: Option<String>,
    pub refresh_token: Option<String>,
    pub expires_at: Option<u64>,
    /// Space-separated OAuth scopes the service actually granted (Discord).
    #[serde(default)]
    pub granted_scopes: Option<String>,
}

impl Session {
    pub fn is_empty(&self) -> bool {
        self.access_token.is_none() && self.refresh_token.is_none()
    }
}

#[derive(Debug, PartialEq)]
pub enum Loaded {
    SignedOut,
    Session(Session),
    /// A sign-in is stored but cannot be decrypted here: the folder came from
    /// another PC or Windows account, or Keychain access was refused.
    Unreadable,
}

fn path<R: Runtime>(app: &AppHandle<R>, slot: &Slot) -> Option<PathBuf> {
    let dir = app.path().app_config_dir().ok()?;
    let _ = fs::create_dir_all(&dir);
    Some(dir.join(slot.file))
}

fn read_json<T: DeserializeOwned>(path: &Path) -> Option<T> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

/// Temp file + rename, so a crash mid-write cannot leave a truncated file.
fn write_client_id(path: &Path, client_id: Option<&str>) -> Result<(), String> {
    let tmp = path.with_extension("json.tmp");
    let body = serde_json::to_vec_pretty(&json!({ "client_id": client_id })).map_err(|e| e.to_string())?;
    let mut f = fs::File::create(&tmp).map_err(|e| format!("create {}: {e}", tmp.display()))?;
    f.write_all(&body).and_then(|_| f.sync_all()).map_err(|e| format!("write {}: {e}", tmp.display()))?;
    drop(f);
    fs::rename(&tmp, path).map_err(|e| format!("rename to {}: {e}", path.display()))
}

pub fn load_client_id<R: Runtime>(app: &AppHandle<R>, slot: &Slot) -> Option<String> {
    let v: Value = read_json(&path(app, slot)?)?;
    v.get("client_id")?.as_str().map(str::to_string)
}

/// May decrypt, and on macOS may wait for a Keychain prompt: never call this
/// on the window thread.
pub fn load_session<R: Runtime>(app: &AppHandle<R>, slot: &Slot) -> Loaded {
    let Some(path) = path(app, slot) else { return Loaded::SignedOut };
    load_from(
        &path,
        || match secrets::secret_get_inner(app, slot.key) {
            Some(v) => Stored::Value(v),
            None if secrets::secret_exists_inner(app, slot.key) => Stored::Unreadable,
            None => Stored::Missing,
        },
        |v| secrets::secret_set_inner(app, slot.key, v),
    )
}

enum Stored {
    Missing,
    Unreadable,
    Value(String),
}

fn load_from(
    path: &Path,
    get: impl Fn() -> Stored,
    set: impl Fn(&str) -> Result<(), String>,
) -> Loaded {
    // Tokens in the file win over the store: this version never leaves any
    // there, so they come from an older one and are the most recent.
    let legacy: Session = read_json(path).unwrap_or_default();
    if !legacy.is_empty() {
        if let Err(e) = migrate(path, &legacy, &get, &set) {
            eprintln!("sign-in kept in {} for now: {e}", path.display());
        }
        return Loaded::Session(legacy);
    }
    match get() {
        Stored::Missing => Loaded::SignedOut,
        Stored::Unreadable => Loaded::Unreadable,
        Stored::Value(v) => match serde_json::from_str::<Session>(&v) {
            Ok(s) if s.is_empty() => Loaded::SignedOut,
            Ok(s) => Loaded::Session(s),
            Err(_) => Loaded::Unreadable,
        },
    }
}

/// Strips the tokens from the file only once they have been read back from the
/// encrypted store, so a failure here never costs the user their sign-in.
fn migrate(
    path: &Path,
    session: &Session,
    get: &impl Fn() -> Stored,
    set: &impl Fn(&str) -> Result<(), String>,
) -> Result<(), String> {
    set(&serde_json::to_string(session).map_err(|e| e.to_string())?)?;
    match get() {
        Stored::Value(v) if serde_json::from_str::<Session>(&v).ok().as_ref() == Some(session) => {}
        _ => return Err("the encrypted copy did not read back".into()),
    }
    let file: Value = read_json(path).unwrap_or_default();
    write_client_id(path, file.get("client_id").and_then(Value::as_str))
}

/// Store a sign-in, or forget it when `session` is empty. The file is rewritten
/// even if the encrypted store fails: by now any tokens in it are obsolete, and
/// the fallback is signing in again next launch, not plain text on disk.
pub fn save<R: Runtime>(app: &AppHandle<R>, slot: &Slot, client_id: Option<&str>, session: &Session) {
    let stored = if session.is_empty() {
        secrets::secret_delete_inner(app, slot.key)
    } else {
        serde_json::to_string(session)
            .map_err(|e| e.to_string())
            .and_then(|v| secrets::secret_set_inner(app, slot.key, &v))
    };
    if let Err(e) = stored {
        eprintln!("{}: encrypted store: {e}", slot.key);
    }
    if let Some(p) = path(app, slot) {
        if let Err(e) = write_client_id(&p, client_id) {
            eprintln!("{}: {e}", slot.file);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    const LEGACY: &str = r#"{"client_id":"id1","access_token":"a","refresh_token":"r","expires_at":5}"#;

    fn temp_file(name: &str, body: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("hub-session-{}-{name}.json", std::process::id()));
        fs::write(&p, body).unwrap();
        p
    }

    fn legacy_session() -> Session {
        Session {
            access_token: Some("a".into()),
            refresh_token: Some("r".into()),
            expires_at: Some(5),
            granted_scopes: None,
        }
    }

    #[test]
    fn plain_text_tokens_move_to_the_store_and_leave_the_file() {
        let p = temp_file("move", LEGACY);
        let store: RefCell<Option<String>> = RefCell::new(None);
        let get = || store.borrow().clone().map_or(Stored::Missing, Stored::Value);
        let set = |v: &str| { *store.borrow_mut() = Some(v.to_string()); Ok(()) };

        assert_eq!(load_from(&p, get, set), Loaded::Session(legacy_session()));
        let left: Value = read_json(&p).unwrap();
        assert_eq!(left, json!({ "client_id": "id1" }));
        // The next launch reads the encrypted copy.
        assert_eq!(load_from(&p, get, set), Loaded::Session(legacy_session()));
        let _ = fs::remove_file(p);
    }

    #[test]
    fn a_failed_move_keeps_the_file_and_the_sign_in() {
        for (name, readable) in [("setfails", false), ("readbackfails", true)] {
            let p = temp_file(name, LEGACY);
            let set = |_: &str| if readable { Ok(()) } else { Err("no store".to_string()) };
            let got = load_from(&p, || Stored::Unreadable, set);
            assert_eq!(got, Loaded::Session(legacy_session()));
            assert_eq!(fs::read_to_string(&p).unwrap(), LEGACY);
            let _ = fs::remove_file(p);
        }
    }

    #[test]
    fn an_undecryptable_sign_in_is_not_the_same_as_none() {
        let p = temp_file("unreadable", r#"{"client_id":"id1"}"#);
        assert_eq!(load_from(&p, || Stored::Unreadable, |_| Ok(())), Loaded::Unreadable);
        assert_eq!(load_from(&p, || Stored::Missing, |_| Ok(())), Loaded::SignedOut);
        let _ = fs::remove_file(p);
    }
}
