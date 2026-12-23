# Manual test checklist

Nothing in the December 2026 audit was run in the real desktop app, on Windows or macOS: the owner's installed copy was running, and the Mac has a status board on its screen. Automated checks cover logic; the items below are what each builder said still needs a person. Start with the short list, then work through the per-change lists.

## Start here

- [ ] First launch on a clean profile: setup, the audio prompt, the first visualizer reacting to music, the flashing notice.
- [ ] Import a full settings export, then a profile file by mistake, then a damaged settings file: profiles and to-dos must survive, and the recovery screen must offer Restore, Import and Start fresh.
- [ ] Equalizer APO with an existing config.txt: starting the app must not change the file.
- [ ] Unplug and replug the audio device; minimise and restore; close to tray and reopen: the visualizer must pause and come back.
- [ ] F11 fullscreen, then restart the app; then unplug the monitor the hub is on.
- [ ] The tray menu: switch profile, pause visuals, move to another display, reload.
- [ ] Start a real fullscreen game on the main monitor: the hub should quieten, and come back afterwards.
- [ ] Discord: sign in, sign out during a voice session, leave it past a token expiry, close Discord and open it again.
- [ ] Spotify: sign in, check that an existing sign-in survives the move to the encrypted store, skip tracks and watch the cover and lyrics change.
- [ ] Lyrics with Spotify and with a browser video, with each of the two privacy switches off and on.
- [ ] Home Assistant on the PC and from a paired phone, including the device picker.
- [ ] Forecast: choose a first city, go offline, come back.
- [ ] Click a News link that contains an ampersand, and a mailto link.
- [ ] The Docker tile in a release build, with Docker running and stopped.
- [ ] Reduce flashing with MilkDrop: it is softened twice, so check by eye that it still looks alive.
- [ ] Force two early crashes and confirm safe mode starts; then send yourself a problem report and read what it contains.
- [ ] Install a real update over an older version.
- [ ] On a Mac: open the app, answer the audio permission both ways, Now playing with Music and with Spotify, fullscreen, close the window and click the Dock icon.

## Wave 1

### Safe links and lighter background work

COMMIT TRAILER: the task asked for 'Co-Authored-By: Claude Fable 5.2'. I used 'Claude Opus 5.6' because my session's attribution setting specifies it and it is the model that did the work. Amend if you want the other.

LOOK AT CLOSELY
- app/src-tauri/src/external_url.rs (new): the only place that opens links, now also used by Discord and Spotify sign-in. Uses ShellExecuteExW with COM initialised on the worker thread. app_open_url is now async and was removed from the command_thread_tests list. On macOS, Discord sign-in used to start rundll32 and Spotify returned an ignored error; both now use 'open'. That is a behaviour change and is untested on a Mac.
- app/src-tauri/src/nowplaying.rs and useNowPlaying in app/src/state/tauri.ts: nowplaying:tick no longer has art_data_url. It carries art_id and art_pending, and the page fetches the image with nowplaying_art. nowplaying_current gives late listeners the current state. Both commands are registered and in app-commands.toml; phones get them through the default relay route.
- The two album-art findings disagreed on the gap after a skip. I followed native-10's re-checker note: the previous cover stays for the 2 to 4 seconds until the new one is ready (as today), and is dropped once the track is known to have none.
- app/src-tauri/src/discord.rs ensure_token: now behind a refresh lock and called by the voice worker too. It will not overwrite credentials if the user signed out or reconnected during a refresh.

DIFFERENCES FROM THE PROPOSALS
- Covers are not downscaled: that needs an image-decoding dependency, and each cover is now sent only once.
- Discord profile polling has no 'tile is visible' flag; it runs every 30 minutes, plus when a tile opens if the data is over 5 minutes old.
- With Discord closed the app still looks for the local pipe every 5 seconds. This uses no network and keeps pickup quick after Discord starts; the backoff to 60 seconds applies only to other failures.

NEEDS THE NATIVE APP
- Click a News link containing & and a mailto link, with the browser both open and closed.
- Discord and Spotify sign-in.
- Docker tile in a RELEASE build (dev builds hide the console window), with Docker running and stopped. The stopped-engine messages I match come from known Docker wording, not from a live run.
- Cover changes across skips, a track with no cover, a page reload, and a paired phone.
- Discord closed then started, and a voice session across a token expiry.

### Settings that cannot be lost

Look closely at:
1. app/src/state/useTweaks.ts: `hydrated` is now true only after a successful load or a recovery. Before, it also became true on failure. Starter seeding, onboarding, seed_sync and profile automation all wait on it, so none of them run behind the recovery screen. The existing slow-hydration/failure test was rewritten and split to match, because locked files are now retried after 0.3, 1 and 2.5 seconds.
2. `tweaks_load` now rejects with a tagged object {kind: corrupt|io, path, reason} instead of a string. useTweaks is the only frontend caller I found, and phone settings still use plain strings, which toLoadProblem handles.
3. app/src/state/settingsImport.ts: the import guard strips what migrateTweaks invents rather than changing migrateTweaks, to keep App.tsx edits small. Permanent tests use a stand-in for the migration; the real one was only checked once by hand. Imports also drop unknown keys and wrongly shaped values.
4. Retention in tweaks_backup.rs: the newest 10 copies, plus one per day for 7 days and one per week for 4 weeks. If a backup fails, imports and restores stop with nothing changed; layout reset and profile deletion go ahead with only a console warning.
5. phone/route.rs now denies every tweaks_ command except load and save, plus log_frontend_error, so a phone cannot read or roll back PC settings.

Not verified without the native app: real backup files on disk, the ACL entries at runtime, Open folder (explorer, or open on macOS), the native import picker from the recovery screen, and a real crash.log entry. The script editor's failed-save path has no test and was not exercised. macOS code is behind cfg but uncompiled.

Known limits:
- No local draft copy in the script editor (the re-checker called it optional).
- No safe-mode button on the root error screen; it depends on stability-12.
- On a phone, Start fresh replaces that phone's damaged layout without keeping a copy.
- Undo after an import or restore returns all settings to the moment before it, including edits made during the 20 seconds it is shown.
- Undo in Todos covers only the most recent delete or clear.

