# koipond: simulation cost per frame

Changed. 3 wave passes per frame at 30 fps (was 4), 4 at 20 fps (was 6), at most 6 after a stall (was 9). Two passes at 30 fps are not possible with this scheme.

## Today
`drawGL` (lines 2074-2085 in 93caad2) saves up time and runs one pass per 1/120 s: 2 at 60 fps, 4 at 30, capped at 9.

## Stability limit
The pass does `v += 0.21 L`, `h += v`. The largest eigenvalue of the nine-point L is 16/3, and the scheme needs 0.21 r^2 x 16/3 < 4, so one pass may cover at most r = 1.89 ticks (15.7 ms). At 30 fps two passes would need r = 2: unstable. **The smallest stable count is 3 at 30 fps and 4 at 20 fps.** The CPU port confirms it: 2 passes at 30 fps blow up after 0.63 s, 3 passes at 20 fps after 0.65 s.

## Before and after
Averages over 600 equal frames.

| dt | frame rate | steps before | steps after | time before (ms) | time after (ms) | note |
|---|---|---|---|---|---|---|
| 0.0069 | 144 | 0.83 (most 1) | 0.83 (most 1) | 6.9 | 6.9 | same as before |
| 0.0083 | 120 | 1.00 (most 1) | 1.00 (most 1) | 8.3 | 8.3 | same as before |
| 0.0167 | 60 | 2.00 (most 2) | 2.00 (most 2) | 16.7 | 16.7 | same as before |
| 0.0200 | 50 | 2.40 (most 3) | 2.40 (most 3) | 20.0 | 20.0 | same as before |
| 0.0333 | 30 | 4.00 (most 4) | 3.00 (most 3) | 33.3 | 33.3 |  pass = 1.33 ticks |
| 0.0417 | 24 | 5.00 (most 5) | 3.00 (most 3) | 41.7 | 41.7 |  pass = 1.67 ticks |
| 0.0500 | 20 | 6.00 (most 6) | 4.00 (most 4) | 50.0 | 50.0 |  pass = 1.50 ticks |
| 0.1000 | 10 | 9.00 (most 9) | 6.00 (most 6) | 75.0 | 75.0 |  pass = 1.50 ticks |
| 0.2500 | 4 | 9.00 (most 9) | 6.00 (most 6) | 75.0 | 75.0 |  pass = 1.50 ticks |

Made by `scripts/step-table.mjs`, which runs the real stepping lines from both versions.

## Change
- `simSrc(long)` (line 1647) writes the wave shader. `simSrc(false)` is the old text, character for character (checked by `scripts/step-table.mjs`). `simSrc(true)` covers `uTick.z` ticks in a pass: the wave term is times r, and every fade is raised to the power r. Speed stays in per-tick units, so the two shaders can alternate on the same texture.
- Line 1967: the second program is built inside try/catch. If a driver refuses it, every frame uses the old path.
- Lines 2084-2101: frames of 25 ms or more use the long passes, up to 1.7 ticks each (10% inside the limit on r, 19% on the wave term). Shorter frames run the old loop.

60 fps is identical because the switch looks at dt alone, not at saved-up time, and below 25 ms the same shader text and loop run (20,000 jittered frames of 4 to 25 ms in a row: same pass count and length on each).

## At 30 fps
`scripts/koipond-wave.mjs`, one splash after 1 s:

| | passes | rms height | ring reach | difference from 60 fps |
|---|---|---|---|---|
| 60 fps | 2 | 4.71e-4 | 0.597 | |
| 30 fps today | 4 | 4.75e-4 | 0.602 | 15% |
| 30 fps now | 3 | 4.76e-4 | 0.602 | 14% |
| 20 fps today | 6 | 4.83e-4 | 0.607 | 30% |
| 20 fps now | 4 | 4.85e-4 | 0.608 | 29% |

Same speed and same energy as today. The difference from 60 fps comes from splashes being fed in once per frame, and was there before.

## What could look different
The finest ripples travel at a very slightly different speed. I expect nothing visible.

The extra program adds one small shader compile when the scene opens (not timed).

## Rejected
- Two passes at 30 fps: unstable.
- Slower waves on slow frames: rings would crawl.
- A coarser grid on slow frames: the water would reset on every switch.
- An implicit solver: needs many passes itself.

## To confirm later
**The long shader has not been compiled.** First check that `G.pSimLong` is not null and that a 30 fps run has no GL errors. Then compare a splash at 60 and 30 fps, with and without float targets. Time the wave pass on its own: it is one small texture next to full-screen water and fish, so the saving may be small.

## Withdrawn after review (22 December)

The change described above is **not on the branch**: `bundles/koipond/main.js` is back to the
original. An independent review showed, by multiplying out the update matrices, that mixing two
step lengths can make this wave simulation grow without limit even though each length is stable
on its own. Frame times that alternate do it: 16.7 and 33.3 ms (a 60 Hz screen at about 40 fps)
or 27.8 and 34.7 ms (a 144 Hz screen capped near 30 fps). The check scripts here only tried
constant frame times, so they could not see it.

The saving was expected to be small (one small texture), so the original stepping stays. If this
is taken up again: one fixed long step with carried time debt, shaders switched only after about
a second on each side, and the port re-run with 16.7/33.3, 27.8/34.7 and 24/26 ms sequences.
