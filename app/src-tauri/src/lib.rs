//! # Command ACL
//!
//! Every command registered in [`run`]'s `invoke_handler` must also appear in
//! `permissions/app-commands.toml`, which is what makes Tauri's ACL apply to
//! app-defined commands at all (see the long comment at the top of that file).
//! A command missing from it is rejected in *every* context with
//! "Command <name> not allowed by ACL"; a command present in the TOML but no
//! longer registered is dead weight in the allowlist. The test at the bottom of
//! this file pins the two lists together so neither can drift silently.

mod actions;
mod background;
mod audio;
mod audio_ring;
mod audio_loopback;
mod audio_source;
mod audio_spectrum;
/// Core Audio process taps — the macOS counterpart to `audio_loopback`'s
/// WASAPI process loopback.
#[cfg(target_os = "macos")]
mod audio_tap;
mod child_process;
mod claude;
mod discord;
mod discord_rpc;
mod debounce;
mod displays;
mod docker_tile;
mod external_url;
mod foreground;
mod glass;
mod home_assistant;
mod hotkeys;
mod lyrics;
mod lyrics_store;
/// GPU use from the IO registry, for sysmon.rs.
#[cfg(target_os = "macos")]
mod mac_gpu;
/// Now playing via Music and Spotify, for nowplaying.rs.
#[cfg(any(target_os = "macos", test))]
mod mac_media;
mod main_window;
mod market;
mod news;
mod crash_log;
mod mixer;
mod nowplaying;
mod platform;
mod oauth;
mod phone;
mod power;
mod marketplace;
mod presets;
mod presets_cloud;
mod problem_report;
mod recovery;
mod sandbox;
mod secrets;
mod seed;
mod session_store;
mod tiles;
mod visualizers;
mod spotify;
mod supervise;
mod sysmon;
mod eq;
mod temps;
mod tray;
mod tweaks;
mod tweaks_backup;
mod weather;
mod webtiles;
mod webview_policy;
mod webview_recovery;

#[cfg(test)]
mod command_thread_tests;

/// Mirrors the `hub://window-visibility` signal for BACKEND consumers
/// (0.9.6): audio's analysis loop idles while the window is hidden to the
/// tray or minimized, since nothing can display a spectrum. Written only by
/// [`set_window_visible`], so the flag and the event cannot drift apart.
static WINDOW_VISIBLE: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(true);

/// Record whether the main window can be seen, and tell the frontend when that
/// changed. Edge-triggered: repeated calls with the same value emit nothing.
/// Only the signal changes here. The webviews stay as they are, so a browser
/// tile keeps playing audio while the window is minimized.
pub fn set_window_visible<R: tauri::Runtime>(app: &tauri::AppHandle<R>, visible: bool) {
    use tauri::Emitter;
    if WINDOW_VISIBLE.swap(visible, std::sync::atomic::Ordering::Relaxed) != visible {
        let _ = app.emit("hub://window-visibility", visible);
        if visible {
            mixer::desktop_returned();
        }
    }
}

/// What a resize or focus event says about the main window. Win32 calls a
/// minimized window "visible", so both answers are needed. A window that just
/// took focus is on screen whatever the getters say: macOS focuses a window
/// while it is still being restored from the Dock and sends no later event,
/// which would otherwise leave the app asleep. Windows does send one (a resize
/// on both minimize and restore), and there a minimized window can hold focus,
/// so the shortcut is not used.
fn window_on_screen(is_visible: bool, is_minimized: bool, gained_focus: bool, macos: bool) -> bool {
    (macos && gained_focus) || (is_visible && !is_minimized)
}

/// Whether someone at the PC can see the window: it is on screen, and the PC is
/// not locked with its displays asleep (power.rs).
pub fn desktop_visible() -> bool {
    WINDOW_VISIBLE.load(std::sync::atomic::Ordering::Relaxed) && !power::away()
}

