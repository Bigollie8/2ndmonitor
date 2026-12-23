# What was using the graphics card: measurements in the running app, 22 December 2026

The owner reported the hub using 40 to 80% of an RTX 5070 Ti. This is what was measured, in
the order it was found. Raw outputs are in `runs/`.

## Short version

The cost was not the visualizer and not the music. It was **one 8-pixel dot**: the Claude
tile's "working" marker, a smooth CSS animation that never ends. A smooth endless animation
makes the browser engine draw a frame on every display refresh, and every one of those frames
re-composites the whole dashboard. On this machine the page refreshes with the 500 Hz monitor
even when the hub is on the 60 Hz one. Stepping that animation takes the same state from
about 48% of the GPU to about 3%.

## Machine and method

- RTX 5070 Ti. Monitors: 2560x1440 at 500 Hz (primary), 2560x1440 at 165 Hz (off during most
  runs), 1920x1080 at 60 Hz. No music was playing after 17:50; Minecraft was not running;
  Discord was encoding video on a separate engine throughout.
- GPU, CPU and video memory come from Windows performance counters for one process tree
  (`scripts/perf-baseline/sample-hub.ps1`), 9 to 16 second samples, median reported. CPU is
  percent of one core.
- "My copy" is a debug build of the combined tree with its own identifier
  (`com.secondmonitor.hub.perftest`, so its own settings folder), started with the owner's
  layout copied in and Discord presence, video, online lyrics and chimes switched off. The
  owner's own running copy was minimised during each run and restored afterwards; its settings
  were only read.
- Where a run says "synthetic audio", no sound was played: a measurement-only switch kept the
  visualizer drawing on the app's built-in synthetic spectrum. The app, the renderer and the
  graphics card are real; the audio is not.
- A visualizer's own GPU time comes from the timer query in its governor, read from the app's
  perf log through the debugger. That extension **does exist** inside the WebView2 sandbox.

## 1. The owner's running copy

| State | Hub GPU | All 3D GPU | Hub CPU | Hub video memory |
|---|---|---|---|---|
| As reported (17:40), Pin Screen, High mode | 47.8% | 76% | 152% | 319 MB |
| Minimised | - | 8.9% | - | - |
| Restored, no music (17:53) | 4.8% | 14.9% | 38% | 227 MB |
| Restored, no music (18:01) | 34.6% | 42.2% | 146% | 230 MB |

Minimising works. The load came and went with no music playing, so it was not the visualizer.

## 2. One factor at a time, my copy, synthetic audio, Balanced

| Run | Hub GPU | Hub CPU | Visualizer's own GPU time per frame |
|---|---|---|---|
| Pin Screen, glass on, 500 Hz monitor (17:53) | 9.6% | 53% | 0.33 ms at about 58 frames a second |
| Same, glass off | 9.6% | 56% | 0.37 ms |
| Spectrogram mode, glass on | 7.5% | 44% | 0.03 ms |
| Pin Screen, Battery mode (17:56) | 45.5% | 140% | 0.32 ms at 29 a second, level 2 |
| Pin Screen on the 60 Hz monitor | 47.0% | 144% | 0.37 ms |
| Same, minimised | 47.4% | 141% | - |
| Koi Pond | 46.3% | 140% | 0.38 ms |
| Smoke | 46.7% | 135% | 0.68 ms |
| Fireplace | 45.2% | 138% | 0.85 ms |
| Pin Screen held still (no synthetic audio) | 45.5% | 137% | not drawing |

From 17:56 every run was heavy whatever was configured, including with the visualizer held and
with the window minimised. The visualizers' own drawing never exceeded 0.9 ms a frame. Display
ticks arrived every 2 ms on both monitors: the page runs at 500 Hz on the 60 Hz one too.

## 3. Which tile (visualizer held still, 500 Hz monitor)

| Tiles on the layout | Hub GPU | Hub CPU |
|---|---|---|
| All 17 | 46.7% | 128% |
| Visualizer only | 0.1% | 9% |
| All except the three map tiles | 44.5% | 126% |
| Visualizer + the three map tiles | 0.1% | 11% |
| Visualizer + Spotify, queue, mixer, Discord | 0.1% | 14% |
| Visualizer + Claude, system monitor, active window | 20.9% | 78% |
| Visualizer + clock, date, sun, air quality, quote, laws | 0.1% | 14% |
| Visualizer + Claude | 14.1% | 54% |
| Visualizer + system monitor | 0.1% | 13% |
| Visualizer + active window | 0.1% | 15% |
| All except Claude | 0.4% | 10.5% |
| All except system monitor | 46.2% | 132% |

