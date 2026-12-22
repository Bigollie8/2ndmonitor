# Open findings

From the December 2026 audit. 78 findings are not done and 16 are built in part. Each was confirmed by a second agent against 0.9.23; line numbers refer to commit 862cf64 and will have moved.

Effort is for one engineer: S is under half a day, M one to two days, L more.

## Critical

### Neither installer is code-signed: Windows downloads hit SmartScreen as an unknown publisher and the Mac app is blocked by Gatekeeper

`release-1` · Critical · Release readiness · effort M

**What was seen.** The bundle config has no Authenticode settings: bundle.windows (lines 53-55) contains only webviewInstallMode, with no signCommand or certificateThumbprint, and bundle.macOS has no signingIdentity. The release workflow says outright that builds are deliberately unsigned on the Apple side, and its only signing inputs are the two TAURI_SIGNING_* secrets, which are the updater's minisign key and mean nothing to Windows or macOS. A repo-wide search finds no signing or notarization setup anywhere. README line 22 tells users to download the setup exe and run it, and never mentions the warning they will meet. For a public launch this is the first thing every new user sees, and on a Mac the app will not open with a normal double click.

**Proposed change.** Windows: sign through a cloud service that works from CI (Azure Artifact Signing, or an OV certificate on a cloud HSM) using bundle.windows.signCommand, which signs both the app exe and the NSIS setup. macOS: docs/STABILITY_AUDIT.md records a TestFlight submission for Hub Remote, so an Apple Developer account already exists. Create a Developer ID Application certificate and pass APPLE_CERTIFICATE, APPLE_CERTIFICATE_PASSWORD, APPLE_SIGNING_IDENTITY and the notarization credentials to the tauri-action step. Add a post-build assertion on each leg (Get-AuthenticodeSignature status Valid; codesign --verify plus spctl --assess) so a release cannot go out unsigned. Risks: the hardened runtime may need entitlements for the Core Audio tap, so test the visualizer on a real Mac; SmartScreen reputation still builds over time, so start signing before 1.0. Until then, document the prompts honestly in the README.

**Re-check.** tauri.conf.json bundle.windows holds only webviewInstallMode, bundle.macOS has no signingIdentity, release-build.yml passes only the minisign secrets, and the repo has no other signing setup. The macOS Open Anyway step is mentioned only in an old CHANGELOG entry, not the README. This is a 1.0 launch blocker, but code alone cannot finish it: the owner must buy or enrol a Windows certificate and create the Developer ID certificate. Engineers can wire the config and secrets behind them.

**Where.** `app/src-tauri/tauri.conf.json:53`, `.github/workflows/release-build.yml:5`, `.github/workflows/release-build.yml:120`, `README.md:22`

## High

### Make the first wow happen in seconds: open setup on a live visualizer that reacts to the user's music

`flow-4` · High · New ideas · effort L

**What was seen.** Setup is five full-screen steps (Welcome, profile, audio, location, Ready) on an opaque background. The product's best feature, a visualizer moving to your music, is never shown during any of them. A new user clicks five times before seeing it. The welcome step is a static triangle and four glyphs. The audio step, the one moment where the app is listening to them, is a browser default meter bar with unstyled headings, paragraphs and checkboxes, visibly unlike the other steps. The Ready step is a list of shortcuts.

**Proposed change.** Rebuild it as three beats over a live backdrop. (1) 'Play something': mount HiFiVizSurface full-bleed behind the text, unpaused, with spectrumRef. While silent, show a calm idle animation and the line 'Play any song'. When live level crosses the threshold already used in OnbAudio, brighten the visualizer, fade the copy to 'That is your music' and show three style chips to try. (2) 'Pick your screen': real layout cards over the same backdrop, which morph into the chosen layout. (3) 'Make it yours': city, launch at startup, optional Discord and Claude tiles, all skippable on one screen. Finish by dissolving the overlay so the tiles settle in around the visualizer that is already running, rather than cutting to a new screen. Respect reduced motion with plain fades. Needs boot seeding to have settled before the bundle mounts (seedStatus) with MilkDrop as the fallback, and one surface shared with the dashboard to avoid a second WebGL context.

**Re-check.** Facts hold: five steps on an opaque overlay, no visualizer in any of them, and the audio step is unstyled HTML. Corrections: showOnboarding is part of anyOverlayOpen (App.tsx:1367), which pauses the hero, so it needs its own exception. A sandbox iframe reloads if it is moved in the DOM, so do not move one surface from the overlay to the dashboard: keep the hero mounted in its TileFrame, make setup transparent, and animate that frame from full canvas to its slot. Build after flow-1, flow-2 and flow-3, because on current code a silent or session-less start would still show a blank visualizer. Keep Skip setup and the integrations step.

**Where.** `app/src/components/onboarding.tsx:7`, `app/src/components/onboarding.tsx:193`, `app/src/components/onboarding.tsx:323`, `app/src/components/viz.tsx:246`, `app/src/components/LivePreview.tsx:1`

### The phone hands its secret key to whatever page answers over plain HTTP, so a hostile network can take over the PC link

`phone-1` · High · Security · effort L · deferred during the build

**What was seen.** HubScreen loads http://<host>:<port>/ in a WebView and injects window.__HUB_PHONE__ = {deviceId, key} before the page runs (App.tsx:254-255, pairing.ts:159). The host is chosen by probe(), which accepts anything that returns {app:'second-monitor-hub'} from the unauthenticated /api/info (pairing.ts:110-121). The HTML and JS are plain HTTP and carry no signature. So an ARP or DNS-level attacker on the same LAN can alter the script, and a machine on another network that holds the same private IP and answers port 47290 is simply loaded; either one receives the long-lived device key. The secretbox layer only protects traffic if the page is genuine. This happens on every open, not only at pairing, although PhonePanel.tsx:163 tells users only to 'pair only on a network you trust'. Limits: the feature is opt-in, and the attacker must be on the path or at the saved address.

**Proposed change.** Step 1 (S): authenticate the PC before loading. Add an endpoint that takes deviceId plus a fresh phone nonce and returns that nonce sealed under the device key; pickHost must require it. This stops the rogue-host case. Step 2 (L): stop trusting network JS. Have the native shell download the UI as a manifest of file hashes sealed under the device key, verify each asset, cache it, and load it from local storage, with the WebSocket still going to the PC. Alternatively serve TLS with a self-signed certificate whose fingerprint is in the QR, if the WebView can pin it on both platforms. Until step 2 ships, correct the wording in PhonePanel and the changelog claim that all phone traffic is encrypted. Watch the page's use of location.host in shim.ts:66-79, which must become an injected value.

**Re-check.** True: probe() accepts any host whose /api/info says second-monitor-hub (pairing.ts:110-121), and App.tsx:254-255 injects the long-lived key into a plain-HTTP page on every open. High, not critical: phone access is opt-in, the attacker must be on the path or hold the saved address, and PhonePanel.tsx:162-163 already discloses that the page loads over the local network (the changelog line that all phone traffic is encrypted is still wrong). Correction to step 1: a sealed-nonce probe only stops a rogue host that cannot reach the real PC. An on-path attacker can relay the nonce, so do not call this fixed until step 2. Give the sealed reply its own type field so the endpoint cannot be reused to sign bridge messages, and keep the plain probe for first pairing, where no device key exists yet.

**Status.** Half done, so not closed. Step 1 is in: the PC must seal a fresh nonce with the device key (/api/prove) before the shell loads the page, and the Settings wording no longer claims everything is encrypted. Step 2 is left: the page still loads over plain HTTP and still receives the long-lived key, so s

**Where.** `mobile/App.tsx:254`, `mobile/src/pairing.ts:110`, `app/src-tauri/src/phone/server.rs:70`, `app/src/phone/env.ts:27`

### Switching profiles is a hard cut that restarts the visualizer: keep shared tiles alive and glide them

`shell-11` · High · Visual and motion · effort L

**What was seen.** selectProfileManually just sets activeProfileId. Tiles are keyed by instanceId, which is unique per profile (cloned profiles get fresh ids at profile.tsx 56), so every switch unmounts the whole dashboard and mounts a new one, even for tiles both profiles contain. The visualizer's iframe or WebGL engine is destroyed and rebuilt, polling tiles start again, and lazy tiles show skeletons the first time. TileFrame transitions only outline and shadow, so nothing carries the eye. All three starter profiles share the visualizer, now playing and the clock, so this affects the default setup and also automatic profile switching and landscape/portrait changes.

**Proposed change.** Key by role, not instance: for single-instance types use the type plus an occurrence index as the React key ('viz:0', 'spotify:0'), and keep instanceId keys for tiles with per-instance state (stocks, news, scratchpad, streamChat, streamDeck). Shared tiles then stay mounted and only their rect changes. On a switch, run a FLIP: measure old rects, commit, and animate transforms from old to new over about 320 ms with an ease-out curve; tiles leaving fade and scale to 0.97 in 120 ms; arriving tiles rise 8 px with a 25 ms stagger. For the viz use transform during motion and resize once at the end to avoid canvas reallocation. Tint the top bar briefly with the profile colour, preload the target profile's lazy chunks when its button is hovered, and use a plain 100 ms fade under reduced motion. Risk: tiles that read instanceId only on mount must keep instance keys.

**Re-check.** Confirmed: tiles are keyed by instanceId (App.tsx 1969), ids differ per profile and per orientation, and TileFrame animates only outline and shadow, so every switch remounts everything. The keep-instance-key list is incomplete: map tiles (radar, aircraft, lightning, ISS) read config into state only on mount in map/useMapView.ts 34-39 and save on a debounce, so sharing them would show the old profile view and could write it into the new profile. Multi-instance dateTime and bundle tiles should keep instance keys too. Start with an allowlist: viz, spotify, clock, sysmon, mixer, notes. FLIP commits the final size first, so the viz resizes once at the start, not the end.

**Where.** `app/src/App.tsx:1375`, `app/src/App.tsx:1969`, `app/src/App.tsx:1986`, `app/src/components/profile.tsx:56`, `app/src/components/TileFrame.tsx:210`

## Medium

### Add a native beat engine: real onsets, tempo and beat phase for every visualizer

`audio-12` · Medium · New ideas · effort L

**What was seen.** Beat response today is computed in the browser from the smoothed display spectrum. makeSpectrumReader averages a third of the bands into bass, mid and treble, applies the user's smoothing and sensitivity, clamps, then compares with a slow baseline (viz.tsx 162-182). So kick strength changes with the sensitivity and smoothing sliders, loud mixes that clamp at 1 lose their hits, and input arrives only 15-60 times a second. bundles/beatlab has to derive its own onset curve and BPM inside the bundle. True beat grids exist only through Spotify analysis (state/vizSync.ts), which leaves out every other source.

**Proposed change.** Split analysis from emission in process_loop. Run a fixed hop (512 frames, about 10.7 ms at 48 kHz) over new ring samples whatever EMIT_HZ is, using a 1024-point FFT. Per hop compute log-magnitude spectral flux in three ranges (30-150, 150-2500, 5000-16000 Hz) against an adaptive median threshold over about 1 s, giving kick, snare and hat events. Feed total flux into a 6 s autocorrelation every 0.5 s with a prior around 120 BPM for tempo, and track phase with a small PLL. Extend AudioFrame with onset {kick,snare,hat} (max since the last emit, so none are lost at 15 Hz) and beat {bpm, phase, confidence}. In frame.ts add an optional `beat`, and advance phase by dt between events so visuals can hit exactly on the beat or anticipate it. Keep today's onset as fallback when confidence is low. Test the pure module with synthetic click tracks at 90, 120 and 174 BPM. Measure cost: about 94 small FFTs a second, active only while audio plays and a visualizer is shown.

**Re-check.** Not in the app: onsets come from the smoothed display bands (viz.tsx 154-176), beatlab derives its own BPM, and vizSync.ts covers Spotify only. Buildable, but size it honestly. Ship native kick, snare and hat onsets first; treat tempo and phase as a second stage that must earn its place on real music, not only click tracks. It needs the captured-frame counter from audio-3 to know which samples are new, and at 192 kHz the 16384-frame ring holds only 85 ms, so low emit rates would drop hops.

**Where.** `app/src-tauri/src/audio.rs:1171`, `app/src/components/viz.tsx:162`, `app/src/sandbox/frame.ts:8`

### Give every app in the mixer its own live level meter, so you can see at a glance which one is making noise

`audio-14` · Medium · New ideas · effort M

**What was seen.** SessionRow shows an icon, name, volume slider, source button and mute, but nothing indicates activity: a silent app at 80% looks the same as one blasting at 80%. The only motion in the tile is the master track's glow, driven by the global spectrum level. build_session already determines whether a session is active and uses it only for dedupe. Windows exposes a peak meter for each session through IAudioMeterInformation, obtained by a cast from the same IAudioSessionControl; the code does not use it anywhere today.

**Proposed change.** In the mixer worker keep a cached list of (pid, IAudioMeterInformation) refreshed with each snapshot. While mixer_active() and the window is visible, read GetPeakValue at 20-30 Hz and emit a tiny mixer:levels event of [pid, peak] pairs, only when a value changed. In SessionRow draw the peak inside the slider track as a brighter fill scaled by volume, updated through a ref and transform: scaleX (no React state), with instant attack, about 300 ms release and a 1 s peak-hold tick. Dim rows that have been silent for 10 s and float active ones to the top only when the pointer is not over the tile, so rows never move under the cursor. Respect reduced motion by showing a static active dot. Follow-up on the same data: auto-duck music when a chosen voice app is speaking.

**Re-check.** No use of IAudioMeterInformation anywhere, and SessionRow (audio-mixer-tile.tsx 387-450) shows no activity. The interface is in windows 0.58 under the Endpoints feature already enabled. Note for the build: the worker blocks for 1 s in recv_timeout (mixer.rs 187), so it needs a short timeout while metering, with the full snapshot kept on its own 1 s timer. Leave out the reordering and auto-duck in the first version.

**Where.** `app/src-tauri/src/mixer.rs:447`, `app/src/components/audio-mixer-tile.tsx:387`, `app/src/components/audio-mixer-tile.tsx:289`

### Add a Calendar tile: today at a glance, and a countdown that grows as the next meeting approaches

`ideas-2` · Medium · New ideas · effort M

**What was seen.** There are 36 built-in tiles, including tides, pollen, solar flares and gold, but no calendar: a search for calendar, .ics and webcal across the app finds only a comment. For anyone who works at a desk, 'what is next and when' is the most natural thing to put on a second screen. The pieces exist: usePoll for refresh and failure state, an encrypted secret store for a private link, app_open_url for joining, and formatClock for time formatting.

**Proposed change.** Avoid account sign-in for the first version. The user pastes a private calendar link (Google and Outlook both offer an ICS address), stored with secret_set because the link itself grants access. Add a Rust command calendar_fetch, run with spawn_blocking, that downloads https only, caps the size at about 5 MB, follows a limited number of https redirects (broker_fetch refuses them), and returns the next 48 hours of events. Use a tested iCalendar and recurrence crate rather than hand-written RRULE code; time zones, moved instances and cancelled exceptions are where this goes wrong, so test those first. Tile design: a vertical day ribbon with a now-line, and a next-event card whose ring fills over the final 15 minutes and turns into a large Join button if the location or description contains a known meeting link. At T minus 5 it raises an alert through the shared alert layer. Streamer mode must hide titles. First slice: one link, today's list, countdown.

**Re-check.** True: 36 built-in tiles, no calendar tile or bundle; the only hit is a comment in layoutPreviewPng.ts. broker_fetch does refuse redirects (marketplace.rs:2308 on). Severity lowered: a missing feature, not something users hit as a fault. Corrections: the Rust command should read the stored link itself so the URL never returns to the page, and must re-check https and reject private addresses on each redirect. ICS links can lag and some work accounts disable them, so show last-updated time.

**Where.** `app/src/state/tileMeta.ts:41`, `app/src-tauri/src/marketplace.rs:2308`, `app/src/state/usePoll.ts:28`, `app/src-tauri/src/secrets.rs:1`

### Grow automatic profiles into Routines: "when this happens, do that", including time of day, idle, music and calls

`ideas-3` · Medium · New ideas · effort L

**What was seen.** Automation today has one trigger family (exact process name, or the display the window is on) and one effect (switch profile, plus scale for displays). Users must type a process name by hand such as code.exe. No rule can react to time, being away from the desk, music starting, a Discord call or a video session, although the app already receives now-playing and Discord voice events. Separately, actions.ts has a clean ActionConfig union with an executor, used only by Stream Deck buttons.

**Proposed change.** Replace ProfileRule with Routine { when: Trigger, during: Condition[], do: Action[], onEnd: 'restore' | 'stay' }. Evaluate in a pure reducer fed by a context object (foreground, fullscreen, idleSeconds, locked, localTime, media.playing, discord.inCall, display). Reuse executeAction for effects and add set visualizer, set performance mode, dim, and streamer mode. Migrate existing rules one to one. Do not make people build rules from scratch: ship cards they switch on, such as Gaming (fullscreen app: quiet profile, visuals down, restore after), In a call, Focus (editor in front: hide news and chat), Wind down (after sunset: warm accent, dimmer), and Away (idle 10 min: ambient scene). App choice should be a picker of recently seen apps with icons, not a text field. Show a small 'Gaming, because Game X is fullscreen' chip with Undo so switches never feel random. First slice: time-of-day and idle triggers (GetLastInputInfo on Windows) plus the three easiest cards, with priority order and the existing 30 minute manual pause kept. The proposed call mode, game mode and ambient mode become routines rather than three separate systems.

**Re-check.** Evidence is true (profileAutomation.ts:1, ProfileAutomationPanel text field, actions.ts used only by StreamDeckTile). Overstated: several triggers have no source yet. foreground_get returns only process, title and pid, and nothing in Rust detects fullscreen games, idle or lock. Evaluation also stops while the app is hidden, overlays are open or during the 30 minute pause (useProfileAutomation.ts), so timed end and restore must be recomputed on resume. Build as proposed: time of day plus a new idle command first, keep rule migration one to one, treat the Gaming card as a later slice.

**Where.** `app/src/state/profileAutomation.ts:1`, `app/src/state/useProfileAutomation.ts:56`, `app/src/components/ProfileAutomationPanel.tsx:16`, `app/src/state/actions.ts:18`

### Stream Deck buttons cannot open an app or do two things at once: add app launch, sound actions and multi-step scenes

`ideas-6` · Medium · New ideas · effort M

**What was seen.** The button tile supports ten actions: cycle visualizer, switch profile, three playback controls, two Discord toggles, open a web link, copy text and send a hotkey. app_open_url accepts only http, https and mailto, so a button cannot start a game, an editor or a folder, which is what most people expect from a button grid. Each button runs exactly one action. The app can already switch the output device and mute individual apps (mixer_set_default_output, mixer_set_session_mute) but no button can. Default icons are emoji, which tileMeta.ts says clash with the design and vary by Windows version.

**Proposed change.** Extend ActionConfig with launchApp { path }, setOutputDevice, toggleAppMute, setVizMode, toggleStreamerMode, and scene { steps: ActionConfig[], delayMs }. For launching, do not accept free-text command lines: the user picks an .exe, .lnk or folder through the native dialog, Rust stores the chosen path under a generated id, and the page can only ask to launch an id. That keeps a compromised page or an imported layout from running arbitrary programs; the phone route should deny registering new ids. Show the program's real icon by reusing the icon extraction the mixer already does. A 'Start gaming' scene could then switch to the headset, change profile, mute the browser and open the launcher in one tap, with the button showing progress as a sweeping ring and a red shake if a step fails. Strip launch ids from shared layouts (profileIO already drops tile config). First slice: launchApp and setOutputDevice, then scenes. Also replace emoji defaults with drawn icons.

**Re-check.** True: ten action kinds (actions.ts:18), app_open_url limited to http, https and mailto (actions.rs:26), mixer commands exist but no button uses them. Severity lowered: feature gap. Corrections: mixer_set_session_mute takes a pid (mixer.rs:111), so store the exe name and resolve pids at press time, and handle a saved output device that is gone. Mixer data may be stale when no mixer tile is active. Phone commands default to Relay, so the picker and id registration need explicit Deny entries in phone/route.rs.

**Where.** `app/src/state/actions.ts:18`, `app/src/components/StreamDeckActionPicker.tsx:25`, `app/src-tauri/src/actions.rs:26`, `app/src-tauri/src/lib.rs:235`

### Add a Photo frame tile: a folder of your own pictures, slowly drifting and cross-fading

`ideas-7` · Medium · New ideas · effort M

**What was seen.** No tile, bundle or setting displays the user's own images: a search for photo, slideshow and picture finds only avatar handling and comments. A personal photo display is one of the most obvious uses for a spare screen, needs no account, key or network, and would make the app feel like the user's own in the first five minutes. The dialog plugin is already installed, tiles support several instances with their own config, and the app has a paced animation approach to reuse.

**Proposed change.** New built-in 'photos' tile, multi-instance, config { folderId, intervalSec, order, fit, showDate }. Rust command photos_pick_folder opens the native dialog and stores the path under an id; photos_list(id) returns file ids; photos_read(id, fileId, maxPx) decodes, applies EXIF rotation, downsizes to the tile's pixel size and returns bytes, so a folder of 40-megapixel files never loads full size into the page. Never accept a path from the page. Keep two image layers only: preload the next, cross-fade over 1.2 s with a slow 1.00 to 1.06 scale drift using compositor-only transforms, and pause it when hidden, in game mode or with reduced motion. Handle portrait photos on wide tiles with a blurred fill made once per image. Offer it full-bleed in place of the visualizer so clock and weather sit on top, and let the ambient scene use it. First slice: JPEG and PNG from one folder, random order, fade. HEIC can come later. Folder paths and images must not be included in exported or published layouts.

**Re-check.** True: no tile or bundle shows user images; the dialog plugin is installed and multi-instance config exists. Severity lowered: feature gap. Corrections: Cargo.toml has no direct image decoding or EXIF crate, so one must be added; run decode in an async command with spawn_blocking, and return raw bytes rather than a JSON number array. blob: images already pass the CSP. photos_pick_folder must be denied in phone/route.rs because unknown commands relay to the PC by default.

**Where.** `app/src/state/tileMeta.ts:41`, `app/src/components/DateTimeTile.tsx:30`, `app/src-tauri/src/lib.rs:106`, `app/src/state/layout.ts:70`

### Let one spot hold several tiles: a stack that flips between them and brings the relevant one forward

`ideas-9` · Medium · New ideas · effort M

**What was seen.** There are 36 built-in tiles plus installable ones, but each needs its own rectangle; a comment in starterProfiles.ts explains that showing them all fills the screen with overlapping tiles. People on small, portrait or bar-shaped side monitors have to choose, or move whole profiles to see something else. No stack, carousel or rotation exists for dashboard tiles (the only carousel is in the store).

