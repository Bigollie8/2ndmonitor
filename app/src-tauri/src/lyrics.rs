//! Time-synced lyrics via LRCLIB (free, no auth, no API key).
//!
//! `nowplaying.rs` reports the current track over a channel, but a title only
//! leaves this PC when all of these hold (see `decide`):
//!   - something that shows lyrics is on screen, here or on a paired phone
//!   - "Look up lyrics online" is on
//!   - the title comes from a music app, or the user opted in to other sources
//!   - that app has been seen playing since launch
//! The media session covers every app, so without these a private video's title
//! would be sent to a third party.
//!
//! Every step of a lookup is emitted as `lyrics:update` with the track it is
//! for and a status, so the UI can tell "still looking", "there are none" and
//! "the service didn't answer" apart. `lyrics:clear` means there is nothing to
//! show, with the reason when it is one the user can change. Answers are kept
//! in memory and on disk (lyrics_store.rs), and with Spotify connected the next
//! song in the queue is looked up ahead of time (`prefetch`).

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::time::{Duration, Instant};
use crate::lyrics_store as store;
use tauri::{AppHandle, Emitter, Manager, Runtime};

const CACHE_CAP: usize = 50;
const HTTP_TIMEOUT_SECS: u64 = 8;
const USER_AGENT: &str = concat!("SecondMonitorHub/", env!("CARGO_PKG_VERSION"), " (lyrics tile)");
/// Timed lyrics written for a version of the song this far off drift visibly.
const DURATION_TOLERANCE_SECS: f64 = 3.0;

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum LyricsStatus {
    Loading,
    Found,
    /// The service answered: it has nothing for this track.
    None,
    /// The service didn't answer. Being retried.
    Unavailable,
}

#[derive(Debug, Clone, Serialize)]
pub struct LyricsPayload {
    pub track_key: String,
    pub status: LyricsStatus,
    pub synced_lrc: Option<String>,
    pub plain_lyrics: Option<String>,
    pub instrumental: bool,
    /// Length of the version these were written for, when LRCLIB says.
    #[serde(skip)]
    version_secs: Option<f64>,
}

impl LyricsPayload {
    fn empty(track_key: &str, status: LyricsStatus) -> Self {
        Self {
            track_key: track_key.to_string(),
            status,
            synced_lrc: None,
            plain_lyrics: None,
            instrumental: false,
            version_secs: None,
        }
    }

    /// The outcome of a lookup that got an answer.
    fn answer(track_key: &str, found: Option<LrcResp>) -> Self {
        match found {
            Some(r) => Self {
                track_key: track_key.to_string(),
                status: LyricsStatus::Found,
                synced_lrc: r.synced_lyrics,
                plain_lyrics: r.plain_lyrics,
                instrumental: r.instrumental,
                version_secs: r.duration,
            },
            None => Self::empty(track_key, LyricsStatus::None),
        }
    }

    fn holds_lyrics_for(&self, track_key: &str) -> bool {
        self.status == LyricsStatus::Found && self.track_key == track_key
    }
}

#[derive(Debug, Clone, Default)]
pub struct TrackInfo {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration_secs: f64,
    pub source_app_id: String,
}

#[derive(Serialize, Deserialize, Debug, Clone, Default)]
pub(crate) struct LrcResp {
    #[serde(rename = "syncedLyrics")] pub(crate) synced_lyrics: Option<String>,
    #[serde(rename = "plainLyrics")]  pub(crate) plain_lyrics: Option<String>,
    #[serde(default)] pub(crate) instrumental: bool,
    #[serde(default)] pub(crate) duration: Option<f64>,
}

/// "Keep looking lyrics up", from the desktop webview.
static ACTIVE: AtomicBool = AtomicBool::new(false);
/// Any connected phone showing lyrics (phone/demand.rs).
static PHONE_ACTIVE: AtomicBool = AtomicBool::new(false);
/// The two switches in Settings → Privacy. Off until the webview has loaded
/// the user's settings, so nothing is sent before we know them.
static ONLINE: AtomicBool = AtomicBool::new(false);
static ALL_SOURCES: AtomicBool = AtomicBool::new(false);

enum Msg {
    /// What is playing now; `None` when nothing is, or nothing we may name.
    Track(Option<TrackInfo>),
    /// Demand or a switch changed: decide again and tell the listeners.
    Recheck,
    /// Look again now if the last lookup got no answer.
    Retry,
}

