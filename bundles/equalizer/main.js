// ════════════════════════════════════════════════════════════════════════════
// Equalizer: the control surface of a graphic equaliser that plays itself.
//
// Twenty channels, bass to treble. Each is a ladder of 24 domed LEDs with a
// motorised fader beside it; the fader cap IS the peak-hold marker, thrown up
// by a hit, hanging, then gliding home. Turned metal knobs ride the slower
// parts of the music. It displays; it never processes or routes audio.
//
// The ballistics are the instrument and are unchanged from version 1: instant
// attack, 0.94 release per 40 ms, an 18-step hold, 0.004-per-step peak fall,
// lit = round(level * 24). See stepAudio().
//
// Layout of this file: kit blocks (copied from docs/viz-kit), then the audio
// state, the layout, the models, the shaders, the WebGL renderer and the
// Canvas 2D fallback.
// ════════════════════════════════════════════════════════════════════════════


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
  gl.uniform4f(post.fin.u.uB, P.time || 0, P.aberration || 0, P.saturation === undefined ? 1 : P.saturation, P.focus || 0);   // local change: w = edge blur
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


// ── Audio state, shared by both renderers ───────────────────────────────────
var BANDS = 20;
var ROWS = 24;
var level = new Float32Array(BANDS);   // displayed level, after ballistics
var peak = new Float32Array(BANDS);    // peak hold, falls slowly
var hold = new Float32Array(BANDS);    // 40 ms steps left before the peak starts falling
var capPos = new Float32Array(BANDS);  // where each fader cap stands, 0..1
var slow = new Float32Array(BANDS);    // long average per band: the trim knobs
var envBass = envNew(0.08, 0.6), envMid = envNew(0.1, 0.5), envTreble = envNew(0.08, 0.6), envLevel = envNew(0.08, 0.6);
var kickB = beatNew(0.25), snareB = beatNew(0.25), hatB = beatNew(0.16, 0.08);
var S = { time: 0, quiet: 0, wave: -1, waveWait: 0, idle: 0, flash: 0, over: 0, hat: 0, reduced: false };

function stepAudio(f, dt) {
  var bins = viz.bins(BANDS), i;
  var dtScale = dt / 0.04, release = Math.pow(0.94, dtScale), peakFall = 0.004 * dtScale;
  S.time += dt;
  S.reduced = !!f.reducedMotion;
  for (i = 0; i < BANDS; i++) {
    var v = (bins && bins[i]) || 0;
    level[i] = v > level[i] ? v : level[i] * release;
    if (level[i] >= peak[i]) { peak[i] = level[i]; hold[i] = 18; }
    else if (hold[i] > 0) hold[i] -= dtScale;
    else peak[i] = Math.max(0, peak[i] - peakFall);
  }
  var b = f.bands || {}, o = f.onset || {}, lv = f.level || 0;
  envStep(envBass, b.bass || 0, dt); envStep(envMid, b.mid || 0, dt);
  envStep(envTreble, b.treble || 0, dt); envStep(envLevel, lv, dt);
  beatStep(kickB, o.kick || 0, dt, 0.09);
  beatStep(snareB, o.snare || 0, dt, 0.08);
  beatStep(hatB, o.hat || 0, dt, 0.12);
  // A real kick peaks near 0.5: bring a normal hit close to full drive.
  S.over += (Math.min(1, kickB.pulse * 1.7) - S.over) * expK(dt, S.reduced ? 0.12 : 0.004);
  S.flash += (Math.min(1, snareB.pulse * 1.6) - S.flash) * expK(dt, S.reduced ? 0.15 : 0.004);
  S.hat += (Math.min(1, hatB.pulse * 2.5) - S.hat) * expK(dt, S.reduced ? 0.15 : 0.004);

  // Silence: after 5 s the desk tests its faders, one slow wave every 12 s.
  S.quiet = lv > 0.02 ? 0 : S.quiet + dt;
  S.idle += ((S.quiet > 1 ? 1 : 0) - S.idle) * expK(dt, S.quiet > 1 ? 1.5 : 0.25);
  if (S.quiet < 5 || S.reduced) { S.wave = -1; S.waveWait = 0; }
  else if (S.wave >= 0) { S.wave += dt; if (S.wave > 5) { S.wave = -1; S.waveWait = 7; } }
  else { S.waveWait -= dt; if (S.waveWait <= 0) S.wave = 0; }

  var kc = expK(dt, 0.015), ks = expK(dt, 1.2);
  for (i = 0; i < BANDS; i++) {
    var target = peak[i] > 1 ? 1 : peak[i];
    if (S.wave >= 0) {
      var p = (S.wave - i * 0.16) / 1.8;
      if (p > 0 && p < 1) { var s = Math.sin(p * Math.PI); target = Math.max(target, 0.15 * s * s); }
    }
    capPos[i] += (target - capPos[i]) * kc;
    slow[i] += (level[i] - slow[i]) * ks;
  }
}

// Centre frequency of each channel: viz.bins(20) picks one of 64 log bins
// between 30 Hz and 16 kHz, so the labels say exactly what is measured.
var FREQ = [];
(function () {
  for (var i = 0; i < BANDS; i++) {
    var hz = 30 * Math.pow(16000 / 30, (Math.floor(i / BANDS * 64) + 0.5) / 64);
    var mag = Math.pow(10, Math.floor(Math.log(hz) / Math.LN10) - 1), r = Math.round(hz / mag) * mag;
    FREQ.push(r >= 1000 ? (Math.round(r / 100) / 10) + 'k' : String(Math.round(r)));
  }
})();

// ── Layout ──────────────────────────────────────────────────────────────────
// World units: one channel is 1 wide. The panel lies in the XZ plane (y up,
// +z toward the viewer). Three arrangements, chosen by the tile's shape:
//   wide  (2.4:1 and up)  ladders, master section on the right
//   mid                   ladders, a row of trim knobs above them
//   tall  (under 1.15:1)  the same, with the master section underneath
var LX = -0.2, FX = 0.265;            // ladder and fader centres within a channel
var LED_W = 0.235;                    // LED half width
var MAXK = 24;
var knobs = new Float32Array(MAXK * 4);     // x, z, radius, angle
var LAY = {
  key: -1, mode: 0, tilt: 0.55, x0: 0, zb: 0, len: 8, hw: 10, hz: 5, cz: 0, fitW: 10,
  master: false, mx: 0, mzb: 0, mlen: 0, k1x: 0, k1z: 0, k2x: 0, k2z: 0, kr: 1,
  trims: false, tz: 0, header: false, hdz: 0, ledX: 0, ledZ: 0, labels: true, labZ: 0, dist: 20, tgtZ: 0
};

