// Beat lab: a tempo laboratory.
//
// Left, behind instrument glass, the raw onset curve a beat detector works
// from, its threshold, a pin for every crossing, the host's own kick / snare /
// hat on the same clock, brightness and the spectrum. Right,
// what is made of it: the tempo in three glow tubes and a pendulum clock whose
// escapement drops once per measured beat. The wheel train it drives runs on
// behind the chart.
//
// Everything is built here: no images, no fonts, no models are loaded.
// The blocks between //// KIT markers come from docs/viz-kit/kit.js.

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

//// KIT:mesh (the builders used here)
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

//// KIT:glsl-light
// Surface shading, as a GLSL string for FRAGMENT shaders. Needs: nothing.
// Work in LINEAR colour (KIT:colour gives you linear theme colours) and in
// HDR: emissive things should be well above 1.0 so the bloom in KIT:post
// picks them up. The final pass tone-maps and converts to sRGB.
//   flatNormal(worldPos)        facet normal from derivatives: hard-edged
//                               shading with no normals in the mesh at all,
//                               and it stays correct when a vertex shader
//                               deforms the model
//   edgeLine(bary, px)          anti-aliased outline from meshFacet's bary
//   pbrDirect(...)              one light on a GGX metal/rough surface
//   blinnPhong(...)             the cheap alternative
//   fresnel(cosTheta, f0)       edge-on reflectivity (glass 0.04, water 0.02)
//   rimLight(N, V, power)       the glowing silhouette
//   envStudio(dir)              a "studio" environment made of gradients and
//                               two soft lights: sample it with reflect() for
//                               reflections, with refract() for glass. Feed
//                               its uniforms from the theme (envUniforms below)
//   fogExp2(col, dist, fogCol, density)   distance fog: the cheapest depth cue
//   hemiAO(N)                   darker undersides (sky/ground ambient)
//   blobShadow(p, c, r)         a soft contact shadow under a round object
var GLSL_LIGHT = [
  'const float KIT_PI = 3.14159265;',
  'vec3 flatNormal(vec3 wpos){ return normalize(cross(dFdx(wpos), dFdy(wpos))); }',
  'float edgeLine(vec3 bary, float px){',
  '  float e = min(bary.x, min(bary.y, bary.z));',
  '  float w = max(fwidth(e), 1e-5);',
  '  return 1.0 - smoothstep(w * max(px - 1.0, 0.0), w * (px + 0.75), e);',
  '}',
  'float fresnel(float cosT, float f0){ float m = clamp(1.0 - cosT, 0.0, 1.0); float m2 = m * m; return f0 + (1.0 - f0) * m2 * m2 * m; }',
  'vec3 fresnel3(float cosT, vec3 f0){ float m = clamp(1.0 - cosT, 0.0, 1.0); float m2 = m * m; return f0 + (1.0 - f0) * (m2 * m2 * m); }',
  'float rimLight(vec3 N, vec3 V, float power){ return pow(clamp(1.0 - dot(N, V), 0.0, 1.0), power); }',
  // Cook-Torrance with GGX and a Smith-Schlick visibility term. rough 0.05..1.
  'vec3 pbrDirect(vec3 N, vec3 V, vec3 L, vec3 albedo, float rough, float metal, vec3 lightCol){',
  '  vec3 H = normalize(L + V);',
  '  float nl = max(dot(N, L), 0.0), nv = max(dot(N, V), 1e-3), nh = max(dot(N, H), 0.0), vh = max(dot(V, H), 0.0);',
  '  float a = rough * rough, a2 = a * a;',
  '  float d = nh * nh * (a2 - 1.0) + 1.0;',
  '  float D = a2 / (KIT_PI * d * d + 1e-5);',
  '  float k = (rough + 1.0) * (rough + 1.0) / 8.0;',
  '  float G = (nl / (nl * (1.0 - k) + k)) * (nv / (nv * (1.0 - k) + k));',
  '  vec3 F = fresnel3(vh, mix(vec3(0.04), albedo, metal));',
  '  vec3 spec = F * (D * G / (4.0 * nl * nv + 1e-4));',
  '  vec3 diff = (1.0 - F) * (1.0 - metal) * albedo / KIT_PI;',
  '  return (diff + spec) * lightCol * nl;',
  '}',
  'vec3 blinnPhong(vec3 N, vec3 V, vec3 L, vec3 albedo, float shininess, float specAmt, vec3 lightCol){',
  '  float nl = max(dot(N, L), 0.0);',
  '  float s = pow(max(dot(N, normalize(L + V)), 0.0), shininess) * specAmt * step(1e-4, nl);',
  '  return (albedo * nl + s) * lightCol;',
  '}',
  'uniform vec3 uEnvLow, uEnvMid, uEnvHigh;',   // floor, horizon, ceiling colours
  'uniform vec4 uEnvKey, uEnvFill;',            // xyz = unit direction to the light
  'uniform vec3 uEnvKeyCol, uEnvFillCol;',
  'vec3 envStudio(vec3 d){',
  '  vec3 c = mix(uEnvLow, uEnvMid, smoothstep(-1.0, 0.05, d.y));',
  '  c = mix(c, uEnvHigh, smoothstep(0.0, 1.0, d.y));',
  '  c += uEnvMid * exp(-abs(d.y) * 7.0) * 0.6;',                       // a bright horizon line
  '  float k = max(dot(d, uEnvKey.xyz), 0.0);',
  '  c += uEnvKeyCol * (pow(k, 48.0) * 4.0 + pow(k, 6.0) * 0.5);',       // softbox with a hot centre
  '  float f = max(dot(d, uEnvFill.xyz), 0.0);',
  '  c += uEnvFillCol * (pow(f, 10.0) * 1.2);',
  '  return c;',
  '}',
  'vec3 fogExp2(vec3 col, float dist, vec3 fogCol, float density){ float f = dist * density; return mix(fogCol, col, exp(-f * f)); }',
  'float hemiAO(vec3 N){ return 0.55 + 0.45 * N.y; }',
  'float blobShadow(vec3 p, vec3 c, float r){ vec2 d = (p.xz - c.xz) / r; return 1.0 - 0.75 * exp(-dot(d, d) * 1.5) / (1.0 + max(c.y - p.y, 0.0) / r); }',
  ''
].join('\n');

// Set envStudio's uniforms once per frame for a program. Colours are linear
// [r, g, b] arrays (KIT:colour). keyDir / fillDir are unit vectors.
function envUniforms(u, low, mid, high, keyDir, keyCol, fillDir, fillCol) {
  gl.uniform3f(u.uEnvLow, low[0], low[1], low[2]);
  gl.uniform3f(u.uEnvMid, mid[0], mid[1], mid[2]);
  gl.uniform3f(u.uEnvHigh, high[0], high[1], high[2]);
  gl.uniform4f(u.uEnvKey, keyDir[0], keyDir[1], keyDir[2], 0);
  gl.uniform3f(u.uEnvKeyCol, keyCol[0], keyCol[1], keyCol[2]);
  gl.uniform4f(u.uEnvFill, fillDir[0], fillDir[1], fillDir[2], 0);
  gl.uniform3f(u.uEnvFillCol, fillCol[0], fillCol[1], fillCol[2]);
}
//// /KIT:glsl-light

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

// ───────────────────────────────────────────────────────────────────────────
// Beat lab: listening, measuring, timekeeping. Shared by both renderers.
//
// The measurement is version 1's, number for number: spectral flux computed
// HERE (positive differences between this frame's 48 bins and the last), a
// fixed threshold with hysteresis, and a running average of the intervals
// between crossings. The host's own onset values are only shown beside it (the
// K / S / H lanes) for comparison.
// ───────────────────────────────────────────────────────────────────────────
var NB = 48;
var TICK = 1 / 30;            // history cadence: scroll speed never depends on fps
var RING = 256;               // ticks kept (8.5 s), a power of two
var FLUX_SCALE = 6;
var THRESHOLD = 0.4;
var BRIGHT_GAIN = 2.4;        // display gain of the brightness track

var prev = new Float32Array(NB);
// Two texels per tick: flux, centroid, kick, snare / hat, bass, level, peak flux in the tick
var hist = new Float32Array(RING * 4 * 2);
var specBytes = new Uint8Array(NB);
var specDirty = false, histDirty = true;
for (var hi = 0; hi < RING; hi++) hist[hi * 4 + 1] = -1;   // no reading yet
var hd = 0;                   // index of the newest finished tick
var acc = 0, elapsed = 0;
var pkFlux = 0, pkKick = 0, pkSnare = 0, pkHat = 0;
var norm = 0, centroid = 0.3;
var bpm = 120;                // the interval average, version 1's readout and starting value
var lastBeat = -1, armed = true;
var measured = false;

// Every threshold crossing: when, the interval before it, how hard.
var EV = 64, evT = new Float64Array(EV).fill(-99), evIv = new Float32Array(EV), evS = new Float32Array(EV), evN = 0;
// The last 32 intervals as tempo, 60 to 240 BPM.
var HB = 24, HSPAN = 180, ivRing = new Float32Array(32), ivN = 0, hbT = new Float32Array(HB), hbV = new Float32Array(HB);

// ── The clockwork ──
// beatPos counts beats. The pendulum is at the end of its swing on every whole
// number, and the escapement lets the train jump forward one step there.
var beatPos = 0, beatInt = 0, swing = 0.12, train = 0, trainS = springNew(5.5, 0.42);
var lampL = 0, lampR = 0, theta = 0, thetaV = 0;
var envBass = envNew(0.04, 0.30), envMid = envNew(0.06, 0.40), envTre = envNew(0.02, 0.18), envLvl = envNew(0.15, 0.8);
var envFlux = envNew(0.005, 0.16);
var bKick = beatNew(0.26), bSnare = beatNew(0.26), bHat = beatNew(0.18), idle = idleNew();
var surge = 0, glint = 0, tickle = 0, hold = 0, T = 0, reduced = false;
var tubeCur = new Int8Array([-1, 1, 2]), tubeOld = new Int8Array([-1, -1, -1]), tubeMix = new Float32Array([1, 1, 1]);
var known = 0;               // 0 until a first interval has been measured

function stepAudio(f, dt) {
  var i, bands = f.bands || {}, on = f.onset || {};
  reduced = !!f.reducedMotion;
  T += dt;
  var mdt = Math.min(0.1, dt); elapsed += mdt;   // the measuring clock, capped as it always was
  envStep(envBass, bands.bass || 0, dt); envStep(envMid, bands.mid || 0, dt); envStep(envTre, bands.treble || 0, dt);
  envStep(envLvl, f.level || 0, dt);
  var kick = on.kick || 0, snare = on.snare || 0, hat = on.hat || 0;
  beatStep(bKick, kick, dt, 0.24); beatStep(bSnare, snare, dt, 0.24); beatStep(bHat, hat, dt, 0.1);
  idleStep(idle, f.level || 0, dt);

  // Spectral flux: energy appearing, never energy decaying.
  var bins = viz.bins(NB), flux = 0, cw = 0, cs = 0;
  for (i = 0; i < NB; i++) {
    var v = bins[i] || 0, d = v - prev[i];
    if (d > 0) flux += d;
    cw += v * (i / NB);
    cs += v;
    prev[i] = v;
  }
  centroid += ((cs > 0 ? cw / cs : 0) - centroid) * Math.min(1, mdt * 8);
  norm = clamp01(flux / FLUX_SCALE);
  envStep(envFlux, norm, dt);

  var crossed = false;
  if (norm > THRESHOLD && armed) {
    armed = false; crossed = true;
    var iv = lastBeat >= 0 ? elapsed - lastBeat : 0;
    if (iv > 0.25 && iv < 2) {
      bpm += (60 / iv - bpm) * 0.25;
      measured = true;
      ivRing[ivN++ % 32] = 60 / iv;
    } else iv = 0;
    lastBeat = elapsed;
    evT[evN % EV] = elapsed; evIv[evN % EV] = iv; evS[evN % EV] = norm; evN++;
  } else if (norm < THRESHOLD * 0.6) {
    armed = true;
  }

  // Histories. The trace is the reading AT the tick, as it always was. The peak
  // since the last tick is kept beside it for the fill, so a crossing that fell
  // between two ticks still shows.
  if (norm > pkFlux) pkFlux = norm;
  if (kick > pkKick) pkKick = kick;
  if (snare > pkSnare) pkSnare = snare;
  if (hat > pkHat) pkHat = hat;
  acc += mdt;
  while (acc >= TICK) {
    acc -= TICK;
    hd = (hd + 1) % RING;
    var a = hd * 4, b = (RING + hd) * 4;
    hist[a] = norm; hist[a + 1] = centroid; hist[a + 2] = pkKick; hist[a + 3] = pkSnare;
    hist[b] = pkHat; hist[b + 1] = envBass.v; hist[b + 2] = envLvl.v; hist[b + 3] = pkFlux;
    if (gl) uploadTick();
    if (acc < TICK) { pkFlux = pkKick = pkSnare = pkHat = 0; }
  }

  hold += ((elapsed - (lastBeat < 0 ? -9 : lastBeat) > 2.5 ? 1 : 0) - hold) * expK(dt, 0.4);

  known += ((measured ? 1 : 0) - known) * expK(dt, 0.25);

  // Beat phase, nudged toward what is heard. A kick is trusted most; other
  // crossings only correct an error that is already small.
  beatPos += dt * Math.max(30, Math.min(240, bpm)) / 60;
  if (bKick.hit || crossed) {
    var err = beatPos - Math.round(beatPos);
    if (bKick.hit) beatPos -= err * (Math.abs(err) < 0.3 ? 0.35 : 0.5);
    else if (Math.abs(err) < 0.18) beatPos -= err * 0.2;
  }
  var bi = Math.round(beatPos + 0.02);
  if (bi > beatInt) {
    beatInt = bi; train += 1;
    if (hold < 0.6) { if (bi & 1) lampR = 1; else lampL = 1; }
  }
  springStep(trainS, train, dt);
  lampL *= Math.exp(-dt / 0.22); lampR *= Math.exp(-dt / 0.22);
  var amp = (reduced ? 0.55 : 1) * (hold > 0.5 ? 0.11 : 1);
  swing += (amp - swing) * expK(dt, amp > swing ? 0.6 : 3.2);
  var th = swing * Math.cos(Math.PI * beatPos);
  thetaV = dt > 0 ? (th - theta) / dt : 0; theta = th;

  if (bKick.hit) surge = Math.max(surge, Math.min(1, bKick.strength * 1.5) * (reduced ? 0.4 : 1));
  surge *= Math.exp(-dt / 0.17);
  if (bSnare.hit) glint = Math.min(1, bSnare.strength * 1.5) * (reduced ? 0.4 : 1);
  glint *= Math.exp(-dt / 0.2);
  tickle = bHat.pulse;

  // Interval histogram.
  var step = HSPAN / HB, top = 0;
  for (i = 0; i < HB; i++) hbT[i] = 0;
  for (i = Math.min(32, ivN) - 1; i >= 0; i--) {
    var hb = ((ivRing[i] - 60) / step) | 0;
    if (ivRing[i] >= 60 && hb < HB) { hbT[hb]++; if (hbT[hb] > top) top = hbT[hb]; }
  }
  for (i = 0; i < HB; i++) hbV[i] += ((top ? hbT[i] / top : 0) - hbV[i]) * expK(dt, 0.15);

  // Number tubes: the new digit lights at once, the old one only leaves an afterglow,
  // so the reading is legible even when it changes on every beat.
  var n = Math.round(bpm);
  for (i = 2; i >= 0; i--) {
    var dg = n > 0 || i === 2 ? n % 10 : -1;
    n = (n / 10) | 0;
    if (dg !== tubeCur[i]) { tubeOld[i] = tubeCur[i]; tubeCur[i] = dg; tubeMix[i] = 0; }
    tubeMix[i] = Math.min(1, tubeMix[i] + dt / 0.12);
  }
}

