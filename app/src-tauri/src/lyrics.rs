//! Time-synced lyrics via LRCLIB (free, no auth, no API key).
//!
//! Driven by track-change signals from `nowplaying.rs` over a `mpsc::channel`.
//! Every step of a lookup is emitted as `lyrics:update` with the track it is
//! for and a status, so the UI can tell "still looking", "there are none" and
//! "the service didn't answer" apart. `lyrics:clear` means nothing is playing.
//! A small LRU cache makes seek-back instant.

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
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

#[derive(Debug, Clone)]
pub struct TrackInfo {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration_secs: f64,
}

#[derive(Deserialize, Debug, Clone, Default)]
struct LrcResp {
    #[serde(rename = "syncedLyrics")] synced_lyrics: Option<String>,
    #[serde(rename = "plainLyrics")]  plain_lyrics: Option<String>,
    #[serde(default)] instrumental: bool,
    #[serde(default)] duration: Option<f64>,
}

enum Msg {
    Track(TrackInfo),
    Retry,
}

/// Channel into the worker. Set once at boot.
static SENDER: Mutex<Option<Sender<Msg>>> = Mutex::new(None);
/// What was last emitted. Events have no replay, and a webview that attached
/// late would otherwise wait forever for a lookup that already finished.
static CURRENT: Mutex<Option<LyricsPayload>> = Mutex::new(None);

/// The playing track changed. An empty title means nothing is playing.
pub fn track_changed(track: TrackInfo) {
    if let Some(tx) = SENDER.lock().as_ref() {
        let _ = tx.send(Msg::Track(track));
    }
}

#[tauri::command]
pub fn lyrics_current() -> Option<LyricsPayload> {
    CURRENT.lock().clone()
}

/// Retry button: look again now if the last lookup got no answer.
#[tauri::command]
pub fn lyrics_retry() {
    if let Some(tx) = SENDER.lock().as_ref() {
        let _ = tx.send(Msg::Retry);
    }
}

pub fn spawn<R: Runtime>(app: AppHandle<R>) {
    let (tx, rx) = channel::<Msg>();
    *SENDER.lock() = Some(tx);
    std::thread::spawn(move || worker(app, rx));
}

fn track_key(t: &TrackInfo) -> String {
    format!("{}|{}|{}", t.artist.trim(), t.title.trim(), t.album.trim())
}

fn publish<R: Runtime>(app: &AppHandle<R>, payload: Option<LyricsPayload>) {
    // Store first: a webview that asks between the two gets the newer one.
    *CURRENT.lock() = payload.clone();
    let _ = match &payload {
        Some(p) => app.emit("lyrics:update", p),
        None => app.emit("lyrics:clear", ()),
    };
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
    // Only the latest track matters: fast skipping shouldn't waste fetches.
    while let Ok(next) = rx.try_recv() {
        if matches!(next, Msg::Track(_)) {
            msg = next;
        }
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
            Msg::Track(track) if track.title.is_empty() => {
                playing = None;
                publish(&app, None);
                continue;
            }
            Msg::Track(track) => {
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
                        if !recheck || p.rechecked || p.retry_at.is_some() {
                            continue;
                        }
                        p.rechecked = true;
                        cache.retain(|c| c.track_key != key);
                    }
                    None => {
                        playing = Some(Playing { track, key, failures: 0, retry_at: None, rechecked: false });
                    }
                }
            }
            Msg::Retry => {
                if !playing.as_ref().is_some_and(|p| p.retry_at.is_some()) {
                    continue; // nothing failed
                }
            }
        }
        let Some(p) = playing.as_mut() else { continue };

        if let Some(hit) = cache.iter().find(|c| c.track_key == p.key) {
            publish(&app, Some(hit.clone()));
            continue;
        }
        // While rechecking, what is on screen stays until there is an answer.
        let keep_shown = CURRENT.lock().as_ref().is_some_and(|c| c.holds_lyrics_for(&p.key));
        if !keep_shown {
            publish(&app, Some(LyricsPayload::empty(&p.key, LyricsStatus::Loading)));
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
                publish(&app, Some(payload));
            }
            Err(e) => {
                // Not cached: this says nothing about the song.
                eprintln!("lyrics: fetch failed: {e}");
                p.retry_at = Some(Instant::now() + retry_delay(p.failures));
                p.failures += 1;
                if !keep_shown {
                    publish(&app, Some(LyricsPayload::empty(&p.key, LyricsStatus::Unavailable)));
                }
            }
        }
    }
}

/// `Ok(None)` is "LRCLIB has nothing"; `Err` is "couldn't ask". The first error
/// ends the lookup: with the service down each further strategy would only wait
/// out another timeout.
fn fetch(t: &TrackInfo) -> Result<Option<LrcResp>, String> {
    eprintln!("lyrics: fetching '{}' / '{}' (album '{}', dur {:.0}s)",
        t.title, t.artist, t.album, t.duration_secs);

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
        let track = |title: &str| TrackInfo {
            title: title.into(), artist: String::new(), album: String::new(), duration_secs: 0.0,
        };
        tx.send(Msg::Track(track("a"))).unwrap();
        tx.send(Msg::Track(track("b"))).unwrap();
        tx.send(Msg::Retry).unwrap();
        assert!(matches!(next_msg(&rx, None), Some(Msg::Track(t)) if t.title == "b"));
        assert!(matches!(next_msg(&rx, Some(Instant::now())), Some(Msg::Retry)));
    }

    #[test]
    fn retries_come_at_30_60_then_every_120_seconds() {
        let secs: Vec<u64> = (0..5).map(|n| retry_delay(n).as_secs()).collect();
        assert_eq!(secs, [30, 60, 120, 120, 120]);
    }
}
