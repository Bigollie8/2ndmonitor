// Shader Lab 2: a Shadertoy-compatible GLSL host, and twelve original shaders.
//
// THE CONTRACT (unchanged since 1.0). A shader is
//   void mainImage(out vec4 fragColor, in vec2 fragCoord)
// with the standard uniforms (iResolution, iTime, iTimeDelta, iFrame, iMouse,
// iDate, iSampleRate) and iChannel0 as the standard 512x2 AUDIO texture:
// row 0 = FFT (the host's 64 log-spaced bins, smoothly interpolated to 512),
// row 1 = raw waveform. Most audio-reactive shaders port by paste.
//
// OPTIONAL EXTRAS, declared for every shader and never required:
//   iAccent, iAccent2, iPalette[5]   the album colours (display values)
//   iBass iMid iTreble iLevel        smoothed bands, 0..1
//   iKick iSnare iHat                hit envelopes, 0..1
//   iReduced                         1 when the user asked for less motion
//
// TO ADD A SHADER append { name, src } to SHADERS. Without a `look` it is drawn
// exactly as written, like on any Shadertoy page. The built-ins set `look`, which
// means they output LINEAR HDR light and get bloom, tone mapping, vignette and
// dither from the shared finishing pass; they also start with LIB (below).
//
// Click the surface for the next shader, its left third for the previous one.
// The choice persists in viz.settings under "shader".
//
// Licence note (deliberate): everything below is authored for this bundle.
// Shadertoy's site default is CC BY-NC-SA: ship only original or permissively
// licensed shaders here.

//// KIT:context
// A REAL WebGL2 context, or null. Needs: nothing.
// Put this at the very top of main.js: the context must be taken before the
// first frame, because the host grabs a 2D context lazily on frame one and a
// canvas can only ever have one kind.
//   gl      the context, or null -> draw your Canvas 2D fallback with f.ctx
//   glLost  true while the context is lost (skip drawing)
//   glGen   bumps when a lost context comes back: rebuild every GPU object
//   glCaps  what this GPU can do (hdr = float render targets)
// Traps handled here:
//   - preserveDrawingBuffer:true, or previews and screenshots capture black;
//   - instanceof against the real constructor, because the node test harness
//     hands back a recording stub for ANY context type;
//   - antialias:false and depth:false on the canvas itself: the scene is drawn
//     into an off-screen target (KIT:post) that owns depth and anti-aliasing.
var gl = null;
var glLost = false;
var glGen = 0;
var glW = 0, glH = 0;
var glCaps = { hdr: false, timer: null, maxSamples: 0, renderer: '' };
// Extensions belong to one life of the context: a restored context starts with
// none enabled, so this runs at start-up AND after every restore, before any
// render target or timer query is made again.
function glReadCaps() {
  glCaps.hdr = !!gl.getExtension('EXT_color_buffer_float');
  gl.getExtension('OES_texture_float_linear');
  glCaps.timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  glCaps.maxSamples = gl.getParameter(gl.MAX_SAMPLES) | 0;
}
(function () {
  var c = viz.canvas, g = null;
  try {
    g = c.getContext('webgl2', {
      alpha: false, antialias: false, depth: false, stencil: false,
      premultipliedAlpha: false, preserveDrawingBuffer: true
    });
  } catch (e) { g = null; }
  if (typeof WebGL2RenderingContext === 'undefined' || !(g instanceof WebGL2RenderingContext)) g = null;
  if (!g) return;
  gl = g;
  glReadCaps();
  if (typeof c.addEventListener === 'function') {
    c.addEventListener('webglcontextlost', function (ev) { ev.preventDefault(); glLost = true; });
    c.addEventListener('webglcontextrestored', function () { glReadCaps(); glLost = false; glGen++; });
  }
})();

// Call first thing in every WebGL frame. The host has already resized the
// canvas (size * dpr), so the drawing buffer is the truth: use glW/glH for
// viewports, never f.size (CSS pixels when the manifest says hidpi).
// Returns false when there is nothing to draw (0x0 tile, lost context).
function glFrame() {
  if (!gl || glLost || gl.isContextLost()) return false;   // the event arrives later than the loss
  glW = gl.drawingBufferWidth | 0;
  glH = gl.drawingBufferHeight | 0;
  return glW > 0 && glH > 0;
}
//// /KIT:context

//// KIT:program
// Compile and link with readable errors. Needs: context.
// glProgram(vs, fs, label, tfVaryings?) -> { prog, u }
//   u.<name> is the location of every active uniform (arrays without "[0]").
//   A uniform the compiler optimised away is simply undefined, and
//   gl.uniform*(undefined, ...) is a silent no-op, so no guards are needed.
// Attributes are bound with "layout(location = N)" in the shader, so one
// vertex array works with any program. The kit convention:
//   0 position   1 normal   2 uv   3 bary/extra   4..7 per-instance data
// Wrap your whole GL set-up in try/catch: a shader that fails on some odd
// driver should drop you to the 2D fallback (see KIT:fallback2d), not to black.
function glShader(type, src, label) {
  var s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    var log = String(gl.getShaderInfoLog(s) || 'unknown error');
    gl.deleteShader(s);
    // Quote the offending source line: "ERROR: 0:37: ..." -> line 37.
    var m = /ERROR:\s*\d+:(\d+)/.exec(log), ctxLine = '';
    if (m) {
      var lines = src.split('\n'), n = parseInt(m[1], 10);
      if (lines[n - 1] !== undefined) ctxLine = '\n  line ' + n + ': ' + lines[n - 1].trim();
    }
    throw new Error((label || 'shader') + (type === gl.VERTEX_SHADER ? ' (vertex)' : ' (fragment)') + ': ' + log.trim() + ctxLine);
  }
  return s;
}

function glProgram(vsSrc, fsSrc, label, tfVaryings) {
  var vs = glShader(gl.VERTEX_SHADER, vsSrc, label);
  var fs = glShader(gl.FRAGMENT_SHADER, fsSrc, label);
  var p = gl.createProgram();
  gl.attachShader(p, vs);
  gl.attachShader(p, fs);
  if (tfVaryings) gl.transformFeedbackVaryings(p, tfVaryings, gl.INTERLEAVED_ATTRIBS);
  gl.linkProgram(p);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    var log = String(gl.getProgramInfoLog(p) || 'unknown error');
    gl.deleteProgram(p);
    throw new Error((label || 'program') + ' (link): ' + log.trim());
  }
  var u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (var i = 0; i < n; i++) {
    var info = gl.getActiveUniform(p, i);
    if (!info) continue;
    var name = info.name.replace(/\[0\]$/, '');
    u[name] = gl.getUniformLocation(p, info.name);
  }
  return { prog: p, u: u };
}

// A full-screen triangle with no buffers at all: bind glEmptyVao() and call
// gl.drawArrays(gl.TRIANGLES, 0, 3). vUv runs 0..1 across the target.
var GLSL_FULLSCREEN_VS = [
  '#version 300 es',
  'out vec2 vUv;',
  'void main(){',
  '  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));',
  '  vUv = p;',
  '  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);',
  '}'
].join('\n');
var glEmptyVaoObj = null, glEmptyVaoGen = -1;
function glEmptyVao() {
  if (!glEmptyVaoObj || glEmptyVaoGen !== glGen) { glEmptyVaoObj = gl.createVertexArray(); glEmptyVaoGen = glGen; }
  return glEmptyVaoObj;
}
function glDrawFullscreen() {
  gl.bindVertexArray(glEmptyVao());
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}
//// /KIT:program

//// KIT:colour
// Theme colours as LINEAR rgb, with safe derived shades. Needs: nothing
// (colRamp needs context + buffers).
// Call colTheme(f.theme) once per frame, then read colT.*: Float32Array(3)
// each, linear, ready for gl.uniform3fv. The theme follows the album cover and
// cross-fades for about a second on a song change, so never cache the strings
// yourself: colTheme() re-parses only when one changed (colT.changed).
//   colT.accent, colT.accent2     the two main colours, lifted if too dark to see
//   colT.main .. colT.highlight   the palette's four colours (derived if absent)
//   colT.bg                       near-black background, capped so it stays dark
//   colT.hot                      a near-white tint of the accent for the hottest pixels
// Rules: never hard-code a hue. Build everything from these with colMix,
// colScale and colSat. Dark and near-grey palettes are real: tell things apart
// by BRIGHTNESS as well as hue, and give emissive things an HDR multiplier
// instead of assuming the colour itself is bright.
function colLin(c) { return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }
function colHexDigit(code) {
  return code >= 48 && code <= 57 ? code - 48 : code >= 97 && code <= 102 ? code - 87 : code >= 65 && code <= 70 ? code - 55 : -1;
}
// '#rgb', '#rrggbb' or '#rrggbbaa' -> linear rgb in out[0..2]. Leaves `out`
// untouched (and returns false) for anything else.
function colHex(hex, out) {
  if (typeof hex !== 'string' || hex.charCodeAt(0) !== 35) return false;
  var n = hex.length, r, g, b;
  if (n === 4) {
    r = colHexDigit(hex.charCodeAt(1)) * 17; g = colHexDigit(hex.charCodeAt(2)) * 17; b = colHexDigit(hex.charCodeAt(3)) * 17;
  } else if (n === 7 || n === 9) {
    r = colHexDigit(hex.charCodeAt(1)) * 16 + colHexDigit(hex.charCodeAt(2));
    g = colHexDigit(hex.charCodeAt(3)) * 16 + colHexDigit(hex.charCodeAt(4));
    b = colHexDigit(hex.charCodeAt(5)) * 16 + colHexDigit(hex.charCodeAt(6));
  } else return false;
  if (r < 0 || g < 0 || b < 0) return false;
  out[0] = colLin(r / 255); out[1] = colLin(g / 255); out[2] = colLin(b / 255);
  return true;
}
function colLuma(c) { return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; }
function colMix(o, a, b, t) { o[0] = a[0] + (b[0] - a[0]) * t; o[1] = a[1] + (b[1] - a[1]) * t; o[2] = a[2] + (b[2] - a[2]) * t; return o; }
function colScale(o, a, k) { o[0] = a[0] * k; o[1] = a[1] * k; o[2] = a[2] * k; return o; }
// s = 0 grey, 1 unchanged, > 1 more vivid.
function colSat(o, a, s) {
  var l = colLuma(a);
  o[0] = Math.max(0, l + (a[0] - l) * s); o[1] = Math.max(0, l + (a[1] - l) * s); o[2] = Math.max(0, l + (a[2] - l) * s);
  return o;
}
// Raise a colour to at least `minLuma` (linear) keeping its hue: for colours
// that must be VISIBLE on a dark tile. A pure black input becomes grey.
function colLift(c, minLuma) {
  var l = colLuma(c);
  if (l >= minLuma) return c;
  if (l < 1e-4) { c[0] = c[1] = c[2] = minLuma; return c; }
  var k = minLuma / l;
  c[0] *= k; c[1] *= k; c[2] *= k;
  // A saturated dark blue cannot reach the target by scaling alone: add grey.
  var m = Math.max(c[0], c[1], c[2]);
  if (m > 1) { var t = (m - 1) / (m - minLuma + 1e-6); c[0] += (minLuma - c[0]) * t; c[1] += (minLuma - c[1]) * t; c[2] += (minLuma - c[2]) * t; }
  return c;
}
// Lower a colour to at most `maxLuma`: for backgrounds that must stay dark.
function colCap(c, maxLuma) {
  var l = colLuma(c);
  if (l > maxLuma) { var k = maxLuma / l; c[0] *= k; c[1] *= k; c[2] *= k; }
  return c;
}
var colWhite = [1, 1, 1];
var colT = {
  accent: new Float32Array(3), accent2: new Float32Array(3),
  main: new Float32Array(3), contrast: new Float32Array(3), support: new Float32Array(3), highlight: new Float32Array(3),
  bg: new Float32Array(3), hot: new Float32Array(3),
  changed: true, k0: '', k1: '', k2: '', k3: '', k4: '', k5: '', k6: ''
};
function colTheme(theme) {
  var t = theme || {}, p = t.palette, has = p && p.length >= 5;
  var a = t.accent || '#7c8cdc', b = t.accent2 || '#dc7c8c';
  var p0 = has ? p[0] : '', p1 = has ? p[1] : '', p2 = has ? p[2] : '', p3 = has ? p[3] : '', p4 = has ? p[4] : '';
  colT.changed = !(a === colT.k0 && b === colT.k1 && p0 === colT.k2 && p1 === colT.k3 && p2 === colT.k4 && p3 === colT.k5 && p4 === colT.k6);
  if (!colT.changed) return colT;
  colT.k0 = a; colT.k1 = b; colT.k2 = p0; colT.k3 = p1; colT.k4 = p2; colT.k5 = p3; colT.k6 = p4;
  if (!colHex(a, colT.accent)) colHex('#7c8cdc', colT.accent);
  if (!colHex(b, colT.accent2)) colHex('#dc7c8c', colT.accent2);
  colLift(colT.accent, 0.1); colLift(colT.accent2, 0.1);
  if (!has || !colHex(p0, colT.main)) colT.main.set(colT.accent);
  if (!has || !colHex(p1, colT.contrast)) colT.contrast.set(colT.accent2);
  if (!has || !colHex(p2, colT.support)) colMix(colT.support, colT.accent, colT.accent2, 0.5);
  if (!has || !colHex(p3, colT.highlight)) { colMix(colT.highlight, colT.accent, colT.accent2, 0.25); colMix(colT.highlight, colT.highlight, colWhite, 0.45); }
  if (!has || !colHex(p4, colT.bg)) colScale(colT.bg, colT.accent, 0.05);
  colLift(colT.main, 0.08); colLift(colT.contrast, 0.08); colLift(colT.support, 0.05); colLift(colT.highlight, 0.2);
  colCap(colT.bg, 0.012);
  colMix(colT.hot, colT.accent, colWhite, 0.7);
  return colT;
}
// A 256-wide gradient texture from a list of linear colours, sampled in GLSL
// with texture(uRamp, vec2(t, 0.5)).rgb (comes back linear). Rebuild it only
// on frames where colT.changed is true.
var colRampBytes = new Uint8Array(256 * 4);
function colRamp(tex, stops) {
  if (!tex) tex = glDataTex(256, 1, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.LINEAR);
  var n = stops.length - 1;
  for (var i = 0; i < 256; i++) {
    var x = i / 255 * n, k = Math.min(n - 1, x | 0), f = x - k, a = stops[k], b = stops[k + 1];
    for (var c = 0; c < 3; c++) {
      var v = a[c] + (b[c] - a[c]) * f;
      v = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
      colRampBytes[i * 4 + c] = v <= 0 ? 0 : v >= 1 ? 255 : (v * 255 + 0.5) | 0;
    }
    colRampBytes[i * 4 + 3] = 255;
  }
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 1, gl.RGBA, gl.UNSIGNED_BYTE, colRampBytes);
  return tex;
}
//// /KIT:colour

//// KIT:audio
// Turning the frame's audio into motion that breathes. Needs: nothing
// (audTexUpdate needs context + buffers).
// The golden rule: NEVER use f.bands / f.onset / f.spectrum raw. Run them
// through an envelope (fast attack, slow release) so things swell and settle,
// and through dt so they behave the same at 15 and 144 fps.
//   expK(dt, tau)        fraction to move toward a target this frame, for a
//                        time constant tau in seconds:  x += (target - x) * expK(dt, 0.2)
//   envNew(attack, release) / envStep(env, value, dt)   attack/release follower
//   springNew(hz, damping) / springStep / springKick    overshoot and settle: a kick "lands"
//   beatNew(threshold) / beatStep(b, f.onset.kick, dt)  one clean trigger per hit + a decaying pulse
//   idleNew() / idleStep(idle, f.level, dt)             0 while music plays -> 1 in silence,
//                        to cross-fade into a calm idle animation
//   audSpectrum(f, dt, attack, release) -> audSpec      64 smoothed bins
//   audTexUpdate(f)      audSpec and the waveform as textures for shaders
// Typical time constants: bass body 0.04 / 0.30, mids 0.06 / 0.40, treble
// shimmer 0.02 / 0.18, overall level 0.15 / 0.8, spectrum bars 0.02 / 0.16.
function expK(dt, tau) { return tau <= 0 ? 1 : 1 - Math.exp(-dt / tau); }
function envNew(attack, release, v0) { return { v: v0 || 0, a: attack, r: release }; }
function envStep(e, x, dt) {
  if (!(x === x)) x = 0;                     // NaN guard
  e.v += (x - e.v) * expK(dt, x > e.v ? e.a : e.r);
  return e.v;
}
// A damped spring: damping 1 = no overshoot, 0.3 = bouncy. Stable at any dt.
function springNew(hz, damping, x0) { return { x: x0 || 0, v: 0, w: hz * Math.PI * 2, z: damping }; }
function springStep(s, target, dt) {
  var n = Math.ceil(dt * 240), h;
  if (n < 1) n = 1; else if (n > 60) n = 60;
  h = dt / n;
  for (var i = 0; i < n; i++) {
    s.v += (-2 * s.z * s.w * s.v - s.w * s.w * (s.x - target)) * h;
    s.x += s.v * h;
  }
  return s.x;
}
function springKick(s, impulse) { s.v += impulse * s.w; }
// The host's onset values are envelopes that jump on a hit and decay over
// about 150 ms. beatStep() turns one into: b.hit (true for exactly one frame
// per hit), b.strength (how hard), and b.pulse (jumps to the strength, then
// decays with `decay` seconds). Real kicks often peak near 0.5, so keep the
// threshold low; the rising-edge test is what stops double triggers.
function beatNew(threshold, minGap) {
  return { thr: threshold === undefined ? 0.28 : threshold, gap: minGap || 0.11, prev: 0, cool: 0, pulse: 0, strength: 0, hit: false, count: 0 };
}
function beatStep(b, x, dt, decay) {
  if (!(x === x)) x = 0;
  b.cool -= dt;
  b.hit = false;
  b.pulse *= Math.exp(-dt / (decay || 0.25));
  if (x >= b.thr && x > b.prev + 0.06 && b.cool <= 0) {
    b.hit = true; b.strength = x; b.cool = b.gap; b.count++;
    if (x > b.pulse) b.pulse = x;
  }
  b.prev = x;
  return b.hit;
}
function idleNew() { return { quiet: 0, v: 0 }; }
function idleStep(s, level, dt) {
  s.quiet = level > 0.025 ? 0 : s.quiet + dt;
  s.v += ((s.quiet > 1.2 ? 1 : 0) - s.v) * expK(dt, s.quiet > 1.2 ? 1.5 : 0.25);
  return s.v;
}
var audSpec = new Float32Array(64);
function audSpectrum(f, dt, attack, release) {
  var s = f.spectrum, n = s ? s.length : 0, ka = expK(dt, attack), kr = expK(dt, release);
  for (var i = 0; i < 64; i++) {
    var x = n === 64 ? s[i] : n > 0 ? s[Math.min(n - 1, (i * n / 64) | 0)] : 0;
    if (!(x === x)) x = 0;
    audSpec[i] += (x - audSpec[i]) * (x > audSpec[i] ? ka : kr);
  }
  return audSpec;
}
// Shader side: add GLSL_AUDIO to a vertex or fragment shader, bind audTex.spec
// and audTex.wave to two texture units and point uSpec / uWave at them.
//   spec(x)  smoothed spectrum at x in 0..1 (0 = bass)   wave(x)  waveform -1..1
var GLSL_AUDIO = [
  'uniform sampler2D uSpec;',
  'uniform sampler2D uWave;',
  'float spec(float x){ return texture(uSpec, vec2(x, 0.5)).r; }',
  'float wave(float x){ return texture(uWave, vec2(x, 0.5)).r * 2.0 - 1.0; }',
  ''
].join('\n');
var audTex = { spec: null, wave: null, gen: -1, bytes: new Uint8Array(64), flat: new Uint8Array(1024).fill(128) };
function audTexUpdate(f) {
  if (audTex.gen !== glGen) {
    audTex.spec = glDataTex(64, 1, gl.R8, gl.RED, gl.UNSIGNED_BYTE, gl.LINEAR);
    audTex.wave = glDataTex(1024, 1, gl.R8, gl.RED, gl.UNSIGNED_BYTE, gl.LINEAR);
    audTex.gen = glGen;
  }
  for (var i = 0; i < 64; i++) { var v = audSpec[i]; audTex.bytes[i] = v <= 0 ? 0 : v >= 1 ? 255 : (v * 255 + 0.5) | 0; }
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.bindTexture(gl.TEXTURE_2D, audTex.spec);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 64, 1, gl.RED, gl.UNSIGNED_BYTE, audTex.bytes);
  var w = f.waveform;
  gl.bindTexture(gl.TEXTURE_2D, audTex.wave);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 1024, 1, gl.RED, gl.UNSIGNED_BYTE, (w && w.length === 1024 && (w instanceof Uint8Array || w instanceof Uint8ClampedArray)) ? w : audTex.flat);
}
//// /KIT:audio