// ───────────────────────────────────────────────────────────────────────────
// Models
// ───────────────────────────────────────────────────────────────────────────
// A spoked gear in the XY plane, facing +Z, tooth 0 centred on angle 0.
// N teeth, pitch radius r, tooth height set by the module (2r / N).
function meshGear(N, r, o) {
  o = o || {};
  var mod = 2 * r / N, ro = r + mod * 0.92, rr = r - mod * 1.1, t = (o.t || 0.05) / 2, bev = Math.min(mod * 0.22, t * 0.8);
  var ri = o.rim || rr - Math.max(mod * 1.6, r * 0.1), hub = o.hub || r * 0.2, spokes = o.spokes || 5;
  var P = [], N3 = [], I = [], i, k;
  // outline: angle fraction within a tooth, radius
  var prof = o.saw
    ? [[-0.5, rr], [-0.12, rr], [0.10, ro], [0.17, ro], [0.2, rr]]
    : [[-0.5, rr], [-0.27, rr], [-0.22, r - mod * 0.3], [-0.13, ro], [0.13, ro], [0.22, r - mod * 0.3], [0.27, rr]];
  var out = [];
  for (i = 0; i < N; i++) for (k = 0; k < prof.length; k++) {
    var a = (i + prof[k][0]) / N * Math.PI * 2;
    out.push(Math.cos(a) * prof[k][1], Math.sin(a) * prof[k][1], a);
  }
  function v(x, y, z, nx, ny, nz) { P.push(x, y, z); N3.push(nx, ny, nz); return P.length / 3 - 1; }
  function quad(a, b, c, d) { I.push(a, b, c, a, c, d); }
  var n = out.length / 3;
  for (i = 0; i < n; i++) {
    var j = (i + 1) % n, x0 = out[i * 3], y0 = out[i * 3 + 1], x1 = out[j * 3], y1 = out[j * 3 + 1];
    var dx = x1 - x0, dy = y1 - y0, l = Math.hypot(dx, dy) || 1, nx = dy / l, ny = -dx / l;
    var a0 = out[i * 3 + 2], a1 = out[j * 3 + 2], s0 = 1 - bev / Math.hypot(x0, y0), s1 = 1 - bev / Math.hypot(x1, y1);
    var ix0 = Math.cos(a0) * ri, iy0 = Math.sin(a0) * ri, ix1 = Math.cos(a1) * ri, iy1 = Math.sin(a1) * ri;
    quad(v(ix0, iy0, t, 0, 0, 1), v(x0 * s0, y0 * s0, t, 0, 0, 1), v(x1 * s1, y1 * s1, t, 0, 0, 1), v(ix1, iy1, t, 0, 0, 1));
    var q = 0.707;
    quad(v(x0 * s0, y0 * s0, t, nx * q, ny * q, q), v(x0, y0, t - bev, nx * q, ny * q, q), v(x1, y1, t - bev, nx * q, ny * q, q), v(x1 * s1, y1 * s1, t, nx * q, ny * q, q));
    quad(v(x0, y0, t - bev, nx, ny, 0), v(x0, y0, -t, nx, ny, 0), v(x1, y1, -t, nx, ny, 0), v(x1, y1, t - bev, nx, ny, 0));
    var c0 = Math.cos(a0), sn0 = Math.sin(a0), c1 = Math.cos(a1), sn1 = Math.sin(a1);
    quad(v(ix1, iy1, t, -c1, -sn1, 0), v(ix1, iy1, -t, -c1, -sn1, 0), v(ix0, iy0, -t, -c0, -sn0, 0), v(ix0, iy0, t, -c0, -sn0, 0));
  }
  // spokes: tapered, slightly below the rim face
  var ts = t * 0.7, w0 = r * 0.075, w1 = r * 0.05;
  for (i = 0; i < spokes; i++) {
    var sa = (i + 0.5) / spokes * Math.PI * 2, c = Math.cos(sa), s = Math.sin(sa), re = ri + mod * 0.2, rb = hub * 0.8;
    var ax = c * rb, ay = s * rb, bx = c * re, by = s * re, px = -s, py = c;
    quad(v(ax - px * w0, ay - py * w0, ts, 0, 0, 1), v(bx - px * w1, by - py * w1, ts, 0, 0, 1), v(bx + px * w1, by + py * w1, ts, 0, 0, 1), v(ax + px * w0, ay + py * w0, ts, 0, 0, 1));
    quad(v(ax + px * w0, ay + py * w0, ts, px, py, 0), v(bx + px * w1, by + py * w1, ts, px, py, 0), v(bx + px * w1, by + py * w1, -ts, px, py, 0), v(ax + px * w0, ay + py * w0, -ts, px, py, 0));
    quad(v(ax - px * w0, ay - py * w0, -ts, -px, -py, 0), v(bx - px * w1, by - py * w1, -ts, -px, -py, 0), v(bx - px * w1, by - py * w1, ts, -px, -py, 0), v(ax - px * w0, ay - py * w0, ts, -px, -py, 0));
  }
  var body = meshMake(P, N3, null, I);
  var h = lathZ([hub, -t, hub, t * 1.3, hub * 0.9, t * 1.7, hub * 0.55, t * 1.7, hub * 0.5, t * 1.3, 0, t * 1.3], 36);
  return meshMerge([body, h]);
}
// A lathe whose axis is Z (profile: radius, z). Discs, bobs, screws.
var rotX90 = m4Rotation(m4(), 1, 0, 0, Math.PI / 2);
function lathZ(profile, segs) { return meshTransform(meshLathe(profile, segs), rotX90); }
function at(mesh, x, y, z) { return meshTransform(mesh, m4Translation(m4(), x, y, z)); }

// Wire numerals for the glow tubes, about 0.56 wide and 0.96 tall.
function arcPts(p, cx, cy, rx, ry, a0, a1, n) {
  for (var i = 0; i <= n; i++) {
    var a = (a0 + (a1 - a0) * i / n) * Math.PI / 180;
    p.push(cx + Math.cos(a) * rx, cy + Math.sin(a) * ry, 0);
  }
  return p;
}
function digitPath(d) {
  var p = [], i;
  if (d === 0) arcPts(p, 0, 0, 0.26, 0.47, 90, 450, 40);
  else if (d === 1) p.push(-0.16, 0.28, 0, 0.03, 0.47, 0, 0.03, 0, 0, 0.03, -0.47, 0);
  else if (d === 2) { arcPts(p, 0, 0.21, 0.25, 0.26, 168, -32, 22); p.push(-0.26, -0.47, 0, 0.27, -0.47, 0); }
  else if (d === 3) { arcPts(p, -0.01, 0.235, 0.235, 0.235, 155, -72, 22); arcPts(p, -0.01, -0.21, 0.27, 0.26, 72, -155, 26); }
  else if (d === 4) p.push(0.11, -0.47, 0, 0.11, 0.47, 0, -0.28, -0.2, 0, 0.28, -0.2, 0);
  else if (d === 5) { p.push(0.22, 0.47, 0, -0.19, 0.47, 0, -0.22, 0.04, 0); arcPts(p, -0.02, -0.18, 0.28, 0.29, 128, -152, 28); }
  else if (d === 7) p.push(-0.26, 0.47, 0, 0.26, 0.47, 0, 0.06, 0.05, 0, -0.08, -0.47, 0);
  else if (d === 8) { arcPts(p, 0, 0.24, 0.21, 0.23, -90, 270, 30); arcPts(p, 0, -0.23, 0.26, 0.24, 90, -270, 34); }
  else { // 6, and 9 is a 6 turned over
    p.push(0.15, 0.47, 0, 0.02, 0.33, 0, -0.12, 0.14, 0, -0.22, -0.04, 0);
    arcPts(p, 0, -0.2, 0.26, 0.27, 165, 540, 36);
    if (d === 9) for (i = 0; i < p.length; i++) p[i] = -p[i];
  }
  return p;
}
// Split long straight runs so the tube keeps its thickness at sharp corners.
function dense(p) {
  var o = [], n = p.length / 3;
  for (var i = 0; i < n - 1; i++) {
    var x = p[i * 3], y = p[i * 3 + 1], X = p[i * 3 + 3], Y = p[i * 3 + 4], l = Math.hypot(X - x, Y - y), k = Math.max(1, Math.ceil(l / 0.022));
    if (l < 1e-4) continue;
    for (var j = 0; j < k; j++) o.push(x + (X - x) * j / k, y + (Y - y) * j / k, 0);
  }
  o.push(p[n * 3 - 3], p[n * 3 - 2], 0);
  return o;
}

// ───────────────────────────────────────────────────────────────────────────
// Shaders
// ───────────────────────────────────────────────────────────────────────────
var LIGHTS = 4;
var GLSL_LAMPS = [
  'uniform vec3 uLp[4]; uniform vec3 uLc[4];',
  'vec3 lampDiffuse(vec3 P, vec3 N){ vec3 s = vec3(0.0); for (int i = 0; i < 4; i++) { vec3 d = uLp[i] - P; float q = dot(d, d); s += uLc[i] * max(dot(N, d) / sqrt(q), 0.0) / (0.05 + q); } return s; }',
  ''
].join('\n');

