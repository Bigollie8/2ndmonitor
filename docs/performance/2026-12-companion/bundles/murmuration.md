# murmuration: simulation cost per frame

Changed. Always one simulation pass per frame (was two above 34 ms).

## Today
`stepFlock` (line 1583 in 93caad2): `steps = dt > 0.034 ? 2 : 1`, with `h = min(dt, 0.1) / steps`. A clean 33.3 ms frame is already one pass; the second appears with jitter past 34 ms, or on a 144 Hz screen paced at 34.7 ms.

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
| 0.1000 | 10 | 2 | 1 | 100.0 | 100.0 |  |
| 0.2500 | 4 | 2 | 1 | 100.0 | 100.0 |  |

Made by `scripts/step-table.mjs`, which runs the real stepping lines from both versions.

## Change (main.js lines 1582-1604)
The loop is gone; one pass of `h = min(dt, 0.1)`. The kick index was only sent on the first pass, so it is now always sent.

60 fps is identical because for every dt up to 0.034 s the loop ran once with the same h and the same uniforms in the same order (20,000 values compared, none differ).

## Why it is stable
Each bird is a damped spring: it wants a speed of 2.3 times its distance and eases to it over 0.22 s, using the exact exponential. The growth per step is 0.93 at 33 ms, 0.89 at 50 ms and 0.80 at 100 ms; below 1 means it settles. At 0.1 s a bird covers at most 23% of its remaining distance, so it cannot overshoot in one step. The wing beat advances at most 2.7 radians, inside the single wrap in the shader.

`scripts/murmuration-spring.mjs`:

| | distance behind the goal | furthest thrown by a kick |
|---|---|---|
| 60 fps | 0.819 | 1.249 |
| 30 fps (unchanged) | 0.786 | 1.298 |
| 20 fps today | 0.777 | 1.273 |
| 20 fps now | 0.753 | 1.349 |
| 10 fps today | 0.704 | 1.335 |
| 10 fps now | 0.656 | 1.505 |

## What could look different
At a clean 30 fps, nothing. At 20 fps a kick throws birds about 6% further than today; at 10 fps, 13%.

## Rejected
- Two passes for stalls over 68 ms: it would soften the 10 fps kick, but doubles the work exactly when the card is struggling.
- Simulating only the birds that are drawn: the pass always moves all 32,000, even when a small tile draws a quarter of them. It would save work at 60 fps too, but birds outside the count would be left behind and jump when the tile grows, so it is not identical. Worth a separate look.

## To confirm later
GPU time of the pass at 60 fps and with frames paced at 34.7 ms. A kick at 60 and 25 fps: look at how far the hole opens and that no birds leave the top of the picture.

## Tightened after review (22 December)

The change on the branch is smaller than the one described above. The original took two passes
above 34 ms; the branch now takes two above 50 ms (it was "always one"). So a frame at 30 a
second is one pass instead of two, and no pass is ever longer than 0.05 s, which is the longest
the original ever took. The review found that with a single 0.1 s pass a full-strength kick could
throw a bird past the top of the sky below about 19 frames a second.

Steps per frame, original then branch: 60 fps 1 and 1; a clean 30 fps (33.3 ms) 1 and 1; 34 to
50 ms 2 and 1; over 50 ms 2 and 2.
