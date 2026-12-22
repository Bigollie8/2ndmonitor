// Music Box - a brass music-box movement that plays whatever you are playing.
//
// 64 steel teeth, one per slice of the spectrum. When a slice jumps, a pin
// rises out of the turning drum right under its tooth, plucks it, and rides
// down the front of the drum as a record of the last five seconds.
//
// The KIT blocks are pasted from docs/viz-kit/kit.js (two small additions in
// KIT:post are marked "musicbox": the depth-of-field pass). Everything after
// them is this visualizer.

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
// Models built in code. Needs: nothing (run once at start-up, never per frame).
// Every builder returns { pos, nrm, uv, idx, bary }: Float32Array positions and
// normals, optional uv, optional Uint16/Uint32 indices, optional `bary` (see
// meshFacet). Upload with glMesh() from KIT:buffers. Y is up. All windings are
// counter-clockwise seen from outside, so gl.CULL_FACE works.
// Compose bigger models with meshTransform() and meshMerge(): a record player
// is a lathe (platter) + boxes (plinth) + a tube (tone arm) merged into one.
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

// Spin a 2D profile [r0, y0, r1, y1, ...] (listed bottom to top) around the Y
// axis: vases, bottles, knobs, platters, bells, chess pieces, speaker cones.
// Normals are smooth along the profile; REPEAT a point to get a sharp crease.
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

// Cylinder or cone along Y, centred on the origin. caps: true closes the ends.
function meshCylinder(rTop, rBottom, h, segs, caps) {
  var y = h / 2, prof = caps
    ? [0, -y, rBottom, -y, rBottom, -y, rTop, y, rTop, y, 0, y]
    : [rBottom, -y, rTop, y];
  return meshLathe(prof, segs);
}

// Ear-clip a simple 2D polygon [x0, y0, x1, y1, ...] (counter-clockwise) into
// triangle indices. Used by meshExtrude; handy for any flat 2D shape.
function meshTriangulate(pts) {
  var n = pts.length / 2, V = [], out = [], i, guard = n * n + 16;
  for (i = 0; i < n; i++) V.push(i);
  i = 0;
  while (V.length > 3 && guard-- > 0) {
    var m = V.length, a = V[(i + m - 1) % m], b = V[i % m], c = V[(i + 1) % m];
    var ax = pts[a * 2], ay = pts[a * 2 + 1], bx = pts[b * 2], by = pts[b * 2 + 1], cx = pts[c * 2], cy = pts[c * 2 + 1];
    var ear = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax) > 1e-12;
    for (var k = 0; ear && k < m; k++) {
      var p = V[k];
      if (p === a || p === b || p === c) continue;
      var px = pts[p * 2], py = pts[p * 2 + 1];
      var d0 = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
      var d1 = (cx - bx) * (py - by) - (cy - by) * (px - bx);
      var d2 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx);
      if (d0 >= 0 && d1 >= 0 && d2 >= 0) ear = false;
    }
    if (ear) { out.push(a, b, c); V.splice(i % m, 1); i = i % V.length; } else i++;
  }
  if (V.length === 3) out.push(V[0], V[1], V[2]);
  return out;
}

// Give a 2D outline [x0, y0, x1, y1, ...] thickness along Z: logos, letters,
// gears, stars, lightning bolts, keys. Hard edges, flat caps.
function meshExtrude(outline, depth) {
  var n = outline.length / 2, pts = [], area = 0, i, j;
  for (i = 0; i < n; i++) { j = (i + 1) % n; area += outline[i * 2] * outline[j * 2 + 1] - outline[j * 2] * outline[i * 2 + 1]; }
  for (i = 0; i < n; i++) { var s = area < 0 ? n - 1 - i : i; pts.push(outline[s * 2], outline[s * 2 + 1]); }
  var tri = meshTriangulate(pts), h = depth / 2, P = [], N = [], U = [], I = [];
  for (i = 0; i < n; i++) { P.push(pts[i * 2], pts[i * 2 + 1], h); N.push(0, 0, 1); U.push(pts[i * 2], pts[i * 2 + 1]); }
  for (i = 0; i < n; i++) { P.push(pts[i * 2], pts[i * 2 + 1], -h); N.push(0, 0, -1); U.push(pts[i * 2], pts[i * 2 + 1]); }
  for (i = 0; i < tri.length; i += 3) {
    I.push(tri[i], tri[i + 1], tri[i + 2]);
    I.push(n + tri[i], n + tri[i + 2], n + tri[i + 1]);
  }
  for (i = 0; i < n; i++) {
    j = (i + 1) % n;
    var x0 = pts[i * 2], y0 = pts[i * 2 + 1], x1 = pts[j * 2], y1 = pts[j * 2 + 1];
    var dx = x1 - x0, dy = y1 - y0, l = Math.hypot(dx, dy) || 1, b = P.length / 3;
    P.push(x0, y0, h, x1, y1, h, x1, y1, -h, x0, y0, -h);
    for (var k = 0; k < 4; k++) { N.push(dy / l, -dx / l, 0); U.push(k === 1 || k === 2 ? 1 : 0, k >= 2 ? 1 : 0); }
    I.push(b, b + 2, b + 1, b, b + 3, b + 2);
  }
  return meshMake(P, N, U, I);
}

// Flip any triangle whose winding disagrees with its vertex normals.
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

// Bake a mat4 into a mesh (rotation + uniform scale + translation).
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

// Join indexed meshes into one draw call. The result's uv.x is replaced by a
// PART NUMBER (0, 1, 2, ...) when `tagParts` is true, so one shader can give
// each part its own material: `int part = int(vUv.x + 0.5);`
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
  'uniform sampler2D uDof;',          // musicbox: the lens-blurred half-size picture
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
  '    vec4 s = texture(uScene, vUv);',   // musicbox: alpha is how far out of focus
  '    c = mix(s.rgb, texture(uDof, vUv).rgb, smoothstep(0.08, 0.4, s.a));',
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
  dofRun();                                  // musicbox: depth of field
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
  gl.uniform1i(post.fin.u.uDof, 2);
  glBindTex(2, dof.b.tex);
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



// ════════════════════════════════════════════════════════════════════════════
// The mechanism: sizes and shared state
// ════════════════════════════════════════════════════════════════════════════
// The drum lies along X with radius 1. Angles are measured from straight up
// (+Y) toward the viewer (+Z), the way the drum turns.
var TAU = Math.PI * 2;
var HALF = 4.5;                 // the 64 columns span -HALF..HALF
var THETA0 = 0.25;              // where the tooth tips touch the drum
var SPEED = TAU / 13;           // one turn in 13 s, constant: the record is honest
var LIVE = 2.95;                // a pin has sunk back in after this much turning
var TIP_Y = 1.10, TIP_Z = 0.285, TILT = 24 * Math.PI / 180;
var LEN0 = 1.72, LEN1 = 0.66;   // tooth length, bass and treble
var PLATE_BACK = 2.3;           // back edge of the comb plate, measured from the tips

var NC = 64;                    // columns in use: 64, or 32 on very small tiles
var colVal = new Float32Array(64), colFast = new Float32Array(64), colSlow = new Float32Array(64);
var colCool = new Float32Array(64), colSince = new Float32Array(64), colAvg = new Float32Array(64);
var tAmp = new Float32Array(64), tPh = new Float32Array(64), tGlow = new Float32Array(64), tHeat = new Float32Array(64);
var toothU = new Float32Array(64 * 4);       // bend, glow, heat, unused -> the shader

// Pins: a ring buffer in order of birth. Each is u (0..1 across), the drum
// rotation at birth, height, strength.
var MAXP = 2048;
var pins = new Float32Array(MAXP * 4), pinHead = 0, pinCount = 0, pinDirtyFrom = 0, pinDirtyN = 0;
var rot = 0;
// The same pins as a small unrolled map of the drum, so the brass around a pin
// can darken (contact shadow) and catch its glow.
var MAPH = 128, pinMap = new Uint8Array(64 * MAPH), mapDirty = true, mapClear = -1;

var T = 0, reduced = false, seeded = false, seed = 12345;
var envBass = envNew(0.04, 0.32), envTre = envNew(0.02, 0.2), envLev = envNew(0.15, 0.8);
var kick = beatNew(0.26), snare = beatNew(0.26), hat = beatNew(0.14, 0.07), idle = idleNew();
var kickAge = 99, sweepAge = 99, sweepAmp = 0, flare = 0, fanA = 0, fanV = 0.7, idleT = 0.6, idleStepN = 0, focusX = 0;
// Reduced motion swaps every fast signal for a slow one: no ringing teeth, no
// travelling light, no jumping lamps. These carry the slowed versions.
var tShow = new Float32Array(64), tLift = new Float32Array(64), hatV = 0, snareV = 0, twT = 0, plateGlow = 0;
var lampY = new Float32Array(48);      // the string of lamps: smoothed waveform offsets

function rnd() { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; }

function mapStamp(birth, col, s) {
  var v = (THETA0 - birth) / TAU; v = (v - Math.floor(v)) * MAPH - 0.5;
  var r0 = Math.floor(v), fr = v - r0, step = 64 / NC, a = Math.round(col * step);
  for (var k = 0; k < step; k++) {
    var i0 = ((r0 + MAPH) % MAPH) * 64 + a + k, i1 = ((r0 + 1) % MAPH) * 64 + a + k;
    pinMap[i0] = Math.min(255, pinMap[i0] + 255 * s * (1 - fr));
    pinMap[i1] = Math.min(255, pinMap[i1] + 255 * s * fr);
  }
  mapDirty = true;
}
function addPin(col, birth, h, s) {
  var o = pinHead * 4;
  pins[o] = (col + 0.5) / NC; pins[o + 1] = birth; pins[o + 2] = h; pins[o + 3] = s;
  if (pinDirtyN === 0) pinDirtyFrom = pinHead;
  if (pinDirtyN < MAXP) pinDirtyN++;
  pinHead = (pinHead + 1) % MAXP;
  if (pinCount < MAXP) pinCount++;
  mapStamp(birth, col, 0.55 + 0.45 * s);
}
function pluck(col, s, soft) {
  var u = (col + 0.5) / NC;
  s = clamp01(s);
  addPin(col, rot, lerp(0.135, 0.1, u) * (0.75 + 0.4 * s), soft ? s * 0.6 : s);
  tAmp[col] = Math.max(tAmp[col], s); tPh[col] = 0;
  if (s > tGlow[col]) tGlow[col] = s;
  colCool[col] = 0.12; colSince[col] = 0;
}
function clearPins() {
  pinCount = 0; pinHead = 0; pinDirtyN = 0; pinMap.fill(0); mapDirty = true;
}
// A drum is never bare: start with the tail of an imaginary lullaby on it.
var SCALE = [6, 11, 16, 22, 27, 32, 38, 43, 48, 54, 59];
function seedPins() {
  var a = -LIVE + 0.2, n = 0;
  while (a < -0.12) {
    var k = Math.floor(5 + 4.6 * Math.sin(n * 0.61) + rnd() * 2.2 - 1); k = k < 0 ? 0 : k > 10 ? 10 : k;
    addPin(Math.floor(SCALE[k] * NC / 64), rot + a, 0.11, 0.7);
    if (n % 2 === 0) addPin(Math.floor((4 + (n % 3) * 5) * NC / 64), rot + a, 0.13, 0.7);
    if (n % 6 === 3) addPin(Math.floor(Math.min(62, SCALE[k] + 11) * NC / 64), rot + a, 0.1, 0.6);
    a += 0.06 * (rnd() < 0.2 ? 2 : 1); n++;
  }
}

function setColumns(n) { if (n !== NC) { NC = n; clearPins(); tAmp.fill(0); tGlow.fill(0); seeded = false; } }

