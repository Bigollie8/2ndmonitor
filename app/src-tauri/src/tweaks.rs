//! Durable tweaks store. Frontend `useTweaks` reads/writes a single JSON blob
//! kept at `<app_data_dir>/tweaks.json`. Writes are atomic: temp file + rename.

use serde::Serialize;
use serde_json::Value;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_dialog::DialogExt;

// useTweaks preserves save order; this also protects the temp file from other callers.
pub(crate) static SAVE_LOCK: parking_lot::Mutex<()> = parking_lot::Mutex::new(());

pub(crate) fn tweaks_path<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("app_data_dir: {e}"))?;
    fs::create_dir_all(&dir).map_err(|e| format!("mkdir {}: {e}", dir.display()))?;
    Ok(dir.join("tweaks.json"))
}

/// Why the settings file could not be loaded. The frontend offers different
/// ways out: a damaged file stays damaged however often it is re-read, while a
/// file that is merely locked usually opens a moment later.
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum LoadError {
    Corrupt { path: String, reason: String },
    Io { path: String, reason: String },
}

#[tauri::command]
pub async fn tweaks_load<R: Runtime>(app: AppHandle<R>) -> Result<Option<Value>, LoadError> {
    let io = |reason: String| LoadError::Io { path: String::new(), reason };
    tauri::async_runtime::spawn_blocking(move || read_settings(&tweaks_path(&app).map_err(io)?))
        .await
        .map_err(|e| io(format!("tweaks_load worker failed: {e}")))?
}

/// One on/off setting, for decisions made before the frontend is running.
/// False when it is missing or the file cannot be read.
pub(crate) fn saved_flag<R: Runtime>(app: &AppHandle<R>, key: &str) -> bool {
    tweaks_path(app)
        .ok()
        .and_then(|path| read_settings(&path).ok().flatten())
        .is_some_and(|v| v.get(key) == Some(&Value::Bool(true)))
}

fn read_settings(path: &Path) -> Result<Option<Value>, LoadError> {
    let shown = path.display().to_string();
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(LoadError::Io { path: shown, reason: e.to_string() }),
    };
    match serde_json::from_slice::<Value>(&bytes) {
        Ok(value) if value.is_object() => Ok(Some(value)),
        Ok(_) => Err(LoadError::Corrupt { path: shown, reason: "not a settings object".into() }),
        Err(e) => Err(LoadError::Corrupt { path: shown, reason: e.to_string() }),
    }
}

/// Rename a damaged settings file out of the way so a recovery can write a new
/// one. Refuses to touch a file that reads fine: the damage may have been
/// repaired by hand since the app looked. `rejected` lifts that: the file is
/// valid JSON, but the frontend has just checked that it cannot use the contents.
#[tauri::command]
pub async fn tweaks_set_aside_damaged<R: Runtime>(app: AppHandle<R>, rejected: bool) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = SAVE_LOCK.lock();
        set_aside_damaged(&tweaks_path(&app)?, rejected)
    })
    .await
    .map_err(|e| format!("tweaks_set_aside_damaged worker failed: {e}"))?
}

fn set_aside_damaged(path: &Path, rejected: bool) -> Result<Option<String>, String> {
    match read_settings(path) {
        Ok(None) => Ok(None),
        Ok(Some(_)) if !rejected => Err("The settings file can be read again. Press Retry to load it.".into()),
        Err(LoadError::Io { reason, .. }) => Err(format!("The settings file is not accessible: {reason}")),
        Ok(Some(_)) | Err(LoadError::Corrupt { .. }) => {
            let secs = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            let kept = path.with_file_name(format!("tweaks.corrupt-{secs}.json"));
            fs::rename(path, &kept).map_err(|e| format!("rename to {}: {e}", kept.display()))?;
            Ok(Some(kept.display().to_string()))
        }
    }
}

/// Show the folder holding tweaks.json (and its backups) in the file manager.
#[tauri::command]
pub async fn tweaks_open_folder<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = tweaks_path(&app)?;
        let dir = path.parent().ok_or("settings folder unavailable")?;
        #[cfg(windows)]
        let opener = "explorer";
        #[cfg(target_os = "macos")]
        let opener = "open";
        #[cfg(all(not(windows), not(target_os = "macos")))]
        let opener = "xdg-open";
        std::process::Command::new(opener)
            .arg(dir)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("open {}: {e}", dir.display()))
    })
    .await
    .map_err(|e| format!("tweaks_open_folder worker failed: {e}"))?
}

#[tauri::command]
pub async fn tweaks_save<R: Runtime>(app: AppHandle<R>, value: Value) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || tweaks_save_blocking(app, value))
        .await
        .map_err(|e| format!("tweaks_save worker failed: {e}"))?
}

fn tweaks_save_blocking<R: Runtime>(app: AppHandle<R>, value: Value) -> Result<(), String> {
    let _guard = SAVE_LOCK.lock();
    let path = tweaks_path(&app)?;
    crate::tweaks_backup::before_save(&path);
    let tmp = path.with_extension("json.tmp");
    let mut f = fs::File::create(&tmp).map_err(|e| format!("create {}: {e}", tmp.display()))?;
    f.write_all(serde_json::to_string_pretty(&value).unwrap().as_bytes())
        .map_err(|e| format!("write {}: {e}", tmp.display()))?;
    f.sync_all().map_err(|e| format!("sync {}: {e}", tmp.display()))?;
    drop(f);
    fs::rename(&tmp, &path).map_err(|e| format!("rename to {}: {e}", path.display()))?;
    Ok(())
}

