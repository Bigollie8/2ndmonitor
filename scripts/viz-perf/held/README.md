# Held: a governor that remembers a failed raise

**Status: held on 22 December 2026. Nothing here is installed by `govern-host-hint.mjs`.**

## The problem it was for

The kit governor steps quality down when a frame costs more than its budget and back up when
the cost is under half of it. That is stable when a step only changes resolution, because one
step saves about 30%. Most bundles also change anti-aliasing, counts or ray-march steps by
level. If one step saves more than half the cost, the governor steps down, sees less than half
the budget, steps back up, goes over budget and steps down again, for as long as it runs. Its
wait doubles to a ceiling, so it slows down but does not stop.
`../governor-open-problem.test.mjs` shows the original governor doing this in a model.

Whether any real bundle on any real graphics card has such a step is **not known**. The model
is the governor's own code driven by made-up costs. It is not a measurement.

## The candidate

`governor-memory.candidate.js` is the host-hint block plus memory: a raise that is undone
within four seconds is not tried again until the cost at the lower level is a fifth lower, or
the tile, the context or the host budget changes; without a GPU timer it is not tried again at
all until one of those changes; and a frame time at which lowering did not help is treated as
paced by the host and not probed again. In the trap it tries the raise once and then stays
(`governor-memory.candidate.test.mjs`).

## Why it is held

An independent review reproduced cases, in the same model, where the candidate leaves quality
lower than the card could hold and the original recovers. The memory never expires and its bar
only moves down.

- **Timer:** music that gets louder within four seconds of a raise is recorded as a failed
  raise. After heavy 20 s, quiet 13 s, heavy 20 s, the candidate stayed three levels low for
  eleven minutes of quiet; the original was back at full quality in about two.
- **Timer:** a load that falls by roughly 3% to 20% no longer brings quality back (a slow 15%
  fall; a tile made 8% narrower).
- **No timer:** one 40-second overload left the candidate three levels low thirteen minutes
  later. A refused level also blocks every level above it.
- **No timer:** the "paced" memory can mistake a slow card for a frame cap. With 60 Hz vsync,
  a card that could hold 60 fps one level down after the load fell stayed at 30 fps.
- **Both:** a three-second peak every thirty seconds gives 57 level changes in fourteen
  minutes in the original and in the candidate. The undo comes too late for either's memory.

The scripts that show each are in `counterexamples/`, and three of them are kept as tests in
`governor-memory.candidate.test.mjs` under "KNOWN DEFECT".

## What would unblock it

1. A measurement on real hardware of what each level saves in a few bundles, at least valves,
   ferrofluid, radial, cassette and two of the rebuilt ones with an anti-aliasing table. If no
   step saves more than half, there is no trap and nothing to fix.
2. Whether the GPU timer extension exists inside the WebView2 sandbox. It decides which half of
   the governor runs.
3. If the trap is real: a design that uses what the timer can tell it (the measured ratio
   between two levels) and gives a failed raise a bounded, growing time before it is tried
   again, with the counterexamples above as its regression tests.

## What is held with it

The edits that made anti-aliasing follow the governor in **valves, ferrofluid, radial and
cassette** (and ferrofluid's lower-density mesh) are not on `perf/companion`, because they are
what could put those four bundles in the trap. They are on branch `perf/companion-held` and
described in each bundle's note under `docs/performance/2026-12-companion/bundles/`.
