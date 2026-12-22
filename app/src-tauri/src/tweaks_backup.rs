//! Rolling copies of `tweaks.json` under `<app_data_dir>/backups/`.
//!
//! The settings file is replaced on every save, so without these a bad state
//! that reached the disk was permanent. `before_save` takes a copy at most
//! once a day (and once per app version); the frontend asks for an extra one
//! before an import, a layout reset, a profile deletion or a restore.
//!
//! The file name carries everything the list needs to sort and label a copy:
//! `<unix ms>-<reason>-<app version>.json`. No secrets are involved: tokens
//! live in the separate encrypted store and never reach tweaks.json.

use serde::Serialize;
use serde_json::Value;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Runtime};

use crate::phone::devices::write_atomic;
use crate::tweaks::{tweaks_path, SAVE_LOCK};

const DAY_MS: u64 = 24 * 60 * 60 * 1000;
/// Newest copies kept whatever their age, so a burst of imports is undoable.
const KEEP_RECENT: usize = 10;
const KEEP_DAYS: usize = 7;
const KEEP_WEEKS: usize = 4;
const VERSION: &str = env!("CARGO_PKG_VERSION");
/// Reasons the frontend may ask for. "daily" and "update" are ours alone.
const REQUESTED_REASONS: [&str; 4] = ["import", "reset", "delete", "restore"];

#[derive(Debug, Clone, PartialEq, Eq)]
struct Entry {
    ms: u64,
    reason: String,
    version: String,
}

impl Entry {
    fn id(&self) -> String {
        format!("{}-{}-{}", self.ms, self.reason, self.version)
    }

    /// Strict on purpose: an id arrives from the webview and becomes a path.
    fn parse(id: &str) -> Option<Entry> {
        let mut parts = id.splitn(3, '-');
        let ms = parts.next()?.parse().ok()?;
        let reason = parts.next()?;
        let version = parts.next()?;
        let word = |s: &str, extra: &str| {
            !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || extra.contains(c))
        };
        if !word(reason, "") || !word(version, ".-+") || version.contains("..") {
            return None;
        }
        Some(Entry { ms, reason: reason.into(), version: version.into() })
    }
}

