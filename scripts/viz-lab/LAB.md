> **Colourless covers.** `--theme silver` is exactly what the app sends when an album cover has almost no colour: bright and nearly grey. The app never sends dark accents like the `dark` theme's (it keeps accent lightness between 0.75 and 0.85), so `silver` is the low-colour case that actually happens. Look at every bundle with it.

> **Hold switch.** If `shoot.mjs` answers "ON HOLD", the owner is using the PC and every capture and timing run is paused. Do not retry, wait or work around it; do the checks that need no drawing and report the rest as not done. Only the lead lifts the hold, and only when the owner says so.

> **Two more checks (added 22 December).** `--fallback` hides WebGL from the bundle so every capture mode shows its Canvas 2D fallback (`realWebGL2` is then false). `--reset-at <second>` with a single still (`--size … --at … --out …`) loses and restores the bundle's graphics contexts at that second, as a driver reset does; the still taken afterwards must be a healthy picture with `glErrors` 0 and no console errors.

> **Graphics card rules (updated 22 December).** Captures run one at a time. **A capture no longer times anything.** Timing is a separate run, `shoot.mjs <id> --perf` (optionally with `--from`, `--theme`, `--dpr`), that waits until the card is idle, runs alone, and holds every capture back while it runs. Finish all look captures first, then do one `--perf` run. `--no-perf` is still accepted and does nothing. Never launch your own browser or run captures in parallel yourself.

> **Read this first (added 2026-12-22 after the PC crashed).** Fourteen agents rendering 3D at once took the graphics driver down and the whole machine with it. `shoot.mjs` now lets only two captures use the graphics card at a time, so a run may print "waiting for a free graphics slot" and sit for a minute or two: that is normal, wait for it. **Use only `shoot.mjs` for anything that draws.** Do not launch your own browser, Playwright page or WebGL test, and never run several captures in parallel yourself. Keep capture counts sensible: look carefully at each one rather than firing many.

# The capture lab

`shoot.mjs` shows you what a visualizer looks like and what it costs, without starting the app.
It loads the app's own sandbox document (`app/src-tauri/sandbox.html`), plays a fixed 12-second
test song into the bundle, and photographs it in headless Chrome. A run takes about 5 seconds.
Any number can run at once: each has its own port and its own browser.

## Commands

```bash
LAB=C:/Users/bigol/Documents/Projects/2ndmonitor-viz/scripts/viz-lab/shoot.mjs

# Pictures, contact sheet and timing. Add --register to put the hero frame on the dashboard.
node $LAB <id> --label <before|after|wip> [--register <agent id>] [--from <folder>]

# One full-resolution still at a chosen second (0 to 12)
node $LAB <id> --size 1920x1080 --at 9.5 --out <file.png>

# Rewrite bundles/<id>/preview.png and app/src/assets/posters/<id>.webp
node $LAB <id> --publish
node $LAB <id> --publish --out <folder>      # dry run: same two files, somewhere else
```

| option | effect |
|---|---|
| `--from <folder>` | use `main.js` and `manifest.json` from another folder |
| `--theme default\|dark\|vivid` | album colours: mint and lavender, a muted low-contrast pair, or hot pink and cyan |
| `--settings '{"shader":2}'` | values `viz.settings.get` returns |
| `--reduced-motion` | sends `reducedMotion: true` |
| `--dpr 2` | display scale, for bundles with `"hidpi": true` (ignored for others, as in the app) |
| `--no-perf` | skip the timing run |

Check your work in all three themes before you call it done.

## The test song

120 bpm. Pictures are taken at the times in bold.

| seconds | what plays |
|---|---|
| 0 to 1 | silence (**0.8**) |
| 1 to 3.5 | quiet pad and sparse melody, no kick (**2.8**) |
| 3.5 to 5 | build: a rising sweep and a faster and faster snare |
| 5 | the drop (**5.1**) |
| 5 to 12 | loud: kick every 0.5 s, snare on beats 2 and 4 (5.5, 6.5, 7.5 ...), hats, a moving bassline, a melody (**9.55**) |

The hero frame is 9.55 s, 50 ms after a kick and a snare land together. To see the moment between
hits, use `--at 9.45`. To see motion, take several stills: `--at 9.0`, `9.1`, `9.2`.