var VS_METAL = [
  '#version 300 es',
  'layout(location=0) in vec3 aPos; layout(location=1) in vec3 aNrm;',
  'uniform mat4 uVP, uM;',
  'out vec3 vP, vN; out vec2 vR; out float vRad;',
  'void main(){ vec4 p = uM * vec4(aPos, 1.0); vP = p.xyz; vN = mat3(uM) * aNrm; vR = mat2(uM) * aPos.xy; vRad = length(vR); gl_Position = uVP * p; }'
].join('\n');
var FS_METAL = [
  '#version 300 es',
  'precision highp float;',
  'in vec3 vP, vN; in vec2 vR; in float vRad; out vec4 o;',
  'uniform vec3 uEye, uBase, uEmit; uniform vec4 uMat;',   // rough, metal, turned, unused
  GLSL_LIGHT, GLSL_LAMPS,
  'float h1(float x){ return fract(sin(x * 127.1) * 43758.5); }',
  'void main(){',
  '  vec3 N = normalize(vN), V = normalize(uEye - vP);',
  '  float face = smoothstep(0.8, 0.98, N.z) * uMat.z;',
  '  float r = length(vR);',
  '  float gr = r * 170.0, gi = floor(gr);',
  '  float groove = (mix(h1(gi), h1(gi + 1.0), fract(gr)) - 0.5) * clamp(1.3 - fwidth(gr) * 1.2, 0.0, 1.0);',
  '  vec2 rd = r > 1e-4 ? vR / r : vec2(1.0, 0.0);',
  '  vec3 Tn = vec3(-rd.y, rd.x, 0.0);',
  '  vec3 Ng = normalize(N + vec3(rd, 0.0) * groove * 0.22 * face);',
  '  float nv = max(dot(Ng, V), 0.02), rough = uMat.x;',
  '  vec3 F = fresnel3(nv, mix(vec3(0.045), uBase, uMat.y));',
  '  vec3 env = envStudio(normalize(mix(reflect(-V, Ng), Ng, rough * 0.6)));',
  '  vec3 c = env * F * (1.0 - 0.5 * rough) * (1.0 - 0.35 * face) + uBase * (1.0 - uMat.y) * mix(uEnvLow, uEnvHigh, N.y * 0.5 + 0.5) * 0.7;',
  '  c += pbrDirect(Ng, V, uEnvKey.xyz, uBase, max(rough, 0.2), uMat.y, uEnvKeyCol * 1.4) * (1.0 - 0.7 * face);',
  // Turned metal: the grooves run round the axis, so each light opens into a
  // bow-tie that holds still while the wheel turns under it.
  '  if (face > 0.01) {',
  '    float tk = dot(Tn, normalize(uEnvKey.xyz + V)), tf = dot(Tn, normalize(uEnvFill.xyz + V));',
  '    c += uBase * face * (uEnvKeyCol * pow(max(1.0 - tk * tk, 0.0), 90.0) * 0.55 + uEnvFillCol * pow(max(1.0 - tf * tf, 0.0), 40.0) * 0.4) * (0.75 + groove * 0.9);',
  '  }',
  '  for (int i = 0; i < 4; i++) {',
  '    vec3 d = uLp[i] - vP; float q = dot(d, d); vec3 L = d / sqrt(q), lc = uLc[i] / (0.04 + q);',
  '    c += pbrDirect(Ng, V, L, uBase, max(rough, 0.3), uMat.y, lc);',
  '    float tl = dot(Tn, normalize(L + V)); c += uBase * lc * face * pow(max(1.0 - tl * tl, 0.0), 50.0) * 0.10 * (0.75 + groove);',
  '  }',
  '  o = vec4(c + uEmit, 1.0);',
  '}'
].join('\n');

// The movement plate behind everything: engine-turned metal (overlapping
// polished discs), the soft shadows of whatever hangs in front of it, and the
// engraved swing scale with the pendulum's afterglow.
var MAXG = 14;
var VS_PLATE = [
  '#version 300 es',
  'uniform mat4 uVP; uniform vec4 uExt;',   // half width, half height, z
  'out vec3 vP;',
  'void main(){ vec2 c = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0 - 1.0; vP = vec3(c * uExt.xy, uExt.z); gl_Position = uVP * vec4(vP, 1.0); }'
].join('\n');
var FS_PLATE = [
  '#version 300 es',
  'precision highp float;',
  'in vec3 vP; out vec4 o;',
  'uniform vec3 uEye, uBase, uAcc, uHi; uniform vec4 uG[14]; uniform int uGN;',
  'uniform vec4 uPen, uPen2;',     // pivot xy, length, bob radius / angle, angular speed, max angle, scale brightness
  'uniform vec4 uTubes;',          // shelf centre xy, half width, light
  GLSL_LIGHT, GLSL_LAMPS,
  'vec2 perl(vec2 p, out float edge){',
  '  const float S = 0.066; vec2 q = p / S; float row = floor(q.y); vec2 best = vec2(0.0); float bo = -1e9; edge = 1.0;',
  '  for (int j = 1; j >= -1; j--) for (int i = 1; i >= -1; i--) {',
  '    float ry = row + float(j); float off = mod(ry, 2.0) * 0.5; float cx = floor(q.x - off) + float(i);',
  '    vec2 c = vec2(cx + off + 0.5, ry + 0.5); vec2 d = q - c; float l = length(d); float ord = ry * -1000.0 - cx;',
  '    if (l < 0.86 && ord > bo) { bo = ord; best = d; edge = smoothstep(0.86, 0.80, l); }',
  '  }',
  '  return best;',
  '}',
  'void main(){',
  '  vec3 V = normalize(uEye - vP); vec3 N = vec3(0.0, 0.0, 1.0);',
  '  float ed; vec2 d = perl(vP.xy, ed); float l = max(length(d), 1e-3); vec2 rd = d / l; vec3 Tn = vec3(-rd.y, rd.x, 0.0);',
  '  float ring = 0.8 + 0.2 * sin(l * 60.0) * clamp(1.2 - fwidth(l * 60.0) * 0.5, 0.0, 1.0);',
  '  float tk = dot(Tn, normalize(uEnvKey.xyz + V)), tf = dot(Tn, normalize(uEnvFill.xyz + V));',
  '  vec3 c = uBase * (uEnvMid * 0.30 + uEnvLow * 0.3);',
  '  c += uBase * ring * ed * (uEnvKeyCol * pow(max(1.0 - tk * tk, 0.0), 10.0) * 0.040 + uEnvFillCol * pow(max(1.0 - tf * tf, 0.0), 10.0) * 0.030);',
  '  for (int i = 0; i < 4; i++) {',
  '    vec3 q = uLp[i] - vP; float qq = dot(q, q); vec3 L = q / sqrt(qq); float tl = dot(Tn, normalize(L + V));',
  '    c += uBase * uLc[i] / (0.06 + qq) * (0.10 * max(L.z, 0.0) + 0.16 * pow(max(1.0 - tl * tl, 0.0), 16.0) * ring * ed);',
  '  }',
  // shadows, all thrown down and to the right by the key light
  '  vec2 sp = vP.xy + vec2(-0.075, 0.10); float sh = 1.0;',
  '  for (int i = 0; i < uGN; i++) {',
  '    vec4 g = uG[i]; float r = distance(sp, g.xy); float k = 0.05 + g.z * 0.06;',
  '    float a = smoothstep(k, -k, abs(r - (g.z + g.w) * 0.5) - (g.z - g.w) * 0.5);',
  '    a = max(a, smoothstep(k, -k, r - g.z * 0.24)); sh *= 1.0 - 0.72 * a;',
  '  }',
  '  vec2 e = vec2(sin(uPen2.x), -cos(uPen2.x)); vec2 pq = sp + vec2(-0.03, 0.05) - uPen.xy; float al = clamp(dot(pq, e), 0.0, uPen.z);',
  '  sh *= 1.0 - 0.6 * smoothstep(0.06, -0.02, length(pq - e * al) - 0.02);',
  '  sh *= 1.0 - 0.7 * smoothstep(0.09, -0.06, length(pq - e * uPen.z) - uPen.w);',
  '  vec2 tb = abs(sp - uTubes.xy) - vec2(uTubes.z, uTubes.z * 0.36); sh *= 1.0 - 0.6 * smoothstep(0.10, -0.05, length(max(tb, 0.0)) + min(max(tb.x, tb.y), 0.0));',
  '  c *= sh;',
  '  o = vec4(c, 1.0);',
  '}'
].join('\n');

// The engraved swing scale, on its own arc in front of the wheels, with the
// afterglow the pendulum leaves on it.
var FS_SCALE = [
  '#version 300 es',
  'precision highp float;',
  'in vec3 vP; out vec4 o; uniform vec3 uAcc, uHi; uniform vec4 uPen, uPen2;',
  'void main(){',
  '  vec2 a = vP.xy - uPen.xy; float R = length(a), th = atan(a.x, -a.y), Rs = uPen.z + uPen.w * 1.45;',
  '  float lim = uPen2.z * 1.22; float inside = smoothstep(lim + 0.004, lim, abs(th));',
  '  float pitch = uPen2.z / 10.0; float ix = th / pitch; float nr = floor(ix + 0.5); float px = fwidth(R) * 1.2;',
  '  float major = step(abs(mod(nr + 0.5, 5.0) - 0.5), 0.1);',
  '  float len = mix(0.030, 0.055, major);',
  '  float tick = smoothstep(px, 0.0, abs(ix - nr) * pitch * R - mix(0.0025, 0.004, major)) * smoothstep(px, 0.0, abs(R - Rs - len * 0.5) - len * 0.5) * inside;',
  '  float arc = smoothstep(px, 0.0, abs(R - Rs + 0.012) - 0.0016) * inside;',
  '  float tth = nr * pitch, dir = sign(uPen2.y), lag = (uPen2.x - tth) * dir;',
  '  float glow = exp(-abs(uPen2.x - tth) * 26.0) + (lag > 0.0 ? exp(-lag * 7.0) * 0.55 * min(abs(uPen2.y) * 1.2, 1.0) : 0.0);',
  '  vec3 c = (tick * (uHi * 0.55 + uAcc * glow * 3.4) + arc * (uHi * 0.28 + uAcc * exp(-abs(uPen2.x - th) * 12.0) * 1.2)) * uPen2.w;',
  '  float bed = smoothstep(uPen.w * 0.42, uPen.w * 0.10, abs(R - Rs - 0.022)) * smoothstep(lim + 0.10, lim - 0.02, abs(th));',
  '  o = vec4(c, max(tick, arc) * 0.8 + bed * 0.55 * (1.0 - max(tick, arc)));',
  '}'
].join('\n');

// Glow-tube glass: nearly invisible face on, bright at the rim, with the fine
// anode mesh and a breath of glow from the numeral inside.
var FS_GLASS = [
  '#version 300 es',
  'precision highp float;',
  'in vec3 vP, vN; in vec2 vR; in float vRad; out vec4 o;',
  'uniform vec3 uEye, uCore, uCol; uniform vec4 uMat;',    // glow, mesh pitch
  GLSL_LIGHT, GLSL_LAMPS,
  'void main(){',
  '  vec3 N = normalize(vN), V = normalize(uEye - vP); float nv = max(dot(N, V), 0.0);',
  '  vec3 R = reflect(-V, N); float f = fresnel(nv, 0.05);',
  '  vec3 c = envStudio(R) * f * 0.9;',
  '  c += uEnvKeyCol * pow(max(dot(R, uEnvKey.xyz), 0.0), 220.0) * 3.0;',
  '  vec2 q = vP.xy - uCore.xy; float s = uCore.z;',
  '  float body = exp(-dot(q, q) / (s * s * 0.42));',
  '  c += uCol * uMat.x * (body * 0.035 + pow(1.0 - nv, 2.0) * 0.10 * exp(-q.y * q.y / (s * s)));',
  '  vec2 g = q / uMat.y; g.x += mod(floor(g.y), 2.0) * 0.5; vec2 gf = abs(fract(g) - 0.5); vec2 fw = fwidth(g);',
  '  float wire = max(smoothstep(0.5 - 0.09 - fw.x, 0.5 - 0.09 + fw.x * 0.5, gf.x), smoothstep(0.5 - 0.09 - fw.y, 0.5 - 0.09 + fw.y * 0.5, gf.y));',
  '  wire = mix(wire, 0.2, clamp(max(fw.x, fw.y) * 1.6, 0.0, 1.0)) * smoothstep(0.62, 0.55, abs(q.y) / s) * smoothstep(0.2, 0.5, nv);',
  '  c += uCol * wire * body * uMat.x * 0.045;',
  '  o = vec4(c, clamp(f * 0.5 + 0.06 + wire * 0.16, 0.0, 1.0));',
  '}'
].join('\n');

