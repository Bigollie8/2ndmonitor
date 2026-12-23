# Scripted Visualizers (API v1)

Write your own audio visualizer in JavaScript and run it as a tile style. Pick the **Scripted** style on the viz tile (cycle with **V** or use the gallery), then either hit **+ New visualizer** or drop a folder in:

```
%APPDATA%\com.secondmonitor.hub\visualizers\<id>\
├── manifest.json
└── main.js
```

Saves hot-reload within ~2 seconds — edit in the built-in editor (✎ on the tile) or any external editor.

## manifest.json

```json
{
  "id": "my-viz",          // must equal the folder name, [a-z0-9-]{1,64}
  "name": "My Viz",
  "author": "you",          // optional
  "version": "0.1.0",
  "api": 1,                 // frame-payload contract version
  "permissions": []         // must be [] for locally-authored visualizers — see
                            // "Permissions" below for what marketplace bundles may declare
}
```

## main.js

Your code runs inside a sandboxed iframe: **no network, no filesystem, no app APIs** — audio data in, pixels out. The global `viz` is your whole world:

```js
viz.on('frame', ({ ctx, spectrum, waveform, bands, onset, level, dt, size, theme, track, playback }) => {
  // draw!
});

viz.settings.get('speed');        // persisted per-visualizer
viz.settings.set('speed', 2);
viz.canvas;                        // the <canvas>; grab webgl/webgl2 yourself if you
                                   // don't want the default 2D ctx
viz.bins(n);                       // resample the host's 64 spectrum bins to n bins,
                                   // by nearest-neighbour. Use this instead of hand-
                                   // rolling your own resample if you want a different
                                   // bin count than 64 — it's the same formula every
                                   // built-in style uses, so your output matches theirs
                                   // instead of silently drifting.
```

### Frame payload

| field | type | meaning |
|---|---|---|
| `ctx` | `CanvasRenderingContext2D \| null` | 2D context (null if you took a WebGL context first) |
| `spectrum` | `Float32Array(64)` | log-spaced 30 Hz–16 kHz magnitudes, 0..1 |
| `waveform` | `Uint8Array(1024)` | raw time-domain samples, 128 = silence |
| `bands` | `{ bass, mid, treble }` | musical-thirds means, 0..1 |
| `onset` | `{ kick, snare, hat }` | transient envelopes that decay ~150 ms, 0..1 |
| `level` | `number` | overall loudness, 0..1 |
| `gain` | `number` | the user's sensitivity times adaptive gain; already applied to `spectrum` and `bands`, not to `waveform` |
| `dt` | `number` | seconds since previous frame (capped at 0.25) |
| `size` | `{ width, height }` | canvas size in pixels (canvas is auto-resized, and can be smaller than the tile); CSS pixels with `hidpi`, see below |
| `dpr` | `number` | canvas pixels per unit of `size`; always 1 without `hidpi`. Can be below 1 |
| `pixelSize` | `{ width, height }` | the canvas's real pixel size |
| `theme` | `{ accent, accent2, palette }` | current colors, hex strings. `palette` is five of them: main, contrasting, supporting, highlight, near-black background. They follow the album cover unless you picked a fixed theme, and fade over about a second when the song changes |
| `track` | `{ title, artist, album, art } \| null` | now-playing metadata; `art` needs `"art": true`, see below |
| `playback` | `{ playing, position, duration } \| null` | live playback state, position/duration in seconds |
| `reducedMotion` | `boolean` | the user asked for less motion or less flashing: skip strobes, shakes and fast travel |

`track` and `playback` are both `null` when nothing is playing.

The frame rate depends on the display and the performance mode, so multiply anything that moves by `dt`. `const k = dt * 60` is 1 at 60 fps: use `position += speed * k` and `value *= Math.pow(decay, k)`.

### When frames stop

The app calls your handler when it wants a new picture, not on every animation frame. 30 calls a second is normal, not a sign of trouble. Calls stop altogether:

- shortly after the sound does, in every performance mode except Uncapped, which slows down instead. The last picture stays up
- while the tile or the window is hidden, minimized or covered, or the PC is locked
- while visuals rest for a game (game mode)

Never run your own `requestAnimationFrame` or timer loop to fill the gaps: it would keep drawing when the app has stopped you to leave the computer to something else. `dt` is capped at 0.25, so the first frame back does not jump.

### What a frame may cost

The host limits the size of the canvas, so always draw to `size` and `pixelSize` and never assume the tile's own resolution. Two properties of `viz` are about cost:

- `viz.perf` is `null`, or `{ budgetMs, minLevel }` while the app wants cheaper frames, for example beside a game. `budgetMs` is the GPU time one frame should stay under (0: use your own budget). `minLevel` is the best quality step to use, from 0 (full) to 4 (lowest). It is set before each call of your handler and can change at any time. It is advice: ignoring it breaks nothing, and the viz kit's governor honours it for you.
- `viz.stats` is yours to set: `viz.stats = { gpuMs, level, scale }`, any of them, as numbers. The app shows them beside its own timing in the performance debug panel and does nothing else with them. Set the object once and update its fields. Older versions of the app do not have it, and strict-mode code gets an error for setting it there, so check `'stats' in viz` first.

API v1 is frozen — future fields will be added, never changed or removed.

### Flashing

If large parts of your picture can go from dark to bright three or more times a second, add `"flashing"` to the manifest's `tags`. The marketplace and gallery then mark it, and people who turned on Reduce flashing skip it when they press V. When `reducedMotion` is true, please also tone it down.

### Sharp drawing on scaled displays

Add `"hidpi": true` to the manifest to draw at the display's real resolution when the performance mode allows it. `size` is then in CSS pixels and the 2D context is already scaled, so most code needs no change. Two things do: multiply `shadowBlur` by `dpr`, and use `pixelSize` for WebGL viewports and `getImageData`/`putImageData`.

### Album art

Add `"art": true` to the manifest to receive the album cover as `track.art`: a square 256 px `ImageBitmap` you can pass to `ctx.drawImage`. It is `null` when the song has no cover, and can arrive a moment after the title, so check it every frame. Bundles that declare any permission never receive it.

### Errors

Runtime errors surface as an overlay on the tile (and in the editor) with a line number, throttled to one per second. The visualizer keeps running — a bad frame doesn't kill the script.

### 3D with the viz kit

For WebGL2 pictures, start from [`docs/viz-kit/`](viz-kit/KIT.md) instead of a blank file. A bundle cannot import anything, so `kit.js` is a set of blocks to paste: context handling (with recovery after a driver reset), cameras, meshes, lighting, particles, bloom, smoothed audio, theme colours, and a governor that lowers quality before the picture stutters. `KIT.md` explains each block, the traps and the speed rules, and `bundles/polyhedra/` is a complete example. Always keep a 2D drawing for computers without WebGL2.

To see and time a bundle in this repository without starting the app, use the capture lab: [`scripts/viz-lab/LAB.md`](../scripts/viz-lab/LAB.md).

## Sandbox guarantees

- iframe `sandbox="allow-scripts"` (opaque origin — no storage, no cookies, no app bridge)
- CSP `default-src 'none'` — `fetch`, XHR, images, external scripts and styles are all blocked
- inline `<script>` elements and `onclick=`-style attributes do not run, in the frame or in a frame you
  create; attach handlers with `addEventListener`
- WebRTC and WebTransport are removed. The marketplace also refuses code that mentions them, or
  `preconnect` and `dns-prefetch` links, which no browser policy can block
- the only channel in or out is the frame/settings message protocol above

## First-party surfaces on the sandbox runtime

The builtin MilkDrop visualizer renders through the same sandbox iframe as
marketplace bundles, via `SandboxVizSurface`'s `localSource` prop: its code
(butterchurn + preset pack UMDs + glue, see `src/components/milkdrop-code.ts`)
ships inside the app and is passed to the standard `init` path — no
`visualizers_read`, no manifest, and no broker permissions. It talks to its
host chrome over the generic `data` message (`viz.on('data')` / `viz.post`).

Why: butterchurn compiles preset equations with `new Function`. The main
window's CSP pins `script-src 'self'` (a test enforces it), so the only place
that eval may run is the sandbox — which also means a preset `.json`
downloaded from the internet executes in an opaque-origin frame with
`default-src 'none'`, not in the privileged app document.

## Permissions (marketplace bundles only)

Locally-authored visualizers must declare `"permissions": []` — they get audio data in and pixels out, nothing more. Bundles **installed from the marketplace** may declare permissions, which the app enforces through a broker:

- `net:<host>` → `await viz.net.fetch("https://<host>/...")` performs a brokered fetch to exactly that host (https only, size-capped). Any other host is denied.
- `tauri:<command>` → `await viz.tauri.invoke("<command>", args)` runs an app command — but only if the app's build also exposes it on an explicit allowlist (empty by default). Declaring a command in the manifest is necessary but not sufficient.

The broker consults the installed manifest on every call and fails closed. You approve the exact permission list in a dialog before install. See [`server/README.md`](../server/README.md) for the trust model.