function stepAudio(f, dt) {
  var i, u, x, b = f.bands || 0, on = f.onset || 0, s = f.spectrum, ns = s ? s.length : 0;
  T += dt;
  reduced = !!f.reducedMotion;
  envBass.a = reduced ? 0.7 : 0.04; envBass.r = reduced ? 1.2 : 0.32; envTre.a = reduced ? 0.7 : 0.02; envTre.r = reduced ? 1.2 : 0.2;
  envLev.a = reduced ? 0.8 : 0.15; envLev.r = reduced ? 1.6 : 0.8;
  envStep(envBass, b.bass || 0, dt); envStep(envTre, b.treble || 0, dt); envStep(envLev, f.level || 0, dt);
  beatStep(kick, on.kick || 0, dt, 0.16); beatStep(snare, on.snare || 0, dt, 0.2); beatStep(hat, on.hat || 0, dt, 0.12);
  idleStep(idle, f.level || 0, dt);
  audSpectrum(f, dt, reduced ? 0.45 : 0.02, reduced ? 0.9 : 0.22);

  // The drum turns at one speed. Keep the running angle small so the numbers
  // stay exact after days of running.
  var prevRot = rot;
  rot += SPEED * dt;
  if (rot > TAU * 100) {
    rot -= TAU * 100; prevRot -= TAU * 100;
    for (i = 0; i < MAXP; i++) pins[i * 4 + 1] -= TAU * 100;
    pinDirtyFrom = 0; pinDirtyN = MAXP;
  }
  if (!seeded) { seeded = true; seedPins(); }
  // Forget pins that have gone round the back, and wipe their part of the map.
  while (pinCount > 0 && rot - pins[((pinHead - pinCount + MAXP) % MAXP) * 4 + 1] > LIVE) pinCount--;
  var row = Math.floor((((THETA0 - (rot - Math.PI * 1.3)) / TAU % 1) + 1) % 1 * MAPH);
  if (mapClear < 0) mapClear = row;
  for (i = 0; mapClear !== row && i < MAPH; i++) {
    mapClear = (mapClear + MAPH - 1) % MAPH;
    pinMap.fill(0, mapClear * 64, mapClear * 64 + 64); mapDirty = true;
  }

  // What each column hears.
  var per = 64 / NC;
  for (i = 0; i < NC; i++) {
    x = 0;
    for (var q = 0; q < per; q++) { var r = i * per + q, y = ns === 64 ? s[r] : ns > 0 ? s[Math.min(ns - 1, (r * ns / 64) | 0)] : 0; if (y > x) x = y; }
    colVal[i] = x;
  }
  for (i = 0; i < NC; i++) {
    var sum = 0, cnt = 0;
    for (var j = i - 5; j <= i + 5; j++) if (j >= 0 && j < NC) { sum += colVal[j]; cnt++; }
    colAvg[i] = sum / cnt;
  }
  var kf = expK(dt, 0.055), ks = expK(dt, 0.6);
  for (i = 0; i < NC; i++) {
    x = colVal[i]; u = (i + 0.5) / NC;
    colCool[i] -= dt; colSince[i] += dt;
    var flux = x - colFast[i], lo = i > 0 ? colVal[i - 1] : 0, hi = i < NC - 1 ? colVal[i + 1] : 0;
    var peak = x >= lo * 0.97 && x >= hi * 0.97;
    if (colCool[i] <= 0 && x > 0.1) {
      if (peak && flux > 0.035 + 0.09 * colSlow[i]) pluck(i, 0.4 + flux * 2.2 + x * 0.3, false);
      // A long note is plucked again and again, like a mandolin-style box.
      else if (colSince[i] > lerp(0.36, 0.24, u) && peak && x > 0.16 && x > colAvg[i] * 1.12) pluck(i, 0.25 + x * 0.45, true);
    }
    colFast[i] += flux * kf; colSlow[i] += (x - colSlow[i]) * ks;
    // Teeth ring: slow and wide in the bass, quick and small in the treble.
    tPh[i] += TAU * lerp(3.4, 10.5, u) * dt; if (tPh[i] > 1e4) tPh[i] -= TAU * 1000;
    tAmp[i] *= Math.exp(-dt / lerp(0.55, 0.22, u));
    tGlow[i] *= Math.exp(-dt / lerp(0.42, 0.26, u));
    tHeat[i] += (clamp01((x - 0.05) * 1.25) - tHeat[i]) * expK(dt, reduced ? (x > tHeat[i] ? 0.4 : 0.9) : x > tHeat[i] ? 0.03 : 0.22);
  }

  kickAge += dt; sweepAge += dt;
  if (kick.hit) {
    kickAge = 0;
    for (i = 0; i < NC * 0.17; i++) { tAmp[i] = Math.max(tAmp[i], (reduced ? 0.7 : 1.15) * (0.55 + kick.strength * 0.7) * (1 - i / NC * 2.5)); tPh[i] = 0; tGlow[i] = Math.max(tGlow[i], 0.55 + kick.strength * 0.5); }
  }
  if (snare.hit) { sweepAge = 0; sweepAmp = 0.5 + snare.strength; }
  if (hat.hit) for (i = NC - NC / 8; i < NC; i++) { tAmp[i] = Math.max(tAmp[i], 0.8); tPh[i] = 0; tGlow[i] = Math.max(tGlow[i], 0.4 + hat.strength); }
  flare += (kick.pulse - flare) * expK(dt, reduced ? 0.8 : 0.02);
  var sw = clamp01(sweepAge / 0.38);
  if (reduced) { hatV += (hat.pulse * 0.6 - hatV) * expK(dt, 0.7); snareV += (snare.pulse * 0.5 - snareV) * expK(dt, 0.7); }
  else { hatV = hat.pulse; snareV = sweepAmp * (1 - sw) * (1 - sw); }
  twT = (twT + dt * (reduced ? 0.12 : 1)) % 1000;
  plateGlow = Math.min(1, flare + envBass.v * 0.45);

  // The string of lamps takes the waveform's shape, eased so it sways instead
  // of buzzing. With reduced motion it only swells, slowly, on a fixed curve.
  var wv = f.waveform, wn = wv ? wv.length : 0, kl = expK(dt, reduced ? 1.4 : 0.1);
  for (i = 0; i < 48; i++) {
    x = 0;
    if (reduced) x = Math.sin(i * 0.52) * envLev.v * 0.5;
    else if (wn > 0) { var wi = ((i + 0.5) / 48 * wn) | 0; x = ((wv[wi] + wv[Math.min(wn - 1, wi + 3)]) * 0.5 - 128) / 128 * 2.6; }
    lampY[i] += (x - lampY[i]) * kl;
  }

  // In silence the box plays its own quiet lullaby: slow, sparse, dim.
  if (idle.v > 0.4) {
    idleT -= dt;
    if (idleT <= 0) {
      idleStepN++;
      var kk = Math.round(5 + 4.4 * Math.sin(idleStepN * 0.61) + (rnd() - 0.5) * 3); kk = kk < 0 ? 0 : kk > 10 ? 10 : kk;
      pluck(Math.floor(SCALE[kk] * NC / 64), 0.42, false);
      if (idleStepN % 3 === 0) pluck(Math.floor((4 + (idleStepN % 4) * 4) * NC / 64), 0.45, false);
      if (idleStepN % 5 === 2) pluck(Math.floor(Math.min(62, SCALE[kk] + 11) * NC / 64), 0.35, false);
      idleT = rnd() < 0.25 ? 0.84 : 0.42;
    }
  }

  var fanTarget = reduced ? 0.35 + 0.9 * envLev.v : 0.8 + 11 * Math.pow(envLev.v, 0.8);
  fanV += (fanTarget - fanV) * expK(dt, 0.7);
  fanA = (fanA + fanV * dt) % TAU;
  // The focus point leans toward wherever the energy is.
  var wx = 0, ww = 0.4;
  for (i = 0; i < NC; i++) { wx += tHeat[i] * ((i + 0.5) / NC - 0.5); ww += tHeat[i]; }
  focusX += (wx / ww * HALF * 1.2 - focusX) * expK(dt, reduced ? 5 : 1.6);

  for (i = 0; i < NC; i++) {
    u = (i + 0.5) / NC;
    // Reduced motion: a plucked tooth leans up and settles, it does not ring.
    if (reduced) { tLift[i] += (tAmp[i] * 0.5 - tLift[i]) * expK(dt, 0.6); tShow[i] += (tGlow[i] - tShow[i]) * expK(dt, 0.5); }
    else { tLift[i] = tAmp[i] * Math.cos(tPh[i]); tShow[i] = tGlow[i]; }
    toothU[i * 4] = tLift[i] * lerp(0.2, 0.05, Math.sqrt(u)) + tHeat[i] * lerp(0.06, 0.02, u);
    toothU[i * 4 + 1] = tShow[i]; toothU[i * 4 + 2] = tHeat[i];
  }
}

// ════════════════════════════════════════════════════════════════════════════
// Shaders
// ════════════════════════════════════════════════════════════════════════════
var F = function (x) { var s = String(x); return s.indexOf('.') < 0 && s.indexOf('e') < 0 ? s + '.0' : s; };
var GLSL_CONST = [
  '#define TAU 6.2831853',
  '#define HALF ' + F(HALF), '#define THETA0 ' + F(THETA0), '#define SPEED ' + F(SPEED), '#define LIVE ' + F(LIVE),
  '#define TIP vec3(0.0, ' + F(TIP_Y) + ', ' + F(TIP_Z) + ')',
  '#define CT ' + F(Math.cos(TILT)), '#define ST ' + F(Math.sin(TILT)),
  '#define LEN0 ' + F(LEN0), '#define LEN1 ' + F(LEN1), ''
].join('\n');

// Solid parts. uv.x carries the material number.
var VS_SOLID = [
  '#version 300 es',
  'layout(location=0) in vec3 aPos; layout(location=1) in vec3 aNrm; layout(location=2) in vec2 aUv;',
  'uniform mat4 uViewProj, uModel;',
  'out vec3 vP, vN, vL; flat out int vMat; out vec4 vX;',
  'void main(){',
  '  vec4 w = uModel * vec4(aPos, 1.0);',
  '  vP = w.xyz; vN = mat3(uModel) * aNrm; vL = aPos; vMat = int(aUv.x + 0.5); vX = vec4(0.0);',
  '  gl_Position = uViewProj * w;',
  '}'
].join('\n');

// Comb teeth: one tooth mesh, 64 instances, bent in the vertex shader.
var VS_TOOTH = [
  '#version 300 es',
  GLSL_CONST,
  'layout(location=0) in vec3 aPos; layout(location=1) in vec3 aNrm;',   // x across, y thickness, z 0 root .. 1 tip
  'uniform mat4 uViewProj; uniform vec4 uTooth[64]; uniform float uNC;',
  'out vec3 vP, vN, vL; flat out int vMat; out vec4 vX;',
  'void main(){',
  '  float u = (float(gl_InstanceID) + 0.5) / uNC, t = aPos.z;',
  '  vec4 a = uTooth[gl_InstanceID];',
  '  float len = mix(LEN0, LEN1, u), pitch = 2.0 * HALF / uNC;',
  '  float w = pitch * mix(0.40, 0.33, t), h = mix(0.075, 0.038, t) * mix(1.15, 0.85, u);',
  '  float bend = a.x * t * t * (3.0 - t) * 0.5, slope = a.x * 1.5 * (2.0 * t - t * t) / len;',
  '  vec3 D = vec3(0.0, -ST, CT), Nn = vec3(0.0, CT, ST);',
  '  vec3 Up = normalize(Nn - D * slope), Fw = normalize(D + Nn * slope);',
  '  vec3 p = TIP + vec3((u * 2.0 - 1.0) * HALF, 0.0, 0.0) - D * len * (1.0 - t) + Nn * bend;',
  '  p += vec3(aPos.x * w, 0.0, 0.0) + Up * (aPos.y * h + h * 0.5);',
  '  vP = p; vN = vec3(aNrm.x, 0.0, 0.0) + Up * aNrm.y + Fw * aNrm.z;',
  '  vL = vec3(aPos.x, aPos.y, t); vMat = 6; vX = vec4(u, a.y, a.z, len);',
  '  gl_Position = uViewProj * vec4(p, 1.0);',
  '}'
].join('\n');

