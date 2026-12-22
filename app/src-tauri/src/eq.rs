//! System-wide audio equalizer (0.9.2) — by driving Equalizer APO.
//!
//! Feasibility (the three options weighed):
//! (a) DRIVE EQUALIZER APO — chosen. E-APO is the de-facto Windows
//!     system-wide EQ: an Audio Processing Object installed into the render
//!     chain of the user's output device, with a text config it hot-reloads
//!     on change. We write our band gains to our own include file and wire
//!     one `Include:` line into its config.txt. True system-wide EQ, no
//!     drivers of our own, fully reversible. The trade: the user must have
//!     Equalizer APO installed — the tile explains and links when absent.
//! (b) A virtual output device with our own DSP would need a signed audio
//!     driver; not shippable from this codebase.
//! (c) EQ'ing only audio this app renders would affect almost nothing — the
//!     app READS system audio for the visualizer; it doesn't play the
//!     user's music.
//!
//! Threading: everything here does file/registry I/O, so the commands are
//! async + spawn_blocking (the 0.6.3 sync-command lesson).

use serde::Serialize;

/// The classic 10 ISO octave bands, Hz. The frontend renders one slider per
/// entry; `eq_apply` receives gains in the same order.
pub const EQ_BANDS_HZ: [f32; 10] =
    [31.5, 63.0, 125.0, 250.0, 500.0, 1000.0, 2000.0, 4000.0, 8000.0, 16000.0];

/// Marker + filename for everything we write. The include file is entirely
/// ours; config.txt gets exactly one line appended, the first time the EQ is
/// turned on.
pub const INCLUDE_FILE: &str = "2ndmonitor-eq.txt";
pub const INCLUDE_LINE: &str = "Include: 2ndmonitor-eq.txt";
/// Copy of the user's config.txt from just before our first edit to it.
#[cfg(any(windows, test))]
const BACKUP_FILE: &str = "config.txt.2ndmonitor-backup";

pub fn clamp_gain(g: f32) -> f32 {
    if !g.is_finite() { return 0.0; }
    g.clamp(-12.0, 12.0)
}

/// Renders our include-file content. Pure — unit-tested below.
///
/// Disabled → a comment-only file: E-APO parses it to nothing, which is a
/// clean bypass without touching config.txt again. Enabled → an auto preamp
/// that offsets the largest boost (so cranking a band can't clip the master
/// bus) plus one `GraphicEQ:` line; E-APO interpolates smoothly between the
/// 10 points.
pub fn build_eq_config(gains: &[f32], enabled: bool) -> String {
    let mut out = String::from("# Written by 2ndMonitor — edits will be overwritten.\n");
    if !enabled {
        out.push_str("# EQ disabled.\n");
        return out;
    }
    let gains: Vec<f32> = (0..EQ_BANDS_HZ.len())
        .map(|i| clamp_gain(gains.get(i).copied().unwrap_or(0.0)))
        .collect();
    let max_boost = gains.iter().copied().fold(0.0_f32, f32::max);
    if max_boost > 0.0 {
        out.push_str(&format!("Preamp: {:.1} dB\n", -max_boost));
    }
    let points: Vec<String> = EQ_BANDS_HZ
        .iter()
        .zip(&gains)
        .map(|(hz, g)| format!("{} {:.1}", hz, g))
        .collect();
    out.push_str(&format!("GraphicEQ: {}\n", points.join("; ")));
    out
}

/// What must be appended to config.txt so it pulls our include file in, or
/// `None` when the line is already there. Works on raw bytes: the file belongs
/// to the user and may be in any legacy encoding, so it is only ever appended
/// to, never decoded and rewritten. UTF-16 is refused, because ASCII bytes
/// appended to it would be garbage. Pure — unit-tested below.
pub fn include_suffix(config: &[u8]) -> Result<Option<String>, String> {
    if config.starts_with(&[0xFF, 0xFE]) || config.starts_with(&[0xFE, 0xFF]) {
        return Err(
            "Equalizer APO's config.txt is saved as UTF-16, so it was left untouched. \
             Save it as UTF-8 or ANSI, then turn the equalizer on again"
                .to_string(),
        );
    }
    // Lossy is fine for *looking*: our line is ASCII and survives it intact.
    let text = String::from_utf8_lossy(config);
    if text.trim_start_matches('\u{feff}').lines().any(|l| l.trim() == INCLUDE_LINE) {
        return Ok(None);
    }
    let newline = if config.is_empty() || config.ends_with(b"\n") { "" } else { "\n" };
    Ok(Some(format!("{newline}{INCLUDE_LINE}\n")))
}