#[derive(Debug, Serialize)]
pub struct ProfileSummary {
    name: String,
    landscape: usize,
    portrait: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupInfo {
    id: String,
    created_at: u64,
    reason: String,
    version: String,
    profiles: Vec<ProfileSummary>,
    todos: usize,
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn file_of(dir: &Path, entry: &Entry) -> PathBuf {
    dir.join(format!("{}.json", entry.id()))
}

/// Newest first. Anything in the folder we did not name is ignored.
fn entries(dir: &Path) -> Vec<Entry> {
    let Ok(read) = fs::read_dir(dir) else { return vec![] };
    let mut found: Vec<Entry> = read
        .filter_map(|f| f.ok()?.file_name().to_str()?.strip_suffix(".json").and_then(Entry::parse))
        .collect();
    found.sort_by(|a, b| b.ms.cmp(&a.ms));
    found
}

/// Whether an ordinary save should copy the current file first, and why.
/// `abs_diff` rather than "newest is old": after a clock correction a copy
/// dated in the future would otherwise suppress backups until time caught up.
fn due(existing: &[Entry], now: u64, version: &str) -> Option<&'static str> {
    if !existing.is_empty() && !existing.iter().any(|e| e.version == version) {
        return Some("update");
    }
    let recent = existing.iter().any(|e| now.abs_diff(e.ms) < DAY_MS);
    (!recent).then_some("daily")
}

/// Which of `existing` (newest first) have aged out.
fn expired(existing: &[Entry]) -> Vec<Entry> {
    let (mut days, mut weeks) = (HashSet::new(), HashSet::new());
    existing
        .iter()
        .enumerate()
        .filter(|(i, e)| {
            // Insert into both sets every time: a copy kept for its day still
            // stands for its week.
            let new_day = days.len() < KEEP_DAYS && days.insert(e.ms / DAY_MS);
            let new_week = weeks.len() < KEEP_WEEKS && weeks.insert(e.ms / (7 * DAY_MS));
            !(*i < KEEP_RECENT || new_day || new_week)
        })
        .map(|(_, e)| e.clone())
        .collect()
}

/// Copy `settings` into `dir`. Returns the id of the copy holding these
/// contents (an existing one when nothing changed), or None when there is no
/// valid settings file to copy: a damaged file must never displace a good copy.
fn snapshot(settings: &Path, dir: &Path, reason: &str, now: u64) -> Result<Option<String>, String> {
    if !settings.exists() {
        return Ok(None);
    }
    let bytes = fs::read(settings).map_err(|e| format!("read {}: {e}", settings.display()))?;
    if !serde_json::from_slice::<Value>(&bytes).is_ok_and(|v| v.is_object()) {
        return Ok(None);
    }
    let existing = entries(dir);
    if let Some(newest) = existing.first() {
        if fs::read(file_of(dir, newest)).is_ok_and(|b| b == bytes) {
            return Ok(Some(newest.id()));
        }
    }
    let entry = Entry { ms: now, reason: reason.into(), version: VERSION.into() };
    write_atomic(&file_of(dir, &entry), &bytes)?;
    for old in expired(&entries(dir)) {
        let _ = fs::remove_file(file_of(dir, &old));
    }
    Ok(Some(entry.id()))
}

fn backups_dir(settings: &Path) -> PathBuf {
    settings.with_file_name("backups")
}

/// Called by `tweaks_save` with SAVE_LOCK held, just before it replaces the
/// file. Never fails the save: losing today's copy beats losing the edit.
pub fn before_save(settings: &Path) {
    let dir = backups_dir(settings);
    let now = now_ms();
    if let Some(reason) = due(&entries(&dir), now, VERSION) {
        if let Err(e) = snapshot(settings, &dir, reason, now) {
            eprintln!("[tweaks] automatic backup failed: {e}");
        }
    }
}

fn summarize(entry: &Entry, value: &Value) -> BackupInfo {
    let count = |p: &Value, which: &str| p[which]["tiles"].as_array().map_or(0, Vec::len);
    BackupInfo {
        id: entry.id(),
        created_at: entry.ms,
        reason: entry.reason.clone(),
        version: entry.version.clone(),
        profiles: value["profiles"].as_array().map_or_else(Vec::new, |all| {
            all.iter()
                .map(|p| ProfileSummary {
                    name: p["name"].as_str().unwrap_or("Untitled").to_string(),
                    landscape: count(p, "landscape"),
                    portrait: count(p, "portrait"),
                })
                .collect()
        }),
        todos: value["todos"].as_array().map_or(0, Vec::len),
    }
}

fn read_backup(dir: &Path, id: &str) -> Result<Value, String> {
    let entry = Entry::parse(id).ok_or("Unknown backup")?;
    let path = file_of(dir, &entry);
    let bytes = fs::read(&path).map_err(|e| format!("read {}: {e}", path.display()))?;
    let value: Value =
        serde_json::from_slice(&bytes).map_err(|e| format!("parse {}: {e}", path.display()))?;
    if !value.is_object() {
        return Err("This backup does not contain settings".into());
    }
    Ok(value)
}

#[tauri::command]
pub async fn tweaks_backup_create<R: Runtime>(
    app: AppHandle<R>,
    reason: String,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if !REQUESTED_REASONS.contains(&reason.as_str()) {
            return Err("Unknown backup reason".to_string());
        }
        let _guard = SAVE_LOCK.lock();
        let path = tweaks_path(&app)?;
        snapshot(&path, &backups_dir(&path), &reason, now_ms())
    })
    .await
    .map_err(|e| format!("tweaks_backup_create worker failed: {e}"))?
}

/// Newest first; a copy that cannot be read back is left out.
#[tauri::command]
pub async fn tweaks_backups_list<R: Runtime>(app: AppHandle<R>) -> Result<Vec<BackupInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = backups_dir(&tweaks_path(&app)?);
        Ok(entries(&dir)
            .iter()
            .filter_map(|e| Some(summarize(e, &read_backup(&dir, &e.id()).ok()?)))
            .collect())
    })
    .await
    .map_err(|e| format!("tweaks_backups_list worker failed: {e}"))?
}