function layout(aspect, cssH) {
  var L = LAY, labels = cssH >= 130;
  var key = Math.round(aspect * 200) * 2 + (labels ? 1 : 0);
  if (key === L.key) return false;
  L.key = key; L.labels = labels;
  L.mode = aspect >= 2.4 ? 0 : aspect >= 1.15 ? 1 : 2;
  var W, D, top, bottom;
  if (L.mode === 0) {
    L.tilt = 0.47; W = aspect > 3.8 ? 28.3 : 26.5;
    D = Math.max(5.6, W / aspect / Math.cos(L.tilt) * 1.02);
    top = 0.62; bottom = labels ? 1.12 : 0.6;
    L.master = true; L.trims = false; L.header = false;
  } else if (L.mode === 1) {
    L.tilt = 0.45; W = 21.9;
    D = Math.max(9.4, W / aspect / Math.cos(L.tilt) * 1.03);
    top = 2.8; bottom = 1.22;
    L.master = false; L.trims = true; L.header = true;
  } else {
    L.tilt = 0.36; W = 21.6;
    D = Math.min(40, W / aspect / Math.cos(L.tilt) * 1.05);
    top = 3.15; bottom = Math.max(7.4, D * 0.30);
    L.master = true; L.trims = true; L.header = true;
  }
  L.hw = W / 2; L.hz = D / 2;
  L.x0 = L.mode === 0 ? -L.hw + 1.68 : -9.5;
  L.zb = L.hz - bottom;
  L.len = D - top - bottom;
  L.labZ = L.zb + 0.63;
  L.tz = -L.hz + top - 1.0;
  L.hdz = -L.hz + 0.62;
  if (L.mode === 0) {
    var ml = L.x0 + 19.95, mr = L.hw - 0.35, mw = mr - ml;
    L.kr = Math.min(0.92, L.len * 0.17);
    L.k1x = L.k2x = ml + mw * 0.36;
    L.mzb = L.zb - 0.4; L.mlen = L.len - 0.65; L.mx = ml + mw * (aspect > 3.8 ? 0.87 : 0.83);
    L.k1z = L.zb - L.len * 0.755; L.k2z = L.zb - L.len * 0.255;
    if (aspect > 3.8) {                          // a very flat strip: knobs side by side
      L.kr = Math.min(0.64, L.len * 0.17);
      L.k1x = ml + mw * 0.18; L.k2x = ml + mw * 0.52; L.k1z = L.k2z = L.zb - L.len * 0.5;
    }
    L.ledX = L.mx; L.ledZ = L.labZ;
  } else {
    var bz = L.zb + 1.2 + (bottom - 1.2) * 0.47;
    L.kr = Math.min(1.75, (bottom - 1.2) * 0.27);
    L.k1x = -6.6; L.k2x = 6.6; L.k1z = L.k2z = bz;
    L.mx = 0; L.mlen = (bottom - 1.2) * 0.60; L.mzb = bz + L.mlen * 0.5;
    L.ledX = L.hw - 1.35; L.ledZ = L.hdz;
  }
  fitCamera(aspect);
  return true;
}

// Distance and target that put the whole panel in frame, perspective included.
var pt = new Float32Array(3);
function fitCamera(aspect) {
  var L = LAY, lo = 5, hi = 210, i, pitch = Math.PI / 2 - L.tilt;
  var gw = L.mode === 0 ? 0.35 : 0.5, gh = L.mode === 0 ? 0.12 : 0.1;
  L.tgtZ = 0;
  for (i = 0; i < 26; i++) {
    var d = (lo + hi) / 2;
    cam.target[0] = cam.target[1] = 0; cam.target[2] = L.tgtZ;
    camOrbit(cam, 0, pitch, d); camUpdate(cam, aspect);
    m4Point(pt, cam.viewProj, L.hw - gw, 0, L.hz - gh);
    var x1 = pt[0], y1 = pt[1];
    m4Point(pt, cam.viewProj, L.hw - gw, 0, -L.hz + gh);
    var y2 = pt[1];
    L.tgtZ -= (y1 + y2) * 0.5 * d * Math.tan(cam.fov / 2) * 0.8;   // centre it vertically
    if (x1 > 1 || (y2 - y1) * 0.5 > 1) lo = d; else hi = d;
  }
  L.dist = hi;
}

// ── Models ──────────────────────────────────────────────────────────────────
// A domed LED lens: a rounded rectangle with a rolled shoulder. The corner a
// vertex belongs to is stored in uv, so the vertex shader can size it freely:
// position = corner * (half - radius) + offset.
function ledMesh() {
  var P = [], N = [], U = [], I = [], per = 4, n = per * 4;
  // radius (0 = the corner's own centre, 1 = full), height, normal tilt
  var R = [[1, 0, 1.4], [1, 0.45, 1.3], [0.86, 0.8, 0.75], [0.45, 0.97, 0.3], [0, 1, 0.12]];
  for (var r = 0; r < R.length; r++) for (var c = 0; c < 4; c++) for (var k = 0; k < per; k++) {
    var a = (c + k / (per - 1)) * Math.PI / 2, ca = Math.cos(a), sa = Math.sin(a);
    var sx = c === 0 || c === 3 ? 1 : -1, sz = c < 2 ? 1 : -1;
    P.push(ca * R[r][0], R[r][1], sa * R[r][0]);
    N.push(ca * Math.sin(R[r][2]), Math.cos(R[r][2]), sa * Math.sin(R[r][2]));
    U.push(sx, sz);
  }
  for (r = 0; r < R.length - 1; r++) for (k = 0; k < n; k++) {
    var p = r * n + k, q = r * n + (k + 1) % n;
    I.push(p, p + n, q, q, p + n, q + n);
  }
  var top = (R.length - 1) * n;
  for (k = 1; k < n - 1; k++) I.push(top, top + k + 1, top + k);
  return meshFixWinding(meshMake(P, N, U, I));
}

// A fader cap: a side profile (long axis z, up y) with a finger dip, swept
// along x, its side edges chamfered. Creases stay sharp, the dip stays smooth.
var CAP_W = 0.2, CAP_D = 0.34, CAP_H = 0.4;     // half width, half depth, height
function capMesh() {
  var prof = [], i, k;
  prof.push(CAP_D, 0, CAP_D * 0.97, CAP_H * 0.55, CAP_D * 0.86, CAP_H * 0.93, CAP_D * 0.8, CAP_H);
  for (i = 0; i <= 14; i++) {                       // the dip
    var t = i / 14 * 2 - 1;
    prof.push(-t * CAP_D * 0.7, CAP_H - 0.115 * (0.5 + 0.5 * Math.cos(t * Math.PI)));
  }
  prof.push(-CAP_D * 0.8, CAP_H, -CAP_D * 0.86, CAP_H * 0.93, -CAP_D * 0.97, CAP_H * 0.55, -CAP_D, 0);
  var n = prof.length / 2, P = [], N = [], U = [], I = [], nz = [], ny = [];
  for (i = 0; i < n - 1; i++) {
    var dz = prof[i * 2 + 2] - prof[i * 2], dy = prof[i * 2 + 3] - prof[i * 2 + 1], l = Math.hypot(dz, dy) || 1;
    nz.push(dy / l); ny.push(-dz / l);
  }
  var bev = 0.045;
  for (i = 0; i < n - 1; i++) for (k = 0; k < 3; k++) {
    // three strips per segment: left chamfer, body, right chamfer
    var b = P.length / 3;
    for (var e = 0; e < 2; e++) for (var s = 0; s < 2; s++) {
      var j = i + e, m = e ? i + 1 : i - 1, az = nz[i], ay = ny[i];
      if (m >= 0 && m < n - 1 && nz[m] * az + ny[m] * ay > 0.86) { az += nz[m]; ay += ny[m]; var q = Math.hypot(az, ay); az /= q; ay /= q; }
      var outer = (k === 0 && s === 0) || (k === 2 && s === 1);
      var x = k === 0 ? (s ? -CAP_W + bev : -CAP_W) : k === 1 ? (s ? CAP_W - bev : -CAP_W + bev) : (s ? CAP_W : CAP_W - bev);
      var z = prof[j * 2], y = prof[j * 2 + 1];
      if (outer) { z -= az * bev; y -= ay * bev; if (y < 0) y = 0; }
      P.push(x, y, z);
      var nx = k === 1 ? 0 : k === 0 ? -0.7 : 0.7, f = k === 1 ? 1 : 0.714;
      N.push(nx, ay * f, az * f); U.push(k === 1 ? 1 : 0, 0);
    }
    I.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
  }
  for (k = -1; k <= 1; k += 2) {                    // flat sides, fanned from low centre
    var c = P.length / 3;
    P.push(k * CAP_W, 0.02, 0); N.push(k, 0, 0); U.push(0, 0);
    for (i = 0; i < n; i++) {
      var w = Math.min(i, n - 2);
      P.push(k * CAP_W, Math.max(0, prof[i * 2 + 1] - ny[w] * bev), prof[i * 2] - nz[w] * bev);
      N.push(k, 0, 0); U.push(0, 0);
      if (i) I.push(c, c + i, c + i + 1);
    }
  }
  return meshFixWinding(meshMake(P, N, U, I));
}

