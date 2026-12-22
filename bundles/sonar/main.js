// Sonar - a glass plotting table in a dark control room.
//
// The instrument is the one it always was: the arm turns at a constant
// 1.5 rad/s whatever the music does, bearing is frequency (000 at screen right,
// clockwise), range is loudness (louder = closer), and contacts fade like
// phosphor. What is new is the thing itself. The plot is a sheet of glass over
// a flooded well with a contoured seabed and a small submarine, own ship, at
// the centre. A blade of light turns on the glass and cuts down into the water;
// each contact it finds stands up as a thin column of light.
//
// Layout: kit blocks first (docs/viz-kit), then the instrument (shared by both
// renderers), then the models, the shaders, the WebGL2 frame, the 2D fallback.
// World: the glass is the plane y = 0, radius 1. +X is bearing 000, +Z is
// toward the viewer, so an angle grows clockwise seen from above.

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

//// KIT:mesh (only the builders used here)
function meshMake(P, N, U, I) {
  return {
    pos: new Float32Array(P), nrm: new Float32Array(N), uv: U ? new Float32Array(U) : null,
    idx: I ? (P.length / 3 > 65535 ? new Uint32Array(I) : new Uint16Array(I)) : null, bary: null
  };
}

function meshUVSphere(r, segs, rings) {
  var P = [], N = [], U = [], I = [];
  for (var i = 0; i <= rings; i++) {
    var th = i / rings * Math.PI, st = Math.sin(th), ct = Math.cos(th);
    for (var j = 0; j <= segs; j++) {
      var ph = j / segs * Math.PI * 2, x = st * Math.cos(ph), z = st * Math.sin(ph);
      P.push(x * r, ct * r, z * r); N.push(x, ct, z); U.push(j / segs, i / rings);
    }
  }
  for (var a = 0; a < rings; a++) for (var b = 0; b < segs; b++) {
    var p = a * (segs + 1) + b, q = p + segs + 1;
    I.push(p, p + 1, q, p + 1, q + 1, q);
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

function meshNormals(mesh) {
  var p = mesh.pos, nm = mesh.nrm, ix = mesh.idx, i;
  nm.fill(0);
  for (var t = 0; t < ix.length; t += 3) {
    var a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    var ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    var vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    var fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
    nm[a] += fx; nm[a + 1] += fy; nm[a + 2] += fz;
    nm[b] += fx; nm[b + 1] += fy; nm[b + 2] += fz;
    nm[c] += fx; nm[c + 1] += fy; nm[c + 2] += fz;
  }
  for (i = 0; i < nm.length; i += 3) {
    var l = Math.hypot(nm[i], nm[i + 1], nm[i + 2]) || 1;
    nm[i] /= l; nm[i + 1] /= l; nm[i + 2] /= l;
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
// THE INSTRUMENT (shared by both renderers)
// ════════════════════════════════════════════════════════════════════════════
var TAU = Math.PI * 2;
var SWEEP_RATE = 1.5;              // rad/s, never touched by the music
var SAMPLE_ARC = 0.025;            // one sounding per this much arc, at any frame rate
var DECAY = 0.5;                   // contact life lost per second
var AFTER = 1.05;                  // how far below zero life runs: the ember on the glass
var RANGE = 0.955;                 // the outer range ring, in table radii
var CMAX = 400, CSTRIDE = 4;

// Ring buffer of contacts: angle, range (0..1), life (1 .. -AFTER), kind
// (0 ordinary, 1 strong, 2 strong and first of its run: gets a ripple).
var C = { data: new Float32Array(CMAX * CSTRIDE), head: 0, live: 0 };
for (var ci = 0; ci < CMAX; ci++) C.data[ci * CSTRIDE + 2] = -9;
var arm = { a: 0, turn: 0, next: 0, strongRun: false };

var envBass = envNew(0.05, 0.40), envMid = envNew(0.06, 0.40), envTreble = envNew(0.03, 0.25), envLevel = envNew(0.10, 0.6);
var kick = beatNew(0.24), snare = beatNew(0.28), hat = beatNew(0.15);
var idle = idleNew();
var S = { time: 0, drift: 0, lamp: 0, hat: 0, thump: 0, reduced: false };
var pings = new Float32Array(12);  // 3 pings: front radius, strength, unused, unused
var pingNext = 0, pingCool = 0;
for (var pi = 0; pi < 3; pi++) pings[pi * 4] = 9;

function addContact(a, e, age) {
  var i = C.head * CSTRIDE, d = C.data, strong = e > 0.65;
  d[i] = a;
  d[i + 1] = 0.25 + (1 - e) * 0.7;   // louder = closer
  d[i + 2] = 1 - age * DECAY;
  d[i + 3] = strong ? (arm.strongRun ? 1 : 2) : 0;
  arm.strongRun = strong;
  C.head = (C.head + 1) % CMAX;
}

function stepInstrument(dt) {
  var i, d = C.data, a = arm.a + dt * SWEEP_RATE, live = 0;
  for (i = 2; i < CMAX * CSTRIDE; i += CSTRIDE) if (d[i] > -AFTER) d[i] -= dt * DECAY;
  // Soundings sit on a fixed grid of bearings, so the count and the picture do
  // not depend on the frame rate. arm.a stays small: whole turns are dropped.
  var bins = viz.bins(48);
  while (arm.next <= a) {
    var band = Math.floor((((arm.next % TAU) + TAU) % TAU) / TAU * 48) % 48, e = bins[band];
    if (e > 0.3) addContact(arm.next, e > 1 ? 1 : e, (a - arm.next) / SWEEP_RATE);
    else arm.strongRun = false;
    arm.next += SAMPLE_ARC;
  }
  if (a >= TAU) { a -= TAU; arm.next -= TAU; }
  arm.a = a;
  for (i = 2; i < CMAX * CSTRIDE; i += CSTRIDE) if (d[i] > 0) live++;
  C.live = live;
}

function stepAudio(f, dt) {
  var b = f.bands || {}, o = f.onset || {}, i;
  S.reduced = f.reducedMotion === true;
  envStep(envBass, b.bass || 0, dt);
  envStep(envMid, b.mid || 0, dt);
  envStep(envTreble, b.treble || 0, dt);
  envStep(envLevel, f.level || 0, dt);
  idleStep(idle, f.level || 0, dt);
  audSpectrum(f, dt, 0.02, 0.16);
  beatStep(kick, o.kick || 0, dt, 0.28);
  beatStep(snare, o.snare || 0, dt, 0.20);
  beatStep(hat, o.hat || 0, dt, 0.09);
  pingCool -= dt;
  if (kick.hit && pingCool <= 0 && !S.reduced) {
    pings[pingNext * 4] = 0.10;
    pings[pingNext * 4 + 1] = Math.min(1, 0.35 + kick.strength);
    pingNext = (pingNext + 1) % 3;
    pingCool = 0.4;
  }
  for (i = 0; i < 3; i++) { pings[i * 4] += dt * 1.05; if (pings[i * 4] > 1.05) pings[i * 4 + 1] *= Math.exp(-dt / 0.08); }
  S.lamp = S.reduced ? 0 : snare.pulse;
  S.hat = S.reduced ? 0 : hat.pulse;
  S.thump += ((S.reduced ? 0 : kick.pulse) - S.thump) * expK(dt, 0.02);
  S.time += dt;
  S.drift += dt * (0.5 + envBass.v * 1.2);
  stepInstrument(dt);
}

// ════════════════════════════════════════════════════════════════════════════
// MODELS
// ════════════════════════════════════════════════════════════════════════════
function rngNew(seed) {
  return function () { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 4294967296; };
}

// The seabed: a polar height field in the well (two ridges, a trench, a few
// seamounts), with the well's wall joined on as the last rings. uv = (height
// above the deepest point, 1 on the wall).
var WELL = 0.46;
function seabedMesh() {
  var rnd = rngNew(0x51f15ea5), grid = new Float32Array(33 * 33), i, j;
  for (i = 0; i < grid.length; i++) grid[i] = rnd();
  function vn(x, y) {
    var xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
    fx = fx * fx * fx * (fx * (fx * 6 - 15) + 10); fy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
    var a = (xi & 31), b = (yi & 31) * 33;
    return lerp(lerp(grid[a + b], grid[a + 1 + b], fx), lerp(grid[a + b + 33], grid[a + 34 + b], fx), fy);
  }
  var mounts = [[-0.50, -0.42, 0.26, 0.17], [0.58, -0.30, 0.22, 0.20], [0.40, 0.55, 0.24, 0.12], [-0.62, 0.30, 0.20, 0.15], [0.05, -0.72, 0.24, 0.17], [-0.15, 0.62, 0.20, 0.08]];
  function height(x, z) {
    var h = 0, amp = 0.5, fr = 2.3, k, wx = vn(x * 1.7 + 9, z * 1.7 + 4) - 0.5, wz = vn(x * 1.7 + 20, z * 1.7 + 13) - 0.5;
    var px = x + wx * 0.5 + 8, pz = z + wz * 0.5 + 8;
    for (k = 0; k < 5; k++) { var n = vn(px * fr, pz * fr); h += amp * (k < 3 ? 1 - Math.abs(n * 2 - 1) : n); amp *= 0.47; fr *= 2.07; }
    var r = Math.hypot(x, z), y = 0.02 + h * 0.19 * (0.35 + 0.9 * smooth01(r / 0.6));
    for (k = 0; k < mounts.length; k++) { var m = mounts[k], d2 = ((x - m[0]) * (x - m[0]) + (z - m[1]) * (z - m[1])) / (m[2] * m[2]); y += m[3] * Math.exp(-d2 * 2.4); }
    return Math.min(y, WELL - 0.09);
  }
  var RS = 84, AS = 240, P = [], N = [], U = [], I = [];
  for (i = 0; i <= RS + 2; i++) {
    var wall = i > RS, r = wall ? 1 : 0.03 + 0.97 * Math.pow(i / RS, 0.9);
    for (j = 0; j <= AS; j++) {
      var t = j / AS * TAU, c = Math.cos(t), s = Math.sin(t), y = i === RS + 2 ? WELL : height(c * r, s * r);
      P.push(c * r, y - WELL, s * r); N.push(-c, 0, -s); U.push(y, wall ? 1 : 0);
    }
  }
  for (i = 0; i < RS + 2; i++) for (j = 0; j < AS; j++) {
    if (i === RS) continue;
    var a = i * (AS + 1) + j, b = a + AS + 1;
    I.push(a, a + 1, b, a + 1, b + 1, b);
  }
  // Close the middle with a coarse fan: no point in hundreds of slivers
  // meeting inside one pixel.
  var hub = P.length / 3;
  P.push(0, height(0, 0) - WELL, 0); N.push(0, 1, 0); U.push(height(0, 0), 0);
  for (j = 0; j < AS; j += 20) I.push(hub, j + 20, j);
  // Smooth normals for the ground (from the height field); the wall keeps its own.
  for (i = 0; i <= RS; i++) for (j = 0; j <= AS; j++) {
    var v = (i * (AS + 1) + j) * 3, x = P[v], z = P[v + 2], e = 0.006;
    var gx = (height(x + e, z) - height(x - e, z)) / (2 * e), gz = (height(x, z + e) - height(x, z - e)) / (2 * e), l = Math.hypot(gx, 1, gz);
    N[v] = -gx / l; N[v + 1] = 1 / l; N[v + 2] = -gz / l;
  }
  return meshMake(P, N, U, I);
}

// Own ship, bow toward 000: a turned hull, a sail with fairwater planes, a
// cruciform tail and a seven-bladed screw. Part number in uv.x.
function submarineMesh() {
  var m = m4(), hull = [], i, n = 26;
  for (i = 0; i <= n; i++) {
    var x = i / n, r = x < 0.62 ? Math.pow(Math.min(1, x / 0.62), 0.62) : Math.sqrt(Math.max(0, 1 - Math.pow((x - 0.62) / 0.38, 2.4)));
    hull.push(r * 0.0235, (x - 0.5) * 0.36);
  }
  m4Rotation(m, 0, 0, 1, -Math.PI / 2);
  var parts = [meshTransform(meshLathe(hull, 28), m)];
  function blob(sx, sy, sz, x, y, z, rx) {
    var b = meshUVSphere(1, 14, 10), p = b.pos, q = b.nrm, k, c = Math.cos(rx || 0), s = Math.sin(rx || 0);
    for (k = 0; k < p.length; k += 3) {
      var X = p[k] * sx, Y = p[k + 1] * sy, Z = p[k + 2] * sz, nx = q[k] / sx, ny = q[k + 1] / sy, nz = q[k + 2] / sz, l = Math.hypot(nx, ny, nz) || 1;
      p[k] = X + x; p[k + 1] = Y * c - Z * s + y; p[k + 2] = Y * s + Z * c + z;
      q[k] = nx / l; q[k + 1] = (ny * c - nz * s) / l; q[k + 2] = (ny * s + nz * c) / l;
    }
    return b;
  }
  parts.push(blob(0.030, 0.026, 0.0065, 0.052, 0.028, 0, 0));        // sail
  parts.push(blob(0.010, 0.0018, 0.030, 0.060, 0.036, 0, 0));        // fairwater planes
  parts.push(blob(0.013, 0.036, 0.0022, -0.150, 0.004, 0, 0));       // rudder
  parts.push(blob(0.013, 0.0022, 0.036, -0.150, 0, 0, 0));           // stern planes
  for (i = 0; i < 7; i++) {
    var a = i / 7 * TAU;
    parts.push(blob(0.003, 0.013, 0.004, -0.183, Math.cos(a) * 0.012, Math.sin(a) * 0.012, a));
  }
  return meshMerge(parts, true);
}

// The bezel: a stepped, turned metal ring. Doubled points keep edges crisp.
function bezelMesh() {
  var p = [1.0, -0.05, 1.0, 0.006, 1.0, 0.006, 1.006, 0.012, 1.006, 0.012, 1.085, 0.020, 1.085, 0.020, 1.090, 0.027, 1.090, 0.027,
           1.196, 0.044, 1.196, 0.044, 1.204, 0.054, 1.204, 0.054, 1.232, 0.054, 1.232, 0.054, 1.244, 0.042, 1.244, 0.042, 1.248, -0.02];
  return meshLathe(p, 240);
}
function lampMesh() {
  return meshLathe([0.030, 0, 0.030, 0.010, 0.030, 0.010, 0.022, 0.012, 0.022, 0.012, 0.019, 0.019, 0.012, 0.0235, 0, 0.025], 20);
}
function knobMesh() {
  return meshLathe([0.098, -0.02, 0.098, 0.006, 0.098, 0.006, 0.076, 0.010, 0.076, 0.010, 0.074, 0.070, 0.074, 0.070, 0.068, 0.078, 0.068, 0.078, 0.052, 0.076, 0.052, 0.076, 0, 0.076], 72);
}

// ════════════════════════════════════════════════════════════════════════════
// SHADERS
// ════════════════════════════════════════════════════════════════════════════
// Shared by everything the instrument lights: where the arm is, and how far
// behind it (in radians, 0..2pi) a point lies.
var GLSL_SONAR = [
  'uniform vec4 uArm;',       // angle, cos, sin, wake strength
  'uniform vec4 uMus;',       // bass, mid, treble, level
  'uniform vec4 uHit;',       // kick, snare lamps, hat lamp, time
  'uniform vec4 uPing[3];',
  'uniform vec3 uPhos, uSea, uWarm, uDark, uCam;',
  'const float TAU = 6.2831853;',
  'float behind(vec2 p){ return mod(uArm.x - atan(p.y, p.x + 1e-5), TAU); }',
  'float pingAt(float d, float w){',
  '  float s = 0.0;',
  '  for (int i = 0; i < 3; i++) { float k = (d - uPing[i].x) / w; s += uPing[i].y * exp(-k * k) * (1.0 - smoothstep(0.85, 1.05, uPing[i].x)); }',
  '  return s;',
  '}',
  // The room, only ever seen as reflections: an overhead lamp and a bank of
  // out-of-focus consoles beyond the table.
  'vec3 room(vec3 d){',
  '  vec3 c = uDark * (0.5 + 0.8 * d.y);',
  '  vec2 q = d.xz / max(d.y, 0.08);',
  '  float lamp = exp(-pow(length((q - vec2(-0.55, -1.15)) * vec2(0.8, 2.4)), 4.0));',
  '  c += mix(uPhos, vec3(1.0), 0.6) * lamp * 0.35;',
  '  float h = exp(-pow((d.y - 0.22) * 6.0, 2.0));',
  '  float a = atan(d.x, -d.z) * 5.0;',
  '  float n = floor(a), fa = fract(a) - 0.5;',
  '  float r = fract(sin(n * 12.9898) * 43758.5453);',
  '  c += mix(uPhos, uSea, step(0.5, r)) * exp(-fa * fa * 22.0) * h * r * 0.45;',
  '  return c;',
  '}',
  ''
].join('\n');

var VS_WORLD = [
  '#version 300 es',
  'layout(location = 0) in vec3 aPos;',
  'layout(location = 1) in vec3 aNrm;',
  'layout(location = 2) in vec2 aUv;',
  'uniform mat4 uViewProj, uModel;',
  'out vec3 vP, vN; out vec2 vUv;',
  'void main(){',
  '  vec4 w = uModel * vec4(aPos, 1.0);',
  '  vP = w.xyz; vN = mat3(uModel) * aNrm; vUv = aUv;',
  '  gl_Position = uViewProj * w;',
  '}'
].join('\n');

// Everything under water shares this: light from the arm, the ping and the
// swell, then absorption along the path from the glass to the point.
var GLSL_WATER = [
  'float web(vec2 p, float t){',
  '  float a = vnoise2(p + vec2(t * 0.31, -t * 0.17)), b = vnoise2(p * 1.37 + vec2(-t * 0.23, t * 0.29) + 7.7);',
  '  float r = 1.0 - abs(a + b - 1.0) * 1.9;',
  '  r = max(r, 0.0); r *= r; return r * r;',
  '}',
  'vec3 waterFog(vec3 c, vec3 p){',
  '  float len = distance(uCam, p) * clamp(-p.y / max(uCam.y - p.y, 1e-3), 0.0, 1.0);',
  '  return mix(uDark * 0.9 + uSea * (0.012 + 0.03 * uMus.x), c, exp(-len * 1.05));',
  '}',
  ''
].join('\n');

var FS_SEABED = [
  '#version 300 es',
  'precision highp float;',
  'in vec3 vP, vN; in vec2 vUv;',
  'out vec4 o;',
  GLSL_NOISE, GLSL_SONAR, GLSL_WATER,
  'uniform float uSwell;',
  'void main(){',
  '  vec3 N = normalize(vN);',
  '  float r = length(vP.xz), b = behind(vP.xz), wall = step(0.5, vUv.y);',
  '  vec3 toShip = vec3(0.0, 0.05, 0.0) - vP;',
  '  float d = length(toShip);',
  '  float lam = max(dot(N, toShip / d), 0.0);',
  '  float relief = 0.12 + 1.5 * lam;',
  '  float top = 0.35 + 0.65 * max(dot(N, normalize(vec3(-0.35, 0.8, -0.45))), 0.0);',
  // the arm: a hard front and a long tail, falling off with distance
  '  float beam = (exp(-b * 9.0) * 1.2 + exp(-b * 1.4) * 0.50) * uArm.w / (0.55 + d * d * 1.6);',
  '  float png = pingAt(d, 0.045) * 0.55 / (0.5 + d);',
  '  vec2 sp = fwidth(vP.xz); beam *= smoothstep(0.0, 0.10, r) * clamp(b * r / max(length(sp), 1e-5), 0.0, 1.0);',
  '  float light = (beam + png) * relief;',
  // depth contours, every fourth one heavier, plus a lighter crest
  '  float h = vUv.x / 0.022, w = max(fwidth(h), 1e-4), fh = abs(fract(h - 0.5) - 0.5) / w;',
  '  float line = 1.0 - smoothstep(0.4, 1.4, fh);',
  '  float idx = mod(floor(h + 0.5), 4.0);',
  '  line *= (idx < 0.5 ? 1.0 : 0.42) * clamp(1.4 - w * 1.6, 0.0, 1.0);',
  '  float ht = clamp(vUv.x / 0.40, 0.0, 1.0);',
  '  float grain = 0.75 + 0.5 * vnoise2(vP.xz * 70.0);',
  '  vec3 ground = mix(uSea, uPhos, 0.25 + 0.5 * ht);',
  '  vec3 c = ground * light * 0.50 * grain;',
  '  c += ground * top * grain * (0.030 + 0.075 * ht);',
  '  c += uSea * web(vP.xz * 7.5, uSwell) * top * (0.04 + 0.30 * uMus.x) * (1.0 - wall);',
  '  c += mix(uSea, uPhos, ht) * line * (0.085 + 0.10 * ht + light * 0.85 + uMus.x * 0.10);',
  '  c *= mix(1.0, 0.55, wall);',
  '  c *= 0.45 + 0.55 * smoothstep(0.0, 0.10, vUv.x + 0.02);',
  '  c = waterFog(c, vP);',
  '  o = vec4(c, 1.0);',
  '}'
].join('\n');

var FS_SUB = [
  '#version 300 es',
  'precision highp float;',
  'in vec3 vP, vN; in vec2 vUv;',
  'out vec4 o;',
  GLSL_NOISE, GLSL_SONAR, GLSL_WATER,
  'void main(){',
  '  vec3 N = normalize(vN), V = normalize(uCam - vP);',
  '  float up = 0.5 + 0.5 * N.y;',
  '  vec3 L = normalize(vec3(uArm.y, 0.35, uArm.z));',
  '  vec3 c = mix(uDark, uSea, 0.3) * (0.10 + 0.5 * up * up);',
  '  c += uPhos * (max(dot(N, L), 0.0) * 0.55 + pow(max(dot(N, normalize(L + V)), 0.0), 40.0) * 1.6) * uArm.w;',
  '  c += mix(uPhos, vec3(1.0), 0.4) * pow(max(dot(N, normalize(vec3(-0.35, 0.8, -0.45) + V)), 0.0), 26.0) * 0.55;',
  '  c += mix(uSea, uPhos, 0.6) * pow(1.0 - max(dot(N, V), 0.0), 3.0) * (0.55 + 1.6 * uHit.x);',
  // plating seams on the hull
  '  float s = vP.x * 36.0; c *= 1.0 - 0.35 * (1.0 - smoothstep(0.0, 1.5, abs(fract(s) - 0.5) / max(fwidth(s), 1e-4))) * step(vUv.x, 0.5);',
  '  o = vec4(waterFog(c, vP), 1.0);',
  '}'
].join('\n');

// The bezel, the knobs and the deck: dark turned or brushed metal.
var FS_METAL = [
  '#version 300 es',
  'precision highp float;',
  'in vec3 vP, vN; in vec2 vUv;',
  'out vec4 o;',
  GLSL_NOISE, GLSL_SONAR,
  'uniform sampler2D uSpec;',
  'uniform vec4 uM;',          // 0 bezel, 1 knob, 2 deck; lamps on; meter centre angle; meter fade
  'uniform vec4 uKnob[6];',    // x, z, pointer angle, value
  'uniform vec2 uMeter;',      // low, high
  'float spec(float x){ return texture(uSpec, vec2(x, 0.5)).r; }',
  'float aa(float d, float hw){ float w = max(fwidth(d), 1e-5); return 1.0 - smoothstep(hw - w, hw + w, abs(d)); }',
  'void main(){',
  '  vec3 N = normalize(vN), V = normalize(uCam - vP);',
  '  float r = length(vP.xz), th = atan(vP.z, vP.x);',
  '  vec2 rd = vP.xz / max(r, 1e-4);',
  '  vec3 glow = vec3(0.0), T = vec3(-rd.y, 0.0, rd.x);',
  '  float ao = 1.0, rough = 0.0, bow = 1.0;',
  '  if (uM.x < 0.5) {',
  // --- bezel: turned metal, so reflections gather into a bow tie ---
  '    bow = 0.20 + 0.80 * pow(0.5 + 0.5 * cos(2.0 * (th + 2.05)), 3.0);',
  '    float fr0 = clamp(1.0 - fwidth(r) * 420.0, 0.0, 1.0); bow *= 1.0 + 0.7 * fr0 * (vnoise2(vec2(r * 900.0, th * 1.5)) - 0.5);',
  '    if (r > 1.205) { float k = cos(th * 180.0); N = normalize(N + T * k * 0.5 * smoothstep(1.225, 1.24, r)); ao = 0.55 + 0.45 * smoothstep(-0.8, 0.6, k) ; }',
  '    float dA = degrees(th); float w = fwidth(rd.x) + fwidth(rd.y); w = max(w * 57.3, 0.02);',
  '    float m10 = abs(mod(dA + 5.0, 10.0) - 5.0);',
  '    float tick = (1.0 - smoothstep(0.16, 0.16 + w * 1.2, m10)) * step(1.094, r) * step(r, 1.105);',
  '    glow += uPhos * tick * 0.55;',
  // the live bearing ring: 96 radial bars, five cells each, bar height = the
  // band at that bearing right now
  '    if (r > 1.008 && r < 1.084) {',
  '      float tb = mod(th, TAU) / TAU, k = tb * 96.0, id = floor(k);',
  '      float e = spec((floor(id * 0.5) + 0.5) / 48.0);',
  '      float cell = (r - 1.012) / 0.0142, ci = floor(cell);',
  '      vec2 q = vec2((fract(k) - 0.5) * 0.0654 * r, (fract(cell) - 0.5) * 0.0142), hw = vec2(0.0225, 0.0052);',
  '      vec2 ww = max(vec2(fwidth(r) + w * 0.017), 1e-4);',
  '      vec2 mk = 1.0 - smoothstep(hw - ww * 0.5, hw + ww * 0.5, abs(q));',
  '      float m = mk.x * mk.y * step(0.0, ci) * step(ci, 4.0);',
  '      float on = smoothstep(0.0, 1.0, 5.3 * pow(max(e - 0.05, 0.0) / 0.95, 0.75) - ci);',
  '      vec3 lc = mix(uPhos, uWarm, smoothstep(2.0, 4.0, ci));',
  '      glow += lc * m * (0.045 + on * (0.85 + 0.30 * ci));',
  '      glow += uPhos * smoothstep(0.1, 0.8, e) * 0.10;',
  '      ao *= 0.5;',
  '    }',
  // light that spills out of the glass onto the inner step
  '    float ahead = abs(mod(uArm.x - th + 3.14159, TAU) - 3.14159);',
  '    glow += uPhos * exp(-ahead * 7.0) * 0.55 * uArm.w * (0.25 + 0.75 * max(-dot(N, vec3(rd.x, 0.0, rd.y)) + 0.45, 0.0));',
  '    glow += uPhos * pingAt(r, 0.12) * 0.12;',
  '  } else if (uM.x < 1.5) {',
  // --- knob: nearest of the six ---
  '    vec4 K = uKnob[0]; float best = 9.0;',
  '    for (int i = 0; i < 6; i++) { float d = distance(vP.xz, uKnob[i].xy); if (d < best) { best = d; K = uKnob[i]; } }',
  '    vec2 q = vP.xz - K.xy; float kr = length(q), ka = atan(q.y, q.x);',
  '    T = vec3(-q.y, 0.0, q.x) / max(kr, 1e-3);',
  '    if (abs(N.y) < 0.4 && kr < 0.09) { float k = cos((ka - K.z) * 28.0); N = normalize(N + T * k * 0.55); ao = 0.6 + 0.4 * k; }',
  '    if (N.y > 0.5 && kr < 0.074) { vec2 dir = vec2(cos(K.z), sin(K.z)); float along = dot(q, dir), across = dot(q, vec2(-dir.y, dir.x)); glow += uWarm * aa(across, 0.0045) * smoothstep(0.018, 0.022, along) * (0.5 + 1.6 * K.w); }',
  '  } else {',
  // --- deck ---
  '    T = vec3(1.0, 0.0, 0.0);',
  '    float fd = clamp(1.0 - fwidth(vP.z) * 160.0, 0.0, 1.0);',
  '    float br = vnoise2(vP.xz * vec2(5.0, 420.0)) - 0.5;',
  '    N = normalize(N + vec3(0.0, 0.0, br * 0.10 * fd));',
  '    rough = 1.0;',
  '    ao = 0.35 + 0.65 * smoothstep(1.24, 1.40, r);',
  // panel seams and screws
  '    float seam = max(aa(r - 1.52, 0.0022), aa(abs(vP.x) - 2.05, 0.003));',
  '    seam = max(seam, aa(vP.z, 0.0022) * step(1.52, r));',
  '    ao *= 1.0 - 0.75 * seam;',
  '    vec2 sc = abs(vP.xz) - vec2(1.98, 0.62); float sd = length(sc); if (abs(vP.x) > 1.0) { ao *= mix(1.0, 0.45 + 0.5 * step(sd, 0.016), 1.0 - smoothstep(0.019, 0.022, sd)); ao *= 1.0 - 0.6 * aa(sc.y + sc.x * 0.6, 0.0025) * step(sd, 0.015); }',
  // two arc meters: the low end on one side, the high end on the other
  '    if (r > 1.30 && r < 1.42) {',
  '      float ta = mod(th - uM.z + 3.14159, TAU) - 3.14159; float side = 1.0;',
  '      if (abs(ta) > 1.5708) { ta = mod(3.14159 - ta + 3.14159, TAU) - 3.14159; side = 0.0; }',
  '      if (uM.z < -0.5) ta = -ta;',
  '      float v = mix(uMeter.x, uMeter.y, side), k = (0.62 - ta) / 1.24 * 32.0, id = floor(k);',
  '      if (k > 0.0 && k < 32.0) {',
  '        vec2 q = vec2((fract(k) - 0.5) * 0.0388 * r, r - 1.352), hw = vec2(0.0175, 0.026);',
  '        vec2 ww = vec2(max(fwidth(r), 1e-4));',
  '        vec2 mk = 1.0 - smoothstep(hw - ww * 0.7, hw + ww * 0.7, abs(q));',
  '        float on = smoothstep(0.0, 1.0, v * 32.0 - id);',
  '        glow += mix(uPhos, uWarm, smoothstep(20.0, 28.0, id)) * mk.x * mk.y * (0.035 + on * (0.7 + 0.03 * id)) * uM.w;',
  '      }',
  '    }',
  // knob dial marks: an arc round each knob that fills with its value
  '    for (int i = 0; i < 6; i++) {',
  '      vec2 q = vP.xz - uKnob[i].xy; float kr = length(q);',
  '      if (kr < 0.16) {',
  '        ao *= smoothstep(0.075, 0.135, kr) * 0.6 + 0.4;',
  '        float ka = mod(atan(q.y, q.x) - 2.356, TAU) / 4.712;',
  '        float mk = aa(kr - 0.128, 0.006) * step(ka, 1.0) * step(0.25, fract(ka * 20.0 + 0.12));',
  '        glow += uPhos * mk * (0.06 + 0.95 * step(ka, uKnob[i].w));',
  '      }',
  '    }',
  // the table lights the deck around it, more at the bearings that are loud
  '    float lit = exp(-(r - 1.24) * 4.2);',
  '    float ahead = abs(mod(uArm.x - th + 3.14159, TAU) - 3.14159);',
  '    glow += uPhos * lit * (0.010 + 0.055 * spec(mod(th, TAU) / TAU) * uMus.w * 2.0 + 0.05 * exp(-ahead * 3.0));',
  '    glow += uWarm * lit * uHit.y * 0.10;',
  '  }',
  // Shading: brushed metal is a stretched highlight across the brush lines,
  // plus a blurred look at the room.
  '  vec3 H = normalize(V + normalize(vec3(-0.35, 0.8, -0.45)));',
  '  float tH = dot(T, H), ani = pow(max(1.0 - tH * tH, 0.0), 90.0) * pow(max(dot(N, H), 0.0), 6.0);',
  '  vec3 R = reflect(-V, N);',
  '  float fr = 0.35 + 0.65 * pow(1.0 - max(dot(N, V), 0.0), 4.0);',
  '  vec3 c = uDark * (0.35 + 0.65 * max(N.y, 0.0)) * 0.7;',
  '  c += room(normalize(vec3(R.x, max(R.y, 0.02), R.z))) * fr * bow * mix(0.42, 0.13, rough);',
  '  c += mix(uPhos, vec3(1.0), 0.75) * ani * mix(0.15, 0.022, rough);',
  '  c *= ao;',
  '  float far = length(vP.xz); c *= mix(1.0, exp(-max(far - 1.5, 0.0) * 0.8), step(1.5, uM.x));',
  '  o = vec4(c + glow, 1.0);',
  '}'
].join('\n');

var VS_LAMP = [
  '#version 300 es',
  'layout(location = 0) in vec3 aPos;',
  'layout(location = 1) in vec3 aNrm;',
  'uniform mat4 uViewProj;',
  'uniform vec4 uArm;',
  'out vec3 vP, vN; flat out float vId; flat out float vNear;',
  'void main(){',
  '  float a = (float(gl_InstanceID) + 0.5) / 12.0 * 6.2831853;',
  '  vec3 c = vec3(cos(a) * 1.146, 0.036, sin(a) * 1.146);',
  '  vP = aPos * vec3(0.8, 0.9, 0.8) + c; vN = aNrm; vId = length(aPos.xz);',
  '  float d = abs(mod(uArm.x - a + 3.14159, 6.2831853) - 3.14159);',
  '  vNear = step(d, 0.2618);',
  '  gl_Position = uViewProj * vec4(vP, 1.0);',
  '}'
].join('\n');
var FS_LAMP = [
  '#version 300 es',
  'precision highp float;',
  'in vec3 vP, vN; flat in float vId; flat in float vNear;',
  'out vec4 o;',
  GLSL_SONAR,
  'void main(){',
  '  vec3 N = normalize(vN), V = normalize(uCam - vP);',
  '  vec3 R = reflect(-V, N);',
  '  float glass = smoothstep(0.0125, 0.0155, vP.y - 0.036);',
  '  vec3 c = room(normalize(vec3(R.x, max(R.y, 0.05), R.z))) * 0.7 + uDark * 0.4;',
  '  float core = pow(max(dot(N, V), 0.0), 2.0);',
  '  float on = 0.10 + 3.6 * uHit.y + vNear * (0.55 + 5.0 * uHit.z);',
  '  c += uWarm * glass * (0.25 + 0.75 * core) * on;',
  '  o = vec4(c, 1.0);',
  '}'
].join('\n');

// The glass: engraved graticule, the phosphor wake, the ping, reflections.
var FS_GLASS = [
  '#version 300 es',
  'precision highp float;',
  'in vec3 vP, vN; in vec2 vUv;',
  'out vec4 o;',
  GLSL_NOISE, GLSL_SONAR,
  'uniform float uRange;',
  'float aa(float d, float w, float px){ return 1.0 - smoothstep(px * 0.5 - 0.5, px * 0.5 + 0.5, abs(d) / w); }',
  'void main(){',
  '  vec2 p = vP.xz; float r = length(p), rr = r / uRange, th = atan(p.y, p.x);',
  '  vec3 V = normalize(uCam - vP);',
  '  float b = behind(p);',
  '  float wr = max(length(vec2(dFdx(r), dFdy(r))), 1e-5);',
  '  vec2 px = vec2(length(dFdx(p)), length(dFdy(p))); float wp = max(max(px.x, px.y), 1e-5);',
  // range rings and the lighter half rings
  '  float g = 0.0, q = rr * 4.0, wq = wr * 4.0 / uRange;',
  '  float ring = floor(q + 0.5);',
  '  if (ring > 0.5 && ring < 4.5) g += aa(q - ring, wq, ring > 3.5 ? 2.0 : 1.4) * (ring > 3.5 ? 0.9 : 0.6);',
  '  float half_ = floor(q) + 0.5;',
  '  if (rr < 1.0) g += aa(q - half_, wq, 1.0) * 0.20 * step(0.5, fract(th / TAU * 180.0));',
  // bearings: a fine cross, 30 degree spokes on the outer band, 10 and 2 degree ticks
  '  float ax = min(abs(p.x), abs(p.y));',
  '  if (rr < 1.0 && r > 0.045) g += aa(ax, wp, 1.0) * 0.26;',
  '  float d30 = abs(mod(th + TAU / 24.0, TAU / 12.0) - TAU / 24.0) * r;',
  '  float d10 = abs(mod(th + TAU / 72.0, TAU / 36.0) - TAU / 72.0) * r;',
  '  float d2 = abs(mod(th + TAU / 360.0, TAU / 180.0) - TAU / 360.0) * r;',
  '  if (rr < 1.0) { if (rr > 0.90) g += aa(d30, wp, 1.8) * 0.95; else if (rr > 0.5) g += aa(d30, wp, 1.0) * 0.11;',
  '    if (rr > 0.945) g += aa(d10, wp, 1.3) * 0.6; if (rr > 0.978) g += aa(d2, wp, 1.0) * 0.35; }',
  '  vec3 c = uPhos * g * (0.36 + 0.22 * uMus.w + (exp(-b * 2.2) * 1.2 + exp(-b * 0.55) * 0.35) * uArm.w);',
  '  if (ring > 3.5) c += uPhos * aa(q - ring, wq, 2.0) * uMus.z * 1.5;',      // treble rides the outer ring
  // the wake: a bright front, a long tail, and sea clutter in between
  '  float inr = 1.0 - smoothstep(uRange - wr, uRange + wr, r);',
  '  float clut = vnoise2(vec2(th * 90.0, r * 34.0)); clut = clut * clut;',
  '  float rays = 0.72 + 0.56 * vnoise2(vec2(th * 60.0, 3.0));',
  '  float wake = (exp(-b * 7.5) * 0.46 + exp(-b * 2.1) * 0.13) * rays * (0.55 + 0.45 * rr);',
  '  wake += exp(-b * 1.3) * clut * (0.05 + 0.34 * uMus.y) * exp(-rr * 0.8);',
  '  wake *= clamp(b * r / (wp * 1.5), 0.0, 1.0);',
  '  c += uPhos * wake * uArm.w * inr;',
  '  c += mix(uPhos, vec3(1.0), 0.35) * (pingAt(r, 0.0035 + wr * 0.7) * 1.15 + pingAt(r + 0.045, 0.05) * 0.10) * inr;',
  // reflections of the room in the glass, and its bevelled edge
  '  float m = 1.0 - max(V.y, 0.0), fr = 0.04 + 0.96 * m * m * m * m * m;',
  '  vec3 N = normalize(vec3((vnoise2(p * 3.0) - 0.5) * 0.006, 1.0, 0.0));',
  '  c += room(reflect(-V, N)) * fr * 1.5;',
  '  c += mix(uPhos, vec3(1.0), 0.4) * smoothstep(0.985, 0.998, r) * (0.10 + 0.5 * exp(-b * 3.0));',
  '  o = vec4(c, 0.10 + 0.25 * smoothstep(uRange, 1.0, r));',
  '}'
].join('\n');

// The blade: a sheet of light from hub to rim. Instance 0 is the arm itself,
// the rest its wake, as the original drew it. Its top edge is the live
// waveform; the lower half cuts down through the water.
var VS_BLADE = [
  '#version 300 es',
  'uniform mat4 uViewProj;',
  'uniform vec4 uArm;',
  'uniform vec4 uBl;',        // strips along, height, wave gain, 1 = under water
  'uniform sampler2D uWave;',
  'out vec3 vB; out vec3 vP; flat out float vI;',
  'void main(){',
  '  int seg = gl_VertexID / 6, k = gl_VertexID % 6;',
  '  float u = (float(seg) + ((k == 1 || k == 2 || k == 4) ? 1.0 : 0.0)) / uBl.x;',
  '  float v = (k == 2 || k == 4 || k == 5) ? 1.0 : 0.0;',
  '  float i = float(gl_InstanceID), a = uArm.x - i * 0.035;',
  '  float r = mix(0.02, 0.985, u);',
  '  float s = 0.0, wx = u * 0.30 + i * 0.012; for (int j = -3; j <= 3; j++) s += texture(uWave, vec2(wx + float(j) * 0.002, 0.5)).r; s = s / 3.5 - 2.0;',
  '  float env = smoothstep(0.0, 0.18, u) * (1.0 - smoothstep(0.92, 1.0, u) * 0.6);',
  '  float h = uBl.y * (0.55 + 0.45 * env) + s * uBl.z * env;',
  '  float y = uBl.w > 0.5 ? -v * 0.44 : v * max(h, 0.008) + 0.002;',
  '  vB = vec3(u, v, h); vI = i;',
  '  vP = vec3(cos(a) * r, y, sin(a) * r);',
  '  gl_Position = uViewProj * vec4(vP, 1.0);',
  '}'
].join('\n');
var FS_BLADE = [
  '#version 300 es',
  'precision highp float;',
  'in vec3 vB; in vec3 vP; flat in float vI;',
  'out vec4 o;',
  GLSL_NOISE, GLSL_SONAR,
  'uniform vec4 uBl;',
  'void main(){',
  // Seen edge-on, a sheet's varyings are extrapolated far outside 0..1 at its
  // edges, and exp() of that is infinite: clamp them.
  '  float v = clamp(vB.y, 0.0, 1.0), u = clamp(vB.x, 0.0, 1.0), h = clamp(vB.z, 0.008, 0.4), fade = 1.0 - vI / 14.0; fade *= fade;',
  '  vec3 hot = mix(uPhos, vec3(1.0), 0.45);',
  '  if (uBl.w > 0.5) {',
  '    float n = vnoise2(vec2(u * 9.0 - uHit.w * 0.3, vP.y * 14.0 + uHit.w * 0.4));',
  '    o = vec4(uPhos * exp(-v * 3.2) * (0.10 + 0.22 * n) * smoothstep(0.0, 0.22, u) * uArm.w, 0.0); return;',
  '  }',
  '  float dy = (1.0 - v) * h, w = max(fwidth(vP.y), 1e-4);',
  '  float edge = 1.0 - smoothstep(0.6, 1.8, dy / w);',
  '  float foot = exp(-v * h / 0.006);',
  '  float body = 0.10 + 0.55 * v * v;',
  '  vec3 c = uPhos * body * (vI < 0.5 ? 0.8 : 0.11) + hot * (edge * (vI < 0.5 ? 2.6 : 0.28) + foot * (vI < 0.5 ? 1.5 : 0.0));',
  '  c *= fade * uArm.w * (0.35 + 0.65 * smoothstep(0.0, 0.25, u));',
  '  o = vec4(c, 0.0);',
  '}'
].join('\n');

// Contacts. Pass 0: the blip on the glass (and a strong one's ripple).
// Pass 1: the column of light standing on it.
var VS_CONTACT = [
  '#version 300 es',
  'layout(location = 4) in vec4 aC;',        // angle, range, life, kind
  'uniform mat4 uViewProj;',
  'uniform vec4 uCt;',                       // pass, range radius, phosphor gain, px in ndc x
  'uniform vec4 uRight;',                    // camera right, min half width (world)
  'out vec2 vQ; flat out vec4 vC; out float vH;',
  'void main(){',
  '  int k = gl_VertexID % 6;',
  '  vec2 q = vec2((k == 1 || k == 2 || k == 4) ? 1.0 : -1.0, (k == 2 || k == 4 || k == 5) ? 1.0 : -1.0);',
  '  float life = max(aC.z, 0.0), strong = step(0.5, aC.w);',
  '  vC = vec4(aC.z, strong, step(1.5, aC.w), fract(aC.x * 57.31));',
  '  vec3 c = vec3(cos(aC.x), 0.0, sin(aC.x)) * aC.y * uCt.y; c.y = 0.004;',
  '  vQ = q; vH = 0.0;',
  '  vec3 p;',
  '  if (uCt.x < 0.5) {',
  '    float s = aC.w > 1.5 ? 0.13 : (strong > 0.5 ? 0.060 : 0.040);',
  '    p = c + vec3(q.x, 0.0, q.y) * s; vQ = q * s;',
  '  } else {',
  // rises fast, sinks as it fades
  '    float rise = 1.0 - exp(-(1.0 - life) * 26.0);',
  '    float e = clamp(1.0 - (aC.y - 0.25) / 0.7, 0.0, 1.0);',
  '    float h = life * mix(0.55, 1.0, strong) * (0.14 + 0.20 * e) * rise;',
  '    vH = h;',
  '    p = c + vec3(0.0, (q.y * 0.5 + 0.5) * h, 0.0) + uRight.xyz * q.x * max(uRight.w, mix(0.0044, 0.0062, strong));',
  '  }',
  '  gl_Position = aC.z <= -1.05 || (uCt.x > 0.5 && life <= 0.0) ? vec4(2.0, 2.0, 2.0, 1.0) : uViewProj * vec4(p, 1.0);',
  '}'
].join('\n');
var FS_CONTACT = [
  '#version 300 es',
  'precision highp float;',
  'in vec2 vQ; flat in vec4 vC; in float vH;',
  'out vec4 o;',
  'uniform vec4 uCt;',
  'uniform vec3 uPhos, uWarm;',
  'void main(){',
  '  float life = max(vC.x, 0.0), strong = vC.y;',
  '  vec3 col = mix(uPhos, uWarm, strong);',
  '  vec3 hot = mix(col, vec3(1.0), 0.30 - 0.18 * strong);',
  '  vec3 c;',
  '  if (uCt.x < 0.5) {',
  '    float d = length(vQ), s = mix(0.0078, 0.0120, strong), ember = 0.16 * clamp((vC.x + 1.05) / 1.05, 0.0, 1.0);',
  '    float w = max(fwidth(d), 1e-5);',
  '    float dot_ = 1.0 - smoothstep(s - w * 0.5, s + w, d);',
  '    float k = d / (s * 2.2);',
  '    c = hot * dot_ * (life * mix(2.4, 2.5, strong) + ember) + col * exp(-k * k) * (life * mix(0.35, 0.32, strong) + ember * 0.4);',
  '    if (vC.z > 0.5) { float R = (1.0 - vC.x) * 0.26; float rg = 1.0 - smoothstep(0.5, 1.8, abs(d - R) / w); c += col * rg * 0.9 * max(1.0 - R / 0.125, 0.0); }',
  '  } else {',
  '    float x = abs(vQ.x), v = vQ.y * 0.5 + 0.5;',
  '    float core = exp(-x * x * 7.0);',
  '    float tip = smoothstep(0.93, 0.99, v);',
  '    c = col * core * (0.35 + 0.95 * v * v) * mix(1.0, 1.5, strong) + hot * core * tip * mix(1.8, 3.0, strong);',
  '    c *= life * (0.4 + 0.6 * life);',
  '  }',
  '  o = vec4(c * uCt.z, 0.0);',
  '}'
].join('\n');

// Marine snow drifting between the glass and the ground.
var VS_SNOW = [
  '#version 300 es',
  'layout(location = 4) in vec4 aS;',
  'uniform mat4 uViewProj;',
  GLSL_SONAR,
  'uniform vec4 uSn;',          // drift time, focal length in px, min px, unused
  'out vec3 vCol;',
  'void main(){',
  '  float r = sqrt(aS.x) * 0.97, a = aS.y * TAU + uSn.x * 0.03 * (0.4 + aS.w);',
  '  float y = -0.02 - fract(aS.z + uSn.x * 0.012 * (0.5 + aS.w)) * 0.34;',
  '  vec3 p = vec3(cos(a) * r, y, sin(a) * r);',
  '  p.x += sin(uSn.x * 0.4 + aS.w * 40.0) * 0.012;',
  '  gl_Position = uViewProj * vec4(p, 1.0);',
  '  float px = (0.0016 + 0.0030 * aS.w * aS.w) * uSn.y / gl_Position.w;',
  '  gl_PointSize = clamp(px, uSn.z, 7.0);',
  '  float b = behind(p.xz);',
  '  float tw = 0.5 + 0.5 * sin(uHit.w * (3.0 + aS.w * 9.0) + aS.w * 90.0);',
  '  float l = 0.10 + uMus.z * 1.3 * tw * tw + (exp(-b * 5.0) * 1.6 + exp(-b * 1.2) * 0.30) * uArm.w + pingAt(length(p), 0.07) * 1.3;',
  '  vCol = mix(uSea, mix(uPhos, vec3(1.0), 0.3), 0.35 + 0.5 * aS.w) * l * exp(y * 3.5) * min(px / uSn.z, 1.0);',
  '}'
].join('\n');
var FS_SNOW = [
  '#version 300 es',
  'precision highp float;',
  'in vec3 vCol; out vec4 o;',
  'void main(){ vec2 q = gl_PointCoord * 2.0 - 1.0; float d = dot(q, q); o = vec4(vCol * max(1.0 - d, 0.0), 0.0); }'
].join('\n');

// Text from one glyph atlas: numerals lying on the bezel, and the readout.
var GLYPHS = '0123456789BRGCONTASLWHI ';
var VS_TEXT = [
  '#version 300 es',
  'layout(location = 4) in vec4 aT;',        // x, y (or z), glyph, brightness
  'uniform mat4 uViewProj;',
  'uniform vec4 uTx;',                       // glyph width, height, 1 = on the table, table y
  'uniform float uN;',
  'out vec2 vUv; out float vB;',
  'void main(){',
  '  int k = gl_VertexID % 6;',
  '  vec2 q = vec2((k == 1 || k == 2 || k == 4) ? 1.0 : 0.0, (k == 2 || k == 4 || k == 5) ? 1.0 : 0.0);',
  '  vUv = vec2((aT.z + q.x) / uN, 1.0 - q.y); vB = aT.w;',
  '  gl_Position = uTx.z > 0.5 ? uViewProj * vec4(aT.x + q.x * uTx.x, uTx.w, aT.y - (q.y - 0.5) * uTx.y, 1.0)',
  '                            : vec4(aT.xy + q * uTx.xy, 0.0, 1.0);',
  '}'
].join('\n');
var FS_TEXT = [
  '#version 300 es',
  'precision highp float;',
  'in vec2 vUv; in float vB; out vec4 o;',
  'uniform sampler2D uAtlas;',
  'uniform vec4 uCol;',                      // rgb, 1 = write to an opaque sRGB target
  'void main(){',
  '  float a = texture(uAtlas, vUv).r;',
  '  if (uCol.w > 0.5) o = vec4(pow(uCol.rgb, vec3(1.0 / 2.2)), 1.0) * (a * vB); else o = vec4(uCol.rgb * a * vB, 0.0);',
  '}'
].join('\n');

// ════════════════════════════════════════════════════════════════════════════
// THE WEBGL2 FRAME
// ════════════════════════════════════════════════════════════════════════════
var SNOW = 1800, STRIPS = 96;
var Q_MSAA = [4, 4, 2, 2, 0], Q_SNOW = [1, 0.8, 0.5, 0.3, 0];
var G = null, glFailed = false, builtGen = -1;
var cam = camNew(26, 0.3, 60), gov = govNew({ budgetMs: 9 });
var POST = { exposure: 1.0, bloom: 0.62, threshold: 0.95, knee: 0.6, radius: 1.0, vignette: 0.30, grain: 0.028, aberration: 0, saturation: 1.05, time: 0 };
var mId = m4(), mSub = m4(), mKnob = m4();
var cPhos = new Float32Array(3), cSea = new Float32Array(3), cWarm = new Float32Array(3), cDark = new Float32Array(3), cTmp = new Float32Array(3);
var warmReady = false;
var knobs = new Float32Array(24);
var view = { aspect: 0, pitch: 0, dist: 5, shift: 0, tall: 0 };

function glyphAtlas() {
  var n = GLYPHS.length, cw = 48, ch = 80, c = document.createElement('canvas');
  c.width = cw * n; c.height = ch;
  var x = c.getContext('2d');
  x.fillStyle = '#000'; x.fillRect(0, 0, c.width, ch);
  x.fillStyle = '#fff'; x.textAlign = 'center'; x.textBaseline = 'middle';
  x.font = '600 66px "JetBrains Mono", ui-monospace, Consolas, monospace';
  for (var i = 0; i < n; i++) x.fillText(GLYPHS.charAt(i), cw * (i + 0.5), ch * 0.54);
  var t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, c);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}

function quads(data, dynamic) {      // attribute-less quads with one vec4 per instance
  var vao = gl.createVertexArray(), b = gl.createBuffer();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, b);
  gl.bufferData(gl.ARRAY_BUFFER, data, dynamic ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
  gl.enableVertexAttribArray(4);
  gl.vertexAttribPointer(4, 4, gl.FLOAT, false, 0, 0);
  return { vao: vao, buf: b };
}

// Bezel numerals 000..330, upright to the viewer, and the two meter labels.
var decal = new Float32Array(4 * 48), decals = 0;
var readout = new Float32Array(4 * 24);
function putText(out, at, str, x, y, adv, bright) {
  for (var i = 0; i < str.length; i++) {
    out[at * 4] = x + i * adv; out[at * 4 + 1] = y; out[at * 4 + 2] = GLYPHS.indexOf(str.charAt(i)); out[at * 4 + 3] = bright; at++;
  }
  return at;
}
var DW = 0.034;
function layDecals(tall) {
  var n = 0, i;
  for (i = 0; i < 12; i++) {
    var a = i * TAU / 12, s = String(i * 30); while (s.length < 3) s = '0' + s;
    n = putText(decal, n, s, Math.cos(a) * 1.158 - DW * 1.5, Math.sin(a) * 1.146, DW, 1);
  }
  // Small labels at the start of each arc meter.
  var lx = tall ? -0.95 : -1.03, lz = tall ? 1.04 : 0.97;
  n = putText(decal, n, 'LOW', lx - DW * 1.5, lz, DW, 0.6);
  n = putText(decal, n, 'HIGH', (tall ? lx : -lx) - DW * 2, tall ? -lz : lz, DW, 0.6);
  decals = n;
}

function buildGL() {
  var g = {}, i;
  postInit({ samples: 4, levels: 5 });
  g.pBed = glProgram(VS_WORLD, FS_SEABED, 'seabed');
  g.pSub = glProgram(VS_WORLD, FS_SUB, 'submarine');
  g.pMetal = glProgram(VS_WORLD, FS_METAL, 'metal');
  g.pLamp = glProgram(VS_LAMP, FS_LAMP, 'lamps');
  g.pGlass = glProgram(VS_WORLD, FS_GLASS, 'glass');
  g.pBlade = glProgram(VS_BLADE, FS_BLADE, 'blade');
  g.pContact = glProgram(VS_CONTACT, FS_CONTACT, 'contacts');
  g.pSnow = glProgram(VS_SNOW, FS_SNOW, 'snow');
  g.pText = glProgram(VS_TEXT, FS_TEXT, 'text');
  g.bed = glMesh(seabedMesh());
  g.sub = glMesh(submarineMesh());
  g.bezel = glMesh(bezelMesh());
  g.lamp = glMesh(lampMesh());
  g.knob = glMesh(knobMesh());
  g.glass = glMesh(meshLathe([1.0, 0, 0.5, 0, 0, 0], 180));
  g.deck = glMesh(meshLathe([14, -0.012, 3, -0.012, 1.7, -0.012, 1.2, -0.012], 96));
  g.contacts = quads(C.data, true);
  g.decal = quads(decal, true);
  g.readout = quads(readout, true);
  var snow = new Float32Array(SNOW * 4), rnd = rngNew(0x2545f491);
  for (i = 0; i < snow.length; i++) snow[i] = rnd();
  g.snow = quads(snow, false);
  gl.bindVertexArray(null);
  g.atlas = glyphAtlas();
  return g;
}

// The camera. Wide strips look across the table, tall tiles look down on it.
// The distance and a vertical lens shift are solved so the whole instrument
// fits the tile at any shape.
var FITP = [];
for (var fi = 0; fi < 24; fi++) FITP.push(Math.cos(fi / 24 * TAU), Math.sin(fi / 24 * TAU));
var pt = new Float32Array(3), ext = { x: 0, lo: 0, hi: 0 };
function measure(aspect, pitch, dist) {
  camOrbit(cam, 0, pitch, dist);
  camUpdate(cam, aspect);
  ext.x = 0; ext.lo = 9; ext.hi = -9;
  var wide = 1 - view.tall, i;
  for (i = 0; i < 24; i++) {
    m4Point(pt, cam.viewProj, FITP[i * 2] * 1.25, 0.05, FITP[i * 2 + 1] * 1.25);
    ext.x = Math.max(ext.x, Math.abs(pt[0])); ext.lo = Math.min(ext.lo, pt[1]); ext.hi = Math.max(ext.hi, pt[1]);
  }
  m4Point(pt, cam.viewProj, 1.25 + 0.14 * wide, 0, 0.1); ext.x = Math.max(ext.x, Math.abs(pt[0]));
  m4Point(pt, cam.viewProj, 0, 0, 1.25 + 0.14 * view.tall); ext.lo = Math.min(ext.lo, pt[1]);
  m4Point(pt, cam.viewProj, 0, 0, -1.25 - 0.14 * view.tall); ext.hi = Math.max(ext.hi, pt[1]);
}
function solveView(aspect) {
  if (Math.abs(aspect - view.aspect) < 0.002) return;
  view.aspect = aspect;
  // Elevation: 25 degrees at 3:1, 47 at 16:9, 74 when tall.
  var la = Math.log(aspect), deg = la > 0.575 ? lerp(47, 25, smooth01((la - 0.575) / 0.524)) : lerp(74, 47, smooth01((la + 0.1) / 0.675));
  view.pitch = deg * Math.PI / 180;
  view.tall = aspect < 1 ? 1 : 0;
  layDecals(view.tall === 1);
  var lo = 2, hi = 30;
  for (var i = 0; i < 18; i++) {
    var mid = (lo + hi) / 2;
    measure(aspect, view.pitch, mid);
    if ((ext.hi - ext.lo) / 2 > 0.955 || ext.x > 0.965) lo = mid; else hi = mid;
  }
  measure(aspect, view.pitch, hi);
  view.dist = hi;
  view.shift = -(ext.hi + ext.lo) / 2;
}

function sonarUniforms(u) {
  gl.uniformMatrix4fv(u.uViewProj, false, cam.viewProj);
  gl.uniformMatrix4fv(u.uModel, false, mId);
  gl.uniform3fv(u.uCam, cam.eye);
  gl.uniform3fv(u.uPhos, cPhos);
  gl.uniform3fv(u.uSea, cSea);
  gl.uniform3fv(u.uWarm, cWarm);
  gl.uniform3fv(u.uDark, cDark);
  gl.uniform4f(u.uArm, arm.a, Math.cos(arm.a), Math.sin(arm.a), 0.85 + envMid.v * 0.8);
  gl.uniform4f(u.uMus, envBass.v, envMid.v, envTreble.v, envLevel.v);
  gl.uniform4f(u.uHit, S.thump, S.lamp, S.hat, S.time);
  gl.uniform4fv(u.uPing, pings);
}

// How differently coloured two colours are, brightness aside (0 = same hue).
function hueGap(a, b) {
  var la = a[0] + a[1] + a[2] + 1e-4, lb = b[0] + b[1] + b[2] + 1e-4;
  return Math.abs(a[0] / la - b[0] / lb) + Math.abs(a[1] / la - b[1] / lb) + Math.abs(a[2] / la - b[2] / lb);
}
function colours(f, dt) {
  colTheme(f.theme);
  cPhos.set(colT.accent); colLift(cPhos, 0.34);
  cSea.set(colT.accent2); colLift(cSea, 0.16); colCap(cSea, 0.40);
  // Strong contacts: the highlight, or accent2 when that is too close to the
  // phosphor, or plain white when the whole album is nearly one colour.
  var gh = hueGap(colT.highlight, cPhos), g2 = hueGap(colT.accent2, cPhos), src = Math.max(gh, g2) < 0.16 ? colWhite : gh > g2 ? colT.highlight : colT.accent2;
  colMix(cTmp, src, src, 0); colLift(cTmp, 0.42);
  v3Lerp(cWarm, cWarm, cTmp, warmReady ? expK(dt, 0.3) : 1); warmReady = true;
  colMix(cDark, colT.bg, colT.accent2, 0.02); colCap(cDark, 0.010); colLift(cDark, 0.004);
}

function drawGL(f, dt) {
  if (builtGen !== glGen) {
    try { G = buildGL(); builtGen = glGen; } catch (err) {
      if (gl.isContextLost()) return;   // lost while building: try again once it is back
      glFailed = true; G = null;
      if (typeof console !== 'undefined') console.error('sonar: WebGL set-up failed, using 2D. ' + (err && err.message));
      return;
    }
  }
  var u, i, q = gov.level, aspect = glW / glH;
  colours(f, dt);
  govBegin(gov);
  var scale = Math.min(1, 1440 / glH) * gov.scale;
  postSamples(Q_MSAA[q]);
  postResize(Math.round(glW * scale), Math.round(glH * scale));
  solveView(aspect);
  var sway = S.reduced ? 0 : 1;
  camOrbit(cam, Math.sin(S.time * 0.13) * 0.020 * sway, view.pitch + Math.sin(S.time * 0.17 + 1) * 0.008 * sway, view.dist);
  camUpdate(cam, aspect);
  // Vertical lens shift: slides the picture without tilting the table.
  cam.proj[9] -= view.shift;
  m4Mul(cam.viewProj, cam.proj, cam.view);
  audTexUpdate(f);
  glBindTex(0, audTex.spec); glBindTex(1, audTex.wave); glBindTex(2, G.atlas);

  postBegin();
  gl.disable(gl.BLEND); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.disable(gl.CULL_FACE);
  gl.clearColor(cDark[0] * 0.3, cDark[1] * 0.3, cDark[2] * 0.3, 1); gl.clearDepth(1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

  // 1. Metal: the bezel and the deck go first, so they hide what they cover.
  m4Point(pt, cam.viewProj, 1.6, 0, 0.14);
  var edge = 1.6 / Math.max(0.1, pt[0]) - 0.17, cx = Math.min(1.76, edge), knobN = view.tall ? (aspect < 0.86 ? 6 : 0) : edge > 1.55 ? 6 : 0;
  for (i = 0; i < 6; i++) {
    var left = i < 3, k = i % 3 - 1, val = left ? (k < 0 ? envBass.v : k > 0 ? envLevel.v : envMid.v) : (k < 0 ? envTreble.v : k > 0 ? envMid.v : envLevel.v);
    val = clamp01(val * 1.25);
    knobs[i * 4] = view.tall ? k * 0.36 + (left ? -0.44 : 0.44) : (left ? -1 : 1) * cx;
    knobs[i * 4 + 1] = view.tall ? (left ? -1 : 1) * 1.62 : k * 0.34 - 0.20;
    knobs[i * 4 + 2] = 2.356 + val * 4.712;
    knobs[i * 4 + 3] = val;
    if (knobN === 0) knobs[i * 4] = 40;
  }
  u = G.pMetal.u;
  gl.useProgram(G.pMetal.prog);
  sonarUniforms(u);
  gl.uniform1i(u.uSpec, 0);
  gl.uniform4fv(u.uKnob, knobs);
  gl.uniform2f(u.uMeter, clamp01(envBass.v * 1.35), clamp01(envTreble.v * 2.2));
  gl.uniform4f(u.uM, 0, 0, 0, 1);
  glDraw(G.bezel);
  gl.uniform4f(u.uM, 1, 0, 0, 1);
  for (i = 0; i < knobN; i++) { m4Translation(mKnob, knobs[i * 4], -0.012, knobs[i * 4 + 1]); gl.uniformMatrix4fv(u.uModel, false, mKnob); glDraw(G.knob); }
  gl.uniformMatrix4fv(u.uModel, false, mId);
  gl.uniform4f(u.uM, 2, 0, view.tall ? -Math.PI / 2 : 0, 1);
  glDraw(G.deck);
  u = G.pLamp.u;
  gl.useProgram(G.pLamp.prog);
  sonarUniforms(u);
  glDraw(G.lamp, 12);

  // 2. Under the glass.
  u = G.pBed.u;
  gl.useProgram(G.pBed.prog);
  sonarUniforms(u);
  gl.uniform1f(u.uSwell, S.drift);
  glDraw(G.bed);
  u = G.pSub.u;
  gl.useProgram(G.pSub.prog);
  sonarUniforms(u);
  m4Model(mSub, 0, -0.085 + Math.sin(S.time * 0.6) * 0.004, 0, Math.sin(S.time * 0.21) * 0.03, Math.sin(S.time * 0.43) * 0.05, Math.sin(S.time * 0.37) * 0.02, 1.06);
  gl.uniformMatrix4fv(u.uModel, false, mSub);
  glDraw(G.sub);

  // 3. Light in the water: snow, and the blade's lower half.
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.depthMask(false);
  var snowN = glH < 220 ? 0 : Math.round(SNOW * Q_SNOW[q]);
  if (snowN > 0) {
    u = G.pSnow.u;
    gl.useProgram(G.pSnow.prog);
    sonarUniforms(u);
    gl.uniform4f(u.uSn, S.time, post.scene.h * 0.5 / Math.tan(cam.fov / 2), 1.3, 0);
    gl.bindVertexArray(G.snow.vao);
    // one point per instance: the attribute has divisor 0
    gl.drawArrays(gl.POINTS, 0, snowN);
  }
  u = G.pBlade.u;
  gl.useProgram(G.pBlade.prog);
  sonarUniforms(u);
  gl.uniform1i(u.uWave, 1);
  gl.bindVertexArray(glEmptyVao());
  gl.uniform4f(u.uBl, STRIPS, 0, 0, 1);
  gl.drawArraysInstanced(gl.TRIANGLES, 0, STRIPS * 6, 1);

  // 4. The glass itself.
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  u = G.pGlass.u;
  gl.useProgram(G.pGlass.prog);
  sonarUniforms(u);
  gl.uniform1f(u.uRange, RANGE);
  glDraw(G.glass);

  // 5. Contacts, then the blade standing on the glass.
  gl.blendFunc(gl.ONE, gl.ONE);
  gl.bindBuffer(gl.ARRAY_BUFFER, G.contacts.buf);
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, C.data);
  u = G.pContact.u;
  gl.useProgram(G.pContact.prog);
  sonarUniforms(u);
  var gain = 0.8 + envLevel.v * 0.7, minHalf = view.dist * Math.tan(cam.fov / 2) / post.scene.h * 1.7;
  gl.uniform4f(u.uRight, cam.view[0], cam.view[4], cam.view[8], minHalf);
  gl.bindVertexArray(G.contacts.vao);
  gl.vertexAttribDivisor(4, 1);
  gl.uniform4f(u.uCt, 0, RANGE, gain, 0);
  gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, CMAX);
  gl.uniform4f(u.uCt, 1, RANGE, gain, 0);
  gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, CMAX);
  u = G.pBlade.u;
  gl.useProgram(G.pBlade.prog);
  gl.bindVertexArray(glEmptyVao());
  gl.uniform4f(u.uBl, STRIPS, 0.072 + envLevel.v * 0.03, 0.10, 0);
  gl.drawArraysInstanced(gl.TRIANGLES, 0, STRIPS * 6, 14);

  // 6. Bezel numerals.
  u = G.pText.u;
  gl.useProgram(G.pText.prog);
  gl.uniform1i(u.uAtlas, 2);
  gl.uniform1f(u.uN, GLYPHS.length);
  gl.uniformMatrix4fv(u.uViewProj, false, cam.viewProj);
  if (glH >= 200) {
    // Letters lie on the ring but are drawn taller at low angles, as road
    // markings are, so they still read.
    gl.disable(gl.DEPTH_TEST);
    gl.uniform4f(u.uTx, DW, Math.min(0.092, 0.057 / Math.sin(view.pitch)), 1, 0.040);
    gl.uniform4f(u.uCol, cPhos[0] * 0.95, cPhos[1] * 0.95, cPhos[2] * 0.95, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, G.decal.buf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, decal);
    gl.bindVertexArray(G.decal.vao);
    gl.vertexAttribDivisor(4, 1);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, decals);
  }
  gl.disable(gl.BLEND); gl.depthMask(true);
  gl.bindVertexArray(null);

  POST.time = S.time;
  postEnd(POST);
  drawReadout(f);
  govEnd(gov, dt);
}