// The instrument glass: one quad for the whole chart panel.
var VS_CHART = [
  '#version 300 es',
  'uniform vec2 uRes; uniform vec4 uPanel;',
  'out vec2 vPx;',
  'void main(){ vec2 c = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)); vPx = uPanel.xy + c * uPanel.zw; gl_Position = vec4(vPx / uRes * vec2(2.0, -2.0) + vec2(-1.0, 1.0), 0.0, 1.0); }'
].join('\n');
var FS_CHART = [
  '#version 300 es',
  'precision highp float;',
  'precision highp sampler2D;',
  'in vec2 vPx; out vec4 o;',
  'uniform vec4 uPanel, uPlot, uLane, uBri, uSpecR;',   // pixel rects: x, y, w, h (y down)
  'uniform vec4 uTime;',        // acc, pixels per second, newest index, now mod 60
  'uniform vec4 uLive, uLive2;',
  'uniform vec4 uDrive;',       // bass, mid, level, treble
  'uniform vec4 uStyle;',       // line half width, scale px, threshold, glint
  'uniform vec3 uBg, uAcc, uAcc2, uHi, uThr;',
  'uniform sampler2D uHist, uSpecT;',
  'const float TICK = 1.0 / 30.0, GAIN = ' + BRIGHT_GAIN.toFixed(2) + ';',
  'vec4 H(int k, int row){ if (k < 0) return row == 0 ? uLive : uLive2; return texelFetch(uHist, ivec2((int(uTime.z) - k) & 255, row), 0); }',
  'float ageOf(int k){ return k < 0 ? 0.0 : uTime.x + float(k) * TICK; }',
  'float inR(vec2 p, vec4 r){ vec2 q = abs(p - r.xy - r.zw * 0.5) - r.zw * 0.5; return max(q.x, q.y); }',
  'float seg(vec2 p, vec2 a, vec2 b){ vec2 d = b - a, q = p - a; return length(q - d * clamp(dot(q, d) / max(dot(d, d), 1e-6), 0.0, 1.0)); }',
  'void main(){',
  '  vec2 p = vPx; float S = uStyle.y;',
  '  vec2 pc = p - uPanel.xy - uPanel.zw * 0.5; vec2 pq = abs(pc) - uPanel.zw * 0.5 + 10.0 * S;',
  '  float pd = length(max(pq, 0.0)) + min(max(pq.x, pq.y), 0.0) - 10.0 * S;',
  '  float cov = smoothstep(0.7, -0.7, pd); if (cov <= 0.0) discard;',
  '  vec2 pu = (p - uPanel.xy) / uPanel.zw;',
  '  float A = 0.95 - 0.06 * uDrive.z; vec3 c = uBg * 0.30;',
  // glass: a bright bevel along the edge, a soft diagonal reflection
  '  float ed = exp(-abs(pd + 1.2 * S) / (0.9 * S));',
  '  c += mix(uAcc, vec3(1.0), 0.5) * ed * (0.10 + 0.16 * (1.0 - pu.y));',
  '  float dg = pu.x + pu.y * uPanel.w / uPanel.z * 0.8; float streak = smoothstep(0.10, 0.16, dg) * smoothstep(0.42, 0.30, dg) + 0.6 * smoothstep(0.46, 0.48, dg) * smoothstep(0.56, 0.53, dg);',
  '  c += vec3(0.010) * streak * (1.0 - pu.y * 0.7);',
  '  float x1 = uPlot.x + uPlot.z, age = (x1 - p.x) / uTime.y; float kf = (age - uTime.x) / TICK;',
  '  bool inX = p.x >= uPlot.x - 1.0 && p.x <= x1 + 1.0;',
  '  float fade = mix(0.42, 1.0, clamp(1.0 - age * uTime.y / uPlot.z, 0.0, 1.0));',
  '  float ts = uTime.w - age; float tpx = uTime.y;',
  '  float mn = abs(fract(ts * 4.0 + 0.5) - 0.5) / 4.0 * tpx, mj = abs(fract(ts + 0.5) - 0.5) * tpx;',
  '  float vgrid = 0.030 * smoothstep(1.0, 0.0, mn) + 0.075 * smoothstep(1.0, 0.0, mj);',
  '  int k0 = int(floor(kf)); float fr = kf < 0.0 ? 1.0 - age / max(uTime.x, 1e-4) : fract(kf);',
  // ── onset strength ──
  '  float d1 = inR(p, uPlot);',
  '  if (d1 < 14.0 * S && p.x > uPlot.x - 1.0) {',
  '    float yb = uPlot.y + uPlot.w, hgt = uPlot.w; float val = (yb - p.y) / hgt; float ins = smoothstep(0.6, -0.6, d1);',
  '    float hg = 1e3; for (int i = 1; i < 4; i++) hg = min(hg, abs(val - float(i) * 0.25) * hgt);',
  '    vec3 g = mix(uAcc, vec3(1.0), 0.6) * (vgrid + 0.035 * smoothstep(1.0, 0.0, hg)) * ins;',
  '    float best = 1e4;',
  '    for (int i = -5; i <= 5; i++) {',
  '      int k = k0 + i; if (k < -1) continue;',
  '      vec2 a = vec2(x1 - ageOf(k) * tpx, yb - H(k, 0).x * hgt), b = vec2(x1 - ageOf(k + 1) * tpx, yb - H(k + 1, 0).x * hgt);',
  '      best = min(best, seg(p, a, b));',
  '    }',
  '    float v = kf < 0.0 ? mix(H(0, 0).x, uLive.x, fr) : mix(H(k0, 0).x, H(k0 + 1, 0).x, fr);',
  '    float pk = kf < 0.0 ? mix(H(0, 1).w, uLive2.w, fr) : mix(H(k0, 1).w, H(k0 + 1, 1).w, fr);',
  '    vec3 lc = mix(uAcc, mix(uAcc, uHi, 0.75), smoothstep(uStyle.z - 0.03, uStyle.z + 0.12, val));',
  '    float hw = uStyle.x; float line = smoothstep(hw + 0.7, hw - 0.5, best);',
  '    float hl = 4.5 * TICK * tpx; best = min(best, 1e3); float out1 = smoothstep(13.0 * S, 2.0 * S, d1);',
  '    float halo = (max(exp(-best / (3.2 * S)) - exp(-hl / (3.2 * S)), 0.0) * 0.30 + max(exp(-best / (11.0 * S)) - exp(-hl / (11.0 * S)), 0.0) * 0.12) * out1;',
  '    float under = smoothstep(-0.5, 0.5, (max(v, pk) - val) * hgt) * ins;',
  '    float bars = 0.72 + 0.28 * step(0.32, abs(fract(kf) - 0.5) * 2.0);',
  '    g += lc * under * (0.05 + 0.30 * uDrive.y + 0.10 * uDrive.z) * (0.25 + 1.1 * val) * bars * fade;',
  '    g += lc * (line * (1.35 + 0.35 * uDrive.z) + halo * (0.45 + 0.35 * uDrive.z)) * fade;',
  '    float dash = step(0.42, fract(p.x / (9.0 * S)));',
  '    float ty = abs(p.y - (yb - uStyle.z * hgt)); g += uThr * (smoothstep(1.1, 0.1, ty) * dash * 0.55 + exp(-ty / (5.0 * S)) * 0.035) * ins;',
  '    float fl = max(yb - p.y, 0.0) / hgt; g += uAcc2 * exp(-fl * 9.0) * uDrive.x * 0.42 * ins;',
  '    g += mix(uAcc, vec3(1.0), 0.4) * smoothstep(1.0, 0.0, abs(p.y - yb)) * 0.22 * step(uPlot.x, p.x) * step(p.x, x1);',
  '    c += g;',
  '  }',
  // ── the host's own kick, snare and hat, on the same clock ──
  '  float d2 = uLane.w > 1.0 ? inR(p, uLane) : 1e3;',
  '  if (d2 < 0.0 && inX) {',
  '    float rh = uLane.w / 3.0, ry = (p.y - uLane.y) / rh; int row = int(clamp(floor(ry), 0.0, 2.0)); float yy = abs(fract(ry) - 0.5) * rh;',
  '    vec4 a0 = H(k0, 0), a1 = H(k0 + 1, 0); vec4 b0 = H(k0, 1), b1 = H(k0 + 1, 1);',
  '    float v = row == 0 ? mix(a0.z, a1.z, fr) : row == 1 ? mix(a0.w, a1.w, fr) : mix(b0.x, b1.x, fr) * 1.4;',
  '    vec3 rc = row == 0 ? uAcc : row == 1 ? uAcc2 : uHi;',
  '    float am = min(v * 1.25, 1.0) * rh * 0.40; float f = smoothstep(0.8, -0.8, yy - am);',
  '    c += mix(uAcc, vec3(1.0), 0.6) * vgrid * 0.7;',
  '    c += rc * (smoothstep(0.9, 0.0, yy) * 0.16 + f * (0.35 + 1.5 * v) * step(0.02, v)) * fade;',
  '  }',
  // ── brightness: the spectral centroid with its x2.4 display gain ──
  '  float d4 = inR(p, uBri);',
  '  if (d4 < 5.0 * S && inX) {',
  '    float y = 1.0 - (p.y - uBri.y) / uBri.w, ins = smoothstep(0.6, -0.6, d4);',
  '    float v0 = kf < 0.0 ? H(0, 0).y : H(k0, 0).y, v1 = kf < 0.0 ? uLive.y : H(k0 + 1, 0).y; float known = step(0.0, min(v0, v1)), raw = mix(v0, v1, fr);',
  '    float g0 = clamp(v0 * GAIN, 0.0, 1.0), g1 = clamp(v1 * GAIN, 0.0, 1.0), cv = mix(g0, g1, fr);',
  '    vec3 tone = mix(uAcc2, uHi, smoothstep(0.30, 0.58, raw)); tone = mix(tone, vec3(1.0), 0.25 * uDrive.w * exp(-age * 5.0));',
  '    float sl = (g0 - g1) * uBri.w / (TICK * tpx), cd = abs(y - cv) * uBri.w / sqrt(1.0 + sl * sl);',
  '    float under = smoothstep(-0.5, 0.5, (cv - y) * uBri.w);',
  '    c += mix(uAcc, vec3(1.0), 0.6) * (vgrid + 0.05 * smoothstep(1.0, 0.0, abs(y) * uBri.w) + 0.05 * smoothstep(1.0, 0.0, abs(y - 1.0) * uBri.w)) * ins;',
  '    c += tone * known * under * ins * (0.025 + 0.20 * pow(clamp(y / max(cv, 0.05), 0.0, 1.0), 4.0)) * (0.55 + 0.45 * uDrive.z) * fade;',
  '    c += mix(tone, vec3(1.0), 0.3) * known * (smoothstep(uStyle.x + 0.7, uStyle.x - 0.5, cd) * 1.4 + exp(-cd / (4.0 * S)) * 0.14 * smoothstep(5.0 * S, 0.0, d4)) * fade;',
  '  }',
  // ── the 48 bins the detector hears ──
  '  float d3 = uSpecR.w > 1.0 ? inR(p, uSpecR) : 1e3;',
  '  if (d3 < 0.0 && inX) {',
  '    float y = 1.0 - (p.y - uSpecR.y) / uSpecR.w; float col = uTime.z + 0.5 - max(kf, 0.0);',
  '    float s = texture(uSpecT, vec2(col / 256.0, (y * 47.0 + 0.5) / 48.0)).r;',
  '    s = max(s - 0.05, 0.0) / 0.95; float e = pow(s, 1.9) * 1.75;',
  '    vec3 cool = uAcc2, warm = uHi; vec3 rc = mix(cool * 0.5, mix(cool, warm, 0.55), smoothstep(0.1, 0.6, s)); rc = mix(rc, mix(warm, vec3(1.0), 0.3), smoothstep(0.6, 1.0, s));',
  '    float bin = abs(fract(y * 48.0) - 0.5) * 2.0; float bw = 48.0 / uSpecR.w; float gap = mix(1.0, smoothstep(1.0, 1.0 - bw * 2.4, bin) , clamp(1.3 - bw * 2.6, 0.0, 0.7));',
  '    c += rc * e * (0.72 + 0.5 * uDrive.w * exp(-age * 5.0)) * gap * fade;',
  '    c += mix(uAcc, vec3(1.0), 0.6) * vgrid * 0.5;',
  '  }',
  '  o = vec4(c * cov, A * cov);',
  '}'
].join('\n');

// Flat instrument marks: boxes, discs, rings and letters, all one draw call.
var VS_UI = [
  '#version 300 es',
  'layout(location=4) in vec4 aR; layout(location=5) in vec4 aC; layout(location=6) in vec4 aQ;',
  'uniform vec2 uRes; out vec2 vC; flat out vec4 vCol, vQ; out vec2 vH;',
  'void main(){ vec2 c = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)); vC = c; vCol = aC; vQ = aQ; vH = aR.zw;',
  '  gl_Position = vec4((aR.xy + c * aR.zw) / uRes * vec2(2.0, -2.0) + vec2(-1.0, 1.0), 0.0, 1.0); }'
].join('\n');
var FS_UI = [
  '#version 300 es',
  'precision highp float;',
  'in vec2 vC, vH; flat in vec4 vCol, vQ; out vec4 o;',
  'uniform sampler2D uFont; uniform vec4 uCell;',       // cell w, h in uv, columns
  'void main(){',
  '  float a; int t = int(vQ.x);',
  '  if (t == 0) a = 1.0;',
  '  else if (t == 1) { float g = vQ.y; vec2 cell = vec2(mod(g, uCell.z), floor(g / uCell.z)); a = texture(uFont, (cell + vC) * uCell.xy).a; }',
  '  else if (t == 2) { float d = length((vC - 0.5) * vH) - vQ.y; a = vQ.z > 0.0 ? smoothstep(vQ.z + 0.7, vQ.z - 0.7, abs(d)) : smoothstep(0.7, -0.7, d); }',
  '  else if (t == 5) { vec2 q = abs((vC - 0.5) * vH) - vH * 0.5 + vQ.y; a = smoothstep(0.7, -0.7, length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - vQ.y); }',
  '  else if (t == 3) { a = vC.y; a *= a; }',                       // fades upward
  '  else { float d = length((vC - 0.5) * 2.0); a = max(1.0 - d, 0.0); a = a * a * a; }',   // soft glow
  '  o = vec4(vCol.rgb * vCol.a * a, vCol.a * a * vQ.w);',
  '}'
].join('\n');