/// Whether anything can display live data right now: the desktop window, or
/// a paired phone with an open session (phone/). Background loops that idle
/// while hidden to the tray read this instead of WINDOW_VISIBLE directly.
pub fn window_visible() -> bool {
    desktop_visible() || phone::any_connected()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Before Builder/plugins can create threads or the first browser environment.
    webview_policy::configure();
    tauri::Builder::default()
        // Single-instance must be the FIRST plugin registered so a second
        // launch is intercepted before any other plugin does work. The
        // callback re-surfaces the existing window instead of opening a new one.
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if args.iter().any(|a| a == recovery::SAFE_MODE_ARG) {
                recovery::restart(app, true);
                return;
            }
            // The sign-in entry running late is not somebody asking for the window.
            if !args.iter().any(|a| a == main_window::AUTOSTART_ARG) {
                main_window::surface(app);
            }
        }))
        // DECORATIONS excluded from saved state (0.9.6): the plugin restores
        // whatever the last run had, and every pre-0.9.6 install saved
        // decorated=true — which resurrected the native title bar on top of
        // the integrated one for every UPDATING user, overriding the config.
        // Decorations are a platform decision now (config + macOS setup),
        // never session state.
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(main_window::state_flags())
                .build(),
        )
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![main_window::AUTOSTART_ARG]),
        ))
        .plugin(crash_log::plugin())
        .plugin(recovery::plugin())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        // No capability grants its commands: only hotkeys.rs may register keys.
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        // Serves the scripted-visualizer sandbox document with its own CSP
        // header. Must be registered before `build()`: the protocol table is
        // copied onto each pending webview at creation time
        // (tauri-2.10.3/src/manager/webview.rs::prepare_pending_webview), so a
        // scheme added later is never attached to the main window.
        // See sandbox.rs for why srcdoc could not work in a packaged build.
        .register_uri_scheme_protocol(sandbox::SCHEME, sandbox::handle)
        .invoke_handler(tauri::generate_handler![
            webtiles::browser_tile_open,
            webtiles::browser_tile_go,
            webtiles::browser_tile_sign_out,
            nowplaying::nowplaying_current,
            nowplaying::nowplaying_art,
            nowplaying::media_toggle,
            nowplaying::media_next,
            nowplaying::media_previous,
            nowplaying::media_seek,
            discord::discord_connect,
            discord::discord_cancel_connect,
            discord::discord_disconnect,
            discord::discord_status,
            discord::discord_get_client_id,
            discord_rpc::discord_rpc_status,
            discord_rpc::discord_rpc_set_voice_settings,
            discord_rpc::discord_rpc_set_activity,
            discord_rpc::discord_rpc_get_voice_settings,
            discord_rpc::discord_rpc_leave_voice,
            actions::app_open_url,
            actions::app_copy_text,
            actions::app_send_hotkey,
            market::fetch_stock_quotes,
            news::fetch_news_headlines,
            crash_log::crash_log_path,
            crash_log::log_frontend_error,
            recovery::recovery_status,
            recovery::recovery_restart,
            recovery::recovery_installing_update,
            problem_report::problem_report_info,
            problem_report::problem_report_save,
            market::fetch_tide_predictions,
            market::fetch_tide_stations_near,
            market::fetch_aircraft_states,
            foreground::foreground_get,
            platform::platform_capabilities,
            power::power_state,
            docker_tile::docker_list_containers,
            home_assistant::ha_states,
            home_assistant::ha_entities,
            home_assistant::ha_call_service,
            spotify::spotify_status,
            spotify::spotify_connect,
            spotify::spotify_cancel_connect,
            spotify::spotify_disconnect,
            spotify::spotify_get_client_id,
            spotify::spotify_set_volume,
            spotify::spotify_play,
            spotify::spotify_skip_to_queued,
            spotify::spotify_sync_grid,
            spotify::spotify_queue_add,
            spotify::spotify_search,
            tweaks::tweaks_load,
            tweaks::tweaks_save,
            tweaks::tweaks_export,
            tweaks::tweaks_import,
            tweaks::tweaks_set_aside_damaged,
            tweaks::tweaks_open_folder,
            tweaks_backup::tweaks_backup_create,
            tweaks_backup::tweaks_backups_list,
            tweaks_backup::tweaks_backup_read,
            weather::set_weather_location,
            weather::weather_current,
            weather::weather_refetch,
            lyrics::lyrics_current,
            lyrics::lyrics_retry,
            lyrics::lyrics_clear_saved,
            audio::set_audio_emit_hz,
            audio::set_spectrum_enabled,
            audio::set_waveform_enabled,
            eq::eq_status,
            eq::eq_apply,
            audio::set_stereo_waveform_enabled,
            audio::audio_set_source,
            audio::audio_get_source,
            audio::audio_open_privacy_settings,
            audio_source::audio_sources_list,
            presets::presets_list,
            presets::presets_read,
            presets::presets_market_list,
            presets::presets_market_read,
            presets_cloud::presets_cloud_list,
            presets_cloud::presets_cloud_push,
            presets_cloud::presets_cloud_pull,
            visualizers::visualizers_list,
            visualizers::visualizers_read,
            visualizers::visualizers_write,
            tiles::tiles_list,
            tiles::tiles_read,
            marketplace::marketplace_fetch_index,
            marketplace::marketplace_fetch_index_body,
            marketplace::marketplace_fetch_collections,
            marketplace::marketplace_fetch_creator,
            marketplace::marketplace_register,
            marketplace::marketplace_verify_account,
            marketplace::marketplace_send_link,
            marketplace::marketplace_sends_mail,
            marketplace::marketplace_publish_layout,
            marketplace::marketplace_fetch_layout,
            marketplace::marketplace_follow_status,
            marketplace::marketplace_set_follow,
            marketplace::marketplace_follows_mine,
            marketplace::marketplace_fetch_favourites,
            marketplace::marketplace_set_favourite,
            marketplace::marketplace_fetch_feed,
            marketplace::marketplace_fetch_comments,
            marketplace::marketplace_post_comment,
            marketplace::marketplace_set_block,
            marketplace::marketplace_report,
            marketplace::marketplace_set_avatar,
            marketplace::marketplace_staff_whoami,
            marketplace::marketplace_staff_users,
            marketplace::marketplace_staff_reports,
            marketplace::marketplace_moderate,
            marketplace::marketplace_staff_audit,
            marketplace::marketplace_undo,
            marketplace::marketplace_create_invite,
            marketplace::marketplace_list_invites,
            marketplace::marketplace_notifications,
            marketplace::marketplace_mark_read,
            marketplace::marketplace_delete_comment,
            marketplace::marketplace_fetch_creators,
            marketplace::marketplace_fetch_topics,
            marketplace::marketplace_create_topic,
            marketplace::marketplace_fetch_replies,
            marketplace::marketplace_create_reply,
            marketplace::marketplace_fetch_shouts,
            marketplace::marketplace_post_shout,
            marketplace::marketplace_account_get,
            marketplace::marketplace_claim_handle,
            marketplace::marketplace_account_patch,
            marketplace::marketplace_fetch_reviews,
            marketplace::marketplace_post_review,
            marketplace::marketplace_verify_index_body,
            marketplace::marketplace_fetch_preview,
            marketplace::marketplace_fetch_media,
            marketplace::marketplace_install,
            marketplace::marketplace_uninstall,
            marketplace::broker_fetch,
            marketplace::marketplace_login,
            marketplace::marketplace_logout,
            marketplace::marketplace_session_status,
            marketplace::marketplace_fetch_ratings,
            marketplace::marketplace_rate,
            seed::seed_sync,
            mixer::mixer_set_master_volume,
            mixer::mixer_set_master_mute,
            mixer::mixer_set_session_volume,
            mixer::mixer_set_session_mute,
            mixer::mixer_set_default_output,
            mixer::mixer_refresh,
            mixer::mixer_output_id,
            mixer::set_mixer_active,
            claude::set_claude_active,
            lyrics::set_lyrics_active,
            spotify::set_spotify_active,
            lyrics::set_lyrics_policy,
            background::set_content_editing,
            secrets::secret_get,
            secrets::secret_set,
            secrets::secret_delete,
            tray::set_close_to_tray,
            tray::set_tray_state,
            hotkeys::set_global_hotkeys,
            glass::set_glass,
            main_window::app_ready,
            main_window::prepare_restart,
            main_window::restore_quietly,
            displays::displays_list,
            sandbox::sandbox_token,
            phone::phone_status,
            phone::phone_set_enabled,
            phone::phone_begin_pairing,
            phone::phone_cancel_pairing,
            phone::phone_revoke,
            phone::phone_copy_layout,
            phone::phone_rename,
            phone::phone_open_firewall_settings,
            phone::phone_set_grants,
            phone::phone_set_networks,
            phone::phone_relay_reply,
        ])
        .setup(|app| {
            // Crash legibility (0.9.14): every Rust panic now lands in
            // <app-data>/crash.log with message + location before the
            // default hook runs — Settings → Advanced shows the path.
            crash_log::install(&app.handle().clone());
            // Integrated titlebar (0.9.6): the config ships decorations:false
            // so Windows never flashes a native title bar — the app's own top
            // bar IS the titlebar (drag region + min/max/close controls).
            // macOS keeps its native traffic lights: re-decorate here.
            #[cfg(target_os = "macos")]
            {
                use tauri::Manager;
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.set_decorations(true);
                }
            }
            main_window::setup(app.handle());
            displays::watch(app.handle());
            // Safe mode leaves out the workers that call into Windows media,
            // audio, GPU, power and Discord interfaces. Their commands still answer.
            if !recovery::boot(app.handle()).safe_mode {
                sysmon::spawn(app.handle().clone());
                nowplaying::spawn(app.handle().clone());
                lyrics::spawn(app.handle().clone());
                audio::spawn(app.handle().clone());
                mixer::spawn(app.handle().clone());
                discord_rpc::spawn(app.handle().clone());
                power::spawn(app.handle().clone());
            }
            visualizers::spawn_watcher(app.handle().clone());
            tiles::spawn_watcher(app.handle().clone());
            claude::spawn(app.handle().clone());
            weather::spawn(app.handle().clone());
            discord::spawn(app.handle().clone());
            spotify::spawn(app.handle().clone());
            tray::init(app.handle())?;
            phone::init(app.handle().clone());
            Ok(())
        })
        .on_window_event(|window, event| {
            use tauri::{Manager, WindowEvent};
            if window.label() != "main" {
                return;
            }
            match event {
                WindowEvent::CloseRequested { api, .. } if tray::close_to_tray_enabled() => {
                    api.prevent_close();
                    let _ = window.hide();
                    set_window_visible(window.app_handle(), false);
                    let _ = tauri::Emitter::emit_to(window.app_handle(), "main", "hub://closed-to-tray", ());
                    main_window::save_place(window.app_handle());
                }
                WindowEvent::Moved(_) => main_window::save_place_soon(window.app_handle()),
                WindowEvent::ScaleFactorChanged { .. } => displays::changed(window.app_handle()),
                // Minimize and restore, from the title bar, the taskbar or
                // Win+D. tao has no minimize event; it reports a resize.
                WindowEvent::Resized(_) | WindowEvent::Focused(_) => {
                    if matches!(event, WindowEvent::Resized(_)) {
                        main_window::save_place_soon(window.app_handle());
                    }
                    // Still hidden because it has not been shown yet: the
                    // workers should be fetching what it is about to show.
                    if !main_window::settled() {
                        return;
                    }
                    let visible = window_on_screen(
                        window.is_visible().unwrap_or(true),
                        window.is_minimized().unwrap_or(false),
                        matches!(event, WindowEvent::Focused(true)),
                        cfg!(target_os = "macos"),
                    );
                    set_window_visible(window.app_handle(), visible);
                }
                _ => {}
            }
        })
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|_app, _event| {
            // Dock icon clicked, or the app opened again, while the window is
            // hidden. AppKit only asks; nothing is shown unless we do it.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { has_visible_windows: false, .. } = _event {
                main_window::surface(_app);
            }
        });
}