// Drum pins.
var VS_PIN = [
  '#version 300 es',
  GLSL_CONST,
  'layout(location=0) in vec3 aPos; layout(location=1) in vec3 aNrm; layout(location=4) in vec4 aPin;',
  'uniform mat4 uViewProj; uniform float uRot, uNC, uRise;',
  'out vec3 vP, vN, vL; flat out int vMat; out vec4 vX;',
  'void main(){',
  '  float d = uRot - aPin.y, age = d / SPEED, th = THETA0 + d;',
  '  float up = (1.0 - exp(-age * uRise)) * (1.0 - smoothstep(LIVE - 0.45, LIVE - 0.02, d));',
  '  float r = min(HALF / uNC * 0.62, 0.075) * mix(1.12, 0.8, aPin.x) * (0.8 + 0.3 * aPin.w);',
  '  vec3 R = vec3(0.0, cos(th), sin(th)), S = vec3(0.0, -R.z, R.y);',
  '  vec3 p = vec3((aPin.x * 2.0 - 1.0) * HALF, 0.0, 0.0) + R * (0.985 + aPos.y * aPin.z * up) + vec3(aPos.x * r, 0.0, 0.0) + S * aPos.z * r;',
  '  vP = p; vN = vec3(aNrm.x, 0.0, 0.0) + R * aNrm.y + S * aNrm.z;',
  '  vL = vec3(aPos.y, fract(aPin.y * 91.7 + aPin.x * 37.3), aPin.z); vMat = 7; vX = vec4(aPin.x, age, aPin.w, up);',
  '  gl_Position = uViewProj * vec4(p, 1.0);',
  '}'
].join('\n');

var FS_DEPTH = '#version 300 es\nprecision mediump float;\nvoid main(){}';

// One surface shader for the whole mechanism.
//   0 polished brass  1 steel  2 bedplate  3 wood  4 dark iron  5 drum
//   6 comb tooth      7 pin    8 jewel     9 comb plate
var FS_SURF = [
  '#version 300 es',
  'precision highp float; precision highp sampler2DShadow;',
  GLSL_CONST, GLSL_NOISE, GLSL_LIGHT,
  'in vec3 vP, vN, vL; flat in int vMat; in vec4 vX;',
  'uniform vec3 uEye, uFwd, uKeyDir, uKeyCol, uBrass, uSteel, uBg, uAmbLow, uAmbHigh, uBox1, uBox2, uBox3, uJewel;',
  'uniform mat4 uLightVP;',
  'uniform sampler2DShadow uShadow;',
  'uniform sampler2D uRamp, uPins, uSpec;',
  'uniform float uRot, uNC, uT, uRise, uBass;',   // uRise: how fast fresh light comes up, per second
  'uniform vec4 uFocus;',      // distance, range, near range, max
  'uniform vec4 uBeat;',       // kick flare, sweep x, sweep amount, hat pulse
  'out vec4 o;',
  // Emission with a ceiling that keeps its hue: energy goes into the bloom and
  // into small contact points, not into turning whole parts white.
  'vec3 soft(vec3 e, float m){ float p = max(max(e.r, e.g), max(e.b, 1e-4)); return e * (m * (1.0 - exp(-p / m)) / p); }',
  'float box(vec2 q, vec2 c, vec2 h, float s){ vec2 d = smoothstep(vec2(-s), vec2(s), h - abs(q - c)); return d.x * d.y; }',
  // The studio: soft boxes at real positions, so reflections slide across the
  // metal as it moves. Rougher surfaces see them with softer edges.
  'vec3 studio(vec3 p, vec3 r, float rough){',
  '  vec3 c = mix(uAmbLow, uAmbHigh, smoothstep(-0.5, 0.9, r.y));',
  '  if (r.y > 0.03) {',
  '    float t = (7.0 - p.y) / r.y; vec2 q = p.xz + r.xz * t; float s = 0.12 + rough * t * 0.55;',
  '    float f = 1.0 / (1.0 + 0.002 * t * t);',
  '    float k = box(q, vec2(-5.6, -2.3), vec2(2.4, 1.5), s) + box(q, vec2(0.2, -2.3), vec2(2.4, 1.5), s) * 0.7 + box(q, vec2(6.0, -2.3), vec2(2.4, 1.5), s) * 0.5; k *= 0.25 + 0.75 * smoothstep(-4.2, -0.9, q.y);',
  '    c += uBox1 * k * f;',
  '    c += uBox1 * box(q, vec2(-2.0, 4.0), vec2(8.0, 0.75), s) * 1.1 * f;',
  '    c += uBox2 * box(q, vec2(4.0, -10.0), vec2(9.0, 1.6), s) * f;',
  '  }',
  '  if (r.z > 0.03) {',
  '    float t = (10.0 - p.z) / r.z; vec2 q = p.xy + r.xy * t; float s = 0.2 + rough * t * 0.55;',
  '    c += uBox3 * box(q, vec2(3.5, 1.5), vec2(5.5, 0.55), s);',
  '    c += uBox3 * box(q, vec2(-1.0, -4.6), vec2(9.0, 0.5), s) * 0.55;',
  '  }',
  '  return c;',
  '}',
  'float shade(vec3 p, vec3 n){',
  '  vec4 l = uLightVP * vec4(p + n * 0.022, 1.0); vec3 q = l.xyz * 0.5 + 0.5;',
  '  if (q.x < 0.0 || q.x > 1.0 || q.y < 0.0 || q.y > 1.0) return 1.0;',
  '  q.z -= 0.0012; vec2 e = 1.1 / vec2(textureSize(uShadow, 0));',
  '  return (texture(uShadow, q + vec3(e.x, e.y * 0.4, 0.0)) + texture(uShadow, q + vec3(-e.x * 0.4, e.y, 0.0)) + texture(uShadow, q + vec3(-e.x, -e.y * 0.4, 0.0)) + texture(uShadow, q + vec3(e.x * 0.4, -e.y, 0.0))) * 0.25;',
  '}',
  'vec3 ramp(float u){ return texture(uRamp, vec2(clamp(u, 0.004, 0.996), 0.5)).rgb; }',
  // Light left on the brass by the pins: x = how covered, y = how hot.
  'vec2 pinField(float x, float phi, float th){',
  '  float u = (x / HALF) * 0.5 + 0.5; if (u < 0.0 || u > 1.0) return vec2(0.0);',
  '  float v = phi / TAU, e = 1.0 / 128.0;',
  '  float m = texture(uPins, vec2(u, v)).r * 0.5 + (texture(uPins, vec2(u, v + e)).r + texture(uPins, vec2(u, v - e)).r) * 0.35;',
  '  float age = mod(th - THETA0 + 0.12, TAU);',
  '  return vec2(m * (1.0 - smoothstep(LIVE - 0.5, LIVE, age)), m * exp(-max(age - 0.12, 0.0) / SPEED / 0.9) * (1.0 - exp(-max(age - 0.1, 0.0) / SPEED * uRise)));',
  '}',
  'vec3 metal(vec3 P, vec3 N, vec3 V, vec3 alb, float rough, float sh, float ao){',
  '  vec3 Fr = fresnel3(max(dot(N, V), 0.0), alb);',
  '  vec3 c = studio(P, reflect(-V, N), rough) * Fr * ao;',
  '  return c + pbrDirect(N, V, uKeyDir, alb, max(rough, 0.16), 1.0, uKeyCol * sh) + alb * uKeyCol * (0.055 * sh * max(dot(N, uKeyDir), 0.0) * ao) + alb * uBox2 * (0.010 * ao * (0.6 - 0.4 * N.x)) + alb * uAmbHigh * (0.35 * ao * hemiAO(N));',
  '}',
  'void main(){',
  '  vec3 N = normalize(vN), V = normalize(uEye - vP), E = vec3(0.0), c; if (dot(N, V) < 0.0 && vMat != 5) N = normalize(N - V * dot(N, V) * 1.02);',
  '  float sh = shade(vP, N), ao = 1.0, rough = 0.2; vec3 alb = uBrass;',
  '  float dist = dot(vP - uEye, uFwd), low = smoothstep(-1.45, -0.2, vP.y);',
  '  if (vMat == 5) {',
  // The drum: turned brass with a lattice of retracted pins.
  '    float phi = atan(vL.z, vL.y), th = atan(vP.z, vP.y);',
  '    float barrel = step(abs(vL.x), HALF + 0.02) * step(0.5, abs(vN.y) + abs(vN.z)) ;',
  '    float n = vnoise3(vL * vec3(2.2, 2.6, 2.6)), px = fwidth(vL.x);',
  '    float lines = (vnoise2(vec2(vL.x * 95.0, phi * 2.0)) - 0.5) * clamp(1.4 - px * 90.0, 0.0, 1.0);',
  '    N = normalize(N + vec3(lines * 0.09 + (n - 0.5) * 0.03, 0.0, 0.0));',
  '    rough = 0.27 + 0.13 * n; alb *= 0.8 + 0.3 * n + lines * 0.12;',
  '    if (barrel > 0.5) {',
  '      vec2 cell = vec2((vL.x + HALF) * uNC / (2.0 * HALF), phi * 72.0 / TAU);',
  '      vec2 g = (fract(cell) - 0.5) * vec2(2.0 * HALF / uNC, TAU / 72.0);',
  '      float d = length(g), aa = max(px, 0.002), fade = clamp(1.5 - px * 70.0, 0.0, 1.0);',
  '      float hole = smoothstep(0.019 + aa, 0.019 - aa, d) * fade, lip = smoothstep(0.012 + aa, 0.0, abs(d - 0.024)) * fade;',
  '      alb *= 1.0 - 0.72 * hole; N = normalize(N + vec3(g.x, 0.0, 0.0) * lip * 9.0);',
  '      float oct = abs(fract(cell.x / 8.0 + 0.5) - 0.5) * 8.0 * (2.0 * HALF / uNC);',
  '      alb *= 1.0 - 0.45 * smoothstep(0.006 + aa, 0.004, oct);',
  '      vec2 pf = pinField(vL.x, phi, th);',
  '      ao *= 1.0 - 0.55 * pf.x;',
  '      E += ramp(vL.x / HALF * 0.5 + 0.5) * pf.y * 0.75 * (0.6 + 0.4 * uBeat.w);',
  '    }',
  '    ao *= mix(0.22, 1.0, smoothstep(-0.25, 0.75, th)) * mix(0.35, 1.0, smoothstep(2.75, 1.5, abs(th)));',
  '    c = metal(vP, N, V, alb, rough, sh, ao);',
  '  } else if (vMat == 6 || vMat == 9) {',
  // Comb: blued spring steel.
  '    float u = vMat == 6 ? vX.x : vP.x / HALF * 0.5 + 0.5;',
  '    float grain = (vnoise2(vec2(vP.x * 60.0, vP.z * 5.0)) - 0.5);',
  '    N = normalize(N + vec3(grain * 0.05, 0.0, 0.0));',
  '    rough = 0.17 + 0.05 * grain; alb = uSteel;',
  '    float sweep = exp(-pow((vP.x - uBeat.y) / 0.55, 2.0)) * uBeat.z;',
  '    if (vMat == 6) {',
  '      float t = vL.z, top = smoothstep(0.3, 0.9, N.y);',
  // Heat runs up the tooth from the tip as its band gets louder.
  '      float reach = 1.0 - vX.z * 0.95, heat = smoothstep(reach, min(reach + 0.55, 1.02), t) * vX.z;',
  '      float edge = smoothstep(0.62, 0.98, abs(vL.x));',
  '      vec3 k = ramp(u);',
  '      float mid = smoothstep(0.34, 0.0, abs(vL.x)), g2 = vX.y * vX.y;',
  '      vec3 e = k * heat * heat * (0.26 + 1.05 * edge + 0.22 * mid) * (0.8 + 0.7 * grain);',
  '      e += k * g2 * (0.10 + 1.0 * edge + 0.9 * smoothstep(0.8, 1.0, t)) * smoothstep(-0.1, 0.8, t);',
  '      E += soft(e, 1.45) + mix(k, vec3(1.0), 0.35) * g2 * smoothstep(0.955, 0.995, t) * 1.6;',
  '      E += mix(k, vec3(1.0), 0.2) * sweep * (0.12 + edge) * 0.8;',
  '      alb = mix(alb, k * 0.6, 0.35 * smoothstep(0.35, 1.0, t));',
  '      ao = mix(0.25, 1.0, top) * mix(0.8, 1.0, t);',
  '    } else {',
  // Watchmaker's perlage: overlapping rows of small polished swirls.
  '      vec2 q = vec2(vP.x, dot(vP - TIP, vec3(0.0, ST, -CT))) / 0.17, best = vec2(0.0); vec2 ic = floor(q);',
  '      for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) { vec2 ce = ic + vec2(float(i), float(j)) + 0.5; vec2 dl = q - ce - vec2(0.0, 0.0); if (dot(dl, dl) < 0.62) best = dl; }',
  '      float rl = length(best), sw = sin(rl * 46.0) * clamp(1.2 - fwidth(q.x) * 9.0, 0.0, 1.0);',
  '      if (N.y > 0.8) { N = normalize(N + vec3(best.x, 0.0, best.y) * 0.04 * (1.0 + 0.5 * sw)); alb *= 0.89 + 0.125 * smoothstep(0.78, 0.3, rl); }',
  '      E += ramp(u) * texture(uSpec, vec2(u, 0.5)).r * 0.04 * smoothstep(1.4, 0.0, dot(vP - TIP, vec3(0.0, ST, -CT)) - mix(LEN0, LEN1, u));',
  '    }',
  '    c = metal(vP, N, V, alb, rough, sh, ao);',
  '  } else if (vMat == 7) {',
  // Pins glow when they are plucked and cool down as they ride away.
  '    float age = vX.y, hot = exp(-age / 0.55) * (1.0 - exp(-age * uRise)) * vX.z, warm = exp(-age / 2.6) * (0.3 + 0.7 * vX.z), tip = smoothstep(0.1, 1.0, vL.x);',
  '    vec3 k = ramp(vX.x);',
  '    float tw = pow(0.5 + 0.5 * sin(uT * (5.0 + 9.0 * vL.y) + vL.y * 60.0), 12.0);',
  '    alb = mix(uBrass * 1.1, k * 0.9 + 0.03, 0.55); rough = 0.16;',
  '    c = metal(vP, N, V, alb, rough, mix(sh, 1.0, 0.2), mix(0.35, 1.0, tip));',
  '    E += soft(k * (hot * 2.6 + warm * 0.7 + uBeat.z * smoothstep(0.5, 0.0, age) * 0.9) * (0.2 + 0.8 * tip), 1.5) + mix(k, vec3(1.0), 0.6) * hot * pow(clamp(N.y * 0.75 + N.z * 0.45, 0.0, 1.0), 14.0) * 1.8 + mix(k, vec3(1.0), 0.5) * tw * tip * (uBeat.w * 1.6 + 0.05);',
  '  } else if (vMat == 2) {',
  // Bedplate: dark cast metal, lacquered. It mirrors the drum.
  '    vec2 q = vP.xz * 26.0; float a = vnoise2(q), b = vnoise2(q + vec2(0.35, 0.0)), d = vnoise2(q + vec2(0.0, 0.35));',
  '    vec2 pe = abs(vP.xz - vec2(0.0, -0.55)) - vec2(6.35, 2.5);',
  '    float pf = clamp(1.25 - max(fwidth(vP.x), fwidth(vP.z)) * 32.0, 0.0, 1.0) * smoothstep(0.08, 0.3, abs(max(pe.x, pe.y)));',
  '    if (N.y > 0.7) N = normalize(N + vec3(a - b, 0.0, a - d) * 0.07 * pf);',
  '    alb = mix(uSteel, uBrass * 0.5, 0.3) * 0.8; rough = 0.24;',
  '    vec2 e = abs(vP.xz - vec2(0.0, -0.55)) - vec2(6.35, 2.5); float bd = abs(max(e.x, e.y)), w = fwidth(max(e.x, e.y));',
  '    float line = smoothstep(0.022 + w, 0.022 - w, bd) + smoothstep(0.008 + w, 0.008 - w, abs(bd - 0.075));',
  '    if (vP.y > -1.37) alb = mix(alb, uBrass * 0.9, clamp(line, 0.0, 1.0));',
  '    ao = 0.35 + 0.65 * smoothstep(0.1, 1.7, length(vec2(vP.y, vP.z)) - 0.6);',
  '    c = metal(vP, N, V, alb, rough, sh, ao * 0.8);',
  '    vec3 R = reflect(-V, N); float A = dot(R.yz, R.yz), B = dot(vP.yz, R.yz), C = dot(vP.yz, vP.yz) - 1.0, D = B * B - A * C;',
  '    if (D > 0.0 && N.y > 0.7) { float t = (-B - sqrt(D)) / A; vec3 Q = vP + R * t; if (t > 0.0 && abs(Q.x) < 4.75) {',
  '      vec3 Nq = vec3(0.0, Q.yz); float th = atan(Q.z, Q.y); vec2 h = pinField(Q.x, th - uRot, th);',
  '      vec3 rc = uBrass * studio(Q, reflect(R, Nq), 0.4) * (1.0 - 0.5 * h.x) * 0.7 + ramp(Q.x / HALF * 0.5 + 0.5) * (h.y * 1.4 + h.x * 0.3);',
  '      c = mix(c, rc * 0.55, 0.6 * smoothstep(0.0, 0.25, D) * exp(-t * 0.25)); } }',
  '    float u = vP.x / HALF * 0.5 + 0.5;',
  '    E += ramp(u) * texture(uSpec, vec2(clamp(u, 0.0, 1.0), 0.5)).r * exp(-abs(vP.z - 1.1) * 1.6) * 0.03;',
  '    E += ramp(0.02) * uBass * exp(-dot(vP.xz - vec2(-3.6, 1.0), vP.xz - vec2(-3.6, 1.0)) * 0.35) * 0.16;',
  '  } else if (vMat == 3) {',
  // The table: dark oiled wood.
  '    float g = fbm2(vec2(vP.x * 0.45, vP.z * 5.0), 4), r = vnoise2(vec2(vP.x * 1.4, vP.z * 34.0));',
  '    alb = mix(uBg * 1.6, mix(uBrass, vec3(0.2, 0.12, 0.07), 0.75) * 0.32, smoothstep(0.2, 0.85, g)) * (0.65 + 0.5 * r);',
  '    vec3 R = reflect(-V, N); float f = fresnel(max(dot(N, V), 0.0), 0.05);',
  '    vec2 e = max(abs(vP.xz - vec2(0.0, -0.55)) - vec2(6.7, 2.85), 0.0); ao = 0.25 + 0.75 * smoothstep(0.0, 1.1, length(e));',
  '    c = alb * (uKeyCol * sh * max(dot(N, uKeyDir), 0.0) * 0.32 + uAmbHigh) * ao + studio(vP, R, 0.5) * f * ao * 0.6;',
  '    c = fogExp2(c, max(dist - uFocus.x, 0.0), uBg, 0.13);',
  '  } else if (vMat == 8) {',
  '    float f = pow(1.0 - max(dot(N, V), 0.0), 2.0);',
  '    c = studio(vP, reflect(-V, N), 0.05) * (0.06 + 0.5 * f); E += uJewel * (0.3 + f + uBeat.x * 1.5);',
  '  } else {',
  '    float br = vnoise3(vL * vec3(9.0, 9.0, 9.0)); alb = vMat == 0 ? uBrass : vMat == 1 ? uSteel * 1.25 : uSteel * 0.4;',
  '    rough = (vMat == 4 ? 0.35 : 0.17) + 0.08 * br; ao = 0.35 + 0.65 * low;',
  '    c = metal(vP, N, V, alb, rough, sh, ao);',
  '  }',
  '  float z = (dist - uFocus.x), coc = clamp((z > 0.0 ? z / uFocus.y : -z / uFocus.z) - 0.12, 0.0, uFocus.w);',
  '  o = vec4(min(c + E, vec3(40.0)), coc);',
  '}'
].join('\n');