// A turned knob of radius 1: fluted skirt, rolled shoulder, dished top.
function knobMesh() {
  var p = [1.0, 0, 1.0, 0.1, 1.0, 0.1, 0.95, 0.14, 0.95, 0.14, 0.86, 0.2, 0.86, 0.2, 0.8, 0.72, 0.8, 0.72, 0.77, 0.8, 0.7, 0.84, 0.7, 0.84, 0.62, 0.82, 0.3, 0.79, 0.001, 0.785];
  var m = meshLathe(p, 96), segs = 97;
  for (var i = 0; i < m.pos.length / 3; i++) {
    var y = m.pos[i * 3 + 1], r = Math.hypot(m.pos[i * 3], m.pos[i * 3 + 2]);
    if (y > 0.19 && y < 0.81 && r > 0.75) {         // flutes
      var a = (i % segs) / 96 * Math.PI * 2, k = 1 - 0.045 * Math.pow(0.5 + 0.5 * Math.cos(a * 24), 2);
      m.pos[i * 3] *= k; m.pos[i * 3 + 2] *= k;
      var s = 0.5 * Math.sin(a * 24), nx = m.nrm[i * 3], nz = m.nrm[i * 3 + 2];
      if (r > 0.79 && y < 0.75) { m.nrm[i * 3] = nx + Math.sin(a) * -s; m.nrm[i * 3 + 2] = nz + Math.cos(a) * s; }
    }
  }
  return m;
}
function screwMesh() { return meshLathe([1.0, 0, 1.0, 0.18, 0.93, 0.32, 0.8, 0.38, 0.8, 0.38, 0.001, 0.4], 28); }

// ── Shaders ─────────────────────────────────────────────────────────────────
// Everything on the desk is lit by three things: a softbox overhead, one key
// light from the upper left, and the LED ladders themselves.
var GLSL_DESK = [
  'uniform vec4 uCh[20];',     // lit rows, peak row (or -1), cap position 0..1, trim value
  'uniform vec4 uLay;',        // x of channel 0, z of the ladders' bottom, their length, time
  'uniform vec4 uLit;',        // LED light strength, spread, streak position, bass-end boost
  'uniform vec3 uColA, uColB, uTint, uHot;',
  'uniform vec3 uCam;',
  'const vec3 KEY = vec3(-0.42, 0.80, -0.43);',
  // The ramp, accent to accent2. Halfway between two strong hues lies a pale
  // one, and a pale LED just looks white, so take grey out again (hue kept).
  // Colours that really are grey stay grey.
  'vec3 rowCol(float t){',
  '  vec3 c = mix(uColA, uColB, clamp(t, 0.0, 1.0));',
  '  float m = max(c.r, max(c.g, c.b)), n = min(c.r, min(c.g, c.b));',
  '  n *= 0.72 * smoothstep(0.06, 0.35, 1.0 - n / m);',
  '  return (c - n) / (m - n);',
  '}',
  // Light arriving at p (normal N) from the lit part of ladder i, treated as a
  // glowing rod: closest point on it, soft falloff. Returns colour * strength.
  'vec3 ladder(int i, vec3 p, vec3 N, vec3 V, float gloss, inout vec3 spec){',
  '  if (i < 0 || i > 19) return vec3(0.0);',
  '  float lit = uCh[i].x; if (lit < 0.5) return vec3(0.0);',
  '  float top = uLay.y - lit / 24.0 * uLay.z;',
  '  vec3 q = vec3(uLay.x + float(i) - 0.2, 0.16, clamp(p.z, top + 0.12, uLay.y - 0.12));',
  '  vec3 d = q - p; float d2 = dot(d, d); vec3 L = d / sqrt(d2 + 1e-4);',
  '  float e = max(dot(N, L) * 0.8 + 0.2, 0.0) / (0.10 + d2 * uLit.y);',
  '  e *= uLit.x * (1.0 + uLit.w * (1.0 - float(i) / 8.0) * step(float(i), 8.0));',
  '  vec3 c = rowCol((uLay.y - q.z) / uLay.z);',
  '  spec += c * e * pow(max(dot(N, normalize(L + V)), 0.0), gloss);',
  '  return c * e;',
  '}',
  // A dark studio with one long softbox above and behind the desk.
  'vec3 studio(vec3 r, float rough){',
  '  float s = r.z / max(r.y, 0.15) - uLit.z;',
  '  float w = 0.13 + rough * 0.45;',
  '  float box = exp(-s * s / (w * w)) * smoothstep(3.4, 0.6, abs(r.x) / max(r.y, 0.15)) * smoothstep(0.0, 0.3, r.y);',
  '  vec3 c = mix(vec3(0.012), vec3(0.085), smoothstep(-0.2, 1.0, r.y)) + uTint * 0.05;',
  '  return c + (vec3(0.9, 0.92, 0.95) + uTint * 0.3) * box * (1.15 - rough * 0.55);',
  '}',
  ''
].join('\n');

var VS_PANEL = [
  '#version 300 es',
  'precision highp float;',
  'uniform mat4 uVP;',
  'out vec3 vW;',
  'void main(){',
  '  vec2 c = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1)) * 2.0 - 1.0;',
  '  vW = vec3(c.x * 60.0, 0.0, -c.y * 60.0);',
  '  gl_Position = uVP * vec4(vW, 1.0);',
  '}'
].join('\n');

