# equalizer: draw the backdrop last

Coverage figures come from a processor-only model: the real `drawGL` run against a recording stand-in for WebGL, with the bundle's own meshes rasterised at 4 samples per pixel and 24-bit depth. They are estimates of pixels shaded, not timings. No shader was compiled and no picture was drawn.

## Draw order
Everything goes to the scene target with blending off.

| Before | After |
|---|---|
| 1. panel: depth test off, culling off | 1. 480 LEDs |
| 2. 480 LEDs: LEQUAL, writes depth, cull back | 2. fader caps |
| 3. fader caps: same | 3. knobs, then screws |
| 4. knobs, then screws: same | 4. panel: LEQUAL, `depthRange(1, 1)`, culling off |

## Change (lines 1889-1935)
The panel block moved after the screws, unchanged. `gl.depthRange(1, 1)` around it pins its depth to the far plane; the range returns to (0, 1) straight after.

- The panel never wrote depth, so everything drawn later always covered it, even the LED bases that sit 0.03 below its surface. At far depth it loses to all of them in the same way.
- `depthRange` acts after clipping, so the panel is clipped exactly as before. The shader is untouched and does not read depth.
- There are no blended layers in this scene, and nothing reads depth later (the edge blur works from screen position).
- The other programs sample no texture, so binding the print texture later changes nothing.
- The deepest geometry in the model is at depth 0.996, so nothing ties with the far plane.
- **Multisampling.** The backdrop is an ordinary depth-tested draw into the same multisampled target. At an edge pixel, the samples the geometry left empty still hold depth 1, so the backdrop passes on exactly those samples. It is shaded once at the pixel centre, as before, so the resolved edge is the same.

## Expected saving (estimate)
The panel shader is skipped on about 24% of the frame at 16:9, 23% at 3:1 and 19% on a tall tile, loud or quiet (unlit LEDs cover the panel too).

## What could still differ
No difference is intended. What has not been checked is the driver: one capture must confirm that the backdrop appears at all (depth exactly 1 passing LEQUAL against a clear of 1; bounce and pixelled already rely on this).

## Considered and rejected
- Giving the panel its real depth: it would cut off the LED bases.
- Reordering caps and LEDs: they barely overlap, so nothing to gain.

## Stills to capture
- `node scripts/viz-lab/shoot.mjs equalizer --size 1920x1080 --at 5.2 --out <file>`: LED bases, cap edges and trim knobs against the panel at the drop
- `node scripts/viz-lab/shoot.mjs equalizer --size 1920x1080 --at 0.5 --out <file>`: silence: dim LEDs in their wells
- `node scripts/viz-lab/shoot.mjs equalizer --size 1920x640 --at 9 --out <file>`: master section, big knobs and their dials
- `node scripts/viz-lab/shoot.mjs equalizer --size 800x1280 --at 9 --out <file>`: tall layout: the table visible past the panel edge

Compare each with the same command on the commit before this change. A black or stale background means the backdrop is being rejected.
