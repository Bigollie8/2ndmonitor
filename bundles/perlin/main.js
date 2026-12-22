// Perlin flow 2.0.1: a living engraving with locally illuminated beat currents.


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

//// KIT:particles
// Tens of thousands of soft points in one draw call. Needs: context, program.
// STATELESS particles: each one is four random numbers (aSeed), and its
// position is a pure function of those and of uniforms you advance with dt.
// Nothing is simulated or uploaded per frame, so 50,000 cost almost nothing on
// the CPU. This covers orbits, rain, snow, star fields, sparks on a curve,
// dust: anything whose path you can write as a formula.
//   var dust = partNew(20000);
//   var prog = glProgram(GLSL_PART_VS_HEAD + myParticleGlsl + GLSL_PART_VS_MAIN, GLSL_PART_FS, 'dust');
//   myParticleGlsl must define:
//     void particle(in vec4 s, out vec3 pos, out float size, out vec4 col)
//   (size is a radius in WORLD units; col.rgb is HDR linear colour, col.a fades)
//   draw: additive blend (gl.ONE, gl.ONE), depth test on, depth WRITE off:
//     partUniforms(prog.u, cam, minPixels);  partDraw(dust, count);
// Points smaller than `minPixels` are kept at that size and dimmed instead, so
// far particles do not shimmer or vanish.
var GLSL_PART_VS_HEAD = [
  '#version 300 es',
  'precision highp float;',
  'layout(location = 0) in vec4 aSeed;',
  'uniform mat4 uViewProj;',
  'uniform vec4 uPartScale;',   // proj[0][0], proj[1][1], minimum radius in NDC, unused
  'out vec2 vQ;',
  'out vec4 vCol;',
  ''
].join('\n');
var GLSL_PART_VS_MAIN = [
  '',
  'void main(){',
  '  vec3 pos; float size; vec4 col;',
  '  particle(aSeed, pos, size, col);',
  '  vec4 clip = uViewProj * vec4(pos, 1.0);',
  '  vec2 c = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1)) * 2.0 - 1.0;',
  '  float ndc = size * uPartScale.y / max(clip.w, 1e-4);',
  '  float k = max(uPartScale.z / max(ndc, 1e-6), 1.0);',
  '  col.a /= k * k;',
  '  clip.xy += c * size * k * uPartScale.xy;',
  '  vQ = c;',
  '  vCol = col;',
  '  gl_Position = clip;',
  '}'
].join('\n');
var GLSL_PART_FS = [
  '#version 300 es',
  'precision highp float;',
  'in vec2 vQ;',
  'in vec4 vCol;',
  'out vec4 o;',
  'void main(){',
  '  float d = dot(vQ, vQ);',
  '  float a = max(exp(-d * 4.5) - 0.011, 0.0);',   // a soft gaussian dot, exactly 0 at the quad edge
  '  o = vec4(vCol.rgb * vCol.a * a, 1.0);',
  '}'
].join('\n');
function partNew(count) {
  var seeds = new Float32Array(count * 4), s = 0x2545f491;
  for (var i = 0; i < seeds.length; i++) {
    // xorshift: the same cloud every run (Math.random would differ per reload)
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
    seeds[i] = (s >>> 0) / 4294967296;
  }
  var vao = gl.createVertexArray(), buf = gl.createBuffer();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, seeds, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
  gl.vertexAttribDivisor(0, 1);
  gl.bindVertexArray(null);
  return { vao: vao, buf: buf, count: count };
}
function partUniforms(u, cam, minPixels) {
  gl.uniformMatrix4fv(u.uViewProj, false, cam.viewProj);
  gl.uniform4f(u.uPartScale, cam.proj[0], cam.proj[5], 2 * (minPixels || 1) / Math.max(1, glH), 0);
}
function partDraw(p, n) {
  gl.bindVertexArray(p.vao);
  gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n === undefined ? p.count : Math.min(n, p.count));
}