// The room behind: a dark gradient with a glow that follows the loudness.
var FS_BACK = [
  '#version 300 es', 'precision highp float;',
  'in vec2 vUv; out vec4 o; uniform vec3 uBg, uGlow; uniform float uAsp, uLev;',
  'void main(){',
  '  vec2 q = (vUv - vec2(0.5, 0.95)) * vec2(uAsp * 0.45, 1.0);',
  '  vec3 c = uBg * mix(0.5, 1.6, vUv.y) + uGlow * exp(-dot(q, q) * 2.6) * (0.012 + 0.035 * uLev);',
  '  o = vec4(c, 0.0);',
  '}'
].join('\n');

// Out-of-focus lights in the room. The first 48 hang on a line that takes the
// shape of the waveform.
var VS_BOKEH = [
  '#version 300 es',
  GLSL_NOISE,
  'uniform mat4 uViewProj; uniform vec3 uRight, uUp, uCenter; uniform float uT, uLev, uSpan; uniform float uLamp[48]; uniform sampler2D uSpec, uRamp;',
  'out vec2 vQ; out vec3 vC;',
  'void main(){',
  '  int i = gl_InstanceID; vec2 q = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0 - 1.0;',
  '  vec2 h = hash22(vec2(float(i) * 1.37 + 3.1, 7.7)), g = hash22(vec2(float(i) * 2.11 + 9.1, 1.3)); bool line = i < 48;',
  '  float u = line ? (float(i) + 0.5) / 48.0 : h.x;',
  '  float wv = line ? uLamp[i] : 0.0, sp = texture(uSpec, vec2(abs(u * 2.0 - 1.0) * 0.8, 0.5)).r;',
  '  float x = (u - 0.5) * 2.0 * uSpan, y = line ? 0.35 * sin(u * 9.0 + uT * 0.12) + wv + (g.y - 0.5) * 0.5 : (h.y - 0.3) * 4.5 + 0.2 * sin(uT * 0.1 + g.x * 6.28);',
  '  float r = (line ? mix(0.10, 0.34, g.x * g.x) : mix(0.25, 0.8, g.x * g.x)) * (1.0 + 0.35 * sp);',
  '  vec3 p = uCenter + uRight * (x + q.x * r) + uUp * (y + q.y * r);',
  '  vQ = q; vC = texture(uRamp, vec2(fract(u * 0.85 + g.y * 0.3), 0.5)).rgb * (line ? (0.10 + 0.5 * sp) * mix(1.3, 0.55, g.x) : 0.02 + 0.05 * uLev) * (0.75 + 0.25 * sin(uT * (0.3 + g.x) + g.y * 6.28));',
  '  gl_Position = uViewProj * vec4(p, 1.0);',
  '}'
].join('\n');
var FS_BOKEH = [
  '#version 300 es', 'precision highp float;', 'in vec2 vQ; in vec3 vC; out vec4 o;',
  'void main(){ float d = length(vQ), w = 0.16; float a = smoothstep(1.0, 1.0 - w, d) * (0.55 + 0.45 * d * d) + 0.22 * smoothstep(0.12, 0.0, abs(d - 0.88)); o = vec4(vC * a, 0.0); }'
].join('\n');

