//! WASAPI loopback capture → FFT → log-spaced spectrum bands → Tauri events.
//!
//! On Windows, `cpal::Device::build_input_stream` on the default *output*
//! device transparently switches to WASAPI loopback mode, which captures the
//! mix that's currently being sent to speakers. No extra setup or virtual
//! cable required.
//!
//! The capture callback (driven by the OS audio thread) downmixes to mono
//! and pushes samples into a shared ring buffer. A separate processor loop
//! pulls fixed-size FFT windows out of the buffer at ~60 Hz, applies a Hann
//! window + rustfft, bins the magnitudes into 64 log-spaced frequency bands,
//! smooths each band with peak-hold + decay, and emits an `audio:spectrum`
//! event for the frontend visualizers.
//!
//! What fills that FFT ring is swappable at runtime: either the system mix
//! (cpal loopback, above, which writes the ring directly) or a STRICT
//! include list of up to `audio_source::MAX_APPS` apps — one WASAPI
//! process-loopback capture per selected exe (`audio_loopback`), each with
//! its own ring, drained and summed sample-wise into the FFT ring at every
//! hop by [`mix_rings`]. A supervisor thread owns whichever backend set is
//! live — see [`supervisor`] — and the frontend drives it with the
//! `audio_set_source` command.
//!
//! macOS has no cpal equivalent of WASAPI loopback — `build_input_stream` on
//! an output device opens the *microphone* there — so on macOS **both** roles
//! are served by Core Audio process taps (`audio_tap`): the system mix is a
//! global tap that excludes nothing, and the app include list is ONE tap
//! whose `TapTarget::Only` names every resolved pid at once. That single tap
//! writes a single ring, published as the sole entry in [`APP_RINGS`], so
//! [`mix_rings`] passes it through unchanged and everything above the backend
//! seam — the silence hop, the sticky flag, the watcher, the events — is
//! literally the same code on both platforms. Core Audio mixes the selected
//! processes for us where Windows sums them in `mix_rings`; that is the whole
//! difference. The cpal path below is compiled out entirely on macOS so it
//! cannot be reached by accident.
//!
//! The supervisor also *watches*: every two seconds it attaches a capture
//! for a selected app that has gained an audio session, rebuilds captures
//! the OS invalidated, and (in mix mode) follows a change of default
//! playback device. It NEVER changes which source is live on its own — a
//! selected app that isn't running simply contributes silence, and all
//! selected apps silent means the visualizer idles. The 0.6.4 auto-fallback
//! state machine is gone. See [`Supervisor::tick`].

#[cfg(not(target_os = "macos"))]
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use parking_lot::Mutex;
use serde::Serialize;
#[cfg(not(target_os = "macos"))]
use std::sync::atomic::AtomicBool;
use std::{
    sync::{atomic::Ordering, mpsc, Arc},
    thread,
    time::Duration,
};
use tauri::{AppHandle, Emitter, Runtime};

#[cfg(target_os = "macos")]
use crate::audio_source::match_sessions;
use crate::audio_source::Source;
use crate::audio_spectrum::{Analyzer, FFT_SIZE};

const SPECTRUM_BANDS: usize = 64;
const BAND_MIN_HZ: f32 = 30.0;
const BAND_MAX_HZ: f32 = 16_000.0;

/// Quietest band level that still maps above zero, in dBFS.
///
/// This is the floor of the whole visualizer pipeline and it is applied HERE,
/// before the frontend's sensitivity multiplier — so anything below it is
/// clamped to exactly 0.0 and `raw * sensitivity` can never recover it. At the
/// previous -60 dB the app effectively required near-full playback volume:
/// with a source at ~50% (perceptual sliders are roughly cubic, so ≈ -18 dB)
/// most of the 64 log-spaced bands fell under the floor and the visualizer sat
/// dead no matter how far sensitivity was raised.
///
/// -80 dB buys ~20 dB of headroom, which covers a half-volume source, while
/// staying above the dither/noise floor of a normal desktop mix. Widening it
/// does make mid-level content read slightly hotter — that is the deliberate
/// trade, and sensitivity can be turned DOWN, which previously it could not be
/// turned up enough to matter.
const SPECTRUM_FLOOR_DB: f32 = -80.0;

/// Map a tilted band level in dBFS onto 0..1: SPECTRUM_FLOOR_DB → 0, 0 dB → 1.
fn normalize_db(db_tilted: f32) -> f32 {
    let range = -SPECTRUM_FLOOR_DB;
    ((db_tilted - SPECTRUM_FLOOR_DB) / range).clamp(0.0, 1.0)
}

// ─── Stereo (0.8.4) ─────────────────────────────────────────────────────────
// The capture ring holds INTERLEAVED L/R pairs: [l0, r0, l1, r1, ...]. It used
// to hold pre-mixed mono, which destroyed the stereo field inside the realtime
// callback — nothing downstream could recover it, and the vectorscope and the
// correlation/width meters need both channels.
//
// ONE ring rather than two, deliberately: a second Mutex in the WASAPI capture
// callback is contention on a realtime thread, which is audible glitching for
// every user rather than a visual bug. Mono is derived at drain instead, which
// costs one add and one multiply per frame off the realtime path.

/// Pick left/right out of one interleaved frame.
///
/// A mono source duplicates its single channel into both, so it reads as
/// perfectly correlated — the honest display for mono, not a bug. Sources with
/// more than two channels use the first two, the standard interleave order
/// (FL, FR, ...). `pub(crate)`: the per-app backends make the same picks.
pub(crate) fn frame_lr(frame: &[f32]) -> (f32, f32) {
    match frame.len() {
        0 => (0.0, 0.0),
        1 => (frame[0], frame[0]),
        _ => (frame[0], frame[1]),
    }
}

/// Average interleaved L/R pairs down to mono, appending to `out`.
/// A trailing odd sample (a torn frame at a buffer edge) is ignored.
fn pairs_to_mono(pairs: &[f32], out: &mut Vec<f32>) {
    for p in pairs.chunks_exact(2) {
        out.push((p[0] + p[1]) * 0.5);
    }
}
/// How often we re-emit a spectrum frame to the frontend. Atomic so the
/// frontend can dial it down via the `set_audio_emit_hz` command tied to
/// the perf-mode tweak — at 60Hz the FFT thread is a real CPU/IPC cost
/// when audio is actively playing.
static EMIT_HZ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(30);

/// Merged demands of connected phones (phone/demand.rs). The desktop's own
/// flags above are untouched; the analysis loop reads desktop OR phone (max
/// for the rate), so neither side can switch off what the other is showing.
static PHONE_SPECTRUM: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static PHONE_WAVEFORM: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static PHONE_STEREO_WAVEFORM: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static PHONE_EMIT_HZ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

pub fn set_phone_demands(spectrum: bool, waveform: bool, stereo: bool, emit_hz: u64) {
    use std::sync::atomic::Ordering::Relaxed;
    PHONE_SPECTRUM.store(spectrum, Relaxed);
    PHONE_WAVEFORM.store(waveform, Relaxed);
    PHONE_STEREO_WAVEFORM.store(stereo, Relaxed);
    PHONE_EMIT_HZ.store(emit_hz, Relaxed);
}

#[tauri::command]
pub fn set_audio_emit_hz(hz: u64) {
    let clamped = hz.clamp(5, 120);
    EMIT_HZ.store(clamped, std::sync::atomic::Ordering::Relaxed);
}

/// Whether anything on the desktop is showing the spectrum (a visualizer that is
/// not paused, a meter, the sound check in setup). Without it the page would
/// still get an FFT and a JSON event per tick just to throw them away.
/// Refcounted in `src/state/spectrumDemand.ts`.
static SPECTRUM_ENABLED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[tauri::command]
pub fn set_spectrum_enabled(enabled: bool) {
    SPECTRUM_ENABLED.store(enabled, std::sync::atomic::Ordering::Relaxed);
}

/// The rate to analyse at, or `None` when neither side is looking. Each side is
/// its rate if it wants the spectrum, so a desktop that is minimized does not
/// hold a phone at the desktop's rate. A phone that reconnected has not repeated
/// its rate yet and gets the normal one.
fn analysis_hz(desktop: Option<u64>, phone: Option<u64>) -> Option<u64> {
    let phone = phone.map(|hz| if hz == 0 { 30 } else { hz });
    desktop.max(phone).map(|hz| hz.max(1))
}

/// Butterchurn consumes 1024 time-domain samples per frame (its AudioProcessor
/// fftSize), as unsigned bytes matching Web Audio's getByteTimeDomainData.
const WAVEFORM_LEN: usize = 1024;
/// Below this raw sample peak the source counts as silent for the idle
/// gate (0.9.6). WASAPI loopback of a silent mix is exact zeros; 1e-4 is
/// ~-80 dBFS, far under anything a meter would show.
const SILENCE_PEAK: f32 = 1e-4;
/// Waveform emission is opt-in: only the MilkDrop viz consumes it, so other
/// styles pay zero extra IPC. Toggled by the `set_waveform_enabled` command.
static WAVEFORM_ENABLED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

#[tauri::command]
pub fn set_waveform_enabled(enabled: bool) {
    WAVEFORM_ENABLED.store(enabled, std::sync::atomic::Ordering::Relaxed);
}

/// Stereo waveform is opted into SEPARATELY (0.8.7): its payload is ~2x the
/// mono one and only bundles whose manifest declares "stereo": true consume
/// it — tying it to the mono flag made every bundle surface pay the IPC for
/// the two stereo meters' benefit.
static STEREO_WAVEFORM_ENABLED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

#[tauri::command]
pub fn set_stereo_waveform_enabled(enabled: bool) {
    STEREO_WAVEFORM_ENABLED.store(enabled, std::sync::atomic::Ordering::Relaxed);
}

/// f32 [-1,1] → u8 centered at 128 (Web Audio getByteTimeDomainData convention).
fn sample_to_byte(s: f32) -> u8 {
    ((s.clamp(-1.0, 1.0) * 127.0) + 128.0) as u8
}
/// Most we'll ever buffer, in FRAMES — the ring holds two samples per frame
/// (interleaved L/R, 0.8.4), so every cap and capacity site uses ×2. Caps
/// memory if the processor stalls.
const RING_CAP: usize = FFT_SIZE * 12;
/// One analysis at the highest supported rate has to fit.
const _: () = assert!(RING_CAP >= crate::audio_spectrum::MAX_FRAMES);

pub(crate) use crate::audio_ring::{AudioRing, trim_frames};

/// De-interleaved time-domain bytes, same convention as the mono waveform
/// (0-255 centred at 128). Sent as two arrays so the frontend does no
/// unpacking (0.8.4).
#[derive(Debug, Clone, Serialize)]
pub struct StereoWaveform {
    pub left: Vec<u8>,
    pub right: Vec<u8>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AudioFrame {
    /// 64 log-spaced magnitudes, normalized to [0, 1].
    pub bands: Vec<f32>,
    /// Overall RMS-derived level [0, 1] — handy for ambient/particle modes.
    pub level: f32,
}

/// The frame as a phone gets it: level, then the bands, each 0-255.
fn spectrum_bytes(frame: &AudioFrame) -> Vec<u8> {
    std::iter::once(&frame.level)
        .chain(&frame.bands)
        .map(|v| (v.clamp(0.0, 1.0) * 255.0).round() as u8)
        .collect()
}

/// Not restarted after a panic, unlike the other workers: the two threads share
/// live capture handles. The panic hook reports either one stopping.
pub fn spawn<R: Runtime>(app: AppHandle<R>) {
    let _ = thread::Builder::new().name("audio".into()).spawn(move || {
        if let Err(e) = run(app) {
            eprintln!("audio capture disabled: {e}");
        }
    });
}

fn run<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    // ×2: the ring holds interleaved L/R, RING_CAP counts frames. Anything
    // less and the first seconds of capture reallocate the ring inside the
    // realtime callback — the exact cost the one-lock design exists to avoid.
    let buffer = Arc::new(Mutex::new(AudioRing::with_capacity(RING_CAP * 2)));

    // The capture backend gets its own thread: cpal's Stream is !Send on
    // Windows, so it must be created *and dropped* on one thread, and a
    // source swap can block for a second or two (COM session enumeration,
    // activation, joining the old pump) — none of which the FFT loop should
    // ever stall on.
    let (tx, rx) = mpsc::channel::<CaptureCmd>();
    *CMD_TX.lock() = Some(tx);
    let sup_app = app.clone();
    let sup_buffer = buffer.clone();
    let _ = thread::Builder::new().name("audio-capture".into()).spawn(move || supervisor(sup_app, sup_buffer, rx));

    process_loop(app, buffer)
}

// ---------------------------------------------------------------------------
// Capture supervisor
// ---------------------------------------------------------------------------