**Proposed change.** Add a 'stack' tile type whose config is { children: [{ instanceId, type, config }], mode: 'manual' | 'rotate' | 'smart', intervalSec }. Render it in renderTile by delegating to the active child, with page dots and wheel, swipe or arrow navigation, and a 220 ms slide. Create one by dropping a tile fully onto another in edit mode, with a clear 'Stack here' highlight after a short hover, and offer 'Split' to undo it. Only the visible child stays mounted, except tiles that hold state or a connection. Smart mode is a small scoring table over signals already present: rain likely in the next hours raises radar, an active Discord call raises Discord, a song with synced lyrics raises lyrics; hold each for at least 20 seconds and never flip while the pointer is over it. Teach the helpers that look for tile types (findInstance, removeTilesOfType, layout dependencies, profile export) to look inside stacks, or removing a bundle will leave ghosts; that is the main risk. Exclude the visualizer and browser views at first. First slice: manual stacks made from the tile menu, no drag.

**Re-check.** No stack or rotation of dashboard tiles exists; TileInstance is flat (layout.ts:70) and the only carousel is market/CardCarousel.tsx. The risk named is real and has one more part: config writes use updateInstance on the top-level tile list by instanceId (App.tsx streamDeck case, configSetterFor), so child config saves are lost unless they are routed into the stack. shareableConfig (profileIO.ts) also drops children on export, so shared stacks would arrive empty until handled.

**Where.** `app/src/state/layout.ts:70`, `app/src/App.tsx:1553`, `app/src/App.tsx:1981`, `app/src/state/profileIO.ts:74`

### Anything on the PC should be able to put a card on the hub: add a small local API and a hub:// link

`ideas-10` · Medium · New ideas · effort M

**What was seen.** Nothing outside the app can send it anything. The single-instance hook receives the arguments of a second launch but ignores them (_args). Marketplace data tiles poll https addresses, no faster than every 15 seconds, so a local build script, a home automation or a hardware button pad cannot reach the hub. The nearest thing is the phone notifications tile, which routes messages through the public ntfy.sh service using a guessable topic and a third-party phone app.

**Proposed change.** Phase one needs no server: handle arguments in the single-instance callback, so 'hub notify --title "Build failed" --level warn' and 'hub profile Gaming' work from any script or shortcut. Validate, cap lengths, treat all text as plain text, and allow only a fixed verb list (notify, progress, profile, viz). Phase two: an off-by-default HTTP listener bound to 127.0.0.1 only, with a random bearer token shown in Settings, requiring the Authorization header and rejecting any request with an Origin header so web pages cannot call it. Keep it separate from the phone server, which listens on all interfaces. Endpoints: POST /v1/cards { id, title, value, progress, level, ttl }, plus the same verbs. Cards appear in an 'Inbox' tile and, when marked important, in the shared alert layer; repeated posts with the same id update in place, so a render or download becomes a live progress ring. Provide copy-ready examples for PowerShell, curl and Home Assistant. This turns the hub into a place other tools target, without writing an integration for each.

**Re-check.** True: single-instance args are ignored (lib.rs:77) and http tiles are https only with a 15 s floor (viewSpec.ts). Overstated: home automation already reaches the hub by polling through the Home Assistant tile, and the ntfy manifest tells users to invent a long random topic. Corrections: that callback always shows and focuses the window, so verbs must branch before it or every notify steals focus; it fires only for a second launch, so handle cold-start args too; no hub command is on PATH, so ship a shim or document the exe path.

**Where.** `app/src-tauri/src/lib.rs:77`, `app/src-tauri/src/phone/server.rs:55`, `app/src/tiles/viewSpec.ts:45`, `bundles/tile-phonenotifs/manifest.json:10`

### Let people build a tile in the app: paste a data link, click the values you want, pick a look

`ideas-11` · Medium · New ideas · effort L

**What was seen.** Tiles made only of data already exist: view.json names an https source and one of five views (list, stat, rows, text, badge), with no code, so they are safe to share. Visualizers have an in-app editor and a visualizers_write command. Tiles have only tiles_list and tiles_read: to make one, a person hand-writes manifest.json and view.json in a hidden app folder using a small undocumented template language. The author guide in docs covers visualizers only, and publishing from the app covers layouts only. So the easiest thing to create is the hardest to start.

**Proposed change.** Add 'Make a tile' to the Library as a three-step panel with a live preview. Step 1: paste an https address and press Fetch, using broker_fetch. Step 2: show the response as a tree; clicking a value inserts its dot path, and clicking an array offers a list view. Step 3: choose a view, label, refresh interval and colour. Generate the manifest with exactly one net: permission for that host, run the existing viewSpec validator, and save through a new tiles_write command modelled on visualizers_write (same id check, atomic write, source 'local'). Secrets go into declared secret fields, never into the file; warn when the pasted address contains something that looks like a key. Add a sparkline view fed by a short in-memory history, since a number that moves is what makes these tiles attractive. First slice: stat and list views from a public address, saved locally. Second: publish through the existing review flow, which gives the store a supply of tiles beyond visualizers.

**Re-check.** True: visualizers_write exists, tiles have only tiles_list and tiles_read (lib.rs:176 area), and PublishLayout covers layouts only. Correction: view.json is not wholly undocumented; the Glasswing site docs page (site/ficus/docs/index.html) mentions it, though docs/scripted-visualizers.md does not cover tiles. The builder must refuse the tauri source kind and accept only http, and explain that broker_fetch rejects redirects and oversized replies. Local save first; publishing tiles is a separate piece.

**Where.** `app/src/tiles/viewSpec.ts:45`, `app/src-tauri/src/tiles.rs:72`, `app/src-tauri/src/lib.rs:176`, `app/src/library/PublishLayout.tsx:21`, `docs/scripted-visualizers.md:3`

### Add a "Your day" recap from data the hub already sees, and fix the tracking that would feed it

`ideas-12` · Medium · New ideas · effort M

**What was seen.** Active windows records time per app, but only inside the tile's own poll, so nothing is counted while the tile is absent from the active profile, and usePoll skips hidden windows. Only one day is stored: when the date differs, yesterday is thrown away. The day boundary comes from new Date().toISOString(), which is UTC, so for a user in New York the 'today' total resets at 7 or 8 in the evening. pomodoro.ts already does this correctly with local dates. Focus sessions keep only a count, and tracks played are not kept at all.

**Proposed change.** First slice, worth doing alone: use todayDateString from pomodoro.ts for the date, move sampling into a hook that runs whenever the feature is on, stop counting when the user is idle or locked, and keep 30 days. Then build the recap: at a chosen hour, or on opening the tile, a short animated sequence draws the day as a 24-hour ring coloured by app category, then focus sessions, todos finished, most-played artist and, for gamers, hottest GPU temperature and longest session. A weekly version compares with the week before without scolding. Everything stays on the PC, off by default with a plain explanation, with 'Delete history' and per-app exclusions; store app names only, never window titles. A 'Save as image' button renders a designed card containing only the items the user ticks. That image gives people a reason to show the app to others, which no current feature does.

**Re-check.** Counting only while mounted and visible, one day kept, and UTC dates are all true. The reset claim is wrong, and the real bug is worse: loadUsage already swaps in today when the date differs (foreground.ts:35), so the rollover check at ActiveWindowTile.tsx:51 never sees a mismatch and never clears. While the tile stays mounted the total carries over midnight and is saved under the new date; it resets only on a remount before the next save. Fix: hold the bucket date in state, compare it on each tick with todayDateString, archive and clear, and add tests (none exist).

**Where.** `app/src/state/foreground.ts:30`, `app/src/state/foreground.ts:35`, `app/src/components/ActiveWindowTile.tsx:25`, `app/src/components/ActiveWindowTile.tsx:41`, `app/src/state/pomodoro.ts:14`

### Share a dashboard with a link: click it, see it, and get it, instead of passing a JSON file around

`ideas-14` · Medium · New ideas · effort L

**What was seen.** Direct sharing means exporting a .2ndmonitor-setup.json or profile file, sending it, and having the other person save it and import it through the profile switcher. The desktop app registers no link type of its own: the only secondmonitor:// address in the code is the phone pairing one, and the single-instance hook discards the arguments a clicked link would deliver. The parts for a better flow exist: a versioned format whose exports carry only allow-listed settings, an importer that only adds tiles, a consent dialog that lists what else gets installed, and a generated wireframe preview that cannot leak what is on screen.

**Proposed change.** Add a 'Copy link' button beside Export. First slice, no server work: compress the setup JSON into the link fragment, for example https://<site>/get#s=..., since fragments are not sent to the web server. A static page draws the wireframe from the fragment and offers 'Open in the app' and 'Download the app', so every shared link also introduces the product. The app registers one desktop link type through the Tauri deep-link plugin, forwards it from the single-instance callback, and opens a preview: the layout drawn over the user's canvas, then Add as new profile or Cancel. Never apply anything on click alone. Use a scheme or path distinct from the phone's pair link. Cap the length at about 8 KB and point larger layouts to a store page. Treat the content as hostile: run parseSetupExport, and drop all button-grid actions on import, because the importer currently keeps tile config even though the exporter removes it. Second slice: store pages for layouts use the same open-in-app link.

**Re-check.** True: file-only sharing, args discarded (lib.rs:77), secondmonitor:// is only for phone pairing, and parseTile keeps config the exporter strips. Corrections: a setup file holds one orientation and merges into the current profile (mergeSetupTiles), so Add as new profile needs the profile format instead; missing bundles are not installed by file import, only by the store InstallLayoutDialog path, which the link flow must reuse. Apply the export allowlist on import, not only a button-grid drop. Validate before the callback acts, and test link registration on macOS separately.

**Where.** `app/src/state/profileIO.ts:186`, `app/src/components/profile.tsx:117`, `app/src-tauri/src/lib.rs:77`, `app/src/market/InstallLayoutDialog.tsx:25`, `app/src/state/layoutWireframe.ts:30`

### Call mode: when you join a Discord call, the second monitor becomes the call

`integr-19` · Medium · New ideas · effort L

**What was seen.** The app already receives join and leave, mute and deafen, and per-person speaking events in real time (discord_rpc.rs:407-496) and can mute, deafen and leave. Today that shows as 22 px avatars in a wrapped row capped at 96 px tall, inside a tile whose remaining space is a grid of server icons that do nothing when clicked. Profile automation reacts only to the foreground app and the connected display, so joining a call changes nothing. Speaking events also emit the entire RPC state, notifications included, on every start and stop.

**Proposed change.** On VOICE_CHANNEL_SELECT with a channel, grow the Discord tile into a call stage (or switch to a chosen profile): avatars at 72 to 120 px in a centred flex layout, a ring that swells on speaking start over about 120 ms and eases out over 400 ms, the current speaker drifting to the front with a FLIP transition, new people fading in and leavers sliding out, a call timer, and large Mute, Deafen and Leave buttons usable from across the desk. Muted-while-talking can pulse the Mute button if the user's microphone level is available. On leave, animate back to the previous layout. Add a call trigger to ProfileAutomation next to app rules, off by default with a one-time 'Use call mode?' prompt. Send a small discord_rpc:speaking {user_id, speaking} event instead of full state, and honour reduced motion by swapping movement for opacity.

**Re-check.** Not in the app today: profileAutomation.ts matches only foreground app and display, avatars are 22 px in a 96 px box, GuildIcon has no click handler, and SPEAKING events emit the full state. The RPC events and controls needed exist. For the builder: avatars are requested at size=32 and need 256 for a large stage, and a call trigger must save and restore the previous profile without fighting the 4 s app-rule debounce.

**Where.** `app/src-tauri/src/discord_rpc.rs:407`, `app/src-tauri/src/discord_rpc.rs:468`, `app/src/components/discord-tile.tsx:260`, `app/src/state/profileAutomation.ts:1`

### Make the Home Assistant tile live: instant updates, a device picker, and controls beyond on and off

`integr-21` · Medium · New ideas · effort L

**What was seen.** The tile polls every 10 s with one request per entity, so a light switched on the wall appears up to 10 s late. Users must type exact IDs such as light.kitchen into a small text box that appears only in edit mode, and a typo gives no message because failed entities are dropped (line 82). Every entity looks the same: a dot, a name and the raw state text. Lights have no brightness, and climate, media_player and cover entities are read-only because they are not in TOGGLEABLE_DOMAINS or ACTIONABLE_DOMAINS.

**Proposed change.** Hold one WebSocket to /api/websocket from Rust: auth with the stored token, get_states once, then subscribe_entities for the chosen IDs, with reconnect backoff and a visible 'Reconnecting' state. This replaces polling, gives updates in well under a second and avoids the webview's CORS limits. Use the get_states result for a searchable picker grouped by area and domain with friendly names. Render by domain: lights as a card whose fill rises with brightness and takes the lamp's colour, dragged to dim; climate as a dial; covers as a sliding blind; media players with artwork; sensors with a 24 h sparkline. Animate changes from the event, and update optimistically on press with a rollback if the state event does not arrive in 3 s.

**Re-check.** Current limits are as described: 10 s polling per entity, typed IDs in edit mode only, five toggle domains. Corrections: get_states does not include areas, so grouping by area needs the area, device and entity registry calls. No WebSocket client crate is a direct dependency in Cargo.toml, so one must be added. Build integr-10 first with plain Rust REST calls and typed errors, then add the socket and picker, and leave the dials and sparklines for a later step.

**Where.** `app/src/state/homeAssistant.ts:80`, `app/src/state/homeAssistant.ts:86`, `app/src/components/HomeAssistantTile.tsx:18`, `app/src/components/HomeAssistantTile.tsx:191`

### Make day one feel alive: a new user already owns every tile and visualizer the store would promote

`market-14` · Medium · New ideas · effort L

**What was seen.** Every tile and visualizer folder in bundles/ also ships as a seed zip in app/src-tauri/resources/seed, and plan_seeds installs them all on first run. buildShelves never considers whether an item is installed, so Featured, New and Most installed on a fresh machine are filled with things the user already has, each ending in an 'Installed' button. What remains to discover from this repo's own content is mainly MilkDrop presets. Every shelf is the same small card row, so nothing stands out, and at 1920 x 1080 with two shelves half the front page is empty.

**Proposed change.** Build a front page that always has something to do. 1) A large hero with one weekly pick, playing its looped media, with a single 'Try it' button; drive it from a server collection with a reserved slug. 2) Rank items the user does not own first in Featured, New and Most installed, and move owned ones to 'Already yours, try these', where the button applies them. 3) Hold back 10 to 15 strong visualizers from the seed set so the first visit has real discoveries. 4) Mood rows for presets (calm, neon, retro) from tags, as wide posters. 5) A 'Surprise me' button that applies a random permission-free visualizer for 30 seconds with Keep or Next. Keep fonts, spacing and tokens shared with the dashboard.

**Re-check.** Checked: all 70 bundle folders have a seed zip and buildShelves never looks at installed, so the premise holds. Lowered because this is five features in one. Build first: rank items not owned ahead of owned ones, and an Already yours row (small change in catalogShelves.ts). Holding back seeds is possible but has costs: seed_zip_for is the offline install fallback, scripts/bundles.mjs seed zips every folder so it needs an exclude list, and bundle:bars must stay because it is the default vizMode. A reserved collection slug would show as an ordinary shelf in older app versions. The hero, mood rows and Surprise me are separate work and depend on market-4 and market-15.

**Where.** `app/src/state/catalogShelves.ts:115`, `app/src/state/catalogShelves.ts:151`, `app/src-tauri/src/seed.rs:148`, `app/src/market/MarketShelf.tsx:29`

### Let people try a visualizer on their own music before installing it

`market-15` · Medium · New ideas · effort L

**What was seen.** canLivePreview requires the bundle to be installed, so an uninstalled visualizer shows only a still image, usually 576 x 194. How it reacts to the user's music is the whole point, and it is the one thing the store cannot show. The parts exist: marketplace_install_blocking already downloads and checks a zip against the signed hash, entries_of reads it in memory, and LivePreview runs a bundle in the sandbox with a frame cap, a limit on concurrent previews and an off switch after errors.

**Proposed change.** Add marketplace_try(url, id, version, sha256) that performs the same download and hash check but returns manifest and main.js in memory without writing to disk. Give SandboxVizSurface a source prop as an alternative to bundleId, with broker permissions forced to none, and offer it only for bundles that declare no permissions. In MarketDetail put 'Try live' on the hero: the still cross-fades into the running visualizer fed by spectrumRef. Add 'Try full screen on my dashboard' for 30 seconds with Keep (a normal install) or Go back. Do not count a try as an install on the server. Dispose of the frame on close, and never start one just from hovering.

**Re-check.** Feasible and not present today; canLivePreview needs an installed folder. Easier than described: SandboxVizSurface already has a localSource prop that skips the disk read and grants no broker permissions (viz-sandbox-surface.tsx:116 and 245), but its object must keep a stable identity and it still needs a non-null bundleId. Give the try its own id prefix so settings do not mix with an installed copy, and pass stereo and sync flags, which the localSource path turns off or skips. Not counting a try needs a server change, because GET bundle always adds one to downloads (index.rs:147). Lowered to medium: every visualizer in this repo is already seeded, so there is little to try until market-14 holds some back or outside authors publish.

**Where.** `app/src/components/previewSource.ts:49`, `app/src/components/LivePreview.tsx:48`, `app/src-tauri/src/marketplace.rs:2029`, `app/src/market/MarketDetail.tsx:72`

### New idea: Ambient mode, so the monitor eases into a calm scene instead of a frozen frame when music stops

`motion-10` · Medium · New ideas · effort L

**What was seen.** In every performance mode except 'uncapped' the visualizer is paused outright whenever livePlayback.playing is not true, and the default mode is 'balanced'. So by default pausing a song stops the hero dead on whatever frame it had, and it stays there. The gentle idle animation and its 30 then 12 fps staging in idlePace.ts are only reached in uncapped mode. The largest surface in the product is a still image for much of the day, which for a second monitor is its most common state.

**Proposed change.** On pause, ramp the visualizer's level to zero over about 1.5 s, then stop drawing and cross-fade to an ambient layer. Ambient is a compositor-only scene: the last cover or the theme colours as two or three large pre-blurred gradient sprites drifting by transform over 40 to 90 s, with a large clock and the next event or the weather. After a configurable idle time (5 or 10 minutes) other tiles can dim to about 60 percent; any mouse movement over the window or playback restores them in 250 ms. It also reduces static-image wear on OLED screens if the clock shifts a few pixels each minute. Offer Off, Calm and Full; keep it off in Battery mode, paused when isAppHidden(), and static under reduced motion. Budget: measure on the packaged app and hold it close to today's paused cost.

**Re-check.** True: App.tsx:1617 pauses the viz in every mode but uncapped when livePlayback.playing is not true, default perfMode is balanced, and animateFrame returns false when blocked, so the last frame stays. It is wider than stated: with no media session (a game or call) the viz is frozen even while live audio flows. Resume on spectrumRef live as well as playback before treating it as idle. The pause is deliberate and gives near-zero idle cost, so ship ambient as opt-in or Calm until measured on the packaged app. The 1.5s ramp needs paused to be delayed, since a paused surface receives no frames. In glass mode tiles over the viz keep their backdrop blur (App.tsx overViz), so moving sprites behind them are costly; use a static scene there.

**Where.** `app/src/App.tsx:1617`, `app/src/App.tsx:298`, `app/src/state/idlePace.ts:20`, `app/src/components/viz.tsx:205`

### Let the hub span the desk: one window per monitor, each with its own profile

`multimon-12` · Medium · New ideas · effort L

**What was seen.** The app is built around one window. Rust looks up the label main in the tray, single-instance and sysmon code, WINDOW_VISIBLE is one global flag, a single activeProfileId drives the canvas, and the single-instance plugin redirects a second launch to the existing window. Someone with three monitors, or a main screen plus a small bar display, can use the hub on only one of them.

**Proposed change.** Ship in two steps. First, 'Add a panel on this display' opens a second window hub-2 that renders only the canvas for a chosen profile, with no settings or market, and reads tweaks from the main window through events so there is one writer. Second, a desk map in Settings where profiles are dragged onto monitors. Native work: a per-window visibility map with window_visible() true if any is visible, emit to all windows, state restore per label, and a separate narrow capability for panel windows. Default panels to one visualizer at most and share the frame budget. Risk: each WebView adds memory and GPU cost, so cap at two extra panels and measure first.

**Re-check.** Single-window design verified: main is hard-coded in tray.rs, lib.rs and sysmon.rs, there is one WINDOW_VISIBLE flag and one activeProfileId, and app-commands.json allows only the main webview. No multi-window work exists. Tauri 2 emit already reaches all targets, so events need less work than stated. The isPhone mode and src/phone relay are a precedent for a second reduced client. Large job; measure WebView memory first.

**Where.** `app/src-tauri/src/lib.rs:77`, `app/src/App.tsx:1369`, `app/src-tauri/capabilities/app-commands.json:6`, `app/src-tauri/src/tray.rs:23`

### Add a backdrop mode: the hub sits behind other windows and never takes focus from a game

`multimon-13` · Medium · New ideas · effort M

**What was seen.** The hub has two layers today: an ordinary window, or F11, which is always on top (App.tsx:983). There is no always-on-bottom, click-through or no-activate option anywhere in the source, and those window permissions are not granted. In F11 any window the user drags to that monitor disappears behind the hub until F11 is pressed again. A click on the hub, such as skipping a track, activates it and takes keyboard focus from whatever is running on the main screen.

**Proposed change.** Add a 'Window layer' choice. Normal. Backdrop: setAlwaysOnBottom(true), so apps dragged over the hub stay in front; it would sit under the taskbar, so fill the work area rather than the full monitor. Hands-off: setFocusable(false), so buttons work without activating the window; switch it off automatically when a text field, edit mode, Settings or a web tile needs the keyboard. Expose all three in the tray menu so there is always a way back. Start with Backdrop, which is the smaller step. Test that WebView2 child windows respect no-activate, because clicks may still move focus to them.

**Re-check.** True: no always-on-bottom, click-through or no-activate use exists, and F11 is always on top. setAlwaysOnBottom, setFocusable and workArea are all in the installed Tauri API, so Backdrop is feasible once the permission is granted; it must be exclusive with always-on-top. Do not commit to Hands-off yet: the WebView2 child window may take focus on click despite WS_EX_NOACTIVATE, which was not tested. Ship Backdrop and treat Hands-off as a spike.

**Where.** `app/src/App.tsx:983`, `app/src-tauri/src/tray.rs:46`, `app/src-tauri/capabilities/default.json:6`