The Claude tile shows live Claude Code sessions. Several were working on this machine all day,
which is when its dot pulses.

## 4. The cause, in one running copy (full layout without the Claude tile, High mode, glass off)

| Added to the page | Hub GPU | Hub CPU |
|---|---|---|
| Nothing | 0.4% | 16% |
| One 8 px dot, `pulse-deep 1200ms ease-in-out infinite` (the tile's own declaration) | 46.4% | 132% |
| The same dot, `steps(4, jump-none)` | 1.2% | 20% |
| The same dot, opacity flipped by a timer twice a second | 1.1% | 21% |
| Dot removed | 0.7% | 17% |

## 5. The fix, in one running copy of the fixed build (full layout)

| Added to the page | Hub GPU | Hub CPU |
|---|---|---|
| Nothing | 0.8% | 17% |
| Three dots, the declaration now shipped (`steps(12, jump-none)`) | 3.1% | 27% |
| Three dots, the old smooth declaration | 47.9% | 129% |
| Removed | 0.8% | 20% |

The fix is commit `d7535dd` on `perf/integration`: every endless animation in the app (the
Claude dot, five in the pet tile, the storm glow, two loading skeletons) now moves in steps at
about 20 changes a second, and `app/src/state/ambientMotion.test.ts` fails if a smooth endless
animation is added.

## 6. What a moving visualizer costs once that is fixed

One running copy, full layout without the Claude tile, synthetic audio.

| State | Hub GPU | All 3D GPU | Hub CPU |
|---|---|---|---|
| Visualizer held | 0.2% | 8.9% | 16% |
| Pin Screen moving, High mode (120 a second, 1264x874 canvas) | 17.6% | 32.9% | 74% |
| Same with every backdrop blur switched off (22 elements) | 17.2% | 30.8% | 74% |
| Same with shadows and filters off too | 18.2% | 30.4% | 75% |
| Same with an opaque page background too | 17.5% | 32.3% | 72% |
| Pin Screen moving, Balanced (59 a second), transparent window | 9.3% | 21.8% | 47% |
| Same, window built opaque | 9.3% | 19.6% | 56% |

So a moving visualizer costs about 9% at 60 frames a second and about 18% at 120, of which the
visualizer's own drawing is well under 2%. The rest is the cost of presenting a page frame at
all. Blur, shadows and filters are not where it goes. The transparent window costs the Windows
compositor roughly five points more than an opaque one (about 9.6% against 4.4%, three
readings each, so treat it as indicative).

## What this does and does not show

- Shown, in the running app on this machine: the endless-animation cost, which tile triggered
  it, that stepping removes it, that the visualizers' own GPU time is small at these sizes, that
  the page ticks at 500 Hz on the 60 Hz monitor, that minimising pauses the owner's copy, and
  that the GPU timer extension is available.
- Not shown: anything with real music (none was playing), the foreground cost to a running
  game (none was running, and no frame-capture tool is installed), behaviour on integrated
  graphics, or a release build (these were debug builds; the web side is the same).
- One oddity not explained: in section 2 the minimised test copy still read 47%. The owner's
  copy dropped to near zero when minimised. The endless animation may keep the engine drawing
  when a window is minimised from outside; not investigated.
- Tried and failed: feeding the test copy fake "working" sessions through the app's event
  channel did not reach the tile, so sections 4 and 5 use dots with the tile's exact style
  instead of the tile itself.

## Candidates this points to (not done)

1. Cap how often the page may present, independent of the display: the engine follows the
   fastest monitor, so every animation and every canvas update is exposed to it.
2. In High mode the visualizer runs at 120 a second: on this card that is about 18% against
   about 9% at 60. Worth saying so in the mode's description.
3. An opaque window when glass is off (about five points in the Windows compositor at 60 a
   second, by a weak measurement). The window's transparency is fixed when it is created.
4. `preserveDrawingBuffer` is on in every bundle for the capture tools; it usually costs a copy
   per frame. Not measured here.