/// Save-dialog + write. `json` is a frontend-provided JSON string,
/// pretty-printed here so hand-editing the exported file is pleasant.
/// `file_name` overrides the dialog's default name — settings export omits
/// it (keeps "2ndmonitor-settings.json"); profile export (0.7.1 §3) passes
/// "<profile>.2ndmonitor-profile.json".
#[tauri::command]
pub async fn tweaks_export<R: Runtime>(
    app: AppHandle<R>,
    json: String,
    file_name: Option<String>,
) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || tweaks_export_blocking(app, json, file_name))
        .await
        .map_err(|e| format!("tweaks_export worker failed: {e}"))?
}

fn tweaks_export_blocking<R: Runtime>(
    app: AppHandle<R>,
    json: String,
    file_name: Option<String>,
) -> Result<bool, String> {
    let value: Value = serde_json::from_str(&json).map_err(|e| format!("bad json: {e}"))?;
    let Some(path) = app
        .dialog()
        .file()
        .set_file_name(file_name.as_deref().unwrap_or("2ndmonitor-settings.json"))
        .add_filter("JSON", &["json"])
        .blocking_save_file()
        .and_then(|p| p.into_path().ok())
    else {
        return Ok(false);
    };
    fs::write(&path, serde_json::to_string_pretty(&value).unwrap())
        .map_err(|e| format!("write {}: {e}", path.display()))?;
    Ok(true)
}

/// Shows a blocking native error dialog. Used so a bad import file is never a
/// silent no-op — the user sees exactly why nothing changed.
fn show_import_error<R: Runtime>(app: &AppHandle<R>, message: String) {
    app.dialog()
        .message(message)
        .title("Import failed")
        .kind(tauri_plugin_dialog::MessageDialogKind::Error)
        .blocking_show();
}

#[tauri::command]
pub async fn tweaks_import<R: Runtime>(app: AppHandle<R>) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || tweaks_import_blocking(app))
        .await
        .map_err(|e| format!("tweaks_import worker failed: {e}"))?
}

fn tweaks_import_blocking<R: Runtime>(app: AppHandle<R>) -> Result<Option<String>, String> {
    let Some(path) = app
        .dialog()
        .file()
        .add_filter("JSON", &["json"])
        .blocking_pick_file()
        .and_then(|p| p.into_path().ok())
    else {
        return Ok(None);
    };
    let text = match fs::read_to_string(&path) {
        Ok(text) => text,
        Err(e) => {
            show_import_error(&app, format!("Could not read {}:\n{e}", path.display()));
            return Ok(None);
        }
    };
    // Parse to validate early — a clear error beats a silent no-op merge.
    let value: Value = match serde_json::from_str(&text) {
        Ok(v) => v,
        Err(e) => {
            show_import_error(&app, format!("{} is not valid JSON:\n{e}", path.display()));
            return Ok(None);
        }
    };
    // Arrays/primitives would otherwise reach the frontend's mergeTweaks and
    // (via object-spread of a non-object) silently corrupt state — reject here
    // with a visible dialog instead of relying solely on the frontend guard.
    if !value.is_object() {
        show_import_error(
            &app,
            format!("{} does not contain a settings object.", path.display()),
        );
        return Ok(None);
    }
    Ok(Some(text))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn load_tells_missing_damaged_and_unreadable_apart() {
        let dir = std::env::temp_dir().join(format!("hub-tweaks-load-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("tweaks.json");
        assert_eq!(read_settings(&path), Ok(None));
        assert_eq!(set_aside_damaged(&path, false), Ok(None));
        assert_eq!(set_aside_damaged(&path, true), Ok(None));

        fs::write(&path, "{}").unwrap();
        assert!(matches!(read_settings(&path), Ok(Some(_))));
        // A healthy file is never moved.
        assert!(set_aside_damaged(&path, false).is_err());
        assert!(path.exists());
        // Unless the frontend could not use what it says.
        fs::write(&path, r#"{"profiles":[null]}"#).unwrap();
        let kept = set_aside_damaged(&path, true).unwrap().unwrap();
        assert!(!path.exists());
        assert_eq!(fs::read_to_string(&kept).unwrap(), r#"{"profiles":[null]}"#);
        fs::remove_file(kept).unwrap();

        for damaged in ["", "{\"a\":", "[1]"] {
            fs::write(&path, damaged).unwrap();
            assert!(matches!(read_settings(&path), Err(LoadError::Corrupt { .. })), "{damaged}");
        }
        let kept = set_aside_damaged(&path, false).unwrap().unwrap();
        assert!(!path.exists());
        assert_eq!(fs::read_to_string(kept).unwrap(), "[1]");

        // A directory in its place cannot be read, but is not damage.
        fs::create_dir(&path).unwrap();
        assert!(matches!(read_settings(&path), Err(LoadError::Io { .. })));
        assert!(set_aside_damaged(&path, false).is_err());
        assert!(set_aside_damaged(&path, true).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn load_errors_reach_the_frontend_as_tagged_objects() {
        let e = LoadError::Corrupt { path: "p".into(), reason: "r".into() };
        assert_eq!(serde_json::to_value(e).unwrap(), serde_json::json!({ "kind": "corrupt", "path": "p", "reason": "r" }));
    }
}