/// Apply the EQ inside `dir` (Equalizer APO's `config` folder).
///
/// The boot-time push runs for everyone, so "disabled" must cost a user who
/// never touched the EQ nothing: without our include file there is nothing to
/// bypass and not one file is created or changed. config.txt is only touched
/// when the EQ is on.
#[cfg(any(windows, test))]
fn apply_in(dir: &std::path::Path, gains: &[f32], enabled: bool) -> Result<(), String> {
    use std::io::{ErrorKind, Write};

    let include_path = dir.join(INCLUDE_FILE);
    if !enabled && !include_path.exists() {
        return Ok(());
    }
    std::fs::write(&include_path, build_eq_config(gains, enabled))
        .map_err(|e| format!("could not write the EQ file: {e}"))?;
    if !enabled {
        return Ok(()); // the comment-only include file is the whole bypass
    }

    let cfg_path = dir.join("config.txt");
    // Only "there is no such file" means empty. Any other failure (locked, no
    // permission) says nothing about the contents, so stop there.
    let existing = match std::fs::read(&cfg_path) {
        Ok(bytes) => Some(bytes),
        Err(e) if e.kind() == ErrorKind::NotFound => None,
        Err(e) => return Err(format!("could not read Equalizer APO's config.txt: {e}")),
    };
    let Some(suffix) = include_suffix(existing.as_deref().unwrap_or_default())? else {
        return Ok(());
    };
    let backup_path = dir.join(BACKUP_FILE);
    if existing.is_some() && !backup_path.exists() {
        std::fs::copy(&cfg_path, &backup_path)
            .map_err(|e| format!("could not back up Equalizer APO's config.txt: {e}"))?;
    }
    // Append rather than replace: the user's own bytes are never rewritten.
    std::fs::OpenOptions::new()
        .append(true)
        .create(true)
        .open(&cfg_path)
        .and_then(|mut f| f.write_all(suffix.as_bytes()))
        .map_err(|e| format!("could not update Equalizer APO's config.txt: {e}"))
}

#[derive(Debug, Clone, Serialize)]
pub struct EqStatus {
    /// False off Windows — the tile hides the section entirely.
    pub supported: bool,
    /// Equalizer APO found (registry or default paths).
    pub installed: bool,
    /// Where our include file goes, for display/diagnostics.
    pub config_dir: Option<String>,
}

#[tauri::command]
pub async fn eq_status() -> EqStatus {
    tauri::async_runtime::spawn_blocking(|| {
        #[cfg(windows)]
        {
            let dir = windows_impl::config_dir();
            EqStatus {
                supported: true,
                installed: dir.is_some(),
                config_dir: dir.map(|p| p.to_string_lossy().into_owned()),
            }
        }
        #[cfg(not(windows))]
        EqStatus { supported: false, installed: false, config_dir: None }
    })
    .await
    .unwrap_or(EqStatus { supported: false, installed: false, config_dir: None })
}

/// Writes the gains (dB, one per EQ_BANDS_HZ entry) into Equalizer APO's
/// config chain. E-APO watches its config files and applies within ~100ms —
/// no restart, no elevation (its installer leaves `config/` user-writable).
#[tauri::command]
pub async fn eq_apply(gains: Vec<f32>, enabled: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(windows)]
        {
            windows_impl::apply(&gains, enabled)
        }
        #[cfg(not(windows))]
        {
            let _ = (gains, enabled);
            Err("The system equalizer requires Windows (Equalizer APO)".to_string())
        }
    })
    .await
    .map_err(|e| format!("eq task failed: {e}"))?
}

#[cfg(windows)]
mod windows_impl {
        use std::path::PathBuf;