### GPU usage shows n/a on AMD and Intel PCs unless the user installs another program

`native-8` · Medium · New ideas · effort M

**What was seen.** sample_gpu relies on NVML, which exists only with an NVIDIA driver. The fallback reads LibreHardwareMonitor's WMI data and works only while that separate tool is running, at roughly 5 second granularity. Otherwise the cell reads n/a with the text no GPU data, NVIDIA driver or LibreHardwareMonitor needed. The app's own GPU figure in the status bar (sample_app_gpu) returns None off NVIDIA too. NVML also reads device 0 only, so a hybrid laptop shows the discrete card even when the integrated GPU drives the dashboard. For a public Windows release this is an empty quarter of the system tile on a large share of machines.

**Proposed change.** Use the counters behind Task Manager. Enable the Win32_System_Performance feature, open one PDH query with PdhAddEnglishCounterW on GPU Engine(*) Utilization Percentage and GPU Adapter Memory(*) Dedicated Usage, and collect on the existing sampler tick. Instance names carry pid, adapter LUID and engine type: sum per engine across pids, then take the busiest engine per adapter, which matches Task Manager. Filtering by our own pids gives the app's share for every vendor. Get adapter names from DXGI and match on LUID, and let the tile show the busiest adapter. Keep NVML for temperature and power. Put instance parsing in a pure tested function, and measure the wildcard query cost; collect every 2 seconds if it is significant.

**Re-check.** sysmon.rs:342-375 returns n/a without NVML unless LibreHardwareMonitor is running; sample_app_gpu returns None without NVML; both use device_by_index(0). windows 0.58 has the Win32_System_Performance feature, not yet enabled in Cargo.toml. PDH rate counters need two collections before the first value, so show a pending state on the first tick rather than 0.

**Where.** `app/src-tauri/src/sysmon.rs:342`, `app/src-tauri/src/sysmon.rs:359`, `app/src-tauri/src/sysmon.rs:295`, `app/src-tauri/src/temps.rs:42`

### Make Hub Remote a real remote: switch the PC's profile, visualizer and brightness from the phone

`phone-15` · Medium · New ideas · effort L

**What was seen.** The phone is a second, separate dashboard. tweaks_load and tweaks_save go to the phone's own file (route.rs:26-27), emitted events stay on the phone (shim.ts:106-110), and window commands are no-ops, so despite its name Hub Remote cannot change what the monitor shows. The phone menu offers only Settings, Switch PC, Notifications, Community and Your profile. For someone with several monitors, changing the big screen from the sofa or mid-game is the most obvious use of a paired phone.

**Proposed change.** Add a 'This PC' sheet to PhoneDashboard with a live miniature of the desktop layout: tile rectangles in the active profile's colour, taken from state and not a video stream. Swiping changes profile and the thumbnail and monitor crossfade together; below it are next and previous visualizer, a dim slider, edit lock and 'Show this tile on the PC'. Implement with a small typed channel: a new Route::Remote for hub_remote_state and hub_remote_action, delivered to the desktop webview beside startPhoneRelay, which calls the existing handlers such as selectProfileManually. Allow only a fixed list of actions. Push state changes back as one event so several phones stay in step. Ship profile and visualizer switching first.

**Re-check.** Not present today: tweaks are per phone (route.rs:26-27), emits stay local (shim.ts:106-110), and there is no remote state channel. selectProfileManually (App.tsx:1375) and the visualizer cycling at App.tsx:1337 can be driven from beside startPhoneRelay (App.tsx:1220). Correction: I found no brightness or dim setting for the hub in app/src, so the dim slider is a new desktop feature and should be left out of the first version. Selecting a profile this way also pauses profile automation, which the phone should show.

**Where.** `app/src/phone/shim.ts:106`, `app/src-tauri/src/phone/route.rs:26`, `app/src/phone/PhoneDashboard.tsx:209`, `app/src/phone/relay.ts:37`

### Show people what each installed tile actually contacts, with a pause switch

`security-12` · Medium · New ideas · effort M

**What was seen.** Permissions appear before install as a list of hosts. Afterwards the app shows nothing about what a tile did: there is no record of requests, refusals or key use, although every tile request already passes through one point (brokerDecide, then broker_fetch). A dashboard that runs all day with community tiles is an unusually good place to make this visible, and a public release needs a clear answer to 'what is this thing doing?'.

**Proposed change.** Keep a small in-memory record per bundle: host, last contact, count today, bytes, refusals, and whether a key was attached. Never store URLs or bodies. In Library, give each tile a 'What it does' section: one row per approved host with a 24-hour sparkline, 'last contacted 2 min ago', and a key icon where a credential goes. Unused permissions read 'never used'. Add a per-tile Pause network switch that makes the broker refuse and leaves the tile showing its last data with a small paused mark, and a Forget key button. In edit mode, a tile that is fetching can pulse a thin edge in the accent colour, and stay still under reduced motion. Bundles with no permissions show a plain 'Works offline' badge, once security-3 makes that true.

**Re-check.** No request history or network pause exists in the app. Correction for the build: there are two request paths, DeclarativeTile.tsx:297 for tiles and makeBrokerHandler in viz-sandbox-surface.tsx for visualizers, so record in both or in a shared wrapper. An in-memory record starts empty after each restart, so label it since the app started unless counts are saved. Built-in tiles fetch directly and would not appear.

**Where.** `app/src/components/DeclarativeTile.tsx:297`, `app/src/market/PermissionList.tsx:11`, `app/src/library/LibraryView.tsx:104`

### Add a signed revocation list so a bad bundle is switched off on machines that already installed it

`server-15` · Medium · New ideas · effort L

**What was seen.** The signed payload is only the bundles array; it has no field for withdrawn versions. Even once a takedown exists, removing a row from the index only stops new installs, and nothing tells a client that a copy it already has is unsafe. generated_at sits outside the signed string (index.rs line 92), and verify_body does not look at it, so someone who controls the connection or hosting can serve an old, validly signed index for ever and hide a removal.

**Proposed change.** Add a second signed document, GET /revocations.json: {seq, issued_at, expires_at, entries: [{id, versions or '*', sha256, severity: 'disable'|'warn', reason, url}]}, signed over its exact bytes with the index key and a domain prefix so signatures cannot be swapped. The client fetches it at startup and every 6 hours, even if the store is never opened, stores the highest seq seen and refuses a lower one. For 'disable' it stops the sandbox, keeps the user's settings, and shows a calm card in the tile's place with the reason and Replace or Remove buttons. For 'warn' it shows a badge. Drive entries from the hide-bundle action with a 'also disable installed copies' checkbox limited to admins. Add a signed generated_at to a new index envelope. If the list is unreachable, keep running and use the last verified copy.

**Re-check.** The gap is real: no revocation code exists in app or server, and generated_at is outside the signed string and unchecked. Medium as an idea: code bundles are reviewed and sandboxed, and server-3 must exist first. Corrections: installed.json records id, version, kind and origin but no sha256 (marketplace.rs write_installed_marker), so match on id and version or start storing the hash. Bundled seeds share ids with the store, so seed sync must respect the list or it reinstalls a disabled bundle. A hostile host can still withhold the list, so expires_at only helps if the app shows a stale warning.

**Where.** `server/src/index.rs:91`, `server/src/index.rs:54`, `app/src-tauri/src/marketplace.rs:1773`

### Give creators a stats page and rank the store by real recent use instead of an inflatable lifetime counter

`server-16` · Medium · New ideas · effort M

**What was seen.** The only usage signal is bundles.downloads, a lifetime counter that download() raises on every GET with no deduplication or sign-in, so a loop can push any bundle to the top. There is no history, so the server cannot say what is popular this week, and reviews.rs notes that no per-user install record exists. A creator sees one total per version from /submissions/mine, with no view of trends, favourites or ratings over time.

**Proposed change.** Add a table bundle_daily(bundle_id, version, day, installs, updates). Count at most one install per bundle per day for each daily-salted hash of the client IP, throwing the salt away each day so nobody can be tracked; the client sends ?reason=install or update. Compute a trending score hourly as recent installs with a 7 day half-life plus weighted favourites and a Bayesian rating, and publish it in an unsigned GET /stats. The store then gets Trending this week, Rising and New from creators you follow shelves. Add GET /creator/stats for a page with a 30 day install sparkline, version adoption, rating trend and latest reviews. For signed-in users record installs in a private table so reviews can show 'Installed'. State the counting in the privacy text.

**Re-check.** index.rs 146 adds one per GET with no sign-in or dedupe, catalogSort.ts 51 sorts by that number, and the only creator view of it is a total. No trending or stats code exists in app or server. Depends on server-7: hashing client_ip is worthless for dedupe while the caller can choose the address. The desktop client must send the reason parameter from Rust in marketplace_install, and older versions will not, so treat a missing reason as unknown.

**Where.** `server/src/index.rs:146`, `server/src/submit.rs:300`, `server/src/reviews.rs:12`, `server/src/social.rs:243`

### Edit mode handles one tile at a time: add multi-select, stacking order and full keyboard control

`shell-13` · Medium · New ideas · effort L

**What was seen.** Selection is a single selectedInstanceId string, so there is no way to move, align or remove several tiles together. Stacking is plain DOM order from the tiles array with viz first (paintOrder), and the panel called Layers only selects: it has no reorder, so a tile hidden beneath another cannot be brought forward without moving the one on top. That panel is anchored to the bottom with overflow hidden and no maximum height or scrolling, so a long list runs off the top of the screen. The key handler offers arrows and undo/redo in edit mode but no Delete, Duplicate, select all or way to step between tiles, and clicking empty canvas does not clear the selection.

**Proposed change.** Replace the string with an ordered selection set in a useEditSession hook. Shift or Ctrl click toggles, dragging on empty canvas draws a marquee, clicking empty canvas clears. Group drag applies one delta, clamped by the group's bounds, writing DOM geometry per member and committing once so it is one undo step. Show a small floating bar on the selection: align left/centre/right/top, distribute, match size, duplicate (multi-instance types only), bring forward, send back, remove. Make Layers rows draggable to reorder the array, listed front to back, with scrolling. Keys: Tab and Shift+Tab to step, Delete to remove, Ctrl+D duplicate, Ctrl+A all, Ctrl+] and Ctrl+[ for order. Announce selection and moves through an aria-live region.

**Re-check.** Facts hold: single selection string at App.tsx 665, no Delete, duplicate or select-all key, and the Layers panel only selects, with overflow hidden and no max height. The app does not already do this. Corrections: the effect at App.tsx 1410-1413 re-selects the first tile whenever selection is empty, so clearing cannot work until it is removed. paintOrder always draws viz first, so the viz row must be pinned at the back of the Layers list. Handle Tab only while focus is on the canvas, or keyboard users cannot reach the toolbar.

**Where.** `app/src/App.tsx:665`, `app/src/App.tsx:1236`, `app/src/components/edit.tsx:394`, `app/src/components/edit.tsx:419`, `app/src/state/layout.ts:686`

### Add a light Paper theme and a High contrast theme, with automatic day and night switching

`visual-14` · Medium · New ideas · effort L

**What was seen.** All four surfaces are dark. appTheme.ts records that the fourth design, Paper, was held back because about 1,100 white-alpha text styles had to move to tokens first; the current code still has no text token and still hard-codes white text (94 uses of color '#fff' plus about 600 white-alpha text colours), so that blocker is open. Other blockers are option backgrounds fixed at dark hex, black text assumed on accents, pastel status colours that vanish on white, and no color-scheme declaration. Nothing reads prefers-contrast or forced-colors either. A bright white-walled office is a common home for a second monitor, and a black slab beside a light desktop looks out of place.