var FS_PANEL = [
  '#version 300 es',
  'precision highp float;',
  'in vec3 vW;',
  'out vec4 o;',
  GLSL_NOISE,
  GLSL_DESK,
  'uniform vec4 uPanel;',      // half width, half depth, print visible, trims on
  'uniform vec4 uMaster;',     // fader x, bottom z, length, cap position (length 0: none)
  'uniform vec4 uKA, uKB;',    // the two big knobs: x, z, radius, value 0..1
  'uniform vec4 uPow;',        // power LED x, z, brightness, trim row z
  'uniform vec3 uBg;',
  'uniform sampler2D uPrint;',
  'float box2(vec2 p, vec2 b, float r){ vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }',
  // A real recess: follow the view ray down into a box-shaped slot and find
  // whether it lands on the floor or on a wall. p is relative to the centre.
  'float slot(vec2 p, vec2 b, float depth, vec3 V, out float wall){',
  '  vec2 dir = -V.xz / V.y;',                                   // sideways travel per unit of depth
  '  vec2 t = (sign(dir) * b - p) / (dir + sign(dir) * 1e-4);',
  '  float hit = min(t.x, t.y);',
  '  wall = step(hit, depth);',
  '  return min(hit, depth) / depth;',
  '}',
  'float capShadow(vec2 p, vec2 c, float s){',
  '  vec2 q = p - c - vec2(0.13, 0.15) * s;',
  '  return 1.0 - 0.78 * smoothstep(0.24, -0.12, box2(q, vec2(0.2, 0.36) * s, 0.12) / s);',
  '}',
  'float knobShadow(vec2 p, vec2 c, float r){',
  '  vec2 q = p - c - vec2(0.22, 0.24) * r;',
  '  return 1.0 - 0.8 * smoothstep(1.35, 0.8, length(q) / r);',
  '}',
  'vec3 dial(vec2 p, vec4 k, float aa){',                        // the ring of light round a big knob
  '  vec2 d = p - k.xy; float r = length(d) / k.z;',
  '  if (r > 1.6 || r < 1.1) return vec3(0.0);',
  '  float a = atan(d.x, -d.y) / 4.712389 + 0.5;',               // 0..1 over 270 degrees
  '  float n = 24.0, i = floor(a * n + 0.5);',
  '  if (i < 0.0 || i > n) return vec3(0.0);',
  '  float ang = (i / n - 0.5) * 4.712389; vec2 c = vec2(sin(ang), -cos(ang)) * 1.34 * k.z;',
  '  float e = length(d - c) - 0.052 * k.z;',
  '  float on = step(i / n, k.w - 0.012), g = exp(-max(e, 0.0) / (0.07 * k.z));',
  '  vec3 col = rowCol(i / n);',
  '  return col * (smoothstep(aa, -aa, e) * (on * 2.2 + 0.05) + on * g * 0.16);',
  '}',
  'void main(){',
  '  vec2 p = vW.xz; vec3 V = normalize(uCam - vW);',
  '  float aa = max(fwidth(p.x), fwidth(p.y)) * 0.75;',
  '  float edge = box2(p, uPanel.xy, 0.28);',
  '  float chf = p.x - uLay.x + 0.5; int ci = int(floor(chf)); float lx = fract(chf) - 0.5;',
  '  vec3 spec = vec3(0.0), glow = vec3(0.0);',
  '  if (edge > aa) {',                                          // the table under the desk
  '    float dk = exp(-edge * 0.55);',
  '    for (int k = -1; k <= 1; k++) glow += ladder(clamp(ci + k, 0, 19), vec3(p.x, -0.5, p.y), vec3(0.0, 1.0, 0.0), V, 8.0, spec);',
  '    o = vec4((uBg * 1.6 + vec3(0.004)) * (0.35 + dk) * smoothstep(-0.1, 1.1, edge) + glow * 0.09 * dk, 1.0); return;',
  '  }',
  '  vec3 N = vec3(0.0, 1.0, 0.0);',
  '  float bev = smoothstep(-0.15, -0.02, edge);',
  '  vec2 en = abs(p.x) - uPanel.x > abs(p.y) - uPanel.y ? vec2(sign(p.x), 0.0) : vec2(0.0, sign(p.y));',
  // Brushing: long streaks along x. Each octave fades out before it aliases.
  '  float fz = fwidth(p.y);',
  '  float s1 = vnoise2(vec2(p.x * 0.35, p.y * 26.0)) - 0.5, s2 = vnoise2(vec2(p.x * 0.8 + 7.0, p.y * 71.0)) - 0.5, s3 = vnoise2(vec2(p.x * 1.7, p.y * 163.0)) - 0.5;',
  '  float br = s1 * 0.5 * smoothstep(0.5, 0.1, fz * 26.0) + s2 * 0.7 * smoothstep(0.6, 0.15, fz * 71.0) + s3 * 0.6 * smoothstep(0.6, 0.15, fz * 163.0);',
  '  N = normalize(vec3(0.0, 1.0, br * 0.20));',
  '  N = normalize(mix(N, normalize(vec3(en.x, 0.8, en.y)), bev));',
  '  vec3 metal = vec3(0.022) * (1.0 + br * 1.5) + uTint * 0.006;',
  '  float wear = vnoise2(p * 0.45 + 3.0);',
  '  vec3 R = reflect(-V, N);',
  '  vec3 col = metal * (0.10 + 0.32 * max(dot(N, KEY), 0.0));',
  '  col += studio(R, 0.06 + wear * 0.22) * max(0.085 + br * 0.17, 0.012) * (1.0 + bev * 4.0);',
  // Shadows of the caps and knobs, from the key light.
  '  float sh = 1.0;',
  '  for (int k = -1; k <= 0; k++) { int i = ci + k; if (i >= 0 && i < 20) sh *= capShadow(p, vec2(uLay.x + float(i) + 0.265, uLay.y - uCh[i].z * uLay.z), 1.0); }',
  '  if (uMaster.z > 0.0) {',
  '    sh *= capShadow(p, vec2(uMaster.x, uMaster.y - uMaster.w * uMaster.z), 1.7);',
  '    sh *= knobShadow(p, uKA.xy, uKA.z) * knobShadow(p, uKB.xy, uKB.z);',
  '  }',
  '  if (uPanel.w > 0.5) for (int k = -1; k <= 0; k++) { int i = ci + k; if (i >= 0 && i < 20) sh *= knobShadow(p, vec2(uLay.x + float(i), uPow.w), 0.36); }',
  '  col *= sh;',
  // LED light washing over the metal.
  '  for (int k = -2; k <= 2; k++) glow += ladder(ci + k, vec3(p.x, 0.0, p.y), N, V, 24.0, spec);',
  '  col += glow * max(0.085 + br * 0.12, 0.0) * (0.3 + 0.7 * sh);',
  // Print: scale, frequencies, lettering. Paint on metal, lit by the same lights.
  '  float ink = texture(uPrint, vec2(p.x / uPanel.x, p.y / uPanel.y) * 0.5 + 0.5).r * uPanel.z;',
  '  vec3 inkCol = (vec3(0.26) + uHot * 0.12) * (0.5 + 0.5 * sh) + glow * 0.22;',
  '  col = mix(col, inkCol, ink);',
  // Slots: LED wells and fader tracks.
  '  float zc = uLay.y - uLay.z * 0.5, w;',
  '  if (ci >= 0 && ci < 20) {',
  '    vec2 q = vec2(lx + 0.2, p.y - zc), b = vec2(0.285, uLay.z * 0.5 + 0.055);',
  '    float d = box2(q, b, 0.07);',
  '    col += (vec3(0.05) + glow * 0.05) * smoothstep(0.035 + aa, 0.0, abs(d - 0.02)) * step(0.0, q.x * 0.6 + q.y / uLay.z + 0.2);',
  '    if (d < aa) { float t = slot(q, b, 0.12, V, w); vec3 in0 = vec3(0.004) + glow * mix(0.012, 0.03, w) + w * 0.008; col = mix(in0, col, smoothstep(-aa, aa, d)); }',
  '    q = vec2(lx - 0.265, p.y - zc); b = vec2(0.055, uLay.z * 0.5 + 0.26);',
  '    d = box2(q, b, 0.05);',
  '    col += (vec3(0.07) + glow * 0.08) * smoothstep(0.02 + aa, 0.0, abs(d - 0.012)) * (q.x > 0.0 ? 1.0 : 0.35);',
  '    if (d < aa) { float t = slot(q, b, 0.3, V, w); vec3 in0 = vec3(0.003) + glow * w * 0.05 * (1.0 - t * 0.6); col = mix(in0, col, smoothstep(-aa, aa, d)); }',
  '  }',
  '  if (uMaster.z > 0.0) {',
  '    vec2 q = p - vec2(uMaster.x, uMaster.y - uMaster.z * 0.5), b = vec2(0.09, uMaster.z * 0.5 + 0.4);',
  '    float d = box2(q, b, 0.08);',
  '    col += vec3(0.07) * smoothstep(0.03 + aa, 0.0, abs(d - 0.018)) * (q.x > 0.0 ? 1.0 : 0.35);',
  '    if (d < aa) { float t = slot(q, b, 0.4, V, w); col = mix(vec3(0.003) + w * 0.012 * (1.0 - t), col, smoothstep(-aa, aa, d)); }',
  '    col += dial(p, uKA, aa) + dial(p, uKB, aa);',
  '  }',
  // Trim-knob value arcs.
  '  if (uPanel.w > 0.5 && ci >= 0 && ci < 20) {',
  '    vec2 q = vec2(lx, p.y - uPow.w); float r = length(q), a = atan(q.x, -q.y) / 4.712389 + 0.5;',
  '    float ring = smoothstep(0.022 + aa, 0.022 - aa, abs(r - 0.435)) * step(0.0, a) * step(a, 1.0);',
  '    float v = uCh[ci].w, on = smoothstep(v + 0.02, v - 0.02, a);',
  '    col += rowCol(a) * ring * (0.035 + on * 1.3);',
  '    col += rowCol(v) * exp(-abs(r - 0.435) * 9.0) * on * step(0.0, a) * 0.07;',
  '  }',
  // Power LED: a jewel in a turned ring.
  '  { vec2 q = p - uPow.xy; float r = length(q);',
  '    col = mix(col, vec3(0.16) + 0.3 * smoothstep(0.1, -0.1, q.y + q.x), smoothstep(aa, -aa, abs(r - 0.125) - 0.022));',
  '    col = mix(col, rowCol(0.0) * (0.25 + uPow.z * 2.6 * exp(-r * r * 60.0)) + 0.2 * exp(-dot(q + 0.035, q + 0.035) * 2500.0), smoothstep(0.1 + aa, 0.1 - aa, r));',
  '    col += rowCol(0.0) * uPow.z * 0.22 * exp(-r * 5.0); }',
  '  o = vec4(max(col, 0.0) * smoothstep(aa, -aa, edge), 1.0);',
  '}'
].join('\n');