// ───────────────────────────────────────────────────────────────────────────
// Layout. World space: the plane z = 0 fills the frame exactly, 2 units tall.
// ───────────────────────────────────────────────────────────────────────────
var LY = {
  w: 0, h: 0, css: 0, asp: 1, fs: 12, tall: false, small: false, sec: 5,
  panel: new Float32Array(4), plot: new Float32Array(4), lane: new Float32Array(4), bri: new Float32Array(4), spec: new Float32Array(4),
  tx: 0, ty: 0, ts: 1, tw: 1, tubes: true,      // glow tubes: shelf centre, unit size
  px: 0, py: 0, pl: 1, pr: 0.2, pa: 0.3,        // pendulum: pivot, length, bob radius, swing
  col: new Float32Array(4),                     // the text column under the tubes, px
  gn: 0, gx: new Float32Array(12), gy: new Float32Array(12), gr: new Float32Array(12), gphi: new Float32Array(12), gs: 1
};
var TRAIN = [28, 46, 24, 52, 28, 58, 24, 46, 32, 58, 28, 52], MOD = 0.03;
var WANT = [0, -0.22, 0.52, -0.42, 0.42, -0.2, 0.62, -0.5, 0.35, -0.25, 0.5, -0.4];
function rect(r, x, y, w, h) { r[0] = Math.round(x); r[1] = Math.round(y); r[2] = Math.round(w); r[3] = Math.round(h); }
function layout(w, h, cssH, cssW) {
  var L = LY, asp = w / h, k = h / Math.max(1, cssH);
  L.w = w; L.h = h; L.css = cssH; L.asp = asp;
  L.tall = asp < 1.2; L.small = cssH < 230 || cssW < 420;
  L.fs = Math.round(k * Math.max(8.5, Math.min(cssH * 0.028, cssW * 0.0125, 30)));
  if (L.tall) L.fs = Math.round(k * Math.max(8.5, Math.min(cssW * 0.02, 26)));
  var m = Math.round(Math.min(w, h) * 0.035), fs = L.fs, px, py, pw, ph, tx, ty, tw, th;
  if (L.tall) {
    var top = h * 0.42;
    rect(L.panel, m, top, w - m * 2, h - top - m);
    tx = m; ty = m; tw = w * 0.5 - m; th = top - m * 1.6;
    px = w * 0.53; py = 0; pw = w * 0.47 - m; ph = top;
  } else if (asp > 2.2) {
    rect(L.panel, m, m, w * 0.565 - m, h - m * 2);
    tx = w * 0.582; ty = m; tw = w * 0.215; th = h - m * 2;
    px = w * 0.808; py = 0; pw = w * 0.185; ph = h;
  } else {
    rect(L.panel, m, m, w * 0.67 - m, h - m * 2);
    tx = w * 0.69; ty = h * 0.565; tw = w * 0.31 - m; th = h * 0.435 - m;
    px = w * 0.69; py = 0; pw = w * 0.31 - m; ph = h * 0.575;
  }
  // panel insides
  var P = L.panel, pad = Math.round(fs * 0.95), x0 = P[0] + pad + Math.round(fs * 2.2), x1 = P[0] + P[2] - pad - Math.round(fs * 0.4);
  var head = Math.round(fs * 2.1), yy = P[1] + Math.round(pad * 0.7), avail = P[3] - pad * 1.5;
  if (L.small) {
    x0 = P[0] + pad;
    var b = avail - head * 2;
    rect(L.plot, x0, yy + head, x1 - x0, b * 0.70);
    rect(L.lane, 0, 0, 0, 0); rect(L.spec, 0, 0, 0, 0);
    rect(L.bri, x0, L.plot[1] + L.plot[3] + head, x1 - x0, b * 0.30);
  } else {
    var a = avail - head * 3 - fs * 0.6;
    rect(L.plot, x0, yy + head, x1 - x0, a * 0.50);
    rect(L.lane, x0, L.plot[1] + L.plot[3] + fs * 0.6, x1 - x0, a * 0.16);
    rect(L.bri, x0, L.lane[1] + L.lane[3] + head, x1 - x0, a * 0.13);
    rect(L.spec, x0, L.bri[1] + L.bri[3] + head, x1 - x0, a * 0.21);
  }
  L.sec = Math.max(3.4, Math.min(8, L.plot[2] / k / 125));
  // glow tubes: size them to the column, keep room for the text under them
  var u = 2 / h, textH = L.small ? fs * 0.2 : fs * (asp > 2.2 ? 7.6 : 4.6), headH = fs * 2;
  var s = Math.min(tw * u / 3.42, (th - textH - headH) * u / 2.72);
  L.ts = s; L.tw = s * 1.72;
  L.tx = (tx + tw / 2) * u - asp;
  var used = headH + s * 2.72 / u + textH, y0 = ty + Math.max(0, (th - used) / 2);
  L.ty = 1 - (y0 + headH + s * 2.42 / u) * u;           // top of the shelf
  var cw = Math.min(tw, s * 3.42 / u);
  rect(L.col, tx + (tw - cw) / 2, y0, cw, used);
  // pendulum
  var PW = pw * u, PH = ph * u;
  L.px = (px + pw / 2) * u - asp; L.py = 1 - PH * 0.17;
  L.pr = Math.min(PH * 0.118, PW * 0.18);
  L.pl = PH * 0.83 - L.pr * 1.45 - PH * 0.075;
  L.pa = Math.min(0.40, Math.asin(clamp01((PW * 0.5 - L.pr * 1.75) / L.pl)));
  // wheel train: from the pendulum's arbor out behind the chart
  L.gs = Math.min(1, PW / 1.05); L.gn = 0;
  var gx = L.px, gy = L.py, prevR = 0, S = L.gs;
  for (var i = 0; i < TRAIN.length; i++) {
    var r = TRAIN[i] * MOD * 0.5 * S, phi = 0;
    if (i > 0) {
      var d = prevR + r, along, t;
      if (L.tall) {
        t = clamp((WANT[i] * asp * 1.1 - gx) / d, -0.86, 0.86); along = Math.sqrt(1 - t * t);
        phi = Math.atan2(-along, t);
      } else {
        t = clamp(((i === 2 && asp > 2.2 ? L.ty - L.ts * 0.1 : WANT[i]) - gy) / d, -0.86, 0.86); along = Math.sqrt(1 - t * t);
        phi = Math.atan2(t, -along);
      }
      gx += Math.cos(phi) * d; gy += Math.sin(phi) * d;
    }
    L.gx[i] = gx; L.gy[i] = gy; L.gr[i] = r; L.gphi[i] = phi; L.gn = i + 1; prevR = r;
    if (gx < -asp - 0.2 || gy < -1.3) break;
  }
}
function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }

// ───────────────────────────────────────────────────────────────────────────
// WebGL
// ───────────────────────────────────────────────────────────────────────────
var G = null, glFailed = false, builtGen = -1;
var cam = camNew(24, 0.5, 30), gov = govNew({ budgetMs: 8, steps: [1, 0.86, 0.75, 0.66] });
var MS_AT = [4, 4, 2, 0];
var POST = { exposure: 1.0, bloom: 0.55, threshold: 1.0, knee: 0.5, radius: 1, vignette: 0.34, grain: 0.022, aberration: 0, saturation: 1.04, time: 0 };
var keyDir = new Float32Array([-0.42, 0.62, 0.66]), fillDir = new Float32Array([0.72, -0.18, 0.67]);
v3Normalize(keyDir, keyDir); v3Normalize(fillDir, fillDir);
var cEnvLow = new Float32Array(3), cEnvMid = new Float32Array(3), cEnvHigh = new Float32Array(3), cKey = new Float32Array(3), cFill = new Float32Array(3);
var cSteel = new Float32Array(3), cBrass = new Float32Array(3), cDark = new Float32Array(3), cPlate = new Float32Array(3), cGlow = new Float32Array(3), cTrace = new Float32Array(3), cSec = new Float32Array(3), cWarm = new Float32Array(3), cThr = new Float32Array(3), cBob = new Float32Array(3), cText = new Float32Array(3), cInk = new Float32Array(3);
var lp = new Float32Array(12), lc = new Float32Array(12), gU = new Float32Array(MAXG * 4), M = m4(), ZERO = new Float32Array(3), emit = new Float32Array(3);

// The font: one row of capitals and figures, drawn once at the exact size.
var FONT_COLS = 16, FONT_ROWS = 4, font = { tex: null, size: 0, gen: -1, cw: 0, ch: 0, adv: 0 };
var FONT_STACK = '"JetBrains Mono", "Cascadia Mono", Consolas, ui-monospace, monospace';
function fontUpdate(size) {
  if (font.size === size && font.gen === glGen) return;
  var c = document.createElement('canvas'), x = c.getContext('2d'), fnt = '600 ' + size + 'px ' + FONT_STACK;
  x.font = fnt;
  var adv = x.measureText('0').width, cw = Math.ceil(adv + 4), ch = Math.ceil(size * 1.36);
  c.width = cw * FONT_COLS; c.height = ch * FONT_ROWS;
  x.font = fnt; x.fillStyle = '#fff'; x.textBaseline = 'alphabetic';
  for (var i = 0; i < 64; i++) x.fillText(String.fromCharCode(32 + i), (i % FONT_COLS) * cw + 2, ((i / FONT_COLS) | 0) * ch + Math.round(size * 1.02));
  if (font.tex && font.gen === glGen) gl.deleteTexture(font.tex);
  font.tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, font.tex);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  font.size = size; font.gen = glGen; font.cw = cw; font.ch = ch; font.adv = adv * 1.07;
}

var UIMAX = 900, ui = new Float32Array(UIMAX * 12), uiN = 0;
function mark(x, y, w, h, c, k, a, type, p, q, cov) {
  if (uiN >= UIMAX) return;
  var o = uiN++ * 12;
  ui[o] = x; ui[o + 1] = y; ui[o + 2] = w; ui[o + 3] = h;
  ui[o + 4] = c[0] * k; ui[o + 5] = c[1] * k; ui[o + 6] = c[2] * k; ui[o + 7] = a;
  ui[o + 8] = type; ui[o + 9] = p; ui[o + 10] = q; ui[o + 11] = cov;
}
function glyph(code, x, y, c, a) { if (code > 32 && code < 96) mark(Math.round(x) - 2, Math.round(y - font.size * 1.02), font.cw, font.ch, c, 1, a, 1, code - 32, 0, 1); }
// align 0 left, 1 right, 0.5 centre. Returns the width.
function text(str, x, y, align, c, a) {
  var n = str.length; x -= (n * font.adv - (font.adv - font.cw + 4)) * align;
  for (var i = 0; i < n; i++) glyph(str.charCodeAt(i), x + i * font.adv, y, c, a);
  return n * font.adv;
}
var digs = new Uint8Array(12);
function number(v, dec, x, y, align, c, a) {
  var k = 0, n, s = dec === 2 ? 100 : dec === 1 ? 10 : 1; n = Math.max(0, Math.round(v * s));
  do { if (dec && k === dec) digs[k++] = 46; digs[k++] = 48 + n % 10; n = (n / 10) | 0; } while ((n > 0 || (dec && k < dec + 2)) && k < 11);
  x -= k * font.adv * align;
  for (var i = 0; i < k; i++) glyph(digs[k - 1 - i], x + i * font.adv, y, c, a);
  return k * font.adv;
}

