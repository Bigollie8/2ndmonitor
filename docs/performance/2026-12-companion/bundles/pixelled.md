# pixelled

Nothing here was compiled on a graphics card or looked at: this session could not draw. Line numbers are those of `main.js` after the change.

**Audit claim:** `freeMesh` deletes the vertex array but not its buffers, leaking on each grid change. **Confirmed.** The case and glass meshes were affected; the three grid textures were already deleted.

**Change (L1810-1821):** `freeMesh` reads the index buffer and attribute buffers 0 to 3 back from the vertex array, then deletes the array and those buffers. The pasted kit is untouched.

**Full quality is unchanged:** only meshes about to be replaced are freed. `glMesh` creates new buffers for every mesh and neither mesh uses `glInstances`, so no live mesh shares them. After a lost context `G.body` and `G.glass` start as null, so stale objects are never touched. The WebGL state left behind is the same as after `glMesh`.

**Lower levels:** no change.

**Rejected:** temporarily replacing `gl.createBuffer` to record buffers, as `fireplace` does; reading them back is simpler. The query runs only on a grid change, not per frame.

**To confirm**
- `node scripts/viz-lab/shoot.mjs pixelled --size 1920x1080 --at <seconds> --out <file>` at 3, 5.2 and 9 s (one run per time).
- Resize across several grid layouts and check the case and glass still draw, with no WebGL error; count `createBuffer` minus `deleteBuffer` calls, which should stay flat.