// SIMULATED particles (transform feedback), for motion that depends on its own
// past: fluids, flocking, things blown about by a curl-noise wind. Each
// particle is two vec4 (use them as you like: position+life, velocity+seed).
//   var sim = simNew(30000, updateGlsl, function (i, out, at) { out[at] = ...8 floats });
//   updateGlsl is the body of a vertex shader with inputs aA, aB, uniforms uDt,
//   uTime (add your own), which must write vA and vB:
//     'void main(){ vec3 p = aA.xyz + aB.xyz * uDt; ... vA = vec4(p, life); vB = aB; }'
//   each frame:  gl.useProgram(sim.prog.prog); set uDt (clamp it to 1/30) and
//                your uniforms; simStep(sim);
//   to draw: a program whose vertex shader reads
//     layout(location = 4) in vec4 aA;  layout(location = 5) in vec4 aB;
//   and expands a quad from gl_VertexID like GLSL_PART_VS_MAIN; simDraw(sim).
function simNew(count, updateGlsl, init) {
  var vs = '#version 300 es\nprecision highp float;\nlayout(location = 0) in vec4 aA;\nlayout(location = 1) in vec4 aB;\n' +
    'out vec4 vA;\nout vec4 vB;\nuniform float uDt;\nuniform float uTime;\n' + updateGlsl;
  var prog = glProgram(vs, '#version 300 es\nprecision lowp float;\nout vec4 o;\nvoid main(){ o = vec4(0.0); }', 'sim update', ['vA', 'vB']);
  var data = new Float32Array(count * 8), s = { prog: prog, count: count, buf: [], upd: [], draw: [], cur: 0 }, i, k;
  for (i = 0; i < count; i++) init(i, data, i * 8);
  for (k = 0; k < 2; k++) {
    var b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_COPY);
    s.buf.push(b);
    for (var pass = 0; pass < 2; pass++) {
      var vao = gl.createVertexArray(), base = pass ? 4 : 0;
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      for (i = 0; i < 2; i++) {
        gl.enableVertexAttribArray(base + i);
        gl.vertexAttribPointer(base + i, 4, gl.FLOAT, false, 32, i * 16);
        if (pass) gl.vertexAttribDivisor(base + i, 1);
      }
      (pass ? s.draw : s.upd).push(vao);
    }
  }
  gl.bindVertexArray(null);
  gl.bindBuffer(gl.ARRAY_BUFFER, null);
  return s;
}
function simStep(s) {
  var dst = 1 - s.cur;
  gl.bindVertexArray(s.upd[s.cur]);
  gl.bindBuffer(gl.ARRAY_BUFFER, null);   // a buffer may not be read and written at once
  gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, s.buf[dst]);
  gl.enable(gl.RASTERIZER_DISCARD);
  gl.beginTransformFeedback(gl.POINTS);
  gl.drawArrays(gl.POINTS, 0, s.count);
  gl.endTransformFeedback();
  gl.disable(gl.RASTERIZER_DISCARD);
  gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
  s.cur = dst;
}
function simDraw(s, n) {
  gl.bindVertexArray(s.draw[s.cur]);
  gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n === undefined ? s.count : Math.min(n, s.count));
}
//// /KIT:particles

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