var VS_LED = [
  '#version 300 es',
  'precision highp float;',
  'layout(location = 0) in vec3 aPos;',
  'layout(location = 1) in vec3 aNrm;',
  'layout(location = 2) in vec2 aCorner;',
  'uniform mat4 uVP;',
  GLSL_DESK,
  'uniform vec4 uLed;',        // half width, half depth, corner radius, height
  'uniform vec4 uFx;',         // kick over-drive, snare flash, hat shimmer, ghost brightness
  'out vec3 vW; out vec3 vN; out vec2 vQ;',
  'flat out vec4 vE;',         // colour, and how lit it is
  'flat out float vPeak;',
  'void main(){',
  '  int ch = gl_InstanceID / 24, row = gl_InstanceID - ch * 24; float r = float(row);',
  '  vec3 c = vec3(uLay.x + float(ch) - 0.2, -0.03, uLay.y - (r + 0.5) / 24.0 * uLay.z);',
  '  vec2 h = uLed.xy;',
  '  vec2 xz = aCorner * (h - uLed.z) + aPos.xz * uLed.z;',
  // The top cap sits inboard so the dome is broad, not just a rounded rim.
  '  vQ = xz / h;',
  '  vW = c + vec3(xz.x, aPos.y * uLed.w, xz.y);',
  '  vN = aNrm;',
  '  float lit = r < uCh[ch].x - 0.5 ? 1.0 : 0.0;',
  '  vPeak = (abs(r - uCh[ch].y) < 0.5 && r > uCh[ch].x - 0.5) ? 1.0 : 0.0;',
  '  float e = lit * (1.0 + 0.35 * uFx.x) + vPeak * (1.0 + 1.6 * uFx.y);',
  '  if (e < 0.5) {',
  '    e = uFx.w;',
  '    if (row > 21 && ch > 12) e += uFx.w * 1.2 * uFx.z * (0.4 + 0.6 * fract(sin(float(gl_InstanceID) * 12.9 + floor(uLay.w * 14.0)) * 43758.5));',
  '  }',
  '  vE = vec4(mix(rowCol(r / 23.0), uHot, vPeak * uFx.y * 0.7), e);',
  '  gl_Position = uVP * vec4(vW, 1.0);',
  '}'
].join('\n');

var FS_LED = [
  '#version 300 es',
  'precision highp float;',
  GLSL_DESK,
  'in vec3 vW; in vec3 vN; in vec2 vQ;',
  'flat in vec4 vE; flat in float vPeak;',
  'out vec4 o;',
  'void main(){',
  '  vec3 V = normalize(uCam - vW);',
  '  vec2 dome = vQ * 0.16 + vQ * vQ * vQ * 0.75;',                     // the dome
  '  vec3 N = normalize(mix(vN, vec3(dome.x, 1.0, dome.y), smoothstep(0.35, 0.8, vN.y)));',
  '  float on = smoothstep(0.3, 0.9, vE.w);',
  '  vec2 q = vQ;',
  '  float die = exp(-(q.x * q.x * 2.2 + q.y * q.y * 1.5));',            // hot centre behind the lens
  '  float body = 0.34 + 0.62 * die;',
  '  float rim = smoothstep(1.02, 0.72, max(abs(q.x), abs(q.y)));',
  '  body *= mix(0.55, 1.0, rim);',
  '  vec3 col = vE.rgb * vE.w * mix(1.0, 1.4, on) * mix(0.55 + 0.45 * die, body, on);',
  '  col += mix(vE.rgb, vec3(1.0), 0.15) * on * die * die * 0.35 * vE.w;',
  '  float f = 0.04 + 0.5 * pow(1.0 - max(dot(N, V), 0.0), 4.0);',
  '  vec3 R = reflect(-V, N);',
  '  col += studio(R, 0.12) * (f * 1.3 + 0.02);',
  '  col += vec3(0.5) * pow(max(dot(N, normalize(KEY + V)), 0.0), 160.0) * 0.5;',
  '  o = vec4(col, 1.0);',
  '}'
].join('\n');

var VS_CAP = [
  '#version 300 es',
  'precision highp float;',
  'layout(location = 0) in vec3 aPos;',
  'layout(location = 1) in vec3 aNrm;',
  'uniform mat4 uVP;',
  GLSL_DESK,
  'uniform vec4 uMaster;',
  'out vec3 vW; out vec3 vN; out vec3 vL; flat out int vI;',
  'void main(){',
  '  int i = gl_InstanceID; float s = 1.0; vec3 c;',
  '  if (i < 20) c = vec3(uLay.x + float(i) + 0.265, 0.02, uLay.y - uCh[i].z * uLay.z);',
  '  else { s = 1.7; c = vec3(uMaster.x, 0.02, uMaster.y - uMaster.w * uMaster.z); }',
  '  vL = aPos; vN = aNrm; vI = i;',
  '  vW = c + aPos * vec3(s * (i < 20 ? 1.0 : 1.15), s * 0.9, s);',
  '  gl_Position = uVP * vec4(vW, 1.0);',
  '}'
].join('\n');

var FS_CAP = [
  '#version 300 es',
  'precision highp float;',
  GLSL_DESK,
  'uniform vec4 uFx;',
  'in vec3 vW; in vec3 vN; in vec3 vL; flat in int vI;',
  'out vec4 o;',
  'void main(){',
  '  vec3 N = normalize(vN), V = normalize(uCam - vW), R = reflect(-V, N);',
  '  float ao = smoothstep(-0.05, 0.3, vL.y) * 0.75 + 0.25;',
  '  float grip = 0.0, az = abs(vL.z);',
  // Fine ribs across the finger dip, faded before they alias.
  '  float fw = fwidth(vL.z) * 34.0;',
  '  grip = sin(vL.z * 34.0 * 6.2831853 * 0.5) * smoothstep(0.8, 0.25, fw) * step(az, 0.23) * step(0.2, vL.y);',
  '  N = normalize(N + vec3(0.0, 0.0, grip * 0.22)); R = reflect(-V, N);',
  '  vec3 alb = vec3(0.50, 0.51, 0.53) * 0.62 + uTint * 0.10;',
  '  vec3 col = alb * (0.10 + 0.62 * max(dot(N, KEY), 0.0));',
  '  col += studio(R, 0.3) * alb * 1.5;',
  '  col += vec3(0.8) * alb * pow(max(dot(N, normalize(KEY + V)), 0.0), 40.0);',
  // The ladder beside it paints its left flank; the next channel, its right.
  '  vec3 spec = vec3(0.0), g = vec3(0.0);',
  '  if (vI < 20) { g = ladder(vI, vW, N, V, 18.0, spec) + ladder(vI + 1, vW, N, V, 18.0, spec) + ladder(vI - 1, vW, N, V, 18.0, spec) * 0.3; }',
  '  else g = ladder(19, vW, N, V, 18.0, spec);',
  '  col = col * ao + g * alb * 0.34 + spec * 0.22;',
  '  float aw = fwidth(vL.z), line = smoothstep(0.034 + aw, 0.034 - aw, az) * step(0.12, vL.y);',
  '  col = mix(col, uHot * (0.75 + 2.6 * uFx.y) * (vI < 20 ? 1.0 : 1.1), line);',
  '  o = vec4(col, 1.0);',
  '}'
].join('\n');

