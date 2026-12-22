// Neon city 2.1 — a living, frequency-lit harbour. Original procedural architecture.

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

//// KIT:camera
// A perspective camera with orbit, dolly and fit helpers. Needs: math.
//   var cam = camNew(35, 0.1, 100);            // vertical fov in degrees
//   camOrbit(cam, yaw, pitch, distance);       // around cam.target
//   camUpdate(cam, glW / glH);                 // fills view, proj, viewProj, invViewProj
// Tiles are usually 3:1 strips and sometimes tall, so never hard-code the
// distance: camFit() returns the distance at which a box of half-size
// (halfW, halfH) around the target fills the frame at ANY aspect ratio.
function camNew(fovYDeg, near, far) {
  return {
    fov: fovYDeg * Math.PI / 180, near: near, far: far, aspect: 1,
    eye: new Float32Array([0, 0, 5]), target: new Float32Array(3), up: new Float32Array([0, 1, 0]),
    view: m4(), proj: m4(), viewProj: m4(), invViewProj: m4()
  };
}
function camOrbit(cam, yaw, pitch, dist) {
  var cp = Math.cos(pitch);
  cam.eye[0] = cam.target[0] + Math.sin(yaw) * cp * dist;
  cam.eye[1] = cam.target[1] + Math.sin(pitch) * dist;
  cam.eye[2] = cam.target[2] + Math.cos(yaw) * cp * dist;
  return cam;
}
// Move the eye along its view direction: k > 0 goes closer, k < 0 backs off.
function camDolly(cam, k) {
  for (var i = 0; i < 3; i++) cam.eye[i] += (cam.target[i] - cam.eye[i]) * k;
  return cam;
}
function camFit(cam, halfW, halfH, aspect) {
  var t = Math.tan(cam.fov / 2);
  return Math.max(halfH / t, halfW / (t * Math.max(aspect, 0.01)));
}
function camUpdate(cam, aspect) {
  cam.aspect = aspect;
  m4Perspective(cam.proj, cam.fov, aspect, cam.near, cam.far);
  m4LookAt(cam.view, cam.eye, cam.target, cam.up);
  m4Mul(cam.viewProj, cam.proj, cam.view);
  m4Invert(cam.invViewProj, cam.viewProj);
  return cam;
}
// World-space ray through a pixel, for ray-marched scenes and backgrounds:
//   in the vertex shader of a full-screen pass (needs uniform mat4 uInvViewProj):
//     vec4 a = uInvViewProj * vec4(vUv * 2.0 - 1.0, -1.0, 1.0);
//     vec4 b = uInvViewProj * vec4(vUv * 2.0 - 1.0,  1.0, 1.0);
//     vRay = b.xyz / b.w - a.xyz / a.w;        // normalize() it in the fragment shader
var GLSL_RAY_VS = [
  '#version 300 es',
  'uniform mat4 uInvViewProj;',
  'out vec2 vUv;',
  'out vec3 vRay;',
  'void main(){',
  '  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));',
  '  vUv = p;',
  '  vec2 c = p * 2.0 - 1.0;',
  '  vec4 a = uInvViewProj * vec4(c, -1.0, 1.0);',
  '  vec4 b = uInvViewProj * vec4(c, 1.0, 1.0);',
  '  vRay = b.xyz / b.w - a.xyz / a.w;',
  '  gl_Position = vec4(c, 1.0, 1.0);',
  '}'
].join('\n');
//// /KIT:camera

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

//// KIT:mesh
function meshMake(P, N, U, I) {
  return {
    pos: new Float32Array(P), nrm: new Float32Array(N), uv: U ? new Float32Array(U) : null,
    idx: I ? (P.length / 3 > 65535 ? new Uint32Array(I) : new Uint16Array(I)) : null, bary: null
  };
}

