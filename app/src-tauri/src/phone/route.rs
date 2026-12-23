//! Where a phone's `invoke(cmd, args)` goes. Pure so the policy is testable.
//!
//! The default is `Deny`. Every command a phone may reach is listed below with
//! the class of thing it does, so adding a command to the app is a one-line
//! decision here: a test compares this file with
//! `permissions/app-commands.toml` and fails until the new command is in
//! `RELAYED` or `PC_ONLY`.

use super::demand::Flag;
use super::devices::Grants;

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

/// What a relayed command does on the PC.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Class {
    /// Reads something a tile shows.
    View,
    /// Everyday remote control: media, volume, voice, sources.
    Control,
    /// Acts as the person at the keyboard. Needs `Grants::shortcuts`.
    Input,
    /// Changes what is installed on the PC, or posts to the marketplace as its
    /// signed-in account. Needs `Grants::content`.
    Content,
}

// Shown on the phone as they are. The phone page recognises
// "Settings → Phone" and shows the message to the person (src/phone/shim.ts).
const NEEDS_SHORTCUTS: &str =
    "This phone may not send shortcuts, links or text to the PC. Allow it on the PC in Settings → Phone";
const NEEDS_CONTENT: &str =
    "This phone may not change add-ons or marketplace content. Allow it on the PC in Settings → Phone";
const ACCOUNTS: &str = "Connect and disconnect accounts on the PC";
const WINDOW: &str = "Window settings only apply on the PC";
const FILES: &str = "Import/export is only available on the PC";
const BACKUPS: &str = "Settings backups are managed on the PC";
const HOME_ASSISTANT: &str = "Home Assistant is reached through the PC";
const STAFF: &str = "Moderation is only available on the PC";
const UNKNOWN: &str = "Not available on the phone";

/// Commands the desktop webview runs for a phone.
const RELAYED: &[(&str, Class)] = &[
    // Answered by the desktop page itself, not by a Tauri command: they use a
    // saved credential on the PC and return only the result
    // (src/phone/pcCommands.ts).
    ("hub_secret_has", Class::View),
    ("hub_ha_states", Class::View),
    ("hub_ha_entities", Class::View),
    ("hub_ha_press", Class::Control),
    ("hub_pollen", Class::View),
    ("hub_tile_fetch", Class::View),
    // media
    ("nowplaying_current", Class::View),
    ("nowplaying_art", Class::View),
    ("lyrics_current", Class::View),
    ("lyrics_retry", Class::View),
    ("media_toggle", Class::Control),
    ("media_next", Class::Control),
    ("media_previous", Class::Control),
    ("media_seek", Class::Control),
    // discord
    ("discord_status", Class::View),
    ("discord_get_client_id", Class::View),
    ("discord_rpc_status", Class::View),
    ("discord_rpc_get_voice_settings", Class::View),
    ("discord_rpc_set_voice_settings", Class::Control),
    ("discord_rpc_leave_voice", Class::Control),
    // Stream Deck actions
    ("app_open_url", Class::Input),
    ("app_copy_text", Class::Input),
    ("app_send_hotkey", Class::Input),
    // data tiles
    ("fetch_stock_quotes", Class::View),
    ("fetch_news_headlines", Class::View),
    ("fetch_tide_predictions", Class::View),
    ("fetch_tide_stations_near", Class::View),
    ("fetch_aircraft_states", Class::View),
    ("weather_current", Class::View),
    ("weather_refetch", Class::View),
    ("foreground_get", Class::View),
    ("platform_capabilities", Class::View),
    ("docker_list_containers", Class::View),
    ("broker_fetch", Class::View),
    // spotify
    ("spotify_status", Class::View),
    ("spotify_get_client_id", Class::View),
    ("spotify_search", Class::View),
    ("spotify_sync_grid", Class::View),
    ("spotify_set_volume", Class::Control),
    ("spotify_play", Class::Control),
    ("spotify_skip_to_queued", Class::Control),
    ("spotify_queue_add", Class::Control),
    // audio
    ("eq_status", Class::View),
    ("eq_apply", Class::Control),
    ("audio_sources_list", Class::View),
    ("audio_get_source", Class::View),
    ("audio_set_source", Class::Control),
    ("mixer_set_master_volume", Class::Control),
    ("mixer_set_master_mute", Class::Control),
    ("mixer_set_session_volume", Class::Control),
    ("mixer_set_session_mute", Class::Control),
    ("mixer_set_default_output", Class::Control),
    ("mixer_refresh", Class::View),
    ("mixer_output_id", Class::View),
    // installed content
    ("presets_list", Class::View),
    ("presets_read", Class::View),
    ("presets_market_list", Class::View),
    ("presets_market_read", Class::View),
    ("presets_cloud_list", Class::View),
    ("presets_cloud_push", Class::Content),
    ("presets_cloud_pull", Class::Content),
    ("visualizers_list", Class::View),
    ("visualizers_read", Class::View),
    ("visualizers_write", Class::Content),
    ("tiles_list", Class::View),
    ("tiles_read", Class::View),
    ("seed_sync", Class::Content),
    // marketplace: browsing
    ("marketplace_fetch_index", Class::View),
    ("marketplace_fetch_index_body", Class::View),
    ("marketplace_verify_index_body", Class::View),
    ("marketplace_fetch_collections", Class::View),
    ("marketplace_fetch_layout", Class::View),
    ("marketplace_fetch_creator", Class::View),
    ("marketplace_fetch_creators", Class::View),
    ("marketplace_follow_status", Class::View),
    ("marketplace_follows_mine", Class::View),
    ("marketplace_fetch_favourites", Class::View),
    ("marketplace_fetch_feed", Class::View),
    ("marketplace_fetch_comments", Class::View),
    ("marketplace_fetch_topics", Class::View),
    ("marketplace_fetch_replies", Class::View),
    ("marketplace_fetch_shouts", Class::View),
    ("marketplace_fetch_reviews", Class::View),
    ("marketplace_fetch_ratings", Class::View),
    ("marketplace_fetch_preview", Class::View),
    ("marketplace_fetch_media", Class::View),
    ("marketplace_notifications", Class::View),
    ("marketplace_mark_read", Class::Control),
    ("marketplace_account_get", Class::View),
    ("marketplace_session_status", Class::View),
    // marketplace: acting as the signed-in account, or installing
    ("marketplace_install", Class::Content),
    ("marketplace_uninstall", Class::Content),
    ("marketplace_publish_layout", Class::Content),
    ("marketplace_set_follow", Class::Content),
    ("marketplace_set_favourite", Class::Content),
    ("marketplace_post_comment", Class::Content),
    ("marketplace_delete_comment", Class::Content),
    ("marketplace_set_block", Class::Content),
    ("marketplace_report", Class::Content),
    ("marketplace_set_avatar", Class::Content),
    ("marketplace_create_topic", Class::Content),
    ("marketplace_create_reply", Class::Content),
    ("marketplace_post_shout", Class::Content),
    ("marketplace_claim_handle", Class::Content),
    ("marketplace_account_patch", Class::Content),
    ("marketplace_post_review", Class::Content),
    ("marketplace_rate", Class::Content),
];