/// Sample rate of whichever capture is currently live. The supervisor stores
/// it on every swap; `process_loop` recomputes its band edges when it changes,
/// because the mix backend's rate is whatever the endpoint runs at (often
/// 44.1 kHz) while process loopback is pinned to 48 kHz.
static SAMPLE_RATE: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(48_000);

enum CaptureCmd {
    SetSource(Source),
}

/// Set once the supervisor thread is up. `None` before that (and this is a
/// process-lifetime static, so it never goes back to `None`).
static CMD_TX: Mutex<Option<mpsc::Sender<CaptureCmd>>> = Mutex::new(None);

/// Set by the first `audio_set_source`, which App.tsx holds back until setup has
/// explained the permission prompts. Now playing waits for it too, so its own
/// prompt does not land on the welcome screen.
#[cfg(target_os = "macos")]
pub static PERMISSIONS_EXPLAINED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

/// Point the visualizer at the system mix or a strict include list of apps.
/// Returns as soon as the request is queued — the swap itself happens on the
/// supervisor thread and its outcome (which selected apps actually have live
/// captures) arrives as an `audio:source` event. Async per the repo rule for
/// new/changed commands: never block the main thread from a command.
#[tauri::command]
pub async fn audio_set_source(source: Source) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    PERMISSIONS_EXPLAINED.store(true, Ordering::Relaxed);
    let guard = CMD_TX.lock();
    let tx = guard.as_ref().ok_or("audio capture not running")?;
    tx.send(CaptureCmd::SetSource(source))
        .map_err(|e| e.to_string())
}

/// What the frontend is told about the capture after every swap. Mirrored by
/// `AudioSourceState` in `app/src/state/useAudioSource.ts`.
#[derive(Clone, Serialize)]
pub struct AudioSourceState {
    pub requested: Source,
    /// "mix" | "apps" — which backend family is feeding the FFT ring. If the
    /// mix itself could not be opened this still reads "mix" (nothing is
    /// feeding the ring) and `reason` says why.
    pub active: &'static str,
    /// Selected exes with a live capture attached right now. A requested exe
    /// missing from this list is contributing silence — it has no audio
    /// session ("not running" in the UI). Always empty in mix mode.
    pub live_exes: Vec<String>,
    /// False when the capture could not be opened, so nothing can be heard
    /// until that changes. Silence, and a selected app that simply isn't
    /// running, both still count as capturing.
    pub capturing: bool,
    /// False once a process activation has failed — usually a Windows build
    /// without process loopback. Not a permanent verdict: an explicit
    /// `audio_set_source`, or a watcher rebuild triggered by real change (a
    /// dead capture, a session appearing or moving), re-arms it and tries
    /// again, since the same `Err` covers transient failures too.
    pub supported: bool,
    pub reason: Option<String>,
}

/// Last state emitted on `audio:source`, so it can be *asked for* as well as
/// listened to. The startup emit almost certainly beats the webview's
/// listener registration, and polling `audio_set_source(Mix)` to find out
/// where things stand would clobber a persisted per-app source.
static LAST_STATE: Mutex<Option<AudioSourceState>> = Mutex::new(None);

/// The per-app capture rings while `Source::Apps` is live — what
/// `process_loop` drains and sums into the FFT ring at every hop. A non-empty
/// list is also how `process_loop` knows it is in apps mode and must keep the
/// window sliding with synthesized silence when nothing plays. Empty in mix
/// mode, where the mix backend writes the FFT ring directly. Only Arc handles
/// are cloned out — the lock is held for microseconds.
///
/// How many entries depends on the backend, and nothing downstream cares:
/// `mix_rings` sums whatever it is given.
///
/// * Windows — one entry per SELECTED exe, capture attached or not (a
///   writer-less ring just reads as silence), because each app is its own
///   WASAPI process-loopback client.
/// * macOS — exactly ONE entry regardless of how many apps are selected, and
///   present even when no tap could be built. A Core Audio tap takes the whole
///   pid list and mixes them itself, so there is one ring; publishing it
///   unconditionally is what keeps `process_loop` in apps mode (and the
///   spectrum decaying to zero rather than freezing) when nothing is playing.
static APP_RINGS: Mutex<Vec<Arc<Mutex<AudioRing>>>> = Mutex::new(Vec::new());

/// Show the pane where audio access is switched back on.
#[tauri::command]
pub async fn audio_open_privacy_settings() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        // Fixed address: app_open_url only takes web and mail links.
        std::process::Command::new("/usr/bin/open")
            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_AudioCapture")
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("could not open System Settings: {e}"))
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("only macOS has an audio capture permission".into())
    }
}

/// Current capture state. Pure read — never touches the capture.
///
/// Before the supervisor's first swap (a window of a few ms at startup, or on
/// macOS until setup has asked for audio access) this reports the state it is
/// about to establish: the system mix, nothing wrong.
#[tauri::command]
pub async fn audio_get_source() -> AudioSourceState {
    LAST_STATE.lock().clone().unwrap_or(AudioSourceState {
        requested: Source::Mix,
        active: "mix",
        live_exes: Vec::new(),
        capturing: true,
        supported: true,
        reason: None,
    })
}

/// One selected exe's slot in apps mode. The ring exists for the slot's whole
/// life; `cap` is `None` while the app has no audio session, in which case
/// the ring stays empty and the hop mix reads that as silence — attaching
/// later is the watcher's job, switching source is nobody's.
#[cfg(not(target_os = "macos"))]
struct AppCapture {
    exe: String,
    ring: Arc<Mutex<AudioRing>>,
    cap: Option<(u32, crate::audio_loopback::ProcessCapture)>,
    /// Session pid observed for this exe at the last build or watcher pass —
    /// tracked whether or not a capture is attached. This is what lets the
    /// watcher tell "the same session is still there" (no evidence, no retry)
    /// from "a session appeared or moved" (evidence of change, which re-arms
    /// a failed `supported` for exactly one rebuild attempt). Bounds retries
    /// on an unsupported OS to one per session transition, never per tick.
    seen_pid: Option<u32>,
    /// Whether the app has been playing from a process we do not capture.
    elsewhere: Elsewhere,
}

/// Ticks in a row that another process of a captured app must be the one playing
/// before the capture moves to it. A session stops being active in every pause,
/// so acting at once would rebuild captures over and over.
#[cfg(any(test, not(target_os = "macos")))]
const MOVE_TICKS: u8 = 3;

/// Which process `audio_source::should_move` has been naming for a slot, and for
/// how many ticks in a row. A different answer starts the count again.
#[cfg(any(test, not(target_os = "macos")))]
#[derive(Debug, Clone, Copy, PartialEq, Default)]
struct Elsewhere {
    pid: Option<u32>,
    ticks: u8,
}

/// Everything the watcher knows about one per-app slot on one tick.
#[cfg(any(test, not(target_os = "macos")))]
#[derive(Clone, Copy)]
struct SlotView {
    attached: bool,
    /// The capture still feeds its ring. Only means something when attached,
    /// like `process_alive`.
    pump_alive: bool,
    process_alive: bool,
    /// The pid to attach to if this slot is built now.
    best_pid: Option<u32>,
    /// `best_pid` as of the last tick or build.
    seen_pid: Option<u32>,
    /// Per-app capture is believed to work here.
    supported: bool,
    /// This tick's `should_move` answer.
    move_to: Option<u32>,
    elsewhere: Elsewhere,
}

#[cfg(any(test, not(target_os = "macos")))]
#[derive(Debug, Clone, Copy, PartialEq)]
enum SlotAction {
    /// Leave the slot as it is, capturing or silent.
    Keep,
    /// Drop whatever capture it has and start one on this pid.
    Attach(u32),
    /// Drop its dead capture; there is nothing to attach to until the app has
    /// a session again.
    Silence,
}

/// What to do with one slot. A running capture is replaced only if it stopped,
/// its process exited, or the app has been playing from another process for
/// [`MOVE_TICKS`] ticks. Sessions coming and going are not a reason: loopback
/// follows the whole process tree, and a browser opens and closes sessions all
/// the time.
#[cfg(any(test, not(target_os = "macos")))]
fn decide_slot(v: SlotView) -> (SlotAction, Elsewhere) {
    let reset = Elsewhere::default();
    if !v.attached {
        // A session that appeared or moved counts whatever `supported` says, or
        // a failed activation could never be tried again: nothing else re-arms
        // the flag. The same session still being there does not count.
        let changed = v.best_pid != v.seen_pid;
        return match v.best_pid {
            Some(pid) if v.supported || changed => (SlotAction::Attach(pid), reset),
            _ => (SlotAction::Keep, reset),
        };
    }
    if !v.pump_alive || !v.process_alive {
        return match v.best_pid {
            Some(pid) => (SlotAction::Attach(pid), reset),
            None => (SlotAction::Silence, reset),
        };
    }
    let Some(target) = v.move_to else { return (SlotAction::Keep, reset) };
    let ticks = if v.elsewhere.pid == Some(target) { v.elsewhere.ticks.saturating_add(1) } else { 1 };
    if ticks >= MOVE_TICKS {
        (SlotAction::Attach(target), reset)
    } else {
        (SlotAction::Keep, Elsewhere { pid: Some(target), ticks })
    }
}

/// One selected app's slot in macOS apps mode. Carries no capture of its own:
/// a Core Audio tap takes the whole pid list at once, so the *set* of slots
/// with a pid is what gets built into one `TapTarget::Only`, and there is no
/// per-slot ring to hold either (see [`TapApps::ring`]).
#[cfg(target_os = "macos")]
struct AppSlot {
    exe: String,
    /// The pid this slot contributed to the live tap, or `None` if it was not
    /// in it (no process object at build time, or the build failed). This is
    /// the macOS analogue of `AppCapture::cap` — what `emit` reports as live
    /// and what the watcher compares against the current session.
    tapped_pid: Option<u32>,
    /// Same role, same rules, same rationale as `AppCapture::seen_pid`.
    seen_pid: Option<u32>,
}

/// macOS apps mode: N selected apps, one tap, one ring.
#[cfg(target_os = "macos")]
struct TapApps {
    /// One per selected exe, in request order, capped at
    /// `audio_source::MAX_APPS` by the `Source` deserializer.
    slots: Vec<AppSlot>,
    /// The single ring the tap writes — Core Audio has already mixed the
    /// tapped processes into it. Created and published for the whole life of
    /// apps mode *whether or not a tap exists*, because a non-empty
    /// `APP_RINGS` is how `process_loop` knows to keep the window sliding
    /// with synthesized silence. With no tap it simply stays empty, which is
    /// exactly what a Windows slot with `cap: None` looks like.
    ring: Arc<Mutex<AudioRing>>,
    /// `None` when no selected app had a process object to tap, or when the
    /// tap could not be created. Held purely for its `Drop` — hence the allow
    /// on `Live`.
    tap: Option<crate::audio_tap::TapCapture>,
}

/// Whichever backend set currently feeds the FFT. Never leaves the supervisor
/// thread — on Windows it *cannot*, since `cpal::Stream` is `!Send`; on macOS
/// the payload is a `TapCapture`, which `audio_tap` statically asserts is
/// `Send + Sync`, so there the confinement is a design choice (one owner, one
/// teardown ordering) rather than a type-system guarantee. The backend payload
/// is held purely for its `Drop` — hence the allow.
#[allow(dead_code)]
enum Live {
    None,
    /// The stream, plus the flag `err_fn` clears when the endpoint dies. cpal
    /// keeps handing back a `Stream` object that feeds nothing, so the object's
    /// existence is not evidence that anything is being captured.
    #[cfg(not(target_os = "macos"))]
    Mix(cpal::Stream, Arc<AtomicBool>),
    /// The macOS mix: a global tap that excludes nothing. `TapCapture` carries
    /// its own liveness, so there is no separate flag.
    #[cfg(target_os = "macos")]
    Mix(crate::audio_tap::TapCapture),
    /// One entry per selected exe, in request order, capped at
    /// `audio_source::MAX_APPS` by the `Source` deserializer.
    #[cfg(not(target_os = "macos"))]
    Apps(Vec<AppCapture>),
    #[cfg(target_os = "macos")]
    Apps(TapApps),
}

