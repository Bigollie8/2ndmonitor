// Beatgrid 2 — a kinetic light instrument. No runtime assets or imports.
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

// ----- Instrument state: one engine shared by WebGL and Canvas -----
var MAX = 240, cols = 12, rows = 6, count = 72, layoutKey = -1;
var energy = new Float32Array(MAX), glow = new Float32Array(MAX);
var pending = new Float32Array(MAX), delay = new Float32Array(MAX), sustain = new Float32Array(MAX);
var held = new Uint8Array(MAX); // tiles of the pattern now on the wall
var columnSpec = new Float32Array(40);
var paletteBoost=1;
var angle = new Float32Array(MAX), velocity = new Float32Array(MAX), target = new Float32Array(MAX);
var hue = new Float32Array(MAX), tileData = new Float32Array(MAX * 12);
var hingeData = new Float32Array(MAX * 24);
var socketData = new Float32Array(MAX * 12), railData = new Float32Array(64 * 12);
var time = 0, beatCount = 0, lastBeatIdx = -1, armedBeat = -1, lastBarIdx = -1, lastSectionIdx = -1;
var lastTrack = null, lastPos = -1, wasSynced = false, synced = false, hueBase = 0, oldHueBase = 0, waveTime = 100;
var sectionLoud = 0.5, tempo = 0, barFlash = 0, blade = 2, beatDuration = 0.5, barFirstBeat = 0, barBeats = 0, pip = 0, phase = 0;
var bass = envNew(0.035, 0.35), mid = envNew(0.06, 0.35), treble = envNew(0.02, 0.22), level = envNew(0.08, 0.45);
// lead: 0 = the spectrum may hold tiles open, 1 = only beats may (loud music with beats).
var lead = 0, sinceBeat = 99, duck = 0;
var kick = beatNew(0.5), snare = beatNew(0.6), hat = beatNew(0.16);
var EMPTY = [], rng = 1, reduced = false, statusText = '', statusNode = null, labelTempo=-1, labelSynced=null;
function rand() { rng = (Math.imul(rng, 1103515245) + 12345) & 0x7fffffff; return rng / 0x7fffffff; }
function eventAt(events, t) {
  var lo = 0, hi = events.length - 1, ans = -1;
  while (lo <= hi) { var m = (lo + hi) >> 1; if (events[m].start <= t) { ans = m; lo = m + 1; } else hi = m - 1; }
  return ans;
}
function setInstance(a, i, x, y, z, rot, sx, sy, sz, e, tint, kind) {
  i *= 12; a[i]=x; a[i+1]=y; a[i+2]=z; a[i+3]=rot;
  a[i+4]=sx; a[i+5]=sy; a[i+6]=sz; a[i+7]=e; a[i+8]=tint; a[i+9]=kind; a[i+10]=0; a[i+11]=0;
}
function resizeGrid(f) {
  var a = f.size.width / f.size.height;
  var r = f.size.height < 200 ? 4 : a > 2.4 ? 6 : a > 1.2 ? 8 : 10;
  var c = Math.max(3, Math.min(40, Math.round((r + (r===4?1.5:a>2.4?1.1:.75)) * a + 0.2)));
  while (r*c > MAX) { if(c > r) c--; else r--; }
  var key = c * 100 + r;
  if (key === layoutKey) return;
  layoutKey = key; cols=c; rows=r; count=c*r;
  energy.fill(0); glow.fill(0); angle.fill(0); velocity.fill(0); target.fill(0);
  pending.fill(0); delay.fill(0); sustain.fill(0); held.fill(0);
  for(var i=0;i<count;i++) {
    hue[i] = ((i%cols)/Math.max(1,cols-1)*0.7 + (i/cols|0)/rows*0.3);
    setInstance(socketData,i,i%cols-(cols-1)/2,(rows-1)/2-(i/cols|0),-.28,0,.96,.96,.13,0,hue[i],1);
  }
  for(var i=0;i<count;i++) for(var side=0;side<2;side++) setInstance(hingeData,i*2+side,i%cols-(cols-1)/2+(side?1:-1)*.444,(rows-1)/2-(i/cols|0),.10,0,.068,.083,.19,0,.5,2);
  if(G && builtGen===glGen && !glLost) { gl.bindBuffer(gl.ARRAY_BUFFER,G.hinges.inst);gl.bufferSubData(gl.ARRAY_BUFFER,0,hingeData);gl.bindBuffer(gl.ARRAY_BUFFER,G.sockets.inst); gl.bufferSubData(gl.ARRAY_BUFFER,0,socketData); }
}
function fireBeat(strength, index) {
  beatCount++; sinceBeat=0; duck=1;
  var family = synced ? ((Math.max(0,lastSectionIdx)*3 + Math.floor(Math.max(0,lastBarIdx)/2))%7) : (1+Math.floor((beatCount-1)/4))%7;
  var step = synced ? index : beatCount;
  rng = (Math.max(0,lastSectionIdx)*997 + Math.max(0,lastBarIdx)*101 + step*17 + 1)|0;
  for(var i=0;i<count;i++) {
    var x=i%cols,y=i/cols|0, nx=x/Math.max(1,cols-1), ny=y/Math.max(1,rows-1), hit=false;
    if(family===0) hit=rand()<0.18+strength*.35;
    else if(family===1) hit=(x+step)%4<(strength>.65?2:1) || (x+step+1)%8===0 && y%2===0;
    else if(family===2) hit=(y+step)%3===0;
    else if(family===3) hit=Math.abs((Math.abs(x-(cols-1)/2)+Math.abs(y-(rows-1)/2))%4 - step%4)<0.8;
    else if(family===4) hit=(x+y+step)%3===0;
    else if(family===5) hit=(x+2*y+step)%5<2;
    else hit=ny>1-audSpec[Math.min(63,(nx*63)|0)] && (x+step)%3!==0;
    held[i]=hit?1:0;
    if(hit) {
      pending[i]=Math.min(1,0.55+strength*.5);
      // A live kick cannot be anticipated, so its pattern crosses the wall faster.
      delay[i]=reduced?0:(synced?.09:.036)*(family===2?ny:family===3?Math.abs(nx-.5)*2:family===5?(nx+ny)*.5:nx);
      // Retrigger an already-open lamp with a visible dip before it lands again.
      if(!reduced && angle[i]>2.7) velocity[i]=-12;
    } else energy[i]*=1-.65*lead; // the last pattern makes way, so fast songs never pile up
  }
}
function startBar(strength) { barFlash=Math.max(barFlash,strength); blade=0; }
function resetSync(sync,pos) {
  lastTrack=sync.track_id; lastBeatIdx=eventAt(sync.beats,pos); armedBeat=lastBeatIdx;
  lastBarIdx=eventAt(sync.bars||EMPTY,pos); lastSectionIdx=eventAt(sync.sections||EMPTY,pos);
  beatCount=Math.max(0,lastBeatIdx); hueBase=((lastSectionIdx+1)*.23)%1; oldHueBase=hueBase;
  // Relocate silently; existing light and springs decay naturally after a seek.
  pending.fill(0); delay.fill(0);
  waveTime=100; barFlash=0; blade=2;
}
function step(f,dt) {
  time+=dt; reduced=!!f.reducedMotion;
  var b=f.bands||{}, o=f.onset||{};
  envStep(bass,b.bass||0,dt); envStep(mid,b.mid||0,dt); envStep(treble,b.treble||0,dt); envStep(level,f.level||0,dt);
  beatStep(kick,o.kick>.5?o.kick:0,dt,.28); beatStep(snare,o.snare>.6?o.snare:0,dt,.22); beatStep(hat,o.hat||0,dt,.15);
  audSpectrum(f,dt,.035,.24);
  // Peak within each column's band so narrow melodies survive small/tall grids.
  for(var c=0;c<cols;c++) {
    var peak=0,start=Math.floor(c*64/cols),end=Math.ceil((c+1)*64/cols);
    for(var k=start;k<end;k++) peak=Math.max(peak,audSpec[k]);
    columnSpec[c]=Math.max(0,peak-.055);
  }
  // In loud passages the beat pattern owns the tiles and the spectrum steps back to
  // a dim socket glow. If beats stop arriving, the spectrum may open tiles again.
  sinceBeat+=dt; duck*=Math.exp(-dt/.16);
  lead=smooth01((level.v-.25)/.25)*(1-smooth01((sinceBeat-1.6)/1.2))*(reduced?.5:1);
  var s=f.sync,p=f.playback,pos=p?p.position:null;
  synced=!!(s&&s.beats&&s.beats.length&&p&&p.playing&&typeof pos==='number'&&isFinite(pos));
  tempo=0; sectionLoud=.3+level.v*.7;
  if(synced) {
    var jumped = wasSynced && lastPos>=0 && Math.abs(pos-lastPos)>1;
    if(s.track_id!==lastTrack || !wasSynced || jumped) resetSync(s,pos);
    var bi=eventAt(s.beats,pos), bri=eventAt(s.bars||EMPTY,pos), si=eventAt(s.sections||EMPTY,pos);
    var corrected=wasSynced && !jumped && lastPos>=0 && pos<lastPos;
    if(corrected) lastBeatIdx=bi;
    if(si>=0) {
      var sec=s.sections[si]; sectionLoud=Math.max(.15,Math.min(1,1+(isFinite(sec.loudness)?sec.loudness:-15)/30)); tempo=sec.tempo||0;
      if(si>lastSectionIdx) { oldHueBase=hueBase; hueBase=(hueBase+.23)%1; waveTime=0; lastSectionIdx=si; }
    }
    if(bri>lastBarIdx && bri>=0) { lastBarIdx=bri; startBar(1); }
    if(bi>=0) {
      var ev=s.beats[bi]; beatDuration=ev.duration>0?ev.duration:.5;
      phase=clamp01((pos-ev.start)/beatDuration);
      // 160 ms anticipation includes the 90 ms traveling delay; never fire twice.
      var ready=eventAt(s.beats,pos+(reduced?0:.16));
      if(ready>armedBeat) { fireBeat(Math.max(.35,s.beats[ready].confidence||0),ready); armedBeat=ready; }
      lastBeatIdx=bi;
    }
    barBeats=0; pip=0;
    if(bri>=0) {
      var bar=s.bars[bri], end=bar.start+bar.duration;
      barFirstBeat=eventAt(s.beats,bar.start-1e-6)+1;
      var after=eventAt(s.beats,end-1e-6)+1;
      barBeats=Math.max(0,after-barFirstBeat); pip=bi-barFirstBeat;
    }
    lastPos=pos;
  } else {
    if(kick.hit) fireBeat(kick.strength*.8,beatCount);
    if(snare.hit) startBar(.7);
    barBeats=0; pip=0; phase=0; lastPos=-1;
  }
  wasSynced=synced;
  barFlash*=Math.exp(-dt*3.8); blade+=dt/Math.max(.25,beatDuration); waveTime+=dt*(reduced?.5:1);
  var n=Math.ceil(dt*240), h=dt/n, kg=expK(dt,reduced?.4:.045);
  for(var i=0;i<count;i++) {
    var x=i%cols, y=i/cols|0;
    // Section fronts turn the metal before their new colour arrives.
    var arrival=(x+y*.7)/12;
    if(waveTime>=arrival && waveTime-dt*(reduced?.5:1)<arrival) { energy[i]=.75; }
    if(pending[i]>0) { delay[i]-=dt; if(delay[i]<=0) {energy[i]=pending[i];pending[i]=0;} }
    // Loud: the pattern stays dimly open until the next beat replaces it.
    energy[i]=Math.max(held[i]&&!pending[i]?Math.min(energy[i],lead*.3):0,energy[i]-dt*1.8);
    var bin=columnSpec[x];
    var height=clamp01(Math.sqrt(bin)*.82+mid.v*.35);
    var column=clamp01((height-(rows-1-y)/rows)*rows+0.25);
    var continuous=column*Math.min(.48,bin*1.2+mid.v*.4)*Math.min(1,level.v*12);
    sustain[i]+=(continuous-sustain[i])*expK(dt,continuous>sustain[i]?.055:.32);
    var wash=sustain[i]*(1-lead);
    var want=Math.max(wash*(.65+sectionLoud*.35),energy[i]*(.03+.97*Math.min(1,level.v*2.2))*sectionLoud);
    want*=1+(paletteBoost-1)*(1-clamp01(level.v*1.5));
    glow[i]+=(want-glow[i])*kg;
    target[i]=(energy[i]>.1 || wash>(target[i]>1?.025:.055))?Math.PI:0;
    for(var j=0;j<n;j++) { velocity[i]+=(-29*velocity[i]-650*(angle[i]-target[i]))*h; angle[i]+=velocity[i]*h; }
    var idle=Math.sin(time*.55-x*.22-y*.35)*.075 + mid.v*.32*Math.sin(time*1.1+x*.42);
    var rot=reduced?(.1+glow[i]*.25):angle[i]+idle+hat.pulse*.06*Math.sin(i*2.4);
    socketData[i*12+7]=glow[i];
    var tint=.5-.5*Math.cos(Math.PI*(hue[i]+(waveTime>=arrival?hueBase:oldHueBase)));
    setInstance(tileData,i,x-(cols-1)/2,(rows-1)/2-y,.11,rot,1,1,1,glow[i],tint,0);
    socketData[i*12+8]=tint;
    tileData[i*12+10]=Math.max(0,audSpec[Math.min(63,Math.round(x/Math.max(1,cols-1)*63))]-.06);
    tileData[i*12+11]=reduced?-1:hat.pulse;
  }
  // Light from open lamps reaches adjoining sockets and bevels.
  for(var i=0;i<count;i++) {
    var spill=(i%cols?glow[i-1]:0)+(i%cols<cols-1?glow[i+1]:0)+(i>=cols?glow[i-cols]:0)+(i+cols<count?glow[i+cols]:0);
    socketData[i*12+7]=glow[i]+spill*.23+Math.min(.16,sustain[i]*.4)*lead*(1-.75*duck);
    socketData[i*12+10]=spill; tileData[i*12+10]+=spill*.07;
  }
  var roundedTempo=Math.round(tempo);
  if(labelSynced!==synced||labelTempo!==roundedTempo){labelSynced=synced;labelTempo=roundedTempo;statusText=synced?'● synced'+(roundedTempo>0?' · '+roundedTempo+' bpm':''):'○ live';if(statusNode)statusNode.textContent=statusText;}
}

