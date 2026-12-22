//! System tray: the hub's quick controls while the window is hidden or the
//! user is on another screen. Left-click toggles the window, and a runtime flag
//! (set from Settings → System) turns the window X button into hide-to-tray.
//! Quit is only ever explicit, from the tray menu.
//!
//! The page owns the profiles, the pause and the track, and pushes them through
//! `set_tray_state`; what it owns comes back as a `hub://action` event. It also
//! owns where the window is (`src/state/windowPlacement.ts`), so moving it is a
//! `hub://placement` event. The menu is the way back when the page is dead, so
//! reloading it and restarting the app are done here.
//!
//! Every menu operation runs on the main thread, so `TrayUi`'s lock is never
//! contended.

use crate::displays::Display;
use crate::main_window::{main_window, surface};
use parking_lot::Mutex;
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{
    menu::{CheckMenuItem, IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, Wry,
};
use tauri_plugin_autostart::ManagerExt;

const TRAY_ID: &str = "main-tray";
const APP_NAME: &str = "Second-Monitor Hub";
const AUTOSTART_LABEL: &str = if cfg!(target_os = "macos") { "Open at Login" } else { "Start with Windows" };
/// Windows cuts a tray tooltip off at 127 characters.
const TOOLTIP_MAX: usize = 120;

static CLOSE_TO_TRAY: AtomicBool = AtomicBool::new(true);

pub fn close_to_tray_enabled() -> bool {
    CLOSE_TO_TRAY.load(Ordering::Relaxed)
}

#[tauri::command]
pub fn set_close_to_tray(enabled: bool) {
    CLOSE_TO_TRAY.store(enabled, Ordering::Relaxed);
}

#[derive(Clone, Debug, Default, PartialEq, serde::Deserialize)]
pub struct TrayProfile {
    id: String,
    name: String,
}

/// What the page last told us.
#[derive(Clone, Debug, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrayState {
    profiles: Vec<TrayProfile>,
    active_profile_id: String,
    visuals_paused: bool,
    /// "Title — Artist" while something plays.
    track: Option<String>,
}

/// Everything that decides which items the menu has. While it is unchanged only
/// the check marks move, so a menu the user has open is not pulled away.
#[derive(Clone, Debug, PartialEq)]
struct Shape {
    profiles: Vec<TrayProfile>,
    visuals_paused: bool,
    /// Menu id and label.
    displays: Vec<(String, String)>,
}

struct Built {
    shape: Shape,
    profiles: Vec<(String, CheckMenuItem<Wry>)>,
    autostart: CheckMenuItem<Wry>,
}

struct TrayUi {
    state: Mutex<TrayState>,
    built: Mutex<Option<Built>>,
}

#[tauri::command]
pub async fn set_tray_state(app: AppHandle, state: TrayState) -> Result<(), String> {
    let handle = app.clone();
    app.run_on_main_thread(move || {
        if let Some(tray) = handle.tray_by_id(TRAY_ID) {
            let _ = tray.set_tooltip(Some(tooltip(state.track.as_deref())));
        }
        if let Some(ui) = handle.try_state::<TrayUi>() {
            *ui.state.lock() = state;
        }
        refresh(&handle);
    })
    .map_err(|e| e.to_string())
}

/// Ask the page to do something. Shared with hotkeys.rs; the ids are listed in
/// src/state/useHubActions.ts.
pub fn emit_action(app: &AppHandle, id: &str, arg: Option<&str>) {
    let _ = app.emit("hub://action", serde_json::json!({ "id": id, "arg": arg }));
}

/// What the page is asked to do with the window.
/// Mirrored by `PlacementRequest` in `src/state/windowPlacement.ts`.
#[derive(Clone, Serialize)]
struct PlacementRequest<'a> {
    /// Move to this display, or None to fill (or stop filling) the current one.
    display: Option<&'a str>,
}

fn place(app: &AppHandle, display: Option<&str>) {
    surface(app);
    let _ = app.emit_to("main", "hub://placement", PlacementRequest { display });
}

pub fn toggle_window(app: &AppHandle) {
    let Some(win) = main_window(app) else { return };
    // Win32 reports a minimized window as "visible" (is_visible() only
    // reflects WS_VISIBLE, not the minimized/iconic state), so without this
    // check a left-click on a minimized window would hide it instead of
    // restoring it.
    let shown = win.is_visible().unwrap_or(false) && !win.is_minimized().unwrap_or(false);
    if shown {
        let _ = win.hide();
        crate::set_window_visible(app, false);
    } else {
        surface(app);
    }
}

