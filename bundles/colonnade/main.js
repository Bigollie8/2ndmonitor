// Colonnade — original procedural architecture.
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

// COLONNADE / an invented hall, built from fluted stone and light.
// All geometry is generated once; fourteen bays are recycled on the GPU.
var bass = envNew(.055,.4), mid = envNew(.09,.45), treble = envNew(.035,.24), level = envNew(.18,.85);
var kick = beatNew(.24), snare = beatNew(.24), hat = beatNew(.16);
var S = {time:0, travel:0, reduced:false, pulseIndex:0, snareAge:10, snareDirection:0}, pulses = new Float32Array(4).fill(200);
function stepAudio(f,dt) {
  var b=f.bands||{}, o=f.onset||{};
  envStep(bass,b.bass||0,dt); envStep(mid,b.mid||0,dt); envStep(treble,b.treble||0,dt); envStep(level,f.level||0,dt);
  beatStep(kick,o.kick||0,dt,.35); beatStep(snare,o.snare||0,dt,.55); beatStep(hat,o.hat||0,dt,.18);
  audSpectrum(f,dt,.045,.3); S.reduced=!!f.reducedMotion;
  S.time+=dt; S.travel+=dt*(S.reduced?.12:.38+level.v*1.15);
  S.snareAge+=dt;
  if(snare.hit){S.snareAge=0;S.snareDirection=snare.count%2;}
  for(var i=0;i<4;i++) pulses[i]=Math.min(200,pulses[i]+dt*(S.reduced?9:42));
  if(kick.hit) {pulses[S.pulseIndex]=0; S.pulseIndex=(S.pulseIndex+1)%4;}
}

