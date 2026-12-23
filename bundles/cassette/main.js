// Cassette 2.0 — precision tape transport. Procedural geometry; no external assets.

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

//// KIT:mesh (meshMake and meshBox only)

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

// CASSETTE SCENE
var TAU = Math.PI * 2;
var S = { time: 0, a: 0, b: 0, rA: 1.1, rB: 1.1, reduced: false, cy: 0, wide: false, tall: false };
var bassEnv = envNew(.045,.3), levelEnv = envNew(.12,.65);
var midEnv = envNew(.3,.3), highEnv = envNew(.3,.3), snareEnv = envNew(.015,.2), hatEnv = envNew(.012,.12);
var kick = beatNew(.22), bump = springNew(3.2,.53), cam = camNew(30,.1,120);
var gov = govNew({budgetMs:7}), G=null, builtGen=-1, glFailed=false;
var POST={exposure:1.08,bloom:.32,threshold:.85,knee:.4,radius:.9,vignette:.22,grain:.009,aberration:0,saturation:1,time:0};
var model=m4(), spectrum=new Float32Array(64), labelCache={title:null,art:null,duration:null,theme:null};
var labelCanvas=null, labelCtx=null, dialCanvas=null;
var fallbackTitle='', fallbackHeadline='SIDE A', savedTitle=null, savedDuration=null;
var fallbackAccent='#a9b7b0';
var fallbackColors=['#141414','#080808','#595959','#292929','#171717','#777777','#dddddd','#333333','#aaaaaa'];
var fallbackNeutral=[.07,.025,.35,.15,.08,.45,.85,.18,.68];
function tintFallback(){
 for(var i=0;i<fallbackColors.length;i++){
  var base=fallbackNeutral[i],r=Math.round(255*(base*.88+Math.pow(colT.accent2[0],1/2.2)*.12)),g=Math.round(255*(base*.88+Math.pow(colT.accent2[1],1/2.2)*.12)),b=Math.round(255*(base*.88+Math.pow(colT.accent2[2],1/2.2)*.12));
  fallbackColors[i]='rgb('+r+','+g+','+b+')';
 }
}

function stepAudio(f,dt) {
  var b=f.bands||{}, o=f.onset||{}, p=f.playback;
  S.time+=dt; S.reduced=!!f.reducedMotion;
  // Integrate the exponential bass envelope analytically: the tape travels the
  // same distance at 15, 30 and 144 Hz, including during attack and release.
  var target=b.bass||0, tau=target>bassEnv.v?bassEnv.a:bassEnv.r;
  var bassArea=target*dt+(bassEnv.v-target)*tau*(1-Math.exp(-dt/tau));
  envStep(bassEnv,target,dt); envStep(levelEnv,f.level||0,dt);
  envStep(midEnv,Math.min(1,(b.mid||0)*4),dt);
  envStep(highEnv,Math.min(1,(b.treble||0)*4),dt);
  envStep(snareEnv,o.snare||0,dt); envStep(hatEnv,o.hat||0,dt);
  if(beatStep(kick,o.kick||0,dt,.24)&&!S.reduced) springKick(bump,kick.strength*.82);
  springStep(bump,0,dt);
  var progress=p&&p.duration>0&&isFinite(p.position)?clamp01(p.position/p.duration):.5;
  S.rA=Math.sqrt(.52*.52+(1-progress)*(1.42*1.42-.52*.52));
  S.rB=Math.sqrt(.52*.52+progress*(1.42*1.42-.52*.52));
  var travel=(.5*dt+2.6*bassArea)*(S.reduced?.18:1);
  if(!p||p.playing!==false) { S.a+=travel/S.rA; S.b+=travel/S.rB; }
  var bins=viz.bins(64), ka=expK(dt,.025),kr=expK(dt,.18);
  for(var i=0;i<64;i++) { var x=bins[i]||0; spectrum[i]+=(x-spectrum[i])*(x>spectrum[i]?ka:kr); }
  var title=f.track&&f.track.title?f.track.title:'NOW PLAYING', dur=p?p.duration:0;
  if(title!==savedTitle) { savedTitle=title; fallbackTitle=title.toUpperCase(); }
  if(dur!==savedDuration) { savedDuration=dur; fallbackHeadline=dur>0?'SIDE A · '+fmtTime(dur):'SIDE A'; }
}
function fmtTime(n) { var t=Math.floor(n); return Math.floor(t/60)+':'+('0'+t%60).slice(-2); }

