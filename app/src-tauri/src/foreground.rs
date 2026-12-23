//! Foreground window tracking. Exposes a single command that returns the
//! current foreground app's executable name and window title. The frontend
//! polls this and accumulates a running time-per-app tally locally.

#[cfg(windows)]
use windows::Win32::{
    Foundation::{CloseHandle, HMODULE, HWND, MAX_PATH},
    System::ProcessStatus::GetModuleBaseNameW,
    System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_VM_READ},
    UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId},
};

#[derive(serde::Serialize, Default)]
pub struct ForegroundInfo {
    /// Process executable name without path (e.g. "chrome.exe"); on macOS the
    /// app's display name (e.g. "Google Chrome"). Empty when unavailable.
    pub process_name: String,
    /// macOS bundle identifier (e.g. "com.microsoft.VSCode"). Empty elsewhere.
    pub bundle_id: String,
    /// Title of the foreground window. May be empty for some chromeless apps.
    pub window_title: String,
    /// PID of the foreground process — useful for the frontend to dedupe rapid
    /// title changes inside the same app (e.g., browser tab switches).
    pub pid: u32,
    /// Seconds since the last keyboard or mouse input, so the tile can stop
    /// crediting the front app once nobody is there. 0 when unknown.
    pub idle_secs: u32,
}

#[cfg(windows)]
fn idle_secs() -> u32 {
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
    // Declared here because it is the only thing we'd need the
    // Win32_System_SystemInformation feature for.
    #[link(name = "kernel32")]
    extern "system" {
        fn GetTickCount() -> u32;
    }
    let mut info = LASTINPUTINFO { cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
    // SAFETY: `info` is a valid LASTINPUTINFO with its size set.
    unsafe {
        if !GetLastInputInfo(&mut info).as_bool() {
            return 0;
        }
        idle_from_ticks(GetTickCount(), info.dwTime)
    }
}

/// Both counters are 32-bit milliseconds since boot and wrap every 49.7 days.
#[cfg_attr(not(windows), allow(dead_code))]
fn idle_from_ticks(now: u32, last_input: u32) -> u32 {
    now.wrapping_sub(last_input) / 1000
}

#[tauri::command]
pub fn foreground_get() -> ForegroundInfo {
    #[cfg(windows)]
    unsafe {
        let hwnd: HWND = GetForegroundWindow();
        if hwnd.is_invalid() {
            return ForegroundInfo { idle_secs: idle_secs(), ..Default::default() };
        }
        // Window title.
        let len = GetWindowTextLengthW(hwnd) as usize;
        let mut title = String::new();
        if len > 0 {
            let mut buf = vec![0u16; len + 1];
            let copied = GetWindowTextW(hwnd, &mut buf) as usize;
            if copied > 0 {
                title = String::from_utf16_lossy(&buf[..copied]);
            }
        }

        // PID + process name.
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        let process_name = if pid != 0 {
            process_name_for_pid(pid).unwrap_or_default()
        } else {
            String::new()
        };

        ForegroundInfo { process_name, window_title: title, pid, idle_secs: idle_secs(), ..Default::default() }
    }
    #[cfg(target_os = "macos")]
    {
        macos::foreground_get()
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        ForegroundInfo::default()
    }
}

#[cfg(windows)]
unsafe fn process_name_for_pid(pid: u32) -> Option<String> {
    let handle = OpenProcess(
        PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ,
        false,
        pid,
    )
    .ok()?;
    let mut buf = vec![0u16; MAX_PATH as usize];
    let len = GetModuleBaseNameW(handle, HMODULE::default(), &mut buf);
    let _ = CloseHandle(handle);
    if len == 0 {
        return None;
    }
    Some(String::from_utf16_lossy(&buf[..len as usize]))
}

#[cfg(target_os = "macos")]
mod macos {
    use objc2_app_kit::NSWorkspace;

    use super::ForegroundInfo;

    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        fn CGEventSourceSecondsSinceLastEventType(state_id: i32, event_type: u32) -> f64;
    }

    fn idle_secs() -> u32 {
        const COMBINED_SESSION_STATE: i32 = 0;
        const ANY_INPUT_EVENT: u32 = u32::MAX;
        // SAFETY: takes two plain values, needs no permission; `as` saturates.
        unsafe { CGEventSourceSecondsSinceLastEventType(COMBINED_SESSION_STATE, ANY_INPUT_EVENT) as u32 }
    }

    pub fn foreground_get() -> ForegroundInfo {
        // SAFETY: `sharedWorkspace`, `frontmostApplication`, `localizedName`,
        // `bundleIdentifier` and `processIdentifier` are simple read-only Objective-C message
        // sends with no additional preconditions; the returned `Retained`
        // values manage their own reference counts.
        unsafe {
            let workspace = NSWorkspace::sharedWorkspace();
            let Some(app) = workspace.frontmostApplication() else {
                return ForegroundInfo::default();
            };

            let process_name = app
                .localizedName()
                .map(|name| name.to_string())
                .unwrap_or_default();
            let bundle_id = app.bundleIdentifier().map(|id| id.to_string()).unwrap_or_default();
            let pid = app.processIdentifier();

            ForegroundInfo {
                process_name,
                bundle_id,
                // Window title requires `CGWindowListCopyWindowInfo` plus a
                // user-granted Accessibility permission, which is out of
                // scope here. The frontend already tolerates an empty title.
                window_title: String::new(),
                pid: pid as u32,
                idle_secs: idle_secs(),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::idle_from_ticks;

    #[test]
    fn idle_time_survives_the_tick_counter_wrapping() {
        assert_eq!(idle_from_ticks(10_000, 4_000), 6);
        assert_eq!(idle_from_ticks(2_000, u32::MAX - 2_999), 5);
    }
}
