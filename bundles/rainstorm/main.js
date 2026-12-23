// Rainstorm - standing low on a flooded plain under a storm. Real 3D in WebGL2:
// volumetric clouds lit from inside by lightning, a water plane that mirrors
// the sky, a line of power poles, a bare tree and a farmhouse with a light on,
// and three depths of rain. Every near drop lands exactly where its ring opens.
//
//   level   how hard it rains            treble  fine far drizzle and the mist
//   mids    the wind: slant and scud     bass    sheet lightning deep in the cloud
//   kick    a flash in the cloud, and on hard ones a forked bolt with thunder glow
//   snare   a gust front sweeping across hat     splashes and glints
//
// The marked KIT blocks come from docs/viz-kit/kit.js.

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

// ── State shared by both renderers ──────────────────────────────────────────
var envLevel = envNew(0.25, 1.2), envBass = envNew(0.18, 0.7), envMid = envNew(0.5, 1.4), envTreble = envNew(0.12, 0.6);
var kick = beatNew(0.28), snare = beatNew(0.28), hat = beatNew(0.12), idle = idleNew();
var gov = govNew({ budgetMs: 9 });
var POST = { exposure: 1, bloom: 0.6, threshold: 1.1, knee: 0.7, radius: 1.1, vignette: 0.42, grain: 0.028, aberration: 0, saturation: 1, time: 0 };
var HARD_KICK = 0.75;                    // onset.kick must pass this for a bolt to reach the ground
// Clocks that feed the shaders wrap, to stay precise for hours. Each wrap is a
// whole number of periods of everything that reads it, so none of them can be
// seen: RAIN_WRAP is whole falls of every drop (dropAt) and whole sways, and
// SCUD_WRAP turns times any one-decimal rate is whole repeats of the noise.
var RAIN_WRAP = 1800, SCUD_WRAP = 10;
function swayRate(cycles) { return (Math.PI * 2 * cycles / RAIN_WRAP).toFixed(9); }
var S = {
  time: 0, rain: 0, density: 0.14, wind: 0.16, drizzle: 0.1, reduced: false,
  scud: 0, deck: 0, morph: 0,            // cloud drift, in noise-texture turns (wrapped)
  // The current strike. x is 0..1 across the tile.
  boltT: 99, boltAmp: 0, boltX: 0.5, boltCount: 0, boltI: 0, glow: 0, sinceBolt: 99,
  gustT: 9, gust: 0, gustX: -2, nextIdle: 9, splash: 0, pend: 0, wasHard: false
};
// Three pockets of cloud that light up without a bolt: x -1..1, distance, peak, value.
var cells = [{ x: -0.5, z: 5, i: 0, t: 0 }, { x: 0.45, z: 6.5, i: 0, t: 0 }, { x: 0.0, z: 4, i: 0, t: 0 }], cellNext = 0;

function lightCell(strength, decay) {
  var c = cells[cellNext]; cellNext = (cellNext + 1) % cells.length;
  c.x = Math.random() * 1.7 - 0.85; c.z = 2.6 + Math.random() * 4.5;
  c.t = strength; c.d = decay;
}

function stepAudio(f, dt) {
  var b = f.bands || {}, o = f.onset || {};
  S.reduced = !!f.reducedMotion;
  S.time += dt;
  envStep(envLevel, f.level || 0, dt);
  envStep(envBass, b.bass || 0, dt);
  envStep(envMid, b.mid || 0, dt);
  envStep(envTreble, b.treble || 0, dt);
  beatStep(kick, o.kick || 0, dt, 0.28);
  beatStep(snare, o.snare || 0, dt, 0.3);
  beatStep(hat, o.hat || 0, dt, 0.16);
  idleStep(idle, f.level || 0, dt);

  S.density = 0.11 + 0.89 * (1 - Math.pow(1 - clamp01(envLevel.v * 1.25), 2));
  S.drizzle = 0.12 + 0.88 * smooth01(envTreble.v * 1.7);
  S.splash = 0.35 + envLevel.v * 0.5 + hat.pulse * 1.6;
  S.rain = (S.rain + dt) % RAIN_WRAP;
  S.wind += (0.10 + envMid.v * 0.62 - S.wind) * expK(dt, 0.6);
  S.deck = (S.deck + dt * 0.0016) % 1;
  S.scud = (S.scud + dt * (0.006 + envMid.v * 0.022)) % SCUD_WRAP;
  S.morph = (S.morph + dt * 0.0045) % 1;

  // Snare: a gust front crosses the whole tile in 0.9 s, once it has cleared.
  S.gustT += dt;
  if (snare.hit && S.gustT > 0.85 && !S.reduced) { S.gustT = 0; S.gust = 0.5 + snare.strength * 0.7; }
  S.gustX = -1.5 + S.gustT / 0.9 * 3;

  // Kick: always a pulse of light inside the clouds and on the water. Only a hard
  // one brings the bolt down, and never two bolts within 0.7 s.
  S.boltT += dt; S.sinceBolt += dt;
  if (kick.hit) lightCell(0.3 + kick.strength * 0.8, 0.3);
  // Rising through the threshold arms the bolt; it may wait up to 60 ms for the
  // spacing to run out, so a hard kick a hair early is not lost.
  var hard = (o.kick || 0) > HARD_KICK;
  if (hard && !S.wasHard) S.pend = 0.06;
  S.wasHard = hard;
  if (S.pend > 0) {
    S.pend -= dt;
    var ks = o.kick || 0, gap = S.reduced ? 2.6 : 0.7;
    if (ks > HARD_KICK && S.sinceBolt >= gap) {
      S.pend = 0; S.sinceBolt = 0; S.boltT = 0; S.boltAmp = 0.55 + Math.min(1, ks) * 0.5; S.boltCount++;
      // Walk around the tile instead of repeating a side.
      var side = S.boltCount % 3;
      S.boltX = side === 0 ? 0.40 + Math.random() * 0.16 : side === 1 ? 0.60 + Math.random() * 0.17 : 0.24 + Math.random() * 0.14;
    }
  }
  S.nextIdle -= dt;
  if (S.nextIdle <= 0) { S.nextIdle = 14 + Math.random() * 10; if (idle.v > 0.3) lightCell(0.5, 0.7); }

  // Intensity of the channel (fast, re-strikes twice) and of the cloud (slow).
  var t = S.boltT, a = S.boltAmp;
  if (S.reduced) {
    S.boltI = a * 0.8 * smooth01(t / 0.12) * Math.exp(-t / 0.4);
    S.glow = a * 0.7 * smooth01(t / 0.18) * Math.exp(-t / 0.9);
  } else {
    S.boltI = a * (Math.exp(-t / 0.075) + (t > 0.10 ? 0.55 * Math.exp(-(t - 0.10) / 0.05) : 0) + (t > 0.2 ? 0.7 * Math.exp(-(t - 0.2) / 0.09) : 0));
    S.glow = a * (0.45 * Math.exp(-t / 0.12) + 0.62 * Math.exp(-t / 0.5) * (1 + 0.18 * Math.sin(t * 17) * Math.exp(-t * 2)));
  }
  if (S.boltI < 0.004) S.boltI = 0;
  for (var i = 0; i < cells.length; i++) {
    var c = cells[i];
    c.t *= Math.exp(-dt / (c.d || 0.3));
    c.i += (c.t * 1.5 - c.i) * expK(dt, c.i < c.t * 1.5 ? (S.reduced ? 0.2 : 0.03) : 0.12);
  }
}

// ── The bolt: midpoint displacement with forks, rebuilt once per strike ─────
// Works in a unit box: x across (0 = the channel), y 1 at the cloud, 0 at the
// ground. Eight floats per segment: x0 y0 x1 y1 width brightness order spare.
var SEG_MAX = 420, seg = new Float32Array(SEG_MAX * 8), segN = 0;
var bpx = new Float32Array(65), bpy = new Float32Array(65);
function boltPath(x0, y0, x1, y1, rough, levels, wide, bright, order) {
  var n = 1 << levels, step = n, i;
  bpx[0] = x0; bpy[0] = y0; bpx[n] = x1; bpy[n] = y1;
  while (step > 1) {
    var half = step >> 1;
    for (i = 0; i < n; i += step) {
      bpx[i + half] = (bpx[i] + bpx[i + step]) / 2 + (Math.random() - 0.5) * rough;
      bpy[i + half] = (bpy[i] + bpy[i + step]) / 2 + (Math.random() - 0.5) * rough * 0.45;
    }
    rough *= 0.56; step = half;
  }
  for (i = 0; i < n && segN < SEG_MAX; i++) {
    var o = segN++ * 8, k = i / n;
    seg[o] = bpx[i]; seg[o + 1] = bpy[i]; seg[o + 2] = bpx[i + 1]; seg[o + 3] = bpy[i + 1];
    seg[o + 4] = order ? wide * (1 - k * 0.7) : wide;
    seg[o + 5] = order ? bright * (1 - k * 0.75) : bright;
    seg[o + 6] = order; seg[o + 7] = Math.random();
  }
  return n;
}
var forkX = new Float32Array(12), forkY = new Float32Array(12);
function boltBuild() {
  segN = 0;
  var i, lean = (Math.random() - 0.5) * 0.30, dir = Math.random() < 0.5 ? -1 : 1;
  var n = boltPath(0, 1.22, lean, 0, 0.36, 6, 1, 1, 0), forks = 6 + (Math.random() * 3 | 0);
  for (i = 0; i < forks; i++) {
    var at = Math.min(n - 6, 3 + ((i + Math.random() * 0.8) / forks * n * 0.8) | 0);
    forkX[i] = bpx[at]; forkY[i] = bpy[at];
  }
  for (i = 0; i < forks; i++) {
    var x = forkX[i], y = forkY[i], len = (0.22 + Math.random() * 0.42) * (0.4 + y * 0.7);
    dir = -dir;
    var ex = x + dir * len * (0.6 + Math.random() * 0.6), ey = Math.max(0.05, y - len * (0.5 + Math.random() * 0.6));
    boltPath(x, y, ex, ey, len * 0.36, 4, 0.5, 0.5, 1);
    if (len > 0.22) {
      var mx = bpx[7], my = bpy[7];
      boltPath(mx, my, mx + dir * len * 0.25 * (Math.random() * 2 - 0.4), Math.max(0.05, my - len * 0.6), len * 0.2, 3, 0.32, 0.26, 2);
    }
  }
  // Crawlers: forks that run sideways along the cloud base.
  for (i = 0; i < 2; i++) {
    var s = i ? -1 : 1, l = 0.35 + Math.random() * 0.6;
    boltPath(0, 1.10, s * l, 0.84 + Math.random() * 0.34, 0.25, 5, 0.4, 0.34, 1);
  }
}