#[cfg(test)]
mod window_visibility_tests {
    use super::window_on_screen;

    #[test]
    fn minimized_or_hidden_is_off_screen() {
        assert!(window_on_screen(true, false, false, false));
        assert!(!window_on_screen(true, true, false, false), "Win32 calls minimized visible");
        assert!(!window_on_screen(false, false, false, false), "hidden to the tray");
        assert!(!window_on_screen(false, true, false, false), "minimized, then hidden to the tray");
    }

    #[test]
    fn focus_wakes_a_restoring_mac_window_only() {
        assert!(window_on_screen(true, true, true, true));
        assert!(!window_on_screen(true, true, true, false), "a minimized window can hold focus on Windows");
    }
}

#[cfg(test)]
mod acl_tests {
    /// The `invoke_handler` list, read out of this file's own source. There is
    /// no runtime accessor for it — `generate_handler!` expands to a closure —
    /// so the source text is the only place both lists can be compared.
    fn registered_commands() -> Vec<String> {
        let src = include_str!("lib.rs");
        let body = src
            .split_once("tauri::generate_handler![")
            .expect("invoke_handler list present")
            .1
            .split_once(']')
            .expect("invoke_handler list is terminated")
            .0;
        body.lines()
            .map(|l| l.trim().trim_end_matches(',').trim())
            .filter(|l| !l.is_empty() && !l.starts_with("//"))
            .map(|l| l.rsplit("::").next().unwrap().to_string())
            .collect()
    }

