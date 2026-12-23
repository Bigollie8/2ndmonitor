// Bars: sixty-four metal pistons rise from a dark stone slab, one per slice of
// the spectrum, each with a line of light inlaid down its face. A lamp behind
// the row throws their shadows forward over the slab, so the spectrum is
// written twice: once in metal, once in shadow.
//
// It is still the plain, readable spectrum of the app:
//  - heights are viz.bins(64) clamped to 0.04..1 with no extra smoothing;
//  - the peak shims keep the old rule (jump up, sink 0.008 per 1/60 s);
//  - the lens is SHIFTED, not tilted: the camera looks level and the frustum is
//    off-axis, so the plane of the front faces maps to the screen linearly.
//    Equal values give equal pixels anywhere in the row, whatever the camera
//    does behind it.
// The parts between "KIT" markers come from docs/viz-kit/kit.js.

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

// ---------------------------------------------------------------------------
// State shared by both renderers
// ---------------------------------------------------------------------------
var N = 64;
var HALF = N / 2;                          // the row spans -HALF..HALF, one unit per column
var vals = new Float32Array(N);            // exact bar heights, 0.04..1
var peaks = new Float32Array(N);           // peak shims
var slow = new Float32Array(N);            // lagging copy of vals, to find attacks
var heat = new Float32Array(N);            // a bin that just jumped glows hotter
var eBass = envNew(0.05, 0.4), eMid = envNew(0.06, 0.35), eTreb = envNew(0.02, 0.2);
var eLevel = envNew(0.15, 0.8), eHat = envNew(0.01, 0.12);
var kick = beatNew(0.24), snare = beatNew(0.26), hat = beatNew(0.18, 0.09);
var idle = idleNew();
var T = 0, swayPh = 0, waveAt = 9, waveAmp = 0, glintAt = 9, fillFlash = 0, calm = false;

function stepAudio(f, dt) {
  var b = f.bands || {}, o = f.onset || {}, i, v;
  calm = !!f.reducedMotion;
  var bins = viz.bins(N), k = dt * 60;
  var kSlow = expK(dt, 0.12), dHeat = Math.exp(-dt / 0.22);
  for (i = 0; i < N; i++) {
    v = bins[i];
    v = v > 0.04 ? (v < 1 ? v : 1) : 0.04;               // also catches NaN
    vals[i] = v;
    if (v > peaks[i]) peaks[i] = v;
    else peaks[i] = Math.max(v, peaks[i] - 0.008 * k);
    slow[i] += (v - slow[i]) * kSlow;
    heat[i] = Math.max(heat[i] * dHeat, clamp01((v - slow[i]) * 5));
  }
  envStep(eBass, b.bass, dt); envStep(eMid, b.mid, dt); envStep(eTreb, b.treble, dt);
  envStep(eLevel, f.level, dt); envStep(eHat, o.hat, dt);
  beatStep(kick, o.kick, dt, 0.26); beatStep(snare, o.snare, dt, 0.12); beatStep(hat, o.hat, dt, 0.15);
  idleStep(idle, f.level || 0, dt);
  if (kick.hit) { waveAt = 0; waveAmp = Math.min(1, 0.45 + kick.strength); }
  if (hat.hit && glintAt > 0.18) glintAt = 0;
  waveAt += dt; glintAt += dt;
  // The fill light may only climb so fast when the owner asked for less motion.
  var want = snare.pulse * (calm ? 0.4 : 1);
  fillFlash += (want - fillFlash) * (calm ? expK(dt, 0.12) : 1);
  T += dt;
  swayPh += dt * (Math.PI * 2 / 20) * (calm ? 0.4 : 1);
}

// ---------------------------------------------------------------------------
// WebGL2
// ---------------------------------------------------------------------------
var HW = 0.39;          // half the piston's width (column pitch = 1)
var DEP = 1.25;         // piston depth, behind the front plane z = 0
var WALL = 17;          // distance to the back wall
var SHIM = 0.26;        // peak shim thickness

// A bar with rounded vertical edges and a rounded top. Position y >= 1 means
// "this far (minus 1) below the top"; y == 0 means "at the base". The vertex
// shader puts the two ends where they belong, so the rounding never stretches.
function pistonMesh() {
  var pos = [], nrm = [], idx = [], ring = [], R = 0.1, SEG = 3, q, s, i, j;
  var cx = [HW - R, -(HW - R), -(HW - R), HW - R], cz = [-R, -R, -DEP + R, -DEP + R];
  for (q = 0; q < 4; q++) for (s = 0; s <= SEG; s++) {
    var a = (q + s / SEG) * Math.PI / 2;
    ring.push([cx[q], cz[q], Math.cos(a), Math.sin(a)]);
  }
  var n = ring.length;
  function addRing(y, inset, ny) {
    var h = Math.sqrt(Math.max(0, 1 - ny * ny));
    for (i = 0; i < n; i++) {
      var r = ring[i];
      pos.push(r[0] + r[2] * (R - inset), y, r[1] + r[3] * (R - inset));
      nrm.push(r[2] * h, ny, r[3] * h);
    }
  }
  addRing(0, 0, 0);
  for (s = 0; s <= SEG; s++) {
    var t = s / SEG * Math.PI / 2;
    addRing(1 + R * (1 - Math.sin(t)), R * (1 - Math.cos(t)), Math.sin(t));
  }
  var rings = SEG + 2;
  for (j = 0; j < rings - 1; j++) for (i = 0; i < n; i++) {
    var a0 = j * n + i, a1 = j * n + (i + 1) % n, b0 = a0 + n, b1 = a1 + n;
    idx.push(a0, b0, a1, a1, b0, b1);
  }
  var c = pos.length / 3;
  pos.push(0, 1, -DEP / 2); nrm.push(0, 1, 0);
  for (i = 0; i < n; i++) idx.push((rings - 1) * n + i, c, (rings - 1) * n + (i + 1) % n);
  return { pos: new Float32Array(pos), nrm: new Float32Array(nrm), idx: new Uint16Array(idx) };
}

