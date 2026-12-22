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
//! show, with the reason when it is one the user can change. A small LRU cache
//! makes seek-back, and re-opening the lyrics view, instant.

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Runtime};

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

#[derive(Deserialize, Debug, Clone, Default)]
struct LrcResp {
    #[serde(rename = "syncedLyrics")] synced_lyrics: Option<String>,
    #[serde(rename = "plainLyrics")]  plain_lyrics: Option<String>,
    #[serde(default)] instrumental: bool,
    #[serde(default)] duration: Option<f64>,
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
    std::thread::spawn(move || worker(app, rx));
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

fn worker<R: Runtime>(app: AppHandle<R>, rx: Receiver<Msg>) {
    let mut cache: VecDeque<LyricsPayload> = VecDeque::with_capacity(CACHE_CAP);
    let mut playing: Option<Playing> = None;

    while let Some(msg) = next_msg(&rx, playing.as_ref().and_then(|p| p.retry_at)) {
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
        match fetch(&p.track) {
            Ok(found) => {
                let payload = match found {
                    Some(r) => LyricsPayload {
                        track_key: p.key.clone(),
                        status: LyricsStatus::Found,
                        synced_lrc: r.synced_lyrics,
                        plain_lyrics: r.plain_lyrics,
                        instrumental: r.instrumental,
                        version_secs: r.duration,
                    },
                    None => LyricsPayload::empty(&p.key, LyricsStatus::None),
                };
                p.failures = 0;
                p.retry_at = None;
                if cache.len() >= CACHE_CAP { cache.pop_front(); }
                cache.push_back(payload.clone());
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

/// `Ok(None)` is "LRCLIB has nothing"; `Err` is "couldn't ask". The first error
/// ends the lookup: with the service down each further strategy would only wait
/// out another timeout.
fn fetch(t: &TrackInfo) -> Result<Option<LrcResp>, String> {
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
            if let Some(hit) = get_json::<LrcResp>(&get_url(t, with_album))?.and_then(usable) {
                eprintln!("lyrics:   ✓ /api/get hit (album {with_album}, synced={})", hit.synced_lyrics.is_some());
                return Ok(Some(hit));
            }
        }
    }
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
