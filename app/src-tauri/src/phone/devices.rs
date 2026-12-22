//! Paired phones and their own settings.
//!
//! `<app_data>/phone/devices.json` lists paired phones (no secrets). Each
//! phone's 32-byte session key lives in the OS secret store via `secrets.rs`
//! (DPAPI on Windows, Keychain on macOS) under `phone-device:<id>`, and for a
//! moment after pairing again the one before it under `...:old`. Each phone's
//! settings blob — its profiles, layouts and tile settings — is
//! `<app_data>/phone/devices/<id>/tweaks.json`, the phone's counterpart of the
//! desktop's `tweaks.json`.

use super::crypto::{self, Key};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, Runtime};

static LOCK: parking_lot::Mutex<()> = parking_lot::Mutex::new(());

/// What the owner allows a phone beyond viewing tiles and media control. Off
/// until turned on for that phone in Settings → Phone (see route.rs).
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct Grants {
    /// Send keyboard shortcuts, open links and copy text on the PC.
    pub shortcuts: bool,
    /// Install, edit and remove add-ons, and post to the marketplace.
    pub content: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    pub id: String,
    pub name: String,
    pub created_at: u64,
    #[serde(default)]
    pub last_seen_at: u64,
    #[serde(default)]
    pub grants: Grants,
    /// Goes up when another phone's layout is copied over this one's, so a page
    /// that still has the old layout can tell and cannot save it back.
    #[serde(default)]
    pub layout_rev: u64,
}

pub fn phone_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("app_data_dir: {e}"))?
        .join("phone");
    fs::create_dir_all(&dir).map_err(|e| format!("mkdir {}: {e}", dir.display()))?;
    Ok(dir)
}

/// Device ids are generated here as hex; anything else is refused before it
/// can reach a path join or a secret-store key.
pub fn valid_id(id: &str) -> bool {
    (8..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_hexdigit())
}

fn secret_key(id: &str) -> String {
    format!("phone-device:{id}")
}

fn old_secret_key(id: &str) -> String {
    format!("phone-device:{id}:old")
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("mkdir {}: {e}", parent.display()))?;
    }
    let tmp = path.with_extension("tmp");
    let mut f = fs::File::create(&tmp).map_err(|e| format!("create {}: {e}", tmp.display()))?;
    f.write_all(bytes).map_err(|e| format!("write {}: {e}", tmp.display()))?;
    f.sync_all().map_err(|e| format!("sync {}: {e}", tmp.display()))?;
    drop(f);
    fs::rename(&tmp, path).map_err(|e| format!("rename to {}: {e}", path.display()))
}

fn list_path<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    Ok(phone_dir(app)?.join("devices.json"))
}

pub fn list<R: Runtime>(app: &AppHandle<R>) -> Vec<Device> {
    let Ok(path) = list_path(app) else { return vec![] };
    fs::read(&path)
        .ok()
        .and_then(|b| serde_json::from_slice::<Vec<Device>>(&b).ok())
        .unwrap_or_default()
        .into_iter()
        .filter(|d| valid_id(&d.id))
        .collect()
}

fn save_list<R: Runtime>(app: &AppHandle<R>, devices: &[Device]) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(devices).map_err(|e| e.to_string())?;
    write_atomic(&list_path(app)?, &bytes)
}

/// Create a device and its key. Returns (device, key).
pub fn create<R: Runtime>(app: &AppHandle<R>, name: &str) -> Result<(Device, Key), String> {
    let _g = LOCK.lock();
    let id = hex::encode(rand::random::<[u8; 8]>());
    let key = crypto::random_key();
    crate::secrets::secret_set_inner(app, &secret_key(&id), &crypto::key_to_b64(&key))?;
    let device = Device {
        id,
        name: clean_name(name),
        created_at: now_ms(),
        last_seen_at: 0,
        grants: Grants::default(),
        layout_rev: 0,
    };
    let mut all = list(app);
    all.push(device.clone());
    save_list(app, &all)?;
    Ok((device, key))
}

/// Keys that prove a phone pairing again is this device: its current one, and
/// the one before that when the phone never used the current one (the reply
/// that carried it was lost on the way).
pub fn re_pair_keys<R: Runtime>(app: &AppHandle<R>, id: &str) -> Vec<Key> {
    if !is_paired(app, id) {
        return vec![];
    }
    [secret_key(id), old_secret_key(id)]
        .iter()
        .filter_map(|k| crate::secrets::secret_get_inner(app, k))
        .filter_map(|s| crypto::key_from_b64(&s))
        .collect()
}

