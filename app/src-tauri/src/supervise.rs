//! Background workers that outlive a panic.
//!
//! Each worker feeds one part of the dashboard, so a slip in one (an odd
//! Discord payload once did it) should cost that part for a moment, not close
//! the app. The panic hook has already written the details to crash.log by the
//! time anything here runs. What cannot be restarted is reported instead:
//! nothing may stop silently.

use parking_lot::Mutex;
use serde::Serialize;
use std::cell::Cell;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Runtime};

/// Mirrored by `WorkerDown` in `src/state/workerHealth.ts`.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct WorkerDown {
    pub name: String,
    /// False: it stays down until the app is restarted.
    pub restarting: bool,
}

/// Names of what is down for good, for a page that loads after it happened.
static STOPPED: Mutex<Vec<String>> = Mutex::new(Vec::new());

thread_local! {
    /// This thread's panics are handled by whoever set it.
    static HANDLED: Cell<bool> = const { Cell::new(false) };
}

const MAX_FAILURES: u32 = 5;
/// Running this long means whatever went wrong before is over.
const HEALTHY: Duration = Duration::from_secs(300);

/// How long to wait before starting again, or None to stop trying.
fn backoff(failures: u32) -> Option<Duration> {
    (failures <= MAX_FAILURES).then(|| Duration::from_secs((1u64 << (2 * failures.clamp(1, 4) - 2)).min(60)))
}

fn handled<T>(f: impl FnOnce() -> T) -> Result<T, ()> {
    HANDLED.with(|h| h.set(true));
    // Shared locks are parking_lot ones, which a panic releases without
    // poisoning. Weather's refetch flag needs a std one for its Condvar and
    // recovers from poisoning itself. Workers rebuild the rest as they start.
    let result = catch_unwind(AssertUnwindSafe(f)).map_err(drop);
    HANDLED.with(|h| h.set(false));
    result
}

/// Run `body` on its own thread, starting it again if it panics. A body that
/// returns has finished and stays finished.
pub fn supervise<R: Runtime>(app: &AppHandle<R>, name: &'static str, mut body: impl FnMut() + Send + 'static) {
    let handle = app.clone();
    let spawned = std::thread::Builder::new().name(name.into()).spawn(move || {
        let mut failures = 0;
        loop {
            let started = Instant::now();
            if handled(&mut body).is_ok() {
                return;
            }
            if started.elapsed() >= HEALTHY {
                failures = 0;
            }
            failures += 1;
            let wait = backoff(failures);
            report(&handle, name, wait.is_some());
            match wait {
                Some(wait) => std::thread::sleep(wait),
                None => return,
            }
        }
    });
    if spawned.is_err() {
        report(app, name, false);
    }
}

/// Run something once whose caller needs to hear about a panic as an error.
pub fn caught<T>(f: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    handled(f).unwrap_or_else(|()| Err("Something went wrong inside the app. Please try again.".into()))
}

/// From the panic hook, for every panic. A thread nobody is watching is about
/// to end, so say so. Not from the hook's own thread: it may hold the very
/// locks that emitting needs.
pub fn on_panic<R: Runtime>(app: &AppHandle<R>, thread: &str) {
    // tokio catches these itself and hands them to whoever awaits the task.
    if HANDLED.with(Cell::get) || thread == "main" || thread.starts_with("tokio") {
        return;
    }
    let (app, name) = (app.clone(), thread.to_string());
    let _ = std::thread::Builder::new().spawn(move || report(&app, &name, false));
}

pub fn report<R: Runtime>(app: &AppHandle<R>, name: &str, restarting: bool) {
    if !restarting {
        let mut stopped = STOPPED.lock();
        if !stopped.iter().any(|n| n == name) {
            stopped.push(name.to_string());
        }
    }
    let what = if restarting { "restarting" } else { "stopped" };
    crate::crash_log::record(app, &format!("worker down name={name} {what}"));
    let _ = app.emit("worker:down", WorkerDown { name: name.to_string(), restarting });
}

pub fn stopped() -> Vec<String> {
    STOPPED.lock().clone()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restarts_back_off_and_end() {
        let waits: Vec<_> = (1..=6).map(|n| backoff(n).map(|d| d.as_secs())).collect();
        assert_eq!(waits, [Some(1), Some(4), Some(16), Some(60), Some(60), None]);
    }

    #[test]
    fn a_panic_is_an_error_and_the_thread_goes_on() {
        assert!(caught::<()>(|| panic!("expected by this test")).is_err());
        assert!(!HANDLED.with(Cell::get), "a later panic on this thread is reported again");
        assert_eq!(caught(|| Ok(7)), Ok(7));
    }

    #[test]
    fn a_panic_leaves_shared_state_usable() {
        static STATE: Mutex<u32> = Mutex::new(1);
        let _ = handled(|| {
            let _held = STATE.lock();
            panic!("expected by this test");
        });
        assert_eq!(*STATE.lock(), 1);
    }
}
