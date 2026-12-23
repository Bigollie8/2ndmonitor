# fireplace

Nothing here was compiled on a graphics card or looked at: this session could not draw. Line numbers are those of `main.js` after the change.

**Audit claim:** a 19 KB spark buffer is uploaded every frame even when few sparks are alive. **Confirmed** (600 x 32 bytes = 19,200). Dead sparks were already clipped in the vertex shader, so they cost upload and vertex work, not pixels. MSAA and flame sheets were already governed.

**Change (L2241-2261):** living sparks are packed to the front of the upload array in pool order; only that part is uploaded and only that many are drawn. With none alive the upload and draw are skipped. That guard matters: `bufferSubData` treats a length of 0 as "everything".

**Full quality is unchanged:** the shader reads only the spark's own data, not its index, and discarded dead sparks were off-screen already. Drawing order is kept, and the blend is purely additive for sparks (they write alpha 0). The pool, its motion and the 2D fallback are untouched.

**Lower levels:** same picture as before.

**Rejected:** packing the pool itself, because spark turbulence uses the pool index and motion would change.

**To confirm**
- `node scripts/viz-lab/shoot.mjs fireplace --size 1920x1080 --at <seconds> --out <file>` at 0.5, 3, 5.2 and 9 s (one run per time): sparks at the drop, almost none before 1 s, no WebGL error. The lab seeds `Math.random`, so before and after should match.
- The saving is processor and transfer time, and small; look for it in a CPU profile, not GPU time.