// BRG nnn and CONTACTS n, drawn over the finished picture at full resolution.
function putNum(at, x, y, adv, n, digits) {
  var p = digits === 3 ? 100 : n >= 100 ? 100 : n >= 10 ? 10 : 1;
  for (; p >= 1; p = p / 10 | 0) {
    readout[at * 4] = x; readout[at * 4 + 1] = y; readout[at * 4 + 2] = (n / p | 0) % 10; readout[at * 4 + 3] = 1; at++; x += adv;
    if (p === 1) break;
  }
  return at;
}
function bearing() { return Math.floor(arm.a / TAU * 360 + 0.5) % 360; }
function drawReadout(f) {
  var k = f.dpr > 0 ? glW / Math.max(1, f.size.width) : 1;
  var ph = Math.round(Math.max(13, Math.min(26, f.size.height * 0.040)) * k), pw = Math.round(ph * 0.6);
  var w = pw / glW * 2, h = ph / glH * 2, x = -1 + ph * 0.8 / glW * 2, y = -1 + ph * 0.55 / glH * 2, n = 0;
  n = putText(readout, n, 'BRG', x, y, w, 0.55);
  n = putNum(n, x + w * 4, y, w, bearing(), 3);
  y += h * 1.05;
  n = putText(readout, n, 'CONTACTS', x, y, w, 0.55);
  n = putNum(n, x + w * 9, y, w, C.live, 0);
  var u = G.pText.u;
  gl.useProgram(G.pText.prog);
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  glBindTex(2, G.atlas);
  gl.uniform4f(u.uTx, w, h, 0, 0);
  colMix(cTmp, cPhos, colWhite, 0.2);
  gl.uniform4f(u.uCol, cTmp[0], cTmp[1], cTmp[2], 1);
  gl.bindBuffer(gl.ARRAY_BUFFER, G.readout.buf);
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, readout);
  gl.bindVertexArray(G.readout.vao);
  gl.vertexAttribDivisor(4, 1);
  gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, n);
  gl.bindVertexArray(null);
  gl.disable(gl.BLEND);
}