/// Commands that never run for a phone, with the reason it is told.
const PC_ONLY: &[(&str, &str)] = &[
    // Native child webviews and window chrome belong to the PC's window.
    ("browser_tile_open", "Browser tiles only run on the PC"),
    ("browser_tile_go", "Browser tiles only run on the PC"),
    ("browser_tile_sign_out", "Browser tiles only run on the PC"),
    ("set_close_to_tray", WINDOW),
    ("set_tray_state", WINDOW),
    ("set_global_hotkeys", WINDOW),
    ("set_glass", WINDOW),
    ("app_ready", WINDOW),
    ("prepare_restart", WINDOW),
    ("restore_quietly", WINDOW),
    ("displays_list", WINDOW),
    // These open native file dialogs on the PC.
    ("tweaks_export", FILES),
    ("tweaks_import", FILES),
    // The PC's own settings store: a phone must not read it or roll it back.
    ("tweaks_backup_create", BACKUPS),
    ("tweaks_backups_list", BACKUPS),
    ("tweaks_backup_read", BACKUPS),
    ("tweaks_set_aside_damaged", BACKUPS),
    ("tweaks_open_folder", BACKUPS),
    ("audio_open_privacy_settings", "System Settings opens on the Mac itself"),
    // The crash log describes this PC's app; a phone's own errors would mislead.
    ("log_frontend_error", "The crash log only records errors on the PC"),
    ("crash_log_path", UNKNOWN),
    ("recovery_status", UNKNOWN),
    ("recovery_restart", "The app is restarted on the PC"),
    ("recovery_installing_update", UNKNOWN),
    ("problem_report_info", "Problem reports are made on the PC"),
    ("problem_report_save", "Problem reports are made on the PC"),
    // These take an address and a token, which a phone has neither of. It uses
    // the hub_ha_* commands, which only reach the address saved on the PC.
    ("ha_states", HOME_ASSISTANT),
    ("ha_entities", HOME_ASSISTANT),
    ("ha_call_service", HOME_ASSISTANT),
    // A game or the battery on the PC says nothing about the phone.
    ("power_state", "Game mode only applies on the PC"),
    ("set_weather_location", "The PC's location is set on the PC"),
    // The status the PC shows on Discord describes the PC's screen.
    ("discord_rpc_set_activity", UNKNOWN),
    // Saved credentials never leave the PC, and accounts are managed there.
    ("secret_get", "Saved keys and tokens stay on the PC"),
    ("secret_set", ACCOUNTS),
    ("secret_delete", ACCOUNTS),
    ("discord_connect", ACCOUNTS),
    ("discord_cancel_connect", ACCOUNTS),
    ("discord_disconnect", ACCOUNTS),
    ("spotify_connect", ACCOUNTS),
    ("spotify_cancel_connect", ACCOUNTS),
    ("spotify_disconnect", ACCOUNTS),
    ("set_lyrics_policy", "Lyrics lookup is switched on or off on the PC"),
    ("lyrics_clear_saved", "Saved lyrics are managed on the PC"),
    ("marketplace_login", ACCOUNTS),
    ("marketplace_logout", ACCOUNTS),
    ("marketplace_register", ACCOUNTS),
    ("marketplace_verify_account", ACCOUNTS),
    ("marketplace_send_link", ACCOUNTS),
    ("marketplace_sends_mail", ACCOUNTS),
    ("marketplace_staff_whoami", STAFF),
    ("marketplace_staff_users", STAFF),
    ("marketplace_staff_reports", STAFF),
    ("marketplace_staff_audit", STAFF),
    ("marketplace_moderate", STAFF),
    ("marketplace_undo", STAFF),
    ("marketplace_create_invite", STAFF),
    ("marketplace_list_invites", STAFF),
];

