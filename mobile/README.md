# Hub Remote (phone companion)

Expo app that pairs with Second-Monitor Hub on a PC and shows **your own
screen of tiles** on the phone: every desktop tile, with a phone-only layout you
edit on the phone. Design: `../docs/superpowers/specs/2026-11-30-phone-companion-design.md`.

The app is a thin shell. The PC serves the hub UI itself (`app/src-tauri/src/phone`),
so new tiles reach the phone with a PC update, not an app update. The shell does:

- **Pairing**: scan the QR from *Settings → Phone → Pair a phone…* on the PC
  (or open the `secondmonitor://pair?...` link, or paste it).
- **Keys**: the per-phone key goes to the iOS Keychain / Android Keystore (`expo-secure-store`).
- **Finding the PC**: tries every saved address (home LAN first, then
  Tailscale) and remembers the one that worked. The PC has to seal a fresh
  number with this phone's key (`/api/prove`) before the page is loaded. That
  stops a stranger at the same address, not someone on the path who relays the
  question: the page is still plain HTTP.
- **Changing networks** (`src/follow.ts`): when the page reports the link down
  for a few seconds, the shell finds another address, moves the page's
  WebSocket there, then loads the page from it unless the layout is being edited.
- **Hub view**: full-screen WebView, keep-awake, `window.__HUB_PHONE__` injected
  before the page loads (`app/src/phone/shim.ts` picks it up).

## Use it

1. PC: Settings → Phone → turn on **Allow phones to connect** → **Pair a phone…**
2. Phone: **Pair a PC** → scan. The phone opens straight into its own layout.
3. Customize: **✎ Edit** on the phone. The ⋯ menu has **Switch PC…**.

Away from home: install Tailscale on the PC and the phone, then open the hub
once at home so the phone learns the Tailscale address. The PC reports its
addresses on every connection, so there is no need to pair again.

Pairing again keeps the phone's layout: the phone proves with its old key which
device it was, and the PC gives that device a new key.

## Develop

```bash
npm install
npm test            # pairing/host-selection unit tests (jest)
npm run typecheck
npx expo start      # needs a dev build (expo-camera, webview are native)
```

## Build (local, on the Mac mini — never EAS cloud)

One time: `npx eas-cli init` to register the `hub-remote` project in the
`bigollie8` Expo account (adds `extra.eas.projectId` to `app.json`), and set up
signing credentials for `com.secondmonitor.hubremote`.

```bash
npm run build:android   # preview APK, built on the Mac mini, copied to build/android
npm run build:ios       # .ipa, then npm run submit:ios for TestFlight
```

`scripts/local-build.mjs` is the shared reference copy from
`Perception/pcxmango/mobile` (see its header for the Mac setup).