/// The contents of one copy. Restoring is the frontend's job: it owns the live
/// state, and would save over a file changed underneath it.
#[tauri::command]
pub async fn tweaks_backup_read<R: Runtime>(app: AppHandle<R>, id: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        read_backup(&backups_dir(&tweaks_path(&app)?), &id)
    })
    .await
    .map_err(|e| format!("tweaks_backup_read worker failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(ms: u64, version: &str) -> Entry {
        Entry { ms, reason: "daily".into(), version: version.into() }
    }

    struct Temp(PathBuf);
    impl Temp {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("hub-backup-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            Temp(dir)
        }
        fn settings(&self) -> PathBuf { self.0.join("tweaks.json") }
        fn backups(&self) -> PathBuf { backups_dir(&self.settings()) }
    }
    impl Drop for Temp {
        fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); }
    }

    #[test]
    fn ids_round_trip_and_reject_paths() {
        let e = Entry { ms: 17, reason: "import".into(), version: "1.0.0-beta.2".into() };
        assert_eq!(Entry::parse(&e.id()), Some(e));
        for bad in ["", "x-daily-1", "1-daily", "1-daily-../../tweaks", "1-daily-a/b", "1-da\\ily-1", "1-daily-..", "../1-daily-1"] {
            assert_eq!(Entry::parse(bad), None, "{bad}");
        }
    }

    #[test]
    fn due_once_a_day_and_once_per_version() {
        let now = 100 * DAY_MS;
        assert_eq!(due(&[], now, "2"), Some("daily"));
        assert_eq!(due(&[entry(now - 1000, "2")], now, "2"), None);
        assert_eq!(due(&[entry(now - DAY_MS, "2")], now, "2"), Some("daily"));
        assert_eq!(due(&[entry(now - 1000, "1")], now, "2"), Some("update"));
        // A copy dated far in the future must neither block nor repeat.
        assert_eq!(due(&[entry(now + 90 * DAY_MS, "2")], now, "2"), Some("daily"));
        assert_eq!(due(&[entry(now + 90 * DAY_MS, "2"), entry(now, "2")], now + 5, "2"), None);
    }

    #[test]
    fn retention_keeps_recent_daily_and_weekly_copies() {
        // Two a day for 60 days, newest first.
        let base = 20_000 * DAY_MS;
        let all: Vec<Entry> = (0..120).map(|i| entry(base - i * DAY_MS / 2, "1")).collect();
        let gone = expired(&all);
        let kept: Vec<&Entry> = all.iter().filter(|e| !gone.contains(e)).collect();
        assert!(all[..KEEP_RECENT].iter().all(|e| kept.contains(&e)));
        let days: HashSet<u64> = kept.iter().map(|e| e.ms / DAY_MS).collect();
        let weeks: HashSet<u64> = kept.iter().map(|e| e.ms / (7 * DAY_MS)).collect();
        assert!(days.len() >= KEEP_DAYS);
        assert_eq!(weeks.len(), KEEP_WEEKS);
        assert!(kept.len() <= KEEP_RECENT + KEEP_DAYS + KEEP_WEEKS);
    }

    #[test]
    fn snapshot_copies_valid_settings_once_and_skips_damage() {
        let t = Temp::new("snapshot");
        assert_eq!(snapshot(&t.settings(), &t.backups(), "import", 1), Ok(None));
        fs::write(t.settings(), br#"{"profiles":[{"name":"Work","landscape":{"tiles":[1,2]}}],"todos":[1]}"#).unwrap();
        let id = snapshot(&t.settings(), &t.backups(), "import", 5).unwrap().unwrap();
        // Unchanged contents reuse the same copy.
        assert_eq!(snapshot(&t.settings(), &t.backups(), "reset", 9), Ok(Some(id.clone())));
        assert_eq!(entries(&t.backups()).len(), 1);
        let info = summarize(&Entry::parse(&id).unwrap(), &read_backup(&t.backups(), &id).unwrap());
        assert_eq!((info.reason.as_str(), info.todos), ("import", 1));
        assert_eq!((info.profiles[0].name.as_str(), info.profiles[0].landscape, info.profiles[0].portrait), ("Work", 2, 0));
        for damaged in ["{\"profiles\":", "[1]", ""] {
            fs::write(t.settings(), damaged).unwrap();
            assert_eq!(snapshot(&t.settings(), &t.backups(), "daily", 20), Ok(None));
        }
        assert_eq!(entries(&t.backups()).len(), 1);
    }
}