/// Set once at boot.
static SENDER: Mutex<Option<Sender<Msg>>> = Mutex::new(None);
/// What was last emitted. Events have no replay, and a webview that attached
/// late would otherwise wait forever for a lookup that already finished.
static CURRENT: Mutex<Option<LyricsPayload>> = Mutex::new(None);

fn send(msg: Msg) {
    if let Some(tx) = SENDER.lock().as_ref() {
        let _ = tx.send(msg);
    }
}

/// Called by nowplaying.rs when the current track changes.
pub fn set_track(track: Option<TrackInfo>) {
    let spotify = track.as_ref().is_some_and(|t| t.source_app_id.to_ascii_lowercase().contains("spotify"));
    SPOTIFY_NOW.store(spotify, Ordering::Relaxed);
    send(Msg::Track(track));
}

#[tauri::command]
pub fn lyrics_current() -> Option<LyricsPayload> {
    CURRENT.lock().clone()
}

/// The Retry button.
#[tauri::command]
pub fn lyrics_retry() {
    send(Msg::Retry);
}

/// Something that shows lyrics appeared or disappeared in the desktop window.
#[tauri::command]
pub fn set_lyrics_active(active: bool) {
    ACTIVE.store(active, Ordering::Relaxed);
    send(Msg::Recheck);
}

#[tauri::command]
pub fn set_lyrics_policy(online: bool, all_sources: bool) {
    ONLINE.store(online, Ordering::Relaxed);
    ALL_SOURCES.store(all_sources, Ordering::Relaxed);
    send(Msg::Recheck);
}

/// Runs for every phone demand change, so only a real change rechecks.
pub fn set_phone_active(active: bool) {
    if PHONE_ACTIVE.swap(active, Ordering::Relaxed) != active {
        send(Msg::Recheck);
    }
}

/// Whether knowing the next song would let its lyrics be fetched ahead.
pub fn wants_next() -> bool {
    ONLINE.load(Ordering::Relaxed)
        && (ACTIVE.load(Ordering::Relaxed) || PHONE_ACTIVE.load(Ordering::Relaxed))
}

// ── The next song ────────────────────────────────────────────────────────────

/// Spotify is what plays on this PC, so its queue says what plays next. It also
/// describes playback on other devices, which is none of the lyrics view's business.
static SPOTIFY_NOW: AtomicBool = AtomicBool::new(false);
/// Long enough for the current song's own lookup to go first.
const PREFETCH_DELAY: Duration = Duration::from_secs(3);

/// The song being looked up ahead, or its answer.
#[derive(Default)]
struct Ahead {
    name: String,
    duration_secs: f64,
    /// Outer None: still looking.
    found: Option<Option<LrcResp>>,
}

static AHEAD: Mutex<Ahead> = Mutex::new(Ahead { name: String::new(), duration_secs: 0.0, found: None });

/// The queue and the media session may name different albums for one song, and
/// may list its artists differently, so only the first artist counts. Where a
/// comma is part of a name, both are cut at the same place.
pub(crate) fn song_name(t: &TrackInfo) -> String {
    let artist = t.artist.split([',', ';']).next().unwrap_or_default();
    format!("{}|{}", artist.trim().to_lowercase(), t.title.trim().to_lowercase())
}

/// Look `next` up so its lyrics are there when it starts. Given another song,
/// it drops the one it was working on. A failure is forgotten: the song's own
/// lookup reports it.
pub fn prefetch<R: Runtime>(app: &AppHandle<R>, next: TrackInfo) {
    if !wants_next() || !SPOTIFY_NOW.load(Ordering::Relaxed) || next.title.is_empty() {
        return;
    }
    let name = song_name(&next);
    {
        let mut ahead = AHEAD.lock();
        if ahead.name == name {
            return;
        }
        *ahead = Ahead { name: name.clone(), duration_secs: next.duration_secs, found: None };
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(PREFETCH_DELAY);
        let wanted = || wants_next() && AHEAD.lock().name == name;
        let found = if wanted() { look_up(saved_dir(&app).as_deref(), &next, &wanted) } else { Err("dropped".into()) };
        let mut ahead = AHEAD.lock();
        if ahead.name == name {
            match found {
                Ok(found) => ahead.found = Some(found),
                Err(_) => *ahead = Ahead::default(),
            }
        }
    });
}