// Rounded, bevelled extrusions with separately modelled sidewalls. Faces lie
// in XY; thickness is Z, towards the lens. Meshes are built once, not per frame.
function roundedMesh(w,h,d,r,bevel) {
  var P=[],N=[],U=[],I=[],segs=10,n=4*(segs+1);
  var layers=[[-d/2,bevel],[-d/2+bevel,0],[d/2-bevel,0],[d/2,bevel]];
  for(var l=0;l<4;l++) for(var q=0;q<4;q++) for(var j=0;j<=segs;j++) {
    var a=(q+j/segs)*Math.PI/2, inset=layers[l][1], rr=Math.max(.001,r-inset);
    var cx=q===0||q===3?w/2-r:-w/2+r, cy=q<2?h/2-r:-h/2+r;
    var x=cx+Math.cos(a)*rr,y=cy+Math.sin(a)*rr;
    P.push(x,y,layers[l][0]); var nz=l===0?-.707:l===3?.707:0, nr=nz===0?1:.707;
    N.push(Math.cos(a)*nr,Math.sin(a)*nr,nz); U.push(x/w+.5,y/h+.5);
  }
  for(l=0;l<3;l++) for(j=0;j<n;j++) { var v=l*n+j,k=l*n+(j+1)%n; I.push(v,k,k+n,v,k+n,v+n); }
  for(var side=0;side<2;side++) {
    var z=side?d/2:-d/2,base=P.length/3; P.push(0,0,z);N.push(0,0,side?1:-1);U.push(.5,.5);
    for(j=0;j<n;j++) { var idx=(side?3:0)*n+j; P.push(P[idx*3],P[idx*3+1],z);N.push(0,0,side?1:-1);U.push(U[idx*2],U[idx*2+1]); }
    for(j=0;j<n;j++) { var c=base+1+j,e=base+1+(j+1)%n; if(side)I.push(base,c,e);else I.push(base,e,c); }
  }
  return meshMake(P,N,U,I);
}
function ringMesh(inner,outer,depth) {
  var P=[],N=[],U=[],I=[],n=96;
  var profile=[[inner,-depth/2],[outer-.025,-depth/2],[outer,-depth/2+.025],[outer,depth/2-.025],[outer-.025,depth/2],[inner,depth/2]];
  for(var j=0;j<profile.length;j++) for(var i=0;i<=n;i++) {
    var a=i/n*TAU,r=profile[j][0],z=profile[j][1]; P.push(Math.cos(a)*r,Math.sin(a)*r,z);
    var nx=j===0||j===5?0:j===1||j===4?.15:1,nz=j<=1?-1:j>=4?1:0;
    N.push(Math.cos(a)*nx,Math.sin(a)*nx,nz);U.push(.5+Math.cos(a)*r/(outer*2),.5+Math.sin(a)*r/(outer*2));
  }
  for(j=0;j<profile.length;j++) for(i=0;i<n;i++) { var a=j*(n+1)+i,b=((j+1)%profile.length)*(n+1)+i;I.push(a,a+1,b,a+1,b+1,b); }
  return meshMake(P,N,U,I);
}
function builder() { return {P:[],N:[],U:[],I:[],B:[]}; }
function add(b,m,mat,x,y,z,angle) {
  var base=b.P.length/3,c=Math.cos(angle||0),s=Math.sin(angle||0);
  for(var i=0;i<m.pos.length;i+=3) {
    b.P.push(m.pos[i]*c-m.pos[i+1]*s+x,m.pos[i]*s+m.pos[i+1]*c+y,m.pos[i+2]+z);
    b.N.push(m.nrm[i]*c-m.nrm[i+1]*s,m.nrm[i]*s+m.nrm[i+1]*c,m.nrm[i+2]);
    b.B.push(mat,0,0);
  }
  for(i=0;i<m.pos.length/3;i++) b.U.push(m.uv?m.uv[i*2]:0,m.uv?m.uv[i*2+1]:0);
  for(i=0;i<m.idx.length;i++) b.I.push(m.idx[i]+base);
}
function upload(b) { var m=meshMake(b.P,b.N,b.U,b.I);m.bary=new Float32Array(b.B);return glMesh(m); }
function box(b,x,y,z,w,h,d,mat,a) { add(b,meshBox(w,h,d),mat,x,y,z,a); }
function rr(b,x,y,z,w,h,d,r,mat,bevel) { add(b,roundedMesh(w,h,d,r,bevel||.015),mat,x,y,z,0); }
function ring(b,x,y,z,ri,ro,d,mat) { add(b,ringMesh(ri,ro,d),mat,x,y,z,0); }

