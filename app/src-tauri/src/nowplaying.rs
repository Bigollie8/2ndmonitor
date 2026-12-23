//! Now-playing track via Windows Global System Media Transport Controls (GSMTC).
//! On macOS the Music and Spotify apps are asked instead; see mac_media.rs.
//!
//! GSMTC reports the active media session for *any* app on Windows — Spotify,
//! Apple Music, browser audio, anything that registers with the SMTC API.
//! This sidesteps Spotify OAuth entirely while delivering richer "what's
//! playing" coverage than a single-app integration would.
//!
//! On top of metadata, we:
//!   - extract the album-art thumbnail (only when the track changes)
//!   - expose play/pause/skip commands that drive the same session
//!
//! Timeline note: GSMTC's `Position` is "where the player was at last update",
//! not "now". The frontend interpolates locally between polls when playing.
//!
//! Crash note (0.9.19). A WER minidump of a 0.9.18 crash (exception
//! 0xc0000409, FAST_FAIL_FATAL_APP_EXIT with HRESULT E_HANDLE) showed the
//! fail-fast on an unnamed COM thread-pool thread: Windows.Media.MediaControl
//! → SHCORE task pool → an RPC that came back "handle is invalid" → wil
//! FAIL_FAST inside SHCORE. A fail-fast is not an exception, so nothing in
//! this process can catch it — the only lever is exposure. Two things on
//! this side fed that path: a brand-new `SessionManager` every 2 s poll
//! (`RequestAsync` per tick, each marshalling the thumbnail reference
//! across processes), and reading the thumbnail the instant the track key
//! changed — exactly when the source app is still swapping its artwork.
//! The poller now keeps ONE manager for its lifetime and only opens the
//! thumbnail once the track has been the same on two consecutive polls
//! (`ThumbnailGate`, tested below), and at most once per track.

use parking_lot::Mutex;
use serde::Serialize;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Runtime};

#[derive(Debug, Clone, Serialize, Default, PartialEq)]
pub struct NowPlaying {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub has_session: bool,
    pub playing: bool,
    pub position: f64,
    pub duration: f64,
    /// The player accepts a new position (`media_seek`). Always false on macOS.
    pub can_seek: bool,
    /// Identifies this track's cover; the image itself (up to several MB) is
    /// fetched once with `nowplaying_art`, never carried by the tick. None
    /// when the track has no cover, or while `art_pending`.
    pub art_id: Option<String>,
    /// True while a new track settles and its thumbnail has not been opened
    /// yet (see `ThumbnailGate`), so the UI can hold the old cover for those
    /// moments instead of flashing the placeholder.
    pub art_pending: bool,
    /// Application User Model ID of the GSMTC source — e.g. "Spotify.exe",
    /// "AppleInc.AppleMusicWin_nzyj5cx40ttqa!App", "msedge". The frontend uses
    /// this to label the platform pill and gate platform-specific UI (queue,
    /// volume control). Empty string when no session.
    pub source_app_id: String,
    /// Set when macOS refuses to let us ask Music or Spotify: what to do about
    /// it, ready to show.
    pub blocked: Option<&'static str>,
}

impl NowPlaying {
    fn track_key(&self) -> String {
        format!("{}\0{}\0{}", self.title, self.artist, self.album)
    }
}

/// What one poll saw. `art` is `Some` only on the poll that opened the
/// thumbnail, and then holds the image as a data URL if there was one.
#[derive(Default)]
pub struct Polled {
    np: NowPlaying,
    art: Option<Option<String>>,
}

/// The last opened thumbnail, tied to the track it was opened for. An entry is
/// only ever replaced, never cleared: the gate opens each track once, so a
/// brief session drop-out or a skip that is undone must still find it here.
#[derive(Default)]
struct ArtStore {
    track_key: Option<String>,
    /// (id, data URL)
    image: Option<(String, String)>,
}

impl ArtStore {
    /// Record what the poll opened and return the payload with its art fields
    /// filled in. Matching on the track key is what stops a song without a
    /// cover from inheriting the previous one.
    fn resolve(&mut self, polled: Polled) -> NowPlaying {
        let Polled { mut np, art } = polled;
        if !np.has_session {
            return np;
        }
        let key = np.track_key();
        if let Some(image) = art {
            self.image = image.map(|url| (art_id(&url), url));
            self.track_key = Some(key.clone());
        }
        if self.track_key.as_ref() == Some(&key) {
            np.art_id = self.image.as_ref().map(|(id, _)| id.clone());
        } else {
            np.art_pending = true;
        }
        np
    }