// ── Models: one static mesh of poles, wires-to-be, tree, house ──────────────
// Vertex: position 3, normal 3, material (0 wood, 1 insulator, 2 wall, 3 lit
// window, 4 roof), sway (0 rigid .. 1 twig tip).
var MB = { p: [], w: [] };
function mbTri(a, b, c, na, nb, nc, mat, sa, sb, sc) {
  MB.p.push(a[0], a[1], a[2], na[0], na[1], na[2], mat, sa, b[0], b[1], b[2], nb[0], nb[1], nb[2], mat, sb, c[0], c[1], c[2], nc[0], nc[1], nc[2], mat, sc);
}
function mbTube(a, b, ra, rb, sides, mat, sa, sb) {
  var d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], u = [0, 0, 0], v = [0, 0, 0], i;
  v3Normalize(d, d);
  v3Cross(u, d, Math.abs(d[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0]); v3Normalize(u, u); v3Cross(v, d, u);
  function rim(o, r, k) {
    var t = k / sides * Math.PI * 2, c = Math.cos(t), s = Math.sin(t), n = [u[0] * c + v[0] * s, u[1] * c + v[1] * s, u[2] * c + v[2] * s];
    return [[o[0] + n[0] * r, o[1] + n[1] * r, o[2] + n[2] * r], n];
  }
  for (i = 0; i < sides; i++) {
    var p = rim(a, ra, i), q = rim(a, ra, i + 1), r = rim(b, rb, i), t = rim(b, rb, i + 1);
    mbTri(p[0], q[0], t[0], p[1], q[1], t[1], mat, sa, sa, sb);
    mbTri(p[0], t[0], r[0], p[1], t[1], r[1], mat, sa, sb, sb);
  }
}
function mbQuad(a, b, c, d, mat) {
  var e = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], g = [d[0] - a[0], d[1] - a[1], d[2] - a[2]], n = [0, 0, 0];
  v3Cross(n, e, g); v3Normalize(n, n);
  mbTri(a, b, c, n, n, n, mat, 0, 0, 0); mbTri(a, c, d, n, n, n, mat, 0, 0, 0);
}
function mbBox(x0, y0, z0, x1, y1, z1, mat) {
  mbQuad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], mat);
  mbQuad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], mat);
  mbQuad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], mat);
  mbQuad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], mat);
  mbQuad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], mat);
}
function seeded(seed) { return function () { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 4294967296; }; }

// hw = half the view's width at distance 1: the layout spreads to the tile.
function buildModels(hw) {
  MB.p.length = 0; MB.w.length = 0;
  var i, j, k, rnd = seeded(0x51f15e);
  // Power poles marching from the right foreground to the far left.
  var z0 = 21, x0 = 0.74 * hw * z0, z1 = 210, x1 = -0.05 * z1, n = 14, prev = null;
  for (i = 0; i < n; i++) {
    var t = i / (n - 1), z = -(z0 + (z1 - z0) * t), x = x0 + (x1 - x0) * t, tilt = (rnd() - 0.5) * 0.5, hgt = 8.2 + rnd() * 0.5;
    // The arms stand square to the run of the line.
    var ax = z1 - z0, az = x1 - x0, al = Math.hypot(ax, az); ax /= al; az /= al;
    var top = [x + tilt, hgt, z], near = i < 5, sides = near ? 9 : 5;
    mbTube([x, -0.3, z], top, 0.17, 0.11, sides, 0, 0, 0);
    var tips = [];
    for (j = 0; j < 2; j++) {
      var y = hgt - 0.45 - j * 0.95, half = j ? 0.95 : 1.35, cx = x + tilt * y / hgt;
      mbTube([cx - ax * half, y, z - az * half], [cx + ax * half, y, z + az * half], 0.065, 0.065, near ? 6 : 4, 0, 0, 0);
      if (near) {
        mbTube([cx - ax * half * 0.6, y, z - az * half * 0.6], [cx, y - 0.55, z], 0.028, 0.028, 4, 0, 0, 0);
        mbTube([cx + ax * half * 0.6, y, z + az * half * 0.6], [cx, y - 0.55, z], 0.028, 0.028, 4, 0, 0, 0);
      }
      for (k = -1; k <= 1; k += 2) {
        var q = 0.92 * k * half, ix = cx + ax * q, iz = z + az * q;
        mbTube([ix, y, iz], [ix, y + 0.16, iz], 0.035, 0.035, 5, 0, 0, 0);
        mbTube([ix, y + 0.13, iz], [ix, y + 0.30, iz], 0.075, 0.04, 6, 1, 0, 0);
        tips.push([ix, y + 0.30, iz]);
      }
    }
    if (i === 1) mbTube([x + tilt * 0.7 + 0.32, 5.6, z], [x + tilt * 0.7 + 0.32, 6.7, z], 0.26, 0.26, 10, 0, 0, 0);   // transformer
    // Wires leave the frame at the near end.
    if (!prev) { prev = []; for (k = 0; k < 4; k++) prev.push([tips[k][0] + (x0 - x1) / (n - 1), tips[k][1], tips[k][2] + (z1 - z0) / (n - 1)]); }
    for (k = 0; k < 4; k++) MB.w.push([prev[k], tips[k]]);
    prev = tips;
  }
  // A bare tree, left of centre, grown by recursion.
  function limb(a, d, len, r, depth, s) {
    var b = [a[0] + d[0] * len, a[1] + d[1] * len, a[2] + d[2] * len], s1 = s + 0.12 * (7 - depth) * 0.3;
    mbTube(a, b, r, r * 0.68, depth > 4 ? 8 : depth > 2 ? 5 : 3, 0, s, s1);
    if (depth <= 0) return;
    var kids = depth > 5 ? 3 : depth > 1 ? 2 + (rnd() < 0.45 ? 1 : 0) : 2;
    for (var c = 0; c < kids; c++) {
      var sp = 0.42 + rnd() * 0.45, an = (c + rnd() * 0.7) / kids * 6.283 + depth * 1.9, e = [d[0] + Math.cos(an) * sp + 0.07, d[1] + rnd() * 0.28 - 0.02, d[2] + Math.sin(an) * sp * 0.7];
      v3Normalize(e, e);
      limb(b, e, len * (depth === 7 ? 1.75 : 0.68 + rnd() * 0.22), r * 0.66, depth - 1, s1);
    }
  }
  var tz = 17.5, tx = -0.66 * hw * tz;
  mbTube([tx - 0.16, -0.3, -tz], [tx, 0.75, -tz], 0.30, 0.21, 9, 0, 0, 0);
  mbTube([tx, 0.75, -tz], [tx + 0.03, 1.5, -tz], 0.21, 0.185, 9, 0, 0, 0);
  limb([tx + 0.03, 1.5, -tz], [0.12, 1, 0.05], 0.75, 0.185, 7, 0);
  // A fence walking out of the water toward the tree.
  for (i = 0; i < 9; i++) {
    var fx = -hw * 7.6 + i * 1.75 * hw * 0.8, fz = -9.5 - i * 1.5, fh = 0.62 + rnd() * 0.2, fl = (rnd() - 0.5) * 0.22;
    if (i !== 5) mbTube([fx, -0.1, fz], [fx + fl, fh, fz], 0.05, 0.042, 6, 0, 0, 0);
    if (i) MB.w.push([MB.f, [fx + fl, fh - 0.08, fz]]);
    MB.f = [fx + fl, fh - 0.08, fz];
  }
  // The farmhouse: gabled, chimney, porch light side, and a barn behind it.
  var hz = -58, hx = -0.22 * hw * 58, W = 4.6, D = 3, H = 3.3, P = 5.6;
  function gable(cx, cz, w, d, h, p) {
    mbBox(cx - w, 0, cz - d, cx + w, h, cz + d, 2);
    mbQuad([cx - w - 0.3, h - 0.15, cz + d + 0.35], [cx + w + 0.3, h - 0.15, cz + d + 0.35], [cx + w + 0.3, p, cz], [cx - w - 0.3, p, cz], 4);
    mbQuad([cx + w + 0.3, h - 0.15, cz - d - 0.35], [cx - w - 0.3, h - 0.15, cz - d - 0.35], [cx - w - 0.3, p, cz], [cx + w + 0.3, p, cz], 4);
    mbTri([cx - w, h, cz - d], [cx - w, h, cz + d], [cx - w, p - 0.1, cz], [-1, 0, 0], [-1, 0, 0], [-1, 0, 0], 2, 0, 0, 0);
    mbTri([cx + w, h, cz + d], [cx + w, h, cz - d], [cx + w, p - 0.1, cz], [1, 0, 0], [1, 0, 0], [1, 0, 0], 2, 0, 0, 0);
  }
  gable(hx, hz, W, D, H, P);
  // The barn stands behind, gable toward us, with a hay door.
  var bx = hx + 13.5, bz = hz - 14, bw = 4.8, bd = 7, bh = 4.2, bp = 8.6;
  mbBox(bx - bw, 0, bz - bd, bx + bw, bh, bz + bd, 2);
  mbTri([bx - bw, bh, bz + bd], [bx + bw, bh, bz + bd], [bx, bp, bz + bd], [0, 0, 1], [0, 0, 1], [0, 0, 1], 2, 0, 0, 0);
  mbQuad([bx - bw - 0.5, bh - 0.4, bz + bd + 0.5], [bx, bp + 0.1, bz + bd + 0.5], [bx, bp + 0.1, bz - bd], [bx - bw - 0.5, bh - 0.4, bz - bd], 4);
  mbQuad([bx, bp + 0.1, bz + bd + 0.5], [bx + bw + 0.5, bh - 0.4, bz + bd + 0.5], [bx + bw + 0.5, bh - 0.4, bz - bd], [bx, bp + 0.1, bz - bd], 4);
  mbTube([bx - bw - 0.5, bh - 0.4, bz + bd + 0.5], [bx, bp + 0.1, bz + bd + 0.5], 0.14, 0.14, 4, 0, 0, 0);
  mbTube([bx + bw + 0.5, bh - 0.4, bz + bd + 0.5], [bx, bp + 0.1, bz + bd + 0.5], 0.14, 0.14, 4, 0, 0, 0);
  mbBox(bx - 1.6, 0, bz + bd, bx + 1.6, 3.2, bz + bd + 0.08, 4);
  mbBox(bx - 0.6, 4.6, bz + bd, bx + 0.6, 5.9, bz + bd + 0.08, 4);
  mbBox(hx + 2.2, 4, hz - 0.4, hx + 2.9, 6.6, hz + 0.4, 2);
  mbBox(hx - 3.2, 1.2, hz + D, hx - 2.0, 2.5, hz + D + 0.05, 3);
  mbBox(hx - 0.9, 1.2, hz + D, hx + 0.3, 2.5, hz + D + 0.05, 3);
  return new Float32Array(MB.p);
}
// Wires as camera-facing ribbons: position, neighbour, side.
function buildWires() {
  var out = [], N = 14;
  for (var i = 0; i < MB.w.length; i++) {
    var a = MB.w[i][0], b = MB.w[i][1], sag = Math.hypot(b[0] - a[0], b[2] - a[2]) * 0.045, last = null;
    for (var k = 0; k <= N; k++) {
      var t = k / N, p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t - sag * 4 * t * (1 - t), a[2] + (b[2] - a[2]) * t];
      if (p[2] > -0.6) { last = null; continue; }
      if (last) {
        var q = last;
        out.push(q[0], q[1], q[2], p[0], p[1], p[2], -1, q[0], q[1], q[2], p[0], p[1], p[2], 1, p[0], p[1], p[2], q[0], q[1], q[2], -1);
        out.push(p[0], p[1], p[2], q[0], q[1], q[2], -1, p[0], p[1], p[2], q[0], q[1], q[2], 1, q[0], q[1], q[2], p[0], p[1], p[2], -1);
      }
      last = p;
    }
  }
  return new Float32Array(out);
}

