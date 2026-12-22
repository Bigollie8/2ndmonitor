# ferrofluid

Nothing here was compiled on a graphics card or looked at: this session could not draw. Line numbers are those of `main.js` after the change.

**Audit claims:** the governor scales resolution only, 4x MSAA never drops, and the 152x432 disc (131k triangles) is ungoverned. **All confirmed** (131,328 triangles, 66,249 vertices).

**Changes**
- `Q_MSAA=[4,4,2,2,0]` (L1216) and `postSamples(Q_MSAA[gov.level])` (L1239). It keeps 2x at level 3, like `circuit` and `pixelled`, because this picture is mostly bright-edged silhouettes and its shader compresses each sample to suit MSAA.
- `discMesh(nr,ns)` now takes its density (L1193). A second mesh of 112x320 (71,680 triangles, 45% fewer) is built at start-up (L1221) and drawn at level 2 and above (L1249).

**Full quality is unchanged:** level 0 asks for the existing 4 samples and draws the same 152x432 mesh from the same generator. Level 1 also draws the full mesh.

**Lower levels:** the fragment shader recomputes height and normals per pixel, so shading does not depend on the mesh; only silhouettes and spike tips do. Expect slightly blunter tips, most likely on the fine needles at the rim. 320 segments matches the dish, so the join with the rim stays round.

**Cost:** about 1.3 MB more GPU memory and a little more start-up time. Building the mesh on first use was rejected because it would cause a hitch exactly when the machine is struggling.

**To confirm**
- Level 0 should match: `node scripts/viz-lab/shoot.mjs ferrofluid --size 1920x1080 --at <seconds> --out <file>` at 3, 5.2 and 9 s (one run per time).
- Force levels 1 and 2 at 5 to 9 s and compare spike tips, rim needles and any shimmer during a snare twist. If tips look blunt, raise the low mesh towards 128x360.
- Measure GPU time at level 2 with each mesh, preferably on integrated graphics; the saving is unmeasured.