// Uniforms every program shares.
var GLSL_COMMON = [
  'precision highp float;',
  'precision highp sampler2D;',
  'uniform mat4 uVP;',
  'uniform sampler2D uTex;',     // 64 x 1: height, peak, blurred height, heat (heights 0..1)
  'uniform vec3 uEye;',
  'uniform vec4 uDim;',          // plot height, eye distance, tiny tile 0/1, wall distance
  'uniform vec3 uKey;',          // lamp position
  'uniform vec3 uKeyCol, uFillCol, uAcc, uAcc2, uStone, uMetal;',
  'uniform vec4 uMus;',          // inlay gain, treble, kick pulse, fill flash
  'uniform vec4 uWave;',         // kick front x, kick front strength, glint height, glint strength
  'uniform vec4 uIdle;',         // idle 0..1, breath phase, level, bass
  'const float HW = ' + HW.toFixed(3) + ', DEP = ' + DEP.toFixed(3) + ', SHIM = ' + SHIM.toFixed(3) + ', HALF = 32.0;',
  'vec4 col(float i){ return (i < 0.0 || i > 63.0) ? vec4(0.0) : texelFetch(uTex, ivec2(int(i), 0), 0); }',
  'float wavef(float x){ float d = x + HALF - uWave.x; return uWave.y * exp(-d * d * (d > 0.0 ? 0.5 : 0.028)); }',
  'float breath(float x){ return 1.0 + uIdle.x * 0.3 * sin(uIdle.y - x * 0.11); }',
].join('\n');

var GLSL_GGX = [
  'vec3 ggx(vec3 N, vec3 V, vec3 L, vec3 alb, float rough, float metal){',
  '  vec3 H = normalize(L + V);',
  '  float nl = max(dot(N, L), 0.0), nv = max(dot(N, V), 0.02), nh = max(dot(N, H), 0.0), vh = max(dot(V, H), 0.0);',
  '  float a = rough * rough, a2 = a * a, d = nh * nh * (a2 - 1.0) + 1.0;',
  '  float D = a2 / (3.14159 * d * d + 1e-5), k = (rough + 1.0) * (rough + 1.0) * 0.125;',
  '  float G = 1.0 / ((nl * (1.0 - k) + k) * (nv * (1.0 - k) + k) * 4.0);',
  '  float m = 1.0 - vh, m2 = m * m; vec3 f0 = mix(vec3(0.04), alb, metal);',
  '  vec3 F = f0 + (1.0 - f0) * (m2 * m2 * m);',
  '  return ((1.0 - F) * (1.0 - metal) * alb * 0.3183 + F * (D * G)) * nl;',
  '}',
].join('\n');

var VS_BAR = [
  '#version 300 es',
  GLSL_COMMON,
  'layout(location = 0) in vec3 aPos;',
  'layout(location = 1) in vec3 aNrm;',
  'uniform float uShim;',
  'out vec3 vW, vN;',
  'out vec3 vL;',                 // local x, height under the top, local z
  'flat out vec4 vC;',            // index, top height, heat, base height
  'void main(){',
  '  float i = float(gl_InstanceID);',
  '  vec4 c = texelFetch(uTex, ivec2(gl_InstanceID, 0), 0);',
  '  float base = 0.0, top = c.r * uDim.x;',
  '  if (uShim > 0.5) { base = c.g * uDim.x + 0.1; top = base + SHIM; }',
  '  float y = aPos.y < 0.5 ? base : top - (aPos.y - 1.0);',
  '  vW = vec3(i + 0.5 - HALF + aPos.x, y, aPos.z);',
  '  vN = aNrm; vL = vec3(aPos.x, top - y, aPos.z);',
  '  vC = vec4(i, top, c.a, base);',
  '  gl_Position = uVP * vec4(vW, 1.0);',
  '}'
].join('\n');

