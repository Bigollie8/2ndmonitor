# circuit

Nothing here was compiled on a graphics card or looked at: this session could not draw. Line numbers are those of `main.js` after the change.

**Audit claim:** the mirror's mipmaps are regenerated every frame even with the mirror off at level 3. **Confirmed**, with a catch: the board shader still samples those mips at every level (L1609). Simply skipping them would freeze an old reflection on the board.

**Change:** at level 3 and above the black mips are generated once per mirror texture, then skipped (`mirrorBlank`, L1973 and L2374-2379). The flag is cleared whenever the mirror is drawn, and a rebuilt texture (resize, level change, lost context) is a new object, so its mips are made again.

**Full quality is unchanged:** below level 3 the condition is always true, so the same calls run as before.

**Lower levels:** at 3 and 4 the picture is also identical: level 0 of the texture is still cleared to black each frame and every mip is already black. Only the repeated work goes.

**Rejected:** skipping the clear as well (tiny saving, more state to reason about); the light map's mipmaps, which change every frame.

**To confirm**
- Level 0: `node scripts/viz-lab/shoot.mjs circuit --size 1920x1080 --at <seconds> --out <file>` at 3, 5.2 and 9 s (one run per time).
- Step `gov.level` 2, 3, 4, 3, 2 while running: no ghost reflection at 3 or 4, and it returns at 2. Resize the tile while at level 3.
- Measure GPU time at level 3; the saving should be small.