struct Supervisor<R: Runtime> {
    app: AppHandle<R>,
    /// The FFT ring. Mix mode: cpal writes it directly. Apps mode: only the
    /// hop mix in `process_loop` writes it (via `APP_RINGS`).
    buffer: Arc<Mutex<AudioRing>>,
    live: Live,
    requested: Source,
    supported: bool,
    reason: Option<String>,
    /// Id of the default render endpoint as of the last swap — what a live
    /// mix capture is bound to. `None` when it could not be read (no audio
    /// device, COM unavailable), which the watcher compares like any value.
    endpoint_id: Option<String>,
    /// Consecutive failed opens of the system mix, and when the last one
    /// happened. Drives the backoff in `mix_retry_due`; zero while the mix is
    /// open. Not on macOS, where nothing retries by itself: every tap creation
    /// can show the permission prompt again.
    #[cfg(not(target_os = "macos"))]
    mix_failures: u32,
    #[cfg(not(target_os = "macos"))]
    mix_failed_at: std::time::Instant,
    /// macOS backstop (0.9.13): minimum gap between STALENESS-driven tap
    /// rebuilds. Every `AudioHardwareCreateProcessTap` is a fresh chance for
    /// the TCC permission prompt, so even if some future liveness signal
    /// misfires the way the callback-progress one did, prompts are bounded
    /// to one per cooldown rather than one per 2s tick. User-initiated
    /// source changes are NOT gated by this.
    #[cfg(target_os = "macos")]
    last_stale_rebuild: Option<std::time::Instant>,
    #[cfg(target_os = "macos")]
    watch: TapWatch,
}

/// What the supervisor sees of the live tap on each tick.
#[cfg(any(test, target_os = "macos"))]
struct TapSigns {
    /// The IO cycle has turned since the last tick.
    progressed: bool,
    /// Any sound has arrived since the tap was built.
    heard: bool,
    /// Another app the tap covers is producing output.
    playing: bool,
}

#[cfg(any(test, target_os = "macos"))]
#[derive(Debug, PartialEq)]
enum TapAction {
    None,
    /// Stop and start the existing tap.
    Restart,
    /// Restarting did not help; build a new one.
    Rebuild,
    /// Something is playing and only silence arrives: access is probably off.
    SuspectDenied,
    /// Sound arrived after all.
    ClearSuspicion,
}

/// Tells a tap that has stalled, or that macOS feeds only silence, from one
/// that is simply quiet. Both need another app to be playing at the time: the
/// IO cycle stops by itself in quiet periods. Rebuilding is the last resort and
/// happens once per stall, because creating a tap can show the permission
/// prompt again. Silence is only suspicious until sound has been heard once
/// since the app started: after that access is on, and an app that holds an
/// output open without playing is the likelier reason.
#[cfg(any(test, target_os = "macos"))]
#[derive(Default)]
struct TapWatch {
    stalled: u32,
    restarts: u32,
    rebuilt: bool,
    /// Ticks in a row with a callback.
    flowing: u32,
    silent: u32,
    suspect: bool,
    ever_heard: bool,
}

#[cfg(any(test, target_os = "macos"))]
impl TapWatch {
    /// Ticks (2 s each) without a callback before acting.
    const STALL_TICKS: u32 = 3;
    const MAX_RESTARTS: u32 = 2;
    /// Ticks of nothing but zeros before access is suspected.
    const SILENT_TICKS: u32 = 5;
    /// Ticks of steady callbacks that end a stall. A short burst must not
    /// allow another rebuild.
    const RECOVERED_TICKS: u32 = 5;

    fn observe(&mut self, signs: TapSigns) -> TapAction {
        if signs.heard {
            self.ever_heard = true;
            self.silent = 0;
            if std::mem::take(&mut self.suspect) {
                return TapAction::ClearSuspicion;
            }
        }
        if signs.progressed {
            (self.stalled, self.restarts) = (0, 0);
            self.flowing += 1;
            if self.flowing >= Self::RECOVERED_TICKS {
                self.rebuilt = false;
            }
            if !self.ever_heard {
                self.silent = if signs.playing { self.silent + 1 } else { 0 };
                if self.silent == Self::SILENT_TICKS && !self.suspect {
                    self.suspect = true;
                    return TapAction::SuspectDenied;
                }
            }
            return TapAction::None;
        }
        self.flowing = 0;
        if !signs.playing {
            self.stalled = 0;
            return TapAction::None;
        }
        self.stalled += 1;
        if self.stalled < Self::STALL_TICKS {
            return TapAction::None;
        }
        self.stalled = 0;
        if self.restarts < Self::MAX_RESTARTS {
            self.restarts += 1;
            TapAction::Restart
        } else if !self.rebuilt {
            self.rebuilt = true;
            TapAction::Rebuild
        } else {
            TapAction::None
        }
    }

    /// The tap could not be restarted. True when a rebuild is still allowed,
    /// which this uses up.
    fn restart_failed(&mut self) -> bool {
        !std::mem::replace(&mut self.rebuilt, true)
    }

    /// Carry on with a new tap: only the once-per-stall limit and having heard
    /// sound survive.
    fn for_new_tap(&self) -> Self {
        Self { rebuilt: self.rebuilt, ever_heard: self.ever_heard, ..Default::default() }
    }
}

/// Matched by `describeCaptureProblem` in state/audioSource.ts.
#[cfg(target_os = "macos")]
const ONLY_SILENCE: &str = "only silence arrives while an app is playing: audio capture permission may be off";

/// How often the watcher looks for an app to (re)attach to, a dead backend to
/// rebuild, or a new default endpoint. Also the supervisor's `recv` timeout, so
/// a command is still serviced the instant it arrives. Two seconds is the
/// slowest the reattach can feel without seeming broken, and the cheapest tick
/// (mix requested, mix healthy) is one endpoint query.
const WATCH_INTERVAL: Duration = Duration::from_secs(2);

/// Should the watcher try the system mix again after `failures` failed opens in
/// a row, the last one `since_last` ago? A device that is present but refusing
/// (held in exclusive mode, driver resetting) usually comes back, so retry at
/// 2, 4, 8, 16 and then every 30 seconds. With no endpoint at all there is
/// nothing to retry; the endpoint-change check picks up its arrival.
#[cfg(any(test, not(target_os = "macos")))]
fn mix_retry_due(endpoint_present: bool, failures: u32, since_last: Duration) -> bool {
    if !endpoint_present || failures == 0 {
        return false;
    }
    let wait = 2u64.saturating_pow(failures.min(5)).min(30);
    since_last >= Duration::from_secs(wait)
}

