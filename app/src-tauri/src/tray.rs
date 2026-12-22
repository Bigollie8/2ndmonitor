//! System tray: the hub's quick controls while the window is hidden or the
//! user is on another screen. Left-click toggles the window, and a runtime flag
//! (set from Settings → System) turns the window X button into hide-to-tray.
//! Quit is only ever explicit, from the tray menu.
//!
//! The page owns the profiles, the pause and the track, and pushes them through
//! `set_tray_state`; what it owns comes back as a `hub://action` event. Moving
//! the window and reloading the page are done here, so they work when the page
//! is stuck.
//!
//! Every menu operation runs on the main thread, so `TrayUi`'s lock is never
//! contended.

use parking_lot::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{
    menu::{CheckMenuItem, IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, Monitor, PhysicalPosition, PhysicalSize, Runtime, Window,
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
    monitors: Vec<(String, String)>,
}

struct Built<R: Runtime> {
    shape: Shape,
    profiles: Vec<(String, CheckMenuItem<R>)>,
    autostart: CheckMenuItem<R>,
}

struct TrayUi<R: Runtime> {
    state: Mutex<TrayState>,
    built: Mutex<Option<Built<R>>>,
}

#[tauri::command]
pub async fn set_tray_state(app: AppHandle, state: TrayState) -> Result<(), String> {
    let handle = app.clone();
    app.run_on_main_thread(move || {
        if let Some(tray) = handle.tray_by_id(TRAY_ID) {
            let _ = tray.set_tooltip(Some(tooltip(state.track.as_deref())));
        }
        if let Some(ui) = handle.try_state::<TrayUi<tauri::Wry>>() {
            *ui.state.lock() = state;
        }
        refresh(&handle);
    })
    .map_err(|e| e.to_string())
}

/// Ask the page to do something. Shared with hotkeys.rs; the ids are listed in
/// src/state/hubActions.ts.
pub fn emit_action<R: Runtime>(app: &AppHandle<R>, id: &str, arg: Option<&str>) {
    let _ = app.emit("hub://action", serde_json::json!({ "id": id, "arg": arg }));
}

/// The main window. Not `get_webview_window`: that answers None while the web
/// tile is open, because the window then holds a second webview.
fn main_window<R: Runtime>(app: &AppHandle<R>) -> Option<Window<R>> {
    app.get_window("main")
}

pub fn show_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(win) = main_window(app) {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        crate::set_window_visible(app, true);
    }
}

