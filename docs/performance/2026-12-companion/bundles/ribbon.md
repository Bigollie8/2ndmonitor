# ribbon: draw the backdrop last

Coverage figures come from a processor-only model: the real `drawGL` run against a recording stand-in for WebGL, with the bundle's own meshes rasterised at 4 samples per pixel and 24-bit depth. They are estimates of pixels shaded, not timings. No shader was compiled and no picture was drawn.

## Draw order
| Before | After |
|---|---|
| 1. wall: depth off | 1. paper |
| 2. paper: LEQUAL, writes depth | 2. wall: LEQUAL at far depth |
| 3. dust: additive, LEQUAL, no depth writes | 3. dust |

Culling is off throughout.

## Change (lines 1675-1711)
The wall block moved from before the paper to after it, unchanged.

- The shader works the wall out as a plane behind the ribbon, but it never had depth, so the paper always covered it. `GLSL_RAY_VS` already outputs far depth. It was not given its real depth, because a swaying ribbon could then cut into it.
- The paper is opaque with no discard; its deepest point in the model is at depth 0.978.
- The additive dust still comes after both, over the same colour and depth.
- The plaster texture is on unit 1, which the paper does not sample; the profile stays on unit 0.
- **Multisampling.** The backdrop is an ordinary depth-tested draw into the same multisampled target. At an edge pixel, the samples the geometry left empty still hold depth 1, so the backdrop passes on exactly those samples. It is shaded once at the pixel centre, as before, so the resolved edge is the same.

## Expected saving (estimate)
The wall is skipped on about 35% of the frame when loud and 16% when quiet, at every tile shape tried.

## What could still differ
No difference is intended. What has not been checked is the driver: one capture must confirm that the backdrop appears at all (depth exactly 1 passing LEQUAL against a clear of 1; bounce and pixelled already rely on this).

## Considered and rejected
- Culling the paper: it is a single open sheet and its folds can show either side.
- Ordering the folds near to far: the camera sways and neighbouring folds share edges.

## Stills to capture
- `node scripts/viz-lab/shoot.mjs ribbon --size 1920x1080 --at 5.2 --out <file>`: cut edge of the paper against the lit wall at the drop
- `node scripts/viz-lab/shoot.mjs ribbon --size 1920x1080 --at 0.5 --out <file>`: silence: slim lantern, mostly wall
- `node scripts/viz-lab/shoot.mjs ribbon --size 1920x640 --at 9 --out <file>`: dust over paper and wall
- `node scripts/viz-lab/shoot.mjs ribbon --size 800x1280 --at 9 --out <file>`: tall: ribbon hangs vertically

Compare each with the same command on the commit before this change. A black or stale background means the backdrop is being rejected.