    /// E-APO's installer records InstallPath under HKLM\SOFTWARE\EqualizerAPO.
    /// Fall back to the default install dirs for manual/portable setups.
    pub(super) fn install_dir() -> Option<PathBuf> {
        if let Some(p) = registry_install_path() {
            if p.join("config").is_dir() {
                return Some(p);
            }
        }
        for env in ["ProgramFiles", "ProgramFiles(x86)"] {
            if let Ok(base) = std::env::var(env) {
                let p = PathBuf::from(base).join("EqualizerAPO");
                if p.join("config").is_dir() {
                    return Some(p);
                }
            }
        }
        None
    }

    pub(super) fn config_dir() -> Option<PathBuf> {
        install_dir().map(|p| p.join("config"))
    }

    fn registry_install_path() -> Option<PathBuf> {
        use windows::core::w;
        use windows::Win32::System::Registry::{
            RegCloseKey, RegGetValueW, RegOpenKeyExW, HKEY, HKEY_LOCAL_MACHINE, KEY_READ,
            RRF_RT_REG_SZ,
        };
        unsafe {
            let mut key = HKEY::default();
            if RegOpenKeyExW(
                HKEY_LOCAL_MACHINE,
                w!("SOFTWARE\\EqualizerAPO"),
                0,
                KEY_READ,
                &mut key,
            )
            .is_err()
            {
                return None;
            }
            let mut buf = [0u16; 512];
            let mut len = (buf.len() * 2) as u32;
            let got = RegGetValueW(
                key,
                None,
                w!("InstallPath"),
                RRF_RT_REG_SZ,
                None,
                Some(buf.as_mut_ptr() as *mut _),
                Some(&mut len),
            );
            let _ = RegCloseKey(key);
            if got.is_err() {
                return None;
            }
            let chars = (len as usize / 2).saturating_sub(1); // trailing NUL
            Some(PathBuf::from(String::from_utf16_lossy(&buf[..chars])))
        }
    }