var VS_KNOB = [
  '#version 300 es',
  'precision highp float;',
  'layout(location = 0) in vec3 aPos;',
  'layout(location = 1) in vec3 aNrm;',
  'uniform mat4 uVP;',
  'uniform vec4 uKnob[24];',   // x, z, radius, angle
  'uniform float uTall;',
  'out vec3 vW; out vec3 vN; out vec3 vL; flat out vec4 vK;',
  'void main(){',
  '  vec4 k = uKnob[gl_InstanceID]; float c = cos(k.w), s = sin(k.w);',
  '  vec3 p = vec3(aPos.x * c - aPos.z * s, aPos.y, aPos.x * s + aPos.z * c);',
  '  vN = vec3(aNrm.x * c - aNrm.z * s, aNrm.y, aNrm.x * s + aNrm.z * c);',
  '  vL = aPos; vK = k;',
  '  vW = vec3(k.x, 0.0, k.y) + p * vec3(k.z, k.z * uTall, k.z);',
  '  gl_Position = uVP * vec4(vW, 1.0);',
  '}'
].join('\n');

var FS_KNOB = [
  '#version 300 es',
  'precision highp float;',
  GLSL_DESK,
  'uniform float uScrew;',
  'uniform vec4 uFx;',
  'in vec3 vW; in vec3 vN; in vec3 vL; flat in vec4 vK;',
  'out vec4 o;',
  'void main(){',
  '  vec3 N = normalize(vN), V = normalize(uCam - vW);',
  '  float r = length(vL.xz), top = smoothstep(0.75, 0.9, N.y);',
  '  vec2 rd = (vW.xz - vK.xy) / max(length(vW.xz - vK.xy), 1e-4);',
  '  vec3 alb = mix(vec3(0.12), vec3(0.46, 0.47, 0.49), top) + uTint * 0.07;',
  '  float ao = smoothstep(-0.1, 0.5, vL.y) * 0.7 + 0.3;',
  '  vec3 col = alb * (0.08 + 0.45 * max(dot(N, KEY), 0.0));',
  // Turned metal: circular grooves smear the light into two bright fans.
  '  vec3 T = vec3(-rd.y, 0.0, rd.x), H = normalize(KEY + V);',
  '  float fan = pow(max(1.0 - pow(dot(T, normalize(vec3(-0.75, 0.0, -0.5))), 2.0), 0.0), 14.0) + 0.6 * pow(max(1.0 - pow(dot(T, normalize(vec3(0.35, 0.0, -0.9))), 2.0), 0.0), 26.0);',
  '  float gr = 0.5 + 0.5 * sin(r * 150.0); gr = mix(gr, 0.5, smoothstep(0.2, 0.7, fwidth(r) * 24.0));',
  '  col += alb * top * (fan * (0.75 + 0.5 * gr) * 0.9 + 0.12 * gr) * smoothstep(0.0, 0.12, r);',
  '  col += studio(reflect(-V, N), 0.3) * alb * mix(1.8, 0.8, top);',
  '  vec3 spec = vec3(0.0), g = vec3(0.0); int ci = int(floor(vK.x - uLay.x + 0.5));',
  '  if (ci > 19) g = ladder(19, vW, N, V, 12.0, spec);',
  '  else if (ci >= 0) { g = ladder(ci, vW, N, V, 12.0, spec) + ladder(ci + 1, vW, N, V, 12.0, spec) + ladder(ci - 1, vW, N, V, 12.0, spec); }',
  '  col = col * ao + g * alb * 0.35 + spec * 0.2;',
  '  if (uScrew > 0.5) {',                                       // hex socket
  '    vec2 h = abs(vL.xz); float hx = max(h.x * 0.866 + h.y * 0.5, h.y);',
  '    float a2 = fwidth(hx); col = mix(col, vec3(0.006) + 0.03 * smoothstep(0.1, 0.46, vL.z), smoothstep(0.46 + a2, 0.46 - a2, hx) * step(0.36, vL.y));',
  '  } else {',                                                  // pointer line, pointing at -z when the angle is 0
  '    float a2 = fwidth(vL.x), a3 = fwidth(vL.z);',
  '    float ln = smoothstep(0.055 + a2, 0.055 - a2, abs(vL.x)) * smoothstep(-0.3 + a3, -0.3 - a3, vL.z) * step(0.25, vL.y);',
  '    col = mix(col, uHot * 1.5, ln);',
  '  }',
  '  o = vec4(col, 1.0);',
  '}'
].join('\n');

// ── Printed lettering ───────────────────────────────────────────────────────
var PR = { canvas: null, tex: null, gen: -1, key: -1, w: 0, wait: 0 };
function printPanel(dt) {
  var L = LAY;
  var want = Math.max(1024, Math.min(4096, Math.ceil(glW * 1.35 / 512) * 512));
  if (PR.gen === glGen && PR.key === L.key && PR.w === want) return;
  if (PR.gen === glGen && PR.wait > 0) { PR.wait -= dt; return; }   // a live resize: do not redraw every frame
  PR.wait = 0.2;
  if (!PR.canvas) PR.canvas = document.createElement('canvas');
  var c = PR.canvas, s = want / (L.hw * 2), h = Math.min(4096, Math.round(L.hz * 2 * s)), i, k;
  c.width = want; c.height = h;
  var x = c.getContext('2d');
  x.fillStyle = '#000'; x.fillRect(0, 0, want, h);
  x.setTransform(s, 0, 0, s, L.hw * s, L.hz * s);
  x.fillStyle = '#fff'; x.textBaseline = 'middle'; x.textAlign = 'center';
  var FONT = '"Bahnschrift","DIN Alternate","Segoe UI",Arial,sans-serif';
  function text(str, px, pz, size, weight, align, space) {
    x.save(); x.translate(px, pz); x.scale(0.01, 0.01);
    x.font = (weight || 600) + ' ' + Math.round(size * 100) + 'px ' + FONT;
    if ('letterSpacing' in x) x.letterSpacing = Math.round((space || 0) * size * 100) + 'px';
    x.textAlign = align || 'center'; x.fillText(str, 0, 0); x.restore();
  }
  function rect(a, b, w, d, al) { x.globalAlpha = al; x.fillRect(a - w / 2, b - d / 2, w, d); x.globalAlpha = 1; }
  // Fader travel: 0 at the bottom, 1 at the top, matching the caps' centres.
  for (i = 0; i < BANDS; i++) for (k = 0; k <= 20; k++) {
    var z = L.zb - k / 20 * L.len, big = k % 5 === 0;
    rect(L.x0 + i + FX + 0.155, z, big ? 0.13 : 0.07, big ? 0.035 : 0.022, big ? 0.75 : 0.38);
    rect(L.x0 + i + FX - 0.125, z, big ? 0.08 : 0.05, big ? 0.035 : 0.022, big ? 0.6 : 0.3);
  }
  if (L.labels) {
    for (i = 0; i < BANDS; i++) text(FREQ[i], L.x0 + i + 0.02, L.labZ, 0.36, 600);
    for (k = 0; k <= 4; k++) text(String(k * 25), L.x0 - 0.6, L.zb - k / 4 * L.len, 0.25, 600, 'right');
  }
  if (L.master && L.labels) {
    if (L.mode === 0) {
      rect(L.x0 + 19.86, 0, 0.03, L.hz * 2 - 0.9, 0.35);
      text('BASS', L.k1x, L.k1z + L.kr * 1.5, 0.27, 600, 'center', 0.12);
      text('TREBLE', L.k2x, L.k2z + L.kr * 1.5, 0.27, 600, 'center', 0.12);
    } else {
      rect(0, L.zb + 1.12, L.hw * 2 - 1.4, 0.03, 0.35);
      text('BASS', L.k1x, L.k1z + L.kr * 1.55, 0.5, 600, 'center', 0.12);
      text('TREBLE', L.k2x, L.k2z + L.kr * 1.55, 0.5, 600, 'center', 0.12);
      text('LEVEL', L.mx, L.mzb + 0.95, 0.5, 600, 'center', 0.12);
    }
    for (k = 0; k <= 20; k++) {
      var mz = L.mzb - k / 20 * L.mlen, bg = k % 5 === 0;
      rect(L.mx + 0.36, mz, bg ? 0.28 : 0.15, 0.03, bg ? 0.75 : 0.4);
      rect(L.mx - 0.36, mz, bg ? 0.28 : 0.15, 0.03, bg ? 0.75 : 0.4);
    }
  }
  if (L.header) {
    text('GRAPHIC EQUALIZER', -L.hw + 1.25, L.hdz, 0.42, 700, 'left', 0.16);
    text('20 BAND', L.hw - 1.75, L.hdz, 0.3, 600, 'right', 0.16);
    rect(0, L.hdz + 0.5, L.hw * 2 - 1.4, 0.03, 0.35);
  }
  if (PR.gen !== glGen || !PR.tex) {
    PR.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, PR.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    var an = gl.getExtension('EXT_texture_filter_anisotropic');
    if (an) gl.texParameteri(gl.TEXTURE_2D, an.TEXTURE_MAX_ANISOTROPY_EXT, 4);
  }
  gl.bindTexture(gl.TEXTURE_2D, PR.tex);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, c);
  gl.generateMipmap(gl.TEXTURE_2D);
  c.width = c.height = 1;                       // give the memory back
  PR.gen = glGen; PR.key = L.key; PR.w = want;
}