// ── Shaders ─────────────────────────────────────────────────────────────────
// View space is "slope" space: a pixel is the direction (sx, sy, -1), with
// sy = 0 on the horizon. The camera is always level, so verticals stay upright
// and a lens shift puts the horizon where the composition wants it.
var GL_HEAD = '#version 300 es\nprecision highp float;\nprecision highp int;\nprecision highp sampler3D;';

// A 64^3 tiling noise volume, rendered slice by slice once at start:
// r = billowy cloud shape, g = finer billows, b/a = smooth fields for the water.
var FS_NOISE = [GL_HEAD,
  'uniform float uZ; in vec2 vUv; out vec4 o;',
  'uint pcg(uint v){ uint s = v * 747796405u + 2891336453u; uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u; return (w >> 22u) ^ w; }',
  'vec3 h3(vec3 c, float per, float sd){ c = mod(c, per); uint h = pcg(uint(c.x) + pcg(uint(c.y) + pcg(uint(c.z) + uint(sd)))); uint k = pcg(h); return vec3(h & 65535u, h >> 16u, k & 65535u) / 65535.0; }',
  'float vn(vec3 p, float per, float sd){ p *= per; vec3 i = floor(p), f = fract(p); f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);',
  '  float a = mix(mix(mix(h3(i, per, sd).x, h3(i + vec3(1,0,0), per, sd).x, f.x), mix(h3(i + vec3(0,1,0), per, sd).x, h3(i + vec3(1,1,0), per, sd).x, f.x), f.y),',
  '    mix(mix(h3(i + vec3(0,0,1), per, sd).x, h3(i + vec3(1,0,1), per, sd).x, f.x), mix(h3(i + vec3(0,1,1), per, sd).x, h3(i + vec3(1,1,1), per, sd).x, f.x), f.y), f.z); return a; }',
  'float wo(vec3 p, float per, float sd){ p *= per; vec3 i = floor(p), f = fract(p); float d = 1.0;',
  '  for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) for (int z = -1; z <= 1; z++){ vec3 c = vec3(x, y, z); vec3 q = c + h3(i + c, per, sd) - f; d = min(d, dot(q, q)); }',
  '  return 1.0 - sqrt(d); }',
  'void main(){ vec3 p = vec3(vUv, uZ);',
  '  float v = vn(p, 4.0, 1.0) * 0.55 + vn(p, 8.0, 2.0) * 0.28 + vn(p, 16.0, 3.0) * 0.17;',
  '  float w = wo(p, 4.0, 4.0) * 0.6 + wo(p, 8.0, 5.0) * 0.28 + wo(p, 16.0, 6.0) * 0.12;',
  '  float r = clamp((v * 0.5 + w * 0.5 - 0.28) * 2.1, 0.0, 1.0);',
  '  float g = wo(p, 8.0, 7.0) * 0.5 + wo(p, 16.0, 8.0) * 0.32 + vn(p, 32.0, 9.0) * 0.18;',
  '  o = vec4(r, g, vn(p, 8.0, 10.0) * 0.6 + vn(p, 16.0, 11.0) * 0.4, vn(p, 8.0, 12.0) * 0.6 + vn(p, 16.0, 13.0) * 0.4); }'
].join('\n');

// The sky, at reduced resolution. vUv.y runs from the horizon up.
var FS_SKY = [GL_HEAD,
  'uniform sampler3D uN; in vec2 vUv; out vec4 o;',
  'uniform vec4 uView;',        // half width in slope, top slope, camera x, steps
  'uniform vec4 uDrift;',       // deck, scud, morph (in turns of the noise volume), rain density
  'uniform vec4 uL[4];',        // lights: position in cloud space, intensity
  'uniform vec3 uBody; uniform vec3 uHorizon; uniform vec3 uFlashCol; uniform vec3 uSheetCol;',
  'uniform vec4 uGap;',         // brightest azimuth, width, brightness, wind slant
  'float fieldAt(vec3 p, float lod){',
  '  vec3 q = vec3(p.x + uDrift.x * 11.0, p.y * 1.15, p.z - uDrift.x * 0.0) * (1.0 / 11.0);',
  '  float a = textureLod(uN, q + vec3(0.0, uDrift.z, 0.37), lod).r;',
  '  float b = textureLod(uN, vec3(q.x * 3.0 + uDrift.y, q.y * 3.0 - uDrift.z, q.z * 3.0), lod + 0.6).r;',
  '  float c = textureLod(uN, vec3(q.x * 7.0 + uDrift.y * 2.0, q.y * 7.0 - uDrift.z * 2.0, q.z * 7.0 + 0.2), lod + 1.2).g;',
  '  return a * 0.52 + b * 0.32 + (c - 0.5) * 0.34 + 0.08; }',
  // The deck sags toward the horizon into a shelf: the storm front.
  'float baseAt(vec3 p){ float r = length(vec2(p.x * 0.55, p.z)); float s = (r - 6.2) * 0.42; return 0.98 - 0.36 * exp(-s * s); }',
  'void main(){',
  '  vec3 d = vec3((vUv.x * 2.0 - 1.0) * uView.x, vUv.y * uView.y, -1.0);',
  '  float az = (d.x - uGap.x) / uGap.y;',
  '  float gap = exp(-az * az);',
  // Clear air under the deck: brightest at the horizon, in one direction.
  '  vec3 hz = uHorizon * (0.25 + gap * uGap.z);',
  '  vec3 sky = hz * (exp(-d.y * 7.0) * 0.85 + 0.12);',
  // Rain curtains hanging from the far cloud, slanting with the wind.
  '  float cx = d.x * 1.5 + d.y * uGap.w * 1.3;',
  '  float cur = texture(uN, vec3(cx * 0.55 - uDrift.y * 0.7, 0.21, uDrift.z)).b * 0.65 + texture(uN, vec3(cx * 2.7 - uDrift.y * 2.0, 0.63, d.y * 0.15)).a * 0.35;',
  '  cur = smoothstep(0.42, 0.72, cur) * smoothstep(0.0, 0.10, d.y + 0.035);',
  '  sky = mix(sky, uBody * 0.9 + hz * 0.16, cur * (0.45 + uDrift.w * 0.35));',
  '  vec3 col = vec3(0.0); float T = 1.0;',
  '  if (d.y > 0.035) {',
  '    float y0 = max(0.40, baseAt(d * (0.9 / d.y)) - 0.42), y1 = y0 + 0.98;',
  '    int n = int(uView.w);',
  '    float ds = (y1 - y0) / uView.w;',
  '    float jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));',
  '    float y = y0 + ds * jit;',
  '    float stepLen = ds * sqrt(1.0 + dot(d.xz, d.xz) / (d.y * d.y));',
  '    float ext = 1.0 - exp(-min(stepLen, 0.6) * 16.0);',
  '    float lod = clamp(log2(0.05 / d.y), 0.0, 2.0);',
  '    vec3 toGap = normalize(vec3(uGap.x * 0.8, -0.75, -0.75));',
  '    for (int i = 0; i < n; i++) {',
  '      float t = y / d.y; vec3 p = d * t; p.x += uView.z;',
  '      if (t > 26.0) { y += ds; continue; }',
  '      float f = fieldAt(p, lod);',
  '      float dn = clamp((y - baseAt(p)) * 3.6 + (f - 0.50) * 7.0, 0.0, 1.0);',
  '      if (dn > 0.01) {',
  '        float g = fieldAt(p + toGap * 0.20, lod);',
  '        float relief = clamp(0.40 + (f - g) * 3.2, 0.0, 1.5);',
  '        float low = clamp(1.25 - (y - 0.55) * 1.0, 0.12, 1.0);',
  '        vec3 c = uBody * (0.16 + relief * 1.25) * (0.55 + 0.45 * low);',
  '        c += hz * relief * relief * low * (0.20 + 0.55 * smoothstep(1.5, 7.0, t));',
  '        vec3 L0 = uL[0].xyz - p; float d0 = dot(L0, L0);',
  '        if (uL[0].w > 0.002) {',
  '          float s0 = fieldAt(p + L0 * (0.38 / sqrt(d0 + 0.02)), lod);',
  '          float lit = clamp(0.30 + (f - s0) * 4.6, 0.02, 1.7) * (0.45 + 1.1 * smoothstep(0.38, 0.72, f)) * (0.22 + relief * relief * 1.25);',
  '          c += uFlashCol * uL[0].w * lit * (1.0 / (0.22 + d0 * 1.5 + d0 * d0 * 0.55)) * (1.15 - dn * 0.6);',
  '        }',
  '        for (int k = 1; k < 4; k++) { vec3 q = uL[k].xyz - p; c += uSheetCol * uL[k].w * (0.05 + relief * relief * 1.9) * (1.2 - dn * 0.6) / (0.30 + dot(q, q) * 1.5); }',
  '        c = mix(c, hz * 0.55 + uBody * 0.4, 1.0 - exp(-t * 0.055));',
  '        float a = ext * dn;',
  '        col += T * a * c; T *= 1.0 - a;',
  '        if (T < 0.02) break;',
  '      }',
  '      y += ds;',
  '    }',
  '    T = T < 0.02 ? 0.0 : T;',
  '    float fade = smoothstep(0.035, 0.085, d.y);',   // the deck dissolves into haze at the horizon
  '    col *= fade; T = mix(1.0, T, fade);',
  '    sky = mix(sky, uBody * 0.55, smoothstep(0.15, 0.6, d.y));',
  '  }',
  '  col += sky * T;',
  // The air under the cloud glows around the channel.
  '  vec2 b = d.xy - uL[0].xy / max(-uL[0].z, 0.1) * vec2(1.0, 0.6);',
  '  col += uFlashCol * uL[0].w * 0.055 / (1.0 + dot(b, b) * 16.0);',
  '  o = vec4(max(col, 0.0), 1.0);',
  '}'
].join('\n');

// A far treeline, a silhouette function shared by the picture and its mirror.
var GLSL_TREES = [
  'float treeTop(float x){ x += 4.0; float a = textureLod(uN, vec3(x * 0.31, 0.5, 0.1), 0.0).b, b = textureLod(uN, vec3(x * 1.7, 0.2, 0.7), 0.0).a, c = textureLod(uN, vec3(x * 6.1, 0.9, 0.3), 0.0).b;',
  '  return 0.004 + max(0.0, a - 0.36) * 0.045 + b * 0.008 + c * 0.006; }'
].join('\n');

// The mirror image: sky + treeline (poles, tree and bolt are drawn on top).
var FS_MIRROR = [GL_HEAD,
  'uniform sampler2D uSky; uniform sampler3D uN; uniform vec4 uView; uniform vec3 uLand; in vec2 vUv; out vec4 o;', GLSL_TREES,
  'void main(){ float sx = (vUv.x * 2.0 - 1.0) * uView.x, sy = vUv.y * uView.y;',
  '  vec3 c = texture(uSky, vUv).rgb; float h = treeTop(sx); float e = uView.y / 200.0;',
  '  o = vec4(mix(uLand, c, smoothstep(h - e, h + e, sy)), 1.0); }'
].join('\n');