// A compact mesh assembler. Normals are geometric, including each flute.
function architecture(detail) {
  var P=[],N=[],U=[],I=[];
  function vertex(x,y,z,nx,ny,nz,mat,detail) {P.push(x,y,z);N.push(nx,ny,nz);U.push(mat,detail||0);}
  function quad(a,b,c,d,mat) {
    var ux=b[0]-a[0],uy=b[1]-a[1],uz=b[2]-a[2],vx=c[0]-a[0],vy=c[1]-a[1],vz=c[2]-a[2];
    var nx=uy*vz-uz*vy,ny=uz*vx-ux*vz,nz=ux*vy-uy*vx,l=Math.hypot(nx,ny,nz)||1,base=P.length/3;
    [a,b,c,d].forEach(function(p){vertex(p[0],p[1],p[2],nx/l,ny/l,nz/l,mat,0);});
    I.push(base,base+1,base+2,base,base+2,base+3);
  }
  function box(x,y,z,w,h,d,mat) {
    var a=[x-w/2,y-h/2,z-d/2],b=[x+w/2,y-h/2,z-d/2],c=[x+w/2,y+h/2,z-d/2],e=[x-w/2,y+h/2,z-d/2];
    var f=[x-w/2,y-h/2,z+d/2],g=[x+w/2,y-h/2,z+d/2],j=[x+w/2,y+h/2,z+d/2],k=[x-w/2,y+h/2,z+d/2];
    quad(f,g,j,k,mat);quad(b,a,e,c,mat);quad(a,f,k,e,mat);quad(g,b,c,j,mat);quad(e,k,j,c,mat);quad(a,b,g,f,mat);
  }
  function lathe(x,z,profile,segs,flute,mat) {
    var base=P.length/3;
    for(var j=0;j<profile.length;j++) for(var i=0;i<=segs;i++) {
      var t=i/segs*Math.PI*2, y=profile[j][0],r=profile[j][1],f=flute&&y>.6&&y<6.5?.038:0;
      var rad=r+f*Math.cos(t*20), dr=-f*20*Math.sin(t*20);
      var jm=Math.max(0,j-1),jp=Math.min(profile.length-1,j+1),dy=profile[jp][0]-profile[jm][0],rr=profile[jp][1]-profile[jm][1];
      var nx=rad*Math.cos(t)+dr*Math.sin(t),nz=rad*Math.sin(t)-dr*Math.cos(t),ny=-rr/Math.max(.01,dy)*rad,l=Math.hypot(nx,ny,nz);
      if(l<.000001){nx=0;nz=0;ny=j===0?-1:1;l=1;}
      vertex(x+rad*Math.cos(t),y,z+rad*Math.sin(t),nx/l,ny/l,nz/l,mat,t);
      if(j<profile.length-1&&i<segs) {var a=base+j*(segs+1)+i,b=a+segs+1;I.push(a,b,a+1,a+1,b,b+1);}
    }
  }
  // Constant-width ribbons and their metal channels follow the shaft taper.
  // Their back faces remain beyond the flute crests, including at the foot.
  function inlay(x,side) {
    var nx=-side*.53,nz=.848,tx=nz,tz=-nx;
    function ribbon(lo,hi,width,offset,mat) {
      function point(y,w){var r=.46+(y-.8)*(-.06/5.55)+.038+offset;return [x+nx*r+tx*w,y,nz*r+tz*w];}
      quad(point(lo,-width/2),point(lo,width/2),point(hi,width/2),point(hi,-width/2),mat);
    }
    ribbon(.80,6.32,.132,.012,6);
    ribbon(.84,6.28,.072,.022,2);
    ribbon(.80,.85,.132,.027,1);ribbon(6.27,6.32,.132,.027,1);
    // Proud edge rails give the recessed light a readable dark border.
    for(var sign=-1;sign<=1;sign+=2){
      var r0=.46+.038+.025,r1=.40+.038+.025;
      tube([[x+nx*r0+tx*sign*.059,.81,nz*r0+tz*sign*.059],[x+nx*r1+tx*sign*.059,6.31,nz*r1+tz*sign*.059]],.009,6,4);
    }
  }
  function tube(path,r,mat,sides) {
    if(!detail){sides=Math.min(sides||6,5);if(path.length>12)path=path.filter(function(_,i){return i%2===0||i===path.length-1;});}
    sides=sides||6;var base=P.length/3;
    for(var j=0;j<path.length;j++) {
      var a=path[Math.max(0,j-1)],b=path[Math.min(path.length-1,j+1)],tx=b[0]-a[0],ty=b[1]-a[1],tz=b[2]-a[2],l=Math.hypot(tx,ty,tz)||1;tx/=l;ty/=l;tz/=l;
      var ax=-ty,ay=tx,az=0,al=Math.hypot(ax,ay);if(al<.01){ax=1;ay=0;al=1;}ax/=al;ay/=al;
      var bx=ty*az-tz*ay,by=tz*ax-tx*az,bz=tx*ay-ty*ax;
      for(var k=0;k<=sides;k++){var t=k/sides*6.283185,c=Math.cos(t),s=Math.sin(t),nx=ax*c+bx*s,ny=ay*c+by*s,nz=az*c+bz*s;
        vertex(path[j][0]+nx*r,path[j][1]+ny*r,path[j][2]+nz*r,nx,ny,nz,mat,j/(path.length-1));
        if(j<path.length-1&&k<sides){var v=base+j*(sides+1)+k,w=v+sides+1;I.push(v,v+1,w,v+1,w+1,w);}
      }
    }
  }
  var profile=[[0,.84],[.16,.84],[.17,.69],[.33,.69],[.45,.58],[.62,.50],[.8,.46],[6.35,.40],[6.55,.48],[6.65,.57],[6.82,.64],[7,.78],[7.18,.78]];
  if(!detail)profile=[[0,.84],[.16,.84],[.33,.69],[.62,.50],[.8,.46],[6.35,.40],[6.65,.57],[7,.78],[7.18,.78]];
  for(var side=-1;side<=1;side+=2) {
    lathe(side*4.4,0,profile,detail?160:32,detail,0);
    box(side*4.4,.07,0,1.85,.14,1.85,0);box(side*4.4,7.25,0,1.75,.18,1.6,0);
    lathe(side*8.4,0,profile,detail?80:20,false,0);
    // Inlays sit on the inward/front quarter so they read from the aisle.
    inlay(side*4.4,side);inlay(side*8.4,side);
    for(var y=.54;y<7;y+=6.05) lathe(side*4.4,0,[[y,.54],[y+.055,.54]],detail?80:32,false,1);
    // Side arcade arches and tall clerestory light slits.
    var p=[];for(var j=0;j<=24;j++){var t=j/24*Math.PI;p.push([side*4.4,7.25+2.1*Math.sin(t),-3.5+3.5*Math.cos(t)]);}tube(p,.16,0,8);
    box(side*9.25,5.9,-3.5,.26,11.8,7,0);
    // Blind arcade, stepped plinth and string courses break up the side wall.
    box(side*9.06,.27,-3.5,.36,.54,7,0);
    box(side*9.04,.57,-3.5,.40,.09,7,1);
    box(side*9.05,4.96,-3.5,.32,.15,7,0);
    box(side*9.02,5.10,-3.5,.38,.08,7,1);
    for(var jamb=-1;jamb<=1;jamb+=2){
      box(side*9.05,2.05,-3.5+jamb*2.35,.24,2.9,.22,0);
      box(side*9.03,3.50,-3.5+jamb*2.35,.30,.16,.38,1);
    }
    var blind=[];for(var j=0;j<=24;j++){var t=j/24*Math.PI;blind.push([side*9.02,3.5+1.3*Math.sin(t),-3.5+2.35*Math.cos(t)]);}tube(blind,.13,0,6);
    box(side*9.09,7.3,-3.5,.035,3.65,.32,5);
    box(side*9.02,5.3,-3.5,.18,.16,1.3,1);
    for(var trim=-1;trim<=1;trim+=2) box(side*9.03,7.3,-3.5+trim*.29,.16,4.05,.12,0);
  }
  // The vault: three concentric ribs, then crossed diagonal ribs.
  for(var layer=0;layer<3;layer++) {
    var p=[];for(var j=0;j<=40;j++){var x=-4.4+8.8*j/40;p.push([x,7.34+(layer===1?-.17:0)+4.35*Math.pow(Math.max(0,1-Math.abs(x)/4.4),.73), (layer-1)*.22]);}
    tube(p,layer===1?.055:.16,layer===1?4:0,8);
  }
  for(var sign=-1;sign<=1;sign+=2){var p=[];for(var j=0;j<=36;j++){var t=j/36,x=-4.4+8.8*t;p.push([x,7.33+4.35*Math.pow(Math.max(0,1-Math.abs(x)/4.4),.73),-3.5+sign*(t-.5)*7]);}tube(p,.105,0,6);}
  // Dark stone webbing closes the vault; fine ribs remain proud of it.
  for(var j=0;j<36;j++) {
    var x0=-4.4+8.8*j/36,x1=-4.4+8.8*(j+1)/36;
    var y0=7.53+4.35*Math.pow(Math.max(0,1-Math.abs(x0)/4.4),.73),y1=7.53+4.35*Math.pow(Math.max(0,1-Math.abs(x1)/4.4),.73);
    quad([x0,y0,0],[x1,y1,0],[x1,y1,-7],[x0,y0,-7],0);
  }
  for(var side=-1;side<=1;side+=2){box(side*6.85,8.1,-3.5,4.5,.22,7,0);box(side*9.0,9.48,-3.5,.28,.15,7,1);}
  tube([[0,11.7,0],[0,11.7,-7]],.12,1,8);
  // Lantern: chain, tapered cap, cage, and a luminous inner spindle.
  tube([[0,11.65,0],[0,7.9,0]],.025,1,5);
  lathe(0,0,[[6.58,0],[6.7,.26],[6.82,.32],[6.88,.32]],12,false,1);
  lathe(0,0,[[7.7,.32],[7.77,.32],[7.96,.13],[8.04,0]],12,false,1);
  lathe(0,0,[[6.87,.1],[7.05,.17],[7.57,.17],[7.7,.07]],12,false,3);
  for(var k=0;k<6;k++){var t=k*Math.PI/3; tube([[Math.cos(t)*.28,6.82,Math.sin(t)*.28],[Math.cos(t)*.28,7.77,Math.sin(t)*.28]],.025,1,5);}
  return {pos:new Float32Array(P),nrm:new Float32Array(N),uv:new Float32Array(U),idx:new Uint32Array(I)};
}

