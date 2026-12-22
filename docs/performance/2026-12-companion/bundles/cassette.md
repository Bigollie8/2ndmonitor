# cassette: draw the backdrop last

Coverage figures come from a processor-only model: the real `drawGL` run against a recording stand-in for WebGL, with the bundle's own meshes rasterised at 4 samples per pixel and 24-bit depth. They are estimates of pixels shaded, not timings. No shader was compiled and no picture was drawn.

## Draw order
| Before | After |
|---|---|
| 1. studio: depth off | 1. shell, reels, tape, screen, bars |
| 2. deck plate, then well plate | 2. cassette glass: alpha blend, no depth writes |
| 3. shell, reels, tape, screen, bars | 3. meter, needle, meter glass, twice |
| 4. cassette glass: alpha blend, no depth writes | 4. lamps, vents |
| 5. meter, needle, meter glass, twice | 5. well plate, then deck plate |
| 6. lamps, vents | 6. studio: LEQUAL, `depthRange(1, 1)`, culling off |

Solid parts use LEQUAL, write depth and cull back faces, before and after.

## Changes
- Lines 1361-1365: both plates now come after everything standing on them, the nearer well first.
- Lines 1366-1369: the studio is drawn last, pinned to the far plane.
- Lines 1036 and 1312: `Q_MSAA = [2, 2, 2, 0, 0]`, read with `postSamples` each frame. Level 0 stays at 2x, as today.

Why the picture is the same:
- The plates are opaque surfaces with real depth, and nothing is coplanar with them (nearest: the vents, about 0.1 in front of the deck).
- **The blended glass is now drawn before the plates.** That is safe only because the cassette glass lies entirely over the shell and each meter glass entirely over its meter, so no plate or studio pixel is seen through glass. The model tracked the full blend history of every sample over 6 tile shapes, silence and loud, and two moments: **0 samples differ** in colour history or depth. A deliberately wrong glass order was detected, so the check works.
- Nothing reads depth later.
- **Multisampling.** The backdrop is an ordinary depth-tested draw into the same multisampled target. At an edge pixel, the samples the geometry left empty still hold depth 1, so the backdrop passes on exactly those samples. It is shaded once at the pixel centre, as before, so the resolved edge is the same.

## Expected saving (estimate)
Pixels shaded, as a share of the frame:

| Tile | Plates before | Plates after | Studio before | Studio after |
|---|---|---|---|---|
| 16:9 | 110% | 40% | 100% | 28% |
| 3:1 | 106% | 34% | 100% | 33% |
| tall | 112% | 25% | 100% | 24% |

The plates use the dearest material in the bundle. The studio is cheap.

## What could still differ
- No difference is intended. What has not been checked is the driver: one capture must confirm that the backdrop appears at all (depth exactly 1 passing LEQUAL against a clear of 1; bounce and pixelled already rely on this).
- When the governor has stepped down to level 3 or 4, edges lose their 2x anti-aliasing. That is new and intended. Levels 0 to 2 are unaffected.
- The solid-material shader contains `discard`. How well drivers reject covered pixels early in that case varies, so the real saving may be smaller.
- A driver that refuses 2x multisampling would now rebuild the target each frame. The sibling bundles share this kit behaviour.

## Considered and rejected
- Reordering the layers inside the shell mesh: they are nested closely, so ties could change.
- Drawing the reels before the shell: little to gain, and they sit close to its recess.

## Stills to capture
- `node scripts/viz-lab/shoot.mjs cassette --size 1920x1080 --at 5.2 --out <file>`: smoked glass over the reels, meter glass, well edge at the drop
- `node scripts/viz-lab/shoot.mjs cassette --size 1920x1080 --at 0.5 --out <file>`: silence: dark meters, plate shadows
- `node scripts/viz-lab/shoot.mjs cassette --size 1920x640 --at 9 --out <file>`: wide layout: meters each side, vents
- `node scripts/viz-lab/shoot.mjs cassette --size 800x1280 --at 9 --out <file>`: tall layout: large meters over the plate

Compare each with the same command on the commit before this change. A black or stale background means the backdrop is being rejected.

Also force `gov.level` 0, 2, 3 and back while running: edges should change only at 3, with no error.

## Anti-aliasing by level: held (22 December)

The draw-order change above is on `perf/companion`. The second change, `Q_MSAA=[2,2,2,0,0]`
read each frame, is **not**: anti-aliasing is 2x at every level again, as in the original. It
is kept on branch `perf/companion-held`.

Letting a step drop anti-aliasing as well as resolution can make it save more than half the
frame cost, and then the governor goes down and up for as long as it runs
(`scripts/viz-perf/governor-open-problem.test.mjs`; the attempted fix is held, see
`scripts/viz-perf/held/README.md`). Measure what levels 2 and 3 cost here before bringing it
back.
