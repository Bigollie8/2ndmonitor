//! Bringing the dashboard back after WebView2 loses a process.
//!
//! WebView2 replaces its own GPU and utility processes. It does not bring back
//! a page whose renderer died, nor anything once its browser process is gone,
//! and an unattended screen would stay dead until somebody noticed.

use parking_lot::Mutex;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Failure {
    /// Every webview is gone and cannot be reloaded.
    BrowserExited,
    /// The page was replaced by an error page.
    PageExited,
    /// Raised again every few seconds for as long as it lasts.
    PageUnresponsive,
}

#[derive(Debug, PartialEq)]
enum Action {
    Nothing,
    Reload,
    Restart,
    /// Recovering is not helping; stop and say so.
    GiveUp,
}

const BUDGET: usize = 3;
const BUDGET_SECS: u64 = 600;
/// A busy page is not a dead one.
const UNRESPONSIVE_SECS: u64 = 30;
/// Longer than this between two reports means the page recovered in between.
const UNRESPONSIVE_GAP_SECS: u64 = 45;

#[derive(Debug, Default)]
struct History {
    /// When each recovery happened, in seconds.
    recoveries: Vec<u64>,
    /// First and latest report of the current unresponsive spell.
    unresponsive: Option<(u64, u64)>,
}

fn decide(failure: Failure, main: bool, now: u64, history: &mut History) -> Action {
    let action = match failure {
        // Every webview hears about it; the main one acts for all of them.
        Failure::BrowserExited if !main => return Action::Nothing,
        Failure::BrowserExited => Action::Restart,
        Failure::PageExited => Action::Reload,
        Failure::PageUnresponsive => {
            let since = match history.unresponsive {
                Some((first, last)) if now.saturating_sub(last) <= UNRESPONSIVE_GAP_SECS => first,
                _ => now,
            };
            history.unresponsive = Some((since, now));
            if now.saturating_sub(since) < UNRESPONSIVE_SECS {
                return Action::Nothing;
            }
            Action::Reload
        }
    };
    history.unresponsive = None;
    history.recoveries.retain(|at| now.saturating_sub(*at) < BUDGET_SECS);
    if history.recoveries.len() >= BUDGET {
        return Action::GiveUp;
    }
    history.recoveries.push(now);
    action
}

/// By webview label: a web tile that keeps crashing must not use up the
/// dashboard's own recoveries.
static HISTORY: Mutex<Option<HashMap<String, History>>> = Mutex::new(None);
static RECOVERED: AtomicBool = AtomicBool::new(false);
static GAVE_UP: AtomicBool = AtomicBool::new(false);

/// Whether the page should mention that it has just been brought back.
pub fn take_recovered() -> bool {
    RECOVERED.swap(false, Ordering::Relaxed)
}

/// Called from inside a WebView2 event, so everything it leads to happens
/// later, from another thread: WebView2 must not be called back from there.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn on_failure(app: &AppHandle, label: &str, failure: Failure) {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
    let main = label == "main";
    let (action, recoveries) = {
        let mut all = HISTORY.lock();
        let history = all.get_or_insert_with(HashMap::new).entry(label.to_string()).or_default();
        (decide(failure, main, now, history), history.recoveries.clone())
    };
    if action == Action::Nothing {
        return;
    }
    let (app, label) = (app.clone(), label.to_string());
    let _ = std::thread::Builder::new().name("webview-recovery".into()).spawn(move || {
        crate::crash_log::record(&app, &format!("recovery label={label} failure={failure:?} action={action:?}"));
        std::thread::sleep(Duration::from_millis(500));
        match action {
            Action::Nothing => {}
            Action::Reload => {
                if main {
                    RECOVERED.store(true, Ordering::Relaxed);
                    crate::webtiles::close_leftover(&app);
                }
                if let Some(Err(e)) = app.get_webview(&label).map(|w| w.reload()) {
                    crate::crash_log::record(&app, &format!("recovery reload failed label={label}: {e}"));
                }
            }
            Action::Restart => {
                let hidden = !crate::WINDOW_VISIBLE.load(Ordering::Relaxed);
                std::env::set_var(NOTE, write_note(hidden, &recoveries));
                // Not restart(): on the main thread that skips the exit event,
                // and with it saving the window's place and letting go of the
                // single-instance lock the new process needs.
                app.request_restart();
            }
            Action::GiveUp if main => ask(&app),
            Action::GiveUp => {}
        }
    });
}

