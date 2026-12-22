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
        Flag::Waveform | Flag::StereoWaveform => args.get("enabled")?.as_bool().map(u64::from),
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
