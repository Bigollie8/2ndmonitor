// Valves: an original procedural thermionic amplifier.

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

function meshPlane(w, d, segW, segD) {
  var P = [], N = [], U = [], I = [], nx = segW + 1;
  for (var j = 0; j <= segD; j++) for (var i = 0; i <= segW; i++) {
    P.push((i / segW - 0.5) * w, 0, (j / segD - 0.5) * d);
    N.push(0, 1, 0);
    U.push(i / segW, j / segD);
  }
  for (var z = 0; z < segD; z++) for (var x = 0; x < segW; x++) {
    var a = z * nx + x, b = a + nx;
    I.push(a, b, a + 1, a + 1, b, b + 1);
  }
  return meshMake(P, N, U, I);
}

function meshLathe(profile, segs) {
  var n = profile.length / 2, P = [], N = [], U = [], I = [];
  for (var i = 0; i < n; i++) {
    var a = i > 0 ? i - 1 : i, b = i < n - 1 ? i + 1 : i;
    if (profile[a * 2] === profile[i * 2] && profile[a * 2 + 1] === profile[i * 2 + 1]) a = i;
    if (profile[b * 2] === profile[i * 2] && profile[b * 2 + 1] === profile[i * 2 + 1]) b = i;
    if (a === b) { a = Math.max(0, i - 1); b = Math.min(n - 1, i + 1); }
    var dr = profile[b * 2] - profile[a * 2], dy = profile[b * 2 + 1] - profile[a * 2 + 1], l = Math.hypot(dr, dy) || 1;
    var nr = dy / l, ny = -dr / l, r = profile[i * 2], y = profile[i * 2 + 1];
    for (var j = 0; j <= segs; j++) {
      var ph = j / segs * Math.PI * 2, c = Math.cos(ph), s = Math.sin(ph);
      P.push(r * c, y, r * s); N.push(nr * c, ny, nr * s); U.push(j / segs, i / (n - 1));
    }
  }
  for (var p = 0; p < n - 1; p++) for (var q = 0; q < segs; q++) {
    var v0 = p * (segs + 1) + q, v1 = v0 + segs + 1;
    I.push(v0, v1, v0 + 1, v0 + 1, v1, v1 + 1);
  }
  return meshFixWinding(meshMake(P, N, U, I));
}

function meshCylinder(rTop, rBottom, h, segs, caps) {
  var y = h / 2, prof = caps
    ? [0, -y, rBottom, -y, rBottom, -y, rTop, y, rTop, y, 0, y]
    : [rBottom, -y, rTop, y];
  return meshLathe(prof, segs);
}

function meshTorus(R, r, segR, segTube) {
  var P = [], N = [], U = [], I = [];
  for (var i = 0; i <= segR; i++) {
    var a = i / segR * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
    for (var j = 0; j <= segTube; j++) {
      var b = j / segTube * Math.PI * 2, cb = Math.cos(b), sb = Math.sin(b);
      P.push((R + r * cb) * ca, r * sb, (R + r * cb) * sa);
      N.push(cb * ca, sb, cb * sa);
      U.push(i / segR, j / segTube);
    }
  }
  for (var x = 0; x < segR; x++) for (var y = 0; y < segTube; y++) {
    var p = x * (segTube + 1) + y, q = p + segTube + 1;
    I.push(p, p + 1, q, p + 1, q + 1, q);
  }
  return meshFixWinding(meshMake(P, N, U, I));
}

function meshTube(path, radius, radialSegs, closed) {
  var n = path.length / 3, P = [], N = [], U = [], I = [], T = [], Fr = [], i;
  for (i = 0; i < n; i++) {
    var a = closed ? (i + n - 1) % n : Math.max(i - 1, 0), b = closed ? (i + 1) % n : Math.min(i + 1, n - 1);
    var tx = path[b * 3] - path[a * 3], ty = path[b * 3 + 1] - path[a * 3 + 1], tz = path[b * 3 + 2] - path[a * 3 + 2];
    var l = Math.hypot(tx, ty, tz) || 1;
    T.push(tx / l, ty / l, tz / l);
  }
  // first normal: anything not parallel to the first tangent
  var nx = Math.abs(T[1]) < 0.9 ? 0 : 1, ny = Math.abs(T[1]) < 0.9 ? 1 : 0, nz = 0;
  for (i = 0; i < n; i++) {
    var ux = T[i * 3], uy = T[i * 3 + 1], uz = T[i * 3 + 2], d = nx * ux + ny * uy + nz * uz;
    nx -= ux * d; ny -= uy * d; nz -= uz * d;
    var ln = Math.hypot(nx, ny, nz) || 1; nx /= ln; ny /= ln; nz /= ln;
    Fr.push(nx, ny, nz, uy * nz - uz * ny, uz * nx - ux * nz, ux * ny - uy * nx);
  }
  var rings = closed ? n + 1 : n;
  for (i = 0; i < rings; i++) {
    var s = i % n, t = i / (rings - 1), r = typeof radius === 'function' ? radius(t) : radius;
    for (var j = 0; j <= radialSegs; j++) {
      var ph = j / radialSegs * Math.PI * 2, c = Math.cos(ph), sn = Math.sin(ph);
      var ox = Fr[s * 6] * c + Fr[s * 6 + 3] * sn, oy = Fr[s * 6 + 1] * c + Fr[s * 6 + 4] * sn, oz = Fr[s * 6 + 2] * c + Fr[s * 6 + 5] * sn;
      P.push(path[s * 3] + ox * r, path[s * 3 + 1] + oy * r, path[s * 3 + 2] + oz * r);
      N.push(ox, oy, oz); U.push(j / radialSegs, t);
    }
  }
  for (i = 0; i < rings - 1; i++) for (var q = 0; q < radialSegs; q++) {
    var v0 = i * (radialSegs + 1) + q, v1 = v0 + radialSegs + 1;
    I.push(v0, v1, v0 + 1, v0 + 1, v1, v1 + 1);
  }
  return meshFixWinding(meshMake(P, N, U, I));
}

