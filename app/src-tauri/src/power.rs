//! What the PC is busy with, so the dashboard can step back: a fullscreen app
//! in front, running on battery, or nobody able to see the screen (locked,
//! screen saver, displays off).
//!
//! This module only reports facts. What to do about a game or the battery is
//! decided in the page from the person's settings (`src/state/powerMode.ts`).
//! `away` is the one fact the backend acts on itself, through
//! [`crate::desktop_visible`]: background work idles as if the window were
//! minimized. A connected phone still counts as someone watching.
//!
//! Windows only. Elsewhere the facts never change from "nothing special".

use parking_lot::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[cfg_attr(not(windows), allow(dead_code))]
pub struct FullscreenApp {
    /// Lowercased executable name without `.exe`; empty when Windows won't say.
    pub app: String,
    /// It is on the hub's own monitor, so the hub cannot be seen.
    pub covers_hub: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize)]
pub struct PowerFacts {
    pub game: Option<FullscreenApp>,
    /// On battery, or Windows' own battery/energy saver is on.
    pub battery: bool,
    pub away: bool,
}

static FACTS: Mutex<PowerFacts> =
    parking_lot::const_mutex(PowerFacts { game: None, battery: false, away: false });
/// Its own flag rather than a write to WINDOW_VISIBLE: minimizing and restoring
/// must not overwrite it, nor the other way round.
static AWAY: AtomicBool = AtomicBool::new(false);

pub fn away() -> bool {
    AWAY.load(Ordering::Relaxed)
}

/// For a page that loaded after the last `hub://power` event.
#[tauri::command]
pub fn power_state() -> PowerFacts {
    FACTS.lock().clone()
}

#[cfg(windows)]
pub use winimpl::spawn;

#[cfg(not(windows))]
pub fn spawn(_app: tauri::AppHandle) {}

#[cfg(any(windows, test))]
mod rules {
    use std::time::{Duration, Instant};

    /// A value that only changes once the new reading has lasted `hold`.
    pub struct Held<T> {
        pub current: T,
        pending: Option<(T, Instant)>,
    }

    impl<T: PartialEq + Clone> Held<T> {
        pub fn new(current: T) -> Self {
            Self { current, pending: None }
        }

        pub fn update(&mut self, seen: T, now: Instant, hold: Duration) {
            if seen == self.current {
                self.pending = None;
                return;
            }
            let since = match &self.pending {
                Some((value, since)) if *value == seen => *since,
                _ => now,
            };
            if now.duration_since(since) >= hold {
                self.current = seen;
                self.pending = None;
            } else {
                self.pending = Some((seen, since));
            }
        }
    }

    /// left, top, right, bottom
    pub type Edges = (i32, i32, i32, i32);

    /// Does this window fill its monitor the way a game does? A maximized
    /// ordinary window also covers a monitor that has no taskbar, which is
    /// normal on a second screen, so those are told apart by their frame.
    pub fn fills_monitor(window: Edges, monitor: Edges, maximized: bool, has_frame: bool) -> bool {
        let covers = window.0 <= monitor.0
            && window.1 <= monitor.1
            && window.2 >= monitor.2
            && window.3 >= monitor.3;
        covers && !(maximized && has_frame)
    }

    /// The desktop, Start, Search, the lock screen and the like are drawn in
    /// screen-sized windows too.
    pub fn is_shell(app: &str, class: &str) -> bool {
        matches!(
            app,
            "explorer" | "lockapp" | "logonui" | "searchhost" | "startmenuexperiencehost"
                | "shellexperiencehost" | "textinputhost" | "snippingtool" | "screenclippinghost"
        ) || matches!(class, "Progman" | "WorkerW" | "Shell_TrayWnd" | "Windows.UI.Core.CoreWindow")
    }

    /// What one look at a window showed. The handles are only compared.
    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct Seen {
        pub id: isize,
        pub monitor: isize,
        /// On screen and filling its monitor, whoever it belongs to.
        pub fills: bool,
        /// One of the hub's own windows.
        pub ours: bool,
        pub app: String,
        pub class: String,
    }

    impl Seen {
        fn is_game(&self) -> bool {
            self.fills && !self.ours && !is_shell(&self.app, &self.class)
        }

        /// The Alt+Tab switcher, Start, the desktop: having the focus says
        /// nothing about what is on screen. A File Explorer window does.
        fn is_passing(&self) -> bool {
            is_shell(&self.app, &self.class) && self.class != "CabinetWClass"
        }
    }