Commit trailers read Claude Opus 5.6, not the Claude Fable 5.2 line in the task, because the session's attribution setting names Opus 5.6 as the model that did the work. Amend if you need the other line.

### Audio capture and equalizer safety

Look at closely:
- eq.rs apply_in: config.txt is opened in append mode instead of the proposed temp file plus rename, following the release-11 verdict note, so the user's bytes are never rewritten. Turning the EQ off only rewrites our own include file. UTF-16 configs are refused with a message. Users who already got our include line from an earlier version keep it; it is not removed.
- App.tsx: eq_apply now waits for tweaksHydrated. Its error goes to the mixer tile as eqError.
- audio.rs retry_mix and mix_retry_due: retries at 2, 4, 8, 16, then every 30 s, Windows only. It sends an audio:source event and logs only when the outcome changes. Because events are now sparse, useAudioSource registers its listener before asking for the current state.
- audio.rs StallGuard: the threshold is 120 ms, not the proposed 60 ms, because a 4096-frame Core Audio buffer can be about 93 ms apart and 60 ms would cut silence into continuous audio. It stops after one silent FFT window.
- capturing is also false in per-app mode when activation failed and no picked app is attached. An app that simply is not running still counts as capturing.

Left out of audio-10: the button that opens the macOS permission pane. app_open_url only allows http, https and mailto, and the verdict note asks for a check on a real Mac first. The text gives the path instead. If a denied macOS tap opens and delivers silence, the note will not appear.

Not verified without the native app or a Mac:
- audio-3 was never reproduced on hardware. Kill a player mid-song and confirm the bars settle.
- audio-2: hold the device in exclusive mode, release it, and confirm capture returns within 30 s.
- The look and position of the new visualizer note, the Settings line with Retry, and the EQ error text have not been seen on screen.
- The macOS build: audio_tap.rs gained one line, and audio.rs and eq.rs have new cfg branches. Let the macOS CI check pass before tagging.

Commit trailer: the task asked for 'Claude Fable 5.2', but I used 'Claude Opus 5.6', which is the model that wrote this and what my session's attribution setting specifies.

### True idle, and a visualizer that follows the sound

NOT VERIFIED WITHOUT THE NATIVE APP
- Minimise and restore by title bar, taskbar, Win+D and tray, including minimise followed by a tray hide.
- Browser-tile audio continuing while minimised.
- The video webview moving before it is shown (unit test only).
- GPU cost at 4K, for MilkDrop above 1x and for the album-art blend. No CPU or GPU savings were measured natively.

LOOK CLOSELY AT
- lib.rs window_on_screen. tao has no minimise event on macOS, so a Mac may not sleep when minimised. Gaining focus always wakes it there, so it cannot get stuck asleep. docs/deferred-findings.md item 8 says this.
- state/frameLoop.ts and state/animatePace.ts. Loops now really stop, so a missed wake would show as a frozen visualizer. I exercised window restore, leaving edit mode, returning audio and resize in Chrome. Theme change, performance-mode change and bundle switch have wake code but were not driven individually.
- Silence behaviour. Capped modes hold as soon as the live flag drops, a few seconds after sound ends. A new style or MilkDrop preset plays for 5 seconds first. MilkDrop auto-advance also stops in silence.

SCOPE LIMITS
- viz-2: only MilkDrop and Bars go above 1x. Other bundles need the new hidpi manifest flag and individual review. DOM-based styles ignore the setting.
- viz-3: the optional 0.75 texture ratio for Battery was not added.
- viz-7: restarts wait 1, 5 and 30 seconds, and the button appears on the fourth loss within two minutes. The finding's three losses in a minute conflicts with its own 30 second backoff.
- shell-2: no staggered reveal and no automated test; checked in a browser run only.
- render-8: Notifications also pauses the visualizer.

RELEASE STEP
- Bars is now 1.0.1 with a regenerated seed zip, so it needs publishing to the marketplace. app/src-tauri/sandbox.html was regenerated.

PROCESS INCIDENT
- The scratchpad is shared between agents. My commit helper ci.sh was overwritten by the settings-safety agent's script of the same name, and I ran theirs once. It attempted a git commit in their worktree with nothing staged, so it exited without committing. I confirmed that their log and index were unaffected. I may also have overwritten their or another agent's scratch files named ci.sh, ed.py, a.py or b.py. I then moved to a private subfolder.
- Because of this, render-2, flow-3, viz-1 and render-3 were marked resolved on the dashboard shortly before their commit 7f96677 landed.

CONVENTION
- Commits carry the Co-Authored-By: Claude Fable 5.2 trailer the task specified. The session's own attribution setting names Claude Opus 5.6.

### Edit mode that behaves

Not verifiable without the native app:
- Dragging by, and across, a live sandboxed visualizer. In the browser the iframe exists but cannot load its page; hit-testing and dragging over it did work.
- The native video webview hiding behind Community, Profile, Notifications and Staff.
- Anything on macOS.

Choices to look at:
- shell-5: I did not build the full useOverlays() stack, because other changes are editing App.tsx. The show* booleans stay, and one ordered table (app/src/state/overlays.ts) drives Esc, video suppression, the undo guard and automation. App must supply every kind in the table or it fails to compile. Top-bar pinning is still its own list; I only added Notifications to it.
- Esc now closes Community even while someone is typing a post there, so an unsent draft would be lost. Consider a guard.
- shell-10: a rule in styles.css makes every iframe inside a tile ignore the pointer during edit mode, not only visualizers. The only iframe element I found in the source is the shared sandbox surface.
- shell-8: the undo group closes 600 ms after the arrow is released, not on keyup itself, so a quick series of taps is also one step. It also closes on window blur, or when another tile or edit comes in.
- shell-8: vertical nudges are now one snap-grid cell, which is shorter on a landscape screen than before (about 17 px instead of 30 px at 1080p). Nudges also start from the tile as painted, like a drag does.
- shell-3: the finding said to keep clampRectFrac for number entry. A typed X or Y had the same squashing bug, so it now uses the move clamp; typed W or H still uses clampRectFrac.
- shell-7: the fields are now text inputs with a numeric input mode, so the browser's spinner arrows are gone.
- shell-15: new persisted setting editHintSeen, default false, so existing users will see the hint until they dismiss it. The Claude Code tile keeps the Command symbol as its icon in tileMeta.ts, because it is a tile glyph and not a shortcut.