var VS=`#version 300 es
precision highp float;
layout(location=0) in vec3 aPos; layout(location=1) in vec3 aNormal;
layout(location=2) in vec2 aUv; layout(location=3) in vec3 aMaterial;
uniform mat4 uVP,uModel;uniform vec4 uMotion;
out vec3 vPos,vNormal; out vec2 vUv; flat out int vMat;
void main(){vec3 local=aPos;if(aMaterial.x>11.5&&aMaterial.x<12.5)local.y+=sin(aUv.x*3.141593)*sin(aUv.x*22.+uMotion.x*5.)*(uMotion.y*.12+uMotion.z*.03)*(1.-uMotion.w);vec4 p=uModel*vec4(local,1.);vPos=p.xyz;vNormal=normalize(mat3(uModel)*aNormal);vUv=aUv;vMat=int(aMaterial.x+.5);gl_Position=uVP*p;}`;
var FS=`#version 300 es
precision highp float;
in vec3 vPos,vNormal;in vec2 vUv;flat in int vMat;
uniform vec3 uEye,uAccent,uSecond;uniform vec4 uAudio;uniform float uTime;
uniform sampler2D uLabel,uDial,uWave,uType;uniform float uChannel;
uniform vec4 uLayout,uMeters;uniform vec2 uRadii;out vec4 frag;
float rectDist(vec2 p,vec2 b,float r){vec2 q=abs(p)-b+r;return length(max(q,0.))+min(max(q.x,q.y),0.)-r;}
float shadow(vec2 p,vec2 b,float r){return 1.-smoothstep(-.06,.42,rectDist(p,b,r));}
float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
void main(){
 vec3 N=normalize(vNormal),V=normalize(uEye-vPos),L=normalize(vec3(-.45,.8,1.2));
 vec3 R=reflect(-V,N);float nv=max(dot(N,V),0.),nl=max(dot(N,L),0.);
 float strip=pow(max(0.,1.-abs(R.x*.6+R.y-.65)*2.8),18.);
 float soft=pow(max(dot(N,normalize(L+V)),0.),68.);
 float edge=pow(1.-nv,3.);vec3 color=vec3(.02),base=vec3(.02);float metal=0.,shine=.13,alpha=1.;
 float grain=hash(vUv*vec2(1500.,850.));
 if(vMat==0){base=vec3(.024)+uAccent*.018;base*=.93+grain*.14;shine=.42;}
 if(vMat==1){base=vec3(.16)+uSecond*.06;metal=.8;shine=.55+uAudio.z*.2;}
 if(vMat==2){float r=length(vUv-.5)*2.;float rings=.76+.24*sin(r*620.)*max(0.,1.-fwidth(r)*200.);float sheen=pow(.5+.5*cos(atan(vUv.y-.5,vUv.x-.5)*2.+.5),7.);base=(vec3(.032,.025,.019)+uSecond*.008+sheen*(vec3(.07)+uSecond*.025))*rings;shine=.055;}
 if(vMat==3){vec3 tex=texture(uLabel,vec2(vUv.x,1.-vUv.y)).rgb;base=pow(tex,vec3(2.2))*(.98+grain*.04);shine=.015;}
 if(vMat==4){vec3 tex=texture(uDial,vec2((vUv.x+uChannel)*.5,1.-vUv.y)).rgb;base=pow(tex,vec3(2.2));float lamp=.10+pow(clamp(uAudio.x*2.2,0.,1.),.8)*1.5;float falloff=1.-.25*length((vUv-.5)*1.4);color=base*lamp*falloff*(vec3(1.,.85,.65)+uSecond*.35);frag=vec4(color,1.);return;}
 if(vMat==5){if(!gl_FrontFacing)discard;float reflection=exp(-pow((vUv.x+vUv.y*.65-.6+(V.x*.95+V.y*.45))/.10,2.));color=(vec3(.32)+uSecond*.16)*(strip*.45+edge*.3+reflection*.65)+vec3(.025);alpha=.025+strip*.065+edge*.1+reflection*.065;frag=vec4(color,alpha);return;}
 if(vMat==6){frag=vec4((uAccent+vec3(.12))*(.18+uAudio.x*6.),1.);return;}
 if(vMat==7){
 float brush=hash(vec2(floor(vUv.y*2600.),1.));
 float pool=exp(-dot((vPos.xy-vec2(-3.,3.))*vec2(.15,.12),(vPos.xy-vec2(-3.,3.))*vec2(.15,.12)));
 base=(vec3(.024)+uSecond*.02)*(.65+pool*1.25)*(.86+brush*.28);shine=.24;
 float occlusion=shadow(vPos.xy-vec2(.12,uLayout.x-.16),vec2(5.,3.),.28);
 if(vPos.z<-.5){occlusion=max(occlusion,shadow(vPos.xy-uMeters.xy-vec2(.10,-.13),vec2(1.96,1.2)*uLayout.w,.2));occlusion=max(occlusion,shadow(vPos.xy-uMeters.zw-vec2(.10,-.13),vec2(1.96,1.2)*uLayout.w,.2));}
 base*=1.-occlusion*.78;
 float d1=rectDist((vPos.xy-uMeters.xy)/uLayout.w,vec2(1.75,1.05),.2),d2=rectDist((vPos.xy-uMeters.zw)/uLayout.w,vec2(1.75,1.05),.2);
 base+=(vec3(.23,.15,.065)+uSecond*.16)*uAudio.x*(exp(-max(0.,d1)*2.2)+exp(-max(0.,d2)*2.2))*.65;
 float wellEdge=abs(rectDist(vPos.xy-vec2(0.,uLayout.x),vec2(5.25,3.25),.3));
 base+=(uAccent+vec3(.05))*uAudio.y*.8*exp(-wellEdge*12.);
 }
 if(vMat==8){base=vec3(.007);shine=.04;
 if(vPos.y>uLayout.x-1.95&&vPos.y<uLayout.x+.95){
 vec2 q=vPos.xy-vec2(0.,uLayout.x-.45);float rr=min(length(q-vec2(-2.25,0.))/uRadii.x,length(q-vec2(2.25,0.))/uRadii.y);
 float cavity=1.-smoothstep(.95,1.28,rr);base=(vec3(.022)+uSecond*.023)*(1.-cavity*.74);base+=uAccent*.015*exp(-abs(q.y)*2.);}
 }
 if(vMat==9){base=vec3(.7)+uSecond*.14;shine=.18;}
 if(vMat==10){base=uSecond*.12+vec3(.12);shine=.7;}
 if(vMat==11){frag=vec4(vec3(.14)+uSecond*(.4+uAudio.z*1.8),1.);return;}
 if(vMat==12){float wave=texture(uWave,vec2(fract(vUv.x-uTime*.12), .5)).r; base=vec3(.047,.034,.022)*(1.+wave*.5);shine=.17;
 float head=exp(-pow(vPos.x/.5,4.))*(1.-smoothstep(uLayout.x-2.35,uLayout.x-2.15,vPos.y));
 base+=(uSecond+vec3(.12))*uAudio.w*head*1.8;
 }
 if(vMat==14){frag=vec4((uAccent+vec3(.06))*(.06+uAudio.y*3.8),1.);return;}
 if(vMat==15){base=vec3(.28)+uSecond*.15;shine=.5;base+=(uSecond+vec3(.2))*uAudio.w*1.8;}
 if(vMat==13){if(!gl_FrontFacing)discard;vec4 tex=texture(uType,vec2(vUv.x,1.-vUv.y));if(tex.a<.1)discard;frag=vec4((vec3(.24)+uSecond*.12)*tex.rgb,1.);return;}
 color=base*(.44+nl*.83)+soft*shine*(vec3(.8)+uAccent*.45);
 color+=(strip*.48+edge*.22)*(vec3(.36)+uSecond*.65)*shine;
 color+=base*metal*max(0.,R.y)*.7;
 color+=uAccent*pow(max(0.,-N.x),2.)*(.10+uAudio.y*.9);
 frag=vec4(color,alpha);
}`;
var BG=`#version 300 es
precision highp float;in vec2 vUv;out vec4 frag;uniform vec3 uAccent,uSecond;uniform float uAspect;
void main(){vec2 p=(vUv-.5)*vec2(uAspect,1.);float light=exp(-dot(p-vec2(-.3,.25),p-vec2(-.3,.25))*2.8);vec3 c=vec3(.009)+uAccent*.012+light*(vec3(.022)+uSecond*.024);frag=vec4(c,1.);}`;