    /// Which window is the game: the one in front, or else the one reported
    /// last time (`last`, as it is now). Answering a message or pausing a song
    /// on the other monitor takes the focus, not the game off the screen.
    pub fn pick_game(front: Option<Seen>, last: Option<Seen>) -> Option<Seen> {
        let covered_monitor = match front {
            Some(f) if f.is_game() => return Some(f),
            Some(f) if !f.is_passing() => Some(f.monitor),
            // Nothing has the focus while it moves from one window to another.
            _ => None,
        };
        last.filter(|l| l.is_game() && Some(l.monitor) != covered_monitor)
    }

    /// `floating`: the hub's own F11 mode stays above other windows.
    pub fn covers_hub(game_monitor: isize, hub_monitor: Option<isize>, floating: bool) -> bool {
        !floating && hub_monitor == Some(game_monitor)
    }

    pub fn app_name(path: &str) -> String {
        let file = path.rsplit(['\\', '/']).next().unwrap_or(path).to_lowercase();
        file.strip_suffix(".exe").map(str::to_string).unwrap_or(file)
    }
}

#[cfg(windows)]
mod winimpl {
    use super::rules::{app_name, covers_hub, fills_monitor, pick_game, Edges, Held, Seen};
    use super::{FullscreenApp, PowerFacts, AWAY, FACTS};
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::{Duration, Instant};
    use tauri::{AppHandle, Emitter, Manager};
    use windows::core::PWSTR;
    use windows::Win32::Foundation::{CloseHandle, HANDLE, HWND, RECT};
    use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, HMONITOR, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows::Win32::System::Power::{
        GetSystemPowerStatus, PowerSettingRegisterNotification,
        DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS, POWERBROADCAST_SETTING, SYSTEM_POWER_STATUS,
    };
    use windows::Win32::System::RemoteDesktop::{
        WTSFreeMemory, WTSQuerySessionInformationW, WTSSessionInfoEx, WTSINFOEXW,
        WTS_CURRENT_SESSION, WTS_SESSIONSTATE_LOCK,
    };
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_FORMAT,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::UI::Shell::{
        SHQueryUserNotificationState, QUERY_USER_NOTIFICATION_STATE, QUNS_NOT_PRESENT,
        QUNS_RUNNING_D3D_FULL_SCREEN,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetClassNameW, GetForegroundWindow, GetWindowLongW, GetWindowRect,
        GetWindowThreadProcessId, IsIconic, IsWindowVisible, IsZoomed, DEVICE_NOTIFY_CALLBACK,
        GWL_EXSTYLE, GWL_STYLE, WS_CAPTION, WS_EX_TOPMOST, WS_THICKFRAME,
    };

    const TICK: Duration = Duration::from_secs(1);
    /// Long enough that alt-tabbing through windows does not flap.
    const GAME_HOLD: Duration = Duration::from_secs(3);
    const POWER_HOLD: Duration = Duration::from_secs(2);

    static DISPLAY_OFF: AtomicBool = AtomicBool::new(false);

    /// Windows calls this on its own thread, once at registration and then on
    /// every change. 0 = off, 1 = on, 2 = dimmed.
    unsafe extern "system" fn on_display_state(_: *const c_void, _: u32, setting: *const c_void) -> u32 {
        // SAFETY: the setting is null or a POWERBROADCAST_SETTING valid for this call.
        if let Some(s) = (setting as *const POWERBROADCAST_SETTING).as_ref() {
            if s.DataLength >= 1 {
                DISPLAY_OFF.store(s.Data[0] == 0, Ordering::Relaxed);
            }
        }
        0
    }

    fn watch_displays() {
        // From winnt.h; declared here to avoid a whole feature for one constant.
        const GUID_CONSOLE_DISPLAY_STATE: windows::core::GUID =
            windows::core::GUID::from_u128(0x6fe69556_704a_47a0_8f24_c28d936fda47);
        // Both live for the rest of the process: the registration is never undone.
        let params = Box::leak(Box::new(DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS {
            Callback: Some(on_display_state),
            Context: std::ptr::null_mut(),
        }));
        let mut handle: *mut c_void = std::ptr::null_mut();
        // SAFETY: with DEVICE_NOTIFY_CALLBACK the recipient is a pointer to `params`.
        let err = unsafe {
            PowerSettingRegisterNotification(
                &GUID_CONSOLE_DISPLAY_STATE,
                DEVICE_NOTIFY_CALLBACK,
                HANDLE(params as *mut _ as *mut c_void),
                &mut handle,
            )
        };
        if err.is_err() {
            eprintln!("power: cannot watch the display state: {err:?}");
        }
    }