    fn data_url(&self, id: &str) -> Option<String> {
        self.image.as_ref().filter(|(have, _)| have == id).map(|(_, url)| url.clone())
    }
}

/// Content hash, so tracks of one album share an id and are not re-fetched.
fn art_id(data_url: &str) -> String {
    use sha2::{Digest, Sha256};
    hex::encode(&Sha256::digest(data_url.as_bytes())[..8])
}

/// Seconds to the 100 ns ticks Windows counts positions in. None for a value
/// no player position can have.
fn seek_ticks(position: f64) -> Option<i64> {
    // A week: far beyond any track, far below where the cast would overflow.
    (0.0..=604_800.0).contains(&position).then(|| (position * 10_000_000.0).round() as i64)
}

/// Decides whether a poll is worth sending to the UI, which advances the
/// position by itself while playing.
#[derive(Default)]
struct EmitGate {
    last: Option<(NowPlaying, Instant)>,
}

/// Send at least this often, so a listener that missed or misjudged a tick
/// is put right.
const RESYNC: Duration = Duration::from_secs(10);
/// Position error the UI tolerates (FORWARD_RESYNC_THRESHOLD in
/// playbackDerive.ts).
const POSITION_SLACK_SECS: f64 = 1.0;

impl EmitGate {
    fn should_emit(&mut self, np: &NowPlaying, now: Instant) -> bool {
        let unchanged = self.last.as_ref().is_some_and(|(prev, at)| {
            let elapsed = now.duration_since(*at);
            let expected = prev.position + elapsed.as_secs_f64();
            let position_ok = np.position == prev.position
                || (np.playing && (np.position - expected).abs() <= POSITION_SLACK_SECS);
            elapsed < RESYNC
                && position_ok
                && NowPlaying { position: prev.position, ..np.clone() } == *prev
        });
        if !unchanged {
            self.last = Some((np.clone(), now));
        }
        !unchanged
    }
}

/// Decides when the album-art thumbnail may be opened. Pure, so it is
/// testable off Windows. Rules: a track's thumbnail is opened at most once,
/// and only after the same track key has been reported on two consecutive
/// polls — the source app is still replacing its artwork in the first
/// moments after a change, and opening the old stream then is the path the
/// 0.9.18 minidump showed fail-fasting inside SHCORE (see module docs).
#[derive(Debug, Default)]
pub struct ThumbnailGate {
    prev_seen: String,
    extracted_for: String,
}

impl ThumbnailGate {
    /// Report the track key seen on this poll; `true` means "open the
    /// thumbnail now" (and marks it done for this key).
    pub fn should_extract(&mut self, key: &str) -> bool {
        let stable = self.prev_seen == key;
        self.prev_seen = key.to_string();
        if stable && self.extracted_for != key {
            self.extracted_for = key.to_string();
            return true;
        }
        false
    }
}

#[cfg(test)]
mod gate_tests {
    use super::ThumbnailGate;

    #[test]
    fn waits_one_poll_after_a_change_then_extracts_once() {
        let mut g = ThumbnailGate::default();
        assert!(!g.should_extract("a"), "first sight: still settling");
        assert!(g.should_extract("a"), "second consecutive poll: open it");
        assert!(!g.should_extract("a"), "never twice for one track");
        assert!(!g.should_extract("a"));
    }

    #[test]
    fn a_rapid_skip_never_opens_the_intermediate_track() {
        let mut g = ThumbnailGate::default();
        assert!(!g.should_extract("a"));
        assert!(!g.should_extract("b"), "b just appeared");
        assert!(!g.should_extract("c"), "b was skipped past before it settled");
        assert!(g.should_extract("c"));
    }

    #[test]
    fn returning_to_a_track_extracts_again_after_it_settles() {
        let mut g = ThumbnailGate::default();
        g.should_extract("a");
        assert!(g.should_extract("a"));
        g.should_extract("b");
        assert!(g.should_extract("b"));
        assert!(!g.should_extract("a"), "back to a: settle first");
        assert!(g.should_extract("a"), "then re-open — the art may have changed");
    }

    #[test]
    fn an_empty_key_is_never_opened() {
        // A track with no title/artist/album has nothing worth a thumbnail
        // round-trip; the fresh gate already counts "" as extracted.
        let mut g = ThumbnailGate::default();
        assert!(!g.should_extract(""));
        assert!(!g.should_extract(""));
        assert!(!g.should_extract("a"));
        assert!(g.should_extract("a"), "a real key after the empty one still works");
    }
}

