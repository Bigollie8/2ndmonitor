# Next-level audit, December 2026

The audit reported 328 findings and 298 stood up to a second agent's attempt to refute them. Of those, 204 are fixed or built and 16 more are built in part, on a branch that passes every automated check on Windows and on a real Mac. The marketplace is running again on the Mac mini, closed to the network until you open it. Nothing has been run in the real desktop app yet, and nothing is released.

Run on 2026-12-22 against 0.9.23 (commit 862cf64). All work is on branch `audit/next-level`. Nothing was pushed, tagged or released.

| | |
|---|---|
| Findings reported | 328, by 20 specialist agents |
| Refuted on re-check | 30 |
| Fixed or built | 204 (reviewed by a second agent, merged, automated checks passing) |
| Built in part | 16 |
| Still open | 78 (1 critical, 3 high, 41 medium, 33 low) |
| Commits | 258, 733 files changed |

- [open-findings.md](open-findings.md): every finding not yet done, with evidence and a proposed change.
- [manual-test-checklist.md](manual-test-checklist.md): what to test by hand in the real app before a release.

## How it was checked

| Check | Result | Detail |
|---|---|---|
| Baseline: type check and build | pass | clean on 0.9.23 |
| Baseline: unit tests | pass | 1395 of 1395 pass on 0.9.23 |
| Baseline: native compile | pass | cargo check clean on 0.9.23 |
| Service: marketplace | fail | Still down for users: the public address does not answer. The server now runs on the Mac mini, closed to the network, until the router is opened and the app update ships. |
| Service: updater (GitHub releases mirror) | pass | latest.json returned 200 and serves 0.9.23 for Windows and macOS |
| Mac: npm ci and TypeScript | pass | npm ci, tsc --noEmit and tsc -b all exit 0 on macOS 26.3, node 25.6.1 |
| Mac: cargo check | pass | --all-targets clean in 35s, 0 errors, warnings only, macOS 26.3, rustc 1.100 |
| Mac: npm test | pass | 1337 pass, 0 fail, 3.0s |
| Mac: vite build | pass | npm run build clean; bundle holds vizsandbox://localhost and no Windows sandbox origin |
| Mac: cargo test | pass | 222 passed, 0 failed, 1 ignored (needs live audio permission), 40s including compile |
| Mac: tauri build (debug) | pass | arm64 binary in 31s, .app bundle in 8s more; not launched |
| Mac: bundle signature | fail | The published 0.9.23 Mac download fails Apple's check. Fixed on the branch, not yet released: see Wave 2 on the Mac: app bundle signature. |
| Mac: release .app bundle | pass | Release profile built in 2m17s, 9.5 MB, arm64 only; same signature failure as debug |
| Service: Glasswing Studios website | fail | glasswingstudio.us resolves to 104.60.40.210 and timed out after 8 s; it was hosted on the lost box |
| Service: account email (SMTP) | fail | Not set up on the new server. Until it is, registering needs an invite code. |
| Service: phone companion | pass | Needs no server the owner runs: the phone pairs directly with the PC over the local network |
| tests | pass | tsc clean; app, scripts, phone and marketplace server suites pass; workflows not run on GitHub yet |
| tsc | pass | no type errors |
| npm test | pass | 1407 of 1407 |
| cargo check and test | pass | 238 of 238, Windows only |
| Wave 1: unit tests | pass | 1618 of 1618 |
| Wave 1: production build | pass | built in 3 s, 0 errors |
| Wave 1: native compile | pass | 0 errors, 3 unused-function warnings |
| Wave 1: server tests | pass | 324 of 324 |
| Wave 1: native tests | pass | 313 of 313 |
| Wave 1: type check | pass | 0 errors |
| Wave 1: browser smoke | pass | 0 uncaught errors; 12 panels opened and closed with Escape; all 36 tile types mounted against a mocked native side |
| Wave 1 on the Mac: type check and unit tests | pass | tests 1618  pass 1618  fail 0  on macOS 26.3, commit 718e15f |
| Wave 1 on the Mac: native compile and tests | pass | test result: ok. 311 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out; finished in , commit 718e15f |
| Mac: npm test, cargo test, .app signature | pass | npm 1618 pass 0 fail; cargo 331 pass 0 fail 1 ignored; debug .app codesign --verify --deep --strict exit 0 |
| Wave 2: unit tests | pass | 1870 of 1870 |
| Wave 2: native tests | pass | 401 passed, 1 ignored |
| Wave 2: server tests | pass | 340 of 340 |
| Wave 2: type check | pass | 0 errors |
| Wave 2: production build | pass | built |
| Wave 2: native compile | pass | cargo check --all-targets --locked, Windows only |
| Wave 2: browser smoke | pass | 24 screens, no uncaught errors, plus a run with a stand-in native side |
| Wave 2 on the Mac: type check and unit tests | pass | tests 1870  pass 1870  fail 0  on macOS 26.3, commit a8b70d3 |
| Wave 2 on the Mac: native compile and tests | pass | test result: ok. 403 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out; fi, commit a8b70d3 |
| Wave 2 on the Mac: app bundle signature | pass | codesign --verify --deep --strict accepts the debug .app (ad hoc signature; notarisation still needs an Apple Developer ID) |
| Marketplace: running on the Mac mini | pass | answers on 127.0.0.1:8787, health, readiness and index all 200, back 15 s after being killed |
| Marketplace: not reachable from the network | pass | listens on 127.0.0.1:8787 only, connection to 192.168.1.118:8787 refused from the PC |
| Marketplace: signed index verifies | pass | 69 bundles verified with the app's own code, a changed list and a wrong key are both rejected |
| Marketplace: catalogue refilled | pass | 69 of 69 bundles (10 tiles, 59 visualizers), 5 collections, one download matched its checksum. MilkDrop presets not included |
| Marketplace: backup and restore drill | pass | 4.2 MB backup restored on port 8788 with the same 69 bundles and key, then removed |
| Marketplace: Homeboard tile | pass | tile shows Running, status service back in 2 s, 7 of 7 apps ok |
| Marketplace: app trusts the new key | pass | both keys pinned by tests, 1872 of 1872 app tests pass, not released yet |
| Final commit on Windows: type check and unit tests | pass | tests 1872  pass 1872  fail 0  commit fc4df6c |
| Final commit on the Mac: type check and unit tests | pass | tests 1872  pass 1872  fail 0  on macOS 26.3, commit fc4df6c |