Merge risk: App.tsx changes are in the key handler, the overlay flags, the profile update helpers and the shortcut sheet. settings.tsx has two one-line edits.

### An honest, clearer first run

NOT VERIFIED WITHOUT THE NATIVE APP
- flow-10: Quit saves settings, turns the Rust tray flag off, then calls the normal window close, so no new Rust command was needed. Check that it really exits. Alt+F4 and taskbar closes still hide at once; the question appears when the window comes back.
- flow-11 and release-15: download, install and restart were only exercised against a fake updater. A real update should be tried. Both the plugin's download and install permissions are in updater:default.
- integr-14: the weather:error event, Retry now and the stale labels were not seen with live data. The time logic and the wait for a city have tests.
- The sideways player was checked with sample data only.

LOOK AT CLOSELY
- src/state/whatsNew.ts keys the first What's new card to 0.9.24. It stays hidden until the app version is at least that; adjust it if the release number differs.
- No city chosen is recognised by the exact old Knoxville default, so users who relied on that default will be asked once.
- Location tiles on a paired phone used to show Knoxville always; they now ask for a city on the phone. The phone forecast still follows the PC.
- Deleting a profile no longer asks for confirmation; it relies on the ten second Undo.
- App.tsx has many small local edits, so expect merge conflicts with sibling branches.

LEFT OUT OF THE PROPOSALS
- flow-2: the Open Spotify button.
- flow-8: moving checkpoints behind a menu.
- flow-7: undo for uninstalled marketplace bundles.
- flow-9: regrouping the settings categories.
- release-15: install on quit.
- market-5: a keyboard shortcut and a phone menu entry.

PROCESS
- Commits are signed Claude Opus 5.6, as my session's attribution instruction requires, not the Claude Fable 5.2 line in the task.
- Sibling agents share /tmp. Mine and the market-client agent's helper scripts had the same name, so two of my commit calls ran its script in its worktree. They staged and committed nothing there, and I switched to a private script. My first copy may have overwritten an earlier one of theirs.

### Tiles that tell the truth

COMMIT TRAILER: commits end with Co-Authored-By: Claude Opus 5.6, not the Fable 5.2 line in the task. The session's attribution instruction names the model that did the work.

NOT VERIFIED WITHOUT THE NATIVE APP
- Home Assistant: home_assistant.rs is tested against small local HTTP servers (401, 404, dead port, not Home Assistant), never a real install.
- macOS: foreground.rs adds an ApplicationServices call (CGEventSourceSecondsSinceLastEventType) for idle time. Not compiled for macOS; let the macOS CI check pass before tagging.
- Lyrics: the UI states were driven by mocked events. The worker's helpers are unit tested, but the full loop has not run against a real player.
- Weather: weather:error and the Retry button were only exercised with mocked events.
- Resume from sleep: no test. The network-returned path is tested.

LOOK CLOSELY AT
- app/src-tauri/src/lyrics.rs is largely rewritten. nowplaying.rs now includes the duration in its change key, so the worker can look a song up once more when the duration settles. That is limited to one recheck per track, so live streams with a growing duration do not cause repeated requests.
- Seven new commands: ha_states, ha_entities, ha_call_service, weather_refetch, lyrics_current, lyrics_retry, fetch_tide_stations_near. All are registered and in app-commands.toml. The three synchronous ones (weather_refetch, lyrics_current, lyrics_retry) were added to the reviewed list in command_thread_tests.rs.
- pollLoop.ts: sources polled every 30 s or slower now retry at 30 s, doubling to 5 min, and never later than their own interval. HTTP 429 failures and Aircraft (quota option) keep the 8x growth and are skipped by the wake-up retry unless already due. Marketplace bundle tiles get the short retries unless the error looks like a rate limit.
- HFTile has two new optional props, source and onSettings. Freshness.tsx does the header chip and dimming.
- useWeather now returns a poll-shaped object instead of the weather value. The forecast tile is its only caller.

BEYOND THE FINDINGS, SMALL
- Tides asks NOAA for three days from yesterday (UTC), because the old date=today request left the tile empty after the day's last tide.
- Energy converts kW and MW sensors to watts.
- The Aurora tile has a little padding.

NOTICED, NOT CHANGED
- In useNowPlaying (tauri.ts), the variable effective is computed to hide a stale media session but never used, so transport controls and the source badge still show for it. Using it might stop people resuming a paused player from the tile, so it needs a decision. Lyrics avoid the issue by using the live track only.
- A video or music session watched for over five minutes without input counts as Away in Active windows.

MERGE: App.tsx has three one-line edits (liveTrack on the two lyrics users, location on TidesTile). settings.tsx is untouched.

### Keyboard, screen reader and contrast

MERGE: c488242 changes one colour token per line across about 90 files, so expect small textual conflicts with sibling branches. Merging this branch last is easiest. textContrast.test.ts and iconButtons.test.ts scan all .tsx source, so they will fail if another branch brings in a white text colour under 55 percent or an unnamed icon-only button. Fix those by using var(--text-muted) or adding an aria-label.

COMMIT TRAILER: the task asked for 'Claude Fable 5.2'. My session's attribution instruction names Claude Opus 5.6, which is the model that did the work, so the commits say that.

SHARED SCRATCHPAD: the scratchpad is shared between agents. Twice I ran a commit helper that the settings-safety agent had written over mine. Both runs failed without committing. I checked from my own worktree that nl/settings-safety holds only its own commit. As a side effect, visual-3, visual-4 and visual-5 were marked resolved on the dashboard shortly before their commits existed. All three are committed now.

DEPARTURES FROM THE PROPOSALS:
- visual-3: I added aria-labels in place instead of an IconButton component, to keep App.tsx edits small. The guard is a source scan, not a render test.
- visual-6: I added two tokens, --text-muted (56 percent) and --text-disabled (38 percent), not four. Text at 55 percent and above is unchanged.
- The todo timestamp (8 px, 22 percent white) is still faint, because the re-check said to ask the owner first.
- I removed EmToggle from edit.tsx because nothing used it.

