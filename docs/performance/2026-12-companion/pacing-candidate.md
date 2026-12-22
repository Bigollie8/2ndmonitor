# Frame pacing: a candidate, not for integration yet

**This must stay off the branch that will be integrated** until it has been watched on real
monitors. (When this note was written its commits, `6cb02f0` and `508babc`, were still on
`perf/companion` itself. Whoever integrates that branch has to separate them first.)

**Every number here is from simulated ticks, not from a display.** The tests feed a made-up
sequence of times to the function that decides whether a visualizer draws. They show what the rule
does with those times. They do not show which times a real monitor and a busy main thread produce,
what it looks like, or what it costs the graphics card.

The rule is `advance` and `animateFrame` in `app/src/state/animatePace.ts`. It paces every
visualizer. The tests are in `app/src/state/vizGate.test.ts`.

## The three rules

**Shipped.** A tick draws if it comes at or after a deadline. The deadline then moves on by one
interval of the cap. If the tick was more than one interval late, the cadence restarts from it:
the next deadline is a full interval away. It loses frames when the display runs at about the cap.
A tick that lands a hair before its deadline is refused, so the next one is about an interval late.
If wobble makes it slightly more than that, the restart puts the following deadline right where the
following tick lands, and that one may be refused too.

**First attempt, `6cb02f0`: withdrawn.** It started each cadence 1 ms early. That cured displays
just below the cap and made displays just above it worse: at 60.1 Hz with a 60 cap an independent
review counted 27 frames lost where the shipped rule lost 5. (Those two figures are from that
review and were not rerun for this note.)

**Candidate, `508babc`.** After a drawn frame the next deadline is
`min(max(now, nextDue + interval), now + interval)`. It is never behind the frame just drawn and
never more than an interval ahead, and being late never restarts it.

## What it gains

Frames lost in 1,200 ticks, 8 seeds each, range over the seeds. "Must" is what the cap itself takes
away. The tests run the first three of these seeds and require, in each seed, at most one more than
"must" (three more for the long tail at a 120 cap) and never more than the shipped rule lost.

| Display, cap | Must | Wobble 0-0.4 ms: shipped, candidate | Wobble 0-2 ms: shipped, candidate | Long tail, mean 1 ms: shipped, candidate |
|---|---|---|---|---|
| 59.94 Hz, 60 | 0 | 43-284, 0-1 | 32-150, 0-1 | 3-32, 0-1 |
| 60 Hz, 60 | 0 | 5-12, 1 | 5-12, 1 | 5-12, 1 |
| 60.02 Hz, 60 | 0.4 | 2-3, 1 | 3-8, 1 | 5-11, 1 |
| 60.05 Hz, 60 | 1.0 | 4-7, 2 | 4-10, 2 | 8-14, 2 |
| 60.1 Hz, 60 | 2.0 | 3-7, 2-3 | 6-12, 3 | 12-19, 3 |
| 119.88 Hz, 120 | 0 | 35-222, 0-1 | 33-105, 0-1 | 6-30, 0-3 |
| 120 Hz, 120 | 0 | 5-12, 1 | 5-12, 1 | 6-26, 1-3 |
| 120.1 Hz, 120 | 1.0 | 5-7, 2 | 6-11, 2 | 15-28, 3-5 |
| 29.97 Hz, 30 | 0 | 0-23, 0-1 | 33-197, 0-1 | 9-48, 0-1 |
| 30.02 Hz, 30 | 0.8 | 1-2, 1 | 2-3, 1 | 3-9, 1-2 |

From 75 to 240 Hz, with a small wobble and no stall, the candidate draws the very same frames as the
shipped rule (2 seeds x 3 s at each of 13 display and cap pairs).

## Every known difference from the shipped rule

Each `TRADE-OFF` test runs both rules on the same ticks and bounds the difference, so a later change
that makes it larger fails. The shipped rule is a frozen copy inside the test file.

