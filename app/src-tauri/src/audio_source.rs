//! What the visualizer is listening to. No Windows API here on purpose:
//! this is the part worth unit-testing. Since 0.6.6 the model is a STRICT
//! include list — the mix, or up to [`MAX_APPS`] specific apps — with no
//! automatic switching between the two (audio.rs enforces the policy).

use serde::{Deserialize, Deserializer, Serialize};

/// Hard cap on concurrent per-app captures: each selected exe is a real
/// WASAPI process-loopback client. Mirrors `MAX_AUDIO_APPS` in
/// `app/src/state/audioSource.ts`.
pub const MAX_APPS: usize = 4;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "mode", rename_all = "lowercase")]
pub enum Source {
    Mix,
    /// Non-empty by construction — `normalize_apps` degrades an empty list
    /// to `Mix`, so downstream never has to define "apps of nothing".
    Apps { exes: Vec<String> },
}

impl Default for Source {
    fn default() -> Self { Source::Mix }
}

// Hand-rolled for two reasons: exe names normalize on the way in (every
// comparison downstream — session lookup, sensitivity keys — assumes
// lowercase), and the retired 0.6.4 shapes must keep deserializing. The
// frontend migrates persisted tweaks before it ever invokes us, but an old
// value can still arrive from an un-upgraded webview mid-update or a
// hand-edited settings import; mapping it here beats an invoke error that
// silently strands the capture on its previous source.
impl<'de> Deserialize<'de> for Source {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(tag = "mode", rename_all = "lowercase")]
        enum Raw {
            Mix,
            Apps { exes: Vec<String> },
            // 0.6.4 shapes. `only:x` is exactly `apps:[x]`; `except:x` has
            // no include-list equivalent and downgrades to the mix (the
            // 0.6.6 changelog says so out loud).
            Only { exe: String },
            // The exe is parsed (the old shape always carries it) but has
            // nothing to map onto — hence the allow instead of a read.
            Except {
                #[allow(dead_code)]
                exe: String,
            },
        }
        Ok(match Raw::deserialize(d)? {
            Raw::Mix => Source::Mix,
            Raw::Apps { exes } => normalize_apps(exes),
            Raw::Only { exe } => normalize_apps(vec![exe]),
            Raw::Except { .. } => Source::Mix,
        })
    }
}

/// Lowercase, drop empties, dedupe keeping first occurrence, cap at
/// [`MAX_APPS`]. An empty result degrades to `Mix`.
fn normalize_apps(exes: Vec<String>) -> Source {
    let mut out: Vec<String> = Vec::new();
    for e in exes {
        let e = e.to_lowercase();
        if e.is_empty() || out.contains(&e) {
            continue;
        }
        out.push(e);
        if out.len() == MAX_APPS {
            break;
        }
    }
    if out.is_empty() {
        Source::Mix
    } else {
        Source::Apps { exes: out }
    }
}

