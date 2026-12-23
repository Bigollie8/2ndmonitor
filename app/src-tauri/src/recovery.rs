//! Did the last run end properly, and should this one start in safe mode?
//!
//! `<app_data_dir>/session.json` describes the current run. It says
//! `clean: false` until the event loop exits, so finding it like that at the
//! next start means the last run crashed, was killed or lost power. The panic
//! hook cannot tell us this: the crashes users reported were Windows
//! fail-fasts, which never reach it.
//!
//! Two runs in a row that ended that way within `SETTLED_AFTER` of starting
//! put the next one in safe mode: the native workers most likely to be at
//! fault are not started (lib.rs) and the page shows paused cards instead of
//! visualizers and add-ons (src/state/recovery.ts). Safe mode is a property of
//! the run; it is never written to tweaks.json.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::Duration;
use tauri::{AppHandle, Manager, Runtime};

/// A run that lasted this long did not crash because of what it loads at start.
const SETTLED_AFTER: Duration = Duration::from_secs(120);
/// Early crashes in a row that turn safe mode on.
const CRASH_LIMIT: u32 = 2;
/// Asks for safe mode from a shortcut or terminal.
pub const SAFE_MODE_ARG: &str = "--safe-mode";
/// Developers kill the app all day, and share this folder with the installed one.
const FILE_NAME: &str = if cfg!(debug_assertions) { "session-dev.json" } else { "session.json" };

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Safe,
    Normal,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Session {
    version: String,
    pid: u32,
    /// Unix seconds.
    started_at: u64,
    clean: bool,
    /// The run outlived `SETTLED_AFTER`.
    settled: bool,
    /// Early crashes in a row before this run.
    early_crashes: u32,
    safe_mode: bool,
    /// How the user asked the next run to start. Good for one start.
    next: Option<Mode>,
}

/// How this run started. The page asks for it before it mounts anything.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Boot {
    pub safe_mode: bool,
    /// Safe mode was our decision, after repeated crashes.
    pub automatic: bool,
    /// The previous run did not end properly.
    pub unclean: bool,
}

static BOOT: OnceLock<Boot> = OnceLock::new();
static SESSION: parking_lot::Mutex<Option<(PathBuf, Session)>> = parking_lot::Mutex::new(None);

/// What `prev` says about this start, and how many early crashes led here.
fn decide(prev: Option<&Session>, safe_arg: bool) -> (Boot, u32) {
    let early_crashes = match prev {
        // Leaving safe mode keeps one strike, so whatever crashed the app
        // before does not get two more tries. A safe run that was killed after
        // it settled counts as left.
        Some(p) if p.safe_mode && (p.clean || p.settled) => p.early_crashes.min(CRASH_LIMIT - 1),
        Some(p) if !p.clean && !p.settled => p.early_crashes + 1,
        _ => 0,
    };
    let crashing = early_crashes >= CRASH_LIMIT;
    let safe_mode = match prev.and_then(|p| p.next) {
        Some(mode) => mode == Mode::Safe,
        None => crashing || safe_arg,
    };
    let boot = Boot {
        safe_mode,
        automatic: safe_mode && crashing,
        unclean: prev.is_some_and(|p| !p.clean),
    };
    (boot, early_crashes)
}

/// Change the record of this run and write it. Best effort: without the file
/// the app works as it did before there was one.
fn update(change: impl FnOnce(&mut Session)) {
    if let Some((path, session)) = SESSION.lock().as_mut() {
        change(session);
        let saved = serde_json::to_vec(session)
            .map_err(|e| e.to_string())
            .and_then(|bytes| crate::phone::devices::write_atomic(path, &bytes));
        if let Err(e) = saved {
            eprintln!("[recovery] {e}");
        }
    }
}

fn start<R: Runtime>(app: &AppHandle<R>) -> Boot {
    let Ok(dir) = app.path().app_data_dir() else { return Boot::default() };
    let path = dir.join(FILE_NAME);
    let mut prev: Option<Session> =
        std::fs::read(&path).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok());
    if cfg!(debug_assertions) {
        if let Some(p) = &mut prev {
            p.clean = true;
        }
    }
    let (boot, early_crashes) = decide(prev.as_ref(), std::env::args().any(|a| a == SAFE_MODE_ARG));
    let started_at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    *SESSION.lock() = Some((path, Session::default()));
    update(|s| {
        *s = Session {
            version: env!("CARGO_PKG_VERSION").into(),
            pid: std::process::id(),
            started_at,
            early_crashes,
            safe_mode: boot.safe_mode,
            ..Session::default()
        }
    });
    if boot.unclean || boot.safe_mode {
        crate::crash_log::record(
            app,
            &format!("last run ended properly={} early crashes={early_crashes} safe mode={}", !boot.unclean, boot.safe_mode),
        );
    }
    std::thread::spawn(|| {
        std::thread::sleep(SETTLED_AFTER);
        update(|s| s.settled = true);
    });
    boot
}