    /// Call from setup, where asking the window for its handle cannot block.
    pub fn spawn(app: AppHandle) {
        let hub = app
            .get_webview_window("main")
            .and_then(|w| w.hwnd().ok())
            .map_or(0, |h| h.0 as isize);
        watch_displays();
        let handle = app.clone();
        crate::supervise::supervise(&handle, "power", move || run(app.clone(), hub));
    }

    fn run(app: AppHandle, hub: isize) {
        let mut game = Held::new(None::<FullscreenApp>);
        let mut battery = Held::new(false);
        let mut away = Held::new(false);
        let mut tracker = Tracker::default();
        loop {
            std::thread::sleep(TICK);
            let now = Instant::now();
            // SAFETY: no arguments; plain query.
            let quns = unsafe { SHQueryUserNotificationState() }.unwrap_or_default();

            let absent = DISPLAY_OFF.load(Ordering::Relaxed) || quns == QUNS_NOT_PRESENT || session_locked();
            away.update(absent, now, if absent { POWER_HOLD } else { Duration::ZERO });
            battery.update(on_battery(), now, POWER_HOLD);
            // Coming back into view must not wait.
            let hold = if game.current.as_ref().is_some_and(|g| g.covers_hub) { Duration::ZERO } else { GAME_HOLD };
            game.update(tracker.look(HWND(hub as *mut c_void), quns), now, hold);

            let facts = PowerFacts {
                game: game.current.clone(),
                battery: battery.current,
                away: away.current,
            };
            if *FACTS.lock() == facts {
                continue;
            }
            let back = AWAY.swap(facts.away, Ordering::Relaxed) && !facts.away;
            *FACTS.lock() = facts.clone();
            let _ = app.emit("hub://power", facts);
            if back {
                crate::mixer::desktop_returned();
            }
        }
    }

    /// Remembers the game reported last; `rules::pick_game` says why.
    #[derive(Default)]
    struct Tracker {
        last: isize,
        last_app: String,
    }

    impl Tracker {
        fn look(&mut self, hub: HWND, quns: QUERY_USER_NOTIFICATION_STATE) -> Option<FullscreenApp> {
            // SAFETY: window queries tolerate stale or null handles and fail.
            unsafe {
                let front = self.see(GetForegroundWindow(), quns == QUNS_RUNNING_D3D_FULL_SCREEN);
                let last = self.see(HWND(self.last as *mut c_void), false);
                let Some(game) = pick_game(front, last) else {
                    *self = Self::default();
                    return None;
                };
                self.last = game.id;
                self.last_app.clone_from(&game.app);
                let floating = GetWindowLongW(hub, GWL_EXSTYLE) as u32 & WS_EX_TOPMOST.0 != 0;
                let hub_monitor = (!hub.is_invalid())
                    .then(|| MonitorFromWindow(hub, MONITOR_DEFAULTTONEAREST).0 as isize);
                Some(FullscreenApp { app: game.app, covers_hub: covers_hub(game.monitor, hub_monitor, floating) })
            }
        }

        /// `None` when there is no such window. `exclusive`: Windows itself says
        /// this one has the screen.
        unsafe fn see(&self, hwnd: HWND, exclusive: bool) -> Option<Seen> {
            let mut pid = 0u32;
            if hwnd.is_invalid() || GetWindowThreadProcessId(hwnd, Some(&mut pid)) == 0 {
                return None;
            }
            let id = hwnd.0 as isize;
            let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
            let app = if id == self.last {
                self.last_app.clone()
            } else {
                process_path(pid).map(|p| app_name(&p)).unwrap_or_default()
            };
            Some(Seen {
                id,
                monitor: monitor.0 as isize,
                fills: on_screen(hwnd) && (exclusive || fills(hwnd, monitor)),
                ours: pid == std::process::id(),
                app,
                class: class_name(hwnd),
            })
        }
    }

    /// Not hidden, minimized or on another virtual desktop.
    unsafe fn on_screen(hwnd: HWND) -> bool {
        let mut cloaked = 0u32;
        let _ = DwmGetWindowAttribute(
            hwnd, DWMWA_CLOAKED, &mut cloaked as *mut u32 as *mut c_void, std::mem::size_of::<u32>() as u32,
        );
        cloaked == 0 && IsWindowVisible(hwnd).as_bool() && !IsIconic(hwnd).as_bool()
    }