/// Give a phone that pairs again a new key; its id, name, permissions and
/// layout stay. `proven` is the key it just showed it holds.
pub fn rotate_key<R: Runtime>(app: &AppHandle<R>, id: &str, proven: &Key) -> Result<(Device, Key), String> {
    let _g = LOCK.lock();
    let device = list(app).into_iter().find(|d| d.id == id).ok_or("This phone is no longer paired")?;
    let key = crypto::random_key();
    crate::secrets::secret_set_inner(app, &old_secret_key(id), &crypto::key_to_b64(proven))?;
    crate::secrets::secret_set_inner(app, &secret_key(id), &crypto::key_to_b64(&key))?;
    Ok((device, key))
}

/// The phone connected with its current key, so the one before it is done.
pub fn forget_old_key<R: Runtime>(app: &AppHandle<R>, id: &str) {
    if crate::secrets::secret_exists_inner(app, &old_secret_key(id)) {
        let _ = crate::secrets::secret_delete_inner(app, &old_secret_key(id));
    }
}

/// Give `to` the profiles, layouts and tile settings of `from`.
pub fn copy_tweaks<R: Runtime>(app: &AppHandle<R>, from: &str, to: &str) -> Result<(), String> {
    if from == to || !is_paired(app, from) {
        return Err("Choose another paired phone".into());
    }
    let v = load_tweaks(app, from)?;
    if v.is_null() {
        return Err("That phone has no saved layout yet".into());
    }
    let _g = LOCK.lock();
    let mut all = list(app);
    let device = all.iter_mut().find(|d| d.id == to).ok_or("This phone is no longer paired")?;
    device.layout_rev += 1;
    // The layout first: a page that connects in between then sees the old
    // revision with the new layout, which only costs it a reload.
    write_tweaks(app, to, &v)?;
    save_list(app, &all)
}

pub fn layout_rev<R: Runtime>(app: &AppHandle<R>, id: &str) -> u64 {
    list(app).iter().find(|d| d.id == id).map_or(0, |d| d.layout_rev)
}

pub fn has_tweaks<R: Runtime>(app: &AppHandle<R>, id: &str) -> bool {
    tweaks_path(app, id).is_ok_and(|p| p.exists())
}

pub fn clean_name(name: &str) -> String {
    let n: String = name
        .chars()
        .filter(|c| !c.is_control())
        .take(48)
        .collect::<String>()
        .trim()
        .to_string();
    if n.is_empty() { "Phone".into() } else { n }
}

pub fn is_paired<R: Runtime>(app: &AppHandle<R>, id: &str) -> bool {
    valid_id(id) && list(app).iter().any(|d| d.id == id)
}

pub fn key<R: Runtime>(app: &AppHandle<R>, id: &str) -> Option<Key> {
    if !is_paired(app, id) {
        return None;
    }
    crate::secrets::secret_get_inner(app, &secret_key(id)).and_then(|s| crypto::key_from_b64(&s))
}

pub fn touch<R: Runtime>(app: &AppHandle<R>, id: &str) {
    let _g = LOCK.lock();
    let mut all = list(app);
    if let Some(d) = all.iter_mut().find(|d| d.id == id) {
        d.last_seen_at = now_ms();
        let _ = save_list(app, &all);
    }
}

/// What this phone may do; nothing extra for a phone that is not paired.
pub fn grants<R: Runtime>(app: &AppHandle<R>, id: &str) -> Grants {
    list(app).into_iter().find(|d| d.id == id).map(|d| d.grants).unwrap_or_default()
}

pub fn set_grants<R: Runtime>(app: &AppHandle<R>, id: &str, grants: Grants) -> Result<(), String> {
    let _g = LOCK.lock();
    let mut all = list(app);
    let device = all.iter_mut().find(|d| d.id == id).ok_or("This phone is no longer paired")?;
    device.grants = grants;
    save_list(app, &all)
}

pub fn rename<R: Runtime>(app: &AppHandle<R>, id: &str, name: &str) -> Result<(), String> {
    let _g = LOCK.lock();
    let mut all = list(app);
    let device = all.iter_mut().find(|d| d.id == id).ok_or("This phone is no longer paired")?;
    device.name = clean_name(name);
    save_list(app, &all)
}

