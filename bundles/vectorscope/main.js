// Vectorscope 2.0.2 — phosphor stereo instrument.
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

//// KIT:buffers
// Vertex arrays, instancing, small textures. Needs: context.
// glMesh(mesh) uploads a mesh from KIT:mesh and returns { vao, count, type }.
// glInstances(m, data, layout) adds per-instance attributes to that vertex
// array: layout is a list of [location, componentCount] read from one
// interleaved Float32Array. Draw with glDraw(m, instanceCount).
function glMesh(mesh) {
  var vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  function attr(loc, data, size) {
    if (!data) return;
    var b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
  }
  attr(0, mesh.pos, 3);
  attr(1, mesh.nrm, 3);
  attr(2, mesh.uv, 2);
  attr(3, mesh.bary, 3);
  var count = mesh.pos.length / 3, type = 0;
  if (mesh.idx) {
    var ib = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.idx, gl.STATIC_DRAW);
    count = mesh.idx.length;
    type = mesh.idx instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
  }
  gl.bindVertexArray(null);
  return { vao: vao, count: count, type: type, inst: null };
}

// data: Float32Array, `stride` floats per instance. `first` skips instances,
// so several meshes can share one instance buffer (pass the same glBuffer).
function glInstances(m, bufferOrData, layout, stride, first) {
  var buf = bufferOrData;
  if (bufferOrData instanceof Float32Array) {
    buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, bufferOrData, gl.STATIC_DRAW);
  }
  gl.bindVertexArray(m.vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  var off = (first || 0) * stride * 4, at = 0;
  for (var i = 0; i < layout.length; i++) {
    var loc = layout[i][0], size = layout[i][1];
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride * 4, off + at * 4);
    gl.vertexAttribDivisor(loc, 1);
    at += size;
  }
  gl.bindVertexArray(null);
  m.inst = buf;
  return buf;
}

function glDraw(m, instances) {
  gl.bindVertexArray(m.vao);
  if (instances === undefined) {
    if (m.type) gl.drawElements(gl.TRIANGLES, m.count, m.type, 0);
    else gl.drawArrays(gl.TRIANGLES, 0, m.count);
  } else if (instances > 0) {
    if (m.type) gl.drawElementsInstanced(gl.TRIANGLES, m.count, m.type, 0, instances);
    else gl.drawArraysInstanced(gl.TRIANGLES, 0, m.count, instances);
  }
}

// A small data texture (audio rows, colour ramps, lookup tables).
// internal/format/type e.g. (gl.R8, gl.RED, gl.UNSIGNED_BYTE) or
// (gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE) for colours you want linear.
function glDataTex(w, h, internal, format, type, filter) {
  var t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter || gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter || gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}
function glBindTex(unit, tex) {
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, tex);
}
//// /KIT:buffers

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