/// Stable key for the per-source sensitivity map — MUST agree with
/// `sourceKey` in `app/src/state/audioSource.ts`, or a user's gain silently
/// lands under a key nothing reads. Sorted so the same *set* of apps
/// resolves the same saved gain regardless of pick order.
pub fn source_key(s: &Source) -> String {
    match s {
        Source::Mix => "mix".to_string(),
        Source::Apps { exes } => {
            let mut sorted = exes.clone();
            sorted.sort();
            format!("apps:{}", sorted.join("+"))
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct SourceOption {
    /// The stable identity of a source: a lowercased executable basename on
    /// Windows (`spotify.exe`), a lowercased bundle identifier on macOS
    /// (`com.spotify.client`). Nothing above this line inspects its shape —
    /// it is matched, keyed and round-tripped as an opaque string on both
    /// platforms (see `bundle_ids_behave_exactly_like_exe_names` below).
    pub exe: String,
    /// Friendly name for display, e.g. "Spotify".
    pub name: String,
    pub icon: Option<String>,
}

/// Apps currently holding an audio session, deduped by executable. System
/// -sounds has no executable and is excluded: there is no process tree to
/// include.
#[cfg(not(target_os = "macos"))]
fn source_options() -> Result<Vec<SourceOption>, String> {
    let sessions = crate::mixer::sessions_snapshot()?;
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for s in sessions {
        if s.is_system_sounds { continue; }
        let Some(exe) = s.exe.clone() else { continue };
        if !seen.insert(exe.clone()) { continue; }
        out.push(SourceOption { exe, name: s.name, icon: s.icon });
    }
    Ok(out)
}

/// Apps with a Core Audio process object — the macOS equivalent of holding an
/// audio session — already deduped by bundle id. Icons would mean rendering an
/// `NSImage` to PNG on every poll; the picker falls back to the app's name
/// without one, so that is left for later rather than paid for here.
#[cfg(target_os = "macos")]
fn source_options() -> Result<Vec<SourceOption>, String> {
    Ok(crate::mixer::audio_process_apps()?
        .into_iter()
        .map(|a| SourceOption { exe: a.bundle_id, name: a.name, icon: None })
        .collect())
}

/// Drives the Settings source picker.
#[tauri::command]
pub async fn audio_sources_list() -> Result<Vec<SourceOption>, String> {
    tauri::async_runtime::spawn_blocking(move || audio_sources_list_blocking())
        .await
        .map_err(|e| format!("audio_sources_list worker failed: {e}"))?
}

fn audio_sources_list_blocking() -> Result<Vec<SourceOption>, String> {
    let mut out = source_options()?;
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(out)
}

/// Pure reduction for the capture supervisor: given one session snapshot as
/// (lowercased exe, pid) pairs, the pid backing each selected exe — `None`
/// when the app has no audio session right now (it contributes silence).
/// First match wins when an app has several sessions, same as the 0.6.4
/// `find_pid_for_exe` behavior. macOS only since the Windows supervisor moved to
/// [`pick_pid`], which needs to know which sessions are playing.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn match_sessions(exes: &[String], sessions: &[(String, u32)]) -> Vec<Option<u32>> {
    exes.iter()
        .map(|want| sessions.iter().find(|(e, _)| e == want).map(|(_, pid)| *pid))
        .collect()
}

/// One non-expired audio session on the default endpoint, reduced to what the
/// Windows supervisor decides on: the lowercased exe basename, the pid, and
/// whether the session is playing right now. An app can have several.
#[cfg_attr(target_os = "macos", allow(dead_code))]
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionPid {
    pub exe: String,
    pub pid: u32,
    pub active: bool,
}

/// Which pid a Windows per-app capture should attach to, or `None` when the app
/// has no audio session. In order of preference:
///
/// 1. `current`, the pid already captured, while it still holds a session.
/// 2. A pid that is playing.
/// 3. The lowest pid with any session, which is the same from tick to tick.
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub fn pick_pid(exe: &str, current: Option<u32>, sessions: &[SessionPid]) -> Option<u32> {
    let mine = || sessions.iter().filter(|s| s.exe == exe);
    if let Some(c) = current {
        if mine().any(|s| s.pid == c) {
            return Some(c);
        }
    }
    if let Some(active) = mine().filter(|s| s.active).map(|s| s.pid).min() {
        return Some(active);
    }
    mine().map(|s| s.pid).min()
}

/// Another process of the same app that is playing while the captured one is
/// not: two copies of a player, or a helper process holding an idle session.
/// Process loopback covers the captured pid and its children only, so a sibling
/// like that is not heard. `None` means stay put. One answer is not enough to
/// act on, because a session's active flag drops in every pause; the caller
/// waits for the same answer several ticks in a row.
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub fn should_move(captured_pid: u32, exe: &str, sessions: &[SessionPid]) -> Option<u32> {
    let playing = || sessions.iter().filter(|s| s.active && s.exe == exe);
    if playing().any(|s| s.pid == captured_pid) {
        return None;
    }
    playing().map(|s| s.pid).min()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sp(exe: &str, pid: u32, active: bool) -> SessionPid {
        SessionPid { exe: exe.into(), pid, active }
    }

    #[test]
    fn pick_pid_keeps_the_captured_pid_while_it_still_has_a_session() {
        let s = [sp("firefox.exe", 900, true), sp("firefox.exe", 4000, false)];
        assert_eq!(pick_pid("firefox.exe", Some(4000), &s), Some(4000));
    }

    #[test]
    fn pick_pid_prefers_an_active_session_when_unattached() {
        let s = [sp("firefox.exe", 900, false), sp("firefox.exe", 4000, true)];
        assert_eq!(pick_pid("firefox.exe", None, &s), Some(4000));
    }

    #[test]
    fn pick_pid_falls_back_to_the_lowest_pid_then_none() {
        let s = [sp("firefox.exe", 4000, false), sp("firefox.exe", 900, false)];
        assert_eq!(pick_pid("firefox.exe", None, &s), Some(900));
        assert_eq!(pick_pid("spotify.exe", None, &s), None);
        // The captured pid vanished entirely: pick afresh, never return it.
        assert_eq!(pick_pid("firefox.exe", Some(77), &s), Some(900));
    }

    #[test]
    fn should_move_only_to_a_playing_process_of_the_same_app() {
        // (captured 100 is playing, sibling 200 is playing) -> answer
        for (captured, sibling, want) in [
            (true, false, None),
            (false, true, Some(200)),
            (false, false, None),
            (true, true, None),
        ] {
            let s = [sp("player.exe", 100, captured), sp("player.exe", 200, sibling)];
            assert_eq!(should_move(100, "player.exe", &s), want, "{captured} {sibling}");
        }
        let other = [sp("player.exe", 100, false), sp("game.exe", 200, true)];
        assert_eq!(should_move(100, "player.exe", &other), None);
    }

    #[test]
    fn should_move_sees_every_session_of_the_captured_pid() {
        // One idle session next to a playing one in the same process.
        let s = [
            sp("player.exe", 100, false),
            sp("player.exe", 100, true),
            sp("player.exe", 200, true),
        ];
        assert_eq!(should_move(100, "player.exe", &s), None);
        // Captured pid holds no session at all any more.
        assert_eq!(should_move(300, "player.exe", &s), Some(100));
    }

    #[test]
    fn source_key_sorts_the_set() {
        assert_eq!(source_key(&Source::Mix), "mix");
        assert_eq!(
            source_key(&Source::Apps { exes: vec!["spotify.exe".into()] }),
            "apps:spotify.exe"
        );
        assert_eq!(
            source_key(&Source::Apps { exes: vec!["spotify.exe".into(), "discord.exe".into()] }),
            "apps:discord.exe+spotify.exe"
        );
    }

    #[test]
    fn deserialize_normalizes_case_dupes_and_cap() {
        let s: Source = serde_json::from_str(
            r#"{"mode":"apps","exes":["Spotify.EXE","spotify.exe","b.exe","c.exe","d.exe","e.exe"]}"#,
        )
        .unwrap();
        assert_eq!(
            s,
            Source::Apps {
                exes: vec!["spotify.exe".into(), "b.exe".into(), "c.exe".into(), "d.exe".into()]
            }
        );
    }

    #[test]
    fn deserialize_empty_apps_degrades_to_mix() {
        let s: Source = serde_json::from_str(r#"{"mode":"apps","exes":[]}"#).unwrap();
        assert_eq!(s, Source::Mix);
    }

    #[test]
    fn deserialize_migrates_the_0_6_4_shapes() {
        let only: Source = serde_json::from_str(r#"{"mode":"only","exe":"Spotify.EXE"}"#).unwrap();
        assert_eq!(only, Source::Apps { exes: vec!["spotify.exe".into()] });
        let except: Source =
            serde_json::from_str(r#"{"mode":"except","exe":"discord.exe"}"#).unwrap();
        assert_eq!(except, Source::Mix);
    }

    #[test]
    fn match_sessions_maps_each_exe_to_its_session_pid() {
        let sessions = vec![
            ("spotify.exe".to_string(), 100u32),
            ("discord.exe".to_string(), 200u32),
        ];
        let exes = vec!["spotify.exe".to_string(), "game.exe".to_string()];
        assert_eq!(match_sessions(&exes, &sessions), vec![Some(100), None]);
    }

    #[test]
    fn match_sessions_takes_the_first_session_for_a_duplicated_exe() {
        let sessions = vec![
            ("spotify.exe".to_string(), 100u32),
            ("spotify.exe".to_string(), 101u32),
        ];
        assert_eq!(
            match_sessions(&["spotify.exe".to_string()], &sessions),
            vec![Some(100)]
        );
    }

    /// macOS puts a bundle id (`com.spotify.client`) in the same `exe` field
    /// Windows puts `spotify.exe` in. Nothing between the picker and the
    /// capture backend is allowed to care which it is holding — the sensitivity
    /// map is keyed on `source_key`'s output and the frontend's `parseSourceKey`
    /// splits it back on the first `:`, so a dot-separated identifier has to
    /// behave exactly as an exe name does at every step. Runs on all platforms
    /// deliberately: this is the seam, and a Windows-only CI run must catch a
    /// break in it.
    #[test]
    fn bundle_ids_behave_exactly_like_exe_names() {
        let exe: Source = serde_json::from_str(r#"{"mode":"apps","exes":["spotify.exe"]}"#).unwrap();
        let bundle: Source =
            serde_json::from_str(r#"{"mode":"apps","exes":["com.spotify.client"]}"#).unwrap();
        assert_eq!(bundle, Source::Apps { exes: vec!["com.spotify.client".into()] });
        assert_eq!(source_key(&bundle), "apps:com.spotify.client");
        // Same shape of key, differing only in the identifier itself.
        assert_eq!(
            source_key(&exe).split_once(':').map(|(m, _)| m),
            source_key(&bundle).split_once(':').map(|(m, _)| m),
        );

        // Bundle ids are *not* reliably lowercase (`com.apple.Music`), so the
        // same normalization that keeps `Spotify.EXE` and `spotify.exe` on one
        // sensitivity key — and collapses them to one slot — has to apply here.
        let mixed: Source = serde_json::from_str(
            r#"{"mode":"apps","exes":["com.apple.Music","com.apple.music","com.spotify.client"]}"#,
        )
        .unwrap();
        assert_eq!(
            mixed,
            Source::Apps { exes: vec!["com.apple.music".into(), "com.spotify.client".into()] }
        );
        // Sorted set key, so pick order can't strand a saved gain.
        assert_eq!(source_key(&mixed), "apps:com.apple.music+com.spotify.client");

        // The 0.6.4 shapes migrate identically for a dot-separated identifier.
        let only: Source =
            serde_json::from_str(r#"{"mode":"only","exe":"com.apple.Music"}"#).unwrap();
        assert_eq!(only, Source::Apps { exes: vec!["com.apple.music".into()] });
        let except: Source =
            serde_json::from_str(r#"{"mode":"except","exe":"com.apple.Music"}"#).unwrap();
        assert_eq!(except, Source::Mix);

        // And the supervisor's pid reduction is identifier-agnostic: macOS
        // feeds it (bundle id, pid) pairs where Windows feeds (exe, pid).
        let sessions = vec![
            ("com.apple.music".to_string(), 7u32),
            ("com.spotify.client".to_string(), 9u32),
        ];
        let Source::Apps { exes } = mixed.clone() else { panic!("expected apps") };
        assert_eq!(match_sessions(&exes, &sessions), vec![Some(7), Some(9)]);

        // And it survives a serialize → deserialize round trip unchanged, which
        // is the path a persisted tweaks file takes on every launch.
        let json = serde_json::to_string(&bundle).unwrap();
        let back: Source = serde_json::from_str(&json).unwrap();
        assert_eq!(back, bundle);
        assert_eq!(source_key(&back), source_key(&bundle));
    }
}