/// The answer fetched ahead for `t`. The media session can report the previous
/// song's length at first, so the name decides, until the length has `settled`.
fn ready_ahead(ahead: &Ahead, t: &TrackInfo, settled: bool) -> Option<Option<LrcResp>> {
    if ahead.name != song_name(t) || (settled && (ahead.duration_secs - t.duration_secs).abs() > DURATION_TOLERANCE_SECS) {
        return None;
    }
    ahead.found.clone()
}

// ── Kept answers ─────────────────────────────────────────────────────────────

fn saved_dir<R: Runtime>(app: &AppHandle<R>) -> Option<std::path::PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("lyrics"))
}

fn now_secs() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// From disk, or else from the service, and then kept.
fn look_up(dir: Option<&std::path::Path>, t: &TrackInfo, wanted: &dyn Fn() -> bool) -> Result<Option<LrcResp>, String> {
    if let Some(found) = dir.and_then(|d| store::load(d, t, now_secs())) {
        return Ok(found);
    }
    let found = fetch(t, wanted)?;
    if let Some(d) = dir {
        store::save(d, t, &found, now_secs());
    }
    Ok(found)
}

/// Set by `lyrics_clear_saved` for the worker to drop its own copies.
static FORGET: AtomicBool = AtomicBool::new(false);

/// Settings → Privacy: delete the saved lyrics.
#[tauri::command]
pub async fn lyrics_clear_saved<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    FORGET.store(true, Ordering::Relaxed);
    *AHEAD.lock() = Ahead::default();
    let dir = saved_dir(&app).ok_or("No app data folder")?;
    tauri::async_runtime::spawn_blocking(move || store::clear(&dir))
        .await
        .map_err(|e| e.to_string())?
}

/// A phone that has just opened its lyrics view missed the last event.
pub fn resend() {
    send(Msg::Recheck);
}

/// Apps that only play music, matched like mediaSource.ts does. Keep in step
/// with MUSIC_KINDS there.
const MUSIC_APPS: &[&str] = &[
    "spotify", "applemusic", "apple music", "apple.music", "youtubemusic",
    "youtube-music", "tidal", "amazonmusic", "amazon music", "foobar",
];

fn is_music_source(source_app_id: &str) -> bool {
    let id = source_app_id.to_ascii_lowercase();
    MUSIC_APPS.iter().any(|m| id.contains(m))
}

/// Windows reports a session left paused since yesterday as the current one.
/// The UI hides those; this keeps their titles from being sent as well. Asked
/// once per poll; true once `source` has been seen playing.
#[derive(Default)]
pub struct PlayedGate {
    source: String,
    played: bool,
}

impl PlayedGate {
    pub fn observe(&mut self, source: &str, playing: bool) -> bool {
        if self.source != source {
            self.source = source.to_string();
            self.played = false;
        }
        self.played |= playing;
        self.played
    }
}