//// KIT:governor
// Watches what a frame really costs and lowers quality before it stutters.
// Needs: context.
//   var gov = govNew({ budgetMs: 9 });
//   each frame:  govBegin(gov);  ...draw everything...  govEnd(gov, dt);
//   read:  gov.scale  internal resolution factor (1 -> 0.5): pass
//                     glW * gov.scale to postResize()
//          gov.level  0 (full) .. 4: pick particle counts, MSAA and ray-march
//                     steps from it, e.g. COUNTS[gov.level]
// With the GPU timer extension it measures true GPU time, so a host that caps
// the frame rate on purpose (Battery mode, 30 fps) is not mistaken for a slow
// GPU. Without it, it falls back to frame-time probing: lower one step, and
// if that did not make frames arrive any sooner, put it back and stop trying
// for a while. It drops quality fast and restores it slowly, so it never
// "pumps". budgetMs is GPU time for YOUR drawing: 9 ms leaves room in a 16.7 ms
// frame for the rest of the dashboard.
// host hint v1: the host may set viz.perf = { budgetMs, minLevel }. budgetMs > 0
// tightens the budget (it never loosens yours); minLevel is the best quality
// step allowed. The governor answers in viz.stats = { gpuMs, level, scale }.
function govNew(o) {
  o = o || {};
  return {
    budget: o.budgetMs || 9, steps: o.steps || [1, 0.85, 0.72, 0.6, 0.5], step: 0, scale: 1, level: 0,
    ms: 0, n: 0, q: null, gen: -1, state: 0,
    over: 0, under: 0, dtMs: 16.7, probe: 0, probeMs: 0, lock: 0, backoff: 20, upWait: 20, sinceUp: 1e9,
    cap: 0, floor: 0, stats: { gpuMs: 0, level: 0, scale: 1 }      // host hint: budget in force, best step allowed, report
  };
}
function govHost(g) {
  // Read what the host allows. No hint, or a nonsense one, changes nothing.
  var p = typeof viz !== 'undefined' && viz && viz.perf;
  var b = p ? p.budgetMs : 0, f = p ? p.minLevel : 0, last = g.steps.length - 1;
  g.cap = typeof b === 'number' && isFinite(b) && b > 0 ? Math.min(g.budget, b) : g.budget;
  g.floor = typeof f === 'number' && isFinite(f) && f > 0 ? Math.min(Math.ceil(f), last) : 0;
  if (g.step < g.floor) {
    var s = g.scale;
    govSet(g, g.floor);
    g.ms *= (g.scale * g.scale) / (s * s);
    g.probe = 0;                               // the step moved under the probe: its answer means nothing now
  }
}
function govReport(g) {
  var s = g.stats;
  s.gpuMs = glCaps.timer && g.n && isFinite(g.ms) ? g.ms : 0;
  s.level = g.level;
  s.scale = g.scale;
  if (typeof viz === 'undefined' || !viz) return;
  try { if (viz.stats !== s) viz.stats = s; } catch (e) { /* an older host: viz is frozen */ }
}
function govSet(g, step) {
  g.step = step < 0 ? 0 : step > g.steps.length - 1 ? g.steps.length - 1 : step;
  g.scale = g.steps[g.step];
  g.level = g.step;
  g.over = g.under = 0;
}
function govBegin(g) {
  var ext = glCaps.timer;
  if (g.gen !== glGen) {
    // First frame, or a new context: the old query died with the old one, and
    // so did its timings. Keep the quality step, measure again from nothing.
    g.gen = glGen; g.q = null; g.state = 0; g.ms = 0; g.n = 0;
    g.over = g.under = 0; g.probe = 0; g.dtMs = 16.7;
  }
  if (!ext || g.state !== 0) return;
  if (!g.q) g.q = gl.createQuery();
  gl.beginQuery(ext.TIME_ELAPSED_EXT, g.q);
  g.state = 1;
}
function govEnd(g, dt) {
  govTick(g, dt);
  if (g.floor > 0 && g.step <= g.floor) g.under = 0;               // held by the host: time served here does not count towards a step up
  govReport(g);
}
function govTick(g, dt) {
  var ext = glCaps.timer;
  if (ext && g.state === 1) { gl.endQuery(ext.TIME_ELAPSED_EXT); g.state = 2; }
  else if (ext && g.state === 2) {
    if (gl.getQueryParameter(g.q, gl.QUERY_RESULT_AVAILABLE)) {
      var disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT);
      if (!disjoint) {
        var ms = gl.getQueryParameter(g.q, gl.QUERY_RESULT) / 1e6;
        g.ms = g.n ? g.ms + (ms - g.ms) * 0.25 : ms;
        g.n++;
      }
      g.state = 0;
    }
  }
  govHost(g);
  if (dt > 0.2) return;                        // a stall (tab switch), not a slow frame
  g.sinceUp += dt;
  if (ext && g.n > 3) {
    // Measured GPU time.
    if (g.ms > g.cap) { g.over += dt; g.under = 0; } else if (g.ms < g.cap * 0.5) { g.under += dt; g.over = 0; } else { g.over = g.under = 0; }
    if (g.over > 0.5 && g.step < g.steps.length - 1) {
      var s0 = g.scale;
      if (g.sinceUp < 10) g.upWait = Math.min(g.upWait * 2, 320);   // we raised it too eagerly: wait longer next time
      govSet(g, g.step + 1);
      g.ms *= (g.scale * g.scale) / (s0 * s0);                       // expected saving, so one spike does not cascade
    } else if (g.under > g.upWait / 4 && g.step > g.floor) {
      var s1 = g.scale;
      govSet(g, g.step - 1);
      g.ms *= (g.scale * g.scale) / (s1 * s1);
      g.sinceUp = 0;
    }
    return;
  }
  // No timer: probe with frame time.
  g.dtMs += (dt * 1000 - g.dtMs) * 0.08;
  if (g.lock > 0) { g.lock -= dt; return; }
  if (g.probe > 0) {
    g.probe -= dt;
    if (g.probe <= 0) {
      if (g.dtMs > g.probeMs * 0.9) {          // lowering did not help: the host is pacing us
        govSet(g, Math.max(g.step - 1, g.floor));
        g.lock = g.backoff; g.backoff = Math.min(g.backoff * 2, 300);
      } else g.backoff = 20;
    }
    return;
  }
  if (g.dtMs > 21) { g.over += dt; g.under = 0; } else if (g.dtMs < 18) { g.under += dt; g.over = 0; }
  if (g.over > 1 && g.step < g.steps.length - 1) {
    if (g.sinceUp < 10) g.upWait = Math.min(g.upWait * 2, 320);
    g.probeMs = g.dtMs; g.probe = 1.5;
    govSet(g, g.step + 1);
  } else if (g.under > g.upWait && g.step > g.floor) {
    govSet(g, g.step - 1);
    g.sinceUp = 0;
  }
}
//// /KIT:governor

//// KIT:post
// An HDR scene target with anti-aliasing, a bloom chain, and one final pass
// that does exposure, tone mapping, vignette, grain and sRGB. Needs: context,
// program.
//   postInit({ samples: 4, levels: 5, depth: true });      // once, inside your try/catch
//   each frame:
//     postResize(w, h);     // INTERNAL size: glW/glH times the governor's scale
//     postBegin();          // scene target bound, viewport set: clear and draw your scene
//     postEnd(POST);        // bloom + final pass to the screen at glW x glH
//   var POST = { exposure: 1, bloom: 0.7, threshold: 1, knee: 0.6, radius: 1,
//                vignette: 0.3, grain: 0.03, aberration: 0, saturation: 1, time: 0 };
// The scene target is RGBA16F when the GPU allows it (post.scene.hdr), 8-bit
// otherwise; bloom then starts at a lower threshold automatically. MSAA
// (samples) is what keeps thin geometry and edges from crawling: use 4, and
// let the governor drop it to 0 on weak GPUs via postSamples().
// For the half-resolution option, pass half the size to postResize(): the
// final pass upscales with linear filtering and the grain hides the softness.
function rtNew(o) {
  o = o || {};
  return {
    w: 0, h: 0, fbo: null, tex: null, depth: null, msFbo: null, msColor: null,
    hdr: o.hdr !== false && glCaps.hdr, small: !!o.small, wantDepth: !!o.depth,
    samples: Math.min(o.samples | 0, glCaps.maxSamples), gen: -1
  };
}
function rtFree(rt) {
  if (rt.tex) gl.deleteTexture(rt.tex);
  if (rt.fbo) gl.deleteFramebuffer(rt.fbo);
  if (rt.msFbo) gl.deleteFramebuffer(rt.msFbo);
  if (rt.msColor) gl.deleteRenderbuffer(rt.msColor);
  if (rt.depth) gl.deleteRenderbuffer(rt.depth);
  rt.tex = rt.fbo = rt.msFbo = rt.msColor = rt.depth = null;
}
// Returns true when the target was (re)built.
function rtResize(rt, w, h) {
  w = Math.max(1, w | 0); h = Math.max(1, h | 0);
  if (rt.fbo && rt.w === w && rt.h === h && rt.gen === glGen) return false;
  if (rt.gen === glGen) rtFree(rt); else rt.tex = rt.fbo = rt.msFbo = rt.msColor = rt.depth = null;
  rt.w = w; rt.h = h; rt.gen = glGen;
  var fmt = !rt.hdr ? gl.RGBA8 : (rt.small ? gl.R11F_G11F_B10F : gl.RGBA16F), ok;
  rt.tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, rt.tex);
  gl.texStorage2D(gl.TEXTURE_2D, 1, fmt, w, h);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  rt.fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, rt.fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, rt.tex, 0);
  if (rt.samples > 1) {
    ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    rt.msFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, rt.msFbo);
    rt.msColor = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, rt.msColor);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, rt.samples, fmt, w, h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, rt.msColor);
    if (rt.wantDepth) {
      rt.depth = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, rt.depth);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, rt.samples, gl.DEPTH_COMPONENT24, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rt.depth);
    }
    ok = ok && gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  } else {
    if (rt.wantDepth) {
      rt.depth = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, rt.depth);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rt.depth);
    }
    ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  if (!ok) {
    // Step down once per failure: float -> 8-bit first, then drop MSAA.
    if (rt.hdr) rt.hdr = false; else if (rt.samples > 1) rt.samples = 0; else throw new Error('render target incomplete');
    rt.w = 0;
    return rtResize(rt, w, h);
  }
  return true;
}
function rtBind(rt) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, rt.msFbo || rt.fbo);
  gl.viewport(0, 0, rt.w, rt.h);
}
// After drawing into a multisampled target, copy it into its texture.
function rtResolve(rt) {
  if (!rt.msFbo) return;
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, rt.msFbo);
  gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, rt.fbo);
  gl.blitFramebuffer(0, 0, rt.w, rt.h, 0, 0, rt.w, rt.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
}

var GLSL_POST_DOWN = [
  '#version 300 es',
  'precision highp float;',
  'uniform sampler2D uTex;',
  'uniform vec2 uTexel;',
  'uniform vec4 uPre;',      // threshold, knee, 1 on the first pass, unused
  'in vec2 vUv;',
  'out vec4 o;',
  'float luma(vec3 c){ return dot(c, vec3(0.2126, 0.7152, 0.0722)); }',
  '#define T(x, y) min(texture(uTex, vUv + uTexel * vec2(x, y)).rgb, vec3(64.0))',
  'void main(){',
  '  vec3 a = T(-2.0, 2.0), b = T(0.0, 2.0), c = T(2.0, 2.0);',
  '  vec3 d = T(-2.0, 0.0), e = T(0.0, 0.0), f = T(2.0, 0.0);',
  '  vec3 g = T(-2.0, -2.0), h = T(0.0, -2.0), i = T(2.0, -2.0);',
  '  vec3 j = T(-1.0, 1.0), k = T(1.0, 1.0), l = T(-1.0, -1.0), m = T(1.0, -1.0);',
  '  vec3 col;',
  '  if (uPre.z > 0.5) {',
  // First pass: weight each 2x2 group by 1/(1+luma) so one white-hot pixel
  // cannot flicker the whole bloom ("fireflies"), then apply a soft threshold.
  '    vec3 g0 = (a + b + d + e) * 0.25, g1 = (b + c + e + f) * 0.25, g2 = (d + e + g + h) * 0.25, g3 = (e + f + h + i) * 0.25, g4 = (j + k + l + m) * 0.25;',
  '    float w0 = 0.125 / (1.0 + luma(g0)), w1 = 0.125 / (1.0 + luma(g1)), w2 = 0.125 / (1.0 + luma(g2)), w3 = 0.125 / (1.0 + luma(g3)), w4 = 0.5 / (1.0 + luma(g4));',
  '    col = (g0 * w0 + g1 * w1 + g2 * w2 + g3 * w3 + g4 * w4) / (w0 + w1 + w2 + w3 + w4);',
  '    float br = max(col.r, max(col.g, col.b));',
  '    float soft = clamp(br - uPre.x + uPre.y, 0.0, 2.0 * uPre.y);',
  '    soft = soft * soft / (4.0 * uPre.y + 1e-4);',
  '    col *= max(soft, br - uPre.x) / max(br, 1e-4);',
  '  } else {',
  '    col = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;',
  '  }',
  '  o = vec4(max(col, 0.0), 1.0);',
  '}'
].join('\n');

var GLSL_POST_UP = [
  '#version 300 es',
  'precision highp float;',
  'uniform sampler2D uTex;',
  'uniform vec2 uTexel;',
  'uniform vec2 uUp;',       // radius in texels, weight
  'in vec2 vUv;',
  'out vec4 o;',
  'void main(){',
  '  vec2 d = uTexel * uUp.x;',
  '  vec3 c = texture(uTex, vUv).rgb * 4.0;',
  '  c += (texture(uTex, vUv + vec2(d.x, 0.0)).rgb + texture(uTex, vUv - vec2(d.x, 0.0)).rgb + texture(uTex, vUv + vec2(0.0, d.y)).rgb + texture(uTex, vUv - vec2(0.0, d.y)).rgb) * 2.0;',
  '  c += texture(uTex, vUv + d).rgb + texture(uTex, vUv - d).rgb + texture(uTex, vUv + vec2(d.x, -d.y)).rgb + texture(uTex, vUv + vec2(-d.x, d.y)).rgb;',
  '  o = vec4(c * (uUp.y / 16.0), 1.0);',
  '}'
].join('\n');

var GLSL_POST_FINAL = [
  '#version 300 es',
  'precision highp float;',
  'uniform sampler2D uScene;',
  'uniform sampler2D uBloom;',
  'uniform vec4 uA;',        // exposure, bloom strength, vignette, grain
  'uniform vec4 uB;',        // time, chromatic aberration, saturation, unused
  'in vec2 vUv;',
  'out vec4 o;',
  // Filmic curve (the Narkowicz fit of ACES): bright things roll off to white
  // instead of clipping. Swap for `c / (1.0 + c)` if you want a flatter look.
  'vec3 tonemap(vec3 x){ return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }',
  'float grainHash(vec2 p){ vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }',
  // Added for Shader Lab: ray-traced edges have no MSAA, so blend each pixel
  // along the edge it sits on (the short form of FXAA, in tone-mapped space).
  'float lm(vec3 c){ float l = dot(c, vec3(0.299, 0.587, 0.114)); return l / (1.0 + l); }',
  'vec3 smoothEdges(vec2 uv){',
  '  vec2 e = 1.0 / vec2(textureSize(uScene, 0));',
  '  vec3 m = texture(uScene, uv).rgb;',
  '  float a = lm(texture(uScene, uv + e * vec2(-1.0, 1.0)).rgb), b = lm(texture(uScene, uv + e).rgb);',
  '  float c = lm(texture(uScene, uv - e).rgb), d = lm(texture(uScene, uv + e * vec2(1.0, -1.0)).rgb), l = lm(m);',
  '  float lo = min(l, min(min(a, b), min(c, d))), hi = max(l, max(max(a, b), max(c, d)));',
  '  if (hi - lo < max(0.02, hi * 0.10)) return m;',
  '  vec2 g = vec2(-((a + b) - (c + d)), (a + c) - (b + d));',
  '  g = clamp(g / (min(abs(g.x), abs(g.y)) + max((a + b + c + d) * 0.03, 0.004)), -4.0, 4.0) * e;',
  '  vec3 p0 = texture(uScene, uv - g / 6.0).rgb, p1 = texture(uScene, uv + g / 6.0).rgb;',
  '  vec3 p2 = texture(uScene, uv - g * 0.5).rgb, p3 = texture(uScene, uv + g * 0.5).rgb;',
  '  vec3 A = 0.5 * (p0 + p1), B = 0.5 * A + 0.25 * (p2 + p3); float lb = lm(B);',
  '  return lb < lo || lb > hi ? A : B;',
  '}',
  'void main(){',
  '  vec2 q = vUv - 0.5;',
  '  vec3 c;',
  '  if (uB.y > 0.0) {',
  '    vec2 off = q * dot(q, q) * uB.y;',
  '    c = vec3(texture(uScene, vUv + off).r, texture(uScene, vUv).g, texture(uScene, vUv - off).b);',
  '  } else {',
  '    c = uB.w > 0.5 ? smoothEdges(vUv) : texture(uScene, vUv).rgb;',
  '  }',
  '  c += texture(uBloom, vUv).rgb * uA.y;',
  '  c *= uA.x;',
  '  c *= 1.0 - uA.z * smoothstep(0.1, 1.0, dot(q, q) * 2.0);',   // elliptical: the same at any tile shape
  '  c = tonemap(c);',
  '  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));',
  '  c = mix(vec3(l), c, uB.z);',
  '  c = pow(max(c, 0.0), vec3(1.0 / 2.2));',
  // Grain doubles as dither: it is what stops dark gradients from banding.
  '  float n = grainHash(gl_FragCoord.xy + fract(uB.x * 7.31) * vec2(113.0, 71.0)) - 0.5;',
  '  c += n * (uA.w * (1.0 - 0.6 * l) + 1.5 / 255.0);',
  '  o = vec4(c, 1.0);',
  '}'
].join('\n');

