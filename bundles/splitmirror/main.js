// Split Mirror - an infinity mirror. Eighty glass blades grow up and down from a
// seam of light; behind them the same blades repeat into the distance, each copy
// a moment further back in the music. README.md says what reacts to what.
//
// The first part of this file is copied from docs/viz-kit/kit.js (the blocks
// between the KIT: markers); the visualizer itself starts at SPLIT MIRROR.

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

//// KIT:math
// mat4 (column-major Float32Array(16), like GLSL) and vec3 (any array-like of
// 3). Needs: nothing. Every function writes into `out` and returns it, so
// nothing is allocated: create your matrices once, outside the frame callback.
function m4() { var m = new Float32Array(16); m[0] = m[5] = m[10] = m[15] = 1; return m; }
function m4Identity(o) { o.fill(0); o[0] = o[5] = o[10] = o[15] = 1; return o; }
function m4Copy(o, a) { o.set(a); return o; }
// o = a * b (apply b first, then a). o may alias a or b.
var m4Tmp = new Float32Array(16);
function m4Mul(o, a, b) {
  var t = m4Tmp;
  for (var c = 0; c < 4; c++) {
    var b0 = b[c * 4], b1 = b[c * 4 + 1], b2 = b[c * 4 + 2], b3 = b[c * 4 + 3];
    t[c * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    t[c * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    t[c * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    t[c * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  o.set(t);
  return o;
}
function m4Perspective(o, fovY, aspect, near, far) {
  var f = 1 / Math.tan(fovY / 2), nf = 1 / (near - far);
  o.fill(0);
  o[0] = f / aspect; o[5] = f; o[10] = (far + near) * nf; o[11] = -1; o[14] = 2 * far * near * nf;
  return o;
}
function m4Ortho(o, l, r, b, t, n, f) {
  o.fill(0);
  o[0] = 2 / (r - l); o[5] = 2 / (t - b); o[10] = -2 / (f - n);
  o[12] = -(r + l) / (r - l); o[13] = -(t + b) / (t - b); o[14] = -(f + n) / (f - n); o[15] = 1;
  return o;
}
function m4LookAt(o, eye, target, up) {
  var zx = eye[0] - target[0], zy = eye[1] - target[1], zz = eye[2] - target[2];
  var l = Math.hypot(zx, zy, zz) || 1; zx /= l; zy /= l; zz /= l;
  var xx = up[1] * zz - up[2] * zy, xy = up[2] * zx - up[0] * zz, xz = up[0] * zy - up[1] * zx;
  l = Math.hypot(xx, xy, xz) || 1; xx /= l; xy /= l; xz /= l;
  var yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
  o[0] = xx; o[1] = yx; o[2] = zx; o[3] = 0;
  o[4] = xy; o[5] = yy; o[6] = zy; o[7] = 0;
  o[8] = xz; o[9] = yz; o[10] = zz; o[11] = 0;
  o[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
  o[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
  o[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
  o[15] = 1;
  return o;
}
function m4Translation(o, x, y, z) { m4Identity(o); o[12] = x; o[13] = y; o[14] = z; return o; }
function m4Scaling(o, x, y, z) { m4Identity(o); o[0] = x; o[5] = y; o[10] = z; return o; }
// Rotation about a unit axis (x, y, z) by `a` radians.
function m4Rotation(o, x, y, z, a) {
  var c = Math.cos(a), s = Math.sin(a), t = 1 - c;
  o[0] = t * x * x + c; o[1] = t * x * y + s * z; o[2] = t * x * z - s * y; o[3] = 0;
  o[4] = t * x * y - s * z; o[5] = t * y * y + c; o[6] = t * y * z + s * x; o[7] = 0;
  o[8] = t * x * z + s * y; o[9] = t * y * z - s * x; o[10] = t * z * z + c; o[11] = 0;
  o[12] = 0; o[13] = 0; o[14] = 0; o[15] = 1;
  return o;
}
// Yaw (Y), then pitch (X), then roll (Z), then uniform scale, then translate:
// the one-call model matrix for most props.
function m4Model(o, tx, ty, tz, yaw, pitch, roll, s) {
  var cy = Math.cos(yaw), sy = Math.sin(yaw), cx = Math.cos(pitch), sx = Math.sin(pitch), cz = Math.cos(roll), sz = Math.sin(roll);
  o[0] = (cy * cz + sy * sx * sz) * s; o[1] = (cx * sz) * s; o[2] = (-sy * cz + cy * sx * sz) * s; o[3] = 0;
  o[4] = (-cy * sz + sy * sx * cz) * s; o[5] = (cx * cz) * s; o[6] = (sy * sz + cy * sx * cz) * s; o[7] = 0;
  o[8] = (sy * cx) * s; o[9] = (-sx) * s; o[10] = (cy * cx) * s; o[11] = 0;
  o[12] = tx; o[13] = ty; o[14] = tz; o[15] = 1;
  return o;
}
// General inverse. Returns null (and leaves o alone) for a singular matrix.
function m4Invert(o, a) {
  var a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3], a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
  var a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11], a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];
  var b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10;
  var b03 = a01 * a12 - a02 * a11, b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12;
  var b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30, b08 = a20 * a33 - a23 * a30;
  var b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
  var det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det) return null;
  det = 1 / det;
  o[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det; o[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
  o[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det; o[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
  o[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det; o[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
  o[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det; o[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
  o[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det; o[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
  o[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det; o[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
  o[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det; o[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
  o[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det; o[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
  return o;
}
// Transform a point (w = 1) by a mat4, with the perspective divide.
function m4Point(o, m, x, y, z) {
  var w = m[3] * x + m[7] * y + m[11] * z + m[15] || 1;
  o[0] = (m[0] * x + m[4] * y + m[8] * z + m[12]) / w;
  o[1] = (m[1] * x + m[5] * y + m[9] * z + m[13]) / w;
  o[2] = (m[2] * x + m[6] * y + m[10] * z + m[14]) / w;
  return o;
}
function v3Set(o, x, y, z) { o[0] = x; o[1] = y; o[2] = z; return o; }
function v3Add(o, a, b) { o[0] = a[0] + b[0]; o[1] = a[1] + b[1]; o[2] = a[2] + b[2]; return o; }
function v3Sub(o, a, b) { o[0] = a[0] - b[0]; o[1] = a[1] - b[1]; o[2] = a[2] - b[2]; return o; }
function v3Scale(o, a, s) { o[0] = a[0] * s; o[1] = a[1] * s; o[2] = a[2] * s; return o; }
function v3Dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function v3Len(a) { return Math.hypot(a[0], a[1], a[2]); }
function v3Cross(o, a, b) {
  var x = a[1] * b[2] - a[2] * b[1], y = a[2] * b[0] - a[0] * b[2], z = a[0] * b[1] - a[1] * b[0];
  o[0] = x; o[1] = y; o[2] = z; return o;
}
function v3Normalize(o, a) { var l = Math.hypot(a[0], a[1], a[2]) || 1; o[0] = a[0] / l; o[1] = a[1] / l; o[2] = a[2] / l; return o; }
function v3Lerp(o, a, b, t) { o[0] = a[0] + (b[0] - a[0]) * t; o[1] = a[1] + (b[1] - a[1]) * t; o[2] = a[2] + (b[2] - a[2]) * t; return o; }
function clamp01(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }
function lerp(a, b, t) { return a + (b - a) * t; }
function smooth01(x) { x = x < 0 ? 0 : x > 1 ? 1 : x; return x * x * (3 - 2 * x); }
//// /KIT:math

//// KIT:glsl-noise
// GLSL noise, as a string to concatenate into a shader. Needs: nothing.
//   hash11/21/22/31/33   cheap repeatable randomness (no sin(), stable on all GPUs)
//   vnoise2 / vnoise3    value noise, 0..1, the cheapest smooth noise
//   gnoise3              gradient noise, -1..1, smoother and less grid-like
//   fbm2 / fbm3          layered noise ("clouds"); `oct` is a constant 1..6
//   curl3                divergence-free flow field: particles that swirl, never clump
// Cost guide for a full-screen pass at 1080p on integrated graphics:
// vnoise is nearly free, fbm with 4 octaves is fine once per pixel, gnoise3
// inside a ray-march loop is NOT fine: keep noise out of inner loops.
var GLSL_NOISE = [
  'float hash11(float p){ p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }',
  'float hash21(vec2 p){ vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }',
  'vec2 hash22(vec2 p){ vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); q += dot(q, q.yzx + 33.33); return fract((q.xx + q.yz) * q.zy); }',
  'float hash31(vec3 p){ p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }',
  'vec3 hash33(vec3 p){ p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.xxy + p.yxx) * p.zyx); }',
  'float vnoise2(vec2 p){',
  '  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);',
  '  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x), mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x), f.y);',
  '}',
  'float vnoise3(vec3 p){',
  '  vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);',
  '  return mix(mix(mix(hash31(i), hash31(i + vec3(1.0, 0.0, 0.0)), f.x), mix(hash31(i + vec3(0.0, 1.0, 0.0)), hash31(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),',
  '             mix(mix(hash31(i + vec3(0.0, 0.0, 1.0)), hash31(i + vec3(1.0, 0.0, 1.0)), f.x), mix(hash31(i + vec3(0.0, 1.0, 1.0)), hash31(i + vec3(1.0, 1.0, 1.0)), f.x), f.y), f.z);',
  '}',
  'float gnoise3(vec3 p){',
  '  vec3 i = floor(p), f = fract(p), u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);',
  '  #define KG(o) dot(hash33(i + o) * 2.0 - 1.0, f - o)',
  '  float r = mix(mix(mix(KG(vec3(0.0, 0.0, 0.0)), KG(vec3(1.0, 0.0, 0.0)), u.x), mix(KG(vec3(0.0, 1.0, 0.0)), KG(vec3(1.0, 1.0, 0.0)), u.x), u.y),',
  '                mix(mix(KG(vec3(0.0, 0.0, 1.0)), KG(vec3(1.0, 0.0, 1.0)), u.x), mix(KG(vec3(0.0, 1.0, 1.0)), KG(vec3(1.0, 1.0, 1.0)), u.x), u.y), u.z);',
  '  #undef KG',
  '  return r * 1.15;',
  '}',
  'float fbm2(vec2 p, const int oct){',
  '  float a = 0.5, s = 0.0;',
  '  for (int i = 0; i < 6; i++){ if (i >= oct) break; s += a * vnoise2(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p + 17.3; a *= 0.5; }',
  '  return s;',
  '}',
  'float fbm3(vec3 p, const int oct){',
  '  float a = 0.5, s = 0.0;',
  '  for (int i = 0; i < 6; i++){ if (i >= oct) break; s += a * vnoise3(p); p = p * 2.02 + vec3(13.1, 7.7, 3.3); a *= 0.5; }',
  '  return s;',
  '}',
  // Curl of a smooth vector potential (3 value-noise fields), by finite differences.
  'vec3 kitPot(vec3 p){ return vec3(vnoise3(p), vnoise3(p + vec3(31.4, 15.9, 26.5)), vnoise3(p + vec3(58.9, 79.3, 23.8))); }',
  'vec3 curl3(vec3 p){',
  '  const float e = 0.12;',
  '  vec3 dx = kitPot(p + vec3(e, 0.0, 0.0)) - kitPot(p - vec3(e, 0.0, 0.0));',
  '  vec3 dy = kitPot(p + vec3(0.0, e, 0.0)) - kitPot(p - vec3(0.0, e, 0.0));',
  '  vec3 dz = kitPot(p + vec3(0.0, 0.0, e)) - kitPot(p - vec3(0.0, 0.0, e));',
  '  return vec3(dy.z - dz.y, dz.x - dx.z, dx.y - dy.x) / (2.0 * e);',
  '}',
  ''
].join('\n');
//// /KIT:glsl-noise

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
  'void main(){',
  '  vec2 q = vUv - 0.5;',
  '  vec3 c;',
  '  if (uB.y > 0.0) {',
  '    vec2 off = q * dot(q, q) * uB.y;',
  '    c = vec3(texture(uScene, vUv + off).r, texture(uScene, vUv).g, texture(uScene, vUv - off).b);',
  '  } else {',
  '    c = texture(uScene, vUv).rgb;',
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
  gl.uniform4f(post.fin.u.uB, P.time || 0, P.aberration || 0, P.saturation === undefined ? 1 : P.saturation, 0);
  glDrawFullscreen();
  gl.depthMask(true);
}
//// /KIT:post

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


// ════════════════════════════════════════════════════════════════════════════
// SPLIT MIRROR
// ════════════════════════════════════════════════════════════════════════════
// World units: the front opening is y -1..1, x -A..A (A = tile aspect), z = 0.
// The corridor runs away along -z and is measured in "rows": q = -z / spacing.
// Row k (blades, seam, light frame) stands at q = k + Q0 and shows the music
// from k * ROW_DELAY seconds ago.
var N = 80, ROWS = 10, Q0 = 0.26;
var TICK = 0.03, HJ = 32, ROW_TICKS = 3;                 // one row = 3 ticks = 90 ms

// ── Shared state: used by BOTH renderers ────────────────────────────────────
var envBass = envNew(0.05, 0.32), envMid = envNew(0.06, 0.40), envTreble = envNew(0.03, 0.22), envLevel = envNew(0.12, 0.8);
var kick = beatNew(0.26), snare = beatNew(0.28), hat = beatNew(0.18);
var idle = idleNew(); idle.quiet = 2; idle.v = 1;         // open in the resting state, not in an empty one
var S = { time: 0, drift: 0, stretch: 0, snare: 0, hat: 0, reduced: false, next: 0 };
var pulses = new Float32Array([-9, 0, -9, 0, -9, 0]);     // three light pulses: row they have reached, strength
var live = new Float32Array(N);                           // the front row, now
var ring = new Float32Array(N * (HJ + 1)), ringHead = 0, ringAcc = 0;   // what it was, every 30 ms
var hist = new Float32Array(N * HJ);                      // the ring unrolled and interpolated: row j = j ticks ago

function stepAudio(f, dt) {
  var b = f.bands || {}, o = f.onset || {}, i, j;
  S.reduced = f.reducedMotion === true;
  envStep(envBass, b.bass || 0, dt);
  envStep(envMid, b.mid || 0, dt);
  envStep(envTreble, b.treble || 0, dt);
  envStep(envLevel, f.level || 0, dt);
  idleStep(idle, f.level || 0, dt);
  beatStep(kick, o.kick || 0, dt, 0.3);
  beatStep(snare, o.snare || 0, dt, 0.18);
  beatStep(hat, o.hat || 0, dt, 0.1);
  S.time += dt;
  S.drift += dt * (S.reduced ? 0.5 : 1);
  S.stretch += (envBass.v - S.stretch) * expK(dt, 0.3);
  S.snare += (snare.pulse - S.snare) * expK(dt, S.reduced ? 0.35 : 0.015);
  S.hat += (hat.pulse - S.hat) * expK(dt, S.reduced ? 0.35 : 0.012);
  if (kick.hit) {
    pulses[S.next * 2] = -0.4;
    pulses[S.next * 2 + 1] = Math.min(1, 0.35 + kick.strength) * (S.reduced ? 0.3 : 1);
    S.next = (S.next + 1) % 3;
  }
  for (i = 0; i < 3; i++) if (pulses[i * 2] < 20) pulses[i * 2] += dt / (S.reduced ? 0.16 : 0.07);

  // The front row. In silence a slow swell walks along it instead, and because
  // it goes through the same history, the swell travels down the corridor too.
  var bins = viz.bins(N), ka = expK(dt, 0.02), kr = expK(dt, 0.18);
  for (i = 0; i < N; i++) {
    var v = bins ? +bins[i] : 0;
    if (!(v > 0)) v = 0;
    if (v > 1) v = 1;
    v = Math.max(0, v - 0.03) / 0.97;
    v = v * (0.62 + 0.38 * v) * 1.12;                     // a little contrast: peaks stand out of a loud mix
    var x = i / N;
    var w = 0.5 + 0.5 * Math.sin(x * 9.4 - S.time * 0.62), w2 = 0.5 + 0.5 * Math.sin(x * 23.0 + S.time * 0.41);
    v = Math.max(v, 0.022 + idle.v * (0.012 + 0.17 * w * w * (0.55 + 0.45 * w2)));
    if (v > 1) v = 1;
    live[i] += (v - live[i]) * (v > live[i] ? ka : kr);
  }
  ringAcc += dt;
  while (ringAcc >= TICK) {
    ringAcc -= TICK;
    ringHead = (ringHead + 1) % (HJ + 1);
    ring.set(live, ringHead * N);
  }
  var fr = ringAcc / TICK;
  hist.set(live, 0);
  for (j = 1; j < HJ; j++) {
    var a = ((ringHead - j + HJ + 1) % (HJ + 1)) * N, c = ((ringHead - j + 1 + HJ + 1) % (HJ + 1)) * N, d = j * N;
    for (i = 0; i < N; i++) hist[d + i] = ring[a + i] + (ring[c + i] - ring[a + i]) * fr;
  }
}
// How much of the three travelling kick pulses is at depth q right now.
function pulseAt(k) {
  var s = 0;
  for (var i = 0; i < 3; i++) { var d = k - pulses[i * 2]; s += pulses[i * 2 + 1] * Math.exp(-d * d * (d < 0 ? 0.55 : 1.8)); }
  return s;
}

// ── WebGL renderer ──────────────────────────────────────────────────────────
// One acrylic blade: rectangular section with bevelled front edges and a
// chamfered tip, growing along +y. Slots: 0 = which corner (x, up, z),
// 1 = normal, 2 = kind of face (0 front, 1 bevel, 2 side, 3 tip), 3 = how many
// bevel widths to move from that corner, so bevels never stretch with height.
function bladeMesh(detail) {
  var P = [], M = [], U = [], B = [], I = [], r = Math.SQRT1_2;
  var sec = detail
    ? [[-1, -1, 0, 0], [-1, 0, 0, -1], [-1, 0, 1, 0], [1, 0, -1, 0], [1, 0, 0, -1], [1, -1, 0, 0]]
    : [[-1, -1, 0, 0], [-1, 0, 0, 0], [1, 0, 0, 0], [1, -1, 0, 0]];
  var nrm = detail ? [[-1, 0], [-r, r], [0, 1], [r, r], [1, 0]] : [[-1, 0], [0, 1], [1, 0]];
  var kind = detail ? [2, 1, 0, 1, 2] : [2, 0, 2];
  function quad(a, b, c, d, n, k) {
    var s = P.length / 3, q = [a, b, c, d];
    for (var i = 0; i < 4; i++) { P.push(q[i][0], q[i][1], q[i][2]); B.push(q[i][3], q[i][4], q[i][5]); M.push(n[0], n[1], n[2]); U.push(k, 0); }
    I.push(s, s + 1, s + 2, s, s + 2, s + 3);
  }
  for (var i = 0; i < sec.length - 1; i++) {
    var a = sec[i], b = sec[i + 1], n = nrm[i];
    quad([a[0], 0, a[1], a[2], 0, a[3]], [b[0], 0, b[1], b[2], 0, b[3]], [b[0], 1, b[1], b[2], -1, b[3]], [a[0], 1, a[1], a[2], -1, a[3]], [n[0], 0, n[1]], kind[i]);
    var az = a[1] < 0 ? 1 : -1, bz = b[1] < 0 ? 1 : -1;
    quad([a[0], 1, a[1], a[2], -1, a[3]], [b[0], 1, b[1], b[2], -1, b[3]],
         [b[0], 1, b[1], b[2] - b[0], 0, b[3] + bz], [a[0], 1, a[1], a[2] - a[0], 0, a[3] + az], [n[0] * r, r, n[1] * r], 3);
  }
  quad([-1, 1, 0, 1, 0, -1], [1, 1, 0, -1, 0, -1], [1, 1, -1, -1, 0, 1], [-1, 1, -1, 1, 0, 1], [0, 1, 0], 3);
  return { pos: new Float32Array(P), nrm: new Float32Array(M), uv: new Float32Array(U), bary: new Float32Array(B), idx: new Uint16Array(I) };
}

var VS_BLADE = [
  '#version 300 es',
  'precision highp float;',
  'layout(location = 0) in vec3 aPos;',
  'layout(location = 1) in vec3 aNrm;',
  'layout(location = 2) in vec2 aKind;',
  'layout(location = 3) in vec3 aBev;',
  'uniform mat4 uViewProj;',
  'uniform highp sampler2D uHist;',
  'uniform vec4 uRow;',                     // history row, z, half width of the row, blade count
  'uniform vec4 uSize;',                    // half width, depth, bevel, height gain
  'uniform vec4 uImg;',                     // mirror image: x = x * .x + .y,  y = y * .z + .w
  'uniform float uFirst;',                  // 0 both halves, 1 upper only, -1 lower only
  'out vec3 vW; out vec3 vN; out vec4 vB; flat out vec2 vK;',
  'void main(){',
  '  int n = int(uRow.w), id = gl_InstanceID, col = id % n;',
  '  float up = uFirst != 0.0 ? uFirst : (id < n ? 1.0 : -1.0);',
  '  int j = int(uRow.x);',
  '  float h = n < 80 ? 0.5 * (texelFetch(uHist, ivec2(col * 2, j), 0).r + texelFetch(uHist, ivec2(col * 2 + 1, j), 0).r) : texelFetch(uHist, ivec2(col, j), 0).r;',
  '  float len = 0.016 + h * uSize.w;',
  '  vec3 p = vec3(aPos.x * uSize.x + aBev.x * uSize.z, aPos.y * len + aBev.y * uSize.z, aPos.z * uSize.y + aBev.z * uSize.z);',
  '  vec3 nn = aNrm;',
  '  p.xy *= up; nn.xy *= up;',              // the lower blade is the upper one turned half a turn
  '  p.x += ((float(col) + 0.5) / float(n) * 2.0 - 1.0) * uRow.z;',
  '  vB = vec4(aPos.y * len + aBev.y * uSize.z, len, h, float(col) / float(n));',
  '  p.xy = p.xy * uImg.xz + uImg.yw; nn.xy *= uImg.xz;',
  '  p.z += uRow.y;',
  '  vW = p; vN = nn; vK = aKind;',
  '  gl_Position = uViewProj * vec4(p, 1.0);',
  '}'
].join('\n');

var FS_BLADE = [
  '#version 300 es',
  'precision highp float;',
  'in vec3 vW; in vec3 vN; in vec4 vB; flat in vec2 vK;',
  'uniform vec3 uEye, uCol, uCol2, uHot, uFog;',
  'uniform vec4 uGain;',                    // overall, body, edges and tips, share of fine detail
  'uniform vec4 uFx;',                      // hat glint, alpha, pulse, seam light
  'out vec4 o;',
  'void main(){',
  '  vec3 V = normalize(uEye - vW), N = normalize(vN);',
  '  float ndv = clamp(dot(N, V), 0.0, 1.0), k = vK.x;',
  '  float y = vB.x, len = vB.y, e = vB.z, t = clamp(y / len, 0.0, 1.0);',
  '  vec3 tint = mix(uCol, uCol2, vB.w * vB.w * 0.10);',
  // Edge-lit acrylic: light enters at the seam, thins out along the blade and
  // comes out again at the bevels and the tip.
  '  float feed = exp(-y * 9.0) * uFx.w;',
  '  float body = 0.022 + 0.13 * pow(1.0 - t, 3.0) + 0.10 * t * t * t * e;',
  '  float edge = 0.24 + 0.36 * (1.0 - t) * (1.0 - t) + 0.70 * t * t * e;',
  '  float tipA = smoothstep(0.05, 0.0, len - y);',
  '  float isEdge = k > 0.5 && k < 1.5 ? 1.0 : 0.0, isSide = k > 1.5 && k < 2.5 ? 1.0 : 0.0, isTip = k > 2.5 ? 1.0 : 0.0;',
  '  float lum = body * uGain.y * (1.0 - isEdge) * (1.0 - isTip);',
  '  lum *= 1.0 - 0.8 * isSide;',
  '  lum += edge * isEdge * uGain.z;',
  '  lum = mix(edge * 0.42 * uGain.z + body * uGain.y * 0.6, lum, max(uGain.w, 0.0));',   // far away the bevels are finer than a pixel: use the average
  '  vec3 c = tint * lum * mix(vec3(1.0), tint, 0.45 * (1.0 - isEdge)) * 1.15;',
  '  float F = pow(1.0 - ndv, 4.0);',
  '  c += mix(uCol2, uHot, 0.3) * F * isSide * (0.02 + 0.10 * e) * (1.0 - t * 0.5);',
  '  c += mix(tint, uHot, 0.55) * (isTip * 1.5 + tipA * 0.22) * (0.2 + e * 1.3) * uGain.z;',
  '  c += uHot * (isTip + tipA * 0.6) * uFx.x * smoothstep(0.55, 0.8, vB.w) * 5.0;',
  '  c += mix(tint, uHot, 0.35) * feed;',
  '  c += tint * uFx.z * (0.12 + 0.5 * (1.0 - t)) * (0.15 + 1.1 * isEdge);',
  // A soft studio reflection sliding down the front faces as you move past.
  '  float gl0 = smoothstep(0.75, 1.0, sin((vW.x - uEye.x * 1.7) * 1.3 + vW.y * 1.1));',
  '  c += mix(uCol, vec3(1.0), 0.4) * gl0 * 0.055 * (1.0 - isSide) * uGain.w;',
  '  c *= uGain.x;',
  '  float a = uFx.y * (0.72 + 0.28 * F);',
  '  o = vec4(c + uFog * a, a);',
  '}'
].join('\n');

// The corridor itself, solved per pixel: which wall does this ray meet, how
// far down, and how much light is there? Light frames, their glow, the pools of
// light the blades throw on floor and ceiling, all from one full-screen pass.
var FS_ROOM = [
  '#version 300 es',
  'precision highp float;',
  'in vec2 vUv;',
  'uniform highp sampler2D uHist;',
  'uniform vec4 uCam;',                     // eye x, y, distance, A
  'uniform vec4 uQ;',                       // row spacing, half width of a row, pixel height in world units, fog per row
  'uniform vec4 uL;',                       // frame brightness, pool brightness, seam brightness, diode sparkle
  'uniform vec4 uP[3];',                    // kick pulses: row, strength
  'uniform float uTime;',
  'uniform vec3 uColA, uColB, uColC, uBg, uHot;',
  'out vec4 o;',
  GLSL_NOISE,
  'float bladeLight(float u, float row){',
  '  float v = (row + 0.5) / 32.0, s = 0.0;',
  '  s += texture(uHist, vec2(u, v)).r * 0.3;',
  '  s += (texture(uHist, vec2(u - 0.012, v)).r + texture(uHist, vec2(u + 0.012, v)).r) * 0.2;',
  '  s += (texture(uHist, vec2(u - 0.032, v)).r + texture(uHist, vec2(u + 0.032, v)).r) * 0.15;',
  '  return s;',
  '}',
  'void main(){',
  '  vec2 p = (vUv * 2.0 - 1.0) * vec2(uCam.w, 1.0);',
  '  vec2 e = p - uCam.xy;',
  '  vec2 ae = max(abs(e), vec2(1e-4)), sg = sign(e + 1e-6);',
  '  vec2 hit = (sg * vec2(uCam.w, 1.0) - p) * sg / ae * uCam.z;',       // depth at which the ray meets the side wall / the floor or ceiling
  '  bool flr = hit.y < hit.x;',
  '  float depth = flr ? hit.y : hit.x;',
  '  float q = depth / uQ.x;',
  '  vec2 w = p + e * depth / uCam.z;',
  '  float along = flr ? w.x : w.y, lim = flr ? uCam.w : 1.0;',
  '  float fw = (depth + uCam.z) / (flr ? ae.y : ae.x) * uQ.z / uQ.x;',  // how much depth one pixel covers
  '  float fwA = (depth + uCam.z) / uCam.z * uQ.z;',
  '  float g = q - ' + Q0.toFixed(2) + ', kf = max(floor(g + 0.5), 0.0), r = g - kf;',
  '  float fade = exp(-kf * uQ.w), fadeQ = exp(-max(g, 0.0) * uQ.w);',
  '  float pulse = 0.0;',
  '  for (int i = 0; i < 3; i++){ float d = g - uP[i].x; pulse += uP[i].y * exp(-d * d * (d < 0.0 ? 0.55 : 1.8)); }',
  '  vec3 ringCol = mix(uColB, uColC, 1.0 - exp(-kf * 0.3));',
  '  vec3 rowCol = mix(uColA, uColB, 1.0 - exp(-max(g, 0.0) * 0.35));',
  // Polished dark panels, a little uneven so the light on them has texture.
  '  float grain = vnoise2(vec2(along * 26.0, g * 1.6)) * 0.6 + vnoise2(vec2(along * 7.0, g * 5.0)) * 0.4;',
  '  float seamP = abs(fract(g + 0.5) - 0.5);',
  '  vec3 c = uBg * (0.35 + 0.4 * grain) * fadeQ;',
  '  c *= 1.0 - 0.6 * exp(-pow((0.5 - seamP) / max(0.012, fw), 2.0)) * min(1.0, 0.03 / fw + 0.2);',
  // The frame of light around each row, drawn as an energy-conserving line.
  '  float wd = 0.020, ww = sqrt(wd * wd + fw * fw * 0.6);',
  '  float core = exp(-r * r / (ww * ww)) * wd / ww;',
  '  float dio = 0.5 + 0.5 * cos(along * 6.2831853 / 0.125);',
  '  float dv = clamp(1.0 - fwA / 0.05, 0.0, 1.0);',
  '  float cell = floor(along / 0.125 + 0.5);',
  '  float tw = hash21(vec2(cell + (flr ? 0.0 : 57.0) + sg.x * 13.0 + sg.y * 29.0, kf + floor(uTime)));',
  '  float led = mix(0.62, 0.22 + 0.95 * dio * dio, dv) + uL.w * step(0.86, tw) * dio * 3.0 * dv;',
  '  float halo = exp(-abs(r) * 11.0) * 0.11 + exp(-abs(r) * 3.4) * 0.018;',
  '  float corner = 1.0 + 0.7 * exp(-(lim - abs(along)) * 5.0);',         // two walls meet here, so there is twice the light
  '  float str = uL.x * (1.0 + pulse * 1.9) * (kf < 0.5 ? 0.62 : 1.0);',
  '  c += mix(ringCol, uHot, 0.12) * core * led * 2.6 * str * fade;',
  '  c += ringCol * halo * (0.55 + 0.7 * grain) * corner * str * fade;',
  // Pools of coloured light under and over every blade, sliding back in time.
  '  float jr = clamp(g, 0.0, 10.0) * ' + ROW_TICKS + '.0;',
  '  float under = 0.30 + 0.70 * exp(-abs(r) * 4.5);',
  '  if (flr) {',
  '    float u = (w.x / uQ.y) * 0.5 + 0.5;',
  '    float l = bladeLight(clamp(u, 0.0, 1.0), jr) * exp(-max(abs(u - 0.5) - 0.5, 0.0) * 30.0);',
  '    c += rowCol * l * l * (0.35 + 1.3 * l) * under * (0.5 + 0.8 * grain) * uL.y * fadeQ;',
  '  } else {',
  '    float l = bladeLight(sg.x < 0.0 ? 0.04 : 0.95, jr);',
  '    float s = exp(-abs(w.y) * 3.2), s2 = exp(-abs(w.y) * 22.0);',
  '    c += rowCol * (s * (0.10 + l * 0.7) + s2 * 0.35 * uL.z) * under * (0.5 + 0.8 * grain) * uL.y * fadeQ;',
  '  }',
  '  c += rowCol * pulse * 0.025 * fadeQ * (0.4 + grain);',
  // Where the corridor runs out: a breath of haze, never a hard end.
  '  c += mix(uColB, uColC, 0.5) * 0.010 * smoothstep(5.0, 16.0, q) * (0.5 + uL.y);',
  '  o = vec4(c, 1.0);',
  '}'
].join('\n');

// The seam of light: one ribbon per row, the front one bent by the waveform.
var SEAM_SEG = 160;
var VS_SEAM = [
  '#version 300 es',
  'precision highp float;',
  'uniform mat4 uViewProj;',
  'uniform sampler2D uWave;',
  'uniform vec4 uSeam;',                    // z, half length, half height of the ribbon, waveform height
  'out vec2 vS;',
  'void main(){',
  '  float x = float(gl_VertexID >> 1) / ' + SEAM_SEG + '.0, s = float(gl_VertexID & 1) * 2.0 - 1.0;',
  '  float w = 0.0;',
  '  if (uSeam.w > 0.0) {',
  '    for (int i = -2; i <= 2; i++) w += texture(uWave, vec2(x * 0.7 + 0.15 + float(i) * 0.0016, 0.5)).r * 2.0 - 1.004;',
  '    w *= 0.2 * smoothstep(0.0, 0.12, x) * smoothstep(1.0, 0.88, x);',
  '  }',
  '  vS = vec2(x * 2.0 - 1.0, s * uSeam.z);',
  '  gl_Position = uViewProj * vec4(vS.x * uSeam.y, vS.y + w * uSeam.w, uSeam.x, 1.0);',
  '}'
].join('\n');
var FS_SEAM = [
  '#version 300 es',
  'precision highp float;',
  'in vec2 vS;',
  'uniform vec3 uCol, uHot;',
  'uniform vec4 uSg;',                      // line thickness, line brightness, haze brightness, streak brightness
  'uniform vec4 uSeam;',
  'out vec4 o;',
  'void main(){',
  '  float y = abs(vS.y), d = y / uSg.x;',
  '  float core = exp(-d * d);',
  '  float edge = 1.0 - smoothstep(0.7, 1.0, y / uSeam.z);',
  '  float ends = 1.0 - smoothstep(0.93, 1.0, abs(vS.x));',
  '  float hz = exp(-y / (uSeam.z * 0.24)) * uSg.z;',
  '  float st = exp(-d * 0.33) * uSg.w * exp(-vS.x * vS.x * 1.6);',
  '  o = vec4((mix(uCol, uHot, 0.45) * core * uSg.y + uCol * hz + mix(uCol, uHot, 0.3) * st) * edge * ends, 0.0);',
  '}'
].join('\n');

// The front frame: a bevelled metal surround at the very edge of the tile.
var VS_FRAME = [
  '#version 300 es',
  'precision highp float;',
  'uniform vec4 uF;',                       // A, frame width
  'out vec2 vP; flat out vec2 vDir;',
  'void main(){',
  '  int side = gl_VertexID / 6, v = gl_VertexID % 6;',
  '  float a = (v == 0 || v == 2 || v == 3) ? -1.0 : 1.0, inn = (v == 0 || v == 1 || v == 4) ? 0.0 : 1.0;',
  '  vec2 h = vec2(uF.x, 1.0) - inn * uF.y;',
  '  vec2 p = side == 0 ? vec2(a * h.x, -h.y) : side == 1 ? vec2(-a * h.x, h.y) : side == 2 ? vec2(h.x, a * h.y) : vec2(-h.x, -a * h.y);',
  '  vDir = side == 0 ? vec2(0.0, -1.0) : side == 1 ? vec2(0.0, 1.0) : side == 2 ? vec2(1.0, 0.0) : vec2(-1.0, 0.0);',
  '  vP = p;',
  '  gl_Position = vec4(p / vec2(uF.x, 1.0), 0.0, 1.0);',
  '}'
].join('\n');
var FS_FRAME = [
  '#version 300 es',
  'precision highp float;',
  'in vec2 vP; flat in vec2 vDir;',
  'uniform vec4 uF, uFl;',                  // uFl: light from the first frame, blade light, snare, drift
  'uniform highp sampler2D uHist;',
  'uniform vec3 uColA, uColB, uMetal, uHot;',
  'out vec4 o;',
  GLSL_NOISE,
  'void main(){',
  '  float d = (dot(vec2(uF.x, 1.0), abs(vDir)) - dot(vP, vDir)) / uF.y;', // 0 at the tile edge, 1 at the opening
  '  float al = dot(vP, abs(vDir.yx));',
  '  float lim = abs(vDir.x) > 0.5 ? 1.0 : uF.x;',
  '  float px = fwidth(d);',
  '  float inner = smoothstep(0.58 - px, 0.58 + px, d), lip = smoothstep(0.90 - px, 0.90 + px, d);',
  '  float outer = 1.0 - smoothstep(0.16 - px, 0.16 + px, d);',
  '  float br = hash21(floor(vec2(al * 420.0, d * 14.0))) * 0.5 + 0.5;',
  '  float top = vDir.y * 0.5 + 0.5;',
  '  float sheen = pow(0.5 + 0.5 * cos(al * 1.5 - uFl.w * 2.0 + vDir.x), 6.0);',
  '  vec3 c = uMetal * (0.10 + 0.22 * top + 0.5 * sheen * (1.0 - inner)) * (0.75 + 0.25 * br);',
  '  c += uMetal * outer * (0.25 + 0.5 * top + sheen);',
  // The inner bevel looks into the box, so it picks up what burns in there.
  '  float l;',
  '  if (abs(vDir.y) > 0.5) { float u = clamp(vP.x / uF.x * 0.5 + 0.5, 0.0, 1.0); l = texture(uHist, vec2(u, 0.5 / 32.0)).r * 0.6 + 0.2 * (texture(uHist, vec2(u - 0.02, 0.5 / 32.0)).r + texture(uHist, vec2(u + 0.02, 0.5 / 32.0)).r); }',
  '  else l = exp(-abs(al) * 3.0) * (0.25 + texture(uHist, vec2(vDir.x < 0.0 ? 0.04 : 0.95, 0.5 / 32.0)).r);',
  '  c += uColA * inner * (1.0 - lip * 0.5) * l * l * uFl.y * (0.4 + 0.6 * smoothstep(0.58, 1.0, d));',
  '  c += uColB * inner * smoothstep(0.55, 0.95, d) * uFl.x * 0.22;',
  '  c += mix(uColB, uHot, 0.5) * lip * (uFl.x * 0.5 + uFl.z * 1.5);',
  '  c *= 1.0 - 0.55 * smoothstep(px * 1.5, 0.0, abs(d - 0.58)) ;',
  '  o = vec4(c, 1.0);',
  '}'
].join('\n');

var DUST_N = 420;
var DUST_GLSL = [
  'uniform vec4 uDu;',                      // time, A, corridor depth, treble
  'uniform vec4 uDv;',                      // hat, level
  'uniform vec3 uDa, uDb;',
  'void particle(in vec4 s, out vec3 pos, out float size, out vec4 col){',
  '  float z = fract(s.z + uDu.x * 0.006 * (0.4 + s.w));',
  '  pos.x = (fract(s.x + sin(uDu.x * 0.05 + s.w * 30.0) * 0.012) * 2.0 - 1.0) * uDu.y * 0.96;',
  '  pos.y = (fract(s.y + uDu.x * 0.004 * (s.w - 0.3)) * 2.0 - 1.0) * 0.94;',
  '  pos.z = -0.05 - z * uDu.z;',
  '  float tw = 0.5 + 0.5 * sin(uDu.x * (0.6 + s.w * 2.2) + s.w * 80.0); tw *= tw;',
  '  size = 0.004 + 0.007 * s.w * s.w;',
  '  float near = exp(-abs(pos.y) * 2.6);',
  '  col = vec4(mix(uDa, uDb, z), (0.10 + near * (0.5 + uDv.y * 1.2) + tw * (uDu.w * 1.2 + uDv.x * 2.5)) * smoothstep(0.0, 0.06, z) * (1.0 - z));',
  '}'
].join('\n');

var G = null, glFailed = false, builtGen = -1;
var gov = govNew({ budgetMs: 8 });
var POST = { exposure: 1.0, bloom: 0.50, threshold: 0.95, knee: 0.6, radius: 1.1, vignette: 0.30, grain: 0.028, aberration: 0, saturation: 1.06, time: 0 };
var Q_ROWS = [10, 10, 9, 7, 6], Q_IMG = [2, 2, 1, 0, 0], Q_MSAA = [4, 4, 4, 2, 0];
var cam = { eye: new Float32Array(3), view: m4(), proj: m4(), viewProj: m4() };
var cA = new Float32Array(3), cB = new Float32Array(3), cC = new Float32Array(3), cRow = new Float32Array(3), cFog = new Float32Array(3), cMetal = new Float32Array(3), cHot = new Float32Array(3);
var pU = new Float32Array(12);

function buildGL() {
  var g = {};
  postInit({ samples: 4, levels: 6 });
  g.pRoom = glProgram(GLSL_FULLSCREEN_VS, FS_ROOM, 'corridor');
  g.pBlade = glProgram(VS_BLADE, FS_BLADE, 'blades');
  g.pSeam = glProgram(VS_SEAM, FS_SEAM, 'seam');
  g.pFrame = glProgram(VS_FRAME, FS_FRAME, 'frame');
  g.pDust = glProgram(GLSL_PART_VS_HEAD + DUST_GLSL + GLSL_PART_VS_MAIN, GLSL_PART_FS, 'dust');
  g.fine = glMesh(bladeMesh(true));
  g.plain = glMesh(bladeMesh(false));
  g.dust = partNew(DUST_N);
  g.hist = glDataTex(N, HJ, gl.R16F, gl.RED, gl.FLOAT, gl.LINEAR);
  return g;
}

// A window camera: the front opening always fills the tile exactly, and moving
// the eye slides everything behind it. That is how a real mirror box behaves,
// and it means nothing is ever cropped, whatever the shape of the tile.
function windowCam(A, ex, ey, D, far) {
  var n = 0.05, k = n / D, l = (-A - ex) * k, r = (A - ex) * k, b = (-1 - ey) * k, t = (1 - ey) * k, m = cam.proj;
  m.fill(0);
  m[0] = 2 * n / (r - l); m[5] = 2 * n / (t - b);
  m[8] = (r + l) / (r - l); m[9] = (t + b) / (t - b);
  m[10] = -(far + n) / (far - n); m[11] = -1; m[14] = -2 * far * n / (far - n);
  cam.eye[0] = ex; cam.eye[1] = ey; cam.eye[2] = D;
  m4Translation(cam.view, -ex, -ey, -D);
  m4Mul(cam.viewProj, cam.proj, cam.view);
}

// Keep a theme colour bright enough to be a light source.
function lamp(o, c) {
  var m = Math.max(c[0], c[1], c[2], 1e-3);
  if (m < 0.62) colScale(o, c, 0.62 / m); else o.set(c);
  return o;
}

function drawGL(f, dt) {
  if (builtGen !== glGen) {
    try { G = buildGL(); builtGen = glGen; } catch (err) {
      if (gl.isContextLost()) return;   // lost while building: try again once it is back
      glFailed = true; G = null;
      if (typeof console !== 'undefined') console.error('splitmirror: WebGL set-up failed, using 2D. ' + (err && err.message));
      return;
    }
  }
  var level = envLevel.v, bass = envBass.v, mid = envMid.v, treble = envTreble.v, q = gov.level, k, u;
  colTheme(f.theme);
  colSat(cA, colT.accent, 1.3); lamp(cA, cA); colSat(cB, colT.accent2, 1.25); lamp(cB, cB); lamp(cC, colT.contrast);
  // Two near-equal colours would flatten the depth: push the far one apart.
  if (Math.abs(cA[0] - cB[0]) + Math.abs(cA[1] - cB[1]) + Math.abs(cA[2] - cB[2]) < 0.22) { var sw = cB[0]; cB[0] = cB[0] * 0.75 + cB[2] * 0.15; cB[2] = Math.min(1, cB[2] * 0.95 + sw * 0.25); }
  colMix(cHot, cA, colWhite, 0.62);
  colMix(cFog, colT.bg, cA, 0.012);
  colMix(cMetal, cA, colWhite, 0.55); colScale(cMetal, cMetal, 0.16);

  govBegin(gov);
  var scale = Math.min(1, 1440 / glH) * gov.scale;
  postSamples(Q_MSAA[q]);
  postResize(Math.round(glW * scale), Math.round(glH * scale));

  var A = glW / glH, tall = clamp01((1.25 - A) / 0.6), small = glH < 170 || glW < 240;
  var D = Math.max(2.3, A * 1.05), sp = D * lerp(0.27, 0.23, tall) * (1 + 0.15 * S.stretch);
  var ph = S.drift * 0.1257;                              // one turn in 50 s
  var ex = A * 0.26 * Math.sin(ph + 0.9), ey = 0.31 + 0.09 * Math.sin(ph * 2 + 0.4);
  windowCam(A, ex, ey, D, sp * 14 + D);
  var frameW = Math.max(0.042, 5 / glH), rw = A - frameW * 2.0 - A * 0.012;
  var blades = A < 1.0 || glW / Math.max(1, f.dpr || 1) < 430 ? 40 : 80;
  var pitch = 2 * rw / blades, hGain = lerp(0.86, 0.80, tall);

  glBindTex(0, G.hist);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, N, HJ, gl.RED, gl.FLOAT, hist);
  audTexUpdate(f);
  glBindTex(1, audTex.wave);
  glBindTex(0, G.hist);

  var fogRow = lerp(0.36, 0.17, clamp01(level * 1.7)), rest = idle.v;
  var frameI = 0.34 + mid * 0.62 + level * 0.12 + rest * 0.10 * Math.sin(S.time * 0.5);
  var rows = small ? Math.min(6, Q_ROWS[q]) : Q_ROWS[q], img = small ? 0 : Q_IMG[q];

  postBegin();
  gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);
  gl.depthMask(true); gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT);

  // 1. The corridor.
  for (k = 0; k < 3; k++) { pU[k * 4] = pulses[k * 2]; pU[k * 4 + 1] = pulses[k * 2 + 1]; }
  u = G.pRoom.u;
  gl.useProgram(G.pRoom.prog);
  gl.uniform1i(u.uHist, 0);
  gl.uniform4f(u.uCam, ex, ey, D, A);
  gl.uniform4f(u.uQ, sp, rw, 2 / post.scene.h, fogRow);
  gl.uniform4f(u.uL, frameI, 0.7 + level * 0.6, 1 + bass, treble * 0.6 + S.hat * 1.4);
  gl.uniform4fv(u.uP, pU);
  gl.uniform1f(u.uTime, S.time * (S.reduced ? 1 : 7));
  gl.uniform3fv(u.uColA, cA); gl.uniform3fv(u.uColB, cB); gl.uniform3fv(u.uColC, cC);
  gl.uniform3fv(u.uBg, colT.bg); gl.uniform3fv(u.uHot, cHot);
  glDrawFullscreen();

  // 2. Rows, far to near: glass first, then that row's seam of light.
  gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
  gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK);
  gl.enable(gl.BLEND);
  var ub = G.pBlade.u, us = G.pSeam.u;
  gl.useProgram(G.pBlade.prog);
  gl.uniform1i(ub.uHist, 0);
  gl.uniformMatrix4fv(ub.uViewProj, false, cam.viewProj);
  gl.uniform3fv(ub.uEye, cam.eye);
  gl.uniform3fv(ub.uHot, cHot);
  gl.uniform3fv(ub.uFog, cFog);
  gl.uniform4f(ub.uSize, pitch * 0.32, Math.min(pitch * 0.8, 0.045), pitch * 0.11, hGain);
  gl.useProgram(G.pSeam.prog);
  gl.uniform1i(us.uWave, 1);
  gl.uniformMatrix4fv(us.uViewProj, false, cam.viewProj);
  gl.uniform3fv(us.uHot, cHot);
  for (k = rows - 1; k >= 0; k--) {
    var z = -(k + Q0) * sp, fade = Math.exp(-k * fogRow), pl = pulseAt(k), front = k === 0;
    var gain = front ? 1.0 : 0.66 * fade * (0.75 + mid * 0.4);
    var fine = clamp01(1.25 - k * 0.3), mesh = k < 4 ? G.fine : G.plain;
    colMix(cRow, cA, cB, 1 - Math.exp(-k * 0.42));
    if (k > 0) { colSat(cRow, cRow, 1.45); lamp(cRow, cRow); }   // halfway between two opposite hues is grey: push it back out
    gl.useProgram(G.pBlade.prog);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(true);
    gl.uniform3fv(ub.uCol, cRow);
    gl.uniform3fv(ub.uCol2, cB);
    gl.uniform4f(ub.uRow, k * ROW_TICKS, z, rw, blades);
    // Reflections in the walls, floor and ceiling: the same row, mirrored.
    if (img > 0) {
      gl.uniform4f(ub.uGain, gain * (0.26 + mid * 0.2) + (front ? -0.12 : 0), 1, 0.8, 0);
      gl.uniform4f(ub.uFx, 0, 0.2, pl * 0.6, 0.4);
      gl.frontFace(gl.CW);
      gl.uniform1f(ub.uFirst, -1);
      gl.uniform4f(ub.uImg, 1, 0, -1, -2);
      glDraw(G.plain, blades);
      gl.uniform1f(ub.uFirst, 1);
      gl.uniform4f(ub.uImg, 1, 0, -1, 2);
      glDraw(G.plain, blades);
      if (img > 1) {
        gl.uniform1f(ub.uFirst, 0);
        gl.uniform4f(ub.uImg, -1, -2 * A, 1, 0);
        glDraw(G.plain, blades * 2);
        gl.uniform4f(ub.uImg, -1, 2 * A, 1, 0);
        glDraw(G.plain, blades * 2);
      }
      gl.frontFace(gl.CCW);
    }
    gl.uniform1f(ub.uFirst, 0);
    gl.uniform4f(ub.uImg, 1, 0, 1, 0);
    gl.uniform4f(ub.uGain, gain, 0.8 + mid * 0.9, 0.8 + treble * 0.9, fine);
    gl.uniform4f(ub.uFx, front ? S.hat : 0, front ? 0.94 : 0.74, pl * (front ? 0.55 : 0.95), front ? 0.30 + bass * 0.5 : 0.10 + bass * 0.2);
    glDraw(mesh, blades * 2);

    gl.useProgram(G.pSeam.prog);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.depthMask(false);
    gl.uniform3fv(us.uCol, cRow);
    var wide = front ? 0.34 : 0.12;
    gl.uniform4f(us.uSeam, z + 0.01, front ? A : rw + 0.03, wide, front ? 0.05 + bass * 0.05 : 0);
    gl.uniform4f(us.uSg, (front ? 0.0065 + bass * 0.009 : 0.0065) + 1.2 / post.scene.h * (1 + k * 0.27),
      (front ? 1.7 + bass * 1.8 + pl * 1.4 : (0.6 + bass * 0.6 + pl * 1.6) * fade) + rest * 0.3 * Math.sin(S.time * 0.8 - k * 0.5) * fade,
      front ? 0.02 + bass * 0.06 + pl * 0.06 : 0.02 * fade, front ? 0.03 + S.snare * 0.7 : 0);
    gl.bindVertexArray(glEmptyVao());
    gl.disable(gl.CULL_FACE);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, (SEAM_SEG + 1) * 2);
    gl.enable(gl.CULL_FACE);
  }

  // 3. Dust hanging in the box.
  gl.disable(gl.CULL_FACE);
  if (!small) {
    u = G.pDust.u;
    gl.useProgram(G.pDust.prog);
    partUniforms(u, cam, 1.1 * scale);
    gl.uniform4f(u.uDu, S.drift, A, sp * 7, treble);
    gl.uniform4f(u.uDv, S.hat, level, 0, 0);
    gl.uniform3fv(u.uDa, cHot); gl.uniform3fv(u.uDb, cB);
    partDraw(G.dust, q > 2 ? DUST_N / 2 : DUST_N);
  }

  // 4. The metal surround, over everything.
  gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);
  u = G.pFrame.u;
  gl.useProgram(G.pFrame.prog);
  gl.uniform1i(u.uHist, 0);
  gl.uniform4f(u.uF, A, frameW, 0, 0);
  gl.uniform4f(u.uFl, frameI * (1 + pulseAt(0) * 0.8), 1.2 + level * 0.6, S.snare, ph);
  gl.uniform3fv(u.uColA, cA); gl.uniform3fv(u.uColB, cB); gl.uniform3fv(u.uMetal, cMetal); gl.uniform3fv(u.uHot, cHot);
  gl.bindVertexArray(glEmptyVao());
  gl.drawArrays(gl.TRIANGLES, 0, 24);
  gl.depthMask(true);

  POST.time = S.time;
  POST.exposure = 0.98 + level * 0.10;
  postEnd(POST);
  govEnd(gov, dt);
}

// ── Canvas 2D fallback ──────────────────────────────────────────────────────
// The same box with flat drawing: nested frames, five rows of bars from the
// same history, and the seam. Gradients are cached per size and colour.
var F2 = { key: '', bar: null, glow: null };
function draw2d(f, dt) {
  var ctx = fallbackCtx(f);
  if (!ctx) return;
  var w = f.size.width, h = f.size.height;
  if (!(w > 0 && h > 0)) return;
  var theme = f.theme || {}, accent = theme.accent || '#7c8cdc', accent2 = theme.accent2 || '#dc7c8c';
  var ph = S.drift * 0.1257, vx = w / 2 + w * 0.13 * Math.sin(ph + 0.9), vy = h / 2 - h * (0.12 + 0.05 * Math.sin(ph * 2 + 0.4));
  var level = envLevel.v, bass = envBass.v, i, k, key = accent + '|' + w + '|' + h;
  if (F2.key !== key) {
    F2.bar = ctx.createLinearGradient(0, -h * 0.44, 0, h * 0.44);
    F2.bar.addColorStop(0, 'rgba(0,0,0,0)'); F2.bar.addColorStop(0.42, accent); F2.bar.addColorStop(0.58, accent); F2.bar.addColorStop(1, 'rgba(0,0,0,0)');
    F2.glow = ctx.createLinearGradient(0, -h * 0.2, 0, h * 0.2);
    F2.glow.addColorStop(0, 'rgba(0,0,0,0)'); F2.glow.addColorStop(0.5, accent); F2.glow.addColorStop(1, 'rgba(0,0,0,0)');
    F2.key = key;
  }
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#05060a';
  ctx.fillRect(0, 0, w, h);
  for (k = 7; k >= 0; k--) {
    var s = 1 / (1 + (k + Q0) * 0.27 * (1 + 0.15 * S.stretch)), fade = Math.exp(-k * lerp(0.42, 0.24, clamp01(level * 1.7))), pl = pulseAt(k);
    ctx.save();
    ctx.translate(vx + (w / 2 - vx) * s, vy + (h / 2 - vy) * s);
    ctx.scale(s, s);
    ctx.globalAlpha = Math.min(0.9, (0.28 + envMid.v * 0.5 + pl * 0.4) * fade);
    ctx.strokeStyle = accent2;
    ctx.lineWidth = Math.max(1, h * 0.006);
    ctx.strokeRect(-w / 2, -h / 2, w, h);
    if (k < 5) {
      var rw = w * 0.92, pitch = rw / N, bw = Math.max(1, pitch * 0.62);
      ctx.globalAlpha = k === 0 ? 1 : Math.min(0.6, (0.34 + pl * 0.3) * fade);
      ctx.fillStyle = k === 0 ? F2.bar : accent2;
      for (i = 0; i < N; i++) {
        var len = (0.016 + hist[k * ROW_TICKS * N + i] * 0.86) * h / 2;
        ctx.fillRect(-rw / 2 + pitch * i + (pitch - bw) / 2, -len, bw, len * 2);
      }
    }
    ctx.globalAlpha = Math.min(1, (0.5 + bass * 0.5 + pl * 0.3) * fade);
    ctx.fillStyle = accent;
    var th = Math.max(1, h * (0.004 + bass * 0.006));
    ctx.fillRect(-w / 2, -th / 2, w, th);
    if (k === 0) {
      ctx.globalAlpha = Math.min(0.5, 0.12 + bass * 0.3 + S.snare * 0.2);
      ctx.fillStyle = F2.glow;
      ctx.fillRect(-w / 2, -h * 0.2, w, h * 0.4);
    }
    ctx.restore();
  }
  ctx.globalAlpha = 1;
}

// ── Frame loop ──────────────────────────────────────────────────────────────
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