    /// The `commands.allow` array of `permissions/app-commands.toml`, likewise
    /// read as text — the crate has no TOML parser and pulling one in as a
    /// dev-dependency for six lines of extraction is not worth it.
    fn allowlisted_commands() -> Vec<String> {
        let src = include_str!("../permissions/app-commands.toml");
        let body = src
            .split_once("commands.allow = [")
            .expect("commands.allow array present")
            .1
            .split_once(']')
            .expect("commands.allow array is terminated")
            .0;
        body.lines()
            .map(str::trim)
            .filter(|l| !l.starts_with('#'))
            .filter_map(|l| l.split('"').nth(1))
            .map(str::to_string)
            .collect()
    }

    /// One entry per **capability**, not per file: `(label, capability object)`.
    ///
    /// Covers every capability file `tauri_build` will parse — the glob it uses
    /// is `./capabilities/**/*`, minus the generated `schemas` folder
    /// (tauri-utils-2.8.3/src/acl/build.rs::parse_capabilities). Read from disk
    /// at test time rather than `include_str!`ed, because the whole point is to
    /// notice a file that did not exist when this test was written.
    fn capability_files() -> Vec<(String, serde_json::Value)> {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities");
        let mut stack = vec![root.clone()];
        let mut out = Vec::new();
        while let Some(dir) = stack.pop() {
            for entry in std::fs::read_dir(&dir).expect("capabilities dir is readable") {
                let path = entry.expect("dir entry").path();
                if path.is_dir() {
                    // tauri-build skips this one; it holds generated schemas.
                    if path.file_name().and_then(|n| n.to_str()) != Some("schemas") {
                        stack.push(path);
                    }
                    continue;
                }
                let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
                // tauri also accepts `json5`/`toml` capabilities. serde_json
                // cannot read those, so fail loudly rather than skip one and
                // report a false all-clear.
                assert!(
                    ext == "json",
                    "capability {} is not JSON; this test would silently ignore it — \
                     convert it or teach capability_files() to parse it",
                    path.display()
                );
                let text = std::fs::read_to_string(&path).expect("read capability");
                let value: serde_json::Value = serde_json::from_str(&text)
                    .unwrap_or_else(|e| panic!("{} is not valid JSON: {e}", path.display()));
                let name = path.strip_prefix(&root).unwrap_or(&path).display().to_string();
                out.extend(normalize_capability_file(&name, value));
            }
        }
        out
    }

