//! What this build can and cannot do on the platform it runs on. The one
//! list the UI reads to hide or explain a feature, so a tile never shows a
//! live control for something that is a stub here. Keep the table in README.md
//! in step.

use std::collections::BTreeMap;

/// Feature -> `None` when it works, or the sentence to show when it does not.
/// Mirrored by `Capability` in `app/src/state/capabilities.ts`.
type Capabilities = BTreeMap<&'static str, Option<&'static str>>;

const FEATURES: &[&str] = &[
    "nowPlaying", "masterVolume", "perAppVolume", "systemEq", "gpu", "appGpu", "temps", "hotkeys",
    "glass",
];

fn capabilities(os: &str) -> Capabilities {
    let missing: &[(&str, &str)] = match os {
        "windows" => &[],
        "macos" => &[
            ("perAppVolume", "This app does not offer per-app volume on macOS yet."),
            ("systemEq", "The system equalizer needs Equalizer APO, which is Windows only."),
            ("appGpu", "macOS does not report GPU use per app."),
            ("hotkeys", "Sending hotkeys is not available on macOS yet."),
            ("glass", "Liquid glass is not available on macOS yet."),
        ],
        _ => &[
            ("nowPlaying", "Now playing is not available on this platform."),
            ("masterVolume", "Volume control is not available on this platform."),
            ("perAppVolume", "Volume control is not available on this platform."),
            ("systemEq", "The system equalizer is Windows only."),
            ("gpu", "GPU use is not available on this platform."),
            ("appGpu", "GPU use is not available on this platform."),
            ("temps", "Temperatures are not available on this platform."),
            ("hotkeys", "Sending hotkeys is not available on this platform."),
            ("glass", "Liquid glass is not available on this platform."),
        ],
    };
    FEATURES
        .iter()
        .map(|f| (*f, missing.iter().find(|(name, _)| name == f).map(|(_, why)| *why)))
        .collect()
}

#[tauri::command]
pub async fn platform_capabilities() -> Capabilities {
    capabilities(std::env::consts::OS)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_has_everything_and_a_mac_gap_is_explained() {
        assert!(capabilities("windows").values().all(Option::is_none));
        let mac = capabilities("macos");
        for works in ["nowPlaying", "masterVolume", "gpu", "temps"] {
            assert_eq!(mac[works], None, "{works}");
        }
        for gap in ["perAppVolume", "systemEq", "appGpu", "hotkeys", "glass"] {
            assert!(mac[gap].is_some(), "{gap}");
        }
    }

    #[test]
    fn the_frontend_knows_the_same_features() {
        let ts = include_str!("../../src/state/capabilities.ts");
        for os in ["windows", "macos", "linux"] {
            for feature in capabilities(os).keys() {
                assert!(ts.contains(&format!("'{feature}'")), "{feature} missing in capabilities.ts");
            }
        }
    }
}