// The full-resolution backdrop: sky above the horizon, water below it.
var FS_WORLD = [GL_HEAD,
  'uniform sampler2D uSky; uniform sampler2D uMir; uniform sampler2D uRip; uniform sampler3D uN;',
  'uniform vec4 uView;',        // as in the sky, but .y is the mirror/sky texture's top slope
  'uniform vec4 uLens;',        // half width slope of the frame, bottom slope, top slope, camera height
  'uniform vec4 uWater;',       // time wrap, roughness, mist, flash
  'uniform vec4 uDrift; uniform vec4 uGust;',   // gust centre (slope x), 1/width, strength, wave phase
  'uniform vec3 uLand; uniform vec3 uDeep; uniform vec3 uMist; uniform vec3 uRing;',
  'in vec2 vUv; out vec4 o;', GLSL_TREES,
  'vec3 skyAt(vec2 s){ vec2 u = vec2(s.x / uView.x * 0.5 + 0.5, s.y / uView.y); vec2 e = 0.75 / vec2(textureSize(uSky, 0));',
  '  return (texture(uSky, u + vec2(e.x, e.y * 0.4)).rgb + texture(uSky, u + vec2(-e.x * 0.4, e.y)).rgb + texture(uSky, u - vec2(e.x, e.y * 0.4)).rgb + texture(uSky, u + vec2(e.x * 0.4, -e.y)).rgb) * 0.25; }',
  'vec3 mirAt(vec2 s){ return texture(uMir, vec2(s.x / uView.x * 0.5 + 0.5, min(abs(s.y), uView.y) / uView.y)).rgb; }',
  'void main(){',
  '  vec2 s = vec2((vUv.x * 2.0 - 1.0) * uLens.x, mix(uLens.y, uLens.z, vUv.y));',
  '  float px = (uLens.z - uLens.y) / float(textureSize(uSky, 0).y) * 0.5; vec3 c;',
  '  float gx = (s.x - uGust.x) * uGust.y; float gust = uGust.z * exp(-gx * gx);',
  '  if (s.y > 0.0) {',
  '    c = skyAt(s); float h = treeTop(s.x); c = mix(uLand, c, smoothstep(h - 0.0012, h + 0.0012, s.y));',
  '  } else {',
  '    float z = uLens.w / max(-s.y, 0.0012), x = s.x * z + uView.z;',
  '    vec2 g = texture(uRip, vec2(vUv.x, s.y / uLens.y)).rg;',
  // Wind chop: smooth noise fields used directly as slopes, two sizes.
  '    float lod = clamp(log2(z * 0.35), 0.0, 5.0);',
  '    vec4 n1 = textureLod(uN, vec3(x * 0.055 - uDrift.y * 0.9, z * 0.10, uGust.w), lod * 0.6);',
  '    vec4 n2 = textureLod(uN, vec3(x * 0.23 - uDrift.y * 2.0, z * 0.42 + 0.3, 0.5 - uGust.w * 2.0), lod);',
  '    vec2 ch = (n1.ba - 0.5) * 0.10 + (n2.ba - 0.5) * 0.13;',
  '    float rough = uWater.y * (1.0 + gust * 1.6);',
  '    vec2 gr = g + ch * rough * vec2(1.0, 1.25) / (1.0 + z * 0.045);',
  '    vec3 D = vec3(s, -1.0), N = normalize(vec3(-gr.x, 1.0, -gr.y));',
  '    vec3 R = D - 2.0 * dot(D, N) * N; R.y = abs(R.y);',
  '    vec2 r = R.xy / max(-R.z, 0.3); float lift = 0.034 * smoothstep(26.0, 7.0, z); r.y = sqrt(r.y * r.y + lift * lift);',
  '    float sp = (0.05 + rough * 0.16) * smoothstep(1.0, 12.0, z);',
  '    vec3 m = mirAt(r) * 0.4 + mirAt(vec2(r.x + sp * 0.02, r.y * (1.0 + sp * 2.2) + sp * 0.05)) * 0.3 + mirAt(vec2(r.x - sp * 0.02, r.y * (1.0 - sp))) * 0.3;',
  '    float ct = clamp(dot(-normalize(D), N), 0.0, 1.0);',
  '    float F = 0.06 + 0.94 * pow(1.0 - ct, 3.2);',
  '    c = m * F + uDeep * (1.0 - F);',
  '    float sl = length(g); c += uRing * smoothstep(0.015, 0.22, sl) * (0.35 + 0.65 * max(0.0, g.y / (sl + 1e-3)));',
  // Rain-beaten water: a pale skin of spray where the gust passes.
  '    c += uMist * gust * (0.10 + n2.b * 0.25) * smoothstep(0.0, 0.03, -s.y) * 0.8;',
  '    c = mix(uLand * 0.5 + c * 0.5, c, smoothstep(0.0, 0.004, -s.y));',
  '  }',
  // Mist lying on the water: treble raises it.
  '  float mn = texture(uN, vec3(s.x * 0.45 - uDrift.y * 1.6, s.y * 2.0, uDrift.z * 3.0)).b * 0.6 + texture(uN, vec3(s.x * 1.3 - uDrift.y * 3.0, s.y * 5.0, 0.4)).a * 0.4;',
  '  float my = s.y > 0.0 ? s.y / 0.045 : -s.y / 0.030;',
  '  c = mix(c, uMist, clamp(exp(-my) * (0.25 + mn * 1.2) * uWater.z, 0.0, 0.85));',
  '  o = vec4(c, 1.0);',
  '}'
].join('\n');

// Shared by everything with a position in the world.
// uP: x scale, y scale, y shift, camera height (negative for the mirror).
var GLSL_PROJ = [
  'uniform vec4 uP; uniform vec4 uCam;',       // camera x, time, viewport width, viewport height
  'vec4 proj(vec3 p){ float w = -p.z; return vec4((p.x - uCam.x) * uP.x, (p.y - uP.w) * uP.y + w * uP.z, w * 1.0015 - 0.6, w); }'
].join('\n');

var VS_MODEL = ['#version 300 es', 'precision highp float;',
  'layout(location=0) in vec3 aP; layout(location=1) in vec3 aN; layout(location=2) in vec2 aM;', GLSL_PROJ,
  'uniform vec2 uSway; out vec3 vW; out vec3 vN; flat out float vM;',
  'void main(){ vec3 p = aP; float s = aM.y * aM.y; p.x += s * (uSway.x + sin(uCam.y * ' + swayRate(602) + ' + p.y * 1.3 + p.z) * uSway.y); p.y -= s * uSway.x * 0.25;',
  '  vW = p; vN = aN; vM = aM.x; gl_Position = proj(p); }'
].join('\n');
var FS_MODEL = [GL_HEAD,
  'in vec3 vW; in vec3 vN; flat in float vM; out vec4 o; uniform vec4 uCam;',
  'uniform vec3 uAmb; uniform vec3 uBack; uniform vec3 uFlashCol; uniform vec4 uBolt; uniform vec3 uWin; uniform vec3 uHaze; uniform sampler3D uN;',   // uBolt: direction to the bolt, intensity
  'void main(){ vec3 N = normalize(vN), V = normalize(vec3(uCam.x, 0.4, 0.0) - vW); if (dot(N, V) < 0.0) N = -N;',
  '  vec3 L = normalize(uBolt.xyz);',
  '  float up = 0.5 + 0.5 * N.y, rim = pow(1.0 - max(dot(N, V), 0.0), 3.0);',
  '  float grain = texture(uN, vW * vec3(1.6, 0.18, 1.6)).g;',
  '  float alb = vM < 0.5 ? 0.45 + grain * 0.6 : vM < 1.5 ? 1.6 : vM < 2.5 ? 0.8 + step(0.5, fract(vW.y * 2.2)) * 0.12 : 0.6 + 0.2 * step(0.5, fract(vW.y * 3.0));',
  '  vec3 c = uAmb * alb * (0.35 + up * 0.5) + uBack * rim * 0.85;',
  '  vec3 H = normalize(L + V);',
  '  c += uFlashCol * uBolt.w * (max(dot(N, L), 0.0) * alb * 0.5 + rim * 1.1 * (0.4 + max(dot(N, L), 0.0)) + pow(max(dot(N, H), 0.0), 40.0) * 0.6);',
  '  if (vM > 2.5 && vM < 3.5) { vec2 q = abs(fract(vec2(vW.x * 1.66, vW.y * 1.53)) - 0.5); c = uWin * (0.35 + 0.65 * smoothstep(0.02, 0.07, min(q.x, q.y))); }',
  '  else c = mix(c, uHaze, 1.0 - exp(vW.z * 0.0062));',
  '  o = vec4(c, 1.0); }'
].join('\n');

var VS_WIRE = ['#version 300 es', 'precision highp float;',
  'layout(location=0) in vec3 aP; layout(location=1) in vec3 aQ; layout(location=2) in float aS;', GLSL_PROJ,
  'uniform vec2 uSway; out float vA; out float vZ; out float vX;',
  'vec3 sw(vec3 p){ p.x += sin(uCam.y * ' + swayRate(372) + ' + p.z * 0.35) * uSway.y * 0.35; return p; }',
  'void main(){ vec4 a = proj(sw(aP)), b = proj(sw(aQ)); vec2 v = uCam.zw * 0.5, d = normalize((b.xy / b.w - a.xy / a.w) * v + 1e-5);',
  '  float w = 0.016 / a.w * uP.y * v.y, k = max(w, 0.55); vA = w / k; vZ = a.w; vX = a.x / a.w;',
  '  a.xy += vec2(-d.y, d.x) * aS * k / v * a.w; gl_Position = a; }'
].join('\n');
var FS_WIRE = [GL_HEAD, 'in float vA; in float vZ; in float vX; out vec4 o; uniform vec3 uAmb; uniform vec3 uFlashCol; uniform vec4 uBolt; uniform vec3 uHaze;',
  'void main(){ float g = exp(-abs(vX - uBolt.x) * 2.5); vec3 c = mix(uAmb * 0.35, uHaze, 1.0 - exp(-vZ * 0.006)) + uFlashCol * uBolt.w * g * 1.4; o = vec4(c, 1.0) * min(1.0, sqrt(vA) * 0.95); }'
].join('\n');

