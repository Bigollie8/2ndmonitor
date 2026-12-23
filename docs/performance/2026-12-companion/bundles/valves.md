# valves

Nothing here was compiled on a graphics card or looked at: this session could not draw. Line numbers are those of `main.js` after the change.

**Audit claim:** the governor scales resolution only; 4x MSAA stays on at every level. **Confirmed.** `postSamples` existed in the pasted kit but was never called.

**Change:** `Q_MSAA=[4,4,2,0,0]` (L1167), and `postSamples(Q_MSAA[gov.level])` before `postResize` (L1364). This is the table `bars` and `fireplace` use.

**Full quality is unchanged:** level 0 asks for 4 samples, the count `postInit` already set. `postSamples` compares and returns, so the target is not rebuilt.

**Lower levels:** level 1 is as before; level 2 has 2x; levels 3 and 4 have none, so thin wires, rods and grille edges will look more stepped. The target is already rebuilt at each level change because its size changes, so there is no extra rebuild.

**Rejected:** nothing else was in scope. The reflection target is not multisampled.

**To confirm:**
- Before and after should match at level 0: `node scripts/viz-lab/shoot.mjs valves --size 1920x1080 --at <seconds> --out <file>` at 3, 5.2 and 9 s (one run per time).
- Force `gov.level` to 2, 3 and 4 (and the matching `gov.scale`) and look at the wires and filaments.
- Measure GPU time at each forced level, with and without the change.

## Held (22 December)

The change described above is **not on `perf/companion`**: `main.js` is the original again. It
is kept on branch `perf/companion-held`.

Making anti-aliasing follow the governor means one step can save much more than a resolution
step does. If a step saves more than half the frame cost, the governor goes down, sees under
half its budget, comes back up, goes over budget and goes down again, for as long as it runs
(`scripts/viz-perf/governor-open-problem.test.mjs`). With resolution only, as this bundle is
now, a step saves about 30% and that cannot happen. A fix to the governor was tried and is held
too (`scripts/viz-perf/held/README.md`).

To take this up again: measure on real hardware what levels 1, 2 and 3 cost in this bundle. If
no step saves more than half, the edit is safe as written.
