// Vinyl 2.0 - a real turntable in a dim listening room, seen from across the
// shelf. The record keeps the last seconds of music etched in light.
//
// What you hear -> what you see:
//   waveform  cut into the record at the stylus as a glowing groove. It travels
//             round with the disc and winds outward, one ring per turn, so the
//             disc is a spiral recording of the last dozen seconds
//   bass      the light under the platter swells and washes over the deck
//   kick      that light punches, and a ring of it runs out across the plinth
//   mids      the bow-tie highlight on the grooves widens and takes on colour
//   treble    glints on the groove ridges
//   snare     the stylus lamp flashes and the headshell gives a tiny jolt
//   hats      the strobe lamp picks out the dots on the platter's rim
//   spectrum  light rising between the wall slats (bass left, treble right),
//             the meter in the display, and which grooves shine the most
//   level     the warmth and strength of the lamp over the deck
//   playback  the arm lifts, swings in, lowers and tracks inward as the song
//             goes on; on pause it parks and the platter coasts to a stop.
//             playback == null counts as playing
//
// Blocks between "//// KIT:name" lines come from docs/viz-kit/kit.js (unused
// mesh builders and the simulated particles left out). The bundle's own code
// starts at "VINYL". Without WebGL2 a top-down Canvas 2D deck is drawn instead.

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

// Ring of radius R (in the XZ plane) with a tube of radius r.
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

// A tube swept along a 3D path [x0, y0, z0, x1, ...]: cables, tone arms, neon
// signs, vines, pipes, knots. radius may be a number or function(t 0..1).
// The cross-section is carried along with parallel transport, so it does not
// twist at bends. closed: true joins the last point back to the first.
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

// ════════════════════════════════════════════════════════════════════════════
// VINYL
// One unit is 10 cm. The deck's centre is the world origin, y = 0 is the shelf,
// +z is toward the viewer.
// ════════════════════════════════════════════════════════════════════════════

// ── The deck's geometry, shared by the models, the shaders and the arm ──────
var PX = -0.5, PZ = 0;                       // spindle
var REC_R = 1.5, REC_Y = 0.905;              // record radius and playing surface
var PLINTH_TOP = 0.58;
var ARM_X = 1.43, ARM_Z = -0.83, ARM_Y = 1.135, ARM_L = 2.28;   // tonearm pivot, stylus reach
var LAMP_X = -1.78, LAMP_Z = 1.2;            // strobe lamp
var R_START = 1.38, R_END = 0.68, R_REST = 2.05;
var RING_GAP = 0.086;                        // distance between two turns of etched sound
var WALL_Z = -3.7;
var ARM_D = Math.hypot(PX - ARM_X, PZ - ARM_Z), ARM_PHI0 = Math.atan2(PZ - ARM_Z, PX - ARM_X);
// Arm heading (angle in the xz plane) that puts the stylus at radius r.
function armPhi(r) {
  return ARM_PHI0 - Math.acos((ARM_D * ARM_D + ARM_L * ARM_L - r * r) / (2 * ARM_D * ARM_L));
}
function armRadius(phi) {
  return Math.sqrt(Math.max(0, ARM_D * ARM_D + ARM_L * ARM_L - 2 * ARM_D * ARM_L * Math.cos(ARM_PHI0 - phi)));
}

// ── State shared by both renderers ──────────────────────────────────────────
var HN = 512, HR = 16, HTOT = HN * HR;       // etched sound: slots per turn, turns kept
var hist = new Uint8Array(HTOT * 4);
var S = {
  time: 0, turn: 0, speed: 1, playing: true, inited: false,
  phi: armPhi(1.05), lift: 0, prog: 0.4, histFrom: 0, histTo: -1,
  camT: 0, strobe: 0, waveAt: 0, reduced: false, mean: 0, peak: 0.25
};
var waveR = new Float32Array(4), waveS = new Float32Array(4);
var envBass = envNew(0.03, 0.30), envMid = envNew(0.06, 0.40), envTreble = envNew(0.02, 0.18), envLevel = envNew(0.15, 0.8);
var kick = beatNew(0.26), snare = beatNew(0.28), hat = beatNew(0.12, 0.06), idle = idleNew();
var jolt = springNew(9, 0.35);

function etch(k, amp, low, high) {
  var i = (k % HTOT) * 4;
  hist[i] = amp > 1 ? 255 : amp * 255;
  hist[i + 1] = low > 1 ? 255 : low * 255;
  hist[i + 2] = high > 1 ? 255 : high * 255;
  hist[i + 3] = 255;
}

function stepAudio(f, dt) {
  var b = f.bands || {}, o = f.onset || {}, i, pb = f.playback;
  S.reduced = f.reducedMotion === true;
  S.playing = pb ? pb.playing !== false : true;
  envStep(envBass, b.bass, dt); envStep(envMid, b.mid, dt); envStep(envTreble, b.treble, dt); envStep(envLevel, f.level, dt);
  beatStep(kick, o.kick, dt, 0.2); beatStep(snare, o.snare, dt, 0.13); beatStep(hat, o.hat, dt, 0.12);
  idleStep(idle, f.level || 0, dt);
  audSpectrum(f, dt, 0.025, 0.22);
  var m = 0; for (i = 0; i < 64; i++) m += audSpec[i]; S.mean = m / 64;
  S.time += dt;
  S.camT += dt * (S.reduced ? 0.25 : 1);

  // Rings of light running out from under the platter.
  if (kick.hit && S.playing && !S.reduced) { S.waveAt = (S.waveAt + 1) & 3; waveR[S.waveAt] = 1.5; waveS[S.waveAt] = Math.min(1, 0.35 + kick.strength); }
  for (i = 0; i < 4; i++) { waveR[i] += dt * 3.4; waveS[i] *= Math.exp(-dt / 0.24); }
  if (snare.hit && !S.reduced) springKick(jolt, 0.008 * snare.strength);
  springStep(jolt, 0, dt);

  // The arm. A known position tracks the song; otherwise it sits mid-record.
  var goal = 0.4 + 0.06 * Math.sin(S.time * 0.02);
  if (pb && pb.duration > 0 && pb.position >= 0) goal = clamp01(pb.position / pb.duration);
  var phiGoal = S.playing ? armPhi(lerp(R_START, R_END, goal)) : armPhi(R_REST);
  if (!S.inited) { S.inited = true; S.phi = phiGoal; S.speed = S.playing ? 1 : 0; }
  var d = phiGoal - S.phi, far = Math.abs(d) > 0.02;
  S.lift += ((far ? 1 : 0) - S.lift) * expK(dt, far ? 0.16 : 0.3);
  if (!far) S.phi += d * expK(dt, 0.5);
  else if (S.lift > 0.75) {
    var mv = d * expK(dt, 0.45), cap = 0.55 * dt;
    S.phi += mv > cap ? cap : mv < -cap ? -cap : mv;
  }

  // The platter: 33 1/3 rpm, easing up to speed and coasting to a stop.
  S.speed += ((S.playing ? 1 : 0) - S.speed) * expK(dt, S.playing ? 0.35 : 0.7);
  if (!S.playing && S.speed < 0.002) S.speed = 0;
  var from = Math.floor(S.turn * HN);
  S.turn += dt * S.speed * (200 / 360) * (S.reduced ? 0.5 : 1);
  var to = Math.floor(S.turn * HN), n = Math.min(to - from, HN);
  // Cut this frame's sound into the slots that passed under the stylus. The
  // peak follower keeps quiet masters as legible as loud ones, within reason.
  var w = f.waveform, wl = w ? w.length : 0, down = S.playing && S.lift < 0.2, fr = 0;
  if (wl) for (i = 0; i < wl; i += 4) { var av = Math.abs(w[i] - 128) / 128; if (av > fr) fr = av; }
  S.peak += (Math.max(fr, 0.22) - S.peak) * expK(dt, fr > S.peak ? 0.1 : 4);
  var lvl = clamp01(envLevel.v * 1.5);
  for (var k = 0; k < n; k++) {
    var amp = 0;
    if (down && wl) {
      var a0 = (k * wl / n) | 0, a1 = Math.min(wl, a0 + Math.max(8, (wl / n) | 0));
      for (i = a0; i < a1; i += 2) { var v = Math.abs(w[i] - 128) / 128; if (v > amp) amp = v; }
      amp = (amp / S.peak) * (0.25 + 0.75 * lvl) * clamp01(envLevel.v * 14);
    }
    etch(from + 1 + k, amp, down ? clamp01(kick.pulse * 1.5) : 0, down ? clamp01(envTreble.v * 1.6 + hat.pulse) : 0);
  }
  S.histFrom = from + 1; S.histTo = from + n;
  if (S.turn >= HR) S.turn -= HR;
  S.strobe = (S.strobe + dt * 0.12) % 1;
}

// ── Models ──────────────────────────────────────────────────────────────────
// Every part carries (material, front-face flag) in the kit's third attribute.
var MAT = { PLINTH: 0, ALU: 1, DARK: 2, RUBBER: 3, ACCENT: 4, PLATTER: 5, SLEEVE: 6, DISPLAY: 7, LED: 8, LAMP: 9, CHROME: 10, STAND: 11, POWER: 12 };
function tag(mesh, mat) {
  var n = mesh.pos.length / 3; mesh.bary = new Float32Array(n * 3);
  for (var i = 0; i < n; i++) { mesh.bary[i * 3] = mat; mesh.bary[i * 3 + 1] = mesh.nrm[i * 3 + 2] > 0.9 ? 1 : 0; }
  return mesh;
}
function join(list) {
  var P = [], N = [], U = [], B = [], I = [], base = 0;
  for (var m = 0; m < list.length; m++) {
    var s = list[m], n = s.pos.length / 3, i;
    for (i = 0; i < n * 3; i++) { P.push(s.pos[i]); N.push(s.nrm[i]); B.push(s.bary[i]); }
    for (i = 0; i < n * 2; i++) U.push(s.uv ? s.uv[i] : 0);
    for (i = 0; i < s.idx.length; i++) I.push(s.idx[i] + base);
    base += n;
  }
  var o = meshMake(P, N, U, I); o.bary = new Float32Array(B); return o;
}
function at(mesh, x, y, z, yaw, pitch, roll) { return meshTransform(mesh, m4Model(m4(), x, y, z, yaw || 0, pitch || 0, roll || 0, 1)); }