fn class_of(cmd: &str) -> Option<Class> {
    RELAYED.iter().find(|(c, _)| *c == cmd).map(|(_, class)| *class)
}

/// True when running `cmd` depends on what the owner allowed this phone.
pub fn needs_grants(cmd: &str) -> bool {
    matches!(class_of(cmd), Some(Class::Input | Class::Content))
}

pub fn route(cmd: &str, grants: Grants) -> Route {
    match cmd {
        "tweaks_load" => return Route::TweaksLoad,
        "tweaks_save" => return Route::TweaksSave,
        "set_mixer_active" => return Route::Demand(Flag::Mixer),
        "set_claude_active" => return Route::Demand(Flag::Claude),
        "set_lyrics_active" => return Route::Demand(Flag::Lyrics),
        "set_spotify_active" => return Route::Demand(Flag::Spotify),
        "set_content_editing" => return Route::Demand(Flag::ContentEditing),
        "set_spectrum_enabled" => return Route::Demand(Flag::Spectrum),
        "set_waveform_enabled" => return Route::Demand(Flag::Waveform),
        "set_stereo_waveform_enabled" => return Route::Demand(Flag::StereoWaveform),
        "set_audio_emit_hz" => return Route::Demand(Flag::EmitHz),
        "sandbox_token" => return Route::SandboxToken,
        _ if cmd.starts_with("phone_") => return Route::Deny("Phone pairing is managed on the PC"),
        _ => {}
    }
    match class_of(cmd) {
        Some(Class::View | Class::Control) => Route::Relay,
        Some(Class::Input) if grants.shortcuts => Route::Relay,
        Some(Class::Input) => Route::Deny(NEEDS_SHORTCUTS),
        Some(Class::Content) if grants.content => Route::Relay,
        Some(Class::Content) => Route::Deny(NEEDS_CONTENT),
        None => Route::Deny(
            PC_ONLY.iter().find(|(c, _)| *c == cmd).map(|(_, why)| *why).unwrap_or(UNKNOWN),
        ),
    }
}

/// Events a phone may subscribe to. `phone://` carries relay traffic for the
/// desktop webview and must never be mirrored to a phone; `hub://` describes
/// the PC's own window (hidden to the tray, ...), which is not the phone's state.
pub fn may_listen(event: &str) -> bool {
    !event.is_empty()
        && event.len() <= 128
        && !event.starts_with("phone://")
        && !event.starts_with("hub://")
}

#[cfg(test)]
mod tests {
    use super::*;

    const NONE: Grants = Grants { shortcuts: false, content: false };
    const ALL: Grants = Grants { shortcuts: true, content: true };

    /// `commands.allow` of permissions/app-commands.toml, read as text (see
    /// the same helper in lib.rs's acl_tests).
    fn app_commands() -> Vec<String> {
        let src = include_str!("../../permissions/app-commands.toml");
        let body = src.split_once("commands.allow = [").unwrap().1.split_once(']').unwrap().0;
        body.lines()
            .map(str::trim)
            .filter(|l| !l.starts_with('#'))
            .filter_map(|l| l.split('"').nth(1))
            .map(str::to_string)
            .collect()
    }

