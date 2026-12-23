> **Before you render anything:** see the note at the top of `scripts/viz-lab/LAB.md`. Captures go through `shoot.mjs` only (it queues for a graphics slot); do not launch your own browser.

# The viz kit: a builder's guide

`kit.js` (next to this file) is a set of copy-in WebGL2 building blocks for visualizer bundles.
A bundle is one `main.js` that cannot import anything, so you **paste** the blocks you need.
`bundles/polyhedra/main.js` is the worked example: read it once before you start. It is built
from these blocks and shows the whole shape of a 3D bundle, fallback included.

Every block in `kit.js` sits between `//// KIT:name` and `//// /KIT:name`. Copy whole blocks, in
the order they appear in the file, and keep the marker lines so the next person can see what is
kit and what is yours. Out of `KIT:mesh` take only the builders you use (plus `meshMake`).

Every block was run in real Chrome before you got it: all 17 mesh builders checked for winding,
unit normals and index range; every GLSL function compiled and called; the post chain, both
particle systems and the governor drawn with zero WebGL errors.

## The skeleton

```js
// 1. KIT:context goes first. It takes the WebGL2 context (or leaves gl = null).
// 2. Then the other kit blocks you need.
// 3. Then your code:

var envBass = envNew(0.04, 0.30), kick = beatNew(), idle = idleNew();   // audio state
var cam = camNew(34, 0.1, 100), gov = govNew({ budgetMs: 9 });
var POST = { exposure: 1, bloom: 0.6, threshold: 1, knee: 0.6, radius: 1,
             vignette: 0.35, grain: 0.03, aberration: 0, saturation: 1, time: 0 };
var G = null, glFailed = false, builtGen = -1, T = 0;

function stepAudio(f, dt) {            // shared by BOTH renderers
  envStep(envBass, f.bands.bass, dt);
  beatStep(kick, f.onset.kick, dt, 0.3);
  idleStep(idle, f.level, dt);
  audSpectrum(f, dt, 0.025, 0.2);
  T += dt;
}

function buildGL() {                   // programs, meshes, targets. Runs once.
  postInit({ samples: 4, levels: 5 });
  return { prog: glProgram(VS, FS, 'my thing'), mesh: glMesh(meshIcosphere(1, 3)) };
}

function drawGL(f, dt) {
  if (builtGen !== glGen) {            // first frame, or the context came back
    try { G = buildGL(); builtGen = glGen; }
    catch (e) { if (gl.isContextLost()) return; glFailed = true; console.error('myviz: ' + e.message); return; }
  }
  colTheme(f.theme);
  govBegin(gov);
  postResize(Math.round(glW * gov.scale), Math.round(glH * gov.scale));
  camOrbit(cam, T * 0.1, 0.3, camFit(cam, 3, 1.5, glW / glH));
  camUpdate(cam, glW / glH);
  audTexUpdate(f);
  postBegin();
  gl.clearColor(0, 0, 0, 1); gl.clearDepth(1); gl.depthMask(true);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.DEPTH_TEST); gl.enable(gl.CULL_FACE);
  // ... gl.useProgram, uniforms, glDraw(G.mesh) ...
  POST.time = T;
  postEnd(POST);
  govEnd(gov, dt);
}

function draw2d(f, dt) {               // the fallback. The node tests run ONLY this.
  var ctx = fallbackCtx(f); if (!ctx) return;
  var w = f.size.width, h = f.size.height; if (!(w > 0 && h > 0)) return;
  // ... a simple, decent, dt-correct picture of the same idea ...
}

viz.on('frame', function (f) {
  if (!f || !f.size) return;
  var dt = f.dt; if (!(dt > 0)) dt = 0.016; else if (dt > 0.25) dt = 0.25;
  stepAudio(f, dt);
  if (gl && !glFailed) { if (glFrame()) drawGL(f, dt); if (!glFailed) return; }
  draw2d(f, dt);
});
```

Put all audio and motion state in one `stepAudio` that both renderers share. Then the fallback
moves exactly like the real thing, and the dt maths is tested by the node tests.

## The blocks