    unsafe fn fills(hwnd: HWND, monitor: HMONITOR) -> bool {
        let mut info = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
        let mut rect = RECT::default();
        if !GetMonitorInfoW(monitor, &mut info).as_bool() || GetWindowRect(hwnd, &mut rect).is_err() {
            return false;
        }
        let style = GetWindowLongW(hwnd, GWL_STYLE) as u32;
        let framed = style & WS_CAPTION.0 == WS_CAPTION.0 || style & WS_THICKFRAME.0 != 0;
        fills_monitor(edges(rect), edges(info.rcMonitor), IsZoomed(hwnd).as_bool(), framed)
    }

    fn edges(r: RECT) -> Edges {
        (r.left, r.top, r.right, r.bottom)
    }

    unsafe fn class_name(hwnd: HWND) -> String {
        let mut buf = [0u16; 128];
        let len = GetClassNameW(hwnd, &mut buf).max(0) as usize;
        String::from_utf16_lossy(&buf[..len])
    }

    /// Asks for the least access, which also works for elevated and
    /// anti-cheat protected games.
    unsafe fn process_path(pid: u32) -> Option<String> {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(process, PROCESS_NAME_FORMAT(0), PWSTR(buf.as_mut_ptr()), &mut len);
        let _ = CloseHandle(process);
        ok.ok()?;
        Some(String::from_utf16_lossy(&buf[..len as usize]))
    }

    fn on_battery() -> bool {
        let mut s = SYSTEM_POWER_STATUS::default();
        // SAFETY: `s` is a valid out parameter. ACLineStatus: 0 = unplugged,
        // 255 = unknown. SystemStatusFlag: 1 = battery/energy saver on.
        unsafe { GetSystemPowerStatus(&mut s) }.is_ok() && (s.ACLineStatus == 0 || s.SystemStatusFlag == 1)
    }

    fn session_locked() -> bool {
        let mut buf = PWSTR::null();
        let mut bytes = 0u32;
        // SAFETY: on success `buf` points at `bytes` bytes that we free.
        unsafe {
            let asked = WTSQuerySessionInformationW(
                HANDLE::default(), WTS_CURRENT_SESSION, WTSSessionInfoEx, &mut buf, &mut bytes,
            );
            if asked.is_err() || buf.is_null() {
                return false;
            }
            let locked = bytes as usize >= std::mem::size_of::<WTSINFOEXW>() && {
                let info = &*(buf.0 as *const WTSINFOEXW);
                info.Level == 1 && info.Data.WTSInfoExLevel1.SessionFlags == WTS_SESSIONSTATE_LOCK as i32
            };
            WTSFreeMemory(buf.0 as *mut c_void);
            locked
        }
    }

    /// Prints the raw readings of this PC. Run by hand:
    /// `cargo test power_probe -- --ignored --nocapture`
    #[test]
    #[ignore = "reads the live desktop"]
    fn power_probe() {
        watch_displays();
        std::thread::sleep(Duration::from_millis(300));
        let quns = unsafe { SHQueryUserNotificationState() };
        println!("notification state {quns:?}, locked {}, display off {}, battery {}, fullscreen {:?}",
            session_locked(), DISPLAY_OFF.load(Ordering::Relaxed), on_battery(),
            Tracker::default().look(HWND::default(), quns.clone().unwrap_or_default()));
    }
}

#[cfg(test)]
mod tests {
    use super::rules::*;
    use std::time::{Duration, Instant};

    #[test]
    fn a_change_counts_once_it_has_lasted() {
        let start = Instant::now();
        let at = |s: u64| start + Duration::from_secs(s);
        let hold = Duration::from_secs(3);
        let mut held = Held::new(false);
        held.update(true, at(0), hold);
        held.update(true, at(2), hold);
        assert!(!held.current);
        held.update(false, at(3), hold); // alt-tabbed away: start over
        held.update(true, at(4), hold);
        held.update(true, at(6), hold);
        assert!(!held.current);
        held.update(true, at(7), hold);
        assert!(held.current);
        held.update(false, at(8), Duration::ZERO);
        assert!(!held.current, "no hold means at once");
    }

    #[test]
    fn a_maximized_window_is_not_a_game() {
        let monitor = (1920, 0, 3840, 1080);
        assert!(fills_monitor(monitor, monitor, false, false), "borderless game");
        assert!(fills_monitor(monitor, monitor, true, false), "borderless game that is maximized");
        assert!(!fills_monitor((1912, -8, 3848, 1088), monitor, true, true), "maximized, no taskbar here");
        assert!(!fills_monitor((1920, 0, 3840, 1040), monitor, false, false), "stops at the taskbar");
        assert!(!fills_monitor((0, 0, 1920, 1080), monitor, false, false), "another monitor");
    }