// Sparks: one leaves every plucked tooth and drifts up. Uses the pins' data.
var VS_SPARK = [
  '#version 300 es',
  GLSL_CONST, GLSL_NOISE,
  'layout(location=4) in vec4 aPin; uniform mat4 uViewProj; uniform float uRot, uPx, uCalm; uniform sampler2D uRamp;',
  'out vec3 vC;',
  'void main(){',
  '  float age = (uRot - aPin.y) / SPEED, life = 1.1 + 0.9 * fract(aPin.y * 53.3 + aPin.x * 17.0), k = age / life;',
  '  if (k >= 1.0 || k < 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; vC = vec3(0.0); return; }',
  '  vec3 h = hash33(vec3(aPin.x * 91.0, fract(aPin.y * 13.7) * 57.0, 3.0));',
  '  float e = (1.0 - exp(-age * mix(0.8, 2.4, uCalm))) * mix(0.5, 1.0, uCalm);',
  '  vec3 p = TIP + vec3((aPin.x * 2.0 - 1.0) * HALF, 0.05, 0.03);',
  '  p += vec3((h.x - 0.5) * 0.5 * e + 0.06 * uCalm * sin(age * 3.0 + h.y * 9.0), (0.25 + 0.85 * h.y * aPin.w) * e + 0.12 * age * uCalm, 0.15 * e + 0.35 * h.z * e);',
  '  vC = mix(texture(uRamp, vec2(aPin.x, 0.5)).rgb, vec3(1.0), 0.15) * aPin.w * (1.0 - k) * (1.0 - k) * (0.4 + 0.6 * uCalm) * (uCalm < 1.0 ? smoothstep(0.0, 0.3, k) : 1.0) * mix(1.9, 1.2, aPin.x);',
  '  gl_Position = uViewProj * vec4(p, 1.0); gl_PointSize = max(uPx * (0.035 + 0.03 * h.x) * (1.0 - 0.5 * k) / gl_Position.w, 1.5);',
  '}'
].join('\n');
// Dust: always a little in the light, and a puff off the bedplate on a kick.
var VS_DUST = [
  '#version 300 es',
  GLSL_NOISE,
  'uniform mat4 uViewProj; uniform float uT, uPx, uKickAge, uKick, uSeed, uTre; uniform vec3 uCol; out vec3 vC;',
  'void main(){',
  '  int i = gl_VertexID; vec3 h = hash33(vec3(float(i) * 1.31, 5.0, 2.0)), p; float a, s;',
  '  if (i < 160) {',
  '    p = (fract(h + vec3(uT * 0.006, uT * (0.004 + 0.008 * h.x), uT * 0.003)) - 0.5) * vec3(13.0, 4.6, 5.0) + vec3(0.0, 0.6, 0.8);',
  '    a = 0.1 * pow(0.5 + 0.5 * sin(uT * (0.5 + h.y) + h.z * 40.0), 3.0) * (1.0 + 2.0 * uTre); s = 0.012 + 0.018 * h.y;',
  '  } else {',
  '    vec3 g = hash33(vec3(float(i) * 0.77, uSeed, 8.0)); float e = 1.0 - exp(-uKickAge * 3.5);',
  '    p = vec3(-4.4 + 3.2 * g.x, -1.33, 1.15 + 0.5 * g.y); p += vec3((g.x - 0.5) * 1.8, 0.25 + 0.75 * g.z * g.z, (g.y - 0.2) * 1.1) * e;',
  '    a = uKick * 0.022 * exp(-uKickAge * 2.6) * (0.3 + g.y) * smoothstep(0.0, 0.08, uKickAge); s = (0.16 + 0.34 * g.x) * (0.4 + e);',
  '  }',
  '  vC = uCol * a; gl_Position = uViewProj * vec4(p, 1.0); gl_PointSize = max(uPx * s / gl_Position.w, 1.2);',
  '}'
].join('\n');
var FS_POINT = [
  '#version 300 es', 'precision mediump float;', 'in vec3 vC; out vec4 o;',
  'void main(){ vec2 q = gl_PointCoord * 2.0 - 1.0; float d = dot(q, q); float a = max(1.0 - d, 0.0); o = vec4(vC * a * a, 0.0); }'
].join('\n');

// Depth of field, half size: shrink, then gather on a disc.
var FS_DOF_A = [
  '#version 300 es', 'precision highp float;', 'uniform sampler2D uTex; uniform vec2 uTexel; in vec2 vUv; out vec4 o;',
  'void main(){ vec4 a = texture(uTex, vUv + uTexel * vec2(-0.5, -0.5)), b = texture(uTex, vUv + uTexel * vec2(0.5, -0.5)), c = texture(uTex, vUv + uTexel * vec2(-0.5, 0.5)), d = texture(uTex, vUv + uTexel * vec2(0.5, 0.5));',
  '  o = min((a + b + c + d) * 0.25, vec4(12.0)); }'
].join('\n');
var FS_DOF_B = [
  '#version 300 es', 'precision highp float;', 'uniform sampler2D uTex; uniform vec2 uTexel; uniform float uRad; in vec2 vUv; out vec4 o;',
  'void main(){',
  '  vec4 m = texture(uTex, vUv); vec3 s = m.rgb; float w = 1.0;',
  '  float rj = dot(mod(floor(gl_FragCoord.xy), 2.0), vec2(0.6, 1.2));',
  '  if (m.a > 0.03) for (int i = 0; i < 26; i++) {',
  '    float fi = float(i) + 0.7, r = sqrt(fi / 26.0) * m.a * uRad, a = fi * 2.39996 + rj;',
  '    vec4 t = texture(uTex, vUv + vec2(cos(a), sin(a)) * r * uTexel);',
  '    float k = clamp(t.a / max(m.a, 0.01) * 1.6 - 0.2, 0.04, 1.0) * (1.0 + 0.1 * dot(t.rgb, vec3(0.33)));',
  '    s += t.rgb * k; w += k;',
  '  }',
  '  o = vec4(s / w, m.a);',
  '}'
].join('\n');
var dof = { a: null, b: null, pa: null, pb: null };
function dofRun() {
  var w = post.scene.w >> 1, h = post.scene.h >> 1;
  dof.a.hdr = dof.b.hdr = post.scene.hdr;
  rtResize(dof.a, w, h); rtResize(dof.b, w, h);
  gl.activeTexture(gl.TEXTURE0);
  rtBind(dof.a); gl.useProgram(dof.pa.prog); gl.bindTexture(gl.TEXTURE_2D, post.scene.tex);
  gl.uniform1i(dof.pa.u.uTex, 0); gl.uniform2f(dof.pa.u.uTexel, 1 / post.scene.w, 1 / post.scene.h); glDrawFullscreen();
  rtBind(dof.b); gl.useProgram(dof.pb.prog); gl.bindTexture(gl.TEXTURE_2D, dof.a.tex);
  gl.uniform1i(dof.pb.u.uTex, 0); gl.uniform2f(dof.pb.u.uTexel, 1 / dof.a.w, 1 / dof.a.h); gl.uniform1f(dof.pb.u.uRad, dof.a.h * 0.03); glDrawFullscreen();
}

// ════════════════════════════════════════════════════════════════════════════
// Models
// ════════════════════════════════════════════════════════════════════════════
function mat(m, id) { m.uv = new Float32Array(m.pos.length / 3 * 2); for (var i = 0; i < m.uv.length; i += 2) m.uv[i] = id; return m; }
function at(m, x, y, z) { return meshTransform(m, m4Translation(m4(), x, y, z)); }
// Turn a model built along Y so it lies along X (its +Y becomes +X).
function layX(m) { return meshTransform(m, m4Rotation(m4(), 0, 0, 1, -Math.PI / 2)); }
// Turn a flat outline (XY, thickness Z) so it stands across the X axis with
// outline x -> up and outline y -> toward the viewer: same angles as the drum.
function acrossX(m) { var o = m4(); o.fill(0); o[1] = 1; o[6] = 1; o[8] = 1; o[15] = 1; return meshTransform(m, o); }

// A spoked gear about Z: ring with real teeth, five spokes, a hub.
function gear(n, rTip, rRoot, rIn, depth, spokes, hub) {
  var A = [], i, k, h = depth / 2, P = [], N = [], I = [], p = TAU / n;
  for (i = 0; i < n; i++) {
    var a = i * p;                                    // tooth centred on a
    A.push([a - p * 0.30, rRoot], [a - p * 0.15, rTip], [a + p * 0.15, rTip], [a + p * 0.30, rRoot]);
  }
  for (i = 0; i < A.length; i++) {
    var q = A[i], r = A[(i + 1) % A.length], b = P.length / 3;
    var x0 = Math.cos(q[0]), y0 = Math.sin(q[0]), x1 = Math.cos(r[0]), y1 = Math.sin(r[0]);
    for (k = 0; k < 2; k++) {
      var z = k ? -h : h;
      P.push(x0 * q[1], y0 * q[1], z, x1 * r[1], y1 * r[1], z, x1 * rIn, y1 * rIn, z, x0 * rIn, y0 * rIn, z);
      for (var j = 0; j < 4; j++) N.push(0, 0, k ? -1 : 1);
      I.push(b + k * 4, b + k * 4 + 1, b + k * 4 + 2, b + k * 4, b + k * 4 + 2, b + k * 4 + 3);
    }
    var dx = x1 * r[1] - x0 * q[1], dy = y1 * r[1] - y0 * q[1], l = Math.hypot(dx, dy) || 1; b = P.length / 3;
    P.push(x0 * q[1], y0 * q[1], h, x1 * r[1], y1 * r[1], h, x1 * r[1], y1 * r[1], -h, x0 * q[1], y0 * q[1], -h);
    for (j = 0; j < 4; j++) N.push(dy / l, -dx / l, 0);
    P.push(x0 * rIn, y0 * rIn, h, x1 * rIn, y1 * rIn, h, x1 * rIn, y1 * rIn, -h, x0 * rIn, y0 * rIn, -h);
    N.push(-x0, -y0, 0, -x1, -y1, 0, -x1, -y1, 0, -x0, -y0, 0);
    I.push(b, b + 1, b + 2, b, b + 2, b + 3, b + 4, b + 5, b + 6, b + 4, b + 6, b + 7);
  }
  var parts = [meshFixWinding(meshMake(P, N, null, I))];
  for (i = 0; i < spokes; i++) {
    var s = meshBox(rIn - hub * 0.6, rIn * 0.13, depth * 0.62);
    at(s, (rIn + hub * 0.6) / 2, 0, 0); parts.push(meshTransform(s, m4Rotation(m4(), 0, 0, 1, i / spokes * TAU + 0.3)));
  }
  var c = meshLathe([0, -h * 1.8, hub * 0.8, -h * 1.8, hub * 0.8, -h * 1.8, hub, -h * 1.5, hub, h * 1.5, hub * 0.8, h * 1.8, hub * 0.8, h * 1.8, 0, h * 1.8], 24);
  parts.push(meshTransform(c, m4Rotation(m4(), 1, 0, 0, Math.PI / 2)));
  return meshMerge(parts);
}
// Slotted screw, head up, seated at the origin.
function screw(r) {
  var h = r * 0.55, w = r * 0.13;
  var head = meshLathe([r * 1.35, 0, r * 1.35, h * 0.12, r * 1.35, h * 0.12, r, h * 0.14, r, h * 0.14, r, h * 0.7, r * 0.86, h, r * 0.86, h, 0, h * 1.06], 28);
  var slot = at(meshBox(r * 1.7, h * 0.08, w * 2), 0, h * 1.06, 0);
  return meshMerge([mat(head, 1), mat(slot, 4)].map(function (m) { return m; }));
}
function mergeMat(list) { // like meshMerge, but keeps each mesh's material in uv.x
  return meshMerge(list);
}
// Place something in the comb's tilted frame: s = distance back from the tips.
function combFrame() {
  var c = Math.cos(TILT), n = Math.sin(TILT), o = m4();
  // local x -> X, local y -> up off the comb, local z -> toward the tips
  o[0] = 1; o[4] = 0; o[5] = c; o[6] = n; o[8] = 0; o[9] = -n; o[10] = c; o[12] = 0; o[13] = TIP_Y; o[14] = TIP_Z;
  return o;
}

