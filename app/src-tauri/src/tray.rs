//! System tray: the menu, left-click toggles the window, and a runtime flag
//! (set from Settings → System) that turns the window X button into
//! hide-to-tray. Quit is only ever explicit, from the tray menu.
//!
//! The menu is also the way back when the page is dead or on a display nobody
//! can see, so everything in it works without the page or says so to it.

use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager,
};

static CLOSE_TO_TRAY: AtomicBool = AtomicBool::new(true);

pub fn close_to_tray_enabled() -> bool {
    CLOSE_TO_TRAY.load(Ordering::Relaxed)
}

#[tauri::command]
pub fn set_close_to_tray(enabled: bool) {
    CLOSE_TO_TRAY.store(enabled, Ordering::Relaxed);
}

fn toggle_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        // Win32 reports a minimized window as "visible" (is_visible() only
        // reflects WS_VISIBLE, not the minimized/iconic state), so without this
        // check a left-click on a minimized window would hide it instead of
        // restoring it.
        if win.is_visible().unwrap_or(false) && !win.is_minimized().unwrap_or(false) {
            let _ = win.hide();
            crate::set_window_visible(app, false);
        } else {
            crate::main_window::surface(app);
        }
    }
}

/// What the frontend is asked to do with the window; it owns the placement.
/// Mirrored by `PlacementRequest` in `src/state/windowPlacement.ts`.
#[derive(Clone, Serialize)]
struct PlacementRequest<'a> {
    /// Move to this display, or None to fill (or stop filling) the current one.
    display: Option<&'a str>,
}

const DISPLAY: &str = "display:";

fn menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let item = |id: &str, text: &str| MenuItem::with_id(app, id, text, true, None::<&str>);
    let menu = Menu::with_items(app, &[&item("toggle", "Show / Hide")?])?;
    let displays = crate::displays::list(app);
    if displays.len() > 1 {
        let sub = Submenu::with_id(app, "displays", "Move to display", true)?;
        for (i, d) in displays.iter().enumerate() {
            let main = if d.primary { ", main" } else { "" };
            sub.append(&item(
                &format!("{DISPLAY}{}", d.id),
                &format!("Display {} ({} × {}{main})", i + 1, d.w, d.h),
            )?)?;
        }
        menu.append(&sub)?;
    }
    menu.append(&item("fill", "Fullscreen on / off")?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&item("reload", "Reload dashboard")?)?;
    menu.append(&item("restart", "Restart app")?)?;
    menu.append(&item("quit", "Quit")?)?;
    Ok(menu)
}

/// Rebuild the menu after monitors were added, removed or rearranged.
pub fn refresh(app: &AppHandle) {
    if let (Some(tray), Ok(menu)) = (app.tray_by_id("main-tray"), menu(app)) {
        let _ = tray.set_menu(Some(menu));
    }
}

fn on_menu(app: &AppHandle, id: &str) {
    let place = |display| {
        crate::main_window::surface(app);
        let _ = app.emit_to("main", "hub://placement", PlacementRequest { display });
    };
    match id {
        "toggle" => toggle_window(app),
        "fill" => place(None),
        "reload" => {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.reload();
            }
            crate::main_window::surface(app);
        }
        "restart" => {
            crate::main_window::show_next_launch(app);
            app.request_restart();
        }
        "quit" => app.exit(0),
        _ => {
            if let Some(display) = id.strip_prefix(DISPLAY) {
                place(Some(display));
            }
        }
    }
}

pub fn init(app: &AppHandle) -> tauri::Result<()> {
    TrayIconBuilder::with_id("main-tray")
        .icon(app.default_window_icon().expect("app icon").clone())
        .tooltip("Second-Monitor Hub")
        .menu(&menu(app)?)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| on_menu(app, event.id.as_ref()))
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                toggle_window(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}
