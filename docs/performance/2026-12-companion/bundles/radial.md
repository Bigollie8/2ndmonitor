# radial

Nothing here was compiled on a graphics card or looked at: this session could not draw. Line numbers are those of `main.js` after the change.

**Audit claim:** resolution, shaft size and dust are governed but MSAA is not. **Confirmed.** Shaft taps are governed too.

**Change:** `Q_MSAA=[4,4,2,0,0]` (L1535) and `postSamples(Q_MSAA[gov.level])` (L1601).

**Full quality is unchanged:** level 0 asks for the 4 samples already set, so nothing is rebuilt. The light shafts read the resolved scene texture, which holds the picture with or without MSAA.

**Lower levels:** 2x at level 2, none at 3 and 4: blade edges and the two thin rings will look more stepped.

**Rejected:** nothing else was in scope.

**To confirm**
- Level 0 should match: `node scripts/viz-lab/shoot.mjs radial --size 1920x1080 --at <seconds> --out <file>` at 3, 5.2 and 9 s (one run per time).
- Force levels 2 to 4; check blade edges and rings, and that the shafts still appear at 3 and 4 (no-MSAA path).
- Measure GPU time at each forced level.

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