function buildStatic() {
  var L = [], i, s, BY = -1.35, CF = combFrame();
  // Table and bedplate (with a chamfer).
  L.push(mat(at(meshBox(60, 0.2, 22), 0, -1.75, 6.4), 3));
  var bed = [], hw = 6.6, hd = 2.75, ch = 0.06, rr = 0.35, k;
  function ringPts(ins) { var out = []; for (var c = 0; c < 4; c++) for (k = 0; k <= 5; k++) { var a = (c + k / 5) * Math.PI / 2, sx = c === 0 || c === 3 ? 1 : -1, sz = c < 2 ? 1 : -1; out.push([sx * (hw - rr) + Math.cos(a) * (rr - ins), sz * (hd - rr) + Math.sin(a) * (rr - ins)]); } return out; }
  var lv = [[0, -1.66], [0, BY - ch], [ch, BY]], P = [], N = [], I = [], n = 24;
  for (i = 0; i < 2; i++) { var a0 = ringPts(lv[i][0]), a1 = ringPts(lv[i + 1][0]); for (k = 0; k < n; k++) {
    var p = a0[k], q = a0[(k + 1) % n], p2 = a1[k], q2 = a1[(k + 1) % n], b = P.length / 3, dx = q[0] - p[0], dz = q[1] - p[1], l = Math.hypot(dx, dz) || 1, ny = i ? 0.7 : 0, m = i ? 0.7 : 1;
    P.push(p[0], lv[i][1], p[1], q[0], lv[i][1], q[1], q2[0], lv[i + 1][1], q2[1], p2[0], lv[i + 1][1], p2[1]);
    for (var j = 0; j < 4; j++) N.push(dz / l * m, ny, -dx / l * m);
    I.push(b, b + 1, b + 2, b, b + 2, b + 3);
  } }
  var top = ringPts(ch), b0 = P.length / 3; P.push(0, BY, 0); N.push(0, 1, 0);
  for (k = 0; k < n; k++) { P.push(top[k][0], BY, top[k][1]); N.push(0, 1, 0); I.push(b0, b0 + 1 + k, b0 + 1 + (k + 1) % n); }
  L.push(mat(at(meshFixWinding(meshMake(P, N, null, I)), 0, 0, -0.55), 2));
  // Comb plate: its front edge follows the roots of the teeth.
  var x0 = -HALF - 0.12, x1 = HALF + 0.12, plate = [];
  plate.push(x0, -LEN0 - 0.0 - 0.012, x1, -LEN1 + 0.012, x1 + 0.12, -LEN1 - 0.12, x1 + 0.12, -PLATE_BACK + 0.12, x1, -PLATE_BACK, x0, -PLATE_BACK, x0 - 0.12, -PLATE_BACK + 0.12, x0 - 0.12, -LEN0 - 0.12);
  s = meshExtrude(plate, 0.1);
  var toXZ = m4(); toXZ.fill(0); toXZ[0] = 1; toXZ[6] = 1; toXZ[9] = -1; toXZ[13] = 0.045; toXZ[15] = 1; // outline y -> z, thickness -> -y
  L.push(mat(meshTransform(meshTransform(s, toXZ), CF), 9));
  // Brass clamp bar on the plate's back edge, with screws in it and in front.
  s = at(meshBox(9.3, 0.09, 0.3), 0, 0.14, -PLATE_BACK + 0.2); L.push(mat(meshTransform(s, CF), 0));
  for (i = 0; i < 7; i++) { s = screw(0.095); meshTransform(s, m4Rotation(m4(), 0, 1, 0, i * 1.7 + 0.4)); at(s, -4.2 + i * 1.4, 0.185, -PLATE_BACK + 0.2); L.push(meshTransform(s, CF)); }
  for (i = 0; i < 3; i++) { s = screw(0.15); meshTransform(s, m4Rotation(m4(), 0, 1, 0, i * 2.3 + 0.9)); at(s, 0.9 + i * 1.55, 0.095, -PLATE_BACK + 0.62 + i * 0.08); L.push(meshTransform(s, CF)); }
  // The block that carries the comb.
  var yb = TIP_Y + Math.sin(TILT) * PLATE_BACK - 0.12, zb = TIP_Z - Math.cos(TILT) * PLATE_BACK + 0.1;
  L.push(mat(at(meshBox(9.3, yb - BY, 0.42), 0, (yb + BY) / 2 - 0.1, zb + 0.1), 0));
  // Bearing plates at both ends of the drum.
  for (i = -1; i <= 1; i += 2) {
    var o = [];                                      // outline x = up, y = toward the viewer
    o.push(BY, 1.15, BY, -1.15, BY + 0.2, -1.15, BY + 0.34, -0.8, -0.25, -0.42);
    for (k = 0; k <= 12; k++) { var a = -Math.PI * 0.62 + k / 12 * Math.PI * 1.24; o.push(Math.cos(a) * 0.42, Math.sin(a) * 0.42); }
    o.push(-0.25, 0.42, BY + 0.34, 0.8, BY + 0.2, 1.15);
    L.push(mat(at(acrossX(meshExtrude(o, 0.16)), i * 5.0, 0, 0), 0));
    for (k = -1; k <= 1; k += 2) { s = screw(0.1); at(s, i * 5.22, BY, k * 0.95); L.push(s); }
    L.push(mat(at(meshBox(0.34, 0.1, 2.3), i * 5.17, BY + 0.05, 0), 0));
  }
  // Left: posts for the gear train and the winding stem.
  L.push(mat(at(meshCylinder(0.1, 0.13, 1.1, 20, true), -5.88, BY + 0.55, 1.29), 0));
  L.push(mat(at(layX(meshCylinder(0.06, 0.06, 0.95, 16, true)), -5.5, -0.236, 1.304), 1));
  L.push(mat(at(meshLathe([0.42, 0, 0.42, 0.5, 0.42, 0.5, 0.36, 0.56, 0.36, 0.56, 0.14, 0.6, 0.14, 0.6, 0.14, 1.0, 0.11, 1.04, 0, 1.04], 40), -5.75, BY, -1.35), 0));
  // Right: the governor's frame, a tall cock with a jewel.
  L.push(mat(at(meshBox(0.18, 2.5, 0.26), 6.1, BY + 1.25, 0.05), 0));
  L.push(mat(at(meshBox(0.62, 0.1, 0.3), 5.88, BY + 2.5, 0.2), 0));
  L.push(mat(at(meshLathe([0.1, 0, 0.1, 0.03, 0.1, 0.03, 0.06, 0.07, 0, 0.085], 24), 5.72, BY + 2.55, 0.28), 8));
  L.push(mat(at(meshCylinder(0.2, 0.24, 0.12, 24, true), 5.72, BY + 0.06, 0.28), 0));
  for (i = 0; i < 4; i++) { s = screw(0.16); meshTransform(s, m4Rotation(m4(), 0, 1, 0, i * 1.3)); at(s, (i & 1 ? 1 : -1) * 6.05, BY, i & 2 ? 1.72 : -2.8); L.push(s); }
  return mergeMat(L);
}
function buildDrum() {
  var e = 4.62, r = 4.72, L = [], i;
  var d = meshLathe([0, -r, 1.0, -r, 1.0, -r, 1.055, -r + 0.03, 1.055, -r + 0.03, 1.055, -e, 1.055, -e, 1, -e + 0.02, 1, -e + 0.02, 1, e - 0.02, 1, e - 0.02, 1.055, e, 1.055, e, 1.055, r - 0.03, 1.055, r - 0.03, 1.0, r, 1.0, r, 0, r], 96);
  L.push(mat(layX(d), 5));
  L.push(mat(layX(meshCylinder(0.13, 0.13, 11.3, 24, true)), 1));
  L.push(mat(at(acrossX(gear(48, 1.12, 1.0, 0.82, 0.16, 5, 0.26)), -5.32, 0, 0), 0));
  L.push(mat(at(acrossX(gear(40, 0.82, 0.72, 0.56, 0.12, 5, 0.22)), 5.32, 0, 0), 0));
  return mergeMat(L);
}
function buildTrain() {
  return mergeMat([mat(acrossX(gear(12, 0.325, 0.2, 0.08, 0.2, 0, 0.1)), 1), mat(at(acrossX(gear(40, 0.86, 0.77, 0.62, 0.1, 5, 0.17)), -0.28, 0, 0), 0)]);
}
function buildKey() {
  var L = [], i, s;                                  // two pierced wings on a stem
  for (i = -1; i <= 1; i += 2) {
    s = meshLathe([0.13, -0.03, 0.16, -0.05, 0.27, -0.05, 0.32, -0.02, 0.32, 0.02, 0.27, 0.05, 0.16, 0.05, 0.13, 0.03, 0.13, -0.03], 36);
    L.push(mat(at(meshTransform(s, m4Rotation(m4(), 1, 0, 0, Math.PI / 2)), i * 0.36, 0.98, 0), 0));
  }
  L.push(mat(at(meshBox(0.16, 0.34, 0.1), 0, 0.95, 0), 0), mat(at(meshCylinder(0.075, 0.1, 0.9, 20, true), 0, 0.42, 0), 0));
  return mergeMat(L);
}
function buildFan() {
  var L = [], i, prof = [];
  prof.push(0, 0, 0.05, 0, 0.05, 0);
  for (i = 0; i <= 14; i++) prof.push(i & 1 ? 0.11 : 0.07, 0.72 + i * 0.045);
  prof.push(0.05, 1.4, 0.05, 2.36, 0, 2.36);
  L.push(mat(meshLathe(prof, 18), 1));
  L.push(mat(at(meshBox(1.0, 0.05, 0.05), 0, 1.9, 0), 1));
  for (i = -1; i <= 1; i += 2) L.push(mat(at(meshBox(0.34, 0.52, 0.03), i * 0.33, 1.9, i * 0.02), 0));
  return mergeMat(L);
}
// One comb tooth: chamfered bar, z runs 0 (root) to 1 (tip).
function buildTooth() {
  var c = 0.24, S = [[-1, -1], [1, -1], [1, 1 - c * 1.6], [1 - c, 1], [-1 + c, 1], [-1, 1 - c * 1.6]], P = [], N = [], I = [], seg = 14, i, k;
  for (k = 0; k < S.length; k++) {
    var a = S[k], b = S[(k + 1) % S.length], nx = (b[1] - a[1]) * 0.6, ny = -(b[0] - a[0]), l = Math.hypot(nx, ny), base = P.length / 3;
    for (i = 0; i <= seg; i++) { P.push(a[0], a[1] * 0.5, i / seg, b[0], b[1] * 0.5, i / seg); N.push(nx / l, ny / l, 0, nx / l, ny / l, 0); }
    for (i = 0; i < seg; i++) { var q = base + i * 2; I.push(q, q + 1, q + 2, q + 1, q + 3, q + 2); }
  }
  var t = P.length / 3; P.push(0, 0, 1); N.push(0, 0, 1);
  for (k = 0; k < S.length; k++) { P.push(S[k][0], S[k][1] * 0.5, 1); N.push(0, 0, 1); I.push(t, t + 1 + k, t + 1 + (k + 1) % S.length); }
  return meshFixWinding(meshMake(P, N, null, I));
}

// ════════════════════════════════════════════════════════════════════════════
// Drawing with WebGL2
// ════════════════════════════════════════════════════════════════════════════
var G = null, glFailed = false, builtGen = -1;
var cam = camNew(26, 1, 80), gov = govNew({ budgetMs: 9 });
var POST = { exposure: 1.0, bloom: 0.6, threshold: 1.0, knee: 0.6, radius: 1, vignette: 0.5, grain: 0.03, aberration: 0, saturation: 1.05, time: 0 };
var SHW = 2048, SHH = 1024;
var mI = m4(), mDrum = m4(), mTrain = m4(), mKey = m4(), mFan = m4(), mA = m4(), mB = m4(), lightVP = m4();
var KEY = new Float32Array([-0.62, 0.70, 0.36]);
v3Normalize(KEY, KEY);
var fwd = new Float32Array(3), rgt = new Float32Array(3), upv = new Float32Array(3), ctr = new Float32Array(3);
var cBrass = new Float32Array(3), cSteel = new Float32Array(3), cKey = new Float32Array(3), cLow = new Float32Array(3), cHigh = new Float32Array(3);
var cB1 = new Float32Array(3), cB2 = new Float32Array(3), cB3 = new Float32Array(3), cBg = new Float32Array(3), cTmp = new Float32Array(3), cJewel = new Float32Array(3), cNeutral = new Float32Array([0.80, 0.50, 0.23]), cNickel = new Float32Array([0.60, 0.575, 0.54]), cCool = new Float32Array([0.14, 0.155, 0.19]), cWarm = new Float32Array([1, 0.90, 0.77]);
var stops = [new Float32Array(3), new Float32Array(3), new Float32Array(3), new Float32Array(3), new Float32Array(3)];

function buildGL() {
  postInit({ samples: 4, levels: 5 });
  dof.a = rtNew({ hdr: true }); dof.b = rtNew({ hdr: true });
  dof.pa = glProgram(GLSL_FULLSCREEN_VS, FS_DOF_A, 'dof shrink'); dof.pb = glProgram(GLSL_FULLSCREEN_VS, FS_DOF_B, 'dof gather');
  var g = {
    solid: glProgram(VS_SOLID, FS_SURF, 'solid'), tooth: glProgram(VS_TOOTH, FS_SURF, 'tooth'), pin: glProgram(VS_PIN, FS_SURF, 'pin'),
    dSolid: glProgram(VS_SOLID, FS_DEPTH, 'solid depth'), dTooth: glProgram(VS_TOOTH, FS_DEPTH, 'tooth depth'), dPin: glProgram(VS_PIN, FS_DEPTH, 'pin depth'),
    back: glProgram(GLSL_FULLSCREEN_VS, FS_BACK, 'back'), bokeh: glProgram(VS_BOKEH, FS_BOKEH, 'bokeh'),
    spark: glProgram(VS_SPARK, FS_POINT, 'spark'), dust: glProgram(VS_DUST, FS_POINT, 'dust'),
    mStatic: glMesh(buildStatic()), mDrum: glMesh(buildDrum()), mTrain: glMesh(buildTrain()), mKey: glMesh(buildKey()), mFan: glMesh(buildFan()), mTooth: glMesh(buildTooth()),
    mPin: glMesh(meshLathe([1, 0, 1, 0.72, 0.86, 0.88, 0.5, 0.98, 0, 1], 8)),
    ramp: null, pinMap: glDataTex(64, MAPH, gl.R8, gl.RED, gl.UNSIGNED_BYTE, gl.LINEAR), sh: gl.createTexture(), shFbo: gl.createFramebuffer(),
    pinBuf: gl.createBuffer(), sparkVao: gl.createVertexArray()
  };
  gl.bindTexture(gl.TEXTURE_2D, g.pinMap); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  gl.bindBuffer(gl.ARRAY_BUFFER, g.pinBuf); gl.bufferData(gl.ARRAY_BUFFER, pins, gl.DYNAMIC_DRAW);
  gl.bindTexture(gl.TEXTURE_2D, g.sh);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, SHW, SHH);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
  gl.bindFramebuffer(gl.FRAMEBUFFER, g.shFbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, g.sh, 0);
  gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('shadow target incomplete');
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  // The key light sees the whole mechanism.
  var eye = [KEY[0] * 14, KEY[1] * 14, KEY[2] * 14 - 0.6];
  m4LookAt(mA, eye, [0, 0, -0.6], [0, 0, -1]); m4Ortho(mB, -7.2, 7.2, -4.2, 4.2, 4, 26); m4Mul(lightVP, mB, mA);
  mapDirty = true; pinDirtyN = 0; colT.k0 = '';
  return g;
}