var FS_BAR = [
  '#version 300 es',
  GLSL_COMMON, GLSL_GGX,
  'uniform float uShim;',
  'uniform sampler2D uNoise;',
  'in vec3 vW, vN, vL;',
  'flat in vec4 vC;',
  'out vec4 o;',
  // The room the metal reflects: a dark studio with a tall soft window on each
  // side and a warm-to-cool split. Two-colour, from the theme.
  'vec3 room(vec3 r){',
  '  vec3 c = uStone * (0.6 + 1.2 * smoothstep(-0.6, 0.9, r.y));',
  '  float a = r.x - 0.34, b = r.x + 0.42;',
  '  float z = smoothstep(-0.1, 0.5, r.z);',
  '  c += uFillCol * exp(-a * a * 7.0) * z * 0.55;',
  '  c += mix(uKeyCol, vec3(dot(uKeyCol, vec3(0.333))), 0.5) * exp(-b * b * 9.0) * z * 0.30;',
  '  c += uKeyCol * smoothstep(0.35, 0.95, r.y) * 0.5;',
  '  return c;',
  '}',
  'void main(){',
  '  vec3 N = normalize(vN), V = normalize(uEye - vW);',
  '  float H = uDim.x, top = vC.y, y = vW.y;',
  '  float len = max(top - vC.w, 1e-3), g = clamp((y - vC.w) / len, 0.0, 1.0);',
  '  float px = max(fwidth(vL.x), 1e-4);',
  '  float front = smoothstep(0.80, 0.97, N.z), up = smoothstep(0.80, 0.97, N.y);',
  // Brushed metal: grain runs up the bar, so it only bends the normal sideways.
  '  vec2 bu = vec2((vW.x + vL.z) * 0.61 + vC.x * 0.173, y * 0.012);',
  '  float br = texture(uNoise, bu).r - 0.5;',
  '  vec3 Nb = normalize(N + vec3(br * 0.22 * front, 0.0, br * 0.22 * (1.0 - front)) * (1.0 - up));',
  '  vec3 alb = uMetal * (0.92 + br * 0.35);',
  '  vec3 c = room(reflect(-V, Nb)) * alb * mix(0.35, 0.95, max(front, up));',
  // The lamp, and the neighbour that may stand in its way.
  '  vec3 Lk = uKey - vW; float ld = length(Lk); Lk /= ld;',
  '  float s = Lk.x > 0.0 ? 1.0 : -1.0;',
  '  float gap = max((1.0 - HW) - s * vL.x, 0.0) / max(abs(Lk.x), 1e-3);',
  '  vec4 nb = col(vC.x + s);',
  '  float inDepth = 1.0 - smoothstep(-0.25, 0.25, -DEP - (vW.z + Lk.z * gap));',
  '  float blocked = inDepth * smoothstep(-0.15, 0.35, nb.r * H - (y + Lk.y * gap));',
  '  float lit = (1.0 - 0.9 * blocked);',
  '  c += ggx(N, V, Lk, alb, 0.42, 0.75) * uKeyCol * 5.2 * lit;',
  // The fill, from the front right.
  '  vec3 Lf = normalize(vec3(0.45, 0.35, 0.82));',
  '  c += ggx(Nb, V, Lf, alb, 0.55, 0.45) * uFillCol * (0.46 + 1.7 * uMus.w);',
  // Foot of the bar sits in shade; the slab hands back a little colour.
  '  float foot = uShim > 0.5 ? 1.0 : smoothstep(-1.5, H * 0.24 + 2.0, y);',
  '  c *= mix(0.3, 1.0, foot);',
  '  float ax = abs(vL.x);',
  '  vec3 inkCol = mix(uAcc2, uAcc, smoothstep(0.0, 1.0, g));',
  // Low on the bar the line keeps its colour instead of washing out to white.
  // A colour that is already pure is left alone, or it would clip to a hard step.
  '  float kx = max(inkCol.r, max(inkCol.g, inkCol.b)), ks = 1.0 - min(inkCol.r, min(inkCol.g, inkCol.b)) / max(kx, 1e-4);',
  '  inkCol = max(mix(vec3(dot(inkCol, vec3(0.2126, 0.7152, 0.0722))), inkCol, 1.0 + 1.0 * (1.0 - g) * (1.0 - ks)), 0.0);',
  '  float hot = vC.z;',
  '  float treb = smoothstep(40.0, 46.0, vC.x);',
  '  if (uShim > 0.5) {',
  '    vec3 e = mix(uAcc, vec3(1.0), 0.45);',
  '    float edge = front * smoothstep(SHIM * 0.86, SHIM * 0.6, vL.y) * smoothstep(SHIM * 0.12, SHIM * 0.34, vL.y);',
  '    c += e * edge * (1.5 + 0.9 * uMus.z + 0.5 * uIdle.x) + e * up * 0.10;',
  '  } else {',
  '    float gain = uMus.x * breath(vW.x) * (1.0 + 1.1 * hot + 0.9 * wavef(vW.x));',
  '    float hw = mix(0.085, 0.12, uDim.z);',
  '    float inY = smoothstep(0.22, 0.32, vL.y) * smoothstep(0.10, 0.22, y);',
  '    float strip = (1.0 - smoothstep(hw - px * 0.6, hw + px * 0.6, ax)) * inY;',
  '    float rim = (1.0 - smoothstep(hw + 0.045, hw + 0.045 + px, ax)) * inY;',
  '    float bright = 0.50 + 1.05 * g * g + 0.25 * uIdle.x;',
  '    vec3 em = inkCol * bright * gain;',
  '    c *= 1.0 - 0.75 * rim * front;',
  '    c = mix(c, em * 1.35, strip * front);',
  '    float sp = exp(-max(ax - hw, 0.0) * 7.5) * front * (1.0 - strip);',
  '    c += em * sp * smoothstep(-0.05, 0.6, vL.y) * 0.24;',
  // The glint a hi-hat sends up the treble bars.
  '    float gl1 = (g - uWave.z) * 18.0;',
  '    c += mix(uAcc, vec3(1.0), 0.6) * exp(-gl1 * gl1) * uWave.w * treb * smoothstep(HW * 0.6, HW * 0.95, ax) * 0.45;',
  // Small lit window in the top.
  '    vec2 tq = abs(vec2(vL.x, vL.z + DEP * 0.5)) - vec2(0.15, 0.36);',
  '    float win = 1.0 - smoothstep(-0.02, 0.05, max(tq.x, tq.y));',
  '    c += uAcc * up * (win * 2.0 * gain * (1.0 + treb * uMus.y * 1.6) + 0.10);',
  '  }',
  '  o = vec4(c, 1.0);',
  '}'
].join('\n');

// Slab and wall: two big quads. aPos.xy in 0..1, spread by the shader.
var VS_SET = [
  '#version 300 es',
  GLSL_COMMON,
  'uniform float uWallOn;',
  'out vec3 vW;',
  'void main(){',
  '  vec2 q = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));',
  '  vec3 p = uWallOn > 0.5 ? vec3((q.x - 0.5) * 260.0, q.y * uDim.x * 3.0 + q.y * 60.0, -uDim.w)',
  '                         : vec3((q.x - 0.5) * 260.0, 0.0, mix(-uDim.w, uDim.y * 0.72, q.y));',
  '  vW = p; gl_Position = uVP * vec4(p, 1.0);',
  '}'
].join('\n');