// A rounded, bevelled slab: four perimeter rings and two real faces.
function tileMesh() {
  var P=[],N=[],U=[];
  function tri(a,b,c) {
    var ux=b[0]-a[0],uy=b[1]-a[1],uz=b[2]-a[2],vx=c[0]-a[0],vy=c[1]-a[1],vz=c[2]-a[2];
    var nx=uy*vz-uz*vy,ny=uz*vx-ux*vz,nz=ux*vy-uy*vx,len=Math.hypot(nx,ny,nz)||1;
    for(var q=0;q<3;q++) { var v=q===0?a:q===1?b:c; P.push(v[0],v[1],v[2]);N.push(nx/len,ny/len,nz/len);U.push(v[0]+.5,v[1]+.5); }
  }
  var rings=[], ext=[.384,.424,.424,.384], zs=[.072,.032,-.032,-.072];
  for(var k=0;k<4;k++) {
    var ring=[],rad=.054;
    for(var corner=0;corner<4;corner++) for(var j=0;j<5;j++) {
      var a=(corner*90+j*22.5)*Math.PI/180, cx=corner===0||corner===3?1:-1, cy=corner<2?1:-1;
      ring.push([cx*(ext[k]-rad)+Math.cos(a)*rad,cy*(ext[k]-rad)+Math.sin(a)*rad,zs[k]]);
    }
    rings.push(ring);
  }
  for(var i=0;i<20;i++) {
    var j=(i+1)%20;
    tri([0,0,zs[0]],rings[0][i],rings[0][j]); tri([0,0,zs[3]],rings[3][j],rings[3][i]);
    for(var k=0;k<3;k++) {tri(rings[k][i],rings[k+1][i],rings[k+1][j]);tri(rings[k][i],rings[k+1][j],rings[k][j]);}
  }
  return meshMake(P,N,U,null);
}
var VS=`#version 300 es
precision highp float;
layout(location=0) in vec3 aPosition;
layout(location=1) in vec3 aNormal;
layout(location=4) in vec4 aP;
layout(location=5) in vec4 aS;
layout(location=6) in vec4 aM;
uniform mat4 uVP;
out vec3 vPos; out vec3 vNormal; out vec3 vLocal; out vec3 vOriginal;
flat out vec4 vData; flat out vec2 vLive;
void main(){
 float c=cos(aP.w),s=sin(aP.w); mat3 rot=mat3(1,0,0,0,c,s,0,-s,c);
 vec3 p=rot*(aPosition*aS.xyz)+aP.xyz;
 vPos=p; vNormal=rot*(aNormal/aS.xyz); vLocal=aPosition; vOriginal=aNormal;
 vData=vec4(aS.w,aM.x,aM.y,aP.x); vLive=aM.zw; gl_Position=uVP*vec4(p,1);
}`;
var FS=`#version 300 es
precision highp float;
in vec3 vPos; in vec3 vNormal; in vec3 vLocal; in vec3 vOriginal; flat in vec4 vData; flat in vec2 vLive;
uniform vec3 uA,uB,uHot,uEye;
uniform vec4 uMusic; // bass, treble, bar, blade
uniform vec3 uGrid; // cols, rows, level
out vec4 o;
float aa(float a,float b,float x){return smoothstep(a,b,x);}
void main(){
 vec3 N=normalize(vNormal),V=normalize(uEye-vPos),L=normalize(vec3(-.5,.8,1.8));
 vec3 tint=mix(uA,uB,vData.y), halfV=normalize(V+L);
 float diffuse=max(dot(N,L),0.0), spec=pow(max(dot(N,halfV),0.0),60.0);
 float blade=exp(-pow((vPos.x/uGrid.x+.5-uMusic.w)*16.0,2.0))*uMusic.z;
 float kind=vData.z, e=vData.x;
 vec3 col=vec3(.012)+tint*.015;
 if(kind<.5){
  float face=step(.9,abs(vOriginal.z));
  float edge=max(abs(vLocal.x),abs(vLocal.y));
  float bevel=1.0-face;
  float inset=1.0-aa(.346,.354,edge);
  float rim=aa(.347,.356,edge)*(1.0-aa(.362,.37,edge));
  float brushed=.975+.025*sin(vLocal.y*280.0);
  float seam=1.0-aa(.002,.009,abs(vLocal.y));
  float lamp=step(vOriginal.z,-.9);
  if(vLive.y<0.0)lamp=face; // reduced motion crossfades without turning the tile
  float lens=pow(max(0.0,1.0-dot(vLocal.xy,vLocal.xy)*5.6),1.8);
  float flutes=.68+.32*pow(.5+.5*cos(vLocal.x*116.0),3.0);
  float ribs=1.0-aa(.015,.025,abs(fract((vLocal.y+.35)*9.0)-.5));
  col=(vec3(.016)+tint*.02)*(.42+diffuse*.65)*brushed;
  col+=uHot*(spec*.075+bevel*(.025+diffuse*.17));
  // Recessed fluted glass, a small bright optical core, and a crisp metal rim.
  col+=tint*lamp*inset*(.012+e*(.18+flutes*.55+lens*.62))*(1.0-seam*.72)*(1.0-ribs*.2);
  col+=tint*rim*(.045+e*.23)+uHot*rim*spec*.08;
  col+=tint*bevel*(uMusic.x*.10+vLive.x*.16);
  col+=uHot*blade*(.04+bevel*.9);
  col+=tint*pow(1.0-max(dot(N,V),0.0),3.0)*(.1+uMusic.y*.14);
  // Fine machined witness marks; quiet faces still have readable material.
  float ticks=step(.32,abs(vLocal.y))*step(abs(vLocal.x+.29),.018)*step(vLocal.y,0.0);
  col+=uHot*ticks*.13*(1.0-e);
  // A fine spectrum witness along the lower edge, below the moving face.
  float meter=step(abs(vLocal.y+.31),.006)*step(abs(vLocal.x),.285);
  float meterFill=1.0-smoothstep(vLive.x*.57-.285,vLive.x*.57-.275,vLocal.x);
  col+=tint*meter*(.09+meterFill*vLive.x*.7);
  col+=uHot*bevel*max(0.0,vLive.y)*.16;
 } else if(kind<1.5){
  float q=max(abs(vLocal.x),abs(vLocal.y));
  col=(vec3(.009)+tint*.013)*(.4+diffuse*.5);
  col+=tint*(.025+uMusic.x*.13+e*.30)*aa(.34,.49,q);
  vec2 hole=abs(vLocal.xy)-vec2(.425);float screw=1.0-smoothstep(.017,.03,length(hole));
  col=mix(col,uHot*.12,screw);
  col+=uHot*spec*.08;
 } else if(kind<2.5){
  col=(vec3(.022)+tint*.018)*(.3+diffuse*.6)+uHot*spec*.35;
  col+=tint*(uMusic.x*.06+uGrid.z*.025+blade*.05);
 } else {
  col=tint*(.13+e*2.3)+uHot*e*.16;
 }
 o=vec4(col,1);
}`;
var BG=`#version 300 es
precision highp float;
in vec2 vUv; uniform vec3 uA,uB,uBg; uniform float uBass; out vec4 o;
void main(){vec2 p=vUv-.5;float halo=exp(-dot(p*vec2(1.4,1.8),p*vec2(1.4,1.8))*5.0);
 vec3 c=uBg*.5+mix(uA,uB,vUv.x)*halo*(.026+uBass*.09);
 // Broad reflected light under the wall and subtle plaster above it.
 float floorGlow=exp(-pow((vUv.y-.07)*12.0,2.0))*exp(-p.x*p.x*3.0);
 c+=mix(uA,uB,.4)*floorGlow*(.032+uBass*.16);
 c*=.98+.02*sin(vUv.y*900.0)*sin(vUv.x*1200.0);
 o=vec4(c,1);}`;