**Proposed change.** After the token pass, add 'paper' (canvas #EFEBE3, tile #FBF9F5, ink text at 92/68/56%, warm hairlines, soft 0 1px 2px shadow, 10 px corners) and 'contrast' (pure black, white text, solid 1px white borders, no blur, 2 px yellow focus). Extend SurfaceThemeTokens with text, fill, line, status and scheme fields and set color-scheme from it so native selects and scrollbars follow. Clamp the accent per theme: on Paper lower its lightness until it reaches 4.5:1. Keep the visualizer and its overlay text dark in every theme. Then offer 'Match Windows', 'Always' and 'Sunrise to sunset' (sun times are already computed for the Sun tile), crossfading over 600 ms, and pick 'contrast' on first run when prefers-contrast is more. Replace the Surface dropdown with four live thumbnail cards.

**Re-check.** All four surfaces are dark, appTheme.ts 24-26 records Paper as held back for text tokens, and nothing reads prefers-contrast or forced-colors; the only colorScheme use is one date input. 94 uses of color #fff match. Not present already, and SunTile has sun times. Blocked on visual-6 and visual-12, so not a quick win. Liquid glass overrides the four surface variables, so glass must be off or handled for Paper. Contrast is the cheaper half and can ship first.

**Where.** `app/src/state/appTheme.ts:24`, `app/src/state/appTheme.ts:84`, `app/src/styles.css:5`, `app/src/components/settings.tsx:868`

### Add a shared finishing layer to the bundle API: bloom, trails and user-adjustable parameters

`viz-16` · Medium · New ideas · effort L

**What was seen.** The viz object (sandbox-html.ts:194-226) offers a canvas, bins, settings and callbacks but no drawing help. Glow is hand-made per bundle: bars sets shadowBlur for each of 64 bars and 64 peak markers every frame, and scope, orbital, strings and constellation also use shadowBlur, while most canvas styles have none, so the catalogue looks uneven. Users cannot tune an installed visualizer either: manifest.config is validated (manifest.ts:199) but only DeclarativeTile reads it, and viz.settings is reachable only from code. The authoring doc omits sync, stereo, surface and config.

**Proposed change.** (1) Parameters first, as the cheapest gain: extend ConfigDecl with range, color, select and toggle, render them in a 'Tune' popover on the viz tile, store under scripted.settings.<id> and push { type:'settings' } live to viz.on('settings'). (2) viz.fx: a shim-owned WebGL2 pass enabled with viz.fx.enable({ bloom:0.6, threshold:0.7, trails:0.85, vignette:0.3 }). The bundle draws to its 2D canvas; the shim uploads it, runs a half-resolution blur chain and composites to a second canvas. Skip it in Battery and when frames run slow. (3) Complete the doc's field table and add editor completion. Convert bars and scope first as proof.

**Re-check.** Facts hold: viz has no drawing helpers, five bundles use shadowBlur, only DeclarativeTile reads manifest.config (DeclarativeTile.tsx:245), and the doc omits sync, stereo, surface and config. Correction: config types are checked twice, in app/src/sandbox/manifest.ts and server/src/manifest.rs:361, and both reject anything but text and number. The server must be deployed first, and already-released apps will refuse to load a bundle that uses the new types. Add a separate optional field that old validators ignore instead of new config types. Ship parameters and docs first; treat viz.fx as its own project.

**Where.** `app/src/sandbox/sandbox-html.ts:194`, `app/src/sandbox/manifest.ts:199`, `bundles/bars/main.js:67`, `docs/scripted-visualizers.md:1`

### Split App.tsx so one setting change no longer re-renders every tile

`shell-14` · Medium · Performance · effort L

**What was seen.** All settings, profiles, todos, pet and timer state live in one useTweaks object at the root, and App also holds selection, overlay flags, unread count, bar hover and toast state. Any change re-runs App, which rebuilds every TileFrame with new onSelect and onChange closures and new children, and TileFrame is not memoised. The 0.7.3 work memoised 22 tile components plus MapView, but VizHero, Discord, Claude, mixer, Spotify, the three music tiles, Notes, Stream Deck, Pomodoro, Pet, Scratchpad, StreamChat and Declarative tiles are not, and several receive inline callbacks. So revealing the auto-hidden bar or ticking a todo reconciles those tiles. App already avoids 1 Hz root updates, so this is wasted work on interactions and track changes rather than constant load; I did not profile it.

**Proposed change.** Extract in this order, each step shippable. 1: move TopChrome, WindowControls, BottomStatus, ShortcutsOverlay and ThemeToast to app/src/shell/ (no behaviour change, about 520 lines). 2: move migrateTweaks, TweakState and defaults to state/tweaksSchema.ts and test them directly. 3: move native-sync effects (glass, EQ, audio source, perf mode, zoom, presence, F11) into hooks. 4: useOverlays and an OverlayHost. 5: a selector-based tweaks store on useSyncExternalStore, so components subscribe to the keys they use. 6: replace the renderTile switch with a registry of type to component, each taking only instanceId and reading its own settings, inside a memoised TileHost with stable id-based callbacks. Use React Profiler counts for 'toggle bar', 'select tile' and 'add todo' before and after as the acceptance test. Do steps 1 and 2 first: they are low risk and make the rest reviewable.

**Re-check.** Checked: useTweaks sits at the App root, TileFrame is not memoised and gets new closures and children each render, exactly 22 tiles plus MapView use React.memo, and every unmemoised tile named has none. The cost is unprofiled, as the finding says, so treat it as maintainability first. Steps 1 and 2 are safe alone; take the before and after Profiler counts before starting steps 5 and 6.

**Where.** `app/src/App.tsx:561`, `app/src/App.tsx:1553`, `app/src/App.tsx:1958`, `app/src/App.tsx:1978`, `app/src/state/useTweaks.ts:139`, `app/src/components/TileFrame.tsx:29`

### The product goes by five names, and changing the installed one after launch would leave existing users with two copies

`release-13` · Medium · Release readiness · effort M

**What was seen.** The installer and window say Second-Monitor Hub by Bigollie8, the README says 2nd Monitor Hub, the changelog, error screen and release titles say 2ndMonitor, the phone app is Hub Remote, and the theme hint in appTheme.ts calls it Ficus by Glasswing. The name is structural as well as cosmetic. Tauri's NSIS template derives the default install folder, the uninstall registry key and the autostart entry from productName, and the updater manifest job depends on the resulting file names. Changing productName later means an update can install beside the old copy, leaving two uninstall entries and a stale autostart entry. The cost of the rename grows with every public install.

**Proposed change.** Choose the public name and publisher before 1.0, and make the publisher match the legal name on the signing certificate. Keep identifier com.secondmonitor.hub unchanged so settings, secrets and window state survive. If productName changes, ship it in one pre-1.0 release with an NSIS_HOOK_PREINSTALL that detects the old uninstall key, removes the old program files in update mode without touching app data, and moves the autostart entry. Test updating from 0.9.23 on a clean VM. Then replace the display strings in the window title, error screen, tray, README, release title and changelog from one constant.

**Re-check.** The mixed names are real, and the upstream Tauri NSIS template keys the install folder and uninstall entry on PRODUCTNAME. The two-copies problem happens only if productName is changed, so this is an owner decision, not a live fault. Engineers must not rename productName on their own. Aligning display strings to the current Second-Monitor Hub is safe now. Changing publisher is structural too: the template stores the remembered install path under a manufacturer key.

**Where.** `app/src-tauri/tauri.conf.json:3`, `app/src-tauri/tauri.conf.json:44`, `README.md:1`, `app/src/main.tsx:16`, `.github/workflows/release-build.yml:129`, `mobile/app.json:3`

### Test the real installer automatically and give updates a beta channel, so a bad build never reaches everyone at once

`release-16` · Medium · Release readiness · effort M

**What was seen.** The tests cover source modules; no workflow installs or launches the packaged app. The release workflow's own header says it cannot be tested end to end without pushing a tag. The updater has a single endpoint serving releases/latest, so every installed copy is offered a new version within its next 6-hour check, and there is no opt-in group to catch problems first. The changelog shows why this matters: 0.9.19 was a crash hotfix released on the same day as 0.9.18. The release profile uses panic = abort, so a native fault on some hardware closes the whole app.

**Proposed change.** Smoke test: after the Windows build, install the setup exe silently with /S on a clean windows-latest runner, launch the app, wait for the start line that crash_log::install already writes and for a new line written when the frontend has mounted, fail on any panic line, then uninstall and assert that the program folder, uninstall key and autostart entry are gone. Also install the previous public version first and upgrade over it, checking that tweaks.json survives. Channel: publish pre-release tags to a separate beta.json on a fixed release in the public repo, and add Settings, System, Update channel (Stable or Beta). Do the check from Rust through the updater builder with a chosen endpoint, since the JavaScript check uses the configured one. Promote to stable by copying the tested manifest rather than rebuilding.

**Re-check.** Gaps are real: one updater endpoint, no packaged-app test. Three corrections. The VERSION_HEADING regex in scripts/changelog.mjs accepts only x.y.z, so a beta tag fails release notes. The v* triggers would build and announce a beta as a normal release, so filter them. Promoting by copying the beta manifest would give stable users a binary that reports a beta version and would fail the release-5 tag check; rebuild from the same commit with the final version instead. Do the smoke test first and the channel second.

**Where.** `.github/workflows/release-build.yml:120`, `app/src-tauri/tauri.conf.json:64`, `app/src-tauri/src/crash_log.rs:76`

### No real performance measurement gates a release; the only perf script simulates a clock

`render-14` · Medium · Release readiness · effort M

**What was seen.** perf-audit.ts describes itself as a simulated vsync trace and not a CPU/GPU benchmark. The 0.9.20 audit lists idle CPU/GPU, pause and resume, and an 8 to 12 hour memory run as high-priority measurements still to do, and the 0.9.21 follow-up says its build had not been installed and that startup time and background cadence were not measured. None of the three workflows in .github/workflows checks bundle size or performance. Meanwhile SessionLog already records process-tree CPU, RAM and GPU, draw rates and long tasks, with JSON export, so most of the instrument exists and is unused in the release process.

**Proposed change.** Turn SessionLog into a repeatable soak. Add a hidden launch flag (--perf-run scenario.json) that loads a fixture profile, enables perfDebug, steps through scenarios (silence, music with a bundled test tone, Settings open, minimised, tray, 60 s drag script), writes the session JSON to the app data folder and exits. A Node script compares it with a checked-in baseline per machine and fails on set budgets, for example tray CPU under 1%, silent idle GPU under 3%, RAM slope under 5 MB per hour after warm-up. Run it on the dev box before tagging, with one overnight run per minor version. In CI add only the deterministic part: an entry chunk size limit. Publish the figures on the release page; 'uses under X% while you game' is a selling point.

**Re-check.** True: perf-audit.ts calls itself a simulated trace, no workflow checks size or performance, and the audit docs list the native measurements as still to do. Effort is L rather than M: the app reads no command-line arguments today, and scripted scenarios plus fixtures are new. Start with a CI entry-chunk size limit and a documented manual SessionLog run with a stored baseline, then automate. Set budgets from measured numbers, not the guesses in the proposal.

**Where.** `app/scripts/perf-audit.ts:1`, `docs/performance/2026-09-19-audit.md:9`, `docs/performance/2026-09-27-background-playback.md:62`, `app/src/perf/perfLog.ts:1`

### Picking an app as the visualizer source can attach to the wrong process and show silence while claiming it is live

`audio-6` · Medium · Stability · effort M

**What was seen.** match_sessions resolves an exe to the first matching (exe, pid) pair. The list comes from mixer::capture, which computes an active/inactive priority but uses it only for per-pid dedupe, then re-sorts by name and pid (433-438) and drops the state. So when one exe has audio sessions in two unrelated processes (two browser profiles, two instances of a player, a helper process with an idle session), the lowest pid wins even if it is inactive and the other one is playing. Process loopback includes that pid's child tree only, so a sibling process is not captured, and live_exes still reports the app as live. A lower-pid idle session appearing later also counts as 'moved' in apps_stale and tears down a working capture, and apply() rebuilds every selected app, not just that one.

**Proposed change.** Expose session state on AppSession (active: bool) and have session_pairs return (exe, pid, active). In match_sessions, choose in this order: the pid currently captured if it still has a session and no other candidate is active while it is not; then an active session; then the first. Better still, capture every distinct root pid for the exe: collapse pids whose ancestor is already in the set, using a Toolhelp process snapshot, and sum them, with an overall client cap. The stickiness rule stops needless rebuilds. It is pure code, so extend the existing match_sessions tests with two-pid cases.

**Re-check.** True: match_sessions takes the first pair (audio_source.rs 157-161), and mixer.rs 426-438 drops the active state then sorts by name and pid. The browser-profile example is weak, since profiles normally share one browser process tree; separate instances and helper processes are the real cases. Build only the active flag plus stickiness. The ancestor-collapse part needs a Toolhelp feature that is not in Cargo.toml and one capture per pid, so leave it out for now.

**Where.** `app/src-tauri/src/audio_source.rs:160`, `app/src-tauri/src/mixer.rs:433`, `app/src-tauri/src/audio.rs:777`

### The marketplace address is a single home-IP host with no fallback, so one dead box takes the whole store offline

`hosting-10` · Medium · Stability · effort M

**What was seen.** cfgUrl returns one URL and loadIndex tries only that. The signed index is cached in localStorage with no expiry, which is good, but a new install has no cache and bundle zips and previews are not mirrored anywhere. Browsing and installing need no server logic: the index is signed and each zip is checked by hash, so any static host can serve them safely. The updater already works this way from the public repo Bigollie8/2ndmonitor-releases, which answered 200 today while the marketplace was down.

**Proposed change.** After each approval, have the server or a scheduled job export index.json, zips and previews to a public GitHub repo or an object store with a CDN. In the app, try the primary, then the mirror, for index, bundle and preview reads only, with the same signature and hash checks; writes stay on the primary. Ship a signed index snapshot in the installer so a first run during an outage still shows the catalogue.

**Re-check.** True that there is one URL and no mirror, but the dashboard, 69 seeded bundles and a cached index keep working, so this is resilience work, not a launch blocker. The proposal needs changes: a static host cannot serve both /bundle/id/version as a file and /bundle/id/version/preview beneath it, so the mirror needs its own path layout and client code. The signature covers only the bundles array, not generated_at, so a stale mirror could keep offering a withdrawn bundle; add a signed timestamp or a revocation rule first.

**Where.** `app/src/state/marketplaceConfig.ts:15`, `app/src/state/useCatalogData.ts:123`, `app/src/state/indexCache.ts:38`

### Mixer and per-app visualizer sources only see apps playing on the default output, so audio sent to a second device is invisible

`audio-7` · Medium · Flow and usability · effort M

**What was seen.** winimpl::capture enumerates every active render device for the dropdown but activates IAudioSessionManager2 only on the eConsole default device (406). for_each_session, which applies volume and mute, does the same (606), and source_options reuses that snapshot. An app routed elsewhere in Windows' per-app output settings (Discord on a headset, music on speakers, a game on an HDMI display) has no mixer row, cannot be picked as a visualizer source, and an already selected one is reported as not playing. The per-app capture itself is by process, so it is only the session lookup that blocks it. People with several monitors and outputs are this product's audience.

**Proposed change.** Loop over the already enumerated active endpoints, collect sessions from each, and tag AppSession with device_id and device_name. Dedupe by (pid, device). In the tile, group rows under a small device heading only when more than one device has sessions, so the common case looks the same. Make for_each_session visit all endpoints, or take a device_id. Skip an endpoint that errors instead of failing the whole snapshot (today any `?` in the loop at 412-417 blanks the tile). Watch cost: activation per device each second, so cache the managers per device id and refresh on device-list change.

**Re-check.** mixer.rs 406 and 606 activate the session manager on the eConsole default device only, and audio_source.rs 114 reuses that snapshot, while process loopback itself is not tied to a device. When building: SessionList keys rows by pid and name (audio-mixer-tile.tsx 375), so one app on two devices would give duplicate React keys, and the volume and mute commands take only a pid. Add device_id to both or keep one row per pid that drives all devices.

**Where.** `app/src-tauri/src/mixer.rs:406`, `app/src-tauri/src/mixer.rs:606`, `app/src-tauri/src/audio_source.rs:108`

### Replace the developer-portal chore with a guided connection flow, and give Discord presence a zero-setup path

`integr-18` · Medium · Flow and usability · effort L

**What was seen.** To see a Spotify queue or a Discord call, each user must register a developer app, copy a redirect address by hand and paste an ID. The steps sit in a collapsed help list and the portal addresses are plain text, not links. Spotify's three steps never mention that the account needs Premium, which the README does. The copy is also wrong: Spotify says 'Read-only, we never play, pause, or skip' while requesting user-modify-playback-state and offering play and skip, and Discord says 'Read-only' while requesting rpc.voice.write and offering mute and leave. Onboarding offers Discord with no warning about the setup. A single shared app ID is unlikely to solve this alone: to my knowledge Spotify limits development-mode apps to a handful of users, and Discord requires approval for the rpc scopes.

**Proposed change.** Build one ConnectWizard used by both tiles and by Settings > Connections. It opens as a large panel: step 1 opens the portal in the browser with one button; step 2 shows the redirect address with a Copy button that ticks when used; step 3 watches the clipboard only while that step is focused, or takes a paste, and validates the ID live; step 4 shows Authorizing with Cancel, then a short success animation that fills the tile with the user's own avatar or queue. List permissions truthfully ('Can see your queue. Can play, skip and change volume when you press a button.'). Separately ship a first-party Discord application ID for Rich Presence only, since SET_ACTIVITY needs just the pipe handshake (discord_rpc.rs:959), so presence works with no setup. Apply for Spotify and Discord partner access in parallel and keep the bring-your-own ID as an advanced option.

**Re-check.** The setup chore and the false Read-only wording are real (tiles.tsx, discord-tile.tsx, against the scopes requested). Onboarding does say each tile guides its own setup. Corrections: ship the zero-setup Discord presence only after integr-2, or titles would be published for far more people; it needs its own pipe session because run_session requires all the voice scopes. Skip clipboard watching, a paste with live validation is enough. Do not plan around Spotify partner access, which has a very high user threshold. Fix the wording first, it is quick.

**Where.** `app/src/components/tiles.tsx:413`, `app/src/components/discord-tile.tsx:527`, `app/src/components/onboarding.tsx:343`, `app/src-tauri/src/discord_rpc.rs:959`, `app/src-tauri/src/spotify.rs:26`

### Bundle review needs the shared admin token, leaves no audit record, and never tells the creator the result

`server-14` · Medium · Flow and usability · effort M

**What was seen.** roles.rs explains why moderation moved from one shared secret to personal roles, but queue(), decide(), patch_bundle, media and collections still use require_admin, which accepts only ADMIN_TOKEN. A trusted moderator cannot review bundles without being given full rights. decide() updates the row without calling record(), so there is no record of who approved code that runs on users' machines. It also never calls notify::push, so a creator learns of an approval or rejection only by checking /submissions/mine. The queue returns every pending bundle in full, with code and the previous version, and no paging.

**Proposed change.** Switch these routes to roles::require: Moderator for queue and reject, Admin or a new Reviewer role for approve, keeping the shared token for scripts. Make record() pub(crate) and log approve and reject with version and SHA-256. On decision push a notification such as 'Aurora 1.2.0 is live' or 'needs changes: <note>', and on approval notify followers with a cap per creator per day. Add status 'changes_requested' so the author can resubmit the same version. In AdminPanel add a review screen: live sandbox preview, permissions highlighted when new since the last version, a side-by-side code diff, the AI report, and keyboard approve and reject. Page the queue and load code on demand.

**Re-check.** admin.rs queue, decide and patch_bundle plus media and collections all call require_admin, which accepts only the shared token. decide never calls record, and the only notify push callers are comments, forum and social. The queue has no LIMIT and returns full code and previous code. Resubmitting the same version needs a change in submit.rs too, since INSERT OR IGNORE returns 409 for any existing id and version. Pass actor None to notify push so a block cannot drop the decision.

**Where.** `server/src/admin.rs:16`, `server/src/admin.rs:88`, `server/src/moderation.rs:433`, `server/src/notify.rs:88`, `server/src/submit.rs:292`

### Switching profiles destroys and rebuilds every tile, including the running visualizer, with no transition

`motion-2` · Medium · Visual and motion · effort L

**What was seen.** Tiles are keyed by instanceId (App.tsx, paintOrder(...).map), and every profile has its own ids, so the same tile type in Work and Gaming is a different React element. In the live copy, pressing Ctrl+2 left 0 of the 6 original tile nodes connected and fired no transition or animation. All three starter profiles contain viz, spotify and clock, yet each switch tears down the visualizer surface (sandbox iframe or WebGL context) and mounts a new one, so the hero goes blank and restarts. Local state such as the selected music tab is lost too. Profile automation can also trigger this unattended.

**Proposed change.** Two stages. (1) Give the viz tile, which is single-instance (tileMeta.ts multiInstance:false), a stable key such as 'viz' instead of its instanceId, so the surface survives a switch and only its rect changes. paintOrder already puts it first; keep it first, because moving an iframe in the DOM reloads it. Handlers must continue to use the current instanceId. (2) Drive the switch with motion: shared tiles FLIP from old to new rect, tiles unique to the old profile leave in 120 ms, new ones enter with a 30 ms stagger. Extend stable keys to other single-instance types only after checking that each component handles changed config and instanceId props. Risk: per-instance local state leaking across profiles, which is why viz goes first.

**Re-check.** True: key is instanceId (App.tsx:1960), starterProfiles.ts gives each profile fresh ids, so every tile remounts, sandbox iframe and Now playing tab state included. Severity lowered: a brief blank and restart with no lost data. Stage 1 is feasible: viz is multiInstance false (tileMeta.ts:39) and paintOrder (layout.ts:686) already lists it first. Guard against an imported profile holding two viz tiles, which would give duplicate keys: use the stable key for the first only. VizHero immersive state would now carry over between profiles, so reset it on profile change. Stage 2 has the same blocker as motion-1: viz-sandbox-surface.tsx:133 measures with getBoundingClientRect and would keep the pre-switch canvas size unless changed to clientWidth first.

**Where.** `app/src/App.tsx:1959`, `app/src/state/starterProfiles.ts:46`, `app/src/components/viz.tsx:228`

### Give each screen shape its own arrangement instead of stretching one landscape layout everywhere

`multimon-14` · Medium · Visual and motion · effort M

**What was seen.** decideOrientation sorts every display into landscape or portrait, and each profile stores one tile set for each. Rects are fractions of the canvas, so a layout made on 16:9 is stretched to 32:9 or squashed onto a 4:1 bar; renderRectFrac only clamps to the chrome bars and minimum sizes at display time. refitTiles, written for moving between monitors, is no longer called by any non-test code. The remaining adaptation is the manual Auto-fit button in edit mode (App.tsx:2009), which overwrites the saved layout with a regular grid.

**Proposed change.** Add shape classes: bar (aspect over 3), ultrawide (over 2.1), wide, portrait. Store optional overrides per profile, falling back to the current landscape or portrait set. On first entry to a new shape, derive a draft: keep tile aspect ratios, reflow rows into the extra columns, and on a bar keep only the tiles that fit one row. Offer 'Arranged for this screen. Keep / Undo' and never overwrite the original. Animate tiles from old to new rects over about 300 ms with transforms, respecting reduced motion. Keep the reflow a pure function in layout.ts, tested at 5120x1440, 1920x480 and 1080x1920.

**Re-check.** True: decideOrientation knows two shapes, rects are fractions, and refitTiles is called only from tests. Corrections: Auto-fit (App.tsx:2009) is undoable, and the comment at App.tsx:1435 says saved geometry must stay untouched, which optional overrides respect. Reuse arrangeTiles for the draft. Effort is L, not M: profileIO.ts, layoutCheckpoints, edit history and marketplace layouts all assume landscape and portrait only.

**Where.** `app/src/state/layout.ts:410`, `app/src/state/layout.ts:374`, `app/src/state/layout.ts:648`, `app/src/App.tsx:2009`

### Tiles ignore their own size: the clock clips when small, and large tiles are tiny text in an empty box

`tiles-5` · Medium · Visual and motion · effort L

**What was seen.** The app allows tiles down to 200x140, but useTileBox returns null on the desktop, so the only narrow layouts are phone-only, and no tile uses container queries. At 210x150 in the browser build: Date & time wraps its fixed 56px clock onto two lines and clips the date; System monitor shows CPU and RAM while GPU, NET and processes are cut off; the Pet buttons, news headlines, mixer sessions and Now playing controls are clipped. At 620x470 the same tiles keep 10 to 28px text in a mostly empty card. Pomodoro and Aurora try to scale with clamp(28px, 18%, 56px) and clamp(20px, 14%, 36px), but a percentage font-size resolves against the parent's font size, not the box, so both always sit at the minimum. Aurora and Sun also have no real padding, so their text touches the card edge.

**Proposed change.** Set containerType:'size' on HFTile's content box and give it one standard padding. Phase 1 (S): replace the fixed and percent sizes with container units, for example clamp(24px, min(20cqw, 45cqh), 220px) for clocks and Pomodoro, and fix Aurora/Sun padding. Phase 2 (M): provide the measured box on the desktop too, with S/M/L breakpoints; S shows one hero value, M today's content, L adds history or detail. Start with dateTime, sysmon, clock, pomodoro, pet and spotify. Add per-type minimum sizes in tileMeta for the few that cannot shrink. Risk: size containment needs the definite height the content box already has as a flex child; check the maps and visualizer, and the phone's scaled fallback.

**Re-check.** Facts hold: min size 200x140, useTileBox is null on desktop, no container queries exist, and the percent font sizes in Pomodoro and Aurora resolve against the parent font so they sit at the minimum. Medium: a layout weakness at extreme sizes, with nothing lost. Corrections: padding on the HFTile content box will not reach the many tiles that use position absolute inset 0, so pad Aurora and Sun directly. Giving desktop a tile box switches sysmon, clock and other NARROW_W readers to phone layouts below 520px at once, so do it tile by tile.

**Where.** `app/src/components/DateTimeTile.tsx:90`, `app/src/components/PomodoroTile.tsx:165`, `app/src/components/AuroraTile.tsx:90`, `app/src/components/SunTile.tsx:59`, `app/src/components/tiles.tsx:1308`, `app/src/components/forecast-tile.tsx:90`, `app/src/phone/tileBox.tsx:23`, `app/src/state/layout.ts:55`

### Colours and sizes are scattered literals: a small token layer would fix consistency and make themes real

`visual-12` · Medium · Visual and motion · effort L

**What was seen.** Surface themes stamp 15 useful variables, but most of the interface ignores them. Inline code holds about 1,200 white-alpha literals at 40 or so opacities, 96 distinct hex colours, 32 font sizes and roughly 20 radii; around 380 borderRadius literals sit beside about 30 that use a radius variable. Editorial shows the result: square cards and controls, but Settings, the edit toolbar and the layers panel keep 10 to 12 px round corners and white borders. Tints are built by gluing hex onto a string in 166 places, which breaks for any other colour format: SourceBadge sets tone to an rgba() when paused, so tone + '18' and tone + '55' are invalid and the paused badge loses its fill and border. JetBrains Mono is spelled out by hand in about 160 places.

**Proposed change.** Cheapest path, in three passes that can each ship alone. (1) Define tokens in styles.css :root: --text-1/2/3/disabled, --fill-1/2/3, --line, --radius-s/m/l, --type-* sizes, --font-mono and status colours --ok, --warn, --bad, --info. (2) Run a codemod keyed on the style property: color white-alpha to --text-*, background to --fill-*, border to --line, exact font string to --font-mono. Property-aware mapping matters because the same rgba is text in one place and a border in another. (3) Replace accent + hex suffixes with a tint(color, pct) helper that returns color-mix(in srgb, ...), which WebView2 supports. Have overlays read --radius-l and --hairline. Then add a lint test that fails on new rgba(255,255,255 or numeric fontSize in components, with a shrinking allowlist. Skip Tailwind; its config is barely used here.

**Re-check.** Facts broadly hold: 1211 white-alpha literals in 45 forms, 381 numeric borderRadius against 30 variable uses, and the paused SourceBadge (tiles.tsx 235-241) does build invalid colours. Themes stamp 14 variables, not 15. Medium: groundwork with little direct user effect. Fix the paused badge now as its own small change. The tint helper is for CSS only: canvas code (AircraftTile, IssTile, DateTimeTile) and sandboxed visualizers take accent as a plain colour, so keep accent itself hex. Do the text tokens first, since visual-6 and visual-14 need them.

**Where.** `app/src/state/appTheme.ts:24`, `app/src/components/settings.tsx:655`, `app/src/components/edit.tsx:163`, `app/src/components/tiles.tsx:206`, `app/tailwind.config.js:4`

### Tiles do not adapt to their size: a tile four times larger shows the same small content

`visual-13` · Medium · Visual and motion · effort L

**What was seen.** useTileBox() already gives a tile its live size and the system monitor, forecast and visualizer have alternate layouts for it, but the provider exists only on the phone; on the desktop it returns null by design. On a 3840x2160 canvas the system monitor tile is 1193x540 with an 18 px CPU figure above a mostly empty chart. Two tiles try to scale and cannot: Aurora uses clamp(20px, 14%, 36px) and Pomodoro clamp(28px, 18%, 56px), but a percentage font-size is relative to the parent's font size, not the tile, so both always sit at the minimum (Pomodoro measured 28 px). At the other end, a 960x540 window makes the system monitor overlap its own text.

**Proposed change.** Make tiles respond to their container. Set containerType: 'size' and containerName: 'tile' on the TileFrame content wrapper (WebView2 and macOS 13+ support it), and define hero, title and label sizes with cqmin, for example clamp(28px, 22cqmin, 120px) for Pomodoro. For structural changes add a desktop provider for useTileBox and three classes: S (under 260 px wide or 180 tall) shows one number, M is today's layout, L adds history and detail. Build order by impact: system monitor (L: large gauges with a 5 minute chart and per-core bars), now playing (L: big square cover beside live lyrics), forecast, Pomodoro, gold, stocks. Share one ResizeObserver and only set state when the class changes, so a resize drag does not re-render each frame.

**Re-check.** True: useTileBox is null on desktop, and the percent font sizes in AuroraTile 90 and PomodoroTile 165 resolve against the parent font, so they stay at the minimum. Unsafe as written: giving desktop tiles a provider for the existing useTileBox context would switch sysmon, forecast and viz to their phone layouts below NARROW_W 520, which hits ordinary desktop tiles, including the portrait starter pair. Use a separate hook and context for the desktop size class. TileFrame has no content wrapper today; add one inset 0 inside it, not on the frame, which also holds the resize handles. Ship the cqmin fix for Pomodoro and Aurora first; it is small. The 960x540 overlap and 4K sizes were not re-measured.

**Where.** `app/src/phone/tileBox.tsx:20`, `app/src/components/tiles.tsx:1238`, `app/src/components/AuroraTile.tsx:90`, `app/src/components/PomodoroTile.tsx:165`, `app/src/components/TileFrame.tsx:185`

### Give visualizers a steady motion signal: interpolate audio between updates and track the beat in the app

`viz-15` · Medium · Visual and motion · effort L

**What was seen.** In Balanced, the default, audio arrives at 30 Hz while drawing runs at 60. makeSpectrumReader.read copies the newest bands as they are and vizSmoothing defaults to 0, so bar heights change only every second frame and look stepped. Rust applies instant attack and a fixed 0.86 decay per emit (audio.rs:1292), so release speed also depends on the emit rate: four times faster at 60 Hz than at 15 Hz. Onsets are derived from whole-band means against an EMA (viz.tsx:163-173), with no tempo or phase. The only beat grid is Spotify's analysis endpoint, which vizSync.ts:8-11 says is refused for API apps created after November 2024, so Beatgrid falls back for most new users.

**Proposed change.** Step 1 (S): make the Rust decay time-based, pow(0.86, 30/hz), and in the reader apply dt-scaled ballistics per frame: attack about 25 ms, release about 180 ms, with vizSmoothing extending the release. Step 2 (M/L): compute spectral flux in Rust at a fixed analysis hop independent of the emit rate, autocorrelate 6 s of it over 70-180 BPM, and run a phase-locked loop. Emit { bpm, phase, confidence, beatIndex } and pass it as f.beat with phase advanced by dt between updates, so bundles can anticipate a beat rather than react late. Reuse it to start MilkDrop preset changes on the next bar when confidence exceeds 0.6. Validate against click tracks at several tempi.

**Re-check.** Facts hold: Balanced emits at 30 Hz, vizSmoothing defaults to 0, and audio.rs decays by a fixed 0.86 per emit, so release depends on the rate. Split it. Step 1 is a small, safe, worthwhile fix, but apply release in one place only or Rust decay and the reader stack into sluggish bars. Step 2, tempo tracking, is a speculative large item: FFT runs only at the emit rate today (as low as 5 Hz in Custom), so a fixed analysis hop raises CPU that recent releases worked to cut. Prototype it separately, gated on a bundle that asks for it.

**Where.** `app/src/components/viz.tsx:85`, `app/src/components/viz.tsx:163`, `app/src-tauri/src/audio.rs:1292`, `app/src/state/vizSync.ts:8`, `app/src/App.tsx:1177`

## Low

### Let the pet live in the room: dance to the beat, fall asleep when you leave, cheer when you finish

`ideas-13` · Low · New ideas · effort S

**What was seen.** The pet has five moods (happy, content, hungry, sad, sleepy), all derived from two meters that drift with time plus a fixed 11pm to 7am sleep window. It does not notice anything around it: music, games, focus sessions, completed todos or weather. The app has all of those signals, and the tile's motion is already limited to cheap CSS transforms with reduced-motion support.

**Proposed change.** Add a second, never-saved layer beside mood: petReaction(context, now) returning dancing, listening, wearing-a-scarf, cheering, focused or napping, with priorities and minimum hold times, as a pure tested function like the rest of pet.ts. Inputs: playback playing, a finished todo or Pomodoro, weather code and temperature, and idle time once available. Drive dancing with a CSS animation whose duration is set from tempo when known, or a gentle fixed sway otherwise, rather than a per-frame loop, which preserves the tile's near-zero cost. Finishing a focus session could also feed it, so looking after the pet and looking after yourself are the same act. First slice: dance while music plays, cheer when a todo is ticked, umbrella when it rains. Small work, and the kind of detail people send screenshots of.

**Re-check.** Five moods come only from two meters and the hour (pet.ts:16, deriveMood call in PetTile.tsx), and motion is CSS with a reduced-motion rule (PetTile.tsx:302). Playback, todos and weather are already in App. Tempo exists only in the Spotify sync grid (vizSync.ts), which is optional, so build the fixed sway as the default. Extend the existing reaction state in PetTile rather than adding a parallel one.

**Where.** `app/src/state/pet.ts:16`, `app/src/components/PetTile.tsx:144`, `app/src/App.tsx:1720`, `app/src/state/tauri.ts:191`

### Send audio frames as one compact binary message instead of up to three JSON events

`audio-13` · Low · Performance · effort M

**What was seen.** Each tick makes up to three separate app.emit calls: 64 f32 bands as decimal text, 1024 waveform bytes as a JSON number array (about 4 KB of text for 1 KB of data), and two more such arrays for stereo, which waveform.ts itself puts at about 8 KB per frame. That is roughly 13 KB of JSON per tick for a stereo bundle, near 750 KB/s at 60 Hz, all serialised in Rust and parsed on the webview's main thread, which is also the thread drawing the visuals. The arrays are then copied element by element into typed arrays. Mono is also redundant when stereo is on, since it is the average of the two. Because the events are separate, a frame can draw a new spectrum with the previous waveform.

**Proposed change.** Use a tauri::ipc::Channel with InvokeResponseBody::Raw, opened by one audio_subscribe(channel, flags) command. Packed layout: u8 version, u8 flags, u16 sequence, f32 level, 64 x u16 bands, then 1024 bytes mono or 2 x 1024 bytes stereo (JS derives mono). About 1.2 KB mono, 2.2 KB stereo. JS reads it with typed-array views and one set() per section. Flags double as the demand signal, so the separate enable commands can go. Keep the JSON events for the phone bridge, emitted only when a phone asks. Tauri handles small and large channel payloads by different routes, so benchmark both sizes on the real WebView2 before committing; ship behind a flag for one release.

**Re-check.** The separate JSON emits and the roughly 13 KB per stereo tick are right (audio.rs 1309-1335, waveform.ts). The gain is not established. In the pinned tauri 2.10.3, channel.rs 39 sends raw payloads of 1024 bytes or more through a separate fetch, and its own comment says eval is about twice as fast as fetch for 8 KB JSON on WebView2. Both proposed payloads exceed 1024 bytes. Benchmark first and build only on a clear win. The demand gating in audio-8 is the better first step.

**Where.** `app/src-tauri/src/audio.rs:1309`, `app/src-tauri/src/audio.rs:1327`, `app/src-tauri/src/audio.rs:1335`, `app/src/state/waveform.ts:57`

### Every 5 seconds the system monitor retries sensor sources that are not installed, delaying its own ticks

`native-9` · Low · Performance · effort S

**What was seen.** read_lhm opens a fresh WMI connection to the LibreHardwareMonitor and then the OpenHardwareMonitor namespace on every cache refresh, and read_acpi_zone opens a third. The comment explains the reconnect as deliberate so chips appear when the user starts the tool later, but there is no backoff, so a PC without either tool pays for the failures indefinitely, whether or not a system tile is placed. On this dev PC a failed pair of namespace connects took about 220 ms on average over ten tries (measured from PowerShell's System.Management, so indicative, not the app's exact cost). It runs inline in collect() on the sampler thread, which then sleeps a further fixed second, so the 1 Hz history stretches on those ticks. The network figure is labelled per second but is bytes since the last refresh, so it reads high after a slow tick, and about five times high on the 5 second hidden cadence.

**Proposed change.** Cache the connection that works and drop it on query error. After a failed pass, back off 5 s, 30 s, then 2 minutes, and reset when the sysmon refresh already in hand shows a LibreHardwareMonitor or OpenHardwareMonitor process, so chips still appear quickly. Stop trying the ACPI zone after an access-denied or not-supported error. Divide network bytes by measured elapsed time. Sleep to an absolute deadline rather than a fixed second. Only read temperatures and top processes when a system tile is mounted, using the same active-flag pattern as set_mixer_active; the status bar needs just CPU, RAM, GPU and app cost.

**Re-check.** Mechanism is true: temps.rs:311 reconnects to both namespaces and ACPI every 5 s with no backoff, inline on the sampler thread. The effect is small: a background-thread wait and a slightly stretched tick, and the 220 ms figure came from PowerShell, not the app. The five-times network reading occurs only while hidden with no phone, so users meet it as history or a first sample on return. Do backoff and elapsed-time division. If gating on a mounted tile, include phone demand, since phones show the sysmon tile too.

**Where.** `app/src-tauri/src/temps.rs:311`, `app/src-tauri/src/temps.rs:356`, `app/src-tauri/src/sysmon.rs:236`, `app/src-tauri/src/sysmon.rs:123`

### Phone settings commands do disk and network-adapter work on the window thread, and the guard test cannot see them

`phone-11` · Low · Performance · effort S

**What was seen.** phone_status, phone_set_enabled, phone_begin_pairing and phone_revoke are synchronous Tauri commands, so they run on the native window thread. phone_status reads two JSON files and enumerates network adapters; phone_revoke fsyncs the device list, updates the secret store and deletes a folder; begin_pairing renders the QR. PhonePanel calls phone_status on every phone:status-changed event. command_thread_tests.rs exists to stop exactly this after the 0.9.22 freeze fixes, but it lists only the files directly in src with read_dir and skips subfolders, so src/phone/mod.rs was never checked and the test passes.

**Proposed change.** Make those four commands async and move their bodies into tauri::async_runtime::spawn_blocking, as secrets.rs does. phone_cancel_pairing and phone_relay_reply only take a short lock and can stay synchronous on the reviewed list. Change the test to walk src recursively so any future module folder is covered. In the server, also wrap the blocking calls made inside async handlers: devices::key, devices::list in /api/device, and complete_pairing. Keep the order of start() and stop() serialised with a mutex, since async commands can overlap.

**Re-check.** True: the four commands are synchronous (mod.rs:357, 473, 497, 517) and command_thread_tests.rs:19 uses a non-recursive read_dir, so src/phone is never checked. Impact is low: phone_status runs only while the Phone panel is open, on small files and an adapter list, and the others follow a single click. No freeze was measured. Still worth doing for the test gap. When the test becomes recursive, add phone_cancel_pairing and phone_relay_reply to the allowed list, since it also asserts the exact count.

**Where.** `app/src-tauri/src/phone/mod.rs:470`, `app/src-tauri/src/phone/mod.rs:496`, `app/src-tauri/src/command_thread_tests.rs:20`

### Six blurred overlay buttons sit on top of the animating visualizer, the pattern 0.9.13 removed from tiles

`render-5` · Low · Performance · effort S

**What was seen.** TileFrame's own comment records that backdrop blur over an animating canvas made the compositor re-blur every frame, measured at about +75% of a core for eight tiles, and App.tsx 1964 now strips it from tiles that overlap a visualizer. The visualizer's own controls were missed: the style button (viz.tsx 424) and everything using overlayBtn (337: video, immersive, previous, play, next) hard-code backdropFilter blur(20px) rather than reading --tile-blur, and they are permanently shown over the live canvas unless the user enters immersive mode. That is six backdrop-filter elements per hero, re-filtered on each visualizer frame; the immersive close button adds one there too. The areas are smaller than tiles, so the cost is a fraction of the measured case, but it is paid for the entire time music plays.

**Proposed change.** Drop backdropFilter from overlayBtn, the style button and the immersive close button and raise their fill to about rgba(10,12,16,0.62), which reads the same over moving content. Better, fade the whole VizOverlay out after about 3 s without pointer movement over the hero and bring it back on pointermove or focus: that removes the cost completely, gives the visualizer the full stage and suits a second monitor nobody is touching. Use opacity followed by visibility: hidden so the layers are really dropped, and keep it shown while a control has focus. Verify with the perf HUD on a fixed preset before and after.

**Re-check.** True: six buttons in viz.tsx (424 and overlayBtn 337) plus the immersive close button hard-code blur(20px) over the live canvas. The 75 percent figure is for eight full tiles; these are tiny and unmeasured, so low. Do the fill change only. Do not auto-fade the whole VizOverlay by default: it carries the track title, art and progress people glance at, and the phone card reuses it on touch. An opt-in setting is fine.

**Where.** `app/src/components/viz.tsx:337`, `app/src/components/viz.tsx:424`, `app/src/components/viz.tsx:719`, `app/src/components/TileFrame.tsx:191`

### Every tile pays for a 20px backdrop blur over a flat, solid background in the default theme

`render-9` · Low · Performance · effort S

**What was seen.** HFTile applies backdropFilter var(--tile-blur) and the default Glasswing theme stamps it as 'blur(20px) saturate(140%)'. With glass off, what lies behind a tile is the canvas div, whose background is the solid colour #0D1116, so blurring it returns the same colour. App.tsx already removes the blur for tiles overlapping a visualizer, which was the one case where something moved behind them. What remains is the non-overlapping case, where the filter does nothing visible yet gives each tile its own backdrop render pass, redone whenever that tile repaints (clock at 1 Hz, system monitor at 1 Hz, the mini visualizer at 30 Hz) and while one is dragged.

**Proposed change.** Invert the rule in App.tsx: compute needsBlur = glassEnabled || this tile overlaps a non-visualizer tile painted beneath it, and pass suppressBackdropBlur = !needsBlur. rectsOverlap and paintOrder already provide the inputs; memoise the result on activeOrientation.tiles. The only pixel difference is the saturate() on a near-black colour seen through a 74 to 82% opaque pane, at most a shade or so, which can be baked into the tile gradient. Take before and after screenshots of the three starter layouts and compare GPU use with the music tile's mini visualizer running.

**Re-check.** True that HFTile applies the blur (tiles.tsx 36) over a solid canvas #0D1116 in the default theme. But the measurement recorded in TileFrame.tsx says blur over static content is close to free, and the expensive overlap case is already stripped at App.tsx 1964. The repaint cost claimed here is unmeasured. Worth a small change only after a before and after GPU reading; keep blur for glass mode and for tiles over other tiles.

**Where.** `app/src/components/tiles.tsx:36`, `app/src/state/appTheme.ts:103`, `app/src/App.tsx:1964`, `app/src/App.tsx:1884`

### Work that ignores tray-hide: global lightning feed, radar loop, notification poll and clock timers

`render-10` · Low · Performance · effort S

**What was seen.** framePace.ts states that document.hidden never flips when the window is hidden to the tray and provides isAppHidden() for that reason, but three timers still test document.hidden alone: the radar animation (every 500 to 1200 ms, redrawing the canvas and prefetching the next frame's tiles), the 60 s notification poll and the shout box poll. LightningTile checks nothing: connectBlitzortung keeps the worldwide WebSocket open and runs decodeLZW plus JSON.parse on the main thread for every strike on the planet, then discards all outside the radius. The 1 s forecast clock, the 250 ms playback timers and the 200 ms lyric timer also keep going. Background timer throttling is disabled by webview_policy.rs, so nothing slows these down while the app sits in the tray, which is what the X button does by default.

**Proposed change.** Add useVisibleInterval(fn, ms) next to pollLoop: it subscribes with subscribeVisibility, clears the timer when isAppHidden() and fires once on return. Convert the sites above and the other bare setInterval render ticks (DateTime, Pet, Aurora, Sun, Tides). Note exceptions explicitly: Pomodoro completion and todo reminders must still fire while hidden. For lightning, close the socket on hide and reconnect on show, and check lat/lon against a bounding box before calling the haversine distance. Add a node test that greps src for document.hidden outside framePace.ts so the wrong check cannot return.

**Re-check.** The wrong document.hidden checks are real at App.tsx 631, RadarTile 120 and ShoutBox 43, and LightningTile has no check. Overstated in scope: radar starts paused (RadarTile 42), ShoutBox polls only while mounted in Community, lightning runs only if that tile is added, notifications are once a minute. A default install wastes only the forecast clock and the playback timers. The shared hook is right; keep Pomodoro, reminders and UpdateToast checks running.

**Where.** `app/src/components/RadarTile.tsx:120`, `app/src/App.tsx:631`, `app/src/community/ShoutBox.tsx:43`, `app/src/components/LightningTile.tsx:47`, `app/src/components/forecast-tile.tsx:26`, `app/src/state/framePace.ts:34`

### The music tile's mini visualizer repaints 36 bars with individual glow filters 30 times a second

`render-11` · Low · Performance · effort S

**What was seen.** SpotifyMiniViz renders 36 divs, each with its own gradient, filter: drop-shadow(0 0 4px) and a transform rewritten on every audio frame (tiles.tsx 897-907), up to 30 Hz. That is 36 style writes and 36 separate drop-shadow filters per update for a strip 36 px tall. It is mounted in both the Now playing and the Player tile. The mixer's MasterRow similarly rewrites a growing box-shadow at 30 Hz, which repaints rather than composites. All of it runs whenever any audio plays, including while a game is making the sound.

**Proposed change.** Replace the 36 divs with one small canvas: build the vertical gradient once per accent or size change, draw 36 rects per frame, and put the glow in a single static CSS drop-shadow or bake it as a wider low-alpha rect behind each bar. Keep createMeterGate and the settle-once behaviour. For MasterRow, stack a fixed glow element behind the track and animate only its opacity. With canvas in place, add peak-hold caps and a softer fall: a visible improvement in feel for less work. Handle device pixel ratio and resizing through one ResizeObserver.

**Re-check.** tiles.tsx 861-925 renders 36 divs each with a drop-shadow filter and rewrites 36 transforms per audio frame; audio-mixer-tile.tsx 314 rewrites a growing box-shadow. meterPace already caps both at 30 Hz and settles once in silence, so low is right. A canvas redraw must keep createMeterGate.

**Where.** `app/src/components/tiles.tsx:864`, `app/src/components/tiles.tsx:897`, `app/src/components/tiles.tsx:919`, `app/src/components/audio-mixer-tile.tsx:314`

### About a quarter of the 580 KB startup script is screens and phone code a normal launch never shows

`render-12` · Low · Performance · effort S

**What was seen.** The built entry chunk is 579,505 bytes; an in-memory esbuild metafile of the same entry gives a static closure of 579,736 bytes and this breakdown. App.tsx lazy-loads about thirty tiles but imports statically: Settings 30 KB, profile switcher 16 KB, onboarding 12 KB, edit overlay 10 KB, Library 8.5 KB, PhonePanel 6 KB, PhoneDashboard 9 KB and the perf HUD 9 KB. main.tsx's first import pulls the phone shim and with it tweetnacl (34 KB), used only by the phone page. contentRegistry imports bundles/metadata.json whole (25 KB). That is roughly 150 KB of 580 KB, parsed before first paint. React DOM, at 129 KB, is the only larger item that is needed. vite.config.ts has no chunk strategy, and the size warning is noted in the docs as pre-existing.

**Proposed change.** Make SettingsWindow, ProfileSwitcher, Onboarding, EditModeOverlay, LibraryView, PhoneDashboard and PerfDebugHUD React.lazy like the other panels, and warm Settings and Edit with a requestIdleCallback import after first paint so opening them stays instant. Wrap each in ErrorBoundary and Suspense. For the phone, have main.tsx check window.__HUB_PHONE__ and await import('./phone/shim') before dynamically importing App, which preserves the must-run-first rule. Generate a slim id-to-category map from metadata.json in the build. Assets load from disk, so expect tens of milliseconds rather than seconds; measure first paint before and after.

**Re-check.** App.tsx statically imports SettingsWindow, ProfileSwitcher, Onboarding, EditModeOverlay, LibraryView, PhoneDashboard and PerfDebugHUD; settings.tsx 25 pulls PhonePanel; main.tsx imports the phone shim first; contentRegistry.ts 19 imports the 31 KB metadata.json. I did not re-measure chunk sizes. The eager list is a documented choice in App.tsx, so update that comment. The shim must finish before App is imported, because modules capture isTauri at import time.

**Where.** `app/src/App.tsx:61`, `app/src/App.tsx:91`, `app/src/main.tsx:3`, `app/src/state/contentRegistry.ts:19`, `app/vite.config.ts:23`

### The raw waveform is streamed as JSON for every visualizer although most never read it

`viz-11` · Low · Performance · effort S

**What was seen.** SandboxVizSurface calls useWaveformRef unconditionally (viz-sandbox-surface.tsx:143) and that hook always acquires the mono stream. While any surface is mounted, including a paused one, Rust serialises 1024 integers as JSON (audio.rs:1330-1336, roughly 4 KB) at the audio emit rate while sound plays, and the main thread parses and copies it. Only six bundles read f.waveform (braids, console, jellyfish, pulse, shaderlab, vectorscope), plus MilkDrop; the default Bars does not. Stereo already has manifest gating for this reason.

**Proposed change.** Gate mono as stereo is gated, compatibly with existing bundles: when code loads, set wantsWaveform = manifest.waveform ?? /waveform/i.test(code), and give useWaveformRef a mono option that acquires and releases on change. Scripted drafts get the same scan on each reload; first-party localSource passes true. Release while paused too. Send the shared silent buffer when not acquired, so f.waveform is never undefined. Moving the iframe postMessage to transferables is not worthwhile: a frame is only about 1.3 KB.

**Re-check.** Holds. viz-sandbox-surface.tsx:143 always calls useWaveformRef, which acquires mono on mount (waveform.ts:114), and audio.rs emits 1024 numbers per tick whenever enabled. Exactly six bundles read it plus MilkDrop. Low is right. Correction: releaseMono does not clear shared.mono, so refill it with 128 on release or later readers get a frozen stale wave. A code scan also matches comments, which only over-subscribes and is harmless.

**Where.** `app/src/components/viz-sandbox-surface.tsx:143`, `app/src/state/waveform.ts:114`, `app/src-tauri/src/audio.rs:1330`

### Uninstalling leaves the custom equalizer curve active on the whole PC, with no app left to turn it off

`release-12` · Low · Release readiness · effort S

**What was seen.** The mixer tile's equalizer works by writing 2ndmonitor-eq.txt into Equalizer APO's config folder and adding an Include line to config.txt. Equalizer APO applies it independently of this app. Nothing in the code removes either: there is no remove command in eq.rs, only a write that turns the file into comments when the switch is off. The installer config defines no NSIS installer hooks, and the stock Tauri uninstaller cleans up only the program folder, the autostart entry and, if ticked, app data. Someone who boosts the bass, dislikes the app and uninstalls it keeps the altered sound with no obvious cause.

**Proposed change.** Add bundle.windows.nsis.installerHooks pointing at a small .nsh file with an NSIS_HOOK_PREUNINSTALL macro. When $UpdateMode is not 1, read InstallPath from HKLM\SOFTWARE\EqualizerAPO in the 64-bit registry view and overwrite 2ndmonitor-eq.txt with a comment line, which is a clean bypass that leaves config.txt alone. The update-mode check matters, because updates may run the uninstaller too. Add an eq_remove command for a Remove from Equalizer APO button that also strips the Include line. Verify with a real install, update and uninstall.

**Re-check.** True: eq.rs has no removal path and tauri.conf.json defines no installerHooks, so an enabled curve outlives the app. Lowered because it affects only people who separately installed Equalizer APO, switched the EQ on, then uninstalled. The upstream Tauri NSIS template does provide NSIS_HOOK_PREUNINSTALL and sets UpdateMode in the uninstaller, so the hook is feasible. Restore the registry view afterwards so later uninstall steps are unaffected.

**Where.** `app/src-tauri/src/eq.rs:198`, `app/src-tauri/tauri.conf.json:53`

### User-facing documentation describes a much older app and links to downloads the public cannot open

`release-14` · Low · Release readiness · effort S

**What was seen.** README line 9 promises 17 built-in visualizers and 100 bundled MilkDrop presets; the app seeds 59 visualizer bundles and the starter pack holds 12 presets. The install link is ../../releases, relative to a repo the release workflow says is private, while the public downloads live in 2ndmonitor-releases. The phone companion is missing from the README. app/README.md describes v0.1: it says GPU and network figures emit 0, the audio visualizer uses synthetic waves and the installer bundle is disabled, all of which are false now. The root index.html is a 2,171-line design prototype loading React from unpkg. The stale app/README was noted in PROJECT_REVIEW_2026-09-04 and is still open.

**Proposed change.** Write the public README for the 2ndmonitor-releases repo, since that is the page people land on: a short loop of the app on a second monitor, a direct download link, system requirements (Windows 10/11 x64, macOS 14.2 or later), what to expect on first run, privacy, uninstall and how to get help. Have the release workflow copy it from docs/public/README.md so it is versioned with the app. Cut the source README down to building and architecture, replace app/README.md with a pointer to it, and move index.html to docs/prototype/. Generate the visualizer and preset counts, or stop quoting them.

**Re-check.** Stale content confirmed: README says 17 visualizers and 100 presets against 59 seed bundles and 12 starter presets, never mentions the phone app, and app/README.md describes v0.1. The headline link claim is false: the source repo is PUBLIC, its releases page loads anonymously and holds the 0.9.23 installers. Correct both READMEs in place, and the 2ndmonitor-releases README, which wrongly says the source is private. Moving index.html also means updating the reference in app/README.md.

**Where.** `README.md:9`, `README.md:22`, `app/README.md:21`, `app/README.md:62`, `index.html:1`

### The security ledger is out of date: fixed holes read as open, and a real gap is easy to miss

`security-14` · Low · Release readiness · effort S

**What was seen.** Checked against current code. Item 1 (web pages calling app commands) is fixed: permissions/app-commands.toml exists and the grant names only the main webview and a local origin, though the ledger still says 'fix in progress'. Item 2 (token gating) is fixed: ready is the only message handled before readyRef. Item 2a still holds by design and is pinned by a test. Item 2b is partly fixed. Item 3 is open and affects macOS. Item 4 has grown from four copies of is_safe_id to five, with presets.rs added. Item 5 is mitigated by the token only. Also, default.json still uses windows: ["main"], the form app-commands.json warns also covers the browser tile; remote pages are refused only because no remote origin is granted.

**Proposed change.** Rewrite items 1 to 5 as a short table: status, the commit or test that proves it, and what would reopen it. Move is_safe_id into one pub(crate) function and delete the other four. Change default.json to webviews: ["main"] with local: true, and extend the_app_acl_manifest_is_scoped_to_the_main_webview_only to every capability file; then check in a packaged build that window dragging, F11 and the browser tile still work, since a missing window grant broke F11 before. Publish a short SECURITY.md with a contact address before 1.0.

**Re-check.** docs/deferred-findings.md still marks items 1 and 2 as in progress, but app-commands.toml, app-commands.json and the token gate above the dispatch in viz-sandbox-surface.tsx show both fixed. is_safe_id has five identical copies (marketplace, presets, seed, tiles, visualizers). default.json uses windows main, and there is no SECURITY.md. The change to webviews main is sensible hardening but needs the packaged F11, drag and browser tile check the finding asks for.

**Where.** `docs/deferred-findings.md:11`, `app/src-tauri/capabilities/app-commands.json`, `app/src/components/viz-sandbox-surface.tsx:386`, `app/src-tauri/src/presets.rs:107`, `app/src-tauri/capabilities/default.json`

### A shared setup file can bring in Stream Deck buttons that press keys or open links under a false label

`security-6` · Low · Security · effort S

**What was seen.** Exporting filters tile config through shareableConfig, a strict allowlist. Importing does not: parseTile calls sanitizeConfig, which drops only mapView and three prototype keys and keeps everything else. A hand-made setup or profile file can therefore contain a Stream Deck tile whose config.buttons survives parseStreamDeckConfig, with a button labelled 'Play music' whose action is launchUrl or sendHotkey (including the Windows key). The setup preview reports tiles, not actions. Until the link-opening finding (security-1) is fixed, one press of such a launchUrl button can run a program. Marketplace layouts are not affected, because layoutInstall.toInstance never copies config.

**Proposed change.** Run imported config through the same shareableConfig allowlist used on export, in parseTile, so both directions share one rule. Files exported since 0.9.17 lose nothing. If sharing Stream Deck pages is wanted, make it a separate step: import the buttons disabled and list each real action ('opens https://...', 'presses Win+R') for the user to approve. Add a test that a crafted streamdeck config does not survive parseSetupExport or parseProfileExport.

**Re-check.** True: parseTile (profileIO.ts:119) uses sanitizeConfig, which keeps config.buttons, and SetupPreview lists tiles and connections but not actions. Low once security-1 ships: the user must import a stranger file and then press the button, which opens a web link or sends one hotkey. Using shareableConfig on import is right, but files exported before 0.9.17 will lose their Stream Deck buttons and other config, and the profileIO tests that expect unknown keys to survive (lines 111, 143, 187) must change.

**Where.** `app/src/state/profileIO.ts:119`, `app/src/state/profileIO.ts:71`, `app/src/state/actions.ts:96`, `app/src/App.tsx:1630`

### Removing a tile leaves its API key stored on the PC with no way to see or delete it

`security-7` · Low · Security · effort S

**What was seen.** marketplace_uninstall deletes the tile's folder only. The one place that deletes bundle.<id>.<key> secrets is the 'disconnect' button inside DeclarativeTile, which appears only in edit mode on a tile that is still placed. After a user removes the tile, the token stays in secrets.json (or the Mac Keychain) and nothing in the app lists it. Reinstalling the same id picks the old key up again without asking.

**Proposed change.** In marketplace_uninstall_blocking, after removing the folder, delete every secret whose key starts with bundle.<id>. through a new secrets::delete_prefix(app, prefix) that holds STORE_LOCK once and calls dpapi::forget for each key. Clear the matching entries in the JS cache in secrets.ts, and the tile.config.<id>.* localStorage keys. Because removal has an undo (restore), say so in the confirmation: 'This also forgets the saved key'. Add a 'Saved credentials' list in Settings showing names only, with a Forget button for each.

**Re-check.** True: marketplace_uninstall_blocking removes only the folder, and the only bundle key deletion is DeclarativeTile.tsx:376 in edit mode. Low because the leftover key is encrypted for this Windows account or in the Keychain and is only reused by the same bundle id. delete_prefix must take its key list from the secrets.json map, which also holds the marker entries on macOS. Secrets are shared by all copies of a tile, so clear them on uninstall only, not when one copy leaves the dashboard.

**Where.** `app/src-tauri/src/marketplace.rs:2070`, `app/src/library/useContentMutations.ts:95`, `app/src/components/DeclarativeTile.tsx:376`

### One visualizer can fill the storage shared by the whole app, and notes then stop saving silently

`security-8` · Low · Security · effort S

**What was seen.** The settings:set branch of onMessage writes any key and any value a bundle sends into localStorage['scripted.settings.<id>'], with no limit on size, key count or rate. localStorage is one small per-origin quota shared with the rest of the app. A buggy or hostile bundle that saves large values uses it up. After that ScratchpadTile's save throws and is swallowed by 'ignore quota', so the user's text is lost at the next restart, and tile config writes fail the same way. Each message also does a synchronous parse and rewrite on the main thread.

**Proposed change.** Validate in the handler: key is a string of at most 64 characters, the value is JSON-serialisable, and the whole settings object is at most 32 KB; drop the write and show the existing script error banner once when it is exceeded. Keep an in-memory copy and flush at most every 500 ms. Separately, scratchpad text should not live in localStorage or fail silently; surface the error or move it to the tweaks store.

**Re-check.** viz-sandbox-surface.tsx settings:set branch writes any key and value to localStorage with no limit, and ScratchpadTile.tsx:26 swallows the quota error. Low is right: it needs a badly behaved bundle. The only bundle that saves settings today is shaderlab, which stores a shader name, so 32 KB is ample. If writes are batched, flush on unmount and bundle switch.

**Where.** `app/src/components/viz-sandbox-surface.tsx:430`, `app/src/components/ScratchpadTile.tsx:26`, `app/src/components/DeclarativeTile.tsx:80`

### Move tile permission checks and API keys out of the page and into the Rust side

`security-11` · Low · Security · effort L

**What was seen.** The host allowlist for tiles exists only in brokerDecide, in JavaScript. broker_fetch in Rust accepts any https URL and any allowed headers and is never told which bundle is asking. secret_get returns the plaintext of every non-reserved key (GitHub, Home Assistant, each bundle's) to the page, where secrets.ts caches it for the session. The document CSP allows connect-src to any http, https, ws or wss host. No script injection was found (remote text is rendered as text and script-src is 'self'), but a single future mistake in the page would expose every credential and have an open network to send it over.

**Proposed change.** Step 1: add tile_fetch(bundle_id, instance_config). Rust reads the installed manifest and view.json, checks the host against the approved permissions, substitutes {{config.*}} and {{secret.*}}, sends the request and returns only status and body, with secrets redacted from errors. Remove broker_fetch from tiles. Step 2: make secret storage write-only for bundle.* keys by having secret_get refuse them and adding secret_exists for the setup screens. Step 3: do the same for GitHub and Home Assistant, then drop secret_get from app-commands.toml. Step 4: narrow connect-src to ipc and the few hosts still fetched directly. Reuse the TypeScript template tests as shared fixtures so the two substituters cannot drift.

**Re-check.** Facts hold: brokerDecide is JavaScript only, broker_fetch takes any https URL, secret_get returns every non-reserved key, and connect-src is open. No exploit is known, so this is hardening and large. Step 4 does not work as written: homeAssistant.ts:50 fetches a user-supplied address from the page, and a static CSP cannot list it, so Home Assistant must move to Rust first. About ten other modules also fetch directly. broker_fetch must stay for visualizers (viz-sandbox-surface.tsx uses it), with a bundle id added. Steps 1 and 2 are the worthwhile part.

**Where.** `app/src-tauri/src/marketplace.rs:2308`, `app/src-tauri/src/secrets.rs:155`, `app/src/sandbox/broker.ts:37`, `app/src/tiles/request.ts:8`, `app/src-tauri/tauri.conf.json:35`

### Holding or double-pressing F11 can leave the hub stuck always-on-top at full size

`multimon-4` · Low · Stability · effort S

**What was seen.** The F11 key handler calls toggleFullscreen on every keydown with no e.repeat check, and toggleFullscreen has no in-progress guard. Entry sets preFullscreenRef before convergeOnRect, which waits at least 120 ms and up to 600 ms. A second keydown in that window takes the restore branch: it clears the ref, turns always-on-top off and restores the size. The first call is still running, may resize again, and finally runs setAlwaysOnTop(true) at line 983. The app then believes it is windowed while the window is topmost and possibly monitor-sized.

**Proposed change.** Ignore e.repeat for F11 and serialize transitions: keep a promise chain or a busy ref, store the desired state, and after each transition apply the latest desired state. Have the converge loop accept an abort check between passes, and set always-on-top only if fullscreen is still wanted. Add a test that interleaves two toggles against the fake driver.

**Re-check.** The race is real: no e.repeat check at App.tsx:1281, no busy guard, and a late setAlwaysOnTop(true) at 983. It needs a key held past the repeat delay or two presses within roughly 150 ms, and pressing F11 twice more clears the topmost state, though the original windowed size may be lost. Ignore e.repeat and serialize the toggles; do it in the same change as multimon-3.

**Where.** `app/src/App.tsx:845`, `app/src/App.tsx:983`, `app/src/App.tsx:1281`

### Remembered displays are keyed on a Windows display number and position, so recall can break or hit the wrong monitor

`multimon-8` · Low · Stability · effort M

**What was seen.** currentDisplay() builds the key as monitor name plus x,y origin. On Windows tao fills the name from MONITORINFOEX szDevice, a string like \\.\DISPLAY2, which identifies an adapter output rather than the physical monitor. Changing the primary display, moving a monitor in Windows settings, or changing the resolution of a monitor to its left alters the origin and silently orphans the saved profile and scale. Different hardware on the same output at the same origin matches the old entry. The panel shows the raw string to the user and tells them to remember the display again after rearranging. The limitation is documented, and still open.

**Proposed change.** Add a Rust command displays_list using QueryDisplayConfig and DisplayConfigGetDeviceInfo to return monitorDevicePath, monitorFriendlyDeviceName, rect, scale and primary flag. Key on the device path, and show 'Dell U2723QE (left)' in the UI. Migrate old entries by matching their name and origin once. Fall back to today's key where the API fails and on macOS. Register the command in permissions/app-commands.toml. Reuse the same id for a home-monitor setting.

**Re-check.** True: the key is szDevice plus origin (useProfileAutomation.ts:8-16, tao monitor.rs:181). But recall is opt-in, off by default, and the panel already tells users to remember again after rearranging. Correction: monitorDevicePath also changes when a cable moves to another port, so match on EDID maker and product ids first and use the path to separate identical models. Needs the Win32_Devices_Display feature in Cargo.toml. Worth building mainly as the id for multimon-1.

**Where.** `app/src/state/useProfileAutomation.ts:8`, `app/src/components/ProfileAutomationPanel.tsx:32`, `app/src/state/profileAutomation.ts:2`

### Phone settings commands do disk and credential work on the window thread, and the guard test cannot see them

`native-11` · Low · Stability · effort S

**What was seen.** phone_status, phone_set_enabled and phone_revoke are plain pub fn commands, so Tauri runs them on the native window thread. phone_status reads two JSON files and enumerates network interfaces; phone_set_enabled writes config and binds a port; phone_revoke rewrites the device list, edits the credential store and deletes a directory tree. That is the freeze class fixed across the app in 0.9.22. The regression test meant to stop it returning lists only the top level of src with read_dir and never descends into src/phone, so the 0.9.23 commands passed unreviewed. The delays are normally short; the bigger risk is that the safety net has a hole for every future submodule.

**Proposed change.** Make those three commands async with spawn_blocking, as tweaks.rs does. phone_begin_pairing, phone_cancel_pairing and phone_relay_reply look like in-memory work and can be reviewed onto the allowlist. Make the test walk src recursively and also accept #[tauri::command] with arguments, which its exact string match currently skips silently. Serialise enable and disable with a lock, since two workers could then race start and stop. In the same pass wrap media_toggle, media_next and media_previous (nowplaying.rs), which are async but block an executor thread on WinRT .get().

**Re-check.** Facts hold: phone_status, phone_set_enabled and phone_revoke are sync commands (phone/mod.rs:474, 498, 518) and command_thread_tests.rs uses a flat read_dir, so src/phone is never inspected. The work is short: small JSON files, interface enumeration, a local bind, non-blocking stop(). No freeze is shown, so low; the real value is the recursive guard test. A recursive test will also find phone_begin_pairing, phone_cancel_pairing and phone_relay_reply, so extend the allowlist and its count check together.

**Where.** `app/src-tauri/src/phone/mod.rs:474`, `app/src-tauri/src/phone/mod.rs:498`, `app/src-tauri/src/phone/mod.rs:518`, `app/src-tauri/src/command_thread_tests.rs:19`, `app/src-tauri/src/phone/devices.rs:135`

### A small malicious bundle can expand to gigabytes in memory and crash the app during install

`security-9` · Low · Stability · effort S

**What was seen.** entries_of limits the compressed zip to 4 MiB but calls read_to_end on each entry with no limit on the unpacked size or the number of entries. Deflate can expand roughly 1000 to 1, so a valid 4 MiB archive can ask for several gigabytes, and the release profile uses panic = "abort", so a failed allocation ends the process. Path traversal is handled well: only four exact file names are accepted and ids are checked. The archive must match the hash in the index, and the official server builds its own zips, so this needs a hostile or custom server, or the signature bypass in security-2.

**Proposed change.** Refuse archives with more than 4 entries or repeated names, and read each entry through f.take(MAX + 1) with per-file limits that match the server (256 KB for main.js, 1 MiB for preset.json, 64 KB for manifest and view), failing when the limit is passed. Do not trust f.size(). While there, unpack into a sibling temp folder and rename it into place, since today a failure between the two writes leaves a new manifest with old code.

**Re-check.** entries_of (marketplace.rs:1886) calls read_to_end on each entry with no unpacked limit or entry count, and the manifest is written before the code file. Server limits match the proposal for code (256 KB) and presets (1 MiB) in server/src/submit.rs:18-19. I did not find a matching 64 KB rule for manifest and view, so check the seed zips fit before enforcing it. Low is right, given the hash check.

**Where.** `app/src-tauri/src/marketplace.rs:1886`, `app/src-tauri/src/marketplace.rs:1893`, `app/src-tauri/Cargo.toml`

### On this day keeps showing yesterday's events after midnight, up to six hours under a header that can already show the new date

`stability-9` · Low · Stability · effort S

**What was seen.** fetchOnThisDay reads the local date when it runs, and usePoll runs it every 6 h with an empty dependency list (OnThisDayTile.tsx:20-29). Nothing schedules a fetch at midnight, so the list can be up to six hours behind. The header computes new Date() on each render (line 36), so clicking a tab after midnight shows the new date above the old day's events.

**Proposed change.** Add a shared useLocalDay() hook that returns the local YYYY-MM-DD string and re-renders at the next local midnight: compute the target with new Date(y, m, d+1) so daylight-saving days work, cap each timeout at 15 minutes and recheck so sleep cannot skip it. Pass the day in usePoll's deps and render the header from the day the data belongs to. Use the same hook for the Active windows tile and the date shown by other day-based tiles.

**Re-check.** OnThisDayTile.tsx:16-29 polls every 6 h with empty deps, fetchOnThisDay picks the date at fetch time, and the header at line 36 uses the current date on each render. Low is right. When building: changing usePoll deps resets data to null (usePoll.ts:67), so the tile will show Loading at midnight and stay empty if that fetch fails; pair with the stability-8 retry fix.

**Where.** `app/src/components/OnThisDayTile.tsx:16`, `app/src/components/OnThisDayTile.tsx:36`, `app/src/state/onThisDay.ts:19`

### The last change before Quit or an update can be lost because nothing flushes pending settings saves on exit

`stability-13` · Low · Stability · effort S

**What was seen.** Saves are debounced 300 ms, then appended to a promise queue that runs each native write in turn (useTweaks.ts:117-129). Tray Quit calls app.exit(0) at once (tray.rs:65), and the updater's install closure calls downloadAndInstall then relaunch without waiting for the queue. There is no flush function and no exit event to the page. The file itself stays intact because writes are atomic; the loss is limited to the newest edit, or several edits if the disk is slow. The queue also keeps every waiting snapshot, which docs/STABILITY_AUDIT.md still lists as open.

**Proposed change.** Expose flush() from useTweaks that cancels the debounce and awaits the queue, and coalesce waiting saves to the newest snapshot. In tray Quit, emit hub://flush-settings and exit on the reply or after 1 second. Await flush() in the updater before downloadAndInstall and before relaunch. Extend tweaksLifecycle.test.ts with 'edit then flush writes once with the newest value' and 'three edits during a slow write cause one further write'.

**Re-check.** No flush exists and tray Quit calls app.exit(0) (tray.rs:65), but the window is only the 300 ms debounce plus one write, which a person rarely beats by opening the tray menu. The updater claim is overstated: downloadAndInstall downloads first, so pending saves normally finish, and on Windows the process exits inside it, so a flush before relaunch never runs there. Do the small version: coalesce queued saves to the newest, add flush, use it before install and on Quit with a 1 s limit. Quit must still work when the page is dead.

**Where.** `app/src/state/useTweaks.ts:117`, `app/src/state/useTweaks.ts:128`, `app/src-tauri/src/tray.rs:65`, `app/src/state/updaterClient.ts:30`

### A sign-up that fails because the email is taken still uses up the invite code

`stability-14` · Low · Stability · effort S

**What was seen.** Finding 4 of the September review, rechecked in the current code and still open. The register handler calls invites::redeem, which commits uses = uses + 1 (invites.rs:97), then hashes the password, then inserts the user under a separate lock. If the email already exists the insert returns 409 CONFLICT, with no rollback of the redemption. A single-use code is then spent, and the person's corrected second attempt is refused.

**Proposed change.** Hash the password first, outside the lock. Then take the lock once, open a rusqlite transaction, redeem, insert, and commit; any error drops the transaction and restores the code. redeem already accepts a &Connection, and a Transaction dereferences to one, so its signature can stay. Test: register a duplicate email with a single-use code and get 409, then register a new email with the same code and succeed.

**Re-check.** True: auth.rs:145-151 commits the redemption, and the insert at 162-169 returns CONFLICT with no rollback; the retry then gets FORBIDDEN. Low: it needs an email that is already registered, and any moderator can mint another code. The transaction fix works (redeem takes a &Connection), but the lock guard must be mutable for transaction(), and a bad code would now cost an Argon2 hash, so keep the existing register rate limit ahead of it. Needs a server deploy to take effect.

**Where.** `server/src/auth.rs:145`, `server/src/auth.rs:162`, `server/src/invites.rs:97`

### If secrets.json is damaged, every connected account reads as not set up and no new sign-in can be saved

`stability-15` · Low · Stability · effort S

**What was seen.** load_map returns an error when secrets.json does not parse (secrets.rs:84-88). secret_get_inner turns that into None with load_map(app).ok()? (line 120), so Spotify, Discord, Home Assistant and marketplace all look unconfigured, with nothing logged. secret_set_inner and secret_delete_inner propagate the same error (130, 137), so reconnecting also fails, every time. Unlike tweaks.json there is no banner. The write is atomic, so this needs disk damage or an outside edit, but the only cure is deleting a file the user does not know exists.

**Proposed change.** In secret_set_inner, when load_map fails to parse (not when it fails to read), rename the file to secrets.corrupt-<timestamp>.json, start an empty map, and log one line through crash_log::record without any contents. Surface it once in the UI: 'Saved sign-ins could not be read. Please reconnect your accounts.' Keep read errors such as a locked file as errors so a temporary lock never discards credentials. Test with a truncated file: get returns None, set succeeds, and the damaged copy exists.

**Re-check.** secrets.rs:84-88 errors on a bad parse, line 120 turns that into None without logging, and lines 130 and 137 return the error so every reconnect fails. Writes are atomic, so low is right. Extend the fix to secret_delete_inner as well, otherwise signing out still fails until something is saved, and treat a non-object file the same as a parse failure.

**Where.** `app/src-tauri/src/secrets.rs:84`, `app/src-tauri/src/secrets.rs:120`, `app/src-tauri/src/secrets.rs:130`

### MilkDrop presets with broken shaders count as loaded, so users get a black screen instead of the next preset

`viz-8` · Low · Stability · effort S

**What was seen.** loadAt skips presets whose load fails, but the glue reports ok:true whenever visualizer.loadPreset does not throw (milkdrop-glue.ts:58-68). Butterchurn 2.6.7 compiles GLSL without ever reading COMPILE_STATUS, LINK_STATUS or an info log (none of those names occurs in lib/butterchurn.min.js), so an invalid warp or comp shader in a user-dropped or converted preset does not throw. The host then saves that preset as LS_PRESET (viz-milkdrop.tsx:192), so it also comes back at next launch, with no warning mark in the picker.

**Proposed change.** Detect it in the glue. Wrap gl.linkProgram on the canvas's webgl2 context to collect programs linked during loadPreset; afterwards check LINK_STATUS for each and throw with the info log if one failed, so the existing walk-forward, toast and picker mark all work. Querying link status forces a synchronous compile, so do it once per load, never per frame. Reload the previous good preset with blend 0 so the user is not left black while the host picks the next.

**Re-check.** Mechanism is true: glue reports ok unless loadPreset throws, and COMPILE_STATUS, LINK_STATUS and InfoLog do not occur in butterchurn.min.js; loadAt then saves LS_PRESET. Severity lowered: nobody showed a shipped preset that fails, so this affects user-dropped or badly converted presets only, and auto-advance or Next leaves it. Correction: test gl.isContextLost() before reading LINK_STATUS, otherwise a lost context fails every preset and the walk-forward marks the whole library as broken. Only the warp and comp programs link during loadPreset, so the check is cheap to scope.

**Where.** `app/src/sandbox/milkdrop-glue.ts:63`, `app/src/components/viz-milkdrop.tsx:188`, `app/src/components/viz-milkdrop.tsx:192`

### The GPU caption always shows Celsius, contradicting the Fahrenheit figure above it

`visual-15` · Low · Flow and usability · effort S

**What was seen.** The system monitor shows GPU temperature twice. The large figure goes through tempDisplayFor(..., tempUnit) and follows the user's unit. The caption under the chart is history.latest.gpu_sub, a string built in Rust as '{:.1}G · {}°C · name' with Celsius written in, and the tile prints it untouched. A US user therefore sees something like 151°F with 64°C a few lines below in the same column.

**Proposed change.** Drop the temperature from gpu_sub in sample_gpu, since the headline already shows it, leaving memory and card name. If the NVML value is needed when the sensor list has no GPU reading, send it as a numeric gpu_temp_c field and format it in the tile with the same tempUnit helper. Update the mock data in state/tauri.ts to match.

**Re-check.** sysmon.rs 378-389 formats Celsius into gpu_sub, printed as is at tiles.tsx 1257 and in the phone layout, while the headline uses tempDisplayFor with the unit. temps.ts 25 notes the string stays Celsius, so it was known but is still visible. temps.rs uses the NVML value only when LibreHardwareMonitor gives no readings, so if that tool lists temps without a GPU the caption is the only GPU temperature; include the numeric field rather than just dropping it.

**Where.** `app/src-tauri/src/sysmon.rs:378`, `app/src-tauri/src/sysmon.rs:388`, `app/src/components/tiles.tsx:1262`, `app/src/components/tiles.tsx:1257`

### Hot reload cannot switch a script from 2D to WebGL, and old timers and listeners keep running

`viz-12` · Low · Flow and usability · effort S

**What was seen.** Saving a script bumps reloadKey, which re-sends init into the same document (viz-sandbox-surface.tsx:302). The shim resets frameCbs and dataCbs but keeps the same canvas and the latched ctx2d/userGotContext (sandbox-html.ts:167-168, 295-298). A canvas can hold only one context type, so an author who starts from the 2D template and changes to getContext('webgl2') gets null on every save until they pick another visualizer and return. Previous versions' intervals, rAF loops and canvas listeners also survive; Shader Lab, for example, would add another click handler per reload. The second half is item 10 in docs/deferred-findings.md, which I confirmed is still open in the current code.

**Proposed change.** Remount the iframe on reload instead of re-initialising it: key it `${bundleId}:${reloadKey ?? 0}`. attachIframe already clears readyRef on a new element and the ready handshake sends init. To avoid a black flash on each save, combine it with a two-surface crossfade that keeps the old frame until the new one has painted. Settings already persist in localStorage. Watch: visualizers:changed bumps the nonce for changes to any folder, so compare the active folder's code before remounting.

**Re-check.** True: init resets only callbacks (sandbox-html.ts:271-290) while canvas and context persist, and deferred-findings item 10 is still open. Severity lowered: it affects only people writing their own visualizer, and picking another one and back clears it. Keying the iframe on bundleId plus reloadKey is safe with the ready handshake, and MilkDrop passes no reloadKey. Correction: skip the crossfade here, a short black flash on save is fine for authors. Do the active-code comparison first, because visualizers:changed bumps the nonce for any folder (viz-scripted.tsx:77-81).

**Where.** `app/src/sandbox/sandbox-html.ts:271`, `app/src/sandbox/sandbox-html.ts:295`, `app/src/components/viz-sandbox-surface.tsx:302`, `app/src/components/viz-scripted.tsx:80`

### Spectrum fall speed depends on the performance mode: bars decay about four times slower on Battery than on High

`audio-5` · Low · Visual and motion · effort S

**What was seen.** The peak-hold decay is a constant per tick: `prev * 0.86 + n * 0.14` (line 1292). The tick rate is EMIT_HZ, which App.tsx sets to 60 for High and Uncapped, 30 for Balanced, 15 for Battery and 5-60 for Custom. A 0.86 per-tick factor has a time constant of about 6.6 ticks: 110 ms at 60 Hz, 220 ms at 30 Hz, 440 ms at 15 Hz, over a second at 5 Hz. The frontend reader was corrected for exactly this class of bug in 0.8.7 (viz.tsx 77-87 rescales by elapsed time), but the native smoothing in front of it was not. A connected phone asking for a higher rate also changes how the desktop looks, because the loop uses the max of the two rates.

**Proposed change.** Measure real elapsed time per iteration with Instant and use k = 0.86f32.powf(dt / 0.0333), clamped to dt <= 0.25 s, so 30 Hz (the Balanced look) is unchanged and other rates match it in wall-clock time. Reset the clock when leaving idle. Extract a pure decay(prev, n, dt) and test that two 16.7 ms steps equal one 33.3 ms step for a constant input. Risk: High and Uncapped users will see slightly slower falls than now; mention it in the changelog.

**Re-check.** True: audio.rs 1292 applies 0.86 per tick with no elapsed time, and App.tsx sets 60, 30 or 15 Hz, giving about 110, 220 and 440 ms. Overstated as medium: it is a difference in look, the default is Balanced (App.tsx 298), and nothing breaks. The powf(dt / 0.0333) fix is correct and keeps Balanced unchanged. Small, safe change.

**Where.** `app/src-tauri/src/audio.rs:1290`, `app/src-tauri/src/audio.rs:1172`, `app/src/App.tsx:1165`

### On 5.1 and 7.1 outputs the visualizer ignores the centre channel, so film dialogue and centred vocals barely register

`audio-15` · Low · Visual and motion · effort S

**What was seen.** frame_lr keeps only the first two channels of a wider frame (FL, FR), and push_frames discards the rest before the ring. The system-mix path opens the endpoint at its own channel count, so on a device configured as 5.1 or 7.1 (home-theatre receivers over HDMI, many virtual-surround gaming headsets) the centre, LFE and surround channels never reach the FFT. In film and game mixes the centre carries most dialogue. The per-app path asks for stereo, so Windows converts for it, which means switching from system audio to the same app changes the picture.

**Proposed change.** Downmix rather than drop: L = FL + 0.707*FC + 0.707*SL (+0.707*BL), R likewise, LFE at 0.5 to both, then normalise by the sum of coefficients used. Precompute one coefficient pair per channel at stream open from the channel count (or the channel mask, if read from the mix format) so the callback stays allocation-free: a multiply-add over at most 8 channels. Leave the mono and stereo paths untouched. Update the frame_lr test that pins the first-two behaviour, and add one where only FC carries signal.

**Re-check.** True: frame_lr keeps two channels (audio.rs 105, 1065-1078). Proposal needs two fixes. Dividing by the coefficient sum (about 2.9 on 5.1) would make plain stereo music on a surround device read about 9 dB quieter, so clamp instead. Channel count alone is ambiguous, since index 2 is centre on 5.1 but rear left on quad, so read the channel mask or leave 4-channel devices alone. Do the downmix in push_frames, because frame_lr is shared with audio_loopback.rs and has tests in both files.

**Where.** `app/src-tauri/src/audio.rs:105`, `app/src-tauri/src/audio.rs:1051`

### The store grid assumes cards are 268 px tall but they are about 206 px, so the page jumps while scrolling

`market-11` · Low · Visual and motion · effort S

**What was seen.** ROW_HEIGHT is fixed at 268 with a comment that this 'stays honest'. The preview shape has since changed from 16:9 to 576 x 194, so real cards are shorter: at 1920 x 1080 every rendered card measured 206 px. The spacer rows are therefore too tall by 62 px each. With about 108 items the scroll height moved between 3853 and 3987 as I scrolled, and setting scrollTop to 1200 landed at 1324. The error grows with the number of rows, so the 370 or so presets will show it more. Card height also follows card width, so no single constant is right.

**Proposed change.** Compute the row height from the column width: rowHeight = (columnWidth - 22) * 194 / 576 plus the fixed text block, since title, two-line summary, badges and footer have set heights. gridWindowFor already works out columns, so return columnWidth too. Give the card an explicit height so the arithmetic is exact, and keep the badge row to one line. Extend the gridWindow test to compare total height across scroll positions at several widths.

**Re-check.** ROW_HEIGHT is 268 in MarketGrid.tsx:12 while MarketCard uses the 576 by 194 aspect. At 1920 px the arithmetic gives 7 columns about 232 px wide and a card near 200 px, matching the 206 measured. The proposed formula fits: 22 is the padding plus border. Note the reverse case: in the one-column layout under 700 px the card can be taller than 268, so the window is wrong in the other direction. containerWidth passed in is clientWidth, which includes 36 px of side padding, so subtract that before computing column width.

**Where.** `app/src/market/MarketGrid.tsx:12`, `app/src/state/gridWindow.ts:115`, `app/src/components/previewSource.ts:28`

### The mixer's audio-reactive glow and the player's progress knob are clipped away by their own tracks

`motion-7` · Low · Visual and motion · effort S

**What was seen.** MasterRow runs a frame loop that writes a pulsing box-shadow of up to 26px on the slider's fill element, described in the comment as making 'the tile feel alive'. That fill sits inside Slider's 4px-high track with overflow hidden, so the glow above and below is cut off and only a trace inside the 4px strip can show. I confirmed the computed parent is overflow hidden, 4px high. SpotifyNowView does the same: a 9px round knob with an 8px glow sits inside a 3px-high overflow-hidden bar, so it appears as a small white dash (visible in the live copy). The mixer therefore repaints per audio frame for an effect users cannot see.

**Proposed change.** In Slider, keep overflow hidden on the track only and add an unclipped sibling glow layer behind it with a static blurred accent gradient; expose that as glowRef. MasterRow then drives only its opacity from the level, which is compositor-only and cheaper than rewriting box-shadow. In SpotifyNowView, move the knob out of the clipped bar into an unclipped wrapper, as Slider already does for its thumb.

**Re-check.** Slider.tsx:99-111 puts filledRef inside a 4px overflow-hidden track and audio-mixer-tile.tsx:288-321 writes box-shadow to that element, so the glow is clipped above and below. tiles.tsx:382-395 has a 9px knob inside a 3px overflow-hidden bar. Small correction: the mixer loop is already gated by createMeterGate and isAppHidden, so waste is limited to visible live audio. Low is right.

**Where.** `app/src/components/Slider.tsx:101`, `app/src/components/audio-mixer-tile.tsx:314`, `app/src/components/tiles.tsx:382`

### Radar playback hard-cuts between frames, loops without a pause, and keeps running when hidden to the tray

`motion-12` · Low · Visual and motion · effort M

**What was seen.** While playing, RadarTile advances frameIndex every 500, 800 or 1200 ms and MapView draws exactly one frame's tiles at fixed alpha, so rain steps rather than flows. The index wraps with a modulo, so the newest frame, the one people care about, is held no longer than any other before jumping back up to two hours. The interval guards on document.hidden, but framePace.ts documents that hiding to the tray does not change document.visibilityState and provides isAppHidden() for that reason, so a playing radar keeps advancing, redrawing and prefetching while in the tray.

**Proposed change.** Replace the document.hidden check with isAppHidden() (one-line fix, do it now). Hold the last frame for about 1.5 s before looping. For smoothness, pass a blend value to MapView and draw the previous and next frames with complementary alpha for the last 250 ms of each step, using the existing overlay cache and falling back to a cut if the next tiles are not loaded. Cap that blend at 20 to 30 fps and draw the basemap to a cached offscreen canvas so blending does not redraw it; skip the blend in Battery mode and under reduced motion.

**Re-check.** RadarTile.tsx:117-124 steps with a modulo and no end hold, and checks document.hidden, while framePace.ts:18-37 documents that hide-to-tray does not change it. MapView.tsx draws one overlay frame at fixed alpha. Low is right: playback starts paused (RadarTile.tsx:42). The same document.hidden mistake is at App.tsx:631 (notification poll) and community/ShoutBox.tsx:43, so fix all three. Blend caution: two layers of complementary alpha dip in opacity mid-fade unless composited offscreen first.

**Where.** `app/src/components/RadarTile.tsx:117`, `app/src/components/map/MapView.tsx:189`, `app/src/state/rainviewer.ts:82`, `app/src/state/framePace.ts:18`

## Built in part

### Turn the tray icon into a quick control panel: profiles, pause visuals, move to monitor, reload

`native-14` · Medium · New ideas · effort M

**What was seen.** The tray menu has two entries, Show / Hide and Quit, and a static tooltip. Closing the window hides to tray by default (CLOSE_TO_TRAY starts true), so the tray is the app's main native surface while the user works or plays on the primary screen. It offers no way to switch profile, quieten the dashboard for a game, bring a window back from a disconnected monitor, or recover a stuck view without quitting.

**Proposed change.** Build the menu from state: a Profiles submenu with check marks; Pause visuals (until resumed, 1 hour); Move to with one entry per available_monitors() and a Fill this monitor item; Reload dashboard; Settings; Check for updates; Start with Windows; Quit. The frontend pushes profile names and the active id through a set_tray_state command, debounced; Rust rebuilds the submenu and emits hub://tray-action for actions owned by React. Moving and reloading are handled in Rust so they work when the page is stuck. Pause visuals should reuse the existing visibility gate for rendering without hiding tiles. Show the current track in the tooltip, and on the first close-to-tray display one notification, Still running here, stored so it never repeats. Rebuild the monitor list when the menu opens or displays change.

**Re-check.** tray.rs:54-60 has only Show / Hide and Quit with a static tooltip, so the idea is new; available_monitors and webview reload exist in tauri 2.10.3. Corrections: I found no menu-about-to-open event in the TrayIconEvent list, so rebuild the monitor list on the tray Enter event or on a timer. The first-close notification needs tauri-plugin-notification, which is not in Cargo.toml. Moving the window should clear the F11 state held in App.tsx, or the next F11 restores the old rectangle.

**Status.** Built and merged: the tray menu switches profile, pauses visuals, moves the window, reloads and more. Left out: a notification on first close to tray.

**Where.** `app/src-tauri/src/tray.rs:54`, `app/src-tauri/src/tray.rs:12`

### Todo reminders and Pomodoro only work while their tile is on screen, and the alert is easy to miss

`tiles-8` · Medium · Flow and usability · effort M

**What was seen.** Due checks live in a NotesTile effect and phase-end detection in a PomodoroTile effect, so switching to a profile without that tile stops both. On return, Pomodoro starts the next phase from that moment, so a break that should be over begins then. When a todo fires, it is stamped remindedAt at once and the banner hides after 12 s, even if the window is minimised or hidden to the tray, and it will not fire again. The only later sign is a small red due label. Pomodoro's alert is one 0.2 s 880 Hz square-wave beep with no visual change beyond the phase text. todos.ts notes that in-app only was the owner's choice, so this proposes a stronger in-app alert first.

**Proposed change.** Move both schedulers into an App-level useTimers hook that reads the tweaks and computes phase transitions from startedAt, catching up on elapsed phases. Raise one shared alert layer: a soft accent sweep around the edge of the whole Hub window (visible in peripheral vision on a second monitor), then a persistent card with Done, Snooze 10m and Dismiss; mark remindedAt only on user action or after it was shown while visible. Replace the beep with a short two-note chime at a set volume. Redesign Pomodoro as a large progress ring that drains smoothly, with cycle dots on the ring and colour easing between focus and break. Offer OS notifications as an opt-in setting. Respect reduced motion and game mode.

**Re-check.** Confirmed: both timers are effects inside their tiles (tiles.tsx:959, PomodoroTile.tsx:55), the next phase starts from now rather than from the scheduled end, and remindedAt is stamped before anyone sees the banner. Medium: it works while the tile is shown, and in-app only was the owner choice noted in todos.ts. Do the App-level scheduler and catch-up first, as one small change; the edge sweep, ring and chime are separate design work. Catch-up must not count several missed focus phases as completed.

**Status.** Built in part, reviewed and merged; the remaining part is on the roadmap.

**Where.** `app/src/components/tiles.tsx:959`, `app/src/components/tiles.tsx:965`, `app/src/components/PomodoroTile.tsx:55`, `app/src/components/PomodoroTile.tsx:340`, `app/src/state/todos.ts:4`, `app/src/App.tsx:1579`

### Upgrade the system monitor: adaptive layout, a clear hero, and stop rebuilding every cell each second

`tiles-14` · Medium · Visual and motion · effort M

**What was seen.** The desktop layout is always five equal columns in a row, whatever the tile's shape, so at 210px wide GPU, NET and processes are off the edge, while a tall tile gets five thin strips. Cell is declared inside SysMonTileImpl, so it is a new component type on every render and React unmounts and rebuilds all four cells and their SVG charts at each 1 Hz sample, which also makes any transition on them impossible. The top process list highlights the second row on the desktop (i === 1) but the first on the phone (i === 0). Values jump, nothing signals high load, and the header reads '1Hz', which means little to users.

**Proposed change.** Move Cell to module scope and memoise it. Choose the layout from the measured box: S shows the busiest metric as a big number with a ring; M a 2x2 grid (the phone's narrow layout already exists to reuse); L four panels with 60 s area charts, axis hints and the process list; wide and short keeps today's row. Slide each chart left by one sample with a CSS transform over 1 s so motion is continuous without a frame loop, and tween numbers over 300 ms. Ease the colour to amber then red at load and temperature thresholds. Click a cell to focus it. Pause when hidden, and drop the slide in game mode and reduced motion. Highlight the top process consistently.

**Re-check.** Cell is declared inside the component (tiles.tsx:1243) and remounts each second, desktop highlights row i===1, and the row layout is fixed. Drop the continuous 1s chart slide: it keeps the tile animating all the time, and CHANGELOG.md:272 records that animating over a backdrop blur cost about 110 percent of a core in GPU work versus 37. Step the chart each sample and tween only the numbers briefly. NarrowCell needs the same move to module scope.

**Status.** Built in part, reviewed and merged; the remaining part is on the roadmap.

**Where.** `app/src/components/tiles.tsx:1243`, `app/src/components/tiles.tsx:1268`, `app/src/components/tiles.tsx:1308`, `app/src/components/tiles.tsx:1319`

### The Marketplace has no button on the main screen, and the icons beside it do not say what they open

`flow-5` · Medium · Flow and usability · effort M

**What was seen.** The store of visualizers and tiles is a headline feature, but TopChrome has no entry for it. The only general way in is Settings, then the Tiles category, then 'Open market'. The separate Marketplace category in Settings holds Community, Profile and the signing key, but not the store itself. LibraryView takes no market prop, so someone who presses Add tile and does not find what they want has no link onward. Other routes are side doors: a creator link in Community or Notifications, and MilkDrop's preset link. Meanwhile the top bar spends five equal icon-only buttons on ⊘ (streamer mode), ✦ (notifications), ⌘ (community), ☺ (profile) and ⚙, explained only by hover titles. ⌘ is also the symbol printed next to Edit as a keyboard key.

**Proposed change.** Add a labelled 'Market' button to TopChrome wired to setShowMarket(true). Group the rest: keep Edit, Market, notifications and Settings visible, and move Community, Profile, Streamer mode and Staff into one account menu with text labels. Replace the text glyphs with a small consistent SVG icon set (bell, people, person, gear) and add aria-labels. In LibraryView add an 'Find more in the Market' row at the end of the list and in the no-results state, passing the current query through initialFacets. In Settings, move the market row into the Marketplace category. Watch the bar width at the 960px minimum window size.

**Re-check.** Facts hold: setShowMarket(true) is only reached from Settings, Tiles (settings.tsx:402), MilkDrop presets and creator links; TopChrome and LibraryView have no route. Lowered to medium: it is a discoverability gap, nothing fails. Corrections: showMarket opens lazily with initialFacets built only from marketPresets in App.tsx, so passing a Library query needs new App state; check that Facets carries the text query or add a separate initialQuery prop. The unread badge must stay visible on the bar and Staff must stay conditional on isStaff. The top bar is also the window drag area, so leave free space at 960px width.

**Status.** Built and merged: a labelled Marketplace button on the main screen. The remaining glyphs were replaced by the icon set change.

**Where.** `app/src/App.tsx:2467`, `app/src/App.tsx:2490`, `app/src/App.tsx:2254`, `app/src/components/settings.tsx:402`, `app/src/library/LibraryView.tsx:41`

### Adding a tile means reading a bare list of names, and the app gives no sign that the tile was added

`flow-6` · Medium · Flow and usability · effort M

**What was seen.** The + in the edit toolbar opens the same Library used to manage installs. It lists 38 items alphabetically with the default filter on All, so visualizer styles, which cannot be added as tiles, are mixed in. Each row shows a glyph, a name and 'tile · v—'. Every built-in tile has a written description and a category in TILE_META, and the catalog item carries both, but LibraryRow renders neither. The 'add' action calls onAddTileInstance and returns: there is no message, no count and no 'on your screen' state, and the dialog covers the canvas where the tile landed. Because addTileInstance does not check for an existing copy or the multiInstance flag, pressing + Add again out of doubt quietly stacks duplicates.

**Proposed change.** Give edit mode a dedicated picker: a side drawer rather than a centred modal, so the canvas stays visible. Show only tiles, grouped by TILE_META category, as cards with the description, a small preview and an 'account needed' tag where meta.account is set. On add, call mutations.flash('Added Weather radar'), select the new instance, scroll the state to 'On screen (1)', and pulse the new tile's outline once so the eye finds it. For multiInstance:false tiles already placed, change the button to 'Show' which selects the existing one. Support dragging a card onto the canvas as a second step. Keep LibraryView for installs, updates and removals.

**Re-check.** True: LibraryRow.tsx renders no description or category, LibraryView handles add with no flash, and addTileInstance (App.tsx:1460) has no multiInstance guard, so single-instance tiles can be duplicated. Overstated: tiles go to an empty slot while one exists, so copies do not stack until the canvas is full; the modal is 760px wide over a dimmed canvas, and the bottom bar tile count does change. Medium. The phone picker already has the rule to copy: PhoneDashboard.tsx:176 disables a placed tile unless multiInstance. Ship the guard, the flash message and descriptions first; the drawer and drag support are a separate larger step.

**Status.** Built and merged: adding a tile now gives clear feedback. Left out: a side drawer and dragging a card onto the canvas.

**Where.** `app/src/library/LibraryRow.tsx:71`, `app/src/library/LibraryView.tsx:121`, `app/src/App.tsx:1460`, `app/src/state/tileMeta.ts:39`, `app/src/components/edit.tsx:171`

### Tiles do not share an inner margin or empty state, so a wall of them looks unaligned

`visual-9` · Medium · Visual and motion · effort M

**What was seen.** With 20 tiles on screen the headers line up but the bodies do not. Measured body padding is 4px 2px in Sun, 0 in Aurora (its Kp reading touches the card border, left of its own title), 8 in Claude, 10 in Docker, Energy and Tides, 12 in Air quality and Gold, and 12px 14px in Laws of Power, against a 10 px header inset. tileStates.tsx promises one language for loading, empty, setup and error, but only six tiles import it. Energy and Docker use a grey box at the top, Tides and Stream chat left-align text mid-card, Smart home has a button, and Docker shows its error and 'Loading' at the same time because !result is not gated on error.

**Proposed change.** Move body padding into HFTile (default equals the header inset, bodyPadding='none' for maps, viz and forecast) and delete per-tile outer padding, starting with SunTile and AuroraTile, which look broken today. Route Docker, Energy, Tides, Stream chat, Pollen, Discord and Claude through TileNeedsSetup, TileEmpty, TileError and TileSkeleton, and give every setup state a working button instead of 'Enter edit mode to configure'. Fix Docker's double state by gating the loading line on !error. Keep a hidden gallery route that renders every tile in every state so drift is easy to spot.

**Re-check.** Padding values checked in SunTile 61, AuroraTile 81, Docker 42, claude-tile 36, Gold 43, LawsOfPower 83, Tides 75 and AirQuality 52; the 10 px header inset is right for the default compact density. Six tiles import tileStates, plus MissingTileCard and App. Docker does show the error and Loading together when the fetch throws, since the loading line tests only !result. Five tiles say Enter edit mode to configure, HomeAssistantTile among them. Do this together with visual-8; both change HFTile body padding.

**Status.** Built in part, reviewed and merged; the remaining part is on the roadmap.

**Where.** `app/src/components/SunTile.tsx:61`, `app/src/components/AuroraTile.tsx:81`, `app/src/components/DockerTile.tsx:42`, `app/src/components/tileStates.tsx:26`, `app/src/components/tiles.tsx:52`

### Clicking a card on the store's front page replaces the shelves with an A to Z list, and going back loses your place

`market-9` · Medium · Flow and usability · effort M

**What was seen.** On windows 1100 px or wider, detail opens as a side pane, and the left side is always gridBody whatever the user came from. Opening 'Quote of the day' from Featured swapped the shelves for all 108 items in alphabetical order, starting with 48 Laws of Power. The same happens from a collection or a creator page. Because each body unmounts, scroll position is lost: after scrolling Discover, opening an item and pressing Escape, the measured scrollTop was 0. This works against the stated aim in browseState.ts that going back should not lose your place.

**Proposed change.** Keep the origin on the left. Store originView in BrowseState when open-detail is dispatched, preserving it when moving from one detail to another, and render that body beside the pane. Keep the body mounted at the same place in the tree so its scroll and images survive, and slide the pane in by width. Below 1100 px, record scrollTop per stack frame and restore it in a layout effect. Highlight the open card, and let the arrow keys step through the list with the pane following; the key handler at line 355 is off in detail view today.

**Re-check.** MarketView.tsx:491 always renders gridBody beside the detail pane whatever view came before, and discover, grid and detail bodies sit at different places in the tree, so each unmounts and scroll resets. Two cautions for the build: open-detail pushes a history frame every time and the stack is capped at 16, so moving between items with the pane open must replace the current detail, not push, or Escape will step back through every item. Tag clicks inside the pane still need to switch the left side to the grid.

**Status.** The page you came from stays put beside the open item, one Back leaves however many items you looked at, arrow keys step through the list, and going back restores your scroll position.

**Where.** `app/src/market/MarketView.tsx:487`, `app/src/market/MarketView.tsx:491`, `app/src/state/browseState.ts:75`

### No sign anywhere that installed content has updates, and the store page for an update has no Update button

`market-12` · Medium · Flow and usability · effort S

**What was seen.** Updates are found only when the store, Library or profile view mounts useCatalogData; nothing checks in the background and no badge appears on the dashboard. The store does lead with an 'Updates ready' shelf, but opening an item from it shows 'Installed - open in Library', because InstallButton returns on item.installed before looking at updateAvailable. That button opens the Library at Installed, not Updates: App passes no initialSection although LibraryView supports it. So one update takes: open store, open item, open Library, switch to Updates, find the row, press Update.

**Proposed change.** In InstallButton handle updateAvailable first: 'Update to v1.2.0' with the changelog line, calling the same install path plus the permission check from the related finding. Add 'Update all' to the Updates shelf header, and pass initialSection='updates' when coming from there. Add one background index check about a minute after launch and then daily, skipped in game mode, that stores a count and shows a small dot on the store button. Offer an opt-in 'keep content up to date' that applies only updates with no new permissions.

**Re-check.** InstallButton returns on item.installed before any updateAvailable check, App.tsx:2132 mounts LibraryView without initialSection, and only MarketView, LibraryView and ProfileView call useCatalogData, so nothing checks in the background. The Update button must go through the permission check from market-3 and must also respect isCompatible, as rowPlanFor does. The opt-in automatic update should wait until market-3 is done.

**Status.** Store pages lead with Update to vX and its changelog, the Updates shelf has Update all, and a daily check puts a count on the top bar that opens the Library at Updates; opt-in automatic updating was left out.

**Where.** `app/src/market/InstallButton.tsx:32`, `app/src/state/catalogShelves.ts:119`, `app/src/App.tsx:2161`, `app/src/state/useCatalogData.ts:196`

### The marketplace signature check can be bypassed: it verifies one bundle list and uses another

`security-2` · Medium · Security · effort S

**What was seen.** verify_body parses the whole body with serde_json, then extract_bundles_str separately finds the FIRST "bundles": text and checks the signature over that substring, and finally returns the parsed value. serde_json keeps the LAST duplicate key. A body shaped {"bundles":[genuine],"pubkey":..,"sig":..,"bundles":[forged]} therefore verifies against the genuine list while the app receives the forged one. I ran the same string search and a last-key-wins parse in Node: verified list was 'good', used list was 'evil'. marketplace_install then trusts the sha256 the frontend read from that forged list. Exploiting it needs control of the response (the TLS-terminating proxy in front of the server, or the localStorage cache that marketplace_verify_index_body exists to distrust), which is exactly the case the signature is there for. generated_at is also outside the signed text, so an old signed index can be replayed.

**Proposed change.** Return only what was verified: after verify_index succeeds, build the result from serde_json::from_str(bundles_str) and never from the outer document. Better, use a RawValue field in a typed struct, since serde's derive rejects duplicate fields. Keep the raw body for caching. Next, have the server also sign an envelope that includes generated_at and refuse an index older than the last one accepted. Add a duplicate-key regression test beside index_signature_round_trips.

**Re-check.** The bug is real: marketplace.rs verify_body (1773) checks the first bundles array and returns the parsed document, where the last duplicate key wins. Severity lowered because an attacker must already control the HTTPS response from the market server or write to the app localStorage. Fix: return an object shaped {bundles: ...} parsed from the verified substring, since useCatalogData.ts:130 and 138 read value.bundles; returning a bare array would break it. RawValue needs the serde_json raw_value feature, which is not enabled. Signing generated_at must be an extra field, because shipped clients verify the bundles string alone. Treat rollback refusal as separate work.

**Status.** The app now parses the bundle list from the exact text the signature covers, so a second forged list in the same response is ignored; signing the timestamp needs a server change and is not part of this.

**Where.** `app/src-tauri/src/marketplace.rs:1773`, `app/src-tauri/src/marketplace.rs:50`, `app/src-tauri/src/marketplace.rs:2011`

### Reminders and focus timers only work while their tile is on screen: add one alert layer the whole hub shares

`ideas-1` · High · New ideas · effort M

**What was seen.** The due-todo check is an effect inside NotesTile (tiles.tsx:959), and the end-of-phase check is an effect inside PomodoroTile (line 55). If the active profile has no Todos tile, a reminder does not fire until a profile that has one is opened; a Pomodoro running when the user switches to Gaming never beeps or advances. When a todo does fire it is a 12 second banner inside that one tile, which is easy to miss on a screen the user is not facing. Claude sessions report 'awaiting_user' and 'permission' states, but only as text in their own tile. There is no shared way for any part of the app to say 'look over here'.

**Proposed change.** Build a small alert store (state/alerts.ts: id, source, title, body, level, action, expiry, dedupe key) and one AlertLayer mounted in App beside UpdateToast. Presentation for peripheral vision: a soft 600 ms glow sweeps in along the screen edge in the source's colour, then a large card (24 px title) rises from the bottom, holds, and shrinks to a dot that stays until acknowledged. Reduced motion uses a fade. First slice: move the two timers out of the tiles into a useReminders hook in App that reads t.todos and t.pomodoro, and route both through the layer with Done, Snooze 10 min and Start break buttons. Next: Claude waiting for input, rain within the hour from the forecast's precip_pct, and temperature over a limit. Per-source on/off lives in Settings, all quiet during a detected game unless the user allows it. Watch: exactly one owner may advance the Pomodoro, or the phone and PC will both step it, and hidden-to-tray alerts need an OS notification or should wait.

**Re-check.** True: the due check lives in NotesTile (tiles.tsx:959) and phase end in PomodoroTile (PomodoroTile.tsx:55), so neither runs without its tile; a missed phase advances once, late, when the tile returns. Corrections: phones load and save their own settings blob (phone/route.rs TweaksLoad and TweaksSave), so phone and PC do not share todos or a Pomodoro and will not double-step; App also runs on the phone, so decide whether the hook runs there. OS notifications were ruled out by the owner for todos (todos.ts:4), so that part needs his decision. Claude permission status is a heuristic (claude.rs:26), so alerts from it can be false.

**Status.** Built in part, reviewed and merged; the remaining part is on the roadmap.

**Where.** `app/src/components/tiles.tsx:954`, `app/src/components/tiles.tsx:959`, `app/src/components/PomodoroTile.tsx:55`, `app/src/state/todos.ts:4`, `app/src-tauri/src/claude.rs:144`

### Every keyboard shortcut needs the hub to be focused, so none work from the main monitor: add global hotkeys

`ideas-4` · High · New ideas · effort S

**What was seen.** All shortcuts (V, Ctrl+1/2/3, Ctrl+E, F11) are bound with window.addEventListener('keydown') in the web page, so they only fire after the user clicks the dashboard. On a second monitor the user is almost always typing in, or playing, something on the first one. There is no RegisterHotKey call and no global-shortcut plugin in Cargo.toml or the Rust sources. Clicking over to press a key also takes focus from a fullscreen game.

**Proposed change.** Add the official Tauri global-shortcut plugin, registered from Rust, emitting hub://hotkey { actionId } to the main webview, which runs it through executeAction. Offer a short list in Settings under Shortcuts: next and previous profile, next visualizer, show or hide the hub, streamer mode, and mute Discord. Ship them unassigned, or with one default (show or hide) offered during setup, because a clash with a game or editor is worse than no shortcut. Capture by pressing the keys, show a plain message when another program owns the combination, and never bind bare letters. Give each press visible feedback on the hub, for example a large profile name that fades after 900 ms. Release all registrations on exit. The command palette idea is complementary: it covers discoverability when the hub is focused, this covers use from across the desk.

**Re-check.** True: the shortcuts are a window keydown listener (App.tsx:1341) and Cargo.toml has no global shortcut plugin. Effort is M, not S: executeAction has no next or previous profile, show or hide, or streamer action, so those must be added. Route profile changes through selectProfileManually or automation can switch straight back. The phone runs the same App and may subscribe to any non phone:// event (phone/route.rs may_listen), so gate the listener to the desktop or toggles will fire twice.

**Status.** Built and merged: six actions can be given a global shortcut in Settings. Left out: no shortcut is assigned by default or offered during setup.

**Where.** `app/src/App.tsx:1341`, `app/src/App.tsx:1275`, `app/src/App.tsx:1323`, `app/src-tauri/Cargo.toml:20`

### Streamer mode hides only location: message previews, window titles and todos still show on a screen share

`ideas-5` · Medium · Flow and usability · effort M

**What was seen.** The streamer flag reaches only weather, radar and other location tiles. DiscordTile, NotesTile and ActiveWindowTile are rendered without it (App.tsx:1556, 1579, 1818). The Discord tile lists retained message notifications with author and body, Active windows prints the full title of the window in front (document names, mail subjects), and Claude Code shows project names and the last user message. The settings hint does say the mode covers maps and location, but the name and its button in the top bar suggest it makes the dashboard safe to show. It must also be remembered and switched on by hand.

**Proposed change.** Two layers. First, redaction: define one sensitivity table per tile type ('location', 'messages', 'titles', 'personal text') and provide a StreamerContext that HFTile and those tiles read, showing neat placeholder bars instead of text; new tiles must declare an entry, enforced by a type like TILE_META. Second, for Windows, an optional 'Hide the hub from screen capture' switch that calls SetWindowDisplayAffinity with WDA_EXCLUDEFROMCAPTURE on the main window, so sharing software sees nothing while the user still does. Check it with the transparent window, with glass on, and with the browser child view, and fall back to redaction if the call fails. Then offer to turn streamer mode on when a known capture app is running, with a visible chip. First slice: redact Discord notifications, active window titles, todos, scratchpad and Claude messages, and update the hint.

**Re-check.** True: the flag reaches only location tiles; Discord bodies (discord-tile.tsx:477), window titles (ActiveWindowTile.tsx:100), todos and the last Claude message (claude-tile.tsx:76) stay visible. Severity lowered because both the settings hint and the button tooltip (App.tsx:2459) say location only, and the sensitive tiles are opt-in. Redaction first slice is sound; also cover scratchpad and hover title attributes. Capture exclusion must stay a separate opt-in switch, since a streamer may want the hub shown, and it needs a native test before promising it.

**Status.** Built in part, reviewed and merged; the remaining part is on the roadmap.

**Where.** `app/src/state/streamer.ts:1`, `app/src/App.tsx:1556`, `app/src/App.tsx:1579`, `app/src/App.tsx:1818`, `app/src/components/settings.tsx:387`

### Double-click any tile to open it large over the whole hub, then Esc to drop it back

`ideas-8` · Medium · New ideas · effort M

**What was seen.** Tiles are fixed at the size chosen in edit mode. To read long lyrics, follow the radar, or see all stream chat, the user must enter edit mode, resize, and put it back afterwards. A search for expand, zoom, focus or theatre modes on tiles finds nothing; the only double-click handler is on an equalizer slider. The phone layout already renders the same tiles in very different boxes through a TileBox context, so the content is partly prepared for size changes.

**Proposed change.** Add a spotlight state { instanceId } in App. On double-click of a tile's header or an expand icon that appears on hover (not the body, where double-clicks select text or press buttons), animate that TileFrame to about 86 percent of the canvas while the others dim to 35 percent and settle back slightly. Esc, a click outside, or 'Pin' ends it. Keep the same React instance mounted so timers, scroll position and connections survive: change the frame's rect through a visual override, never through saved layout, and exclude it from undo history. Use a transform for the move, then commit the real size once at the end so canvases resize once. The native browser view cannot be scaled or covered, so exclude or hide it during the transition. Add larger layouts for a few tiles where it pays: lyrics as a full-height karaoke page, forecast with the full week and hourly curve, system monitor with ten minutes of history. First slice: the mechanism plus the lyrics view.

**Re-check.** No tile enlarge exists: the only onDoubleClick is audio-mixer-tile.tsx:218, and visualizer immersive mode only hides its controls (viz.tsx:633). Build notes: useTileBox returns null on desktop, so large layouts need a provider there; raise the frame with a z-index and do not reorder the DOM, since frames paint in DOM order and moving iframes reloads them; hide the native video view through the same path as anyOverlayOpen.

**Status.** Built and merged: double-click opens a tile large, with a lyrics view. Left out: large layouts for forecast and system monitor.

**Where.** `app/src/App.tsx:1987`, `app/src/components/TileFrame.tsx:164`, `app/src/phone/tileBox.tsx:17`, `app/src/App.tsx:1367`

### The marketplace server is down, so catalogue, sign-in, community and cloud preset backup are dead for every user

`hosting-1` · Critical · Release readiness · effort M

**What was seen.** Every marketplace, account, forum, shout, rating, review and cloud-preset call goes to the single default host https://market.basedsecurity.net (marketplaceConfig.ts:15); one axum router serves them all (server/src/lib.rs:43-97). On 2026-12-22 that host timed out after 8 s from the PC using curl --resolve to its public IP 104.60.40.210, and also from the Mac mini. The --resolve matters: this PC's hosts file still pins the name to 192.168.1.157, so an ordinary curl here only tests a dead LAN address. The dashboard itself keeps working: 69 bundles (10 tiles, 59 visualizers) ship as seeds, and third-party feeds do not use this server.

**Proposed change.** Re-host the server crate on the Mac mini (see the hosting plan finding), then test from a phone on mobile data, not from this PC. Remove the stale hosts-file line on the PC (needs an administrator prompt) or its app will still fail after the server is back. Do not launch 1.0 with this endpoint unanswered.

**Re-check.** The outage is real: curl to the public IP timed out from the PC and from the Mac, neither old LAN address answers a ping, and every marketplace call uses the one default URL (marketplaceConfig.ts:15). Two corrections. Both tests ran inside the same LAN, and repo script headers say this router drops many LAN-to-public-IP connections, so only a mobile-data test proves outside reachability. For the same reason do not simply delete the PC hosts line: change it to the Mac address 192.168.1.118 once Caddy is up, or the PC app will fail intermittently.

**Status.** The server runs on the Mac mini with 69 bundles and is proven locally. PARTLY OPEN: it is not reachable from the internet, so users still see no store until the owner opens it up and releases an app that trusts the new key.

**Where.** `app/src/state/marketplaceConfig.ts:15`, `server/src/lib.rs:43`, `app/src-tauri/src/presets_cloud.rs:128`

### No copy of the marketplace signing key was found, so a rebuilt server needs a new key and an app update

`hosting-2` · Critical · Release readiness · effort M

**What was seen.** The app pins one ed25519 public key in DEFAULT_PUBKEY (marketplaceConfig.ts:16) and verify_body rejects any index not signed by it (marketplace.rs:1773-1781). A server started on an empty data folder silently generates a different key (keys.rs:7-24). File-name searches found no signing.key or marketplace.db under the Mac's ~/server, Documents, Downloads or Desktop, nor in the PC's Downloads, Desktop and OneDrive. D:/homeserver-recovery holds four archives of the old box dated 2026-09-27; listing all 44,479 entry names shows no marketplace.db, signing.key or hub-marketplace entry (that server ran under systemd in /var/lib, outside the folders archived). Users can change URL and key in Settings, but only by hand.

**Proposed change.** First ask the owner whether the old box's disk still exists: one small file, /var/lib/hub-marketplace/signing.key, preserves the pin, and marketplace.db beside it restores all accounts. If not, generate a new key on the Mac, back it up in two places before first use, and ship 0.9.24 with the new public key. The updater is on GitHub and uses a separate key, so it can still reach installed copies. Clients that do not update will keep refusing the new index.

**Re-check.** One pinned key (marketplaceConfig.ts:16) and strict verification (marketplace.rs:1773-1781). My own file-name searches of the PC home folder, drive D and the Mac home folder (skipping library, build and game folders) found no signing.key or marketplace.db. I recounted the recovery archives (44,479 entries in the four large ones, plus a fifth with 3 entries) and no name matches. Names only, so a renamed copy or one inside a disk image would be missed. The archives were copied on 27 September, so the old disk was readable then: ask the owner before generating a new key.

**Status.** The re-hosted store signs with a new key and the app on the branch trusts it alongside the original. Installed copies only accept it after the next release, and the old key is still worth recovering.

**Where.** `app/src/state/marketplaceConfig.ts:16`, `server/src/keys.rs:7`, `app/src-tauri/src/marketplace.rs:1773`, `app/src/components/settings.tsx:1093`

### Mac mini hosting plan: run the marketplace as a LaunchAgent behind Caddy, with nightly backups and a status tile

`hosting-3` · Critical · Release readiness · effort M

**What was seen.** The server crate has no Dockerfile, install script or macOS deploy files. Its direct dependencies show no Linux-only crate (bundled SQLite, rustls), so an arm64 macOS build is expected to work but was not tried. The Mac already has cargo 1.100, 32 GB free, port 8787 unused, automatic login, restart after power loss and sleep off. Its Rust app Meridian runs as a user LaunchAgent installed by deploy/mac/install.sh, a pattern to copy. DNS for market.basedsecurity.net is 104.60.40.210, the same public IP the Mac reports, so no DNS change is needed today. The README's Cloudflare Tunnel route does not fit as is: the zone's nameservers are Route 53, and cloudflared is not installed.

**Proposed change.** 1. [owner] Say whether the old disk can be read; if so copy signing.key and marketplace.db. 2. [agent] Add server/deploy/mac/ (install.sh, plist, backup.sh) modelled on Meridian. 3. [agent] Copy server/ to ~/server/marketplace and run cargo build --release there. 4. [agent] Create ~/server/marketplace/data (mode 700) and a mode 600 .env: PORT=8787, SERVER_DATA_DIR, a fresh random ADMIN_TOKEN, PUBLIC_BASE_URL. 5. [owner] Provide SMTP_URL and SMTP_FROM; without them registration returns 503. Never set DEV_EMAIL on a public host. 6. [agent] Install LaunchAgent net.basedsecurity.marketplace (RunAtLoad, KeepAlive) and check /health and /index.json locally. 7. [agent] Back up nightly with sqlite3 .backup (the database uses WAL, so a plain file copy can miss data) to ~/server/backups/marketplace, keep 14 days, and test a restore. 8. [owner] Store signing.key in a password manager and choose an off-machine backup target. 9. [agent] Install Caddy and proxy the hostname to 127.0.0.1:8787, overwriting X-Forwarded-For. 10. [owner] Forward router ports 80 and 443 to 192.168.1.118 and reserve that address; Caddy then gets its certificate. Alternative that hides the home IP: EC2 Traefik over Tailscale, which needs AWS access, DNS, and EC2 joined to the tailnet (it is not listed there now). 11. [agent] Add an apps.json tile with health.url http://127.0.0.1:8787/health and restart homeboard. 12. [agent, owner supplies the publisher sign-in] Republish bundles and presets. 13. [owner approves] Ship the app update with the new key. 14. [either] Verify from mobile data.

**Re-check.** Checked against Meridian, thegrid and homeboard on the Mac and the server source. LaunchAgent plus Caddy is right and the lockfile has no Linux-only crate, but these steps need fixing: the server never reads a .env file, so the agent must start a run script that sources it (thegrid run-wrapper.sh is the pattern); nothing updates the Route 53 record now that the old box is dead, so a dynamic-DNS job with AWS credentials is required (owner; the Mac has no .aws folder); the first publisher needs only an invite minted with ADMIN_TOKEN, not SMTP; bind to 127.0.0.1 before first start because the firewall is off; forward the ports before starting Caddy to avoid failed certificate attempts; the Mac is on Wi-Fi with a private MAC address, so turn that off or reserve that MAC; free disk is now 17 GB, not 32, and falling.

**Status.** Installed on the Mac mini with the repo scripts: LaunchAgent, nightly backup, restore drill, update path and status tile all exercised there. PARTLY OPEN: Caddy, DNS and router steps are left to the owner.

**Where.** `server/Cargo.toml:8`, `server/src/main.rs:7`, `server/README.md:1`, `server/src/state.rs:35`