// ════════════════════════════════════════════════════════════════════════════
// CANVAS 2D FALLBACK: the same table, drawn flat at the same tilt
// ════════════════════════════════════════════════════════════════════════════
function draw2d(f, dt) {
  var ctx = fallbackCtx(f);
  if (!ctx) return;
  var w = f.size.width, h = f.size.height;
  if (!(w > 0 && h > 0)) return;
  var th = f.theme || {}, phos = th.accent || '#7c8cdc', warm = th.accent2 || '#dc7c8c';
  var tilt = Math.max(0.5, Math.min(1, 1.55 - 0.35 * w / h));
  var R = Math.min(w * 0.42, h * 0.415 / tilt), cx = w / 2, cy = h / 2, i, a, r;
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#04070a'; ctx.fillRect(0, 0, w, h);
  ctx.lineCap = 'butt';
  function ell(rad) { ctx.beginPath(); ctx.ellipse(cx, cy, rad, rad * tilt, 0, 0, TAU); }
  ctx.fillStyle = phos; ctx.globalAlpha = 0.05 + envBass.v * 0.05; ell(R); ctx.fill();
  ctx.strokeStyle = phos; ctx.lineWidth = 1;
  for (i = 1; i <= 4; i++) { ctx.globalAlpha = i === 4 ? 0.5 + envTreble.v * 0.4 : 0.26; ell(R * RANGE * i / 4); ctx.stroke(); }
  ctx.globalAlpha = 0.55; ctx.lineWidth = 2; ell(R * 1.16); ctx.stroke();
  // Ticks and the live bearing ring.
  for (i = 0; i < 96; i++) {
    a = (i + 0.5) / 96 * TAU;
    var e = audSpec[Math.min(63, i / 96 * 64 | 0)], ca = Math.cos(a), sa = Math.sin(a) * tilt;
    ctx.globalAlpha = 0.18 + 0.7 * e; ctx.lineWidth = Math.max(1, R * 0.03);
    ctx.beginPath(); ctx.moveTo(cx + ca * R * 1.01, cy + sa * R * 1.01); ctx.lineTo(cx + ca * R * (1.02 + 0.09 * e), cy + sa * R * (1.02 + 0.09 * e)); ctx.stroke();
  }
  for (i = 0; i < 12; i++) {
    a = i / 12 * TAU; ctx.globalAlpha = 0.6; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(cx + Math.cos(a) * R * 0.86, cy + Math.sin(a) * R * 0.86 * tilt); ctx.lineTo(cx + Math.cos(a) * R * RANGE, cy + Math.sin(a) * R * RANGE * tilt); ctx.stroke();
  }
  // The wake: 28 wedges, fading behind the arm.
  ctx.fillStyle = phos;
  for (i = 0; i < 28; i++) {
    a = arm.a - i * 0.035; r = R * RANGE;
    ctx.globalAlpha = 0.34 * (0.8 + envMid.v * 0.5) * Math.pow(1 - i / 28, 2.2);
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r * tilt); ctx.lineTo(cx + Math.cos(a - 0.037) * r, cy + Math.sin(a - 0.037) * r * tilt); ctx.closePath(); ctx.fill();
  }
  ctx.globalAlpha = 0.95; ctx.lineWidth = 1.8;
  ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(arm.a) * R * RANGE, cy + Math.sin(arm.a) * R * RANGE * tilt); ctx.stroke();
  // Pings.
  for (i = 0; i < 3; i++) {
    r = pings[i * 4];
    if (r < RANGE) { ctx.globalAlpha = pings[i * 4 + 1] * 0.6 * (1 - r); ctx.lineWidth = 1.5; ell(R * r); ctx.stroke(); }
  }
  // Contacts and their columns, oldest first.
  var up = Math.sqrt(1 - tilt * tilt * 0.8) * R * 0.2, d = C.data;
  for (i = 0; i < CMAX; i++) {
    var j = ((C.head + i) % CMAX) * CSTRIDE, life = d[j + 2];
    if (life <= 0) continue;
    var strong = d[j + 3] > 0.5, x = cx + Math.cos(d[j]) * d[j + 1] * R * RANGE, y = cy + Math.sin(d[j]) * d[j + 1] * R * RANGE * tilt;
    ctx.fillStyle = ctx.strokeStyle = strong ? warm : phos;
    ctx.globalAlpha = life * 0.35; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, y - up * life * (strong ? 1 : 0.55)); ctx.stroke();
    ctx.globalAlpha = life * (strong ? 0.95 : 0.65);
    ctx.beginPath(); ctx.arc(x, y, Math.max(1.4, R * (strong ? 0.012 : 0.008)), 0, TAU); ctx.fill();
  }
  // Lamps.
  ctx.fillStyle = warm;
  for (i = 0; i < 12; i++) {
    a = (i + 0.5) / 12 * TAU; ctx.globalAlpha = Math.min(1, 0.25 + S.lamp);
    ctx.beginPath(); ctx.arc(cx + Math.cos(a) * R * 1.16, cy + Math.sin(a) * R * 1.16 * tilt, Math.max(1.5, R * 0.012), 0, TAU); ctx.fill();
  }
  var fs = Math.max(10, Math.min(20, h * 0.035)), brg = String(bearing());
  while (brg.length < 3) brg = '0' + brg;
  ctx.font = fs + 'px "JetBrains Mono", ui-monospace, monospace';
  ctx.fillStyle = phos; ctx.globalAlpha = 0.85; ctx.textAlign = 'left';
  ctx.fillText('BRG ' + brg, 10, h - 12);
  ctx.fillText('CONTACTS ' + C.live, 10, h - 14 - fs * 1.2);
  ctx.globalAlpha = 1;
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
  draw2d(f, dt);
});