var VS_HALL=`#version 300 es
precision highp float;
layout(location=0) in vec3 aPos; layout(location=1) in vec3 aNrm; layout(location=2) in vec2 aUv;
uniform mat4 uViewProj; uniform float uTravel; uniform float uMirror;uniform float uFirst;
out vec3 vP; out vec3 vN; out vec3 vLocal; out vec2 vUv; flat out float vBay;
void main(){
 float id=float(gl_InstanceID)+uFirst; float z=-id*7.0+mod(uTravel,7.0);
 vBay=id+floor(uTravel/7.0); vLocal=aPos;vP=aPos+vec3(0,0,z);vP.y*=uMirror;
 vN=aNrm*vec3(1,uMirror,1);vUv=aUv;gl_Position=uViewProj*vec4(vP,1);
}`;
var COMMON=`
uniform vec3 uA;uniform vec3 uB;uniform vec3 uC;uniform vec3 uD;uniform vec3 uHot;uniform vec3 uBg;uniform float uReduced;
uniform vec4 uAudio;uniform vec4 uBeat;uniform vec4 uPulses;uniform float uTime;uniform vec2 uSnare;
float pulse(float z){vec4 d=vec4(-z)-uPulses;vec4 edge=exp(-d*d/0.035);vec4 tail=exp(min(d,vec4(0.0))*2.4)*(1.0-step(vec4(0.0),d));return dot(edge+tail*.26,vec4(1.0))*mix(1.0,.2,uReduced);}
vec3 haze(vec3 dir){float glow=pow(max(0.0,dot(dir,normalize(vec3(0,.015,-1)))),70.0);return uBg+uA*(.012+glow*(.028+uAudio.x*.28));}
vec3 fog(vec3 c,vec3 p){float f=1.0-exp(-pow(length(p)*.027,1.9));return mix(c,haze(normalize(p-vec3(0,3.2,3.5))),f);}
`;
var FS_HALL=`#version 300 es
precision highp float;
in vec3 vP;in vec3 vN;in vec3 vLocal;in vec2 vUv;flat in float vBay;out vec4 o;
uniform vec3 uEye;uniform float uMirror;uniform vec3 uStripA;uniform vec3 uStripB;uniform vec3 uStripC;uniform vec3 uStripD;
`+COMMON+GLSL_AUDIO+`
void main(){
 vec3 p=vP; p.y=abs(p.y);vec3 n=normalize(vN);if(!gl_FrontFacing)n=-n;
 float band=fract(vBay*.183+step(0.0,vLocal.x)*.27);float s=spec(band);vec3 hue=band<.33?mix(uA,uC,band*3.0):band<.66?mix(uC,uB,(band-.33)*3.0):mix(uB,uD,(band-.66)*3.0);
 float mat=vUv.x;vec3 c;
 if(mat>5.5){c=mix(uA,uB,.5)*(.012+.02*max(0.0,n.z));}
 else if(mat>4.5){c=uA*(2.2+uAudio.y*5.0);}
 else if(mat>3.5){
   float progress=uSnare.x/mix(.35,1.2,uReduced),along=mix(vUv.y,1.0-vUv.y,uSnare.y),delta=progress-along;
   float head=exp(-pow(delta/.05,2.0)),tail=exp(-max(delta,0.0)*15.0)*step(0.0,delta);
   float trace=(head+tail*.55)*(1.0-smoothstep(1.0,1.18,progress))*mix(1.0,.28,uReduced)*(1.0-smoothstep(17.0,23.0,-vP.z));
   c=mix(uA,uB,vUv.y)*(.12+uAudio.y*.20+trace*7.0)+uHot*head*trace*.35;
 } else if(mat>2.5){float stepper=mod(vBay,5.0)==mod(floor(uBeat.w),5.0)?uBeat.z:0.0;c=uB*(2.0+uAudio.w*2.0+stepper*7.0)+uHot*.5;}
 else if(mat>1.5){
   float height=.83+5.2*clamp(s*1.7,0.0,1.0), on=1.0-smoothstep(height-.035,height+.035,vLocal.y);
   float cap=exp(-pow((vLocal.y-height)/.045,2.0));
   vec3 strip=band<.33?mix(uStripA,uStripC,band*3.0):band<.66?mix(uStripC,uStripB,(band-.33)*3.0):mix(uStripB,uStripD,(band-.66)*3.0);
   c=strip*(.045+on*(.75+s*.85))+uHot*cap*1.6;
 } else {
   vec3 light=vec3(0,7.1,0)-vLocal;float dist=length(light);vec3 l=light/dist;
   vec3 eye=uEye;eye.y*=uMirror;vec3 V=normalize(eye-p);vec3 H=normalize(l+V);
   float dif=max(0.0,dot(n*vec3(1,uMirror,1),l));
   float tex=.94+.04*sin(p.x*2.3+p.y*1.9+sin(p.z*.8))+.02*sin(p.y*21.0+p.x*7.0);
   float course=p.y/.72,row=floor(course),along=p.z+mod(row,2.0)*.92;
   float mortarY=1.0-smoothstep(.012,.035,min(fract(course),1.0-fract(course)));
   float mortarZ=1.0-smoothstep(.009,.025,min(fract(along/1.84),1.0-fract(along/1.84)));
   float wall=step(8.9,abs(p.x));
   float seam=mix(1.0-.14*exp(-pow(sin(p.y*3.14159)*55.0,2.0)),1.0-.42*max(mortarY,mortarZ),wall);
   tex*=1.0+wall*.10*sin(floor(along/1.84)*13.1+row*7.7);
   vec3 stone=mix(vec3(.32,.33,.34),uA,.035)*tex*seam;
   if(mat>.5)stone=mix(uA,uB,.65)*.45+vec3(.17);
   vec3 amb=vec3(.038)+uA*.025;
   vec3 lit=uB*(2.0+uAudio.w*4.0)/(1.0+dist*dist*.18)*dif;
   lit+=uA*(.055+uAudio.y*.22)*max(0.0,dot(n*vec3(1,uMirror,1),normalize(vec3(-sign(p.x),.7,.45))));
   lit+=hue*exp(-abs(p.y-2.5)*.24)*(.035+s*.30)*max(0.0,-sign(p.x)*n.x);
   float pool=exp(-pow((vLocal.z+3.5)/1.55,2.0)-pow((p.y-2.7)/2.7,2.0))*wall;
   lit+=uA*pool*(.11+uAudio.y*.28);
   float contact=(1.0-.52*exp(-p.y*2.0))*(1.0-wall*.42*exp(-abs(p.y-8.0)*5.0));
   c=stone*(amb+lit)*contact;
   c+=uB*pow(max(0.0,dot(n*vec3(1,uMirror,1),H)),mat>.5?65.0:28.0)*(.06+float(mat>.5)*.35);
   c+=stone*uA*pulse(p.z)*(.12+dif*.9)*exp(-p.y*1.1)*contact;
 }
 c=fog(c,vP);o=vec4(c,1);
}`;
var FS_SPACE=`#version 300 es
precision highp float;in vec2 vUv;in vec3 vRay;out vec4 o;uniform vec3 uEye;uniform float uTravel;uniform sampler2D uReflection;uniform vec2 uResolution;uniform float uReflect;
`+COMMON+GLSL_AUDIO+`
float line(float x,float w){return 1.0-smoothstep(w,w+fwidth(x)*1.25,abs(x));}
void main(){
 vec3 rd=normalize(vRay),c=haze(rd);
 if(rd.y<-.0001 && uReflect<.5){
  float t=-uEye.y/rd.y;vec3 p=uEye+rd*t;vec2 q=vec2(p.x,p.z-uTravel);
  vec2 tile=abs(fract(q/vec2(2.2,3.5))-.5);float grout=max(smoothstep(.492,.499,tile.x),smoothstep(.493,.499,tile.y));
  float veins=sin(q.x*2.1+sin(q.y*.38)*2.0+sin(q.x*4.2+q.y*1.3)*.3);
  c=mix(vec3(.023),uA*.055,.4)*(1.0+veins*.19)*(1.0-grout*.65);
  float aisle=line(abs(p.x)-3.55,.016)+line(abs(p.x)-3.75,.025);
  float diamond=line(abs(p.x)+abs(mod(q.y+1.75,3.5)-1.75)-1.6,.012);
  c+=mix(uA,uB,.6)*(aisle*.34+diamond*.09);
  vec2 uv=gl_FragCoord.xy/uResolution;vec2 off=vec2(sin(q.y*8.0)*.00018,cos(q.x*9.0+q.y)*.00015);
  vec3 ref=texture(uReflection,uv+off).rgb*.5;
  ref+=(texture(uReflection,uv+off+vec2(.0015,0)).rgb+texture(uReflection,uv+off-vec2(.0015,0)).rgb)*.25;
  float fres=.22+.42*pow(1.0-abs(rd.y),3.0);c+=ref*fres;
  float wav=wave(clamp(-p.z/85.0,0.0,1.0))*.21*uAudio.w;
  float channel=line(p.x-wav,.012+uAudio.x*.025);
  c+=uA*channel*(1.2+uAudio.x*3.0);
  c+=uA*pulse(p.z)*(.025+line(p.x,3.6)*.30+diamond*.85+aisle*.5)*exp(-abs(p.x)*.12);
  float bayZ=mod(q.y+3.5,7.0)-3.5;
  float foot=min(abs(abs(p.x)-4.4),abs(abs(p.x)-8.4));
  c*=1.0-.72*exp(-foot*foot/1.0-bayZ*bayZ/.95);
  c*=1.0-.48*exp(-abs(abs(p.x)-9.1)*3.0);
  c=fog(c,p);
 }
 o=vec4(c,1);
}`;