#[cfg(test)]
mod payload_tests {
    use super::*;

    fn track(title: &str) -> NowPlaying {
        NowPlaying { title: title.into(), has_session: true, playing: true, duration: 200.0, ..Default::default() }
    }
    fn poll(title: &str, art: Option<Option<&str>>) -> Polled {
        Polled { np: track(title), art: art.map(|a| a.map(String::from)) }
    }

    #[test]
    fn a_track_without_a_cover_does_not_inherit_the_previous_one() {
        let mut store = ArtStore::default();
        let a = store.resolve(poll("a", Some(Some("data:a"))));
        assert_eq!(store.data_url(a.art_id.as_deref().unwrap()).as_deref(), Some("data:a"));

        let settling = store.resolve(poll("b", None));
        assert_eq!((settling.art_id, settling.art_pending), (None, true));
        let settled = store.resolve(poll("b", Some(None)));
        assert_eq!((settled.art_id, settled.art_pending), (None, false));
        assert_eq!(store.resolve(poll("b", None)).art_pending, false);
    }

    #[test]
    fn a_cover_survives_a_session_blip_and_an_undone_skip() {
        // The gate will not open "a" again in either case.
        let mut store = ArtStore::default();
        let id = store.resolve(poll("a", Some(Some("data:a")))).art_id;
        assert!(id.is_some());
        assert_eq!(store.resolve(Polled::default()), NowPlaying::default());
        assert_eq!(store.resolve(poll("a", None)).art_id, id);
        store.resolve(poll("b", None));
        assert_eq!(store.resolve(poll("a", None)).art_id, id);
    }

    #[test]
    fn a_seek_position_becomes_ticks_or_nothing() {
        assert_eq!(seek_ticks(0.0), Some(0));
        assert_eq!(seek_ticks(83.5), Some(835_000_000));
        for bad in [-1.0, f64::NAN, f64::INFINITY, 1e12] {
            assert_eq!(seek_ticks(bad), None, "{bad}");
        }
    }

    #[test]
    fn only_news_and_the_resync_are_emitted() {
        let mut gate = EmitGate::default();
        let t0 = Instant::now();
        let at = |secs: u64| t0 + Duration::from_secs(secs);
        let pos = |position: f64| NowPlaying { position, ..track("a") };

        assert!(gate.should_emit(&pos(10.0), at(0)));
        assert!(!gate.should_emit(&pos(12.0), at(2)), "plain playback");
        assert!(!gate.should_emit(&pos(10.0), at(4)), "source has not updated its position");
        assert!(gate.should_emit(&pos(90.0), at(6)), "seek");
        assert!(!gate.should_emit(&pos(92.0), at(8)));
        assert!(gate.should_emit(&NowPlaying { playing: false, ..pos(94.0) }, at(10)), "pause");
        assert!(gate.should_emit(&NowPlaying { playing: false, ..pos(95.0) }, at(12)), "moved while paused");
        assert!(!gate.should_emit(&NowPlaying { playing: false, ..pos(95.0) }, at(14)));
        assert!(gate.should_emit(&NowPlaying { playing: false, ..pos(95.0) }, at(22)), "resync");
        let arrived = NowPlaying { playing: false, art_id: Some("x".into()), ..pos(95.0) };
        assert!(gate.should_emit(&arrived, at(23)), "cover arrived");
    }
}

#[cfg(any(windows, target_os = "macos"))]
fn image_data_url(bytes: &[u8]) -> String {
    use base64::Engine;
    let mime = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        "image/png"
    } else if bytes.starts_with(b"GIF8") {
        "image/gif"
    } else {
        "image/jpeg"
    };
    format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes))
}