// Pins live in a ring: draw the live stretch, in two pieces when it wraps.
function pinRange(vao, first) {
  gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, G.pinBuf);
  gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 4, gl.FLOAT, false, 16, first * 16); gl.vertexAttribDivisor(4, 1);
}
function drawPins(points) {
  var tail = (pinHead - pinCount + MAXP) % MAXP, n1 = Math.min(pinCount, MAXP - tail), n2 = pinCount - n1;
  for (var k = 0; k < 2; k++) {
    var n = k ? n2 : n1; if (n <= 0) continue;
    pinRange(points ? G.sparkVao : G.mPin.vao, k ? 0 : tail);
    if (points) gl.drawArraysInstanced(gl.POINTS, 0, 1, n);
    else gl.drawElementsInstanced(gl.TRIANGLES, G.mPin.count, G.mPin.type, 0, n);
  }
}
function drawSolids(p) {
  var u = p.u.uModel;
  gl.uniformMatrix4fv(u, false, mI); glDraw(G.mStatic);
  gl.uniformMatrix4fv(u, false, mDrum); glDraw(G.mDrum);
  gl.uniformMatrix4fv(u, false, mTrain); glDraw(G.mTrain);
  gl.uniformMatrix4fv(u, false, mKey); glDraw(G.mKey);
  gl.uniformMatrix4fv(u, false, mFan); glDraw(G.mFan);
}

function themeColours() {
  colTheme(theme);
  if (colT.changed) {
    // Brass: a warm metal pulled toward the album colour, never darker than metal looks.
    colScale(cTmp, colT.accent, 0.5 / Math.max(0.06, colLuma(colT.accent))); colSat(cTmp, cTmp, 0.8); 
    // A grey album gives a nickel-silver movement, a colourful one stays brass.
    var hi = Math.max(colT.accent[0], colT.accent[1], colT.accent[2]), lo = Math.min(colT.accent[0], colT.accent[1], colT.accent[2]);
    colMix(cBrass, cNeutral, cNickel, 0.85 * (1 - smooth01((hi > 0 ? (hi - lo) / hi : 0) / 0.45))); colMix(cBrass, cBrass, cTmp, 0.16); colLift(cBrass, 0.4);
    for (var i = 0; i < 3; i++) cBrass[i] = Math.min(cBrass[i], 0.95);
    colScale(cTmp, colT.accent2, 0.2 / Math.max(0.06, colLuma(colT.accent2))); colMix(cSteel, cCool, cTmp, 0.4);
    for (i = 0; i < 3; i++) cSteel[i] = Math.min(cSteel[i], 0.9);
    stops[0].set(colT.accent); stops[1].set(colT.main); colMix(stops[1], stops[1], colT.highlight, 0.12); colMix(stops[2], colT.accent, colT.accent2, 0.5); colMix(stops[2], stops[2], colT.highlight, 0.12); stops[3].set(colT.support); stops[4].set(colT.accent2);
    colMix(stops[3], stops[3], colT.contrast, 0.5);
    for (i = 0; i < 5; i++) { colLift(stops[i], 0.22); colSat(stops[i], stops[i], 1.6); colCap(stops[i], 0.5); }
    G.ramp = colRamp(G.ramp, stops);
    colMix(cBg, colT.bg, colT.accent, 0.02); colCap(cBg, 0.012); colLift(cBg, 0.003);
    cJewel.set(colT.accent2);
  } else if (!G.ramp) G.ramp = colRamp(null, stops);
}
var theme = null;

// Aim: fit the parts that matter into ANY tile shape, for the current angle.
var FIT = new Float32Array([-1, -1.05, 0.7, 1, -1.05, 0.7, -1, 1.98, -1.75, 1, 1.98, -1.75, -1, 1.1, 0.2, 1, 1.1, 0.2, -1, -1.0, -0.6, 1, -1.0, -0.6]);
function aim(asp) {
  var wide = smooth01((asp - 1.5) / 1.4), tall = smooth01((1.5 - asp) / 0.9), slow = reduced ? 0 : 1;
  var yaw = lerp(lerp(-0.44, -0.10, wide), -0.98, tall) + 0.05 * Math.sin(T * TAU / 50) * slow;
  var pitch = lerp(lerp(0.60, 0.56, wide), 0.66, tall) + 0.015 * Math.sin(T * TAU / 37 + 1) * slow;
  var halfX = lerp(lerp(4.9, 6.15, wide), 4.4, tall), mx = 0.97, my = lerp(0.86, 1.06, wide);
  var cp = Math.cos(pitch), sp = Math.sin(pitch), cy = Math.cos(yaw), sy = Math.sin(yaw), t = Math.tan(cam.fov / 2);
  v3Set(fwd, -sy * cp, -sp, -cy * cp); v3Set(rgt, cy, 0, -sy); v3Set(upv, -sy * sp, cp, -cy * sp);
  var ox = 0, oy = 0, D = 10, i, it;
  for (it = 0; it < 8; it++) {
    var need = 0, l = 1e9, r = -1e9, b = 1e9, tp = -1e9;
    for (i = 0; i < 24; i += 3) {
      var x = FIT[i] * halfX, y = FIT[i + 1], z = FIT[i + 2];
      var a = rgt[0] * x + rgt[2] * z - ox, h = upv[0] * x + upv[1] * y + upv[2] * z - oy, c = -(fwd[0] * x + fwd[1] * y + fwd[2] * z);
      need = Math.max(need, c + Math.abs(a) / (t * asp * mx), c + Math.abs(h) / (t * my));
      var w = D - c, sx = a / w, syy = h / w;
      if (sx < l) l = sx; if (sx > r) r = sx; if (syy < b) b = syy; if (syy > tp) tp = syy;
    }
    ox += (l + r) * 0.5 * D * 0.8; oy += (b + tp) * 0.5 * D * 0.8; D = need;
  }
  oy += 0.13 * wide * D * t;            // a strip keeps clear air above the clamp
  for (i = 0; i < 3; i++) { cam.target[i] = rgt[i] * ox + upv[i] * oy; cam.eye[i] = cam.target[i] - fwd[i] * D; }
  camUpdate(cam, asp);
}

function surfUniforms(p, fd) {
  var u = p.u;
  gl.useProgram(p.prog);
  gl.uniformMatrix4fv(u.uViewProj, false, cam.viewProj); gl.uniformMatrix4fv(u.uLightVP, false, lightVP);
  gl.uniform3fv(u.uEye, cam.eye); gl.uniform3fv(u.uFwd, fwd); gl.uniform3fv(u.uKeyDir, KEY); gl.uniform3fv(u.uKeyCol, cKey);
  gl.uniform3fv(u.uBrass, cBrass); gl.uniform3fv(u.uSteel, cSteel); gl.uniform3fv(u.uBg, cBg); gl.uniform3fv(u.uJewel, cJewel);
  gl.uniform3fv(u.uAmbLow, cLow); gl.uniform3fv(u.uAmbHigh, cHigh); gl.uniform3fv(u.uBox1, cB1); gl.uniform3fv(u.uBox2, cB2); gl.uniform3fv(u.uBox3, cB3);
  gl.uniform1i(u.uShadow, 0); gl.uniform1i(u.uRamp, 1); gl.uniform1i(u.uPins, 2); gl.uniform1i(u.uSpec, 3);
  gl.uniform1f(u.uRot, rot); gl.uniform1f(u.uNC, NC); gl.uniform1f(u.uT, twT);
  gl.uniform4f(u.uFocus, fd, 7.0, 5.5, 0.9);
  // Reduced motion parks the snare's streak far off the comb; the newest pins
  // still brighten a little, slowly.
  gl.uniform4f(u.uBeat, flare, reduced ? -99 : lerp(-2.4, 4.6, clamp01(sweepAge / 0.38)), snareV, hatV);
  gl.uniform1f(u.uRise, reduced ? 4 : 45); gl.uniform1f(u.uBass, plateGlow);
}