fn tooltip(track: Option<&str>) -> String {
    let Some(track) = track.filter(|t| !t.is_empty()) else { return APP_NAME.into() };
    let text = format!("{APP_NAME}\n{track}");
    if text.chars().count() <= TOOLTIP_MAX {
        return text;
    }
    text.chars().take(TOOLTIP_MAX - 1).chain(['…']).collect()
}

/// `&` marks a keyboard mnemonic in a menu label; a doubled one is a real `&`.
fn menu_text(s: &str) -> String {
    s.replace('&', "&&")
}

const DISPLAY: &str = "display:";

fn display_entries(displays: &[Display]) -> Vec<(String, String)> {
    displays
        .iter()
        .enumerate()
        .map(|(i, d)| {
            let main = if d.primary { " (main)" } else { "" };
            (format!("{DISPLAY}{}", d.id), format!("Display {}, {} × {}{main}", i + 1, d.w, d.h))
        })
        .collect()
}

/// Bring the menu in line with the state, the displays and the login item.
pub fn refresh(app: &AppHandle) {
    let Some(ui) = app.try_state::<TrayUi>() else { return };
    let state = ui.state.lock().clone();
    let shape = Shape {
        profiles: state.profiles.clone(),
        visuals_paused: state.visuals_paused,
        displays: display_entries(&crate::displays::list(app)),
    };
    let mut built = ui.built.lock();
    if built.as_ref().map(|b| &b.shape) != Some(&shape) {
        match build_menu(app, shape) {
            Ok((menu, next)) => {
                if let Some(tray) = app.tray_by_id(TRAY_ID) {
                    let _ = tray.set_menu(Some(menu));
                }
                *built = Some(next);
            }
            Err(e) => eprintln!("tray: menu not rebuilt: {e}"),
        }
    }
    if let Some(b) = built.as_ref() {
        for (id, item) in &b.profiles {
            let _ = item.set_checked(*id == state.active_profile_id);
        }
        let _ = b.autostart.set_checked(app.autolaunch().is_enabled().unwrap_or(false));
    }
}

fn build_menu(app: &AppHandle, shape: Shape) -> tauri::Result<(Menu<Wry>, Built)> {
    let item = |id: &str, text: &str| MenuItem::with_id(app, id, text, true, None::<&str>);
    let menu = Menu::with_items(app, &[&item("toggle", "Show / Hide")?, &PredefinedMenuItem::separator(app)?])?;

    let mut profiles = Vec::new();
    for p in &shape.profiles {
        let id = format!("profile:{}", p.id);
        profiles.push((p.id.clone(), CheckMenuItem::with_id(app, id, menu_text(&p.name), true, false, None::<&str>)?));
    }
    if !profiles.is_empty() {
        let refs: Vec<&dyn IsMenuItem<Wry>> = profiles.iter().map(|(_, i)| i as &dyn IsMenuItem<Wry>).collect();
        menu.append(&Submenu::with_items(app, "Profiles", true, &refs)?)?;
    }
    if shape.visuals_paused {
        menu.append(&item("resume", "Resume visuals")?)?;
    } else {
        menu.append(&Submenu::with_items(app, "Pause visuals", true, &[
            &item("pause", "Until I resume")?,
            &item("pause:60", "For 1 hour")?,
        ])?)?;
    }
    if shape.displays.len() > 1 {
        let displays = Submenu::new(app, "Move to", true)?;
        for (id, label) in &shape.displays {
            displays.append(&item(id, &menu_text(label))?)?;
        }
        menu.append(&displays)?;
    }
    let restarts = if crate::recovery::boot(app).safe_mode {
        vec![item("restart:normal", "Restart normally")?]
    } else {
        vec![item("restart", "Restart app")?, item("restart:safe", "Restart in safe mode")?]
    };
    let autostart = CheckMenuItem::with_id(app, "autostart", AUTOSTART_LABEL, true, false, None::<&str>)?;
    menu.append_items(&[
        &item("fill", "Fill this display (on / off)")?,
        &PredefinedMenuItem::separator(app)?,
        &item("reload", "Reload dashboard")?,
    ])?;
    for restart in &restarts {
        menu.append(restart)?;
    }
    menu.append_items(&[
        &PredefinedMenuItem::separator(app)?,
        &item("report", "Report a problemâ€¦")?,
        &item("settings", "Settings")?,
        &item("updates", "Check for updates")?,
        &autostart,
        &PredefinedMenuItem::separator(app)?,
        &item("quit", "Quit")?,
    ])?;
    Ok((menu, Built { shape, profiles, autostart }))
}

