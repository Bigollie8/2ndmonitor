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
/// `find_pid_for_exe` behavior.
pub fn match_sessions(exes: &[String], sessions: &[(String, u32)]) -> Vec<Option<u32>> {
    exes.iter()
        .map(|want| sessions.iter().find(|(e, _)| e == want).map(|(_, pid)| *pid))
        .collect()
}

/// Every running process by pid: who started it and its lowercased executable
/// name. Built by `audio::process_table`.
pub type ProcessTable = std::collections::HashMap<u32, (u32, String)>;

/// The first process of the app `pid` belongs to: the furthest ancestor that
/// runs the same executable.
///
/// A per-app capture takes a process and everything it started, and an app can
/// play from more than one process. Spotify holds a session in its main process
/// and another in a helper of it, and plays some songs from each: captured at
/// the helper, the main process's songs are silence. Captured at the first
/// process, both are heard, and the pid stays the same whichever one plays.
///
/// A parent's pid can outlive it and be given to another process. The name
/// check stops the climb at a stranger; one that happens to run the same
/// executable is taken for the parent.
pub fn app_root(pid: u32, processes: &ProcessTable) -> u32 {
    let Some((_, exe)) = processes.get(&pid) else { return pid };
    let mut root = pid;
    // Bounded: reused pids can form a loop.
    for _ in 0..32 {
        match processes.get(&root) {
            Some((parent, _)) if *parent != root && processes.get(parent).is_some_and(|(_, e)| e == exe) => {
                root = *parent;
            }
            _ => break,
        }
    }
    root
}

/// Session pairs with every pid replaced by its app's first process.
pub fn root_sessions(sessions: Vec<(String, u32)>, processes: &ProcessTable) -> Vec<(String, u32)> {
    sessions.into_iter().map(|(exe, pid)| (exe, app_root(pid, processes))).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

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

    fn table(rows: &[(u32, u32, &str)]) -> ProcessTable {
        rows.iter().map(|(pid, parent, exe)| (*pid, (*parent, exe.to_string()))).collect()
    }

    /// Seen on 23 December 2026: Spotify held one session in its main process
    /// (31412) and one in a helper it had started (8676). The helper sorted
    /// first and was captured alone, so every song the main process played was
    /// silence to the visualizer.
    #[test]
    fn an_app_with_a_session_in_a_helper_is_captured_from_its_first_process() {
        let processes = table(&[
            (11528, 4, "explorer.exe"),
            (31412, 11528, "spotify.exe"),
            (8676, 31412, "spotify.exe"),
        ]);
        let sessions = vec![("spotify.exe".to_string(), 8676u32), ("spotify.exe".to_string(), 31412u32)];
        let rooted = root_sessions(sessions, &processes);
        assert_eq!(match_sessions(&["spotify.exe".to_string()], &rooted), vec![Some(31412)]);
    }

    #[test]
    fn app_root_climbs_only_through_the_same_program() {
        let processes = table(&[
            (10, 1, "launcher.exe"),
            (20, 10, "game.exe"),
            (30, 20, "game.exe"),
            (40, 30, "game.exe"),
        ]);
        assert_eq!(app_root(40, &processes), 20, "a helper of a helper");
        assert_eq!(app_root(20, &processes), 20, "started by another program");
        assert_eq!(app_root(10, &processes), 10, "its parent is gone");
        assert_eq!(app_root(99, &processes), 99, "not in the table");
    }

    #[test]
    fn app_root_ends_on_a_loop_of_reused_pids() {
        let processes = table(&[(5, 6, "a.exe"), (6, 5, "a.exe"), (7, 7, "a.exe")]);
        assert!([5, 6].contains(&app_root(5, &processes)));
        assert_eq!(app_root(7, &processes), 7);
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
