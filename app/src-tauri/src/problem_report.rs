//! The facts about this PC that go into a problem report.
//!
//! Nothing here is sent anywhere. The page turns it into text
//! (src/state/problemReport.ts), shows all of it, and the user copies or saves
//! what they see.

use serde::Serialize;
use tauri::{AppHandle, Runtime};
use tauri_plugin_dialog::DialogExt;

const LOG_LINES: usize = 100;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Diagnostics {
    app_version: &'static str,
    os: String,
    webview: Option<String>,
    gpus: Vec<Gpu>,
    monitors: Vec<Monitor>,
    /// Crash dumps the system kept for this app: how many, and the newest name.
    /// They hold a copy of the app's memory, so they are mentioned, not attached.
    dumps: usize,
    newest_dump: Option<String>,
    log: String,
}

#[derive(Debug, Serialize)]
struct Monitor {
    width: u32,
    height: u32,
    scale: f64,
}

#[derive(Debug, Serialize, serde::Deserialize)]
#[serde(rename_all(deserialize = "PascalCase", serialize = "camelCase"))]
struct Gpu {
    name: Option<String>,
    driver_version: Option<String>,
}

fn last_lines(text: &str, count: usize) -> String {
    let lines: Vec<&str> = text.lines().collect();
    lines[lines.len().saturating_sub(count)..].join("\n")
}

/// On a thread of its own with a deadline: a stuck WMI service must not leave
/// someone waiting for the report about the problem it causes.
#[cfg(windows)]
fn gpus() -> Vec<Gpu> {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let found = wmi::COMLibrary::new()
            .and_then(wmi::WMIConnection::new)
            .and_then(|c| c.raw_query::<Gpu>("SELECT Name, DriverVersion FROM Win32_VideoController"));
        let _ = tx.send(found.unwrap_or_default());
    });
    rx.recv_timeout(std::time::Duration::from_secs(3)).unwrap_or_default()
}

#[cfg(not(windows))]
fn gpus() -> Vec<Gpu> {
    Vec::new()
}

/// Where Windows (once the user has turned it on) and macOS keep crash dumps.
fn dumps() -> (usize, Option<String>) {
    #[cfg(windows)]
    let dir = std::env::var_os("LOCALAPPDATA").map(|d| std::path::PathBuf::from(d).join("CrashDumps"));
    #[cfg(not(windows))]
    let dir = std::env::var_os("HOME").map(|d| std::path::PathBuf::from(d).join("Library/Logs/DiagnosticReports"));
    let exe = std::env::current_exe().ok();
    let (Some(dir), Some(stem)) = (dir, exe.as_ref().and_then(|e| e.file_stem()).and_then(|s| s.to_str())) else {
        return (0, None);
    };
    let mut found: Vec<_> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|f| {
            let name = f.file_name().into_string().ok()?;
            name.starts_with(stem).then_some((f.metadata().ok()?.modified().ok()?, name))
        })
        .collect();
    found.sort();
    (found.len(), found.pop().map(|(_, name)| name))
}

#[tauri::command]
pub async fn problem_report_info<R: Runtime>(app: AppHandle<R>) -> Result<Diagnostics, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let monitors = app
            .available_monitors()
            .unwrap_or_default()
            .iter()
            .map(|m| Monitor { width: m.size().width, height: m.size().height, scale: m.scale_factor() })
            .collect();
        let (dumps, newest_dump) = dumps();
        Diagnostics {
            app_version: env!("CARGO_PKG_VERSION"),
            os: format!(
                "{} ({}, {})",
                sysinfo::System::long_os_version().unwrap_or_else(|| std::env::consts::OS.into()),
                sysinfo::System::kernel_version().unwrap_or_default(),
                std::env::consts::ARCH,
            ),
            webview: tauri::webview_version().ok(),
            gpus: gpus(),
            monitors,
            dumps,
            newest_dump,
            log: last_lines(&crate::crash_log::read(&app), LOG_LINES),
        }
    })
    .await
    .map_err(|e| format!("problem_report_info worker failed: {e}"))
}

/// Save the report where the user picks. False when they cancel.
#[tauri::command]
pub async fn problem_report_save<R: Runtime>(app: AppHandle<R>, text: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = app.dialog().file().set_file_name("2ndmonitor-report.txt").add_filter("Text", &["txt"]);
        if let Ok(desktop) = tauri::Manager::path(&app).desktop_dir() {
            dialog = dialog.set_directory(desktop);
        }
        let Some(path) = dialog.blocking_save_file().and_then(|p| p.into_path().ok()) else {
            return Ok(false);
        };
        std::fs::write(&path, text).map_err(|e| format!("write {}: {e}", path.display()))?;
        Ok(true)
    })
    .await
    .map_err(|e| format!("problem_report_save worker failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_log_is_cut_to_its_newest_lines() {
        assert_eq!(last_lines("a\nb\nc\n", 2), "b\nc");
        assert_eq!(last_lines("a", 2), "a");
        assert_eq!(last_lines("", 2), "");
    }

    #[test]
    fn a_video_controller_row_reads_with_missing_fields() {
        let gpu: Gpu = serde_json::from_str(r#"{"Name":"RTX","DriverVersion":null}"#).unwrap();
        assert_eq!(serde_json::to_string(&gpu).unwrap(), r#"{"name":"RTX","driverVersion":null}"#);
    }
}