fn reload(app: &AppHandle) {
    // The page that owned the web tile is going away and could not close it.
    if let Some(tile) = app.get_webview("browser-tile") {
        let _ = tile.close();
    }
    surface(app);
    if let Some(Err(e)) = app.get_webview("main").map(|page| page.reload()) {
        eprintln!("tray: reload failed: {e}");
    }
}

fn toggle_autostart(app: &AppHandle) {
    let auto = app.autolaunch();
    let result = if auto.is_enabled().unwrap_or(false) { auto.disable() } else { auto.enable() };
    if let Err(e) = result {
        eprintln!("tray: start at login not changed: {e}");
    }
}

fn on_menu(app: &AppHandle, id: &str) {
    match id {
        "toggle" => toggle_window(app),
        "quit" => app.exit(0),
        "reload" => reload(app),
        "restart" => {
            crate::main_window::show_next_launch(app);
            app.request_restart();
        }
        "restart:normal" => crate::recovery::restart(app, false),
        "restart:safe" => crate::recovery::restart(app, true),
        "report" => {
            surface(app);
            let _ = app.emit("hub://report-problem", ());
        }
        "fill" => place(app, None),
        "autostart" => toggle_autostart(app),
        "pause" => emit_action(app, "pauseVisuals", None),
        "pause:60" => emit_action(app, "pauseVisuals", Some("60")),
        "resume" => emit_action(app, "resumeVisuals", None),
        "settings" | "updates" => {
            surface(app);
            emit_action(app, id, None);
        }
        _ => {
            if let Some(profile) = id.strip_prefix("profile:") {
                emit_action(app, "profile", Some(profile));
            } else if let Some(display) = id.strip_prefix(DISPLAY) {
                place(app, Some(display));
            }
        }
    }
    // A click flips a check item by itself; put the marks back to the truth.
    refresh(app);
}

pub fn init(app: &AppHandle) -> tauri::Result<()> {
    app.manage(TrayUi { state: Mutex::default(), built: Mutex::new(None) });
    TrayIconBuilder::with_id(TRAY_ID)
        .icon(app.default_window_icon().expect("app icon").clone())
        .tooltip(APP_NAME)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| on_menu(app, event.id.as_ref()))
        .on_tray_icon_event(|tray, event| match event {
            TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } => {
                toggle_window(tray.app_handle());
            }
            // There is no "menu is about to open" event. The pointer reaches the
            // icon first, which is when a plugged or unplugged display is noticed.
            TrayIconEvent::Enter { .. } => refresh(tray.app_handle()),
            _ => {}
        })
        .build(app)?;
    refresh(app);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_window_is_found_while_a_web_tile_is_open() {
        // That lookup answers None once the window has a second webview.
        let forbidden = concat!("get_webview", "_window(");
        for source in [include_str!("tray.rs"), include_str!("main_window.rs")] {
            assert!(!source.contains(forbidden));
        }
    }

    #[test]
    fn tooltip_names_the_track_and_stays_short() {
        assert_eq!(tooltip(None), APP_NAME);
        assert_eq!(tooltip(Some("")), APP_NAME);
        assert_eq!(tooltip(Some("Song — Artist")), format!("{APP_NAME}\nSong — Artist"));
        let long = tooltip(Some(&"é".repeat(300)));
        assert_eq!(long.chars().count(), TOOLTIP_MAX);
        assert!(long.ends_with('…'));
    }

    #[test]
    fn menu_labels_keep_their_ampersands() {
        assert_eq!(menu_text("Work & play"), "Work && play");
    }

    #[test]
    fn displays_are_numbered_and_go_by_their_own_id() {
        let display = |id: &str, w, h, primary| Display { id: id.into(), x: 0, y: 0, w, h, scale: 1.0, primary };
        let entries = display_entries(&[display("a", 2560, 1440, true), display("b", 1920, 1080, false)]);
        assert_eq!(entries, [
            ("display:a".to_string(), "Display 1, 2560 × 1440 (main)".to_string()),
            ("display:b".to_string(), "Display 2, 1920 × 1080".to_string()),
        ]);
    }
}