var DUST=`uniform float uTravel;uniform float uTime;uniform vec3 uA;uniform vec4 uAudio;
void particle(in vec4 s,out vec3 pos,out float size,out vec4 col){
 pos=vec3((s.x-.5)*17.0, .4+s.y*10.5,-mod(s.z*98.0-uTravel,98.0));
 pos.x+=sin(uTime*.17+s.w*20.0)*.12;pos.y+=sin(uTime*.12+s.x*15.0)*.1;
 float shafts=pow(max(0.0,cos((pos.z+uTravel)*.8976+pos.y*.36)),18.0);
 size=.009+s.w*.014;col=vec4(uA,.08+shafts*(.25+uAudio.z*1.8));col.a*=exp(pos.z*.025);
}`;

// Three crossed soft planes per window approximate scattering without a march.
var VS_BEAM=`#version 300 es
precision highp float;uniform mat4 uViewProj;uniform float uTravel;
out vec2 vUv;out vec3 vP;flat out float vSide;
void main(){
 float bay=floor(float(gl_InstanceID)/6.0);float side=mod(floor(float(gl_InstanceID)/3.0),2.0)*2.0-1.0;
 float plane=mod(float(gl_InstanceID),3.0);vec2 uv=vec2(float(gl_VertexID&1),float((gl_VertexID>>1)&1));
 vec3 top=vec3(side*9.0,8.7,-3.5-bay*7.0+mod(uTravel,7.0));
 vec3 end=top+vec3(-side*8.2,-8.55,-3.5);vec3 axis=normalize(end-top);
 vec3 a=normalize(cross(axis,vec3(0,0,1))),b=cross(axis,a);float angle=plane*1.0472;
 vec3 across=a*cos(angle)+b*sin(angle);vP=mix(top,end,uv.y)+across*(uv.x-.5)*mix(.23,2.1,uv.y);
 vUv=uv;vSide=side;gl_Position=uViewProj*vec4(vP,1);
}`;
var FS_BEAM=`#version 300 es
precision highp float;in vec2 vUv;in vec3 vP;flat in float vSide;out vec4 o;
`+COMMON+`
void main(){
 float soft=pow(max(0.0,1.0-abs(vUv.x-.5)*2.0),2.8)*sin(vUv.y*3.14159);
 float density=.85+.15*sin(vP.y*3.0+vP.z*1.4+uTime*.12);
 vec3 col=mix(uA,uB,step(0.0,vSide)*.25);
 o=vec4(col*soft*density*(.028+uAudio.y*.10)*exp(vP.z*.025),1);
}`;

