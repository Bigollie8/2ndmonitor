# city: draw the backdrop last

Coverage figures come from a processor-only model: the real `drawGL` run against a recording stand-in for WebGL, with the bundle's own meshes rasterised at 4 samples per pixel and 24-bit depth. They are estimates of pixels shaded, not timings. No shader was compiled and no picture was drawn.

## Draw order
| Pass | Before | After |
|---|---|---|
| reflection (half size) | sky: depth off; city: LEQUAL, writes depth | city; sky: LEQUAL, `depthRange(1, 1)`, no depth writes |
| soft reflection | one full-screen blur | unchanged |
| scene | sky; water: depth off; city: LEQUAL, writes depth | city; sky (only rows above the shore); water: both LEQUAL, `depthRange(1, 1)`, no depth writes |

Blending and culling are off throughout. Towers were stored farthest row first and are now stored nearest row first.

## Changes
- Lines 1087-1091: the tower boxes are regrouped by row once at load, nearest first. The random sequence, order within a row, quay and ferry are unchanged.
- Lines 1313-1314: `backdrop()` switches the far-plane range and depth writes.
- Lines 1327-1328: reflection pass, city before sky.
- Lines 1331-1337: scene pass, city, then sky, then water. A scissor limits the sky to rows above the shore, keeping two spare rows.

Why the picture is the same:
- Sky and water never had depth and the city is opaque, so the city always covered them; it still does. Sky still comes before water.
- The water is opaque and covers every pixel at or below the shore line, so sky there was always replaced. Its test is made at the pixel centre, so two spare rows are enough.
- Rows are at least 4.6 units apart, against a depth step of about 0.006 at that distance, so row order cannot change which surface wins. The model compared every sample over 3 tile shapes, 2 times and both passes: **0 samples differ** in winner or depth.
- Nothing reads depth later.
- **Multisampling.** The backdrop is an ordinary depth-tested draw into the same multisampled target. At an edge pixel, the samples the geometry left empty still hold depth 1, so the backdrop passes on exactly those samples. It is shaded once at the pixel centre, as before, so the resolved edge is the same.

## Expected saving (estimate)
- City shader: 36 to 43% fewer pixels shaded in the scene pass, 34 to 41% fewer in the reflection.
- Sky (three noise calls): from the whole frame to roughly 37% of it at 16:9. The city hides about 28% of the frame; most of the rest of the saving is the water area.

## What could still differ
No difference is intended. What has not been checked is the driver: one capture must confirm that the backdrop appears at all (depth exactly 1 passing LEQUAL against a clear of 1; bounce and pixelled already rely on this). The scissor is one more thing to look at: a mistake would show as a line at the waterline.

## Considered and rejected
- **Culling the boxes.** They are closed, wound consistently and seen from outside, and culling (back faces in the scene, front faces in the mirrored pass) would cut another 22 to 30% of city shading. It is not exact: in the model 14 to 185 samples per frame, out of 1 to 2 million, changed where a back face ties with a front face at a silhouette. That is unlikely to be visible but is not provably neutral, so it was left out. To add it, replace the `disable(CULL_FACE)` in `drawCity` with `gl.enable(gl.CULL_FACE);gl.cullFace(mirror<0?gl.FRONT:gl.BACK)` and disable culling again before the full-screen draws.
- Drawing the quay and ferry before the towers: the quay top is coplanar with the tower bases.
- Skipping the reflected sky above the shore: small gain, and the blur reads across the line.

## Stills to capture
- `node scripts/viz-lab/shoot.mjs city --size 1920x1080 --at 5.2 --out <file>`: kick band on the towers; roof edges against sky
- `node scripts/viz-lab/shoot.mjs city --size 1920x1080 --at 0.5 --out <file>`: silence: stars, moon, dark towers
- `node scripts/viz-lab/shoot.mjs city --size 1920x640 --at 9 --out <file>`: waterline, quay lamps, reflections
- `node scripts/viz-lab/shoot.mjs city --size 800x1280 --at 9 --out <file>`: tall: waterline and moon

Compare each with the same command on the commit before this change. A black or stale background means the backdrop is being rejected.
