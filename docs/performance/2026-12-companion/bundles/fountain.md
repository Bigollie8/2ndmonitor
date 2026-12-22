# fountain

Nothing here was compiled on a graphics card or looked at: this session could not draw. Line numbers are those of `main.js` after the change.

**Audit claims**
- Dead droplets only get zero brightness and still rasterise: **confirmed in part.** They were not moved, but many had already fallen out of the frame. A processor-side model of the shader (16:9, no recent beat) gives the share of all 24,000 droplets that are zero-brightness, and the share that are both zero-brightness and centred inside the frame:

| Launch energy | Direct: zero / in frame | Reflection: zero / in frame |
|---|---|---|
| 0.28 (idle) | 72% / 16% | 72% / 26% |
| 0.6 | 48% / 9% | 66% / 36% |
| 1.0 | 19% / 4% | 81% / 32% |

  So the saving is real but is roughly the "in frame" columns, not all dead droplets.
- The pool shader repeats a constant projection for 12 nozzles per pixel: **confirmed.**
- The 12 KB history texture is uploaded in full each frame: **confirmed.**
- 216 mist quads are ungoverned: **confirmed.** MSAA and droplet count were already governed here.

**Changes**
- Droplets whose final brightness is exactly zero are placed outside the clip volume (L1303).
- The 12 projected uplight centres are computed once per frame in `projectShafts` (L1384) and passed as `uShaft[12]` (L1237, L1244, set at L1401).

**Full quality is unchanged**
- Droplets draw with `blendFunc(ONE, ONE)`, depth test off and depth writes off. The fragment shader writes `rgb * vCol.a * a`, so a zero `vCol.a` adds exactly zero colour. It did add 1 to the scene's alpha, but bloom and the final pass read only `.rgb`. Brightness depends only on per-droplet values, so all four corners agree and no quad is torn.
- The uplight formula is the same. It is not bit-identical: against a 32-bit emulation of the old shader arithmetic at four tile shapes, the largest difference is 6e-8 of the tile, or about 1e-8 in colour, far below one 8-bit step.

**Lower levels:** the same changes apply; nothing extra is dropped.

**Rejected**
- History upload: one column of 12 values changes per 1/60 s tick, but the code does not record which columns are pending since the last upload, and 12 KB per frame is trivial.
- **Mist: worth a follow-up.** The 216 quads are large: about 9.4 million fragments at 1920x1080 before clipping, 4.5 times the frame. Whether that outweighs the droplets needs measuring. Halving the count at low levels would dim the haze unless brightness is raised to match, which is a look decision.

**To confirm**
- Level 0 should match: `node scripts/viz-lab/shoot.mjs fountain --size 1920x1080 --at <seconds> --out <file>` at 0.5, 3, 5.2 and 9 s (one run per time). Check that the shader compiles (no "fountain:" console error), the uplights behind the jets, and the reflections. Repeat at a tall size such as 600x1080.
- Measure GPU time at 0.5 s and 9 s before and after, then once with the mist draw removed to size that follow-up.
