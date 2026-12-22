//! The monitors attached to this PC, and a signal when that changes.
//!
//! Windows' own monitor names (`\\.\DISPLAY2`) are handed out again when a
//! monitor is unplugged, so the frontend's "home display" is remembered by
//! device path instead, which belongs to one monitor on one connector.

use crate::debounce::Debounce;
use serde::Serialize;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

/// Physical pixels in the virtual desktop. Mirrored by `Display` in
/// `src/state/placement.ts`.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Display {
    pub id: String,
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
    pub scale: f64,
    pub primary: bool,
}

/// Left to right, then top to bottom: the order "Display 1, 2, 3" follows in
/// the tray menu and in Settings.
fn in_reading_order(mut displays: Vec<Display>) -> Vec<Display> {
    displays.sort_by_key(|d| (d.x, d.y));
    displays
}

pub fn list(app: &AppHandle) -> Vec<Display> {
    let primary = app.primary_monitor().ok().flatten().map(|m| *m.position());
    let monitors = app.available_monitors().unwrap_or_default();
    in_reading_order(
        monitors
            .iter()
            .map(|m| {
                let name = m.name().cloned().unwrap_or_default();
                Display {
                    id: device_path(&name).unwrap_or(name),
                    x: m.position().x,
                    y: m.position().y,
                    w: m.size().width,
                    h: m.size().height,
                    scale: m.scale_factor(),
                    primary: primary == Some(*m.position()),
                }
            })
            .collect(),
    )
}

#[cfg(windows)]
fn device_path(name: &str) -> Option<String> {
    use windows::core::PCWSTR;
    use windows::Win32::Graphics::Gdi::{EnumDisplayDevicesW, DISPLAY_DEVICEW};
    const EDD_GET_DEVICE_INTERFACE_NAME: u32 = 1;
    let wide: Vec<u16> = name.encode_utf16().chain(Some(0)).collect();
    let mut dev = DISPLAY_DEVICEW { cb: std::mem::size_of::<DISPLAY_DEVICEW>() as u32, ..Default::default() };
    // SAFETY: `wide` is NUL-terminated and `dev.cb` holds the struct's size.
    let ok = unsafe { EnumDisplayDevicesW(PCWSTR(wide.as_ptr()), 0, &mut dev, EDD_GET_DEVICE_INTERFACE_NAME) };
    if !ok.as_bool() {
        return None;
    }
    let len = dev.DeviceID.iter().position(|c| *c == 0).unwrap_or(dev.DeviceID.len());
    // Empty over remote desktop and on some virtual displays.
    (len > 0).then(|| String::from_utf16_lossy(&dev.DeviceID[..len]))
}

#[cfg(not(windows))]
fn device_path(_name: &str) -> Option<String> {
    None
}

#[tauri::command]
pub async fn displays_list(app: AppHandle) -> Result<Vec<Display>, String> {
    tauri::async_runtime::spawn_blocking(move || list(&app))
        .await
        .map_err(|e| format!("displays_list worker failed: {e}"))
}

/// Monitors come and go in bursts while Windows rearranges the desktop, so
/// nothing reacts until the set has been still for a second.
pub fn changed(app: &AppHandle) {
    static SETTLE: Debounce = Debounce::new();
    let app = app.clone();
    SETTLE.poke(Duration::from_secs(1), move || {
        let _ = app.emit_to("main", "hub://displays-changed", ());
        let tray = app.clone();
        let _ = app.run_on_main_thread(move || crate::tray::refresh(&tray));
    });
}

/// Hear about display changes from Windows. macOS has no equivalent hook in
/// tao, so there the frontend looks for itself while it fills a display.
#[cfg(windows)]
pub fn watch(app: &AppHandle) {
    use std::sync::OnceLock;
    use tauri::Manager;
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
    use windows::Win32::UI::WindowsAndMessaging::WM_DISPLAYCHANGE;

    static APP: OnceLock<AppHandle> = OnceLock::new();

    unsafe extern "system" fn on_message(
        hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM, _id: usize, _data: usize,
    ) -> LRESULT {
        if msg == WM_DISPLAYCHANGE {
            if let Some(app) = APP.get() {
                changed(app);
            }
        }
        DefSubclassProc(hwnd, msg, w, l)
    }

    let Some(hwnd) = app.get_webview_window("main").and_then(|w| w.hwnd().ok()) else { return };
    let _ = APP.set(app.clone());
    // SAFETY: setup runs on the thread that owns this window, and the window
    // lives as long as the process.
    let ok = unsafe { SetWindowSubclass(HWND(hwnd.0), Some(on_message), 0x2d15, 0) };
    if !ok.as_bool() {
        crate::crash_log::record(app, "display watch unavailable: SetWindowSubclass failed");
    }
}

#[cfg(not(windows))]
pub fn watch(_app: &AppHandle) {}

#[cfg(test)]
mod tests {
    use super::{in_reading_order, Display};

    #[test]
    fn displays_are_numbered_left_to_right() {
        let at = |id: &str, x, y| Display { id: id.into(), x, y, w: 1920, h: 1080, scale: 1.0, primary: x == 0 };
        let ids: Vec<_> = in_reading_order(vec![at("c", 1920, 0), at("b", 0, 1080), at("d", -1920, 40), at("a", 0, 0)])
            .into_iter()
            .map(|d| d.id)
            .collect();
        assert_eq!(ids, ["d", "a", "b", "c"]);
    }
}