    /// The point of the default-deny table: a new command is a decision.
    #[test]
    fn every_app_command_has_a_phone_decision() {
        let undecided: Vec<String> = app_commands()
            .into_iter()
            .filter(|c| route(c, ALL) == Route::Deny(UNKNOWN))
            .filter(|c| !PC_ONLY.iter().any(|(p, _)| p == c))
            .collect();
        assert!(
            undecided.is_empty(),
            "decide what a phone may do with {undecided:?}: add each to RELAYED or PC_ONLY in phone/route.rs"
        );
    }

    #[test]
    fn the_tables_name_real_commands_once() {
        let known = app_commands();
        let mut seen = std::collections::HashSet::new();
        for c in RELAYED.iter().map(|(c, _)| *c).chain(PC_ONLY.iter().map(|(c, _)| *c)) {
            assert!(seen.insert(c), "{c} is listed twice");
            assert!(c.starts_with("hub_") || known.iter().any(|k| k == c), "{c} is not an app command");
        }
    }

    #[test]
    fn unknown_commands_are_denied() {
        for c in ["some_future_command", "", "plugin:process|restart", "plugin:updater|check", "plugin:window|close"] {
            assert_eq!(route(c, ALL), Route::Deny(UNKNOWN), "{c}");
        }
    }

    #[test]
    fn viewing_and_media_need_no_permission() {
        for c in ["weather_current", "media_toggle", "mixer_set_master_volume", "tiles_read", "hub_ha_press"] {
            assert_eq!(route(c, NONE), Route::Relay, "{c}");
            assert!(!needs_grants(c));
        }
    }

    #[test]
    fn keystrokes_and_installs_need_their_own_permission() {
        let shortcuts = Grants { shortcuts: true, content: false };
        let content = Grants { shortcuts: false, content: true };
        for c in ["app_send_hotkey", "app_open_url", "app_copy_text"] {
            assert_eq!(route(c, NONE), Route::Deny(NEEDS_SHORTCUTS), "{c}");
            assert_eq!(route(c, content), Route::Deny(NEEDS_SHORTCUTS), "{c}");
            assert_eq!(route(c, shortcuts), Route::Relay, "{c}");
            assert!(needs_grants(c));
        }
        for c in ["visualizers_write", "marketplace_install", "marketplace_post_comment"] {
            assert_eq!(route(c, NONE), Route::Deny(NEEDS_CONTENT), "{c}");
            assert_eq!(route(c, shortcuts), Route::Deny(NEEDS_CONTENT), "{c}");
            assert_eq!(route(c, content), Route::Relay, "{c}");
            assert!(needs_grants(c));
        }
    }

    #[test]
    fn credentials_accounts_and_staff_tools_are_denied_whatever_is_allowed() {
        for c in [
            "secret_get", "secret_set", "secret_delete", "marketplace_login", "spotify_disconnect",
            "marketplace_moderate", "marketplace_create_invite",
            "browser_tile_open", "browser_tile_go", "browser_tile_sign_out", "set_glass", "set_close_to_tray", "set_tray_state", "set_global_hotkeys", "set_lyrics_policy",
            "app_ready", "prepare_restart", "restore_quietly", "displays_list",
            "tweaks_export", "tweaks_import", "tweaks_backup_create", "tweaks_backups_list",
            "tweaks_backup_read", "tweaks_set_aside_damaged", "tweaks_open_folder", "log_frontend_error",
            "ha_states", "ha_entities", "ha_call_service", "phone_revoke", "phone_relay_reply", "phone_set_grants",
        ] {
            assert!(matches!(route(c, ALL), Route::Deny(_)), "{c} should be denied");
        }
    }

    #[test]
    fn tweaks_are_per_phone() {
        assert_eq!(route("tweaks_load", NONE), Route::TweaksLoad);
        assert_eq!(route("tweaks_save", NONE), Route::TweaksSave);
    }

    #[test]
    fn sandbox_token_is_the_phone_one() {
        assert_eq!(route("sandbox_token", NONE), Route::SandboxToken);
    }

    #[test]
    fn demand_flags_are_merged_not_relayed() {
        assert_eq!(route("set_mixer_active", NONE), Route::Demand(Flag::Mixer));
        assert_eq!(route("set_lyrics_active", NONE), Route::Demand(Flag::Lyrics));
        assert_eq!(route("set_audio_emit_hz", NONE), Route::Demand(Flag::EmitHz));
        assert_eq!(route("set_spectrum_enabled", NONE), Route::Demand(Flag::Spectrum));
    }

    #[test]
    fn relay_channel_is_not_listenable() {
        assert!(may_listen("audio:spectrum"));
        assert!(!may_listen("phone://invoke"));
        assert!(!may_listen("hub://window-visibility"));
        assert!(!may_listen(""));
    }
}