    /// Flattens one capability file into its individual capabilities.
    ///
    /// `CapabilityFile` (tauri-utils-2.8.3/src/acl/capability.rs) is an untagged
    /// enum with THREE accepted shapes, all honoured by `tauri_build`:
    ///
    ///   1. a single capability object,
    ///   2. a bare array of capability objects,
    ///   3. a named list, `{"capabilities": [...]}`.
    ///
    /// Handling only shape 1 is not a cosmetic gap. Indexing a non-object
    /// `Value` with a string key hits serde_json's `str::index_into`, which
    /// matches only `Value::Object` and returns `Value::Null` for everything
    /// else — so an array-shaped file yielded an empty permission list, was
    /// silently dropped from the `granting` set, and
    /// `capabilities/second-window.json` written as
    /// `[{"identifier":"second-window","windows":["main"],
    ///    "permissions":["allow-app-commands"]}]`
    /// re-opened the whole hole with both ACL tests still green.
    ///
    /// Anything that is not one of the three shapes panics rather than
    /// returning an empty list: an unrecognised shape must fail this test, not
    /// quietly exempt a file from it.
    fn normalize_capability_file(name: &str, value: serde_json::Value) -> Vec<(String, serde_json::Value)> {
        let list: Vec<serde_json::Value> = match value {
            serde_json::Value::Array(items) => items,
            serde_json::Value::Object(map) => match map.get("capabilities") {
                Some(serde_json::Value::Array(items)) => items.clone(),
                Some(other) => panic!(
                    "{name}: `capabilities` must be an array of capabilities, found {other}"
                ),
                None => vec![serde_json::Value::Object(map)],
            },
            other => panic!(
                "{name}: not a recognised CapabilityFile shape (single object, array, \
                 or {{\"capabilities\": [...]}}), found {other}"
            ),
        };
        let single = list.len() == 1;
        list.into_iter()
            .enumerate()
            .map(|(i, cap)| {
                assert!(
                    cap.is_object(),
                    "{name}[{i}]: a capability must be an object, found {cap}"
                );
                // Label each entry so a failure names the exact capability, not
                // just the file it came from.
                let label = if single {
                    name.to_string()
                } else {
                    format!("{name}[{i}]")
                };
                (label, cap)
            })
            .collect()
    }