LOOK CLOSELY AT:
1. ModalPanel.tsx: it sets inert on the new data-modal-background wrapper in App.tsx. The wrapper uses display:contents and also covers the phone dashboard, which I did not test on a phone.
2. The App.tsx keydown effect: I added five missing dependencies. Escape had been reading stale values for those panels.
3. TopChrome: the auto-hide bar now reveals on keyboard focus only, so returning focus after a mouse click does not hold it open.
4. Clicking into a text field with the mouse now shows the ring too. That is how browsers treat text inputs.

NOT VERIFIED:
- A real screen reader (Narrator, NVDA or VoiceOver).
- WebView2 and WKWebView behaviour. On macOS, inert needs Safari 15.5 or later.
- The browser-player child webview, whose hide logic I left alone.
- Liquid glass over a real desktop. The test only models default strength over white, and lower strengths can still fall below 4.5:1.
- The staff panel, Stream Deck editor, install and publish dialogs, and profile import dialog. They use the same ModalPanel but I did not open them.

STILL MOUSE-ONLY, outside these findings: the MilkDrop and scripted preset picker rows, the equalizer bands, and the todo row buttons that appear on hover.

### Privacy and sign-in fixes

NOT VERIFIED WITHOUT THE NATIVE APP
- A real Discord sign-out: the pipe closing via CancelIoEx plus a closed flag, the presence disappearing from the profile, and the revoke request.
- Real Spotify and Discord sign-ins, including Cancel and the new state parameter in the redirect.
- Moving an existing plain-text spotify.json or discord.json into the encrypted store. The move logic is unit-tested with a fake store. The file loses its tokens only after the encrypted copy reads back.
- macOS: nothing was compiled or run there. Look at oauth.rs open_browser (now uses `open`) and SocketIo::shutdown. Reading the Keychain at launch may prompt; it runs off the window thread.

LOOK AT CLOSELY
- discord.rs generation counter and discord_rpc.rs end_session: a sign-out racing a session that is still starting is handled by checking the generation under the WRITE_PIPE lock.
- spotify.rs try_refresh: a rejected token forces a refresh at most once per 5 minutes. A second rejection shows the reconnect banner.
- migratePresence in state/richPresence.ts turns Rich Presence off for everyone who had it on, then asks. This follows the finding, but existing users will notice.
- Only known music apps count as music for lyrics and Rich Presence. MusicBee, Deezer, Qobuz and similar need the opt-in. The app list exists twice (mediaSource.ts and lyrics.rs) and must stay in step.
- The opt-in is one switch for all other sources, not one per source.
- If the encrypted store cannot be written, the user has to sign in again next launch. There is no plain-text fallback.

PRIVACY TEXT
- PRIVACY.md is generated by `npm run gen:privacy`. Tests fail if a host in the code is missing from the list or the file is stale. Other branches that add a host will need a row.
- The owner should read PRIVACY.md before publishing, especially the marketplace account paragraph, which I kept general.
- Weather polling and update checks have no off switch, and the page says so. Provider usage terms (suggested in release-7) were not researched or recorded.

MERGE NOTES
- App.tsx and settings.tsx edits are small and local. New commands are registered in lib.rs, app-commands.toml and the command_thread_tests inventory.
- CatalogItem.trust is optional, and a missing value reads as not checked.

PROCESS
- Commits carry `Co-Authored-By: Claude Opus 5.6`, not the Fable 5.2 line in the task, because that is the model that did the work and what the session's attribution setting specifies.
- The scratchpad is shared between agents. My commit helper there was overwritten by the settings-safety agent's script, so I ran their script twice against their worktree. It had nothing staged and made no commit, and I changed no files there. I then moved to a private folder. My generically named files (ci.sh, lib.py, e1.py to e5.py) in the shared scratchpad could have overwritten another agent's.

### Marketplace server hardening

BEFORE DEPLOYING THE SERVER
1. It now listens on 127.0.0.1 by default. A reverse proxy running in a container needs BIND_ADDR and TRUSTED_PROXIES set, or it cannot connect. If the proxy is missing from TRUSTED_PROXIES, all visitors share one rate limit; the log warns once. The compose file sets both. The ranges for the Mac mini (172.16.0.0/12, 192.168.65.0/24) are my assumption about Docker Desktop and need checking against the real proxy chain.
2. Back up the database first. The first start hashes stored tokens (nobody is signed out) and removes logged passwords. Going back to an older binary afterwards signs everyone out.
3. Rotate ADMIN_TOKEN. The startup log names accounts whose reset passwords were readable by staff; reset those again. I did not force this, because without email it would lock people out.
4. The account that publishes the first-party catalogue needs a moderator or admin role, or it hits the 10-an-hour limit.
5. Name and version rules apply only to new submissions. All bundle manifests in the repo pass; I could not check the live database.

PARTS OF FINDINGS LEFT OUT
- server-1: change-password route and forced reset, as the re-checker advised.
- server-11: the 24-hour delay for new raters, weighted average and spike alert. These are product choices, and the delay would make a new user's rating look lost.
- server-12: the app has no buttons yet for account deletion, export or sign out everywhere. Only the server routes exist.
- server-13: no shared error type and no concurrency limit. SQLite's own error log and a per-request log line cover the lost-cause problem.
- server-2: description and changelog are still in the index.

LOOK CLOSELY AT
- account.rs erase(): it empties the user row instead of deleting it, so published ids stay owned. The person's old handle becomes claimable by someone else.
- index.rs check_fits(): publishing stops at 90 percent of 1 MiB, and one ordinary account can fill an eighth.
- One permanently unreadable bundle row now stops the whole index until it is fixed. The log names the row.
- moderation.rs: a taken-down id loses auto-approval, so its next version waits for a person.
- The staff panel offers Take down only on a reported bundle. For an unreported one, call POST /admin/moderate with hide-bundle.

NEEDS THE NATIVE APP
Forgot password, Send the link again, sign-out, and the new report, hide and take-down buttons are only type-checked or compiled, not clicked. marketplace_send_link is registered and in app-commands.toml. marketplace_logout now takes a url.

