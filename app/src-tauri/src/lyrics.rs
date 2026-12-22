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
//! Then we hit `https://lrclib.net/api/get` and emit `lyrics:update` (or
//! `lyrics:clear` when there is nothing to show). A small LRU cache makes
//! seek-back, and re-opening the lyrics view, instant.

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Runtime};

const CACHE_CAP: usize = 50;
const HTTP_TIMEOUT_SECS: u64 = 8;

#[derive(Debug, Clone, Serialize)]
pub struct LyricsPayload {
    pub track_key: String,
    pub synced_lrc: Option<String>,
    pub plain_lyrics: Option<String>,
    pub instrumental: bool,
}

#[derive(Debug, Clone, Default)]
pub struct TrackInfo {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration_secs: f64,
    pub source_app_id: String,
}

#[derive(Deserialize)]
struct LrcResp {
    #[serde(rename = "syncedLyrics")] synced_lyrics: Option<String>,
    #[serde(rename = "plainLyrics")]  plain_lyrics: Option<String>,
    #[serde(default)] instrumental: bool,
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
}

/// Set once at boot.
static SENDER: Mutex<Option<Sender<Msg>>> = Mutex::new(None);

fn send(msg: Msg) {
    if let Some(tx) = SENDER.lock().as_ref() {
        let _ = tx.send(msg);
    }
}

/// Called by nowplaying.rs when the current track changes.
pub fn set_track(track: Option<TrackInfo>) {
    send(Msg::Track(track));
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

fn worker<R: Runtime>(app: AppHandle<R>, rx: Receiver<Msg>) {
    let mut cache: VecDeque<(String, LyricsPayload)> = VecDeque::with_capacity(CACHE_CAP);
    let mut current: Option<TrackInfo> = None;

    while let Ok(first) = rx.recv() {
        // Take everything that arrived while we were busy and act once, on the
        // latest. Fast track-skipping shouldn't waste fetches.
        let mut next = Some(first);
        while let Some(msg) = next {
            if let Msg::Track(t) = msg {
                current = t;
            }
            next = rx.try_recv().ok();
        }

        let active = ACTIVE.load(Ordering::Relaxed) || PHONE_ACTIVE.load(Ordering::Relaxed);
        let decision = decide(
            current.as_ref(),
            active,
            ONLINE.load(Ordering::Relaxed),
            ALL_SOURCES.load(Ordering::Relaxed),
        );
        let track = match (decision, &current) {
            (Decision::LookUp, Some(t)) => t,
            (Decision::Clear(reason), _) => {
                let _ = app.emit("lyrics:clear", reason);
                continue;
            }
            (Decision::LookUp, None) => continue,
        };
        let key = track_key(track);

        let payload = match cache.iter().find(|(k, _)| *k == key) {
            Some((_, hit)) => hit.clone(),
            None => {
                let payload = match fetch(track) {
                    Ok(p) => p,
                    Err(NotFound) => LyricsPayload {
                        track_key: key.clone(),
                        synced_lrc: None,
                        plain_lyrics: None,
                        instrumental: false,
                    },
                    Err(other) => {
                        eprintln!("lyrics: fetch failed: {other:?}");
                        // Don't cache transient failures; user may get a retry on next track change.
                        continue;
                    }
                };
                cache.push_back((key, payload.clone()));
                if cache.len() > CACHE_CAP { cache.pop_front(); }
                payload
            }
        };
        let _ = app.emit("lyrics:update", &payload);
    }
}

#[derive(Debug)]
#[allow(dead_code)] // Http variant payload is read via Debug in eprintln! only.
enum FetchErr { NotFound, Http(String) }
use FetchErr::NotFound;

fn fetch(t: &TrackInfo) -> Result<LyricsPayload, FetchErr> {
    // Strategy 1: strict /api/get with all four fields (requires duration match
    // within ~2 seconds). When LRCLIB has the track and our metadata is clean
    // this is fastest and gives the best-quality match.
    if t.duration_secs > 0.0 && !t.album.is_empty() {
        if let Some(payload) = try_get(t, true) {
            eprintln!("lyrics:   ✓ /api/get hit (synced={})", payload.synced_lrc.is_some());
            return Ok(payload);
        }
    }
    // Strategy 2: drop album (Spotify GSMTC sometimes reports the SINGLE name
    // instead of the ALBUM name, which kills /get).
    if t.duration_secs > 0.0 {
        if let Some(payload) = try_get(t, false) {
            eprintln!("lyrics:   ✓ /api/get hit without album");
            return Ok(payload);
        }
    }
    // Strategy 3: fuzzy /api/search by track + artist. Pick the first hit.
    match try_search(t) {
        Some(payload) => {
            eprintln!("lyrics:   ✓ /api/search hit (synced={})", payload.synced_lrc.is_some());
            Ok(payload)
        }
        None => {
            eprintln!("lyrics:   ✗ no match");
            Err(NotFound)
        }
    }
}

fn try_get(t: &TrackInfo, with_album: bool) -> Option<LyricsPayload> {
    let url = if with_album {
        format!(
            "https://lrclib.net/api/get?track_name={}&artist_name={}&album_name={}&duration={}",
            urlencode(&t.title), urlencode(&t.artist), urlencode(&t.album),
            t.duration_secs.round() as i64,
        )
    } else {
        format!(
            "https://lrclib.net/api/get?track_name={}&artist_name={}&duration={}",
            urlencode(&t.title), urlencode(&t.artist),
            t.duration_secs.round() as i64,
        )
    };
    let resp = ureq::get(&url).timeout(Duration::from_secs(HTTP_TIMEOUT_SECS)).call();
    match resp {
        Ok(r) => r.into_json::<LrcResp>().ok().map(|p| LyricsPayload {
            track_key: track_key(t),
            synced_lrc: p.synced_lyrics,
            plain_lyrics: p.plain_lyrics,
            instrumental: p.instrumental,
        }),
        Err(_) => None,
    }
}

fn try_search(t: &TrackInfo) -> Option<LyricsPayload> {
    let url = format!(
        "https://lrclib.net/api/search?track_name={}&artist_name={}",
        urlencode(&t.title), urlencode(&t.artist),
    );
    let resp = ureq::get(&url).timeout(Duration::from_secs(HTTP_TIMEOUT_SECS)).call().ok()?;
    let arr: Vec<LrcResp> = resp.into_json().ok()?;
    let first = arr.into_iter().next()?;
    Some(LyricsPayload {
        track_key: track_key(t),
        synced_lrc: first.synced_lyrics,
        plain_lyrics: first.plain_lyrics,
        instrumental: first.instrumental,
    })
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