// A box with rounded corners (seen from above) and rounded top and bottom edges.
function roundPlate(w, d, h, corner, bevel) {
  var P = [], N = [], U = [], I = [], prof = [], i, j, k, CS = 8, BS = 5, ring = (CS + 1) * 4;
  prof.push([corner * 0.999, -h / 2, 0, -1]);                       // bottom cap edge
  for (i = 0; i <= BS; i++) { var a = i / BS * Math.PI / 2; prof.push([bevel * (1 - Math.sin(a)), -h / 2 + bevel * (1 - Math.cos(a)), Math.sin(a), -Math.cos(a)]); }
  for (i = 0; i <= BS; i++) { a = i / BS * Math.PI / 2; prof.push([bevel * (1 - Math.cos(a)), h / 2 - bevel * (1 - Math.sin(a)), Math.cos(a), Math.sin(a)]); }
  prof.push([corner * 0.999, h / 2, 0, 1]);
  for (i = 0; i < prof.length; i++) for (k = 0; k < 4; k++) for (j = 0; j <= CS; j++) {
    var t = (k + j / CS) * Math.PI / 2, c = Math.cos(t), s = Math.sin(t), r = corner - prof[i][0];
    var cx = (k === 0 || k === 3 ? 1 : -1) * (w / 2 - corner), cz = (k < 2 ? 1 : -1) * (d / 2 - corner);
    P.push(cx + c * r, prof[i][1], cz + s * r); N.push(c * prof[i][2], prof[i][3], s * prof[i][2]); U.push(0, 0);
  }
  for (i = 0; i < prof.length - 1; i++) for (j = 0; j < ring; j++) {
    var p = i * ring + j, q = i * ring + (j + 1) % ring;
    I.push(p, p + ring, q, q, p + ring, q + ring);
  }
  for (k = 0; k < 2; k++) {                                          // caps
    var b = k * (prof.length - 1) * ring, ctr = P.length / 3;
    P.push(0, k ? h / 2 : -h / 2, 0); N.push(0, k ? 1 : -1, 0); U.push(0, 0);
    for (j = 0; j < ring; j++) I.push(ctr, b + j, b + (j + 1) % ring);
  }
  return meshFixWinding(meshMake(P, N, U, I));
}
// Rod between two points.
function rod(x0, y0, z0, x1, y1, z1, r, segs) { return meshTube([x0, y0, z0, x1, y1, z1], r, segs || 10); }
// Lathe laid along the local x axis (profile listed from -x to +x).
function latheX(prof, segs) { return meshTransform(meshLathe(prof, segs), m4Rotation(m4(), 0, 0, 1, -Math.PI / 2)); }

function deckMesh() {
  var L = [], i, k;
  L.push(tag(at(roundPlate(4.5, 3.5, 0.42, 0.2, 0.05), 0, 0.37, 0), MAT.PLINTH));
  L.push(tag(at(roundPlate(4.42, 3.42, 0.03, 0.18, 0.008), 0, 0.335, 0), MAT.ALU));  // hidden core
  for (i = -1; i <= 1; i += 2) for (k = -1; k <= 1; k += 2) {
    L.push(tag(at(meshLathe([0, 0, 0.2, 0, 0.22, 0.02, 0.22, 0.07, 0.22, 0.07, 0.15, 0.09, 0.15, 0.17], 28), i * 1.85, 0, k * 1.38), MAT.DARK));
  }
  // Platter: sub-platter shadow gap, machined rim, rubber mat.
  L.push(tag(at(meshLathe([1.2, 0.58, 1.2, 0.64, 1.2, 0.64, 1.5, 0.645, 1.535, 0.66, 1.545, 0.675, 1.545, 0.675, 1.545, 0.835, 1.545, 0.835, 1.535, 0.85, 1.52, 0.856, 1.48, 0.857, 1.48, 0.857, 1.47, 0.875, 0, 0.875], 144), PX, 0, PZ), MAT.PLATTER));
  // Arm base: a stepped tower with a gimbal collar.
  L.push(tag(at(meshLathe([0.42, 0.58, 0.42, 0.61, 0.42, 0.61, 0.405, 0.625, 0.34, 0.625, 0.34, 0.625, 0.34, 0.74, 0.34, 0.74, 0.325, 0.755, 0.2, 0.755, 0.2, 0.755, 0.2, 0.9, 0.2, 0.9, 0.19, 0.91, 0.1, 0.91, 0.1, 0.91, 0.1, 0.98, 0, 0.98], 48), ARM_X, 0, ARM_Z), MAT.DARK));
  L.push(tag(at(meshTorus(0.342, 0.012, 56, 8), ARM_X, 0.68, ARM_Z), MAT.CHROME));
  L.push(tag(at(meshTorus(0.202, 0.010, 48, 8), ARM_X, 0.89, ARM_Z), MAT.CHROME));
  // Arm rest: a post with an open cradle, placed under the parked arm.
  var ph = armPhi(R_REST), c = Math.cos(ph), s = Math.sin(ph), ax = 1.02, az = -0.105;
  var rx = ARM_X + ax * c - az * s, rz = ARM_Z + ax * s + az * c;
  L.push(tag(at(meshLathe([0.07, 0.58, 0.07, 0.6, 0.07, 0.6, 0.035, 0.62, 0.028, 0.66, 0.028, 1.06, 0.028, 1.06, 0, 1.06], 20), rx, 0, rz), MAT.ALU));
  var cr = []; for (i = 0; i <= 10; i++) { var a = Math.PI * (1.08 + 0.84 * i / 10); cr.push(Math.cos(a) * 0.07 * s, 1.137 + Math.sin(a) * 0.07, -Math.cos(a) * 0.07 * c); }
  L.push(tag(at(meshTube(cr, 0.014, 8), rx, 0, rz), MAT.RUBBER));
  // Cue lever.
  L.push(tag(at(meshLathe([0.06, 0.58, 0.06, 0.7, 0.05, 0.72, 0, 0.72], 20), 1.93, 0, -0.5), MAT.DARK));
  L.push(tag(rod(1.93, 0.70, -0.5, 1.97, 0.78, -0.16, 0.014), MAT.CHROME));
  L.push(tag(at(meshUVSphere(0.03, 14, 10), 1.97, 0.78, -0.15), MAT.CHROME));
  // Pitch slider: slot, scale marks, metal knob.
  L.push(tag(at(roundPlate(0.2, 1.3, 0.016, 0.05, 0.006), 1.93, 0.584, 0.85), MAT.DARK));
  L.push(tag(at(roundPlate(0.035, 1.12, 0.01, 0.016, 0.004), 1.93, 0.594, 0.85), MAT.RUBBER));
  for (i = 0; i <= 10; i++) L.push(tag(at(meshBox(i % 5 ? 0.04 : 0.07, 0.004, 0.008), 1.79 - (i % 5 ? 0 : 0.012), 0.582, 0.32 + i * 0.106), MAT.ALU));
  L.push(tag(at(roundPlate(0.17, 0.11, 0.07, 0.02, 0.012), 1.93, 0.63, 0.78), MAT.ALU));
  L.push(tag(at(meshBox(0.17, 0.003, 0.010), 1.93, 0.667, 0.78), MAT.LED));
  // Start button with a lit collar, a second small key, and the strobe lamp.
  L.push(tag(at(meshLathe([0.17, 0.58, 0.17, 0.6, 0.17, 0.6, 0.15, 0.61, 0.13, 0.61], 40), -1.98, 0, 1.52), MAT.CHROME));
  L.push(tag(at(meshLathe([0.13, 0.58, 0.13, 0.63, 0.12, 0.645, 0.1, 0.648, 0, 0.64], 36), -1.98, 0, 1.52), MAT.PLINTH));
  L.push(tag(at(meshTorus(0.138, 0.007, 44, 6), -1.98, 0.612, 1.52), MAT.POWER));
  L.push(tag(at(meshLathe([0.1, 0.58, 0.1, 0.8, 0.1, 0.8, 0.09, 0.82, 0.03, 0.83, 0, 0.83], 32), LAMP_X, 0, LAMP_Z), MAT.ALU));
  var ld = Math.atan2(PX - LAMP_X, PZ - LAMP_Z);
  L.push(tag(at(meshBox(0.1, 0.07, 0.03), LAMP_X + Math.sin(ld) * 0.09, 0.745, LAMP_Z + Math.cos(ld) * 0.09, ld), MAT.LAMP));
  // 45 rpm adapter resting in the back corner.
  L.push(tag(at(meshLathe([0.2, 0.58, 0.2, 0.62, 0.2, 0.62, 0.19, 0.635, 0.12, 0.64, 0.1, 0.68, 0.04, 0.70, 0.04, 0.70, 0.035, 0.67, 0, 0.67], 40), -1.92, 0, -1.42), MAT.CHROME));
  // Spindle.
  L.push(tag(at(meshLathe([0.034, 0.87, 0.034, 1.0, 0.03, 1.02, 0.016, 1.035, 0, 1.038], 18), PX, 0, PZ), MAT.CHROME));
  return join(L);
}