fn supervisor<R: Runtime>(
    app: AppHandle<R>,
    buffer: Arc<Mutex<AudioRing>>,
    rx: mpsc::Receiver<CaptureCmd>,
) {
    let mut sup = Supervisor {
        app,
        buffer,
        live: Live::None,
        requested: Source::Mix,
        supported: true,
        reason: None,
        endpoint_id: None,
        #[cfg(not(target_os = "macos"))]
        mix_failures: 0,
        #[cfg(not(target_os = "macos"))]
        mix_failed_at: std::time::Instant::now(),
        #[cfg(target_os = "macos")]
        last_stale_rebuild: None,
        #[cfg(target_os = "macos")]
        watch: TapWatch::default(),
    };
    // Startup goes through the same path as any later change, so the frontend
    // has a state event before it asks for anything. Not on macOS: opening the
    // mix is what makes it ask for audio access, so that waits for the first
    // `audio_set_source`, which App.tsx holds back until setup has explained it.
    #[cfg(not(target_os = "macos"))]
    sup.apply(Source::Mix);
    #[cfg(target_os = "macos")]
    let mut asked_for = false;

    loop {
        match rx.recv_timeout(WATCH_INTERVAL) {
            Ok(CaptureCmd::SetSource(s)) => {
                // An explicit request re-arms per-app capture. `supported` is
                // a hint learned from one failed activation, and `start`
                // returns Err for plenty of transient reasons that have
                // nothing to do with the Windows build lacking process
                // loopback. The sticky bit only suppresses *automatic*
                // re-attempts (a watcher tick), never a user asking again —
                // which is also why the watcher works on `sup` directly
                // instead of posting to this channel: a tick routed through
                // here would re-arm the flag every two seconds and retry
                // activation forever on a machine that cannot do it.
                sup.supported = true;
                #[cfg(target_os = "macos")]
                {
                    asked_for = true;
                    sup.watch.rebuilt = false;
                }
                sup.apply(s);
            }
            #[cfg(target_os = "macos")]
            Err(mpsc::RecvTimeoutError::Timeout) if !asked_for => {}
            // Nobody can see a spectrum, so nothing needs reattaching: whatever
            // changed meanwhile is picked up on the first tick after the window
            // is back. macOS keeps ticking because `TapWatch` counts ticks.
            #[cfg(not(target_os = "macos"))]
            Err(mpsc::RecvTimeoutError::Timeout) if !crate::window_visible() => {}
            Err(mpsc::RecvTimeoutError::Timeout) => sup.tick(),
            // Every sender lives in a process-lifetime static, so this only
            // happens at shutdown. Stop rather than spin.
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
}

impl<R: Runtime> Supervisor<R> {
    /// Tear down whatever is live and build what `requested` calls for.
    /// Rebuilds everything, which is right for a source the user just changed.
    /// The watcher uses it too, except for per-app captures on Windows, where
    /// `rebuild_slots` replaces only the ones that need it. It never falls
    /// back: a selected app that can't be captured stays selected and silent.
    fn apply(&mut self, requested: Source) {
        self.requested = requested;
        self.reason = None;
        #[cfg(target_os = "macos")]
        {
            self.watch = self.watch.for_new_tap();
        }
        #[cfg(not(target_os = "macos"))]
        {
            self.mix_failures = 0;
        }

        // Teardown ordering matters:
        // 1. Unpublish the rings so the hop mix stops draining them.
        // 2. Drop every old backend completely — `ProcessCapture::drop`
        //    joins a pump thread that takes its ring lock, so no ring lock
        //    may be held here, and Windows will not hand out a second
        //    loopback client for a target while the first lives.
        // 3. Clear the FFT ring while nothing is writing it, so the first
        //    window after the swap can't straddle two backends at two rates.
        APP_RINGS.lock().clear();
        drop(std::mem::replace(&mut self.live, Live::None));
        {
            self.buffer.lock().clear();
        }

        match self.requested.clone() {
            Source::Mix => {
                let (live, rate) = open_mix_or_none(&self.buffer, &mut self.reason);
                SAMPLE_RATE.store(rate, Ordering::Relaxed);
                self.live = live;
                if let (Live::None, Some(why)) = (&self.live, &self.reason) {
                    eprintln!("audio: {why}");
                    #[cfg(not(target_os = "macos"))]
                    {
                        self.mix_failures = 1;
                        self.mix_failed_at = std::time::Instant::now();
                    }
                }
            }
            Source::Apps { exes } => {
                #[cfg(not(target_os = "macos"))]
                let pids: Vec<Option<u32>> = {
                    let sessions = crate::mixer::session_pids().unwrap_or_default();
                    exes.iter()
                        .map(|exe| crate::audio_source::pick_pid(exe, None, &sessions))
                        .collect()
                };
                #[cfg(target_os = "macos")]
                let pids = match_sessions(&exes, &session_pairs());
                // Snapshot the sticky flag for this whole build: one exe's
                // failed activation must never skip its sibling slots in the
                // same build. The bit set inside governs *future automatic*
                // attempts, not this one.
                let can_try = self.supported;
                let (live, rings, rate) = self.build_apps(exes, pids, can_try);
                // Publish EVERY selected ring, attached or not — a non-empty
                // list is also how process_loop knows it's in apps mode (see
                // APP_RINGS).
                *APP_RINGS.lock() = rings;
                SAMPLE_RATE.store(rate, Ordering::Relaxed);
                self.live = live;
            }
        }

        // Read *after* the backends are up, so a device switch that raced
        // this build is seen as a difference on the next tick instead of
        // being baked in as "what we're bound to".
        self.endpoint_id = crate::mixer::default_endpoint_id().ok();
        self.emit();
    }

    /// One more attempt at a system mix that would not open. Narrower than
    /// `apply` so a device that keeps refusing stays quiet: the log line and
    /// the `audio:source` event only go out when the outcome changes.
    #[cfg(not(target_os = "macos"))]
    fn retry_mix(&mut self) {
        self.buffer.lock().clear();
        let mut reason = None;
        let (live, rate) = open_mix_or_none(&self.buffer, &mut reason);
        SAMPLE_RATE.store(rate, Ordering::Relaxed);
        self.live = live;
        if matches!(self.live, Live::None) {
            self.mix_failures = self.mix_failures.saturating_add(1);
            self.mix_failed_at = std::time::Instant::now();
        } else {
            self.mix_failures = 0;
        }
        self.endpoint_id = crate::mixer::default_endpoint_id().ok();
        if reason != self.reason {
            match &reason {
                Some(why) => eprintln!("audio: {why}"),
                None => eprintln!("audio: mix capture recovered"),
            }
            self.reason = reason;
            self.emit();
        }
    }

    /// Build the apps-mode backend for `exes` / their currently-resolved
    /// `pids`. Returns the live backend, the rings to publish (one per
    /// selected exe on Windows, exactly one shared tap ring on macOS) and the
    /// sample rate to pin. Sets `self.supported` / `self.reason` on failure —
    /// `can_try` is the caller's snapshot of the flag so one failing slot can
    /// never skip its siblings in the same build.
    ///
    /// Windows: one WASAPI process-loopback client per selected exe, summed
    /// by `mix_rings` at every hop.
    #[cfg(not(target_os = "macos"))]
    fn build_apps(
        &mut self,
        exes: Vec<String>,
        pids: Vec<Option<u32>>,
        can_try: bool,
    ) -> (Live, Vec<Arc<Mutex<AudioRing>>>, u32) {
        let mut caps: Vec<AppCapture> = Vec::with_capacity(exes.len());
        for (exe, pid) in exes.into_iter().zip(pids) {
            // ×2: the ring holds interleaved L/R, RING_CAP counts frames.
            let ring = Arc::new(Mutex::new(AudioRing::with_capacity(RING_CAP * 2)));
            let cap = match pid {
                Some(pid) if can_try => {
                    match crate::audio_loopback::start(pid, false, ring.clone(), RING_CAP) {
                        Ok(c) => {
                            eprintln!("audio: process loopback on {exe} (pid {pid})");
                            Some((pid, c))
                        }
                        Err(e) => {
                            eprintln!("audio: process capture for {exe} failed: {e}");
                            // Suppresses the watcher's *attach* trigger until
                            // an explicit audio_set_source or a
                            // change-triggered rebuild re-arms it (see `tick`
                            // and the note in `supervisor`). NO fallback: the
                            // exe just stays silent.
                            self.supported = false;
                            // First failure wins — later slots in the same
                            // build must not clobber the reason the user is
                            // shown.
                            if self.reason.is_none() {
                                self.reason = Some(e);
                            }
                            None
                        }
                    }
                }
                // No session (app not running / not playing): the slot
                // contributes silence until the watcher sees a session and
                // rebuilds. This is a fact, not an error.
                _ => None,
            };
            caps.push(AppCapture { exe, ring, cap, seen_pid: pid, elsewhere: Elsewhere::default() });
        }
        let rings = caps.iter().map(|c| c.ring.clone()).collect();
        // Pin the FFT rate: process loopback always delivers at
        // CAPTURE_SAMPLE_RATE regardless of the endpoint.
        (
            Live::Apps(caps),
            rings,
            crate::audio_loopback::CAPTURE_SAMPLE_RATE,
        )
    }

    /// macOS: a Core Audio tap takes the whole pid list at once, so the entire
    /// include list is ONE tap, one ring, one Core-Audio-side mix. The ring is
    /// created and published whether or not the tap could be built, so
    /// `process_loop` stays in apps mode and keeps the window sliding with
    /// synthesized silence — the same thing a Windows build of nothing but
    /// unattached slots produces.
    #[cfg(target_os = "macos")]
    fn build_apps(
        &mut self,
        exes: Vec<String>,
        pids: Vec<Option<u32>>,
        can_try: bool,
    ) -> (Live, Vec<Arc<Mutex<AudioRing>>>, u32) {
        use crate::audio_tap::TapTarget;

        // ×2: the ring holds interleaved L/R, RING_CAP counts frames.
        let ring = Arc::new(Mutex::new(AudioRing::with_capacity(RING_CAP * 2)));
        let mut slots: Vec<AppSlot> = exes
            .into_iter()
            .zip(pids.iter().copied())
            .map(|(exe, seen_pid)| AppSlot { exe, tapped_pid: None, seen_pid })
            .collect();

        // Which slots have something tappable right now. Converted fallibly
        // rather than with `as`: the wrap `as` would do turns an out-of-range
        // value into a *negative* pid_t, which names a process group — a tap
        // on the wrong thing is far worse than a slot that stays silent.
        let targets: Vec<(usize, u32, i32)> = pids
            .iter()
            .enumerate()
            .filter_map(|(i, p)| p.map(|pid| (i, pid)))
            .filter_map(|(i, pid)| match i32::try_from(pid) {
                Ok(t) => Some((i, pid, t)),
                Err(_) => {
                    eprintln!("audio: pid {pid} is not a valid pid_t, skipping");
                    None
                }
            })
            .collect();

        let mut tap = None;
        // Keep the previous rate when nothing is capturing, so process_loop
        // doesn't churn its band edges over a ring carrying only silence —
        // same reasoning as `open_mix_or_none`'s failure arm.
        let mut rate = SAMPLE_RATE.load(Ordering::Relaxed);
        if can_try && !targets.is_empty() {
            let pid_ts: Vec<i32> = targets.iter().map(|(_, _, t)| *t).collect();
            match crate::audio_tap::start(TapTarget::Only(pid_ts), ring.clone(), RING_CAP) {
                Ok(cap) => {
                    rate = cap.sample_rate();
                    // Read back what the tap was ACTUALLY built with, never
                    // what we asked for. `create_tap` drops a pid whose app
                    // stopped playing in the race window between
                    // `session_pairs()` above and the translation inside — so
                    // assuming every requested pid made it would report an app
                    // as live in `live_exes` when it is contributing nothing.
                    let included = cap.included_pids();
                    for (i, pid, pid_t) in &targets {
                        if included.contains(pid_t) {
                            slots[*i].tapped_pid = Some(*pid);
                            eprintln!(
                                "audio: Core Audio tap includes {} (pid {pid})",
                                slots[*i].exe
                            );
                        } else {
                            // Not an error and not sticky: the slot simply
                            // contributes silence, and the watcher reattaches
                            // it when a session reappears — the same thing a
                            // Windows slot with no session does.
                            eprintln!(
                                "audio: {} (pid {pid}) stopped playing before the tap was built; \
                                 it contributes silence until it starts again",
                                slots[*i].exe
                            );
                        }
                    }
                    eprintln!(
                        "audio: Core Audio tap on {} of {} selected app(s) @ {rate} Hz",
                        included.len(),
                        targets.len()
                    );
                    tap = Some(cap);
                }
                Err(e) => {
                    eprintln!("audio: process tap failed: {e}");
                    // One tap covers every selected app, so a failure here is
                    // the whole include list going silent — but it is still
                    // only a *hint*, cleared by an explicit audio_set_source
                    // or a change-triggered rebuild, exactly as on Windows.
                    self.supported = false;
                    if self.reason.is_none() {
                        self.reason = Some(e);
                    }
                }
            }
        }

        // Rings are read back off the built value rather than tracked
        // alongside it, mirroring the Windows arm's
        // `caps.iter().map(|c| c.ring.clone())` — one owner of the truth.
        let apps = TapApps { slots, ring, tap };
        let rings = vec![apps.ring.clone()];
        (Live::Apps(apps), rings, rate)
    }

    /// One watcher pass, every `WATCH_INTERVAL`, on the supervisor thread.
    /// Attach / rebuild ONLY — it never changes which source family is live
    /// (no fallback, ever), and it rebuilds directly rather than posting a
    /// `SetSource`, which would re-arm the sticky `supported` flag on every
    /// quiet tick and retry a hopeless activation forever. Re-arming here
    /// happens only on real evidence of change (a dead capture, a session
    /// appearing or moving) — see the `stale` handling below. On Windows an
    /// apps-mode pass touches only the slots that need it.
    fn tick(&mut self) {
        #[cfg(target_os = "macos")]
        self.check_tap();
        let stale = if matches!(self.live, Live::Apps(_)) {
            #[cfg(target_os = "macos")]
            {
                self.apps_stale()
            }
            #[cfg(not(target_os = "macos"))]
            {
                let slots = self.stale_slots();
                if !slots.is_empty() {
                    // Evidence of change re-arms per-app activation, for the
                    // reasons given below.
                    self.supported = true;
                    self.rebuild_slots(slots);
                }
                false // dealt with, nothing left for `apply`
            }
        } else {
            // Mix mode (or nothing open): follow the default endpoint and
            // rebuild a dead stream. `Live::None` never counts as died, so a
            // machine with no audio device stays quiet; a device that is there
            // but would not open is retried with backoff just below.
            let now_id = crate::mixer::default_endpoint_id().ok();
            let endpoint_moved = now_id != self.endpoint_id;
            let mix_died = self.mix_died();
            if endpoint_moved {
                eprintln!("audio: default output device changed, rebinding capture");
            }
            if mix_died {
                eprintln!("audio: mix capture stopped, rebuilding");
            }
            #[cfg(not(target_os = "macos"))]
            if !endpoint_moved
                && matches!(self.live, Live::None)
                && mix_retry_due(now_id.is_some(), self.mix_failures, self.mix_failed_at.elapsed())
            {
                self.retry_mix();
                return;
            }
            endpoint_moved || mix_died
        };
        if stale {
            // macOS cooldown (0.9.13): staleness-driven rebuilds recreate the
            // process tap, and each creation can re-show the TCC permission
            // prompt — see the field doc. 30s bounds worst-case prompts while
            // real device switches still recover within one cooldown.
            #[cfg(target_os = "macos")]
            {
                if let Some(last) = self.last_stale_rebuild {
                    if last.elapsed() < Duration::from_secs(30) {
                        eprintln!("audio: stale rebuild suppressed (cooldown)");
                        return;
                    }
                }
                self.last_stale_rebuild = Some(std::time::Instant::now());
            }
            // A rebuild triggered by real evidence of change (a dead capture,
            // a session appearing or moving) is a fresh start for per-app
            // activation: re-arm the sticky flag so a transient failure is
            // retried on this pass instead of sticking until the user
            // re-touches the picker. Bounded on a truly unsupported OS: the
            // rebuilt slots record `seen_pid`, so an unchanged session
            // produces no further evidence and no further retries.
            if matches!(self.live, Live::Apps(_)) {
                self.supported = true;
            }
            self.apply(self.requested.clone());
        }
    }

    /// Look after the live tap without replacing it: follow a rate change,
    /// restart a stalled IO cycle, and notice when only silence comes through.
    #[cfg(target_os = "macos")]
    fn check_tap(&mut self) {
        let (tap, only) = match &self.live {
            Live::Mix(tap) => (tap, None),
            Live::Apps(TapApps { tap: Some(tap), .. }) => (tap, Some(tap.included_pids())),
            _ => return,
        };
        if let Some(rate) = tap.rate_change() {
            eprintln!("audio: the output now runs at {rate} Hz");
            SAMPLE_RATE.store(rate, Ordering::Relaxed);
        }
        let (progressed, heard) = (tap.progressed(), tap.heard());
        // The app list is only worth reading when something looks wrong. Our
        // own capture holds an output stream open, so this process never counts.
        let playing = !(progressed && heard)
            && crate::mixer::audio_process_apps().unwrap_or_default().iter().any(|a| {
                a.playing
                    && a.pid != std::process::id()
                    && only.map_or(true, |pids| pids.contains(&(a.pid as i32)))
            });
        match self.watch.observe(TapSigns { progressed, heard, playing }) {
            TapAction::None => {}
            TapAction::Restart => {
                eprintln!("audio: the tap stalled while an app is playing, restarting it");
                if let Err(e) = tap.restart() {
                    eprintln!("audio: {e}");
                    if self.watch.restart_failed() {
                        tap.mark_dead();
                    }
                }
            }
            TapAction::Rebuild => tap.mark_dead(),
            TapAction::SuspectDenied => {
                eprintln!("audio: {ONLY_SILENCE}");
                self.reason = Some(ONLY_SILENCE.into());
                self.emit();
            }
            TapAction::ClearSuspicion => {
                self.reason = None;
                self.emit();
            }
        }
    }

    /// Is a live mix backend dead? cpal keeps handing back a `Stream` object
    /// that feeds nothing, so on Windows the answer is the `err_fn` flag; on
    /// macOS it is the tap's own `is_alive`. `Live::None`
    /// (nothing opened at all) answers `false` on both — see the guard's
    /// rationale in `tick`.
    #[cfg(not(target_os = "macos"))]
    fn mix_died(&self) -> bool {
        matches!(&self.live, Live::Mix(_, alive) if !alive.load(Ordering::Relaxed))
    }

    #[cfg(target_os = "macos")]
    fn mix_died(&self) -> bool {
        matches!(&self.live, Live::Mix(cap) if !cap.is_alive())
    }

    /// The apps-mode slots to rebuild, each with the pid to attach to (`None`
    /// when its app has no session any more). `decide_slot` holds the rules;
    /// this gathers what it needs, from one session walk for all slots. Usually
    /// empty, and then there must be no churn and no event.
    #[cfg(not(target_os = "macos"))]
    fn stale_slots(&mut self) -> Vec<(usize, Option<u32>)> {
        use crate::audio_source::{pick_pid, should_move, SessionPid};
        let sessions = crate::mixer::session_pids().unwrap_or_default();
        let supported = self.supported;
        let Live::Apps(caps) = &mut self.live else { return Vec::new() };
        let mut stale: Vec<(usize, Option<u32>)> = Vec::new();
        for (i, c) in caps.iter_mut().enumerate() {
            let captured: Option<u32> = c.cap.as_ref().map(|(pid, _)| *pid);
            let pump_alive = c.cap.as_ref().is_some_and(|(_, cap)| cap.is_alive());
            let process_alive = captured.is_some_and(crate::audio_loopback::process_alive);
            let best_pid = match captured {
                // Its sessions can outlive it for a moment; never go back to it.
                Some(gone) if !process_alive => {
                    let others: Vec<SessionPid> =
                        sessions.iter().filter(|s| s.pid != gone).cloned().collect();
                    pick_pid(&c.exe, None, &others)
                }
                Some(pid) if pump_alive => pick_pid(&c.exe, Some(pid), &sessions),
                // Building from scratch anyway, so take the process that plays.
                _ => pick_pid(&c.exe, None, &sessions),
            };
            let (action, elsewhere) = decide_slot(SlotView {
                attached: captured.is_some(),
                pump_alive,
                process_alive,
                best_pid,
                seen_pid: c.seen_pid,
                supported,
                move_to: captured.and_then(|pid| should_move(pid, &c.exe, &sessions)),
                elsewhere: c.elsewhere,
            });
            if let (Some(pid), true) = (captured, action != SlotAction::Keep) {
                let why = if !process_alive {
                    "exited"
                } else if !pump_alive {
                    "is no longer captured"
                } else {
                    "is quiet while another of its processes plays"
                };
                eprintln!("audio: {} (pid {pid}) {why}, reattaching", c.exe);
            }
            match action {
                SlotAction::Keep => {}
                SlotAction::Attach(pid) => stale.push((i, Some(pid))),
                SlotAction::Silence => stale.push((i, None)),
            }
            c.elsewhere = elsewhere;
            // Track even when nothing rebuilds, so "the same session still
            // sitting there" never reads as evidence twice: on an unsupported
            // OS a continuously-running app yields no change on every later
            // tick, bounding retries to one per genuine session transition.
            c.seen_pid = best_pid;
        }
        stale
    }

    /// Replace the capture of the given slots and leave every other slot alone:
    /// its pump thread, its ring and what is in it. The rings stay published in
    /// `APP_RINGS` throughout, because a slot keeps its ring for life.
    #[cfg(not(target_os = "macos"))]
    fn rebuild_slots(&mut self, slots: Vec<(usize, Option<u32>)>) {
        self.reason = None;
        let mut failure: Option<String> = None;
        if let Live::Apps(caps) = &mut self.live {
            for (i, pid) in slots {
                let Some(c) = caps.get_mut(i) else { continue };
                // Drop the old capture first, holding no ring lock: this joins a
                // pump thread that takes it, and Windows will not hand out a
                // second loopback client for a target while the first lives.
                c.cap = None;
                c.ring.lock().clear();
                if let Some(pid) = pid {
                    match crate::audio_loopback::start(pid, false, c.ring.clone(), RING_CAP) {
                        Ok(cap) => {
                            eprintln!("audio: process loopback on {} (pid {pid})", c.exe);
                            c.cap = Some((pid, cap));
                        }
                        Err(e) => {
                            eprintln!("audio: process capture for {} failed: {e}", c.exe);
                            // First failure wins, as in `build_apps`. The rest of
                            // the slots are still tried.
                            if failure.is_none() {
                                failure = Some(e);
                            }
                        }
                    }
                }
                c.seen_pid = pid;
            }
        }
        if failure.is_some() {
            // No more automatic attempts until something changes again.
            self.supported = false;
            self.reason = failure;
        }
        self.emit();
    }

    /// Same question on macOS, asked of one tap covering every slot. Two
    /// differences from the Windows arm, both forced by the mechanism:
    ///
    /// * liveness is a property of the tap, not of a slot, so a dead tap makes
    ///   every attached slot stale at once;
    /// * a default-output change has to be checked *here* as well as in mix
    ///   mode, because the tap's aggregate device names the current default
    ///   output as its main sub-device. Windows doesn't need this — its
    ///   process-loopback clients are invalidated by the switch and show up as
    ///   `!is_alive()` — but a tap on a stale aggregate can keep firing.
    #[cfg(target_os = "macos")]
    fn apps_stale(&mut self) -> bool {
        let sessions = session_pairs();
        // Only an Ok read counts as a device switch, and only against a
        // baseline we actually have. The mix-mode branch compares
        // `.ok()` Options because that is what main does and Windows must not
        // change; here a spurious Err would be *compounding* — each false hit
        // both rebuilds the tap and re-arms the sticky `supported` flag — so
        // an unreadable endpoint is treated as "no news", not as a switch.
        let endpoint_moved = match (crate::mixer::default_endpoint_id(), &self.endpoint_id) {
            (Ok(now), Some(prev)) => &now != prev,
            _ => false,
        };
        let Live::Apps(apps) = &mut self.live else { return false };
        let exes: Vec<String> = apps.slots.iter().map(|s| s.exe.clone()).collect();
        let pids = match_sessions(&exes, &sessions);
        let supported = self.supported;
        let tap_dead = apps.tap.as_ref().is_some_and(|t| !t.is_alive());
        let mut stale = tap_dead;
        for (s, now_pid) in apps.slots.iter_mut().zip(pids) {
            let changed = now_pid != s.seen_pid;
            stale |= match s.tapped_pid {
                Some(pid) => now_pid != Some(pid),
                None => now_pid.is_some() && (supported || changed),
            };
            s.seen_pid = now_pid;
        }
        if tap_dead {
            eprintln!("audio: process tap stopped, rebuilding");
        }
        if endpoint_moved {
            eprintln!("audio: default output device changed, rebuilding the process tap");
            stale = true;
        }
        stale
    }

    #[cfg(not(target_os = "macos"))]
    fn live_exes(&self) -> Vec<String> {
        match &self.live {
            Live::Apps(caps) => caps
                .iter()
                .filter(|c| c.cap.is_some())
                .map(|c| c.exe.clone())
                .collect(),
            _ => Vec::new(),
        }
    }

    /// A slot is live when it made it into the tap — the macOS analogue of
    /// `cap.is_some()`. `tapped_pid` is only ever set for slots the tap was
    /// actually built with, so a failed tap reports nothing live, exactly as a
    /// Windows build whose every activation failed does.
    #[cfg(target_os = "macos")]
    fn live_exes(&self) -> Vec<String> {
        match &self.live {
            Live::Apps(apps) => apps
                .slots
                .iter()
                .filter(|s| s.tapped_pid.is_some())
                .map(|s| s.exe.clone())
                .collect(),
            _ => Vec::new(),
        }
    }

    fn emit(&self) {
        let (active, live_exes): (&'static str, Vec<String>) = match &self.live {
            Live::Apps(_) => ("apps", self.live_exes()),
            _ => ("mix", Vec::new()),
        };
        let capturing = match &self.live {
            Live::None => false,
            Live::Mix(..) => true,
            Live::Apps(_) => self.supported || !live_exes.is_empty(),
        };
        #[cfg(target_os = "macos")]
        let capturing = capturing && !self.watch.suspect;
        let state = AudioSourceState {
            requested: self.requested.clone(),
            active,
            live_exes,
            capturing,
            supported: self.supported,
            reason: self.reason.clone(),
        };
        // Recorded before it is emitted, so `audio_get_source` can never
        // report something older than what a listener has already seen.
        *LAST_STATE.lock() = Some(state.clone());
        let _ = self.app.emit("audio:source", state);
    }
}

/// The macOS inventory `match_sessions` reduces: (lowercased bundle id, pid)
/// for every app holding a Core Audio *process object*. That list plays
/// exactly the role a Windows session snapshot does — see
/// `mixer::AudioApp` for why it is not an `NSWorkspace` scan — so
/// "absent from here" means "not playing yet, keep watching", never an error.
#[cfg(target_os = "macos")]
fn session_pairs() -> Vec<(String, u32)> {
    crate::mixer::audio_process_apps()
        .unwrap_or_default()
        .into_iter()
        .map(|a| (a.bundle_id, a.pid))
        .collect()
}

/// Open the system-mix capture, or give up and leave the ring unfed. Failing
/// to open the mix is not fatal — the endpoint may come back, the watcher
/// retries with backoff, and a later source change starts from scratch — so it
/// degrades to `Live::None` with an explanation rather than killing the audio
/// threads. The caller logs the reason, so a repeated failure is not repeated
/// in the log.
#[cfg(not(target_os = "macos"))]
fn open_mix_or_none(
    buffer: &Arc<Mutex<AudioRing>>,
    reason: &mut Option<String>,
) -> (Live, u32) {
    match open_mix(buffer.clone()) {
        Ok((stream, rate, alive)) => (Live::Mix(stream, alive), rate),
        Err(e) => {
            *reason = Some(match reason.take() {
                Some(prev) => format!("{prev}; mix capture unavailable: {e}"),
                None => format!("mix capture unavailable: {e}"),
            });
            // Rate is meaningless with nothing capturing; keep the last one so
            // process_loop doesn't churn its band edges over a dead ring.
            (Live::None, SAMPLE_RATE.load(Ordering::Relaxed))
        }
    }
}

/// The macOS mix: a global tap that excludes nothing. Same contract as the
/// cpal version above — including degrading to `Live::None` with an appended
/// reason rather than failing the swap — because `apply` treats the two
/// identically. The difference is only in what the failure usually *means*
/// here: a refused tap is most often a denied audio-capture permission, and
/// `audio_tap` spells that out in the error the UI ends up showing.
#[cfg(target_os = "macos")]
fn open_mix_or_none(
    buffer: &Arc<Mutex<AudioRing>>,
    reason: &mut Option<String>,
) -> (Live, u32) {
    match crate::audio_tap::start(
        crate::audio_tap::TapTarget::AllProcesses,
        buffer.clone(),
        RING_CAP,
    ) {
        Ok(cap) => {
            let rate = cap.sample_rate();
            eprintln!("audio: Core Audio tap on the system mix @ {rate} Hz");
            (Live::Mix(cap), rate)
        }
        Err(e) => {
            *reason = Some(match reason.take() {
                Some(prev) => format!("{prev}; mix capture unavailable: {e}"),
                None => format!("mix capture unavailable: {e}"),
            });
            // Rate is meaningless with nothing capturing; keep the last one so
            // process_loop doesn't churn its band edges over a dead ring.
            (Live::None, SAMPLE_RATE.load(Ordering::Relaxed))
        }
    }
}

/// Build and start the cpal loopback stream on the *current* default output
/// device. Re-queried on every call so a default-device change is picked up by
/// the next swap. The returned flag is the stream's liveness — see `build_stream`.
#[cfg(not(target_os = "macos"))]
fn open_mix(buffer: Arc<Mutex<AudioRing>>) -> Result<(cpal::Stream, u32, Arc<AtomicBool>), String> {
    let host = cpal::default_host();
    let device = host
        .default_output_device()
        .ok_or_else(|| "no default output device".to_string())?;
    let supported = device
        .default_output_config()
        .map_err(|e| format!("default_output_config: {e}"))?;
    let config: cpal::StreamConfig = supported.config();
    let channels = config.channels as usize;
    let sample_rate = config.sample_rate.0;
    let sample_format = supported.sample_format();

    // cpal recognizes "input on the default output device" as a request for
    // WASAPI loopback on Windows.
    let alive = Arc::new(AtomicBool::new(true));
    let stream = build_stream(
        &device,
        &config,
        sample_format,
        channels,
        buffer,
        alive.clone(),
    )?;
    stream.play().map_err(|e| format!("stream.play: {e}"))?;
    eprintln!(
        "audio: WASAPI loopback @ {} Hz, {} ch, {:?}",
        sample_rate, channels, sample_format
    );
    Ok((stream, sample_rate, alive))
}

/// `alive` is cleared the first time cpal reports a stream error. WASAPI's run
/// loop stops processing once it errors — a `DeviceNotAvailable` from a default
/// -device change ends the stream for good — but the `Stream` object stays
/// perfectly alive, so this flag is the only way to tell a capturing stream
/// from a dead one. The supervisor checks it before deciding it has nothing to
/// do; without it, an invalidated endpoint freezes the ring permanently.
#[cfg(not(target_os = "macos"))]
fn build_stream(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    sample_format: cpal::SampleFormat,
    channels: usize,
    buffer: Arc<Mutex<AudioRing>>,
    alive: Arc<AtomicBool>,
) -> Result<cpal::Stream, String> {
    let err_fn = move |err| {
        eprintln!("audio stream error: {err}");
        alive.store(false, Ordering::Relaxed);
    };

    /// Push interleaved L/R pairs into the ring (0.8.4).
    ///
    /// Runs on the OS audio thread. It takes ONE lock and does no allocation,
    /// which is the whole reason the ring carries stereo rather than a second
    /// ring being added alongside the mono one: a second mutex here is
    /// contention on a realtime thread, and that is audible for every user.
    fn push_frames<I, F>(samples: I, channels: usize, buffer: &Arc<Mutex<AudioRing>>, to_f32: F)
    where
        I: IntoIterator,
        I::IntoIter: ExactSizeIterator,
        F: Fn(I::Item) -> f32,
    {
        if channels == 0 {
            return; // a device that reports no channels would never complete a frame
        }
        let mut buf = buffer.lock();
        let samples = samples.into_iter();
        let skip = crate::audio_ring::prepare_packet(&mut buf, samples.len() / channels, RING_CAP);
        let mut frame: [f32; 2] = [0.0, 0.0];
        let mut count: usize = 0;
        for s in samples.skip(skip * channels) {
            let v = to_f32(s);
            if count < 2 {
                frame[count] = v;
            }
            count += 1;
            if count == channels {
                let used = if channels == 1 { &frame[..1] } else { &frame[..2] };
                let (l, r) = frame_lr(used);
                buf.push_back(l);
                buf.push_back(r);
                count = 0;
            }
        }
        crate::audio::trim_frames(&mut buf, RING_CAP);
    }

    match sample_format {
        cpal::SampleFormat::F32 => device
            .build_input_stream(
                config,
                move |data: &[f32], _| {
                    if channels == 2 {
                        crate::audio_ring::push_interleaved(&mut buffer.lock(), data, RING_CAP);
                    } else {
                        push_frames(data.iter().copied(), channels, &buffer, |s| s);
                    }
                    crate::audio_ring::note_packet();
                },
                err_fn,
                None,
            )
            .map_err(|e| format!("build_input_stream f32: {e}")),
        cpal::SampleFormat::I16 => device
            .build_input_stream(
                config,
                move |data: &[i16], _| {
                    push_frames(data.iter().copied(), channels, &buffer, |s| {
                        s as f32 / i16::MAX as f32
                    });
                    crate::audio_ring::note_packet();
                },
                err_fn,
                None,
            )
            .map_err(|e| format!("build_input_stream i16: {e}")),
        cpal::SampleFormat::U16 => device
            .build_input_stream(
                config,
                move |data: &[u16], _| {
                    push_frames(data.iter().copied(), channels, &buffer, |s| {
                        (s as f32 - u16::MAX as f32 / 2.0) / (u16::MAX as f32 / 2.0)
                    });
                    crate::audio_ring::note_packet();
                },
                err_fn,
                None,
            )
            .map_err(|e| format!("build_input_stream u16: {e}")),
        other => Err(format!("unsupported sample format: {other:?}")),
    }
}

/// How long the mix may deliver nothing before the gap counts as silence. Well
/// above the packet interval of any normal device (10 ms on WASAPI, up to
/// ~93 ms for a 4096-frame Core Audio buffer), so continuous audio is never cut.
const STALL_AFTER: Duration = Duration::from_millis(120);

/// Decides how much silence stands in for a mix capture that went quiet.
///
/// WASAPI loopback only delivers packets while something is rendering, so a
/// player that is killed mid-note leaves the ring full of its last moment and
/// every tick would analyse that again, forever. This fills the gap with as
/// much silence as time has passed, until a whole analysis window is silent; after
/// that the ring can stay as it is.
struct StallGuard {
    packets: u64,
    /// When the ring last grew, by a packet or by our own silence.
    filled_to: std::time::Instant,
    silent_frames: usize,
}

impl StallGuard {
    fn new(now: std::time::Instant) -> Self {
        StallGuard { packets: 0, filled_to: now, silent_frames: 0 }
    }

    /// Frames of silence to append on this tick.
    fn frames_due(&mut self, packets: u64, now: std::time::Instant, rate: f32) -> usize {
        if packets != self.packets {
            self.packets = packets;
            self.filled_to = now;
            self.silent_frames = 0;
            return 0;
        }
        let gap = now.duration_since(self.filled_to);
        let window = crate::audio_spectrum::frames_needed(rate);
        if self.silent_frames >= window || (self.silent_frames == 0 && gap < STALL_AFTER) {
            return 0;
        }
        let frames = ((gap.as_secs_f32() * rate) as usize).clamp(1, window);
        self.filled_to = now;
        self.silent_frames += frames;
        frames
    }
}

fn process_loop<R: Runtime>(
    app: AppHandle<R>,
    buffer: Arc<Mutex<AudioRing>>,
) -> Result<(), String> {
    // Built for the live capture's sample rate, and rebuilt below whenever the
    // supervisor swaps in a backend with a different one.
    let mut current_rate = SAMPLE_RATE.load(Ordering::Relaxed) as f32;
    let mut analyzer = Analyzer::new(current_rate, SPECTRUM_BANDS, BAND_MIN_HZ, BAND_MAX_HZ);
    // Per-band perceptual tilt: music has a natural pink-noise spectrum
    // (~-3 dB/oct roll-off in PSD), so without compensation every
    // visualizer reads bass-heavy and mids/treble feel inert. We boost
    // +3 dB/octave above 1 kHz (and cut below) so kick, vocals, and
    // hi-hats all compete for visual attention. Capped at [-15, +12] so
    // an idle high-band noise floor (~-90 dB on WASAPI loopback) still
    // clamps to zero.
    let band_tilt = band_tilt_db(SPECTRUM_BANDS, BAND_MIN_HZ, BAND_MAX_HZ);
    let mut band_db = vec![0f32; SPECTRUM_BANDS];
    let mut rings: Vec<Arc<Mutex<AudioRing>>> = Vec::new();
    let mut drained: Vec<Vec<f32>> = Vec::new();
    let mut mixed: Vec<f32> = Vec::with_capacity(RING_CAP * 2);
    let mut frame = AudioFrame { bands: vec![0.0; SPECTRUM_BANDS], level: 0.0 };
    let mut stereo_wave = StereoWaveform { left: Vec::with_capacity(WAVEFORM_LEN), right: Vec::with_capacity(WAVEFORM_LEN) };
    let mut wave = Vec::with_capacity(WAVEFORM_LEN);
    let mut smoothed = vec![0f32; SPECTRUM_BANDS];
    // Reused per hop so the FFT path stays allocation-free (0.8.4): the mono
    // mixdown the FFT consumes, and the raw interleaved tail the stereo
    // waveform emit needs.
    let mut mono_scratch: Vec<f32> = Vec::with_capacity(FFT_SIZE);
    let mut stereo_tail: Vec<f32> = Vec::with_capacity(FFT_SIZE * 2);

    // Initial interval; recomputed each iteration so a runtime change in
    // EMIT_HZ takes effect on the next tick.

    // ── Idle gate (0.9.6) ──────────────────────────────────────────────────
    // Measured on the packaged app at idle: ~111% of one core, ~69% of it the
    // WebView GPU process compositing meters fed by 60 all-zero spectrum
    // emits per second, plus ~24% here running FFTs on silence. After the
    // spectrum has decayed to zero and the source has stayed silent, this
    // loop drops to a cheap 10Hz ring-peek — no FFT, no emits, so every
    // consumer's last frame is a settled zero and nothing repaints. Any
    // sound (or a hidden→visible flip) resumes within ~100ms.
    let mut idle = false;
    let mut quiet_ticks: u32 = 0;
    let mut stall = StallGuard::new(std::time::Instant::now());

    loop {
        let desktop = crate::desktop_visible() && SPECTRUM_ENABLED.load(Ordering::Relaxed);
        let phone = PHONE_SPECTRUM.load(Ordering::Relaxed);
        let wanted = analysis_hz(
            desktop.then(|| EMIT_HZ.load(Ordering::Relaxed)),
            phone.then(|| PHONE_EMIT_HZ.load(Ordering::Relaxed)),
        );
        let hz = wanted.unwrap_or(30);
        let frame_interval = if idle {
            Duration::from_millis(100)
        } else {
            Duration::from_millis(1000 / hz.max(1))
        };
        thread::sleep(frame_interval);

        // Nothing is displaying a spectrum (window hidden, visualizer paused or
        // no such tile, and no phone) — skip all analysis and emits until
        // something does. The 100ms tick above bounds the resume.
        if wanted.is_none() {
            idle = true;
            quiet_ticks = 0;
            continue;
        }

        let rate = SAMPLE_RATE.load(Ordering::Relaxed) as f32;
        if rate != current_rate {
            current_rate = rate;
            analyzer = Analyzer::new(rate, SPECTRUM_BANDS, BAND_MIN_HZ, BAND_MAX_HZ);
            smoothed.iter_mut().for_each(|v| *v = 0.0); // stale peaks belong to the old rate
        }

        // Apps mode: one hop of mixing. Drain whatever every per-app capture
        // pushed since the last tick and append the sample-wise sum to the
        // FFT ring. When nothing arrived at all — every selected app silent,
        // paused, or not running — append one hop of synthesized silence
        // instead, so the window keeps sliding and the spectrum decays to
        // zero; a frozen ring would replay the last real window forever.
        // Empty list = mix mode (cpal writes the ring directly): only a stalled
        // capture needs anything appended, see `StallGuard`.
        rings.clone_from(&APP_RINGS.lock());
        if !rings.is_empty() {
            drained.resize_with(rings.len(), || Vec::with_capacity(RING_CAP * 2));
            for (ring, scratch) in rings.iter().zip(drained.iter_mut()) {
                scratch.clear();
                scratch.extend(ring.lock().drain(..));
            }
            mix_rings_into(&drained, &mut mixed);
            // Per-app rings carry INTERLEAVED L/R since 0.9.3 — the backends
            // used to pre-mix to mono inside the capture path, which is why a
            // per-app source drew a vertical line on the vectorscope (L == R
            // however stereo the audio was). The index-wise sum in mix_rings
            // is a channel-wise sum for frame-aligned interleaved rings, so
            // the mixed hop appends to the FFT ring as-is.
            let hop = ((rate / hz.max(1) as f32) as usize).max(1);
            append_hop(&mut buffer.lock(), &mixed, hop);
        } else {
            let packets = crate::audio_ring::CAPTURE_PACKETS.load(Ordering::Relaxed);
            let due = stall.frames_due(packets, std::time::Instant::now(), rate);
            if due > 0 {
                crate::audio_ring::push_silence(&mut buffer.lock(), due, RING_CAP);
            }
        }

        // Snapshot the newest window without holding the lock across the
        // analysis itself — keeps capture-callback contention minimal.
        // The ring is interleaved L/R, so a window of MONO needs
        // twice that many ring samples. Both the mono mixdown and the stereo
        // copy are taken under the same single lock (0.8.4).
        let need = analyzer.frames() * 2;
        let have_window = {
            let buf = buffer.lock();
            if buf.len() < need {
                false
            } else {
                stereo_tail.clear();
                stereo_tail.extend(buf.iter().skip(buf.len() - need).copied());
                mono_scratch.clear();
                pairs_to_mono(&stereo_tail, &mut mono_scratch);
                true
            }
        };
        if !have_window {
            continue;
        }
        analyzer.load(&mono_scratch);
        // Everything below reads this rather than the raw capture, so a window
        // spans the same time whatever the device's rate.
        let samples = analyzer.recent();

        // One cheap peak over the mono window — used to wake from idle
        // (below, without paying for an FFT) and to detect silence (after
        // the emit, so the last frames still go out and meters settle).
        let peak = samples.iter().fold(0f32, |m, s| m.max(s.abs()));
        if idle {
            if peak < SILENCE_PEAK {
                continue; // still silent — no FFT, no emits, nothing repaints
            }
            idle = false;
            quiet_ticks = 0;
        }

        analyzer.analyze(&mut band_db);
        let samples = analyzer.recent();
        let bands = &mut frame.bands;
        for b in 0..SPECTRUM_BANDS {
            let n = normalize_db(band_db[b] + band_tilt[b]);
            // Peak-hold with exponential decay — the look most viz folks expect.
            let prev = smoothed[b];
            let next = if n > prev { n } else { prev * 0.86 + n * 0.14 };
            smoothed[b] = next;
            bands[b] = next;
        }

        // RMS for the ambient/particles "bass energy" use case.
        let mut sum_sq = 0f32;
        for s in samples.iter() {
            sum_sq += s * s;
        }
        let rms = (sum_sq / FFT_SIZE as f32).sqrt();
        let level = (rms * 4.0).clamp(0.0, 1.0);

        // Before emitting, silence detection needs both the source
        // quiet (peak) and the DISPLAYED spectrum fully decayed.
        let display_settled = bands.iter().all(|b| *b < 0.004);
        frame.level = level;
        let _ = app.emit("audio:spectrum", &frame);
        crate::phone::push_audio("audio:spectrum", || spectrum_bytes(&frame));

        // Stereo waveform (0.8.4) — the vectorscope and the correlation/width
        // meters need both channels, de-interleaved so the frontend does no
        // unpacking. Since 0.8.7 it rides its OWN opt-in flag: only bundles
        // declaring "stereo": true consume it, and riding the mono flag made
        // every waveform consumer pay double the event traffic.
        if (desktop && STEREO_WAVEFORM_ENABLED.load(std::sync::atomic::Ordering::Relaxed)
            || phone && PHONE_STEREO_WAVEFORM.load(std::sync::atomic::Ordering::Relaxed))
            && stereo_tail.len() >= WAVEFORM_LEN * analyzer.factor() * 2
        {
            let factor = analyzer.factor();
            let tail = &stereo_tail[stereo_tail.len() - WAVEFORM_LEN * factor * 2..];
            stereo_wave.left.clear();
            stereo_wave.right.clear();
            // Averaged down to the mono waveform's rate, so both show the same
            // stretch of time on a 96 or 192 kHz device.
            for group in tail.chunks_exact(factor * 2) {
                let sum = |side: usize| group.iter().skip(side).step_by(2).sum::<f32>();
                stereo_wave.left.push(sample_to_byte(sum(0) / factor as f32));
                stereo_wave.right.push(sample_to_byte(sum(1) / factor as f32));
            }
            let _ = app.emit("audio:waveform_stereo", &stereo_wave);
            crate::phone::push_audio("audio:waveform_stereo", || {
                [stereo_wave.left.as_slice(), stereo_wave.right.as_slice()].concat()
            });
        }

        if desktop && WAVEFORM_ENABLED.load(std::sync::atomic::Ordering::Relaxed)
            || phone && PHONE_WAVEFORM.load(std::sync::atomic::Ordering::Relaxed)
        {
            wave.clear();
            wave.extend(samples[FFT_SIZE - WAVEFORM_LEN..].iter().map(|s| sample_to_byte(*s)));
            let _ = app.emit("audio:waveform", &wave);
            crate::phone::push_audio("audio:waveform", || wave.clone());
        }

        // Silence bookkeeping (0.9.6) — AFTER the emits, so the decaying
        // frames still go out and every meter settles at a true zero before
        // the stream stops. Idle needs both the source silent (peak) and the
        // DISPLAYED spectrum fully decayed (bands), for ~2s.
        if peak < SILENCE_PEAK && display_settled {
            quiet_ticks = quiet_ticks.saturating_add(1);
            if quiet_ticks as u64 >= 2 * hz.max(1) as u64 {
                idle = true;
            }
        } else {
            quiet_ticks = 0;
        }
    }
}

/// Per-band tilt in dB, applied additively before normalization. Centered at 1 kHz
/// so mid-range music sits at the original normalization, with bass attenuated and
/// treble boosted at +3 dB/octave. Clamped to [-15, +12] dB to keep an idle noise
/// floor below the displayable range.
fn band_tilt_db(bands: usize, fmin: f32, fmax: f32) -> Vec<f32> {
    let log_min = fmin.log10();
    let log_max = fmax.log10();
    (0..bands)
        .map(|b| {
            let center = 10f32.powf(log_min + (log_max - log_min) * (b as f32 + 0.5) / bands as f32);
            (3.0 * (center / 1000.0).log2()).clamp(-15.0, 12.0)
        })
        .collect()
}

/// Sample-wise sum of the per-app captures for one FFT hop. Each input Vec is
/// everything one capture pushed since the last hop — interleaved L/R pairs
/// since 0.9.3, whole frames only, so the index-wise sum below is a
/// channel-wise sum (L at even indices in every ring, R at odd) — all at
/// one common rate — `audio_loopback::CAPTURE_SAMPLE_RATE` (48 kHz) on
/// Windows, where every process-loopback client is pinned to it; on macOS
/// there is only ever ONE input, running at whatever rate the tap negotiated
/// with the current output device (often 44.1 kHz), so "common" is trivially
/// true and this degenerates to a clamped pass-through. Whatever the rate,
/// `SAMPLE_RATE` carries it and `process_loop` derives its band edges from
/// that, never from a constant here.
///
/// Runs are aligned at the front and shorter runs are padded with silence, so
/// an app that produced nothing (paused, muted, not running) simply
/// contributes zeros. Clamped to [-1, 1] so four loud apps can't blow past
/// full scale into the FFT. Pure — the caller drains each capture's ring and
/// hands the drained Vecs here.
///
/// Cross-app alignment is deliberately loose: packet timing can skew apps by
/// up to one hop (~30 ms) relative to each other, which is invisible in a
/// spectrum display and avoids per-capture timestamp bookkeeping.
#[cfg(test)]
pub fn mix_rings(drained: &[Vec<f32>]) -> Vec<f32> {
    let mut out = Vec::new();
    mix_rings_into(drained, &mut out);
    out
}

fn mix_rings_into(drained: &[Vec<f32>], out: &mut Vec<f32>) {
    let len = drained.iter().map(|d| d.len()).max().unwrap_or(0);
    out.clear();
    out.resize(len, 0.0);
    for d in drained {
        for (i, s) in d.iter().enumerate() {
            out[i] += *s;
        }
    }
    for s in out.iter_mut() {
        *s = s.clamp(-1.0, 1.0);
    }
}

/// Append one hop of the apps-mode mix to the FFT ring. `mixed` is already
/// interleaved L/R (the per-app rings carry stereo since 0.9.3); an empty hop
/// appends `silence_frames` frames of silence instead, so the window keeps
/// sliding and the spectrum decays to zero rather than replaying the last
/// real window forever.
fn append_hop(buf: &mut AudioRing, mixed: &[f32], silence_frames: usize) {
    if mixed.is_empty() {
        crate::audio_ring::push_silence(buf, silence_frames, RING_CAP);
    } else {
        // The pushes upstream are frame-atomic, so an odd tail should not
        // exist — but pairing one with the next hop's first sample would
        // swap L and R for the rest of the stream, so drop it defensively.
        crate::audio_ring::push_interleaved(buf, mixed, RING_CAP);
    }
    trim_frames(buf, RING_CAP);
}

#[cfg(test)]
mod tests {
    use super::{
        analysis_hz, decide_slot, mix_rings, sample_to_byte, AudioRing, Elsewhere, SlotAction,
        SlotView, TapAction, TapSigns, TapWatch, MOVE_TICKS,
    };

    #[test]
    fn analysis_runs_only_for_whoever_is_looking() {
        assert_eq!(analysis_hz(None, None), None);
        assert_eq!(analysis_hz(Some(15), None), Some(15));
        assert_eq!(analysis_hz(Some(15), Some(60)), Some(60), "easing off on the PC leaves the phone alone");
        assert_eq!(analysis_hz(None, Some(20)), Some(20), "a hidden desktop does not raise it");
        assert_eq!(analysis_hz(Some(15), Some(0)), Some(30), "a phone that has not said how fast");
    }

    #[test]
    fn circular_ring_wraps_without_growing_and_keeps_channel_order() {
        let mut ring = AudioRing::with_capacity(8);
        let capacity = ring.capacity();
        for i in 0..100 {
            crate::audio_ring::push_interleaved(&mut ring, &[i as f32, -(i as f32)], 4);
        }
        assert_eq!(ring.capacity(), capacity);
        assert_eq!(ring, vec![96.0, -96.0, 97.0, -97.0, 98.0, -98.0, 99.0, -99.0]);
        let tail: Vec<_> = ring.iter().skip(ring.len() - 4).copied().collect();
        let mut mono = Vec::new();
        super::pairs_to_mono(&tail, &mut mono);
        assert_eq!(mono, vec![0.0, 0.0]);
        ring.clear();
        crate::audio_ring::push_interleaved(&mut ring, &[0.25, -0.5], 4);
        assert_eq!(ring, vec![0.25, -0.5]);
        assert_eq!(ring.capacity(), capacity);
    }

    #[test]
    fn reused_mix_does_not_retain_previous_hop_samples() {
        let mut out = Vec::with_capacity(16);
        super::mix_rings_into(&[vec![0.5, -0.5, 0.75, -0.75]], &mut out);
        let ptr = out.as_ptr();
        super::mix_rings_into(&[vec![0.25, -0.25], vec![0.5, 0.5]], &mut out);
        assert_eq!(out, vec![0.75, 0.25]);
        assert_eq!(out.as_ptr(), ptr);
        super::mix_rings_into(&[], &mut out);
        assert!(out.is_empty());
        assert_eq!(out.as_ptr(), ptr);
    }

    #[test]
    fn reused_fft_scratch_preserves_transform_output() {
        use rustfft::{FftPlanner, num_complex::Complex32};
        let fft = FftPlanner::<f32>::new().plan_fft_forward(super::FFT_SIZE);
        let mut scratch = vec![Complex32::default(); fft.get_inplace_scratch_len()];
        for cycle in [1.0f32, 13.0, 0.0] {
            let input: Vec<_> = (0..super::FFT_SIZE).map(|i|
                Complex32::new((i as f32 * cycle / 17.0).sin(), 0.0)).collect();
            let mut expected = input.clone();
            fft.process(&mut expected);
            let mut actual = input;
            fft.process_with_scratch(&mut actual, &mut scratch);
            assert_eq!(actual, expected);
        }
    }

    #[test]
    fn silence_maps_to_center() {
        assert_eq!(sample_to_byte(0.0), 128);
    }

    #[test]
    fn full_scale_clamps() {
        assert_eq!(sample_to_byte(1.5), 255);
        assert_eq!(sample_to_byte(-1.5), 1);
        assert_eq!(sample_to_byte(1.0), 255);
        assert_eq!(sample_to_byte(-1.0), 1);
    }

    fn signs(progressed: bool, heard: bool, playing: bool) -> TapSigns {
        TapSigns { progressed, heard, playing }
    }

    #[test]
    fn a_quiet_tap_is_left_alone() {
        let mut w = TapWatch::default();
        for i in 0..200 {
            // Nothing playing, callbacks coming and going.
            assert_eq!(w.observe(signs(i % 7 == 0, i > 50, false)), TapAction::None);
        }
    }

    #[test]
    fn a_stalled_tap_is_restarted_and_rebuilt_only_once() {
        let mut w = TapWatch::default();
        let mut actions = Vec::new();
        for _ in 0..100 {
            match w.observe(signs(false, true, true)) {
                TapAction::None => {}
                TapAction::Rebuild => {
                    actions.push(TapAction::Rebuild);
                    w = w.for_new_tap();
                }
                other => actions.push(other),
            }
        }
        use TapAction::{Rebuild, Restart};
        assert_eq!(actions, [Restart, Restart, Rebuild, Restart, Restart]);
        // A burst of callbacks earns new restarts, but not another rebuild.
        let stall = |w: &mut TapWatch| -> Vec<_> {
            (0..20).map(|_| w.observe(signs(false, true, true))).filter(|a| *a != TapAction::None).collect()
        };
        for _ in 0..4 {
            w.observe(signs(true, true, true));
        }
        assert_eq!(stall(&mut w), [Restart, Restart]);
        // Working steadily again re-arms it for the next stall.
        for _ in 0..5 {
            w.observe(signs(true, true, true));
        }
        assert_eq!(stall(&mut w), [Restart, Restart, Rebuild]);
    }

    #[test]
    fn a_failed_restart_uses_up_the_rebuild() {
        let mut w = TapWatch::default();
        assert!(w.restart_failed());
        w = w.for_new_tap();
        assert!(!w.restart_failed());
        for _ in 0..50 {
            assert_ne!(w.observe(signs(false, true, true)), TapAction::Rebuild);
        }
    }

    #[test]
    fn silence_is_not_suspicious_once_sound_has_been_heard() {
        let mut w = TapWatch::default();
        w.observe(signs(true, true, true));
        // The output device changes while an app holds a silent stream open.
        w = w.for_new_tap();
        for _ in 0..100 {
            assert_eq!(w.observe(signs(true, false, true)), TapAction::None);
        }
    }

    #[test]
    fn silence_while_an_app_plays_is_reported_once_and_cleared_by_sound() {
        let mut w = TapWatch::default();
        for _ in 0..4 {
            assert_eq!(w.observe(signs(true, false, true)), TapAction::None);
        }
        // A pause in between starts the count over.
        w.observe(signs(true, false, false));
        let seen: Vec<_> = (0..10).map(|_| w.observe(signs(true, false, true))).collect();
        assert_eq!(seen.iter().filter(|a| **a == TapAction::SuspectDenied).count(), 1);
        assert_eq!(seen[4], TapAction::SuspectDenied);
        assert_eq!(w.observe(signs(true, true, true)), TapAction::ClearSuspicion);
        assert_eq!(w.observe(signs(true, true, true)), TapAction::None);
    }

    #[test]
    fn mix_retry_backs_off_and_needs_an_endpoint() {
        use super::mix_retry_due;
        use std::time::Duration;
        for (failures, wait) in [(1, 2), (2, 4), (3, 8), (4, 16), (5, 30), (500, 30)] {
            let wait = Duration::from_secs(wait);
            assert!(mix_retry_due(true, failures, wait), "{failures} failures");
            assert!(!mix_retry_due(true, failures, wait - Duration::from_millis(1)));
        }
        assert!(!mix_retry_due(false, 1, Duration::from_secs(600)), "no device, stay quiet");
        assert!(!mix_retry_due(true, 0, Duration::from_secs(600)), "nothing has failed");
    }

    // -- decide_slot: which per-app captures the Windows watcher replaces ----

    /// A healthy capture of pid 100.
    fn attached() -> SlotView {
        SlotView {
            attached: true,
            pump_alive: true,
            process_alive: true,
            best_pid: Some(100),
            seen_pid: Some(100),
            supported: true,
            move_to: None,
            elsewhere: Elsewhere::default(),
        }
    }

    fn unattached(best_pid: Option<u32>, seen_pid: Option<u32>, supported: bool) -> SlotView {
        SlotView {
            attached: false,
            pump_alive: false,
            process_alive: false,
            best_pid,
            seen_pid,
            supported,
            ..attached()
        }
    }

    #[test]
    fn session_churn_does_not_touch_a_healthy_capture() {
        let mut seen_pid = Some(100);
        for best_pid in [Some(100), Some(7), None, Some(300), Some(100), None] {
            for supported in [true, false] {
                let v = SlotView { best_pid, seen_pid, supported, ..attached() };
                assert_eq!(decide_slot(v).0, SlotAction::Keep, "{best_pid:?}");
            }
            seen_pid = best_pid;
        }
    }

    #[test]
    fn a_dead_capture_is_rebuilt_or_left_silent() {
        let dead_pump = SlotView { pump_alive: false, ..attached() };
        assert_eq!(decide_slot(dead_pump).0, SlotAction::Attach(100));
        let exited = SlotView { process_alive: false, best_pid: Some(200), ..attached() };
        assert_eq!(decide_slot(exited).0, SlotAction::Attach(200));
        let closed = SlotView { process_alive: false, best_pid: None, ..attached() };
        assert_eq!(decide_slot(closed).0, SlotAction::Silence);
        // Once silent, there is nothing more to do until a session appears.
        assert_eq!(decide_slot(unattached(None, None, true)).0, SlotAction::Keep);
        assert_eq!(decide_slot(unattached(Some(300), None, true)).0, SlotAction::Attach(300));
    }

    #[test]
    fn a_failed_activation_is_retried_once_per_transition() {
        // The session is still the one that failed.
        for _ in 0..5 {
            assert_eq!(decide_slot(unattached(Some(100), Some(100), false)).0, SlotAction::Keep);
        }
        // It went away, came back, and then stayed.
        assert_eq!(decide_slot(unattached(None, Some(100), false)).0, SlotAction::Keep);
        assert_eq!(decide_slot(unattached(Some(100), None, false)).0, SlotAction::Attach(100));
        assert_eq!(decide_slot(unattached(Some(100), Some(100), false)).0, SlotAction::Keep);
    }

    #[test]
    fn one_stale_slot_leaves_its_siblings_alone() {
        let slots = [attached(), SlotView { pump_alive: false, ..attached() }, attached()];
        let actions: Vec<_> = slots.iter().map(|v| decide_slot(*v).0).collect();
        assert_eq!(actions, [SlotAction::Keep, SlotAction::Attach(100), SlotAction::Keep]);
    }

    #[test]
    fn a_capture_moves_only_after_the_same_answer_several_times() {
        /// Feeds one `should_move` answer per tick; returns what was decided.
        fn run(answers: &[Option<u32>]) -> Vec<SlotAction> {
            let mut elsewhere = Elsewhere::default();
            let mut out = Vec::new();
            for move_to in answers {
                let (action, next) =
                    decide_slot(SlotView { move_to: *move_to, elsewhere, ..attached() });
                elsewhere = next;
                out.push(action);
            }
            out
        }
        use SlotAction::{Attach, Keep};
        assert_eq!(MOVE_TICKS, 3);
        assert_eq!(run(&[Some(200); 3]), [Keep, Keep, Attach(200)]);
        // A pause in between, or another process, starts the count again.
        assert_eq!(run(&[Some(200), Some(200), None, Some(200), Some(200)]), [Keep; 5]);
        assert_eq!(
            run(&[Some(200), Some(200), Some(300), Some(300), Some(300)]),
            [Keep, Keep, Keep, Keep, Attach(300)]
        );
    }

    /// Runs the guard for `ticks` ticks of `tick_ms`, a packet landing every
    /// `packet_ms` until `stops_at_ms`. Returns silence frames added before and
    /// after the stop.
    fn run_stall(tick_ms: u64, packet_ms: u64, stops_at_ms: u64, ticks: u64) -> (usize, usize) {
        use std::time::{Duration, Instant};
        let start = Instant::now();
        let mut guard = super::StallGuard::new(start);
        let (mut before, mut after) = (0, 0);
        for i in 1..=ticks {
            let t = i * tick_ms;
            let packets = t.min(stops_at_ms) / packet_ms;
            let due = guard.frames_due(packets, start + Duration::from_millis(t), 48_000.0);
            if t <= stops_at_ms { before += due } else { after += due }
        }
        (before, after)
    }

    #[test]
    fn a_flowing_capture_never_gets_silence_injected() {
        // Usual packets at a high emit rate, usual packets at the lowest emit
        // rate, and the largest Core Audio buffer.
        assert_eq!(run_stall(8, 10, 5_000, 600).0, 0);
        assert_eq!(run_stall(200, 10, 5_000, 25).0, 0);
        assert_eq!(run_stall(16, 93, 5_000, 300).0, 0);
    }

    #[test]
    fn a_stalled_capture_drains_one_window_and_then_stops() {
        for tick in [8, 16, 33, 200] {
            let (_, after) = run_stall(tick, 10, 1_000, 2_000);
            let window = crate::audio_spectrum::frames_needed(48_000.0);
            assert!(after >= window, "tick {tick}: window still holds old audio");
            assert!(after < window + 9_600 + 1, "tick {tick}: {after} frames, must stop");
        }
    }

    // -- mix_rings: the per-hop sample-wise sum of the per-app captures ----
    // Values are chosen to be exact in binary floating point (quarters and
    // halves) so equality assertions are legitimate.

    #[test]
    fn mix_sums_two_runs_sample_wise() {
        assert_eq!(mix_rings(&[vec![0.25, 0.5], vec![0.25, -0.25]]), vec![0.5, 0.25]);
    }

    #[test]
    fn mix_pads_shorter_runs_with_silence() {
        // The app that produced less audio this hop contributes silence for
        // the remainder — never stretched, never resampled.
        assert_eq!(mix_rings(&[vec![0.5, 0.5, 0.5], vec![0.5]]), vec![1.0, 0.5, 0.5]);
    }

    #[test]
    fn mix_clamps_to_unit_range() {
        assert_eq!(mix_rings(&[vec![0.75], vec![0.75]]), vec![1.0]);
        assert_eq!(mix_rings(&[vec![-0.75], vec![-0.75]]), vec![-1.0]);
    }

    #[test]
    fn mix_of_single_run_passes_through() {
        assert_eq!(mix_rings(&[vec![0.25, -0.5]]), vec![0.25, -0.5]);
    }

    #[test]
    fn mix_of_nothing_is_nothing() {
        assert_eq!(mix_rings(&[]), Vec::<f32>::new());
        assert_eq!(mix_rings(&[vec![], vec![]]), Vec::<f32>::new());
    }

    // -- interleaved stereo through the apps-mode hop (0.9.3) --------------
    // The per-app rings carry interleaved L/R now, so the index-wise sum in
    // mix_rings IS a channel-wise sum: L samples sit at even indices in every
    // ring, R at odd, and front-aligned zero padding cannot shift that.

    #[test]
    fn mix_rings_sums_interleaved_stereo_channel_wise() {
        assert_eq!(
            mix_rings(&[vec![0.25, -0.25, 0.5, -0.5], vec![0.25, 0.25, 0.0, 0.25]]),
            vec![0.5, 0.0, 0.5, -0.25],
        );
    }

    #[test]
    fn mix_rings_zero_padding_keeps_channels_aligned() {
        // The shorter ring is a whole number of frames (pushes are always
        // frame-atomic), so padding starts at an even index and L stays L.
        assert_eq!(
            mix_rings(&[vec![0.5, -0.5, 0.5, -0.5], vec![0.25, 0.25]]),
            vec![0.75, -0.25, 0.5, -0.5],
        );
    }

    #[test]
    fn append_hop_preserves_a_distinct_left_and_right() {
        // The 0.9.3 bug in one line: this used to duplicate a mono mix into
        // both channels, so a stereo per-app source could never reach the
        // vectorscope as stereo.
        let mut buf = AudioRing::new();
        super::append_hop(&mut buf, &[0.5, -0.5, 0.25, -0.25], 4);
        assert_eq!(buf, vec![0.5, -0.5, 0.25, -0.25]);
    }

    #[test]
    fn append_hop_synthesizes_stereo_silence_for_an_empty_hop() {
        let mut buf = AudioRing::new();
        super::append_hop(&mut buf, &[], 3);
        assert_eq!(buf, vec![0.0; 6]);
    }

    #[test]
    fn append_hop_drops_a_torn_odd_tail() {
        let mut buf = AudioRing::new();
        super::append_hop(&mut buf, &[0.1, 0.2, 0.9], 4);
        assert_eq!(buf, vec![0.1, 0.2]);
    }

    #[test]
    fn frame_lr_picks_channels() {
        // Mono duplicates: a mono source must read as perfectly correlated,
        // which is the honest vectorscope display for it.
        assert_eq!(super::frame_lr(&[0.5]), (0.5, 0.5));
        assert_eq!(super::frame_lr(&[0.25, -0.75]), (0.25, -0.75));
        // 5.1 and friends: the first two are FL/FR by interleave convention.
        assert_eq!(super::frame_lr(&[1.0, 2.0, 3.0, 4.0, 5.0, 6.0]), (1.0, 2.0));
        // Degenerate input must not panic.
        assert_eq!(super::frame_lr(&[]), (0.0, 0.0));
    }

    #[test]
    fn pairs_to_mono_averages_and_ignores_a_torn_frame() {
        let mut out = Vec::new();
        super::pairs_to_mono(&[1.0, -1.0, 0.5, 0.5, 2.0, 0.0], &mut out);
        assert_eq!(out, vec![0.0, 0.5, 1.0]);

        // An odd trailing sample is a frame torn at a buffer edge — drop it
        // rather than pairing it with whatever arrives next, which would swap
        // L and R for the rest of the stream.
        let mut odd = Vec::new();
        super::pairs_to_mono(&[1.0, 1.0, 9.0], &mut odd);
        assert_eq!(odd, vec![1.0]);

        let mut empty = Vec::new();
        super::pairs_to_mono(&[], &mut empty);
        assert!(empty.is_empty());
    }

    #[test]
    fn mono_source_round_trips_unchanged_through_the_stereo_ring() {
        // Regression guard for the whole point of the change: making the ring
        // stereo must not alter what the FFT sees for a mono source.
        let mono_in = [0.3f32, -0.2, 0.9, -0.9];
        let mut ring = Vec::new();
        for s in mono_in {
            let (l, r) = super::frame_lr(&[s]);
            ring.push(l);
            ring.push(r);
        }
        let mut back = Vec::new();
        super::pairs_to_mono(&ring, &mut back);
        assert_eq!(back, mono_in.to_vec());
    }

    #[test]
    fn normalize_db_anchors() {
        // Full scale saturates, the floor is exactly zero, halfway is halfway.
        assert_eq!(super::normalize_db(0.0), 1.0);
        assert_eq!(super::normalize_db(super::SPECTRUM_FLOOR_DB), 0.0);
        assert!((super::normalize_db(-40.0) - 0.5).abs() < 1e-6);
        // Below the floor still clamps rather than going negative.
        assert_eq!(super::normalize_db(-200.0), 0.0);
        assert_eq!(super::normalize_db(12.0), 1.0);
    }

    #[test]
    fn quiet_content_survives_for_sensitivity_to_amplify() {
        // The 0.8.3 bug: the floor is applied BEFORE the frontend's
        // sensitivity multiplier, so anything clamped to 0 here is gone for
        // good - `0.0 * 3.0` is still 0.0. A source at roughly half volume
        // (perceptual sliders are ~cubic, so about -18 dB) pushes ordinary
        // band levels into the -60s and -70s, which the old -60 dB floor
        // discarded outright and no amount of sensitivity could bring back.
        for db in [-62.0f32, -70.0, -78.0] {
            let n = super::normalize_db(db);
            assert!(n > 0.0, "{db} dB must survive the floor, got {n}");
            assert!(n * 3.0 > 0.05, "{db} dB at 3x sensitivity must be visible");
        }
    }
}