/// Forget a phone: its key, its entry, and its settings.
pub fn revoke<R: Runtime>(app: &AppHandle<R>, id: &str) -> Result<(), String> {
    if !valid_id(id) {
        return Err("invalid device id".into());
    }
    let _g = LOCK.lock();
    let all: Vec<Device> = list(app).into_iter().filter(|d| d.id != id).collect();
    save_list(app, &all)?;
    let _ = crate::secrets::secret_delete_inner(app, &secret_key(id));
    forget_old_key(app, id);
    let dir = phone_dir(app)?.join("devices").join(id);
    if dir.exists() {
        let _ = fs::remove_dir_all(dir);
    }
    Ok(())
}

fn tweaks_path<R: Runtime>(app: &AppHandle<R>, id: &str) -> Result<PathBuf, String> {
    if !valid_id(id) {
        return Err("invalid device id".into());
    }
    Ok(phone_dir(app)?.join("devices").join(id).join("tweaks.json"))
}

pub fn load_tweaks<R: Runtime>(app: &AppHandle<R>, id: &str) -> Result<Value, String> {
    let path = tweaks_path(app, id)?;
    if !path.exists() {
        return Ok(Value::Null);
    }
    let bytes = fs::read(&path).map_err(|e| format!("read {}: {e}", path.display()))?;
    let v: Value = serde_json::from_slice(&bytes).map_err(|e| format!("parse: {e}"))?;
    if !v.is_object() {
        return Err("Saved settings must be a JSON object".into());
    }
    Ok(v)
}

/// Save what a page that connected at `rev` (see `layout_rev`) sent.
pub fn save_tweaks<R: Runtime>(app: &AppHandle<R>, id: &str, value: &Value, rev: u64) -> Result<(), String> {
    if !value.is_object() {
        return Err("Settings must be a JSON object".into());
    }
    let _g = LOCK.lock();
    may_save(&list(app), id, rev)?;
    write_tweaks(app, id, value)
}

fn may_save(paired: &[Device], id: &str, rev: u64) -> Result<(), String> {
    match paired.iter().find(|d| d.id == id) {
        // A removed phone must not bring its settings folder back.
        None => Err("This phone is no longer paired".into()),
        Some(d) if d.layout_rev != rev => Err("The layout of this phone was replaced on the PC".into()),
        Some(_) => Ok(()),
    }
}

/// Call with LOCK held.
fn write_tweaks<R: Runtime>(app: &AppHandle<R>, id: &str, value: &Value) -> Result<(), String> {
    write_atomic(&tweaks_path(app, id)?, serde_json::to_string_pretty(value).unwrap().as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_are_hex_only() {
        assert!(valid_id("0123456789abcdef"));
        assert!(!valid_id("../../etc"));
        assert!(!valid_id("abc"));
        assert!(!valid_id("zzzzzzzzzzzz"));
    }

    #[test]
    fn a_phone_paired_before_permissions_existed_starts_with_none() {
        let d: Device = serde_json::from_str(r#"{"id":"0123456789abcdef","name":"iPhone","createdAt":1}"#).unwrap();
        assert_eq!(d.grants, Grants::default());
        assert!(!d.grants.shortcuts && !d.grants.content);
        assert_eq!(d.layout_rev, 0);
    }

    #[test]
    fn a_page_from_before_a_copy_cannot_save_its_old_layout() {
        let mut d: Device = serde_json::from_str(r#"{"id":"0123456789abcdef","name":"iPhone","createdAt":1}"#).unwrap();
        let id = d.id.clone();
        assert!(may_save(&[d.clone()], &id, 0).is_ok());
        d.layout_rev = 1;
        assert!(may_save(&[d.clone()], &id, 0).unwrap_err().contains("replaced"));
        assert!(may_save(&[d], &id, 1).is_ok());
        assert!(may_save(&[], &id, 0).unwrap_err().contains("no longer paired"));
    }

    #[test]
    fn names_are_cleaned() {
        assert_eq!(clean_name("  Ollie's iPhone \n"), "Ollie's iPhone");
        assert_eq!(clean_name(""), "Phone");
        assert_eq!(clean_name(&"x".repeat(100)).len(), 48);
    }
}