pub fn toggle_window<R: Runtime>(app: &AppHandle<R>) {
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
        show_window(app);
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

/// Menu ids are the position, which stays right if the list is reordered
/// between building the menu and the click.
fn monitor_entries(monitors: &[Monitor], primary: Option<&Monitor>) -> Vec<(String, String)> {
    monitors
        .iter()
        .enumerate()
        .map(|(i, m)| {
            let main = primary.is_some_and(|p| p.position() == m.position());
            (monitor_id(m), monitor_label(i + 1, m.size(), main))
        })
        .collect()
}

fn monitor_id(m: &Monitor) -> String {
    format!("monitor:{},{}", m.position().x, m.position().y)
}

fn monitor_label(number: usize, size: &PhysicalSize<u32>, main: bool) -> String {
    format!("Display {number}, {} × {}{}", size.width, size.height, if main { " (main)" } else { "" })
}

/// Bring the menu in line with the state, the displays and the login item.
fn refresh<R: Runtime>(app: &AppHandle<R>) {
    let Some(ui) = app.try_state::<TrayUi<R>>() else { return };
    let state = ui.state.lock().clone();
    let monitors = app.available_monitors().unwrap_or_default();
    let primary = app.primary_monitor().ok().flatten();
    let shape = Shape {
        profiles: state.profiles.clone(),
        visuals_paused: state.visuals_paused,
        monitors: monitor_entries(&monitors, primary.as_ref()),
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

fn build_menu<R: Runtime>(app: &AppHandle<R>, shape: Shape) -> tauri::Result<(Menu<R>, Built<R>)> {
    let item = |id: &str, text: &str| MenuItem::with_id(app, id, text, true, None::<&str>);
    let menu = Menu::with_items(app, &[&item("toggle", "Show / Hide")?, &PredefinedMenuItem::separator(app)?])?;

    let mut profiles = Vec::new();
    for p in &shape.profiles {
        let id = format!("profile:{}", p.id);
        profiles.push((p.id.clone(), CheckMenuItem::with_id(app, id, menu_text(&p.name), true, false, None::<&str>)?));
    }
    if !profiles.is_empty() {
        let refs: Vec<&dyn IsMenuItem<R>> = profiles.iter().map(|(_, i)| i as &dyn IsMenuItem<R>).collect();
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
    let displays = Submenu::new(app, "Move to", true)?;
    for (id, label) in &shape.monitors {
        displays.append(&item(id, label)?)?;
    }
    displays.append_items(&[&PredefinedMenuItem::separator(app)?, &item("fullscreen", "Fill this display (on / off)")?])?;
    let autostart = CheckMenuItem::with_id(app, "autostart", AUTOSTART_LABEL, true, false, None::<&str>)?;
    menu.append_items(&[
        &displays,
        &item("reload", "Reload dashboard")?,
        &PredefinedMenuItem::separator(app)?,
        &item("settings", "Settings")?,
        &item("updates", "Check for updates")?,
        &autostart,
        &PredefinedMenuItem::separator(app)?,
        &item("quit", "Quit")?,
    ])?;
    Ok((menu, Built { shape, profiles, autostart }))
}

/// Where a window of `size` goes on a display: centred, and no larger than the
/// space beside the taskbar.
fn placement(size: (u32, u32), area_pos: (i32, i32), area: (u32, u32)) -> ((i32, i32), (u32, u32)) {
    let (w, h) = (size.0.min(area.0), size.1.min(area.1));
    ((area_pos.0 + ((area.0 - w) / 2) as i32, area_pos.1 + ((area.1 - h) / 2) as i32), (w, h))
}

/// What to ask `set_size` for so the whole window comes out at `placed`. It sets
/// the inner size, and even the undecorated window has a hidden frame around that.
fn inner_for(placed: (u32, u32), outer: PhysicalSize<u32>, inner: PhysicalSize<u32>) -> PhysicalSize<u32> {
    PhysicalSize::new(
        placed.0.saturating_sub(outer.width.saturating_sub(inner.width)),
        placed.1.saturating_sub(outer.height.saturating_sub(inner.height)),
    )
}

/// Undo what the page's F11 does to the window. It keeps its own note of the
/// rectangle to restore, so it is told to forget that too.
fn leave_fullscreen<R: Runtime>(app: &AppHandle<R>, win: &Window<R>) {
    let _ = win.set_always_on_top(false);
    let _ = win.set_resizable(true);
    #[cfg(target_os = "macos")]
    let _ = win.set_decorations(true);
    emit_action(app, "windowMoved", None);
}

fn move_to_monitor<R: Runtime>(app: &AppHandle<R>, id: &str) {
    let monitors = app.available_monitors().unwrap_or_default();
    let (Some(win), Some(m)) = (main_window(app), monitors.iter().find(|m| monitor_id(m) == id)) else {
        return;
    };
    show_window(app);
    leave_fullscreen(app, &win);
    // Windows ignores a move while the window is maximized.
    let maximized = win.is_maximized().unwrap_or(false);
    if maximized {
        let _ = win.unmaximize();
    }
    let size = win.outer_size().unwrap_or(PhysicalSize::new(1280, 800));
    let area = m.work_area();
    let ((x, y), (w, h)) = placement(
        (size.width, size.height),
        (area.position.x, area.position.y),
        (area.size.width, area.size.height),
    );
    let _ = win.set_position(PhysicalPosition::new(x, y));
    // Measured after the move: the frame changes with the display's scaling.
    if let (Ok(outer), Ok(inner)) = (win.outer_size(), win.inner_size()) {
        let _ = win.set_size(inner_for((w, h), outer, inner));
    }
    if maximized {
        let _ = win.maximize();
    }
}

fn reload<R: Runtime>(app: &AppHandle<R>) {
    // The page that owned the web tile is going away and could not close it.
    if let Some(tile) = app.get_webview("browser-tile") {
        let _ = tile.close();
    }
    if let (Some(win), Some(page)) = (main_window(app), app.get_webview("main")) {
        show_window(app);
        leave_fullscreen(app, &win);
        if let Err(e) = page.reload() {
            eprintln!("tray: reload failed: {e}");
        }
    }
}

fn toggle_autostart<R: Runtime>(app: &AppHandle<R>) {
    let auto = app.autolaunch();
    let result = if auto.is_enabled().unwrap_or(false) { auto.disable() } else { auto.enable() };
    if let Err(e) = result {
        eprintln!("tray: start at login not changed: {e}");
    }
}

fn on_menu<R: Runtime>(app: &AppHandle<R>, id: &str) {
    match id {
        "toggle" => toggle_window(app),
        "quit" => app.exit(0),
        "reload" => reload(app),
        "autostart" => toggle_autostart(app),
        "pause" => emit_action(app, "pauseVisuals", None),
        "pause:60" => emit_action(app, "pauseVisuals", Some("60")),
        "resume" => emit_action(app, "resumeVisuals", None),
        "settings" | "updates" | "fullscreen" => {
            show_window(app);
            emit_action(app, id, None);
        }
        _ => {
            if let Some(profile) = id.strip_prefix("profile:") {
                emit_action(app, "profile", Some(profile));
            } else if id.starts_with("monitor:") {
                move_to_monitor(app, id);
            }
        }
    }
    // A click flips a check item by itself; put the marks back to the truth.
    refresh(app);
}

pub fn init<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    app.manage(TrayUi::<R> { state: Mutex::default(), built: Mutex::new(None) });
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
    fn a_moved_window_is_centred_and_fits() {
        // Fits: keeps its size.
        assert_eq!(placement((1000, 600), (0, 0), (1920, 1040)), ((460, 220), (1000, 600)));
        // Too big for a small display left of the main one: trimmed to it.
        assert_eq!(placement((2560, 1440), (-1280, 100), (1280, 680)), ((-1280, 100), (1280, 680)));
    }

    #[test]
    fn moving_does_not_grow_the_window() {
        // Windows 11: 8 px each side, 1 px on top and 8 below, hidden.
        let (outer, inner) = (PhysicalSize::new(1016, 609), PhysicalSize::new(1000, 600));
        assert_eq!(inner_for((1016, 609), outer, inner), inner);
        // Trimmed to the work area: the frame counts towards it.
        assert_eq!(inner_for((1280, 680), PhysicalSize::new(2576, 1449), PhysicalSize::new(2560, 1440)), PhysicalSize::new(1264, 671));
    }

    #[test]
    fn the_window_is_found_while_a_web_tile_is_open() {
        // That lookup answers None once the window has a second webview.
        let forbidden = concat!("get_webview", "_window(");
        assert!(!include_str!("tray.rs").contains(forbidden));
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
        assert_eq!(monitor_label(2, &PhysicalSize::new(1920, 1080), false), "Display 2, 1920 × 1080");
        assert_eq!(monitor_label(1, &PhysicalSize::new(2560, 1440), true), "Display 1, 2560 × 1440 (main)");
    }
}