| block | what you get | needs |
|---|---|---|
| `context` | `gl` (or null), `glFrame()`, `glW`/`glH`, `glLost`, `glGen`, `glCaps` | |
| `program` | `glProgram(vs, fs, label)` with readable errors and a `u` map of uniforms; `GLSL_FULLSCREEN_VS`, `glDrawFullscreen()` | context |
| `buffers` | `glMesh`, `glInstances`, `glDraw(mesh, count)`, `glDataTex`, `glBindTex` | context |
| `math` | `m4*` matrices, `v3*` vectors, `clamp01`, `lerp`, `smooth01` | |
| `camera` | `camNew`, `camOrbit`, `camDolly`, `camFit`, `camUpdate`, `GLSL_RAY_VS` | math |
| `mesh` | box, plane, UV sphere, icosphere, torus, cylinder, lathe, extrude, tube, the five regular solids, `meshFacet`, `meshFlat`, `meshMerge`, `meshTransform`, `meshNormals` | |
| `glsl-noise` | `GLSL_NOISE`: hashes, value and gradient noise, fbm, curl | |
| `glsl-light` | `GLSL_LIGHT`: `flatNormal`, `edgeLine`, `pbrDirect`, `blinnPhong`, `fresnel`, `rimLight`, `envStudio`, `fogExp2`, `hemiAO`, `blobShadow`; `envUniforms()` | |
| `glsl-sdf` | `GLSL_SDF` shapes and blends, `GLSL_SDF_MARCH`: `sdMarch`, `sdNormal`, `sdShadow`, `sdAO` | |
| `post` | HDR scene target with MSAA, bloom, tone mapping, vignette, grain: `postInit`, `postResize`, `postBegin`, `postEnd`, `postSamples`; also `rtNew`/`rtResize`/`rtBind` for your own targets | context, program |
| `particles` | stateless GPU points (`partNew`, `partDraw`, `GLSL_PART_*`) and a simulated set with transform feedback (`simNew`, `simStep`, `simDraw`) | context, program |
| `colour` | `colTheme(f.theme)` → linear `colT.*`; `colMix`, `colScale`, `colSat`, `colLift`, `colCap`, `colRamp` | (ramp: buffers) |
| `audio` | `expK`, `envNew`/`envStep`, `springNew`/`springStep`/`springKick`, `beatNew`/`beatStep`, `idleNew`/`idleStep`, `audSpectrum`, `audTexUpdate`, `GLSL_AUDIO` | (textures: buffers) |
| `governor` | `govNew`, `govBegin`, `govEnd` → `gov.scale`, `gov.level` | context |
| `fallback2d` | `fallbackCtx(f)`: a 2D context even after WebGL took the canvas and failed | |

Each block's header comment in `kit.js` has the details and a usage example. The notes below
are the things that are not obvious from the code.

**Shaders.** GLSL is `#version 300 es`. Chunks are JS strings: build a shader as an array of
lines joined with `'\n'`, with `GLSL_LIGHT` or `GLSL_NOISE` dropped in as one element (see
`FS_SHARD` in polyhedra). Bind attributes by `layout(location = N)`: 0 position, 1 normal, 2 uv,
3 bary, 4 to 7 per-instance data. That is what `glMesh` and `glInstances` assume.

**Hard edges for free.** `flatNormal(worldPos)` gives a facet normal from screen derivatives.
No normals in the mesh, and it stays right when the vertex shader deforms the model. Flip it
toward the viewer (`if (dot(N, V) < 0.0) N = -N;`). `meshFacet` and `meshFlat` add `bary`, and
`edgeLine(bary, px)` turns it into a crisp anti-aliased outline.

**Instancing.** Give each instance random constants (radius, phase, axis, seed) once, and compute
its position in the vertex shader from a few uniforms you advance with `dt`. The CPU then does
no per-instance work at all. Polyhedra's 480 shards and 12,000 dust points cost 0.08 ms of
JavaScript a frame.

**Reading audio in a shader.** `audTexUpdate(f)` uploads the smoothed spectrum (64 wide) and the
waveform (1024 wide). Add `GLSL_AUDIO` and call `spec(x)` / `wave(x)`, in vertex shaders too.

**Lighting that looks expensive.** Shade in linear HDR. Reflect `envStudio()` for a studio look
with no textures. Light the scene from the thing that pulses (a point light at the subject, with
`pbrDirect`) so a kick is seen everywhere at once. Add `fogExp2` toward the background colour for
depth. Emissive parts should be 2 to 6 times brighter than 1.0, and thin: the bloom spreads them.

**Colour.** Call `colTheme(f.theme)` every frame and build every colour from `colT.*`. The node
tests send a theme with no `palette`, and album palettes can be dark or grey: tell things apart
by brightness as well as hue. Do not multiply every colour up to white when the music is loud.
Keep the hue and let the bloom carry the energy.

**Ray-marching.** Full-screen pass with `GLSL_RAY_VS`, pass `uCamPos` and `uInvViewProj`, write
`float map(vec3 p)` between `GLSL_SDF` and `GLSL_SDF_MARCH`. Keep to about 48 steps, no noise
inside `map()`, and let the governor's `scale` shrink the pass.

## Traps

1. **Black screenshots.** The context must be created with `preserveDrawingBuffer: true`
   (`KIT:context` does it). Without it previews and captures are black.
2. **The fake context.** The node tests hand back a recording stub for any context type, where
   every property looks like a function. Only
   `typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext` tells
   a real one. `KIT:context` does this. Never test `if (gl)` on a raw `getContext` result.