// Rain. One drop = (index, how many times it has fallen): everything about it
// is a hash of those two, so the ring, the splash and the streak all agree.
var GLSL_DROP = [
  'uniform vec4 uLayer;',       // near z, far z, seed, rest between falls (seconds)
  'uniform vec4 uRain;',        // time, density, wind slant, count
  'uniform vec4 uGust; uniform vec4 uFrame;',   // frame: half width slope, top slope, bottom slope, speed
  'uint pcg(uint v){ uint s = v * 747796405u + 2891336453u; uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u; return (w >> 22u) ^ w; }',
  'vec4 h4(uint a, uint b){ uint h = pcg(a + pcg(b + uint(uLayer.z))), k = pcg(h); return vec4(h & 65535u, h >> 16u, k & 65535u, k >> 16u) / 65535.0; }',
  // p.xz landing point; .y seconds until landing (negative: seconds since).
  'vec3 dropAt(int id, float back, out float vis, out vec4 r){',
  '  vec4 f = h4(uint(id), 77u);',
  '  float zz = mix(uLayer.x, uLayer.y, f.x * mix(f.x, 1.0, 0.45));',
  '  float fall = (zz * uFrame.y * 1.08 + 0.6) / uFrame.w;',
  '  float per = fall + uLayer.w * (0.7 + 0.6 * f.y);',
  // A whole number of falls per clock wrap, counted round it, so a drop keeps
  // its place and its next landing when the clock starts over.
  '  float falls = floor(' + RAIN_WRAP.toFixed(1) + ' / per + 0.5); per = ' + RAIN_WRAP.toFixed(1) + ' / falls;',
  '  float u = uRain.x / per + f.z * 7.0, k = floor(u);',
  '  float turn = k - back; turn -= falls * floor((turn + 0.5) / falls);',
  '  r = h4(uint(id), uint(turn) + 1000u);',
  '  float x = (r.x * 2.0 - 1.0) * uFrame.x * 1.12 * zz;',
  '  float g = (x / zz - uGust.x) * uGust.y; g = uGust.z * exp(-g * g);',
  '  vis = smoothstep(0.0, 0.10, uRain.y * (1.0 + g * 0.9) - (float(id) + 0.5) / uRain.w * 0.98);',
  '  return vec3(x, (1.0 - (u - k)) * per - back * per, -zz * (0.94 + 0.12 * r.y)); }',
  'float slantAt(float sx){ float g = (sx - uGust.x) * uGust.y; return uRain.z + uGust.z * 0.42 * exp(-g * g); }'
].join('\n');

var VS_RAIN = [GL_HEAD, GLSL_PROJ, GLSL_DROP,
  'uniform vec4 uBolt; uniform vec4 uLook; out vec3 vQ; out vec2 vC;',   // uBolt: slope x,y of the channel, flash, glint; uLook: width m, shutter s, brightness, min px
  'void main(){',
  '  int c = gl_VertexID % 6; vec2 q = vec2(c == 1 || c == 2 || c == 4 ? 1.0 : 0.0, c == 2 || c == 4 || c == 5 ? 1.0 : 0.0);',
  '  float vis; vec4 r; vec3 p = dropAt(gl_InstanceID, 0.0, vis, r); float z = -p.z;',
  '  float top = z * uFrame.y * 1.08 + 0.6, h = p.y * uFrame.w;',
  '  if (vis < 0.01 || h > top) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); vQ = vec3(0.0); vC = vec2(0.0); return; }',
  '  float sl = slantAt(p.x / z), len = uFrame.w * uLook.y * (0.75 + 0.5 * r.z);',
  '  float h0 = max(h, 0.0), h1 = h + len;',
  '  vec4 a = proj(vec3(p.x - sl * h0, h0, p.z)), b = proj(vec3(p.x - sl * h1, h1, p.z));',
  '  vec2 v = uCam.zw * 0.5, d = normalize((b.xy / b.w - a.xy / a.w) * v + 1e-5);',
  '  float blur = 1.0 + 2.2 * smoothstep(1.9, 0.9, z);',
  '  float w = uLook.x * (0.7 + 0.6 * r.w) / z * uP.y * v.y * blur, k = max(w, uLook.w);',
  '  vec4 o = mix(a, b, q.y); o.xy += vec2(-d.y, d.x) * (q.x * 2.0 - 1.0) * k / v * o.w; gl_Position = o;',
  '  vec2 s = o.xy / o.w; s = vec2(s.x / uP.x, (s.y - uP.z) / uP.y);',
  '  vec2 e = s - uBolt.xy; float lit = uBolt.z * (0.35 + 5.0 / (1.0 + dot(e, e) * 26.0));',
  '  float gl = step(0.86, r.y) * uBolt.w * 3.0;',
  '  vC = vec2((1.0 + gl), lit) * vis * uLook.z * min(1.0, w / k) / blur; vQ = vec3(q.x * 2.0 - 1.0, q.y, z); }'
].join('\n');
var FS_RAIN = [GL_HEAD, 'in vec3 vQ; in vec2 vC; out vec4 o; uniform vec3 uCol; uniform vec3 uFlashCol;',
  'void main(){ float a = max(0.0, 1.0 - vQ.x * vQ.x); a *= smoothstep(0.0, 0.12, vQ.y) * max(0.0, 1.0 - vQ.y) * 1.5; o = vec4((uCol * vC.x + uFlashCol * vC.y) * a, 0.0); }'
].join('\n');

// Rings: one quad on the water per landed drop, summed as slopes.
var VS_RING = [GL_HEAD, GLSL_PROJ, GLSL_DROP,
  'uniform vec4 uRing; out vec2 vQ; flat out vec4 vR;',    // speed, life, height, 0
  'void main(){',
  '  int c = gl_VertexID % 6; vec2 q = vec2(c == 1 || c == 2 || c == 4 ? 1.0 : -1.0, c == 2 || c == 4 || c == 5 ? 1.0 : -1.0);',
  '  float vis; vec4 r; vec3 p = dropAt(gl_InstanceID, 1.0, vis, r); float age = -p.y, z = -p.z;',
  '  float lam = 0.034 + z * 0.010, sp = uRing.x * (0.8 + 0.4 * r.z) * (0.7 + z * 0.06), rad = age * sp + lam * 1.6;',
  '  float life = uRing.y * (0.8 + 0.4 * r.w), a = vis * uRing.z * (0.6 + 0.8 * r.z) * pow(max(0.0, 1.0 - age / life), 1.6) * min(1.0, age * 30.0);',
  '  if (a < 0.002) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); vQ = vec2(0.0); vR = vec4(0.0); return; }',
  '  vQ = q * rad; vR = vec4(age * sp, lam, a, 0.0); gl_Position = proj(vec3(p.x + q.x * rad, 0.0, min(p.z + q.y * rad, -0.35))); gl_Position.z = 0.0; }'
].join('\n');
var FS_RING = [GL_HEAD, 'in vec2 vQ; flat in vec4 vR; out vec4 o;',
  'void main(){ float r = length(vQ), e = (r - vR.x) / vR.y; float g = exp(-e * e * 1.1) * cos(e * 5.2) * vR.z;',
  '  e = (r - vR.x * 0.52) / vR.y; g += exp(-e * e * 1.4) * cos(e * 5.2) * vR.z * 0.5;',
  '  o = vec4(vQ / max(r, 1e-3) * g, 0.0, 0.0); }'
].join('\n');

// Splash crowns: six beads thrown up by each near drop.
var VS_SPLASH = [GL_HEAD, GLSL_PROJ, GLSL_DROP,
  'uniform vec4 uBolt; uniform vec2 uSp; out vec2 vQ; out vec2 vC;',   // uSp: strength, min px
  'void main(){',
  '  int c = gl_VertexID % 6; vec2 q = vec2(c == 1 || c == 2 || c == 4 ? 1.0 : -1.0, c == 2 || c == 4 || c == 5 ? 1.0 : -1.0);',
  '  int j = gl_InstanceID % 7; float vis; vec4 r; vec3 p = dropAt(gl_InstanceID / 7, 1.0, vis, r); float age = -p.y, z = -p.z;',
  '  vec4 m = h4(uint(gl_InstanceID), uint(r.x * 65535.0));',
  '  float up = (0.55 + 0.75 * m.x) * (0.55 + uSp.x * 0.45) * (j == 6 ? 1.35 : 1.0), y = up * age - 4.9 * age * age;',
  '  if (vis < 0.05 || y < 0.0 || age > 0.4) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); vQ = vec2(0.0); vC = vec2(0.0); return; }',
  '  float an = float(j) / 6.0 * 6.283 + m.y, out0 = j == 6 ? 0.02 : 0.20 + 0.25 * m.z;',
  '  vec3 w = p; w.y = y; w.x += cos(an) * out0 * age; w.z += sin(an) * out0 * age;',
  '  vec4 o = proj(w); vec2 v = uCam.zw * 0.5; float s = (0.0015 + 0.0022 * m.w) / z * uP.y * v.y, k = max(s, uSp.y);',
  '  vec2 e = o.xy / o.w; e = vec2(e.x / uP.x, (e.y - uP.z) / uP.y) - uBolt.xy;',
  '  o.xy += q * vec2(k, k * (1.1 + 9.0 * abs(up - 9.8 * age) * 0.2)) / v * o.w; gl_Position = o; vQ = q;',
  '  vC = vec2(1.0, uBolt.z * (0.5 + 3.0 / (1.0 + dot(e, e) * 14.0))) * vis * min(1.0, s / k) * min(1.0, uSp.x) * (1.0 - age * 2.0); }'
].join('\n');
var FS_SPLASH = [GL_HEAD, 'in vec2 vQ; in vec2 vC; out vec4 o; uniform vec3 uCol; uniform vec3 uFlashCol;',
  'void main(){ float a = max(0.0, 1.0 - dot(vQ, vQ)); o = vec4((uCol * vC.x + uFlashCol * vC.y) * a, 0.0); }'
].join('\n');

// The bolt: one capsule per segment, combined with MAX so joints do not bead.
var VS_BOLT = [GL_HEAD, 'layout(location=0) in vec4 aS; layout(location=1) in vec4 aB;',
  'uniform vec4 uMap; uniform vec4 uBox; uniform vec2 uPx; out vec2 vP; flat out vec4 vS; flat out vec4 vB;',  // uMap: slope -> ndc; uBox: x, width scale, height, thickness (slope); uPx: slope per pixel, time since strike
  'void main(){ int c = gl_VertexID % 6; vec2 q = vec2(c == 1 || c == 2 || c == 4 ? 1.0 : 0.0, c == 2 || c == 4 || c == 5 ? 1.0 : -1.0);',
  '  vec2 a = vec2(uBox.x + aS.x * uBox.y, aS.y * uBox.z + 0.004), b = vec2(uBox.x + aS.z * uBox.y, aS.w * uBox.z + 0.004);',
  '  vec2 d = normalize(b - a + 1e-6); float th = max(uBox.w * aB.x, uPx.x), R = th * 7.0;',
  '  vec2 p = mix(a - d * R, b + d * R, q.x) + vec2(-d.y, d.x) * q.y * R; vP = p; vS = vec4(a, b); vB = vec4(th, aB.y * (uPx.y > 0.12 ? 0.7 + 0.5 * aB.w : 1.0), aB.z, 0.0); vB.y *= 1.0 - 0.94 * smoothstep(0.96, 1.16, aS.y);',
  '  gl_Position = vec4(p.x * uMap.x, p.y * uMap.y + uMap.z, 0.0, 1.0); }'
].join('\n');
var FS_BOLT = [GL_HEAD, 'in vec2 vP; flat in vec4 vS; flat in vec4 vB; out vec4 o; uniform vec3 uCore; uniform vec3 uFlashCol; uniform float uI; uniform vec3 uBase;',
  'void main(){ vec2 a = vS.xy, ba = vS.zw - a, pa = vP - a; float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-9), 0.0, 1.0), d = length(pa - ba * h) / vB.x;',
  '  float core = smoothstep(1.25, 0.45, d), halo = max(0.0, 1.0 - d / 7.0); halo *= halo * halo;',
  '  vec3 cc = mix(uBase / max(uBase.b, max(uBase.r, max(uBase.g, 0.01))), uCore, smoothstep(0.05, 0.4, uI));',
  '  o = vec4((cc * core * 11.0 + uFlashCol * halo * 1.1) * vB.y * uI + uBase * core * vB.y * smoothstep(0.07, 0.3, uI), 1.0); }'
].join('\n');

