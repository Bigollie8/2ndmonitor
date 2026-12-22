//! Answers from the lyrics service, kept on disk so a song played before needs
//! no request. One small file per song in `<app-data>/lyrics`, named by a hash:
//! the title is not in the file, but the words are, so this is still a listening
//! history and Settings → Privacy can delete it.

use crate::lyrics::{song_name, LrcResp, TrackInfo};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

const MAX_FILES: usize = 2000;
/// Pruning goes a little below the limit, so it does not run for every song.
const PRUNE_TO: usize = 1800;
/// Someone may have added the song since.
const MISS_KEPT_SECS: u64 = 7 * 24 * 3600;

#[derive(Serialize, Deserialize)]
struct Saved {
    /// Unix seconds.
    at: u64,
    /// None: the service has nothing for this song.
    found: Option<LrcResp>,
}

fn file(dir: &Path, t: &TrackInfo, secs: i64) -> PathBuf {
    let id = format!("{}\0{secs}", song_name(t));
    dir.join(format!("{}.json", hex::encode(&Sha256::digest(id.as_bytes())[..16])))
}

/// `None`: not known. `Some(None)`: known to have no lyrics.
pub fn load(dir: &Path, t: &TrackInfo, now: u64) -> Option<Option<LrcResp>> {
    if t.duration_secs <= 0.0 {
        return None;
    }
    let secs = t.duration_secs.round() as i64;
    // Players round the length differently.
    [secs, secs - 1, secs + 1].into_iter().find_map(|s| {
        let path = file(dir, t, s);
        let saved: Saved = serde_json::from_slice(&std::fs::read(&path).ok()?).ok()?;
        if saved.found.is_none() && now.saturating_sub(saved.at) > MISS_KEPT_SECS {
            return None;
        }
        // Pruning drops what has gone unplayed longest.
        if let Ok(f) = std::fs::File::options().write(true).open(&path) {
            let _ = f.set_modified(SystemTime::now());
        }
        Some(saved.found)
    })
}

/// Only for real answers: "couldn't ask" says nothing about the song.
pub fn save(dir: &Path, t: &TrackInfo, found: &Option<LrcResp>, now: u64) {
    if t.duration_secs <= 0.0 {
        return;
    }
    let saved = Saved { at: now, found: found.clone() };
    let write = || -> std::io::Result<()> {
        std::fs::create_dir_all(dir)?;
        std::fs::write(file(dir, t, t.duration_secs.round() as i64), serde_json::to_vec(&saved)?)?;
        prune(dir, MAX_FILES, PRUNE_TO)
    };
    if let Err(e) = write() {
        eprintln!("lyrics: could not keep an answer: {e}");
    }
}

fn prune(dir: &Path, max: usize, keep: usize) -> std::io::Result<()> {
    let mut files: Vec<(SystemTime, PathBuf)> = std::fs::read_dir(dir)?
        .flatten()
        .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
        .collect();
    if files.len() <= max {
        return Ok(());
    }
    files.sort();
    let excess = files.len() - keep;
    for (_, path) in files.into_iter().take(excess) {
        let _ = std::fs::remove_file(path);
    }
    Ok(())
}

pub fn clear(dir: &Path) -> Result<(), String> {
    match std::fs::remove_dir_all(dir) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("hub-lyrics-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }
    fn song(title: &str, duration_secs: f64) -> TrackInfo {
        TrackInfo { title: title.into(), artist: "Artist".into(), duration_secs, ..Default::default() }
    }
    fn words(s: &str) -> Option<LrcResp> {
        Some(LrcResp { synced_lyrics: Some(s.into()), duration: Some(200.0), ..Default::default() })
    }

    #[test]
    fn an_answer_is_found_again_for_the_same_version_only() {
        let d = dir("version");
        save(&d, &song("Song", 199.6), &words("[00:01.00]a"), 0);
        let hit = load(&d, &song(" song ", 201.2), 0).unwrap().unwrap();
        assert_eq!((hit.synced_lyrics.as_deref(), hit.duration), (Some("[00:01.00]a"), Some(200.0)));
        let with_guest = TrackInfo { artist: "Artist, Guest".into(), ..song("Song", 200.0) };
        assert!(load(&d, &with_guest, 0).is_some(), "the other player lists every artist");
        assert!(load(&d, &song("Song", 320.0), 0).is_none(), "the live version");
        assert!(load(&d, &song("Song", 0.0), 0).is_none(), "length not known yet");
        assert!(clear(&d).is_ok());
        assert!(load(&d, &song("Song", 200.0), 0).is_none());
        assert!(clear(&d).is_ok(), "nothing to delete is not an error");
    }

    #[test]
    fn no_lyrics_is_asked_again_after_a_week() {
        let d = dir("miss");
        save(&d, &song("Song", 200.0), &None, 1000);
        assert!(matches!(load(&d, &song("Song", 200.0), 1000 + MISS_KEPT_SECS), Some(None)));
        assert!(load(&d, &song("Song", 200.0), 1001 + MISS_KEPT_SECS).is_none());
        let _ = clear(&d);
    }

    #[test]
    fn the_songs_unplayed_longest_make_room() {
        let d = dir("prune");
        for i in 0..5u64 {
            let t = song(&format!("s{i}"), 200.0);
            save(&d, &t, &words("x"), 0);
            let f = std::fs::File::options().write(true).open(file(&d, &t, 200)).unwrap();
            f.set_modified(SystemTime::UNIX_EPOCH + Duration::from_secs(1000 + i)).unwrap();
        }
        assert!(load(&d, &song("s0", 200.0), 0).is_some(), "played again");
        prune(&d, 5, 3).unwrap();
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 5, "within the limit");
        prune(&d, 4, 3).unwrap();
        let left: Vec<bool> = (0..5).map(|i| load(&d, &song(&format!("s{i}"), 200.0), 0).is_some()).collect();
        assert_eq!(left, [true, false, false, true, true]);
        let _ = clear(&d);
    }
}