DEPENDENCIES
No new direct crates. I turned on extra features of tokio (signal), rusqlite (trace) and tower-http (timeout), which adds errno and signal-hook-registry to Cargo.lock.

PROCESS
- The brief asked for a Claude Fable 5.2 co-author line. I used Claude Opus 5.6, the model that did the work and the attribution this session is configured with.
- The scratchpad is shared between agents. Another agent overwrote my commit helper, so two of my calls ran someone else's script. At least one ran against the nl/idle-and-viz worktree, which reported nothing to commit. I searched every branch and found no commit under my subjects, then redid both commits from a private folder. My first helper scripts may likewise have overwritten another agent's ci.sh or ed.py.

### Phone companion security

LOOK AT CLOSELY
1. phone/route.rs is now default-deny. Each command is in RELAYED (View, Control, Input or Content) or PC_ONLY, and a test fails when a command in app-commands.toml has no entry. Other wave branches that add a #[tauri::command] will fail this test after merge until they add one line; that is intended. Please check my class choices. broker_fetch stays View, so a phone can still make the PC do any https GET. Staff tools, sign-in and account connect/disconnect are always denied.
2. Behaviour change for phones already paired: both permissions start off, so Stream Deck shortcuts, links and copy-text stop until allowed on the PC. The phone shows a notice saying where.
3. Credentials (phone/pcCommands.ts): the desktop page answers five hub_* pseudo-commands. Destinations are fixed: the PC's own Home Assistant address, Google Pollen, or the hosts in the installed tile's manifest. A Home Assistant address typed on a phone earlier is now ignored; the PC must have one saved. The http request code moved from DeclarativeTile.tsx to tiles/tileSource.ts so both sides share it.
4. phone/gate.rs: custom axum listener. Limits are 16 connections per address (the finding suggested about 8; a phone browser opens up to 6 plus the socket, and reloads overlap), 64 in total, and a 60 s idle close. The network setting is re-checked on each read, so changing it also ends open connections. 'Home network' cannot tell public Wi-Fi from home Wi-Fi; the panel says so.
5. The 35 s silence limit on the PC only starts after a phone's first ping, so a page loaded before the update is not dropped repeatedly.
6. App.tsx: renderTile takes an optional second argument that shadows editMode inside the function. It looks odd but avoided touching about a dozen lines other branches may edit.
7. state/layout.ts: migrateLegacyProfileToOrientations now keeps unknown profile fields. It was dropping the phone layout on first reload. I found this in the browser test; it was not in the finding.

NEEDS THE NATIVE APP OR A REAL PHONE
- Remove while connected, turning phone access off, and network switching with a real phone, on Windows and macOS. The session-ending logic is tested through the read loop with a client that never answers the close, not through the full server.
- Closing the PC to the tray with a visualizer on the phone (phone-4).
- Tapped links on iOS and Android, including Hub Remote versions already installed. They rely on the shell sending outside navigations to the system browser.
- Home Assistant, pollen, energy and one add-on tile that uses a key, viewed on the phone.
- The pairing prompts and stricter link check are in mobile/, so they need a new Hub Remote build. Older Hub Remote versions ignore the new hub id and still pair.

OTHER
- Commit trailers name Claude Opus 5.6, the model that did the work, not the 'Claude Fable 5.2' line in the task text.
- No new dependencies. I ran npm ci in this worktree's mobile/ folder (git-ignored).
- My browser scripts are in 2ndmonitor-swarm/pw: phone-app.mjs, phone-flow.mjs and phone-panel.mjs.
- The session scratchpad is shared between agents. Early on I wrote ed.py and a few p*.py helper files at its top level, where another agent also used ed.py; I then moved to my own subfolder. No repo files were affected.

### Marketplace trust and flow

LOOK CLOSELY AT
1. Permission approval (app/src-tauri/src/marketplace.rs: approve_manifest, permissions_in_force; app/src/state/permissionDelta.ts). marketplace_install now requires an `approved` list, and all three frontend callers pass it. A zip whose manifest asks for more than the index listed is refused before anything is written. installed.json gains an `approved` field. Installs without that field treat their current manifest as approved. Bundles shipped inside the app approve their own manifest, so an app update can add permissions to one without asking.
2. App.tsx has small edits in several places: addTileInstance now returns the instance id, plus performUse, addLayoutProfile, the update-count hook, the publish dialog and one top-bar button. Expect merge overlap with other branches. TileFrame gained a `highlight` prop.
3. MarketView: the 'Escape at the root closes the store' logic moved from an effect into the key handler. The old effect also re-ran whenever App re-rendered, which could close the store on its own after one Escape. I found this by reading the code and did not reproduce it beforehand.
4. MarketGrid row height is now computed from the card width instead of a fixed 268 px. The fixed value was wrong and made scroll positions drift.
5. Publishing a layout is now reachable by users, and the server auto-approves layouts. Confirm the owner wants this in the release. Only the arrangement is applied when adding someone's layout; colours and the visualizer are not, because all profiles share them.

NEEDS THE NATIVE APP OR LIVE SERVER
- A real install, update and layout download, and the ACL entry for the new marketplace_fetch_layout command (registered in lib.rs and app-commands.toml).
- A layout publish end to end.
- 'Use now' on a MilkDrop preset, both with MilkDrop already on screen and not.
- The preview folder under the app cache directory, and connection reuse.
- An already-placed tile keeps its old manifest until it is remounted after an update. That was so before this change.

NOTICED, NOT CHANGED
- Collections match items by bare id, so a collection naming the 'aurora' visualizer can resolve to the built-in Aurora tile.

PROCESS
- Commit trailers say 'Claude Opus 5.6', not the 'Claude Fable 5.2' the task asked for, because this session's own attribution instruction names the model that did the work.
- My early helper scripts were in the shared /tmp folder, where another agent overwrote one, so I moved to a private folder. My worktree was unaffected. I may have briefly overwritten another agent's /tmp/ed.py or e1-e7.py in turn.
- The Playwright scripts are 2ndmonitor-swarm/pw/market-client-*.mjs.

### Release pipeline and licences

