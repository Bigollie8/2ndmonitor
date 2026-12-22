//! Run something once a burst of events has gone quiet: window moves, display
//! changes. One short-lived thread per burst, none while idle.

use parking_lot::Mutex;
use std::time::{Duration, Instant};

pub struct Debounce(Mutex<State>);

struct State {
    last: Option<Instant>,
    armed: bool,
}

impl Debounce {
    pub const fn new() -> Self {
        Self(Mutex::new(State { last: None, armed: false }))
    }

    /// Call `f` on a worker thread `quiet` after the last poke. Pokes that
    /// arrive while one is pending only push it back; their `f` is dropped.
    pub fn poke(&'static self, quiet: Duration, f: impl FnOnce() + Send + 'static) {
        {
            let mut s = self.0.lock();
            s.last = Some(Instant::now());
            if s.armed {
                return;
            }
            s.armed = true;
        }
        let spawned = std::thread::Builder::new().name("debounce".into()).spawn(move || {
            loop {
                let mut s = self.0.lock();
                let left = s.last.map_or(Duration::ZERO, |t| quiet.saturating_sub(t.elapsed()));
                if left.is_zero() {
                    s.armed = false;
                    break;
                }
                drop(s);
                std::thread::sleep(left);
            }
            f();
        });
        if spawned.is_err() {
            self.0.lock().armed = false;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Debounce;
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::time::Duration;

    #[test]
    fn a_burst_runs_once_and_a_later_poke_runs_again() {
        static D: Debounce = Debounce::new();
        static RUNS: AtomicU32 = AtomicU32::new(0);
        let poke = || D.poke(Duration::from_millis(60), || { RUNS.fetch_add(1, Ordering::SeqCst); });
        for _ in 0..5 {
            poke();
        }
        std::thread::sleep(Duration::from_millis(400));
        assert_eq!(RUNS.load(Ordering::SeqCst), 1);
        poke();
        std::thread::sleep(Duration::from_millis(400));
        assert_eq!(RUNS.load(Ordering::SeqCst), 2);
    }
}