// ── WebGL scene ─────────────────────────────────────────────────────────────
var G = null, glFailed = false, builtGen = -1;
var Q_MSAA = [4, 4, 2, 0, 0], Q_COUNT = [1, 0.85, 0.65, 0.5, 0.38], Q_STEPS = [28, 22, 18, 14, 11], Q_SKY = [0.5, 0.5, 0.5, 0.45, 0.4];
var cBody = new Float32Array(3), cHor = new Float32Array(3), cFlash = new Float32Array(3), cSheet = new Float32Array(3), cLand = new Float32Array(3);
var cDeep = new Float32Array(3), cMist = new Float32Array(3), cRing = new Float32Array(3), cRain = new Float32Array(3), cCore = new Float32Array(3), cAmb = new Float32Array(3), cHaze = new Float32Array(3), cWin = new Float32Array(3);
var lights = new Float32Array(16), boltSeen = 0;

function makeNoise() {
  var N = 64, t = gl.createTexture(), p = glProgram(GLSL_FULLSCREEN_VS, FS_NOISE, 'noise');
  gl.bindTexture(gl.TEXTURE_3D, t);
  gl.texStorage3D(gl.TEXTURE_3D, 5, gl.RGBA8, N, N, N);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.REPEAT);
  var fb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.viewport(0, 0, N, N);
  gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);
  gl.useProgram(p.prog);
  for (var z = 0; z < N; z++) {
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, t, 0, z);
    gl.uniform1f(p.u.uZ, (z + 0.5) / N);
    glDrawFullscreen();
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.deleteFramebuffer(fb); gl.deleteProgram(p.prog);
  gl.generateMipmap(gl.TEXTURE_3D);
  return t;
}
function vaoFrom(buf, layout, stride, divisor) {
  var v = gl.createVertexArray(), at = 0;
  gl.bindVertexArray(v); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  for (var i = 0; i < layout.length; i++) {
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i, layout[i], gl.FLOAT, false, stride * 4, at * 4);
    if (divisor) gl.vertexAttribDivisor(i, divisor);
    at += layout[i];
  }
  gl.bindVertexArray(null);
  return v;
}
function buildGL() {
  var g = { hw: 0, noise: makeNoise() };
  postInit({ samples: 4, levels: 6 });
  g.sky = rtNew({ hdr: true }); g.mir = rtNew({ hdr: true, depth: true }); g.rip = rtNew({ hdr: true });
  g.pSky = glProgram(GLSL_FULLSCREEN_VS, FS_SKY, 'sky');
  g.pMir = glProgram(GLSL_FULLSCREEN_VS, FS_MIRROR, 'mirror');
  g.pWorld = glProgram(GLSL_FULLSCREEN_VS, FS_WORLD, 'world');
  g.pModel = glProgram(VS_MODEL, FS_MODEL, 'models');
  g.pWire = glProgram(VS_WIRE, FS_WIRE, 'wires');
  g.pRain = glProgram(VS_RAIN, FS_RAIN, 'rain');
  g.pRing = glProgram(VS_RING, FS_RING, 'rings');
  g.pSplash = glProgram(VS_SPLASH, FS_SPLASH, 'splash');
  g.pBolt = glProgram(VS_BOLT, FS_BOLT, 'bolt');
  g.bModel = gl.createBuffer(); g.bWire = gl.createBuffer(); g.bBolt = gl.createBuffer();
  g.vModel = vaoFrom(g.bModel, [3, 3, 2], 8, 0);
  g.vWire = vaoFrom(g.bWire, [3, 3, 1], 7, 0);
  gl.bindBuffer(gl.ARRAY_BUFFER, g.bBolt);
  gl.bufferData(gl.ARRAY_BUFFER, seg.byteLength, gl.DYNAMIC_DRAW);
  g.vBolt = vaoFrom(g.bBolt, [4, 4], 8, 1);
  g.nModel = g.nWire = 0;
  return g;
}
function layoutModels(hw) {              // only when the tile changes shape
  if (Math.abs(hw - G.hw) < 0.02) return;
  G.hw = hw;
  var d = buildModels(hw), w = buildWires();
  gl.bindBuffer(gl.ARRAY_BUFFER, G.bModel); gl.bufferData(gl.ARRAY_BUFFER, d, gl.STATIC_DRAW); G.nModel = d.length / 8;
  gl.bindBuffer(gl.ARRAY_BUFFER, G.bWire); gl.bufferData(gl.ARRAY_BUFFER, w, gl.STATIC_DRAW); G.nWire = w.length / 7;
}
function bindNoise(unit) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_3D, G.noise); gl.activeTexture(gl.TEXTURE0); }

// The view for this frame, all in slope units.
var V = { f: 1, hw: 1, top: 1, bot: -1, shift: 0, camH: 0.42, camX: 0, tw: 1, th: 1, boltX: 0, boltY: 1, boltZ: 2, ax: 1 };
function view(aspect) {
  V.f = aspect > 1.2 ? Math.min(2.7, aspect / 1.2) : Math.max(1.02, aspect / 0.72);
  if (aspect > 1.2 && V.f < 1.35) V.f = 1.35;
  V.hw = aspect / V.f;
  // Horizon: 36% up on a strip, 32% at 16:9, 25% on a tall tile.
  var hor = aspect > 1.78 ? lerp(0.33, 0.36, clamp01((aspect - 1.78) / 1.2)) : lerp(0.25, 0.33, clamp01((aspect - 0.7) / 1.08));
  V.shift = hor * 2 - 1;
  V.top = (1 - V.shift) / V.f; V.bot = (-1 - V.shift) / V.f;
  V.tw = V.hw * 1.12; V.th = V.top * 1.04;
  V.boltX = (S.boltX * 2 - 1) * V.hw; V.boltY = V.top * 0.80; V.boltZ = Math.max(1.0, 1.02 / V.boltY);
}
function setProj(u, W, H, mirror) {
  if (mirror) gl.uniform4f(u.uP, 1 / V.tw, 2 / V.th, -1, -V.camH);
  else gl.uniform4f(u.uP, V.f / V.ax, V.f, V.shift, V.camH);
  gl.uniform4f(u.uCam, V.camX, S.rain, W, H);
}
function drawModels(W, H, mirror) {
  gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.depthFunc(gl.LEQUAL); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND);
  var u = G.pModel.u, sway = S.reduced ? 0.02 : 0.03 + S.wind * 0.10, len = Math.hypot(V.boltX, 0.35, 1);
  gl.useProgram(G.pModel.prog);
  setProj(u, W, H, mirror);
  bindNoise(3); gl.uniform1i(u.uN, 3);
  gl.uniform2f(u.uSway, S.wind * 0.5, sway);
  gl.uniform3fv(u.uAmb, cAmb); gl.uniform3fv(u.uBack, cHor); gl.uniform3fv(u.uFlashCol, cFlash); gl.uniform3fv(u.uWin, cWin); gl.uniform3fv(u.uHaze, cHaze);
  gl.uniform4f(u.uBolt, V.boltX / len, 0.35 / len, -1 / len, S.boltI * 0.9 + S.glow * 0.5);
  gl.bindVertexArray(G.vModel); gl.drawArrays(gl.TRIANGLES, 0, G.nModel);
  u = G.pWire.u;
  gl.useProgram(G.pWire.prog);
  setProj(u, W, H, mirror);
  gl.uniform2f(u.uSway, 0, S.reduced ? 0.05 : 0.1 + S.wind * 0.35);
  gl.uniform3fv(u.uAmb, cAmb); gl.uniform3fv(u.uFlashCol, cFlash); gl.uniform3fv(u.uHaze, cHaze);
  gl.uniform4f(u.uBolt, V.boltX / V.hw, 0, 0, S.boltI * 0.8 + S.glow * 0.25);
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
  gl.bindVertexArray(G.vWire); gl.drawArrays(gl.TRIANGLES, 0, G.nWire);
  gl.disable(gl.BLEND); gl.depthMask(true);
}
function drawBolt(H, mirror, span) {
  if (S.boltI <= 0.07 || !segN) return;
  var u = G.pBolt.u;
  gl.useProgram(G.pBolt.prog);
  gl.disable(gl.DEPTH_TEST); gl.enable(gl.BLEND); gl.blendEquation(gl.MAX); gl.blendFunc(gl.ONE, gl.ONE);
  if (mirror) gl.uniform4f(u.uMap, 1 / V.tw, 2 / V.th, -1, 0); else gl.uniform4f(u.uMap, V.f / V.ax, V.f, V.shift, 0);
  gl.uniform4f(u.uBox, V.boltX, Math.min(V.boltY * 1.0, V.hw * 0.9), V.boltY, V.top * 0.0036);
  gl.uniform2f(u.uPx, span / H * (mirror ? 2.2 : 0.7), S.boltT);
  gl.uniform3fv(u.uCore, cCore); gl.uniform3fv(u.uFlashCol, cFlash); gl.uniform1f(u.uI, Math.min(1.2, S.boltI) * (mirror ? 0.4 : 1));
  gl.uniform3f(u.uBase, cBody[0] * 0.8 + cHor[0] * 0.35, cBody[1] * 0.8 + cHor[1] * 0.35, cBody[2] * 0.8 + cHor[2] * 0.35);   // MAX blend: keep a dying channel from tinting the sky
  gl.bindVertexArray(G.vBolt); gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, segN);
  gl.blendEquation(gl.FUNC_ADD); gl.disable(gl.BLEND);
}
function setDrops(u, near, far, seed, rest, density, count) {
  gl.uniform4f(u.uLayer, near, far, seed, rest);
  gl.uniform4f(u.uRain, S.rain, density, S.wind, count);
  gl.uniform4f(u.uGust, S.gustX * V.hw, 1 / (V.hw * 0.42), S.gustT < 1 ? S.gust : 0, 0);
  gl.uniform4f(u.uFrame, V.hw, V.top, V.bot, 9.5);
}

function themeColours(f) {
  colTheme(f.theme);
  // Cloud body: the darkest tones of the cover, nearly grey, always readable.
  colMix(cBody, colT.accent2, colT.accent, 0.25); colMix(cBody, cBody, colT.support, 0.3); colSat(cBody, cBody, 0.5);
  colLift(cBody, 0.2); colCap(cBody, 0.3); colScale(cBody, cBody, 0.16);
  colMix(cHor, colT.accent2, colWhite, 0.12); colSat(cHor, cHor, 0.95); colLift(cHor, 0.3); colCap(cHor, 0.42);
  colMix(cFlash, colT.accent, colWhite, 0.62); colLift(cFlash, 0.5);
  colMix(cSheet, colT.accent, colT.accent2, 0.55); colMix(cSheet, cSheet, colWhite, 0.3); colLift(cSheet, 0.3);
  colMix(cCore, colT.accent, colWhite, 0.85);
  colMix(cRain, colT.accent2, colWhite, 0.30); colLift(cRain, 0.35);
  colMix(cWin, colT.accent, colT.highlight, 0.25); colLift(cWin, 0.35); colScale(cWin, cWin, 2.3);
}