// ── WebGL renderer ──────────────────────────────────────────────────────────
var G = null, glFailed = false, builtGen = -1;
var cam = camNew(19, 1, 220);
var gov = govNew({ budgetMs: 9 });
var Q_MSAA = [4, 4, 4, 2, 0];
var POST = { exposure: 1, bloom: 0.5, threshold: 1.0, knee: 0.5, radius: 1, vignette: 0.42, grain: 0.022, aberration: 0, saturation: 1.05, time: 0, focus: 0.0022 };
var chan = new Float32Array(BANDS * 4), screws = new Float32Array(MAXK * 4);
var ledA = new Float32Array(3), ledB = new Float32Array(3), tint = new Float32Array(3), hotC = new Float32Array(3);

// The near and far edges of the desk fall slightly out of focus: the final
// pass gets an eight-tap blur whose radius grows away from the middle.
GLSL_POST_FINAL = GLSL_POST_FINAL.replace('c = texture(uScene, vUv).rgb;', [
  'c = texture(uScene, vUv).rgb;',
  'float bl = smoothstep(0.30, 0.52, abs(q.y - 0.02)) * uB.w;',
  'if (bl > 0.0) { vec2 px = vec2(0.75 * float(textureSize(uScene, 0).y) / float(textureSize(uScene, 0).x), 1.0) * bl;',
  '  c += texture(uScene, vUv + px * vec2(1.0, 0.0)).rgb + texture(uScene, vUv - px * vec2(1.0, 0.0)).rgb + texture(uScene, vUv + px * vec2(0.0, 1.0)).rgb + texture(uScene, vUv - px * vec2(0.0, 1.0)).rgb;',
  '  c += texture(uScene, vUv + px * 0.7).rgb + texture(uScene, vUv - px * 0.7).rgb + texture(uScene, vUv + px * vec2(0.7, -0.7)).rgb + texture(uScene, vUv + px * vec2(-0.7, 0.7)).rgb;',
  '  c /= 9.0; }'
].join('\n'));

function buildGL() {
  postInit({ samples: 4, levels: 5 });
  return {
    pPanel: glProgram(VS_PANEL, FS_PANEL, 'panel'), pLed: glProgram(VS_LED, FS_LED, 'leds'),
    pCap: glProgram(VS_CAP, FS_CAP, 'caps'), pKnob: glProgram(VS_KNOB, FS_KNOB, 'knobs'),
    led: glMesh(ledMesh()), cap: glMesh(capMesh()), knob: glMesh(knobMesh()), screw: glMesh(screwMesh())
  };
}

// An LED is bright whatever the album cover looks like: keep the hue, bring
// the strongest channel to 1, and deepen pale colours a little so they do not
// all burn out to white.
function ledColour(o, c) {
  colSat(o, c, 1.5);
  var m = Math.max(o[0], o[1], o[2], 1e-3);
  o[0] /= m; o[1] /= m; o[2] /= m;
  return o;
}

function deskUniforms(u) {
  gl.uniformMatrix4fv(u.uVP, false, cam.viewProj);
  gl.uniform4fv(u.uCh, chan);
  gl.uniform4f(u.uLay, LAY.x0, LAY.zb, LAY.len, S.time % 1000);
  gl.uniform4f(u.uLit, 0.30 + S.over * 0.12, 5.2 - Math.min(1, envMid.v * 1.6) * 3.0, streakPos, envBass.v * 1.2);
  gl.uniform3fv(u.uColA, ledA); gl.uniform3fv(u.uColB, ledB);
  gl.uniform3fv(u.uTint, tint); gl.uniform3fv(u.uHot, hotC);
  gl.uniform3fv(u.uCam, cam.eye);
  gl.uniform4f(u.uFx, S.over, S.flash, S.hat, 0.075);
}
var streakPos = -0.9;
function angleOf(v) { return (clamp01(v) - 0.5) * 4.712389; }

