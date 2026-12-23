// ASCII terminal 2.0.1 - a luminous character instrument behind curved phosphor glass.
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

// ── Character instrument ─────────────────────────────────────────────────
// Cell bytes: printable ASCII, intensity, colour role, inverse video.
// One shared layout feeds the GPU atlas and the Canvas fallback.
var RAMP = ' .:-=+*#%@', TOP = '_.:=#';
var chars = [];
for (var ci = 0; ci < 256; ci++) chars[ci] = ci < 128 ? String.fromCharCode(ci) : ' ';
var atlasDirty = true;
// Encode only on track changes; the frame buffer remains one byte per glyph.
function encodeTitle(text) {
  var folded = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC');
  var map = new Map(), next = 128, encoded = '';
  for (var i = 128; i < 256; i++) chars[i] = ' ';
  for (var glyph of folded) {
    var code = glyph.codePointAt(0);
    if (code < 32) code = 32;
    else if (code > 126) {
      if (!map.has(glyph) && next < 256) { map.set(glyph, next); chars[next++] = glyph; }
      code = map.get(glyph) || 63;
    }
    encoded += String.fromCharCode(code);
  }
  atlasDirty = true;
  return encoded;
}
var grid = new Uint8Array(160 * 44 * 4);
var heights = new Float32Array(160), peaks = new Float32Array(160), holds = new Float32Array(160);
var C = 0, R = 0, fieldTop = 6, fieldBottom = 0, fieldLeft = 5, fieldRight = 0;
var T = 0, titleAge = 0, titleText = '', titleKey = '', artistKey = '';
var bass = envNew(.04, .3), mid = envNew(.05, .3), treble = envNew(.03, .22), level = envNew(.10, .5);
var kick = beatNew(.26), snare = beatNew(.28, .17), hat = beatNew(.16);
var bell = 0, tear = 0, tearRow = 0, tearShift = 1, quiet = 0;
var noBands = { bass: 0, mid: 0, treble: 0 }, noOnset = { kick: 0, snare: 0, hat: 0 };
var colourA = new Float32Array(3), colourB = new Float32Array(3), chrome = new Float32Array(3);
var css = ['', '', '', ''], lastTheme = '';
var frequencies = [30, 60, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
var frequencyLabels = ['30', '60', '125', '250', '500', '1k', '2k', '4k', '8k', '16k'];

function put(x, y, ch, brightness, role, inverse) {
  if (x < 0 || x >= C || y < 0 || y >= R) return;
  var p = (y * C + x) * 4;
  grid[p] = typeof ch === 'number' ? ch : ch.charCodeAt(0);
  grid[p + 1] = Math.max(0, Math.min(255, brightness * 255));
  grid[p + 2] = role || 0; grid[p + 3] = inverse ? 255 : 0;
}
function textAt(x, y, text, light, role, limit) {
  var n = Math.min(text.length, limit === undefined ? C - x - 1 : limit);
  for (var i = 0; i < n; i++) {
    var code = text.charCodeAt(i);
    put(x + i, y, code >= 32 && code < 256 ? code : 63, light, role);
  }
  return x + n;
}
function numberAt(x, y, value) {
  var n = Math.max(0, Math.min(100, Math.round((value || 0) * 100)));
  put(x, y, n === 100 ? 49 : 48, .8, 3); put(x + 1, y, '.', .8, 3);
  put(x + 2, y, 48 + Math.floor(n % 100 / 10), .8, 3); put(x + 3, y, 48 + n % 10, .8, 3);
  return x + 4;
}
function integerAt(x, y, n) {
  n = Math.floor(n); var d = n >= 100 ? 100 : n >= 10 ? 10 : 1;
  while (d >= 1) { put(x++, y, 48 + Math.floor(n / d) % 10, .8, 3); d /= 10; }
  return x;
}
function timeAt(x, y, seconds) {
  var s = Math.max(0, Math.floor(seconds || 0));
  x = integerAt(x, y, Math.floor(s / 60)); put(x++, y, ':', .65, 3);
  put(x++, y, 48 + Math.floor(s % 60 / 10), .65, 3); put(x++, y, 48 + s % 10, .65, 3);
  return x;
}
function update(f, dt) {
  var b = f.bands || noBands, o = f.onset || noOnset;
  T += dt; titleAge += dt;
  envStep(bass, b.bass, dt); envStep(mid, b.mid, dt);
  envStep(treble, b.treble, dt); envStep(level, f.level || 0, dt);
  beatStep(kick, o.kick, dt, .17); beatStep(snare, o.snare, dt, .12); beatStep(hat, o.hat, dt, .10);
  bell = Math.max(0, bell - dt); tear = Math.max(0, tear - dt);
  if (kick.hit && !f.reducedMotion) bell = .18;
  if (snare.hit && !f.reducedMotion) { tear = .075; tearRow = fieldTop + (snare.count * 7 % Math.max(1, fieldBottom - fieldTop - 2)); tearShift = (1 + snare.count % 3) * (snare.count % 2 ? 1 : -1); }
  quiet = (f.level || 0) < .02 ? quiet + dt : 0;
  var track = f.track, title = track && track.title || 'LISTENING', artist = track && track.artist || 'SYSTEM AUDIO';
  if (title !== titleKey || artist !== artistKey) {
    titleKey = title; artistKey = artist; titleText = encodeTitle(title + ' / ' + artist); titleAge = 0;
  }
  colTheme(f.theme);
  colMix(colourA, colT.accent, colWhite, .025); colLift(colourA, .30);
  colMix(colourB, colT.accent2, colWhite, .025); colLift(colourB, .30);
  colMix(chrome, colourA, colWhite, .32);
}
function layout(f, dt) {
  var w = f.size.width, h = f.size.height;
  var cell = Math.max(12, Math.min(28, h / 39));
  var nc = Math.max(32, Math.min(gl ? 160 : 96, Math.floor(w * .9 / (cell * .57))));
  var nr = Math.max(10, Math.min(44, Math.floor(h * .88 / cell)));
  if (C !== nc || R !== nr) { C = nc; R = nr; heights.fill(0); peaks.fill(0); holds.fill(0); }
  grid.fill(0);
  var compact = R < 19, narrow = C < 70;
  fieldLeft = C < 45 ? 2 : 5; fieldRight = C - 2;
  fieldTop = compact ? 3 : R >= 26 ? 7 : 6;
  fieldBottom = R - (narrow ? 6 : 5);
  var fieldH = Math.max(2, fieldBottom - fieldTop), count = fieldRight - fieldLeft;
  var bins = viz.bins(Math.min(64, count)), n = bins.length;
  var ka = expK(dt, f.reducedMotion ? .16 : .025), kr = expK(dt, f.reducedMotion ? .35 : .18);
  for (var x = 1; x < C - 1; x++) {
    put(x, 1, '-', .19, 3); put(x, R - (narrow ? 4 : 3), '-', .22, 3);
  }
  textAt(1, 0, 'ASCII / TERMINAL', .9, 3);
  if (C > 42) textAt(19, 0, bell > 0 ? '*BEL*' : '[RUN]', .65, bell > 0 ? 2 : 3);
  if (C > 88) textAt(Math.floor(C * .5) - 9, 0, 'SPECTRUM ANALYSER', .48, 3);
  if (f.playback && C > 45) {
    var tx = timeAt(C - 14, 0, f.playback.position); put(tx++, 0, '/', .65, 3); timeAt(tx, 0, f.playback.duration);
  } else if (C > 45) textAt(C - 10, 0, 'LINE / IN', .65, 3);
  if (!compact) {
    textAt(1, 2, '> ', .7, 3);
    var typed = Math.min(C - 5, Math.floor(titleAge * 40 + 1));
    var end = textAt(3, 2, titleText, .72, 3, typed);
    if (titleText.length > C - 5 && typed >= C - 5) textAt(C - 4, 2, '..', .72, 3);
    if (typed < Math.min(titleText.length, C - 5) && !f.reducedMotion) put(end, 2, '_', .9, 2);
    for (var wx = fieldLeft; wx < fieldRight; wx++) {
      var wave = f.waveform, wi = wave && wave.length ? Math.floor((wx - fieldLeft) / count * (wave.length - 1)) : 0;
      var amp = wave && wave.length ? (wave[wi] - 128) / 128 : 0;
      var scopePos = Math.max(0, Math.min(2.99, 1.5 - amp * 2.7));
      var scopeRow = R >= 26 ? 3 + Math.floor(scopePos) : 4;
      var scopeChar = R >= 26 ? "\"'-._"[Math.min(4, Math.floor((scopePos % 1) * 5))] : amp > .25 ? '"' : amp > .06 ? "'" : amp < -.25 ? '_' : amp < -.06 ? '.' : '-';
      put(wx, scopeRow, scopeChar, .45 + Math.abs(amp) * .5, 0);
    }
  }
  // The dim raster gives a quiet screen a deliberate, readable instrument face.
  for (var y = fieldTop; y <= fieldBottom; y++) {
    for (var gx = fieldLeft; gx < fieldRight; gx++) {
      if ((gx - fieldLeft) % 8 === 0) put(gx, y, ':', .035, 3);
    }
  }
  for (var tick = 0; tick <= 4; tick++) {
    var tickY = fieldTop + Math.round(fieldH * tick / 4);
    for (var gx = fieldLeft; gx < fieldRight; gx++) put(gx, tickY, '.', .035, 3);
    if (fieldLeft === 5) {
      integerAt(1, tickY, 100 - tick * 25);
      for (var lx = 1; lx < 4; lx++) grid[(tickY * C + lx) * 4 + 1] = 65;
    }
  }
  for (var c = 0; c < count; c++) {
    var sx = c / Math.max(1, count - 1) * (n - 1), ix = sx | 0;
    var raw = bins[ix] + ((bins[Math.min(n - 1, ix + 1)] || 0) - bins[ix]) * (sx - ix);
    if (!(raw >= 0)) raw = 0;
    if ((f.level || 0) < .02) raw = 0;
    heights[c] += (raw - heights[c]) * (raw > heights[c] ? ka : kr);
    if (raw === 0 && heights[c] < .0005) heights[c] = 0;
    var value = Math.min(1, heights[c]), vh = value * fieldH;
    if (value >= peaks[c]) { peaks[c] = value; holds[c] = .48; }
    else if (holds[c] > 0) holds[c] -= dt;
    else peaks[c] = Math.max(value, peaks[c] - dt * .5);
    var px = c + fieldLeft, lit = Math.ceil(vh);
    for (var r = 0; r < lit; r++) {
      var frac = r / Math.max(1, vh), bright = .78 + (1 - frac) * .12 + mid.v * .15;
      var topFraction = vh - Math.floor(vh);
      if (topFraction < .001) topFraction = 1;
      var ch = r === lit - 1 ? TOP[Math.min(4, Math.floor(topFraction * 5))] : RAMP[Math.min(9, Math.max(1, Math.round((1 - frac) * 8) + 1 + (mid.v > .45 ? 1 : 0)))];
      put(px, fieldBottom - r, ch, bright, frac < .3 ? 0 : 1, bell > 0 && r === 0);
    }
    if (lit === 0) {
      var ripple = .5 + .5 * Math.sin(c * .14 - T * (f.reducedMotion ? 0 : .78));
      put(px, fieldBottom, ripple > .72 ? '-' : ripple > .4 ? '.' : '_', .38 + ripple * .35, 0);
    }
    var peakY = fieldBottom - Math.ceil(peaks[c] * fieldH) - 1;
    if (peaks[c] > .05 && peakY >= fieldTop) put(px, peakY, '-', .45, 2);
    if (!f.reducedMotion && c > count * .6 && hat.pulse > .08 && c % 4 === (hat.count % 4)) put(px, Math.max(fieldTop, peakY - 1), "'", 1, 2);
    if (!f.reducedMotion && treble.v > .05 && c > count * .58) {
      var seed = (c * 137 + Math.floor(T * 11) * 47) % 101;
      if (seed < treble.v * 65) {
        var sparkY = fieldTop + seed % Math.max(1, Math.floor(fieldH * .25));
        if (sparkY < peakY - 1) put(px, sparkY, "'.*"[seed % 3], .65 + treble.v * .35, 1);
      }
    }
  }
  // Shift whole rows together; avoid overlapping separately displaced columns.
  if (tear > 0 && !f.reducedMotion) for (var ty = tearRow; ty < Math.min(fieldBottom, tearRow + 3); ty++) {
    var rowStart = (ty * C + fieldLeft) * 4, rowEnd = (ty * C + fieldRight) * 4, offset = tearShift * 4;
    if (offset > 0) { grid.copyWithin(rowStart + offset, rowStart, rowEnd - offset); grid.fill(0, rowStart, rowStart + offset); }
    else { grid.copyWithin(rowStart, rowStart - offset, rowEnd); grid.fill(0, rowEnd + offset, rowEnd); }
  }
  if (quiet > .3) {
    var iy = Math.floor((fieldTop + fieldBottom) * .5);
    textAt(Math.floor((C - 17) * .5), iy, '[ AWAITING AUDIO ]', .32, 3);
    if (C > 55) textAt(Math.floor((C - 23) * .5), iy + 2, '30 Hz <----------> 16 kHz', .15, 3);
  }
  var axis = fieldBottom + 1;
  var last = -8;
  for (var fi = 0; fi < frequencies.length; fi++) {
    var fx = fieldLeft + Math.round(Math.log(frequencies[fi] / 30) / Math.log(16000 / 30) * (count - 3));
    if (fx - last < 5) continue;
    textAt(fx, axis, frequencyLabels[fi], .45, 3); last = fx;
  }
  var lineY = R - (narrow ? 3 : 2);
  if (quiet > 3) {
    var idleEnd = textAt(1, lineY, '$ viz --idle', .85, 3);
    if (f.reducedMotion || Math.floor(T * 2.2) % 2 === 0) put(idleEnd + 1, lineY, ' ', .85, 0, true);
    return;
  }
  var pos = textAt(1, lineY, '$ viz --bands ', .8, 3);
  pos = integerAt(pos, lineY, count);
  pos += 2;
  pos = textAt(pos, lineY, 'lvl=', .7, 3); pos = numberAt(pos, lineY, f.level);
  if (narrow) { lineY++; pos = 0; }
  pos = textAt(pos + 1, lineY, 'bass=', .7, 3); pos = numberAt(pos, lineY, (f.bands || noBands).bass);
  pos = textAt(pos + 1, lineY, 'mid=', .7, 3); pos = numberAt(pos, lineY, (f.bands || noBands).mid);
  pos = textAt(pos + 1, lineY, 'treb=', .7, 3); pos = numberAt(pos, lineY, (f.bands || noBands).treble);
  if ((f.reducedMotion || Math.floor(T * 2.2) % 2 === 0) && pos + 1 < C - 1) put(pos + 1, lineY, ' ', .8, 0, true);
  if (C > 104) {
    var mx = C - 17;
    textAt(mx - 4, lineY, 'OUT', .45, 3); put(mx, lineY, '[', .5, 3);
    for (var mi = 0; mi < 10; mi++) put(mx + 1 + mi, lineY, mi < level.v * 10 ? '#' : '.', mi < level.v * 10 ? .85 : .25, 0);
    put(mx + 11, lineY, ']', .5, 3);
  }
}

// ── Phosphor tube: HDR text/persistence, two bloom levels, glass ───────────
var TEXT_FS = `#version 300 es
precision highp float;
uniform sampler2D uCells, uAtlas, uPrevious;
uniform vec2 uGrid,uField;
uniform vec3 uA,uB,uChrome,uHot;
uniform float uDecay,uLevel;
in vec2 vUv; out vec4 outColor;
void main(){
 vec2 cp=vec2(vUv.x,1.-vUv.y)*uGrid;
 vec4 cell=texelFetch(uCells,ivec2(clamp(floor(cp),vec2(0),uGrid-1.)),0);
 float code=floor(cell.r*255.+.5)-32.;
 vec2 tile=vec2(mod(code,16.),floor(code/16.));
 float glyph=code<0.?0.:textureGrad(uAtlas,(tile+fract(cp))/vec2(16,14),dFdx(cp)/vec2(16,14),dFdy(cp)/vec2(16,14)).r;
 float role=floor(cell.b*255.+.5);
 vec3 color=role<.5?uA:role<1.5?uB:role<2.5?uHot:uChrome;
 float ink=mix(glyph,1.-glyph*.96,cell.a);
 float emission=mix(role<1.5?2.8:role<2.5?1.65:1.15,1.,cell.a);
 vec3 fresh=color*ink*cell.g*(.75+uLevel*.25)*emission;
 // The one-code-value subtraction prevents immortal low-level ghosts in RGBA8.
 vec3 old=max(vec3(0.),texture(uPrevious,vUv).rgb*uDecay-1./255.)*step(uField.x,cp.y)*step(cp.y,uField.y);
 // Recolour falling traces, including former white caps, to the column phosphor.
 // Never retain a previous glyph anywhere inside a live cell.
 vec3 trailColor=mix(uB,uA,smoothstep(uField.y-5.,uField.y,cp.y));
 float oldLight=min(.55,max(old.r,max(old.g,old.b)));
 old=trailColor/max(.001,max(trailColor.r,max(trailColor.g,trailColor.b)))*oldLight;
 old*=1.-step(.12,cell.g);
 outColor=vec4(max(fresh,old),1.);
}`;
var BLUR_FS = `#version 300 es
precision highp float;
uniform sampler2D uSource; uniform vec2 uStep; uniform float uExtract;
in vec2 vUv; out vec4 outColor;
vec3 source(vec2 uv){vec3 c=texture(uSource,uv).rgb;float p=max(c.r,max(c.g,c.b));return c*max(0.,p-uExtract)/max(.0001,p);}
void main(){
 vec3 c=source(vUv)*.227027;
 c+=(source(vUv+uStep*1.384615)+source(vUv-uStep*1.384615))*.316216;
 c+=(source(vUv+uStep*3.230769)+source(vUv-uStep*3.230769))*.070270;
 outColor=vec4(c,1.);
}`;
var TUBE_FS = `#version 300 es
precision highp float;
uniform sampler2D uText,uBloom,uWideBloom;
uniform vec2 uSize; uniform vec3 uTint,uBg;
uniform vec2 uField;
uniform float uTime,uBass,uKick,uReduced;
in vec2 vUv; out vec4 outColor;
float rounded(vec2 p, vec2 b,float r){ vec2 q=abs(p)-b+r; return min(max(q.x,q.y),0.)+length(max(q,0.))-r; }
void main(){
 vec2 uv=vec2(vUv.x,1.-vUv.y), p=uv-.5;
 float asp=uSize.x/uSize.y;
 float sd=rounded(p*vec2(asp,1.),vec2(asp*.478,.474),.035);
 float screen=1.-smoothstep(-.002,.001,sd);
 vec2 q=p/.94; q*=1.+.024*dot(q,q); q+=.5;
 vec2 texUv=vec2(q.x,1.-q.y);
 vec3 t=texture(uText,texUv).rgb;
 vec3 glow=texture(uBloom,texUv).rgb;
 vec3 wideGlow=texture(uWideBloom,texUv).rgb;
 float inside=step(0.,q.x)*step(q.x,1.)*step(0.,q.y)*step(q.y,1.);
 float glowEdge=smoothstep(-.025,.045,min(min(q.x,1.-q.x),min(q.y,1.-q.y)));
 float scan=1.-.075*(.5+.5*cos(uv.y*uSize.y*3.14159));
 float vignette=1.-.32*dot(p*1.3,p*1.3);
 float reflection=exp(-pow((uv.x*.45+uv.y-.22)*3.2,2.))*.0007;
 float roll=(1.-uReduced)*.0006*exp(-pow((fract(uTime*.105)-uv.y)*10.,2.));
 vec3 glass=(uBg*.06+uTint*.0006+vec3(.0003+reflection+roll))*(.7+vignette*.3);
 float kick=uKick*(1.-uReduced);
 float lower=exp(-max(0.,uField.y-q.y)*15.)*step(q.y,uField.y+.025)*step(uField.x,q.y);
 float bloom=(.6+uBass*.6)*(1.+kick*.25);
 vec3 tube=glass+(t*scan*inside+((glow*.65+wideGlow*.65)*bloom+wideGlow*kick*lower*.6)*glowEdge)*vignette;
 float rim=exp(-abs(sd)*280.);
 vec3 shell=vec3(.001)+uTint*.002+rim*(vec3(.008)+uTint*.012)*(1.-uv.y*.7);
 vec3 color=mix(shell,tube,screen);
 // Hue-preserving shoulder: HDR glyph cores brighten without bleaching the palette.
 float peak=max(color.r,max(color.g,color.b));
 color*= (1.-exp(-peak))/max(peak,.00001);
 float grain=fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*43758.5453)-.5;
 color+=grain*.0006;
 outColor=vec4(pow(max(color,vec3(0.)),vec3(1./2.2)),1.);
}`;
var G = null, builtGen = -1, failed = false, governor = govNew({ budgetMs: 5 });
function target(w,h) {
  var tex = glDataTex(w,h,glCaps.hdr?gl.RGBA16F:gl.RGBA8,gl.RGBA,glCaps.hdr?gl.HALF_FLOAT:gl.UNSIGNED_BYTE,gl.LINEAR);
  var fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER,fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,tex,0);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE) throw new Error('phosphor framebuffer incomplete');
  gl.viewport(0,0,w,h); gl.clearColor(0,0,0,1); gl.clear(gl.COLOR_BUFFER_BIT);
  return { tex:tex, fb:fb, w:w, h:h };
}
function release(t) { if(t){gl.deleteTexture(t.tex);gl.deleteFramebuffer(t.fb);} }
function bindTarget(t) { gl.bindFramebuffer(gl.FRAMEBUFFER,t?t.fb:null);gl.viewport(0,0,t?t.w:glW,t?t.h:glH); }
function uploadAtlas(atlas, a) {
  var ctx=atlas.getContext('2d'); ctx.fillStyle='#000';ctx.fillRect(0,0,512,896);
  ctx.fillStyle='#fff';ctx.font='bold 44px Consolas, "Yu Gothic", "Segoe UI Symbol", monospace';ctx.textAlign='center';ctx.textBaseline='alphabetic';
  for(var ch=32;ch<256;ch++) {
    // Shared baseline, not per-character centering: underscores must sit below dashes.
    ctx.fillText(chars[ch],((ch-32)%16)*32+16,Math.floor((ch-32)/16)*64+44,31);
  }
  gl.bindTexture(gl.TEXTURE_2D,a);
  gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,atlas);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);gl.generateMipmap(gl.TEXTURE_2D);
  atlasDirty=false;
}
function buildGL() {
  var atlas = document.createElement('canvas'); atlas.width=512;atlas.height=896;
  var a=gl.createTexture(); uploadAtlas(atlas,a);
  return { text:glProgram(GLSL_FULLSCREEN_VS,TEXT_FS,'ascii text'),blur:glProgram(GLSL_FULLSCREEN_VS,BLUR_FS,'ascii glow'),tube:glProgram(GLSL_FULLSCREEN_VS,TUBE_FS,'ascii glass'),
    atlas:a,atlasCanvas:atlas,cells:glDataTex(160,44,gl.RGBA8,gl.RGBA,gl.UNSIGNED_BYTE,gl.NEAREST),cw:160,ch:44,w:0,h:0,a:null,b:null,bh:null,bv:null,wh:null,wv:null,cur:0 };
}
function drawGL(f,dt) {
  if(builtGen!==glGen) { G=buildGL();builtGen=glGen; }
  if(atlasDirty) {gl.activeTexture(gl.TEXTURE0);uploadAtlas(G.atlasCanvas,G.atlas);}
  govBegin(governor);
  var scale=Math.min(1,1440/glH)*governor.scale,w=Math.max(1,Math.round(glW*scale)),h=Math.max(1,Math.round(glH*scale));
  if(G.w!==w||G.h!==h) {
    release(G.a);release(G.b);release(G.bh);release(G.bv);release(G.wh);release(G.wv);
    G.a=target(w,h);G.b=target(w,h);G.bh=target(Math.max(1,w>>2),Math.max(1,h>>2));G.bv=target(Math.max(1,w>>2),Math.max(1,h>>2));G.w=w;G.h=h;G.cur=0;
    G.wh=target(Math.max(1,w>>4),Math.max(1,h>>4));G.wv=target(Math.max(1,w>>4),Math.max(1,h>>4));
  }
  gl.disable(gl.BLEND);gl.disable(gl.DEPTH_TEST);gl.disable(gl.CULL_FACE);
  gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,G.cells);
  if(G.cw!==C||G.ch!==R) {gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA8,C,R,0,gl.RGBA,gl.UNSIGNED_BYTE,null);G.cw=C;G.ch=R;}
  gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,C,R,gl.RGBA,gl.UNSIGNED_BYTE,grid);
  var previous=G.cur?G.b:G.a,next=G.cur?G.a:G.b,u=G.text.u;
  bindTarget(next);gl.useProgram(G.text.prog);glBindTex(0,G.cells);glBindTex(1,G.atlas);glBindTex(2,previous.tex);
  gl.uniform1i(u.uCells,0);gl.uniform1i(u.uAtlas,1);gl.uniform1i(u.uPrevious,2);gl.uniform2f(u.uGrid,C,R);gl.uniform2f(u.uField,fieldTop,fieldBottom+1);
  gl.uniform3fv(u.uA,colourA);gl.uniform3fv(u.uB,colourB);gl.uniform3fv(u.uChrome,chrome);gl.uniform3fv(u.uHot,colT.hot);
  gl.uniform1f(u.uDecay,Math.exp(-dt/.09));gl.uniform1f(u.uLevel,level.v);glDrawFullscreen();
  u=G.blur.u;gl.useProgram(G.blur.prog);gl.uniform1i(u.uSource,0);
  gl.uniform1f(u.uExtract,.28);
  bindTarget(G.bh);glBindTex(0,next.tex);gl.uniform2f(u.uStep,3/w,0);glDrawFullscreen();
  gl.uniform1f(u.uExtract,0);
  bindTarget(G.bv);glBindTex(0,G.bh.tex);gl.uniform2f(u.uStep,0,3/h);glDrawFullscreen();
  bindTarget(G.wh);glBindTex(0,G.bv.tex);gl.uniform2f(u.uStep,18/w,0);glDrawFullscreen();
  bindTarget(G.wv);glBindTex(0,G.wh.tex);gl.uniform2f(u.uStep,0,18/h);glDrawFullscreen();
  bindTarget(null);u=G.tube.u;gl.useProgram(G.tube.prog);glBindTex(0,next.tex);glBindTex(1,G.bv.tex);glBindTex(2,G.wv.tex);
  gl.uniform1i(u.uText,0);gl.uniform1i(u.uBloom,1);gl.uniform1i(u.uWideBloom,2);gl.uniform2f(u.uSize,glW,glH);gl.uniform2f(u.uField,fieldTop/R,(fieldBottom+1)/R);gl.uniform3fv(u.uTint,colourA);gl.uniform3fv(u.uBg,colT.bg);
  gl.uniform1f(u.uKick,Math.min(1,kick.pulse/Math.max(.01,kick.strength)));
  gl.uniform1f(u.uTime,T);gl.uniform1f(u.uBass,bass.v);gl.uniform1f(u.uReduced,f.reducedMotion?1:0);glDrawFullscreen();
  G.cur=1-G.cur;govEnd(governor,dt);
}
function toCss(c) {
  return 'rgb('+Math.round(Math.pow(Math.min(1,c[0]),1/2.2)*255)+','+Math.round(Math.pow(Math.min(1,c[1]),1/2.2)*255)+','+Math.round(Math.pow(Math.min(1,c[2]),1/2.2)*255)+')';
}
function draw2d(f) {
  var ctx=fallbackCtx(f);if(!ctx)return;
  var w=f.size.width,h=f.size.height,cw=w*.9/C,ch=h*.9/R,ox=w*.05,oy=h*.05;
  ctx.globalAlpha=1;ctx.fillStyle='#080a0b';ctx.fillRect(0,0,w,h);
  if(colT.changed||!css[0]){css[0]=toCss(colourA);css[1]=toCss(colourB);css[2]=toCss(colT.hot);css[3]=toCss(chrome);}
  ctx.fillStyle=css[0];ctx.globalAlpha=.05;ctx.fillRect(w*.025,h*.025,w*.95,h*.95);
  ctx.font='bold '+Math.max(6,ch*.75)+'px Consolas, monospace';ctx.textAlign='center';ctx.textBaseline='middle';
  for(var y=0;y<R;y++)for(var x=0;x<C;x++){
    var p=(y*C+x)*4,code=grid[p];if(code<32)continue;
    ctx.globalAlpha=grid[p+1]/255;ctx.fillStyle=css[grid[p+2]];
    if(grid[p+3]){ctx.fillRect(ox+x*cw,oy+y*ch,cw,ch);ctx.fillStyle='#080a0b';}
    ctx.fillText(chars[code],ox+(x+.5)*cw,oy+(y+.5)*ch);
  }
  ctx.globalAlpha=.06;ctx.fillStyle='#000';for(var sy=0;sy<h;sy+=3)ctx.fillRect(0,sy,w,1);
  ctx.globalAlpha=1;
}
viz.on('frame',function(f){
  if(!f||!f.size||!(f.size.width>0&&f.size.height>0))return;
  var dt=f.dt>0?Math.min(.25,f.dt):1/60;
  update(f,dt);layout(f,dt);
  if(gl&&!failed){if(!glFrame())return;try{drawGL(f,dt);return;}catch(e){if(gl.isContextLost())return;failed=true;if(typeof console!=='undefined')console.error('ascii: '+e.message);}}
  draw2d(f);
});