## What was not checked

- The real desktop app was never launched, on Windows or macOS. Your installed copy was running and a second one would fight it; the Mac has the status board on its screen. Every change was checked by tests, by compiling on both platforms, by a browser run with mock data, and by a second agent reading the code. Anything that depends on the native window, audio devices, WebView2, the tray, real accounts or a real update is untested by hand.
- Performance gains were reasoned from the code, not measured in the running app.
- The new and changed GitHub workflows have never run, because nothing was pushed. The release workflow now stops within seconds if the RELEASES_TOKEN secret is missing.
- macOS was compiled, tested and signature-checked on the Mac mini, which is Apple Silicon only. No Intel or universal build was made, and the app window was never opened there.
- The Hub Remote phone app: the PC side and the app code changed and are unit-tested, but no phone build was made.
- The marketplace was proven on the Mac's own loopback address. It has not been reached from the internet, and the MilkDrop presets (about 380) are not republished.

## What the owner needs to do

1. Copy ~/server/marketplace/data/signing.key on the Mac mini into a password manager, today. It is not in the backups, and losing it means another key change for every user.
2. Hand-test the branch. Quit the installed app, then run npm run tauri:dev from C:\Users\bigol\Documents\Projects\2ndmonitor-nextlevel\app. The checklist is docs/audit-2026-12/manual-test-checklist.md.
3. Review and merge. The work is on branch audit/next-level in that folder, not pushed. Pushing it and opening a pull request is what first runs the new CI, including the macOS check. Create the RELEASES_TOKEN secret before the next tag.
4. Decide three defaults before release: existing users see a flashing-visuals notice once and their visualizer holds still until they answer; game mode and battery saving are on by default; problem reports open a new issue on the Bigollie8/2ndmonitor GitHub repository, which is private, so public users could not file one.
5. Make the store public when you are ready: on the router turn off the Mac's private Wi-Fi address, reserve 192.168.1.118 and forward ports 80 and 443 only; create an AWS key limited to the basedsecurity.net zone for the dynamic-DNS job; then install Caddy with the repo's Caddyfile. The steps are in server/deploy/mac/README.md. Afterwards repoint the market.basedsecurity.net line in this PC's hosts file to 192.168.1.118.
6. Release the app (0.9.24 or 1.0). Installed copies reject the re-hosted store until they update, because it signs with a new key. Ship the PC update before the Hub Remote update.
7. Buy code signing: a Windows certificate and an Apple Developer ID with notarisation. Until then Windows shows SmartScreen and macOS offers only Open Anyway.
8. Set BACKUP_RSYNC_TO in ~/server/marketplace/.env to another machine or an encrypted disk. Backups currently exist only on the Mac, which has no Time Machine destination.
9. If the old server's disk can still be read, look in /var/lib/hub-marketplace/ for signing.key and marketplace.db. The key would spare users the key change; the database would bring back accounts, reviews, comments and collections.
10. Read docs/data-sources.md before a public release: it records that the Yahoo and Blitzortung terms do not allow this kind of use, and that Spotify's policy may affect the beat-synced visualizers.
11. Republish the MilkDrop presets (extract-presets.mjs, the preview capture, then rebuild-market.mjs again). Optional: set SMTP_URL so people can register without an invite code. The Glasswing website is also down and was not part of this run.

