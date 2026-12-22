//! Per-phone "keep this running" flags.
//!
//! The desktop and each phone set these independently. The effective value is
//! the desktop's OR any phone's (max for the audio emit rate), so a phone that
//! hides its mixer tile cannot stop the mixer the desktop is showing, and a
//! phone showing a visualizer keeps audio flowing while the desktop is idle.

use parking_lot::Mutex;
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Flag {
    Mixer,
    Claude,
    Lyrics,
    Spotify,
    ContentEditing,
    Spectrum,
    Waveform,
    StereoWaveform,
    EmitHz,
}

#[derive(Default)]
pub struct Demands {
    /// device id → flag → value (bools stored as 0/1; EmitHz as Hz).
    by_device: HashMap<String, HashMap<Flag, u64>>,
}

impl Demands {
    pub fn set(&mut self, device: &str, flag: Flag, value: u64) {
        self.by_device
            .entry(device.to_string())
            .or_default()
            .insert(flag, value);
    }

    /// A phone connected. It has asked for nothing yet, which matters for
    /// [`wants_spectrum`](Self::wants_spectrum).
    pub fn add_device(&mut self, device: &str) {
        self.by_device.entry(device.to_string()).or_default();
    }

    /// Unless a connected phone has said it shows no spectrum, assume it does:
    /// older phone apps never say, and a reconnected one does not repeat itself.
    pub fn wants_spectrum(&self) -> bool {
        self.by_device.values().any(|m| m.get(&Flag::Spectrum) != Some(&0))
    }

    pub fn remove_device(&mut self, device: &str) {
        self.by_device.remove(device);
    }

    /// Highest value any phone asks for (0 = no phone wants it).
    pub fn effective(&self, flag: Flag) -> u64 {
        self.by_device
            .values()
            .filter_map(|m| m.get(&flag).copied())
            .max()
            .unwrap_or(0)
    }
}

pub static DEMANDS: once_cell::sync::Lazy<Mutex<Demands>> =
    once_cell::sync::Lazy::new(|| Mutex::new(Demands::default()));

/// Parse the phone's args for a demand command into the stored value.
pub fn value_from_args(flag: Flag, args: &serde_json::Value) -> Option<u64> {
    match flag {
        Flag::EmitHz => args.get("hz")?.as_u64().map(|hz| hz.clamp(5, 120)),
        Flag::ContentEditing => args.get("active")?.as_bool().map(u64::from),
        Flag::Spectrum | Flag::Waveform | Flag::StereoWaveform => args.get("enabled")?.as_bool().map(u64::from),
        Flag::Mixer | Flag::Claude | Flag::Lyrics | Flag::Spotify => args.get("active")?.as_bool().map(u64::from),
    }
}

/// Push the merged phone values into the modules that read them.
pub fn apply() {
    let d = DEMANDS.lock();
    crate::mixer::set_phone_active(d.effective(Flag::Mixer) > 0);
    crate::claude::set_phone_active(d.effective(Flag::Claude) > 0);
    crate::lyrics::set_phone_active(d.effective(Flag::Lyrics) > 0);
    crate::spotify::set_phone_active(d.effective(Flag::Spotify) > 0);
    crate::background::set_phone_editing(d.effective(Flag::ContentEditing) > 0);
    crate::audio::set_phone_demands(
        d.wants_spectrum(),
        d.effective(Flag::Waveform) > 0,
        d.effective(Flag::StereoWaveform) > 0,
        d.effective(Flag::EmitHz),
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn any_phone_true_wins() {
        let mut d = Demands::default();
        d.set("a", Flag::Mixer, 0);
        d.set("b", Flag::Mixer, 1);
        assert_eq!(d.effective(Flag::Mixer), 1);
        d.remove_device("b");
        assert_eq!(d.effective(Flag::Mixer), 0);
        assert_eq!(d.effective(Flag::Claude), 0);
    }

    #[test]
    fn a_silent_phone_still_gets_its_spectrum() {
        let mut d = Demands::default();
        assert!(!d.wants_spectrum(), "no phone connected");
        d.add_device("old");
        d.set("old", Flag::EmitHz, 30);
        assert!(d.wants_spectrum(), "an older phone never sends the flag");
        d.set("new", Flag::Spectrum, 0);
        assert!(d.wants_spectrum());
        d.remove_device("old");
        assert!(!d.wants_spectrum(), "the only phone left shows none");
        d.set("new", Flag::Spectrum, 1);
        assert!(d.wants_spectrum());
    }

    #[test]
    fn emit_hz_takes_max() {
        let mut d = Demands::default();
        d.set("a", Flag::EmitHz, 30);
        d.set("b", Flag::EmitHz, 60);
        assert_eq!(d.effective(Flag::EmitHz), 60);
    }

    #[test]
    fn parses_args_like_the_real_commands() {
        assert_eq!(value_from_args(Flag::Mixer, &json!({"active": true})), Some(1));
        assert_eq!(value_from_args(Flag::Waveform, &json!({"enabled": false})), Some(0));
        assert_eq!(value_from_args(Flag::EmitHz, &json!({"hz": 500})), Some(120));
        assert_eq!(value_from_args(Flag::EmitHz, &json!({})), None);
    }
}