/// How this run started. The first caller does the work, because the page can
/// ask before `setup` gets here.
pub fn boot<R: Runtime>(app: &AppHandle<R>) -> Boot {
    *BOOT.get_or_init(|| start(app))
}

/// Restart, into safe mode or out of it. Works without a living page.
pub fn restart<R: Runtime>(app: &AppHandle<R>, safe: bool) {
    crate::main_window::show_next_launch(app);
    update(|s| s.next = Some(if safe { Mode::Safe } else { Mode::Normal }));
    // Not `restart()`: on the main thread that skips RunEvent::Exit, which
    // marks this run clean and frees the single-instance lock.
    app.request_restart();
}

#[tauri::command]
pub async fn recovery_status<R: Runtime>(app: AppHandle<R>) -> Result<Boot, String> {
    tauri::async_runtime::spawn_blocking(move || boot(&app))
        .await
        .map_err(|e| format!("recovery_status worker failed: {e}"))
}

#[tauri::command]
pub async fn recovery_restart<R: Runtime>(app: AppHandle<R>, safe: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || restart(&app, safe))
        .await
        .map_err(|e| format!("recovery_restart worker failed: {e}"))
}

/// The Windows updater ends the process itself, without RunEvent::Exit, so
/// the page announces it first, and takes it back if the install fails.
#[tauri::command]
pub async fn recovery_installing_update(active: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || update(|s| s.clean = active))
        .await
        .map_err(|e| format!("recovery_installing_update worker failed: {e}"))
}

/// Marks the run clean when the event loop ends. Quitting, restarting and
/// Windows signing out or shutting down all get here.
pub fn plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("recovery")
        .on_event(|_, event| {
            if let tauri::RunEvent::Exit = event {
                update(|s| s.clean = true);
            }
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Start a run after `prev` and say how it ended.
    fn run(prev: Option<&Session>, clean: bool, settled: bool) -> (Boot, Session) {
        let (boot, early_crashes) = decide(prev, false);
        (boot, Session { clean, settled, early_crashes, safe_mode: boot.safe_mode, ..Session::default() })
    }

    #[test]
    fn two_early_crashes_in_a_row_turn_safe_mode_on() {
        let (boot, first) = run(None, false, false);
        assert_eq!(boot, Boot::default());
        let (boot, second) = run(Some(&first), false, false);
        assert_eq!(boot, Boot { unclean: true, ..Boot::default() });
        let (boot, third) = run(Some(&second), false, false);
        assert_eq!(boot, Boot { safe_mode: true, automatic: true, unclean: true });
        // Crashing in safe mode as well does not leave it.
        assert!(decide(Some(&third), false).0.safe_mode);
    }

    #[test]
    fn a_clean_or_long_run_starts_the_count_again() {
        let (_, crashed) = run(None, false, false);
        let (_, clean) = run(Some(&crashed), true, false);
        assert_eq!(decide(Some(&clean), false), (Boot::default(), 0));
        // A crash after hours of use is reported, but is not a start-up loop.
        let (_, late) = run(Some(&crashed), false, true);
        assert_eq!(decide(Some(&late), false), (Boot { unclean: true, ..Boot::default() }, 0));
    }

    #[test]
    fn leaving_safe_mode_is_tried_once() {
        let safe = Session { clean: true, safe_mode: true, early_crashes: 2, next: Some(Mode::Normal), ..Session::default() };
        let (boot, retry) = run(Some(&safe), false, false);
        assert!(!boot.safe_mode);
        assert!(decide(Some(&retry), false).0.automatic);
        // Quitting safe mode from the tray also tries a normal start.
        assert!(!decide(Some(&Session { next: None, ..safe.clone() }), false).0.safe_mode);
        // So does losing power after a while in safe mode, with the strike kept.
        let killed = Session { clean: false, settled: true, next: None, ..safe };
        let (boot, retry) = run(Some(&killed), false, false);
        assert!(!boot.safe_mode);
        assert!(decide(Some(&retry), false).0.automatic);
    }

    #[test]
    fn asking_for_safe_mode_is_not_blamed_on_crashes() {
        assert_eq!(decide(None, true).0, Boot { safe_mode: true, ..Boot::default() });
        let asked = Session { clean: true, next: Some(Mode::Safe), ..Session::default() };
        assert_eq!(decide(Some(&asked), false).0, Boot { safe_mode: true, ..Boot::default() });
        // Restart normally wins over the argument, which a restart passes on.
        let left = Session { clean: true, safe_mode: true, next: Some(Mode::Normal), ..Session::default() };
        assert!(!decide(Some(&left), true).0.safe_mode);
    }

    #[test]
    fn a_record_from_another_version_still_reads() {
        let old: Session = serde_json::from_str(r#"{"clean":false,"somethingNew":1}"#).unwrap();
        assert!(decide(Some(&old), false).0.unclean);
    }
}