## Changes users will notice straight away

- Discord Rich Presence is off for everyone until they answer a one-time question.
- Anyone still on the old Knoxville default is asked for their city.
- A paired phone needs permission, given per phone on the PC, before it can send shortcuts, open links on the PC or change add-ons.
- Existing users see the flashing-visuals notice once, and the visualizer holds still until they answer.
- Game mode and battery saving are on by default: the hub quietens when a fullscreen game runs, the PC is locked, the display sleeps or a laptop is on battery.
- Users sign in to streaming sites in the browser tile once more.
- The visualizer now follows audible sound instead of waiting for Windows to report a playing media session, and minimising the window really pauses the work.
- Panels, dialogs and tiles now ease and glide instead of snapping; Settings has a Motion setting and a Reduce flashing switch.

## Wave 1: defects and safety

| Change | What it does | Findings |
|---|---|---|
| Safe links and lighter background work | Stop link URLs reaching cmd.exe, stop the Docker tile flashing a console, stop re-sending album art and growing the process table. | 8 fixed |
| Settings that cannot be lost | Importing the wrong file no longer wipes profiles; automatic backups; a way out of a corrupt settings file; crashes reach the crash log. | 9 fixed |
| Audio capture and equalizer safety | The equalizer never touches an existing Equalizer APO config uninvited; capture retries after a failure; the user is told when the app cannot hear audio. | 5 fixed |
| True idle, and a visualizer that follows the sound | Minimising really pauses work; the visualizer wakes on audible sound instead of waiting for a media session; progress bars stop forcing layout; panels pause the visualizer. | 16 fixed |
| Edit mode that behaves | Tiles stop at the edges instead of squashing, resizing one edge leaves the others alone, Esc closes every panel, undo survives nudging, and Windows shows Windows key names. | 7 fixed |
| An honest, clearer first run | No fake song before anything plays, starter layouts that match their cards, an empty profile that says what to do, a tray hint on first close, release notes on update, and a settings search that finds things. | 11 fixed |
| Tiles that tell the truth | Tiles show a real error instead of Loading forever or a blank, show how old their data is, fix wrong labels and the Sun tile's day and night maths, and recover quickly after a failed fetch. | 15 fixed |
| Keyboard, screen reader and contrast | Visible focus everywhere, spoken names for icon buttons and settings controls, dialogs that hold keyboard focus, and readable contrast for faint text. | 5 fixed |
| Privacy and sign-in fixes | Rich Presence off until chosen, a switch and disclosure for lyrics lookups, Discord sign-out that really ends the session, sign-in tokens moved to the encrypted store, and a privacy statement that is true. | 10 fixed |
| Marketplace server hardening | Close the review-page script injection, add unpublish, stop logging reset passwords, cap index size, fail closed on database errors, fix password reset links, real rate limits, a health check that checks. | 10 fixed |
| Phone companion security | A paired phone gets only the commands it needs, removal cuts a session off, heartbeats detect dead links, pairing links ask first, and tile settings changed on the phone are kept. | 8 fixed |
| Marketplace trust and flow | The signature check covers the list that is actually used, updates ask before granting new permissions, installed content can be used from where you are, and the store keeps its place and its filters. | 8 fixed, 3 in part |
| Release pipeline and licences | Tests run before any release and on pull requests, the tag must match the version, the announcement waits for the build, the mirror step fails loudly, and licence notices are complete. | 5 fixed |

## Wave 2: polish, platforms and new features

