# particles: simulation cost per frame

Changed. One step in the shader loop down to 19 fps, two after that (was 2 at 30 fps, 15 after a stall).

## Today
There is always one transform-feedback pass per frame. `uSteps` (line 1575 in 93caad2) is a loop count inside the vertex shader, `ceil(dt * 60 - 0.05)`. The costly part, working out each point's place on the sculpture (twice during a morph), sits before the loop and runs once. So the pass did grow with dt, but did not double at 30 fps. How much it grew has not been measured.

## Before and after
| dt | frame rate | steps before | steps after | time before (ms) | time after (ms) | note |
|---|---|---|---|---|---|---|
| 0.0069 | 144 | 1 | 1 | 6.9 | 6.9 | same as before |
| 0.0083 | 120 | 1 | 1 | 8.3 | 8.3 | same as before |
| 0.0167 | 60 | 1 | 1 | 16.7 | 16.7 | same as before |
| 0.0200 | 50 | 2 | 1 | 20.0 | 20.0 |  |
| 0.0333 | 30 | 2 | 1 | 33.3 | 33.3 |  |
| 0.0417 | 24 | 3 | 1 | 41.7 | 41.7 |  |
| 0.0500 | 20 | 3 | 1 | 50.0 | 50.0 |  |
| 0.1000 | 10 | 6 | 2 | 100.0 | 100.0 |  |
| 0.2500 | 4 | 15 | 2 | 250.0 | 250.0 |  |

Made by `scripts/step-table.mjs`, which runs the real stepping lines from both versions.

## Change
New `simSteps(dt)` (line 1525): `dt > 0.0525 ? 2 : 1`, used for `uSteps` and for the bass push (lines 1577 and 1581). `stepsFor` stays as it was for the 2D fallback. Only comments changed in the shader.

60 fps is identical because up to 17.5 ms both functions return 1 (20,000 values compared, none differ).

## At 30 fps
The spring is solved exactly, so any step is stable. The bass push is averaged over the step, the kick is a single shove. Only the swirl force depends on the step; it is capped by distance (0.6) and the spring damps it. CPU port of the loop, 3,000 points, 12 s (`scripts/particles-accuracy.mjs`; 1 = half the sculpture's height):

| | mean spread | 99th percentile | mean drift from 60 fps |
|---|---|---|---|
| 60 fps | 0.0627 | 0.655 | |
| 30 fps, 2 steps (today) | 0.0645 | 0.664 | 0.0048 |
| 30 fps, 1 step (now) | 0.0647 | 0.666 | 0.0054 |
| 20 fps, 3 steps (today) | 0.0659 | 0.673 | 0.0094 |
| 20 fps, 1 step (now) | 0.0662 | 0.675 | 0.0106 |

Very loud music gives the same picture: drift 0.0191 against today's 0.0173 at 30 fps.

The port uses a torus in place of the real sculptures and leaves out the snare ripple.

## What could look different
I expect nothing visible: individual points land about 0.1% of the half height away from where they do today.

## Rejected
- Always one step, stalls included: the port says it is fine at 10 fps, but a second loop turn is cheap insurance at 0.25 s.
- Fewer points on slow frames: that is the governor's job.

## To confirm later
GPU time of the simulation pass at 60 and 30 fps, during a morph and outside one. A kick at both rates. The README (line 26) still says long frames are played in steps of at most 1/60 s with 0.7% accuracy measured; that sentence needs updating.