#[cfg(windows)]
mod backend {
    use super::{NowPlaying, Polled, ThumbnailGate};
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSession,
        GlobalSystemMediaTransportControlsSessionManager,
        GlobalSystemMediaTransportControlsSessionMediaProperties,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
    };
    use windows::Storage::Streams::{DataReader, IRandomAccessStreamReference};

    /// One-shot session lookup for the transport commands (play/pause/skip).
    /// Those are user actions, rare enough that a fresh manager per call is
    /// fine; the 2 s poll uses `Poller`, which keeps its manager.
    pub fn current_session() -> Option<GlobalSystemMediaTransportControlsSession> {
        let manager = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
            .ok()?
            .get()
            .ok()?;
        manager.GetCurrentSession().ok()
    }

    /// The poll loop's state: a long-lived session manager plus the
    /// thumbnail gate. Owned by the poll thread — no statics, no locks.
    pub struct Poller {
        manager: Option<GlobalSystemMediaTransportControlsSessionManager>,
        gate: ThumbnailGate,
    }

    impl Poller {
        pub fn new() -> Self {
            Self { manager: None, gate: ThumbnailGate::default() }
        }

        /// Cached manager, created on first use and dropped on any failure
        /// so the next poll rebuilds it. Before 0.9.19 every poll called
        /// `RequestAsync` afresh — 30 managers a minute, each marshalling
        /// the current session (and its thumbnail reference) across
        /// processes; see the module docs for what that fed.
        fn session(&mut self) -> Option<GlobalSystemMediaTransportControlsSession> {
            if self.manager.is_none() {
                self.manager = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
                    .ok()
                    .and_then(|op| op.get().ok());
            }
            let manager = self.manager.as_ref()?;
            match manager.GetCurrentSession() {
                Ok(session) => Some(session),
                Err(_) => {
                    self.manager = None;
                    None
                }
            }
        }

        pub fn poll(&mut self) -> Polled {
            self.try_poll().unwrap_or_default()
        }

        fn try_poll(&mut self) -> windows::core::Result<Polled> {
            let Some(session) = self.session() else {
                return Ok(Polled::default());
            };
            let source_app_id = session
                .SourceAppUserModelId()
                .map(|s| s.to_string())
                .unwrap_or_default();
            let props = session.TryGetMediaPropertiesAsync()?.get()?;
            let timeline = session.GetTimelineProperties().ok();
            let playback = session.GetPlaybackInfo().ok();

            let title = props.Title().map(|s| s.to_string()).unwrap_or_default();
            let artist = props.Artist().map(|s| s.to_string()).unwrap_or_default();
            let album = props.AlbumTitle().map(|s| s.to_string()).unwrap_or_default();
            let (position, duration) = match timeline {
                Some(t) => {
                    let pos = t.Position().map(|ts| ts.Duration as f64 / 10_000_000.0).unwrap_or(0.0);
                    let end = t.EndTime().map(|ts| ts.Duration as f64 / 10_000_000.0).unwrap_or(0.0);
                    (pos.max(0.0), end.max(0.0))
                }
                None => (0.0, 0.0),
            };

            let playing = playback
                .as_ref()
                .and_then(|p| p.PlaybackStatus().ok())
                .map(|s| s == Status::Playing)
                .unwrap_or(false);
            let can_seek = playback
                .and_then(|p| p.Controls().ok())
                .and_then(|c| c.IsPlaybackPositionEnabled().ok())
                .unwrap_or(false);

            let np = NowPlaying {
                title,
                artist,
                album,
                has_session: true,
                playing,
                position,
                duration,
                can_seek,
                source_app_id,
                ..Default::default()
            };
            // Album art only when the track has SETTLED (same key on two
            // consecutive polls) and only once per track — the bytes are
            // big, and opening the stream mid-swap is the crash path.
            let art = self.gate.should_extract(&np.track_key()).then(|| extract_thumbnail(&props));
            Ok(Polled { np, art })
        }
    }

    fn extract_thumbnail(
        props: &GlobalSystemMediaTransportControlsSessionMediaProperties,
    ) -> Option<String> {
        let thumb_ref: IRandomAccessStreamReference = props.Thumbnail().ok()?;
        let stream = thumb_ref.OpenReadAsync().ok()?.get().ok()?;
        let size_u64 = stream.Size().ok()?;
        if size_u64 == 0 || size_u64 > 5_000_000 {
            return None;
        }
        let size = size_u64 as u32;
        let reader = DataReader::CreateDataReader(&stream).ok()?;
        reader.LoadAsync(size).ok()?.get().ok()?;
        let mut buffer = vec![0u8; size as usize];
        reader.ReadBytes(&mut buffer).ok()?;

        Some(super::image_data_url(&buffer))
    }

    pub fn toggle_play_pause() -> Result<(), String> {
        let s = current_session().ok_or("no session")?;
        s.TryTogglePlayPauseAsync()
            .map_err(|e| e.to_string())?
            .get()
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn next() -> Result<(), String> {
        let s = current_session().ok_or("no session")?;
        s.TrySkipNextAsync()
            .map_err(|e| e.to_string())?
            .get()
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn previous() -> Result<(), String> {
        let s = current_session().ok_or("no session")?;
        s.TrySkipPreviousAsync()
            .map_err(|e| e.to_string())?
            .get()
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn seek(ticks: i64) -> Result<(), String> {
        let s = current_session().ok_or("no session")?;
        let accepted = s
            .TryChangePlaybackPositionAsync(ticks)
            .map_err(|e| e.to_string())?
            .get()
            .map_err(|e| e.to_string())?;
        if accepted { Ok(()) } else { Err("the player did not take the new position".into()) }
    }
}

#[cfg(target_os = "macos")]
mod backend {
    use super::{image_data_url, NowPlaying, Polled, ThumbnailGate};
    use crate::mac_media::{self, Access, Failure, Player, State};
    use objc2::rc::autoreleasepool;
    use objc2_app_kit::NSRunningApplication;
    use objc2_foundation::NSString;
    use parking_lot::Mutex;
    use std::time::Instant;

    const BLOCKED: &str = "macOS is not letting this app see what is playing. Turn on Music and \
        Spotify for it under System Settings > Privacy & Security > Automation.";

    /// The player the transport buttons act on: the last one shown.
    static SHOWN: Mutex<Option<Player>> = Mutex::new(None);

    fn is_running(player: Player) -> bool {
        autoreleasepool(|_| {
            let id = NSString::from_str(player.bundle_id());
            // SAFETY: a read-only class method, safe from any thread.
            unsafe { !NSRunningApplication::runningApplicationsWithBundleIdentifier(&id).is_empty() }
        })
    }

    pub struct Poller {
        gate: ThumbnailGate,
        access: [Access; 2],
    }

    impl Poller {
        pub fn new() -> Self {
            Self { gate: ThumbnailGate::default(), access: Default::default() }
        }

        /// A playing app wins over a paused one, and the one already shown
        /// over the other.
        pub fn poll(&mut self) -> Polled {
            if !crate::audio::PERMISSIONS_EXPLAINED.load(std::sync::atomic::Ordering::Relaxed) {
                return Polled::default();
            }
            let mut players = Player::ALL;
            if *SHOWN.lock() == Some(players[1]) {
                players.swap(0, 1);
            }
            let mut found: Option<(Player, State)> = None;
            let mut blocked = false;
            for player in players {
                if !is_running(player) {
                    self.access[player as usize].closed();
                    continue;
                }
                if let Some(state) = self.ask(player) {
                    if state.playing || found.is_none() {
                        let playing = state.playing;
                        found = Some((player, state));
                        if playing {
                            break;
                        }
                    }
                }
                blocked |= self.access[player as usize].denied();
            }
            let Some((player, state)) = found else {
                *SHOWN.lock() = None;
                return Polled {
                    np: NowPlaying { blocked: blocked.then_some(BLOCKED), ..Default::default() },
                    art: None,
                };
            };
            *SHOWN.lock() = Some(player);
            let np = NowPlaying {
                title: state.title.clone(),
                artist: state.artist.clone(),
                album: state.album.clone(),
                has_session: true,
                playing: state.playing,
                position: state.position,
                duration: state.duration,
                source_app_id: player.bundle_id().to_string(),
                ..Default::default()
            };
            let art = self
                .gate
                .should_extract(&np.track_key())
                .then(|| mac_media::artwork(player, &state).map(|bytes| image_data_url(&bytes)));
            Polled { np, art }
        }

        fn ask(&mut self, player: Player) -> Option<State> {
            let access = &mut self.access[player as usize];
            if !access.due(Instant::now()) {
                return None;
            }
            let reply = mac_media::state(player, access.timeout());
            if let Err(failure) = &reply {
                eprintln!("nowplaying: {} did not say what is playing: {failure:?}", player.bundle_id());
            }
            access.settle(reply, Instant::now())
        }
    }

    fn command(name: &str) -> Result<(), String> {
        let shown = *SHOWN.lock();
        let player = shown
            .or_else(|| Player::ALL.into_iter().find(|p| is_running(*p)))
            .ok_or("Open Music or Spotify first.")?;
        mac_media::command(player, name).map_err(|failure| match failure {
            Failure::Denied => BLOCKED.to_string(),
            Failure::TimedOut => "The player did not answer.".to_string(),
            Failure::Other(e) => e,
        })
    }

    pub fn toggle_play_pause() -> Result<(), String> { command("playpause") }
    pub fn next() -> Result<(), String> { command("next track") }
    pub fn previous() -> Result<(), String> { command("previous track") }
    /// Not offered: `can_seek` stays false here, so the bar has no knob.
    pub fn seek(_ticks: i64) -> Result<(), String> { Err("not available on this platform".into()) }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod backend {
    use super::Polled;
    pub struct Poller;
    impl Poller {
        pub fn new() -> Self { Poller }
        pub fn poll(&mut self) -> Polled { Polled::default() }
    }
    pub fn toggle_play_pause() -> Result<(), String> { Err("not available on this platform".into()) }
    pub fn next() -> Result<(), String> { Err("not available on this platform".into()) }
    pub fn previous() -> Result<(), String> { Err("not available on this platform".into()) }
    pub fn seek(_ticks: i64) -> Result<(), String> { Err("not available on this platform".into()) }
}

// What the two replay commands below answer from.
static CURRENT: once_cell::sync::Lazy<Mutex<NowPlaying>> = once_cell::sync::Lazy::new(Default::default);
static ART: once_cell::sync::Lazy<Mutex<ArtStore>> = once_cell::sync::Lazy::new(Default::default);

pub fn spawn<R: Runtime>(app: AppHandle<R>) {
    // Named so a future minidump attributes this thread (the 0.9.18 dumps
    // showed it as one of many anonymous threads).
    let handle = app.clone();
    crate::supervise::supervise(&handle, "nowplaying-poll", move || {
        let mut last_track_key: Option<String> = None;
        let mut last_spotify: Option<(String, bool)> = None;
        let mut played = crate::lyrics::PlayedGate::default();
        let mut poller = backend::Poller::new();
        let mut gate = EmitGate::default();
        let mut schedule = crate::background::WorkSchedule::new();
        loop {
            let polled = poller.poll();
            let np = ART.lock().resolve(polled);

            // Track-change signal for the lyrics worker.
            let named = np.has_session && played.observe(&np.source_app_id, np.playing);
            // Duration included: it can settle a poll or two after the title,
            // and lyrics are matched on it.
            let key = named.then(|| {
                format!("{}\0{}\0{}\0{}\0{:.0}", np.source_app_id, np.artist, np.title, np.album, np.duration)
            });
            let spotify = np.source_app_id.to_ascii_lowercase().contains("spotify")
                .then(|| (np.track_key(), np.playing));
            if spotify != last_spotify {
                last_spotify = spotify;
                crate::spotify::playback_changed();
            }
            if key != last_track_key {
                last_track_key = key;
                crate::lyrics::set_track(named.then(|| crate::lyrics::TrackInfo {
                    title: np.title.clone(),
                    artist: np.artist.clone(),
                    album: np.album.clone(),
                    duration_secs: np.duration,
                    source_app_id: np.source_app_id.clone(),
                }));
            }

            *CURRENT.lock() = np.clone();
            if gate.should_emit(&np, Instant::now()) {
                let _ = app.emit("nowplaying:tick", &np);
            }
            // Slower while hidden, but never stopped: lyrics and Discord
            // presence follow track changes from here.
            loop {
                std::thread::sleep(Duration::from_secs(1));
                if schedule.due(crate::window_visible(), 2, 5) {
                    break;
                }
            }
        }
    });
}

/// The latest payload, for a page or phone that started listening after it was
/// emitted (events have no replay).
#[tauri::command]
pub async fn nowplaying_current() -> NowPlaying {
    CURRENT.lock().clone()
}

/// The cover for an `art_id` from a payload, as a data URL. None once another
/// track's cover has replaced it.
#[tauri::command]
pub async fn nowplaying_art(id: String) -> Option<String> {
    ART.lock().data_url(&id)
}

/// A player can take seconds to answer, so not on the async executor.
async fn transport(action: fn() -> Result<(), String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(action).await.map_err(|e| format!("media control failed: {e}"))?
}

#[tauri::command]
pub async fn media_toggle() -> Result<(), String> {
    transport(backend::toggle_play_pause).await
}

#[tauri::command]
pub async fn media_next() -> Result<(), String> {
    transport(backend::next).await
}

#[tauri::command]
pub async fn media_previous() -> Result<(), String> {
    transport(backend::previous).await
}

/// Move the current track to `position` seconds.
#[tauri::command]
pub async fn media_seek(position: f64) -> Result<(), String> {
    let ticks = seek_ticks(position).ok_or("not a position")?;
    tauri::async_runtime::spawn_blocking(move || backend::seek(ticks))
        .await
        .map_err(|e| e.to_string())?
}