// ── Instrument state: fixed storage, shared by GPU and fallback ──
var energy = new Float32Array(1024);
var samples = new Float32Array(2048), history = new Float32Array(300), hCorr = new Float32Array(300);
hCorr.fill(1);
var signalPower=0;
var count=0, corrSmooth=1, widthSmooth=0, balance=0, clock=0, histClock=0, histHead=0;
var bass=envNew(.05,.4), midEnv=envNew(.07,.3), treble=envNew(.04,.25), level=envNew(.05,.3), kick=envNew(.02,.2), snare=envNew(.03,.25), hat=envNew(.02,.15);
var layout={w:0,h:0,cx:0,cy:0,d:0,x:0,y:0,rw:0,rh:0,pad:0,small:false,tall:false};
var beam=new Float32Array(3), ghost=new Float32Array(3), uiAccent='#a8d6d0', uiSecondary='#abb8c9';
var lastTheme='', uiClock=1, G=null, builtGen=-1, glFailed=false, historyVersion=0;
function audioStep(f,dt){
 clock+=dt; var L=f.waveformL||f.waveform, R=f.waveformR||f.waveform;
 count=L&&R?Math.min(1024,L.length,R.length):0;
 var dot=0,nl=0,nr=0,ss=0;
 for(var i=0;i<count;i++){
  var l=(L[i]-128)/127,r=(R[i]-128)/127,m=(l+r)*.5,s=(l-r)*.5;
  energy[i]=i?1/(1+Math.hypot(s-samples[(i-1)*2],m-samples[(i-1)*2+1])*65):1;
  samples[i*2]=s; samples[i*2+1]=m;
  dot+=l*r; nl+=l*l; nr+=r*r; ss+=Math.abs(s);
 }
 signalPower=nl+nr;
 var den=Math.sqrt(nl*nr), c=den>1e-9?dot/den:1, wid=count?Math.min(1,ss/count*3):0;
 // Preserve the original meter's exact ballistics.
 corrSmooth+=(c-corrSmooth)*Math.min(1,dt*6); widthSmooth+=(wid-widthSmooth)*Math.min(1,dt*6);
 balance+=((nl+nr>1e-9?(nr-nl)/(nr+nl):0)-balance)*Math.min(1,dt*6);
 histClock+=dt;
 while(histClock>=1/30){histClock-=1/30; history[histHead]=widthSmooth;hCorr[histHead]=corrSmooth;histHead=(histHead+1)%300;historyVersion++;}
 var b=f.bands||{},o=f.onset||{};
 envStep(bass,b.bass||0,dt);envStep(midEnv,b.mid||0,dt);envStep(treble,b.treble||0,dt);envStep(level,f.level||0,dt);
 envStep(kick,f.reducedMotion?0:o.kick||0,dt);envStep(snare,f.reducedMotion?0:o.snare||0,dt);envStep(hat,f.reducedMotion?0:o.hat||0,dt);
 if(f.reducedMotion){kick.v=0;snare.v=0;hat.v=0;}
 colTheme(f.theme);colMix(beam,colT.accent,colWhite,.10);colMix(ghost,colT.accent2,colWhite,.12);
 var a=f.theme&&f.theme.accent||'#889999', b2=f.theme&&f.theme.accent2||a;
 if(lastTheme!==a+b2){lastTheme=a+b2;uiAccent=cssColor(beam);uiSecondary=cssColor(ghost);uiClock=1;}
}
function cssColor(c){return 'rgb('+Math.round(Math.pow(c[0],1/2.2)*255)+','+Math.round(Math.pow(c[1],1/2.2)*255)+','+Math.round(Math.pow(c[2],1/2.2)*255)+')';}
function place(w,h){
 var q=layout; q.w=w;q.h=h;q.pad=Math.max(8,Math.min(w,h)*.045);q.tall=w/h<1.18;q.small=h<230||w<400;
 if(q.tall){q.d=Math.min(w*.94,h*.62);q.cx=w*.5;q.cy=q.pad+q.d*.51;q.x=q.pad;q.y=q.cy+q.d*.49+q.pad*.25;q.rw=w-2*q.pad;q.rh=h-q.y-q.pad;}
 else{q.d=Math.min(h*.96,w*.56);q.cx=q.pad+q.d*.5;q.cy=h*.51;q.x=q.pad+q.d+Math.max(12,w*.025);q.y=h*.12;q.rw=w-q.x-q.pad*1.4;q.rh=h*.78;}
}
var VS_BEAM=`#version 300 es
precision highp float;
layout(location=0) in vec2 aSample;
layout(location=1) in float aEnergy;
out float vEnergy;
uniform float uSize;
void main(){vEnergy=aEnergy;gl_Position=vec4(aSample*vec2(-.91392,.6528),0.,1.);gl_PointSize=uSize;}`;
var FS_BEAM=`#version 300 es
precision highp float;
uniform float uGain,uPoints,uLong;
in float vEnergy;
out vec4 o;
void main(){float a=1.;if(uPoints>.5){vec2 p=gl_PointCoord*2.-1.;a=exp(-dot(p,p)*5.5);}else a=sqrt(clamp(vEnergy,0.,1.));o=vec4(a*uGain,a*uLong,0.,1.);}`;
var FS_FADE=`#version 300 es
precision highp float;
in vec2 vUv;uniform sampler2D uTex;uniform vec2 uDecay;out vec4 o;
void main(){o=vec4(texture(uTex,vUv).rg*uDecay,0.,1.);}`;
var FS_COMPOSE=`#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uScope,uUI,uFace;
uniform vec4 uPanel;
uniform vec2 uResolution;
uniform vec3 uA,uB,uBG;
uniform vec4 uPlot;
uniform vec4 uMusic;
uniform float uTime;
out vec4 o;
void main(){
 vec2 px=vec2(vUv.x,1.-vUv.y)*uResolution;
 vec2 p=(px-uPlot.xy)/uPlot.z;
 float r=length(p);
 vec3 c=uBG*.13+vec3(.0013,.0020,.0030);
 // Directional machined bevel, crisp outer lip and recessed inner shadow.
 float aa=1.2/uPlot.z;
 float bezel=smoothstep(.480+aa,.480-aa,r)*smoothstep(.443-aa,.443+aa,r);
 float light=clamp(.48+dot(normalize(p+vec2(.00001)),normalize(vec2(-.6,-.8)))*.48,0.,1.);
 float bevelSlope=.35+.65*sin(clamp((r-.443)/.037,0.,1.)*3.14159);
 c+=vec3(.004+light*.065)*bezel*bevelSlope;
 c+=uB*(.016+light*.10)*exp(-pow((r-.478)*uPlot.z/1.0,2.));
 c+=uB*(.008+light*.06)*exp(-pow((r-.447)*uPlot.z/1.0,2.));
 c*=1.-.65*exp(-pow((r-.439)*uPlot.z/3.5,2.));
 c+=uA*exp(-r*r*23.)*(.006+uMusic.x*.060);
 vec2 uv=p*vec2(1.,-1.)+.5;
 if(all(greaterThanEqual(uv,vec2(0.)))&&all(lessThanEqual(uv,vec2(1.)))){
  vec2 s=texture(uScope,uv).rg;
  vec2 blur=vec2(0.);vec2 t=vec2(1./768.);
  for(int i=0;i<8;i++){float a=float(i)*.785398;vec2 v=vec2(cos(a),sin(a));blur+=texture(uScope,uv+v*t*7.).rg*.075;blur+=texture(uScope,uv+v*t*19.).rg*.045;}
  // Compress density smoothly: coloured light first, white only at the hot peaks.
  float density=log(1.+s.r*1.7);
  float peak=smoothstep(1.8,3.8,density);
  float outline=max(0.,s.g-s.r*.38);
  vec3 ph=mix(uA,uA*.55+vec3(.45),peak)*(density*.62+blur.r*.25);
  ph+=uB*(outline*.26+blur.g*.12);
  float sparkle=smoothstep(.975,1.,fract(sin(dot(floor(gl_FragCoord.xy*.65),vec2(12.9898,78.233))+floor(uTime*20.))*43758.5453));
  ph+=uA*sparkle*uMusic.z*.9*min(1.,density);
  c+=ph;
 }
 // Thin curved glass highlight, confined to the upper-left corner.
 float reflection=exp(-pow((length(p-vec2(.11,.13))-.47)*uPlot.z/1.3,2.));
 c+=uB*reflection*smoothstep(.04,-.23,p.x)*smoothstep(-.1,-.30,p.y)*.045;
 float dotGlow=exp(-dot(p,p)*6500.);
 c+=uA*dotGlow*(.08+.025*sin(uTime*.8));
 vec4 dial=texture(uFace,vec2(vUv.x,1.-vUv.y));
 vec2 panelUV=(px/uResolution-uPanel.xy)/uPanel.zw;
 vec4 ui=vec4(0.);
 if(all(greaterThanEqual(panelUV,vec2(0.)))&&all(lessThanEqual(panelUV,vec2(1.))))ui=texture(uUI,panelUV);
 c=vec3(1.)-exp(-c*1.4);
 c=pow(max(c,vec3(0.)),vec3(1./2.2));
 c=mix(c,dial.rgb,dial.a*(1.+uMusic.y*1.5));
 c=mix(c,ui.rgb,ui.a);
 float vign=1.-.17*dot(vUv-.5,vUv-.5);
 float grain=fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*43758.5453)-.5;
 c=c*vign+grain*(.004+uMusic.z*.003);
 o=vec4(c,1.);
}`;
function makeTarget(){
 var tex=glDataTex(768,768,glCaps.hdr?gl.RGBA16F:gl.RGBA8,gl.RGBA,glCaps.hdr?gl.HALF_FLOAT:gl.UNSIGNED_BYTE,gl.LINEAR);
 var fb=gl.createFramebuffer();gl.bindFramebuffer(gl.FRAMEBUFFER,fb);gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,tex,0);
 if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw Error('phosphor target incomplete');
 gl.clearColor(0,0,0,1);gl.clear(gl.COLOR_BUFFER_BIT);return {tex:tex,fb:fb};
}
function buildGL(){
 var g={fade:glProgram(GLSL_FULLSCREEN_VS,FS_FADE,'phosphor decay'),beam:glProgram(VS_BEAM,FS_BEAM,'phosphor beam'),compose:glProgram(GLSL_FULLSCREEN_VS,FS_COMPOSE,'instrument glass'),a:makeTarget(),b:makeTarget()};
 g.vao=gl.createVertexArray();gl.bindVertexArray(g.vao);g.buf=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,g.buf);gl.bufferData(gl.ARRAY_BUFFER,samples.byteLength,gl.DYNAMIC_DRAW);gl.enableVertexAttribArray(0);gl.vertexAttribPointer(0,2,gl.FLOAT,false,0,0);
 g.energy=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,g.energy);gl.bufferData(gl.ARRAY_BUFFER,energy.byteLength,gl.DYNAMIC_DRAW);gl.enableVertexAttribArray(1);gl.vertexAttribPointer(1,1,gl.FLOAT,false,0,0);
 g.ui=document.createElement('canvas');g.ctx=g.ui.getContext('2d');g.tex=glDataTex(1,1,gl.RGBA8,gl.RGBA,gl.UNSIGNED_BYTE,gl.LINEAR);g.uw=0;g.uh=0;
 g.face=document.createElement('canvas');g.fc=g.face.getContext('2d');g.faceTex=glDataTex(1,1,gl.RGBA8,gl.RGBA,gl.UNSIGNED_BYTE,gl.LINEAR);g.faceTheme='';
 return g;
}
function line(ctx,x1,y1,x2,y2){ctx.beginPath();ctx.moveTo(x1,y1);ctx.lineTo(x2,y2);ctx.stroke();}
function label(ctx,text,x,y,size,color,align){ctx.font=size+'px ui-monospace, SFMono-Regular, Consolas, monospace';ctx.fillStyle=color;ctx.textAlign=align||'left';ctx.fillText(text,x,y);}
function dial(ctx){
 var q=layout,w=q.w,h=q.h,d=q.d,cx=q.cx,cy=q.cy,fs=Math.max(8,Math.min(13,d*.027)),r=d*.43;
 ctx.clearRect(0,0,w,h);ctx.textBaseline='middle';ctx.lineWidth=1;
 // The machined edge, 120 engraved ticks, and subtle crosshair.
 for(var i=0;i<120;i++){
  var a=i*Math.PI/60,major=i%10===0,ri=r-(major?d*.022:d*.009);
  ctx.strokeStyle=major?'rgba(214,235,239,.32)':'rgba(214,235,239,.13)';
  line(ctx,cx+Math.sin(a)*ri,cy+Math.cos(a)*ri,cx+Math.sin(a)*r,cy+Math.cos(a)*r);
 }
 // Each ring halves the full-scale amplitude: -6, -12, -18 dB. Keep the key below in step.
 ctx.strokeStyle='rgba(201,222,230,.08)';
 for(i=1;i<=3;i++){ctx.beginPath();ctx.ellipse(cx,cy,d*.45696/Math.pow(2,i),d*.3264/Math.pow(2,i),0,0,Math.PI*2);ctx.stroke();}
 ctx.strokeStyle='rgba(201,222,230,.14)';
 line(ctx,cx-r*.88,cy,cx+r*.88,cy);line(ctx,cx,cy-r*.88,cx,cy+r*.88);
 // The calibrated sample viewport is .64 * dial diameter; s = viewport * .34.
 // L-only / R-only axes follow the actual x/y calibration (2.1 / 1.5).
 var sx=d*.22848,sy=d*.1632;
 ctx.strokeStyle='rgba(201,222,230,.20)';line(ctx,cx-sx*1.4,cy-sy*1.4,cx+sx*1.4,cy+sy*1.4);line(ctx,cx+sx*1.4,cy-sy*1.4,cx-sx*1.4,cy+sy*1.4);
 ctx.strokeStyle='rgba(201,222,230,.11)';ctx.beginPath();ctx.moveTo(cx,cy-d*.3264);ctx.lineTo(cx+d*.45696,cy);ctx.lineTo(cx,cy+d*.3264);ctx.lineTo(cx-d*.45696,cy);ctx.closePath();ctx.stroke();
 label(ctx,'M',cx,cy-r*.87,fs,'rgba(220,237,243,.5)','center');label(ctx,'S',cx+r*.87,cy,fs,'rgba(220,237,243,.5)','center');
 label(ctx,'L',cx-sx*1.55,cy-sy*1.55,fs,uiSecondary,'center');label(ctx,'R',cx+sx*1.55,cy-sy*1.55,fs,uiSecondary,'center');
 if(!q.small){
  // An outboard key keeps calibration readable even when the centre is saturated.
  label(ctx,'RINGS −6 / −12 / −18 dB',cx,cy+r*.80,fs*.72,'rgba(211,227,234,.5)','center');
 }
 label(ctx,'MID / SIDE',cx,cy+r*.91,fs*.8,'rgba(219,233,240,.3)','center');
}
// The ribbon is rasterised at its sample rate; static engraving is cached separately.
var ribbon={canvas:null,ctx:null,version:-1,theme:'',w:0,h:0};
function drawRibbon(ctx,x,y,w,h,unit){
 var target=ctx,local=false;
 if(typeof document!=='undefined'&&document.createElement){
  if(!ribbon.canvas){ribbon.canvas=document.createElement('canvas');ribbon.ctx=ribbon.canvas.getContext('2d');}
  var rw=Math.max(1,Math.ceil(w)),rh=Math.max(1,Math.ceil(h));
  if(ribbon.w!==rw||ribbon.h!==rh){ribbon.canvas.width=rw;ribbon.canvas.height=rh;ribbon.w=rw;ribbon.h=rh;ribbon.version=-1;}
  target=ribbon.ctx;local=true;
 }
 if(!local||ribbon.version!==historyVersion||ribbon.theme!==lastTheme){
  var ox=local?0:x,oy=local?0:y,cy=oy+h*.5;
  target.clearRect(ox,oy,w,h);target.fillStyle='rgba(5,10,14,.25)';target.fillRect(ox,oy,w,h);
  target.strokeStyle='rgba(225,238,240,.07)';target.lineWidth=1;
  for(var i=0;i<=10;i++)line(target,ox+i*w/10,oy,ox+i*w/10,oy+h);
  line(target,ox,cy,ox+w,cy);
  // sqrt(width) is explicitly labelled; all values through 100% remain visible.
  for(i=0;i<299;){
   var ix=(histHead+i)%300,start=i,negative=hCorr[ix]<0;
   // Contiguous phase runs avoid hundreds of separate fills and their seams.
   while(i<299&&(hCorr[(histHead+i)%300]<0)===negative)i++;
   target.fillStyle=negative?'#fca5a5':uiAccent;
   // One fill strength for every run: only width (shape) and phase sign (colour) carry data.
   target.globalAlpha=.28+midEnv.v*.16;
   target.beginPath();
   for(var j=start;j<=i;j++){var v=Math.sqrt(history[(histHead+j)%300])*h*.46;var px=ox+j*w/299;j===start?target.moveTo(px,cy-v):target.lineTo(px,cy-v);}
   for(j=i;j>=start;j--)target.lineTo(ox+j*w/299,cy+Math.sqrt(history[(histHead+j)%300])*h*.46);
   target.closePath();target.fill();target.globalAlpha=.7;target.strokeStyle=target.fillStyle;
   for(var side=-1;side<=1;side+=2){target.beginPath();for(j=start;j<=i;j++){px=ox+j*w/299;v=cy+side*Math.sqrt(history[(histHead+j)%300])*h*.46;j===start?target.moveTo(px,v):target.lineTo(px,v);}target.stroke();}
  }
  target.globalAlpha=1;ribbon.version=historyVersion;ribbon.theme=lastTheme;
 }
 if(local)ctx.drawImage(ribbon.canvas,x,y,w,h);
 label(ctx,'100%',x+4,y+unit*.65,unit*.6,'rgba(221,236,240,.32)');
 label(ctx,'0',x+4,y+h*.5-unit*.55,unit*.6,'rgba(221,236,240,.32)');
}
function panel(ctx,f){
 var q=layout,x=q.x,y=q.y,rw=q.rw,rh=q.rh;
 var u=Math.max(8,Math.min(15,rw*.029,rh*.044)),wide=!q.tall&&q.w/q.h>2.3&&rw>310;
 var small=q.small||rh<155,top=y+u*.6;
 ctx.textBaseline='middle';ctx.lineWidth=1;
 label(ctx,'V E C T O R S C O P E',x,top,u,'rgba(236,245,247,.85)');
 top+=u*2.1;
 if(rh>350){label(ctx,'STEREO FIELD  /  PHOSPHOR',x,top,u*.72,'rgba(215,231,235,.36)');top+=u*2.5;}
 var mx=x,mw=rw,my=top;
 if(!small){
  var hw=wide?rw*.53:rw,hh=wide?rh-(top-y)-u*3:Math.max(26,Math.min(rh*.28,rh-(top-y)-u*10.8));
  label(ctx,'IMAGE HISTORY',x,top,u*.77,'rgba(221,236,240,.5)');
  label(ctx,'10 s',x+hw,top,u*.72,'rgba(221,236,240,.35)','right');
  var hy=top+u*1.4;drawRibbon(ctx,x,hy,hw,hh,u);
  label(ctx,'WIDTH · √ SCALE',x,hy+hh+u,u*.65,'rgba(221,236,240,.4)');
  if(hw>210)label(ctx,'RED = PHASE < 0',x+hw,hy+hh+u,u*.59,'rgba(221,236,240,.35)','right');
  if(wide){mx=x+rw*.61;mw=rw*.39;my=top;}
  else my=hy+hh+u*3.1;
 }
 var cols=!wide,one=cols?mw*.45:mw;
 var num=Math.max(14,Math.min(wide?rh*.15:rh*.14,one*.32,wide?64:76));
 var group=num+u*4.5;
 if(cols)group=Math.min(group,y+rh-my-u*1.2);
 for(var k=0;k<2;k++){
  var gx=mx+(cols?k*mw*.55:0),gy=my+(cols?0:k*group);
  label(ctx,k?'WIDTH':'CORR',gx,gy,u,'rgba(222,237,241,.5)');
  label(ctx,k?Math.round(widthSmooth*100)+'%':corrSmooth.toFixed(2),gx,gy+u+num*.65,num,k?uiAccent:corrSmooth<0?'#fca5a5':'#edf6f5');
  var by=gy+u+num+u*.7;
  ctx.fillStyle='rgba(222,236,243,.09)';ctx.fillRect(gx,by,one,3);
  if(k){ctx.fillStyle=uiAccent;ctx.fillRect(gx,by,widthSmooth*one,3);}
  else{ctx.fillStyle='rgba(252,165,165,.35)';ctx.fillRect(gx,by,one*.5,3);ctx.fillStyle=corrSmooth<0?'#fca5a5':uiAccent;ctx.fillRect(gx+(corrSmooth+1)*.5*one-1.5,by-4,3,11);}
  label(ctx,k?'MONO':'−1',gx,by+u*1.6,u*.7,'rgba(222,237,241,.4)');
  label(ctx,k?'WIDE':'+1',gx+one,by+u*1.6,u*.7,'rgba(222,237,241,.4)','right');
 }
 var bottom=my+(cols?group:group*2)+u;
 if(bottom+u<y+rh&&!small){
  var bw=wide?mw:mw*.36;
  label(ctx,'L',mx,bottom,u*.8,'rgba(221,237,241,.4)');label(ctx,'R',mx+bw,bottom,u*.8,'rgba(221,237,241,.4)','right');
  ctx.fillStyle='rgba(221,237,241,.12)';ctx.fillRect(mx+u*2,bottom-1,bw-u*4,2);
  ctx.fillStyle=uiSecondary;ctx.fillRect(mx+bw*.5+balance*(bw*.5-u*2)-1,bottom-3,2,6);
  var notice=!count?'waiting for audio':widthSmooth<.01&&corrSmooth>.999?'mono source':'STEREO ACTIVE';
  if(!wide)label(ctx,notice,mx+mw,bottom,u*.72,'rgba(221,237,241,.5)','right');
  else if(bottom+u*2.7<y+rh)label(ctx,notice,mx,bottom+u*2,u*.7,'rgba(221,237,241,.5)');
 }else if(small&&my+group+u*2<y+rh&&(!count||widthSmooth<.01&&corrSmooth>.999))label(ctx,!count?'waiting for audio':'mono source',mx,my+group+u,u*.7,'rgba(221,237,241,.5)');
}
function face(ctx,f){dial(ctx);panel(ctx,f);}
function drawGL(f,dt){
 if(builtGen!==glGen){G=buildGL();builtGen=glGen;uiClock=1;}
 var g=G;gl.disable(gl.DEPTH_TEST);gl.disable(gl.CULL_FACE);gl.disable(gl.BLEND);
 gl.viewport(0,0,768,768);gl.bindFramebuffer(gl.FRAMEBUFFER,g.b.fb);gl.useProgram(g.fade.prog);glBindTex(0,g.a.tex);gl.uniform1i(g.fade.u.uTex,0);gl.uniform2f(g.fade.u.uDecay,Math.exp(-dt/.095),Math.exp(-dt/1.25));glDrawFullscreen();
 gl.bindVertexArray(g.vao);gl.bindBuffer(gl.ARRAY_BUFFER,g.buf);gl.bufferSubData(gl.ARRAY_BUFFER,0,samples);gl.bindBuffer(gl.ARRAY_BUFFER,g.energy);gl.bufferSubData(gl.ARRAY_BUFFER,0,energy);
 gl.useProgram(g.beam.prog);gl.uniform1f(g.beam.u.uSize,5.6-treble.v*1.0);gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE);
 // Silent samples are coincident: draw one resting point, never 1024 copies.
 var n=signalPower<1e-12?Math.min(count,1):count;
 var gain=(.050+level.v*.048)*(1+kick.v*3.8);
 gl.uniform1f(g.beam.u.uGain,gain*(1-Math.exp(-dt/.095))/(1-Math.exp(-1/60/.095)));gl.uniform1f(g.beam.u.uLong,gain*.17*(1-Math.exp(-dt/1.25))/(1-Math.exp(-1/60/1.25)));gl.uniform1f(g.beam.u.uPoints,1);gl.drawArrays(gl.POINTS,0,n);
 if(n>1){gl.uniform1f(g.beam.u.uGain,(.085+kick.v*.22)*(1-Math.exp(-dt/.095))/(1-Math.exp(-1/60/.095)));gl.uniform1f(g.beam.u.uLong,.008*(1-Math.exp(-dt/1.25))/(1-Math.exp(-1/60/1.25)));gl.uniform1f(g.beam.u.uPoints,0);gl.drawArrays(gl.LINE_STRIP,0,n);}
 gl.disable(gl.BLEND);var swap=g.a;g.a=g.b;g.b=swap;
 var uw=Math.min(1600,glW),uh=Math.round(glH*uw/glW);
 place(uw,uh);
 if(g.uw!==uw||g.uh!==uh||g.faceTheme!==lastTheme){
  g.uw=uw;g.uh=uh;g.faceTheme=lastTheme;
  g.face.width=uw;g.face.height=uh;dial(g.fc);
  glBindTex(2,g.faceTex);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,g.face);
  g.ui.width=Math.max(1,Math.ceil(layout.rw));g.ui.height=Math.max(1,Math.ceil(layout.rh));
  glBindTex(1,g.tex);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,g.ui);
 }
 // Upload only the cropped live panel, never the engraved dial.
 g.ctx.setTransform(1,0,0,1,0,0);g.ctx.clearRect(0,0,g.ui.width,g.ui.height);
 g.ctx.setTransform(1,0,0,1,-layout.x,-layout.y);panel(g.ctx,f);
 glBindTex(1,g.tex);gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,gl.RGBA,gl.UNSIGNED_BYTE,g.ui);
 var panelX=layout.x/uw,panelY=layout.y/uh,panelW=g.ui.width/uw,panelH=g.ui.height/uh;
 place(glW,glH);gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.viewport(0,0,glW,glH);gl.useProgram(g.compose.prog);
 glBindTex(0,g.a.tex);glBindTex(1,g.tex);glBindTex(2,g.faceTex);var u=g.compose.u;gl.uniform1i(u.uFace,2);gl.uniform4f(u.uPanel,panelX,panelY,panelW,panelH);gl.uniform1i(u.uScope,0);gl.uniform1i(u.uUI,1);gl.uniform2f(u.uResolution,glW,glH);gl.uniform4f(u.uPlot,layout.cx,layout.cy,layout.d,0);gl.uniform3fv(u.uA,beam);gl.uniform3fv(u.uB,ghost);gl.uniform3fv(u.uBG,colT.bg);gl.uniform4f(u.uMusic,f.reducedMotion?0:bass.v,snare.v,hat.v,midEnv.v);gl.uniform1f(u.uTime,f.reducedMotion?0:clock);glDrawFullscreen();
}
function draw2d(f,dt){
 var ctx=fallbackCtx(f);if(!ctx)return;var w=f.size.width,h=f.size.height;place(w,h);var q=layout,trace=ctx,exposure=(1-Math.exp(-dt/.095))/(1-Math.exp(-1/60/.095));
 if(typeof document!=='undefined'&&document.createElement){
  if(!draw2d.trace){draw2d.trace=document.createElement('canvas');draw2d.tc=draw2d.trace.getContext('2d');}
  if(draw2d.trace.width!==w||draw2d.trace.height!==h){draw2d.trace.width=w;draw2d.trace.height=h;}
  trace=draw2d.tc;
  trace.globalCompositeOperation='destination-out';trace.fillStyle='rgba(0,0,0,'+(1-Math.exp(-dt/.095))+')';trace.fillRect(0,0,w,h);trace.globalCompositeOperation='source-over';
 }
 ctx.clearRect(0,0,w,h);ctx.fillStyle='#080d12';ctx.fillRect(0,0,w,h);
 // A restrained glass bezel preserves the same face without GPU support.
 ctx.lineWidth=q.d*.025;ctx.strokeStyle='rgba(158,185,199,.07)';ctx.beginPath();ctx.arc(q.cx,q.cy,q.d*.46,0,Math.PI*2);ctx.stroke();
 ctx.lineWidth=1.5;ctx.strokeStyle=uiSecondary;ctx.globalAlpha=.3;ctx.stroke();ctx.globalAlpha=1;
 // Cache the engraved fallback dial too; live readings remain frame-accurate.
 if(trace!==ctx){
  if(!draw2d.ui){draw2d.ui=document.createElement('canvas');draw2d.ctx=draw2d.ui.getContext('2d');}
  if(draw2d.ui.width!==w||draw2d.ui.height!==h||draw2d.theme!==lastTheme){draw2d.ui.width=w;draw2d.ui.height=h;draw2d.theme=lastTheme;dial(draw2d.ctx);}
  ctx.globalAlpha=Math.min(1,.7+snare.v*.6);ctx.drawImage(draw2d.ui,0,0,w,h);ctx.globalAlpha=1;panel(ctx,f);
 }else face(ctx,f);
 var n=signalPower<1e-12?Math.min(count,1):count;
 trace.strokeStyle=uiAccent;trace.lineWidth=1;trace.globalAlpha=Math.min(1,(.16+kick.v*.3)*exposure);trace.beginPath();
 for(var i=0;i<n;i++){var x=q.cx-samples[i*2]*q.d*.45696,y=q.cy-samples[i*2+1]*q.d*.3264;i?trace.lineTo(x,y):trace.moveTo(x,y);}trace.stroke();
 trace.fillStyle=uiAccent;trace.globalAlpha=Math.min(1,(.25+kick.v*.4)*exposure);for(i=0;i<n;i++)trace.fillRect(q.cx-samples[i*2]*q.d*.45696,q.cy-samples[i*2+1]*q.d*.3264,1.3,1.3);trace.globalAlpha=1;
 if(trace!==ctx){ctx.shadowColor=uiAccent;ctx.shadowBlur=(4+kick.v*6)*(f.dpr||1);ctx.drawImage(draw2d.trace,0,0,w,h);ctx.shadowBlur=0;}
}
viz.on('frame',function(f){
 if(!f||!f.size||!(f.size.width>0&&f.size.height>0))return;
 var dt=Math.min(.25,Math.max(.001,f.dt||.016));audioStep(f,dt);
 if(gl&&!glFailed){if(!glFrame())return;try{drawGL(f,dt);return;}catch(e){glFailed=true;console.warn('vectorscope: '+e.message);}}
 draw2d(f,dt);
});