function meshBox(sx, sy, sz) {
  var P = [], N = [], U = [], I = [], hx = sx / 2, hy = sy / 2, hz = sz / 2;
  // per face: normal, then the two in-plane axes (u x v = normal)
  var F = [[1, 0, 0, 0, 0, -1, 0, 1, 0], [-1, 0, 0, 0, 0, 1, 0, 1, 0], [0, 1, 0, 1, 0, 0, 0, 0, -1],
           [0, -1, 0, 1, 0, 0, 0, 0, 1], [0, 0, 1, 1, 0, 0, 0, 1, 0], [0, 0, -1, -1, 0, 0, 0, 1, 0]];
  for (var f = 0; f < 6; f++) {
    var a = F[f], b = P.length / 3;
    for (var k = 0; k < 4; k++) {
      var su = (k === 1 || k === 2) ? 1 : -1, sv = k >= 2 ? 1 : -1;
      P.push((a[0] + a[3] * su + a[6] * sv) * hx, (a[1] + a[4] * su + a[7] * sv) * hy, (a[2] + a[5] * su + a[8] * sv) * hz);
      N.push(a[0], a[1], a[2]);
      U.push(su * 0.5 + 0.5, sv * 0.5 + 0.5);
    }
    I.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  return meshMake(P, N, U, I);
}

//// /KIT:mesh

// ── CITY: deterministic architecture, shared audio and renderers ────────────
var T = 0, travel = 0, chase = 0, reduced = false, bins24 = new Float32Array(24);
var bassEnv = envNew(.045,.38), midEnv = envNew(.06,.4), highEnv = envNew(.035,.25), levelEnv = envNew(.2,.8);
var kick = beatNew(.22), snare = beatNew(.23), hat = beatNew(.18), sweepAge = 9;
function localBass(bins,K) {
  var bassN = Math.max(1,Math.floor(K*.338)), sum=0;
  for(var i=0;i<bassN;i++) sum += bins[i] || 0;
  return sum/bassN;
}
function stepAudio(f,dt) {
  var b=viz.bins(24), i, x;
  reduced=!!f.reducedMotion; T+=dt; if(!reduced) travel+=dt;
  for(i=0;i<24;i++) { x=b[i]||0; bins24[i]+=(x-bins24[i])*expK(dt,x>bins24[i]?(reduced?.22:.03):.35); }
  envStep(bassEnv,localBass(b,24),dt);
  envStep(midEnv,f.bands?f.bands.mid:0,dt); envStep(highEnv,f.bands?f.bands.treble:0,dt);
  envStep(levelEnv,f.level||0,dt);
  if(!reduced) chase+=dt*(.28+midEnv.v*2.8);
  beatStep(kick,f.onset?f.onset.kick:0,dt,.3); beatStep(snare,f.onset?f.onset.snare:0,dt,.35); beatStep(hat,f.onset?f.onset.hat:0,dt,.18);
  sweepAge+=dt; if(kick.hit&&!reduced) sweepAge=0;
}
var citySeed=91873;
function rnd(){ citySeed^=citySeed<<13;citySeed^=citySeed>>>17;citySeed^=citySeed<<5;return (citySeed>>>0)/4294967296; }
var parts=[], towers=[];
function box(x,y,z,w,h,d,seed,bin,type,yaw,row){parts.push(x,y,z,seed,w,h,d,bin,type,yaw,row,0);}
(function buildCity(){
  for(var row=2;row>=0;row--) for(var i=0;i<70;i++) {
    var x=(i-34.5)*4.9+(rnd()-.5)*1.9+(row-1)*1.6,z=4-row*13+(rnd()-.5)*3;
    var w=2.2+rnd()*1.6,d=2.3+rnd()*2.3,h=5+rnd()*12;
    h += 7*Math.exp(-Math.pow((x+12)/16,2))+4*Math.exp(-Math.pow((x-31)/12,2));
    if(row===0) h*=.74;
    var s=rnd(), yaw=.20+(rnd()-.5)*.6, bin=Math.max(0,Math.min(23,Math.floor((i-16)/38*24))), style=Math.floor(rnd()*5);
    if(row===1&&i===33){h=29;w=4;d=4;style=2;}
    towers.push({x:x,z:z,w:w,h:h,d:d,seed:s,bin:bin,row:row});
    box(x,h/2,z,w,h,d,s,bin,0,yaw,row);
    // Terraced crowns, projecting cornices, and roof machinery.
    var top=h;
    if(style===0||style===2){
      var ch=style===2?3.2:1.7;
      box(x,top+ch/2,z,w*.73,ch,d*.73,s,bin,0,yaw,row);top+=ch;
      box(x,top,z,w*.77,.12,d*.77,s,bin,1,yaw,row);
      if(style===2){box(x,top+1.1,z,w*.42,2.2,d*.42,s,bin,0,yaw,row);top+=2.2;}
    }
    box(x,top+.08,z,w*(style===2?.47:1.03),.10,d*(style===2?.47:1.03),s,bin,style===1?4:1,yaw,row);
    if(style===3){box(x,top+1.2,z,w*.72,2.4,d*.72,s,bin,5,yaw,row);top+=2.4;}
    box(x+.4,top+.28,z-.3,w*.29,.5,d*.3,s,bin,4,yaw,row);
    if(style===2||style===3){
      var mast=1.2+rnd()*2.3;
      box(x,top+mast*.5,z,.075,mast,.075,s,bin,4,0,row);
      box(x,top+mast,z,.15,.15,.15,s,bin,3,0,row);
    }
    if(row===0 && i%3===1){
      box(x+w*.31,h*.66,z+d*.52,.19,h*.31,.12,s,bin,2,yaw,row);
      box(x-w*.19,h*.2,z+d*.52,w*.5,.3,.12,s+.1,bin,2,yaw,row);
    }
    if(style===1){
      for(var k=1;k<4;k++)box(x,h*k/4,z,w*1.015,.09,d*1.015,s,bin,4,yaw,row);
    }
  }
  // Nearest row first, so the rows behind it are rejected before shading. Rows
  // never touch (over 3 units apart), and order inside a row is unchanged.
  var sorted=[];
  for(row=0;row<3;row++)for(i=0;i<parts.length;i+=12)if(parts[i+10]===row)for(k=0;k<12;k++)sorted.push(parts[i+k]);
  parts=sorted;
  // A long inhabited waterfront: masonry, railing, lamps and low warehouses.
  box(0,-.6,-10,400,1.2,43,.2,0,4,0,0);
  box(0,-.55,10,400,1.1,3,.2,0,4,0,0);
  box(0,.09,11.4,400,.08,.08,.2,0,4,0,0);
  for(var i=0;i<176;i++){
    var x=(i-87.5)*2.25;
    box(x,.48,11.4,.045,.8,.045,.4,i%24,4,0,0);
    if(i%3===0){box(x,1.4,10.9,.07,2.8,.07,.2,i%24,4,0,0);box(x,2.8,10.9,.26,.14,.26,.6,i%24,3,0,0);}
  }
  // Small passenger ferry: hull, deck, wheelhouse, rail and cabin windows.
  box(-21,.25,35,5.7,.55,1.65,.2,7,8,.06,0);
  box(-21,.6,35,5.1,.13,1.55,.2,7,6,.06,0);
  box(-21,.98,35,3.8,.65,1.16,.2,7,6,.06,0);
  box(-21,1.33,35,4.1,.09,1.35,.2,7,6,.06,0);
  box(-19.7,1.65,35,1.0,.55,.9,.2,7,6,.06,0);
  for(var q=0;q<9;q++)box(-22.55+q*.4,1.02,35.61,.25,.3,.025,.6,7,7,.06,0);
  box(-19.7,1.7,35.49,.65,.24,.03,.6,7,7,.06,0);
  box(-21.5,1.9,35,.05,1.1,.05,.2,7,6,0,0);
  for(var q=0;q<11;q++){box(-23.2+q*.44,.79,35.74,.025,.34,.025,.2,7,6,0,0);}
  box(-21,.95,35.74,4.9,.025,.025,.2,7,6,0,0);
  box(-21.5,2.46,35,.1,.1,.1,.6,7,7,0,0);
})();
var instanceData=new Float32Array(parts);var instanceCount=parts.length/12;parts=null;
var CITY_VS=`#version 300 es
precision highp float;
layout(location=0)in vec3 aPos;layout(location=1)in vec3 aNormal;layout(location=2)in vec2 aUv;
layout(location=4)in vec4 aP;layout(location=5)in vec4 aS;layout(location=6)in vec4 aD;
uniform mat4 uVP;uniform float uMirror;uniform float uTravel;uniform float uBass;
out vec3 vPos;out vec3 vN;out vec2 vUv;flat out vec4 vInfo;flat out vec3 vSize;
void main(){
 float c=cos(aD.y),s=sin(aD.y);mat3 r=mat3(c,0.,-s,0.,1.,0.,s,0.,c);
 vec3 model=aPos*aS.xyz;if(aD.x>4.5&&aD.x<5.5)model.xz*=.52-aPos.y*.86;
 if(aD.x>7.5){model.x*=.85+aPos.y*.3;model.z*=.8+aPos.y*.4;}
 vec3 p=r*model+aP.xyz;
 if(aD.x>5.5){p.x+=sin(uTravel*.025)*18.;p.y+=sin(uTravel*.8)*.065+uBass*.05;}
 vPos=p;vN=r*aNormal;vUv=aUv;
 vInfo=vec4(aP.w,aS.w,aD.x,aD.z);vSize=aS.xyz;p.y*=uMirror;
 gl_Position=uVP*vec4(p,1.);
}`;
var HASH_GLSL=`
float hash(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
float noise2(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+1.),f.x),f.y);}
`;
var CITY_FS=`#version 300 es
precision highp float;
in vec3 vPos;in vec3 vN;in vec2 vUv;flat in vec4 vInfo;flat in vec3 vSize;
uniform vec3 uA,uB;uniform float uBins[24];uniform vec4 uAudio;uniform vec4 uBeat;uniform float uTime,uChase,uMotion;
out vec4 o;
`+HASH_GLSL+`
void main(){
 float seed=vInfo.x,en=uBins[int(vInfo.y)],type=vInfo.z,depth=vInfo.w;
 // Preserve the bin gate, but lift the floor-fill response above the analyser's idle floor.
 float fillEnergy=clamp(en+sqrt(max(0.,en-.045))*.23,0.,1.);
 vec3 tint=mix(uA,uB,step(.51,seed)*.73);
 vec3 neon=pow(tint/max(max(tint.r,tint.g),max(tint.b,.001)),vec3(1.6));
 vec3 moon=mix(uB,vec3(1),.55);
 vec3 col=mix(uA,uB,.65)*.012+moon*(.013+.022*max(0.,dot(vN,normalize(vec3(.6,1,.4)))));
 col*=.65+.35*smoothstep(0.,6.,vPos.y);
 if(type<.5){
   float side=step(.5,abs(vN.x));
   vec2 grid=vec2(mix(vSize.x,vSize.z,side)*2.35,vSize.y*2.05);
   vec2 p=vUv*floor(max(grid,vec2(1)));vec2 cell=floor(p);vec2 f=fract(p);
   vec2 aa=max(fwidth(p)*.7,vec2(.015));
   vec2 win=smoothstep(vec2(.16)-aa,vec2(.16)+aa,f)*(1.-smoothstep(vec2(.67)-aa,vec2(.67)+aa,f));
   float mask=mix(win.x*win.y,.26,smoothstep(.65,1.8,max(aa.x,aa.y)))*(1.-step(.5,abs(vN.y)));
   float h=hash(cell+seed*97.);
   float occupied=step(.84,h);
   float floorFill=1.-smoothstep(fillEnergy*1.55+.02,fillEnergy*1.55+.15,vUv.y);
   float music=smoothstep(h*.6-.025,h*.6+.025,en)*floorFill;
   music*=.22+.78*hash(cell*1.73+seed*54.);
   music*=mix(.3,1.,step(.12,hash(vec2(cell.y,seed*71.))));
   float idle=occupied*(.16+sqrt(uAudio.w)*.30+.03*sin(uTime*.17+seed*77.));
   vec3 room=mix(moon,vec3(1.,.78,.49),.5+seed*.3);
   vec3 windowTint=mix(tint,room,step(.86,hash(cell+seed*41.))*.64);
   float faceLight=.58+.42*max(0.,vN.z);
   col+=mask*(room*idle+windowTint*music*(.65+en*1.8+uAudio.w*.3))*faceLight;
   // Recessed glass bands and narrow structural ribs remain visible in the dark.
   col+=moon*.012*pow(max(0.,sin(vUv.x*9.+seed*8.)),8.)*(1.-abs(vN.y));
   float rib=(1.-smoothstep(.022,.045,min(f.x,1.-f.x)))*.008;
   col+=moon*rib;
   // A narrow HDR band lights concrete AND glass; it does not disappear into occupied rooms.
   float sweep=exp(-pow((vPos.y-uBeat.x*90.)/1.35,2.))*min(1.,uBeat.y*1.9);
   col+=neon*sweep*3.8*exp(-depth*.8)*(.72+.28*max(0.,vN.z));
 }else if(type<1.5){
   float flash=min(1.,uBeat.y*1.9)*exp(-uBeat.x/.30);
   col=neon*(.1+en*.9+flash*2.8*exp(-depth*.9));
 }
 else if(type<2.5){
   float along=vSize.y>vSize.x?vUv.y:vUv.x;
   float bars=smoothstep(.18,.27,fract(along*7.-uChase+seed*4.));
   float head=pow(.5+.5*sin(along*6.283-uChase*3.14+seed*9.),6.);
   col=neon*(.5+uAudio.y*2.3)*( .12+.65*bars+head)*(1.-uBeat.z*.6);
 }else if(type<3.5){
   if(vPos.y>4.){
     float blink=mix(.22,.22+1.8*pow(max(0.,cos(uTime*2.1+seed*9.)),16.)+uBeat.w*6.,uMotion);
     // Aviation red is a functional warning light, distinct from theme-coloured architecture.
     col=vec3(1.,.025,.008)*blink;
   }else col=mix(tint,vec3(1.,.68,.32),.25)*(2.+uAudio.w*.5);
 }else if(type>7.5){col=moon*(.017+.012*max(0.,vN.y));}
 else if(type>6.5){col=mix(uA,vec3(1.,.76,.42),.65)*(1.1+uAudio.y*.8);}
 else if(type>5.5){col=moon*(.055+.05*max(0.,vN.y));}
 else if(type>4.5){vec3 n=normalize(cross(dFdx(vPos),dFdy(vPos)));col=moon*(.05+.06*abs(n.x));}
 else{
   col*=.65;
   float lampX=mod(vPos.x+87.5*2.25+3.375,6.75)-3.375;
   float pool=exp(-lampX*lampX*.8-pow((vPos.z-10.9)*.6,2.));
   col+=mix(tint,vec3(1.,.68,.32),.25)*pool*.18*step(.5,vN.y);
 }
 float bank=exp(-pow((vPos.y-2.5-depth*1.1)/4.3,2.));
 float fog=1.-exp(-(.035+depth*.55+bank*depth*.12));
 vec3 fogCol=mix(uA,uB,.6)*(.16+uAudio.w*.065+bank*(.08+uAudio.x*.14));
 col=mix(col,fogCol,fog);
 col+=uA*(.012+uAudio.w*.025)*exp(-max(0.,vPos.y)*.3)*(1.+uAudio.x);
 o=vec4(col,1.);
}`;
var SKY_FS=`#version 300 es
precision highp float;
in vec2 vUv;out vec4 o;
uniform vec3 uA,uB;uniform vec4 uAudio;uniform vec4 uScene;
`+HASH_GLSL+`
void main(){
 float time=uScene.x,aspect=uScene.y,shore=uScene.z;
 vec2 uv=vUv;if(uScene.w<0.)uv.y=2.*shore-uv.y;
 float horizon=exp(-pow((uv.y-shore-.05)/.22,2.));
 vec3 col=mix(uA,uB,.7)*(.012+horizon*(.16+uAudio.w*.08+uAudio.x*.045));
 vec2 cloud=vec2(uv.x*4.+time*.003,uv.y*9.);
 float n=noise2(cloud)+.5*noise2(cloud*2.07)+.25*noise2(cloud*4.1);
 col+=mix(uA,uB,.5)*smoothstep(.62,1.3,n)*exp(-pow((uv.y-.56)/.16,2.))*(.026+uAudio.w*.08);
 vec2 starUV=uv*vec2(aspect,1.)*230.;vec2 sf=fract(starUV)-.5;
 float star=step(.9965,hash(floor(starUV)))*exp(-dot(sf,sf)*100.)*smoothstep(.52,.9,uv.y);
 col+=mix(uB,vec3(1),.6)*star*.55;
 vec2 m=(uv-vec2(.76,.77))*vec2(aspect,1.);
 float radius=.071*(1.+uAudio.x*.065),r=length(m)/radius;
 col+=mix(uB,vec3(1),.25)*exp(-r*r*.53)*(.08+uAudio.x*.12);
 float disk=1.-smoothstep(.99,1.01,r);
 if(r<1.01){
   vec2 p=m/radius;vec3 norm=vec3(p,sqrt(max(0.,1.-dot(p,p))));
   float terrain=noise2(p*5.)*.45+noise2(p*13.)*.3+noise2(p*31.)*.15;
   float mare=smoothstep(.38,.69,terrain);
   float light=.3+.7*max(0.,dot(norm,normalize(vec3(-.45,.35,1.))));
   vec3 lunar=mix(uB,vec3(1),.75)*light*(.64+mare*.4);
   col=mix(col,lunar,disk);
 }
 o=vec4(col,1.);
}`;
// Prefilter fine window grids before stretching them into continuous water streaks.
var REFLECTION_FS=`#version 300 es
precision highp float;
in vec2 vUv;out vec4 o;uniform sampler2D uSource;uniform vec2 uTexel;
void main(){
 vec3 c=vec3(0.);
 for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){
   float weight=(x==0?2.:1.)*(y==0?2.:1.);
   c+=texture(uSource,vUv+vec2(x,y)*uTexel*1.3).rgb*weight;
 }
 o=vec4(c/16.,1.);
}`;
var WATER_FS=`#version 300 es
precision highp float;
in vec2 vUv;out vec4 o;
uniform sampler2D uReflection;uniform vec3 uA,uB;uniform vec4 uAudio;uniform vec4 uScene;uniform float uSnare;
`+HASH_GLSL+`
void main(){
 float shore=uScene.z;if(vUv.y>shore)discard;
 float dep=clamp((shore-vUv.y)/shore,0.,1.),t=uScene.x;
 // One coherent displacement, then a vertical soft kernel: no lateral duplicate images.
 float swell=noise2(vec2(vUv.x*8.+t*.035,vUv.y*18.-t*.17))-.5;
 float wavelets=noise2(vec2(vUv.x*18.-t*.08,vUv.y*175.+t*.65));
 vec2 uv=vec2(vUv.x,shore-(shore-vUv.y)*.78);
 uv.x+=swell*(.0015+dep*.007)*(1.+uAudio.x*.55);
 uv.y+=swell*.0015*dep;
 float blur=.001+dep*dep*.038;
 vec3 reflected=vec3(0.);
 float weights=0.;
 for(int tap=-4;tap<=4;tap++){
   float q=float(tap)*.5,weight=exp(-q*q*.65);
   reflected+=texture(uReflection,vec2(uv.x,min(shore-.001,uv.y+q*blur))).rgb*weight;
   weights+=weight;
 }
 reflected/=weights;
 float broken=.42+.58*smoothstep(.17,.83,wavelets);
 vec3 col=mix(uA,uB,.65)*(.014+.016*(1.-dep));
 col+=reflected*(.73-dep*.32)*broken;
 col+=mix(uA,uB,.3)*pow(wavelets,10.)*.013*(1.+uAudio.z*2.)*dep;
 float ripple=pow(.5+.5*sin(dep*83.-t*7.),20.)*exp(-dep*4.);
 col+=uA*ripple*uSnare*.035;
 o=vec4(col,1.);
}`;
var G=null,builtGen=-1,glFailed=false,cam=camNew(36,.1,300),gov=govNew({budgetMs:7});
var POST={exposure:1.15,bloom:.64,threshold:.62,knee:.45,radius:1,vignette:.32,grain:.018,aberration:0,saturation:1.06,time:0};
var sceneA=new Float32Array(3),sceneB=new Float32Array(3);
var fallbackA='',fallbackB='';
function sceneColours(theme){
 colTheme(theme);
 if(!colT.changed&&fallbackA)return;
 sceneA.set(colT.accent);sceneB.set(colT.accent2);colLift(sceneA,.27);colLift(sceneB,.27);
 fallbackA='rgb('+Math.round(Math.pow(Math.min(1,sceneA[0]),1/2.2)*255)+','+Math.round(Math.pow(Math.min(1,sceneA[1]),1/2.2)*255)+','+Math.round(Math.pow(Math.min(1,sceneA[2]),1/2.2)*255)+')';
 fallbackB='rgb('+Math.round(Math.pow(Math.min(1,sceneB[0]),1/2.2)*255)+','+Math.round(Math.pow(Math.min(1,sceneB[1]),1/2.2)*255)+','+Math.round(Math.pow(Math.min(1,sceneB[2]),1/2.2)*255)+')';
}
function buildGL(){
 postInit({samples:4,levels:4});
 var g={city:glProgram(CITY_VS,CITY_FS,'city architecture'),sky:glProgram(GLSL_FULLSCREEN_VS,SKY_FS,'city sky'),water:glProgram(GLSL_FULLSCREEN_VS,WATER_FS,'city water'),soften:glProgram(GLSL_FULLSCREEN_VS,REFLECTION_FS,'city reflected light'),mesh:glMesh(meshBox(1,1,1)),reflection:rtNew({depth:true}),softReflection:rtNew()};
 glInstances(g.mesh,instanceData,[[4,4],[5,4],[6,4]],12);
 return g;
}
function uniforms(p,shore,mirror){
 var u=p.u;gl.useProgram(p.prog);
 gl.uniform3fv(u.uA,sceneA);gl.uniform3fv(u.uB,sceneB);
 gl.uniform4f(u.uAudio,bassEnv.v,midEnv.v,highEnv.v,levelEnv.v);
 gl.uniform4f(u.uScene,travel,glW/glH,shore,mirror);
 return u;
}
function drawCity(mirror,shore){
 gl.enable(gl.DEPTH_TEST);gl.depthFunc(gl.LEQUAL);gl.depthMask(true);gl.disable(gl.CULL_FACE);
 var u=uniforms(G.city,shore,mirror);
 gl.uniformMatrix4fv(u.uVP,false,cam.viewProj);gl.uniform1f(u.uMirror,mirror);gl.uniform1f(u.uTravel,travel);gl.uniform1f(u.uBass,bassEnv.v);
 gl.uniform1fv(u.uBins,bins24);gl.uniform1f(u.uTime,T);
 gl.uniform1f(u.uChase,chase);gl.uniform1f(u.uMotion,reduced?0:1);
 gl.uniform4f(u.uBeat,sweepAge,reduced?0:kick.strength,reduced?0:snare.pulse,reduced?0:hat.pulse);
 glDraw(G.mesh,instanceCount);
}
// Sky and water go last at far depth, only where no building covers them.
function backdrop(on){gl.depthMask(!on);if(on)gl.depthRange(1,1);else gl.depthRange(0,1);}
function drawGL(f,dt){
 if(builtGen!==glGen){try{G=buildGL();builtGen=glGen;}catch(e){if(gl.isContextLost())return;glFailed=true;console.error('city: '+e.message);return;}}
 sceneColours(f.theme);govBegin(gov);
 var scale=Math.min(1,1440/glH)*gov.scale;
 postSamples(gov.level>1?0:4);postResize(Math.round(glW*scale),Math.round(glH*scale));
 rtResize(G.reflection,Math.round(post.scene.w*.5),Math.round(post.scene.h*.5));
 rtResize(G.softReflection,Math.round(post.scene.w*.25),Math.round(post.scene.h*.25));
 var aspect=glW/glH;
 cam.eye[0]=7+Math.sin(travel*.023)*3;cam.eye[1]=8;cam.eye[2]=96;
 cam.target[0]=cam.eye[0];cam.target[1]=8;cam.target[2]=0;camUpdate(cam,aspect);
 var m=cam.viewProj,shore=.5+.5*(m[9]*11.5+m[13])/(m[11]*11.5+m[15]);
 gl.disable(gl.BLEND);gl.disable(gl.CULL_FACE);gl.depthMask(true);
 rtBind(G.reflection);gl.clearDepth(1);gl.clear(gl.DEPTH_BUFFER_BIT);
 drawCity(-1,shore);backdrop(true);uniforms(G.sky,shore,-1);glDrawFullscreen();backdrop(false);
 rtBind(G.softReflection);gl.disable(gl.DEPTH_TEST);gl.useProgram(G.soften.prog);
 glBindTex(0,G.reflection.tex);gl.uniform1i(G.soften.u.uSource,0);gl.uniform2f(G.soften.u.uTexel,1/G.reflection.w,1/G.reflection.h);glDrawFullscreen();
 postBegin();gl.clear(gl.DEPTH_BUFFER_BIT);
 drawCity(1,shore);backdrop(true);
 // The opaque water replaces every sky pixel below the shore: skip those rows (two spare).
 var skyRow=Math.max(0,Math.min(post.scene.h,Math.floor(shore*post.scene.h)-2));
 gl.enable(gl.SCISSOR_TEST);gl.scissor(0,skyRow,post.scene.w,post.scene.h-skyRow);
 uniforms(G.sky,shore,1);glDrawFullscreen();gl.disable(gl.SCISSOR_TEST);
 var u=uniforms(G.water,shore,1);glBindTex(0,G.softReflection.tex);gl.uniform1i(u.uReflection,0);gl.uniform1f(u.uSnare,reduced?0:snare.pulse);glDrawFullscreen();backdrop(false);
 POST.time=T;postEnd(POST);govEnd(gov,dt);
}
// A stable layered harbour is also available without a GPU. Geometry is in CSS pixels.
function draw2d(f){
 var c=fallbackCtx(f),w=f.size.width,h=f.size.height;if(!c||!(w>0&&h>0))return;
 sceneColours(f.theme);var a=fallbackA,b=fallbackB;
 var base=h*.69,unit=h/48,i,j,k;
 c.globalAlpha=1;var sky=c.createLinearGradient(0,0,0,h);sky.addColorStop(0,'#06080e');sky.addColorStop(1,b);c.fillStyle=sky;c.fillRect(0,0,w,h);
 c.fillStyle='#070b13';c.globalAlpha=.83;c.fillRect(0,0,w,h);c.globalAlpha=1;
 var mx=w*.76,my=h*.23,mr=h*.071*(1+bassEnv.v*.065);
 var halo=c.createRadialGradient(mx,my,0,mx,my,mr*2.7);halo.addColorStop(0,b);halo.addColorStop(1,'transparent');c.fillStyle=halo;c.globalAlpha=.35;c.beginPath();c.arc(mx,my,mr*2.7,0,Math.PI*2);c.fill();
 c.globalAlpha=.85;c.fillStyle=b;c.beginPath();c.arc(mx,my,mr,0,Math.PI*2);c.fill();c.globalAlpha=1;
 var sea=c.createLinearGradient(0,base,0,h);sea.addColorStop(0,'#080e18');sea.addColorStop(1,'#03070c');c.fillStyle=sea;c.fillRect(0,base,w,h-base);
 for(i=0;i<towers.length;i++){
   var t=towers[i],pers=1-t.row*.11,x=w*.5+(t.x-3)*unit*pers,bw=t.w*unit*pers,bh=t.h*unit*pers,by=base-t.row*unit*.5,en=bins24[t.bin];
   if(x+bw<0||x>w)continue;
   c.globalAlpha=1;c.fillStyle=t.row===2?'#18212c':t.row===1?'#101821':'#080e15';c.fillRect(x-bw/2,by-bh,bw,bh);
   c.fillStyle=b;c.globalAlpha=.09;c.fillRect(x+bw*.28,by-bh,bw*.22,bh);
   c.fillStyle=b;c.globalAlpha=t.row*.11;c.fillRect(x-bw/2,by-bh,bw,bh);
   c.fillStyle=a;c.globalAlpha=Math.min(1,.16+en*.65+(reduced?0:kick.strength*Math.exp(-sweepAge/.3)));c.fillRect(x-bw/2,by-bh,bw,1);
   var rows=Math.floor(t.h*1.1),cols=Math.max(2,Math.floor(t.w*1.7));
   for(j=0;j<rows;j++)for(k=0;k<cols;k++){
     var seed=(Math.sin(i*37+j*17+k*97)*43758.5453)%1;seed-=Math.floor(seed);
     var fillEnergy=Math.min(1,en+Math.sqrt(Math.max(0,en-.045))*.23);
     var music=en>seed*.6 && j/rows<fillEnergy*1.55+.03;
     // Always issue the same draw calls: only light intensity changes.
     c.globalAlpha=(music?.5+en*.45:seed>.84?.22+Math.sqrt(levelEnv.v)*.3:.015)*(1-t.row*.18);c.fillStyle=music?a:'#e9cba1';
     c.fillRect(x-bw*.41+k*bw*.83/cols,by-3-j*(bh-4)/rows,Math.max(.7,bw/cols*.43),Math.max(.9,bh/rows*.43));
   }
   var sweepY=by-sweepAge*90*unit*pers;
   c.globalAlpha=reduced?0:Math.min(1,kick.strength*1.9)*Math.exp(-t.row*.8);
   c.fillStyle=a;c.fillRect(x-bw/2,Math.max(by-bh,sweepY-unit),bw,Math.max(0,Math.min(by,sweepY+unit)-Math.max(by-bh,sweepY-unit)));
   c.fillStyle=a;
   for(j=0;j<22;j++){
     c.globalAlpha=(.06+en*.18)*Math.pow(1-j/22,2)*(.4+.6*Math.pow(Math.sin(i*1.7+j*2.1),2));
     c.fillRect(x-bw*.4+Math.sin(travel*.7+j*.8+i)*j*.25,base+(j+t.seed)*h*.014,bw*(.5+.5*Math.pow(Math.sin(i+j),2)),Math.max(.8,(1-j/22)*h*.004));
   }
 }
 c.globalAlpha=.9;c.fillStyle='#080d13';c.fillRect(0,base-1,w,4);
 c.fillStyle=a;c.globalAlpha=.5;for(i=0;i<60;i++)c.fillRect(i*w/60,base-2,1.5,1.5);
 c.globalAlpha=1;
}
viz.on('frame',function(f){
 if(!f||!f.size)return;var dt=f.dt;if(!(dt>0))dt=1/60;else if(dt>.25)dt=.25;
 stepAudio(f,dt);if(!(f.size.width>0&&f.size.height>0))return;
 if(gl&&!glFailed){if(glFrame())drawGL(f,dt);if(!glFailed)return;}draw2d(f);
});
