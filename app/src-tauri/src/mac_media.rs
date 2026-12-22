//! Now playing on macOS, asked of the Music and Spotify apps by AppleScript.
//!
//! macOS has no public equivalent of GSMTC: the framework behind Control
//! Center answers only Apple-entitled processes. So browsers and other players
//! are not covered here.
//!
//! The scripts run in an `osascript` child rather than in this process because
//! the first one makes macOS ask the user for permission and blocks until they
//! answer; a child can be given a deadline and killed. The prompt names this
//! app and shows NSAppleEventsUsageDescription from Info.plist. An app that is
//! not running is never asked anything: an AppleScript `tell` would launch it.

// Off macOS this only compiles for its tests.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use std::time::{Duration, Instant};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Player {
    Spotify,
    Music,
}

impl Player {
    pub const ALL: [Player; 2] = [Player::Spotify, Player::Music];

    /// Doubles as the source id the UI matches on (state/mediaSource.ts).
    pub fn bundle_id(self) -> &'static str {
        match self {
            Player::Spotify => "com.spotify.client",
            Player::Music => "com.apple.Music",
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct State {
    pub playing: bool,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub position: f64,
    pub duration: f64,
    /// Spotify only; Music hands over the image itself (see `art_script`).
    pub art_url: String,
}

#[derive(Debug, PartialEq)]
pub enum Failure {
    /// The user said no, or turned it off under Privacy & Security > Automation.
    Denied,
    /// No answer in time: usually the permission prompt is still open.
    TimedOut,
    Other(String),
}

/// How long a player gets to answer.
const ANSWER: Duration = Duration::from_secs(5);
/// The first question to a player opens the permission prompt, and the time the
/// user takes over it counts against the script's own deadline.
const FIRST_ANSWER: Duration = Duration::from_secs(125);

/// What is known about one player: whether it answers, when to ask again, and
/// what it said last.
#[derive(Default)]
pub struct Access {
    answered: bool,
    denied: bool,
    /// Failures in a row since the last answer.
    failures: u32,
    retry_at: Option<Instant>,
    last: Option<(State, Instant)>,
}

impl Access {
    /// Failures in a row that are bridged with the last answer.
    const BRIDGED: u32 = 2;

    pub fn denied(&self) -> bool {
        self.denied
    }

    pub fn due(&self, now: Instant) -> bool {
        self.retry_at.map_or(true, |at| now >= at)
    }

    pub fn timeout(&self) -> Duration {
        if self.answered { ANSWER } else { FIRST_ANSWER }
    }

    /// The player is not running: nothing it said still holds.
    pub fn closed(&mut self) {
        self.failures = 0;
        self.last = None;
    }

    /// Takes in a reply and returns what to show for this player.
    pub fn settle(&mut self, reply: Result<Option<State>, Failure>, now: Instant) -> Option<State> {
        let failure = match reply {
            Ok(state) => {
                *self = Access { answered: true, ..Default::default() };
                self.last = state.clone().map(|s| (s, now));
                return state;
            }
            Err(failure) => failure,
        };
        self.denied = failure == Failure::Denied;
        if self.denied {
            // Asking again does not prompt; it is how a permission granted
            // later is noticed.
            self.last = None;
            self.retry_at = Some(now + Duration::from_secs(60));
            return None;
        }
        // Any other error is still an answer, just not with a track.
        self.answered |= matches!(failure, Failure::Other(_));
        if !self.answered {
            // The prompt may be answered at any moment.
            self.retry_at = Some(now + Duration::from_secs(5));
            return None;
        }
        self.failures += 1;
        if self.failures > Self::BRIDGED {
            self.last = None;
            self.retry_at = Some(now + Duration::from_secs(10));
            return None;
        }
        self.retry_at = None;
        let (mut state, at) = self.last.clone()?;
        if state.playing {
            state.position += now.saturating_duration_since(at).as_secs_f64();
            if state.duration > 0.0 {
                state.position = state.position.min(state.duration);
            }
        }
        Some(state)
    }
}

/// Times travel as whole milliseconds, because AppleScript writes a decimal
/// with the user's own separator. Spotify already counts in milliseconds.
fn state_script(player: Player, timeout: Duration) -> String {
    let (duration, art) = match player {
        Player::Spotify => ("(duration of t)", "artwork url of t"),
        Player::Music => ("(duration of t) * 1000", "\"\""),
    };
    let id = player.bundle_id();
    let timeout = timeout.as_secs();
    format!(
        r#"if application id "{id}" is not running then return ""
set sep to character id 31
with timeout of {timeout} seconds
tell application id "{id}"
if player state is stopped then return ""
set s to "paused"
if player state is playing then set s to "playing"
set t to current track
set d to 0
try
set d to ({duration}) div 1
end try
set p to 0
try
set p to (player position * 1000) div 1
end try
set u to ""
try
set u to {art}
end try
return s & sep & (name of t as text) & sep & (artist of t as text) & sep & (album of t as text) & sep & d & sep & p & sep & u
end tell
end timeout"#
    )
}

/// Prints the cover as `«data tdta<hex>»`.
fn art_script() -> String {
    r#"if application id "com.apple.Music" is not running then return ""
with timeout of 5 seconds
tell application id "com.apple.Music" to return raw data of artwork 1 of current track
end timeout"#
        .into()
}

fn command_script(player: Player, command: &str) -> String {
    let id = player.bundle_id();
    format!(
        r#"if application id "{id}" is not running then return ""
with timeout of 5 seconds
tell application id "{id}" to {command}
end timeout"#
    )
}

/// `None` when the player is stopped or answered something unexpected.
fn parse_state(out: &str) -> Option<State> {
    let fields: Vec<&str> = out.trim_end_matches(['\n', '\r']).split('\u{1f}').collect();
    let [state, title, artist, album, duration, position, art_url] = fields[..] else {
        return None;
    };
    let text = |s: &str| if s == "missing value" { String::new() } else { s.to_string() };
    let seconds = |s: &str| s.parse::<f64>().map_or(0.0, |ms| (ms / 1000.0).max(0.0));
    let title = text(title);
    if title.is_empty() {
        return None;
    }
    Some(State {
        playing: state == "playing",
        title,
        artist: text(artist),
        album: text(album),
        position: seconds(position),
        duration: seconds(duration),
        art_url: text(art_url),
    })
}

/// The bytes out of `«data tdtaFFD8...»`: a four-letter type, then hex.
fn parse_data(out: &str) -> Option<Vec<u8>> {
    let body = out.trim().strip_prefix("«data ")?.strip_suffix('»')?;
    hex::decode(body.get(4..)?).ok().filter(|b| !b.is_empty())
}

fn classify(stderr: &str) -> Failure {
    // errAEEventNotPermitted, and errAETimeout from the script's own deadline.
    if stderr.contains("(-1743)") {
        Failure::Denied
    } else if stderr.contains("(-1712)") {
        Failure::TimedOut
    } else {
        Failure::Other(stderr.trim().to_string())
    }
}

fn run(script: &str, timeout: Duration) -> Result<String, Failure> {
    use crate::child_process::{hidden_command, output_within};
    let out = output_within(hidden_command("/usr/bin/osascript").args(["-e", script]), timeout)
        .map_err(|e| Failure::Other(format!("could not run osascript: {e}")))?
        .ok_or(Failure::TimedOut)?;
    if !out.status.success() {
        return Err(classify(&String::from_utf8_lossy(&out.stderr)));
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

pub fn state(player: Player, timeout: Duration) -> Result<Option<State>, Failure> {
    // The child gets a little longer, so the script reports its own timeout.
    run(&state_script(player, timeout), timeout + Duration::from_secs(3)).map(|out| parse_state(&out))
}

pub fn command(player: Player, command: &str) -> Result<(), Failure> {
    run(&command_script(player, command), Duration::from_secs(8)).map(|_| ())
}

const MAX_ART_BYTES: u64 = 5_000_000;

/// The cover of the current track, or `None` when it has none.
pub fn artwork(player: Player, state: &State) -> Option<Vec<u8>> {
    match player {
        Player::Music => {
            let out = run(&art_script(), Duration::from_secs(8)).ok()?;
            parse_data(&out).filter(|b| b.len() as u64 <= MAX_ART_BYTES)
        }
        Player::Spotify => {
            use std::io::Read;
            if !is_spotify_image(&state.art_url) {
                return None;
            }
            let response = ureq::get(&state.art_url).timeout(Duration::from_secs(8)).call().ok()?;
            let mut bytes = Vec::new();
            response.into_reader().take(MAX_ART_BYTES).read_to_end(&mut bytes).ok()?;
            (!bytes.is_empty()).then_some(bytes)
        }
    }
}

/// The address comes from another program, so it is only followed to
/// Spotify's own image servers.
fn is_spotify_image(url: &str) -> bool {
    tauri::Url::parse(url).is_ok_and(|u| {
        u.scheme() == "https"
            && u.host_str().is_some_and(|h| h.ends_with(".scdn.co") || h.ends_with(".spotifycdn.com"))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_reply_becomes_seconds_and_text() {
        let s = parse_state("playing\u{1f}Naïve, pt. 2\u{1f}The Kooks\u{1f}Inside\u{1f}203506\u{1f}61250\u{1f}https://i.scdn.co/image/ab\n").unwrap();
        assert!(s.playing);
        assert_eq!((s.title.as_str(), s.artist.as_str(), s.album.as_str()), ("Naïve, pt. 2", "The Kooks", "Inside"));
        assert_eq!((s.duration, s.position), (203.506, 61.25));
        assert_eq!(s.art_url, "https://i.scdn.co/image/ab");
    }

    #[test]
    fn a_stopped_player_and_missing_fields_are_not_shown() {
        assert_eq!(parse_state("\n"), None);
        assert_eq!(parse_state("paused\u{1f}missing value\u{1f}\u{1f}\u{1f}0\u{1f}0\u{1f}\n"), None);
        let radio = parse_state("paused\u{1f}Radio 6\u{1f}missing value\u{1f}\u{1f}0\u{1f}0\u{1f}\n").unwrap();
        assert_eq!((radio.playing, radio.artist.as_str()), (false, ""));
    }

    #[test]
    fn a_cover_is_read_out_of_the_printed_data() {
        assert_eq!(parse_data("«data tdtaFFD8FF00»\n"), Some(vec![0xFF, 0xD8, 0xFF, 0x00]));
        assert_eq!(parse_data("«data tdta»"), None);
        assert_eq!(parse_data(""), None);
    }

    #[test]
    fn a_refused_permission_is_told_apart_from_a_slow_answer() {
        assert_eq!(classify("execution error: Not authorized to send Apple events to Music. (-1743)"), Failure::Denied);
        assert_eq!(classify("execution error: Spotify got an error: AppleEvent timed out. (-1712)"), Failure::TimedOut);
        assert!(matches!(classify("execution error: Can't get current track. (-1728)"), Failure::Other(_)));
    }

    fn song() -> State {
        State { playing: true, title: "Naïve".into(), position: 60.0, duration: 65.0, ..Default::default() }
    }

    #[test]
    fn the_first_question_waits_for_the_permission_prompt() {
        let mut access = Access::default();
        let now = Instant::now();
        assert!(state_script(Player::Music, access.timeout()).contains("with timeout of 125 seconds"));
        // Still unanswered: ask again soon, and wait as long.
        assert_eq!(access.settle(Err(Failure::TimedOut), now), None);
        assert!(!access.due(now) && access.due(now + Duration::from_secs(5)));
        assert_eq!(access.timeout(), FIRST_ANSWER);
        access.settle(Ok(None), now);
        assert!(state_script(Player::Music, access.timeout()).contains("with timeout of 5 seconds"));
    }

    #[test]
    fn a_refusal_is_asked_about_once_a_minute() {
        let mut access = Access::default();
        let now = Instant::now();
        access.settle(Ok(Some(song())), now);
        assert_eq!(access.settle(Err(Failure::Denied), now), None);
        assert!(access.denied());
        assert!(!access.due(now + Duration::from_secs(59)) && access.due(now + Duration::from_secs(60)));
        assert_eq!(access.settle(Ok(Some(song())), now), Some(song()));
        assert!(!access.denied() && access.due(now));
    }

    #[test]
    fn a_failed_poll_or_two_keeps_the_song_on_screen() {
        for failure in [|| Failure::TimedOut, || Failure::Other("Can't get current track.".into())] {
            let mut access = Access::default();
            let start = Instant::now();
            let at = |secs| start + Duration::from_secs(secs);
            access.settle(Ok(Some(song())), start);
            // The song plays on meanwhile, but not past its end.
            assert_eq!(access.settle(Err(failure()), at(2)).unwrap().position, 62.0);
            assert!(access.due(at(2)));
            assert_eq!(access.settle(Err(failure()), at(9)).unwrap().position, 65.0);
            assert_eq!(access.settle(Err(failure()), at(11)), None);
            assert!(!access.due(at(11)) && access.due(at(21)));
            // An answer starts the count over.
            access.settle(Ok(Some(song())), at(21));
            assert!(access.settle(Err(failure()), at(23)).is_some());
            // A song from before the player was closed is not brought back.
            access.closed();
            assert_eq!(access.settle(Err(failure()), at(25)), None);
        }
    }

    #[test]
    fn covers_are_only_fetched_from_spotify() {
        assert!(is_spotify_image("https://i.scdn.co/image/ab67616d"));
        for bad in ["http://i.scdn.co/a", "https://localhost/i.scdn.co", "https://x@localhost/.scdn.co", "https://10.0.0.1/a.scdn.co", "file:///etc/passwd", ""] {
            assert!(!is_spotify_image(bad), "{bad}");
        }
    }

    /// Compiling checks every term against the player's own dictionary. It
    /// runs nothing, so no player is launched and no permission is asked for.
    #[cfg(target_os = "macos")]
    #[test]
    fn every_script_compiles_against_the_installed_player() {
        let out = std::env::temp_dir().join(format!("hub-script-{}.scpt", std::process::id()));
        for (player, app) in [
            (Player::Music, "/System/Applications/Music.app"),
            (Player::Spotify, "/Applications/Spotify.app"),
        ] {
            if !std::path::Path::new(app).exists() {
                continue;
            }
            let mut scripts = vec![state_script(player, FIRST_ANSWER)];
            scripts.extend(["playpause", "next track", "previous track"].map(|c| command_script(player, c)));
            if player == Player::Music {
                scripts.push(art_script());
            }
            for script in scripts {
                let done = std::process::Command::new("/usr/bin/osacompile")
                    .args(["-o", out.to_str().unwrap(), "-e", &script])
                    .output()
                    .unwrap();
                assert!(done.status.success(), "{}\n{script}", String::from_utf8_lossy(&done.stderr));
            }
        }
        let _ = std::fs::remove_file(out);
    }
}