function drawGL(f, dt) {
  if (builtGen !== glGen) {
    try { G = buildGL(); builtGen = glGen; } catch (err) {
      if (gl.isContextLost()) return;   // lost while building: try again once it is back
      glFailed = true; G = null;
      if (typeof console !== 'undefined') console.error('rainstorm: WebGL set-up failed, using 2D. ' + (err && err.message));
      return;
    }
  }
  var q = gov.level, u, i, level = envLevel.v, bass = envBass.v;
  V.ax = glW / glH;
  view(V.ax);
  V.camX = S.reduced ? 0 : Math.sin(S.time * 0.13) * 0.22 + Math.sin(S.time * 0.31) * 0.06;
  themeColours(f);
  layoutModels(V.hw);
  if (S.boltCount !== boltSeen) {
    boltSeen = S.boltCount; boltBuild();
    gl.bindBuffer(gl.ARRAY_BUFFER, G.bBolt); gl.bufferSubData(gl.ARRAY_BUFFER, 0, seg);
  }
  govBegin(gov);
  var scale = Math.min(1, 1440 / glH) * gov.scale, W = Math.max(1, Math.round(glW * scale)), H = Math.max(1, Math.round(glH * scale));
  postSamples(Q_MSAA[q]);
  postResize(W, H);
  W = post.scene.w; H = post.scene.h;
  var skyH = V.top / (V.top - V.bot), sr = Q_SKY[q];
  rtResize(G.sky, Math.max(8, W * sr), Math.max(8, H * skyH * sr));
  rtResize(G.mir, Math.max(8, W * sr), Math.max(8, H * skyH * sr));
  rtResize(G.rip, Math.max(8, W * 0.6), Math.max(8, H * (1 - skyH) * 0.75));

  // Light in the scene. Between strikes a dim band at the horizon does the work.
  var amb = 0.56 + level * 0.36, flash = S.boltI * 0.7 + S.glow * 0.6;
  colScale(cBody, cBody, amb); colScale(cHor, cHor, amb * 0.95);
  colScale(cLand, cBody, 0.32);
  colScale(cAmb, cBody, 0.5);
  for (i = 0; i < 3; i++) {
    cHaze[i] = cHor[i] * 0.30 + cBody[i] * 0.4 + cFlash[i] * S.glow * 0.05;
    cDeep[i] = cBody[i] * 0.20 + cFlash[i] * flash * 0.012;
    cMist[i] = cHor[i] * 0.55 + cBody[i] * 0.3 + cFlash[i] * flash * 0.16;
    cRing[i] = (colT.accent[i] * 0.6 + cHor[i] * 0.5) * (0.05 + level * 0.05 + kick.pulse * 0.17) + cFlash[i] * flash * 0.11;
  }
  // Lights inside the cloud: the bolt's root, then three pockets of sheet lightning.
  lights[0] = V.boltX * V.boltZ; lights[1] = 1.06; lights[2] = -V.boltZ; lights[3] = (S.boltI * 0.22 + S.glow * 0.5) * lerp(0.6, 1, clamp01((V.ax - 0.7) / 0.9));
  var slow = bass * bass * 1.5;
  for (i = 0; i < 3; i++) {
    var c = cells[i], o = 4 + i * 4;
    lights[o] = c.x * V.hw * c.z; lights[o + 1] = 1.2; lights[o + 2] = -c.z;
    lights[o + 3] = c.i * 0.75 + slow * (0.35 + 0.65 * Math.sin(S.time * (0.23 + i * 0.07) + i * 2.1) * Math.sin(S.time * 0.11 + i)) * 0.6;
    if (lights[o + 3] < 0) lights[o + 3] = 0;
  }

  // 1. Clouds, at half resolution.
  gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.depthMask(true);
  rtBind(G.sky);
  u = G.pSky.u; gl.useProgram(G.pSky.prog);
  bindNoise(3); gl.uniform1i(u.uN, 3);
  gl.uniform4f(u.uView, V.tw, V.th, V.camX * 0.02, Q_STEPS[q]);
  gl.uniform4f(u.uDrift, S.deck, S.scud, S.morph, S.density);
  gl.uniform4fv(u.uL, lights);
  gl.uniform3fv(u.uBody, cBody); gl.uniform3fv(u.uHorizon, cHor); gl.uniform3fv(u.uFlashCol, cFlash); gl.uniform3fv(u.uSheetCol, cSheet);
  gl.uniform4f(u.uGap, V.hw * 0.10, V.hw * 0.55, 1.15, S.wind);
  glDrawFullscreen();

  // 2. What the water mirrors: the same sky, the land, the models, the bolt.
  rtBind(G.mir);
  gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT);
  u = G.pMir.u; gl.useProgram(G.pMir.prog);
  glBindTex(0, G.sky.tex); gl.uniform1i(u.uSky, 0); gl.uniform1i(u.uN, 3);
  gl.uniform4f(u.uView, V.tw, V.th, 0, 0); gl.uniform3fv(u.uLand, cLand);
  gl.depthMask(false); glDrawFullscreen(); gl.depthMask(true);
  drawBolt(G.mir.h, true, V.th);
  drawModels(G.mir.w, G.mir.h, true);

  // 3. Rings on the water, summed as slopes.
  var small = Math.pow(clamp01(W * H / 700000), 0.5), n = Q_COUNT[q] * lerp(0.35, 1, small);
  var nNear = Math.round(1300 * n), nMid = Math.round(2400 * n), nFar = Math.round(4200 * n);
  rtBind(G.rip);
  gl.disable(gl.DEPTH_TEST);
  gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
  u = G.pRing.u; gl.useProgram(G.pRing.prog);
  // y: slope 0 at v = 0, the bottom of the frame at v = 1.
  gl.uniform4f(u.uP, V.f / V.ax, 2 / V.bot, -1, V.camH);
  gl.uniform4f(u.uCam, V.camX, S.rain, G.rip.w, G.rip.h);
  var nearZ = Math.max(0.75, V.camH / -V.bot * 0.95);
  setDrops(u, nearZ, 15, 11, 1.35, S.density, nNear);
  gl.uniform4f(u.uRing, 0.34, 1.25, 0.19 + kick.pulse * 0.20, 0);
  gl.bindVertexArray(glEmptyVao()); gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, nNear);
  gl.disable(gl.BLEND);

  // 4. The picture itself.
  postBegin();
  gl.clear(gl.DEPTH_BUFFER_BIT);
  gl.depthMask(false);
  u = G.pWorld.u; gl.useProgram(G.pWorld.prog);
  glBindTex(0, G.sky.tex); glBindTex(1, G.mir.tex); glBindTex(2, G.rip.tex); bindNoise(3);
  gl.uniform1i(u.uSky, 0); gl.uniform1i(u.uMir, 1); gl.uniform1i(u.uRip, 2); gl.uniform1i(u.uN, 3);
  gl.uniform4f(u.uView, V.tw, V.th, V.camX, 0);
  gl.uniform4f(u.uLens, V.hw, V.bot, V.top, V.camH);
  gl.uniform4f(u.uWater, S.rain, 0.35 + S.wind * 0.9 + S.density * 0.5, 0.16 + S.drizzle * 0.42, flash);
  gl.uniform4f(u.uDrift, S.deck, S.scud, S.morph, S.density);
  gl.uniform4f(u.uGust, S.gustX * V.hw, 1 / (V.hw * 0.42), S.gustT < 1 ? S.gust : 0, (S.morph * 12) % 1);
  gl.uniform3fv(u.uLand, cLand); gl.uniform3fv(u.uDeep, cDeep); gl.uniform3fv(u.uMist, cMist); gl.uniform3fv(u.uRing, cRing);
  glDrawFullscreen();
  drawBolt(H, false, V.top - V.bot);
  drawModels(W, H, false);

  // 5. Rain, far to near, then the splashes. Light only, hidden by the models.
  gl.enable(gl.DEPTH_TEST); gl.depthMask(false); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
  gl.bindVertexArray(glEmptyVao());
  var minPx = Math.max(0.6, H / 1500), rainI = 0.5 + level * 0.35;
  u = G.pRain.u; gl.useProgram(G.pRain.prog);
  setProj(u, W, H, false);
  gl.uniform3f(u.uCol, cRain[0] * rainI, cRain[1] * rainI, cRain[2] * rainI); gl.uniform3fv(u.uFlashCol, cFlash);
  gl.uniform4f(u.uBolt, V.boltX, V.boltY * 0.55, S.boltI * 0.45 + S.glow * 0.22, 0);
  gl.uniform4f(u.uLook, 0.0050, 0.050, 0.50, minPx);
  setDrops(u, 15, 60, 33, 0, S.drizzle * 0.65 + S.density * 0.35, nFar);
  gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, nFar);
  gl.uniform4f(u.uLook, 0.0034, 0.036, 0.48, minPx);
  setDrops(u, 4, 15, 22, 0, S.density, nMid);
  gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, nMid);
  gl.uniform4f(u.uBolt, V.boltX, V.boltY * 0.55, S.boltI * 0.45 + S.glow * 0.22, hat.pulse);
  gl.uniform4f(u.uLook, 0.0026, 0.026, 0.62, minPx * 1.15);
  setDrops(u, nearZ, 15, 11, 1.35, S.density, nNear);
  gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, nNear);
  u = G.pSplash.u; gl.useProgram(G.pSplash.prog);
  setProj(u, W, H, false);
  gl.uniform3f(u.uCol, cRain[0] * rainI * 1.5, cRain[1] * rainI * 1.5, cRain[2] * rainI * 1.5); gl.uniform3fv(u.uFlashCol, cFlash);
  gl.uniform4f(u.uBolt, V.boltX, V.boltY * 0.4, S.boltI * 0.5 + S.glow * 0.3, 0);
  gl.uniform2f(u.uSp, S.splash, minPx * 1.3);
  setDrops(u, nearZ, 15, 11, 1.35, S.density, nNear);
  gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, nNear * 7);
  gl.disable(gl.BLEND); gl.depthMask(true);

  POST.time = S.time;
  POST.exposure = 1.5 + (S.reduced ? 0 : Math.min(0.25, S.boltI * 0.12));
  postEnd(POST);
  govEnd(gov, dt);
}