| Difference | Better, worse or different | Numbers (simulated: shipped to candidate) | Pinned by |
|---|---|---|---|
| Far fewer frames lost near the cap | Better | Table above | `... loses at most what the cap must and a frame or so, and in no seed more than before` |
| Frequent hitches (1% of ticks 15 to 40 ms late): more frames | Better, at a cost | 3 seeds x 20 s. 144 Hz, 60 cap: 1,160-1,168 to 1,182-1,186. 240 Hz, 60 cap: 1,142-1,147 to 1,179-1,181. 144 Hz, 120 cap: 2,243-2,268 to 2,313-2,332. 60 Hz, 60 cap: 1,142-1,150 to 1,181-1,186 | `TRADE-OFF: with frequent hitches ...` (4 tests) |
| Frequent hitches: gaps under half an interval | **Worse** | Same runs. 4-6 to 24-26; 5-10 to 39-47; 23-33 to 71-81; 0 to 9-14 | the same |
| Frequent hitches: spread of the gaps | **Slightly worse** above the cap, about equal at it | Same runs. 4.86-5.15 to 5.26-5.58 ms; 4.82-4.94 to 5.58-5.74; 4.13-4.37 to 4.20-4.44; 3.79-3.97 to 3.49-3.98. The longest gap does not grow in the three runs above the cap | the same |
| After a stall of over two intervals, the very next tick also draws | **Worse** well above the cap (two frames close together) | 5 phases and seeds, 40 ms and 500 ms stalls. 144 Hz, 60 cap: next frame after 20.6-20.9 to 6.7-7.2 ms. 240 Hz, 60 cap: 16.7-21.2 to 3.9-4.4 ms | `TRADE-OFF: a stall of over two intervals ...` (6 displays) |
| After a stall of one to two intervals, the same, if a frame was nearly due when it began | **Worse**, less often | 18 ms at 144 Hz, 60 cap: the next tick drew in 5 of 5 phases; it already did in 2 of 5 | `TRADE-OFF: an 18 ms stall ...` |
| A bundle slower than the cap is sent more frames, on a 60 Hz display | Faster, but **more graphics work beside a game and more delay** | 3 seeds x 10 s, a fixed time per frame. 18 ms: 51.2-51.8 to 55.6 fps, delay 24.3-25.0 to 27.7 ms. 20 ms: 46.1-46.9 to 50.1 fps, 27.6-28.0 to 32.7-33.0 ms | `TRADE-OFF: a bundle that needs 18 / 20 ms ...` |
| A still slower bundle gains no speed, only delay | **Worse** | 25 ms at 60 Hz: 39.5-39.8 to 40.1 fps, 37.0-38.2 to 44.6-45.5 ms. 18 ms at 144 Hz: same rate, 31.7-31.8 to 32.4 ms | `TRADE-OFF: a bundle that needs 25 ms ...`, `... 18 ms a frame runs about as fast ...` |
| A display below the cap draws every tick | Better | 3 seeds x 20 s, long tail. 50 Hz: 991-994 to 1,000 of 1,000. 55 Hz: 1,072-1,077 to 1,100 of 1,100 | `TRADE-OFF: a display below the cap ...` |
| Entering an idle stage: the first frame waits for the new interval instead of drawing at once | Different | 10 phases and seeds, first 0.2 s. 12 fps stage: 3 frames to 2. 30 fps stage: 6 and 6, the first one later (at 144 Hz 20.7-21.0 to 34.6-34.9 ms after the last) | `TRADE-OFF: entering the 30 / 12 fps idle stage ...` |
| An owed redraw (new size, new style) counts as that interval's frame | Different | 6 phases and seeds: exactly one draw fewer in the next second, for 1 or 2 owed | `TRADE-OFF: ... owed redraw ...` (6 tests) |
| A cap change counts from the last frame | Better (no extra frame) | 10 phases and seeds per case | `... no stall, no extra frame` |
| Ticks that come in pairs 1 ms apart at 60 Hz: both of a pair draw more often | **Worse** | 1,500 pairs. No wobble: 1,153 to 1,499. With 0-0.4 ms of wobble (3 seeds): 1,488-1,494 to 1,499, so the shipped rule had nearly the same fault | `TRADE-OFF: ticks that come in pairs ...` |

The slow bundle is a model: frames one after the other, a fixed time each, behind the app's real
limit of two unanswered frames. A real bundle's time varies and shares the card with the game. At
18 and 20 ms the modelled bundle has no idle time left under the candidate.

## What a real display must show first

Shipped rule against candidate, same music, same visualizer, one change at a time. Nothing below has
been done.

1. **A 60 Hz monitor and a 144 Hz monitor**, in Balanced: draw rate and `answered` counts in the
   session log, and the picture by eye.
2. **Game ease** going on and off, on both, with a game running.
3. **A cross-fade** between two visualizers: no stall and no double frame.
4. **A slow bundle**, one that takes longer than 16.7 ms a frame: its rate, and whether it falls
   behind the sound.
5. **Judder after hitches**: watch steady motion on the 144 Hz monitor while something else causes
   short stalls. This is where the candidate is expected to be worse.
6. **The graphics card's cost of the extra frames**, with a slow bundle beside a game, and the
   game's own frame times if they can be had. If the game pays for them, the gain is not worth it.

## Open question

> **OPEN: should the made-up frame after a short stall keep a minimum distance when the display is
> well above the cap?** At 144 Hz it follows 7 ms after the last frame, at 240 Hz 4 ms, where the
> cadence is 16.7 ms. Dropping or delaying it there would space frames more evenly. The lateness it
> comes from is also what cures the losses near the cap, so any such rule must leave displays near
> the cap alone. Not tried. Decide after step 5: if nobody can see it, leave it.