function meshFixWinding(mesh) {
  var p = mesh.pos, nm = mesh.nrm, ix = mesh.idx;
  for (var t = 0; t < ix.length; t += 3) {
    var a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    var ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    var vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    var fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
    var d = fx * (nm[a] + nm[b] + nm[c]) + fy * (nm[a + 1] + nm[b + 1] + nm[c + 1]) + fz * (nm[a + 2] + nm[b + 2] + nm[c + 2]);
    if (d < 0) { var sw = ix[t + 1]; ix[t + 1] = ix[t + 2]; ix[t + 2] = sw; }
  }
  return mesh;
}

function meshTransform(mesh, m) {
  var p = mesh.pos, nm = mesh.nrm;
  for (var i = 0; i < p.length; i += 3) {
    var x = p[i], y = p[i + 1], z = p[i + 2];
    p[i] = m[0] * x + m[4] * y + m[8] * z + m[12];
    p[i + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
    p[i + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
    x = nm[i]; y = nm[i + 1]; z = nm[i + 2];
    var nx = m[0] * x + m[4] * y + m[8] * z, ny = m[1] * x + m[5] * y + m[9] * z, nz = m[2] * x + m[6] * y + m[10] * z;
    var l = Math.hypot(nx, ny, nz) || 1;
    nm[i] = nx / l; nm[i + 1] = ny / l; nm[i + 2] = nz / l;
  }
  return mesh;
}

function meshMerge(list, tagParts) {
  var P = [], N = [], U = [], I = [], base = 0;
  for (var m = 0; m < list.length; m++) {
    var s = list[m], n = s.pos.length / 3, i;
    for (i = 0; i < s.pos.length; i++) { P.push(s.pos[i]); N.push(s.nrm[i]); }
    for (i = 0; i < n; i++) U.push(tagParts ? m : (s.uv ? s.uv[i * 2] : 0), s.uv ? s.uv[i * 2 + 1] : 0);
    if (s.idx) for (i = 0; i < s.idx.length; i++) I.push(s.idx[i] + base);
    else for (i = 0; i < n; i++) I.push(base + i);
    base += n;
  }
  return meshMake(P, N, U, I);
}
//// /KIT:mesh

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

// ── VALVES: scene, materials and shared audio state ───────────────────────
var T=0, drift=0, bass=envNew(.04,.35), mid=envNew(.06,.5), treble=envNew(.03,.23), thermal=envNew(.6,1.8);
var kick=beatNew(.22), snare=beatNew(.25), hat=beatNew(.15), needle=springNew(3.8,.72),needleR=springNew(3.4,.76);
var energy=new Float32Array(8), pops=new Float32Array(8), thermalPulse=envNew(.28,.5), hitGlow=0, hatTravel=1, hatValve=0;
var cam=camNew(32,.1,100), gov=govNew({budgetMs:6}), G=null, builtGen=-1, glFailed=false;
var POST={exposure:1.05,bloom:.60,threshold:.85,knee:.65,radius:1,vignette:.23,grain:.018,aberration:0,saturation:1,time:0};
var model=m4(), identity=m4(), plateY=.9, scratchCol=new Float32Array(3);
function stepAudio(f,dt){
 var b=f.bands||{},o=f.onset||{},paused=f.playback && f.playback.playing===false, gain=paused?0:1;
 T+=dt;if(!f.reducedMotion)drift+=dt;
 envStep(bass,(b.bass||0)*gain,dt);envStep(mid,(b.mid||0)*gain,dt);envStep(treble,(b.treble||0)*gain,dt);envStep(thermal,(f.level||0)*gain,dt);
 beatStep(kick,(o.kick||0)*gain,dt,.17);beatStep(snare,(o.snare||0)*gain,dt,.18);beatStep(hat,(o.hat||0)*gain,dt,.16);
 envStep(thermalPulse,kick.pulse,dt);
 hitGlow=f.reducedMotion?thermalPulse.v*.35:kick.pulse;
 springStep(needle,clamp01(bass.v*1.2+thermal.v*.35+kick.pulse*.55),dt);
 springStep(needleR,clamp01(mid.v*1.5+thermal.v*.25+kick.pulse*.48),dt);
 hatTravel=Math.min(1,hatTravel+dt/ .42);if(hat.hit&&!f.reducedMotion){hatTravel=0;hatValve=hat.count%8;}
 var bins=viz.bins(8),mean=0;for(var i=0;i<8;i++)mean+=(bins[i]||0)/8;
 // Remove the common loudness floor, preserving spectral peaks rather than pinning all tubes high.
 for(var i=0;i<8;i++){var x=clamp01(((bins[i]||0)-mean*.50-.018)*2.5)*gain;energy[i]+=(x-energy[i])*expK(dt,x>energy[i]?.04:.25);pops[i]*=Math.exp(-dt/.18);}
 if(snare.hit&&!f.reducedMotion)pops[4+snare.count%4]=Math.min(1,snare.strength*1.7);
}
var VS=`#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;layout(location=1) in vec3 aNormal;layout(location=2) in vec2 aUv;layout(location=3) in vec3 aInfo;
uniform mat4 uVP,uModel;uniform sampler2D uWave;uniform float uReduced,uMirror;
out vec3 vP,vN;out vec2 vUv;flat out vec3 vInfo;
void main(){vec3 p=aPos;if(aInfo.x==6.0){p.x+=(texture(uWave,vec2(fract(p.y*.37+aInfo.y*.13),.5)).r-.5)*.025*(1.0-uReduced);}
 vec4 w=uModel*vec4(p,1);vP=w.xyz;vN=mat3(uModel)*aNormal;vUv=aUv;vInfo=aInfo;if(uMirror>0.5)w.y=1.865-w.y;gl_Position=uVP*w;}`;
var COMMON=`
precision highp float;
in vec3 vP,vN;in vec2 vUv;flat in vec3 vInfo;
uniform vec3 uEye,uA,uB,uHot;uniform vec4 uAudio;uniform float uEnergy[8],uPops[8],uTime,uNeedle,uKick,uHatTravel,uHatValve,uReduced;uniform vec2 uResolution;uniform sampler2D uPrint;
out vec4 outColor;
vec3 studio(vec3 d){
 float bar=pow(max(0.0,1.0-abs(d.x+.48)*2.9),14.0)*smoothstep(-.2,.5,d.y);
 float rim=pow(max(0.0,1.0-abs(d.x-.7)*4.0),18.0)*smoothstep(-.1,.4,d.y);
 return vec3(.005)+vec3(.012)*max(d.y,0.0)+uHot*bar*2.4+mix(uB,vec3(1),.68)*rim*1.8;
}
float ember(int i){return .065*(1.0+.08*sin(uTime*.6283+float(i)*.83));}
float power(int i){return ember(i)+uAudio.w*.13+uEnergy[i]*.30+(i<4?uAudio.x*.12:uAudio.y*.18)+(i<4?uKick*1.5:uPops[i]*2.4);}
float height(int i){return .09+uEnergy[i]*.78;}
vec3 backdrop(vec2 uv){vec2 p=uv-vec2(.5,.48);float halo=exp(-dot(p*vec2(1.3,2.1),p*vec2(1.3,2.1))*6.0);return vec3(.0035)+mix(uA,uB,.6)*halo*(.035+uAudio.w*.022);}

`;
var FS='#version 300 es\n'+COMMON+`
uniform sampler2D uReflection;
void main(){
 vec3 N=normalize(vN),V=normalize(uEye-vP),R=reflect(-V,N);int mat=int(vInfo.x+.5);int tube=clamp(int(vInfo.y+.5),0,7);
 vec3 base=vec3(.075,.083,.088);float metal=.75,rough=.3;
 if(mat==14){base=vec3(.055,.06,.065);rough=.12;metal=.95;}
 if(mat==1){base=vec3(.65);rough=.09;metal=1.0;}
 if(mat==2){base=vec3(.018,.019,.021);rough=.62;metal=.15;}
 if(mat==3){base=vec3(.028,.032,.034);rough=.35;metal=.65;}
 if(mat==4){base=vec3(.12,.125,.13);base*=.7+.3*smoothstep(.2,.8,fract(vP.y*25.0));rough=.42;}
 if(mat==5){base=vec3(.21,.23,.22);rough=.55;metal=.5;}
 if(mat==16){base=vec3(.14,.15,.16);rough=.18;metal=.96;}
 if(mat==9){base=vec3(.24);rough=.23;N=normalize(N+vec3(sin(atan(vN.x,vN.z)*100.0)*.055,0,0));}
 vec3 L=normalize(vec3(-.5,.8,1)),H=normalize(L+V);
 float nl=max(dot(N,L),0.0),spec=pow(max(dot(N,H),0.0),mix(150.0,16.0,rough));
 vec3 c=base*(.10+nl*.5)*(1.0-metal*.92)+studio(R)*mix(vec3(.05),base,metal)*1.6+spec*uHot*.38;
 if(mat==9){c*=.85+.15*sin(vUv.x*400.0);}
 if(mat==0){float brushed=.94+.06*sin(vP.y*1900.0+vP.x*5.0);c*=brushed;}
 // Eight local lights: grazing falloff preserves dark cylinder sides and metal reflections.
 if(mat==0||mat==1||mat==3||mat==4||mat==5||mat==14||mat==16){
 for(int i=0;i<8;i++){float sc=i<4?1.0:.48;vec3 q=vec3(-2.55+float(i%4)*1.7,.98+sc*.9,i<4?0.0:1.03);vec3 delta=q-vP;float d=dot(delta,delta);vec3 l=normalize(delta);
 c+=mix(uA,uB,.65)*power(i)*.14*max(dot(N,l),0.0)/(.18+d);
 if(mat==16)c+=mix(uA,uB,.65)*power(i)*pow(max(dot(N,normalize(l+V)),0.0),32.0)*.8/(.3+d);
 if(mat==14&&vP.y>.90){float r=length(vP.xz-q.xz);c*=1.0-.45*exp(-r*r*8.0);c+=uB*power(i)*.12*exp(-r*r*1.4);
 } }
 if(mat==14&&vP.y>.90)c+=texture(uReflection,gl_FragCoord.xy/uResolution).rgb*.62;
 }
 if(mat==6){float core=pow(abs(dot(N,V)),5.0);c=uA*power(tube)*1.8+mix(uA,uHot,.30)*core*power(tube)*3.0;}
 if(mat==7){float sc=tube<4?1.0:.48;float h=(vP.y-.98)/sc/2.05;float top=height(tube);float fill=1.0-smoothstep(top-.06,top+.06,h);float edge=exp(-pow((h-top)*22.0,2.0));c=uB*(.018+fill*power(tube)*.9+edge*power(tube)*.8);}
 if(mat==8){vec3 ink=texture(uPrint,vUv).rgb;c=pow(ink,vec3(2.2))*(.32+nl*.3)+studio(R)*.025;}
 if(mat==10){c=uA*(.32+uAudio.z*.8);}
 if(mat==11){vec2 q=vUv*2.0-1.0;float r=length(q),a=atan(q.y,q.x);float wedge=.14+(1.0-clamp(uNeedle,0.0,1.0))*.95;float mask=smoothstep(wedge,wedge+.05,abs(a-1.5708));c=mix(vec3(.006),uB*(1.2+.5*uAudio.w),mask)*(1.0-smoothstep(.78,1.0,r));c+=uHot*.25*exp(-r*r*60.0);}
 if(mat==12){vec3 bg=backdrop(gl_FragCoord.xy/uResolution);float fade=exp(-dot(vP.xz,vP.xz)*.012);float shadow=exp(-pow(vP.x/5.2,4.0)-pow(vP.z/2.4,4.0));vec3 floorC=vec3(.0035)+mix(uA,uB,.65)*(.025+uAudio.w*.025)*exp(-pow(vP.x/6.5,2.0)-pow((vP.z+1.7)/4.0,2.0));floorC*=1.0-shadow*.92;c=mix(bg,floorC,fade);outColor=vec4(c,1);return;}
 c*=.86+.14*smoothstep(-.2,1.2,vP.y);
 outColor=vec4(c,1);
}`;
// A separate half-resolution emissive pass is mirrored about the physical deck plane.
var REFLECTION='#version 300 es\n'+COMMON+`
void main(){int tube=clamp(int(vInfo.y+.5),0,7);float sc=tube<4?1.0:.48;float h=(vP.y-.98)/(2.05*sc);float top=height(tube);float fill=smoothstep(.03,.18,h)*(1.0-smoothstep(top-.05,top+.10,h));vec3 c=uB*fill*power(tube)*.7;
 if(vInfo.x==6.0)c=uA*power(tube)*2.8;
 if(vInfo.x>14.5)c*=pow(abs(dot(normalize(vN),normalize(uEye-vP))),2.0)*.35;
 c*=exp(-h*.7);outColor=vec4(c,1);}
`;
var GLASS='#version 300 es\n'+COMMON+`
void main(){vec3 N=normalize(vN),V=normalize(uEye-vP);float nv=abs(dot(N,V));float f=pow(1.0-nv,3.5);vec3 R=reflect(-V,N);
 int tube=clamp(int(vInfo.y+.5),0,7);float sc=tube<4?1.0:.48;float h=(vP.y-.98)/(2.05*sc);
 if(vInfo.x>14.5){float top=height(tube);float fill=smoothstep(.04,.20,h)*(1.0-smoothstep(top-.04,top+.13,h));float edge=exp(-pow((h-top)*15.0,2.0));float radial=pow(nv,1.5);float a=(fill*.18+edge*.10)*radial;vec3 c=uB*power(tube)*a*2.4;outColor=vec4(c,a*.18);return;}
 vec3 c=studio(R)*(.05+f*.55);float getter=smoothstep(.87,.98,vUv.y);
 c+=mix(vec3(.035),uB,.16)*getter*(.25+.6*f);
 float stripe=pow(max(0.0,dot(N,normalize(vec3(-.6,.15,1)))),75.0);
 c+=uHot*stripe*.44;c+=uB*f*(.055+uAudio.z*.12);
 float foot=exp(-pow((h-.07)*65.0,2.0));c+=mix(uA,uHot,.4)*foot*(.06+f*.4);
 // A restrained thermal halo gives the silent heaters depth; highs travel independently up the shoulders.
 c+=uA*power(tube)*pow(nv,3.0)*.035*smoothstep(.05,.25,h)*(1.0-smoothstep(.85,1.15,h));
 float travel=fract(uTime*.28+float(tube)*.13);float glint=exp(-pow((h-(.55+travel*.7))*40.0,2.0))*pow(max(0.0,dot(N,normalize(vec3(.5,.2,1)))),24.0);
 float hatGlint=exp(-pow((h-(.15+uHatTravel*1.1))*38.0,2.0))*(1.0-uHatTravel)*step(abs(float(tube)-uHatValve),.1);
 hatGlint*=pow(max(0.0,dot(N,normalize(vec3(.5,.2,1)))),24.0);
 c+=uHot*(glint*uAudio.z*.9+hatGlint*1.1)*(1.0-uReduced);
 float alpha=.018+f*.17+getter*.20+stripe*.07;
 outColor=vec4(c,alpha);
}`;
var BG=`#version 300 es
precision highp float;in vec2 vUv;out vec4 o;uniform vec3 uA,uB;uniform float uLevel;
void main(){vec2 p=vUv-vec2(.5,.48);float halo=exp(-dot(p*vec2(1.3,2.1),p*vec2(1.3,2.1))*6.0);vec3 c=vec3(.0035)+mix(uA,uB,.6)*halo*(.035+uLevel*.022);o=vec4(c,1);}`;

var DUSTVS=`#version 300 es
precision highp float;uniform mat4 uVP;uniform float uTime,uScale;out float vLight;
float hash(float n){return fract(sin(n*127.1)*43758.5453);}
void main(){float i=float(gl_VertexID);float x=(hash(i+1.0)-.5)*6.8;float y=1.2+fract(hash(i+14.0)+uTime*.007)*2.8;float z=(hash(i+48.0)-.5)*2.7;x+=sin(uTime*.12+i)*.11;vec4 p=uVP*vec4(x,y,z,1);gl_Position=p;float nearMote=step(.92,hash(i+77.0));gl_PointSize=(1.4+hash(i+91.0)*2.2+nearMote*6.0)*uScale;vLight=(.10+hash(i+24.0)*.2)*exp(-pow((y-2.1)*.8,2.0))*(1.0-nearMote*.7);}`;
var DUSTFS=`#version 300 es
precision highp float;in float vLight;uniform vec3 uA;uniform float uTreble;out vec4 o;void main(){float d=length(gl_PointCoord-.5);float a=exp(-d*d*18.0)*(1.0-smoothstep(.4,.5,d))*vLight*(.15+uTreble);o=vec4(uA*a,a);}`;

// Rounded solids: the bevel has actual vertices and normals, not a painted edge.
function roundBox(w,h,d,r){
 var P=[],N=[],U=[],I=[],H=[w/2,h/2,d/2],faces=[[0,1,2,1],[0,2,1,-1],[1,2,0,1],[1,0,2,-1],[2,0,1,1],[2,1,0,-1]];
 for(var f=0;f<6;f++){var F=faces[f],u=F[1],v=F[2],a=F[0],base=P.length/3;
 var ux=[-H[u],-H[u]+r*.25,-H[u]+r,H[u]-r,H[u]-r*.25,H[u]],vy=[-H[v],-H[v]+r*.25,-H[v]+r,H[v]-r,H[v]-r*.25,H[v]];
 for(var j=0;j<6;j++)for(var i=0;i<6;i++){var p=[0,0,0];p[a]=H[a]*F[3];p[u]=ux[i];p[v]=vy[j];var c=p.map(function(x,k){return Math.max(-H[k]+r,Math.min(H[k]-r,x));});var n=[p[0]-c[0],p[1]-c[1],p[2]-c[2]],len=Math.hypot(n[0],n[1],n[2]);for(var k=0;k<3;k++){N.push(n[k]/len);P.push(c[k]+n[k]/len*r);}U.push(i/5,j/5);}
 for(var y=0;y<5;y++)for(var x=0;x<5;x++){var b=base+y*6+x;I.push(b,b+1,b+6,b+1,b+7,b+6);}}
 return meshFixWinding(meshMake(P,N,U,I));
}
function disk(r,segs){var P=[0,0,0],N=[0,0,1],U=[.5,.5],I=[];for(var i=0;i<=segs;i++){var a=i/segs*6.283185;P.push(Math.cos(a)*r,Math.sin(a)*r,0);N.push(0,0,1);U.push(.5+Math.cos(a)*.5,.5+Math.sin(a)*.5);if(i>0)I.push(0,i,i+1);}return meshMake(P,N,U,I);}
function quad(w,h){return meshMake([-w/2,-h/2,0,w/2,-h/2,0,w/2,h/2,0,-w/2,h/2,0],[0,0,1,0,0,1,0,0,1,0,0,1],[0,0,1,0,1,1,0,1],[0,1,2,0,2,3]);}
// Catmull-Rom resampling removes visible polygon breaks along the glass shoulders.
function smoothProfile(p){var out=[],n=p.length/2;for(var i=0;i<n-1;i++)for(var j=0;j<6;j++){var t=j/6,t2=t*t,t3=t2*t;for(var c=0;c<2;c++){var a=p[Math.max(0,i-1)*2+c],b=p[i*2+c],d=p[(i+1)*2+c],e=p[Math.min(n-1,i+2)*2+c];out.push(Math.max(0,.5*((2*b)+(-a+d)*t+(2*a-5*b+4*d-e)*t2+(-a+3*b-3*d+e)*t3)));}}out.push(p[p.length-2],p[p.length-1]);return out;}
function buildGL(){
 postInit({samples:4,levels:4});var lists=[[],[]],infos=[[],[]],reflected=[],refInfo=[],M=m4();
 function add(mesh,mat,id,x,y,z,scale,pitch,roll,group){group=group||0;m4Model(M,x||0,y||0,z||0,0,pitch||0,roll||0,scale||1);meshTransform(mesh,M);lists[group].push(mesh);if(mat==6||mat==7||mat==15){reflected.push(mesh);for(var rv=0;rv<mesh.pos.length/3;rv++)refInfo.push(mat,id||0,0);}for(var v=0;v<mesh.pos.length/3;v++)infos[group].push(mat,id||0,0);}
 function box(w,h,d,r,mat,x,y,z){add(roundBox(w,h,d,r),mat,0,x,y,z);}
 function cyl(r,h,mat,x,y,z,pitch){add(meshCylinder(r,r,h,48,true),mat,0,x,y,z,1,pitch);}
 box(9.7,.8,3.5,.12,0,0,.46,0);box(9.58,.075,3.42,.035,14,0,.895,0);box(9.35,.09,3.25,.04,2,0,.04,0);
 add(meshPlane(900,900,1,1),12,0,0,-.16,0);
 for(var side=-1;side<=1;side+=2){
 cyl(.26,.21,2,side*3.9,-.05,1.05);cyl(.26,.21,2,side*3.9,-.05,-1.05);
 box(1.32,1.25,1.8,.16,3,side*3.95,1.55,-.47);
 box(1.38,.12,1.86,.05,1,side*3.95,.98,-.47);
 // Laminated iron stack and bell cover on the transformer.
 for(var j=0;j<12;j++)box(1.35,.028,1.42,.014,0,side*3.95,1.12+j*.065,-.47);
 box(1.21,.21,1.7,.09,3,side*3.95,2.14,-.47);
 for(var dz=-1;dz<=1;dz+=2)for(var dx=-1;dx<=1;dx+=2)cyl(.052,.055,1,side*3.95+dx*.52,2.26,-.47+dz*.65);
 }
 for(var k=0;k<3;k++){var xx=(k-1)*1.7;cyl(.32,1.08,16,xx,1.45,-1.08);add(meshTorus(.3,.035,48,8),1,0,xx,2.01,-1.08);cyl(.24,.025,2,xx,2.02,-1.08);}
 var profile=smoothProfile([.32,0,.43,.06,.49,.19,.52,.38,.53,.7,.53,1.78,.525,2.0,.50,2.15,.45,2.3,.34,2.43,.18,2.5,.06,2.51,.025,2.58,0,2.59]);
 for(var ti=0;ti<8;ti++){
 var small=ti>=4,sc=small?.48:1,x=-2.55+(ti%4)*1.7,z=small?1.03:0;
 add(meshLathe(profile,72),0,ti,x,.98,z,sc,0,0,1);
 add(meshCylinder(.38,.38,1.95,40,false),15,ti,x,.98+1.07*sc,z,sc,0,0,1);
 add(meshCylinder(.14,.17,.38,24,true),5,ti,x,.98+.24*sc,z,sc);
 add(meshTorus(.42,.022,64,8),1,ti,x,.98+.12*sc,z,sc);
 for(var lead=-1;lead<=1;lead+=2)add(meshTube([lead*.21,.12,.12,lead*.12,.33,.13,lead*.065,.52,.19],.014,8,false),1,ti,x,.98,z,sc);
 add(meshLathe([0,0,.43,0,.47,.035,.47,.19,.44,.25,0,.25],48),2,ti,x,.91,z,sc);
 add(meshTorus(.46,.035,48,8),1,ti,x,.95,z,sc);
 // Mica supports, twin plates, cooling ribs and independent support rods.
 for(var y=0;y<2;y++)add(meshCylinder(.39,.39,.035,40,true),5,ti,x,.98+(y?2.05:.45)*sc,z,sc);
 for(var side=-1;side<=1;side+=2){
 add(meshCylinder(.022,.022,1.84,12,true),1,ti,x+side*.32*sc,.98+1.25*sc,z,sc);
 add(roundBox(.19,1.45,.32,.035),4,ti,x+side*.20*sc,.98+1.25*sc,z,sc);
 for(var rr=0;rr<9;rr++)add(meshBox(.23,.022,.35),4,ti,x+side*.20*sc,.98+(.60+rr*.16)*sc,z,sc);
 add(meshCylinder(.019,.019,1.66,10,true),6,ti,x+side*.065*sc,.98+1.25*sc,z+.19*sc,sc);
 }
 // A thin physical ionised sheet is visible through the two slotted plates.
 add(roundBox(.17,1.48,.21,.02),7,ti,x,.98+1.25*sc,z,sc);
 add(meshTube([-.065,.45,.19,-.065,1.9,.19,-.04,2.0,.19,.04,2.0,.19,.065,1.9,.19,.065,.45,.19],.012,8,false),6,ti,x,.98,z,sc);
 add(meshTorus(.21,.018,36,6),1,ti,x,.98+2.22*sc,z,sc);
 for(var pp=0;pp<8;pp++){var a=pp*6.283/8;add(meshCylinder(.018,.018,.14,8,true),1,ti,x+Math.cos(a)*.32*sc,.93,z+Math.sin(a)*.32*sc,sc);}
 }
 // Printed fascia, recessed instruments, tuning eye, and knurled controls.
 add(quad(9.32,.70),8,0,0,.46,1.758);
 for(var si=-1;si<=1;si+=2){
 add(meshTorus(.32,.035,64,10),1,0,si*2.55,.46,1.79,1,Math.PI/2);
 add(disk(.30,64),13,0,si*2.55,.46,1.797);
 add(meshLathe([0,-.08,.20,-.08,.245,-.05,.245,.05,.22,.10,0,.10],72),9,0,si*4.05,.46,1.83,1,Math.PI/2);add(meshTorus(.215,.012,72,6),1,0,si*4.05,.46,1.934,1,Math.PI/2);cyl(.13,.14,9,si*1.18,.46,1.83,Math.PI/2);
 add(meshBox(.015,.1,.01),1,0,si*4.05,.58,1.926);
 }
 add(meshTorus(.20,.028,48,8),1,0,0,.45,1.80,1,Math.PI/2);add(disk(.183,48),11,0,0,.45,1.805);
 add(disk(.025,24),10,0,.49,.45,1.81);
 // Countersunk fasteners across the fascia and the top deck.
 for(var xx=-1;xx<=1;xx+=2)for(var yy=-1;yy<=1;yy+=2){cyl(.045,.015,1,xx*4.62,.46+yy*.27,1.765,Math.PI/2);add(meshBox(.05,.008,.009),2,0,xx*4.62,.46+yy*.27,1.778);}
 for(var tx=-1;tx<=1;tx+=2)for(var tz=-1;tz<=1;tz+=2)cyl(.055,.02,1,tx*4.60,.943,tz*1.5);
 var reflectionMesh=meshMerge(reflected);reflectionMesh.bary=new Float32Array(refInfo);
 var merged=meshMerge(lists[0]);merged.bary=new Float32Array(infos[0]);var glass=meshMerge(lists[1]);glass.bary=new Float32Array(infos[1]);
 // Text and dial faces are drawn once into local textures; there are no external assets.
 var c=document.createElement('canvas');c.width=2048;c.height=256;var ctx=c.getContext('2d');ctx.fillStyle='#34383a';ctx.fillRect(0,0,2048,256);ctx.fillStyle='#b9bfbd';ctx.textAlign='center';
 ctx.font='500 18px sans-serif';ctx.fillText('V A L V E S',1024,22);
 ctx.font='13px sans-serif';ctx.fillText('INPUT',765,239);ctx.fillText('BALANCE',1283,239);
 var print=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,print);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,c);gl.generateMipmap(gl.TEXTURE_2D);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
 c.width=512;c.height=512;ctx=c.getContext('2d');ctx.fillStyle='#ccd0c3';ctx.fillRect(0,0,512,512);ctx.strokeStyle='#323a36';ctx.fillStyle='#323a36';ctx.lineWidth=3;
 for(var t=0;t<=20;t++){var a=Math.PI*(1.12+t*.038),r=t%5===0?166:178;ctx.beginPath();ctx.moveTo(256+Math.cos(a)*r,334+Math.sin(a)*r);ctx.lineTo(256+Math.cos(a)*199,334+Math.sin(a)*199);ctx.stroke();}
 ctx.font='22px sans-serif';ctx.textAlign='center';ctx.fillText('−20   −10    0   +3',256,178);ctx.font='500 31px sans-serif';ctx.fillText('VU',256,268);ctx.font='15px sans-serif';ctx.fillText('THERMIONIC',256,403);
 var dial=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,dial);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,c);gl.generateMipmap(gl.TEXTURE_2D);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false);
 var nm=meshMake([-.009,0,0,.009,0,0,.003,.25,0,-.003,.25,0],[0,0,1,0,0,1,0,0,1,0,0,1],null,[0,1,2,0,2,3]);nm.bary=new Float32Array([2,0,0,2,0,0,2,0,0,2,0,0]);
 return {reflection:rtNew({hdr:true}),refMesh:glMesh(reflectionMesh),refProgram:glProgram(VS,REFLECTION,'valves mirrored emitters'),solid:glMesh(merged),glass:glMesh(glass),needle:glMesh(nm),p:glProgram(VS,FS.replace('if(mat==10)', 'if(mat==13){c=pow(texture(uDial,vUv).rgb,vec3(2.2))*.45;}\n if(mat==10)').replace('uniform sampler2D uPrint;','uniform sampler2D uPrint,uDial;'),'valves metal'),g:glProgram(VS,GLASS,'valves glass'),bg:glProgram(GLSL_FULLSCREEN_VS,BG,'valves backdrop'),print:print,dial:dial,dust:glProgram(DUSTVS,DUSTFS,'valves dust')};
}
function uniforms(p,f){var u=p.u;gl.useProgram(p.prog);gl.uniformMatrix4fv(u.uVP,false,cam.viewProj);gl.uniformMatrix4fv(u.uModel,false,identity);gl.uniform3fv(u.uEye,cam.eye);gl.uniform3fv(u.uA,colT.accent);gl.uniform3fv(u.uB,colT.accent2);gl.uniform3fv(u.uHot,colT.hot);gl.uniform4f(u.uAudio,bass.v,mid.v,treble.v+hat.pulse*.2,thermal.v);gl.uniform1fv(u.uEnergy,energy);gl.uniform1fv(u.uPops,pops);gl.uniform1f(u.uMirror,0);gl.uniform1i(u.uReflection,4);gl.uniform1f(u.uTime,T);gl.uniform1f(u.uKick,hitGlow);gl.uniform1f(u.uHatTravel,hatTravel);gl.uniform1f(u.uHatValve,hatValve);gl.uniform2f(u.uResolution,post.scene.w,post.scene.h);gl.uniform1f(u.uNeedle,clamp01(thermal.v*1.4));gl.uniform1f(u.uReduced,f.reducedMotion?1:0);gl.uniform1i(u.uPrint,2);gl.uniform1i(u.uDial,3);gl.uniform1i(u.uWave,1);}
function drawGL(f,dt){
 if(builtGen!==glGen){try{G=buildGL();builtGen=glGen;}catch(e){if(gl.isContextLost())return;glFailed=true;console.error('valves: '+e.message);return;}}
 colTheme(f.theme);govBegin(gov);var scale=Math.min(1,1440/glH)*gov.scale;postResize(Math.round(glW*scale),Math.round(glH*scale));
 var aspect=glW/glH,tall=clamp01((1.4-aspect)/.65),yaw=.17+tall*.90+Math.sin(drift*.12)*.035;
 cam.target[0]=-tall*.35;cam.target[1]=1.30-tall*.10;cam.target[2]=tall*.4;
 camOrbit(cam,yaw,.15+tall*.18,camFit(cam,5.1-tall*2.25,2.0,aspect)+1.5-tall*1.25);camUpdate(cam,aspect);
 audTexUpdate(f);glBindTex(1,audTex.wave);glBindTex(2,G.print);glBindTex(3,G.dial);
 rtResize(G.reflection,Math.max(1,post.scene.w>>1),Math.max(1,post.scene.h>>1));rtBind(G.reflection);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);gl.disable(gl.DEPTH_TEST);gl.disable(gl.CULL_FACE);gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE);uniforms(G.refProgram,f);gl.uniform1f(G.refProgram.u.uMirror,1);glDraw(G.refMesh);gl.disable(gl.BLEND);glBindTex(4,G.reflection.tex);glBindTex(3,G.dial);
 postBegin();gl.clearColor(.003,.003,.003,1);gl.clearDepth(1);gl.depthMask(true);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);gl.disable(gl.DEPTH_TEST);gl.disable(gl.CULL_FACE);gl.disable(gl.BLEND);
 gl.useProgram(G.bg.prog);gl.uniform3fv(G.bg.u.uA,colT.accent);gl.uniform3fv(G.bg.u.uB,colT.accent2);gl.uniform1f(G.bg.u.uLevel,thermal.v);glDrawFullscreen();
 gl.enable(gl.DEPTH_TEST);gl.enable(gl.CULL_FACE);gl.cullFace(gl.BACK);uniforms(G.p,f);glDraw(G.solid);
 for(var s=-1;s<=1;s+=2){m4Model(model,s*2.55,.36,1.802,0,0,.95-(s<0?needle.x:needleR.x)*1.85,1);gl.uniformMatrix4fv(G.p.u.uModel,false,model);glDraw(G.needle);}
 uniforms(G.g,f);gl.depthMask(false);gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);gl.cullFace(gl.FRONT);glDraw(G.glass);gl.cullFace(gl.BACK);glDraw(G.glass);gl.depthMask(true);gl.disable(gl.BLEND);
 if(f.size.height>220){gl.depthMask(false);gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE);gl.disable(gl.CULL_FACE);gl.useProgram(G.dust.prog);gl.uniformMatrix4fv(G.dust.u.uVP,false,cam.viewProj);gl.uniform1f(G.dust.u.uTime,drift);gl.uniform1f(G.dust.u.uScale,Math.max(1,glH/720)*scale);gl.uniform3fv(G.dust.u.uA,colT.hot);gl.uniform1f(G.dust.u.uTreble,treble.v+hat.pulse*.3);gl.bindVertexArray(glEmptyVao());gl.drawArrays(gl.POINTS,0,120);gl.disable(gl.BLEND);gl.depthMask(true);}
 POST.bloom=.52+hitGlow*.72;POST.radius=1+hitGlow*.35;POST.time=T;postEnd(POST);govEnd(gov,dt);
}
// Canvas fallback: an illuminated front elevation sharing every audio envelope.
var fallbackGradient=null,fallbackKey='',fbackAccent='',fbackSecond='';
function fallbackColour(c){var r=Math.round(Math.pow(Math.min(1,c[0]),1/2.2)*255),g=Math.round(Math.pow(Math.min(1,c[1]),1/2.2)*255),b=Math.round(Math.pow(Math.min(1,c[2]),1/2.2)*255);return 'rgb('+r+','+g+','+b+')';}
function draw2d(f){var c=fallbackCtx(f);if(!c)return;var w=f.size.width,h=f.size.height;if(!(w>0&&h>0))return;
 colTheme(f.theme);if(colT.changed||!fbackAccent){fbackAccent=fallbackColour(colT.accent);fbackSecond=fallbackColour(colT.accent2);}
 var a=fbackAccent,b=fbackSecond,u=Math.min(w/11,h/4.8),cx=w/2,base=h/2+u*.8;
 c.fillStyle='#07090a';c.fillRect(0,0,w,h);c.lineJoin='round';
 var key=w+'|'+h+'|'+a;if(fallbackKey!==key){fallbackGradient=c.createRadialGradient(cx,base-u,0,cx,base-u,u*5);fallbackGradient.addColorStop(0,a);fallbackGradient.addColorStop(1,'rgba(0,0,0,0)');fallbackKey=key;}
 c.globalAlpha=.10+thermal.v*.13;c.fillStyle=fallbackGradient;c.fillRect(0,0,w,h);c.globalAlpha=1;
 // Dark transformer bells and filter cans behind the glass establish depth.
 for(var side=-1;side<=1;side+=2){c.fillStyle='#1f282b';c.strokeStyle='#617478';c.lineWidth=1;c.beginPath();c.roundRect(cx+side*u*3.95-u*.57,base-u*1.25,u*1.14,u*1.25,u*.09);c.fill();c.stroke();c.fillStyle='#3a4548';c.fillRect(cx+side*u*3.95-u*.53,base-u*1.23,u*1.06,u*.06);}
 for(var can=0;can<3;can++){c.fillStyle='#333e42';c.fillRect(cx+(can-1)*u*1.7-u*.24,base-u*.94,u*.48,u*.94);c.fillStyle='#607074';c.beginPath();c.ellipse(cx+(can-1)*u*1.7,base-u*.94,u*.24,u*.045,0,0,Math.PI*2);c.fill();}
 c.fillStyle='#252b2d';c.fillRect(cx-u*4.8,base,u*9.6,u*.65);c.fillStyle='#a4b1b2';c.fillRect(cx-u*4.8,base,u*9.6,u*.045);
 for(var i=0;i<8;i++){var sm=i>=4,s=sm?.47:1,x=cx+(-2.55+i%4*1.7)*u,y=base-(sm?.08:0)*u,r=u*.51*s,hh=u*2.6*s,hot=.12*(1+.08*Math.sin(T*.6283+i*.83))+energy[i]*.7+thermal.v*.2+pops[i]*2+(sm?0:hitGlow*1.4);
 c.fillStyle='#101618';c.strokeStyle='#77878b';c.lineWidth=1;c.beginPath();c.roundRect(x-r,y-hh,r*2,hh,r*.7);c.fill();c.stroke();
 c.globalAlpha=.18;c.fillStyle=b;c.fillRect(x-r*.55,y-hh*.83,r*1.1,hh*.66);var glowHeight=hh*(.12+Math.min(.58,energy[i]*.65));c.globalAlpha=Math.min(.75,.08+hot*.3);c.shadowColor=b;c.shadowBlur=u*.16*hot*(f.dpr||1);c.fillRect(x-r*.42,y-hh*.17-glowHeight,r*.84,glowHeight);c.shadowBlur=0;c.globalAlpha=1;
 c.strokeStyle=a;c.shadowColor=a;c.shadowBlur=u*.14*hot*(f.dpr||1);c.lineWidth=Math.max(1,u*.025*s);c.beginPath();c.moveTo(x-r*.15,y-hh*.16);c.lineTo(x-r*.15,y-hh*.84);c.lineTo(x+r*.15,y-hh*.84);c.lineTo(x+r*.15,y-hh*.16);c.stroke();c.shadowBlur=0;
 c.globalAlpha=.3+Math.min(.7,hot*.35);c.fillStyle=a;c.fillRect(x-r*.12,y-hh*.8,u*.03*s,hh*.6);c.globalAlpha=1;c.fillStyle='#151718';c.fillRect(x-r,y-u*.17*s,r*2,u*.17*s);}
 for(var s=-1;s<=1;s+=2){var x=cx+s*u*2.55,y=base+u*.33,r=u*.25;c.fillStyle='#c6cabf';c.beginPath();c.arc(x,y,r,0,Math.PI*2);c.fill();c.strokeStyle='#252b29';c.lineWidth=1;for(var tick=0;tick<=8;tick++){var ta=-2.5+tick*.24;c.beginPath();c.moveTo(x+Math.cos(ta)*r*.72,y+Math.sin(ta)*r*.72);c.lineTo(x+Math.cos(ta)*r*.86,y+Math.sin(ta)*r*.86);c.stroke();}c.lineWidth=1.5;var angle=-2.4+(s<0?needle.x:needleR.x)*1.6;c.beginPath();c.moveTo(x,y+r*.4);c.lineTo(x+Math.cos(angle)*r*.8,y+Math.sin(angle)*r*.8);c.stroke();c.fillStyle='#777d7b';c.beginPath();c.arc(cx+s*u*4,base+u*.33,u*.18,0,Math.PI*2);c.fill();}
 c.fillStyle=b;c.beginPath();c.arc(cx,base+u*.34,u*.13,0,Math.PI*2);c.fill();c.fillStyle='#b8bfbd';c.font=Math.max(7,u*.10)+'px sans-serif';c.textAlign='center';c.fillText('V A L V E S',cx,base+u*.15);c.globalAlpha=1;
}
viz.on('frame',function(f){if(!f||!f.size)return;var dt=f.dt;if(!(dt>0))dt=.016;else if(dt>.25)dt=.25;stepAudio(f,dt);if(!(f.size.width>0&&f.size.height>0))return;if(gl&&!glFailed){if(glFrame())drawGL(f,dt);if(!glFailed)return;}draw2d(f);});