// Everything that swings: local x runs from the pivot to the stylus, z is the
// side facing the spindle, y = 0 is the tube's axis.
function armMesh() {
  var L = [], pts = [[-0.12, 0], [0.1, 0], [0.45, -0.005], [0.8, -0.05], [1.12, -0.135], [1.4, -0.215], [1.62, -0.232], [1.76, -0.205], [1.89, -0.157]];
  var path = [], i, j;
  for (i = 0; i < pts.length - 1; i++) {                             // Catmull-Rom
    var p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
    for (j = 0; j < 8; j++) {
      var t = j / 8, t2 = t * t, t3 = t2 * t;
      path.push(0.5 * (2 * p1[0] + (p2[0] - p0[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (3 * p1[0] - p0[0] - 3 * p2[0] + p3[0]) * t3), 0,
                0.5 * (2 * p1[1] + (p2[1] - p0[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (3 * p1[1] - p0[1] - 3 * p2[1] + p3[1]) * t3));
    }
  }
  path.push(1.89, 0, -0.157);
  L.push(tag(meshTube(path, 0.036, 18), MAT.CHROME));
  // Bearing: a gimbal ring round the tube, a cross axle, a centre block.
  L.push(tag(at(meshTorus(0.155, 0.022, 48, 12), 0, 0, 0, 0, 0, Math.PI / 2), MAT.ALU));
  L.push(tag(rod(0, 0, -0.19, 0, 0, 0.19, 0.022, 14), MAT.CHROME));
  L.push(tag(at(meshCylinder(0.045, 0.045, 0.03, 20, true), 0, 0, 0.185, 0, Math.PI / 2, 0), MAT.ACCENT));
  L.push(tag(latheX([0, -0.12, 0.06, -0.12, 0.066, -0.11, 0.066, 0.11, 0.06, 0.12, 0, 0.12], 28), MAT.DARK));
  L.push(tag(rod(0, -0.16, 0, 0, 0.0, 0, 0.05, 16), MAT.ALU));
  // Counterweight on a rear stub: turned rings, an accent band and a dial.
  L.push(tag(rod(-0.1, 0, 0, -0.78, 0, 0, 0.03, 14), MAT.CHROME));
  var cw = [0, -0.70, 0.13, -0.70, 0.165, -0.685, 0.175, -0.665];
  for (i = 0; i < 9; i++) { var x = -0.655 + i * 0.026; cw.push(0.175, x, 0.175, x, 0.175, x + 0.014, 0.175, x + 0.014, 0.163, x + 0.018, 0.163, x + 0.022); }
  cw.push(0.175, -0.415, 0.175, -0.40, 0.16, -0.385, 0, -0.385);
  L.push(tag(latheX(cw, 44), MAT.DARK));
  L.push(tag(latheX([0.14, -0.385, 0.178, -0.38, 0.178, -0.38, 0.178, -0.355, 0.178, -0.355, 0.165, -0.345, 0, -0.345], 44), MAT.ACCENT));
  // Headshell, cartridge, cantilever and stylus, along the offset heading.
  var hd = 0.384, H = [];
  H.push(tag(latheX([0, -0.41, 0.046, -0.41, 0.05, -0.40, 0.05, -0.32, 0.044, -0.31, 0, -0.31], 22), MAT.ALU));
  var sh = meshExtrude([-0.32, -0.05, -0.24, -0.095, 0.05, -0.105, 0.09, -0.075, 0.1, 0, 0.09, 0.075, 0.05, 0.105, -0.24, 0.095, -0.32, 0.05], 0.026);
  H.push(tag(at(sh, 0, 0, 0, 0, -Math.PI / 2, 0), MAT.DARK));
  H.push(tag(at(roundPlate(0.26, 0.17, 0.1, 0.02, 0.012), -0.07, -0.07, 0), MAT.ACCENT));
  H.push(tag(at(roundPlate(0.17, 0.13, 0.06, 0.02, 0.010), -0.02, -0.145, 0), MAT.RUBBER));
  H.push(tag(at(meshBox(0.012, 0.03, 0.02), 0.066, -0.14, 0), MAT.LED));
  H.push(tag(rod(-0.06, -0.165, 0, 0.0, -0.222, 0, 0.008, 6), MAT.CHROME));
  H.push(tag(at(meshUVSphere(0.013, 10, 8), 0, -0.222, 0), MAT.LED));
  H.push(tag(meshTube([0.03, 0, -0.10, 0.05, 0.01, -0.17, 0.07, 0.03, -0.23, 0.09, 0.065, -0.27], 0.011, 8), MAT.CHROME));
  for (i = -1; i <= 1; i += 2) H.push(tag(at(meshCylinder(0.017, 0.017, 0.02, 12, true), -0.07, 0.02, i * 0.055), MAT.CHROME));
  var all = join(H); meshTransform(all, m4Model(m4(), ARM_L, 0, 0, -hd, 0, 0, 1));
  L.push(all);
  return join(L);
}

// The cover on a lit "now playing" stand. Origin: middle of the stand's foot.
var SLEEVE = 2.35;
function standMesh() {
  var L = [];
  L.push(tag(at(roundPlate(2.7, 0.72, 0.5, 0.09, 0.03), 0, 0.31, 0), MAT.STAND));
  L.push(tag(at(roundPlate(2.5, 0.56, 0.06, 0.06, 0.01), 0, 0.03, 0), MAT.RUBBER));
  L.push(tag(at(meshBox(2.46, 0.38, 0.012), 0, 0.31, 0.358), MAT.DISPLAY));
  L.push(tag(at(meshBox(2.5, 0.02, 0.10), 0, 0.555, 0.0), MAT.RUBBER));
  L.push(tag(at(meshBox(SLEEVE, SLEEVE, 0.05), 0, 0.54 + SLEEVE / 2 * Math.cos(0.12), -SLEEVE / 2 * Math.sin(0.12) + 0.02, 0, -0.12, 0), MAT.SLEEVE));
  return join(L);
}

// ── Shaders ─────────────────────────────────────────────────────────────────
var GLSL_SCENE = [
  'precision highp float;',
  'precision highp sampler2DShadow;',
  'uniform vec3 uCamPos, uKeyPos, uKeyCol, uRimDir, uRimCol, uRingCol, uAmb, uAccent, uAccent2, uHot, uTint;',
  'uniform vec4 uWaveR, uWaveS;',
  'uniform mat4 uShadowVP;',
  'uniform sampler2DShadow uShadow;',
  'const vec2 SPIN = vec2(' + PX.toFixed(2) + ', ' + PZ.toFixed(2) + ');',
  GLSL_LIGHT,
  // Soft shadow of the lamp over the deck: 12 hardware-filtered taps.
  'float keyShadow(vec3 p, vec3 N){',
  '  vec4 s = uShadowVP * vec4(p + N * 0.02, 1.0);',
  '  vec3 q = s.xyz * 0.5 + 0.5;',
  '  if (q.x < 0.0 || q.y < 0.0 || q.x > 1.0 || q.y > 1.0) return 1.0;',
  '  float sum = 0.0;',
  '  for (int j = 0; j < 3; j++) for (int i = 0; i < 4; i++)',
  '    sum += texture(uShadow, vec3(q.xy + (vec2(float(i) - 1.5, float(j) - 1.0) + vec2(float(j & 1) * 0.5, 0.0)) * 0.0021, q.z - 0.0012));',
  '  return sum / 12.0;',
  '}',
  // The lamp's pool of light: strongest on the deck, falling off into the room.
  'float pool(vec3 p){ vec2 d = (p.xz - vec2(0.7, -0.2)) * vec2(0.19, 0.27); return 0.05 + 0.95 * exp(-dot(d, d) * 1.25); }',
  // Light leaking from under the platter: the nearest point of a glowing circle.
  'vec3 ringLight(vec3 p, vec3 N){',
  '  vec2 d = p.xz - SPIN; float r = max(length(d), 1e-3);',
  '  vec3 l = vec3(SPIN.x + d.x / r * 1.5, 0.625, SPIN.y + d.y / r * 1.5) - p;',
  '  float d2 = dot(l, l), nl = clamp(dot(N, l) / sqrt(d2 + 1e-5) * 0.65 + 0.35, 0.0, 1.0);',
  '  return uRingCol * nl * (0.05 / (0.02 + d2) + 0.32 / (0.35 + d2));',
  '}',
  'float ringWaves(vec3 p){',
  '  vec4 x = (vec4(length(p.xz - SPIN)) - uWaveR) / 0.13;',
  '  return dot(exp(-x * x), uWaveS);',
  '}',
  'float boxDist(vec2 p, vec2 h){ vec2 q = abs(p) - h; return length(max(q, 0.0)); }',
  ''
].join('\n');

var VS_OBJ = [
  '#version 300 es',
  'layout(location = 0) in vec3 aPos;',
  'layout(location = 1) in vec3 aNrm;',
  'layout(location = 2) in vec2 aUv;',
  'layout(location = 3) in vec3 aTag;',
  'uniform mat4 uViewProj, uModel;',
  'out vec3 vW, vN;',
  'out vec2 vUv;',
  'flat out vec2 vTag;',
  'void main(){ vec4 w = uModel * vec4(aPos, 1.0); vW = w.xyz; vN = mat3(uModel) * aNrm; vUv = aUv; vTag = aTag.xy; gl_Position = uViewProj * w; }'
].join('\n');

var VS_DEPTH = [
  '#version 300 es',
  'layout(location = 0) in vec3 aPos;',
  'uniform mat4 uViewProj, uModel;',
  'void main(){ gl_Position = uViewProj * (uModel * vec4(aPos, 1.0)); }'
].join('\n');
var FS_DEPTH = '#version 300 es\nprecision lowp float;\nout vec4 o;\nvoid main(){ o = vec4(1.0); }';

var FS_OBJ = [
  '#version 300 es',
  GLSL_SCENE,
  'in vec3 vW, vN;',
  'in vec2 vUv;',
  'flat in vec2 vTag;',
  'uniform float uClipY;',
  'uniform vec4 uRot;',                      // disc angle, speed 0..1, strobe phase, strobe light
  'uniform vec3 uLed;',
  'uniform sampler2D uArt, uText, uSpec;',
  'out vec4 o;',
  // albedo, roughness, metal, how much accent colour
  'const vec4 M[13] = vec4[13](',
  '  vec4(0.020, 0.36, 0.0, 0.0), vec4(0.62, 0.30, 1.0, 0.0), vec4(0.13, 0.36, 1.0, 0.0), vec4(0.018, 0.75, 0.0, 0.0),',
  '  vec4(0.26, 0.28, 0.9, 1.0), vec4(0.50, 0.32, 1.0, 0.0), vec4(0.60, 0.50, 0.0, 0.0), vec4(0.008, 0.10, 0.0, 0.0),',
  '  vec4(0.0, 0.5, 0.0, 0.0), vec4(0.0, 0.5, 0.0, 0.0), vec4(0.80, 0.16, 1.0, 0.0), vec4(0.026, 0.34, 0.0, 0.0), vec4(0.0, 0.5, 0.0, 0.0));',
  'void main(){',
  '  if (vW.y < uClipY) discard;',
  '  vec3 N = normalize(vN), V = normalize(uCamPos - vW);',
  '  int m = int(vTag.x + 0.5);',
  '  if (m == 8) { o = vec4(uLed, 1.0); return; }',
  '  if (m == 9) { o = vec4(uAccent2 * (0.5 + uRot.w * 5.0), 1.0); return; }',
  '  if (m == 12) { o = vec4(uAccent * (0.8 + 1.6 * uRot.y), 1.0); return; }',
  '  vec4 mt = M[m];',
  '  float rough = mt.y, metal = mt.z, occ = 1.0;',
  '  vec3 alb = mt.x * mix(uTint, uAccent / max(max(uAccent.r, max(uAccent.g, uAccent.b)), 0.05), mt.w), emit = vec3(0.0);',
  '  if (m == 5) {',                         // platter: strobe dots round the rim
  '    vec2 d = vW.xz - SPIN;',
  '    if (N.y < 0.7 && vW.y > 0.66) {',
  '      float ang = atan(d.y, d.x) / 6.2831853, px = length(fwidth(vW.xz)) / 9.7;',
  '      float row = (vW.y - 0.755) / 0.068, ri = floor(row + 0.5);',
  '      float near = exp(-dot(vW.xz - vec2(' + LAMP_X.toFixed(2) + ', ' + LAMP_Z.toFixed(2) + '), vW.xz - vec2(' + LAMP_X.toFixed(2) + ', ' + LAMP_Z.toFixed(2) + ')) * 2.4);',
  '      if (abs(ri) < 1.5) {',
  '        float n = 150.0, aa = px * n;',
  // Spinning, the dots blur to a streak; in the strobe's light they stand still.
  '        float fz = fract((ang - uRot.x) * n + ri * 0.5) - 0.5, fs = fract((ang + uRot.z / n) * n + ri * 0.5) - 0.5;',
  '        float ry = (row - ri) * 0.068 / (9.7 / n);',
  '        float dz = smoothstep(0.32 + aa, 0.32 - aa, length(vec2(fz, ry)));',
  '        float ds = smoothstep(0.32 + aa, 0.32 - aa, length(vec2(fs, ry)));',
  '        float band = smoothstep(0.36, 0.2, abs(row - ri)) * 0.55;',
  '        float dots = mix(mix(dz, band, smoothstep(0.1, 0.6, uRot.y)), ds, near * smoothstep(0.3, 0.9, uRot.y));',
  '        alb = mix(alb * 0.35, vec3(0.85) * uTint, dots); rough = mix(0.45, 0.28, dots);',
  '        emit += uAccent2 * near * uRot.w * (0.05 + dots * 1.5);',
  '      }',
  '    } else if (vW.y > 0.8625) { alb = vec3(0.015); metal = 0.0; rough = 0.8; }',
  '  } else if (m == 0) {',                  // plinth: satin lacquer
  '    float r = length(vW.xz - SPIN);',
  '    if (N.y > 0.5) { occ = 0.35 + 0.65 * smoothstep(1.35, 2.0, r); emit += uAccent * ringWaves(vW) * 0.55; }',
  '    else emit += uAccent * ringWaves(vec3(vW.x, 0.0, vW.z)) * 0.12 * smoothstep(0.2, 0.55, vW.y);',
  '    float seam = smoothstep(0.012, 0.004, abs(vW.y - 0.335)) * (1.0 - abs(N.y));',
  '    if (seam > 0.0) { alb = mix(alb, vec3(0.5) * uTint, seam); metal = seam; }',
  '  } else if (m == 6) {',                  // sleeve: printed card
  '    if (vTag.y > 0.5) {',
  '      vec2 u = vUv;',
  '      alb = texture(uArt, vec2(u.x, 1.0 - u.y)).rgb * 0.86;',
  '      float e = min(min(u.x, 1.0 - u.x), min(u.y, 1.0 - u.y));',
  '      alb *= 0.72 + 0.28 * smoothstep(0.0, 0.02, e);',
  '      float rr = length(u - 0.5) * 2.0;',  // the record inside has rubbed a faint ring
  '      alb += 0.018 * smoothstep(0.02, 0.0, abs(rr - 0.93));',
  '      occ = 0.6 + 0.4 * smoothstep(0.0, 0.12, u.y);',
  '    } else alb = vec3(0.42) * uTint;',
  '  } else if (m == 7 && vTag.y > 0.5) {',  // display: type on the left, a meter on the right
  '    vec2 u = vUv;',
  '    vec3 lit = mix(uAccent, uHot, 0.35);',
  '    if (u.x < 0.665) emit += lit * texture(uText, vec2(u.x / 0.665, 1.0 - u.y)).r * 1.35;',
  '    else {',
  '      vec2 g = vec2((u.x - 0.69) / 0.285 * 24.0, (u.y - 0.16) / 0.68 * 9.0);',
  '      if (g.x > 0.0 && g.x < 24.0 && g.y > 0.0 && g.y < 9.0) {',
  '        vec2 c = floor(g), q = abs(fract(g) - 0.5), w = fwidth(g);',
  '        float h = texture(uSpec, vec2((c.x + 0.5) / 24.0 * 0.92 + 0.02, 0.5)).r * 9.6;',
  '        float seg = smoothstep(0.36 + w.x, 0.36 - w.x, q.x) * smoothstep(0.32 + w.y, 0.32 - w.y, q.y);',
  '        emit += mix(uAccent, uAccent2, c.y / 8.0) * seg * (h > c.y + 0.4 ? 1.5 : 0.05);',
  '      }',
  '    }',
  '  }',
  '  vec3 Lv = uKeyPos - vW, L = normalize(Lv);',
  '  float sh = keyShadow(vW, N), pl = pool(vW);',
  '  vec3 col = pbrDirect(N, V, L, alb, max(rough, 0.12), metal, uKeyCol * pl * sh);',
  '  col += pbrDirect(N, V, uRimDir, alb, max(rough, 0.2), metal, uRimCol);',
  '  col += alb * (1.0 - metal) * uAmb * (0.5 + 0.5 * N.y) * occ;',
  '  vec3 f0 = mix(vec3(0.04), alb, metal);',
  '  vec3 F = f0 + (max(vec3(1.0 - rough), f0) - f0) * pow(1.0 - max(dot(N, V), 0.0), 5.0);',
  '  vec3 R = reflect(-V, N);',
  '  col += envStudio(R) * F * (1.0 - 0.55 * rough) * occ * (0.35 + 0.65 * pl);',
  '  vec3 rg = ringLight(vW, N);',
  '  col += rg * (alb * (1.0 - metal) * 1.6 + mix(vec3(0.05), alb, metal) * 0.7 + 0.03);',
  '  o = vec4(col + emit, 1.0);',
  '}'
].join('\n');

// The room: slatted wall and shelf.
var VS_ROOM = [
  '#version 300 es',
  'uniform mat4 uViewProj;',
  'uniform float uWall;',
  'out vec3 vW;',
  'void main(){',
  '  vec2 c = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0 - 1.0;',
  '  vW = uWall > 0.5 ? vec3(c.x * 40.0, c.y * 8.0 + 8.0, ' + WALL_Z.toFixed(2) + ') : vec3(c.x * 40.0, 0.0, c.y * 14.0 + ' + (WALL_Z + 14).toFixed(2) + ');',
  '  gl_Position = uViewProj * vec4(vW, 1.0);',
  '}'
].join('\n');
var FS_ROOM = [
  '#version 300 es',
  GLSL_SCENE,
  GLSL_NOISE,
  'in vec3 vW;',
  'uniform float uWall;',
  'uniform vec4 uStand;',                    // x, z, yaw cos, yaw sin
  'uniform vec4 uRoom;',                     // level, spectrum mean, idle, time
  'uniform vec4 uRefl;',                     // 1/width, 1/height, on, fade
  'uniform sampler2D uSpec, uMirror;',
  'out vec4 o;',
  'float barAt(float id){',                  // height of the light in one gap
  '  float x = (id * 0.46 + 6.2) / 13.4;',
  '  x = clamp(x, 0.0, 1.0);',
  '  float s = texture(uSpec, vec2(0.02 + x * 0.9, 0.5)).r;',
  '  return max(s - uRoom.y * 0.35, 0.0) * 1.25 + uRoom.z * (0.10 + 0.08 * sin(id * 0.55 + uRoom.w * 0.5));',
  '}',
  'vec3 gapLight(float id, float y){',
  '  float s = barAt(id), h = 0.22 + s * 3.1;',
  '  float x = clamp((id * 0.46 + 6.2) / 13.4, 0.0, 1.0);',
  '  float g = smoothstep(h, h * 0.45, y) * (0.05 + s * 1.15) + exp(-y * 1.6) * 0.09;',
  '  return mix(uAccent, uAccent2, smoothstep(0.1, 0.9, x)) * g;',
  '}',
  'void main(){',
  '  vec3 V = normalize(uCamPos - vW), col;',
  '  if (uWall > 0.5) {',
  '    float u = vW.x / 0.46, id = floor(u), f = u - id - 0.5;',        // gap at f = +-0.5
  '    float e = abs(f), gap = smoothstep(0.34, 0.46, e);',              // soft: out of focus
  '    float n = sign(f) * smoothstep(0.12, 0.42, e);',
  '    vec3 N = normalize(vec3(n * 0.8, 0.0, 1.0));',
  '    vec3 g0 = gapLight(id + (f > 0.0 ? 1.0 : 0.0), vW.y);',
  '    float grain = vnoise2(vec2(vW.x * 26.0, vW.y * 1.7 + id * 7.0));',
  '    vec3 alb = vec3(0.080, 0.056, 0.043) * mix(vec3(1.0), uTint, 0.3) * (0.75 + 0.35 * grain) * (0.85 + 0.3 * hash11(id + 40.0));',
  '    vec3 L = normalize(uKeyPos - vW);',
  '    vec2 q = (vW.xy - vec2(-0.6, 1.3)) * vec2(0.24, 0.42);',
  '    col = alb * uKeyCol * max(dot(N, L), 0.0) * 0.20 * exp(-dot(q, q));',
  '    col += alb * uAmb * 0.8;',
  '    col += alb * ringLight(vW, N) * 3.0;',
  '    col += alb * g0 * (0.8 + 9.0 * smoothstep(0.12, 0.42, e));',      // spill on the slat's edges
  '    col = mix(col, g0 * 1.25 + uAmb * 0.004, gap);',
  '    col *= 0.35 + 0.65 * smoothstep(0.0, 0.5, vW.y);',
  '  } else {',
  '    vec3 N = vec3(0.0, 1.0, 0.0);',
  '    float gr = vnoise2(vec2(vW.x * 1.3, vW.z * 24.0)) * 0.6 + vnoise2(vec2(vW.x * 5.0, vW.z * 70.0)) * 0.4;',
  '    float far = length(uCamPos - vW); gr = mix(gr, 0.5, smoothstep(9.0, 18.0, far));',
  '    vec3 alb = vec3(0.058, 0.036, 0.025) * mix(vec3(1.0), uTint, 0.3) * (0.6 + 0.8 * gr);',
  '    float ao = 1.0 - 0.92 * exp(-boxDist(vW.xz, vec2(2.15, 1.65)) * 3.2);',
  '    vec2 sp = vW.xz - uStand.xy; sp = vec2(sp.x * uStand.z - sp.y * uStand.w, sp.x * uStand.w + sp.y * uStand.z);',
  '    ao *= 1.0 - 0.9 * exp(-boxDist(sp, vec2(1.25, 0.28)) * 4.5);',
  '    ao *= 0.45 + 0.55 * smoothstep(' + WALL_Z.toFixed(2) + ', ' + (WALL_Z + 1).toFixed(2) + ', vW.z);',
  '    vec3 L = normalize(uKeyPos - vW);',
  '    float sh = keyShadow(vW, N), pl = pool(vW);',
  '    col = pbrDirect(N, V, L, alb, 0.5, 0.0, uKeyCol * pl * sh) * (0.4 + 0.6 * ao) * vec3(0.8, 0.72, 0.66);',
  '    col += alb * uAmb * ao;',
  '    float bd = boxDist(vW.xz, vec2(2.25, 1.75));',
  '    float out1 = smoothstep(0.0, 0.7, bd);',                          // the plinth hides the glow close in
  '    col += alb * ringLight(vW, N) * 2.4 * out1;',
  '    col += uAccent * alb * ringWaves(vW) * 5.0 * out1;',
  '    if (uRefl.z > 0.5) {',
  '      vec2 uv = gl_FragCoord.xy * uRefl.xy; vec3 r = vec3(0.0);',
  '      float j = (hash21(floor(gl_FragCoord.xy)) - 0.5) * 0.006 + (gr - 0.5) * 0.004;',
  '      for (int i = 0; i < 5; i++) r += texture(uMirror, uv + vec2(float(i - 2) * 0.0016, j + float(i - 2) * 0.006)).rgb;',
  '      float F = fresnel(max(V.y, 0.0), 0.05);',
  '      col += r * 0.2 * F * 1.9;',
  '    }',
  '  }',
  '  float fog = smoothstep(6.0, 16.0, abs(vW.x - 0.8));',
  '  o = vec4(mix(col, uAmb * 0.01, fog), 1.0);',
  '}'
].join('\n');

var VS_REC = [
  '#version 300 es',
  'layout(location = 0) in vec3 aPos;',
  'layout(location = 1) in vec3 aNrm;',
  'uniform mat4 uViewProj;',
  'uniform vec4 uRot;',
  'out vec3 vW, vN;',
  'void main(){',
  '  float a = uRot.x * 6.2831853;',         // a slightly warped pressing: one gentle wave per turn
  '  vec2 t = vec2(cos(a), sin(a));',
  '  vec3 p = aPos; p.y += dot(p.xz, t) * 0.0055;',
  '  vN = normalize(aNrm - vec3(t.x, 0.0, t.y) * 0.0055 * max(aNrm.y, 0.0));',
  '  vW = p + vec3(' + PX.toFixed(3) + ', 0.0, ' + PZ.toFixed(3) + ');',
  '  gl_Position = uViewProj * vec4(vW, 1.0);',
  '}'
].join('\n');
var FS_REC = [
  '#version 300 es',
  GLSL_SCENE,
  GLSL_NOISE,
  'in vec3 vW, vN;',
  'uniform vec4 uRot;',
  'uniform vec4 uSty;',                      // stylus radius, stylus angle, turns so far, ring spacing
  'uniform vec4 uMus;',                      // level, mid, treble, spectrum mean
  'uniform vec4 uRefl;',
  'uniform float uEtch;',
  'uniform sampler2D uArt, uHist, uSpec, uMirror;',
  'out vec4 o;',
  // Light on parallel grooves: bright where the half vector is square to them.
  'float streak(vec3 T, vec3 V, vec3 L, float e){ float t = dot(T, normalize(L + V)); return pow(max(1.0 - t * t, 0.0), e); }',
  'void main(){',
  '  vec2 q = vW.xz - SPIN; float r = length(q), pr = fwidth(r);',
  '  vec2 dir = q / max(r, 1e-4);',
  '  vec3 N = normalize(vN), V = normalize(uCamPos - vW), T = vec3(-dir.y, 0.0, dir.x), Rd = vec3(dir.x, 0.0, dir.y);',
  '  T = normalize(T - N * dot(T, N));',
  '  float a = uRot.x * 6.2831853, ca = cos(a), sa = sin(a);',
  '  vec2 qd = vec2(q.x * ca + q.y * sa, -q.x * sa + q.y * ca);',        // the point in the disc's own frame
  '  vec3 L = normalize(uKeyPos - vW); float sh = keyShadow(vW, N);',
  '  vec3 col = vec3(0.0);',
  '  float aa = max(pr, 1e-4);',
  '  if (r < 0.5) {',                        // the label
  '    vec3 alb = texture(uArt, qd / 1.0 + 0.5).rgb * 0.72;',
  '    float press = smoothstep(0.012, 0.0, abs(r - 0.17));',
  '    alb *= 1.0 - 0.16 * press;',
  '    alb *= smoothstep(0.5, 0.485, r) * 0.5 + 0.5;',
  '    vec3 Nl = normalize(N + Rd * press * 0.25);',
  '    col = pbrDirect(Nl, V, L, alb, 0.5, 0.0, uKeyCol * sh) + alb * uAmb * 1.2;',
  '    col += alb * 0.05 * uHot;',
  '    col *= smoothstep(0.036, 0.05, r);',
  '  } else {',
  '    float play = smoothstep(0.62 - aa, 0.62 + aa, r) * smoothstep(1.45 + aa, 1.45 - aa, r), gaps = 0.0;',
  '    vec4 g4 = abs(vec4(0.79, 0.965, 1.115, 1.29) - r);',
  '    gaps = smoothstep(0.011 + aa, 0.006, min(min(g4.x, g4.y), min(g4.z, g4.w)));',
  '    play *= 1.0 - gaps;',
  '    float bin = (1.45 - r) / 0.83;',      // bass at the edge, treble by the label
  '    float sp = max(texture(uSpec, vec2(clamp(bin, 0.0, 1.0) * 0.92 + 0.02, 0.5)).r - uMus.w * 0.5, 0.0);',
  // Fine ridges fade to an even sheen where they would alias.
  '    float fw = aa * 110.0, fine = smoothstep(0.55, 0.12, fw);',
  '    float ridge = sin(r * 110.0 * 6.2831853) * fine;',
  '    float cut = hash11(floor(r * 95.0)) * smoothstep(1.2, 0.35, aa * 95.0);',   // some grooves are cut deeper
  '    float mot = vnoise2(qd * 5.0 + 9.0) * 0.6 + vnoise2(qd * vec2(17.0, 15.0)) * 0.4;',
  '    vec3 Ng = normalize(N + Rd * ridge * 0.16 * play);',
  '    float nv = max(dot(N, V), 0.0);',
  '    float wide = mix(46.0, 16.0, clamp(uMus.y * 1.7, 0.0, 1.0));',
  '    float s1 = streak(T, V, L, 420.0) * 0.9 + streak(T, V, L, wide * 3.0) * 0.34 + streak(T, V, L, wide * 0.6) * 0.07;',
  '    float s2 = streak(T, V, uRimDir, 260.0) * 0.55 + streak(T, V, uRimDir, wide) * 0.13;',
  '    float mod1 = (0.55 + 0.55 * cut) * (0.62 + 0.76 * mot) * (1.0 + 0.55 * ridge) * (0.62 + sp * 2.2);',
  '    float phase = 0.5 + 0.5 * sin(dot(T, V) * 9.0 + r * 5.0 + dot(Rd, V) * 4.0);',
  '    vec3 tint = mix(uAccent, uAccent2, phase);',
  '    vec3 k1 = mix(uKeyCol, tint * dot(uKeyCol, vec3(0.45)), 0.25 + 0.45 * clamp(uMus.y * 1.6, 0.0, 1.0));',
  '    float flat1 = 1.0 - play;',
  '    col = vec3(0.0045) * uTint * (uKeyCol * max(dot(N, L), 0.0) * 0.5 * sh + uAmb * 2.0);',
  '    col += k1 * s1 * mod1 * play * 0.105 * (0.25 + 0.75 * sh);',
  '    col += uRimCol * s2 * mod1 * play * 0.10;',
  '    col += pbrDirect(Ng, V, L, vec3(0.01), mix(0.28, 0.16, flat1), 0.0, uKeyCol * sh) * (0.35 + 0.65 * flat1);',
  '    col += pbrDirect(N, V, uRimDir, vec3(0.01), 0.24, 0.0, uRimCol);',
  '    float spiral = smoothstep(0.35, 0.1, abs(fract((r - 0.5) / 0.03 - atan(qd.y, qd.x) / 6.2831853) - 0.5)) * step(r, 0.62) * smoothstep(0.02, 0.006, aa);',
  '    col += k1 * s1 * spiral * 0.05;',
  // What the glossy surface mirrors: the arm above it and the lit wall.
  '    float F = fresnel(nv, 0.045);',
  '    if (uRefl.z > 0.5) {',
  '      vec2 uv = gl_FragCoord.xy * uRefl.xy, st = vec2(0.0, 0.0045 * play); vec3 m = texture(uMirror, uv).rgb * 1.4;',
  '      m += texture(uMirror, uv + st).rgb + texture(uMirror, uv - st).rgb + texture(uMirror, uv + st * 2.0).rgb * 0.6 + texture(uMirror, uv - st * 2.0).rgb * 0.6;',
  '      col += m / 4.6 * F * (1.0 + 1.6 * flat1) * 1.5;',
  '    } else col += envStudio(reflect(-V, N)) * F * 0.5;',
  // Treble: sparks on the ridges, fixed to the disc, lit as they turn through the light.
  '    vec2 cell = vec2(floor(r * 70.0), 0.0); float ad = atan(qd.y, qd.x) / 6.2831853 + 0.5;',
  '    float ac = ad * floor(r * 190.0); cell.y = floor(ac);',
  '    float h = hash21(cell + 3.7);',
  '    vec2 cq = vec2(fract(r * 70.0), fract(ac)) - 0.5;',
  '    float gl1 = step(0.962, h) * smoothstep(0.4, 0.05, length(cq)) * play * smoothstep(0.02, 0.008, aa);',
  '    col += mix(uHot, tint, 0.4) * gl1 * (s1 * 1.5 + 0.10) * uMus.z * 4.5;',
  // The last turns of music, etched outward from the stylus.
  '    float v = (r - uSty.x) / uSty.w, da = fract((atan(dir.y, dir.x) - uSty.y) / 6.2831853);',
  '    float n = floor(v - da + 0.5), age = n + da, fr = v - age, av = aa / uSty.w;',
  '    if (n > -0.5 && age < 11.0 && r < 1.462) {',
  '      float X = uSty.z - age;',
  '      vec3 w = texture(uHist, vec2(fract(X), (mod(floor(X), 16.0) + 0.5) / 16.0)).rgb;',
  '      float hw = 0.03 + w.r * (0.15 + 0.27 * w.r), on = smoothstep(0.02, 0.09, w.r);',
  '      float body = smoothstep(hw + av, hw - av * 0.5, abs(fr)), core = exp(-fr * fr / (0.006 + av * av * 0.5));',
  '      float fade = exp(-age * 0.20) * (1.0 - smoothstep(8.5, 11.0, age)), hot = exp(-age * 7.0);',
  '      vec3 c = mix(mix(uAccent, uAccent2, clamp(w.b * 0.9 + age * 0.05, 0.0, 1.0)), uHot, w.g * 0.12 + hot * 0.45);',
  '      col += c * on * fade * (body * (0.12 + 0.36 * w.r + 0.50 * w.g) + core * (0.10 + 0.30 * w.r)) * (0.9 + 2.2 * hot) * uEtch;',
  '    }',
  '    col += ringLight(vW, N) * 0.012;',
  '    col += uAccent * smoothstep(1.47, 1.5, r) * dot(uRingCol, vec3(0.02));',
  '  }',
  '  o = vec4(col, 1.0);',
  '}'
].join('\n');

var DUST_GLSL = [
  'uniform vec4 uDust;',                     // drift, time, light, unused
  'uniform vec3 uDustCol;',
  'void particle(in vec4 s, out vec3 pos, out float size, out vec4 col){',
  '  pos = vec3(fract(s.x + uDust.x * (0.3 + s.w) * 0.05) * 9.0 - 3.6, fract(s.y + uDust.x * (s.z - 0.35) * 0.05) * 3.0 + 0.5, s.z * 4.6 - 3.0);',
  '  pos.xy += 0.12 * sin(uDust.y * (0.2 + s.w * 0.3) + s.zx * 40.0);',
  '  float beam = exp(-dot(pos.xz - vec2(-0.6, -0.4), pos.xz - vec2(-0.6, -0.4)) * 0.30);',
  '  size = 0.006 + 0.016 * s.w * s.w * s.w;',
  '  float tw = 0.55 + 0.45 * sin(uDust.y * (0.6 + s.y) + s.w * 60.0);',
  '  col = vec4(uDustCol, beam * tw * uDust.z * smoothstep(0.5, 0.9, pos.y) * smoothstep(3.5, 2.6, pos.y));',
  '}'
].join('\n');

// ── The WebGL renderer ──────────────────────────────────────────────────────
var DUST = 260;
var G = null, glFailed = false, builtGen = -1;
var cam = camNew(21, 0.5, 60), gov = govNew({ budgetMs: 9 });
var POST = { exposure: 1.0, bloom: 0.55, threshold: 0.9, knee: 0.6, radius: 1.0, vignette: 0.45, grain: 0.03, aberration: 0, saturation: 1.05, time: 0 };
var Q_MSAA = [4, 4, 2, 2, 0], Q_MIRROR = [0.5, 0.5, 0.4, 0, 0];
var mId = m4(), mArm = m4(), mStand = m4(), mA = m4(), mB = m4(), mMirror = m4(), mLight = m4(), mVPm = m4();
var eyeM = new Float32Array(3);
var KEY = [-3.0, 6.2, -3.1], RIM = [0.62, 0.42, -0.66], FILL = [-0.5, 0.35, 0.79];
var KEY_N = new Float32Array(3);
var cKey = new Float32Array(3), cRim = new Float32Array(3), cRing = new Float32Array(3), cAmb = new Float32Array(3), cTint = new Float32Array(3), cT = new Float32Array(3);
var LAY = { aspect: 0, tx: 0, ty: 0, tz: 0, dist: 12, pitch: 0.4, yaw: 0, sx: 3.8, sz: -0.4, syaw: -0.2 };
var SHN = 1024;

function buildGL() {
  var g = {}, i;
  postInit({ samples: 4, levels: 5 });
  g.pObj = glProgram(VS_OBJ, FS_OBJ, 'deck');
  g.pRoom = glProgram(VS_ROOM, FS_ROOM, 'room');
  g.pRec = glProgram(VS_REC, FS_REC, 'record');
  g.pDepth = glProgram(VS_DEPTH, FS_DEPTH, 'shadow');
  g.pDust = glProgram(GLSL_PART_VS_HEAD + DUST_GLSL + GLSL_PART_VS_MAIN, GLSL_PART_FS, 'dust');
  g.deck = glMesh(deckMesh());
  g.arm = glMesh(armMesh());
  g.stand = glMesh(standMesh());
  g.rec = glMesh(meshLathe([1.47, 0.878, 1.495, 0.884, 1.5, 0.893, 1.498, 0.902, 1.485, 0.909, 1.47, 0.909, 1.455, REC_Y, 1.0, REC_Y, 0.5, REC_Y, 0.03, REC_Y], 200));
  g.dust = partNew(DUST);
  // Lamp shadow map.
  g.shTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, g.shTex);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, SHN, SHN);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
  g.shFbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, g.shFbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, g.shTex, 0);
  gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('shadow map incomplete');
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  g.mirRec = rtNew({ hdr: true, small: true, depth: true });
  g.mirShelf = rtNew({ hdr: true, small: true, depth: true });
  g.hist = glDataTex(HN, HR, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, HN, HR, gl.RGBA, gl.UNSIGNED_BYTE, hist);
  g.rows = [];
  for (i = 0; i < HR; i++) g.rows.push(hist.subarray(i * HN * 4, (i + 1) * HN * 4));
  g.art = gl.createTexture(); g.text = gl.createTexture();
  ART.dirty = true; TXT.key = null;
  return g;
}

// ── Pictures and type: drawn in 2D once per track, then uploaded ────────────
var ART = { cv: null, src: undefined, dirty: true, hold: 0 };
var TXT = { cv: null, key: null };
function css(c, k) {
  function h(v) { v = clamp01(v * (k === undefined ? 1 : k)); v = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055; return Math.round(v * 255); }
  return 'rgb(' + h(c[0]) + ',' + h(c[1]) + ',' + h(c[2]) + ')';
}
function upload(tex, cv, srgb) {
  var ext = gl.getExtension('EXT_texture_filter_anisotropic');
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  gl.texImage2D(gl.TEXTURE_2D, 0, srgb ? gl.SRGB8_ALPHA8 : gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, cv);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  if (ext) gl.texParameterf(gl.TEXTURE_2D, ext.TEXTURE_MAX_ANISOTROPY_EXT, 8);
}
// With no cover: a printed design of concentric bands in the theme's colours.
function drawBlankCover(c, n) {
  var g = c.createLinearGradient(0, 0, n, n), i, m = n / 2;
  g.addColorStop(0, css(colT.main, 0.85)); g.addColorStop(1, css(colT.contrast, 0.7));
  c.fillStyle = g; c.fillRect(0, 0, n, n);
  var bands = [colT.bg, colT.accent, colT.support, colT.bg, colT.accent2, colT.highlight], rad = [0.86, 0.70, 0.55, 0.42, 0.30, 0.16];
  for (i = 0; i < 6; i++) { c.fillStyle = css(bands[i], i === 5 ? 1 : 0.9); c.beginPath(); c.arc(m, m, m * rad[i], 0, Math.PI * 2); c.fill(); }
  // Cut the bands on a diagonal so the turning is easy to see.
  c.save(); c.translate(m, m); c.rotate(-Math.PI / 4); c.globalAlpha = 0.32; c.fillStyle = '#000'; c.fillRect(-n, 0, n * 2, n); c.restore();
}
function updatePictures(f, dt) {
  var art = (f.track && f.track.art) || null, c, n = 512;
  if (art !== ART.src) { ART.src = art; ART.dirty = true; }
  if (!art && colT.changed) ART.dirty = true;
  if (ART.dirty) {
    if (!ART.cv) { ART.cv = document.createElement('canvas'); ART.cv.width = ART.cv.height = n; }
    c = ART.cv.getContext('2d');
    var ok = false;
    if (art) try {
      var aw = art.width || n, ah = art.height || n, sq = Math.min(aw, ah);
      c.drawImage(art, (aw - sq) / 2, (ah - sq) / 2, sq, sq, 0, 0, n, n); ok = true;
    } catch (e) { ok = false; }
    if (!ok) drawBlankCover(c, n);
    upload(G.art, ART.cv, true);
    ART.dirty = false;
  }
  var title = (f.track && f.track.title) || '', artist = (f.track && f.track.artist) || '', key = title + '\n' + artist;
  if (key !== TXT.key) {
    TXT.key = key;
    if (!TXT.cv) { TXT.cv = document.createElement('canvas'); TXT.cv.width = 1024; TXT.cv.height = 238; }
    c = TXT.cv.getContext('2d');
    c.globalAlpha = 1; c.fillStyle = '#000'; c.fillRect(0, 0, 1024, 238);
    c.fillStyle = '#fff'; c.textBaseline = 'alphabetic';
    fitText(c, title || '33 1/3', '600', 118, 44, 122, 950);
    c.globalAlpha = 0.62;
    fitText(c, artist || 'stereo', '400', 72, 47, 202, 950);
    upload(G.text, TXT.cv, false);
  }
}
function fitText(c, s, weight, px, x, y, maxW) {
  c.font = weight + ' ' + px + 'px "Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif';
  var w = c.measureText(s).width;
  if (w > maxW) {
    var k = Math.max(0.72, maxW / w);
    c.font = weight + ' ' + Math.floor(px * k) + 'px "Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif';
    if (c.measureText(s).width > maxW) {
      while (s.length > 1 && c.measureText(s + '…').width > maxW) s = s.slice(0, -1);
      s = s.replace(/\s+$/, '') + '…';
    }
  }
  c.fillText(s, x, y);
}

// ── Composition ─────────────────────────────────────────────────────────────
// Solve the camera for a tile shape: aim and back off until the deck and the
// sleeve just fill the frame. Runs only when the shape changes.
var FIT = new Float32Array(15 * 3), fitP = [0, 0, 0];
function layout(aspect) {
  if (Math.abs(aspect - LAY.aspect) < 0.004) return;
  LAY.aspect = aspect;
  var wide = clamp01((aspect - 1.75) / 0.9), tall = clamp01((1.5 - aspect) / 0.75), i, n = 0;
  // The sleeve stands beside the deck, or behind it on square and tall tiles.
  var behind = aspect < 1.25;
  LAY.pitch = lerp(lerp(0.58, 0.43, wide), 0.86, tall);
  LAY.yaw = lerp(lerp(-0.10, -0.06, wide), -0.08, tall);
  LAY.sx = behind ? 0.75 : lerp(3.72, 3.74, wide);
  LAY.sz = behind ? -2.72 : lerp(-1.25, -0.1, wide);
  LAY.syaw = behind ? -0.05 : lerp(-0.22, -0.24, wide);
  m4Model(mStand, LAY.sx, 0, LAY.sz, LAY.syaw, 0, 0, behind ? 1 : lerp(0.92, 0.8, wide));
  function add(x, y, z) { FIT[n++] = x; FIT[n++] = y; FIT[n++] = z; }
  for (i = 0; i < 4; i++) { add(i & 1 ? 2.25 : -2.25, 0.1, i & 2 ? 1.75 : -1.75); }
  add(-2.25, 0.58, -1.75); add(2.25, 0.58, -1.75); add(ARM_X - 0.5, 1.3, ARM_Z - 0.6);
  for (i = 0; i < 4; i++) { m4Point(fitP, mStand, i & 1 ? 1.35 : -1.35, i & 2 ? 2.88 : 0.0, i & 2 ? -0.2 : 0.36); add(fitP[0], fitP[1], fitP[2]); }
  LAY.tx = 0.6; LAY.ty = 0.7; LAY.tz = 0; LAY.dist = 14;
  var mx = lerp(0.90, 0.95, tall), my = lerp(0.90, 0.93, wide);
  for (var it = 0; it < 14; it++) {
    v3Set(cam.target, LAY.tx, LAY.ty, LAY.tz);
    camOrbit(cam, LAY.yaw, LAY.pitch, LAY.dist); camUpdate(cam, aspect);
    var x0 = 9, x1 = -9, y0 = 9, y1 = -9;
    for (i = 0; i < n; i += 3) {
      m4Point(fitP, cam.viewProj, FIT[i], FIT[i + 1], FIT[i + 2]);
      if (fitP[0] < x0) x0 = fitP[0]; if (fitP[0] > x1) x1 = fitP[0];
      if (fitP[1] < y0) y0 = fitP[1]; if (fitP[1] > y1) y1 = fitP[1];
    }
    var t = Math.tan(cam.fov / 2) * LAY.dist, ox = (x0 + x1) / 2 * t * aspect, oy = (y0 + y1) / 2 * t, v = cam.view;
    LAY.tx += v[0] * ox + v[1] * oy; LAY.ty += v[4] * ox + v[5] * oy; LAY.tz += v[8] * ox + v[9] * oy;
    LAY.dist *= Math.max((x1 - x0) / 2 / mx, (y1 - y0) / 2 / my);
  }
}

function sceneUniforms(u) {
  gl.uniform3fv(u.uCamPos, cam.eye);
  gl.uniform3f(u.uKeyPos, KEY[0], KEY[1], KEY[2]);
  gl.uniform3fv(u.uKeyCol, cKey);
  gl.uniform3f(u.uRimDir, RIM[0], RIM[1], RIM[2]);
  gl.uniform3fv(u.uRimCol, cRim);
  gl.uniform3fv(u.uRingCol, cRing);
  gl.uniform3fv(u.uAmb, cAmb);
  gl.uniform3fv(u.uAccent, colT.accent);
  gl.uniform3fv(u.uAccent2, colT.accent2);
  gl.uniform3fv(u.uHot, colT.hot);
  gl.uniform3fv(u.uTint, cTint);
  gl.uniform4fv(u.uWaveR, waveR);
  gl.uniform4f(u.uWaveS, waveS[0], waveS[1], waveS[2], waveS[3]);
  gl.uniformMatrix4fv(u.uShadowVP, false, mLight);
  gl.uniform1i(u.uShadow, 0); gl.uniform1i(u.uSpec, 1); gl.uniform1i(u.uArt, 2);
  gl.uniform1i(u.uText, 3); gl.uniform1i(u.uHist, 4); gl.uniform1i(u.uMirror, 5);
  // The studio the metals reflect: a soft lamp, an accent strip, a dark room.
  gl.uniform3f(u.uEnvLow, 0.012 + cAmb[0] * 0.04, 0.012 + cAmb[1] * 0.04, 0.012 + cAmb[2] * 0.04);
  gl.uniform3f(u.uEnvMid, colT.accent[0] * 0.10 + 0.05, colT.accent[1] * 0.10 + 0.05, colT.accent[2] * 0.10 + 0.05);
  gl.uniform3f(u.uEnvHigh, cKey[0] * 0.035, cKey[1] * 0.035, cKey[2] * 0.035);
  gl.uniform4f(u.uEnvKey, KEY_N[0], KEY_N[1], KEY_N[2], 0);
  gl.uniform3f(u.uEnvKeyCol, cKey[0] * 0.13, cKey[1] * 0.13, cKey[2] * 0.13);
  gl.uniform4f(u.uEnvFill, FILL[0], FILL[1], FILL[2], 0);
  gl.uniform3f(u.uEnvFillCol, colT.accent2[0] * 0.5 + 0.12, colT.accent2[1] * 0.5 + 0.12, colT.accent2[2] * 0.5 + 0.12);
}

function drawRoom(vp, eye, wall, shelf, mirror) {
  var u = G.pRoom.u;
  gl.useProgram(G.pRoom.prog);
  gl.uniformMatrix4fv(u.uViewProj, false, vp);
  gl.uniform3fv(u.uCamPos, eye);
  gl.uniform4f(u.uRefl, 1 / post.scene.w, 1 / post.scene.h, mirror ? 1 : 0, 0);
  gl.bindVertexArray(glEmptyVao());
  if (wall) { gl.uniform1f(u.uWall, 1); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); }
  if (shelf) { gl.uniform1f(u.uWall, 0); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); }
}
function drawObjects(vp, eye, clipY, deck) {
  var u = G.pObj.u;
  gl.useProgram(G.pObj.prog);
  gl.uniformMatrix4fv(u.uViewProj, false, vp);
  gl.uniform3fv(u.uCamPos, eye);
  gl.uniform1f(u.uClipY, clipY);
  gl.uniformMatrix4fv(u.uModel, false, mArm); glDraw(G.arm);
  if (deck) { gl.uniformMatrix4fv(u.uModel, false, mId); glDraw(G.deck); }
  gl.uniformMatrix4fv(u.uModel, false, mStand); glDraw(G.stand);
}
// Draw the scene upside down about the plane y = h into a small target.
function drawMirror(rt, k, h, deck) {
  gl.activeTexture(gl.TEXTURE7);
  rtResize(rt, Math.round(post.scene.w * k), Math.round(post.scene.h * k));
  rtBind(rt);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  m4Identity(mMirror); mMirror[5] = -1; mMirror[13] = 2 * h;
  m4Mul(mVPm, cam.viewProj, mMirror);
  eyeM[0] = cam.eye[0]; eyeM[1] = 2 * h - cam.eye[1]; eyeM[2] = cam.eye[2];
  drawRoom(mVPm, eyeM, true, false, false);
  gl.enable(gl.CULL_FACE); gl.cullFace(gl.FRONT);
  drawObjects(mVPm, eyeM, h + 0.002, deck);
  gl.cullFace(gl.BACK); gl.disable(gl.CULL_FACE);
}

