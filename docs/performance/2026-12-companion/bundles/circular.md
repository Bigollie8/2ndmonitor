# circular: draw the backdrop last

Coverage figures come from a processor-only model: the real `drawGL` run against a recording stand-in for WebGL, with the bundle's own meshes rasterised at 4 samples per pixel and 24-bit depth. They are estimates of pixels shaded, not timings. No shader was compiled and no picture was drawn.

## Draw order
| Before | After |
|---|---|
| 1. studio: depth off | 1. rim, surround, cone, cap, 8 screws |
| 2. rim, surround, cone, cap, 8 screws: LEQUAL, writes depth | 2. studio: LEQUAL at far depth |
| 3. waveform line: alpha blend, no depth writes | 3. waveform line |
| 4. bead shadows: alpha blend, no depth writes | 4. bead shadows |
| 5. beads: opaque with discard, writes depth | 5. beads |

Culling is off throughout.

## Change (lines 1355-1362)
The studio draw moved from before the speaker to after the screws, unchanged.

- The studio (with its painted ground) never had depth, so the speaker always covered it. `GLSL_RAY_VS` already outputs far depth, and LEQUAL was already set.
- The speaker is opaque with no discard; its deepest point is at depth 0.991.
- The blended line and bead shadows still come after the studio, so they blend over the same colour. The beads stay last because the bead shadows must come before them.
- **Multisampling.** The backdrop is an ordinary depth-tested draw into the same multisampled target. At an edge pixel, the samples the geometry left empty still hold depth 1, so the backdrop passes on exactly those samples. It is shaded once at the pixel centre, as before, so the resolved edge is the same.

## Expected saving (estimate)
The studio is skipped on about 40% of the frame at 16:9, 37% at 3:1 and 34% on a tall tile. It is a fairly cheap shader, so expect a small gain.

## What could still differ
No difference is intended. What has not been checked is the driver: one capture must confirm that the backdrop appears at all (depth exactly 1 passing LEQUAL against a clear of 1; bounce and pixelled already rely on this).

## Considered and rejected
- **Culling the lathe meshes.** The cone, surround and cap are open sheets, and the shader turns normals toward the viewer because their backs can be seen. Not provably neutral.
- Reordering speaker parts: the cone, surround and rim meet at shared radii, so ties could change.

## Stills to capture
- `node scripts/viz-lab/shoot.mjs circular --size 1920x1080 --at 5.2 --out <file>`: beads thrown up over the studio at the drop; waveform line
- `node scripts/viz-lab/shoot.mjs circular --size 1920x1080 --at 0.5 --out <file>`: silence: ground glow round the rim
- `node scripts/viz-lab/shoot.mjs circular --size 1920x640 --at 9 --out <file>`: flat view: rim edge against the ground
- `node scripts/viz-lab/shoot.mjs circular --size 800x1280 --at 9 --out <file>`: tall: steep view, most background

Compare each with the same command on the commit before this change. A black or stale background means the backdrop is being rejected.