    pub(super) fn apply(gains: &[f32], enabled: bool) -> Result<(), String> {
        let Some(dir) = config_dir() else {
            if !enabled {
                return Ok(()); // nothing installed, nothing to bypass
            }
            return Err(
                "Equalizer APO is not installed — install it (and run its Configurator once), then try again"
                    .to_string(),
            );
        };
        super::apply_in(&dir, gains, enabled)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disabled_config_is_comment_only() {
        let s = build_eq_config(&[3.0; 10], false);
        assert!(s.lines().all(|l| l.starts_with('#')), "{s}");
    }

    #[test]
    fn enabled_config_has_graphiceq_with_all_ten_bands() {
        let s = build_eq_config(&[0.0; 10], true);
        let line = s.lines().find(|l| l.starts_with("GraphicEQ:")).expect("GraphicEQ line");
        assert_eq!(line.matches(';').count(), 9); // 10 points, 9 separators
        assert!(line.contains("31.5 0.0") && line.contains("16000 0.0"), "{line}");
    }

    #[test]
    fn preamp_offsets_the_largest_boost_only_when_boosting() {
        let mut gains = [0.0_f32; 10];
        gains[2] = 6.0;
        gains[7] = 3.0;
        let s = build_eq_config(&gains, true);
        assert!(s.contains("Preamp: -6.0 dB"), "{s}");
        let cut_only = build_eq_config(&[-4.0; 10], true);
        assert!(!cut_only.contains("Preamp"), "{cut_only}");
    }

    #[test]
    fn gains_are_clamped_and_missing_bands_default_to_flat() {
        let s = build_eq_config(&[99.0, f32::NAN], true);
        let line = s.lines().find(|l| l.starts_with("GraphicEQ:")).unwrap();
        assert!(line.starts_with("GraphicEQ: 31.5 12.0; 63 0.0; 125 0.0"), "{line}");
    }

    #[test]
    fn include_suffix_appends_once_and_only_once() {
        let mut cfg = b"Device: all\n".to_vec();
        let suffix = include_suffix(&cfg).unwrap().expect("should append");
        cfg.extend_from_slice(suffix.as_bytes());
        assert_eq!(cfg, format!("Device: all\n{INCLUDE_LINE}\n").into_bytes());
        assert_eq!(include_suffix(&cfg), Ok(None), "second call must be a no-op");
        // Whitespace-, CRLF- and BOM-tolerant: an existing line still counts.
        assert_eq!(include_suffix(format!("  {INCLUDE_LINE}  \r\n").as_bytes()), Ok(None));
        assert_eq!(include_suffix(format!("\u{feff}{INCLUDE_LINE}").as_bytes()), Ok(None));
    }

    #[test]
    fn include_suffix_handles_missing_trailing_newline() {
        assert_eq!(
            include_suffix(b"Preamp: -2 dB"),
            Ok(Some(format!("\n{INCLUDE_LINE}\n")))
        );
    }

    /// A throwaway stand-in for Equalizer APO's config folder.
    struct TempDir(std::path::PathBuf);
    impl TempDir {
        fn new(name: &str) -> Self {
            let p = std::env::temp_dir().join(format!("2ndmonitor-eq-{}-{name}", std::process::id()));
            let _ = std::fs::remove_dir_all(&p);
            std::fs::create_dir_all(&p).unwrap();
            TempDir(p)
        }
        fn read(&self, f: &str) -> Vec<u8> { std::fs::read(self.0.join(f)).unwrap() }
        fn write(&self, f: &str, b: &[u8]) { std::fs::write(self.0.join(f), b).unwrap() }
        fn has(&self, f: &str) -> bool { self.0.join(f).exists() }
    }
    impl Drop for TempDir {
        fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); }
    }

    // "Lautsprecher für Büro" saved as ANSI: not valid UTF-8.
    const LATIN1: &[u8] = b"# Lautsprecher f\xFCr B\xFCro\r\nPreamp: -3 dB";

    #[test]
    fn a_legacy_encoded_config_is_kept_byte_for_byte_and_backed_up() {
        let d = TempDir::new("latin1");
        d.write("config.txt", LATIN1);
        apply_in(&d.0, &[1.0; 10], true).unwrap();
        let after = d.read("config.txt");
        assert!(after.starts_with(LATIN1));
        assert_eq!(&after[LATIN1.len()..], format!("\n{INCLUDE_LINE}\n").as_bytes());
        assert_eq!(d.read(BACKUP_FILE), LATIN1);

        apply_in(&d.0, &[2.0; 10], true).unwrap();
        assert_eq!(d.read("config.txt"), after, "the line is added once");
    }

    #[test]
    fn disabled_and_never_used_touches_nothing() {
        let d = TempDir::new("unused");
        d.write("config.txt", LATIN1);
        apply_in(&d.0, &[0.0; 10], false).unwrap();
        assert_eq!(d.read("config.txt"), LATIN1);
        assert!(!d.has(INCLUDE_FILE) && !d.has(BACKUP_FILE));
    }

    #[test]
    fn turning_the_eq_off_still_bypasses_it() {
        let d = TempDir::new("off");
        apply_in(&d.0, &[3.0; 10], true).unwrap();
        assert_eq!(d.read("config.txt"), format!("{INCLUDE_LINE}\n").as_bytes());
        assert!(!d.has(BACKUP_FILE), "no original, nothing to back up");
        apply_in(&d.0, &[3.0; 10], false).unwrap();
        assert_eq!(d.read(INCLUDE_FILE), build_eq_config(&[], false).as_bytes());
    }

    #[test]
    fn an_unreadable_or_utf16_config_is_an_error_not_an_empty_file() {
        let d = TempDir::new("unreadable");
        // A directory in its place fails to read with something other than
        // NotFound on every platform.
        std::fs::create_dir(d.0.join("config.txt")).unwrap();
        assert!(apply_in(&d.0, &[1.0; 10], true).is_err());

        let d = TempDir::new("utf16");
        let utf16 = b"\xFF\xFEP\0r\0e\0";
        d.write("config.txt", utf16);
        assert!(apply_in(&d.0, &[1.0; 10], true).unwrap_err().contains("UTF-16"));
        assert_eq!(d.read("config.txt"), utf16);
    }
}