var post = { scene: null, mips: [], used: 0, down: null, up: null, fin: null };
function postInit(o) {
  o = o || {};
  post.scene = rtNew({ hdr: true, depth: o.depth !== false, samples: o.samples === undefined ? 4 : o.samples });
  post.mips = [];
  for (var i = 0; i < (o.levels || 5); i++) post.mips.push(rtNew({ hdr: true, small: true }));
  post.down = glProgram(GLSL_FULLSCREEN_VS, GLSL_POST_DOWN, 'bloom down');
  post.up = glProgram(GLSL_FULLSCREEN_VS, GLSL_POST_UP, 'bloom up');
  post.fin = glProgram(GLSL_FULLSCREEN_VS, GLSL_POST_FINAL, 'final');
}
// Change the MSAA sample count on the fly (the governor's cheapest big win).
function postSamples(n) {
  n = Math.min(n | 0, glCaps.maxSamples);
  if (post.scene.samples !== n) { post.scene.samples = n; post.scene.w = 0; }
}
function postResize(w, h) {
  rtResize(post.scene, w, h);
  var mw = post.scene.w, mh = post.scene.h;
  post.used = 0;
  for (var i = 0; i < post.mips.length; i++) {
    mw >>= 1; mh >>= 1;
    if (mw < 4 || mh < 4) break;
    post.mips[i].hdr = post.scene.hdr && post.mips[i].hdr;
    rtResize(post.mips[i], mw, mh);
    post.used++;
  }
}
function postBegin() { rtBind(post.scene); }
function postEnd(P) {
  var i, n = post.used, src = post.scene, hdr = post.scene.hdr;
  rtResolve(post.scene);
  gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND);
  gl.depthMask(false);
  gl.activeTexture(gl.TEXTURE0);
  gl.useProgram(post.down.prog);
  gl.uniform1i(post.down.u.uTex, 0);
  for (i = 0; i < n; i++) {
    rtBind(post.mips[i]);
    gl.bindTexture(gl.TEXTURE_2D, src.tex);
    gl.uniform2f(post.down.u.uTexel, 1 / src.w, 1 / src.h);
    gl.uniform4f(post.down.u.uPre, hdr ? P.threshold : Math.min(P.threshold, 0.72), P.knee, i === 0 ? 1 : 0, 0);
    glDrawFullscreen();
    src = post.mips[i];
  }
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE);
  gl.useProgram(post.up.prog);
  gl.uniform1i(post.up.u.uTex, 0);
  for (i = n - 1; i > 0; i--) {
    rtBind(post.mips[i - 1]);
    gl.bindTexture(gl.TEXTURE_2D, post.mips[i].tex);
    gl.uniform2f(post.up.u.uTexel, 1 / post.mips[i].w, 1 / post.mips[i].h);
    gl.uniform2f(post.up.u.uUp, P.radius || 1, 0.85);
    glDrawFullscreen();
  }
  gl.disable(gl.BLEND);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, glW, glH);
  gl.useProgram(post.fin.prog);
  gl.uniform1i(post.fin.u.uScene, 0);
  gl.uniform1i(post.fin.u.uBloom, 1);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, n > 0 ? post.mips[0].tex : post.scene.tex);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, post.scene.tex);
  // The up chain sums `n` levels; divide so `bloom` means the same at any size.
  gl.uniform4f(post.fin.u.uA, P.exposure, n > 0 ? P.bloom / (1 + 0.6 * (n - 1)) : 0, P.vignette, P.grain);
  gl.uniform4f(post.fin.u.uB, P.time || 0, P.aberration || 0, P.saturation === undefined ? 1 : P.saturation, P.edges ? 1 : 0);
  glDrawFullscreen();
  gl.depthMask(true);
}
//// /KIT:post

//// KIT:fallback2d
// A 2D context for the fallback path, whatever happened. Needs: nothing.
// Normally f.ctx is the answer. But once main.js has taken a WebGL context,
// f.ctx is null forever, so if GL set-up then FAILS (a shader that will not
// compile on some driver) there is nothing to draw on. fallbackCtx(f) covers
// that case with a canvas laid over the tile. Use it like this:
//   var ctx = fallbackCtx(f); if (!ctx) return;   // then draw with f.size
// Always write the fallback so it is correct on its own: the node tests run
// ONLY this path, with a recording stub for ctx, a theme that has no palette,
// and frames that carry no pixelSize, dpr or reducedMotion.
var fb2 = { canvas: null, ctx: null };
function fallbackCtx(f) {
  if (f.ctx) return f.ctx;
  if (typeof document === 'undefined' || !document.body || !document.createElement) return null;
  var dpr = f.dpr || 1, w = Math.round(f.size.width * dpr), h = Math.round(f.size.height * dpr);
  if (!fb2.canvas) {
    var c = document.createElement('canvas');
    if (!c || !c.getContext || !c.style) return null;
    c.style.position = 'fixed'; c.style.left = '0'; c.style.top = '0';
    c.style.width = '100%'; c.style.height = '100%'; c.style.pointerEvents = 'none';
    document.body.appendChild(c);
    fb2.canvas = c;
    fb2.ctx = c.getContext('2d');
  }
  if (!fb2.ctx) return null;
  if (fb2.canvas.width !== w) fb2.canvas.width = w;
  if (fb2.canvas.height !== h) fb2.canvas.height = h;
  fb2.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return fb2.ctx;
}
//// /KIT:fallback2d