// ── The drawing ───────────────────────────────────────────────────────────
// The curl is the analytic derivative of gradient noise: smooth, continuous,
// divergence-free currents rather than particles chasing a scalar angle.
var BEAT_FIELD = `
uniform vec2 uDomain;
uniform vec4 uVortex[6]; // normalised centre, signed amplitude, age in seconds
uniform float uGust,uGustStrength,uReduced;
float beatLight(vec2 p){
  float light=0.;
  for(int j=0;j<6;j++){
    vec2 d=p-uVortex[j].xy*uDomain;
    light+=abs(uVortex[j].z)*exp(-uVortex[j].w/.4)*exp(-dot(d,d)/.065);
  }
  return min(light,1.8)*mix(1.,.24,uReduced);
}
float gustCrest(vec2 p){
  float along=uDomain.x>=uDomain.y?p.x/uDomain.x:p.y/uDomain.y;
  return exp(-pow((along-uGust)*16.,2.))*uGustStrength;
}
`;
var FLOW = BEAT_FIELD + `
uniform vec4 uAudio;
uniform float uFieldTime;
vec2 hash2(vec2 p){
  vec3 p3=fract(vec3(p.xyx)*vec3(.1031,.1030,.0973));
  p3+=dot(p3,p3.yzx+33.33);
  return fract((p3.xx+p3.yz)*p3.zy)*2.-1.;
}
// Gradient of quintic-interpolated 2D Perlin noise.
vec2 gradient(vec2 p){
  vec2 i=floor(p),f=fract(p);
  vec2 a=hash2(i),b=hash2(i+vec2(1,0)),c=hash2(i+vec2(0,1)),d=hash2(i+1.);
  float va=dot(a,f),vb=dot(b,f-vec2(1,0)),vc=dot(c,f-vec2(0,1)),vd=dot(d,f-1.);
  vec2 u=f*f*f*(f*(f*6.-15.)+10.);
  vec2 du=30.*f*f*(f*(f-2.)+1.);
  return mix(mix(a,b,u.x),mix(c,d,u.x),u.y)
    +du*vec2(mix(vb-va,vd-vc,u.y),mix(vc-va,vd-vb,u.x));
}
vec2 flow(vec2 p){
  vec2 q=p*(1.65+uAudio.y*.65)+vec2(uFieldTime*.11,uFieldTime*.075);
  vec2 g=gradient(q)+gradient(q*2.13+11.7)*(.16+uAudio.z*.13);
  vec2 v=vec2(g.y,-g.x)*.85;
  v+=uDomain.x>=uDomain.y?vec2(.32,.03):vec2(.03,.32);
  for(int j=0;j<6;j++){
    vec2 d=p-uVortex[j].xy*uDomain;
    float rr=dot(d,d);
    float impulse=3.+18.*exp(-uVortex[j].w/.3);
    v+=vec2(-d.y,d.x)*uVortex[j].z*exp(-uVortex[j].w/1.35)*exp(-rr/.065)*impulse*mix(1.,.24,uReduced);
  }
  vec2 comb=uDomain.x>=uDomain.y?vec2(1.8,.08):vec2(.08,1.8);
  v=mix(v,comb,min(.88,gustCrest(p)*.88));
  return v;
}
`;
var UPDATE = FLOW + `
void main(){
  vec2 old=aA.xy;
  vec2 p=old*uDomain;
  float speed=.15+uAudio.x*.64;
  vec2 v=flow(p);
  p+=flow(p+v*uDt*speed*.5)*uDt*speed;
  vec2 uv=p/uDomain;
  float age=aA.z+uDt, seed=aA.w;
  if(age>aB.w || min(uv.x,uv.y)<-.015 || max(uv.x,uv.y)>1.015){
    seed=fract(seed*17.713+ .173);
    uv=hash2(vec2(seed*197.,uTime))*.5+.5;
    // Feed the upstream margin as well as the interior; start edge seeds lit.
    bool edge=seed<.3;
    if(edge){if(uDomain.x>=uDomain.y)uv.x=-.009;else uv.y=-.009;}
    age=edge?.55:0.; old=uv;
  }
  vA=vec4(uv,age,seed);
  vB=vec4(old,aB.z,aB.w);
}
`;
var STRAND_VS = `#version 300 es
precision highp float;
layout(location=4) in vec4 aA;
layout(location=5) in vec4 aB;
uniform vec2 uSize;
uniform vec4 uDraw;
uniform float uHead;
uniform float uFieldTime;
uniform vec3 uColA,uColB,uColC,uColD,uColE,uHot;
uniform vec4 uWeights;
out vec2 vQ;
out vec3 vCol;
out float vLife;
` + BEAT_FIELD + `
void main(){
  vec2 p=aA.xy*uSize, prev=aB.xy*uSize;
  vec2 d=p-prev;
  float len=length(d);
  vec2 dir=len>.0001?d/len:vec2(1,0);
  vec2 norm=vec2(-dir.y,dir.x);
  vec2 q=vec2(float(gl_VertexID&1),float((gl_VertexID>>1)&1)*2.-1.);
  float local=beatLight(aA.xy*uDomain), crest=gustCrest(aA.xy*uDomain);
  float width=uDraw.x*(1.+local*.35+crest*.12);
  vec2 pos=mix(prev-dir*width,p+dir*width,q.x)+norm*q.y*width;
  if(uHead>.5)pos=p+vec2(q.x*2.-1.,q.y)*width;
  gl_Position=vec4(pos/uSize*2.-1.,0,1);
  vQ=vec2(q.x,q.y);
  // Coherent, slowly drifting colour streams; all five spectral groups matter.
  float hue=.5+.5*sin(aA.x*5.8+aA.y*3.4+uFieldTime*.8+sin(aA.y*8.-uFieldTime*.3)*.55+aB.z*.22);
  vec3 col=mix(uColA,uColB,smoothstep(uWeights.x-.035,uWeights.x+.035,hue));
  col=mix(col,uColC,smoothstep(uWeights.y-.025,uWeights.y+.025,hue));
  col=mix(col,uColD,smoothstep(uWeights.z-.025,uWeights.z+.025,hue));
  col=mix(col,uColE,smoothstep(uWeights.w-.025,uWeights.w+.025,hue));
  col=mix(col,uHot,step(.985,aA.w)*uDraw.w*.25);
  vCol=col;
  if(uHead>.5)vCol=mix(col,uHot,.55);
  vLife=smoothstep(0.,.5,aA.z)*smoothstep(0.,.7,aB.w-aA.z)*uDraw.y;
  vLife*=min(1.,len/max(width,.01))*uDraw.z;
  vLife*=1.+local*5.+crest*.7;
  if(uHead>.5)vLife=smoothstep(0.,.4,aA.z)*smoothstep(0.,.6,aB.w-aA.z)*uDraw.y;
}
`;
var STRAND_FS = `#version 300 es
precision highp float;
in vec2 vQ;
in vec3 vCol;
in float vLife;
out vec4 o;
void main(){
  float a=exp(-vQ.y*vQ.y*3.5);
  a*=smoothstep(0.,.13,vQ.x)*(1.-smoothstep(.87,1.,vQ.x));
  o=vec4(vCol*vLife*a,0);
}
`;
var HEAD_FS = `#version 300 es
precision highp float;
in vec2 vQ;
in vec3 vCol;
in float vLife;
out vec4 o;
void main(){
  vec2 p=vec2(vQ.x*2.-1.,vQ.y);
  float a=max(0.,exp(-dot(p,p)*4.)-.018);
  o=vec4(vCol*vLife*a,0);
}
`;
var FADE_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
uniform float uDecay;
uniform float uFloor;
uniform float uDt;
out vec4 o;
` + BEAT_FIELD + `
void main(){
  vec2 p=vUv*uDomain;
  // Keep the stored linework sharp; only freshly advected particles turn.
  float local=beatLight(p);
  vec3 c=texture(uTex,vUv).rgb*uDecay*exp(-uDt*local*6.);
  o=vec4(max(c-vec3(uFloor),vec3(0)),1);
}
`;
var BLOOM_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uPixel;
out vec4 o;
void main(){
  vec3 c=vec3(0);
  for(int x=-1;x<=1;x++)for(int y=-1;y<=1;y++){
    c+=texture(uTex,vUv+vec2(x,y)*uPixel*2.).rgb;
  }
  o=vec4(c/9.,1);
}
`;
var DISPLAY_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex,uBloom;
uniform vec2 uPixel;
uniform vec3 uBg,uHot;
uniform float uTime,uLevel;
out vec4 o;
float lum(vec3 x){return dot(x,vec3(.2126,.7152,.0722));}
` + BEAT_FIELD + `
void main(){
  vec3 c=texture(uTex,vUv).rgb;
  float l=lum(c);
  float dx=lum(texture(uTex,vUv+vec2(uPixel.x,0)).rgb)-lum(texture(uTex,vUv-vec2(uPixel.x,0)).rgb);
  float dy=lum(texture(uTex,vUv+vec2(0,uPixel.y)).rgb)-lum(texture(uTex,vUv-vec2(0,uPixel.y)).rgb);
  float rake=clamp((dx+dy)*3.,-.2,.35);
  c=c*(1.+rake)+uHot*max(0.,rake)*.12;
  vec3 bloom=vec3(0);
  for(int x=-1;x<=1;x++)for(int y=-1;y<=1;y++){
    bloom+=texture(uBloom,vUv+vec2(x,y)*uPixel*6.).rgb;
  }
  // Unsharp relief retains bright individual crests and open dark channels.
  c=max(c-bloom*(.055),vec3(0))*1.18+bloom*.008;
  float local=beatLight(vUv*uDomain),crest=gustCrest(vUv*uDomain);
  c*=1.+local*4.+crest*.45;
  vec2 p=(vUv-.5)*vec2(1.15,1.);
  float vignette=1.-.55*dot(p,p);
  c+=uBg*(.6+.4*cos(vUv.x*5.+vUv.y*3.+uTime*.07));
  c*=vignette*(1.3+uLevel*.8);
  c=c/(1.+lum(c));
  c=pow(max(c,vec3(0)),vec3(1./2.2));
  float grain=fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*43758.5453)-.5;
  o=vec4(c+grain*.009,1);
}
`;

var bass=envNew(.07,.45), mid=envNew(.12,.65), treble=envNew(.04,.3), level=envNew(.2,.8);
var energy=envNew(.05,.4);
var kick=beatNew(), snare=beatNew(), hat=beatNew(.18);
var vortices=new Float32Array(24), weights=new Float32Array(4);
var time=0, fieldTime=0, gust=2, gustStrength=0, vortexIndex=0, reduced=false;
var spectrumGroups=new Float32Array(5), colourE=new Float32Array(3);
var domain=new Float32Array(2), G=null, builtGen=-1, glFailed=false;
var gov=govNew({budgetMs:5}), fade2=0;
var fbAccent='',fbAccent2='',fbBackground='';
function cssColour(c){
  return '#'+channelHex(c[0])+channelHex(c[1])+channelHex(c[2]);
}
function channelHex(c){
  c=c<=.0031308?12.92*c:1.055*Math.pow(c,1/2.4)-.055;
  return Math.round(Math.min(1,Math.max(0,c))*255).toString(16).padStart(2,'0');
}
function prepareColours(theme){
  colTheme(theme);
  if(colT.changed||!fbAccent){
    colLift(colT.accent,.27);colLift(colT.accent2,.27);colLift(colT.support,.19);
    colourE.set(colT.bg);colLift(colourE,.16);
    fbAccent=cssColour(colT.accent);fbAccent2=cssColour(colT.accent2);fbBackground=cssColour(colT.bg);
  }
}
function stepAudio(f,dt){
  var b=f.bands||{}, on=f.onset||{};
  envStep(bass,b.bass||0,dt); envStep(mid,b.mid||0,dt);
  envStep(treble,b.treble||0,dt); envStep(level,f.level||0,dt);
  envStep(energy,Math.min(1,(f.level||0)*.9+(b.bass||0)*.65),dt);
  beatStep(kick,on.kick||0,dt,.3); beatStep(snare,on.snare||0,dt,.4); beatStep(hat,on.hat||0,dt,.12);
  audSpectrum(f,dt,.12,.6);
  time+=dt; reduced=!!f.reducedMotion;
  fieldTime+=dt*(.1+mid.v*.24)*(reduced?.25:1);
  for(var i=0;i<6;i++)vortices[i*4+3]+=dt;
  if(kick.hit){
    var j=(vortexIndex++%6)*4;
    var along=.18+.64*(vortexIndex%2),across=.5+Math.sin(vortexIndex*1.7+fieldTime*.2)*.18;
    var wide=f.size.width>=f.size.height;
    vortices[j]=wide?along:across;vortices[j+1]=wide?across:along;
    vortices[j+2]=(.35+kick.strength*1.4)*(vortexIndex%2?1:-1);
    vortices[j+3]=0;
  }
  // Do not restart a travelling crest on a snare roll before it crosses.
  if(snare.hit&&!reduced&&gust>1.15){gust=-.12;gustStrength=Math.min(1,.35+snare.strength);}
  if(reduced){gust=2;gustStrength=0;}
  else if(gust<1.3)gust+=dt*1.8;else gustStrength=0;
  spectrumGroups.fill(.08);
  for(i=0;i<64;i++)spectrumGroups[Math.min(4,(i*5/64)|0)]+=audSpec[i]/13;
  spectrumGroups[0]*=2.6;spectrumGroups[1]*=2.6;
  spectrumGroups[3]*=.7;spectrumGroups[4]*=.65;
  var total=0,cumulative=0;
  for(i=0;i<5;i++)total+=spectrumGroups[i];
  for(i=0;i<4;i++){cumulative+=spectrumGroups[i];weights[i]=cumulative/total;}
}
function beatUniforms(u){
  gl.uniform2fv(u.uDomain,domain);gl.uniform4fv(u.uVortex,vortices);
  gl.uniform1f(u.uGust,gust);gl.uniform1f(u.uGustStrength,gustStrength);gl.uniform1f(u.uReduced,reduced?1:0);
}
function strandUniforms(u){
  beatUniforms(u);gl.uniform1f(u.uFieldTime,fieldTime);
  gl.uniform3fv(u.uColA,colT.accent);gl.uniform3fv(u.uColB,colT.accent2);gl.uniform3fv(u.uColC,colT.support);
  gl.uniform3fv(u.uColD,colT.highlight);gl.uniform3fv(u.uColE,colourE);gl.uniform3fv(u.uHot,colT.hot);
  gl.uniform4fv(u.uWeights,weights);
}
function target(){return {tex:gl.createTexture(),fbo:gl.createFramebuffer(),w:0,h:0,hdr:glCaps.hdr};}
function resizeTarget(r,w,h){
  if(r.w===w&&r.h===h)return;
  r.w=w;r.h=h;
  gl.bindTexture(gl.TEXTURE_2D,r.tex);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D,0,r.hdr?gl.RGBA16F:gl.RGBA8,w,h,0,gl.RGBA,r.hdr?gl.HALF_FLOAT:gl.UNSIGNED_BYTE,null);
  gl.bindFramebuffer(gl.FRAMEBUFFER,r.fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,r.tex,0);
  if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE){
    if(!r.hdr)throw new Error('Perlin trail target unavailable');
    r.hdr=false;r.w=0;resizeTarget(r,w,h);return;
  }
  gl.clearColor(0,0,0,1);gl.clear(gl.COLOR_BUFFER_BIT);
}
function bindTarget(r){gl.bindFramebuffer(gl.FRAMEBUFFER,r?r.fbo:null);gl.viewport(0,0,r?r.w:glW,r?r.h:glH);}
function textureAt(tex,n){gl.activeTexture(gl.TEXTURE0+n);gl.bindTexture(gl.TEXTURE_2D,tex);}
function initParticle(i,a,k){
  a[k]=Math.random();a[k+1]=Math.random();a[k+2]=Math.random()*4.;a[k+3]=Math.random();
  a[k+4]=a[k];a[k+5]=a[k+1];a[k+6]=Math.random();a[k+7]=4+Math.random()*4;
}
function buildGL(){
  return {sim:simNew(32000,UPDATE,initParticle),strand:glProgram(STRAND_VS,STRAND_FS,'Perlin strands'),head:glProgram(STRAND_VS,HEAD_FS,'Perlin heads'),
    fade:glProgram(GLSL_FULLSCREEN_VS,FADE_FS,'Perlin persistence'),
    bloom:glProgram(GLSL_FULLSCREEN_VS,BLOOM_FS,'Perlin glow'),
    display:glProgram(GLSL_FULLSCREEN_VS,DISPLAY_FS,'Perlin relief'),
    trail:[target(),target()],blur:target(),cur:0,w:0,h:0,age:0,fadeSteps:0};
}
function drawGL(f,dt){
  if(builtGen!==glGen){try{G=buildGL();builtGen=glGen;}catch(e){if(gl.isContextLost())return;glFailed=true;console.error(e.message);return;}}
  govBegin(gov);
  var scale=Math.min(1,1440/glH)*gov.scale,w=Math.max(1,Math.round(glW*scale)),h=Math.max(1,Math.round(glH*scale));
  if(G.w!==w||G.h!==h){
    resizeTarget(G.trail[0],w,h);resizeTarget(G.trail[1],w,h);resizeTarget(G.blur,Math.max(1,w>>2),Math.max(1,h>>2));
    G.w=w;G.h=h;G.age=0;
  }
  G.age+=dt;
  domain[0]=w/Math.min(w,h);domain[1]=h/Math.min(w,h);
  gl.disable(gl.DEPTH_TEST);gl.disable(gl.CULL_FACE);gl.disable(gl.BLEND);
  var u=G.sim.prog.u;gl.useProgram(G.sim.prog.prog);
  gl.uniform1f(u.uDt,dt);gl.uniform1f(u.uTime,time);gl.uniform1f(u.uFieldTime,fieldTime);
  beatUniforms(u);
  gl.uniform4f(u.uAudio,reduced?Math.min(.18,bass.v):bass.v,mid.v,treble.v,reduced?0:snare.pulse);
  simStep(G.sim);
  var src=G.trail[G.cur],dst=G.trail[1-G.cur];
  bindTarget(dst);gl.useProgram(G.fade.prog);u=G.fade.u;
  beatUniforms(u);gl.uniform1f(u.uDt,dt);
  textureAt(src.tex,0);gl.uniform1i(u.uTex,0);
  var persistence=.85+level.v*.85;
  G.fadeSteps+=dt*60;var fadeFrames=Math.floor(G.fadeSteps);G.fadeSteps-=fadeFrames;
  gl.uniform1f(u.uDecay,Math.exp(-(src.hdr?dt:fadeFrames/60)/persistence));
  gl.uniform1f(u.uFloor,src.hdr?.00007*dt*60:fadeFrames/255);
  glDrawFullscreen();
  gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE);
  gl.useProgram(G.strand.prog);u=G.strand.u;
  gl.uniform2f(u.uSize,w,h);
  strandUniforms(u);
  gl.uniform1f(u.uHead,0);
  gl.uniform4f(u.uDraw,Math.max(.65,Math.min(w,h)/950),(.027+energy.v*.025)/(1.+level.v*3.),Math.min(1,G.age*2),reduced?0:hat.pulse);
  simDraw(G.sim,Math.round(Math.max(12000,Math.min(32000,w*h/28))*(.65+gov.scale*.35)));
  gl.disable(gl.BLEND);G.cur=1-G.cur;
  bindTarget(G.blur);gl.useProgram(G.bloom.prog);u=G.bloom.u;
  textureAt(dst.tex,0);gl.uniform1i(u.uTex,0);gl.uniform2f(u.uPixel,1/w,1/h);glDrawFullscreen();
  bindTarget(null);gl.useProgram(G.display.prog);u=G.display.u;
  textureAt(dst.tex,0);textureAt(G.blur.tex,1);gl.uniform1i(u.uTex,0);gl.uniform1i(u.uBloom,1);
  gl.uniform2f(u.uPixel,1/w,1/h);gl.uniform3fv(u.uBg,colT.bg);gl.uniform3fv(u.uHot,colT.hot);
  beatUniforms(u);gl.uniform1f(u.uTime,time);gl.uniform1f(u.uLevel,reduced?level.v*.5:energy.v);glDrawFullscreen();
  // A few points of light sit above the accumulated drawing. Hats illuminate
  // only these tiny heads, never the screen, and bass gives them more body.
  gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE);
  gl.useProgram(G.head.prog);u=G.head.u;
  gl.uniform2f(u.uSize,glW,glH);gl.uniform1f(u.uHead,1);
  strandUniforms(u);
  gl.uniform4f(u.uDraw,(1.+bass.v*1.2)*Math.max(1,glH/720),.38+treble.v*.4+(reduced?0:hat.pulse*.7),1,0);
  simDraw(G.sim,480);gl.disable(gl.BLEND);
  govEnd(gov,dt);
}

// Canvas fallback: 500 fine tracers, fixed integration substeps, and stepped
// fades so sub-byte alpha never leaves permanent trails on 8-bit canvases.
var FP=new Float64Array(500*5), FPprev=new Float64Array(1000), fbTime=0, fbAccum=0;
for(var fi=0;fi<500;fi++){
  FP[fi*5]=Math.random();FP[fi*5+1]=Math.random();FP[fi*5+2]=Math.random()*5;FP[fi*5+3]=Math.random();FP[fi*5+4]=4+Math.random()*4;
}
function noise2(x,y){
  var ix=Math.floor(x),iy=Math.floor(y),fx=x-ix,fy=y-iy;
  var ux=fx*fx*fx*(fx*(fx*6-15)+10),uy=fy*fy*fy*(fy*(fy*6-15)+10);
  var a=Math.sin(ix*127.1+iy*311.7)*43758.5453,b=Math.sin((ix+1)*127.1+iy*311.7)*43758.5453;
  var c=Math.sin(ix*127.1+(iy+1)*311.7)*43758.5453,d=Math.sin((ix+1)*127.1+(iy+1)*311.7)*43758.5453;
  a=(a-Math.floor(a))*6.283;b=(b-Math.floor(b))*6.283;c=(c-Math.floor(c))*6.283;d=(d-Math.floor(d))*6.283;
  a=Math.cos(a)*fx+Math.sin(a)*fy;b=Math.cos(b)*(fx-1)+Math.sin(b)*fy;
  c=Math.cos(c)*fx+Math.sin(c)*(fy-1);d=Math.cos(d)*(fx-1)+Math.sin(d)*(fy-1);
  return (a+(b-a)*ux)*(1-uy)+(c+(d-c)*ux)*uy;
}
function draw2d(f,dt){
  var ctx=fallbackCtx(f);if(!ctx)return;
  var w=f.size.width,h=f.size.height;if(!(w>0&&h>0))return;
  var unit=Math.min(w,h),dx=w/unit,dy=h/unit;
  var speed=.12+(reduced?Math.min(.18,bass.v):bass.v)*.36;
  fade2+=dt*60;
  if(fade2>.9){ctx.globalAlpha=1-Math.pow(.95,fade2);ctx.fillStyle=fbBackground;ctx.fillRect(0,0,w,h);fade2=0;}
  for(var i=0;i<500;i++){FPprev[i*2]=FP[i*5];FPprev[i*2+1]=FP[i*5+1];}
  fbAccum+=dt;
  while(fbAccum>=1/120-1e-8){
    fbAccum-=1/120;fbTime+=1/120;
    for(i=0;i<500;i++){
      var k=i*5,x=FP[k]*dx*1.8+fbTime*.015,y=FP[k+1]*dy*1.8,ep=.008;
      var vx=(noise2(x,y+ep)-noise2(x,y-ep))/(2*ep)+.3;
      var vy=-(noise2(x+ep,y)-noise2(x-ep,y))/(2*ep);
      FP[k]+=vx*speed/120/dx;FP[k+1]+=vy*speed/120/dy;FP[k+2]+=1/120;
      if(FP[k]<0||FP[k]>1||FP[k+1]<0||FP[k+1]>1||FP[k+2]>FP[k+4]){
        FP[k]=Math.random();FP[k+1]=Math.random();FP[k+2]=0;FPprev[i*2]=FP[k];FPprev[i*2+1]=FP[k+1];
      }
    }
  }
  ctx.globalCompositeOperation='lighter';ctx.lineWidth=.7;
  for(i=0;i<500;i++){
    k=i*5;ctx.strokeStyle=ctx.fillStyle=FP[k+3]>.5?fbAccent:fbAccent2;
    ctx.globalAlpha=Math.min(1,FP[k+2]*2,(FP[k+4]-FP[k+2])*2)*.4;
    ctx.beginPath();ctx.moveTo(FPprev[i*2]*w,FPprev[i*2+1]*h);ctx.lineTo(FP[k]*w,FP[k+1]*h);ctx.stroke();
    ctx.globalAlpha*=Math.min(1,dt*60);ctx.beginPath();ctx.arc(FP[k]*w,FP[k+1]*h,.65+bass.v*.65,0,Math.PI*2);ctx.fill();
  }
  ctx.globalAlpha=1;ctx.globalCompositeOperation='source-over';
}
viz.on('frame',function(f){
  if(!f||!f.size||!(f.size.width>0&&f.size.height>0))return;
  var dt=f.dt;if(!(dt>0))dt=1/60;else if(dt>.25)dt=.25;
  stepAudio(f,dt);
  prepareColours(f.theme);
  if(gl&&!glFailed){if(glFrame())drawGL(f,dt);if(!glFailed)return;}
  draw2d(f,dt);
});