3. **`f.ctx` is null once you take WebGL.** A canvas has one context type for life. Take WebGL2
   at the top of `main.js`, before the first frame. If WebGL2 is not available, nothing was
   taken and `f.ctx` works. If set-up fails later (a shader that will not compile on some
   driver), `f.ctx` is null: `fallbackCtx(f)` gives you an overlay canvas instead. So always wrap
   the build in try/catch and always draw the fallback through `fallbackCtx(f)`.
4. **Sizes.** `f.size` is CSS pixels when the manifest has `"hidpi": true`. For WebGL use
   `glW`/`glH` (the drawing buffer, set by `glFrame()`), never `f.size`. In the 2D fallback use
   `f.size`: the host has already scaled the context. Old harnesses send no `pixelSize`, `dpr`,
   `reducedMotion` or `theme.palette` at all, so never read them without a default. Add
   `"hidpi": true` for any WebGL bundle: thin lines need the real resolution.
5. **Tile shapes.** Usually a 3:1 strip, sometimes 16:9, sometimes tall, sometimes 4K. Never
   hard-code a camera distance: use `camFit(cam, halfWidth, halfHeight, aspect)`. Lay the scene
   out wide (a ring, a row, a horizon) so a strip is full, and raise the camera on tall tiles.
6. **`dom`-surface bundles** (`"surface": "dom"`) build elements under `viz.root`; the canvas is
   hidden and `f.ctx` is not used. To use WebGL from one, create your own `<canvas>` under
   `viz.root`, and change the first line of `KIT:context` from `viz.canvas` to that canvas.
7. **Context loss.** GL calls on a lost context do nothing and do not throw. `glFrame()` returns
   false while it is lost. The host replaces the whole frame when it happens, so you will usually
   just be reloaded; if the context does come back, `glGen` changes and the skeleton rebuilds.
8. **Float targets.** `EXT_color_buffer_float` is not everywhere. `rtResize` steps down to 8-bit
   and then drops MSAA by itself; `postEnd` lowers the bloom threshold when `post.scene.hdr` is
   false. Do not assume values above 1.0 survive.
9. **Blend and depth state leaks.** `postEnd` leaves depth test, culling and blending off and
   depth writes on. Set the state you need at the start of every pass.
10. **Kicks are quieter than you think.** `f.onset.kick` often peaks near 0.5. Use `beatStep`
    (a rising-edge trigger) and not `onset.kick > 0.8`.
11. **Do not let loudness flatten the picture.** A loud spectrum has every bin high. Subtract part
    of the average so the peaks still stand out (polyhedra's `uMean`), or everything maxes out.

## Performance rules

- Budget: 60 fps at 1920x1080 on integrated graphics, for hours, next to a game. On the lab's
  fast card (RTX 5070 Ti) polyhedra takes 1.5 to 2 ms a frame at 1920x1080. Aim for under 3 ms there.
- No allocation inside the frame callback: no array or object literals, no closures, no
  `new`, no string building. Make scratch arrays once at the top. Uniforms take existing
  `Float32Array`s (`gl.uniform3fv(u.uCol, colT.accent)`).
- Use the governor. Pass `glW * gov.scale` to `postResize`, and index particle counts, instance
  counts, MSAA and ray-march steps by `gov.level` (see `Q_SHARDS`, `Q_DUST`, `Q_MSAA`).
- Cap the internal height at 1440 lines: `Math.min(1, 1440 / glH) * gov.scale`.
- Per-pixel cost is what hurts: keep full-screen shaders short, keep noise out of loops, prefer
  geometry and instancing to ray-marching when both would work.
- Everything that moves is multiplied by `dt`. Smoothing uses `expK(dt, tau)`, never a fixed
  `* 0.9`. Springs use `springStep`.
- Honour `f.reducedMotion`: no strobe, no shake, no fast travel. Slew-limit flashes (polyhedra's
  `S.flash`) and halve camera speeds. Add `"tags": ["flashing"]` to the manifest if large areas
  can still flash three times a second.

## Before you hand off

1. `node scripts/viz-lab/shoot.mjs <id> --label after`: `ok` is true, `realWebGL2` is true,
   `glErrors` is 0, `consoleErrors` is empty. Look at the sheet: the four columns differ
   clearly, silence looks calm and intentional, nothing is cropped in wide or tall.
2. Run it again with `--theme dark` and `--theme vivid`, and once with
   `--reduced-motion --dpr 2`.
3. Look at the fallback: copy the bundle to your scratch folder, change
   `g = c.getContext('webgl2', {` to `g = null && c.getContext('webgl2', {`, and shoot it with
   `--from <folder>`. `realWebGL2` should be false and the picture should still be decent.
4. `cd app && npx tsx --test --test-name-pattern "bundle <id>:" src/sandbox/bundles.test.ts`
   passes (it runs the fallback: 0x0 size, `track: null`, `playback: null`).
5. `main.js` is under 256 KB, the manifest version is bumped, the README says what reacts to
   what, any old `viz.settings` keys still work.
6. `frameMs.median` from the lab is in your handoff file, with the theme and size you measured.