var FS_SLAB = [
  '#version 300 es',
  GLSL_COMMON, GLSL_GGX,
  'uniform sampler2D uNoise, uText;',
  'uniform vec3 uTextAt;',       // z of the front edge, z depth, strength
  'in vec3 vW;',
  'out vec4 o;',
  'void main(){',
  '  vec3 p = vW, V = normalize(uEye - p);',
  '  float z = p.z, H = uDim.x, cx = p.x + HALF;',
  '  float n1 = texture(uNoise, p.xz * 0.115).r, n2 = texture(uNoise, p.xz * 0.021 + 0.37).g, n3 = texture(uNoise, p.xz * 0.37).r;',
  '  float grit = (n1 - 0.5) * 0.55 + (n2 - 0.5) * 0.8;',
  '  vec3 alb = uStone * (1.0 + 1.3 * grit) * 1.15;',
  '  float rough = 0.36 + 0.20 * n1;',
  '  vec3 Nn = normalize(vec3((n3 - 0.5) * 0.05, 1.0, (n1 - 0.5) * 0.05));',
  // The scale: pale metal let into the stone, with a hairline of shade beside it.
  '  float ink = 0.0, lip = 0.0;',
  '  float fx0 = uEye.x + (p.x - uEye.x) * uDim.y / (uDim.y - z);',
  '  vec2 tuv = vec2((fx0 + HALF) / 64.0, (uTextAt.x - z) / uTextAt.y);',
  '  if (uTextAt.z > 0.0 && tuv.x > 0.0 && tuv.x < 1.0 && tuv.y > 0.0 && tuv.y < 1.0) {',
  '    tuv.y = 1.0 - tuv.y; ink = texture(uText, tuv).r * uTextAt.z; lip = texture(uText, tuv + vec2(-0.0009, 0.035)).r * uTextAt.z;',
  '  }',
  // --- shadow of the row: follow the ray to the lamp back to the row's plane.
  '  float occ = 0.0;',
  '  if (z > 0.0) {',
  '    float zb = z + 0.42;',
  '    float s0 = z / (z - uKey.z), s1 = zb / (z - uKey.z);',
  '    float x0 = mix(cx, uKey.x + HALF, s0), x1 = mix(cx, uKey.x + HALF, s1), ry = uKey.y * s0;',
  '    float xm = 0.5 * (x0 + x1), he = HW + abs(x1 - x0) * 0.5;',
  '    float w = 0.05 + 0.034 * z, wy = 0.06 + 0.05 * z, b = floor(xm);',
  '    for (int k = -2; k <= 2; k++) {',
  '      float ci = b + float(k); vec4 c = col(ci);',
  '      if (c.r <= 0.0) continue;',
  '      float ov = clamp((he + w - abs(xm - ci - 0.5)) / (2.0 * w), 0.0, 1.0) * min(1.0, he / w);',
  '      float bar = smoothstep(-wy, wy, c.r * H - ry);',
  '      float sy = c.g * H + 0.1 + SHIM * 0.5 - ry;',
  '      float shim = clamp(1.0 - abs(sy) / (SHIM * 0.5 + wy), 0.0, 1.0) * min(1.0, SHIM / wy);',
  '      occ += ov * max(bar, shim * 0.8);',
  '    }',
  '    occ = min(occ, 1.0);',
  '  }',
  '  vec3 Lk = uKey - p; float d2 = dot(Lk, Lk); Lk *= inversesqrt(d2);',
  // The lamp has a hood: a soft-edged pool of light, not a flood.
  '  vec2 sp = vec2(p.x + uKey.x * 0.5, (z - 3.0) * 1.5) / 33.0;',
  '  float fall = dot(uKey, uKey) / d2 * (0.10 + 1.05 * exp(-pow(dot(sp, sp), 1.3) * 1.5));',
  '  float lit = 1.0 - 0.94 * occ;',
  '  float back = smoothstep(-uDim.w, -uDim.w * 0.2, z);',
  '  vec3 c = ggx(Nn, V, Lk, alb, rough, 0.0) * uKeyCol * 7.0 * fall * lit * mix(0.10, 1.0, back);',
  '  c += alb * uFillCol * 0.10;',
  // --- light from the inlays: each is a vertical line of light, which has an
  // exact answer on a floor: 1/r - 1/sqrt(r^2 + h^2).
  '  if (z > 0.0) {',
  '    float b = floor(cx), zz = z + 0.10; vec3 pool = vec3(0.0);',
  '    for (int k = -3; k <= 3; k++) {',
  '      float ci = b + float(k); vec4 q = col(ci);',
  '      float dx = cx - ci - 0.5, r2 = dx * dx + zz * zz, h = q.r * H;',
  '      float e = (inversesqrt(r2) - inversesqrt(r2 + h * h)) * zz * inversesqrt(r2);',
  '      float win = 1.0 - smoothstep(2.4, 3.5, abs(dx));',
  '      pool += mix(uAcc2, uAcc, clamp(zz * 0.12, 0.0, 0.8)) * e * win * (1.0 + q.a);',
  '    }',
  '    float far = texture(uTex, vec2(cx / 64.0, 0.5)).b;',
  '    pool += mix(uAcc2, uAcc, 0.5) * far * 0.35 * exp(-z * 0.09) * smoothstep(-4.0, 4.0, cx) * smoothstep(68.0, 60.0, cx);',
  '    c += pool * alb * 1.5 * uMus.x * breath(p.x);',
  // Honed stone gives back a soft ghost of the lit bars.
  '    vec3 rd = p - uEye; float t = z / -rd.z; float hx = cx + rd.x * t, hy = -rd.y * t;',
  '    vec4 q = col(floor(hx)); float fx = abs(fract(hx) - 0.5), bl = 0.05 + 0.05 * z;',
  '    float m = (1.0 - smoothstep(0.09 - bl, 0.09 + bl, fx)) * 0.12 / (0.12 + bl) * (1.0 - smoothstep(-0.2 - bl * 4.0, 0.0, hy - q.r * H));',
  '    float fr = 0.05 + 0.5 * pow(1.0 - V.y, 4.0);',
  '    c += mix(uAcc2, uAcc, clamp(hy / max(q.r * H, 0.01), 0.0, 1.0)) * m * fr * 3.2 * uMus.x * (0.75 + 0.5 * n1) * (0.6 + 1.2 * hy / max(q.r * H, 0.01));',
  // Contact shade and the seam of the slots, where a kick runs along the row.
  '    float inRow = smoothstep(-0.3, 0.2, cx) * smoothstep(64.3, 63.8, cx);',
  '    c *= 1.0 - 0.55 * exp(-z * 1.6) * inRow;',
  '    float wv = wavef(p.x);',
  '    c += uAcc * inRow * wv * (exp(-z * 2.6) * 1.5 + exp(-z * 0.42) * 0.22 * (0.6 + 0.8 * n1));',
  '  }',
  '  c *= 1.0 - 0.6 * lip * (1.0 - ink);',
  '  c += ink * c * 1.1;',
  '  c += ink * (mix(uAcc, vec3(0.7), 0.45) * 0.26 * (0.7 + 0.5 * uIdle.z) + uAcc * wavef(p.x) * 0.5);',
  '  o = vec4(c, 1.0);',
  '}'
].join('\n');