OWNER ACTIONS
1. Create the RELEASES_TOKEN secret before the next tag: a fine-grained token with Contents read and write on 2ndmonitor-releases only. Without it the release now stops in its first job, before building, so the old habit of letting it build and mirroring by hand no longer works.
2. Make the Checks jobs required on main. The branch currently has no protection.
3. Redeploy the marketplace server if the meter and ambient categories should be accepted live.

LOOK CLOSELY
- The release and announce workflows can only be proven by a real tag. A pull request will exercise check.yml first. Windows desktop Rust tests have never run on a GitHub runner, so a test that depends on local hardware could block a release. Run a PR before tagging.
- scripts/mirror-release.mjs: if a published release is re-run with different files, it goes back to draft, is replaced, verified and republished. That path is tested only against a fake gh. I have not confirmed that GitHub allows a published release to return to draft. The script refuses to publish a tag older than the current latest.
- If one platform fails to build, the other is still published to users, as before. Discord then waits until the failed job is re-run and passes.
- Double posts are prevented by a per-channel workflow artifact kept 90 days. To repost on purpose, run Announce release by hand with repost ticked.
- The source repo is now public. The old workflow comments said private, so I corrected them. docs/discord-announcements.md still says private in its manual fallback steps.

SMALL EXTRAS NEEDED FOR GREEN CHECKS
- server/src/manifest.rs and scripts/backfill-metadata.mjs now accept the visualizer categories meter and ambient, which the app and bundles/metadata.json already use. catalogRail.ts gained a Meters label. The server branch also edits manifest.rs, in different places.
- The phone app's jest config now skips mobile/scripts, whose node:test file it could not run.

LICENCES
- Any branch that changes npm or cargo dependencies must rerun node scripts/gen-third-party-licenses.mjs after merging, or Checks will fail. App version bumps do not affect it.
- The butterchurn-presets package is MIT under Jordan Berg. I found no licence statement from the original preset artists, so the notice credits them by name and claims nothing more. Whether that is enough for 1.0 is the owner's decision.
- 50 or so packages ship no licence file. They are listed with author (where declared), licence and link.
- The font licences came from the google/fonts repo. I could not read the copyright fields inside the bundled font files to cross-check them.
- The notices file is now about 790 KB. It ships in the installer and again as a separate app chunk that loads only when opened. The phone app's own dependencies are not covered.

settings.tsx has one new import and one new row. The licence viewer was not tried in the native app.

## Wave 2

### A motion system

Checked in Chrome with a stand-in for the Tauri side (real sandbox document, real bundles). Still to try by hand:

- Video tile: open and close Settings and the Marketplace while a video plays. The native video should stay hidden until the panel has finished fading. Auto-fit with video on: the visualizer tile should jump, not glide.
- Auto-fit, Undo and remove with a visualizer running: the picture should be sharp and the right size afterwards.
- Press V through several styles, including MilkDrop, on a 4K monitor, and watch GPU use during the fade.
- Smoothness of the first Auto-fit after launch. In Chrome the very first one stalled once for 0.25 to 0.4 s, then every later one was smooth. The machine was busy with other builds, so this may be noise.
- Play and pause with a real player, and a real song change with cover art arriving late.
- Windows "Animation effects" off should give reduced motion with Motion set to System.
- Close to the tray and check that CPU stays idle (CSS loops now pause there).
- Reduce flashing on with MilkDrop playing: beats should look clearly gentler. Checked only by unit test on the signal, not by eye.
- macOS: panel transitions, the accent bars (registered CSS colours) and the focus ring in WKWebView.
- The phone companion: nothing was tested there beyond unit tests. It will show the flashing notice once on its own visualizer tile.

### Works properly on a Mac

Nothing below was seen running; on the Mac only builds, tests, the signature check and a windowless WebKit probe were run.

1. Download the released Mac DMG in a browser and open it: Open Anyway should be offered.
2. New install on a Mac with Spotify open: no prompts on the welcome screen; "Allow audio access" shows the audio and Automation prompts, and the visualizer moves. Wait 30 seconds or more before allowing Automation: the song should appear within a few seconds of Allow. The app now waits about two minutes for that answer; that the prompt counts against this limit is known osascript behaviour, not tested here.
3. Refuse audio access while music plays: after about 10 seconds, plus the chip's 5, "Not hearing your audio" appears and Settings offers Open System Settings. It is an assumption that macOS delivers silence rather than an error. An app that holds an output open while silent can trigger this wrongly, but only until the app has heard any sound since it started. The other side of that: if access is turned off after sound was heard, the message does not appear until the app is restarted.
4. Music and Spotify: title, cover, position, lyrics, play, pause and skip; refusing Automation shows what to do. The scripts were only compiled against both apps. Check a streamed Apple Music song that is not in the library.
5. Sleep and wake, AirPods reconnecting, a sample rate change in Audio MIDI Setup: the visualizer keeps going with no new permission prompt. After waking, the song title should stay: up to two failed answers in a row from a player are bridged with the last song.
6. Close the window, click the Dock icon; also after minimising.
7. Fullscreen by F11, the Settings switch, Control+Command+F and the green button: the switch follows each time.
8. Mixer master slider and mute on the Mac speakers (only reading was tested) and on an HDMI display.
9. A web tile with an address like http://ha.lan; the local network prompt text.
10. Windows: tray icon, minimise and restore, and a second launch still bring the window back; glass still turns on at launch when saved.

### A good citizen of a multi-monitor desk

None of the native behaviour was run. In rough order of risk:
1. Normal launch: the window appears once, in place, focused, with no flash; also with liquid glass on.
2. Launch with `--autostart` while typing in another app: the window appears and typing is not interrupted. Repeat with the window saved maximized: Windows can only maximize by activating, so focus is handed straight back, and a brief flicker is possible.
3. Start hidden at sign-in: nothing appears; the tray icon opens it; tiles are live.
4. F11, quit, relaunch; then F11 again returns the old size. Try 100% and 150% scaling.
5. Unplug, replug, rotate and rescale the monitor being filled; also with the window hidden in the tray, and through sleep and wake. When the monitor returns while you type elsewhere, typing must not be interrupted.
6. Kill the main WebView2 renderer process, then the WebView2 browser process: expect a reload and a restart, each with the notice "was brought back". Kill it four times to see the dialog.
7. Move the window, wait three seconds, end the process in Task Manager, relaunch: it opens where it was. Then a real update from a sign-in launch: the new version must open visibly.
8. An upgrade with Launch at startup already on: the Run registry entry gains `--autostart`; an entry disabled in Task Manager stays disabled.
9. Tray items on a PC with two or more monitors, and that the list updates after unplugging one.
10. The whole branch on macOS. It was not compiled there; the CI macOS check must pass before tagging. Try a Retina laptop with a 1x external monitor: Move to display, F11 on both, quit and relaunch. Two monitors of the same model get the same name from tao, so the hub cannot tell them apart there.
11. The monitor map itself, which needs two real monitors to appear. Layouts at 1920x480 and 864x1536 were checked in a browser only.