    /// The permission identifiers a capability grants. An identifier with no
    /// `prefix:` targets `APP_ACL_KEY`, i.e. this app's own commands
    /// (tauri-utils `Identifier::get_prefix` / `resolved.rs`'s `APP_ACL_KEY`
    /// arm); anything with a prefix is a plugin and not our concern here.
    ///
    /// `cap` is guaranteed to be an object by `normalize_capability_file`, so
    /// the indexing below cannot silently degrade to `Value::Null` the way it
    /// did when a whole file was passed in.
    fn app_permission_ids(cap: &serde_json::Value) -> Vec<String> {
        let permissions = cap["permissions"].as_array().unwrap_or_else(|| {
            panic!(
                "capability {} has no `permissions` array; tauri requires one, and \
                 treating it as \"grants nothing\" would exempt it from this test",
                cap["identifier"]
            )
        });
        permissions
            .iter()
            .filter_map(|p| {
                // A capability entry is either a bare identifier string or an
                // object that extends the scope of one.
                p.as_str()
                    .or_else(|| p.get("identifier").and_then(|i| i.as_str()))
            })
            .filter(|id| !id.contains(':'))
            .map(str::to_string)
            .collect()
    }

    #[test]
    fn every_registered_command_is_in_the_app_acl_manifest() {
        let registered = registered_commands();
        assert!(
            registered.len() > 40,
            "extraction is broken, not the allowlist: parsed only {} commands",
            registered.len()
        );
        let allowed = allowlisted_commands();
        // Same sanity check on the other side. `split_once(']')` truncates on
        // the first `]` in the array — a future inline comment containing one
        // would silently shorten this list, and a truncated list passes the
        // `missing` assert below before it fails the `stale` one.
        assert!(
            allowed.len() > 40,
            "TOML extraction is broken, not the handler list: parsed only {} commands",
            allowed.len()
        );

        let missing: Vec<_> = registered
            .iter()
            .filter(|c| !allowed.contains(c))
            .collect();
        assert!(
            missing.is_empty(),
            "registered but not allowlisted in permissions/app-commands.toml — \
             these would be rejected everywhere as \"not allowed by ACL\": {missing:?}"
        );

        let stale: Vec<_> = allowed
            .iter()
            .filter(|c| !registered.contains(c))
            .collect();
        assert!(
            stale.is_empty(),
            "allowlisted but no longer registered in invoke_handler: {stale:?}"
        );
    }

    #[test]
    fn the_app_acl_manifest_is_scoped_to_the_main_webview_only() {
        // The manifest alone only turns enforcement ON. What actually keeps a
        // remote page in the `browser-tile` child webview out is the capability:
        // `webviews` (not `windows`, which `resolve_access` treats as an OR and
        // which would re-admit every webview of the main window) plus a local-
        // only execution context (no `remote` block).
        //
        // Checking `capabilities/app-commands.json` alone is NOT enough, which
        // is why this walks the whole directory. `resolve_access` UNIONS the
        // resolved commands across every capability
        // (tauri-utils `Resolved::resolve` pushes one `ResolvedCommand` per
        // capability into the same `allowed_commands` entry, and
        // `resolve_access` returns a match if *any* of them matches). So a
        // future `capabilities/second-window.json` that copies `default.json`'s
        // `{"windows": ["main"], "permissions": ["allow-app-commands"]}` shape
        // re-opens exactly the hole this whole change closed, while a test that
        // only reads app-commands.json still passes.
        let caps = capability_files();
        assert!(
            !caps.is_empty(),
            "extraction is broken, not the capabilities: found no capability files"
        );

        let granting: Vec<_> = caps
            .iter()
            .filter(|(_, cap)| !app_permission_ids(cap).is_empty())
            .collect();
        let names: Vec<&str> = granting.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(
            granting.len(),
            1,
            "app commands must be granted by exactly ONE capability so this test can \
             reason about the whole grant; found {names:?}"
        );

        let (name, cap) = granting[0];
        assert_eq!(
            app_permission_ids(cap),
            vec!["allow-app-commands".to_string()],
            "{name} grants an app permission other than the one the manifest defines"
        );
        assert_eq!(
            cap["webviews"],
            serde_json::json!(["main"]),
            "{name} must be webview-scoped"
        );
        assert!(
            cap.get("windows").is_none(),
            "{name}: a `windows` entry would also match the browser-tile child webview, \
             because resolve_access matches windows OR webviews"
        );
        assert_eq!(cap["local"], serde_json::json!(true), "{name}");
        assert!(
            cap.get("remote").is_none(),
            "{name}: granting a remote origin would undo the whole fix"
        );
    }
}
