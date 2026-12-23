# smoke: simulation cost per frame

Changed. One simulation step per frame down to 20 fps, two after that (was 2 at 30 fps, up to 4).

## Today
`drawGL` (line 2066 in 93caad2): `n = ceil(min(dt, 0.1) / 0.0251)`. Each step is curl, velocity, divergence, 10 to 18 Jacobi passes, gradient, dye and the sheet of smoke points.

## Before and after
| dt | frame rate | steps before | steps after | time before (ms) | time after (ms) | note |
|---|---|---|---|---|---|---|
| 0.0069 | 144 | 1 | 1 | 6.9 | 6.9 | same as before |
| 0.0083 | 120 | 1 | 1 | 8.3 | 8.3 | same as before |
| 0.0167 | 60 | 1 | 1 | 16.7 | 16.7 | same as before |
| 0.0200 | 50 | 1 | 1 | 20.0 | 20.0 | same as before |
| 0.0333 | 30 | 2 | 1 | 33.3 | 33.3 |  curl push x0.868 |
| 0.0417 | 24 | 2 | 1 | 41.7 | 41.7 |  curl push x0.776 |
| 0.0500 | 20 | 2 | 1 | 50.0 | 50.0 |  curl push x0.709 |
| 0.1000 | 10 | 4 | 2 | 100.0 | 100.0 |  curl push x0.709 |
| 0.2500 | 4 | 4 | 2 | 100.0 | 100.0 |  curl push x0.709 |

Made by `scripts/step-table.mjs`, which runs the real stepping lines from both versions.

"Curl push" is the vorticity strength, see below.

## Changes
- Line 2069: `n = left > 0.0505 ? 2 : 1`.
- Lines 1837 and 2069: on steps longer than 0.0251 s the vorticity strength is multiplied by sqrt(0.0251 / h), 0.87 at 30 fps and 0.71 at 20.
- The warm-up steps (lines 2070-2071, three extra steps for the first 26 frames after opening or a change of tile shape) pass 1, so they are as before.

60 fps is identical because for dt up to 0.0251 s both versions give one step of h = dt and the multiplier is exactly 1 (20,000 values compared, none differ).

## At 30 fps
Flow and dye are carried by looking back along the air, which cannot blow up; speed is capped at 2.6. The sheet's fastest term has a rate of 18 per second, so 18h = 0.6 at 30 fps and 0.9 at 20, below the 1 where it would overshoot.

The one term that suffers is the curl push. It is applied once per step, while the smoothing that balances it also happens once per step, so one long step leaves more grain. That is why it is eased. CPU port (`scripts/fluid-energy.mjs smoke 8`, and `... variants`):

| | rms speed | rms curl | cell noise |
|---|---|---|---|
| 60 fps | 0.1538 | 2.89 | 0.0133 |
| 40 fps (today's longest single step) | 0.1574 | 2.87 | 0.0158 |
| 30 fps today, two steps | 0.1540 | 2.87 | 0.0133 |
| 30 fps, one step, not eased | 0.1604 | 2.89 | 0.0190 |
| **30 fps now** | 0.1564 | 2.72 | 0.0158 |
| 20 fps, one step, not eased | 0.1570 | 2.86 | 0.0247 |
| **20 fps now** | 0.1491 | 2.42 | 0.0156 |

A 20 s run (`... 20 final`) stays level: rms speed 0.1580 at 30 fps and 0.1518 at 20, against 0.1555 at 60.

## What could look different
At 30 fps small curls are about 6% weaker, so the smoke is slightly softer; at 20 fps about 16%. The leftover divergence is about 40% higher at 30 fps (the same as 40 fps today). The smoke tube opens to full width about one frame later after leaving the ember. This is the bundle with the most visible change of the five.

## Rejected
- One step without easing: more grain in the flow.
- More Jacobi passes on long steps (24, 30): the port shows almost no gain, so not worth the cost.
- Two sheet steps per air step: the sheet shader is one of the heavy parts, so it would give much of the saving back.

## To confirm later
GPU time per frame at 60, 30 and 20 fps. Captures of the same music at 60 and 30 fps, once the first two seconds have passed: look at the curls high in the plume, and the thread just above the ember.