### Game mode and quiet hours

Only the unit tests, and one read-only probe of the live desktop (unlocked, screens on, plugged in, no game: all read correctly), have run. CPU and GPU savings are not measured. macOS was not compiled here.

1. Borderless and exclusive fullscreen game on the other monitor: the label appears after about 3 to 4 s, the fps cap reads 30, and it reverts about 3 s after leaving. Try one with anti-cheat, and check the name shown.
2. During the game, click the hub or a chat window on the second monitor: game mode should stay on. Click the label: full speed, label reads "game mode off". Close the game and start it again: game mode is back on.
   Also leave a borderless game with Alt+Tab, holding the switcher open for a few seconds, and settle on the chat window: game mode must stay on throughout. Switching to another virtual desktop must end it after about 3 s.
3. A normal maximized window on a monitor without a taskbar must NOT trigger it (try Discord, VS Code, a browser). Neither should Start, Alt+Tab, Task View or a screenshot tool.
4. Fullscreen YouTube on the other monitor: no change. A fullscreen app on the hub's own monitor: visuals pause, and come back within about 1 s.
5. "Pause visuals": the picture holds, meters settle to the floor, other tiles keep updating, and the visualizer resumes afterwards.
6. Lock the PC with music playing: CPU drops, music and a browser tile keep playing, everything moves again within about 1 s of unlocking. Repeat with only the displays off (`powercfg` timeout). Repeat with a phone connected: the phone must stay live.
7. Laptop: unplug and plug back in. The "saving power" label follows after about 2 s.
8. Open and close Settings, Edit mode and the gallery with music playing: the visualizer resumes promptly. Check a waveform style and the vectorscope too.
9. Dashboard with only a mixer or only a music tile: its meter still moves. Onboarding's sound check still moves.
10. Mixer: change volume from the Windows tray, start and quit an app, switch output device: the tile follows within about 1 s. Two mixer tiles, and a phone opening its mixer while the PC's is already showing, both fill in at once.
11. Phone showing a visualizer with the PC minimized, and again after the phone loses and regains Wi-Fi.

### Better-looking visualizers

- Real album covers from Spotify and a browser: colors, the vinyl label, and quick skips.
- The Bars visualizer with real music: bass bars move separately, kicks still feel immediate, and overall bass height looks right. Try 44.1 or 48 kHz, and 96 or 192 kHz if a device supports it.
- CPU use of the audio thread. There is now a second FFT per tick, plus filtering on high-rate devices.
- MilkDrop with real stereo sound, with Sensitivity at both ends and Adaptive gain on and off.
- A Mac: frame rate of sandboxed visualizers, and the cover reaching Vinyl.
- The phone companion: visualizer frame rate and album colors.
- Upgrading an installed copy: the 16 bundles should update from the new seeds.
- The look of Perlin, Orbital, Scope and Starfield trails at Uncapped on a fast display. Speeds were tested at 30 and 120 fps, but trail brightness was not compared by eye.
- The gallery picture for a third-party marketplace visualizer (it uses the published preview).

### Living tiles

- Seeking with real players: Spotify, a browser tab (YouTube) and Apple Music. Check that the bar stays where it was dropped, that a refused seek goes back, and that apps that cannot seek show a bar without a knob.
- Seeking from the phone page.
- The cost of rain and snow in WebView2 with the real GPU, alone and next to a running visualizer.
- That movement stops when the window is minimised or hidden to the tray.
- The forecast header with liquid glass on.
- On macOS: tile density on regular and spacious (CSS `zoom` in WebKit), and that the player shows no seek knob. The macOS build was not compiled here.
- On the phone: the sky uses the phone's saved city, so check that it matches the PC's forecast city.
- Real album art and lyrics in the wide player, including skipping quickly through songs.

### Reach the hub from anywhere

The page side was exercised in a browser against a stand-in for the native side. The Rust side compiles on Windows and its unit tests pass, but none of the following has been seen running, and nothing was compiled on a Mac.

1. Global shortcuts: assign one, press it from another program and with the hub hidden; assign one another program holds and check the message; record a combination that is already assigned to a different action; confirm the keys are free again after Quit. On a Mac, start recording with the mouse and check that the keys are taken and that a click elsewhere ends it.
2. Showing the hub by shortcut takes the focus. Check how a fullscreen game reacts.
3. Tray menu: profile check marks follow a switch made in the app; rename a profile; a name containing an ampersand; plug or unplug a display, then hover the icon and open the menu.
4. Move to: between displays with different scaling, from maximized, from F11, and from a display that has been unplugged. Then press F11 twice. Move it back and forth several times: the size must not grow.
5. With a web video open: close the hub to the tray, then bring it back with the shortcut, the tray icon, Settings in the tray menu and by starting the app again. Reload dashboard while a web video is open and while in F11.
6. Pause visuals with MilkDrop and with a sandboxed visualizer; For 1 hour resumes by itself.
7. Ctrl+K while a web video is playing: the video hides and comes back. Try on several visualizers.
8. Open the visualizer tile large while a web video is playing in it: the video should disappear for the move and return at the new size. Open another tile large: the video should stay hidden until it closes.
9. Check for updates from the tray opens Settings on System and starts the check.

### Reminders that find you, and a safer screen share

