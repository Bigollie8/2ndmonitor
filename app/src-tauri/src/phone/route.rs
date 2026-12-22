//! Where a phone's `invoke(cmd, args)` goes. Pure so the policy is testable.
//!
//! The default is `Relay`: the desktop webview runs the real command, so a
//! command added to the app later works on the phone with no change here.
//! Everything that must NOT behave like the desktop is listed explicitly.

use super::demand::Flag;

#[derive(Debug, PartialEq, Eq)]
pub enum Route {
    /// Run through the desktop webview's real `invoke`.
    Relay,
    /// The phone's own settings blob (profiles, layouts, tile settings).
    TweaksLoad,
    TweaksSave,
    /// A "keep this running" flag; merged with the desktop's value.
    Demand(Flag),
    /// The phone-served visualizer sandbox's token (sandbox::phone_token).
    SandboxToken,
    /// Refused with this message.
    Deny(&'static str),
}

pub fn route(cmd: &str) -> Route {
    match cmd {
        "tweaks_load" => Route::TweaksLoad,
        "tweaks_save" => Route::TweaksSave,
        "set_mixer_active" => Route::Demand(Flag::Mixer),
        "set_claude_active" => Route::Demand(Flag::Claude),
        "set_content_editing" => Route::Demand(Flag::ContentEditing),
        "set_waveform_enabled" => Route::Demand(Flag::Waveform),
        "set_stereo_waveform_enabled" => Route::Demand(Flag::StereoWaveform),
        "set_audio_emit_hz" => Route::Demand(Flag::EmitHz),
        "sandbox_token" => Route::SandboxToken,
        // Native child webviews and window chrome belong to the PC's window.
        "position_tile" | "close_tile" => Route::Deny("Browser tiles only run on the PC"),
        "set_close_to_tray" | "set_glass" => Route::Deny("Window settings only apply on the PC"),
        // These open native file dialogs on the PC.
        "tweaks_export" | "tweaks_import" => Route::Deny("Import/export is only available on the PC"),
        // Everything else on the PC's settings store (backups, recovery): a
        // phone must not be able to read or roll back the PC's own settings.
        _ if cmd.starts_with("tweaks_") => Route::Deny("Settings backups are managed on the PC"),
        // The crash log describes this PC's app; a phone's own errors would mislead.
        "log_frontend_error" => Route::Deny("The crash log only records errors on the PC"),
        _ if cmd.starts_with("phone_") => Route::Deny("Phone pairing is managed on the PC"),
        // Plugin commands are answered by the phone shim itself; one reaching
        // the server would act on the PC's window/updater/process.
        _ if cmd.starts_with("plugin:") => Route::Deny("Not available on the phone"),
        _ => Route::Relay,
    }
}

/// Events a phone may subscribe to. `phone://` carries relay traffic for the
/// desktop webview and must never be mirrored to a phone.
pub fn may_listen(event: &str) -> bool {
    !event.is_empty() && event.len() <= 128 && !event.starts_with("phone://")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_to_relay() {
        assert_eq!(route("weather_current"), Route::Relay);
        assert_eq!(route("secret_get"), Route::Relay);
        assert_eq!(route("some_future_command"), Route::Relay);
    }

    #[test]
    fn tweaks_are_per_phone() {
        assert_eq!(route("tweaks_load"), Route::TweaksLoad);
        assert_eq!(route("tweaks_save"), Route::TweaksSave);
    }

    #[test]
    fn sandbox_token_is_the_phone_one() {
        assert_eq!(route("sandbox_token"), Route::SandboxToken);
    }

    #[test]
    fn demand_flags_are_merged_not_relayed() {
        assert_eq!(route("set_mixer_active"), Route::Demand(Flag::Mixer));
        assert_eq!(route("set_audio_emit_hz"), Route::Demand(Flag::EmitHz));
    }

    #[test]
    fn pc_only_surfaces_are_denied() {
        for c in [
            "position_tile", "close_tile", "set_glass", "set_close_to_tray",
            "tweaks_export", "tweaks_import", "tweaks_backup_create", "tweaks_backups_list",
            "tweaks_backup_read", "tweaks_set_aside_damaged", "tweaks_open_folder", "log_frontend_error", "phone_revoke", "phone_relay_reply",
            "plugin:process|restart", "plugin:updater|check", "plugin:window|close",
        ] {
            assert!(matches!(route(c), Route::Deny(_)), "{c} should be denied");
        }
    }

    #[test]
    fn relay_channel_is_not_listenable() {
        assert!(may_listen("audio:spectrum"));
        assert!(!may_listen("phone://invoke"));
        assert!(!may_listen(""));
    }
}