function drawGL(f, dt) {
  if (builtGen !== glGen) {
    try { G = buildGL(); builtGen = glGen; } catch (err) {
      if (gl.isContextLost()) return;   // lost while building: try again once it is back
      glFailed = true; G = null;
      if (typeof console !== 'undefined') console.error('vinyl: WebGL set-up failed, using 2D. ' + (err && err.message));
      return;
    }
  }
  var level = envLevel.v, bass = envBass.v, mid = envMid.v, q = gov.level, u, i, red = S.reduced;
  colTheme(f.theme);
  updatePictures(f, dt);
  govBegin(gov);
  var scale = Math.min(1, 1440 / glH) * gov.scale, aspect = glW / glH;
  gl.activeTexture(gl.TEXTURE7);            // new targets bind here, clear of the scene's textures
  postSamples(Q_MSAA[q]);
  postResize(Math.round(glW * scale), Math.round(glH * scale));

  // Camera: solved for the tile, then a slow drift around that.
  layout(aspect);
  v3Set(cam.target, LAY.tx, LAY.ty, LAY.tz);
  camOrbit(cam, LAY.yaw + Math.sin(S.camT * 0.13) * 0.055, LAY.pitch + Math.sin(S.camT * 0.09 + 1.0) * 0.022, LAY.dist * (1 + 0.012 * Math.sin(S.camT * 0.07)));
  camUpdate(cam, aspect);

  // The arm: heading, lift, and the snare's jolt.
  var c = Math.cos(S.phi), s = Math.sin(S.phi), warp = S.lift < 0.5 ? 0.0055 * Math.cos(S.phi) * Math.sin(S.turn * 6.2831853) * 0.4 : 0;
  var tilt = S.lift * 0.052 + jolt.x + warp;
  m4Identity(mA); mA[0] = c; mA[2] = s; mA[8] = -s; mA[10] = c; mA[12] = ARM_X; mA[13] = ARM_Y; mA[14] = ARM_Z;
  m4Rotation(mB, 0, 0, 1, tilt);
  m4Mul(mArm, mA, mB);
  var styX = ARM_X + ARM_L * c, styZ = ARM_Z + ARM_L * s;

  // Light. Playing or not, the lamp stays on; music warms it.
  var kp = kick.pulse * (red ? 0.4 : 1), on = S.speed;
  colMix(cTint, colWhite, colT.accent, 0.10); colScale(cTint, cTint, 1 / Math.max(colLuma(cTint), 0.2));
  colMix(cKey, colWhite, colT.accent2, 0.16); colScale(cKey, cKey, (3.7 + level * 3.6 + kp * 0.7) / Math.max(colLuma(cKey), 0.3));
  colScale(cRim, colT.accent, (0.7 + level * 0.9 + kp * 0.7) / Math.max(colLuma(colT.accent), 0.18));
  var ring = 0.35 + idle.v * 0.12 * (1 + Math.sin(S.time * 0.9)) + (bass * 2.6 + kp * 3.4) * (0.15 + 0.85 * on);
  colScale(cRing, colT.accent, ring * 0.55 / Math.max(colLuma(colT.accent), 0.22));
  colMix(cAmb, colT.accent, colT.accent2, 0.4); colMix(cAmb, cAmb, colWhite, 0.45); colScale(cAmb, cAmb, 0.34 + level * 0.18);

  // Lamp shadow map.
  v3Set(cT, 0.9, 0.5, -0.4);
  m4LookAt(mA, KEY, cT, UP);
  m4Ortho(mB, -4.6, 4.6, -4.6, 4.6, 1, 14);
  m4Mul(mLight, mB, mA);
  v3Sub(KEY_N, KEY, cT); v3Normalize(KEY_N, KEY_N);
  gl.disable(gl.BLEND); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.disable(gl.CULL_FACE);
  gl.clearColor(0, 0, 0, 1); gl.clearDepth(1);
  for (i = 0; i < 6; i++) glBindTex(i, null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, G.shFbo);
  gl.viewport(0, 0, SHN, SHN);
  gl.clear(gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.5, 2);
  gl.useProgram(G.pDepth.prog);
  gl.uniformMatrix4fv(G.pDepth.u.uViewProj, false, mLight);
  gl.uniformMatrix4fv(G.pDepth.u.uModel, false, mId); glDraw(G.deck);
  gl.uniformMatrix4fv(G.pDepth.u.uModel, false, mArm); glDraw(G.arm);
  gl.uniformMatrix4fv(G.pDepth.u.uModel, false, mStand); glDraw(G.stand);
  gl.disable(gl.POLYGON_OFFSET_FILL);

  // Textures: this frame's audio, and the slots of the etched groove that changed.
  gl.activeTexture(gl.TEXTURE1);
  audTexUpdate(f);
  gl.activeTexture(gl.TEXTURE4);
  gl.bindTexture(gl.TEXTURE_2D, G.hist);
  if (S.histTo >= S.histFrom) {
    var r0 = Math.floor(S.histFrom / HN), r1 = Math.floor(S.histTo / HN);
    for (i = r0; i <= r1; i++) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, i % HR, HN, 1, gl.RGBA, gl.UNSIGNED_BYTE, G.rows[i % HR]);
  }
  glBindTex(0, G.shTex); glBindTex(1, audTex.spec); glBindTex(2, G.art); glBindTex(3, G.text);

  // Uniforms that hold for every pass.
  var strobe = (0.25 + hat.pulse * (red ? 0.8 : 2.4) + idle.v * 0.12 * Math.sin(S.time * 1.3)) * (0.35 + 0.65 * on);
  var led = 1.6 + snare.pulse * (red ? 1.5 : 7);
  if (!S.playing) led = 0.5 + 0.2 * Math.sin(S.time * 1.2);
  u = G.pObj.u; gl.useProgram(G.pObj.prog); sceneUniforms(u);
  gl.uniform4f(u.uRot, S.turn % 1, on, S.strobe, strobe);
  gl.uniform3f(u.uLed, colT.accent[0] * led, colT.accent[1] * led, colT.accent[2] * led);
  u = G.pRoom.u; gl.useProgram(G.pRoom.prog); sceneUniforms(u);
  gl.uniform4f(u.uStand, LAY.sx, LAY.sz, Math.cos(LAY.syaw), Math.sin(LAY.syaw));
  gl.uniform4f(u.uRoom, level, S.mean, Math.max(idle.v, S.playing ? 0 : 1 - on), S.time);
  u = G.pRec.u; gl.useProgram(G.pRec.prog); sceneUniforms(u);
  gl.uniform4f(u.uRot, S.turn % 1, on, 0, 0);
  gl.uniform4f(u.uSty, armRadius(S.phi), Math.atan2(styZ - PZ, styX - PX), S.turn, RING_GAP);
  gl.uniform4f(u.uMus, level, mid, envTreble.v + hat.pulse * 0.3, S.mean);
  gl.uniform1f(u.uEtch, 1.0);

  // What the record and the shelf mirror.
  var mk = Q_MIRROR[q], mir = mk > 0;
  if (mir) {
    drawMirror(G.mirRec, mk, REC_Y, false);
    drawMirror(G.mirShelf, mk * 0.7, 0, true);
  }

  // The scene.
  postBegin();
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK);
  drawObjects(cam.viewProj, cam.eye, -1, true);
  gl.useProgram(G.pRec.prog);
  u = G.pRec.u;
  gl.uniformMatrix4fv(u.uViewProj, false, cam.viewProj);
  gl.uniform4f(u.uRefl, 1 / post.scene.w, 1 / post.scene.h, mir ? 1 : 0, 0);
  if (mir) glBindTex(5, G.mirRec.tex);
  glDraw(G.rec);
  gl.disable(gl.CULL_FACE);
  if (mir) glBindTex(5, G.mirShelf.tex);
  drawRoom(cam.viewProj, cam.eye, true, true, mir);
  glBindTex(5, null);

  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.depthMask(false);
  gl.useProgram(G.pDust.prog);
  u = G.pDust.u;
  partUniforms(u, cam, 1.0 * scale);
  gl.uniform4f(u.uDust, S.time * 0.6 + S.dust, S.time, 0.05 + level * 0.14, 0);
  gl.uniform3fv(u.uDustCol, cKey);
  if (q < 4) partDraw(G.dust, DUST);
  gl.disable(gl.BLEND); gl.depthMask(true);

  POST.time = S.time;
  POST.exposure = 1.05 + kp * (red ? 0.02 : 0.07);
  POST.bloom = 0.55 + kp * 0.15;
  postEnd(POST);
  govEnd(gov, dt);
}
var UP = [0, 1, 0];
S.dust = 0;