// ── what every shader is compiled with ──────────────────────────────────────
var HEADER = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform vec3 iResolution;
uniform float iTime;
uniform float iTimeDelta;
uniform int iFrame;
uniform vec4 iMouse;
uniform vec4 iDate;
uniform float iSampleRate;
uniform sampler2D iChannel0;
uniform vec3 iAccent;
uniform vec3 iAccent2;
uniform vec3 iPalette[5];
uniform float iBass, iMid, iTreble, iLevel, iKick, iSnare, iHat, iReduced;
out vec4 outColor;
`;
var FOOTER = `
void main(){ vec4 c = vec4(0.0,0.0,0.0,1.0); mainImage(c, gl_FragCoord.xy); outColor = vec4(c.rgb, 1.0); }
`;
// fft(x): FFT magnitude at x in 0..1 (row 0). wave(x): waveform -1..1 (row 1).
var AUDIO_HELPERS = `
float fft(float x){ return textureLod(iChannel0, vec2(x, 0.25), 0.0).r; }
float wave(float x){ return textureLod(iChannel0, vec2(x, 0.75), 0.0).r * 2.0 - 1.0; }
`;

// LIB: what the built-ins share. Colours here are LINEAR.
//   cA cB        the two album colours        eA eB  the same, brightened to emit light
//   cHi cBg      highlight and near-black background
//   peak(x)      spectrum with the average taken out, so peaks stand clear when it is loud
//   hist(x, s)   the spectrum as it was `s` seconds ago (up to 8)
//   tube(x)      peak(x) as a wide, crease-free curve: for polished surfaces
//   swell(x)     the waveform, low-passed and held steady: for big shapes that must not jitter
//   iFlow        a clock that runs faster when the music is louder, and never jumps
//   iBeats       seconds since each of the last four kicks; iBeatAmp: how hard they hit
var LIB = AUDIO_HELPERS + `
uniform vec3 cA, cB, cHi, cBg, eA, eB;
uniform sampler2D iHistory, iNoise, iSmooth;
uniform float iTube[18];
uniform float iFlow, iMean, iHead;
uniform vec4 iBeats, iBeatAmp;
#define PI 3.14159265
#define TAU 6.2831853
#define sat(x) clamp(x, 0.0, 1.0)
float peak(float x){ float v = fft(x); return sat((v - iMean * 0.45) * 1.55); }
// The spectrum as one smooth curve: for shapes whose surface is polished, where
// any kink or rounding in the curve would show as a crease or a sparkle. A cubic
// B-spline through sixteen bands, worked out here at full precision.
float tube(float x){
  float u = sat(x) * 15.0, k = min(floor(u), 14.0), t = u - k, w = 1.0 - t; int i = int(k);
  return (w * w * w * iTube[i] + (3.0 * t * t * t - 6.0 * t * t + 4.0) * iTube[i + 1]
    + (3.0 * w * w * w - 6.0 * w * w + 4.0) * iTube[i + 2] + t * t * t * iTube[i + 3]) / 6.0;
}
float swell(float x){ return textureLod(iSmooth, vec2(x, 0.5), 0.0).r * 2.0 - 1.0; }
float hist(float x, float s){
  float v = textureLod(iHistory, vec2(x, (iHead - s * 30.0 + 0.5) / 256.0), 0.0).r;
  return sat((v - iMean * 0.55) * 1.6);
}
mat2 rot(float a){ float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
float h11(float p){ p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }
float h21(vec2 p){ vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
vec3 h13(float n){ vec3 q = fract(vec3(n) * vec3(0.1031, 0.1030, 0.0973)); q += dot(q, q.yzx + 33.33); return fract((q.xxy + q.yzz) * q.zyx); }
// Value noise from one fetch of the 256x256 RG noise texture (G is R shifted
// by one z slice, so a single bilinear fetch interpolates in 3D).
float noise(vec3 x){
  vec3 i = floor(x), f = x - i; f = f * f * (3.0 - 2.0 * f);
  vec2 r = textureLod(iNoise, (i.xy + vec2(37.0, 17.0) * i.z + f.xy + 0.5) / 256.0, 0.0).rg;
  return mix(r.x, r.y, f.z);
}
float ign(vec2 p){ return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
float smin(float a, float b, float k){ float h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }
// Screen coordinates: +-0.5 up and down, wider than that sideways, and zoomed
// out on tall tiles so the subject still fits.
vec2 screen(vec2 fc){ return (fc - 0.5 * iResolution.xy) / min(iResolution.y, iResolution.x * 0.85); }
float aspect(){ return iResolution.x / iResolution.y; }
vec3 ray(vec3 ro, vec3 ta, vec2 p, float zoom, float roll){
  vec3 f = normalize(ta - ro), r = normalize(cross(vec3(sin(roll), cos(roll), 0.0), f)), u = cross(f, r);
  return normalize(p.x * r + p.y * u + zoom * f);
}
// A photographer's studio to reflect: a large soft light overhead, two strip
// lights and a coloured floor bounce.
vec3 studio(vec3 d){
  vec3 c = mix(cB * 0.03, cBg + cA * 0.05, sat(d.y * 0.5 + 0.5));
  float top = smoothstep(0.42, 0.72, d.y) * smoothstep(1.0, 0.6, abs(d.x));
  c += mix(cHi, vec3(1.0), 0.4) * top * 1.6;
  float l = smoothstep(0.17, 0.06, abs(d.x - 0.72 + d.y * 0.15)) * smoothstep(0.75, 0.3, abs(d.y - 0.1));
  float r = smoothstep(0.17, 0.06, abs(d.x + 0.72 - d.y * 0.15)) * smoothstep(0.75, 0.3, abs(d.y - 0.1));
  c += eA * l * 1.8 + eB * r * 1.8;
  c += eA * 0.12 * smoothstep(-0.1, -0.9, d.y);
  return c;
}
`;

var SHADERS = [];
// ── 1. Spectrum Tunnel ──────────────────────────────────────────────────────
// A flight down a tunnel built of sliding blocks. Around the wall is frequency
// (bass underfoot, treble overhead, mirrored); the sound you hear now pushes out
// the blocks beside you and rolls away down the tunnel. The blocks are exact
// geometry: the ray steps from cell to cell of the (angle, depth) grid and meets
// each block's flat sides and curved face analytically, so edges are clean.
SHADERS.push({
  name: 'Spectrum Tunnel',
  look: { edges: true, bloom: 0.75, threshold: 0.95, vignette: 0.5, exposure: 1.05 },
  src: LIB + `
const float N = 19.0;       // blocks per half turn
const float CELL = 0.78;    // block length down the tunnel
const float R = 1.9;        // the wall behind the blocks
const float G = 0.022;      // half the gap between blocks
float gZ0;
float level(vec2 id, out float t, out float loud){
  float k = id.x < 0.0 ? -id.x - 1.0 : id.x;            // mirrored left and right
  t = k / (N - 1.0);
  float z = (id.y + 0.5) * CELL - gZ0, za = max(z - 1.0, 0.0);
  loud = hist(0.02 + t * 0.86, za * 0.06) * exp(-za * 0.02);
  float r = h21(id * vec2(1.0, 0.37) + 3.0);
  float idle = 0.09 + 0.07 * sin(z * 0.7 - iTime * 0.9 + k * 0.6) + 0.10 * r * r;
  return min(idle + loud * (0.42 + 0.60 * r), 1.0) * 0.92;
}
void mainImage(out vec4 o, in vec2 fc){
  vec2 p = screen(fc);
  float wide = mix(1.0, 1.8, smoothstep(1.0, 3.0, aspect()));
  gZ0 = iFlow * 2.6;
  // Gliding: the camera drifts off the axis and leans into its own turns.
  vec3 ro = vec3(0.34 * sin(iFlow * 0.21), -0.10 + 0.24 * sin(iFlow * 0.17 + 1.0), gZ0);
  vec3 ta = vec3(-0.50 * sin(iFlow * 0.21 + 0.6), 0.10 - 0.36 * sin(iFlow * 0.17 + 1.6), gZ0 + 4.0);
  vec3 rd = ray(ro, ta, p, 0.66, 0.30 * sin(iFlow * 0.083));
  vec3 q0 = vec3(ro.x / wide, ro.yz), qd = vec3(rd.x / wide, rd.yz);
  float A2 = max(dot(qd.xy, qd.xy), 1e-7), B = dot(q0.xy, qd.xy), Q = dot(q0.xy, q0.xy);
  // Nothing sticks out further than this, so start where the ray gets there.
  float rIn = R - 0.95;
  float t = (-B + sqrt(max(B * B - A2 * (Q - rIn * rIn), 0.0))) / A2;
  float tWall = (-B + sqrt(B * B - A2 * (Q - R * R))) / A2;
  vec3 n = vec3(0.0); vec2 id = vec2(0.0), uv = vec2(0.0);
  float h = 0.0, bt = 0.0, loud = 0.0, edge = 0.0, kind = -1.0;      // 0 wall, 1 face, 2 side
  float da = PI / N, zl = -1.0;
  if (t * qd.z < 30.0) for (int i = 0; i < 62; i++){
    vec3 q = q0 + qd * (t + 1e-4);
    float a = atan(q.x, -q.y);
    id = vec2(floor(a / da), floor(q.z / CELL));
    float b0 = id.x * da, b1 = b0 + da;
    vec2 e0 = vec2(cos(b0), sin(b0)), e1 = vec2(cos(b1), sin(b1));
    float s0 = dot(q0.xy, e0), d0 = dot(qd.xy, e0), s1 = dot(q0.xy, e1), d1 = dot(qd.xy, e1);
    float z0 = id.y * CELL, zd = max(abs(qd.z), 1e-5) * (qd.z < 0.0 ? -1.0 : 1.0);
    // Where the ray leaves this cell.
    float out_ = ((zd > 0.0 ? z0 + CELL : z0) - q0.z) / zd;
    if (d0 < -1e-6) { float x = -s0 / d0; if (x > t) out_ = min(out_, x); }
    if (d1 >  1e-6) { float x = -s1 / d1; if (x > t) out_ = min(out_, x); }
    h = level(id, bt, loud);
    // The block: between two planes set in from the cell's sides, two across.
    float ein = t, eout = out_, w;
    vec3 en = vec3(0.0);
    w = (G - s0) / (abs(d0) < 1e-6 ? 1e-6 : d0);  if (d0 > 0.0) { if (w > ein) { ein = w; en = vec3(-e0, 0.0); } } else eout = min(eout, w);
    w = (-G - s1) / (abs(d1) < 1e-6 ? 1e-6 : d1); if (d1 < 0.0) { if (w > ein) { ein = w; en = vec3(e1, 0.0); } } else eout = min(eout, w);
    w = (z0 + (zd > 0.0 ? G : CELL - G) - q0.z) / zd; if (w > ein) { ein = w; en = vec3(0.0, 0.0, -sign(zd)); }
    eout = min(eout, (z0 + (zd > 0.0 ? CELL - G : G) - q0.z) / zd);
    float rT = R - h, tc = (-B + sqrt(max(B * B - A2 * (Q - rT * rT), 0.0))) / A2;
    if (ein < eout){
      if (tc <= ein){ if (dot(en, en) > 0.0){ t = ein; n = en; kind = 2.0; break; } t = ein; kind = 1.0; }
      else if (tc < eout){ t = tc; kind = 1.0; }
      if (kind == 1.0){ vec3 c = q0 + qd * t; n = vec3(-normalize(c.xy), 0.0); break; }
    }
    if (tWall <= out_){ t = tWall; vec3 c = q0 + qd * t; n = vec3(-normalize(c.xy), 0.0); kind = 0.0; break; }
    t = out_;
    if (t * qd.z > 30.0) break;
  }
  float far_ = 0.0;
  vec3 haze = mix(eB, eA, 0.4 + 0.3 * sin(iTime * 0.11)) * (0.035 + 0.22 * iLevel + 0.30 * iKick);
  haze *= 0.45 + 2.6 * exp(-(1.0 - rd.z) * 420.0) + 0.6 * exp(-(1.0 - rd.z) * 30.0);
  vec3 col = haze;
  if (kind >= 0.0){
    vec3 q = q0 + qd * t, pos = ro + rd * t;
    float r = length(q.xy), a = atan(q.x, -q.y), ahead = pos.z - gZ0;
    // Distance in from the block's outline, for bevels and inlays.
    vec2 f = vec2(a / da - id.x, q.z / CELL - id.y);
    vec2 in_ = vec2(min(f.x, 1.0 - f.x) * da * r - G, min(f.y, 1.0 - f.y) * CELL - G);
    edge = min(in_.x, in_.y);
    float px = t * 1.5 / iResolution.y;
    if (kind == 1.0){
      float bev = smoothstep(0.034, 0.0, edge) * smoothstep(0.03, 0.006, px);
      vec3 side = in_.x < in_.y ? vec3(cos(a), sin(a), 0.0) * (f.x < 0.5 ? -1.0 : 1.0) : vec3(0.0, 0.0, f.y < 0.5 ? -1.0 : 1.0);
      n = normalize(n + side * bev * 0.9);
    }
    n = normalize(vec3(n.x / wide, n.yz));
    float hue = smoothstep(0.08, 0.9, bt + 0.10 * sin(pos.z * 0.16));
    vec3 tint = mix(eA, eB, hue), base = mix(cA, cB, hue);
    float rnd = h21(id + 11.3), depth = sat((r - (R - h)) / 0.5);
    // Lamps: one glides ahead of us, and every kick sends a ring of light off
    // down the tunnel.
    vec3 lp = vec3(0.3 * sin(iTime * 0.4), 0.2, gZ0 + 2.4), L = lp - pos; float l2 = dot(L, L); L /= sqrt(l2);
    vec3 V = -rd, H = normalize(L + V);
    float nl = max(dot(n, L), 0.0) / (1.0 + l2 * 0.30) * mix(0.35, 1.0, smoothstep(0.3, 2.4, ahead)), rough = 0.35 + 0.5 * rnd;
    float spe = pow(max(dot(n, H), 0.0), mix(160.0, 40.0, rough)) * nl * mix(5.0, 1.2, rough);
    float fre = pow(1.0 - max(dot(n, V), 0.0), 5.0);
    vec4 wv = (ahead - 0.6 - iBeats * 17.0) / (0.65 + iBeats * 1.8);
    float beat = dot(exp(-wv * wv) * iBeatAmp * exp(-iBeats * 1.5), vec4(1.0));
    float ao = kind == 1.0 ? 1.0 : mix(1.0, 0.12, depth);
    col = (base * (0.13 + 0.20 * rnd) + cBg) * (0.10 + 0.90 * nl) * ao;
    col += mix(tint, vec3(1.0), 0.2) * spe * ao + tint * fre * 0.10 * ao;
    float lit = loud * loud * (0.55 + 0.45 * rnd);
    if (kind == 1.0){
      // An inlay of light set into the face; it fills as the block is pushed out.
      float m = min(in_.x, in_.y), w = max(px, 0.004);
      float line = smoothstep(0.062 - w, 0.062, m) * smoothstep(0.078 + w, 0.078, m);
      float pane = smoothstep(0.095, 0.105 + w, m);
      col *= 1.0 - 0.45 * pane;
      col += tint * line * (0.14 + 2.4 * lit + 0.6 * beat + 0.25 * iTreble) * mix(1.0, 0.4, smoothstep(0.012, 0.04, px));
      col += tint * pane * lit * (0.60 + 0.45 * sin(f.y * 25.13 - iTime * 5.0) * smoothstep(0.02, 0.005, px)) * 0.85;
      float lamp = step(0.955, rnd) * pane;
      col += mix(tint, vec3(1.0), 0.35) * lamp * (0.30 + 4.5 * iHat + 0.8 * iSnare);
    } else if (kind == 2.0){
      col += tint * exp(-depth * 5.0) * (0.02 + 0.55 * lit) + tint * beat * 0.12 * (1.0 - depth);
    } else {
      col += tint * (0.035 + 0.30 * iBass * (1.0 - bt) + 0.5 * beat);             // light behind the blocks
    }
    col += base * beat * (0.15 + 1.8 * nl) * ao;
    far_ = 1.0 - exp(-pow(max(ahead - 1.5, 0.0) * 0.072, 1.5));
    col = mix(col, haze, sat(far_));
  }
  o = vec4(col, 1.0);
}
`,
});

// ── 2. Waveform Ribbon ──────────────────────────────────────────────────────
// Twisting satin ribbons that carry the actual waveform, over still black water.
SHADERS.push({
  name: 'Waveform Ribbon',
  look: { bloom: 0.8, threshold: 0.9, vignette: 0.35, exposure: 1.1 },
  src: LIB + `
float curve(float x, float i){
  float a = 0.16 + 0.10 * sin(i * 2.1);
  float y = a * sin(x * (1.15 + 0.13 * i) + iFlow * (0.35 + 0.05 * i) + i * 1.9);
  y += 0.05 * sin(x * 2.9 - iFlow * 0.6 + i * 4.0);
  float u = abs(fract(0.25 + x * 0.09 / max(aspect() * 0.5, 0.6) + i * 0.031) * 2.0 - 1.0);
  return y + swell(u) * (0.42 - 0.03 * i) * smoothstep(1.75, 0.6, abs(x) / max(aspect(), 1.0));
}
void mainImage(out vec4 o, in vec2 fc){
  vec2 p = screen(fc) * 1.15;
  float px = 1.6 / min(iResolution.y, iResolution.x);
  p.y -= 0.07;
  float shore = -0.36, refl = 0.0;
  if (p.y < shore){
    float dep = shore - p.y;
    refl = 1.0;
    float rip = noise(vec3(p.x * 3.0, 9.0 / (dep + 0.09), iTime * 0.7)) - 0.5;
    p.x += rip * 0.10 * (0.3 + dep * 3.0);
    p.y = shore + dep * 1.25 + rip * 0.10;
  }
  vec3 col = mix(cBg * 0.35, cB * 0.055 + cBg, exp(-abs(p.y + 0.30) * 3.5));
  col += cA * 0.022 * exp(-dot(p * vec2(0.5, 1.6), p * vec2(0.5, 1.6)) * 1.5) * (1.0 + 3.0 * iBass);
  for (float i = 6.0; i >= 0.0; i -= 1.0){
    float x = p.x * (0.72 + 0.07 * i) + i * 0.6;
    float y = curve(x, i), sl = (curve(x + 0.012, i) - y) / 0.012;
    float k = 1.0 / sqrt(1.0 + sl * sl * 0.6);
    float dy = (p.y - y) * k;
    float fine = i < 1.0 ? wave(fract(0.5 + x * 0.21)) * 0.055 * iLevel : 0.0;
    float tw = sin(x * (1.5 + 0.1 * i) - iFlow * 0.55 + i * 2.4 + 0.7 * sin(x * 0.7 + iTime * 0.2));
    float band = peak(0.05 + 0.13 * i);
    float w = (0.075 + 0.05 * iBass + 0.045 * band) * abs(tw) + 0.004;
    float s = dy / w;
    float cover = smoothstep(w + px, w - px, abs(dy));
    float t = i / 6.0;
    vec3 tint = mix(cA, cB, fract(t * 0.8 + 0.1)), glow = mix(eA, eB, fract(t * 0.8 + 0.1));
    // Satin: the light slides across the fold as the ribbon turns.
    float nrm = s * 0.8 + tw * 0.55;
    float dif = 0.5 + 0.5 * sin(nrm * 1.7 + 0.6);
    float sheen = exp(-pow((nrm - 0.35) * 3.2, 2.0));
    float weave = 0.88 + 0.12 * sin(s * abs(tw) * 38.0);
    vec3 c = tint * (0.05 + 0.42 * dif * dif) * weave * (tw > 0.0 ? 1.0 : 0.5);
    c += mix(tint, vec3(1.0), 0.22) * sheen * 0.75 * abs(tw);
    float edge = smoothstep(px * 3.5, 0.0, abs(abs(dy) - w));
    c += glow * edge * (0.35 + 1.6 * band + 0.8 * iTreble);
    float depth = 1.0 - t * 0.55;
    col = mix(col, c * depth, cover * (0.86 - 0.25 * t));
    col += glow * depth * (0.0004 + 0.0012 * band) / (abs(dy) + 0.02);
    // The front ribbon carries the bright wire: the waveform itself.
    if (i < 1.0){
      float wire = abs(dy - fine);
      col += mix(glow, vec3(1.0), 0.55) * smoothstep(px * 2.2, 0.0, wire) * (1.2 + 3.0 * iLevel + 2.0 * iKick);
      col += glow * (0.0015 + 0.0045 * iLevel + 0.006 * iKick) / (wire + 0.008);
    }
  }
  // Sparks thrown off by hats and snares.
  vec2 g = p * 9.0 + vec2(-iFlow * 0.8, iTime * 0.25), gi = floor(g), gf = fract(g) - 0.5;
  float hs = h21(gi);
  vec2 off = vec2(fract(hs * 17.0), fract(hs * 53.0)) - 0.5;
  float sp = smoothstep(0.045, 0.0, length(gf - off * 0.8)) * step(0.72, hs);
  col += mix(eA, eB, fract(hs * 7.0)) * sp * (0.3 + 6.0 * iHat + 3.0 * iSnare) * exp(-abs(p.y) * 3.5);
  if (refl > 0.5) col = col * mix(0.62, 0.14, sat((p.y - shore) * 1.7)) + cBg * 0.15;
  o = vec4(col, 1.0);
}
`,
});

// ── 3. Bass Bloom ───────────────────────────────────────────────────────────
// Nine glass lamps circling over dark water. Each owns a slice of the spectrum
// and swells with it; the bass lifts them all.
SHADERS.push({
  name: 'Bass Bloom',
  look: { edges: true, bloom: 1.1, threshold: 0.95, vignette: 0.4, exposure: 1.0 },
  src: LIB + `
vec4 orb(float i, float wide){
  float a = i * 2.39996 + iFlow * 0.16 * (1.0 + 0.3 * h11(i));
  float R = 0.55 + 0.25 * i;
  float b = peak(0.03 + i * 0.095);
  vec3 c = vec3(cos(a) * R * wide, 0.05 + 0.30 * sin(iFlow * 0.33 + i * 1.7) + iBass * 0.45, sin(a) * R * 0.75);
  return vec4(c, (0.22 + 0.10 * h11(i + 3.0)) * (1.0 + 0.9 * b + 0.55 * iKick * step(i, 3.5)));
}
vec3 mist(vec3 rd){
  float a = rd.x / max(rd.z, 0.2);
  float m = noise(vec3(a * 2.2 + iTime * 0.02, rd.y * 7.0, iTime * 0.06)) * 0.6 + noise(vec3(a * 5.0 - iTime * 0.03, rd.y * 15.0, iTime * 0.08)) * 0.4;
  vec3 c = cBg * 0.5 + mix(cB, cA, sat(a * 0.45 + 0.5)) * (0.05 + 0.10 * m + 0.06 * iLevel) * exp(-abs(rd.y + 0.02) * 4.2);
  // Far lamps along the other shore.
  float x = a * 9.0 + 0.4, id = floor(x), h = h11(id + 40.0), h2 = h11(id + 80.0);
  vec2 q = vec2((fract(x) - 0.3 - 0.4 * h) / 9.0, rd.y - 0.012 - 0.07 * h2 * h2);
  c += mix(eA, eB, h2) * (0.05 + 0.9 * peak(0.05 + 0.8 * h) + 0.4 * iHat) * smoothstep(0.014, 0.008, length(q)) * step(0.35, h);
  return c;
}
vec3 trace(vec3 ro, vec3 rd, float wide, float soft){
  vec3 col = mist(rd);
  float best = 1e5, id = -1.0; vec4 hit = vec4(0.0);
  vec3 glow = vec3(0.0);
  for (float i = 0.0; i < 9.0; i++){
    vec4 s = orb(i, wide);
    vec3 oc = ro - s.xyz;
    float b = dot(oc, rd), d2 = dot(oc, oc) - b * b, q = s.w * s.w - d2;
    float e = peak(0.03 + i * 0.095);
    vec3 tint = mix(eA, eB, i / 8.0);
    if (b < 0.0){
      float x = d2 / (s.w * s.w);
      glow += tint * (0.012 + 0.075 * e + 0.03 * iBass) / (0.35 + x) * smoothstep(60.0, 0.0, x) * exp(b * 0.10);
      float t = -b - sqrt(max(q, 0.0));
      if (soft < 1.0) glow += tint * (0.10 + 0.9 * e) * exp(-x * x * 1.1);      // in the water: a soft smear, no outline
      else if (q > 0.0 && t < best){ best = t; id = i; hit = s; }
    }
  }
  if (id >= 0.0){
    vec3 pos = ro + rd * best, n = (pos - hit.xyz) / hit.w;
    float e = peak(0.03 + id * 0.095), nv = max(dot(n, -rd), 0.0);
    vec3 tint = mix(eA, eB, id / 8.0), base = mix(cA, cB, id / 8.0);
    // Smoked glass with a filament of moving light inside.
    vec3 q = n; q.xz *= rot(iTime * 0.35 + id); q.xy *= rot(id * 1.3);
    float sw = noise(q * 2.6 + vec3(0.0, iFlow * 0.5, id * 9.0));
    sw = noise(q * 3.4 + sw * 2.2 + id * 3.0);
    float vein = smoothstep(0.16, 0.0, abs(sw - 0.5));
    float core = pow(nv, 2.2);
    vec3 c = base * 0.05 + tint * core * (0.05 + 0.75 * e) + tint * vein * (0.10 + 1.5 * e) * (0.35 + 0.65 * nv);
    c += mix(tint, vec3(1.0), 0.6) * pow(nv, 9.0) * (0.05 + 1.0 * e * e + 0.7 * iKick * step(id, 3.5));
    float fr = 0.04 + 0.96 * pow(1.0 - nv, 4.0);
    c += studio(reflect(rd, n)) * fr * 0.85;
    // Neighbours light each other.
    for (float j = 0.0; j < 9.0; j += 2.0){
      vec4 s = orb(j, wide); vec3 L = s.xyz - pos; float l2 = dot(L, L) + 0.05;
      c += base * mix(eA, eB, j / 8.0) * max(dot(n, L), 0.0) / sqrt(l2) / l2 * (0.05 + 0.6 * peak(0.03 + j * 0.095));
    }
    col = mix(c, col, sat((best - 3.0) * 0.05));
  }
  return col + glow * soft;
}
void mainImage(out vec4 o, in vec2 fc){
  vec2 p = screen(fc);
  float wide = mix(0.62, 2.15, smoothstep(0.7, 3.0, aspect()));
  float a = 0.12 * sin(iTime * 0.09);
  vec3 ro = vec3(sin(a) * 4.9, 0.85, -cos(a) * 4.9), rd = ray(ro, vec3(0.0, -0.02, 0.0), p, 1.35, 0.0);
  vec3 col = trace(ro, rd, wide, 1.0);
  float tf = (-0.85 - ro.y) / rd.y;
  if (rd.y < 0.0){
    vec3 pos = ro + rd * tf;
    // Every kick drops a stone in the middle of the pool.
    float r = length(pos.xz * vec2(1.0 / wide, 1.0));
    vec4 w = r - iBeats * 2.6;
    float ring = dot(sin(w * 16.0) * exp(-w * w * 9.0) * iBeatAmp * exp(-iBeats * 1.4), vec4(1.0));
    vec3 q = vec3(pos.xz * vec2(1.3, 4.6), iTime * 0.45);
    float nx = noise(q) + 0.5 * noise(q * 2.3 + 9.0) - 0.75, nz = noise(q + 31.0) + 0.5 * noise(q * 2.3 + 47.0) - 0.75;
    vec3 n = normalize(vec3(nx * 0.018 + ring * 0.09 * pos.x / (r + 0.1), 1.0, nz * 0.055 + ring * 0.09 * pos.z / (r + 0.1)));
    vec3 rr = reflect(rd, n); rr.y = abs(rr.y);
    float fr = 0.30 + 0.70 * pow(1.0 - max(dot(-rd, n), 0.0), 3.0);
    vec3 water = trace(pos, rr, wide, 0.9) * fr + cBg * 0.25;
    // Only where the pool is in front of the lamp behind it.
    float far = smoothstep(4.0, 34.0, tf);
    bool blocked = false;
    for (float i = 0.0; i < 9.0; i++){ vec4 s = orb(i, wide); vec3 oc = ro - s.xyz; float b = dot(oc, rd), q2 = s.w * s.w - dot(oc, oc) + b * b; if (q2 > 0.0 && -b - sqrt(q2) < tf) blocked = true; }
    if (!blocked) col = mix(water, col, far);
  }
  o = vec4(col, 1.0);
}
`,
});

// ── 4. Kaleido Pulse ────────────────────────────────────────────────────────
// A rose window cut from glass: eightfold mirrors over folding facets, in three
// layers of depth.
SHADERS.push({
  name: 'Kaleido Pulse',
  look: { bloom: 0.8, threshold: 0.95, vignette: 0.45, exposure: 1.05 },
  src: LIB + `
vec2 mirror(vec2 p, float n){
  float a = atan(p.y, p.x), s = TAU / n;
  a = abs(mod(a + s * 0.5, s) - s * 0.5);
  return vec2(cos(a), sin(a)) * length(p);
}
// returns height, and an id for colouring; d is the distance to the nearest lead line
float facets(vec2 p, float t, out float id, out float d){
  id = 0.0; d = 1e3;
  float sc = 1.0, h = 0.0;
  p = mirror(p, 8.0);
  for (int i = 0; i < 5; i++){
    float fi = float(i);
    p = abs(p) - vec2(0.36 + 0.05 * sin(t * 0.31 + fi), 0.21 + 0.04 * cos(t * 0.23 + fi * 2.0));
    p *= rot(0.62 + 0.10 * sin(t * 0.17 + fi * 1.3));
    id += (p.x > 0.0 ? 1.0 : 0.0) * exp2(fi) + (p.y > 0.0 ? 1.0 : 0.0) * exp2(fi + 5.0) * 0.37;
    d = min(d, min(abs(p.x), abs(p.y)) / sc);
    h += dot(p, vec2(0.5, 0.31)) / sc * 0.5;
    p *= 1.42; sc *= 1.42;
  }
  return h;
}
void mainImage(out vec4 o, in vec2 fc){
  vec2 p = screen(fc);
  float asp = aspect(), r0 = length(p);
  p.x /= mix(1.0, 1.35, smoothstep(1.4, 3.0, asp));   // fill a wide tile
  float px = 1.5 / min(iResolution.x, iResolution.y);
  vec3 col = vec3(0.0); float T = 1.0;
  float t = iFlow * 0.9;
  for (float k = 0.0; k < 3.0; k++){
    float z = 1.0 + k * 0.42;
    float band = k < 0.5 ? iBass : k < 1.5 ? iMid : iTreble;
    vec2 q = p * z * (1.0 - 0.10 * iKick * (1.0 - k * 0.3)) * 0.95 * rot((k * 0.5 - 0.4) * 0.25 * t * 0.25 + k * 0.4);
    float id, d, id2, d2, d2x;
    float h = facets(q, t + k * 7.0, id, d);
    float hx = facets(q + vec2(0.004, 0.0), t + k * 7.0, id2, d2x), hy = facets(q + vec2(0.0, 0.004), t + k * 7.0, id2, d2);
    vec3 n = normalize(vec3((h - hx) / 0.004, (h - hy) / 0.004, 0.85));
    float rnd = h11(id + 3.0 * k);
    float f = peak(fract(rnd * 0.83 + 0.03) * 0.85);
    float r = length(q);
    vec3 tint = mix(cA, cB, smoothstep(0.25, 0.75, rnd)), glow = mix(eA, eB, smoothstep(0.25, 0.75, rnd));
    vec3 V = vec3(0.0, 0.0, 1.0);
    vec3 rf = reflect(-V, n);
    vec3 c = tint * (0.03 + 0.10 * rnd) + studio(vec3(rf.x, rf.y, rf.z)) * 0.20 * tint;
    c += tint * studio(vec3(rf.x + 0.3 * sin(iTime * 0.3), rf.y + 0.4, rf.z)) * 0.12;
    c += glow * f * f * 0.8;
    vec4 w = (r - iBeats * 1.9) / 0.13;
    c += glow * dot(exp(-w * w) * iBeatAmp * exp(-iBeats * 1.6), vec4(1.0)) * (0.05 + 0.6 * rnd * rnd) * smoothstep(0.05, 0.40, r);
    // Lead between the panes, with a thread of light in it.
    // Each pane is ground to a bevel along the lead, so its edges catch the light.
    vec2 dg = vec2(d2x - d, d2 - d) / 0.004; float bev = smoothstep(0.040, 0.012, d) * smoothstep(2.5, 1.5, length(dg));
    vec3 bn = normalize(vec3(n.xy - dg * 0.55 * bev, n.z)); vec3 LK = normalize(vec3(0.5 * sin(iTime * 0.27), 0.65, 0.55));
    c *= 0.62 + 0.55 * smoothstep(0.0, 0.11, d);
    c += mix(glow, vec3(1.0), 0.45) * bev * (0.04 + 0.60 * pow(max(dot(bn, LK), 0.0), 7.0) * (0.35 + 0.8 * f + 0.6 * iSnare));
    float line = smoothstep(px * 1.3 * z + 0.0016, 0.0, d);
    float lead = smoothstep(0.011, 0.006, d);
    c *= 1.0 - 0.8 * lead;
    c += glow * line * (0.10 + 0.50 * band + 1.0 * iHat * step(1.5, k)) * smoothstep(0.02, 0.30, r);
    float open = k < 1.5 ? step(0.52, fract(rnd * 7.13)) : 0.0;     // some panes are missing: see through
    float cover = 1.0 - open * (1.0 - lead);
    col += T * c * cover * exp(-k * 0.55);
    T *= 1.0 - cover * 0.93;
  }
  float hub = exp(-r0 * r0 * 160.0) + 0.05 * exp(-r0 * r0 * 12.0);
  col += eA * hub * (0.08 + 0.14 * iBass + 0.30 * iKick);
  col *= mix(1.0, 0.30, smoothstep(0.35, 1.5, r0));
  o = vec4(col, 1.0);
}
`,
});
// ── 5. Plasma Drift ─────────────────────────────────────────────────────────
// Slow liquid enamel: folded waves with a wet surface, and contour lines that
// light up with the treble.
SHADERS.push({
  name: 'Plasma Drift',
  look: { bloom: 0.7, threshold: 1.0, vignette: 0.4, exposure: 1.0 },
  src: LIB + `
vec3 fluid(vec2 p, float t){
  float a = 1.0, h = 0.0; vec2 q = p;
  for (float i = 1.0; i < 6.0; i++){
    q += vec2(sin(q.y * 1.35 + t * 0.62 + i * 1.7), cos(q.x * 1.20 - t * 0.51 + i * 2.3)) * (0.58 + 0.22 * iBass) / i;
    q *= rot(0.55);
    h += sin(q.x * 1.3 + i) * a; a *= 0.62;
    q *= 1.18;
  }
  return vec3(h * 0.5, q);
}
void mainImage(out vec4 o, in vec2 fc){
  vec2 p = screen(fc) * 3.1;
  float t = iFlow * 0.55;
  // Kicks press a dent that spreads outward.
  float r = length(p * vec2(0.6, 1.0));
  vec4 w = (r - iBeats * 4.5) / 0.55;
  float ring = dot(exp(-w * w) * iBeatAmp * exp(-iBeats * 1.8), vec4(1.0));
  p *= 1.0 - 0.05 * ring;
  vec3 f = fluid(p, t);
  float e = 0.012, h = f.x;
  float hx = fluid(p + vec2(e, 0.0), t).x, hy = fluid(p + vec2(0.0, e), t).x;
  vec2 g = vec2(hx - h, hy - h) / e;
  vec3 n = normalize(vec3(-g * 0.62, 1.0));
  float k = 0.5 + 0.5 * sin(h * 2.4 + 0.4);
  float cell = 0.5 + 0.5 * sin(f.y * 0.55 + f.z * 0.4);
  float band = peak(0.04 + 0.8 * fract(cell * 0.97));
  vec3 deep = mix(cB, cA, k) * 0.03 + cBg * 0.5;
  vec3 lite = mix(cB, cA, smoothstep(0.15, 0.85, k));
  vec3 V = normalize(vec3(-p * 0.10, 1.0)), rf = reflect(-V, n);
  float cav = smoothstep(-1.1, 0.7, h);
  vec3 col = mix(deep, lite, 0.05 + 0.38 * cav * cav) * (0.90 + 0.10 * sin(h * 46.0));
  vec3 L = normalize(vec3(0.55 * sin(iTime * 0.21), 0.75, 0.62));
  col *= 0.22 + 1.05 * max(dot(n, L), 0.0);
  float fr = 0.05 + 0.95 * pow(1.0 - max(n.z, 0.0), 3.0);
  col += studio(rf) * lite * (0.05 + 0.60 * fr);
  col += mix(lite, vec3(1.0), 0.75) * pow(max(dot(rf, L), 0.0), 160.0) * (1.4 + 2.0 * iSnare);
  // Molten depths open with the music.
  float mol = smoothstep(0.55, -0.75, h);
  col += mix(eB, eA, cell) * mol * mol * (0.04 + 0.55 * band + 0.35 * iBass);
  // Contours.
  float c = h * 5.0 - iTime * 0.12, cw = 5.0 * length(g) * 3.1 / min(iResolution.y, iResolution.x) + 1e-4;
  float line = 1.0 - smoothstep(0.6 * cw, 1.7 * cw + 0.01, abs(fract(c) - 0.5));
  col += mix(eA, eB, k) * line * (0.05 + 0.7 * iTreble + 1.2 * iHat) * smoothstep(0.25, 0.05, cw);
  col += mix(eA, vec3(1.0), 0.3) * ring * (0.12 + 0.5 * fr);
  o = vec4(col, 1.0);
}
`,
});

// ── 6. Starburst EQ ─────────────────────────────────────────────────────────
// Seventy-two enamel bars around a small sun, lit only by it. Length and height
// are the spectrum, mirrored left and right.
SHADERS.push({
  name: 'Starburst EQ',
  look: { edges: true, bloom: 1.0, threshold: 1.0, vignette: 0.4, exposure: 1.05 },
  src: LIB + `
const float N = 72.0;
float bar(float id, out float t){
  float k = abs(id + 0.5 - N * 0.5) - 0.5;      // 0 at the far side, N/2 in front
  t = k / (N * 0.5 - 1.0);
  return peak(0.02 + t * 0.84);
}
float map(vec3 p, out float id, out float f, out float t){
  float a = (atan(p.z, p.x) / TAU + 0.25); a = fract(a) * N;
  id = floor(a);
  f = bar(id, t);
  float r = length(p.xz), half_ = PI * r / N;
  float lat = (fract(a) - 0.5) * 2.0 * half_;
  float len = 0.42 + 0.13 * sin(id * 0.7 + iTime * 0.6) * (1.0 - iLevel) + f * 1.4;
  float hgt = 0.03 + f * 0.36 * smoothstep(0.6, 2.6, r);
  vec3 q = vec3(r - 0.72 - len * 0.5, p.y + 0.05 - hgt, lat);
  vec3 b = vec3(len * 0.5, hgt, half_ * 0.60);
  vec3 e = abs(q) - b + 0.015;
  float d = length(max(e, 0.0)) + min(max(e.x, max(e.y, e.z)), 0.0) - 0.015;
  // Never step past the next bar, unless we are clear of all of them: outside
  // the ring, in the hole in the middle, or above the tallest a bar can be here.
  float over = (p.y - 0.02 - 0.72 * smoothstep(0.6, 2.6, r)) * 0.85;
  return min(d, max(half_ * 1.15 - abs(lat), max(max(r - 2.68, 0.70 - r), over)));
}
void mainImage(out vec4 o, in vec2 fc){
  vec2 p = screen(fc);
  float asp = aspect();
  // A long lens, set back just far enough that the longest and tallest possible
  // bar clears every edge: by height on a wide tile, by width on a narrow one.
  float tilt = mix(0.98, 0.35, smoothstep(0.7, 2.8, asp)) + 0.03 * sin(iTime * 0.13);
  float halfw = 0.5 * iResolution.x / min(iResolution.y, iResolution.x * 0.85) - 0.035;
  float dist = max(5.60 + (tilt - 0.33) * 7.9, 4.86 / halfw + 0.8);
  float yaw = iTime * 0.035;
  vec3 ro = vec3(0.0, sin(tilt), -cos(tilt)) * dist, rd = ray(ro, vec3(0.0, -0.22, 0.0), p, 1.90, 0.0);
  float sunR = 0.36 + 0.10 * iBass + 0.10 * iKick;
  vec3 sunC = mix(eA, vec3(1.0), 0.35);
  vec3 bg = cBg * 0.35 + mix(cB, cA, sat(p.x * 0.4 + 0.5)) * 0.035 * exp(-dot(p, p) * 1.2);
  vec3 col = bg;
  ro.xz *= rot(0.08 * sin(yaw * 3.0)); rd.xz *= rot(0.08 * sin(yaw * 3.0));
  // Slab the bars live in.
  float t0 = (0.80 - ro.y) / rd.y, t1 = (-0.06 - ro.y) / rd.y;
  float d = max(t0, 0.0), id = 0.0, f = 0.0, t = 0.0, s = 1.0; bool hit = false;
  if (rd.y < 0.0){
    d += 0.0;
    for (int i = 0; i < 88; i++){
      s = map(ro + rd * d, id, f, t);
      if (s < 0.0022){ hit = true; break; }
      d += s * 0.92;
      if (d > t1) break;
    }
    if (!hit && d < t1 && s < 0.006) hit = true;      // ran out of steps skimming a bar: it is that bar
    vec3 pos = ro + rd * (hit ? d : t1), n = vec3(0.0, 1.0, 0.0);
    float r = length(pos.xz), a_, b_, c_;
    vec3 toSun = vec3(0.0, 0.16, 0.0) - pos; float l2 = dot(toSun, toSun); vec3 L = toSun / sqrt(l2);
    float light = (0.7 + 1.5 * iBass + 2.2 * iKick) / (0.35 + l2);
    if (hit){
      vec2 e = vec2(0.003, 0.0);
      n = normalize(vec3(map(pos + e.xyy, a_, b_, c_) - map(pos - e.xyy, a_, b_, c_), map(pos + e.yxy, a_, b_, c_) - map(pos - e.yxy, a_, b_, c_), map(pos + e.yyx, a_, b_, c_) - map(pos - e.yyx, a_, b_, c_)));
      map(pos, id, f, t);
      vec3 tint = mix(eB, eA, t), base = mix(cB, cA, t);
      float along = sat((r - 0.72) / (0.42 + f * 1.4));
      col = base * (0.06 + 1.25 * max(dot(n, L), 0.0) * light) + base * 0.05 * max(n.y, 0.0);
      vec3 rf = reflect(rd, n);
      col += studio(rf) * (0.05 + 0.5 * pow(1.0 - max(dot(-rd, n), 0.0), 4.0));
      col += sunC * pow(max(dot(rf, L), 0.0), 24.0) * light * 0.5;
      // Light runs out along each bar and gathers at its tip.
      float tip = smoothstep(0.80, 1.0, along);
      float up = sat((pos.y + 0.05) / (0.06 + 0.72 * f)); up = mix(0.10 + 0.55 * up * up, 1.0, max(n.y, 0.0));      // the end face glows from its top edge down
      col += tint * (0.05 + 0.65 * f * along * along + tip * (0.25 + 1.5 * f)) * (0.35 + 0.65 * max(n.y, 0.0) + 0.5 * tip) * up;
    } else {
      // A dark lacquer floor.
      float fr = 0.04 + 0.5 * pow(1.0 + rd.y, 4.0);
      col = (cBg * 0.6 + mix(cB, cA, 0.5) * 0.03) * light + cBg * 0.3;
      float ang = fract(atan(pos.z, pos.x) / TAU + 0.25) * N, tt, ff = bar(floor(ang), tt);
      float tipR = 0.72 + 0.42 + ff * 1.4;
      col += mix(eB, eA, tt) * exp(-abs(r - tipR) * 3.5) * (0.02 + 0.30 * ff);
      vec4 w = (r - 0.5 - iBeats * 5.5) / 0.16;
      col += sunC * dot(exp(-w * w) * iBeatAmp * exp(-iBeats * 2.6), vec4(1.0)) * 0.55;
      float g = smoothstep(0.02, 0.0, abs(r - 2.75)) + smoothstep(0.014, 0.0, abs(r - 0.60));
      col += mix(eB, eA, 0.5) * g * (0.12 + 0.5 * iMid);
      // What each bar just played rolls outward over the lacquer.
      float past = max(r - 2.8, 0.0), h_ = hist(0.02 + tt * 0.84, past * 0.55);
      float seam = smoothstep(0.5, 0.36, abs(fract(atan(pos.z, pos.x) / TAU * N) - 0.5));
      col += mix(eB, eA, tt) * h_ * h_ * seam * smoothstep(0.0, 0.25, past) * exp(-past * 0.55) * 0.34;
      col = mix(col, bg, smoothstep(2.8, 7.5, r));
    }
  }
  // The sun: a boiling ball, in front of or behind the bars.
  vec3 sc = ro - vec3(0.0, 0.22, 0.0); float b = dot(sc, rd), q = sunR * sunR - dot(sc, sc) + b * b;
  float clear = max(-q, 0.0);
  if (q > 0.0){
    float ts = -b - sqrt(q);
    if (!hit || ts < d){
      vec3 n = (sc + rd * ts) / sunR; float nv = max(dot(n, -rd), 0.0);
      float bo = noise(n * 5.0 + vec3(0.0, -iTime * 0.7, iFlow * 0.5)); bo = noise(n * 9.0 + bo * 2.5 + iTime * 0.3);
      col = mix(eA * 0.5, sunC * 1.9, smoothstep(0.35, 0.95, bo * 0.95 + nv * 0.25)) * (0.55 + 0.55 * iBass + 0.75 * iKick) * (0.45 + 0.55 * nv);
      col += eA * pow(1.0 - nv, 3.0) * 1.2;
    }
  }
  float ray_ = noise(vec3(normalize(p + 1e-4) * 5.0, iFlow * 0.25));
  col += eA * (0.012 + 0.05 * iBass + 0.08 * iKick) / (clear * 1.6 + 0.12) * (0.55 + 0.9 * ray_);
  o = vec4(col, 1.0);
}
`,
});

// ── 7. Liquid Bars ──────────────────────────────────────────────────────────
// A spectrum of thick liquid: columns that pull up out of a pool, run together
// at the waist, and shine from inside.
SHADERS.push({
  name: 'Liquid Bars',
  look: { edges: true, bloom: 0.75, threshold: 1.0, vignette: 0.35, exposure: 1.0 },
  src: LIB + `
float gGap, gN;
const float TALL = 0.96;       // the loudest column, chosen to stay inside a 3:1 tile
float hgt(float i){
  float t = (i + 0.5) / gN;
  if (t < 0.0 || t > 1.0) return -0.3;
  return 0.13 + 0.05 * sin(i * 0.9 + iTime * 0.9) + peak(0.02 + t * 0.86) * TALL;
}
float col1(vec3 p, float i){
  float x = p.x - (i + 0.5 - gN * 0.5) * gGap, h = hgt(i);
  float r = gGap * (0.37 + 0.05 * sin(p.y * 9.0 - iTime * 3.0 + i * 2.0) * sat(h - 0.2));
  r *= 1.0 + 0.35 * smoothstep(0.32, 0.0, h - p.y) * smoothstep(0.1, 0.6, h);      // a heavy head
  return length(vec3(x, p.y - clamp(p.y, -0.4, h), p.z)) - r;
}
float map(vec3 p){
  float i = floor(p.x / gGap + gN * 0.5), side = fract(p.x / gGap + gN * 0.5) > 0.5 ? 1.0 : -1.0;
  float k = gGap * (0.42 + 0.35 * smoothstep(0.35, 0.0, p.y));
  float d = smin(col1(p, i), col1(p, i + side), k);
  float pool = p.y + 0.02 + 0.012 * sin(p.x * 9.0 + iTime * 1.7) * sin(p.z * 11.0 - iTime);
  return smin(d, -smin(-pool, 0.42 - abs(p.z), 0.07), 0.10);
}
vec3 shade(vec3 pos, vec3 rd, float eps){
  vec2 e = vec2(eps, -eps) * 0.5773;
  vec3 n = normalize(e.xyy * map(pos + e.xyy) + e.yyx * map(pos + e.yyx) + e.yxy * map(pos + e.yxy) + e.xxx * map(pos + e.xxx));
  float t = sat(pos.x / (gGap * gN) + 0.5), i = floor(pos.x / gGap + gN * 0.5);
  float h = hgt(i), f = sat((h - 0.18) / TALL), up = sat(pos.y / max(h, 0.15));
  vec3 base = mix(cA, cB, t), tint = mix(eA, eB, t);
  float nv = max(dot(n, -rd), 0.0);
  vec3 c = base * (0.035 + 0.16 * max(n.y * 0.6 + 0.4, 0.0));
  // Light held inside the liquid, thickest where we look straight through.
  c += tint * (0.05 + 0.85 * f * up * up) * (0.25 + 0.75 * nv * nv);
  c += mix(tint, vec3(1.0), 0.25) * smoothstep(0.80, 1.05, up) * f * f * 1.5;
  vec3 rf = reflect(rd, n);
  // The last sliver of the outline is thinner than a pixel: let its shine fade there.
  c += studio(rf) * (0.07 + 0.93 * pow(1.0 - nv, 4.0) * smoothstep(0.02, 0.38, nv)) * mix(0.45, 0.95, smoothstep(0.0, 0.14, pos.y));
  c += tint * smoothstep(0.12, 0.0, pos.y) * (0.03 + 0.5 * iBass * exp(-abs(t - 0.12) * 5.0) + 0.35 * iKick * exp(-t * 4.0));
  return c;
}
void mainImage(out vec4 o, in vec2 fc){
  vec2 p = screen(fc);
  float asp = aspect();
  gN = asp > 2.2 ? 34.0 : asp > 1.2 ? 24.0 : 14.0;
  float zoom = 1.75, dist = 3.1;
  float span = 2.0 * 0.5 * iResolution.x / min(iResolution.y, iResolution.x * 0.85) * dist / zoom;
  gGap = span * 0.92 / gN;
  vec3 ro = vec3(0.18 * sin(iTime * 0.11), 0.86, -dist), rd = ray(ro, vec3(0.0, 0.46, 0.0), p, zoom, 0.0);
  float glowx = exp(-pow((p.y + 0.02) * 2.3, 2.0));
  vec3 bg = cBg * 0.45 + mix(cA, cB, sat(p.x / asp + 0.5)) * (0.03 + 0.06 * iLevel) * glowx;
  vec3 col = bg;
  float tf = (-0.05 - ro.y) / rd.y;
  float d = (-0.5 - ro.z) / rd.z, dEnd = (0.5 - ro.z) / rd.z, s; bool hit = false;
  if (rd.y < 0.0) dEnd = min(dEnd, tf);
  for (int i = 0; i < 48; i++){
    if (d > dEnd) break;
    vec3 q = ro + rd * d;
    s = map(q);
    if (s < 0.0016){ hit = true; break; }
    d += s * 0.88;
    if (q.y > 1.65 && rd.y > 0.0) break;
  }
  if (!hit && d < dEnd && s < 0.012) hit = true;     // skimming an edge: count it, or the outline breaks into dashes
  vec3 pos = ro + rd * d;
  if (hit) col = shade(pos, rd, 0.004);
  else if (rd.y < 0.0){
    // Polished floor in front of the pool: march the mirror image.
    vec3 fp = ro + rd * tf;
    float rip = noise(vec3(fp.xz * 7.0, iTime * 0.6)) - 0.5;
    vec3 rr = normalize(vec3(rd.x + rip * 0.03, -rd.y, rd.z + rip * 0.03));
    float dd = max((-0.5 - fp.z) / rr.z, 0.0); bool h2 = false;
    for (int i = 0; i < 22; i++){
      s = map(fp + rr * dd);
      if (s < 0.006){ h2 = true; break; }
      dd += s; if (dd > 3.0) break;
    }
    if (dd < 3.0 && s < 0.02) h2 = true;
    vec3 m = h2 ? shade(fp + rr * dd, rr, 0.01) : bg;
    float fr = 0.12 + 0.6 * pow(1.0 + rd.y, 5.0);
    col = m * fr * (h2 ? exp(-dd * 0.35) : 1.0) + cBg * 0.2;
    col = mix(col, bg, smoothstep(3.0, 7.0, tf));       // far floor melts into the room: no horizon line
  }
  o = vec4(col, 1.0);
}
`,
});

// ── 8. Night City ───────────────────────────────────────────────────────────
// A skyline across the bay. The towers rise and light their windows with the
// spectrum; the water repeats it all.
SHADERS.push({
  name: 'Night City',
  look: { bloom: 0.85, threshold: 0.9, vignette: 0.35, exposure: 1.1 },
  src: LIB + `
vec4 row(vec2 p, float k, float px){           // rgb, coverage
  float w = 0.115 - 0.017 * k, sc = 1.0 - 0.13 * k;
  float x = p.x + k * 3.7 + iTime * 0.0045 * (4.0 - k);
  // Buildings of uneven width: every cell holds a wide and a narrow one.
  float c = floor(x / w), u = x / w - c, cut = 0.42 + 0.28 * h11(c + k * 31.0);
  float id = c * 2.0 + step(cut, u) + k * 97.0;
  float ww = (u < cut ? cut : 1.0 - cut) * w, lx = (u < cut ? u : u - cut) * w;
  float r = h11(id * 1.37 + 5.0), r2 = h11(id * 2.11 + 9.0), r3 = h11(id * 3.7 + 1.0);
  float pos = sat(p.x / (aspect() * 1.05) + 0.5);                 // bass on the left, treble on the right
  float f = peak(0.03 + 0.8 * sat(floor(pos * 28.0) / 28.0 + (r2 - 0.5) * 0.1));
  float mass = exp(-pow(p.x * 1.2 + 0.35 * sin(k * 2.0 + 1.0), 2.0) * 0.6);
  float h = (0.035 + 0.17 * r * r + 0.16 * mass * r2) * sc + 0.05 * k * 0.4 + f * (0.10 + 0.13 * r3) * (1.15 - 0.2 * k);
  // Setbacks near the top, and a mast on the tallest.
  float in_ = abs(lx - ww * 0.5);
  float setb = r3 > 0.45 ? ww * 0.5 - 0.22 * ww * smoothstep(h - 0.055, h - 0.053, p.y) - 0.10 * ww * smoothstep(h - 0.026, h - 0.024, p.y) : ww * 0.5;
  float body = smoothstep(px, -px, p.y - h) * smoothstep(px, -px, in_ - setb + 0.0014);
  float mast = r > 0.72 ? smoothstep(px, 0.0, in_ - 0.0009) * smoothstep(px, -px, p.y - h - 0.05 * r) : 0.0;
  vec3 tint = mix(eA, eB, sat(pos + (r - 0.5) * 0.5));
  float air = k / 4.0;
  vec3 haze = mix(cB, cA, 0.4) * 0.10 * air * (1.0 + 1.5 * iLevel);
  // A lit left edge gives the towers a side.
  vec3 col = mix(cBg * 0.55, haze, 0.25 + 0.75 * air);
  col *= 1.0 + 0.9 * smoothstep(0.35, 0.33, lx / ww) + 0.4 * sat(p.y / max(h, 0.01));
  vec2 g = vec2(0.0085, 0.0120) * mix(1.0, 0.66, air);
  vec2 wi = floor(vec2(lx, p.y) / g), wf = abs(fract(vec2(lx, p.y) / g) - 0.5);
  float hw = h21(wi + id * 3.1), slow = h21(wi + id * 7.3 + floor(iTime * 0.12 + hw * 7.0));
  float frac_ = p.y / max(h, 0.01);
  float on = step(1.0 - (0.12 + 0.46 * f * smoothstep(1.15, 0.2, frac_ - f * 0.4)), slow);
  float win = smoothstep(0.33, 0.22, wf.x) * smoothstep(0.30, 0.20, wf.y) * step(in_ + g.x * 0.5, setb) * step(0.006, p.y) * step(p.y, h - 0.006);
  float fine = smoothstep(3.2, 6.0, g.x / px);                       // too small to resolve: average it
  win = mix(0.30, win, fine);
  vec3 lamp = mix(tint, vec3(1.0), 0.10 + 0.25 * hw);
  col += lamp * win * on * (0.16 + 0.45 * hw + 0.95 * f) * mix(1.15, 0.45, air);
  col += tint * body * smoothstep(0.004, 0.0, abs(p.y - h + 0.003)) * (0.10 + 1.7 * f) * (1.0 - 0.6 * air);
  col = mix(col, haze * 1.6, 0.35 * air);
  col += tint * mast * 0.05;
  float bl = r > 0.72 ? smoothstep(0.0042, 0.0, length(vec2(lx - ww * 0.5, p.y - h - 0.05 * r))) : 0.0;
  col += mix(tint, vec3(1.0), 0.3) * bl * (0.4 + 5.0 * iSnare);
  return vec4(col, max(max(body, mast), bl));
}
vec3 sky(vec2 p){
  float y = max(p.y, 0.0);
  vec3 c = mix(mix(cB, cA, sat(p.x * 0.35 + 0.5)) * (0.13 + 0.16 * iLevel), cBg * 0.35, smoothstep(0.0, 0.62, y + 0.05 * noise(vec3(p * 3.0, iTime * 0.05))));
  vec2 m = p - vec2(0.36 * min(aspect(), 2.2) * 0.62, 0.30); float r = length(m), R = 0.085 + 0.010 * iKick;
  float px = 1.5 / iResolution.y;
  float disc = smoothstep(R + px, R - px, r);
  float mar = noise(vec3(m * 26.0, 3.0)) * 0.6 + noise(vec3(m * 60.0, 8.0)) * 0.4;
  c += mix(cHi, vec3(1.0), 0.4) * disc * (0.55 + 0.45 * smoothstep(0.35, 0.65, mar)) * 1.15;
  c += eA * (0.0045 + 0.010 * iBass + 0.012 * iKick) / (max(r - R, 0.0) + 0.045);
  vec2 q = p * 58.0, i = floor(q); float s = h21(i);
  c += vec3(0.8) * step(0.955, s) * smoothstep(0.10, 0.0, length(fract(q) - 0.5 - (vec2(fract(s * 91.0), fract(s * 37.0)) - 0.5) * 0.6)) * (0.35 + 0.35 * sin(iTime * (0.6 + s) + s * 90.0) + 2.5 * iHat) * smoothstep(0.05, 0.35, y) * (1.0 - disc);
  // Thin cloud across the moon, lit by the city.
  float cl = noise(vec3(p.x * 1.6 - iTime * 0.02, p.y * 7.0, iTime * 0.03)) * 0.6 + noise(vec3(p.x * 4.0 - iTime * 0.035, p.y * 16.0, 5.0)) * 0.4;
  cl = smoothstep(0.50, 0.85, cl) * smoothstep(0.05, 0.25, y);
  c = mix(c, mix(cB, cA, 0.5) * (0.07 + 0.12 * iLevel) + eA * 0.06 / (r + 0.25) * (0.3 + iBass), cl * 0.75);
  return c;
}
void mainImage(out vec4 o, in vec2 fc){
  vec2 p = (fc - 0.5 * iResolution.xy) / iResolution.y;
  float zoom = mix(1.25, 0.92, smoothstep(0.7, 2.6, aspect()));
  p = p * zoom; p.y += 0.17 * zoom;
  float px = zoom * 0.9 / iResolution.y, depth = 0.0;
  bool water = p.y < 0.0;
  if (water){
    depth = -p.y;
    float per = 1.0 / (depth + 0.03);
    float a = noise(vec3(p.x * per * 0.55, per * 1.8 + iTime * 0.55, iTime * 0.3)) - 0.5, b = noise(vec3(p.x * per * 1.7 + 9.0, per * 5.0 + iTime * 1.1, iTime * 0.4)) - 0.5;
    p.x += (a * 0.05 + b * 0.012) * (0.2 + depth * 3.0);
    p.y = depth * 1.05 + (a * 0.16 + b * 0.05) * sqrt(depth) * (0.8 + 0.8 * iBass);
    p.y = max(p.y, 0.001); px *= 1.0 + depth * 14.0;
  }
  vec3 col = sky(p);
  for (float k = 3.0; k >= 0.0; k--){
    vec4 c = row(p, k, px);
    col = mix(col, c.rgb, c.a);
    col += mix(cB, cA, 0.4) * (0.012 + 0.035 * iLevel) * exp(-max(p.y, 0.0) * 13.0);     // street glow between rows
  }
  // Traffic on the waterfront road.
  float lane = p.x * 26.0 - iFlow * 1.7, ci = floor(lane), car = smoothstep(0.35, 0.0, abs(fract(lane) - 0.5)) * step(0.45, h11(ci));
  float lane2 = p.x * 21.0 + iFlow * 2.1, ci2 = floor(lane2), car2 = smoothstep(0.35, 0.0, abs(fract(lane2) - 0.5)) * step(0.5, h11(ci2 + 50.0));
  float road = smoothstep(0.0035 + px, 0.0, abs(p.y - 0.006));
  col += (mix(eA, vec3(1.0), 0.5) * car + eB * car2) * road * (0.5 + 1.6 * iMid);
  if (water){
    float fr = mix(0.66, 0.20, sat(depth * 2.0));
    col = col * fr + cBg * 0.2 + mix(cB, cA, 0.5) * 0.010;
    col += cHi * 0.05 * smoothstep(0.0025, 0.0, abs(depth - 0.001));
  }
  o = vec4(col, 1.0);
}
`,
});
// ── 9. Gyroid ───────────────────────────────────────────────────────────────
// Drifting through an endless cave with no inside or outside. The bass thickens
// its walls, the treble lights the seams.
SHADERS.push({
  name: 'Gyroid',
  look: { edges: true, bloom: 0.85, threshold: 0.95, vignette: 0.45, exposure: 1.1 },
  src: LIB + `
vec2 path(float z){ return vec2(sin(z * 0.21) * 1.1, cos(z * 0.17) * 0.9); }
float gy(vec3 p){ return dot(sin(p), cos(p.yzx)); }
float gThick;
float map(vec3 p){
  float g = gy(p * 1.15);
  float d = (abs(g) - gThick) / 1.95;
  vec2 q = p.xy - path(p.z); q.x *= 0.62;
  return max(d, 0.62 - length(q));          // keep a way through
}
void mainImage(out vec4 o, in vec2 fc){
  vec2 p = screen(fc);
  float z0 = iFlow * 0.85;
  gThick = 0.17 + 0.20 * iBass + 0.10 * iKick + 0.03 * sin(iTime * 0.4);
  vec3 ro = vec3(path(z0), z0), ta = vec3(path(z0 + 2.6), z0 + 2.6);
  vec3 rd = ray(ro, ta, p, 0.72, 0.35 * sin(iTime * 0.07));
  float d = 0.05, s = 1.0, near = 0.0;
  for (int i = 0; i < 48; i++){
    s = map(ro + rd * d);
    if (s < 0.0015 * (1.0 + d) || d > 17.0) break;
    near += exp(-s * 22.0) * 0.018;
    d += s * 0.94;
  }
  vec3 pos = ro + rd * d;
  vec2 e = vec2(0.004, -0.004) * 0.5773 * (1.0 + d * 0.4);
  vec3 n = normalize(e.xyy * map(pos + e.xyy) + e.yyx * map(pos + e.yyx) + e.yxy * map(pos + e.yxy) + e.xxx * map(pos + e.xxx));
  // A finer gyroid embossed in the surface.
  vec3 m = pos * 9.0; float em = gy(m);
  vec3 gn = vec3(cos(m.x) * cos(m.y) - sin(m.z) * sin(m.x), cos(m.y) * cos(m.z) - sin(m.x) * sin(m.y), cos(m.z) * cos(m.x) - sin(m.y) * sin(m.z));
  float det = exp(-d * 0.28);
  vec3 bn = normalize(n + (gn - n * dot(gn, n)) * 0.20 * det);
  float zone = 0.5 + 0.5 * sin(dot(pos, vec3(0.45, 0.35, 0.28)));
  vec3 base = mix(cA, cB, zone), tint = mix(eA, eB, zone);
  float side = gy(pos * 1.15) > 0.0 ? 1.0 : 0.0;
  // A lamp ahead of us, and light seeping from the far end.
  vec3 lp = vec3(path(z0 + 2.4), z0 + 2.4), L = lp - pos; float l2 = dot(L, L); L /= sqrt(l2);
  float dif = max(dot(bn, L), 0.0) / (1.0 + l2 * 0.22), nv = max(dot(bn, -rd), 0.0);
  float ao = sat(map(pos + n * 0.22) / 0.22) * 0.65 + 0.35;
  vec3 col = base * (0.03 + 0.85 * dif * (0.8 + 1.2 * iLevel)) * ao;
  col += mix(tint, vec3(1.0), 0.5) * pow(max(dot(reflect(rd, bn), L), 0.0), 36.0) / (1.0 + l2 * 0.15) * 1.1;
  col += studio(reflect(rd, bn)) * (0.03 + 0.30 * pow(1.0 - nv, 4.0)) * ao;
  // The rims, where the wall is cut open, are hot; the emboss carries the treble.
  vec2 q = pos.xy - path(pos.z); q.x *= 0.62;
  float rim = smoothstep(0.050, 0.0, abs(0.62 - length(q)) + 0.012);
  float b = hist(0.03 + 0.82 * zone, max(pos.z - z0, 0.0) * 0.16);
  col += tint * rim * (0.05 + 0.30 * b + (0.25 + 2.2 * b + 1.2 * iKick) * smoothstep(0.10, 0.0, gThick - abs(gy(pos * 1.15))));
  float vein = smoothstep(0.16, 0.0, abs(em)) * det;
  col += tint * vein * (0.02 + 0.8 * b + 0.45 * iTreble + 0.8 * iHat) * (0.35 + 0.65 * side);
  vec4 w = (pos.z - z0 - iBeats * 13.0) / 0.7;
  col += mix(tint, vec3(1.0), 0.2) * dot(exp(-w * w) * iBeatAmp * exp(-iBeats * 1.8), vec4(1.0)) * (0.04 + 0.7 * vein + 0.8 * dif);
  vec3 far = mix(eB, eA, 0.5 + 0.5 * sin(iTime * 0.13)) * (0.06 + 0.20 * iLevel + 0.20 * iKick);
  col = mix(col, far, 1.0 - exp(-pow(d * 0.105, 1.7)));
  col += tint * near * (0.05 + 0.35 * iMid);
  o = vec4(col, 1.0);
}
`,
});

// ── 10. Glass Knot ──────────────────────────────────────────────────────────
// One knot of solid glass. It bends the row of lights behind it; its tube swells
// where the spectrum is loud.
SHADERS.push({
  name: 'Glass Knot',
  look: { edges: true, bloom: 0.9, threshold: 1.0, vignette: 0.4, exposure: 1.05 },
  src: LIB + `
mat3 gM; float gSwell, gS;
float map(vec3 p){
  p = gM * p;
  float r = length(p.xy), a = atan(p.y, p.x);
  vec2 q = vec2(r - 1.0, p.z);
  float h = a * 1.5; q *= rot(h);
  float sgn = q.x < 0.0 ? -1.0 : 1.0; q.x = abs(q.x) - 0.44;
  // Position along the whole knot, 0..1, mirrored so the loop closes.
  float along = fract((a + (sgn < 0.0 ? TAU : 0.0)) / (2.0 * TAU) + 0.25);
  float f = tube(abs(along * 2.0 - 1.0));
  // Near the axis the tube twists fast, so distances there are worth less.
  gS = 0.86 / sqrt(1.0 + 0.55 / (r * r + 0.02));
  return (length(q) - (0.185 + 0.03 * gSwell + 0.115 * f)) * gS;
}
vec3 nrm(vec3 p){ vec2 e = vec2(0.003, -0.003) * 0.5773; return normalize(e.xyy * map(p + e.xyy) + e.yyx * map(p + e.yyx) + e.yxy * map(p + e.yxy) + e.xxx * map(p + e.xxx)); }
// What is behind and around the glass: a dark room with bands of soft lights.
// soft blurs the lights: glass this thick scatters a little.
vec3 room(vec3 d, float lamps, float soft){
  vec3 c = mix(cB * 0.02, cBg, 0.5) + studio(d) * 0.75 * lamps;
  float back = smoothstep(0.08, 0.50, d.z);
  vec2 q = d.xy / max(d.z, 0.12);
  c += mix(cB, cA, sat(q.x * 0.25 + 0.5)) * 0.055 * exp(-q.y * q.y * 2.2) * back;
  // Seen through the glass, lights far off to the side crowd together below a pixel
  // and would sparkle: let them go dark before that.
  if (soft > 0.0) back *= smoothstep(3.0, 1.3, length(q));
  for (float k = 0.0; k < 2.0; k++){
    vec2 g = vec2(q.x * (3.0 + k * 1.7) + iTime * 0.02 * (k + 1.0), q.y * (3.0 + k * 1.7) + k * 0.5 + 0.5);
    vec2 id = floor(g), f = fract(g) - 0.5;
    if (abs(id.y) > 1.5) continue;
    float t = sat(q.x * 0.16 + 0.5), rn = h21(id + k * 17.0), b = peak(0.03 + 0.82 * fract(abs(id.x) * 0.083 + rn * 0.1));
    float R = 0.19 + 0.12 * rn + 0.07 * b, l = length(f - (vec2(rn, fract(rn * 7.0)) - 0.5) * 0.2);
    float disc = smoothstep(R, R - 0.05 - soft, l) * (0.55 + 0.45 * smoothstep(R - 0.12, R - 0.02, l) * (1.0 - 4.0 * soft));
    c += mix(eA, eB, fract(rn * 3.7)) * disc * back * (0.05 + 0.75 * b) * (1.0 - 0.45 * k) * (id.y == 0.0 ? 1.0 : 0.45);
  }
  return c;
}
void mainImage(out vec4 o, in vec2 fc){
  vec2 p = screen(fc);
  float t = iFlow * 0.22;
  gSwell = iBass + iKick;
  float a = 0.45 * sin(t * 0.7) + 0.35, b = t * 0.9, c = 0.35 * sin(t * 0.43);
  mat3 X = mat3(1.0, 0.0, 0.0, 0.0, cos(a), sin(a), 0.0, -sin(a), cos(a));
  mat3 Y = mat3(cos(c), 0.0, sin(c), 0.0, 1.0, 0.0, -sin(c), 0.0, cos(c));
  mat3 Z = mat3(cos(b), sin(b), 0.0, -sin(b), cos(b), 0.0, 0.0, 0.0, 1.0);
  gM = Z * X * Y;
  vec3 ro = vec3(0.0, 0.0, -4.7), rd = ray(ro, vec3(0.0), p, 1.22, 0.0);
  vec3 col = room(rd, 0.0, 0.0);
  float bb = dot(ro, rd), q = 1.95 * 1.95 - dot(ro, ro) + bb * bb;
  float glow = 0.0;
  if (q > 0.0){
    float d = -bb - sqrt(q), dm = -bb + sqrt(q), s = 1.0; bool hit = false; float mn = 1.0;
    for (int i = 0; i < 48; i++){
      s = map(ro + rd * d);
      mn = min(mn, s * 0.62 / gS);
      if (s < 0.0012){ hit = true; break; }
      d += s; if (d > dm) break;
    }
    glow = exp(-mn * 16.0) * (hit ? 0.0 : 1.0) * smoothstep(0.0, 1.3, q);
    if (hit){
      vec3 pos = ro + rd * d, n = nrm(pos), rf = reflect(rd, n);
      float nv = max(dot(n, -rd), 0.0), fr = 0.04 + 0.96 * pow(1.0 - nv, 5.0);
      // Into the glass, across it, and out the other side.
      vec3 ri = refract(rd, n, 1.0 / 1.42);
      // Walk to the far wall, then close in on it exactly: a sloppy exit point
      // shows up as terraces in everything seen through the glass.
      float x = 0.03, xa = 0.0, sa = 0.0, sb = 0.0;
      for (int i = 0; i < 24; i++){ sb = -map(pos + ri * x); if (sb < 0.0) break; xa = x; sa = sb; x += max(sb * 0.95 / gS, 0.022); }
      if (sb < 0.0){
        for (int i = 0; i < 4; i++){
          float xm = mix(xa, x, clamp(sa / (sa - sb), 0.04, 0.96)), sm = -map(pos + ri * xm);
          if (sm > 0.0){ xa = xm; sa = sm; } else { x = xm; sb = sm; }
        }
        x = mix(xa, x, sa / (sa - sb + 1e-7));
      }
      vec3 ex = pos + ri * x, ne = -nrm(ex);
      // How much leaves and how much is thrown back inside, per colour. Both fade
      // into each other, so total reflection has no hard border.
      vec3 oR = refract(ri, ne, 1.405), oG = refract(ri, ne, 1.42), oB = refract(ri, ne, 1.437), tr = reflect(ri, ne);
      vec3 co = 1.0 - sat(-vec3(dot(oR, ne), dot(oG, ne), dot(oB, ne))), keep = 0.04 + 0.96 * co * co * co * co * co;
      vec3 back_ = room(tr, 1.0, 0.12);
      vec3 thru = mix(vec3(room(oR, 1.0, 0.09).r, room(oG, 1.0, 0.09).g, room(oB, 1.0, 0.09).b), back_, keep);
      vec3 pb = gM * pos; float hue = 0.5 + 0.5 * sin(atan(pb.y, pb.x) + t);
      vec3 tint = mix(cA, cB, hue), em = mix(eA, eB, hue);
      thru *= exp(-(vec3(1.0) - tint) * x * 1.7);
      float lx = smoothstep(0.85, 0.15, nv);
      col = thru * (1.0 - fr) * 1.25 + room(rf, 1.0, 0.03) * fr * 1.2 + studio(rf) * 0.10;
      // A filament of light in the core of the tube.
      col += em * pow(nv, 3.0) * (0.03 + 0.35 * iLevel + 0.8 * iKick) * smoothstep(0.1, 0.6, x);
      col += em * lx * lx * (0.05 + 0.28 * iTreble + 0.4 * iHat);
      vec3 L = normalize(vec3(-0.5, 0.8, -0.6));
      col += vec3(1.0) * pow(max(dot(rf, L), 0.0), 140.0) * 4.0;
    }
  }
  col += mix(eA, eB, 0.5 + 0.5 * p.x) * glow * (0.04 + 0.25 * iBass + 0.35 * iKick);
  o = vec4(col, 1.0);
}
`,
});

// ── 11. Cloud Sea ───────────────────────────────────────────────────────────
// Flying low over a deck of night cloud. Storm light wakes inside it on every
// kick; the bass makes the swell.
SHADERS.push({
  name: 'Cloud Sea',
  look: { bloom: 0.8, threshold: 1.0, vignette: 0.35, exposure: 1.15 },
  src: LIB + `
float gZ;
float deck(vec3 p, bool fine){
  float big = noise(vec3(p.xz * 0.34, iTime * 0.02)) * 1.7 + 0.18 * iBass * sin(p.z * 0.9 - iTime * 1.6);
  float n = noise(p * vec3(1.0, 1.35, 1.0) + vec3(0.0, iTime * 0.05, 0.0)) * 0.95;
  if (fine) n += (noise(p * 2.7 + 5.0) - 0.5) * 0.52 + (noise(p * 6.1 - vec3(0.0, iTime * 0.12, 0.0)) - 0.5) * 0.22;
  return sat((big + n - 1.62 - p.y * 1.25) * 1.5);
}
vec3 flash(vec3 p){                        // storm light at eight places in the deck, one band each
  vec3 g = vec3(0.0);
  for (float i = 0.0; i < 6.0; i++){
    float cell = floor((gZ + i * 3.1) / 18.6), z = cell * 18.6 + 18.6 - i * 3.1 + 1.5;
    vec3 h = h13(i * 7.0 + cell * 13.0);
    vec3 c = vec3((h.x - 0.5) * 13.0, -0.75, z), d = p - c;
    float fk = (mod(i, 2.0) < 0.5 ? iBeatAmp.x * exp(-iBeats.x * 5.0) + iBeatAmp.y * exp(-iBeats.y * 3.5) : iBeatAmp.z * exp(-iBeats.z * 1.8) + 0.9 * iSnare);
    g += mix(eA, eB, h.y) * exp(-dot(d, d) * 0.42) * (0.10 + 0.55 * peak(0.04 + i * 0.14) + 1.5 * fk);
  }
  return g;
}
void mainImage(out vec4 o, in vec2 fc){
  vec2 p = (fc - 0.5 * iResolution.xy) / iResolution.y;
  gZ = iFlow * 1.15;
  vec3 ro = vec3(sin(gZ * 0.05) * 2.0, 1.25 + 0.10 * sin(iTime * 0.23), gZ);
  vec3 rd = ray(ro, ro + vec3(0.08 * sin(iTime * 0.09), -0.17, 1.0), p, 0.92, 0.07 * sin(iTime * 0.12));
  vec3 L = normalize(vec3(0.42 * clamp(aspect() / 1.6, 0.4, 1.2), 0.235, 1.0));
  // Sky.
  float up = max(rd.y, 0.0);
  vec3 air = mix(cB, cA, sat(0.5 + rd.x * 0.6)) * (0.10 + 0.12 * iLevel);
  vec3 col = mix(air, cBg * 0.35, smoothstep(0.0, 0.5, up));
  float md = dot(rd, L);
  vec2 mq = rd.xy / max(rd.z, 0.1) - L.xy / L.z;
  float disc = smoothstep(0.0535, 0.0515, length(mq)) * step(0.0, rd.z);
  col += mix(cHi, vec3(1.0), 0.5) * disc * (0.8 + 0.5 * noise(vec3(mq * 90.0, 2.0))) * 1.6;
  col += mix(cHi, eA, 0.4) * (0.55 * pow(max(md, 0.0), 260.0) + 0.14 * pow(max(md, 0.0), 14.0)) * (0.8 + 0.8 * iMid);
  vec2 sq = rd.xy / rd.z * 46.0, si = floor(sq); float sh = h21(si);
  col += vec3(0.9) * step(0.94, sh) * smoothstep(0.13, 0.0, length(fract(sq) - 0.5)) * (0.45 + 0.35 * sin(iTime * (0.7 + sh) + sh * 80.0) + 3.0 * iHat) * smoothstep(0.02, 0.3, up) * (1.0 - disc);
  // The deck, front to back.
  float top = 0.55, bot = -1.35;
  float t = rd.y < 0.0 ? max((top - ro.y) / rd.y, 0.15) : 60.0, tEnd = min((bot - ro.y) / min(rd.y, -1e-4), 30.0);
  float T = 1.0; vec3 acc = vec3(0.0);
  float jit = ign(fc + 5.588 * float(iFrame % 32) * (1.0 - iReduced));
  if (t < tEnd){
    float st = max((tEnd - t) / 40.0, 0.05); t += st * jit;
    for (int i = 0; i < 40; i++){
      if (T < 0.03 || t > tEnd) break;
      vec3 q = ro + rd * t;
      bool fine = t < 14.0;
      float a = deck(q, fine);
      if (a > 0.01){
        float b = deck(q + L * 0.28 + vec3(0.0, 0.10, 0.0), false);
        float lit = sat((a - b) * 1.1 + 0.18), hgt = sat(q.y * 0.55 + 0.75);
        vec3 c = mix(cB, cA, sat(0.5 + q.x * 0.06)) * (0.02 + 0.13 * hgt * hgt) + mix(cHi, cA, 0.35) * lit * hgt * (0.95 + 0.45 * iMid);
        c += flash(q) * (0.35 + 0.75 * (1.0 - a * 0.5));
        c = mix(c, col, 1.0 - exp(-t * t * 0.0055));          // far cloud melts into the sky behind it
        float al = 1.0 - exp(-a * st * 4.6);
        acc += c * al * T; T *= 1.0 - al;
      }
      t += st * (a > 0.01 ? 1.0 : 1.45); st *= 1.012;
    }
  }
  col = col * T + acc;
  o = vec4(col, 1.0);
}
`,
});

// ── 12. Lattice ─────────────────────────────────────────────────────────────
// An endless crystal scaffold. Each joint is a cut stone that listens to one
// band; kicks send a shell of light out through the whole structure.
SHADERS.push({
  name: 'Lattice',
  look: { edges: true, bloom: 0.95, threshold: 0.95, vignette: 0.45, exposure: 1.1 },
  src: LIB + `
const float C = 2.4;
float band(vec3 id){ return peak(0.03 + 0.84 * fract(h21(id.xy + id.z * 7.31) * 0.999)); }
float gPx, gW, gF; vec3 gId;      // the cell we are in and its band; size of a pixel one unit away; how solid the rod or ring here is
// stone < rods and rings: we are on a stone. Rods and rings never get thinner than
// a pixel: far away they keep that width and turn see-through instead.
float map(vec3 p, float d, out float stone, out float thin){
  vec3 id = floor(p / C + 0.5), q = p - id * C, a;
  float f = band(id); gId = id; gF = f;
  float wr = max(0.026, gPx * d * 0.85), wg = max(0.010, gPx * d * 0.80);
  float rods = min(length(q.yz), min(length(q.xz), length(q.xy))) - wr;
  float s = 0.27 + 0.17 * f + 0.05 * iKick;
  q.xz *= rot(iTime * 0.25 + h21(id.xz) * 6.0); a = abs(q);
  stone = max((a.x + a.y + a.z - s) * 0.57735, max(a.x, max(a.y, a.z)) - s * 0.66);
  float cg = 0.010 / wg, rings = length(vec2(length(q.xz) - s * 1.25, q.y)) - wg + (cg < 0.30 ? 9.0 : 0.0);
  gW = rods < rings ? 0.026 / wr : smoothstep(0.30, 0.85, cg);
  thin = min(rods, rings);
  return min(stone, thin);
}
void mainImage(out vec4 o, in vec2 fc){
  vec2 p = screen(fc);
  float z = iFlow * 0.62;
  // Fly down the middle of a corridor, easing from side to side.
  vec3 ro = vec3(C * 0.5 + 0.42 * sin(z * 0.23), C * 0.5 + 0.36 * sin(z * 0.19 + 1.0), z);
  vec3 ta = ro + vec3(0.55 * sin(z * 0.16), 0.32 * sin(z * 0.13 + 2.0), 1.6);
  vec3 rd = ray(ro, ta, p, 0.82, 0.5 * sin(z * 0.06));
  gPx = 1.0 / (0.82 * min(iResolution.y, iResolution.x * 0.85));
  float d = 0.02, st, th, s = 1.0; vec3 id, glow = vec3(0.0); bool hit = false;
  for (int i = 0; i < 48; i++){
    vec3 q = ro + rd * d;
    s = map(q, d, st, th);
    if (s < max(0.0006, gPx * d * 0.25)){ hit = true; break; }
    id = gId; float f = gF;
    glow += mix(eA, eB, fract(h21(id.yz) * 1.7)) * f * f * exp(-max(st, 0.0) * 5.5) * min(s, 0.4) * exp(-d * 0.10);
    d += s; if (d > 18.0) break;
  }
  if (!hit && d < 18.0 && s < gPx * d * 2.0) hit = true;
  float shell = 0.0;
  vec3 far = mix(cB, cA, 0.5 + 0.5 * sin(iTime * 0.1)) * (0.022 + 0.050 * iLevel) + cBg * 0.3;
  far *= 0.6 + 1.6 * exp(-dot(p, p) * 2.5);
  vec3 col = far;
  if (hit){
    vec3 pos = ro + rd * d; float x, y;
    vec2 e = vec2(1.0, -1.0) * 0.5773 * max(0.0015, gPx * d * 0.6);
    vec3 n = normalize(e.xyy * map(pos + e.xyy, d, x, y) + e.yyx * map(pos + e.yyx, d, x, y) + e.yxy * map(pos + e.yxy, d, x, y) + e.xxx * map(pos + e.xxx, d, x, y));
    map(pos, d, st, th); id = gId; float solid = 1.0;
    float hue = fract(h21(id.yz) * 1.7), f = gF, nv = max(dot(n, -rd), 0.0);
    vec3 tint = mix(eA, eB, hue), base = mix(cA, cB, hue), rf = reflect(rd, n);
    vec4 w = (d - 0.5 - iBeats * 11.0) / 0.9;
    shell = dot(exp(-w * w) * iBeatAmp * exp(-iBeats * 1.4), vec4(1.0));
    vec3 toC = id * C - pos; float l = length(toC);
    if (st < th){
      float in_ = pow(nv, 1.6);
      col = base * 0.05 + studio(rf) * (0.12 + 0.88 * pow(1.0 - nv, 4.0)) * 0.9;
      vec3 rr = refract(rd, n, 0.62); col += studio(rr.zyx) * base * 0.35 + base * studio(reflect(rr, normalize(toC))) * 0.30;
      col += tint * in_ * (0.05 + 1.6 * f * f + 0.5 * iKick * step(hue, 0.4));
    } else {
      // Rods: dark metal, lit by the stone they hold.
      solid = gW;
      float ax = max(dot(n, toC / l), 0.0) * 0.6 + 0.4;
      // A highlight thinner than a pixel would break into dots, so far rods get its average.
      vec3 sh = mix((mix(cA, cB, 0.5) * 0.5 + cHi * 0.35) * (0.45 + 0.55 * n.y), studio(rf), smoothstep(3.0, 8.0, 0.026 / (gPx * d)));
      col = base * 0.035 + sh * 0.16 + tint * ax * (0.03 + 1.1 * f) / (0.4 + l * l * 3.5);
      vec3 q = pos * 3.0 - iTime * vec3(0.9); float run = smoothstep(0.90, 1.0, sin(q.x + q.y + q.z));
      col += tint * run * (0.10 + 1.5 * iTreble + 2.0 * iHat);
    }
    col += mix(tint, vec3(1.0), 0.25) * shell * (0.15 + 0.5 * nv);
    col = mix(col, far, 1.0 - solid * exp(-pow(d * 0.105, 2.0)));
  }
  col += glow * (0.22 + 0.16 * iLevel);
  // Motes between the rods.
  for (float k = 1.0; k < 4.0; k++){
    vec2 g = p * (5.0 + k * 3.0) + vec2(k * 7.0 + iTime * 0.05, k * 3.0 - iTime * 0.08 * k), gi = floor(g); float h = h21(gi + k * 11.0);
    vec2 c = (vec2(fract(h * 13.0), fract(h * 71.0)) - 0.5) * 0.7;
    col += mix(eA, eB, fract(h * 5.0)) * step(0.80, h) * smoothstep(0.055, 0.0, length(fract(g) - 0.5 - c)) * (0.10 + 0.8 * iMid + 1.5 * iSnare) / k;
  }
  o = vec4(col, 1.0);
}
`,
});
// ── audio state (shared by the WebGL and the 2D renderer) ───────────────────
var eBass = envNew(0.03, 0.26), eMid = envNew(0.05, 0.32), eTreb = envNew(0.03, 0.22), eLevel = envNew(0.14, 0.75);
var kickHit = beatNew(0.26), snareHit = beatNew(0.26), hatEnv = envNew(0.008, 0.12);
var A = { mean: 0.04, bass: 0, mid: 0, treble: 0, level: 0, kick: 0, snare: 0, hat: 0, reduced: 0 };
var beatAge = new Float32Array([99, 99, 99, 99]), beatAmp = new Float32Array(4);
var timeAcc = 0, flow = 0, frameNo = 0, reveal = 1;
var WRAP = 2400;     // seconds: after this the built-ins restart their clock behind a short dip,
                     // so hours of play never erode the precision of a float

function stepAudio(f, dt) {
  var b = f.bands || {}, on = f.onset || {}, red = f.reducedMotion ? 1 : 0, i, sum = 0;
  A.reduced = red;
  audSpectrum(f, dt, red ? 0.09 : 0.018, red ? 0.45 : 0.15);
  for (i = 0; i < 64; i++) sum += audSpec[i];
  A.mean += (sum / 64 - A.mean) * expK(dt, 0.25);
  // Bands sit low even in loud music, and never reach zero: stretch them to 0..1.
  A.bass = clamp01((envStep(eBass, b.bass, dt) - 0.05) * 1.9);
  A.mid = clamp01((envStep(eMid, b.mid, dt) - 0.05) * 2.2);
  A.treble = clamp01((envStep(eTreb, b.treble, dt) - 0.05) * 2.6);
  A.level = clamp01((envStep(eLevel, f.level, dt) - 0.04) * 2.0);
  beatStep(kickHit, on.kick, dt, red ? 0.6 : 0.2);
  beatStep(snareHit, on.snare, dt, red ? 0.5 : 0.17);
  var soft = expK(dt, red ? 0.18 : 0.012), cut = red ? 0.35 : 1;
  A.kick += (Math.min(1, kickHit.pulse * 1.7) * cut - A.kick) * soft;
  A.snare += (Math.min(1, snareHit.pulse * 1.6) * cut - A.snare) * soft;
  A.hat = Math.min(1, envStep(hatEnv, on.hat, dt) * 2.2) * cut;
  for (i = 0; i < 4; i++) beatAge[i] += dt;
  if (kickHit.hit) {
    for (i = 3; i > 0; i--) { beatAge[i] = beatAge[i - 1]; beatAmp[i] = beatAmp[i - 1]; }
    beatAge[0] = 0; beatAmp[0] = Math.min(1, 0.35 + kickHit.strength) * (red ? 0.3 : 1);
  }
  var speed = red ? 0.4 : 1;
  timeAcc += dt * speed;
  flow += dt * speed * (0.55 + 1.35 * A.level);
  reveal += (1 - reveal) * expK(dt, 0.22);
}
function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }

// ── textures ────────────────────────────────────────────────────────────────
var HROWS = 256;                        // 8.5 seconds of spectrum at 30 rows a second
var audioTex = null, histTex = null, smoothTex = null, noiseTex = null, vao = null;
var texRow = new Uint8Array(512 * 2), specBytes = new Uint8Array(64);
var histPos = 0, histRow = 0;

function newTex(w, h, ifmt, fmt, data, filter, wrapS, wrapT) {
  var t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, w, h, 0, fmt, gl.UNSIGNED_BYTE, data);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrapS);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrapT);
  return t;
}
function initTextures() {
  var L = gl.LINEAR, C = gl.CLAMP_TO_EDGE, R = gl.REPEAT, x, y;
  vao = gl.createVertexArray();
  audioTex = newTex(512, 2, gl.R8, gl.RED, null, L, C, C);
  smoothTex = newTex(256, 1, gl.R8, gl.RED, null, L, C, C);
  histTex = newTex(64, HROWS, gl.R8, gl.RED, new Uint8Array(64 * HROWS), L, C, R);
  // Noise: R is random, G is R moved by (37, 17), which makes G the next z slice.
  var n = new Uint8Array(65536), rg = new Uint8Array(65536 * 2), s = 1234567;
  for (x = 0; x < 65536; x++) { s = (Math.imul(s, 1664525) + 1013904223) | 0; n[x] = (s >>> 23) & 255; }
  for (y = 0; y < 256; y++) for (x = 0; x < 256; x++) {
    rg[(y * 256 + x) * 2] = n[y * 256 + x];
    rg[(y * 256 + x) * 2 + 1] = n[((y + 17) & 255) * 256 + ((x + 37) & 255)];
  }
  noiseTex = newTex(256, 256, gl.RG8, gl.RG, rg, L, R, R);
}
// 64 bins to 512 texels with a Catmull-Rom curve: shaders see a smooth line,
// not eight-texel stairs.
function fillAudioRows(f) {
  for (var i = 0; i < 512; i++) {
    var x = (i + 0.5) / 8 - 0.5, k = Math.floor(x), t = x - k;
    var a = audSpec[k < 1 ? 0 : k - 1], b = audSpec[k < 0 ? 0 : k], c = audSpec[k > 62 ? 63 : k + 1], d = audSpec[k > 61 ? 63 : k + 2];
    var v = b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
    texRow[i] = v <= 0 ? 0 : v >= 1 ? 255 : (v * 255 + 0.5) | 0;
  }
  var w = f.waveform, ok = w && w.length >= 1024;
  for (var j = 0; j < 512; j++) texRow[512 + j] = ok ? w[j * 2] : 128;
}
// Sixteen broad bands for tube() in LIB, mirrored at both ends so a closed loop
// has no seam.
var tubeC = new Float32Array(18);
function fillTube() {
  for (var i = 0; i < 16; i++) {
    var top = 0, sum = 0;
    for (var j = 0; j < 4; j++) { var v = audSpec[Math.min(63, Math.round(1 + i * 3.4 + j))]; sum += v; if (v > top) top = v; }
    var x = (0.5 * top + 0.125 * sum - A.mean * 0.45) * 1.8;
    tubeC[i + 1] = x <= 0 ? 0 : x / Math.sqrt(1 + 0.45 * x * x);
  }
  tubeC[0] = tubeC[2]; tubeC[17] = tubeC[15];
}
// The low-passed waveform. It starts at a rising zero crossing, like an
// oscilloscope trigger, so a held note stands still instead of flickering.
var smoothV = new Float32Array(256), smoothB = new Uint8Array(256);
function fillSmooth(f, dt) {
  var w = f.waveform, ok = w && w.length >= 1024, start = 0, i, j, acc = 0, k = expK(dt, A.reduced ? 0.2 : 0.045);
  if (ok) {
    for (i = 0; i < 16; i++) acc += w[i] - 128;
    for (i = 16; i < 240; i++) { var was = acc; acc += w[i] - w[i - 16]; if (was < 0 && acc >= 0) { start = i - 8; break; } }
  }
  acc = 0;
  if (ok) for (j = 0; j < 24; j++) acc += w[start + j] - 128;
  for (i = 0; i < 256; i++) {
    var v = ok ? acc / 24 / 128 : 0;
    smoothV[i] += (v - smoothV[i]) * k;
    smoothB[i] = 128 + smoothV[i] * 127;
    if (ok) for (j = 0; j < 2; j++) { var at = start + i * 2 + j; acc += w[at + 24] - w[at]; }
  }
  gl.bindTexture(gl.TEXTURE_2D, smoothTex);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 1, gl.RED, gl.UNSIGNED_BYTE, smoothB);
}
function pushHistory(dt) {
  for (var i = 0; i < 64; i++) specBytes[i] = clamp01(audSpec[i]) * 255;
  histPos += dt * 30;
  var row = Math.floor(histPos), n = Math.min(row - histRow, HROWS);
  gl.bindTexture(gl.TEXTURE_2D, histTex);
  // The row after the newest is kept current too, so reading "now" never
  // blends with the oldest row on the other side of the ring.
  for (var r = row - n + 1; r <= row + 1; r++) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, r % HROWS, 64, 1, gl.RED, gl.UNSIGNED_BYTE, specBytes);
  histRow = row;
  if (row > HROWS * 4096) { histPos -= HROWS * 4096; histRow -= HROWS * 4096; }
}

// ── programs ────────────────────────────────────────────────────────────────
var program = null, U = {}, current = 0, pending = null, builtGen = -1, glFailed = false;
var parallel = null;
var gov = govNew({ budgetMs: 8 });
var MAX_AREA = 1920 * 1080;
var rawRT = null;
var LOOK = { exposure: 1, bloom: 0.7, threshold: 1, knee: 0.6, radius: 1, vignette: 0.35, grain: 0.022, aberration: 0, saturation: 1.04, time: 0 };

// Compiling a big shader can take a moment, so a switch compiles in the
// background and the old shader keeps playing until the new one is ready.
function startBuild(i) {
  var vs = gl.createShader(gl.VERTEX_SHADER), fs = gl.createShader(gl.FRAGMENT_SHADER), p = gl.createProgram();
  gl.shaderSource(vs, GLSL_FULLSCREEN_VS); gl.compileShader(vs);
  gl.shaderSource(fs, HEADER + SHADERS[i].src + FOOTER); gl.compileShader(fs);
  gl.attachShader(p, vs); gl.attachShader(p, fs); gl.linkProgram(p);
  return { i: i, vs: vs, fs: fs, p: p };
}
function dropBuild(b) { gl.deleteShader(b.vs); gl.deleteShader(b.fs); gl.deleteProgram(b.p); }
// Makes a finished build current. Returns an error text instead if it is broken.
function finishBuild(b) {
  if (!gl.getProgramParameter(b.p, gl.LINK_STATUS)) {
    var log = gl.getShaderInfoLog(b.fs) || gl.getProgramInfoLog(b.p) || 'unknown error';
    dropBuild(b);
    return String(log).trim();
  }
  gl.deleteShader(b.vs); gl.deleteShader(b.fs);
  if (program) gl.deleteProgram(program);
  program = b.p; current = b.i; U = {};
  for (var k = 0, n = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); k < n; k++) {
    var name = gl.getActiveUniform(program, k).name.replace(/\[0\]$/, '');
    U[name] = gl.getUniformLocation(program, name);
  }
  gl.useProgram(program);
  gl.uniform1i(U.iChannel0, 0); gl.uniform1i(U.iHistory, 1); gl.uniform1i(U.iNoise, 2); gl.uniform1i(U.iSmooth, 3);
  gl.uniform1f(U.iSampleRate, 48000);
  gl.uniform4f(U.iMouse, 0, 0, 0, 0);
  return '';
}
function wrapIndex(i) { return ((i % SHADERS.length) + SHADERS.length) % SHADERS.length; }
function announce(i) { showLabel(SHADERS[i].name + '  (' + (i + 1) + '/' + SHADERS.length + ')'); }
// Says which scenes were passed over because they would not compile, and what is
// showing instead. Stays up longer than the plain name.
function announceSkip(names, i) {
  showLabel(names + (names.indexOf(', ') > 0 ? ' do' : ' does') + ' not run on this graphics card. Showing ' + SHADERS[i].name + '  (' + (i + 1) + '/' + SHADERS.length + ')', 7000);
}
// Try shader i; step past any that will not compile here.
function useNow(i, dir) {
  var skipped = '';
  for (var tries = 0; tries < SHADERS.length; tries++) {
    var k = wrapIndex(i + tries * dir), err = finishBuild(startBuild(k));
    if (!err) { if (skipped) announceSkip(skipped, k); else announce(k); return; }
    skipped += (skipped ? ', ' : '') + SHADERS[k].name;
    console.error('shaderlab: ' + SHADERS[k].name + ': ' + err);
  }
  throw new Error('no shader compiled');
}
function request(i, dir, tries, skipped) {
  if (pending) dropBuild(pending.b);
  pending = { b: startBuild(i), dir: dir, tries: tries, skipped: skipped || '' };
  if (!pending.tries) announce(i);
}
function pollPending() {
  if (!pending) return;
  if (parallel && !gl.getProgramParameter(pending.b.p, parallel.COMPLETION_STATUS_KHR)) return;
  var job = pending, i = job.b.i, err = finishBuild(job.b);
  pending = null;
  if (!err) {
    viz.settings.set('shader', current);
    if (job.skipped) announceSkip(job.skipped, current);
    reveal = 0;
    return;
  }
  console.error('shaderlab: ' + SHADERS[i].name + ': ' + err);
  var skipped = (job.skipped ? job.skipped + ', ' : '') + SHADERS[i].name;
  showLabel(SHADERS[i].name + ' does not run on this graphics card, trying the next', 7000);
  if (job.tries < SHADERS.length) request(wrapIndex(i + job.dir), job.dir, job.tries + 1, skipped);
}

// ── name label + click-to-switch (plain DOM over the canvas) ────────────────
var label = document.createElement('div');
var labelTimer = null;
(function styleLabel(s) {
  s.position = 'fixed'; s.left = '10px'; s.bottom = '8px';
  s.font = '600 11px "JetBrains Mono", ui-monospace, monospace';
  s.color = 'rgba(255,255,255,0.85)';
  s.background = 'rgba(0,0,0,0.55)'; s.padding = '4px 9px'; s.borderRadius = '7px';
  s.pointerEvents = 'none'; s.opacity = '0'; s.transition = 'opacity 200ms';
  s.zIndex = '5'; s.maxWidth = 'calc(100% - 38px)';
})(label.style);
if (typeof document !== 'undefined' && document.body) document.body.appendChild(label);
function showLabel(text, ms) {
  label.textContent = text;
  label.style.opacity = '1';
  if (labelTimer) clearTimeout(labelTimer);
  labelTimer = setTimeout(function () { label.style.opacity = '0'; }, ms || 2200);
}
// Left third = previous, everywhere else = next. (Guarded: the node test
// harness's canvas stub has neither style nor events.)
if (gl && viz.canvas.style) viz.canvas.style.cursor = 'pointer';
if (typeof viz.canvas.addEventListener === 'function') {
  viz.canvas.addEventListener('click', function (ev) {
    if (!gl || glLost || glFailed) return;
    var dir = ev.clientX < viz.canvas.clientWidth / 3 ? -1 : 1;
    request(wrapIndex((pending ? pending.b.i : current) + dir), dir, 0);
  });
}

// ── WebGL frame ─────────────────────────────────────────────────────────────
var matA = new Float32Array(3), matB = new Float32Array(3), matHi = new Float32Array(3);
var glowA = new Float32Array(3), glowB = new Float32Array(3), palRaw = new Float32Array(15), dateV = new Float32Array(4), dateAt = 1e9;
// The colour a light of this hue has: bright whatever the album cover, but a
// dim colour stays a little dimmer and a grey one stays grey.
function emit(out, c) {
  var m = Math.max(c[0], c[1], c[2], 1e-4), k = (0.62 + 0.38 * Math.min(1, m)) / m;
  colSat(out, c, 1.5);
  out[0] *= k; out[1] *= k; out[2] *= k;
}
function rawHex(hex, at) {
  for (var i = 0; i < 3; i++) {
    var v = typeof hex === 'string' && hex.length >= 7 ? colHexDigit(hex.charCodeAt(1 + i * 2)) * 16 + colHexDigit(hex.charCodeAt(2 + i * 2)) : 128;
    palRaw[at + i] = v / 255;
  }
}
function themeUniforms(theme) {
  colTheme(theme);
  if (!colT.changed) return;
  var p = theme.palette;
  rawHex(theme.accent, 0); rawHex(theme.accent2, 3); rawHex(p && p[2] || theme.accent, 6); rawHex(p && p[3] || theme.accent2, 9); rawHex(p && p[4], 12);
  if (!(p && p[4])) { palRaw[12] = palRaw[13] = palRaw[14] = 0.05; }
  // Album colours are often pastel. As a surface under bright light that turns to
  // milk, so materials get a deeper, more saturated version of the same hue.
  colCap(colSat(matA, colT.accent, 1.45), 0.36); colCap(colSat(matB, colT.accent2, 1.45), 0.30);
  colCap(colScale(matHi, colT.highlight, 1), 0.62);
  emit(glowA, colT.accent); emit(glowB, colT.accent2);
}
function build() {
  parallel = gl.getExtension('KHR_parallel_shader_compile');
  initTextures();
  histPos = histRow = 0;
  program = null; pending = null;
  postInit({ samples: 0, levels: 6, depth: false });
  rawRT = rtNew({ hdr: false });
  var saved = viz.settings.get('shader');
  useNow(wrapIndex(typeof saved === 'number' && saved === saved ? Math.floor(saved) : 0), 1);
}
function drawGL(f, dt) {
  if (builtGen !== glGen) {
    try { build(); builtGen = glGen; }
    catch (e) { if (gl.isContextLost()) return; glFailed = true; showLabel('WebGL2 unavailable'); console.error('shaderlab: ' + (e && e.message || e)); return; }
  }
  pollPending();
  var look = SHADERS[current].look;
  if (look && timeAcc > WRAP) { timeAcc -= WRAP; flow = timeAcc; reveal = 0; }
  frameNo++;
  themeUniforms(f.theme || {});
  govBegin(gov);
  // Every shader here is paid for per pixel: never draw more than 1080p worth,
  // and let the governor go lower on a slow card.
  var k = Math.min(1, Math.sqrt(MAX_AREA / (glW * glH))) * gov.scale;
  var w = Math.max(1, Math.round(glW * k)), h = Math.max(1, Math.round(glH * k));
  gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);
  fillAudioRows(f);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.activeTexture(gl.TEXTURE1); pushHistory(dt);
  gl.activeTexture(gl.TEXTURE3); fillSmooth(f, dt);
  gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, noiseTex);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, audioTex);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 512, 2, gl.RED, gl.UNSIGNED_BYTE, texRow);
  if (look) { postResize(w, h); postBegin(); }
  else { rtResize(rawRT, w, h); rtBind(rawRT); }
  gl.bindTexture(gl.TEXTURE_2D, audioTex);        // the resizes above may have used unit 0
  gl.useProgram(program);
  gl.uniform3f(U.iResolution, w, h, 1);
  gl.uniform1f(U.iTime, timeAcc);
  gl.uniform1f(U.iTimeDelta, dt);
  gl.uniform1i(U.iFrame, frameNo);
  dateAt += dt;
  if (dateAt >= 1) {
    var d = new Date();
    dateV[0] = d.getFullYear(); dateV[1] = d.getMonth(); dateV[2] = d.getDate();
    dateV[3] = d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds() + d.getMilliseconds() / 1000;
    dateAt = 0;
  }
  gl.uniform4f(U.iDate, dateV[0], dateV[1], dateV[2], dateV[3] + dateAt);
  gl.uniform3f(U.iAccent, palRaw[0], palRaw[1], palRaw[2]);
  gl.uniform3f(U.iAccent2, palRaw[3], palRaw[4], palRaw[5]);
  gl.uniform3fv(U.iPalette, palRaw);
  gl.uniform1f(U.iBass, A.bass); gl.uniform1f(U.iMid, A.mid); gl.uniform1f(U.iTreble, A.treble); gl.uniform1f(U.iLevel, A.level);
  gl.uniform1f(U.iKick, A.kick); gl.uniform1f(U.iSnare, A.snare); gl.uniform1f(U.iHat, A.hat); gl.uniform1f(U.iReduced, A.reduced);
  if (look) {
    gl.uniform3fv(U.cA, matA); gl.uniform3fv(U.cB, matB); gl.uniform3fv(U.cHi, matHi); gl.uniform3fv(U.cBg, colT.bg);
    gl.uniform3fv(U.eA, glowA); gl.uniform3fv(U.eB, glowB);
    if (U.iTube) { fillTube(); gl.uniform1fv(U.iTube, tubeC); }
    gl.uniform1f(U.iFlow, flow); gl.uniform1f(U.iMean, A.mean);
    gl.uniform1f(U.iHead, histPos % HROWS);
    gl.uniform4fv(U.iBeats, beatAge); gl.uniform4fv(U.iBeatAmp, beatAmp);
  }
  gl.bindVertexArray(vao);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  if (look) {
    LOOK.bloom = look.bloom; LOOK.threshold = look.threshold; LOOK.vignette = look.vignette;
    LOOK.edges = look.edges; LOOK.exposure = look.exposure * reveal; LOOK.time = timeAcc % 64;
    postEnd(LOOK);
  } else {
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, rawRT.fbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    gl.blitFramebuffer(0, 0, w, h, 0, 0, glW, glH, gl.COLOR_BUFFER_BIT, w === glW && h === glH ? gl.NEAREST : gl.LINEAR);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  gl.bindVertexArray(null);
  govEnd(gov, dt);
}

// ── 2D fallback: no WebGL2 here, so draw one calm, honest spectrum ──────────
var bars2d = new Float32Array(48), grad2d = null, gradKey = '';
function draw2d(f, dt) {
  var ctx = fallbackCtx(f), w = f.size.width, h = f.size.height;
  if (!ctx || !(w > 0 && h > 0)) return;
  var th = f.theme || {}, a = th.accent || '#7c8cdc', b = th.accent2 || '#dc7c8c', key = a + b + w + 'x' + h;
  if (key !== gradKey) {
    gradKey = key;
    grad2d = ctx.createLinearGradient(0, 0, w, 0);
    if (grad2d && grad2d.addColorStop) { grad2d.addColorStop(0, a); grad2d.addColorStop(1, b); }
  }
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1 - Math.pow(0.7, dt * 60);       // the same trail at any frame rate
  ctx.fillStyle = '#050609';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = grad2d || a;
  var n = bars2d.length, gap = w * 0.94 / n, x0 = w * 0.03, mid = h * 0.56;
  for (var i = 0; i < n; i++) {
    var p = i / (n - 1) * 62, k = p | 0, v = audSpec[k] + (audSpec[k + 1] - audSpec[k]) * (p - k);
    v = clamp01((v - A.mean * 0.4) * 1.5) + 0.03 + 0.02 * Math.sin(timeAcc * 0.9 + i * 0.4);
    bars2d[i] = v;
    var x = x0 + i * gap, up = v * h * 0.46;
    ctx.globalAlpha = 0.16; ctx.fillRect(x - gap * 0.2, mid - up - gap * 0.3, gap * 1.1, up + gap * 0.3);
    ctx.globalAlpha = 0.9; ctx.fillRect(x, mid - up, gap * 0.66, up);
    ctx.globalAlpha = 0.2; ctx.fillRect(x, mid + 3, gap * 0.66, up * 0.55);
  }
  ctx.globalAlpha = 1;
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  for (i = 0; i < n; i++) ctx.fillRect(x0 + i * gap, mid - bars2d[i] * h * 0.46 - 2, gap * 0.66, 2);
}

if (!gl) showLabel('WebGL2 unavailable');

viz.on('frame', function (f) {
  if (!f || !f.size) return;
  var dt = f.dt;
  if (!(dt > 0)) dt = 0.016; else if (dt > 0.25) dt = 0.25;
  stepAudio(f, dt);
  if (gl && !glFailed) {
    if (glFrame()) drawGL(f, dt);
    if (!glFailed) return;
  }
  draw2d(f, dt);
});
