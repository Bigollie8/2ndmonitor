//! System tray: Show/Hide, problem report, safe mode and Quit menu, left-click toggles the window, and a
//! runtime flag (set from Settings → System) that turns the window X button
//! into hide-to-tray. Quit is only ever explicit, from the tray menu.

use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, Runtime,
};

static CLOSE_TO_TRAY: AtomicBool = AtomicBool::new(true);

pub fn close_to_tray_enabled() -> bool {
    CLOSE_TO_TRAY.load(Ordering::Relaxed)
}

#[tauri::command]
pub fn set_close_to_tray(enabled: bool) {
    CLOSE_TO_TRAY.store(enabled, Ordering::Relaxed);
}

fn show_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        crate::set_window_visible(app, true);
    }
}

fn toggle_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(win) = app.get_webview_window("main") {
        // Win32 reports a minimized window as "visible" (is_visible() only
        // reflects WS_VISIBLE, not the minimized/iconic state), so without this
        // check a left-click on a minimized window would hit the `Ok(true)` arm
        // below and hide it instead of restoring it.
        if win.is_minimized().unwrap_or(false) {
            let _ = win.show();
            let _ = win.unminimize();
            let _ = win.set_focus();
            crate::set_window_visible(app, true);
            return;
        }
        match win.is_visible() {
            Ok(true) => {
                let _ = win.hide();
                crate::set_window_visible(app, false);
            }
            _ => {
                let _ = win.show();
                let _ = win.unminimize();
                let _ = win.set_focus();
                crate::set_window_visible(app, true);
            }
        }
    }
}

pub fn init<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let show_hide = MenuItem::with_id(app, "toggle", "Show / Hide", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let report = MenuItem::with_id(app, "report", "Report a problem…", true, None::<&str>)?;
    let (label, safe) = if crate::recovery::boot(app).safe_mode {
        ("Restart normally", false)
    } else {
        ("Restart in safe mode", true)
    };
    let restart = MenuItem::with_id(app, "restart", label, true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_hide, &report, &restart, &quit])?;
    TrayIconBuilder::with_id("main-tray")
        .icon(app.default_window_icon().expect("app icon").clone())
        .tooltip("Second-Monitor Hub")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| match event.id.as_ref() {
            "toggle" => toggle_window(app),
            "report" => {
                show_window(app);
                let _ = app.emit("hub://report-problem", ());
            }
            "restart" => crate::recovery::restart(app, safe),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                toggle_window(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}