var FS_WALL = [
  '#version 300 es',
  GLSL_COMMON,
  'uniform sampler2D uNoise;',
  'uniform float uLines;',
  'in vec3 vW;',
  'out vec4 o;',
  'void main(){',
  '  vec3 p = vW; float H = uDim.x, k = uDim.y / (uDim.y + uDim.w);',
  // Where this wall point appears on the front plane. Reading the scale there
  // makes the engraved lines sit at exactly 25, 50, 75 and 100% of the bars.
  '  vec2 q = vec2(uEye.x + (p.x - uEye.x) * k, uEye.y + (p.y - uEye.y) * k);',
  '  float v = q.y / H, u = (q.x + HALF) / 64.0;',
  '  float n = texture(uNoise, p.xy * vec2(0.021, 0.034)).g, n1 = texture(uNoise, p.xy * vec2(0.13, 0.05)).r;',
  '  vec3 alb = uStone * (0.75 + 0.5 * n + 0.25 * (n1 - 0.5));',
  // Cast panels: joints, and the small round marks the formwork ties leave.
  '  vec2 pc = vec2(p.x / 22.0 + 0.5, p.y / 13.0), pf = abs(fract(pc) - 0.5), pw = fwidth(pc);',
  '  float joint = max(smoothstep(0.5 - 0.006 - pw.x, 0.5 - 0.002, pf.x), smoothstep(0.5 - 0.010 - pw.y, 0.5 - 0.003, pf.y));',
  '  vec2 td = (pf - vec2(0.36, 0.30)) * vec2(22.0, 13.0); float tie = 1.0 - smoothstep(0.28, 0.42, length(td));',
  '  float tone = texture(uNoise, floor(pc) * 0.37 + 0.11).g;',
  '  alb *= (0.72 + 0.56 * tone) * (1.0 - 0.45 * joint) * (1.0 - 0.28 * tie);',
  '  float s = texture(uTex, vec2(clamp(u, 0.0, 1.0), 0.5)).b * smoothstep(1.12, 0.94, u) * smoothstep(-0.12, 0.06, u);',
  // Wash from the lamp behind the row, brightest low and in the middle.
  '  float dx = (p.x - uKey.x * 0.6) / (HALF * 1.5);',
  '  float low = exp(-p.y / (H * 0.42 + 3.0));',
  '  vec3 c = alb * uKeyCol * (low * 0.80 * smoothstep(-1.0, 7.0, p.y) + 0.10) * exp(-dx * dx * 1.5);',
  // The lamp's beam hanging in the haze, slow smoke moving through it.
  '  float yt = H * 1.45, dn = max(yt - q.y, 0.0), cw = 3.0 + dn * 0.95 * max(1.0, 14.0 / H), bx = (q.x - uKey.x * mix(0.2, 0.75, clamp(dn / yt, 0.0, 1.0))) / cw;',
  '  float smoke = texture(uNoise, vec2(q.x * 0.011 + uIdle.y * 0.012, q.y * 0.016 - uIdle.y * 0.007)).g;',
  '  float smoke2 = texture(uNoise, vec2(q.x * 0.027 - uIdle.y * 0.016, q.y * 0.034 + uIdle.y * 0.005)).g;',
  '  float beam = exp(-bx * bx * 2.2) * smoothstep(0.0, H * 0.7, dn) * (0.25 + 1.5 * smoke * smoke2 * 2.0);',
  '  c += uKeyCol * beam * (0.030 - 0.012 * uIdle.z);',
  '  float over = max(v - s, 0.0);',
  '  c += alb * mix(uAcc2, uAcc, clamp(v, 0.0, 1.0)) * exp(-over * over * 14.0) * s * 1.5 * uMus.x;',
  '  c += alb * uFillCol * (0.10 + 0.5 * uMus.w) * smoothstep(-0.2, 1.1, u);',
  '  if (uLines > 0.0 && v > 0.1) {',
  '    float f = v * 4.0, w = fwidth(f), d = (fract(f - 0.5) - 0.5) / max(w, 1e-5);',
  '    if (f < 4.4) {',
  '      float cut = 1.0 - smoothstep(0.35, 1.15, abs(d)), lip = 1.0 - smoothstep(0.35, 1.15, abs(d + 1.3));',
  '      float ends = smoothstep(-0.03, 0.02, u) * smoothstep(1.03, 0.98, u);',
  '      c *= 1.0 - 0.45 * cut * ends * uLines;',
  '      c += (c * 0.9 + uAcc * 0.012) * lip * ends * uLines;',
  '    }',
  '  }',
  '  o = vec4(c, 1.0);',
  '}'
].join('\n');