function makeLabel(f) {
  if(!labelCanvas&&typeof document!=='undefined') { labelCanvas=document.createElement('canvas');labelCanvas.width=1024;labelCanvas.height=224;labelCtx=labelCanvas.getContext('2d'); }
  if(!labelCtx)return;
  var art=f.track?f.track.art:null,t=fallbackTitle,du=savedDuration,theme=f.theme?f.theme.accent:'';
  if(labelCache.title===t&&labelCache.art===art&&labelCache.duration===du&&labelCache.theme===theme&&labelCache.gen===glGen)return;
  labelCache.title=t;labelCache.art=art;labelCache.duration=du;labelCache.theme=theme;labelCache.gen=glGen;
  var c=labelCtx;c.fillStyle='#d5d9d0';c.fillRect(0,0,1024,224);
  c.fillStyle=theme||'#909b98';c.globalAlpha=.13;c.fillRect(0,0,1024,224);c.globalAlpha=1;
  c.fillStyle='#242e30';c.fillRect(0,0,16,224);
  c.font='bold 24px monospace';c.fillText(fallbackHeadline,38,40);
  c.textAlign='left';
  c.font='600 46px sans-serif';var text=t,max=art?724:940;
  while(c.measureText(text).width>max&&text.length>1)text=text.slice(0,-2)+'…';c.fillText(text,36,94);

  if(art) { c.drawImage(art,802,12,200,200);c.strokeStyle='#25302b';c.lineWidth=2;c.strokeRect(801,11,202,202); }
  glBindTex(2,G.label);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,labelCanvas);gl.generateMipmap(gl.TEXTURE_2D);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
}
function makeDial() {
  if(typeof document==='undefined')return null;
  var canvas=document.createElement('canvas');canvas.width=640;canvas.height=340;var c=canvas.getContext('2d');
  var grad=c.createLinearGradient(0,0,0,340);grad.addColorStop(0,'#d5d8c6');grad.addColorStop(.5,'#e9ebd7');grad.addColorStop(1,'#a4ac97');c.fillStyle=grad;c.fillRect(0,0,640,340);
  c.strokeStyle='#394034';c.lineWidth=2;
  for(var i=0;i<=40;i++) { var a=(-145+i*2.75)*Math.PI/180,r=250,major=i%5===0;
    c.beginPath();c.moveTo(320+Math.cos(a)*(r-(major?20:10)),323+Math.sin(a)*(r-(major?20:10)));c.lineTo(320+Math.cos(a)*r,323+Math.sin(a)*r);c.stroke(); }
  c.lineWidth=7;c.beginPath();c.arc(320,323,260,-62.5*Math.PI/180,-35*Math.PI/180);c.strokeStyle='#75494a';c.stroke();
  var labels=['−20','−10','−7','−5','−3','0','+1','+3','+5'];c.textAlign='center';c.font='24px monospace';c.fillStyle='#30382e';
  for(i=0;i<9;i++) { var a=(-145+i*13.75)*Math.PI/180;c.fillText(labels[i],320+Math.cos(a)*286,330+Math.sin(a)*286); }
  c.font='600 32px sans-serif';c.fillText('VU',320,209);
  c.fillStyle='rgba(255,255,255,.1)';c.fillRect(0,0,640,28);
  var atlas=document.createElement('canvas');atlas.width=1280;atlas.height=340;var ac=atlas.getContext('2d');
  ac.drawImage(canvas,0,0);ac.drawImage(canvas,640,0);ac.fillStyle='#30382e';ac.font='bold 33px sans-serif';ac.fillText('L',25,45);ac.fillText('R',665,45);
  return atlas;
}
function newTexture(canvas) {
  var t=glDataTex(1,1,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,gl.LINEAR);gl.bindTexture(gl.TEXTURE_2D,t);
  if(canvas){gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,canvas);gl.generateMipmap(gl.TEXTURE_2D);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);}
  return t;
}
function makeType(){
  if(typeof document==='undefined')return null;
  var c=document.createElement('canvas');c.width=1024;c.height=128;var x=c.getContext('2d');
  x.clearRect(0,0,1024,128);x.fillStyle='#ffffff';x.font='500 42px sans-serif';x.fillText('TAPE TRANSPORT',4,48);
  return c;
}
function buildGL() {
  postInit({samples:2,levels:3});
  var g={p:glProgram(VS,FS,'cassette materials'),bg:glProgram(GLSL_FULLSCREEN_VS,BG,'cassette studio')};
  g.label=newTexture(null);g.dial=newTexture(makeDial());g.type=newTexture(makeType());
  var b=builder();
  // Rear shell, moulded seam and recessed interior. The glass is a separate pass.
  rr(b,0,0,0,10,6,.62,.32,0,.07);
  rr(b,0,0,.30,9.85,5.85,.07,.28,1,.025);
  rr(b,0,0,.35,9.76,5.76,.12,.25,0,.035);
  rr(b,0,-.44,.43,8.9,2.98,.1,.42,8,.025);
  rr(b,0,1.74,.48,8.96,1.86,.12,.16,8,.035);
  rr(b,0,1.75,.56,8.78,1.68,.055,.09,3,.012);
  // Five fasteners, their washers, cross slots, mould marks and lower head guard.
  for(var k=0;k<5;k++) { var x=k===4?0:k%2?-4.58:4.58,y=k===4?-1.98:k<2?2.55:-2.54;
    ring(b,x,y,.46,0,.18,.07,8);ring(b,x,y,.53,0,.125,.07,1);box(b,x,y,.574,.145,.024,.009,8,.32);box(b,x,y,.574,.024,.145,.009,8,.32); }
  for(k=0;k<18;k++) { x=-4.25+k*.5;box(b,x,-1.98,.47,.021,.22,.03,10,0); }
  // Internal ribs and a small tape-length scale show through the smoked pane.
  for(k=0;k<13;k++){x=(k-6)*.13;box(b,x,-.74,.49,.012,k%3===0?.12:.06,.025,10,0);}
  // Opaque frame with actual open head apertures; tape sits behind the frame.
  rr(b,0,-2.19,.63,8.45,.35,.13,.08,0,.015);
  for(k=-1;k<=1;k+=2)rr(b,k*3.5,-2.58,.63,1.45,.76,.13,.09,0,.015);
  rr(b,0,-2.91,.63,8.45,.13,.13,.06,0,.015);box(b,0,-2.29,.63,6.1,.13,.13,0,0);
  for(k=0;k<6;k++)box(b,(k-2.5)*1.05,-2.60,.63,.30,.51,.13,0,0);
  for(k=0;k<5;k++) { x=(k-2)*1.05;rr(b,x,-2.60,.43,.76,.43,.02,.05,8,.005); }
  box(b,0,-2.54,.48,.62,.26,.04,10,0);box(b,0,-2.54,.51,.4,.20,.025,15,0);
  // The visible tape crosses two polished guide rollers.
  for(k=-1;k<=1;k+=2) {ring(b,k*3.8,-1.64,.54,0,.13,.14,1);ring(b,k*3.8,-1.64,.64,0,.045,.05,8);}
  // Second rollers guide the hidden ribbon into the straight head span.
  for(k=-1;k<=1;k+=2)ring(b,k*2.55,-2.41,.53,0,.13,.16,1);
  box(b,0,2.94,.40,9.25,.025,.02,14,0);
  box(b,-4.88,0,.40,.025,5.2,.02,14,0);box(b,4.88,0,.40,.025,5.2,.02,14,0);
  box(b,0,-2.94,.40,9.25,.025,.02,14,0);
  g.shell=upload(b);
  b=builder();rr(b,0,-.45,.78,8.82,2.9,.018,.40,5,.004);g.glass=upload(b);
  b=builder();ring(b,0,0,0,0,1,.11,2);g.pack=upload(b);
  b=builder();ring(b,0,0,.03,.27,.57,.13,9);ring(b,0,0,.11,.28,.36,.045,1);
  for(k=0;k<6;k++){var a=k/6*TAU;box(b,Math.cos(a)*.27,Math.sin(a)*.27,.10,.15,.11,.08,9,a);box(b,Math.cos(a)*.45,Math.sin(a)*.45,.12,.12,.045,.01,8,a+.4);}
  ring(b,0,0,-.02,.58,.66,.06,1);g.hub=upload(b);
  b=builder();ring(b,0,0,0,1.455,1.468,.025,0);ring(b,0,0,0,.68,.70,.025,0);g.flange=upload(b);
  b=builder();box(b,0,0,0,1,1,.01,13,0);g.typePlate=upload(b);
  b=builder();
  for(k=0;k<14;k++)rr(b,(k-6.5)*.18,0,0,.08,.38,.015,.025,8,.005);
  g.vent=upload(b);
  b=builder();box(b,0,0,0,1,1,.025,6,0);g.bar=upload(b);
  b=builder();rr(b,0,0,0,1,1,.025,.025,8,.005);g.screen=upload(b);
  b=builder();box(b,0,0,0,1,.018,.18,12,0);g.tape=upload(b);
  b=builder();rr(b,0,0,0,3.9,2.4,.32,.22,0,.075);rr(b,0,0,.17,3.63,2.13,.07,.14,1,.025);rr(b,0,0,.22,3.46,1.96,.06,.09,8,.025);rr(b,0,0,.265,3.28,1.76,.025,.06,4,.008);g.meter=upload(b);
  b=builder();rr(b,0,0,.41,3.3,1.78,.015,.06,5,.004);g.meterGlass=upload(b);
  b=builder();box(b,0,.6,0,.032,1.2,.014,8,0);ring(b,0,0,.02,0,.085,.045,1);g.needle=upload(b);
  b=builder();rr(b,0,0,0,1,1,.025,.07,7,.01);g.plate=upload(b);
  b=builder();ring(b,0,0,0,0,.055,.045,6);g.led=upload(b);
  return g;
}
function transform(x,y,z,sx,sy,sz,a) {
  m4Identity(model);var c=Math.cos(a||0),s=Math.sin(a||0);
  model[0]=c*(sx||1);model[1]=s*(sx||1);model[4]=-s*(sy||1);model[5]=c*(sy||1);model[10]=sz||1;
  model[12]=x;model[13]=y;model[14]=z;
  gl.uniformMatrix4fv(G.p.u.uModel,false,model);
}
function drawAt(mesh,x,y,z,sx,sy,sz,a){transform(x,y,z,sx,sy,sz,a);glDraw(mesh);}
function tapeSegment(x0,y0,x1,y1,z,cy){drawAt(G.tape,(x0+x1)*.5,cy+(y0+y1)*.5,z,Math.hypot(x1-x0,y1-y0),1,1,Math.atan2(y1-y0,x1-x0));}
function tapeArc(x,y,r,a,b,side,z,cy){
  while(side*(b-a)<0)b+=side*TAU;
  // Fixed tiny arc segments meet both analytic tangencies without gaps.
  for(var k=0;k<8;k++){var t0=a+(b-a)*k/8,t1=a+(b-a)*(k+1)/8;tapeSegment(x+r*Math.cos(t0),y+r*Math.sin(t0),x+r*Math.cos(t1),y+r*Math.sin(t1),z,cy);}
}
function meterAt(x,y,z,value,channel) {
  var scale=S.tall?1.95:1;
  gl.uniform1f(G.p.u.uChannel,channel);
  drawAt(G.meter,x,y,z,scale,scale,1);drawAt(G.needle,x,y-.78*scale,z+.33,scale,scale,1,(.5-value)*1.92);
  gl.enable(gl.BLEND);gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);gl.depthMask(false);
  drawAt(G.meterGlass,x,y,z,scale,scale,1);gl.depthMask(true);gl.disable(gl.BLEND);
}
function drawGL(f,dt) {
  if(builtGen!==glGen) {try{G=buildGL();builtGen=glGen;}catch(e){if(gl.isContextLost())return;glFailed=true;console.error('cassette: '+e.message);return;}}
  colTheme(f.theme);makeLabel(f);govBegin(gov);
  var scale=Math.min(1,1440/glH)*gov.scale;postResize(Math.round(glW*scale),Math.round(glH*scale));
  var aspect=glW/glH;S.wide=aspect>2.35;S.tall=aspect<1.05;
  S.cy=S.wide?0:S.tall?4.65:1.40;
  var deckW=S.wide?21.4:S.tall?11:17.2,deckH=S.wide?7.5:S.tall?17.8:10.2;
  var yaw=S.reduced?0:Math.sin(S.time*.105)*.045,pitch=.15;
  cam.target[1]=S.tall?-.75:0;
  // Camera-space bounds include the real plate corners and the frontmost shell.
  var cyaw=Math.cos(yaw),syaw=Math.sin(yaw),cp=Math.cos(pitch),sp=Math.sin(pitch),tan=Math.tan(cam.fov*.5),dist=0;
  for(var corner=0;corner<8;corner++){
    var px=(corner&1?1:-1)*deckW*.5,py=(corner&2?1:-1)*deckH*.5,pz=corner&4?1.2:-.65;
    var vx=cyaw*px-syaw*pz,vy=-syaw*sp*px+cp*py-cyaw*sp*pz,vz=syaw*cp*px+sp*py+cyaw*cp*pz;
    dist=Math.max(dist,vz+Math.max(Math.abs(vx)/(tan*aspect),Math.abs(vy)/tan)/.95);
  }
  camOrbit(cam,yaw,pitch,dist);camUpdate(cam,aspect);
  postBegin();gl.clearColor(.01,.01,.01,1);gl.clearDepth(1);gl.depthMask(true);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);gl.disable(gl.DEPTH_TEST);gl.disable(gl.BLEND);
  gl.enable(gl.DEPTH_TEST);gl.depthFunc(gl.LEQUAL);gl.enable(gl.CULL_FACE);gl.cullFace(gl.BACK);
  gl.useProgram(G.p.prog);var u=G.p.u;gl.uniformMatrix4fv(u.uVP,false,cam.viewProj);gl.uniform3fv(u.uEye,cam.eye);gl.uniform3fv(u.uAccent,colT.accent);gl.uniform3fv(u.uSecond,colT.accent2);gl.uniform4f(u.uAudio,levelEnv.v,S.reduced?0:kick.pulse,S.reduced?0:hatEnv.v,S.reduced?0:snareEnv.v);gl.uniform4f(u.uLayout,S.cy,S.wide?1:0,S.tall?1:0,S.tall?1.95:1);gl.uniform4f(u.uMeters,S.wide?-7.55:S.tall?0:-2.3,S.wide?0:S.tall?-1.35:-3.35,S.wide?7.55:S.tall?0:2.3,S.wide?0:S.tall?-6.35:-3.35);gl.uniform1f(u.uTime,S.time);
  gl.uniform2f(u.uRadii,S.rA,S.rB);audSpec.set(spectrum);audTexUpdate(f);glBindTex(1,audTex.wave);
  glBindTex(2,G.label);glBindTex(3,G.dial);glBindTex(4,G.type);gl.uniform1i(u.uType,4);gl.uniform1i(u.uLabel,2);gl.uniform1i(u.uDial,3);gl.uniform1i(u.uWave,1);gl.uniform4f(u.uMotion,S.time,snareEnv.v,hatEnv.v,S.reduced?1:0);
  var cy=S.cy+(S.reduced?0:bump.x),cz=.12+(S.reduced?0:bump.x*.45);
  drawAt(G.shell,0,cy,cz);
  drawAt(G.pack,-2.25,cy-.45,cz+.51,S.rA,S.rA,1,S.a);
  drawAt(G.pack,2.25,cy-.45,cz+.51,S.rB,S.rB,1,S.b);
  drawAt(G.flange,-2.25,cy-.45,cz+.58);drawAt(G.flange,2.25,cy-.45,cz+.58);
  drawAt(G.hub,-2.25,cy-.45,cz+.59,.84,.84,1,S.a);
  drawAt(G.hub,2.25,cy-.45,cz+.59,.84,.84,1,S.b);
  drawAt(G.tape,0,cy-2.54,cz+.55,5.1,1,1,0);
  for(var side=-1;side<=1;side+=2){
    var radius=side<0?S.rA:S.rB,dx=side*1.55,dy=-1.19,d=Math.hypot(dx,dy);
    var angle=Math.atan2(dy,dx)+side*Math.acos((radius-.13)/d),nx=Math.cos(angle),ny=Math.sin(angle);
    tapeSegment(side*2.25+radius*nx,-.45+radius*ny,side*3.8+.13*nx,-1.64+.13*ny,cz+.55,cy);
    var angle2=Math.atan2(-.77,-side*1.25)+side*Math.PI*.5,nx2=Math.cos(angle2),ny2=Math.sin(angle2);
    tapeArc(side*3.8,-1.64,.13,angle,angle2,-side,cz+.55,cy);
    tapeSegment(side*3.8+.13*nx2,-1.64+.13*ny2,side*2.55+.13*nx2,-2.41+.13*ny2,cz+.55,cy);
    tapeArc(side*2.55,-2.41,.13,angle2,-Math.PI*.5,-side,cz+.55,cy);
  }
  // First 32 entries of viz.bins(64), preserving the original frequency range.
  var barWidth=f.track&&f.track.art?6.15:8.14;
  drawAt(G.screen,-4.02+barWidth*.5,cy+1.32,cz+.60,barWidth+.14,.66,1);
  for(var i=0;i<32;i++){var height=.016+spectrum[i]*.85;drawAt(G.bar,-4.02+(i+.5)*barWidth/32,cy+1.015+Math.min(.60,height)*.5,cz+.626,barWidth/32*.64,Math.min(.60,height),1);}
  gl.enable(gl.BLEND);gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);gl.depthMask(false);drawAt(G.glass,0,cy,cz);gl.depthMask(true);gl.disable(gl.BLEND);
  if(S.wide){meterAt(-7.55,0,-.15,midEnv.v,0);meterAt(7.55,0,-.15,highEnv.v,1);drawAt(G.led,-7.55,-1.65,0);drawAt(G.led,7.55,-1.65,0);}
  else if(S.tall){meterAt(0,-1.35,-.15,midEnv.v,0);meterAt(0,-6.35,-.15,highEnv.v,1);}
  else {meterAt(-2.3,-3.35,-.15,midEnv.v,0);meterAt(2.3,-3.35,-.15,highEnv.v,1);drawAt(G.led,0,-3.35,0);}
  if(S.wide){drawAt(G.vent,7.55,2.0,-.49);drawAt(G.vent,-7.55,-2.45,-.49);drawAt(G.vent,7.55,-2.45,-.49);}
  else if(S.tall){}
  else {drawAt(G.vent,3.5,4.6,-.49);
    for(var row=0;row<3;row++){drawAt(G.vent,-6.8,2.4-row*2.4,-.49,.7,1,1);drawAt(G.vent,6.8,2.4-row*2.4,-.49,.7,1,1);}
  }
  // Broad brushed deck plate and nested black well form real contact depth. They
  // are the dearest material, so they come after everything standing on them, the
  // nearer well first, and only the parts that show are shaded.
  drawAt(G.plate,0,S.cy,-.35,10.5,6.5,1);
  drawAt(G.plate,0,S.tall?-.75:0,-.6,deckW,deckH,1);
  // The studio behind the deck, pinned to the far plane.
  gl.disable(gl.CULL_FACE);gl.depthRange(1,1);
  gl.useProgram(G.bg.prog);gl.uniform3fv(G.bg.u.uAccent,colT.accent);gl.uniform3fv(G.bg.u.uSecond,colT.accent2);gl.uniform1f(G.bg.u.uAspect,aspect);glDrawFullscreen();
  gl.depthRange(0,1);
  POST.time=S.time;postEnd(POST);govEnd(gov,dt);
}