function drawGL(f, dt) {
  var i, u, L = LAY, aspect = glW / glH;
  if (builtGen !== glGen) {
    try { G = buildGL(); builtGen = glGen; } catch (err) {
      if (gl.isContextLost()) return;   // lost while building: try again once it is back
      glFailed = true; G = null;
      if (typeof console !== 'undefined') console.error('equalizer: WebGL set-up failed, using 2D. ' + (err && err.message));
      return;
    }
  }
  if (colTheme(f.theme).changed) {
    ledColour(ledA, colT.accent); ledColour(ledB, colT.accent2);
    tint.set(colT.support); colCap(tint, 0.4);
    colMix(hotC, colT.highlight, colWhite, 0.6);
  }
  layout(aspect, f.size.height);
  printPanel(dt);

  // Values to shader. The rounding here is the instrument's: do not touch.
  for (i = 0; i < BANDS; i++) {
    var lit = Math.round(level[i] * ROWS), pr = Math.min(ROWS - 1, Math.round(peak[i] * ROWS) - 1);
    chan[i * 4] = lit > ROWS ? ROWS : lit;
    chan[i * 4 + 1] = pr >= 0 && pr >= lit ? pr : -1;
    chan[i * 4 + 2] = capPos[i];
    chan[i * 4 + 3] = clamp01(slow[i] * 1.15);
  }
  var bassV = clamp01(envBass.v * 1.25), trebV = clamp01(envTreble.v * 1.5), lvl = clamp01(envLevel.v * 0.95);
  var n = 0;
  if (L.trims) for (i = 0; i < BANDS; i++, n++) {
    knobs[n * 4] = L.x0 + i; knobs[n * 4 + 1] = L.tz; knobs[n * 4 + 2] = 0.33; knobs[n * 4 + 3] = angleOf(chan[i * 4 + 3]);
  }
  if (L.master) {
    knobs[n * 4] = L.k1x; knobs[n * 4 + 1] = L.k1z; knobs[n * 4 + 2] = L.kr; knobs[n * 4 + 3] = angleOf(bassV); n++;
    knobs[n * 4] = L.k2x; knobs[n * 4 + 1] = L.k2z; knobs[n * 4 + 2] = L.kr; knobs[n * 4 + 3] = angleOf(trebV); n++;
  }

  govBegin(gov);
  var scale = Math.min(1, 1440 / glH) * gov.scale;
  postSamples(Q_MSAA[gov.level]);
  postResize(Math.round(glW * scale), Math.round(glH * scale));

  // The camera sways like somebody leaning over the desk.
  var sway = S.reduced ? 0 : 1, a = S.time * 0.14;
  var yaw = Math.sin(a) * 0.02 * sway, pitch = Math.PI / 2 - L.tilt + Math.sin(a * 0.73 + 1) * 0.02 * sway;
  cam.target[0] = 0; cam.target[1] = 0; cam.target[2] = L.tgtZ;
  camOrbit(cam, yaw, pitch, L.dist * 1.03);
  camUpdate(cam, aspect);
  streakPos = -Math.tan(L.tilt) - 0.16 + Math.sin(S.time * 0.11) * 0.16 * sway;

  postBegin();
  gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE); gl.disable(gl.DEPTH_TEST);
  gl.depthMask(true); gl.clearDepth(1);
  gl.clearColor(colT.bg[0] * 0.4, colT.bg[1] * 0.4, colT.bg[2] * 0.4, 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

  gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
  gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK);

  // 1. 480 LEDs.
  var rowH = L.len / ROWS * 0.5;
  u = G.pLed.u; gl.useProgram(G.pLed.prog);
  deskUniforms(u);
  gl.uniform4f(u.uLed, LED_W, rowH * 0.76, Math.min(rowH * 0.42, 0.085), 0.085);
  glDraw(G.led, BANDS * ROWS);

  // 2. Fader caps, the master's last.
  u = G.pCap.u; gl.useProgram(G.pCap.prog);
  deskUniforms(u);
  gl.uniform4f(u.uMaster, L.mx, L.mzb, L.mlen, lvl);
  glDraw(G.cap, L.master ? BANDS + 1 : BANDS);

  // 3. Knobs and screws.
  u = G.pKnob.u; gl.useProgram(G.pKnob.prog);
  deskUniforms(u);
  gl.uniform4fv(u.uKnob, knobs);
  gl.uniform1f(u.uTall, 1); gl.uniform1f(u.uScrew, 0);
  if (n) glDraw(G.knob, n);
  for (i = 0; i < 4; i++) {
    screws[i * 4] = (i & 1 ? 1 : -1) * (L.hw - 0.42); screws[i * 4 + 1] = (i & 2 ? 1 : -1) * (L.hz - 0.42);
    screws[i * 4 + 2] = 0.17; screws[i * 4 + 3] = i * 1.7 + 0.4;
  }
  gl.uniform4fv(u.uKnob, screws);
  gl.uniform1f(u.uScrew, 1);
  glDraw(G.screw, 4);

  // 4. The panel, last and only where nothing covers it. depthRange pins it to
  // the far plane, so things may still sit in its recesses.
  gl.disable(gl.CULL_FACE); gl.depthRange(1, 1);
  u = G.pPanel.u; gl.useProgram(G.pPanel.prog);
  deskUniforms(u);
  glBindTex(0, PR.tex); gl.uniform1i(u.uPrint, 0);
  gl.uniform4f(u.uPanel, L.hw, L.hz, 1, L.trims ? 1 : 0);
  gl.uniform4f(u.uMaster, L.mx, L.mzb, L.master ? L.mlen : 0, lvl);
  gl.uniform4f(u.uKA, L.k1x, L.k1z, L.kr, bassV);
  gl.uniform4f(u.uKB, L.k2x, L.k2z, L.kr, trebV);
  gl.uniform4f(u.uPow, L.ledX, L.ledZ, lerp(0.35 + lvl * 0.9, S.reduced ? 0.6 : 0.6 + 0.4 * Math.sin(S.time * 1.2566), S.idle), L.tz);
  gl.uniform3fv(u.uBg, colT.bg);
  gl.bindVertexArray(glEmptyVao());
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  gl.depthRange(0, 1);

  POST.time = S.time;
  POST.exposure = 0.95 + lvl * 0.12;
  postEnd(POST);
  govEnd(gov, dt);
}

// ── Canvas 2D fallback ──────────────────────────────────────────────────────
// The same desk seen straight on. All measurements are CSS pixels.
var C2 = { a: '', b: '', lit: [], dim: [], glow: [] };
function hex2(hex) {
  var m = /^#?([0-9a-f]{6})/i.exec(hex || ''), n = m ? parseInt(m[1], 16) : 0xa78bfa;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function palette2d(a, b) {
  if (a === C2.a && b === C2.b) return;
  var p = hex2(a), q = hex2(b);
  C2.a = a; C2.b = b; C2.lit = []; C2.dim = []; C2.glow = [];
  for (var r = 0; r < ROWS; r++) {
    var t = r / (ROWS - 1);
    var c = Math.round(lerp(p[0], q[0], t)) + ',' + Math.round(lerp(p[1], q[1], t)) + ',' + Math.round(lerp(p[2], q[2], t));
    C2.lit.push('rgb(' + c + ')'); C2.dim.push('rgba(' + c + ',0.12)'); C2.glow.push('rgba(' + c + ',0.16)');
  }
}
function rr(ctx, x, y, w, h, r) {
  if (typeof ctx.roundRect === 'function') { ctx.beginPath(); ctx.roundRect(x, y, w, h, Math.max(0, Math.min(r, w / 2, h / 2))); ctx.fill(); }
  else ctx.fillRect(x, y, w, h);
}
function draw2d(f, dt) {
  var ctx = fallbackCtx(f);
  if (!ctx) return;
  var w = f.size.width, h = f.size.height;
  if (!(w > 0 && h > 0)) return;
  var th = f.theme || {};
  palette2d(th.accent || '#a78bfa', th.accent2 || '#7cc8dc');
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#0b0c10'; ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#15171c'; rr(ctx, w * 0.012, h * 0.03, w * 0.976, h * 0.94, 8);
  var labels = h >= 160, x0 = w * 0.04, pw = w * 0.92 / BANDS, y0 = h * 0.09, y1 = h * (labels ? 0.84 : 0.92);
  var plot = y1 - y0, cell = plot / ROWS, lw = pw * 0.5, ch = cell * 0.76;
  if (!(lw > 0 && ch > 0)) return;
  if (labels) { ctx.font = '600 ' + Math.max(8, Math.min(pw * 0.34, h * 0.05)) + 'px "Segoe UI",sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; }
  for (var b = 0; b < BANDS; b++) {
    var x = x0 + b * pw + pw * 0.06, lit = Math.round(level[b] * ROWS), pr = Math.min(ROWS - 1, Math.round(peak[b] * ROWS) - 1);
    ctx.fillStyle = '#050608'; rr(ctx, x - pw * 0.04, y0 - 2, lw + pw * 0.08, plot + 4, 3);
    var fx = x + lw + pw * 0.23;
    rr(ctx, fx - 2, y0 - 4, 4, plot + 8, 2);
    for (var r = 0; r < ROWS; r++) {
      var y = y1 - (r + 1) * cell + (cell - ch) / 2, on = r < lit || (r === pr && pr >= lit);
      if (on) { ctx.fillStyle = C2.glow[r]; rr(ctx, x - pw * 0.05, y - ch * 0.35, lw + pw * 0.1, ch * 1.7, 4); }
      ctx.fillStyle = on ? C2.lit[r] : C2.dim[r];
      rr(ctx, x, y, lw, ch, 3);
      if (r < lit && S.over > 0.02) { ctx.globalAlpha = S.over * 0.3; ctx.fillStyle = '#fff'; rr(ctx, x, y, lw, ch, 3); ctx.globalAlpha = 1; }
    }
    var ck = Math.max(8, Math.min(pw * 0.6, plot * 0.1)), cy = y1 - capPos[b] * plot;
    ctx.fillStyle = '#666a73'; rr(ctx, fx - pw * 0.15, cy - ck / 2, pw * 0.3, ck, 3);
    ctx.fillStyle = '#8b909a'; rr(ctx, fx - pw * 0.15, cy - ck / 2, pw * 0.3, ck * 0.3, 3);
    ctx.fillStyle = '#fff'; ctx.fillRect(fx - pw * 0.15, cy - 1, pw * 0.3, 2);
    if (labels) { ctx.fillStyle = '#9aa0ab'; ctx.fillText(FREQ[b], x + pw * 0.44, h * 0.925); }
  }
}

// ── Frame loop ──────────────────────────────────────────────────────────────
viz.on('frame', function (f) {
  if (!f || !f.size) return;
  var dt = f.dt;
  if (!(dt > 0)) dt = 0.04; else if (dt > 0.25) dt = 0.25;
  stepAudio(f, dt);
  if (gl && !glFailed) {
    if (glFrame()) drawGL(f, dt);
    if (!glFailed) return;
  }
  draw2d(f, dt);
});
