# Per-app audio capture: rebuild only what changed

Branch `perf/companion-audio`, 2026-12-22. **Nothing here has been compiled or
run.** The files were parsed with `rustfmt` and the Windows API calls were
checked against the `windows` 0.58 source. Compile it and run the tests before
trusting any of it.

## The two commits

1. `2d86b49`, instrumentation only (`audio_loopback.rs`). Each capture thread is
   named `audio-loopback:<pid>` and prints one stderr line every 5 seconds with
   its wakeups, packets and frames. An empty packet also ends the drain loop
   instead of going round again. Use this build for the "before" measurement.
2. The commit that adds this file. On Windows the watcher replaces only the
   captures that need it, instead of all of them whenever any session changes.
   Also:
   - It reads a short session list (exe, pid, playing) instead of a full mixer
     snapshot with volumes, devices and icons.
   - It skips its pass while neither the window nor a phone can show anything.
   - It moves a capture when another process of the same app has been the one
     playing for three ticks (about 6 seconds). This is audit finding `audio-6`.

A source the user picks still rebuilds everything. macOS keeps its logic.

## What replaces a running capture now

`decide_slot` in `audio.rs` holds the rules and has no side effects.

| Situation | Before | Now |
|---|---|---|
| A session opens or closes, capture healthy | rebuild all | nothing |
| Capture stopped (device change, error) | rebuild all | rebuild that one |
| Process exited | rebuild all | that one, on another process or silent |
| Another process of the app plays, ours does not | depended on lowest pid | move after 3 ticks |
| Silent app gains a session | rebuild all | attach that one |

## September's code against today's

| `3f6b371` | Here |
|---|---|
| `pick_pid`, `SessionPid`, `mixer::session_pids` | same, plus the stub for other targets that September lacked |
| `stale_slots`, decisions inline | `stale_slots` gathers, `decide_slot` decides |
| `rebuild_slots(&[..])` with `can_try` | takes a `Vec`; `can_try` dropped, since `tick` had just set it to true |
| `tick_apps`, `stale_cooldown_active` | not ported; `tick` keeps its shape, with a Windows block in the apps branch |
| `Mutex<Vec<f32>>` ring | `Mutex<AudioRing>`; `clear()` works the same |
| `WINDOW_VISIBLE` | `crate::window_visible()`, which also counts a connected phone |
| `process_alive` waits on the handle | reads the exit code, see below |
| 5-second watch interval, process priority, other thread names | not ported, on purpose |

**September's `process_alive` was wrong.** It opened the process with
`PROCESS_QUERY_LIMITED_INFORMATION` and called `WaitForSingleObject`, which needs
`SYNCHRONIZE`. Tried on this PC through Python `ctypes`: the wait returns
`WAIT_FAILED` with error 5 for a live process, so the function answers "dead" for
every process it can open. By reading, that build would then have rebuilt every
attached capture on every tick. `GetExitCodeProcess` works with the same access
right (it returned 259, still active). So September's measurements do not show
what this change does.

## Doubts, most worrying first

Line numbers are as of the commit that adds this file.

Does it compile?

1. `audio_loopback.rs:134` and `:139`: comparing `e.code()` with
   `ERROR_INVALID_PARAMETER.to_hresult()` (same idiom as `discord_rpc.rs`), and
   `STILL_ACTIVE.0 as u32` (`STILL_ACTIVE` is an `NTSTATUS` holding an `i32`).
2. `audio.rs:1076`: `#[cfg]` on two blocks where one is the value of the `if`
   branch. `audio_open_privacy_settings` does the same at the end of a function.
3. `audio.rs:1211`, `stale_slots`: `caps` borrows `self.live` mutably while each
   slot is read and then written. I expect no borrow conflict.
4. `audio_source.rs:184` and `:204`: a closure that returns an iterator borrowing
   `exe`. The first is copied from September, the second has the same shape.
5. `mixer.rs:489`: `process_image_path(pid).and_then(|p| basename_of(&p))` inside
   `or_insert_with`, in an `unsafe fn`.
6. macOS and Linux builds: the `cfg` and `allow(dead_code)` attributes were
   checked by reading only. A wrong one gives a warning, not a failure.

Does it behave as intended?

1. `audio.rs:1221`: a capture stays on its process for as long as that process
   lives. If Windows gives the pid to a new process within one tick, or while the
   window is hidden, the slot stays on the wrong one until the app plays
   elsewhere for three ticks.
2. An app that starts playing from a different process is now heard after about
   6 seconds rather than 2. If the captured process is the parent of the one
   playing, it was heard all along and the move is one needless rebuild.
3. A device change is noticed only because the old captures die, as before. The
   comments in this code say they do; I did not test it.
4. While nothing can be seen the watcher does nothing, so after a restore the
   first check can take up to 2 seconds.
5. When one slot fails and a sibling changes, the failed one is tried once more
   on the next tick. Its error message disappears for that tick.
6. A pump that starts and then dies straight away is still restarted every
   2 seconds, as before. Only that slot is affected now.
7. The empty-packet guard (`audio_loopback.rs:440`) assumes the next wakeup finds
   the remaining audio. The 200 ms timeout covers it.

Checked in the code: `process_loop` copies the list from `APP_RINGS` on every hop
(`audio.rs:1751`), and a slot keeps the same ring `Arc`, so `rebuild_slots` does
not need to publish anything.

## Safe window: compile and test

From `app/src-tauri` in this worktree. There is no `target` folder here, so this
is a full build of several GB.

```bash
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_INCREMENTAL=0
cargo test --offline
```

`app/dist` does not exist in this worktree either. If the Tauri macro complains
about `frontendDist`, build the frontend first. For the app itself, use the Tauri
CLI (`npm run tauri:build`), not a bare `cargo build --release`, which does not
embed the frontend.

## Measuring before and after

Make both builds with the same profile, preferably release: a debug build
exaggerates the cost of our own code. A release build has no console, so start it
with stderr sent to a file (`Start-Process -RedirectStandardError`).

Setup, the same for both builds:

- visualizer source set to Spotify + Firefox, with a visualizer on screen
- Spotify paused
- Firefox open with several tabs, the same ones each time
- hub window visible throughout, no phone connected

Wait a minute after starting. Then take three 60-second samples on the commit 1
build and three on the commit 2 build. For each, record:

- CPU time delta of the host process (`(Get-Process -Id <pid>).CPU` at the start
  and end), as a percentage of one core
- number of new `audio: process loopback on ... (pid ...)` lines. This is the
  rebuild counter: expect 0 in a quiet minute on commit 2
- the `audio: loopback pump pid ...` lines. A pump that is replaced within
  5 seconds never prints one, so few lines with many rebuilds is itself the fault
- `... reattaching` lines (commit 2 only), which give the reason for each rebuild

If commit 1 shows few rebuilds, the fault did not occur in that session and the
comparison says nothing about this fix. Open and close Firefox tabs that play
sound to provoke it.

Then check by hand on commit 2: quit and restart Spotify, change the default
output device, minimize and restore the window, and play from a second copy of
the same app. The spectrum should come back within about 5 seconds, or about 10
for the second copy.

September's "23% to 4%" compared a whole release with 0.9.15, including many other
changes. It is not the expected gain of this change alone.