// ── Canvas 2D fallback ──────────────────────────────────────────────────────
// The same storm, drawn simply: banded clouds, a mirrored glow, layered rain,
// rings in perspective, the forked bolt. Pools are allocated once.
var D2 = { n: 420, x: new Float32Array(420), y: new Float32Array(420), z: new Float32Array(420), on: new Uint8Array(420), next: 0, due: 0 };
var R2 = { n: 110, x: new Float32Array(110), z: new Float32Array(110), t: new Float32Array(110).fill(9), next: 0 };
var bolt2 = 0;
// Gradients are made once in unit space and placed with a transform. They are
// rebuilt only when the cover's colours, the tile's shape or the context change.
var G2 = { ctx: null, hs: 0, horizon: null, cloud: null, belly: null, sheet: null, strike: null, bg: '', dark: '' };
function cssOf(c, k, alpha) {            // linear colour times k, as a CSS string
  var out = 'rgba(';
  for (var i = 0; i < 3; i++) { var x = clamp01(c[i] * k); out += Math.round(255 * (x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055)) + ','; }
  return out + alpha + ')';
}
function radial2(ctx, a, at, b, mid, c, y0, r0) {
  var g = ctx.createRadialGradient(0, y0, r0, 0, 0, 1);
  g.addColorStop(0, a); g.addColorStop(at, b); g.addColorStop(mid, c); g.addColorStop(1, c);
  return g;
}
function shades2d(ctx, f, hs) {
  themeColours(f);
  if (G2.ctx === ctx && G2.hs === hs && !colT.changed) return;
  G2.ctx = ctx; G2.hs = hs;
  G2.bg = cssOf(cBody, 0.16, 1); G2.dark = cssOf(cBody, 0.035, 1);
  var g = ctx.createLinearGradient(0, 0, 0, 1);
  g.addColorStop(0, cssOf(cHor, 0.02, 0)); g.addColorStop(hs * 0.15, cssOf(cHor, 0.1, 0));
  g.addColorStop(hs, cssOf(cHor, 0.85, 1)); g.addColorStop(1, cssOf(cHor, 0.1, 0));
  G2.horizon = g;
  G2.cloud = radial2(ctx, cssOf(cBody, 0.42, 0.66), 0.6, cssOf(cBody, 0.26, 0.4), 1, cssOf(cBody, 0.26, 0), -0.2, 0.1);
  G2.belly = radial2(ctx, cssOf(cHor, 0.6, 0.8), 0.45, cssOf(cHor, 0.45, 0.18), 1, cssOf(cHor, 0.4, 0), 0, 0);
  G2.sheet = radial2(ctx, cssOf(cSheet, 1.2, 1), 0.3, cssOf(cSheet, 0.8, 0.6), 1, cssOf(cSheet, 0.6, 0), 0, 0);
  G2.strike = radial2(ctx, '#ffffff', 0.3, cssOf(colT.accent, 1, 0.75), 1, cssOf(colT.accent, 0.7, 0), 0, 0);
}
// A soft disc of a unit gradient at (x, y), cut off at y = bottom.
function disc2(ctx, g, x, y, rx, ry, alpha, bottom) {
  ctx.save();
  ctx.translate(x, y); ctx.scale(rx, ry);
  ctx.globalAlpha = alpha; ctx.fillStyle = g;
  ctx.fillRect(-1, -1, 2, Math.min(2, (bottom - y) / ry + 1));
  ctx.restore();
}
function draw2d(f, dt) {
  var ctx = fallbackCtx(f);
  if (!ctx) return;
  var w = f.size.width, h = f.size.height;
  if (!(w > 0 && h > 0)) return;
  var th = f.theme || {}, accent = th.accent || '#7c8cdc', accent2 = th.accent2 || '#dc7c8c', i, k;
  var hy = h * (w / h > 1.4 ? 0.65 : 0.72), glow = Math.min(1, S.glow), level = envLevel.v;
  if (S.boltCount !== bolt2) { bolt2 = S.boltCount; boltBuild(); }

  shades2d(ctx, f, hy / h);
  ctx.globalAlpha = 1;
  ctx.fillStyle = G2.bg; ctx.fillRect(0, 0, w, h);
  // The bright band at the horizon and its mirror.
  ctx.save(); ctx.scale(w, h);
  ctx.globalAlpha = 0.5 + level * 0.2; ctx.fillStyle = G2.horizon; ctx.fillRect(0, 0, 1, 1);
  ctx.restore();
  // Light inside the storm, laid down first so the clouds stand against it.
  for (k = 0; k < 4; k++) {
    var li = k === 3 ? glow : Math.min(1, cells[k].i * 1.1 + envBass.v * envBass.v * 0.35), lr = Math.max(hy * 0.9, w * 0.24);
    if (li > 0.01) disc2(ctx, k === 3 ? G2.strike : G2.sheet, (k === 3 ? S.boltX : cells[k].x * 0.5 + 0.5) * w, hy * 0.3, lr, lr, li * 0.75, hy);
  }
  // Clouds: three rows of drifting soft lobes, dark against the light, each with
  // a paler belly turned to the horizon.
  for (k = 0; k < 3; k++) {
    var cy = hy * (0.60 - k * 0.27), n = 9, span = w * 1.5, r = Math.max(hy * 0.36, w * 0.10);
    for (i = 0; i < n; i++) {
      var cx = ((i / n + S.deck * (6 + k * 5) + k * 0.13) % 1) * span - w * 0.25, yy = cy + Math.sin(i * 2.4 + k) * hy * 0.07;
      disc2(ctx, G2.cloud, cx, yy, r, r, 0.62, h);
      disc2(ctx, G2.belly, cx + r * 0.12, yy + r * 0.34, r * 0.62, r * 0.2, (0.34 - k * 0.08) * (0.7 + level * 0.5), h);
    }
  }
  // Power poles, silhouettes shrinking toward the horizon.
  ctx.strokeStyle = G2.dark; ctx.lineCap = 'round'; ctx.globalAlpha = 1;
  for (i = 0; i < 7; i++) {
    var p = 1 / (1 + i * 0.62), px = w * (0.42 + 0.46 * p), ph = hy * 0.62 * p;
    ctx.lineWidth = Math.max(1, 5 * p * h / 500);
    ctx.beginPath(); ctx.moveTo(px, hy + 5 * p); ctx.lineTo(px, hy - ph); ctx.moveTo(px - ph * 0.14, hy - ph * 0.92); ctx.lineTo(px + ph * 0.14, hy - ph * 0.92); ctx.moveTo(px - ph * 0.1, hy - ph * 0.8); ctx.lineTo(px + ph * 0.1, hy - ph * 0.8); ctx.stroke();
  }
  // The farmhouse and its barn, with a light on and its broken reflection.
  var u = Math.min(hy * 0.05, w * 0.022), ux = w * 0.27;
  ctx.fillStyle = G2.dark; ctx.fillRect(0, hy - 2, w, 3);
  ctx.beginPath();
  ctx.moveTo(ux - u * 2, hy); ctx.lineTo(ux - u * 2, hy - u * 1.5); ctx.lineTo(ux - u * 1.6, hy - u * 2.6); ctx.lineTo(ux + u * 1.6, hy - u * 2.6); ctx.lineTo(ux + u * 2, hy - u * 1.5); ctx.lineTo(ux + u * 2, hy);
  ctx.moveTo(ux + u * 3.6, hy); ctx.lineTo(ux + u * 3.6, hy - u * 1.6); ctx.lineTo(ux + u * 5.2, hy - u * 3.2); ctx.lineTo(ux + u * 6.8, hy - u * 1.6); ctx.lineTo(ux + u * 6.8, hy);
  ctx.fill();
  ctx.fillRect(ux + u * 0.8, hy - u * 3.1, u * 0.4, u);
  ctx.fillStyle = accent; ctx.globalAlpha = 0.9;
  ctx.fillRect(ux - u * 1.3, hy - u * 1.1, u * 0.6, u * 0.6); ctx.fillRect(ux - u * 0.4, hy - u * 1.1, u * 0.6, u * 0.6);
  for (i = 0; i < 4; i++) {
    ctx.globalAlpha = 0.4 - i * 0.09;
    ctx.fillRect(ux - u * 1.3 + Math.sin(S.time * 2 + i * 2) * u * 0.12, hy + u * (0.5 + i * 0.4), u * 1.5, u * 0.16);
  }
  ctx.globalAlpha = 1;

  // The bolt and its reflection.
  if (S.boltI > 0.01 && segN) {
    var bx = S.boltX * w, bh = hy * 0.82, bw = Math.min(bh, w * 0.4);
    for (k = 0; k < 3; k++) {
      ctx.strokeStyle = k === 2 ? '#ffffff' : accent;
      for (i = 0; i < segN; i++) {
        var o = i * 8;
        ctx.globalAlpha = Math.min(1, S.boltI) * seg[o + 5] * (k === 0 ? 0.10 : k === 1 ? 0.35 : 1);
        ctx.lineWidth = seg[o + 4] * (k === 0 ? 16 : k === 1 ? 6 : 2.2);
        ctx.beginPath(); ctx.moveTo(bx + seg[o] * bw, hy - seg[o + 1] * bh); ctx.lineTo(bx + seg[o + 2] * bw, hy - seg[o + 3] * bh); ctx.stroke();
      }
    }
    ctx.lineWidth = Math.max(1, h * 0.006); ctx.strokeStyle = accent;
    for (i = 0; i < 16; i++) {                       // broken glitter on the water
      var gy = hy + (h - hy) * (i + 0.5) / 16, gw = w * (0.004 + 0.012 * (i / 16)) * (1.4 + Math.sin(i * 5.1 + S.time * 9)), gx = bx + Math.sin(i * 2.7 + S.time * 5) * w * 0.006;
      ctx.globalAlpha = Math.min(0.8, S.boltI) * (1 - i / 17);
      ctx.beginPath(); ctx.moveTo(gx - gw, gy); ctx.lineTo(gx + gw, gy); ctx.stroke();
    }
  }

  // Rain: emission by elapsed time. z is 0 far .. 1 near.
  D2.due += dt * (40 + S.density * 560 + S.drizzle * 80);
  while (D2.due >= 1) {
    D2.due -= 1; i = D2.next; D2.next = (i + 1) % D2.n;
    D2.x[i] = Math.random() * 1.4 - 0.3; D2.y[i] = -0.05; D2.z[i] = Math.random() * Math.random(); D2.on[i] = 1;
  }
  ctx.strokeStyle = accent2;
  for (i = 0; i < D2.n; i++) {
    if (!D2.on[i]) continue;
    var z = D2.z[i], v = 0.9 + z * 1.3, ground = (hy + (h - hy) * (0.04 + z * 0.96)) / h, sl = S.wind * h / w;
    D2.y[i] += v * dt; D2.x[i] += v * sl * dt;
    if (D2.y[i] >= ground) {
      D2.on[i] = 0; k = R2.next; R2.next = (k + 1) % R2.n;
      R2.x[k] = D2.x[i]; R2.z[k] = z; R2.t[k] = 0; continue;
    }
    var len = 0.02 + z * 0.075;
    ctx.globalAlpha = 0.22 + z * 0.5; ctx.lineWidth = 0.7 + z * 1.5;
    ctx.beginPath(); ctx.moveTo(D2.x[i] * w, D2.y[i] * h); ctx.lineTo((D2.x[i] - len * sl) * w, (D2.y[i] - len) * h); ctx.stroke();
  }
  ctx.strokeStyle = accent; ctx.lineWidth = 1;
  for (i = 0; i < R2.n; i++) {
    if (R2.t[i] > 1.1) continue;
    R2.t[i] += dt;
    var a = 1 - R2.t[i] / 1.1, rr = (0.15 + R2.t[i]) * h * (0.02 + R2.z[i] * 0.16);
    if (a <= 0) continue;
    ctx.globalAlpha = a * Math.min(1, 0.5 + kick.pulse * 0.8);
    ctx.beginPath(); ctx.ellipse(R2.x[i] * w, hy + (h - hy) * (0.04 + R2.z[i] * 0.96), rr, rr * 0.2, 0, 0, Math.PI * 2); ctx.stroke();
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
