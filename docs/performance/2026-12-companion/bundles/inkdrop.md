# inkdrop: simulation cost per frame

Changed. One simulation step per frame down to 15 fps, two after that (was up to four).

## Today
`drawGL` (line 1468 in 93caad2): `steps = dt > 0.034 ? min(4, ceil(dt / 0.034)) : 1`, with `h = min(dt, 0.136) / steps`. Each step (`simStep2`) is curl, velocity, divergence, 8 to 14 Jacobi passes, projection, dye and the dust points.

A clean 33.3 ms frame is already one step. The extra step appears as soon as a frame passes 34 ms: 30 fps with jitter, or a 144 Hz screen paced at five refreshes (34.7 ms).

## Before and after
| dt | frame rate | steps before | steps after | time before (ms) | time after (ms) | note |
|---|---|---|---|---|---|---|
| 0.0069 | 144 | 1 | 1 | 6.9 | 6.9 | same as before |
| 0.0083 | 120 | 1 | 1 | 8.3 | 8.3 | same as before |
| 0.0167 | 60 | 1 | 1 | 16.7 | 16.7 | same as before |
| 0.0200 | 50 | 1 | 1 | 20.0 | 20.0 | same as before |
| 0.0333 | 30 | 1 | 1 | 33.3 | 33.3 | same as before |
| 0.0417 | 24 | 2 | 1 | 41.7 | 41.7 |  |
| 0.0500 | 20 | 2 | 1 | 50.0 | 50.0 |  |
| 0.1000 | 10 | 3 | 2 | 100.0 | 100.0 |  |
| 0.2500 | 4 | 4 | 2 | 136.0 | 136.0 |  |

Made by `scripts/step-table.mjs`, which runs the real stepping lines from both versions.

## Change (main.js line 1470)
`steps = dt > 0.068 ? 2 : 1`. The total simulated time and its 0.136 s cap are unchanged.

60 fps is identical because for every dt up to 0.034 s both versions give one step of h = dt (20,000 values compared, none differ).

## Why it is stable
- Velocity and dye are carried by looking back along the flow, which cannot blow up at any step.
- Drag, stirring and ink fade use exp(-h/tau). The viscosity blend is 1 - exp(-14h), at most 0.61 at h = 0.068; its worst factor on a one-cell zigzag is 1 - 2 x 0.61 = -0.23, still damping.
- The curl push is clamped (14 x 0.012 x h, at most 0.011 per step) and speed is clamped to 4.
- A drop's spread is an exact area-preserving map, and its shove is shared out by area, so the total does not depend on the step.

CPU port of the solver (`scripts/fluid-energy.mjs inkdrop 6`), averages:

| | rms speed | rms curl | cell noise |
|---|---|---|---|
| 60 fps | 0.0993 | 0.84 | 0.0003 |
| 30 fps (one step, as today) | 0.1045 | 0.84 | 0.0003 |
| 20 fps, two steps (today) | 0.1016 | 0.84 | 0.0003 |
| 20 fps, one step (now) | 0.1059 | 0.85 | 0.0003 |
| 15 fps, one step (now) | 0.1072 | 0.86 | 0.0003 |

## What could look different
At a clean 30 fps, nothing. For frames over 34 ms the water moves about 4% faster than today's two-step version, and the ink is resampled half as often, so it may stay slightly crisper. A new drop opens in one jump per frame, as it already does at 30 fps.

## Rejected
- Dropping to one step for stalls too: h = 0.136 puts the zigzag factor at -0.70, still stable but untested in the port.
- Fewer Jacobi passes on long frames: changes the look for little gain, and the governor already does it.

## To confirm later
GPU time per frame at 60, 30 (paced at 34.7 ms) and 20 fps. Captures of a kick-heavy passage at 60 and 25 fps: look for streaks near the walls and at drop edges.