function drawGL(f, dt) {
  if (builtGen !== glGen) {
    try { G = buildGL(); builtGen = glGen; }
    catch (e) { if (gl.isContextLost()) return; glFailed = true; console.error('musicbox: ' + e.message); return; }
  }
  theme = f.theme; themeColours();
  govBegin(gov);
  var cap = Math.min(1, 1440 / glH) * gov.scale, asp = glW / glH, lev = envLev.v;
  postSamples(gov.level > 2 ? 2 : 4);
  postResize(Math.round(glW * cap), Math.round(glH * cap));
  aim(asp);
  audTexUpdate(f);

  // Moving parts.
  m4Rotation(mDrum, 1, 0, 0, rot);
  var psi = 1.75, rb = -(rot - psi) * 4 + psi + Math.PI + Math.PI / 12;
  m4Rotation(mTrain, 1, 0, 0, rb % TAU); mTrain[12] = -5.32; mTrain[13] = 1.325 * Math.cos(psi); mTrain[14] = 1.325 * Math.sin(psi);
  m4Rotation(mKey, 0, 1, 0, 0.5 + rot * 0.6); mKey[12] = -5.75; mKey[13] = -0.45; mKey[14] = -1.35;
  m4Rotation(mFan, 0, 1, 0, fanA); mFan[12] = 5.72; mFan[13] = -1.3; mFan[14] = 0.28;

  // Lights: warmer and stronger with the loudness, a small lift on a kick.
  var k = (0.62 + 0.45 * smooth01(lev * 1.6)) * (1 + flare * 0.22);
  colMix(cTmp, cWarm, colT.accent, 0.07); colScale(cKey, cTmp, 2.6 * k);
  colScale(cB1, cTmp, 1.9 * k); colMix(cTmp, colT.accent2, cWarm, 0.25); colLift(cTmp, 0.3); colScale(cB2, cTmp, 2.4 * k);
  colMix(cTmp, colT.accent2, cWarm, 0.5); colScale(cB3, cTmp, 0.9 * k);
  colMix(cLow, cBg, colT.accent, 0.02); colMix(cHigh, cBg, colT.accent2, 0.05); colLift(cHigh, 0.022);

  // Uploads: only what changed.
  if (pinDirtyN > 0) {
    gl.bindBuffer(gl.ARRAY_BUFFER, G.pinBuf);
    var n1 = Math.min(pinDirtyN, MAXP - pinDirtyFrom);
    gl.bufferSubData(gl.ARRAY_BUFFER, pinDirtyFrom * 16, pins, pinDirtyFrom * 4, n1 * 4);
    if (pinDirtyN > n1) gl.bufferSubData(gl.ARRAY_BUFFER, 0, pins, 0, (pinDirtyN - n1) * 4);
    pinDirtyN = 0;
  }
  if (mapDirty) {
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, G.pinMap); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 64, MAPH, gl.RED, gl.UNSIGNED_BYTE, pinMap); mapDirty = false;
  }

  // Shadow map.
  gl.bindTexture(gl.TEXTURE_2D, null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, G.shFbo); gl.viewport(0, 0, SHW, SHH);
  gl.disable(gl.BLEND); gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.depthFunc(gl.LEQUAL); gl.disable(gl.CULL_FACE);
  gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.5, 2);
  gl.useProgram(G.dSolid.prog); gl.uniformMatrix4fv(G.dSolid.u.uViewProj, false, lightVP); drawSolids(G.dSolid);
  gl.useProgram(G.dTooth.prog); gl.uniformMatrix4fv(G.dTooth.u.uViewProj, false, lightVP); gl.uniform4fv(G.dTooth.u.uTooth, toothU); gl.uniform1f(G.dTooth.u.uNC, NC); glDraw(G.mTooth, NC);
  gl.useProgram(G.dPin.prog); gl.uniformMatrix4fv(G.dPin.u.uViewProj, false, lightVP); gl.uniform1f(G.dPin.u.uRot, rot); gl.uniform1f(G.dPin.u.uNC, NC); gl.uniform1f(G.dPin.u.uRise, reduced ? 4 : 45); drawPins(false);
  gl.disable(gl.POLYGON_OFFSET_FILL);

  // The room.
  postBegin();
  gl.disable(gl.DEPTH_TEST); gl.depthMask(true); gl.clear(gl.DEPTH_BUFFER_BIT); gl.depthMask(false);
  gl.useProgram(G.back.prog); gl.uniform3fv(G.back.u.uBg, cBg); gl.uniform3fv(G.back.u.uGlow, colT.accent2); gl.uniform1f(G.back.u.uAsp, asp); gl.uniform1f(G.back.u.uLev, lev); glDrawFullscreen();
  gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE);
  glBindTex(1, G.ramp); glBindTex(3, audTex.spec);
  var fd = (focusX - cam.eye[0]) * fwd[0] + (1.05 - cam.eye[1]) * fwd[1] + (0.45 - cam.eye[2]) * fwd[2];
  var D = 13, ub = G.bokeh.u, tn = Math.tan(cam.fov / 2);
  for (var i = 0; i < 3; i++) ctr[i] = cam.target[i];
  var far = fd + D, vh = tn * far;
  for (i = 0; i < 3; i++) ctr[i] = cam.eye[i] + fwd[i] * far + upv[i] * vh * 0.72;
  gl.useProgram(G.bokeh.prog); gl.uniformMatrix4fv(ub.uViewProj, false, cam.viewProj); gl.uniform3fv(ub.uRight, rgt); gl.uniform3fv(ub.uUp, upv); gl.uniform3fv(ub.uCenter, ctr);
  gl.uniform1f(ub.uT, T % 1000); gl.uniform1f(ub.uLev, lev); gl.uniform1f(ub.uSpan, vh * asp * 1.05); gl.uniform1fv(ub.uLamp, lampY); gl.uniform1i(ub.uSpec, 3); gl.uniform1i(ub.uRamp, 1);
  gl.bindVertexArray(glEmptyVao()); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 80);
  gl.disable(gl.BLEND);
  gl.depthMask(true); gl.enable(gl.DEPTH_TEST); gl.enable(gl.CULL_FACE);

  glBindTex(0, G.sh); glBindTex(1, G.ramp); glBindTex(2, G.pinMap); glBindTex(3, audTex.spec);
  surfUniforms(G.tooth, fd); gl.uniform4fv(G.tooth.u.uTooth, toothU); glDraw(G.mTooth, NC);
  surfUniforms(G.pin, fd); drawPins(false);
  gl.disable(gl.CULL_FACE);
  surfUniforms(G.solid, fd); drawSolids(G.solid);

  // Lights in the room, then sparks and dust: added on top, keep the focus value.
  gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE); gl.depthMask(false);
  var u;
  var px = post.scene.h / tn;
  u = G.spark.u; gl.useProgram(G.spark.prog); gl.uniformMatrix4fv(u.uViewProj, false, cam.viewProj); gl.uniform1f(u.uRot, rot); gl.uniform1f(u.uPx, px); gl.uniform1f(u.uCalm, reduced ? 0 : 1); gl.uniform1i(u.uRamp, 1);
  drawPins(true);
  u = G.dust.u; gl.useProgram(G.dust.prog); gl.uniformMatrix4fv(u.uViewProj, false, cam.viewProj); gl.uniform1f(u.uT, T % 10000); gl.uniform1f(u.uPx, px); gl.uniform1f(u.uKickAge, Math.min(kickAge, 9)); gl.uniform1f(u.uKick, reduced ? 0 : kick.strength); gl.uniform1f(u.uSeed, kick.count % 997); gl.uniform1f(u.uTre, envTre.v); gl.uniform3fv(u.uCol, cKey);
  gl.bindVertexArray(glEmptyVao()); gl.drawArrays(gl.POINTS, 0, 224);

  POST.time = T % 1000;
  postEnd(POST);
  govEnd(gov, dt);
}

// ════════════════════════════════════════════════════════════════════════════
// Canvas 2D fallback: the same mechanism seen flat from the front
// ════════════════════════════════════════════════════════════════════════════
var css = [], cssKey = '', c2 = new Float32Array(3), cssBrass = ['', '', ''], cssSteel = ['', ''], cssBg = '', grad = null, gradKey = '', gradCtx = null, gradH = 0;
function toCss(c, k) {
  var s = 'rgb(';
  for (var i = 0; i < 3; i++) { var v = clamp01(c[i] * k); v = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055; s += (i ? ',' : '') + Math.round(v * 255); }
  return s + ')';
}
function draw2d(f, dt) {
  var ctx = fallbackCtx(f); if (!ctx) return;
  var w = f.size.width, h = f.size.height; if (!(w > 0 && h > 0)) return;
  var th = f.theme || {}, key = (th.accent || '') + (th.accent2 || ''), i;
  if (key !== cssKey || !css.length) {
    cssKey = key; colTheme(th);
    for (i = 0; i < 64; i++) { colMix(c2, colT.accent, colT.accent2, i / 63); colLift(c2, 0.2); css[i] = toCss(c2, 1); }
    colScale(c2, colT.accent, 0.4 / Math.max(0.06, colLuma(colT.accent))); colMix(c2, cNeutral, c2, 0.2);
    cssBrass[0] = toCss(c2, 0.05); cssBrass[1] = toCss(c2, 0.32); cssBrass[2] = toCss(c2, 0.95);
    colMix(c2, cCool, colT.accent2, 0.25); cssSteel[0] = toCss(c2, 0.14); cssSteel[1] = toCss(c2, 0.55);
    cssBg = toCss(colT.bg, 1);
  }
  var mx = w * 0.05, W = w - mx * 2, p = W / NC, top = h * 0.44, bot = h * 0.95, R = (bot - top) / 2, x, u, y;
  ctx.globalAlpha = 1; ctx.fillStyle = cssBg; ctx.fillRect(0, 0, w, h);
  // the string of lamps, showing between the long teeth and above the short ones
  for (i = 0; i < 48; i++) {
    u = (i + 0.5) / 48; var lr = h * (0.022 + 0.03 * ((i * 7) % 5) / 5);
    ctx.globalAlpha = 0.12 + 0.35 * audSpec[Math.min(63, (u * 64) | 0)]; ctx.fillStyle = css[(u * 64) | 0];
    ctx.beginPath(); ctx.arc(u * w, h * 0.36 - lampY[i] * h * 0.05, lr, 0, TAU); ctx.fill();
  }
  ctx.globalAlpha = 1;
  // drum
  if (!grad || gradKey !== key || gradH !== h || gradCtx !== ctx) {
    var g = grad = ctx.createLinearGradient(0, top, 0, bot); gradKey = key; gradH = h; gradCtx = ctx;
    g.addColorStop(0, cssBrass[0]); g.addColorStop(0.22, cssBrass[2]); g.addColorStop(0.42, cssBrass[1]); g.addColorStop(0.8, cssBrass[0]); g.addColorStop(1, cssBrass[1]);
  }
  ctx.fillStyle = grad; ctx.fillRect(mx * 0.7, top, w - mx * 1.4, bot - top);
  ctx.fillStyle = cssBrass[1]; ctx.fillRect(mx * 0.4, top - R * 0.06, mx * 0.35, (bot - top) + R * 0.12); ctx.fillRect(w - mx * 0.75, top - R * 0.06, mx * 0.35, (bot - top) + R * 0.12);
  // pins, wrapped round the cylinder
  for (i = 0; i < pinCount; i++) {
    var o = ((pinHead - 1 - i + MAXP) % MAXP) * 4, a = (rot - pins[o + 1]) / LIVE, age = (rot - pins[o + 1]) / SPEED, s = pins[o + 3];
    y = top + R * (1 - Math.cos(a * Math.PI)); u = pins[o]; x = mx + u * W;
    var ph = Math.max(1.5, R * 0.05) * (0.35 + 0.65 * Math.sin(a * Math.PI)), hot = Math.exp(-age / 1.4);
    ctx.globalAlpha = 0.35 * (1 - a * a); ctx.fillStyle = '#000'; ctx.fillRect(x - p * 0.24, y + ph * 0.5, p * 0.6, ph);
    ctx.globalAlpha = clamp01(0.3 + 0.5 * s * (1 - a) + 0.5 * hot); ctx.fillStyle = css[Math.min(63, (u * 64) | 0)];
    ctx.fillRect(x - p * 0.3, y - ph * 0.5, p * 0.6, ph);
  }
  // comb
  var plate = h * 0.05;
  for (i = 0; i < NC; i++) {
    u = (i + 0.5) / NC; x = mx + i * p + p * 0.12;
    var root = plate + h * 0.24 * u, bend = toothU[i * 4] * h * 0.16, tip = top + R * 0.04 - bend, pw = p * 0.76;
    ctx.globalAlpha = 1; ctx.fillStyle = cssSteel[1]; ctx.fillRect(x, root, pw, tip - root);
    ctx.fillStyle = cssSteel[0]; ctx.fillRect(x + pw * 0.72, root, pw * 0.28, tip - root);
    ctx.fillStyle = '#fff'; ctx.globalAlpha = 0.22; ctx.fillRect(x, root, pw * 0.12, tip - root);
    var ht = (tip - root) * clamp01(toothU[i * 4 + 2]);
    ctx.fillStyle = css[Math.min(63, (u * 64) | 0)];
    ctx.globalAlpha = 0.5; ctx.fillRect(x, tip - ht, pw, ht);
    ctx.globalAlpha = clamp01(toothU[i * 4 + 1]); ctx.fillRect(x, tip - h * 0.05, pw, h * 0.05);
  }
  ctx.globalAlpha = 1; ctx.fillStyle = cssSteel[1];
  ctx.beginPath(); ctx.moveTo(mx * 0.6, 0); ctx.lineTo(w - mx * 0.6, 0); ctx.lineTo(w - mx * 0.6, plate + h * 0.245); ctx.lineTo(mx * 0.6, plate); ctx.closePath(); ctx.fill();
  // lower edge of the plate, the brass clamp along the top and its screws
  ctx.lineWidth = Math.max(1, h * 0.006); ctx.strokeStyle = cssSteel[0];
  ctx.beginPath(); ctx.moveTo(mx * 0.6, plate); ctx.lineTo(w - mx * 0.6, plate + h * 0.245); ctx.stroke();
  var ch = h * 0.045; ctx.fillStyle = cssBrass[1]; ctx.fillRect(mx * 0.6, 0, w - mx * 1.2, ch);
  ctx.fillStyle = cssBrass[2]; ctx.fillRect(mx * 0.6, 0, w - mx * 1.2, ch * 0.35);
  for (i = 0; i < 7; i++) {
    x = mx + W * (i + 0.5) / 7; var sr = ch * 0.34;
    ctx.fillStyle = cssSteel[1]; ctx.beginPath(); ctx.arc(x, ch * 0.52, sr, 0, TAU); ctx.fill();
    ctx.fillStyle = cssSteel[0]; ctx.fillRect(x - sr * 0.8, ch * 0.52 - sr * 0.16, sr * 1.6, sr * 0.32);
  }
}

viz.on('frame', function (f) {
  if (!f || !f.size) return;
  var dt = f.dt; if (!(dt > 0)) dt = 0.016; else if (dt > 0.25) dt = 0.25;
  var w = f.size.width;
  if (w > 0) setColumns(w < 420 ? 32 : w > 460 ? 64 : NC);
  stepAudio(f, dt);
  if (gl && !glFailed) { if (glFrame()) drawGL(f, dt); if (!glFailed) return; }
  draw2d(f, dt);
});