    #[test]
    fn names_and_shell_windows() {
        assert_eq!(app_name(r"C:\Games\Elden Ring\EldenRing.exe"), "eldenring");
        assert_eq!(app_name("odd"), "odd");
        assert!(is_shell("explorer", "anything"));
        assert!(is_shell("", "WorkerW"));
        assert!(!is_shell("eldenring", "UnrealWindow"));
    }

    const GAME_MONITOR: isize = 1;
    const OTHER_MONITOR: isize = 2;

    fn window(id: isize, monitor: isize, app: &str, class: &str) -> Seen {
        Seen { id, monitor, fills: false, ours: false, app: app.into(), class: class.into() }
    }

    fn game() -> Seen {
        Seen { fills: true, ..window(10, GAME_MONITOR, "eldenring", "UnrealWindow") }
    }

    /// Whether the game is still reported after each look, given what was in
    /// front each time. The game itself stays on screen throughout.
    fn reported(fronts: Vec<Option<Seen>>) -> Vec<bool> {
        let mut last = None;
        fronts
            .into_iter()
            .map(|front| {
                last = pick_game(front, last.take().map(|_: Seen| game()));
                last.as_ref().is_some_and(|g| g.id == game().id)
            })
            .collect()
    }

    #[test]
    fn a_game_survives_alt_tab_to_the_other_monitor() {
        let switcher = Seen { fills: true, ..window(20, GAME_MONITOR, "explorer", "XamlExplorerHostIslandWindow") };
        let desktop = Seen { fills: true, ..window(21, GAME_MONITOR, "explorer", "Progman") };
        let chat = window(30, OTHER_MONITOR, "discord", "Chrome_WidgetWin_1");
        let hub = Seen { ours: true, fills: true, ..window(40, OTHER_MONITOR, "second-monitor-hub", "Tauri") };
        for passing in [Some(switcher), Some(desktop), None] {
            assert_eq!(
                reported(vec![Some(game()), passing, Some(chat.clone()), Some(hub.clone())]),
                [true; 4],
            );
        }
    }

    #[test]
    fn a_real_window_over_the_game_ends_it() {
        let chat = window(30, GAME_MONITOR, "discord", "Chrome_WidgetWin_1");
        let files = window(31, GAME_MONITOR, "explorer", "CabinetWClass");
        let hub = Seen { ours: true, ..window(40, GAME_MONITOR, "second-monitor-hub", "Tauri") };
        for over in [chat, files, hub] {
            let elsewhere = window(50, OTHER_MONITOR, "notepad", "Notepad");
            assert_eq!(reported(vec![Some(game()), Some(over), Some(elsewhere)]), [true, false, false]);
        }
    }

    #[test]
    fn a_game_that_left_the_screen_is_not_kept() {
        let chat = window(30, OTHER_MONITOR, "discord", "Chrome_WidgetWin_1");
        let minimized = Seen { fills: false, ..game() };
        assert_eq!(pick_game(Some(chat.clone()), Some(minimized.clone())), None);
        assert_eq!(pick_game(None, Some(minimized)), None);
        assert_eq!(pick_game(Some(chat), None), None, "closed");
    }

    #[test]
    fn the_hub_and_the_shell_are_never_the_game() {
        let hub = Seen { ours: true, fills: true, ..window(40, OTHER_MONITOR, "second-monitor-hub", "Tauri") };
        let desktop = Seen { fills: true, ..window(21, GAME_MONITOR, "explorer", "WorkerW") };
        assert_eq!(pick_game(Some(hub), None), None);
        assert_eq!(pick_game(Some(desktop), None), None);
        let next = Seen { id: 11, app: "hades".into(), ..game() };
        assert_eq!(pick_game(Some(next.clone()), Some(game())), Some(next), "the one in front wins");
    }

    #[test]
    fn a_game_covers_the_hub_only_on_its_monitor() {
        assert!(covers_hub(GAME_MONITOR, Some(GAME_MONITOR), false));
        assert!(!covers_hub(GAME_MONITOR, Some(GAME_MONITOR), true), "the hub floats above it");
        assert!(!covers_hub(GAME_MONITOR, Some(OTHER_MONITOR), false));
        assert!(!covers_hub(GAME_MONITOR, None, false));
    }
}