var G=null,builtGen=-1,glFailed=false,cam=camNew(64,.1,150),gov=govNew({budgetMs:7});
var stripA=new Float32Array(3),stripB=new Float32Array(3),stripC=new Float32Array(3),stripD=new Float32Array(3);
var POST={exposure:1.25,bloom:.65,threshold:.85,knee:.5,radius:1,vignette:.35,grain:.019,saturation:1.04,time:0};
function buildGL(){
 postInit({samples:4,levels:4});
 return {hall:glMesh(architecture(true)),farHall:glMesh(architecture(false)),p:glProgram(VS_HALL,FS_HALL,'colonnade stone'),bg:glProgram(GLSL_RAY_VS,FS_SPACE,'colonnade floor'),beam:glProgram(VS_BEAM,FS_BEAM,'colonnade window shafts'),reflection:rtNew({hdr:true,depth:true,samples:0}),dust:partNew(2400),dustP:glProgram(GLSL_PART_VS_HEAD+DUST+GLSL_PART_VS_MAIN,GLSL_PART_FS,'colonnade dust')};
}
function common(p){var u=p.u;gl.useProgram(p.prog);gl.uniform3fv(u.uA,colT.accent);gl.uniform3fv(u.uB,colT.accent2);gl.uniform3fv(u.uC,colT.support);gl.uniform3fv(u.uD,colT.highlight);gl.uniform1f(u.uReduced,S.reduced?1:0);gl.uniform3fv(u.uHot,colT.hot);gl.uniform3fv(u.uBg,colT.bg);
 gl.uniform4f(u.uAudio,bass.v,mid.v,treble.v,level.v);gl.uniform4f(u.uBeat,kick.pulse,snare.pulse,hat.pulse,hat.count);gl.uniform4fv(u.uPulses,pulses);gl.uniform1f(u.uTime,S.reduced?0:S.time);gl.uniform1f(u.uTravel,S.travel);
 gl.uniform2f(u.uSnare,S.snareAge,S.snareDirection);
 gl.uniform3fv(u.uEye,cam.eye);gl.uniform1i(u.uSpec,0);gl.uniform1i(u.uWave,1);glBindTex(0,audTex.spec);glBindTex(1,audTex.wave);
}
// Floor and haze sit at far depth: drawn after the stone, only where none covers
// them. The stone itself keeps the default LESS test.
function behind(reflect,rt){gl.depthFunc(gl.LEQUAL);background(reflect,rt.w,rt.h);gl.depthFunc(gl.LESS);}
function hall(mirror){
 common(G.p);var u=G.p.u;
 gl.uniformMatrix4fv(u.uViewProj,false,cam.viewProj);gl.uniform1f(u.uMirror,mirror);
 gl.uniform3fv(u.uStripA,stripA);gl.uniform3fv(u.uStripB,stripB);gl.uniform3fv(u.uStripC,stripC);gl.uniform3fv(u.uStripD,stripD);
 var near=mirror<0?0:gov.level<2?3:gov.level<3?1:0;
 gl.uniform1f(u.uFirst,0);if(near)glDraw(G.hall,near);
 gl.uniform1f(u.uFirst,near);glDraw(G.farHall,14-near);
}
function background(reflect,w,h){common(G.bg);gl.uniformMatrix4fv(G.bg.u.uInvViewProj,false,cam.invViewProj);gl.uniform1f(G.bg.u.uReflect,reflect);gl.uniform2f(G.bg.u.uResolution,w,h);gl.uniform1i(G.bg.u.uReflection,2);glBindTex(2,reflect?null:G.reflection.tex);glDrawFullscreen();}
function drawGL(f,dt){
 if(builtGen!==glGen){try{G=buildGL();builtGen=glGen;}catch(e){if(gl.isContextLost())return;glFailed=true;console.error('colonnade: '+e.message);return;}}
 colTheme(f.theme);govBegin(gov);var scale=Math.min(1,1200/glH)*gov.scale;
 if(colT.changed){
  colSat(stripA,colT.accent,2.8);colScale(stripA,stripA,.38/Math.max(.001,colLuma(stripA)));
  colSat(stripB,colT.accent2,2.4);colScale(stripB,stripB,.28/Math.max(.001,colLuma(stripB)));
  colSat(stripC,colT.support,2.7);colScale(stripC,stripC,.17/Math.max(.001,colLuma(stripC)));
  colSat(stripD,colT.highlight,2.0);colScale(stripD,stripD,.47/Math.max(.001,colLuma(stripD)));
 }
 postSamples(gov.level<1?4:gov.level<2?2:0);
 postResize(Math.max(1,Math.round(glW*scale)),Math.max(1,Math.round(glH*scale)));rtResize(G.reflection,Math.max(1,post.scene.w>>1),Math.max(1,post.scene.h>>1));
 var aspect=glW/glH,tall=clamp01((1.4-aspect)/.7);
 cam.fov=(60+tall*17+(S.reduced?0:bass.v*1.4))*Math.PI/180;
 cam.eye[0]=S.reduced?0:Math.sin(S.time*.09)*.32;cam.eye[1]=3.2;cam.eye[2]=3.5;
 cam.target[0]=cam.eye[0]*.25;cam.target[1]=3.85+tall*2;cam.target[2]=-35;camUpdate(cam,aspect);audTexUpdate(f);
 gl.disable(gl.CULL_FACE);gl.disable(gl.BLEND);gl.depthMask(true);gl.clearDepth(1);
 rtBind(G.reflection);gl.clearColor(0,0,0,1);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
 glBindTex(2,null);gl.enable(gl.DEPTH_TEST);hall(-1);behind(1,G.reflection);
 postBegin();gl.clear(gl.DEPTH_BUFFER_BIT);hall(1);behind(0,post.scene);
 gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE);gl.depthMask(false);
 common(G.beam);gl.uniformMatrix4fv(G.beam.u.uViewProj,false,cam.viewProj);gl.bindVertexArray(glEmptyVao());gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,84);
 common(G.dustP);partUniforms(G.dustP.u,cam,.7);partDraw(G.dust,glW<600||gov.level>1?700:2400);gl.disable(gl.BLEND);gl.depthMask(true);
 POST.time=S.reduced?0:S.time;postEnd(POST);govEnd(gov,dt);
}