function buildGL() {
  postInit({ samples: 4, levels: 5 });
  var g = {
    metal: glProgram(VS_METAL, FS_METAL, 'metal'), plate: glProgram(VS_PLATE, FS_PLATE, 'plate'), scale: glProgram(VS_PLATE, FS_SCALE, 'scale'), glass: glProgram(VS_METAL, FS_GLASS, 'tube glass'),
    chart: glProgram(VS_CHART, FS_CHART, 'chart'), ui: glProgram(VS_UI, FS_UI, 'marks'),
    gears: {}, digits: [], hist: null, spec: null, i: 0
  };
  var i, mesh;
  for (i = 0; i < TRAIN.length; i++) if (!g.gears[TRAIN[i]]) {
    mesh = meshGear(TRAIN[i], TRAIN[i] * MOD / 2, { t: 0.06, spokes: TRAIN[i] < 30 ? 4 : TRAIN[i] < 50 ? 5 : 6, hub: 0.055 + TRAIN[i] * 0.0008, rim: TRAIN[i] * MOD * 0.5 - 0.04 - TRAIN[i] * 0.0016 });
    g.gears[TRAIN[i]] = glMesh(mesh);
  }
  g.escape = glMesh(meshGear(30, 1, { saw: true, t: 0.10, rim: 0.80, spokes: 6, hub: 0.16 }));
  // the anchor that rocks on the escape wheel
  g.anchor = glMesh(meshMerge([
    meshTube(arcPts([], 0, -0.52, 0.86, 0.78, 163, 17, 36), 0.052, 12),
    lathZ([0.17, -0.07, 0.17, 0.09, 0.13, 0.12, 0, 0.12], 32)]));
  // pendulum rod: a gridiron of three rods with crosspieces, unit length
  mesh = [at(meshCylinder(0.0085, 0.0085, 1, 14, true), 0, -0.5, 0)];
  mesh.push(at(meshCylinder(0.0062, 0.0062, 0.60, 12, true), -0.034, -0.44, 0), at(meshCylinder(0.0062, 0.0062, 0.60, 12, true), 0.034, -0.44, 0));
  for (i = 0; i < 3; i++) mesh.push(at(meshBox(0.092, 0.017, 0.022), 0, -0.145 - i * 0.295, 0));
  g.rod = glMesh(meshMerge(mesh));
  // bob: a heavy turned lens, unit radius
  g.bob = glMesh(lathZ([1, -0.10, 1.0, 0.02, 0.985, 0.07, 0.95, 0.10, 0.90, 0.11, 0.885, 0.085, 0.86, 0.085, 0.84, 0.115, 0.70, 0.175, 0.50, 0.225, 0.36, 0.245, 0.35, 0.215, 0.32, 0.215, 0.31, 0.26, 0.27, 0.28, 0.25, 0.28, 0.245, 0.24, 0, 0.24], 96));
  g.disc = glMesh(lathZ([1, 0, 0.96, 0.16, 0.8, 0.34, 0.5, 0.48, 0, 0.55], 40));       // jewel, lamp dome
  g.collar = glMesh(lathZ([1.0, 0, 1.0, 0.35, 0.9, 0.5, 0.66, 0.5, 0.62, 0.25, 0, 0.25], 40));
  g.nut = glMesh(meshGear(16, 1, { t: 1.1, rim: 0.45, spokes: 3, hub: 0.44 }));
  g.box = glMesh(meshBox(1, 1, 1));
  // glow tube parts (unit: tube radius 0.5, foot at y = 0)
  g.foot = glMesh(meshLathe([0, 0, 0.56, 0, 0.56, 0.05, 0.54, 0.08, 0.50, 0.10, 0.50, 0.22, 0.47, 0.27, 0, 0.27], 48));
  g.band = glMesh(meshLathe([0.515, 0.10, 0.53, 0.115, 0.53, 0.155, 0.515, 0.17], 48));
  g.envl = glMesh(meshLathe([0.46, 0.22, 0.49, 0.40, 0.49, 1.62, 0.475, 1.80, 0.42, 1.98, 0.32, 2.12, 0.19, 2.21, 0.09, 2.25, 0.055, 2.30, 0.03, 2.37, 0, 2.39], 56));
  g.pins = glMesh(meshMerge([at(meshCylinder(0.012, 0.012, 1.55, 8), -0.36, 1.0, -0.10), at(meshCylinder(0.012, 0.012, 1.55, 8), 0.36, 1.0, -0.10), at(meshBox(0.80, 0.03, 0.10), 0, 1.80, -0.08), at(meshBox(0.80, 0.03, 0.10), 0, 0.36, -0.08)]));
  g.back = glMesh(meshMerge([at(meshBox(0.80, 1.50, 0.02), 0, 1.08, -0.30), at(meshBox(0.10, 1.50, 0.16), -0.41, 1.08, -0.22), at(meshBox(0.10, 1.50, 0.16), 0.41, 1.08, -0.22)]));
  for (i = 0; i < 10; i++) g.digits.push(glMesh(meshTube(dense(digitPath(i)), 0.026, 10)));
  // data
  g.hist = glDataTex(RING, 2, gl.RGBA32F, gl.RGBA, gl.FLOAT, gl.NEAREST);
  g.spec = glDataTex(RING, NB, gl.R8, gl.RED, gl.UNSIGNED_BYTE, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, RING, NB, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array(RING * NB));
  // marks
  g.quad = { vao: gl.createVertexArray(), count: 4, type: 0 };
  gl.bindVertexArray(g.quad.vao);
  g.uiBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, g.uiBuf);
  gl.bufferData(gl.ARRAY_BUFFER, ui.byteLength, gl.DYNAMIC_DRAW);
  gl.bindVertexArray(null);
  glInstances(g.quad, g.uiBuf, [[4, 4], [5, 4], [6, 4]], 12);
  histDirty = true;
  return g;
}

function uploadTick() {
  histDirty = true;
  if (!G || builtGen !== glGen || glLost) return;
  for (var i = 0; i < NB; i++) specBytes[i] = clamp01(prev[i]) * 255;
  gl.bindTexture(gl.TEXTURE_2D, G.spec);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, hd, 0, 1, NB, gl.RED, gl.UNSIGNED_BYTE, specBytes);
}

function colours() {
  var C = colT, i;
  cTrace.set(C.accent); colLift(cTrace, 0.30);
  cSec.set(C.accent2); colLift(cSec, 0.17);
  // two near-identical theme colours: tell them apart by brightness instead
  var dist = Math.abs(cTrace[0] - cSec[0]) + Math.abs(cTrace[1] - cSec[1]) + Math.abs(cTrace[2] - cSec[2]);
  if (dist < 0.22) colScale(cSec, cSec, 0.55);
  cWarm.set(C.highlight); colLift(cWarm, 0.45);
  colMix(cThr, cSec, colWhite, 0.30);
  colMix(cGlow, C.accent, cWarm, 0.18); colSat(cGlow, cGlow, 1.25); colLift(cGlow, 0.22);
  // metals keep a tint of the cover without turning into coloured plastic
  colMix(cSteel, colWhite, cTrace, 0.20); colScale(cSteel, cSteel, 0.62 / Math.max(0.2, colLuma(cSteel)));
  colMix(cBrass, cWarm, cSec, 0.45); colSat(cBrass, cBrass, 0.95); colScale(cBrass, cBrass, 0.50 / Math.max(0.1, colLuma(cBrass)));
  for (i = 0; i < 3; i++) cBrass[i] = Math.min(cBrass[i], 0.95);
  colMix(cBob, cTrace, cWarm, 0.35); colScale(cBob, cBob, 0.52 / Math.max(0.1, colLuma(cBob)));
  for (i = 0; i < 3; i++) cBob[i] = Math.min(cBob[i], 0.95);
  colMix(cPlate, colWhite, cTrace, 0.28); colScale(cPlate, cPlate, 0.17 / Math.max(0.1, colLuma(cPlate)));
  colMix(cDark, C.bg, colWhite, 0.015);
  colMix(cEnvLow, C.bg, cTrace, 0.02);
  colMix(cEnvMid, C.bg, cTrace, 0.10); colMix(cEnvHigh, cTrace, colWhite, 0.4); colScale(cEnvHigh, cEnvHigh, 0.20);
  colMix(cKey, colWhite, cWarm, 0.25); colMix(cFill, cSec, colWhite, 0.1);
  colMix(cText, colWhite, cTrace, 0.22);
}

function frameUniforms(u) {
  gl.uniformMatrix4fv(u.uVP, false, cam.viewProj);
  gl.uniform3fv(u.uEye, cam.eye);
  envUniforms(u, cEnvLow, cEnvMid, cEnvHigh, keyDir, cInk, fillDir, cFillNow);
  gl.uniform3fv(u.uLp, lp); gl.uniform3fv(u.uLc, lc);
}
var cFillNow = new Float32Array(3);
function lamp(i, x, y, z, c, k) { lp[i * 3] = x; lp[i * 3 + 1] = y; lp[i * 3 + 2] = z; lc[i * 3] = c[0] * k; lc[i * 3 + 1] = c[1] * k; lc[i * 3 + 2] = c[2] * k; }
function part(mesh, x, y, z, roll, s, col, k, rough, metal, turned, em, ek) {
  var u = G.metal.u;
  m4Model(M, x, y, z, 0, 0, roll, s);
  gl.uniformMatrix4fv(u.uM, false, M);
  gl.uniform3f(u.uBase, col[0] * k, col[1] * k, col[2] * k);
  gl.uniform4f(u.uMat, rough, metal, turned, 0);
  if (em) gl.uniform3f(u.uEmit, em[0] * ek, em[1] * ek, em[2] * ek); else gl.uniform3f(u.uEmit, 0, 0, 0);
  glDraw(mesh);
}