// ── Canvas 2D fallback: the same deck from straight above ───────────────────
var F2 = { key: '', glow: null, sheen: null, arc: null };
function disc(ctx, x, y, r) { ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); }
function plate(ctx, x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function draw2d(f, dt) {
  var ctx = fallbackCtx(f); if (!ctx) return;
  var w = f.size.width, h = f.size.height; if (!(w > 0 && h > 0)) return;
  var th = f.theme || {}, ac = th.accent || '#7c8cdc', ac2 = th.accent2 || '#dc7c8c', i, TAU = Math.PI * 2;
  var level = envLevel.v, bass = envBass.v, kp = kick.pulse, wide = w / h > 1.9;
  // u is pixels per 10 cm; the deck is 4.5 x 3.5 of them.
  var u = Math.min(w / (wide ? 8.4 : 5), h / 3.9), ox = w / 2 - (wide ? 1.65 * u : 0), oy = h / 2;
  var cx = ox + PX * u, cy = oy + PZ * u, R = REC_R * u, art = (f.track && f.track.art) || null;
  var key = ac + ac2 + w + 'x' + h;
  if (F2.key !== key) {
    F2.key = key;
    F2.glow = ctx.createRadialGradient(cx, cy, R * 0.9, cx, cy, R * 1.5);
    F2.glow.addColorStop(0, ac); F2.glow.addColorStop(1, 'rgba(0,0,0,0)');
    F2.arc = ctx.createLinearGradient(cx - R, cy - R, cx + R, cy + R);
    F2.arc.addColorStop(0, ac); F2.arc.addColorStop(1, ac2);
    F2.sheen = null;
    if (typeof ctx.createConicGradient === 'function') {
      F2.sheen = ctx.createConicGradient(-0.9, cx, cy);
      if (F2.sheen) for (i = 0; i <= 16; i++) { var p = Math.abs(Math.cos(i / 16 * TAU)); F2.sheen.addColorStop(i / 16, 'rgba(255,255,255,' + (0.02 + 0.26 * Math.pow(p, 9)).toFixed(3) + ')'); }
    }
  }
  ctx.globalAlpha = 1; ctx.fillStyle = '#08090c'; ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#15161b'; plate(ctx, ox - 2.25 * u, oy - 1.75 * u, 4.5 * u, 3.5 * u, 0.2 * u); ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.10)'; ctx.lineWidth = 1; ctx.stroke();
  // Light under the platter, and the kick's ring.
  ctx.globalAlpha = Math.min(0.9, 0.22 + bass * 0.5 + kp * 0.5); ctx.fillStyle = F2.glow; disc(ctx, cx, cy, R * 1.5); ctx.fill();
  ctx.strokeStyle = ac; ctx.lineWidth = Math.max(1, 0.05 * u);
  for (i = 0; i < 4; i++) if (waveS[i] > 0.02) { ctx.globalAlpha = waveS[i] * 0.5; disc(ctx, cx, cy, Math.min(waveR[i], 1.9) * u); ctx.stroke(); }
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#3a3c44'; disc(ctx, cx, cy, R * 1.03); ctx.fill();
  ctx.fillStyle = '#0a0a0d'; disc(ctx, cx, cy, R); ctx.fill();
  if (F2.sheen) { ctx.globalAlpha = Math.min(1, 0.6 + level * 0.8); ctx.fillStyle = F2.sheen; disc(ctx, cx, cy, R * 0.97); ctx.fill(); }
  // Grooves, brighter where their part of the spectrum is loud.
  ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1;
  for (i = 0; i < 26; i++) { ctx.globalAlpha = 0.04 + 0.22 * audSpec[2 + i * 2] * level; disc(ctx, cx, cy, (1.44 - i * 0.031) * u); ctx.stroke(); }
  // The last turns of music, winding outward from the stylus.
  var sr = armRadius(S.phi), sx = ARM_X + ARM_L * Math.cos(S.phi), sy = ARM_Z + ARM_L * Math.sin(S.phi), sa = Math.atan2(sy - PZ, sx - PX);
  ctx.strokeStyle = F2.arc;
  for (i = 0; i < 288; i++) {
    var age = i / 72, r = sr + age * RING_GAP; if (r > 1.45) break;
    var slot = (Math.floor((S.turn - age + HR) * HN) % HTOT) * 4, amp = hist[slot] / 255;
    if (amp < 0.04) continue;
    ctx.globalAlpha = (0.25 + 0.6 * amp) * Math.exp(-age * 0.45); ctx.lineWidth = Math.max(1, (0.1 + 0.6 * amp) * RING_GAP * u);
    ctx.beginPath(); ctx.arc(cx, cy, r * u, sa + i / 72 * TAU, sa + (i + 1.15) / 72 * TAU); ctx.stroke();
  }
  // Label.
  ctx.globalAlpha = 1; ctx.save();
  ctx.translate(cx, cy); ctx.rotate((S.turn % 1) * TAU);
  disc(ctx, 0, 0, 0.5 * u); ctx.clip();
  if (art) ctx.drawImage(art, -0.5 * u, -0.5 * u, u, u);
  else {
    ctx.fillStyle = ac; ctx.fillRect(-u, -u, 2 * u, u); ctx.fillStyle = ac2; ctx.fillRect(-u, 0, 2 * u, u);
    ctx.fillStyle = 'rgba(0,0,0,0.45)'; disc(ctx, 0, 0, 0.32 * u); ctx.fill();
  }
  ctx.restore();
  ctx.fillStyle = '#d8dae0'; disc(ctx, cx, cy, 0.035 * u); ctx.fill();
  // Tonearm: shadow, then metal.
  var px = ox + ARM_X * u, py = oy + ARM_Z * u;
  for (i = 0; i < 2; i++) {
    ctx.save(); ctx.translate(px + (i ? 0 : 0.05 * u * (1 + S.lift)), py + (i ? 0 : 0.08 * u * (1 + S.lift))); ctx.rotate(S.phi);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.globalAlpha = i ? 1 : 0.4;
    ctx.fillStyle = i ? '#33353d' : '#000'; disc(ctx, 0, 0, 0.3 * u); ctx.fill();
    ctx.strokeStyle = i ? '#b9bcc6' : '#000'; ctx.lineWidth = 0.075 * u;
    ctx.beginPath(); ctx.moveTo(-0.7 * u, 0); ctx.lineTo(0.5 * u, 0);
    ctx.bezierCurveTo(1.0 * u, 0, 1.3 * u, -0.3 * u, 1.62 * u, -0.235 * u); ctx.lineTo(1.9 * u, -0.155 * u); ctx.stroke();
    ctx.fillStyle = i ? '#4a4d57' : '#000'; ctx.fillRect(-0.7 * u, -0.17 * u, 0.32 * u, 0.34 * u);
    ctx.save(); ctx.translate(ARM_L * u, 0); ctx.rotate(0.384);
    ctx.fillStyle = i ? '#26282f' : '#000'; ctx.fillRect(-0.34 * u, -0.1 * u, 0.42 * u, 0.2 * u);
    if (i) { ctx.fillStyle = ac; ctx.fillRect(-0.2 * u, -0.075 * u, 0.2 * u, 0.15 * u); ctx.globalAlpha = Math.min(1, 0.5 + snare.pulse); disc(ctx, 0.03 * u, 0, 0.03 * u); ctx.fill(); }
    ctx.restore(); ctx.restore();
  }
  ctx.globalAlpha = 1;
  // Sleeve and type, where the tile has room beside the deck.
  if (wide) {
    var bx = ox + 2.65 * u, bs = 2.4 * u, by = oy - 1.72 * u;
    if (art) ctx.drawImage(art, bx, by, bs, bs);
    else { ctx.fillStyle = F2.arc; ctx.fillRect(bx, by, bs, bs); ctx.fillStyle = 'rgba(0,0,0,0.4)'; disc(ctx, bx + bs / 2, by + bs / 2, bs * 0.36); ctx.fill(); }
    if (f.track && u > 34) {
      ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'; ctx.fillStyle = '#e8e9ee';
      ctx.font = '600 ' + Math.round(0.3 * u) + 'px "Segoe UI", system-ui, sans-serif'; ctx.fillText(f.track.title || '', bx, by + bs + 0.46 * u, bs * 1.2);
      ctx.globalAlpha = 0.6; ctx.font = '400 ' + Math.round(0.21 * u) + 'px "Segoe UI", system-ui, sans-serif'; ctx.fillText(f.track.artist || '', bx, by + bs + 0.8 * u, bs * 1.2);
      ctx.globalAlpha = 1;
    }
  }
}

viz.on('frame', function (f) {
  if (!f || !f.size) return;
  var dt = f.dt; if (!(dt > 0)) dt = 0.016; else if (dt > 0.25) dt = 0.25;
  stepAudio(f, dt);
  S.dust = (S.dust + dt * envBass.v * 1.6) % 4000;
  if (gl && !glFailed) { if (glFrame()) drawGL(f, dt); if (!glFailed) return; }
  draw2d(f, dt);
});