// Canvas fallback: the same perspective, inlaid columns, vault and reflection.
var F={key:'',glow:null};
function draw2d(f){
 var c=fallbackCtx(f);if(!c)return;var w=f.size.width,h=f.size.height;if(!(w>0&&h>0))return;
 var th=f.theme||{},a=th.accent||'#9ac4c4',b=th.accent2||'#b0a4c5',cx=w*.5,cy=h*.46,u=Math.min(w*.7,h*1.1),i,side;
 c.globalAlpha=1;c.fillStyle='#080a0d';c.fillRect(0,0,w,h);
 var key=a+w+'x'+h;if(key!==F.key){F.glow=c.createRadialGradient(cx,cy,0,cx,cy,Math.max(w,h)*.65);F.glow.addColorStop(0,a);F.glow.addColorStop(1,'#080a0d');F.key=key;}
 c.globalAlpha=.18+bass.v*.12;c.fillStyle=F.glow;c.fillRect(0,0,w,h);
 // Side walls and their receding string courses fill the wide composition.
 for(side=-1;side<=1;side+=2){
  c.globalAlpha=.8;c.fillStyle='#161b21';c.beginPath();c.moveTo(cx,cy);c.lineTo(cx+side*w,cy-u*.75);c.lineTo(cx+side*w,cy+u*.52);c.closePath();c.fill();
  c.strokeStyle=b;c.globalAlpha=.17;c.lineWidth=1;
  for(var course=-3;course<=3;course++){c.beginPath();c.moveTo(cx,cy);c.lineTo(cx+side*w,cy+course*u*.17);c.stroke();}
 }
 for(i=13;i>=0;i--){var z=9+i*7-S.travel%7,sc=u/z,x=4.4*sc,bot=cy+3.2*sc,top=cy-4*sc,rad=.49*sc,bin=(i*11)%64,fill=Math.min(1,.12+audSpec[bin]*1.45);
  for(side=-1;side<=1;side+=2){
   var wallX=cx+side*9*sc,farX=cx+side*9*u/(z+7);
   c.globalAlpha=.22;c.strokeStyle=b;c.lineWidth=Math.max(.7,sc*.035);c.beginPath();c.moveTo(wallX,cy-4.6*sc);c.lineTo(wallX,bot);c.stroke();
   c.globalAlpha=.24;c.beginPath();c.moveTo(wallX,cy+2.6*sc);c.lineTo(wallX,cy-.1*sc);c.quadraticCurveTo((wallX+farX)*.5,cy-3.5*sc,farX,cy-.1*u/(z+7));c.lineTo(farX,cy+2.6*u/(z+7));c.stroke();
  }
  for(side=-1;side<=1;side+=2){var px=cx+side*x;c.globalAlpha=.45+1/(i+2);c.fillStyle='#20252b';c.fillRect(px-rad,top,rad*2,bot-top);
   c.fillStyle=a;c.globalAlpha=.13;for(var fl=-2;fl<=2;fl++)c.fillRect(px+fl*rad*.34,top,Math.max(.5,rad*.07),bot-top);
   c.globalAlpha=.55;c.fillStyle=b;c.fillRect(px-rad*1.5,bot-rad*.3,rad*3,rad*.45);c.fillRect(px-rad*1.4,top,rad*2.8,rad*.3);
   var bandColour=(i+(side>0?1:0))%2?a:b;
   c.shadowColor=bandColour;c.shadowBlur=(3+level.v*7)*(f.dpr||1);c.strokeStyle=bandColour;c.lineWidth=Math.max(1,sc*.065);c.globalAlpha=.9;c.beginPath();c.moveTo(px-side*rad*.3,bot);c.lineTo(px-side*rad*.3,bot-(bot-top)*fill);c.stroke();
   c.shadowBlur=0;c.globalAlpha=.16;c.beginPath();c.moveTo(px,bot);c.lineTo(px,bot+(bot-top)*fill);c.stroke();
  }
  c.globalAlpha=.15+.6/(1+i*.15);c.strokeStyle=b;c.lineWidth=Math.max(1,sc*.14);c.beginPath();c.moveTo(cx-x,top);c.quadraticCurveTo(cx-x*.7,top-3.5*sc,cx,top-4.4*sc);c.quadraticCurveTo(cx+x*.7,top-3.5*sc,cx+x,top);c.stroke();
  c.shadowColor=b;c.shadowBlur=5*(f.dpr||1);c.globalAlpha=.85;c.fillStyle=b;c.fillRect(cx-sc*.1,cy-sc*4.1,sc*.2,sc*.6);c.shadowBlur=0;
  c.globalAlpha=.12;c.strokeStyle=a;c.lineWidth=.7;c.beginPath();c.moveTo(cx-x,bot);c.lineTo(cx+x,bot);c.stroke();
 }
 c.globalAlpha=.3;c.strokeStyle=a;c.lineWidth=1;for(side=-1;side<=1;side+=2){c.beginPath();c.moveTo(cx,cy);c.lineTo(cx+side*w*.45,h);c.stroke();}
 c.globalAlpha=.6;c.lineWidth=1.4;c.beginPath();c.moveTo(cx,cy);var wave=f.waveform;for(i=1;i<90;i++){var t=i/90,y=cy+t*(h-cy),wx=wave?((wave[(i*11)%wave.length]-128)/128):0;c.lineTo(cx+wx*t*u*.025,y);}c.stroke();
 for(i=0;i<4;i++){if(pulses[i]>0&&pulses[i]<95){var sc=u/(pulses[i]+4),yy=cy+3.2*sc;c.globalAlpha=.35*Math.exp(-pulses[i]/70);c.lineWidth=Math.max(1,sc*.13);c.beginPath();c.moveTo(cx-4*sc,yy);c.lineTo(cx+4*sc,yy);c.stroke();}}
 c.globalAlpha=1;
}
viz.on('frame',function(f){if(!f||!f.size)return;var dt=f.dt;if(!(dt>0))dt=.016;dt=Math.min(dt,.25);stepAudio(f,dt);if(!(f.size.width>0&&f.size.height>0))return;if(gl&&!glFailed){if(glFrame())drawGL(f,dt);if(!glFailed)return;}draw2d(f);});