function drawGL(f, dt) {
  var L = LY, i, x, y;
  if (builtGen !== glGen) {
    try { G = buildGL(); builtGen = glGen; colT.k0 = ''; font.size = 0; }
    catch (e) { if (gl.isContextLost()) return; glFailed = true; console.error('beatlab: ' + e.message); return; }
  }
  colTheme(f.theme); colours();
  govBegin(gov);
  var cap = Math.min(1, 1440 / glH) * gov.scale, W = Math.max(1, Math.round(glW * cap)), Hh = Math.max(1, Math.round(glH * cap));
  postSamples(MS_AT[gov.level]);
  if (W !== L.w || Hh !== L.h || f.size.height !== L.css) layout(W, Hh, f.size.height, f.size.width);
  postResize(W, Hh);
  fontUpdate(L.fs);
  var lvl = envLvl.v, bass = envBass.v, awake = 1 - 0.55 * idle.v, asp = L.asp;

  // camera: straight on, so the instruments read true, with the slightest drift
  var dr = reduced ? 0.3 : 1, dist = 1 / Math.tan(cam.fov / 2);
  cam.target[0] = 0; cam.target[1] = 0; cam.target[2] = 0;
  camOrbit(cam, Math.sin(T * 0.13) * 0.022 * dr, Math.sin(T * 0.17 + 1) * 0.014 * dr, dist);
  camUpdate(cam, asp);

  // light: the room, then four lamps that belong to the instruments
  var keyK = (0.95 + 0.55 * lvl) * awake + 0.12;
  colScale(cInk, cKey, keyK * 1.5); colScale(cFillNow, cFill, 0.7 + 0.5 * lvl);
  var u2 = 2 / Hh, headX = (L.plot[0] + L.plot[2]) * u2 - asp, headY = 1 - (L.plot[1] + L.plot[3] * (1 - envFlux.v)) * u2;
  lamp(0, headX - 0.05, headY, 0.22, cTrace, 0.05 + 0.62 * envFlux.v);
  lamp(1, L.tx, L.ty + L.ts * 1.1, 0.30, cGlow, (0.16 + 0.34 * surge) * (1 - 0.5 * hold));
  var lr = L.pl, la = L.pa + L.pr * 1.42 / L.pl, side = lampR > lampL ? 1 : -1;
  lamp(2, L.px + side * Math.sin(la) * lr, L.py - Math.cos(la) * lr, 0.12, cGlow, 0.30 * Math.max(lampL, lampR));
  lamp(3, L.px, L.py - L.pl - L.pr * 1.2, 0.35, cSec, 0.05 + 0.40 * bass);

  postBegin();
  gl.clearColor(0, 0, 0, 1); gl.clearDepth(1); gl.depthMask(true);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.disable(gl.BLEND); gl.enable(gl.DEPTH_TEST); gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK);

  // wheels first (they hide most of the plate)
  var th = theta * L.pa, er = Math.min(L.pr * 1.65, (1 - L.py) * 0.98), za = -0.17 * L.gs;
  var P = G.metal; gl.useProgram(P.prog); frameUniforms(P.u);
  var ang = trainS.x * Math.PI * 2 / 30, n = 0;
  for (i = 0; i < L.gn; i++) {
    var N = TRAIN[i];
    if (i > 0) { var pN = TRAIN[i - 1], ph = L.gphi[i]; ang = ph + Math.PI + Math.PI / N - (ang - ph) * pN / N; }
    part(G.gears[N], L.gx[i], L.gy[i], za - (i & 1 ? 0.004 : 0), ang, L.gs, i & 1 ? cBrass : cSteel, i & 1 ? 0.85 : 0.8, 0.34, 1, 1, null, 0);
    part(G.disc, L.gx[i], L.gy[i], za + 0.045 * L.gs, 0, L.gs * (0.022 + 0.0004 * N), cSec, 0.6, 0.12, 0, 0, cSec, 0.10 + 1.7 * glint);
    gU[n++] = L.gx[i]; gU[n++] = L.gy[i]; gU[n++] = L.gr[i]; gU[n++] = L.gr[i] * 0.80 - 0.05 * L.gs;
  }
  part(G.escape, L.px, L.py, za + 0.075, -trainS.x * Math.PI * 2 / 30, er, cBob, 0.9, 0.28, 1, 1, null, 0);
  gU[n++] = L.px; gU[n++] = L.py; gU[n++] = er; gU[n++] = er * 0.8;
  part(G.anchor, L.px, L.py + er * 0.02, za + 0.125, th * 1.1, er * 0.92, cSteel, 0.95, 0.24, 1, 0, null, 0);
  // pendulum
  part(G.rod, L.px, L.py, 0.02, th, L.pl, cSteel, 1.0, 0.22, 1, 0, null, 0);
  var bx = L.px + Math.sin(th) * L.pl, by = L.py - Math.cos(th) * L.pl;
  part(G.bob, bx, by, 0.03, th, L.pr, cBob, 1.0, 0.22, 1, 1, null, 0);
  part(G.disc, bx, by, 0.03 + L.pr * 0.23, 0, L.pr * 0.225, cGlow, 0.4, 0.1, 0, 0, cGlow, (0.35 + 2.8 * surge) * (1 - 0.5 * idle.v));
  part(G.nut, L.px + Math.sin(th) * (L.pl + L.pr * 1.13), L.py - Math.cos(th) * (L.pl + L.pr * 1.13), 0.02, th, L.pr * 0.10, cBrass, 1, 0.3, 1, 1, null, 0);
  part(G.collar, L.px, L.py, 0.0, 0, L.pr * 0.30, cSteel, 1, 0.25, 1, 1, null, 0);
  part(G.disc, L.px, L.py, L.pr * 0.09, 0, L.pr * 0.17, cSec, 0.6, 0.1, 0, 0, cSec, 0.25 + 1.7 * glint);
  for (i = -1; i <= 1; i += 2) {
    x = L.px + i * Math.sin(la) * lr; y = L.py - Math.cos(la) * lr;
    var on = i > 0 ? lampR : lampL;
    part(G.collar, x, y, -0.06, 0, L.pr * 0.26, cSteel, 0.9, 0.3, 1, 1, null, 0);
    part(G.disc, x, y, -0.045, 0, L.pr * 0.17, cGlow, 0.35, 0.12, 0, 0, cGlow, 0.10 + 5.0 * on);
  }
  // tube shelf and tubes
  var s = L.ts, breathe = 1 + (reduced ? 0 : 0.03 * surge);
  m4Identity(M); M[0] = L.tw * 2; M[5] = s * 0.26; M[10] = s * 1.3; M[12] = L.tx; M[13] = L.ty - s * 0.13; M[14] = 0;
  gl.uniformMatrix4fv(P.u.uM, false, M);
  gl.uniform3f(P.u.uBase, cSteel[0] * 0.30, cSteel[1] * 0.30, cSteel[2] * 0.30); gl.uniform4f(P.u.uMat, 0.42, 1, 0, 0); gl.uniform3f(P.u.uEmit, 0, 0, 0);
  glDraw(G.box);
  var gk = (1.0 + 1.5 * surge + 0.35 * lvl) * (1 - 0.55 * hold) * (0.28 + 0.72 * known) * 1.55;
  for (i = 0; i < 3; i++) {
    x = L.tx + (i - 1) * s * 1.12; y = L.ty;
    part(G.foot, x, y, 0, 0, s, cSteel, 0.10, 0.38, 0.4, 0, null, 0);
    part(G.band, x, y, 0, 0, s, cBrass, 1, 0.25, 1, 0, null, 0);
    part(G.back, x, y, 0, 0, s, cSteel, 0.035, 0.6, 0.2, 0, cGlow, 0.006 * gk);
    part(G.pins, x, y, 0, 0, s, cSteel, 0.7, 0.35, 1, 0, null, 0);
    var cur = tubeCur[i], old = tubeOld[i], mx = tubeMix[i], yc = y + s * 1.08, sc = s * 1.30;
    // the numerals that are not lit are still there, one behind the other
    var g1 = (cur < 0 ? 8 : (cur + 3) % 10), g2 = (cur < 0 ? 0 : (cur + 7) % 10);
    if (!L.small) part(G.digits[g1], x, yc, -s * 0.16, 0, sc * 0.96, cSteel, 0.22, 0.5, 1, 0, cGlow, 0.006);
    if (!L.small) part(G.digits[g2], x, yc, -s * 0.24, 0, sc * 0.94, cSteel, 0.14, 0.5, 1, 0, cGlow, 0.004);
    if (old >= 0 && mx < 1) part(G.digits[old], x, yc, -s * 0.05, 0, sc, cGlow, 0.1, 0.5, 0, 0, cGlow, gk * 0.45 * (1 - mx) * (1 - mx));
    if (cur >= 0) { colMix(emit, cGlow, colWhite, 0.10 + 0.22 * surge); part(G.digits[cur], x, yc, 0, 0, sc * breathe, cGlow, 0.1, 0.5, 0, 0, emit, gk * 2.2); }
  }

  P = G.plate; gl.useProgram(P.prog); frameUniforms(P.u);
  gl.disable(gl.CULL_FACE);
  gl.uniform4f(P.u.uExt, asp * 1.25, 1.25, -0.30, 0);
  gl.uniform3fv(P.u.uBase, cPlate); gl.uniform3fv(P.u.uAcc, cGlow); gl.uniform3fv(P.u.uHi, cText);
  gl.uniform4fv(P.u.uG, gU); gl.uniform1i(P.u.uGN, n >> 2);
  gl.uniform4f(P.u.uPen, L.px, L.py, L.pl, L.pr);
  gl.uniform4f(P.u.uPen2, th, thetaV * L.pa, L.pa, 1);
  gl.uniform4f(P.u.uTubes, L.tx, L.ty + s * 0.2, L.tw, 0);
  gl.bindVertexArray(glEmptyVao()); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

  gl.depthMask(false); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  P = G.scale; gl.useProgram(P.prog);
  gl.uniformMatrix4fv(P.u.uVP, false, cam.viewProj);
  gl.uniform4f(P.u.uExt, asp * 1.1, 1.1, -0.085, 0);
  gl.uniform3fv(P.u.uAcc, cGlow); gl.uniform3fv(P.u.uHi, cText);
  gl.uniform4f(P.u.uPen, L.px, L.py, L.pl, L.pr);
  gl.uniform4f(P.u.uPen2, th, thetaV * L.pa, L.pa, 1);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

  // the chart glass
  gl.disable(gl.DEPTH_TEST);
  P = G.chart; gl.useProgram(P.prog);
  var pps = L.plot[2] / L.sec, S = Math.max(0.8, L.fs / 11);
  if (histDirty) { glBindTex(0, G.hist); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, RING, 2, gl.RGBA, gl.FLOAT, hist); histDirty = false; }
  glBindTex(1, G.spec); glBindTex(0, G.hist);
  gl.uniform1i(P.u.uHist, 0); gl.uniform1i(P.u.uSpecT, 1);
  gl.uniform2f(P.u.uRes, W, Hh);
  gl.uniform4fv(P.u.uPanel, L.panel); gl.uniform4fv(P.u.uPlot, L.plot); gl.uniform4fv(P.u.uLane, L.lane); gl.uniform4fv(P.u.uBri, L.bri); gl.uniform4fv(P.u.uSpecR, L.spec);
  gl.uniform4f(P.u.uTime, acc, pps, hd, elapsed % 60);
  gl.uniform4f(P.u.uLive, norm, centroid, pkKick, pkSnare); gl.uniform4f(P.u.uLive2, pkHat, 0, 0, Math.max(norm, pkFlux));
  gl.uniform4f(P.u.uDrive, bass, envMid.v, lvl, envTre.v);
  gl.uniform4f(P.u.uStyle, (0.85 + 0.45 * lvl) * S, S, THRESHOLD, glint);
  gl.uniform3fv(P.u.uBg, colT.bg); gl.uniform3fv(P.u.uAcc, cTrace); gl.uniform3fv(P.u.uAcc2, cSec); gl.uniform3fv(P.u.uHi, cWarm); gl.uniform3fv(P.u.uThr, cThr);
  gl.bindVertexArray(glEmptyVao()); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

  drawMarks(pps, S);
  gl.bindBuffer(gl.ARRAY_BUFFER, G.uiBuf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, ui, 0, uiN * 12);
  P = G.ui; gl.useProgram(P.prog); glBindTex(0, font.tex);
  gl.uniform1i(P.u.uFont, 0); gl.uniform2f(P.u.uRes, W, Hh); gl.uniform4f(P.u.uCell, 1 / FONT_COLS, 1 / FONT_ROWS, FONT_COLS, 0);
  gl.bindVertexArray(G.quad.vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, uiN);

  // tube glass goes last, over everything it encloses
  gl.enable(gl.DEPTH_TEST); gl.enable(gl.CULL_FACE);
  P = G.glass; gl.useProgram(P.prog); frameUniforms(P.u);
  gl.uniform3fv(P.u.uCol, cGlow); gl.uniform4f(P.u.uMat, gk, s * 0.085, 0, 0);
  for (i = 0; i < 3; i++) {
    x = L.tx + (i - 1) * s * 1.12;
    m4Model(M, x, L.ty, 0, 0, 0, 0, s); gl.uniformMatrix4fv(P.u.uM, false, M);
    gl.uniform3f(P.u.uCore, x, L.ty + s * 1.08, s);
    gl.uniform4f(P.u.uMat, tubeCur[i] < 0 ? 0.05 : gk, s * 0.085, 0, 0);
    glDraw(G.envl);
  }
  gl.disable(gl.CULL_FACE);
  POST.time = T; POST.bloom = 0.42 + 0.22 * lvl + 0.10 * surge; POST.exposure = 1.05;
  postEnd(POST);
  govEnd(gov, dt);
}

function drawMarks(pps, S) {
  var L = LY, fs = L.fs, i, p = L.plot, x0 = p[0], x1 = p[0] + p[2], yb = p[1] + p[3], adv = font.adv;
  var C = cText, hy = p[1] - fs * 0.62, px = Math.max(1, Math.round(S * 0.9));
  uiN = 0;
  text('ONSET STRENGTH', x0, hy, 0, C, 0.62);
  number(Math.max(norm, envFlux.v * 0.98), 2, x0 + adv * 15.2, hy, 0, cTrace, 0.35 + 0.65 * envFlux.v);
  if (!L.small) {
    text('1', x0 - fs * 0.55, p[1] + fs * 0.72, 1, C, 0.34); text('0', x0 - fs * 0.55, yb, 1, C, 0.34);
    text('K', x0 - fs * 0.55, L.lane[1] + L.lane[3] * (1 / 6) + fs * 0.36, 1, cTrace, 0.45 + 0.55 * bKick.pulse);
    text('S', x0 - fs * 0.55, L.lane[1] + L.lane[3] * 0.5 + fs * 0.36, 1, cSec, 0.6 + 0.4 * bSnare.pulse);
    text('H', x0 - fs * 0.55, L.lane[1] + L.lane[3] * (5 / 6) + fs * 0.36, 1, cWarm, 0.45 + 0.55 * bHat.pulse);
    text('SPECTRUM', x0, L.spec[1] - fs * 0.62, 0, C, 0.5);
  }
  text('BRIGHTNESS', x0, L.bri[1] - fs * 0.62, 0, C, 0.62); text('X2.4', x1, L.bri[1] - fs * 0.62, 1, C, 0.36);
  var ty = yb - THRESHOLD * p[3];
  if (L.small) text('THR', x0 + fs * 0.3, ty - fs * 0.35, 0, cThr, 0.7); else text('THR', x0 - fs * 0.45, ty + fs * 0.36, 1, cThr, 0.8);

  // beat pins
  var bottom = L.small ? yb : L.lane[1] + L.lane[3], gapY = p[1] + fs * 1.45;
  for (i = Math.min(EV, evN) - 1; i >= 0; i--) {
    var e = (evN - 1 - i) % EV, age = elapsed - evT[e], x = x1 - age * pps;
    if (x < x0 + 1 || age < 0) continue;
    var fr = 1 - (x1 - x) / p[2], a = (0.16 + 0.24 * fr) * (1 + 0.9 * glint), fresh = Math.exp(-age / 0.35);
    mark(x - px * 0.5, p[1], px, bottom - p[1], cWarm, 1, a * 0.75 + fresh * 0.5, 0, 0, 0, 0);
    var hr = fs * (0.24 + 0.10 * fresh);
    mark(x - hr - 2, p[1] - hr - 2, hr * 2 + 4, hr * 2 + 4, cWarm, 1.1 + 2.2 * fresh, 0.35 + 0.55 * fr, 2, hr, 0, 0.8);
    if (!reduced && age < 0.55) {
      var q = age / 0.55, rr = fs * (0.4 + 2.4 * (1 - (1 - q) * (1 - q)));
      mark(x - rr - 3, p[1] - rr - 3, rr * 2 + 6, rr * 2 + 6, cWarm, 1.3, (1 - q) * (1 - q) * 0.8, 2, rr, px * 0.7, 0);
    }
    if (!L.small && evIv[e] > 0) {
      var wpx = evIv[e] * pps, lw = adv * 3;
      if (wpx > lw * 1.7 && x - wpx > x0 + adv * 0.5) {
        var xm = x - wpx * 0.5;
        number(evIv[e] * 1000, 0, xm, gapY - fs * 0.05, 0.5, C, 0.30 + 0.32 * fr);
        var arm = wpx * 0.5 - lw * 0.62 - fs * 0.35;
        if (arm > 3) { mark(x - wpx + fs * 0.3, gapY - fs * 0.42, arm, px, C, 1, 0.16, 0, 0, 0, 0); mark(x - fs * 0.3 - arm, gapY - fs * 0.42, arm, px, C, 1, 0.16, 0, 0, 0, 0); }
      }
    }
  }
  // the pen
  var py = yb - norm * p[3], r = fs * (0.22 + 0.12 * envFlux.v), g = fs * (2 + 3 * envFlux.v);
  mark(x1 - g, py - g, g * 2, g * 2, cTrace, 1, 0.25 + 0.6 * envFlux.v, 4, 0, 0, 0);
  mark(x1 - r - 2, py - r - 2, r * 2 + 4, r * 2 + 4, cTrace, 2.6 + 2 * envFlux.v, 1, 2, r, 0, 1);

  // tempo column
  var c = L.col, cx = c[0], cr = c[0] + c[2], sy = (1 - (LY.ty - L.ts * 0.26)) * L.h * 0.5;
  text('BPM', cx, c[1] + fs * 1.05, 0, C, 0.75);
  if (c[2] > adv * 12) {
    var st = !measured ? 'WAITING' : hold > 0.5 ? 'HOLD' : 'LIVE', w = st.length * adv, lit = Math.max(lampL, lampR);
    if (!measured) {
      // nothing measured yet: say so louder than the resting numerals do
      var pu = 0.75 + 0.25 * Math.cos(T * 1.8);
      mark(cr - w - fs * 1.5, c[1] - fs * 0.05, w + fs * 1.85, fs * 1.5, cWarm, 0.22, 0.30 + 0.25 * pu, 5, fs * 0.4, 0, 1);
      text(st, cr, c[1] + fs * 1.05, 1, cWarm, 0.7 + 0.3 * pu);
      lit = pu;
    } else text(st, cr, c[1] + fs * 1.05, 1, hold < 0.5 ? cTrace : C, hold > 0.5 ? 0.4 : 0.75);
    var dr = fs * 0.24;
    mark(cr - w - fs * 0.75 - dr, c[1] + fs * 0.68 - dr, dr * 2, dr * 2, measured ? cTrace : cWarm, 1 + 2.5 * lit, 0.25 + 0.75 * lit, 2, dr - 1, 0, 1);
  }
  if (L.small) return;
  var y = sy + fs * 1.75, room = c[1] + c[3] - y, tall = room > fs * 4.6;
  mark(cx - fs * 0.7, y - fs * 0.9, c[2] + fs * 1.4, room + fs * 0.9, colT.bg, 0.5, 0.74, 5, fs * 0.6, 0, 1);
  // interval histogram
  var hh = tall ? room - fs * 3.4 : room - fs * 1.1, bw = c[2] / HB, base = y + hh - fs * 0.4;
  y -= fs * 0.4;
  if (hh > fs) {
    for (i = 0; i < HB; i++) {
      var hv = hbV[i], bh = Math.max(px, hv * hh), near = Math.exp(-Math.pow((60 + (i + 0.5) * HSPAN / HB - bpm) / 6, 2));
      mark(cx + i * bw + bw * 0.14, base - bh, bw * 0.72, bh, near > 0.4 ? cTrace : cSec, hv > 0.02 ? 1.0 : 0.6, hv > 0.02 ? 0.45 + 0.5 * hv : 0.28, 0, 0, 0, 0.5);
    }
    var mx = cx + clamp01((bpm - 60) / HSPAN) * c[2];
    mark(mx - px * 0.5, base - hh, px, hh, cWarm, 1.2, 0.5 * (1 - 0.6 * hold), 3, 0, 0, 0);
    text('60', cx, base + fs * 1.2, 0, C, 0.38); text('150', cx + c[2] * 0.5, base + fs * 1.2, 0.5, C, 0.38); text('240', cr, base + fs * 1.2, 1, C, 0.38);
  }
  if (tall) {
    var by = base + fs * 2.75;
    text('LAST GAP', cx, by, 0, C, 0.5);
    var rx = cr - text(' MS', cr, by, 1, C, 0.5);
    if (evN && evIv[(evN - 1) % EV] > 0) number(evIv[(evN - 1) % EV] * 1000, 0, rx, by, 1, C, 0.9); else text('---', rx, by, 1, C, 0.4);
  }
}

