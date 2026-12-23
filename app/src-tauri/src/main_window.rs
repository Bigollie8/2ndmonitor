//! When the main window appears, and how its place is remembered.
//!
//! The window is created hidden. It is shown once the frontend has drawn the
//! dashboard and put the window on the right display (`app_ready`), or after
//! [`SHOW_ANYWAY`] if that never happens, so a broken page is still a visible one.

use crate::debounce::Debounce;
use serde::Serialize;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Manager, Runtime, Window};
use tauri_plugin_window_state::{AppHandleExt, StateFlags};

/// Not looked up as a webview window: that answers None while the web tile is
/// open, because the window then holds a second webview.
pub fn main_window(app: &AppHandle) -> Option<Window> {
    app.get_window("main")
}

/// What the sign-in entry starts the app with. A click never has it.
pub const AUTOSTART_ARG: &str = "--autostart";
const SHOW_ANYWAY: Duration = Duration::from_secs(4);
const SAVE_AFTER: Duration = Duration::from_secs(2);
/// Written just before a restart the user asked for. The new process inherits
/// the old one's arguments, `--autostart` included, but must not start quietly.
const SHOW_NEXT: &str = ".show-next-launch";
/// Sign-in entries made before 0.9.24 carry no argument; rewritten once.
const AUTOSTART_REWRITTEN: &str = ".autostart-args";

/// The window has had its first showing, or was started in the tray.
static SETTLED: AtomicBool = AtomicBool::new(false);
/// Appear without taking the keyboard.
static QUIET: AtomicBool = AtomicBool::new(false);

/// DECORATIONS is a platform decision, never session state (see `run`).
/// VISIBLE would make the plugin show and focus the window the moment it is
/// created; showing it is this module's job. FULLSCREEN is remembered by the
/// frontend (`windowPlacement.ts`), together with the display it belongs to.
pub fn state_flags() -> StateFlags {
    StateFlags::all() - StateFlags::DECORATIONS - StateFlags::VISIBLE - StateFlags::FULLSCREEN
}

pub fn settled() -> bool {
    SETTLED.load(Ordering::Relaxed)
}

#[derive(Debug, PartialEq)]
struct Launch {
    /// Leave the keyboard with whatever the user is doing.
    quiet: bool,
    /// Do not show the window at all.
    in_tray: bool,
}

/// `recovered` is set when the app restarted itself after a WebView2 failure:
/// Some(true) if the window was hidden at the time.
fn plan(autostart: bool, asked_for: bool, start_in_tray: bool, recovered: Option<bool>) -> Launch {
    if let Some(hidden) = recovered {
        return Launch { quiet: true, in_tray: hidden };
    }
    let quiet = autostart && !asked_for;
    Launch { quiet, in_tray: quiet && start_in_tray }
}

fn marker<R: Runtime>(app: &AppHandle<R>, name: &str) -> Option<PathBuf> {
    let dir = app.path().app_data_dir().ok()?;
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir.join(name))
}

pub fn setup(app: &AppHandle) {
    let autostart = std::env::args().any(|a| a == AUTOSTART_ARG);
    let asked_for = marker(app, SHOW_NEXT).is_some_and(|p| std::fs::remove_file(p).is_ok());
    let launch = plan(
        autostart,
        asked_for,
        autostart && crate::tweaks::saved_flag(app, "startInTray"),
        crate::webview_recovery::take_restart_note(),
    );
    QUIET.store(launch.quiet, Ordering::Relaxed);
    if launch.in_tray {
        SETTLED.store(true, Ordering::Relaxed);
        crate::set_window_visible(app, false);
    } else {
        let app = app.clone();
        let _ = std::thread::Builder::new().name("show-anyway".into()).spawn(move || {
            std::thread::sleep(SHOW_ANYWAY);
            if !settled() {
                let main = app.clone();
                let _ = app.run_on_main_thread(move || first_show(&main));
            }
        });
    }
    rewrite_autostart(app);
}

fn first_show(app: &AppHandle) {
    if SETTLED.swap(true, Ordering::Relaxed) {
        return;
    }
    let Some(win) = main_window(app) else { return };
    if QUIET.load(Ordering::Relaxed) {
        without_taking_focus(&win, || { let _ = win.show(); });
    } else {
        let _ = win.show();
        let _ = win.set_focus();
    }
    crate::set_window_visible(app, true);
}

/// tao shows a window with SW_SHOW (and a maximized one with SW_MAXIMIZE),
/// both of which activate it. Give the foreground straight back.
#[cfg(windows)]
fn without_taking_focus(win: &Window, show: impl FnOnce()) {
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, SetForegroundWindow};
    // SAFETY: plain window queries; a stale handle only makes the calls fail.
    unsafe {
        let before = GetForegroundWindow();
        show();
        let ours = win.hwnd().map(|h| h.0).unwrap_or_default();
        if !before.is_invalid() && before.0 != ours && GetForegroundWindow().0 == ours {
            let _ = SetForegroundWindow(before);
        }
    }
}

#[cfg(not(windows))]
fn without_taking_focus(_win: &Window, show: impl FnOnce()) {
    show();
}