| Change | What it does | Findings |
|---|---|---|
| A motion system | Shared duration and easing tokens, panels and dialogs that ease in and out, tiles that glide when the layout changes, track and visualizer-style changes that crossfade, a Reduce motion setting, and a flash limiter for photosensitive users. | 8 fixed |
| Works properly on a Mac | A valid app signature, a per-platform capability list so Mac users are not offered Windows-only features, Dock click reopens the window, native fullscreen, an explained audio permission, and honest Mac versions of the mixer, glass, GPU and Docker tiles. | 18 fixed |
| A good citizen of a multi-monitor desk | The hub remembers its monitor and fullscreen state, survives a monitor being unplugged, starts quietly at sign-in without stealing focus, fits bar and portrait displays, saves its position as it goes, and reloads itself if the web view dies. | 12 fixed |
| Game mode and quiet hours | The hub drops to a whisper when a fullscreen game is running, the PC is locked, the display sleeps or the laptop is on battery, and audio analysis only runs when something on screen uses it. | 6 fixed |
| Better-looking visualizers | Colours taken from the real album cover, bundled visualizers that run at the same speed at any frame rate, a frame pump that never falls behind the music, MilkDrop that honours the sensitivity settings, finer bass bars, and a gallery that shows pictures. | 7 fixed |
| Living tiles | The Sun tile becomes a live day arc, the forecast gets moving weather and sky scenes, the system monitor and Now playing get clearer layouts with seeking, and tiles share one inner margin and empty state. | 4 fixed, 2 in part |
| Reach the hub from anywhere | Global hotkeys that work from the main monitor, a command palette, a tray menu with profiles and pause, a labelled Marketplace button, clear feedback when a tile is added, and double-click to open any tile large. | 1 fixed, 5 in part |
| Reminders that find you, and a safer screen share | Reminders and focus timers fire even when their tile is not on screen, through one shared alert layer, and streamer mode hides message previews, window titles and to-dos as well as location. | 0 fixed, 3 in part |
| Safe mode and problem reports | After repeated crashes the app starts in a safe mode, an unclean exit offers a report the user can read before sending, and scratchpad notes and bundle tile settings travel with exports. | 4 fixed |
| A marketplace that survives an outage, ready for the Mac mini | The server binds to localhost by default, refuses to start with the wrong key, has backup and Mac deploy scripts and a one-command catalogue rebuild; the app can trust more than one key, says what is actually wrong, and notices expired sign-ins. | 11 fixed, 1 in part |
| Icons, readable type and real alignment | One drawn icon set instead of font symbols and emoji, larger minimum text with an interface scale that reaches Settings, magnetic alignment guides in edit mode, and an auto-fit that respects tile importance. | 4 fixed |
| A phone link that holds | The phone follows the PC between Wi-Fi and Tailscale, keeps its layout when re-paired, skips stale audio on a weak link, uses compact audio frames, and pairing becomes a guided step. | 5 fixed, 1 left |
| Kinder to the services it uses | Spotify polling slows down when idle and honours rate limits, lyrics are cached and ready before the song starts, data sources are credited on screen, password reset works in the app, no-network visualizers cannot use WebRTC, and hostile bundles are tested on every build. | 7 fixed |

## Marketplace on the Mac mini

- Running on the Mac mini from ~/server/marketplace as a LaunchAgent on 127.0.0.1:8787, installed by the repo's own script. After a forced kill it was back and answering in 15 seconds. The Mac was not rebooted.
- Catalogue refilled from the repo: 69 bundles (10 tiles, 59 visualizers) and 5 collections. The signed index was accepted by the app's own verifier, which also rejected an altered list, an altered signature and the old key alone. One bundle was downloaded and its hash matched the index.
- Closed to the network: it listens on loopback only, and a connection from this PC to 192.168.1.118:8787 is refused. No Caddy, DNS, router or mail change was made.
- Nightly backup at 03:40 with a restore drill that passed. Backups are on the Mac only for now.
- A Ficus marketplace tile is on Homeboard. The previous config is saved as ~/server/homeboard/apps.json.bak-20261222.
- New public key 2e75637bbd0bea765a92b754f14a0d9de846a1326a1b664e9b036ad87d4cdaf8. The branch trusts it alongside the original key (commit fc4df6c); nothing was retired.
- The publisher account is @glasswing with the address ficus-publisher@basedsecurity.net, chosen by the deploy agent; that mailbox was not checked. Its sign-in is in ~/server/marketplace/publisher.env, the admin token in ~/server/marketplace/.env, both readable only by you.
- Gone unless the old disk is recovered: accounts, follows, ratings, reviews, comments, forum posts, published layouts, download counts and cloud presets.