#[derive(Debug, PartialEq)]
enum Decision {
    LookUp,
    /// Show nothing. The reason, if any, is for the lyrics view to explain.
    Clear(Option<&'static str>),
}

fn decide(track: Option<&TrackInfo>, active: bool, online: bool, all_sources: bool) -> Decision {
    let Some(t) = track.filter(|t| !t.title.is_empty()) else { return Decision::Clear(None) };
    if !online {
        return Decision::Clear(Some("off"));
    }
    if !all_sources && !is_music_source(&t.source_app_id) {
        return Decision::Clear(Some("source"));
    }
    if !active {
        return Decision::Clear(None);
    }
    Decision::LookUp
}

pub fn spawn<R: Runtime>(app: AppHandle<R>) {
    let (tx, rx) = channel::<Msg>();
    *SENDER.lock() = Some(tx);
    let handle = app.clone();
    crate::supervise::supervise(&handle, "lyrics", move || worker(app.clone(), &rx));
}

fn track_key(t: &TrackInfo) -> String {
    format!("{}|{}|{}", t.artist.trim(), t.title.trim(), t.album.trim())
}

fn publish<R: Runtime>(app: &AppHandle<R>, payload: LyricsPayload) {
    // Store first: a webview that asks between the two gets the newer one.
    *CURRENT.lock() = Some(payload.clone());
    let _ = app.emit("lyrics:update", payload);
}

fn publish_clear<R: Runtime>(app: &AppHandle<R>, reason: Option<&'static str>) {
    *CURRENT.lock() = None;
    let _ = app.emit("lyrics:clear", reason);
}

fn retry_delay(failures: u32) -> Duration {
    Duration::from_secs(30u64 << failures.min(2))
}

/// Wait for the next thing to do: a new track, a pressed Retry, or the retry
/// time. None when the app is shutting down.
fn next_msg(rx: &Receiver<Msg>, retry_at: Option<Instant>) -> Option<Msg> {
    let mut msg = match retry_at {
        None => rx.recv().ok()?,
        Some(at) => match rx.recv_timeout(at.saturating_duration_since(Instant::now())) {
            Ok(m) => m,
            Err(RecvTimeoutError::Timeout) => Msg::Retry,
            Err(RecvTimeoutError::Disconnected) => return None,
        },
    };
    // Only the latest track matters: fast skipping shouldn't waste fetches. A
    // new track decides afresh anyway, so it stands in for a Recheck too.
    while let Ok(next) = rx.try_recv() {
        msg = match (msg, next) {
            (_, Msg::Track(t)) | (Msg::Track(t), _) => Msg::Track(t),
            (Msg::Recheck, _) | (_, Msg::Recheck) => Msg::Recheck,
            (Msg::Retry, Msg::Retry) => Msg::Retry,
        };
    }
    Some(msg)
}

/// Is another lookup worth it now that the same track reports `now_secs` instead
/// of `before_secs`? The media session often gives the new title with the old or
/// a zero duration for a moment, so the first lookup may have found nothing
/// timed, or have taken the timings of another version.
fn duration_calls_for_recheck(before_secs: f64, now_secs: f64, shown: Option<&LyricsPayload>) -> bool {
    let differs = |a: f64| (a - now_secs).abs() > DURATION_TOLERANCE_SECS;
    if now_secs <= 0.0 || !differs(before_secs) {
        return false;
    }
    match shown {
        Some(p) if p.synced_lrc.is_some() => p.version_secs.map_or(true, differs),
        _ => true,
    }
}

struct Playing {
    track: TrackInfo,
    key: String,
    /// Failed lookups in a row.
    failures: u32,
    retry_at: Option<Instant>,
    /// Already looked up again because the duration settled.
    rechecked: bool,
}

fn worker<R: Runtime>(app: AppHandle<R>, rx: &Receiver<Msg>) {
    let mut cache: VecDeque<LyricsPayload> = VecDeque::with_capacity(CACHE_CAP);
    let mut playing: Option<Playing> = None;
    let dir = saved_dir(&app);

    while let Some(msg) = next_msg(rx, playing.as_ref().and_then(|p| p.retry_at)) {
        if FORGET.swap(false, Ordering::Relaxed) {
            cache.clear();
        }
        match msg {
            Msg::Track(track) => match track.filter(|t| !t.title.is_empty()) {
                None => playing = None,
                Some(track) => {
                    let key = track_key(&track);
                    match playing.as_mut().filter(|p| p.key == key) {
                        Some(p) => {
                            let recheck = duration_calls_for_recheck(
                                p.track.duration_secs,
                                track.duration_secs,
                                CURRENT.lock().as_ref(),
                            );
                            p.track = track;
                            // A pending retry will use the new duration anyway.
                            if recheck && !p.rechecked && p.retry_at.is_none() {
                                p.rechecked = true;
                                cache.retain(|c| c.track_key != key);
                            }
                        }
                        None => {
                            playing = Some(Playing { track, key, failures: 0, retry_at: None, rechecked: false });
                        }
                    }
                }
            },
            Msg::Recheck => {}
            Msg::Retry => match playing.as_mut().filter(|p| p.retry_at.is_some()) {
                Some(p) => p.retry_at = None, // due now
                None => continue,             // nothing failed
            },
        }

        // Checked before anything that could name the track to LRCLIB.
        let active = ACTIVE.load(Ordering::Relaxed) || PHONE_ACTIVE.load(Ordering::Relaxed);
        let decision = decide(
            playing.as_ref().map(|p| &p.track),
            active,
            ONLINE.load(Ordering::Relaxed),
            ALL_SOURCES.load(Ordering::Relaxed),
        );
        let p = match (decision, playing.as_mut()) {
            (Decision::LookUp, Some(p)) => p,
            (Decision::LookUp, None) => continue,
            (Decision::Clear(reason), _) => {
                publish_clear(&app, reason);
                continue;
            }
        };

        if let Some(hit) = cache.iter().find(|c| c.track_key == p.key) {
            publish(&app, hit.clone());
            continue;
        }
        let ready = ready_ahead(&AHEAD.lock(), &p.track, p.rechecked);
        if let Some(found) = ready {
            let payload = LyricsPayload::answer(&p.key, found);
            p.failures = 0;
            p.retry_at = None;
            remember(&mut cache, &payload);
            publish(&app, payload);
            continue;
        }
        // While rechecking, what is on screen stays until there is an answer.
        let shown = CURRENT.lock().clone().filter(|c| c.holds_lyrics_for(&p.key));
        let keep_shown = shown.is_some();
        if p.retry_at.is_some() {
            // The last lookup got no answer and the next is not due: only
            // repeat what is known, for a listener that has just appeared.
            publish(&app, shown.unwrap_or_else(|| LyricsPayload::empty(&p.key, LyricsStatus::Unavailable)));
            continue;
        }
        if !keep_shown {
            publish(&app, LyricsPayload::empty(&p.key, LyricsStatus::Loading));
        }
        match look_up(dir.as_deref(), &p.track, &|| true) {
            Ok(found) => {
                let payload = LyricsPayload::answer(&p.key, found);
                p.failures = 0;
                p.retry_at = None;
                remember(&mut cache, &payload);
                publish(&app, payload);
            }
            Err(e) => {
                // Not cached: this says nothing about the song.
                eprintln!("lyrics: fetch failed: {e}");
                p.retry_at = Some(Instant::now() + retry_delay(p.failures));
                p.failures += 1;
                if !keep_shown {
                    publish(&app, LyricsPayload::empty(&p.key, LyricsStatus::Unavailable));
                }
            }
        }
    }
}

fn remember(cache: &mut VecDeque<LyricsPayload>, payload: &LyricsPayload) {
    if cache.len() >= CACHE_CAP { cache.pop_front(); }
    cache.push_back(payload.clone());
}

/// `Ok(None)` is "LRCLIB has nothing"; `Err` is "couldn't ask". The first error
/// ends the lookup: with the service down each further strategy would only wait
/// out another timeout. Once not `wanted`, no further request is made.
fn fetch(t: &TrackInfo, wanted: &dyn Fn() -> bool) -> Result<Option<LrcResp>, String> {
    if let Some(hit) = fetch_as_named(t, wanted)? {
        return Ok(Some(hit));
    }
    // Stored under the plain title, perhaps.
    match plain_title(&t.title) {
        Some(title) => fetch_as_named(&TrackInfo { title, album: String::new(), ..t.clone() }, wanted),
        None => Ok(None),
    }
}

/// "Song - 2011 Remaster" and "Song (feat. X)" without the additions that do
/// not change the words or the timing. None when there are none. Live takes,
/// remixes and radio edits are other recordings and keep their names.
fn plain_title(title: &str) -> Option<String> {
    const WORDS: &[&str] = &[
        "remaster", "remastered", "feat", "ft", "featuring", "edition", "deluxe", "mono", "stereo", "explicit",
    ];
    const PHRASES: &[&str] = &["album version", "single version", "bonus track"];
    fn is_addition(s: &str) -> bool {
        let s = s.to_lowercase();
        s.split(|c: char| !c.is_alphanumeric()).any(|w| WORDS.contains(&w)) || PHRASES.iter().any(|p| s.contains(p))
    }

    let mut out = title.to_string();
    for (open, close) in [('(', ')'), ('[', ']')] {
        let mut from = 0;
        while let Some(start) = out[from..].find(open).map(|i| i + from) {
            let Some(end) = out[start..].find(close).map(|i| i + start) else { break };
            if is_addition(&out[start + 1..end]) {
                out.replace_range(start..=end, "");
            } else {
                from = end;
            }
        }
    }
    while let Some(at) = out.rfind(" - ").filter(|&at| is_addition(&out[at..])) {
        out.truncate(at);
    }
    for tail in [" feat. ", " ft. "] {
        // ASCII needles, so lowercasing only ASCII keeps the offsets right.
        if let Some(at) = out.to_ascii_lowercase().find(tail) {
            out.truncate(at);
        }
    }
    let out = out.split_whitespace().collect::<Vec<_>>().join(" ");
    (!out.is_empty() && out != title.trim()).then_some(out)
}

fn fetch_as_named(t: &TrackInfo, wanted: &dyn Fn() -> bool) -> Result<Option<LrcResp>, String> {
    let ask = || if wanted() { Ok(()) } else { Err("no longer wanted".to_string()) };
    // Strategy 1: strict /api/get with all four fields (requires duration match
    // within ~2 seconds). When LRCLIB has the track and our metadata is clean
    // this is fastest and gives the best-quality match.
    // Strategy 2: drop album (Spotify GSMTC sometimes reports the SINGLE name
    // instead of the ALBUM name, which kills /get).
    if t.duration_secs > 0.0 {
        for with_album in [true, false] {
            if with_album && t.album.is_empty() {
                continue;
            }
            ask()?;
            if let Some(hit) = get_json::<LrcResp>(&get_url(t, with_album))?.and_then(usable) {
                eprintln!("lyrics:   ✓ /api/get hit (album {with_album}, synced={})", hit.synced_lyrics.is_some());
                return Ok(Some(hit));
            }
        }
    }
    ask()?;
    // Strategy 3: fuzzy /api/search by track + artist.
    let url = format!(
        "https://lrclib.net/api/search?track_name={}&artist_name={}",
        urlencode(&t.title), urlencode(&t.artist),
    );
    let hit = pick(get_json::<Vec<LrcResp>>(&url)?.unwrap_or_default(), t.duration_secs);
    eprintln!("lyrics:   /api/search: {}", if hit.is_some() { "✓ hit" } else { "✗ no match" });
    Ok(hit)
}

fn get_url(t: &TrackInfo, with_album: bool) -> String {
    let album = if with_album { format!("&album_name={}", urlencode(&t.album)) } else { String::new() };
    format!(
        "https://lrclib.net/api/get?track_name={}&artist_name={}{album}&duration={}",
        urlencode(&t.title), urlencode(&t.artist), t.duration_secs.round() as i64,
    )
}

/// A record can exist with no words in it; that is a miss, not lyrics.
fn usable(mut r: LrcResp) -> Option<LrcResp> {
    r.synced_lyrics = r.synced_lyrics.filter(|s| !s.trim().is_empty());
    r.plain_lyrics = r.plain_lyrics.filter(|s| !s.trim().is_empty());
    (r.synced_lyrics.is_some() || r.plain_lyrics.is_some() || r.instrumental).then_some(r)
}

/// The best search result. Timed lyrics count only when they were written for a
/// version of the same length, or a live take's timings would scroll against
/// the studio recording; its words are still fine as plain text. A duration of
/// zero means the player hasn't said yet, so nothing can be ruled out.
fn pick(results: Vec<LrcResp>, duration_secs: f64) -> Option<LrcResp> {
    let off = |r: &LrcResp| match r.duration {
        Some(d) if duration_secs > 0.0 => (d - duration_secs).abs(),
        _ => 0.0,
    };
    results
        .into_iter()
        .filter_map(|mut r| {
            let distance = off(&r);
            if distance > DURATION_TOLERANCE_SECS {
                r.synced_lyrics = None;
            }
            usable(r).map(|r| (distance, r))
        })
        .min_by(|(da, a), (db, b)| {
            (a.synced_lyrics.is_none(), *da)
                .partial_cmp(&(b.synced_lyrics.is_none(), *db))
                .unwrap_or(std::cmp::Ordering::Equal)
        })
        .map(|(_, r)| r)
}

fn get_json<T: serde::de::DeserializeOwned>(url: &str) -> Result<Option<T>, String> {
    let resp = ureq::get(url)
        .set("User-Agent", USER_AGENT)
        .timeout(Duration::from_secs(HTTP_TIMEOUT_SECS))
        .call();
    match resp {
        Ok(r) => r.into_json().map(Some).map_err(|e| format!("parse: {e}")),
        Err(ureq::Error::Status(code, _)) if is_miss(code) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

/// LRCLIB answers 404 for an unknown song and 400 for metadata it can't use
/// (an empty artist, say). Retrying changes neither.
fn is_miss(status: u16) -> bool {
    matches!(status, 400 | 404)
}

/// Minimal URL-encoder for query string values.
fn urlencode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.as_bytes() {
        let c = *b;
        let safe = (c as char).is_ascii_alphanumeric()
            || c == b'-' || c == b'_' || c == b'.' || c == b'~';
        if safe { out.push(c as char); }
        else { out.push_str(&format!("%{:02X}", c)); }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(duration: f64, synced: Option<&str>, plain: Option<&str>) -> LrcResp {
        LrcResp {
            synced_lyrics: synced.map(Into::into),
            plain_lyrics: plain.map(Into::into),
            instrumental: false,
            duration: Some(duration),
        }
    }

    #[test]
    fn only_an_answer_counts_as_no_lyrics() {
        assert!(is_miss(404));
        for status in [429, 500, 502, 503] {
            assert!(!is_miss(status), "{status} must be retried, not remembered");
        }
    }

    #[test]
    fn search_prefers_timed_lyrics_of_the_same_length() {
        let results = vec![
            entry(320.0, Some("live"), Some("live words")),
            entry(200.0, None, Some("words")),
            entry(201.0, Some("studio"), Some("words")),
        ];
        assert_eq!(pick(results, 200.0).unwrap().synced_lyrics.as_deref(), Some("studio"));
    }

    #[test]
    fn a_different_version_only_lends_its_words() {
        let hit = pick(vec![entry(320.0, Some("live"), Some("words"))], 200.0).unwrap();
        assert_eq!(hit.synced_lyrics, None);
        assert_eq!(hit.plain_lyrics.as_deref(), Some("words"));
        assert!(pick(vec![entry(320.0, Some("live"), None)], 200.0).is_none());
    }

    #[test]
    fn an_unknown_duration_rules_nothing_out() {
        assert!(pick(vec![entry(320.0, Some("any"), None)], 0.0).unwrap().synced_lyrics.is_some());
        assert!(pick(vec![], 0.0).is_none());
    }

    #[test]
    fn a_record_without_words_is_a_miss() {
        assert!(usable(entry(200.0, Some(""), Some(" \n"))).is_none());
        assert!(usable(entry(200.0, None, None)).is_none());
        assert!(usable(LrcResp { instrumental: true, ..Default::default() }).is_some());
        let hit = pick(vec![entry(200.0, Some(""), None), entry(202.0, None, Some("words"))], 200.0);
        assert_eq!(hit.unwrap().plain_lyrics.as_deref(), Some("words"));
    }

    #[test]
    fn a_settled_duration_rechecks_unless_the_timings_already_fit() {
        let timed = |version_secs| LyricsPayload {
            synced_lrc: Some("[00:01.00]a".into()),
            version_secs,
            ..LyricsPayload::empty("k", LyricsStatus::Found)
        };
        // Looked up with no duration, or the previous song's.
        for before in [0.0, 240.0] {
            assert!(duration_calls_for_recheck(before, 200.0, Some(&timed(Some(320.0)))));
            assert!(duration_calls_for_recheck(before, 200.0, Some(&timed(None))));
            assert!(!duration_calls_for_recheck(before, 200.0, Some(&timed(Some(201.0)))));
            let none = LyricsPayload::empty("k", LyricsStatus::None);
            assert!(duration_calls_for_recheck(before, 200.0, Some(&none)));
        }
        // Losing the duration, or a rounding change, says nothing new.
        assert!(!duration_calls_for_recheck(200.0, 0.0, Some(&timed(Some(320.0)))));
        assert!(!duration_calls_for_recheck(200.0, 201.0, Some(&timed(Some(320.0)))));
    }

    #[test]
    fn additions_to_a_title_are_dropped_but_other_recordings_keep_theirs() {
        for (title, plain) in [
            ("Song - 2011 Remaster", "Song"),
            ("Song - Remastered 2009", "Song"),
            ("Song (feat. X)", "Song"),
            ("Song (feat. X) - Remix", "Song - Remix"),
            ("Song [Deluxe Edition]", "Song"),
            ("Song - Live - 2011 Remaster", "Song - Live"),
            ("Été feat. X", "Été"),
            ("Song (Part 1) (Remastered)", "Song (Part 1)"),
        ] {
            assert_eq!(plain_title(title).as_deref(), Some(plain), "{title}");
        }
        for title in ["Song", "Song - Live", "Song (Acoustic)", "Left - Right", "Drift", "Remastered - Explicit (", "(Mono)"] {
            assert!(plain_title(title).map_or(true, |p| title.starts_with(&p) && !p.is_empty()), "{title}");
        }
        assert_eq!(plain_title("Drift (Live)"), None, "ft inside a word");
    }

    #[test]
    fn an_answer_fetched_ahead_survives_a_length_that_has_not_settled() {
        let found = usable(entry(200.0, Some("words"), None));
        let mut ahead = Ahead { name: "artist|song".into(), duration_secs: 200.0, found: Some(found) };
        let now = |duration_secs| TrackInfo {
            title: "Song".into(), artist: "Artist ".into(), album: "Other".into(), duration_secs, ..Default::default()
        };
        assert!(ready_ahead(&ahead, &now(312.0), false).unwrap().is_some(), "the previous song's length");
        assert!(ready_ahead(&ahead, &now(312.0), true).is_none(), "really another version");
        assert!(ready_ahead(&ahead, &now(201.0), true).is_some());
        assert!(ready_ahead(&ahead, &TrackInfo { title: "B".into(), ..now(200.0) }, false).is_none());
        let by = |artist: &str| TrackInfo { artist: artist.into(), ..now(200.0) };
        for artist in ["Artist, Guest", "Artist; Guest"] {
            assert!(ready_ahead(&ahead, &by(artist), true).is_some(), "{artist}");
        }
        assert!(ready_ahead(&ahead, &by("Guest"), true).is_none());
        ahead.found = None;
        assert!(ready_ahead(&ahead, &now(200.0), false).is_none(), "still looking");
    }

    #[test]
    fn a_newer_track_replaces_what_was_waiting() {
        let (tx, rx) = channel();
        let track = |title: &str| Some(TrackInfo { title: title.into(), ..Default::default() });
        tx.send(Msg::Track(track("a"))).unwrap();
        tx.send(Msg::Track(track("b"))).unwrap();
        tx.send(Msg::Recheck).unwrap();
        tx.send(Msg::Retry).unwrap();
        assert!(matches!(next_msg(&rx, None), Some(Msg::Track(Some(t))) if t.title == "b"));
        tx.send(Msg::Retry).unwrap();
        tx.send(Msg::Recheck).unwrap();
        assert!(matches!(next_msg(&rx, None), Some(Msg::Recheck)), "a switch must not be lost");
        assert!(matches!(next_msg(&rx, Some(Instant::now())), Some(Msg::Retry)));
    }

    #[test]
    fn retries_come_at_30_60_then_every_120_seconds() {
        let secs: Vec<u64> = (0..5).map(|n| retry_delay(n).as_secs()).collect();
        assert_eq!(secs, [30, 60, 120, 120, 120]);
    }

    fn track(source: &str) -> TrackInfo {
        TrackInfo { title: "Private video".into(), source_app_id: source.into(), ..Default::default() }
    }

    #[test]
    fn music_apps_are_looked_up_on_demand() {
        let t = track("SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify");
        assert_eq!(decide(Some(&t), true, true, false), Decision::LookUp);
        assert_eq!(decide(Some(&t), false, true, false), Decision::Clear(None), "nothing shows lyrics");
        assert_eq!(decide(Some(&t), true, false, true), Decision::Clear(Some("off")));
    }

    #[test]
    fn other_sources_need_an_opt_in() {
        for source in ["chrome.exe", "MSEdge", "com.apple.Safari", "vlc.exe", "Teams.exe", ""] {
            let t = track(source);
            assert_eq!(decide(Some(&t), true, true, false), Decision::Clear(Some("source")), "{source}");
            assert_eq!(decide(Some(&t), true, true, true), Decision::LookUp, "{source}");
        }
    }

    #[test]
    fn nothing_playing_is_nothing_to_look_up() {
        assert_eq!(decide(None, true, true, true), Decision::Clear(None));
        assert_eq!(decide(Some(&TrackInfo::default()), true, true, true), Decision::Clear(None));
    }

    #[test]
    fn a_session_left_paused_is_held_back_until_it_plays() {
        let mut g = PlayedGate::default();
        assert!(!g.observe("Spotify.exe", false));
        assert!(g.observe("Spotify.exe", true));
        assert!(g.observe("Spotify.exe", false), "pausing afterwards is fine");
        assert!(!g.observe("Tidal.exe", false), "another app starts over");
    }
}