// Canvas fallback keeps the same transport, tape-area law and meter ballistics.
// It also serves the node harness, which intentionally has no DOM or WebGL.
function roundRect(c,x,y,w,h,r) { c.beginPath();c.moveTo(x+r,y);c.lineTo(x+w-r,y);c.arcTo(x+w,y,x+w,y+r,r);c.lineTo(x+w,y+h-r);c.arcTo(x+w,y+h,x+w-r,y+h,r);c.lineTo(x+r,y+h);c.arcTo(x,y+h,x,y+h-r,r);c.lineTo(x,y+r);c.arcTo(x,y,x+r,y,r);c.closePath(); }
function fallbackMeter(c,x,y,w,h,value,label,accent) {
  c.fillStyle=fallbackColors[1];roundRect(c,x-3,y-3,w+6,h+6,6);c.fill();
  c.globalAlpha=.22+.78*Math.min(1,levelEnv.v*2.2);c.fillStyle=fallbackColors[6];roundRect(c,x,y,w,h,4);c.fill();c.globalAlpha=1;
  c.fillStyle=fallbackColors[7];c.font='bold '+h*.14+'px monospace';c.textAlign='center';c.fillText(label+'  VU',x+w/2,y+h*.72);
  c.strokeStyle=fallbackColors[7];c.lineWidth=1;var r=w*.38,px=x+w/2,py=y+h*.98;
  for(var k=0;k<=20;k++){var a=(-145+k*5.5)*Math.PI/180;c.beginPath();c.moveTo(px+Math.cos(a)*r,py+Math.sin(a)*r);c.lineTo(px+Math.cos(a)*(r-h*.055),py+Math.sin(a)*(r-h*.055));c.stroke();}
  c.strokeStyle='#a04e48';c.lineWidth=Math.max(1.5,h*.025);c.beginPath();c.arc(px,py,r*1.045,-62.5*Math.PI/180,-35*Math.PI/180);c.stroke();
  var a=(-145+value*110)*Math.PI/180;c.lineWidth=1.4;c.strokeStyle=fallbackColors[1];c.beginPath();c.moveTo(px,py);c.lineTo(px+Math.cos(a)*r*.92,py+Math.sin(a)*r*.92);c.stroke();c.textAlign='left';
}
function draw2d(f) {
  var c=fallbackCtx(f);if(!c)return;var w=f.size.width,h=f.size.height;if(!(w>0&&h>0))return;
  colTheme(f.theme);
  if(colT.changed)fallbackAccent='rgb('+Math.round(Math.pow(Math.min(1,colT.accent[0]),1/2.2)*255)+','+Math.round(Math.pow(Math.min(1,colT.accent[1]),1/2.2)*255)+','+Math.round(Math.pow(Math.min(1,colT.accent[2]),1/2.2)*255)+')';
  if(colT.changed)tintFallback();
  var accent=fallbackAccent,wide=w/h>2.35,tall=w/h<1.05;
  c.fillStyle=fallbackColors[0];c.fillRect(0,0,w,h);
  var u=Math.min(w/(wide?22:12),h/(wide?8:tall?16:11)),bw=u*10,bh=u*6,x=(w-bw)/2,y=wide?(h-bh)/2:h*.09;
  c.fillStyle=fallbackColors[1];roundRect(c,x-u*.2,y+u*.12,bw+u*.4,bh+u*.35,u*.35);c.fill();
  var grad=c.createLinearGradient(x,y,x+bw,y+bh);grad.addColorStop(0,fallbackColors[2]);grad.addColorStop(.08,fallbackColors[3]);grad.addColorStop(1,fallbackColors[4]);c.fillStyle=grad;roundRect(c,x,y,bw,bh,u*.25);c.fill();
  c.strokeStyle=fallbackColors[5];c.lineWidth=u*.025;c.stroke();
  c.fillStyle=fallbackColors[6];roundRect(c,x+u*.6,y+u*.35,bw-u*1.2,u*1.7,u*.08);c.fill();
  c.fillStyle=fallbackColors[7];c.font='bold '+u*.23+'px monospace';c.fillText(fallbackHeadline,x+u*.85,y+u*.77);
  var art=f.track&&f.track.art,max=art?u*6.45:u*8.2;c.font='bold '+u*.32+'px sans-serif';var title=fallbackTitle;
  while(c.measureText(title).width>max&&title.length>1)title=title.slice(0,-2)+'…';c.fillText(title,x+u*.85,y+u*1.25);
  if(art)c.drawImage(art,x+bw-u*2.15,y+u*.45,u*1.45,u*1.45);
  c.fillStyle=fallbackColors[0];c.fillRect(x+u*.78,y+u*1.38,max+u*.1,u*.51);
  c.fillStyle=accent;for(var i=0;i<32;i++){var v=spectrum[i];c.fillRect(x+u*.85+i*max/32,y+u*1.85-v*u*.4,max/32*.6,u*.02+v*u*.4);}
  c.fillStyle=fallbackColors[1];roundRect(c,x+u*.6,y+u*2.25,bw-u*1.2,u*3,u*.4);c.fill();
  for(var j=0;j<2;j++) {var cx=x+u*(j?7.25:2.75),cy=y+u*3.5,r=(j?S.rB:S.rA)*u,a=j?S.b:S.a;
    c.fillStyle='#34302d';c.beginPath();c.arc(cx,cy,r,0,TAU);c.fill();c.strokeStyle=fallbackColors[5];c.lineWidth=u*.018;
    for(i=0;i<12;i++){c.beginPath();c.arc(cx,cy,r-i*(r-u*.56)/12,0,TAU);c.stroke();}
    c.fillStyle=fallbackColors[8];c.beginPath();c.arc(cx,cy,u*.56,0,TAU);c.fill();c.fillStyle=fallbackColors[1];c.beginPath();c.arc(cx,cy,u*.23,0,TAU);c.fill();
    c.save();c.translate(cx,cy);c.rotate(a);c.strokeStyle=fallbackColors[3];c.lineWidth=u*.07;
    for(i=0;i<6;i++){c.rotate(TAU/6);c.beginPath();c.moveTo(u*.35,0);c.lineTo(u*.48,0);c.stroke();}c.restore();
  }
  c.strokeStyle='#776c59';c.lineWidth=u*.035;
  for(var side=-1;side<=1;side+=2){var rad=side<0?S.rA:S.rB,ang=Math.atan2(-1.19,side*1.55)+side*Math.acos((rad-.13)/Math.hypot(1.55,1.19));
    c.beginPath();c.moveTo(x+u*(5+side*2.25+rad*Math.cos(ang)),y+u*(3.5-rad*Math.sin(ang)));
    c.lineTo(x+u*(5+side*3.8+.13*Math.cos(ang)),y+u*(4.69-.13*Math.sin(ang)));
    c.lineTo(x+u*(5+side*2.55),y+u*5.59);c.lineTo(x+u*5,y+u*5.59);c.stroke();
  }
  for(i=0;i<4;i++){c.fillStyle=fallbackColors[8];c.beginPath();c.arc(x+u*(i%2?9.65:.35),y+u*(i<2?.28:5.7),u*.09,0,TAU);c.fill();}
  if(wide){fallbackMeter(c,x-u*4.5,y+u*2,u*3.8,u*2.2,midEnv.v,'L',accent);fallbackMeter(c,x+bw+u*.7,y+u*2,u*3.8,u*2.2,highEnv.v,'R',accent);}
  else if(tall){fallbackMeter(c,w/2-u*3.8,y+bh+u*.5,u*7.6,u*3.5,midEnv.v,'L',accent);fallbackMeter(c,w/2-u*3.8,y+bh+u*4.4,u*7.6,u*3.5,highEnv.v,'R',accent);}
  else {fallbackMeter(c,x+u*.7,y+bh+u*.7,u*3.8,u*2.2,midEnv.v,'L',accent);fallbackMeter(c,x+u*5.5,y+bh+u*.7,u*3.8,u*2.2,highEnv.v,'R',accent);}
}
viz.on('frame',function(f){if(!f||!f.size)return;var dt=f.dt;if(!(dt>0))dt=1/60;dt=Math.min(dt,.25);stepAudio(f,dt);if(!(f.size.width>0&&f.size.height>0))return;if(gl&&!glFailed){if(glFrame())drawGL(f,dt);if(!glFailed)return;}draw2d(f);});
