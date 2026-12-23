# colonnade: draw the backdrop last

Coverage figures come from a processor-only model: the real `drawGL` run against a recording stand-in for WebGL, with the bundle's own meshes rasterised at 4 samples per pixel and 24-bit depth. They are estimates of pixels shaded, not timings. No shader was compiled and no picture was drawn.

## Draw order
| Pass | Before | After |
|---|---|---|
| reflection (half size) | haze: depth off; stone: LESS, writes depth | stone; haze: LEQUAL at far depth |
| scene | floor and haze: depth off; near stone; far stone: LESS, writes depth; light shafts, dust: additive, LESS, no depth writes | near stone; far stone; floor and haze: LEQUAL at far depth; light shafts; dust |

Culling is off throughout.

## Changes
- Lines 1400-1402: new `behind()` sets LEQUAL, draws the existing background, restores LESS.
- Line 1429: the reflection pass draws stone first. It also unbinds the reflection texture from unit 2 first, which the background draw used to do. The stone shader does not sample it, but it is the target being drawn into.
- Line 1430: the scene pass draws stone first.

Why the picture is the same:
- The floor is part of the background shader and never had depth, so stone always covered it. At far depth it still does. `GLSL_RAY_VS` already outputs far depth.
- This bundle never sets a depth function, so the stone runs on the default LESS. LESS is restored after the background, otherwise coplanar stone faces could swap.
- The additive shafts and dust still come after the background and see the same colour and depth: the background can only write 1 where the depth was already 1.
- Stone is opaque with no discard. The deepest stone is at depth 0.99968.
- **Multisampling.** The backdrop is an ordinary depth-tested draw into the same multisampled target. At an edge pixel, the samples the geometry left empty still hold depth 1, so the backdrop passes on exactly those samples. It is shaded once at the pixel centre, as before, so the resolved edge is the same.

## Expected saving (estimate)
Share of pixels where the background is no longer shaded:

| Tile | Scene pass | Lower half only (the dear floor branch) | Reflection pass |
|---|---|---|---|
| 16:9 | 72% | 43% | 33% |
| 3:1 | 82% | 64% | 23% |
| tall | 65% | 30% | 39% |

Above the horizon the background is only a cheap haze, so the floor column is the one that matters.

## What could still differ
No difference is intended. What has not been checked is the driver: one capture must confirm that the backdrop appears at all (depth exactly 1 passing LEQUAL against a clear of 1; bounce and pixelled already rely on this).

## Considered and rejected
- Culling: the arches and vault webbing are open, the reflection is mirrored, and the shader turns back-facing normals round on purpose.
- Bays are already drawn near to far. The stone still covers itself (1.6 to 2.2 pixels shaded per frame pixel), but reordering inside the mesh could swap coplanar faces.

## Stills to capture
- `node scripts/viz-lab/shoot.mjs colonnade --size 1920x1080 --at 5.2 --out <file>`: kick ring on the floor, column feet, shafts over floor and stone
- `node scripts/viz-lab/shoot.mjs colonnade --size 1920x1080 --at 0.5 --out <file>`: silence: haze at the end of the hall
- `node scripts/viz-lab/shoot.mjs colonnade --size 1920x640 --at 9 --out <file>`: reflections in the floor
- `node scripts/viz-lab/shoot.mjs colonnade --size 800x1280 --at 9 --out <file>`: tall: largest visible floor

Compare each with the same command on the commit before this change. A black or stale background means the backdrop is being rejected.