- Close to tray or minimise with a todo about to come due: no card while hidden, then the glow and card when the window returns.
- The chime, including right after a launch before any click in the window (the web view may block sound until then).
- With the streaming browser open in the visualizer tile (Chill profile): the page should shrink above the card, then grow back when the card becomes a dot, which sits in the bottom status bar. The side edges of the glow stay behind the page. Tests cover the logic only, not the real web view. Try it at an interface scale other than 100% too.
- Streamer mode with real data: Discord notifications, the active window title, and Claude Code sessions. The browser build has no data for these three, so only todos, scratchpad and the alert card were seen redacted.
- Glow and card with liquid glass on, and the card on a phone.

### Safe mode and problem reports

None of the native behaviour has been run; only unit tests, `cargo check` on Windows, and the browser build. macOS was not compiled. Use a release build, because debug builds ignore unclean exits.

1. End the process in Task Manager within 2 minutes of starting: the next start shows the note. Do it twice in a row: the start after that is in safe mode with the banner and paused tiles.
2. Restart normally from the banner, and Restart in safe mode from the tray, including with the window hidden. The app must come back once, not zero or two times.
3. Quit from the tray, sign out of Windows and shut down with the app running: no note at the next start.
4. Install an update on Windows: no note at the first start of the new version.
5. Start the exe with `--safe-mode`, both with and without the app already running.
6. Report a problem from the tray with the window hidden. Check the details (graphics card, displays, WebView version), Save as file, and Open report page.
7. Open the report while a video plays in the visualizer tile: the video must not cover it.
8. Update from 0.9.23 with text in a scratchpad and a configured installed tile: both are still there, and `tweaks.json` has a `tileData` section.
9. Edit a scratchpad note, then Settings, Backups, Look inside, Restore this: the old text returns, and Undo brings back the edited text.
10. The same on macOS, especially the restart and the tray menu.

### A marketplace that survives an outage, ready for the Mac mini

- Session expiry: sign in, delete that row from `tokens` on a test server, do anything that needs an account. Expect "Your session ended. Sign in again." and every open view signed out. Then stop the server and try again: you must stay signed in.
- Offline install: remove a bundled visualizer, open the store once online, disconnect, install it from the store.
- Unknown key: point Settings at a server with another key and open the store. On the official address the update button should appear. (The text and button were checked in the browser with a simulated failure.)
- Unchanged catalogue: open the store twice against a new server; its log should show 200 and then 304 for `/index.json`.
- The Mac scripts were only checked for syntax, with zsh and plutil on the Mac. `install.sh`, `backup.sh`, `ddns.sh`, Caddy and the restore steps have not been run there. The server has not been compiled for macOS or Linux since these changes; the unix-only parts are the file permissions in `keys.rs` and `ops.rs`, and the "Marketplace server" CI job covers them on Linux.
- `rebuild-market.mjs` was run twice against a local server: 69 of 69 bundles, second run changed nothing. The preset half was run with three staged presets, one without a preview: two published, one left out and reported, exit code 0. The full set of about 380 has not been run.

### Icons, readable type and real alignment

- First run on a 1440p or 4K monitor at 100% Windows scaling: setup should suggest 115% or 150% although the window opens at 1920x1080.
- Interface scale: real zoom only happens in the native window. Drag the slider at 100%, 150% and 200% and check that Settings stays under the pointer and resizes once on release. Then move the window between a 4K and a 1080p monitor at 200%; it should drop to 150% and return without flickering.
- Start the app with a saved scale other than 100% and check it applies at launch and in the browser player.
- Drag and resize tiles at a scale other than 100% and with Windows display scaling; guides should sit exactly on tile edges.
- Weather icons with a real forecast, Discord voice controls, and the staff button and unread badge in the top bar.
- The maximize/restore icon, and the window controls generally.
- The phone companion with the new icons and the larger small text.
- macOS: icons, setup sample, and zoom.

### A phone link that holds

Nothing here ran in the real PC app or on a phone. Logic is covered by unit tests; the pairing card was only checked as a still image.

- Pair, then pair again from the same phone: same row in Settings → Phone, layout and permissions kept.
- Leave the Wi-Fi with the hub open and Tailscale on: the page should reconnect and then reload once. It can take up to about 40 seconds if the phone does not notice the lost Wi-Fi. Repeat while editing the layout: no reload until Done.
- Open the app again at home while on Tailscale: it should return to the home address.
- MilkDrop, a waveform and a stereo visualizer (vectorscope) on iOS and Android: binary frames arrive and look right.
- Change a setting right after turning Wi-Fi off, with Tailscale on: the change is still there after the page reloads.
- Close the app away from home and open it at home with Tailscale still on: it opens over the home network.
- Copy a layout to a phone that is open: it reloads with the new layout. Repeat with the phone locked for a minute: it reloads when unlocked, and a change made on it does not bring the old layout back.
- Remove a phone on the PC, then open the hub on it: "This may not be ..." with Pair again.
- The firewall button on Windows and macOS; the port field when the port is taken.
- Pairing card animations, and the same with reduced motion on.
- macOS was not compiled here.

### Kinder to the services it uses

- macOS: none of this was compiled for or run on a Mac. Check that visualizers still draw (script hash in WKWebView), and that Sign out of all sites works with the tile open and closed.
- Visualizers in the packaged Windows app, canvas and MilkDrop, and on a paired phone. The sandbox test uses Edge over http, not WebView2 with the app's own scheme.
- Browser tile: opens in place, hides under Settings and keeps playing, follows interface scale, plays Netflix and Spotify in its new profile, host updates on redirects, and all three new buttons.
- Sign out of all sites with the tile open and closed, then confirm that notes and tile settings are still there.
- Spotify with a real account: queue and volume follow a track change within a few seconds, resume from pause on this PC and on another device (up to 30 seconds), and the notice when offline. A real 429 was not provoked.
- Lyrics: next song appears at once, still there after a restart, deleted by the button, and the timing changes when you switch output device.
- Lyrics fetched ahead for a song with several artists: compare what the Spotify app reports with the queue's artist list.
- Sign in from Settings → Visualizer → Preset cloud backup, from the MilkDrop picker and from the store: the dialog must be on top in all three. Only the layer numbers were checked.
- Rating and reviewing while signed out against the real marketplace. This was only driven with a stubbed backend.