/// Restore the minimized window because its display came back. Nobody asked,
/// so the keyboard stays where it is: tao's own restore activates the window.
/// One that was closed to the tray meanwhile stays there.
#[tauri::command]
pub async fn restore_quietly(app: AppHandle) -> Result<(), String> {
    let main = app.clone();
    on_main(&app, move || {
        let Some(win) = main_window(&main) else { return };
        #[cfg(windows)]
        {
            use windows::Win32::Foundation::HWND;
            use windows::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_SHOWNOACTIVATE};
            if !win.is_visible().unwrap_or(false) {
                return;
            }
            let Ok(hwnd) = win.hwnd() else { return };
            // SAFETY: on the thread that owns the window; a stale handle only
            // makes the call fail.
            let _ = unsafe { ShowWindow(HWND(hwnd.0), SW_SHOWNOACTIVATE) };
            if win.is_minimized().unwrap_or(true) {
                return;
            }
        }
        // On Windows this only tells tao, which otherwise still takes the
        // window for minimized and withholds style changes from it.
        let _ = win.unminimize();
    })
    .await
}

/// Bring the window up because the user asked for it.
pub fn surface(app: &AppHandle) {
    if let Some(win) = main_window(app) {
        SETTLED.store(true, Ordering::Relaxed);
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        crate::set_window_visible(app, true);
    }
}

/// Mirrored by `AppReady` in `src/state/windowBoot.ts`.
#[derive(Serialize)]
pub struct AppReady {
    /// False when the app was started in the tray.
    visible: bool,
    /// The page or the app was restarted after a WebView2 failure.
    recovered: bool,
    /// Background workers that have already stopped for good.
    workers_stopped: Vec<String>,
}

/// The dashboard is drawn and the window is where it belongs.
#[tauri::command]
pub async fn app_ready(app: AppHandle) -> Result<AppReady, String> {
    let main = app.clone();
    on_main(&app, move || first_show(&main)).await?;
    Ok(AppReady {
        visible: crate::WINDOW_VISIBLE.load(Ordering::Relaxed),
        recovered: crate::webview_recovery::take_recovered(),
        workers_stopped: crate::supervise::stopped(),
    })
}

/// Before an update is installed: that ends the process without the exit event
/// the window-state plugin saves on.
#[tauri::command]
pub async fn prepare_restart(app: AppHandle) -> Result<(), String> {
    show_next_launch(&app);
    let main = app.clone();
    on_main(&app, move || save_place(&main)).await
}

pub fn show_next_launch<R: Runtime>(app: &AppHandle<R>) {
    if let Some(path) = marker(app, SHOW_NEXT) {
        let _ = std::fs::write(path, []);
    }
}

async fn on_main(app: &AppHandle, f: impl FnOnce() + Send + 'static) -> Result<(), String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        f();
        let _ = tx.send(());
    })
    .map_err(|e| e.to_string())?;
    rx.await.map_err(|e| e.to_string())
}

/// Write the window's place to disk. Main thread only: the plugin holds its
/// cache lock while it asks the window for its size, and its own move handler
/// takes that lock on the main thread, so saving from a worker can deadlock.
pub fn save_place(app: &AppHandle) {
    if let Err(e) = app.save_window_state(state_flags()) {
        eprintln!("window place not saved: {e}");
    }
}

/// The window moved or changed size; save once it has come to rest.
pub fn save_place_soon(app: &AppHandle) {
    static MOVED: Debounce = Debounce::new();
    let app = app.clone();
    MOVED.poke(SAVE_AFTER, move || {
        let main = app.clone();
        let _ = app.run_on_main_thread(move || save_place(&main));
    });
}

/// Give an existing sign-in entry the argument that marks it as one. Only an
/// entry that is switched on: enabling would undo a choice made in Task Manager.
/// Not in dev builds, which would point the entry at the dev executable.
fn rewrite_autostart(app: &AppHandle) {
    use tauri_plugin_autostart::ManagerExt;
    if cfg!(debug_assertions) {
        return;
    }
    let app = app.clone();
    let _ = std::thread::Builder::new().name("autostart-args".into()).spawn(move || {
        let Some(done) = marker(&app, AUTOSTART_REWRITTEN) else { return };
        if done.exists() {
            return;
        }
        let entry = app.autolaunch();
        let ok = match entry.is_enabled() {
            Ok(true) => entry.enable().is_ok(),
            Ok(false) => true,
            Err(_) => false,
        };
        if ok {
            let _ = std::fs::write(done, []);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::{plan, state_flags, Launch};
    use tauri_plugin_window_state::StateFlags;

    #[test]
    fn only_a_sign_in_launch_is_quiet() {
        assert_eq!(plan(false, false, true, None), Launch { quiet: false, in_tray: false });
        assert_eq!(plan(true, false, false, None), Launch { quiet: true, in_tray: false });
        assert_eq!(plan(true, false, true, None), Launch { quiet: true, in_tray: true });
    }

    #[test]
    fn a_restart_the_user_asked_for_shows_the_window() {
        assert_eq!(plan(true, true, true, None), Launch { quiet: false, in_tray: false });
    }

    #[test]
    fn a_recovery_restart_comes_back_the_way_it_was() {
        assert_eq!(plan(false, false, false, Some(true)), Launch { quiet: true, in_tray: true });
        assert_eq!(plan(true, true, true, Some(false)), Launch { quiet: true, in_tray: false });
    }

    #[test]
    fn the_plugin_neither_shows_nor_redecorates_the_window() {
        assert!(!state_flags().intersects(StateFlags::VISIBLE | StateFlags::DECORATIONS));
        assert!(state_flags().contains(StateFlags::POSITION | StateFlags::SIZE | StateFlags::MAXIMIZED));
    }
}