// ───────────────────────────────────────────────────────────────────────────
// Canvas 2D fallback: the same measurements as a flat drawing
// ───────────────────────────────────────────────────────────────────────────
// Colours for the flat drawing: the theme lifted until it reads on near-black,
// and the two of them pushed apart in brightness if they are nearly the same.
// Rebuilt only when the theme changes.
var css = { a: '' }, cA = new Float32Array(3), cB = new Float32Array(3), cX = new Float32Array(3);
function cssOf(c, a) {
  var o = '';
  for (var i = 0; i < 3; i++) { var v = clamp01(c[i]); o += Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055)) + ','; }
  return 'rgba(' + o + a + ')';
}
function css2d(theme) {
  colTheme(theme);
  if (!colT.changed && css.a) return;
  cA.set(colT.accent); colLift(cA, 0.34);
  cB.set(colT.accent2); colLift(cB, 0.19);
  if (Math.abs(cA[0] - cB[0]) + Math.abs(cA[1] - cB[1]) + Math.abs(cA[2] - cB[2]) < 0.25) { colScale(cB, cB, 0.19 / colLuma(cB)); colMix(cA, cA, colWhite, 0.45); }
  css.a = cssOf(cA, 1); css.aFill = cssOf(cA, 0.45); css.aFoot = cssOf(cA, 0.02); css.aHalo = cssOf(cA, 0.22); css.aEdge = cssOf(cA, 0.35); css.aRoom = cssOf(cA, 0.10);
  css.b = cssOf(cB, 1); css.bFill = cssOf(cB, 0.20);
  colMix(cX, cB, colWhite, 0.30); css.thr = cssOf(cX, 0.85);
  colMix(cX, cA, colWhite, 0.65); css.hi = cssOf(cX, 0.9);
}
function draw2d(f) {
  var ctx = fallbackCtx(f), w = f.size.width, h = f.size.height;
  if (!ctx || !(w > 0 && h > 0)) return;
  css2d(f.theme);
  var A = css.a, B = css.b, L = LY, i;
  layout(w, h, h, w);

  ctx.fillStyle = '#07090c'; ctx.fillRect(0, 0, w, h);
  var bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, css.aRoom); bg.addColorStop(1, cssOf(cB, 0.03 + 0.10 * envBass.v));
  ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);
  var fs = L.fs, mono = 'px "JetBrains Mono", Consolas, ui-monospace, monospace', p = L.plot, pps = p[2] / L.sec, x1 = p[0] + p[2], yb = p[1] + p[3];
  function at2(k, o) { return hist[((hd - k + RING) % RING) * 4 + o]; }
  function label(s, x, y, al, a) { ctx.textAlign = al; ctx.fillStyle = 'rgba(255,255,255,' + a + ')'; ctx.fillText(s, x, y); }
  ctx.fillStyle = 'rgba(0,0,0,0.45)'; ctx.fillRect(L.panel[0], L.panel[1], L.panel[2], L.panel[3]);
  ctx.strokeStyle = 'rgba(255,255,255,0.10)'; ctx.lineWidth = 1;
  ctx.strokeRect(L.panel[0] + 0.5, L.panel[1] + 0.5, L.panel[2] - 1, L.panel[3] - 1);
  ctx.font = '600 ' + fs + mono; ctx.textBaseline = 'alphabetic';
  label('ONSET STRENGTH', p[0], p[1] - fs * 0.6, 'left', 0.55);
  ctx.fillStyle = 'rgba(255,255,255,0.05)';
  for (i = 0; i <= 4; i++) ctx.fillRect(p[0], yb - p[3] * i / 4, p[2], 1);
  for (i = Math.min(EV, evN) - 1; i >= 0; i--) {
    var px = x1 - (elapsed - evT[(evN - 1 - i) % EV]) * pps;
    if (px < p[0]) continue;
    ctx.fillStyle = 'rgba(255,255,255,0.22)'; ctx.fillRect(px, p[1], 1, p[3]); ctx.fillRect(px - 2, p[1] - 2, 5, 3);
  }
  var n = Math.min(RING - 1, Math.floor(L.sec / TICK - acc / TICK));
  function trace(o, r, close) {
    var gain = o ? BRIGHT_GAIN : 1, m = n;
    ctx.beginPath(); ctx.moveTo(x1, r[1] + r[3] - clamp01((o ? centroid : close ? Math.max(norm, pkFlux) : norm) * gain) * r[3]);
    for (var k = 0; k <= n; k++) {
      var v = o || !close ? at2(k, o) : hist[(RING + (hd - k + RING) % RING) * 4 + 3];   // the fill shows the peak within each tick
      if (v < 0) { m = k - 1; break; }                                                   // no reading that far back
      ctx.lineTo(x1 - (acc + k * TICK) * pps, r[1] + r[3] - clamp01(v * gain) * r[3]);
    }
    if (close) { ctx.lineTo(x1 - (acc + Math.max(0, m) * TICK) * pps, r[1] + r[3]); ctx.lineTo(x1, r[1] + r[3]); ctx.closePath(); }
  }
  var fg = ctx.createLinearGradient(0, p[1], 0, yb);
  fg.addColorStop(0, css.aFill); fg.addColorStop(1, css.aFoot);
  trace(0, p, true); ctx.fillStyle = fg; ctx.fill();
  trace(0, p, false); ctx.lineJoin = 'round';
  ctx.strokeStyle = css.aHalo; ctx.lineWidth = 6; ctx.stroke();
  ctx.strokeStyle = A; ctx.lineWidth = 1.6; ctx.stroke();
  ctx.setLineDash([4, 5]); ctx.beginPath(); ctx.moveTo(p[0], yb - THRESHOLD * p[3]); ctx.lineTo(x1, yb - THRESHOLD * p[3]);
  ctx.strokeStyle = css.thr; ctx.lineWidth = 1; ctx.stroke(); ctx.setLineDash([]);
  if (L.lane[3] > 0) for (var r = 0; r < 3; r++) {
    var rh = L.lane[3] / 3, cy = L.lane[1] + rh * (r + 0.5);
    ctx.fillStyle = r === 1 ? B : r === 0 ? A : css.hi;
    for (i = 0; i <= n; i++) {
      var hv = r < 2 ? at2(i, 2 + r) : hist[(RING + (hd - i + RING) % RING) * 4] * 1.4, bh = Math.max(0.5, Math.min(1, hv) * rh * 0.8);
      ctx.fillRect(x1 - (acc + i * TICK) * pps, cy - bh / 2, Math.max(1, pps * TICK * 0.7), bh);
    }
    label('KSH'.charAt(r), p[0] - fs * 0.5, cy + fs * 0.35, 'right', 0.5);
  }
  label('BRIGHTNESS', p[0], L.bri[1] - fs * 0.6, 'left', 0.55); label('X2.4', x1, L.bri[1] - fs * 0.6, 'right', 0.35);
  ctx.fillStyle = 'rgba(255,255,255,0.03)'; ctx.fillRect(L.bri[0], L.bri[1], L.bri[2], L.bri[3]);
  trace(1, L.bri, true); ctx.fillStyle = css.bFill; ctx.fill();
  trace(1, L.bri, false); ctx.strokeStyle = B; ctx.lineWidth = 1.6; ctx.stroke();
  if (L.spec[3] > 0) {
    label('SPECTRUM', p[0], L.spec[1] - fs * 0.6, 'left', 0.5);
    var sw = L.spec[2] / NB;
    ctx.fillStyle = css.aFill;
    for (i = 0; i < NB; i++) { var sh = Math.max(1, clamp01(prev[i]) * L.spec[3]); ctx.fillRect(L.spec[0] + i * sw, L.spec[1] + L.spec[3] - sh, Math.max(1, sw * 0.72), sh); }
  }
  // pendulum
  var u = h / 2, cx = (L.px + L.asp) * u, pyy = (1 - L.py) * u, len = L.pl * u, th = theta * L.pa, br = L.pr * u;
  ctx.beginPath(); ctx.arc(cx, pyy, len + br * 1.5, Math.PI / 2 - L.pa * 1.2, Math.PI / 2 + L.pa * 1.2);
  ctx.strokeStyle = 'rgba(255,255,255,0.18)'; ctx.lineWidth = 1; ctx.stroke();
  var ex = cx + Math.sin(th) * len, ey = pyy + Math.cos(th) * len;
  ctx.beginPath(); ctx.moveTo(cx, pyy); ctx.lineTo(ex, ey); ctx.strokeStyle = 'rgba(255,255,255,0.6)'; ctx.lineWidth = Math.max(1.5, br * 0.08); ctx.stroke();
  var gd = ctx.createRadialGradient(ex - br * 0.3, ey - br * 0.35, br * 0.1, ex, ey, br);
  gd.addColorStop(0, '#ffffff'); gd.addColorStop(0.35, A); gd.addColorStop(1, css.aEdge);
  ctx.beginPath(); ctx.arc(ex, ey, br, 0, Math.PI * 2); ctx.fillStyle = gd; ctx.fill();
  ctx.beginPath(); ctx.arc(cx, pyy, br * 0.22, 0, Math.PI * 2); ctx.fillStyle = B; ctx.fill();
  // BPM
  var c = L.col, big = Math.min(c[2] * 0.52, c[3] * 0.62);
  label('BPM', c[0], c[1] + fs * 1.05, 'left', 0.6);
  label(!measured ? 'WAITING' : hold > 0.5 ? 'HOLD' : 'LIVE', c[0] + c[2], c[1] + fs * 1.05, 'right', measured ? 0.5 : 0.9);
  ctx.font = '700 ' + big + mono; ctx.textAlign = 'center';
  ctx.fillStyle = surge > 0.35 ? A : 'rgba(255,255,255,' + (0.95 - 0.5 * hold) * (0.45 + 0.55 * known) + ')';
  ctx.fillText(String(Math.round(bpm)), c[0] + c[2] / 2, c[1] + fs * 1.6 + big * 0.85);
}

viz.on('frame', function (f) {
  if (!f || !f.size || !(f.size.width > 0 && f.size.height > 0)) return;   // nothing is measured while there is nowhere to show it
  var dt = f.dt; if (!(dt > 0)) dt = 0.016; else if (dt > 0.25) dt = 0.25;
  stepAudio(f, dt);
  if (gl && !glFailed) { if (glFrame()) drawGL(f, dt); if (!glFailed) return; }
  draw2d(f);
});