fn ask(app: &AppHandle) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    if GAVE_UP.swap(true, Ordering::Relaxed) {
        return;
    }
    let restart = app.clone();
    app.dialog()
        .message(
            "The dashboard keeps stopping, so it is no longer being restarted by itself.\n\n\
             Safe mode pauses visualizers, media, system readings and add-ons, which usually \
             helps. From there you can report the problem, or restart normally.",
        )
        .title("Second-Monitor Hub")
        .kind(MessageDialogKind::Error)
        .buttons(MessageDialogButtons::OkCancelCustom("Restart in safe mode".into(), "Not now".into()))
        .show(move |yes| {
            GAVE_UP.store(false, Ordering::Relaxed);
            if yes {
                crate::recovery::restart(&restart, true);
            }
        });
}

/// Tells the restarted process that it is one, and how often this has happened,
/// so that a browser process that dies at every start cannot loop for ever.
const NOTE: &str = "HUB_RECOVERY";

fn write_note(hidden: bool, recoveries: &[u64]) -> String {
    let times: Vec<String> = recoveries.iter().map(u64::to_string).collect();
    format!("{};{}", u8::from(hidden), times.join(","))
}

fn read_note(note: &str) -> Option<(bool, Vec<u64>)> {
    let (hidden, times) = note.split_once(';')?;
    Some((hidden == "1", times.split(',').filter_map(|t| t.parse().ok()).collect()))
}

/// Some(hidden) when this process replaces one whose WebView2 died.
pub fn take_restart_note() -> Option<bool> {
    let note = std::env::var(NOTE).ok()?;
    // Or an ordinary restart later on would pass it along.
    std::env::remove_var(NOTE);
    let (hidden, recoveries) = read_note(&note)?;
    let main = History { recoveries, unresponsive: None };
    HISTORY.lock().get_or_insert_with(HashMap::new).insert("main".into(), main);
    RECOVERED.store(true, Ordering::Relaxed);
    Some(hidden)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_dead_page_is_reloaded_and_a_dead_browser_restarts_the_app_once() {
        let mut h = History::default();
        assert_eq!(decide(Failure::PageExited, true, 0, &mut h), Action::Reload);
        assert_eq!(decide(Failure::BrowserExited, true, 1, &mut h), Action::Restart);
        assert_eq!(decide(Failure::BrowserExited, false, 1, &mut History::default()), Action::Nothing);
    }

    #[test]
    fn three_recoveries_in_ten_minutes_then_stop() {
        let mut h = History::default();
        for t in [0, 100, 200] {
            assert_eq!(decide(Failure::PageExited, true, t, &mut h), Action::Reload);
        }
        assert_eq!(decide(Failure::PageExited, true, 300, &mut h), Action::GiveUp);
        assert_eq!(decide(Failure::PageExited, true, 650, &mut h), Action::Reload, "the first two have aged out");
    }

    #[test]
    fn a_page_that_is_only_busy_is_left_alone() {
        let mut h = History::default();
        assert_eq!(decide(Failure::PageUnresponsive, true, 0, &mut h), Action::Nothing);
        assert_eq!(decide(Failure::PageUnresponsive, true, 15, &mut h), Action::Nothing);
        // It came back, and is busy again minutes later: a new spell.
        assert_eq!(decide(Failure::PageUnresponsive, true, 300, &mut h), Action::Nothing);
        assert_eq!(decide(Failure::PageUnresponsive, true, 315, &mut h), Action::Nothing);
        assert_eq!(decide(Failure::PageUnresponsive, true, 330, &mut h), Action::Reload);
        assert_eq!(h.recoveries, [330], "only what was acted on counts");
    }

    #[test]
    fn the_restart_note_round_trips() {
        assert_eq!(read_note(&write_note(true, &[5, 60])), Some((true, vec![5, 60])));
        assert_eq!(read_note(&write_note(false, &[])), Some((false, vec![])));
        assert_eq!(read_note("junk"), None);
    }
}