// Dust in the lamp light: stateless points.
var VS_DUST = [
  '#version 300 es',
  GLSL_COMMON,
  'uniform vec3 uDust;',          // time, pixels per unit at distance 1, strength
  'out float vA; out vec3 vCol;',
  'float h1(float n){ return fract(sin(n * 12.9898) * 43758.5453); }',
  'void main(){',
  '  float i = float(gl_VertexID) + 1.0, a = h1(i), b = h1(i + 71.3), c = h1(i + 211.7), d = h1(i + 503.1), t = uDust.x;',
  '  vec3 p = vec3(a * 2.0 - 1.0, 0.0, 0.0) * 38.0;',
  '  p.x += sin(t * (0.05 + 0.07 * b) + i) * 2.5;',
  '  float life = fract(c + t * (0.008 + 0.014 * d));',
  '  p.y = life * uDim.x * 1.2 + 0.3; p.z = mix(-13.0, 9.0, d) + cos(t * 0.09 + i * 1.7) * 1.2;',
  '  float right = smoothstep(4.0, 26.0, p.x);',
  '  float tw = 0.5 + 0.5 * sin(t * (1.2 + 2.5 * b) + i * 3.1);',
  '  vA = uDust.z * smoothstep(0.0, 0.15, life) * smoothstep(1.0, 0.7, life) * (0.25 + 0.75 * tw) * (0.35 + right * uMus.y * 2.6);',
  '  vCol = mix(uKeyCol, vec3(dot(uKeyCol, vec3(0.333))), 0.35);',
  '  gl_Position = uVP * vec4(p, 1.0);',
  '  gl_PointSize = clamp((0.07 + 0.12 * b * b) * uDust.y / gl_Position.w, 1.5, 14.0);',
  '}'
].join('\n');
var FS_DUST = [
  '#version 300 es',
  'precision highp float;',
  'in float vA; in vec3 vCol; out vec4 o;',
  'void main(){ vec2 q = gl_PointCoord * 2.0 - 1.0; float r = dot(q, q); o = vec4(vCol * vA * exp(-r * 3.0) * smoothstep(1.0, 0.6, r), 1.0); }'
].join('\n');

// Tileable noise with mipmaps, so the stone never crawls. R fine, G cloudy.
function noiseTex() {
  var S = 256, b = new Uint8Array(S * S * 4), seed = 1234567, o, x, y;
  function rnd() { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; }
  function layer(cells) {
    var g = new Float32Array(cells * cells), out = new Float32Array(S * S), i;
    for (i = 0; i < g.length; i++) g[i] = rnd();
    for (y = 0; y < S; y++) for (x = 0; x < S; x++) {
      var u = x / S * cells, v = y / S * cells, iu = u | 0, iv = v | 0, fu = smooth01(u - iu), fv = smooth01(v - iv);
      var ju = (iu + 1) % cells, jv = (iv + 1) % cells;
      out[y * S + x] = lerp(lerp(g[iv * cells + iu], g[iv * cells + ju], fu), lerp(g[jv * cells + iu], g[jv * cells + ju], fu), fv);
    }
    return out;
  }
  var a = layer(256), c = layer(128), d = layer(48), e = layer(24), h = layer(10), k = layer(5);
  for (o = 0; o < S * S; o++) {
    b[o * 4] = clamp01(a[o] * 0.45 + c[o] * 0.35 + d[o] * 0.2) * 255;
    b[o * 4 + 1] = clamp01(d[o] * 0.15 + e[o] * 0.25 + h[o] * 0.3 + k[o] * 0.3) * 255;
    b[o * 4 + 3] = 255;
  }
  var t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, S, S, 0, gl.RGBA, gl.UNSIGNED_BYTE, b);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  return t;
}

// The scale let into the slab: a tick per octave step and the frequency. Bands
// are log-spaced from F_LO to F_HI, so a frequency has one exact place.
var F_LO = 30, F_HI = 16000;
var MARKS = [[50, '50'], [100, '100'], [200, '200'], [500, '500'], [1000, '1k'], [2000, '2k'], [5000, '5k'], [10000, '10k']];
function textTex() {
  if (typeof document === 'undefined' || !document.createElement) return null;
  var c = document.createElement('canvas'), W = 2048, H = 128, i, f, x;
  c.width = W; c.height = H;
  var g = c.getContext('2d');
  if (!g) return null;
  g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
  g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'alphabetic';
  g.font = '600 40px "Segoe UI", system-ui, sans-serif';
  function at(hz) { return Math.log(hz / F_LO) / Math.log(F_HI / F_LO) * W; }
  for (f = 30; f <= 16000; f += f < 100 ? 10 : f < 1000 ? 100 : 1000) {
    x = at(f); if (x < 3 || x > W - 3) continue;
    g.globalAlpha = 0.5; g.fillRect(x - 1.5, 6, 3, 18);
  }
  g.globalAlpha = 1;
  for (i = 0; i < MARKS.length; i++) {
    x = at(MARKS[i][0]);
    g.fillRect(x - 2, 6, 4, 34);
    g.fillText(MARKS[i][1], x, 108);
  }
  var t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, c);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  var ani = gl.getExtension('EXT_texture_filter_anisotropic');
  if (ani) gl.texParameterf(gl.TEXTURE_2D, ani.TEXTURE_MAX_ANISOTROPY_EXT, 4);
  return t;
}

var gov = govNew({ budgetMs: 8 });
var POST = { exposure: 1, bloom: 0.5, threshold: 0.95, knee: 0.5, radius: 1, vignette: 0.42, grain: 0.022, aberration: 0, saturation: 1.04, time: 0 };
var G = null, glFailed = false, builtGen = -1;
var Q_MSAA = [4, 4, 2, 0, 0], Q_DUST = [420, 300, 180, 90, 0];
var data = new Float32Array(N * 4);
var VP = m4(), view = m4(), proj = m4();
var eye = new Float32Array(3), key = new Float32Array(3);
var cKey = new Float32Array(3), cFill = new Float32Array(3), cAcc = new Float32Array(3), cAcc2 = new Float32Array(3);
var cStone = new Float32Array(3), cMetal = new Float32Array(3), kKey = new Float32Array(3), kFill = new Float32Array(3);
// Everything the frame's layout decides.
var L = { H: 1, D: 1, small: 0, x0: 0, x1: 0, y0: 0, y1: 0, front: 0, bot: 0 };

function buildGL() {
  postInit({ samples: 4, levels: 5 });
  var g = {
    bar: glProgram(VS_BAR, FS_BAR, 'pistons'), slab: glProgram(VS_SET, FS_SLAB, 'slab'),
    wall: glProgram(VS_SET, FS_WALL, 'wall'), dust: glProgram(VS_DUST, FS_DUST, 'dust'),
    mesh: glMesh(pistonMesh()), noise: noiseTex(), text: textTex(),
    tex: glDataTex(N, 1, gl.RGBA16F, gl.RGBA, gl.FLOAT, gl.LINEAR)
  };
  colT.k0 = '';                                          // force the colours to be derived again
  return g;
}