var cam=camNew(30,.1,200),gov=govNew({budgetMs:7});
var G=null,builtGen=-1,glFailed=false;
var POST={exposure:.95,bloom:.45,threshold:.6,knee:.4,radius:1,vignette:.25,grain:.014,aberration:0,saturation:1.12,time:0};
function buildGL(){
 postInit({samples:4,levels:4});
 var g={p:glProgram(VS,FS,'Beatgrid metal'),bg:glProgram(GLSL_FULLSCREEN_VS,BG,'Beatgrid backdrop'),tiles:glMesh(tileMesh()),sockets:glMesh(meshBox(1,1,1)),rails:glMesh(meshBox(1,1,1)),hinges:glMesh(meshBox(1,1,1))};
 glInstances(g.tiles,tileData,[[4,4],[5,4],[6,4]],12);
 glInstances(g.sockets,socketData,[[4,4],[5,4],[6,4]],12);
 glInstances(g.rails,railData,[[4,4],[5,4],[6,4]],12);
 glInstances(g.hinges,hingeData,[[4,4],[5,4],[6,4]],12);
 return g;
}
// Perspective-aware fit: include the nearest rail at both extremes of camera drift.
function wallDistance(aspect,yaw,pitch){
 var cy=Math.cos(yaw),sy=Math.sin(yaw),cp=Math.cos(pitch),sp=Math.sin(pitch);
 var f=1/Math.tan(cam.fov/2),distance=0,hw=cols/2+.34,hh=rows/2+.34;
 for(var xi=-1;xi<=1;xi+=2)for(var yi=-1;yi<=1;yi+=2)for(var zi=-1;zi<=1;zi+=2){
  var x=xi*hw,y=yi*hh,z=zi*.6;
  var X=cy*x-sy*z,Y=-sp*sy*x+cp*y-sp*cy*z,Z=cp*sy*x+sp*y+cp*cy*z;
  distance=Math.max(distance,Z+Math.max(Math.abs(X)*f/(aspect*.96),Math.abs(Y)*f/.94));
 }
 // Projected recentering removes the conservative one-sided margin in strips.
 return distance*(aspect>4?.93:aspect>2.4?.95:1);
}
function drawGL(f,dt){
 if(builtGen!==glGen){try{G=buildGL();builtGen=glGen;}catch(e){if(gl.isContextLost())return;glFailed=true;console.error('beatgrid: '+e.message);return;}}
 govBegin(gov);
 var scale=Math.min(1,1440/glH)*gov.scale;postSamples(gov.level<2?4:0);postResize(Math.round(glW*scale),Math.round(glH*scale));
 var a=glW/glH,yaw=.065+(reduced?0:Math.sin(time*.12)*.012),pitch=.045+(reduced?0:Math.sin(time*.09)*.009);
 camOrbit(cam,yaw,pitch,wallDistance(a,yaw,pitch));camUpdate(cam,a);
 // Centre the actual projected rail bounds rather than the wall's world origin.
 var boundsMinX=1e9,boundsMaxX=-1e9,boundsMinY=1e9,boundsMaxY=-1e9,m=cam.viewProj;
 for(var xi=-1;xi<=1;xi+=2)for(var yi=-1;yi<=1;yi+=2){
  var px=xi*(cols/2+.34),py=yi*(rows/2+.34),pw=m[3]*px+m[7]*py+m[15];
  var sx=(m[0]*px+m[4]*py+m[12])/pw,sy=(m[1]*px+m[5]*py+m[13])/pw;
  boundsMinX=Math.min(boundsMinX,sx);boundsMaxX=Math.max(boundsMaxX,sx);boundsMinY=Math.min(boundsMinY,sy);boundsMaxY=Math.max(boundsMaxY,sy);
 }
 cam.proj[8]+=(boundsMinX+boundsMaxX)*.5;cam.proj[9]+=(boundsMinY+boundsMaxY)*.5;
 m4Mul(cam.viewProj,cam.proj,cam.view);
 postBegin();gl.disable(gl.BLEND);gl.disable(gl.CULL_FACE);gl.disable(gl.DEPTH_TEST);gl.depthMask(true);gl.clearDepth(1);gl.clear(gl.DEPTH_BUFFER_BIT);
 var u=G.bg.u;gl.useProgram(G.bg.prog);gl.uniform3fv(u.uA,colT.accent);gl.uniform3fv(u.uB,colT.accent2);gl.uniform3fv(u.uBg,colT.bg);gl.uniform1f(u.uBass,bass.v);glDrawFullscreen();
 gl.enable(gl.DEPTH_TEST);gl.depthFunc(gl.LEQUAL);
 gl.useProgram(G.p.prog);u=G.p.u;gl.uniformMatrix4fv(u.uVP,false,cam.viewProj);gl.uniform3fv(u.uA,colT.accent);gl.uniform3fv(u.uB,colT.accent2);gl.uniform3fv(u.uHot,colT.hot);gl.uniform3fv(u.uEye,cam.eye);
 gl.uniform4f(u.uMusic,bass.v,treble.v,reduced?0:barFlash,blade);gl.uniform3f(u.uGrid,cols,rows,level.v);
 var n=0,hw=cols/2+.16,hh=rows/2+.16;
 // Backplate, extruded structural rails, and inset light strips.
 setInstance(railData,n++,0,0,-.45,0,cols+.65,rows+.65,.16,0,.5,2);
 setInstance(railData,n++,0,hh,-.12,0,cols+.66,.22,.4,0,.2,2);
 setInstance(railData,n++,0,-hh,-.12,0,cols+.66,.32,.4,0,.8,2);
 setInstance(railData,n++,-hw,0,-.12,0,.22,rows+.55,.4,0,.1,2);
 setInstance(railData,n++,hw,0,-.12,0,.22,rows+.55,.4,0,.9,2);
 var frameEnergy=.025+(reduced?Math.min(.08,level.v*.12):barFlash*.35);
 setInstance(railData,n++,0,hh,.09,0,cols+.46,.026,.016,frameEnergy,.15,3);
 setInstance(railData,n++,0,-hh+.13,.09,0,cols+.46,.018,.016,frameEnergy,.75,3);
 setInstance(railData,n++,-hw,0,.09,0,.026,rows+.32,.016,frameEnergy,.1,3);
 setInstance(railData,n++,hw,0,.09,0,.026,rows+.32,.016,frameEnergy,.9,3);
 // Honest beat ruler. In live mode there is exactly one pip, never a false meter.
 var pips=synced?Math.min(32,barBeats):1;
 if(f.size.height>=200) for(var i=0;i<pips;i++) {
  var active=synced?i===pip:true;
  setInstance(railData,n++,(i-(pips-1)/2)*.42,-hh,.10,0,.22,.045,.025,active?(reduced?.12:synced?.5:kick.pulse*.5):.015,i/Math.max(1,pips-1),3);
 }
 if(synced&&barBeats>0&&barBeats<=32&&f.size.height>=200) setInstance(railData,n++,(pip+phase-(barBeats-1)/2)*.42-.11,-hh-.075,.10,0,.045,.025,.015,.35,.3,3);
 gl.bindBuffer(gl.ARRAY_BUFFER,G.rails.inst);gl.bufferSubData(gl.ARRAY_BUFFER,0,railData);glDraw(G.rails,n);
 gl.bindBuffer(gl.ARRAY_BUFFER,G.sockets.inst);gl.bufferSubData(gl.ARRAY_BUFFER,0,socketData);glDraw(G.sockets,count);
 glDraw(G.hinges,count*2);
 gl.bindBuffer(gl.ARRAY_BUFFER,G.tiles.inst);gl.bufferSubData(gl.ARRAY_BUFFER,0,tileData);glDraw(G.tiles,count);
 POST.time=reduced?0:time;POST.bloom=.42+level.v*.25;postEnd(POST);govEnd(gov,dt);
 if(!statusNode&&typeof document!=='undefined'&&document.body){
  statusNode=document.createElement('div'); statusNode.style.cssText='position:fixed;left:5%;bottom:2.3%;font:10px ui-monospace,monospace;letter-spacing:1px;pointer-events:none;color:#aab7bb;opacity:.75';
  statusNode.textContent=statusText;document.body.appendChild(statusNode);
 }
 if(statusNode){
  statusNode.style.color=cssA[8];
  var labelSize=Math.max(9,Math.min(26,f.size.height*.022));
  statusNode.style.fontSize=labelSize+'px';
  var lx=-cols/2+.1,ly=-hh,lz=.12,mat=cam.viewProj,lw=mat[3]*lx+mat[7]*ly+mat[11]*lz+mat[15];
  statusNode.style.left=((mat[0]*lx+mat[4]*ly+mat[8]*lz+mat[12])/lw*.5+.5)*f.size.width+'px';
  statusNode.style.top=(.5-(mat[1]*lx+mat[5]*ly+mat[9]*lz+mat[13])/lw*.5)*f.size.height-labelSize*.55+'px';
  statusNode.style.bottom='auto';
 }
}
// Canvas fallback uses the identical clock, choreography and spring angles.
var cssA=[],cssB=[],cssKey='';
function cssPalette(){
 if(!colT.changed&&cssKey)return; cssKey=colT.k0+'|'+colT.k1;
 for(var i=0;i<32;i++){
  var t=i/31,r=colT.accent[0]*(1-t)+colT.accent2[0]*t,g=colT.accent[1]*(1-t)+colT.accent2[1]*t,b=colT.accent[2]*(1-t)+colT.accent2[2]*t;
  cssA[i]='rgb('+Math.round(Math.pow(Math.min(1,r),1/2.2)*255)+','+Math.round(Math.pow(Math.min(1,g),1/2.2)*255)+','+Math.round(Math.pow(Math.min(1,b),1/2.2)*255)+')';
 }
}
function draw2d(f){
 var ctx=fallbackCtx(f);if(!ctx)return;cssPalette();
 var w=f.size.width,h=f.size.height,unit=Math.min(w/(cols+1.6),h/(rows+1.8)),ox=(w-cols*unit)/2,oy=(h-rows*unit)/2;
 ctx.globalAlpha=1;ctx.fillStyle='#080c10';ctx.fillRect(0,0,w,h);
 ctx.fillStyle='#141a20';ctx.fillRect(ox-unit*.25,oy-unit*.25,cols*unit+unit*.5,rows*unit+unit*.5);
 for(var i=0;i<count;i++){
  var x=ox+(i%cols+.5)*unit,y=oy+((i/cols|0)+.5)*unit,hh=Math.max(.1,Math.abs(Math.cos(tileData[i*12+3])))*unit*.82;
  ctx.globalAlpha=1;ctx.fillStyle='#05080b';ctx.fillRect(x-unit*.46,y-unit*.46,unit*.92,unit*.92);
  ctx.fillStyle='#38444c';ctx.fillRect(x-unit*.42,y-hh/2,unit*.84,hh+unit*.04);
  ctx.fillStyle='#1d252d';ctx.fillRect(x-unit*.39,y-hh/2+unit*.02,unit*.78,Math.max(1,hh-unit*.02));
  var visibleLamp=reduced || Math.cos(tileData[i*12+3])<0;
  ctx.fillStyle=cssA[Math.min(31,(tileData[i*12+8]*31)|0)];ctx.globalAlpha=visibleLamp?Math.min(.85,glow[i]*1.8):0;
  ctx.fillRect(x-unit*.38,y-hh/2+unit*.03,unit*.76,Math.max(1,hh-unit*.05));
  ctx.globalAlpha=.3;ctx.fillStyle='#a5b3bd';ctx.fillRect(x-unit*.36,y-hh/2,unit*.72,Math.max(.6,unit*.012));
  ctx.globalAlpha=.6;ctx.fillStyle='#080c10';ctx.fillRect(x-unit*.39,y,unit*.78,Math.max(.5,unit*.012));
 }
 ctx.globalAlpha=.35+(reduced?.02:barFlash*.4);ctx.strokeStyle=cssA[8];ctx.lineWidth=1.5;ctx.strokeRect(ox-unit*.2,oy-unit*.2,cols*unit+unit*.4,rows*unit+unit*.4);
 ctx.globalAlpha=.7;ctx.fillStyle=cssA[8];ctx.font=Math.max(9,h*.022)+'px ui-monospace, monospace';ctx.textAlign='left';ctx.fillText(statusText,ox,oy+rows*unit+unit*.18);
 var n=synced?Math.min(32,barBeats):1;
 if(h>=200)for(var k=0;k<n;k++){ctx.globalAlpha=(synced?k===pip:kick.pulse>.15)?.9:.2;ctx.fillRect(w/2+(k-(n-1)/2)*unit*.42-unit*.11,oy+rows*unit+unit*.12,unit*.22,2);}
 ctx.globalAlpha=1;
}
viz.on('frame',function(f){
 if(!f||!f.size||!(f.size.width>0&&f.size.height>0))return;
 var dt=f.dt;if(!(dt>0))dt=.016;dt=Math.min(.25,dt);
 resizeGrid(f);colTheme(f.theme);colLift(colT.accent,.20);colLift(colT.accent2,.20);cssPalette();
 paletteBoost=Math.max(1,Math.min(1.8,Math.sqrt(.5/Math.max(.1,(colLuma(colT.accent)+colLuma(colT.accent2))*.5))));
 step(f,dt);
 if(gl&&!glFailed){if(glFrame())drawGL(f,dt);if(!glFailed)return;}
 if(statusNode)statusNode.style.display='none';draw2d(f);
});