As in the app, `spectrum` never falls below 0.04, even in silence. In the loud part, `onset.kick`
peaks near 0.55 (1.0 on the drop), `onset.snare` near 0.6, `onset.hat` near 0.3, and
`bands.bass` moves between about 0.2 and 0.55. A trigger that needs `onset.kick > 0.8` will miss
most kicks here, and may in real music too.

## Reading the contact sheet

Rows are tile shapes: wide 1152x388, 16:9 1280x720, tall 540x720. Columns are silence, quiet,
drop and loud. Look for:

- **Across a row:** the four pictures should differ clearly. If quiet and loud look alike, the
  visualizer does not follow the music.
- **First column:** silence should look calm and intentional, not broken or empty.
- **Down a column:** nothing cropped, stretched or lost in a corner in the tall and wide shapes.

The sheet is scaled down. Judge fine detail on the hero frame or a `--size 1920x1080` still.

## Reading the JSON

| field | meaning |
|---|---|
| `ok`, `error` | whether the run passed, and why not |
| `hero`, `sheet`, `still`, `preview`, `poster` | files written |
| `registered` | the picture is on the dashboard |
| `gpu`, `hardwareGpu` | the graphics card Chrome used. If `hardwareGpu` is false, ignore the timings |
| `realWebGL2` | the bundle really got a WebGL2 context. False for a WebGL bundle means you are looking at its 2D fallback |
| `contexts` | how many contexts of each type it took |
| `glErrors` | contexts with a WebGL error pending. Should be 0 |
| `frameMs.median`, `.p95` | milliseconds per frame at 1920x1080 over the first 300 frames of the loud section |
| `frameMs.scriptMedian` | the part spent in JavaScript |
| `frameMs.overhead` | the cost of measuring, included in the numbers above (absent for DOM bundles) |
| `picture.litPercent`, `.meanBrightness`, `.contrast` | how much of the hero frame is not dark, its average brightness, and its range (0 to 255) |
| `picture.changeFromSilence` | average difference between the loud and the silent 16:9 pictures (0 to 255). Small bright subjects score low, so trust your eyes first |
| `photoVsCanvas`, `retaken` | how far a screenshot was from the canvas's own pixels at worst, and how many were taken again because of it. Chrome sometimes returns a screenshot with strips repeated; the lab now notices and retries. Absent when there is not exactly one canvas |
| `bundleErrors`, `pageErrors` | things the bundle threw. Any entry fails the run |
| `consoleErrors` | console warnings and errors, shader compile messages included. These do not fail the run, so read them |
| `warning` | something to fix that did not fail the run |

Exit code 0 is a pass. 1 means the bundle is at fault: it threw, hung, was over 256 KB, or drew a
blank picture in the loud section. 2 means the command or the machine is at fault. After a
failure the pictures may still be saved, but they are never registered.

## Known limits

- **Timings share the graphics card** with every other agent and the owner's desktop. Compare runs
  made close together, repeat a surprising number, and trust the median over the 95th percentile.
  This is a fast card (RTX 5070 Ti), so a laptop will be several times slower.
- **DOM bundles** are timed to the next paint, canvas and WebGL bundles to the graphics card
  finishing. Do not compare the two kinds. Scratch canvases that are not on the page are only
  counted once their content is drawn to the visible one.
- **Time is simulated:** `Date`, `performance.now`, timers, `requestAnimationFrame`, `Math.random`
  and CSS transitions all follow the song, at exactly 60 frames a second. That makes captures
  repeatable, and means uneven frame rates are not tested. Multiply motion by `dt` regardless.
- **Isolation is close, not identical.** Network and storage are blocked as in the app, but the
  frame shares an origin with its host page. `viz.net` and `viz.tauri` never answer.
- `track.art` is a drawn stand-in cover, sent just after start when the manifest has `"art": true`.
  `waveformL`/`waveformR` need `"stereo": true`, and the beat grid `f.sync` needs `"sync": true`.
- `--publish` writes stills only. It draws at double size and halves it, and reduces the number of
  colours if `preview.png` would be over 256 KiB.