function deriveColours() {
  cAcc.set(colT.accent); cAcc2.set(colT.accent2);
  colSat(cAcc, cAcc, 1.22); colSat(cAcc2, cAcc2, 1.4);
  colLift(cAcc, 0.30); colLift(cAcc2, 0.26);
  cKey.set(cAcc); cFill.set(cAcc2);
  // Two lights of the same hue model nothing: borrow the palette's highlight.
  var d = Math.abs(cAcc[0] - cAcc2[0]) + Math.abs(cAcc[1] - cAcc2[1]) + Math.abs(cAcc[2] - cAcc2[2]);
  if (d < 0.25) colMix(cFill, cFill, colT.highlight, 0.6 * (1 - d / 0.25));
  // Lights keep the hue but share one brightness, so any album lights the room.
  colScale(cKey, cKey, 0.55 / Math.max(0.1, colLuma(cKey)));
  colScale(cFill, cFill, 0.42 / Math.max(0.1, colLuma(cFill)));
  colMix(cKey, cKey, colWhite, 0.2); colMix(cFill, cFill, colWhite, 0.12);
  cStone.set(colT.bg); colLift(cStone, 0.004); colScale(cStone, cStone, 0.05 / colLuma(cStone));
  colSat(cStone, cStone, 0.4);
  cMetal[0] = cMetal[1] = cMetal[2] = 0.62;
  colScale(kFill, colT.support, 0.6 / Math.max(0.05, colLuma(colT.support)));
  colMix(cMetal, cMetal, kFill, 0.16);
}

function layout() {
  var asp = glW / glH;
  var wide = clamp01((asp - 1.7) / 1.2);
  var topF = lerp(0.10, 0.09, wide), botF = lerp(0.25, 0.215, wide);
  if (asp < 1.3) { topF = lerp(0.17, 0.10, clamp01((asp - 0.5) / 0.8)); botF = lerp(0.30, 0.25, clamp01((asp - 0.5) / 0.8)); }
  var W = N / 0.925, winH = W / asp;
  L.H = winH * (1 - topF - botF);
  L.y0 = -botF * winH; L.y1 = L.y0 + winH;
  L.x0 = -W / 2; L.x1 = W / 2;
  L.D = Math.max(88, winH * 1.6);
  eye[1] = L.H * 1.3 + 12;
  L.small = clamp01((260 - glH) / 60);
  L.front = L.D * -L.y0 / (eye[1] - L.y0);               // slab depth in view, in front of the row
  L.bot = botF;
}

function camera() {
  // The window onto the front plane never moves; only the eye does. So the
  // bars stand still to the pixel while everything with depth slides behind.
  var amp = calm ? 0 : 1;
  eye[0] = Math.sin(T * Math.PI * 2 / 41) * 9 * amp;
  eye[2] = L.D;
  var near = L.D * 0.2, far = L.D + WALL + 40, k = near / L.D;
  var l = (L.x0 - eye[0]) * k, r = (L.x1 - eye[0]) * k, b = (L.y0 - eye[1]) * k, t = (L.y1 - eye[1]) * k;
  proj.fill(0);
  proj[0] = 2 * near / (r - l); proj[5] = 2 * near / (t - b);
  proj[8] = (r + l) / (r - l); proj[9] = (t + b) / (t - b);
  proj[10] = -(far + near) / (far - near); proj[11] = -1; proj[14] = -2 * far * near / (far - near);
  m4Translation(view, -eye[0], -eye[1], -eye[2]);
  m4Mul(VP, proj, view);
}

function common(p) {
  var u = p.u, bass = eBass.v;
  gl.useProgram(p.prog);
  gl.uniformMatrix4fv(u.uVP, false, VP);
  gl.uniform1i(u.uTex, 0); gl.uniform1i(u.uNoise, 1); gl.uniform1i(u.uText, 2);
  gl.uniform3fv(u.uEye, eye);
  gl.uniform4f(u.uDim, L.H, L.D, L.small, WALL);
  gl.uniform3fv(u.uKey, key);
  gl.uniform3fv(u.uKeyCol, kKey); gl.uniform3fv(u.uFillCol, kFill);
  gl.uniform3fv(u.uAcc, cAcc); gl.uniform3fv(u.uAcc2, cAcc2);
  gl.uniform3fv(u.uStone, cStone); gl.uniform3fv(u.uMetal, cMetal);
  gl.uniform4f(u.uMus, 0.85 + 0.6 * eMid.v, eTreb.v, kick.pulse, fillFlash);
  var run = calm ? 0.8 : 0.42, w = waveAt / run;
  gl.uniform4f(u.uWave, w * 74 - 4, waveAmp * clamp01(1.25 - w) * (calm ? 0.5 : 1), glintAt / 0.24, (calm ? 0.4 : 1) * hat.strength * clamp01(1.4 - glintAt / 0.24) * 1.6);
  gl.uniform4f(u.uIdle, idle.v, T * Math.PI * 2 * 0.1, eLevel.v, bass);
  return u;
}

function drawGL(f, dt) {
  var i, j, s, u;
  if (builtGen !== glGen) {
    try { G = buildGL(); builtGen = glGen; }
    catch (e) {
      if (gl.isContextLost()) return;                    // lost while building: try again once it is back
      glFailed = true; console.error('bars: ' + e.message); return;
    }
  }
  colTheme(f.theme);
  if (colT.changed) deriveColours();
  govBegin(gov);
  var scale = Math.min(1, 1440 / glH) * gov.scale;
  postSamples(Q_MSAA[gov.level]);
  postResize(Math.max(8, Math.round(glW * scale)), Math.max(8, Math.round(glH * scale)));
  layout(); camera();

  // The lamp. Its height is set so a full-scale bar's shadow just runs off the
  // slab; bass leans on it, silence lets it wander like a slow afternoon.
  var reach = L.front * lerp(1.55, 1.9, eBass.v), back = 52;
  key[0] = Math.sin(swayPh) * lerp(9, 24, idle.v) + (calm ? 0 : Math.sin(T * 0.9) * 7 * eBass.v);
  key[1] = L.H * (reach + back) / reach * (1 - 0.35 * idle.v * (0.5 + 0.5 * Math.sin(swayPh * 0.63)));
  key[2] = -back;
  colScale(kKey, cKey, 0.72 + 0.8 * eBass.v + 0.15 * idle.v + 0.35 * kick.pulse * (calm ? 0.3 : 1));
  colScale(kFill, cFill, 0.85 + 0.35 * eLevel.v + 0.3 * fillFlash);

  for (i = 0; i < N; i++) {
    s = 0; var ws = 0;
    for (j = -4; j <= 4; j++) { if (i + j < 0 || i + j >= N) continue; var g = 5 - Math.abs(j); s += vals[i + j] * g; ws += g; }
    data[i * 4] = vals[i]; data[i * 4 + 1] = peaks[i]; data[i * 4 + 2] = s / ws; data[i * 4 + 3] = heat[i];
  }
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, G.tex);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, N, 1, gl.RGBA, gl.FLOAT, data);

  postBegin();
  gl.disable(gl.BLEND); gl.depthMask(true);
  gl.clearColor(0, 0, 0, 1); gl.clearDepth(1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.disable(gl.CULL_FACE);
  glBindTex(0, G.tex); glBindTex(1, G.noise); glBindTex(2, G.text || G.noise);

  u = common(G.bar);
  gl.uniform1f(u.uShim, 0); glDraw(G.mesh, N);
  gl.uniform1f(u.uShim, 1); glDraw(G.mesh, N);

  gl.bindVertexArray(glEmptyVao());
  u = common(G.slab);
  gl.uniform1f(u.uWallOn, 0);
  gl.uniform3f(u.uTextAt, L.front * 0.90, L.front * 0.24, G.text && glH >= 300 && glW >= 560 ? 1 : 0);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  u = common(G.wall);
  gl.uniform1f(u.uWallOn, 1);
  gl.uniform1f(u.uLines, 1 - L.small);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

  var nd = glH < 240 ? 0 : Q_DUST[gov.level];
  if (nd > 0) {
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.depthMask(false);
    u = common(G.dust);
    gl.uniform3f(u.uDust, T * (calm ? 0.5 : 1), proj[5] * post.scene.h * 0.5, 0.5);
    gl.drawArrays(gl.POINTS, 0, nd);
    gl.depthMask(true); gl.disable(gl.BLEND);
  }
  POST.exposure = 0.92 + 0.2 * eLevel.v;
  POST.time = calm ? 0 : T;
  postEnd(POST);
  govEnd(gov, dt);
}

// ---------------------------------------------------------------------------
// Canvas 2D fallback: the same bars, layout and peak rule, flat but shaded,
// with a leaning shadow in front. Nothing here depends on the frame rate.
// ---------------------------------------------------------------------------
function draw2d(f) {
  var ctx = fallbackCtx(f);
  if (!ctx) return;
  var w = f.size.width, h = f.size.height;
  if (!(w > 0 && h > 0)) return;
  var th = f.theme || {}, accent = th.accent || '#7c8cdc', accent2 = th.accent2 || '#dc7c8c', dpr = f.dpr || 1;
  var top = h * 0.08, bot = h * 0.2, side = w * 0.04;
  var plotW = w - side * 2, plotH = h - top - bot, floorY = top + plotH;
  var pitch = plotW / N, bw = Math.max(0.5, pitch * 0.78), i, x, y, bh, g;
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#07080a';
  ctx.fillRect(0, 0, w, h);
  g = ctx.createLinearGradient(0, floorY, 0, h);
  g.addColorStop(0, accent); g.addColorStop(1, '#07080a');
  ctx.globalAlpha = 0.3; ctx.fillStyle = g;
  ctx.fillRect(0, floorY, w, bot);
  g = ctx.createLinearGradient(0, top, 0, floorY);
  g.addColorStop(0, '#07080a'); g.addColorStop(1, accent2);
  ctx.globalAlpha = 0.16; ctx.fillStyle = g;
  ctx.fillRect(0, top, w, plotH);
  // Shadows fan out from a lamp behind the middle of the row.
  ctx.fillStyle = '#000'; ctx.globalAlpha = 0.55;
  for (i = 0; i < N; i++) {
    x = side + i * pitch; bh = vals[i] * bot * 0.95;
    var lean = (x - w / 2) / w * bh * 0.9;
    ctx.beginPath();
    ctx.moveTo(x, floorY); ctx.lineTo(x + bw, floorY);
    ctx.lineTo(x + bw + lean, floorY + bh); ctx.lineTo(x + lean, floorY + bh);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  var body = ctx.createLinearGradient(0, top, 0, floorY);
  body.addColorStop(0, '#5b6068'); body.addColorStop(1, '#1b1d22');
  var line = ctx.createLinearGradient(0, top, 0, floorY);
  line.addColorStop(0, accent); line.addColorStop(1, accent2);
  for (i = 0; i < N; i++) {
    x = side + i * pitch; bh = vals[i] * plotH; y = floorY - bh;
    ctx.fillStyle = body;
    ctx.fillRect(x, y, bw, bh);
    ctx.fillStyle = line;
    ctx.globalAlpha = 0.28; ctx.fillRect(x, y, bw, bh);
    ctx.globalAlpha = 1;
    ctx.shadowColor = accent; ctx.shadowBlur = 6 * dpr;
    ctx.fillRect(x + bw * 0.36, y, bw * 0.28, bh);
    ctx.fillStyle = accent;
    ctx.fillRect(x, floorY - peaks[i] * plotH - 1, bw, 2);
    ctx.shadowBlur = 0;
  }
}

viz.on('frame', function (f) {
  if (!f || !f.size) return;
  var dt = f.dt;
  if (!(dt > 0)) dt = 0.016; else if (dt > 0.25) dt = 0.25;
  stepAudio(f, dt);
  if (gl && !glFailed) {
    if (glFrame()) drawGL(f, dt);
    if (!glFailed) return;
  }
  draw2d(f);
});
