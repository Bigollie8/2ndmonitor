// Frequency Grid: the music punched into a paper tape.
//
// A strip of paper runs off one roller and onto another. A head of sixteen
// punches stamps one column of holes every sixteenth of a second: one row per
// slice of viz.bins(16), low notes at the bottom, a bigger hole for a louder
// sound. A lamp behind the tape shines through the holes, so the last few
// seconds of the song stand in the air as beams and lie on the desk as a
// projected copy of the pattern.
//
// The holes are not geometry. Every pass that needs them (the tape, the beams,
// the desk, the dust) asks the same GLSL function about the same 256 x 16
// history texture, which is why the light on the desk is exactly the light that
// left the paper.
//
// Order of this file: kit blocks (docs/viz-kit), shared state, shaders, models,
// WebGL drawing, Canvas 2D fallback, frame handler.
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
// (only the builders this bundle uses)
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
// FREQUENCY GRID
// ════════════════════════════════════════════════════════════════════════════

var ROWS = 16;
var HIST = 256;            // history columns kept (a power of two, enough for a 9:1 strip)
var RATE = 16;             // columns punched per second
var V_MIN = 0.055;         // the host's spectrum idles at 0.04: that is not sound

// World units: one unit is one hole pitch. The tape stands upright in the plane
// z = 0, row 0 at y = -8, row 15 ending at y = +8, plus a margin for sprockets.
var TAPE_HALF = 9.7;
var ROLL_R = 20 / (Math.PI * 2);      // 20 sprocket teeth, one per pitch
var FLOOR_Y = -11.6;

// ── Shared state, stepped once a frame by both renderers ────────────────────
var envBass = envNew(0.05, 0.35), envMid = envNew(0.07, 0.45), envTreble = envNew(0.03, 0.22), envLevel = envNew(0.12, 0.7);
var kick = beatNew(0.26), snare = beatNew(0.28), hat = beatNew(0.16);
var idle = idleNew();
var dip = springNew(5.5, 0.35);       // the punch head's bounce
var hist = new Uint8Array(HIST * ROWS);   // [row * HIST + column]
var live = new Float32Array(ROWS), pins = new Float32Array(ROWS);
var S = {
  col: 0, frac: 0, speed: RATE, quiet: 0, roll: 0,
  time: 0, flare: 0, ripple: 99, rippleAmp: 0, reduced: false
};

// The tape starts blank. A hole always means sound was heard: nothing
// decorative is ever written into hist.
var idleGlow = 1;                     // 1 while nothing plays, fades out as music arrives
function stepAudio(f, dt) {
  var b = f.bands || {}, o = f.onset || {}, lvl = f.level || 0, r, i;
  S.reduced = f.reducedMotion === true;
  S.time += dt;
  envStep(envBass, b.bass || 0, dt);
  envStep(envMid, b.mid || 0, dt);
  envStep(envTreble, b.treble || 0, dt);
  envStep(envLevel, lvl, dt);
  idleStep(idle, lvl, dt);
  var ig = lvl > 0.025 ? 0 : 1;
  idleGlow += (ig - idleGlow) * expK(dt, ig ? 1.6 : 0.5);
  beatStep(kick, o.kick || 0, dt, 0.22);
  beatStep(snare, o.snare || 0, dt, 0.12);
  beatStep(hat, o.hat || 0, dt, 0.1);
  if (kick.hit) {
    springKick(dip, kick.strength * (S.reduced ? 0.35 : 0.8));
    S.ripple = 0; S.rippleAmp = kick.strength * (S.reduced ? 0.25 : 0.7);
  }
  springStep(dip, 0, dt);
  S.ripple += dt * 62;
  var fl = snare.pulse * (S.reduced ? 0.4 : 1);
  S.flare += (fl - S.flare) * expK(dt, fl > S.flare ? (S.reduced ? 0.12 : 0.015) : 0.12);

  // Tape speed: full while music plays, a quarter after three quiet seconds.
  S.quiet = lvl > 0.02 ? 0 : S.quiet + dt;
  S.speed += ((S.quiet > 3 ? RATE * 0.25 : RATE) - S.speed) * expK(dt, 0.6);

  var bins = viz.bins(ROWS);
  for (r = 0; r < ROWS; r++) {
    var x = bins ? bins[r] : 0;
    if (!(x > 0)) x = 0; else if (x > 1) x = 1;
    live[r] = x;
    pins[r] += (x - pins[r]) * expK(dt, x > pins[r] ? 0.015 : 0.13);
  }

  // Advance the tape. The column under the head keeps the loudest value it
  // hears; once it has moved on it never changes.
  S.frac += S.speed * dt;
  S.roll = (S.roll + S.speed * dt / ROLL_R) % (Math.PI * 2);
  for (i = 0; i < 9 && S.frac >= 1; i++) {
    stamp();
    S.frac -= 1;
    S.col = (S.col + 1) % HIST;
    for (r = 0; r < ROWS; r++) hist[r * HIST + S.col] = 0;
  }
  stamp();
}
function stamp() {               // loudest value heard so far wins
  for (var r = 0; r < ROWS; r++) {
    var v = live[r] > V_MIN ? live[r] : 0;
    var k = r * HIST + S.col, n = Math.round(v * 255);
    if (n > hist[k]) hist[k] = n;
  }
}

// ── Shaders ─────────────────────────────────────────────────────────────────
// The tape as a function. st.x = tape coordinate in columns, st.y = height in
// rows (0..16). holes() answers "how much light gets through here".
var GLSL_TAPE = [
  'uniform highp sampler2D uHist;',
  'uniform vec4 uTape;',            // scroll (0..256), x of the punch line, left and right roller x
  'uniform vec3 uLampA, uLampB;',   // lamp colour below and above the 70% line
  'uniform vec3 uLamp;',            // lamp position
  'float tapeU(float x){ return uTape.x - (x - uTape.y); }',
  'vec3 lampCol(float row){ return mix(uLampA, uLampB, smoothstep(10.6, 11.8, row)); }',
  'float gate(float x){ return smoothstep(uTape.z - 0.2, uTape.z + 1.2, x) * (1.0 - smoothstep(uTape.w - 1.2, uTape.w + 0.2, x)); }',
  'float lampFall(float x){ float d = (x - uLamp.x) / (0.8 * (uTape.w - uTape.z)); return 0.5 + 0.5 * exp(-d * d * 2.0); }',
  'float cell(vec2 id){',
  '  float age = floor(uTape.x) - id.x;',
  '  if (id.y < 0.0 || id.y > 15.0 || age < 0.0 || age > 254.0) return 0.0;',
  '  return texelFetch(uHist, ivec2(int(id.x) & 255, int(id.y)), 0).r;',
  '}',
  'float holeR(float v){ return 0.42 * (0.3 + 0.7 * v) * smoothstep(0.03, 0.09, v); }',
  // x = coverage, y = the value of the cell. Sprocket holes count as 0.35.
  'vec2 holes(vec2 st, float soft){',
  '  vec2 q = fract(st) - 0.5;',
  '  if (st.y < 0.0 || st.y > 16.0) {',
  '    float yy = abs(st.y - 8.0) - 8.85;',
  '    float s = 1.0 - smoothstep(0.2 - soft, 0.2 + soft, length(vec2(q.x, yy)));',
  '    return vec2(s * step(abs(yy), 0.6), 0.35);',
  '  }',
  '  float v = cell(floor(st));',
  '  float r = holeR(v);',
  '  if (r <= 0.0) return vec2(0.0);',
  '  float c = 1.0 - smoothstep(r - soft, r + soft, length(q));',
  '  return vec2(mix(c, 3.1416 * r * r, smoothstep(0.3, 0.7, soft)), v);',
  '}',
  // Light travelling from the lamp to P: where did it cross the tape?
  'vec3 beamAt(vec3 P, float soft){',
  '  float k = P.z / (P.z - uLamp.z);',
  '  vec3 Q = mix(P, uLamp, k);',
  '  vec2 st = vec2(tapeU(Q.x), Q.y + 8.0);',
  '  vec2 h = holes(st, soft);',
  '  float g = 1.0 - k;',
  '  return lampCol(st.y) * (h.x * (0.12 + 0.95 * h.y) * gate(Q.x) * lampFall(Q.x) * g * g);',
  '}',
  ''
].join('\n');

// Backdrop and desk in one full-screen pass (everything else stands on it).
var FS_ROOM = [
  '#version 300 es',
  'precision highp float;',
  'in vec2 vUv; in vec3 vRay; out vec4 o;',
  'uniform vec3 uEye, uBg, uPaper;',
  'uniform vec4 uMus;',              // bass, mid, level, flare
  'uniform float uTime, uFloor;',
  'uniform vec4 uShadow;',           // roller x, x and radius, 1 / distance where the desk fades
  GLSL_NOISE, GLSL_TAPE,
  'vec3 backdrop(vec3 rd){',
  '  float t = (-14.0 - uEye.z) / min(rd.z, -0.05);',
  '  vec3 p = uEye + rd * t;',
  '  float w = uTape.w - uTape.z;',
  '  float side = exp(-pow(abs(p.x - uLamp.x) / (0.62 * w), 2.0));',
  '  float band = exp(-pow(abs(p.y - 1.0) / 15.0, 2.0));',
  '  float smoke = fbm2(p.xy * vec2(0.055, 0.09) + vec2(uTime * 0.05, -uTime * 0.03), 3);',
  '  vec3 c = mix(uLampA, uLampB, smoothstep(-4.0, 16.0, p.y));',
  '  vec3 ld = normalize(uLamp - uEye);',
  '  float ca = length(cross(rd, ld));',
  '  vec3 lc = mix(uLampA, uLampB, 0.6);',
  '  vec3 lx = normalize(cross(vec3(0.0, 1.0, 0.0), ld)), ly = cross(ld, lx);',
  '  vec2 lp = vec2(dot(rd, lx), dot(rd, ly)) / 0.0165;',
  '  float lr = length(lp), aa = fwidth(lr) + 1e-3;',
  '  float lens = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, lr);',
  '  float ribs = 0.62 + 0.38 * smoothstep(-0.7, 0.7, sin(lr * 26.0));',
  '  vec3 bulb = lc * (0.55 * exp(-ca * 34.0) + 0.10 * exp(-ca * 9.0) + 0.035 * exp(-ca * 3.0));',
  '  float body = 1.0 - smoothstep(1.24, 1.24 + aa, lr);',
  '  float yoke = step(0.0, lp.y) * (1.0 - smoothstep(0.0, aa, abs(lp.x) - 0.16)) * step(1.2, lr);',
  '  yoke = max(yoke, step(-0.12, lp.y) * (1.0 - smoothstep(0.0, aa, abs(lr - 1.5) - 0.07)));',
  '  bulb *= 1.0 - 0.92 * max(body, yoke);',
  '  bulb += lc * body * 0.16 * smoothstep(1.0, 1.24, lr) * smoothstep(1.24, 1.12, lr);',
  '  bulb += mix(lc, vec3(dot(lc, vec3(0.33))), 0.35) * lens * (1.1 * ribs + 7.0 * exp(-lr * lr * 5.0));',
  '  bulb *= 0.65 + 0.9 * uMus.x + 0.7 * uMus.w;',
  '  return uBg * (1.0 - 0.9 * max(body, yoke)) + bulb + (1.0 - max(body, yoke)) * c * side * band * (0.03 + 0.24 * smoke * smoke) * (0.55 + 0.9 * uMus.x + 0.5 * uMus.w);',
  '}',
  'void main(){',
  '  vec3 rd = normalize(vRay);',
  '  vec3 col = backdrop(rd);',
  '  if (rd.y < -0.004) {',
  '    float t = (uFloor - uEye.y) / rd.y;',
  '    vec3 P = uEye + rd * t;',
  '    float dist = length(P.xz - uEye.xz);',
  '    vec3 f = uBg * 0.7;',
  '    float grain = mix(0.5, vnoise2(P.xz * vec2(0.30, 2.6)) * 0.65 + vnoise2(P.xz * vec2(1.1, 7.0)) * 0.35, exp(-fwidth(P.z) * 3.0));',
  '    float occ = 1.0;',
  '    vec2 d0 = vec2(P.x - uShadow.x, P.z + 3.2), d1 = vec2(P.x - uShadow.y, P.z + 3.2);',
  '    occ -= 0.8 * exp(-dot(d0, d0) / (uShadow.z * uShadow.z)) + 0.8 * exp(-dot(d1, d1) / (uShadow.z * uShadow.z));',
  '    if (P.z > 0.0) {',
  // the pattern, projected
  '      float px = length(fwidth(P.xz)) * 0.7;',
  '      vec3 L = normalize(uLamp - P);',
  '      vec3 pool = beamAt(P, clamp(0.09 + P.z * 0.007 + px * 0.6, 0.0, 0.8));',
  '      f += pool * L.y * (0.65 + 0.5 * grain) * (1.7 + 0.9 * uMus.w);',
  // the tape, mirrored in the varnish
  '      if (rd.z < 0.0) {',
  '        float tr = P.z / -rd.z;',
  '        vec3 Q = P + vec3(rd.x, -rd.y, rd.z) * tr;',
  '        Q.x += (vnoise2(P.xz * vec2(0.8, 2.6)) - 0.5) * 0.03 * tr;',
  '        vec2 st = vec2(tapeU(Q.x), Q.y + 8.0);',
  '        float fr = 0.05 + 0.95 * pow(1.0 - abs(rd.y), 5.0);',
  '        float band = smoothstep(-2.0, -1.4, st.y) * (1.0 - smoothstep(17.4, 18.2, st.y)) * smoothstep(uTape.z - 4.0, uTape.z + 3.0, Q.x) * (1.0 - smoothstep(uTape.w - 3.0, uTape.w + 4.0, Q.x));',
  '        vec2 h = holes(st, 0.14 + 0.018 * tr);',
  '        vec3 g = lampCol(st.y);',
  '        f += band * fr * occ * (g * h.x * (0.15 + 1.2 * h.y) * gate(Q.x) + uPaper * 0.035 + g * 0.03 * gate(Q.x) * (0.5 + uMus.x));',
  '      }',
  '    }',
  // lamp light slips under the tape and dies away in front of it
  '    f += mix(uLampA, uLampB, 0.15) * smoothstep(uTape.z - 6.0, uTape.z + 14.0, P.x) * (1.0 - smoothstep(uTape.w - 14.0, uTape.w + 6.0, P.x)) * lampFall(P.x) * (P.z < 0.0 ? 1.0 : exp(-P.z * 0.55)) * (0.07 + 0.12 * uMus.x) * (0.3 + 1.2 * grain);',
  '    f *= max(occ, 0.1);',
  '    col = mix(col, f, exp(-pow(dist * uShadow.w, 4.0)));',
  '  }',
  '  o = vec4(col, 1.0);',
  '}'
].join('\n');

// The tape. aTape = (section, position along it, height).
var VS_TAPE = [
  '#version 300 es',
  'precision highp float;',
  'layout(location = 0) in vec3 aTape;',
  'uniform mat4 uVP;',
  'uniform vec4 uTape;',
  'uniform float uR, uHalf, uTime;',
  'uniform vec4 uWave;',             // flutter amount, ripple position, ripple height, unused
  'out vec3 vW, vN; out vec2 vSt; out float vX;',
  'float lift(float x){',
  '  float k = (x - uTape.z) / (uTape.w - uTape.z);',
  '  float hold = smoothstep(0.0, 0.18, k) * smoothstep(0.0, 0.12, 1.0 - k);',
  '  float d = (x - uTape.y - uWave.y) / 3.2;',
  '  return hold * (uWave.x * (sin(x * 0.21 - uTime * 3.1) + 0.6 * sin(x * 0.37 - uTime * 4.7 + 1.0)) + uWave.z * exp(-d * d));',
  '}',
  'void main(){',
  '  float len = uR * 1.95 + 9.0;',
  '  float x; vec3 p; vec3 n = vec3(0.0, 0.0, 1.0);',
  '  if (aTape.x > 0.5 && aTape.x < 1.5) {',
  '    x = mix(uTape.z, uTape.w, aTape.y);',
  '    float l = lift(x), e = 0.05;',
  '    p = vec3(x, aTape.z * uHalf, l);',
  '    n = normalize(vec3(-(lift(x + e) - l) / e, 0.0, 1.0));',
  '  } else {',
  '    float s = aTape.x < 0.5 ? -1.0 : 1.0;',
  '    float a = aTape.y * len, ph = min(a / uR, 1.95), rest = max(a - uR * 1.95, 0.0);',
  '    x = (s < 0.0 ? uTape.z : uTape.w) + s * a;',
  '    n = vec3(s * sin(ph), 0.0, cos(ph));',
  '    p = vec3((s < 0.0 ? uTape.z : uTape.w) + s * uR * sin(ph), aTape.z * uHalf, uR * cos(ph) - uR);',
  '    p += rest * vec3(s * cos(ph), 0.0, -sin(ph));',
  '  }',
  '  vX = x; vW = p; vN = n;',
  '  vSt = vec2(uTape.x - (x - uTape.y), aTape.z * uHalf + 8.0);',
  '  gl_Position = uVP * vec4(p, 1.0);',
  '}'
].join('\n');

var FS_TAPE = [
  '#version 300 es',
  'precision highp float;',
  'in vec3 vW, vN; in vec2 vSt; in float vX; out vec4 o;',
  'uniform vec3 uEye, uBg, uPaper, uFront, uHot, uKeyDir;',
  'uniform vec4 uMus;',
  'uniform float uGlint;',
  'uniform vec3 uIdle;',            // amount, x and height of the wandering pool of light
  'uniform sampler2D uFibre;',
  GLSL_TAPE,
  'void main(){',
  '  vec3 V = normalize(uEye - vW), N = normalize(vN);',
  '  bool back = dot(N, V) < 0.0; if (back) N = -N;',
  '  vec2 px2 = fwidth(vSt);',
  '  float px = max(length(px2) * 0.6, 0.012);',
  '  vec3 tex = texture(uFibre, vec2(vSt.x / 32.0, vSt.y / 16.0)).rgb;',
  '  float lit = gate(vX), fall = lampFall(vX);',
  '  vec3 lamp = lampCol(vSt.y);',
  '  float age = max(uTape.x - vSt.x, 0.0);',
  '  float fresh = step(vSt.x, uTape.x) * exp(-age * 0.22);',
  '  vec2 q = fract(vSt) - 0.5;',
  '  float inGrid = step(0.0, vSt.y) * step(vSt.y, 16.0);',
  '  float v = cell(floor(vSt)), r = holeR(v), d = length(q);',
  '  if (inGrid < 0.5) { r = 0.2; v = 0.35; d = length(vec2(q.x, abs(vSt.y - 8.0) - 8.85)); q = vec2(q.x, sign(vSt.y - 8.0) * (abs(vSt.y - 8.0) - 8.85)); }',
  // paper: pressed edges and dimples tilt the surface a little
  '  float dim = r > 0.0 ? 0.0 : smoothstep(0.2, 0.1, d) * inGrid;',
  '  float press = r > 0.0 ? exp(-pow((d - r - 0.045) / 0.05, 2.0)) * 0.9 : -smoothstep(0.0, 0.12, d) * smoothstep(0.24, 0.12, d) * 0.8 * inGrid;',
  '  vec2 dirq = q / max(d, 1e-3);',
  '  dirq.x = -dirq.x;',               // tape coordinates run against x
  '  vec3 Tn = normalize(vec3(N.z, 0.0, -N.x));',
  '  vec3 Np = normalize(N + (Tn * dirq.x + vec3(0.0, 1.0, 0.0) * dirq.y) * press * 0.55 + (tex.x - 0.5) * 0.10 * Tn + (tex.y - 0.5) * vec3(0.0, 0.12, 0.0));',
  '  vec3 paper = uPaper * (0.80 + 0.34 * tex.x) * (0.9 + 0.2 * tex.y);',
  // a printed ruler in the margin: a tick every half second, a long one every second
  '  float m = abs(vSt.y - 8.0);',
  '  float tick = 1.0 - smoothstep(0.035, 0.035 + px, abs(fract(vSt.x / 8.0 + 0.5) - 0.5) * 8.0);',
  '  float lng = step(abs(fract(vSt.x / 16.0 + 0.5) - 0.5) * 16.0, 1.0);',
  '  tick *= step(9.32 - 0.18 * lng, m) * step(m, 9.62);',
  '  paper *= 1.0 - 0.6 * tick;',
  '  float nl = max(dot(Np, uKeyDir), 0.0);',
  '  vec3 H = normalize(uKeyDir + V);',
  '  vec3 col = paper * uFront * (nl + 0.12);',
  '  col += uFront * pow(max(dot(Np, H), 0.0), 26.0) * 0.09;',
  // lamp light soaking through the fibres, and bleeding in at each hole
  '  float soak = (0.03 + 0.085 * uMus.x + 0.05 * uMus.w) * (0.45 + 1.1 * tex.z) + dim * 0.05;',
  '  vec2 hs = vec2(vX - uLamp.x * 0.86, (vSt.y - 8.0 - uLamp.y * 0.55) * 1.15) / 15.0;',
  '  soak *= 0.75 + 2.6 * exp(-dot(hs, hs));',
  // a watermark: the wire lines pressed into the sheet show where light soaks through
  '  float lw = max(px2.y * 5.0, 0.0), cw = px2.x + 0.03;',
  '  float laid = (0.5 + 0.5 * cos(vSt.y * 31.4159)) * (1.0 - smoothstep(0.35, 1.2, lw));',
  '  float chain = 1.0 - smoothstep(cw, cw * 2.0 + 0.04, abs(fract(vSt.x / 4.0) - 0.5) * 4.0);',
  '  soak *= 1.0 - 0.16 * laid + 0.38 * chain;',
  '  vec2 ws = vec2((vX - uIdle.y) / 13.0, (vSt.y - uIdle.z) / 8.0);',
  '  soak += uIdle.x * exp(-dot(ws, ws)) * (0.45 + 1.1 * tex.z) * (0.85 - 0.25 * laid + 0.5 * chain);',
  '  float bleed = r > 0.0 ? exp(-max(d - r, 0.0) * 9.0) * (0.06 + 0.42 * v) : 0.0;',
  '  col += paper * lit * fall * (mix(uLampA, uLampB, smoothstep(3.0, 16.0, vSt.y)) * soak + lamp * bleed * (0.6 + 0.6 * fresh));',
  '  if (r > 0.0) col *= 1.0 - 0.55 * smoothstep(0.075, 0.02, abs(d - r - 0.025));',
  // the hole, with the paper\'s thickness: a lit wall on one side
  '  float cov = r > 0.0 ? 1.0 - smoothstep(r - px, r + px, d) : 0.0;',
  '  if (cov > 0.0) {',
  '    vec2 off = vec2(-dot(V, Tn), V.y) / max(dot(V, N), 0.25) * 0.16;',
  '    float through = 1.0 - smoothstep(r - px, r + px, length(q - off));',
  '    float core = 1.0 - d / max(r, 0.01);',
  '    vec3 light = lamp * (0.12 + 2.5 * v * 0.95) * fall * (1.0 + 0.35 * core);',
  '    light *= 1.0 + 1.1 * fresh + 0.3 * uMus.w;',
  '    light += uHot * v * v * (0.22 + 1.1 * fresh);',
  '    vec3 wall = paper * lamp * lit * (0.25 + 0.7 * v);',
  '    vec3 inside = mix(uBg * 0.6, light, lit);',
  '    col = mix(col, mix(wall, inside, through), cov);',
  '  }',
  '  float edge = smoothstep(0.10, 0.0, 9.7 - m);',
  '  col += (lamp * lit * 0.5 * fall + uHot * uGlint * step(8.0, vSt.y) * (0.4 + 0.6 * tex.y)) * edge;',
  '  if (back) col *= 0.35;',
  '  col *= mix(0.35, 1.0, smoothstep(-7.0, 0.5, vW.z));',
  '  o = vec4(col, 1.0);',
  '}'
].join('\n');

// Machine parts: rollers, bridge, rails, teeth and pins.
// aInst = position, aInst2 = (kind, value, unused, unused)
var VS_PART = [
  '#version 300 es',
  'precision highp float;',
  'layout(location = 0) in vec3 aPos;',
  'layout(location = 1) in vec3 aNrm;',
  'layout(location = 2) in vec2 aUv;',
  'layout(location = 4) in float aId;',
  'uniform mat4 uVP, uM;',
  'uniform float uMode;',            // 0 plain, 1 teeth, 2 pins
  'uniform float uPins[16];',
  'uniform vec4 uPin;',              // roller angle or pin stroke, radius
  'out vec3 vW, vN; out vec2 vUv; out float vGlow, vRow;',
  'void main(){',
  '  vec3 p = aPos, n = aNrm; vGlow = 0.0; vRow = 0.0;',
  '  if (uMode > 1.5) {',
  '    float v = uPins[int(aId)];',
  '    vRow = aId + 0.5; vGlow = v;',
  '    p.y += aId - 7.5;',
  '    p.z += uPin.x * (1.0 - v) ;',
  '  } else if (uMode > 0.5) {',
  '    float k = mod(aId, 20.0), side = aId < 19.5 ? -1.0 : 1.0;',
  '    float a = k * 0.314159265 + uPin.x, c = cos(a), s = sin(a);',
  '    p = vec3(p.x, p.y, p.z + uPin.y);',
  '    p = vec3(p.z * s + p.x * c, p.y + side * 8.85, p.z * c - p.x * s);',
  '    n = vec3(n.z * s + n.x * c, n.y, n.z * c - n.x * s);',
  '  }',
  '  vec4 w = uM * vec4(p, 1.0);',
  '  vW = w.xyz; vN = mat3(uM) * n; vUv = aUv;',
  '  gl_Position = uVP * w;',
  '}'
].join('\n');

var FS_PART = [
  '#version 300 es',
  'precision highp float;',
  'in vec3 vW, vN; in vec2 vUv; in float vGlow, vRow; out vec4 o;',
  'uniform vec3 uEye, uMetal, uBg, uHot;',
  'uniform vec4 uMus;',
  'uniform float uMode, uRibs, uFloor, uHead;',
  GLSL_LIGHT, GLSL_TAPE,
  'void main(){',
  '  vec3 N = normalize(vN), V = normalize(uEye - vW);',
  '  float rib = 1.0;',
  '  if (uRibs > 0.5 && abs(N.y) < 0.3) { float a = fract(vUv.x * 40.0); rib = 0.55 + 0.45 * smoothstep(0.0, 0.25, a) * smoothstep(1.0, 0.75, a); }',
  '  float turned = uRibs > 0.5 && abs(N.y) > 0.9 ? 0.85 + 0.3 * sin(length(vW.xz) * 40.0) * 0.3 : 1.0;',
  '  vec3 R = reflect(-V, N);',
  '  float nv = max(dot(N, V), 0.0);',
  '  vec3 F = fresnel3(nv, uMetal);',
  '  vec3 col = envStudio(R) * F * rib * turned + uMetal * envStudio(N) * 0.25;',
  // the lamp behind: a hard coloured rim, stronger where it can be seen from
  '  vec3 L = normalize(uLamp - vW);',
  '  vec3 lc = lampCol(clamp(vW.y + 8.0, 0.0, 16.0));',
  '  col += lc * (pow(1.0 - nv, 3.0) * smoothstep(-0.35, 0.6, dot(N, L)) * 1.3 * (1.0 - 0.85 * abs(N.y)) + max(dot(N, L), 0.0) * 0.03) * (0.5 + 0.9 * uMus.x + uMus.w);',
  // glow of the punched paper on whatever stands in front of it
  '  col += uMetal * lc * max(-N.z, 0.0) * 0.9 * (0.3 + uMus.z);',
  '  if (uMode < 0.5 && uHead > -900.0 && N.z > 0.9) {',
  '    float hx = vW.x - uHead, hy = vW.y + 8.0;',
  '    float line = 1.0 - smoothstep(0.02, 0.02 + fwidth(hy) * 1.2, abs(fract(hy) - 0.5));',
  '    float major = step(abs(fract(floor(hy) / 4.0)), 0.01);',
  '    col += uMetal * vec3(0.10) * (0.7 + 0.5 * smoothstep(-10.0, 11.0, vW.y));',
  '    col += lc * line * step(0.0, hy) * step(hy, 16.0) * step(0.5 - 0.0 * major, hx) * step(hx, 0.66 + 0.16 * major) * (0.25 + 0.6 * uMus.z);',
  '  }',
  '  if (uMode > 1.5) {',
  '    float cap = step(0.9, N.z);',
  '    float d = length(fract(vec2(vW.y + 8.0, 0.0)) - vec2(0.5, 0.0));',
  '    float rr = vUv.y;',
  '    col = mix(col, col * 0.5 + uMetal * 0.5 * smoothstep(0.33, 0.0, length(vec2(vW.x - uHead + 0.12, fract(vW.y + 8.0) - 0.62))) + lc * (0.035 + 2.4 * vGlow * vGlow + 0.5 * vGlow) + uHot * vGlow * vGlow * 0.5, cap);',
  '    col += lc * vGlow * 0.25 * (1.0 - cap);',
  '  }',
  '  col *= mix(0.3, 1.0, smoothstep(uFloor, uFloor + 3.0, vW.y));',
  '  col = mix(uBg, col, exp(-pow(max(-vW.z, 0.0) * 0.05, 2.0)));',
  '  o = vec4(col, 1.0);',
  '}'
].join('\n');

// The waveform, drawn by a pen along the top rail.
var VS_PEN = [
  '#version 300 es',
  'precision highp float;',
  'layout(location = 0) in vec3 aP;',
  'uniform mat4 uVP;',
  'uniform vec4 uTape;',
  'uniform vec4 uPen;',              // y, amplitude, half thickness, z
  'uniform sampler2D uWaveTex;',
  'out float vS, vK;',
  'float w(float t){ return texture(uWaveTex, vec2(t, 0.5)).r * 2.0 - 1.0; }',
  'float wm(float t){ return (w(t) * 3.0 + (w(t + 0.002) + w(t - 0.002)) * 2.0 + w(t + 0.004) + w(t - 0.004)) / 9.0; }',
  'void main(){',
  '  float t = aP.x, x0 = uTape.z + 1.0, x1 = uTape.w - 1.0;',
  '  float k = smoothstep(0.0, 0.08, t) * smoothstep(1.0, 0.92, t);',
  '  float e = 1.0 / 320.0, a = uPen.y * k;',
  '  float tt = 0.05 + t * 0.9;',
  '  float y = wm(tt) * a, dy = (wm(tt + e * 0.9) - wm(tt - e * 0.9)) * a;',
  '  vec2 n = normalize(vec2(-dy, (x1 - x0) * 2.0 * e));',
  '  vec2 p = vec2(mix(x0, x1, t), uPen.x + y) + n * aP.y * uPen.z;',
  '  vS = aP.y; vK = k;',
  '  gl_Position = uVP * vec4(p, uPen.w, 1.0);',
  '}'
].join('\n');
var FS_PEN = [
  '#version 300 es',
  'precision highp float;',
  'in float vS, vK; out vec4 o;',
  'uniform vec3 uCol;',
  'void main(){ float a = 1.0 - abs(vS); o = vec4(uCol * (a * a * (0.25 + 0.75 * vK)), 1.0); }'
].join('\n');

// Beams: march the view ray through the haze in front of the tape and ask at
// each step whether the lamp can see that point through a hole.
var FS_BEAM = [
  '#version 300 es',
  'precision highp float;',
  'in vec2 vUv; in vec3 vRay; out vec4 o;',
  'uniform vec3 uEye;',
  'uniform vec4 uHaze;',             // reach, steps, time, floor
  GLSL_NOISE, GLSL_TAPE,
  'void main(){',
  '  vec3 rd = normalize(vRay);',
  '  vec3 sum = vec3(0.0);',
  '  if (rd.z < -0.02) {',
  '    float t0 = max((26.0 - uEye.z) / rd.z, 0.0), t1 = -uEye.z / rd.z;',
  '    if (rd.y < 0.0) t1 = min(t1, (uHaze.w - uEye.y) / rd.y);',
  '    if (t1 > t0) {',
  '      ivec2 ip = ivec2(gl_FragCoord.xy) & 3;',
  '      int b = ip.x ^ ip.y;',
  '      float j = (float(((b & 1) << 3) | ((ip.y & 1) << 2) | ((b & 2)) | ((ip.y & 2) >> 1)) + 0.5) / 16.0;',
  '      float dt = (t1 - t0) / uHaze.y;',
  '      int n = int(uHaze.y);',
  '      for (int i = 0; i < 40; i++) {',
  '        if (i >= n) break;',
  '        vec3 P = uEye + rd * (t0 + (float(i) + j) * dt);',
  '        sum += beamAt(P, 0.10 + P.z * 0.012) * exp(-P.z / uHaze.x);',
  '      }',
  '      vec3 M = uEye + rd * mix(t0, t1, 0.75);',
  '      float smoke = vnoise3(M * vec3(0.16, 0.2, 0.16) + vec3(-uHaze.z * 0.35, uHaze.z * 0.12, 0.0));',
  '      sum *= dt * (0.55 + 0.9 * smoke);',
  '    }',
  '  }',
  '  o = vec4(sum, 1.0);',
  '}'
].join('\n');
// 4 bilinear taps between texels = exactly the 4x4 dither pattern averaged away.
var FS_SOFT = [
  '#version 300 es',
  'precision highp float;',
  'in vec2 vUv; out vec4 o;',
  'uniform sampler2D uTex; uniform vec2 uTexel;',
  'void main(){',
  '  vec3 c = texture(uTex, vUv + uTexel * vec2(-0.5, -0.5)).rgb + texture(uTex, vUv + uTexel * vec2(1.5, -0.5)).rgb',
  '         + texture(uTex, vUv + uTexel * vec2(-0.5, 1.5)).rgb + texture(uTex, vUv + uTexel * vec2(1.5, 1.5)).rgb;',
  '  o = vec4(c * 0.25, 1.0);',
  '}'
].join('\n');
var FS_ADD = [
  '#version 300 es',
  'precision highp float;',
  'in vec2 vUv; out vec4 o;',
  'uniform sampler2D uTex; uniform vec2 uGain;',      // gain, whitening
  'void main(){',
  '  vec3 c = texture(uTex, vUv).rgb;',
  '  o = vec4(mix(c, vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), uGain.y) * uGain.x, 1.0);',
  '}'
].join('\n');

// Dust: visible only where a beam passes through it.
var VS_DUST = [
  '#version 300 es',
  'precision highp float;',
  'uniform mat4 uVP;',
  'uniform vec4 uD;',                // time, pixels per unit at distance 1, brightness, puff
  'uniform float uFloor;',
  'out vec3 vC;',
  GLSL_NOISE, GLSL_TAPE,
  'void main(){',
  '  float id = float(gl_VertexID);',
  '  vec3 h = hash33(vec3(id, id * 1.7 + 3.1, 9.2));',
  '  vec3 h2 = hash33(vec3(id * 2.3, 4.4, id));',
  '  float w = uTape.w - uTape.z;',
  '  vec3 p;',
  '  p.x = uTape.z + fract(h.x + uD.x * (0.004 + 0.008 * h2.x)) * w;',
  '  p.y = uFloor + fract(h.y + uD.x * (h2.y - 0.6) * 0.03) * 21.0;',
  '  p.z = 0.6 + h.z * 20.0;',
  '  p += vec3(sin(uD.x * 0.5 + h2.x * 40.0), cos(uD.x * 0.43 + h2.y * 40.0), sin(uD.x * 0.37 + h2.z * 40.0)) * 0.6;',
  '  vec3 c = beamAt(p, 0.2);',
  '  vC = c * uD.z * (0.4 + 1.6 * h2.z) + uLampA * 0.012;',
  '  gl_Position = uVP * vec4(p, 1.0);',
  '  gl_PointSize = clamp((0.10 + 0.14 * h2.y) * uD.y / gl_Position.w, 1.5, 14.0);',
  '}'
].join('\n');
var FS_DOT = [
  '#version 300 es',
  'precision highp float;',
  'in vec3 vC; out vec4 o;',
  'void main(){ float d = length(gl_PointCoord - 0.5) * 2.0; float a = clamp(1.0 - d, 0.0, 1.0); o = vec4(vC * a * a, 1.0); }'
].join('\n');

// Chads: the discs of paper the punches knock out.
var VS_CHAD = [
  '#version 300 es',
  'precision highp float;',
  'layout(location = 0) in vec3 aPos;',
  'layout(location = 1) in vec3 aNrm;',
  'layout(location = 4) in vec4 aA;',   // position, size
  'layout(location = 5) in vec4 aB;',   // two angles, fade, row
  'uniform mat4 uVP;',
  'out vec3 vW, vN; out float vF, vR;',
  'vec3 rot(vec3 p){',
  '  float c = cos(aB.x), s = sin(aB.x); p = vec3(p.x, p.y * c - p.z * s, p.y * s + p.z * c);',
  '  c = cos(aB.y); s = sin(aB.y); return vec3(p.x * c + p.z * s, p.y, -p.x * s + p.z * c);',
  '}',
  'void main(){',
  '  vW = aA.xyz + rot(aPos) * aA.w * aB.z; vN = rot(aNrm); vF = aB.z; vR = aB.w;',
  '  gl_Position = uVP * vec4(vW, 1.0);',
  '}'
].join('\n');
var FS_CHAD = [
  '#version 300 es',
  'precision highp float;',
  'in vec3 vW, vN; in float vF, vR; out vec4 o;',
  'uniform vec3 uEye, uPaper, uFront, uKeyDir;',
  GLSL_TAPE,
  'void main(){',
  '  vec3 N = normalize(vN), V = normalize(uEye - vW); if (dot(N, V) < 0.0) N = -N;',
  '  vec3 col = uPaper * uFront * (0.3 + 1.2 * max(dot(N, uKeyDir), 0.0));',
  '  col += uPaper * lampCol(vR) * (0.35 + 0.65 * abs(dot(N, normalize(uLamp - vW)))) * 0.55;',
  '  col += uPaper * beamAt(vW, 0.2) * 1.5;',
  '  o = vec4(col, 1.0);',
  '}'
].join('\n');

// ── Models ──────────────────────────────────────────────────────────────────
function tapeMesh() {
  var P = [], I = [], seg = [[0, 44], [1, 96], [2, 44]];
  for (var s = 0; s < 3; s++) {
    var base = P.length / 3, n = seg[s][1];
    for (var i = 0; i <= n; i++) P.push(seg[s][0], i / n, -1, seg[s][0], i / n, 1);
    for (var k = 0; k < n; k++) { var a = base + k * 2; I.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
  }
  return { pos: new Float32Array(P), nrm: null, uv: null, bary: null, idx: new Uint16Array(I) };
}
function roundRect(w, h, r) {
  var pts = [], c = [[w / 2 - r, h / 2 - r, 0], [-w / 2 + r, h / 2 - r, 1], [-w / 2 + r, -h / 2 + r, 2], [w / 2 - r, -h / 2 + r, 3]];
  for (var i = 0; i < 4; i++) for (var k = 0; k <= 5; k++) {
    var a = (c[i][2] + k / 5) * Math.PI / 2;
    pts.push(c[i][0] + Math.cos(a) * r, c[i][1] + Math.sin(a) * r);
  }
  return pts;
}
function at(mesh, x, y, z) { return meshTransform(mesh, m4Translation(m4(), x, y, z)); }
function rollerMesh() {
  var R = ROLL_R - 0.06, F = FLOOR_Y, H = TAPE_HALF;
  // one turned profile: foot, spindle, lower flange, barrel, upper flange, knob
  var q = [0, F, 4.3, F, 4.3, F, 4.3, F + 0.35, 4.1, F + 0.55, 2.4, F + 0.75, 1.5, F + 1.0, 1.5, -H - 0.45, 1.5, -H - 0.45,
           4.05, -H - 0.42, 4.2, -H - 0.32, 4.2, -H - 0.18, 4.05, -H - 0.06, R, -H - 0.04, R, -H - 0.04, R, H + 0.04, R, H + 0.04,
           4.05, H + 0.06, 4.2, H + 0.18, 4.2, H + 0.32, 4.05, H + 0.42, 1.7, H + 0.5, 1.7, H + 0.5, 1.45, H + 0.7, 1.45, H + 1.5, 1.45, H + 1.5, 1.25, H + 1.7, 0, H + 1.75];
  return meshLathe(q, 72);
}
function headMesh() {
  var w = 1.9, h = TAPE_HALF * 2 + 2.6, parts = [];
  parts.push(at(meshExtrude(roundRect(w, h, 0.45), 1.3), 0, 0.2, 3.6));          // the bridge
  parts.push(at(meshBox(w * 0.8, 0.7, 6.6), 0, TAPE_HALF + 1.0, 0.6));           // arm over the tape
  parts.push(at(meshExtrude(roundRect(4.6, 1.0, 0.3), 6.4), -0.6, FLOOR_Y + 0.5, 2.2)); // foot
  parts.push(at(meshExtrude(roundRect(0.5, 17.6, 0.2), 0.5), -1.15, 0, 3.7));    // side rib
  return meshMerge(parts);
}
function pinMesh() {
  var m = meshLathe([0, -2.9, 0.2, -2.9, 0.2, -2.9, 0.2, 0.6, 0.2, 0.6, 0.36, 0.62, 0.36, 0.62, 0.36, 1.3, 0.36, 1.3, 0.31, 1.38, 0.31, 1.38, 0, 1.4], 20);
  return meshTransform(m, m4Rotation(m4(), 1, 0, 0, Math.PI / 2));               // y -> z
}
function toothMesh() {
  var m = meshLathe([0.16, -0.1, 0.16, 0.18, 0.09, 0.34, 0, 0.38], 10);
  return meshTransform(m, m4Rotation(m4(), 1, 0, 0, Math.PI / 2));
}
function idData(n) { var a = new Float32Array(n); for (var i = 0; i < n; i++) a[i] = i; return a; }

// Paper, once: R fibres along the tape, G fibres across, B cloudy thickness.
function fibreTex() {
  var W = 512, H = 256, a = new Float32Array(W * H), b = new Float32Array(W * H), c = new Float32Array(W * H), out = new Uint8Array(W * H * 4);
  var s = 7; function rnd() { s = (s * 16807) % 2147483647; return s / 2147483647; }
  for (var i = 0; i < 2600; i++) {
    var x = rnd() * W, y = rnd() * H, ang = rnd() * Math.PI * 2, n = 14 + rnd() * 34, k = (rnd() - 0.45) * 0.5, tgt = i & 1 ? a : b, bend = (rnd() - 0.5) * 0.12;
    for (var j = 0; j < n; j++) {
      tgt[((y | 0) & 255) * W + ((x | 0) & 511)] += k;
      x += Math.cos(ang) + W; y += Math.sin(ang) + H; x %= W; y %= H; ang += bend;
    }
  }
  var lat = new Float32Array(64 * 32); for (i = 0; i < lat.length; i++) lat[i] = rnd();
  for (var yy = 0; yy < H; yy++) for (var xx = 0; xx < W; xx++) {
    var v = 0, amp = 0.55;
    for (var o = 0; o < 3; o++) {
      var gw = 16 << o, gh = 8 << o, fx = xx / W * gw, fy = yy / H * gh, ix = fx | 0, iy = fy | 0, u = smooth01(fx - ix), t = smooth01(fy - iy);
      var p00 = lat[(iy % gh) * 64 + ix % gw], p10 = lat[(iy % gh) * 64 + (ix + 1) % gw], p01 = lat[((iy + 1) % gh) * 64 + ix % gw], p11 = lat[((iy + 1) % gh) * 64 + (ix + 1) % gw];
      v += amp * lerp(lerp(p00, p10, u), lerp(p01, p11, u), t); amp *= 0.5;
    }
    c[yy * W + xx] = v;
  }
  for (i = 0; i < W * H; i++) {
    out[i * 4] = Math.max(0, Math.min(255, 128 + a[i] * 190 + (rnd() - 0.5) * 34));
    out[i * 4 + 1] = Math.max(0, Math.min(255, 128 + b[i] * 190 + (rnd() - 0.5) * 34));
    out[i * 4 + 2] = Math.max(0, Math.min(255, (c[i] + (a[i] + b[i]) * 0.25) * 255));
    out[i * 4 + 3] = 255;
  }
  var tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, out);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  var an = gl.getExtension('EXT_texture_filter_anisotropic');
  if (an) gl.texParameterf(gl.TEXTURE_2D, an.TEXTURE_MAX_ANISOTROPY_EXT, 4);
  return tex;
}

// ── Chads: a small pool, simulated on the CPU ───────────────────────────────
var CHADS = 72, chad = new Float32Array(CHADS * 12), chadBuf = new Float32Array(CHADS * 8), chadNext = 0, chadSeed = 1;
function rnd1() { chadSeed = (chadSeed * 16807) % 2147483647; return chadSeed / 2147483647; }
// chad fields: x y z  vx vy vz  a b  va vb  life  row
function chadThrow(row, v, force) {
  var k = chadNext * 12; chadNext = (chadNext + 1) % CHADS;
  chad[k] = view.xh - 0.3; chad[k + 1] = row - 7.5; chad[k + 2] = 0.7;
  chad[k + 3] = 2.5 + rnd1() * 17 * force; chad[k + 4] = 2 + rnd1() * 9 * force; chad[k + 5] = 3 + rnd1() * 9 * force;
  chad[k + 6] = rnd1() * 6; chad[k + 7] = rnd1() * 6; chad[k + 8] = (rnd1() - 0.5) * 16; chad[k + 9] = (rnd1() - 0.5) * 16;
  chad[k + 10] = 3.2; chad[k + 11] = row + 0.5 + v * 0.01;
}
function chadBurst(lo, hi, n, force) {
  for (var i = 0; i < n; i++) {
    var r = lo + ((rnd1() * (hi - lo + 1)) | 0);
    if (live[r] > 0.12) chadThrow(r, live[r], force);
  }
}
function chadStep(dt) {
  if (kick.hit) chadBurst(0, 4, S.reduced ? 2 : 7, 0.6 + kick.strength);
  if (snare.hit) chadBurst(4, 11, S.reduced ? 1 : 5, 0.8);
  if (hat.hit) chadBurst(11, 15, S.reduced ? 0 : 3, 0.6);
  var drag = Math.exp(-dt * 1.5), spin = Math.exp(-dt * 0.5), alive = 0;
  for (var i = 0; i < CHADS; i++) {
    var k = i * 12, o = alive * 8;
    if (chad[k + 10] <= 0) continue;
    chad[k + 10] -= dt;
    if (chad[k + 1] > FLOOR_Y + 0.06) {
      chad[k + 3] *= drag; chad[k + 5] *= drag; chad[k + 4] = chad[k + 4] * drag - 26 * dt;
      chad[k] += (chad[k + 3] + Math.sin(chad[k + 6]) * 1.2) * dt; chad[k + 1] += chad[k + 4] * dt; chad[k + 2] += chad[k + 5] * dt;
      chad[k + 6] += chad[k + 8] * dt; chad[k + 7] += chad[k + 9] * dt; chad[k + 8] *= spin; chad[k + 9] *= spin;
    } else { chad[k + 1] = FLOOR_Y + 0.05; chad[k + 6] = Math.PI / 2; }
    chadBuf[o] = chad[k]; chadBuf[o + 1] = chad[k + 1]; chadBuf[o + 2] = chad[k + 2]; chadBuf[o + 3] = 0.34;
    chadBuf[o + 4] = chad[k + 6]; chadBuf[o + 5] = chad[k + 7]; chadBuf[o + 6] = clamp01(chad[k + 10] * 2); chadBuf[o + 7] = chad[k + 11];
    alive++;
  }
  return alive;
}

// ── View: how the scene is laid out for this tile shape ─────────────────────
var cam = camNew(27, 1, 260), gov = govNew({ budgetMs: 9 });
var view = { w: 0, h: 0, dist: 60, xl: -30, xr: 30, xh: -25, ty: 0, pitch: 0.13, lampY: 15.6 };
var YAW = -0.27;
var tmpV = new Float32Array(3), tmpA = new Float32Array(3);
function placeCamera(yaw, aspect) {
  cam.target[0] = 0; cam.target[1] = view.ty; cam.target[2] = 0;
  camOrbit(cam, yaw, view.pitch, view.dist);
  camUpdate(cam, aspect);
}
var DRIFT = 0.055;                            // camera yaw drift, either way
var FLANGE = 4.35;                            // widest radius of a roller
// How far (in screen x, -1..1) a roller standing at x reaches toward side s.
function rollerReach(x, s, aspect) {
  var far = -9;
  for (var d = -1; d <= 1; d++) {
    placeCamera(YAW + d * DRIFT, aspect);
    for (var a = 0; a < 16; a++) for (var e = 0; e < 2; e++) {
      m4Point(tmpV, cam.viewProj, x + FLANGE * Math.cos(a * Math.PI / 8), e ? TAPE_HALF + 0.5 : FLOOR_Y, -ROLL_R + FLANGE * Math.sin(a * Math.PI / 8));
      if (tmpV[0] * s > far) far = tmpV[0] * s;
    }
  }
  return far;
}
function fitRoller(s, aspect) {               // the outermost spot where all of it stays in frame
  var lo = 0, hi = view.dist * 2;
  for (var i = 0; i < 18; i++) {
    var m = (lo + hi) / 2;
    if (rollerReach(m * s, s, aspect) < 0.975) lo = m; else hi = m;
  }
  return lo * s;
}
// Screen y (-1..1) of the lowest and highest point of the punch head and both
// rollers, over the camera's whole drift and the head's whole travel.
var headPts = null, spanY = [0, 0], EDGE_Y = 0.965;
var HEAD_Z = [-0.45, 0.15];                   // how far a kick pushes the head back, and its rebound
function spanPoint(x, y, z) {
  m4Point(tmpV, cam.viewProj, x, y, z);
  if (tmpV[1] < spanY[0]) spanY[0] = tmpV[1];
  if (tmpV[1] > spanY[1]) spanY[1] = tmpV[1];
}
function machineSpan(aspect) {
  if (!headPts) headPts = headMesh().pos;
  spanY[0] = 9; spanY[1] = -9;
  for (var d = -1; d <= 1; d++) {
    placeCamera(YAW + d * DRIFT, aspect);
    for (var i = 0; i < headPts.length; i += 3) for (var e = 0; e < 2; e++)
      spanPoint(headPts[i] + view.xh - 0.5, headPts[i + 1], headPts[i + 2] + HEAD_Z[e]);
    for (var a = 0; a < 16; a++) for (var s = 0; s < 2; s++) {
      var c = Math.cos(a * Math.PI / 8), n = Math.sin(a * Math.PI / 8), x = s ? view.xr : view.xl;
      spanPoint(x + FLANGE * c, FLOOR_Y, -ROLL_R + FLANGE * n);
      spanPoint(x + FLANGE * c, TAPE_HALF + 0.5, -ROLL_R + FLANGE * n);
      spanPoint(x + 1.45 * c, TAPE_HALF + 1.75, -ROLL_R + 1.45 * n);
    }
  }
}
function layout() {
  if (view.w === glW && view.h === glH) return;
  view.w = glW; view.h = glH;
  var asp = glW / glH, k = smooth01((asp - 1.5) / 1.5);
  var part = lerp(0.50, 0.70, k);             // share of the tile height the tape takes
  // A narrow tile backs the camera off until the whole machine fits across it.
  var vh = Math.max(TAPE_HALF * 2 / part, 39 / asp), tall = smooth01((1.3 - asp) / 0.6);
  view.dist = vh / 2 / Math.tan(cam.fov / 2);
  view.ty = lerp(lerp(-vh * 0.075, -vh * 0.03, k), -vh * 0.015, tall);
  view.pitch = lerp(lerp(0.17, 0.12, k), 0.24, tall);
  view.lampY = lerp(lerp(14.2, 13.6, k), 18.5, tall);
  // Spread the rollers to the sides, then check the height. In a wide strip the
  // near end of the machine comes close to the camera and looms past the frame,
  // so slide the view, and back off only if it is too tall, until all of it fits.
  for (var i = 0; i < 16; i++) {
    view.xl = fitRoller(-1, asp);
    view.xh = view.xl + 2.6;
    view.xr = Math.min(fitRoller(1, asp), view.xh + HIST - 4);   // never more tape than history
    machineSpan(asp);
    var lo = spanY[0], hi = spanY[1], slide = 0;
    if (lo > -EDGE_Y - 0.002 && hi < EDGE_Y + 0.002) break;
    if (hi - lo > EDGE_Y * 2) { slide = (hi + lo) / 2; view.dist *= (hi - lo) / (EDGE_Y * 2); }
    else slide = lo < -EDGE_Y ? lo + EDGE_Y : hi - EDGE_Y;
    view.ty += slide * view.dist * Math.tan(cam.fov / 2);
  }
  cam.far = Math.max(260, view.dist + 120);
}

// ── WebGL drawing ───────────────────────────────────────────────────────────
var POST = { exposure: 1, bloom: 0.6, threshold: 1.0, knee: 0.6, radius: 1, vignette: 0.42, grain: 0.03, aberration: 0, saturation: 1.05, time: 0 };
var Q_STEPS = [26, 22, 18, 14, 12], Q_MSAA = [4, 4, 2, 2, 0], Q_DUST = [420, 340, 240, 160, 100];
var G = null, glFailed = false, builtGen = -1;
var beams = null, beams2 = null;
var lampA = new Float32Array(3), lampB = new Float32Array(3), paper = new Float32Array(3), front = new Float32Array(3), metal = new Float32Array(3);
var hot = new Float32Array(3), penCol = new Float32Array(3), lampPos = new Float32Array(3), keyDir = v3Normalize(new Float32Array(3), [-0.55, 0.62, 0.56]);
var envLow = new Float32Array(3), envMidC = new Float32Array(3), envHigh = new Float32Array(3), envKeyC = new Float32Array(3), envFillC = new Float32Array(3);
var dirKey = v3Normalize(new Float32Array(3), [-0.5, 0.55, 0.67]), dirFill = v3Normalize(new Float32Array(3), [0.85, 0.25, 0.3]);
var warm = [0.80, 0.76, 0.69], grey = [0.5, 0.5, 0.5], coolW = [0.86, 0.93, 1.0];
var mat = m4(), mTmp = m4(), smallTile = false;

function buildGL() {
  postInit({ samples: 4, levels: 5 });
  beams = rtNew({ hdr: true, small: true }); beams2 = rtNew({ hdr: true, small: true });
  var g = {
    room: glProgram(GLSL_RAY_VS, FS_ROOM, 'room'), tape: glProgram(VS_TAPE, FS_TAPE, 'tape'),
    part: glProgram(VS_PART, FS_PART, 'machine'), pen: glProgram(VS_PEN, FS_PEN, 'pen'),
    beam: glProgram(GLSL_RAY_VS, FS_BEAM, 'beams'), soft: glProgram(GLSL_FULLSCREEN_VS, FS_SOFT, 'soften'), add: glProgram(GLSL_FULLSCREEN_VS, FS_ADD, 'add'),
    dust: glProgram(VS_DUST, FS_DOT, 'dust'), chad: glProgram(VS_CHAD, FS_CHAD, 'chads'),
    mTape: glMesh(tapeMesh()), mRoller: glMesh(rollerMesh()), mHead: glMesh(headMesh()), mPin: glMesh(pinMesh()),
    mTooth: glMesh(toothMesh()), mRail: glMesh(meshBox(1, 1, 1)),
    mChad: glMesh(meshTransform(meshCylinder(1, 1, 0.12, 18, true), m4Rotation(m4(), 1, 0, 0, Math.PI / 2))),
    fibre: fibreTex(), hist: glDataTex(HIST, ROWS, gl.R8, gl.RED, gl.UNSIGNED_BYTE, gl.NEAREST)
  };
  glInstances(g.mPin, idData(ROWS), [[4, 1]], 1);
  glInstances(g.mTooth, idData(40), [[4, 1]], 1);
  g.chadVbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, g.chadVbo);
  gl.bufferData(gl.ARRAY_BUFFER, chadBuf.byteLength, gl.DYNAMIC_DRAW);
  glInstances(g.mChad, g.chadVbo, [[4, 4], [5, 4]], 8);
  var P = [], I = [], n = 320;
  for (var i = 0; i <= n; i++) P.push(i / n, -1, 0, i / n, 1, 0);
  for (i = 0; i < n; i++) I.push(i * 2, i * 2 + 2, i * 2 + 1, i * 2 + 1, i * 2 + 2, i * 2 + 3);
  g.mPen = glMesh({ pos: new Float32Array(P), idx: new Uint16Array(I) });
  return g;
}

function lampShade(out, c, lum) {       // same brightness whatever the palette
  colSat(out, c, 1.2);
  colLift(out, lum); colCap(out, lum * 1.35);
}
function colours() {
  colTheme(f0.theme);
  lampShade(lampA, colT.accent, 0.34);
  lampShade(lampB, colT.accent2, 0.30);
  colMix(tmpA, colT.support, grey, 0.3); colLift(tmpA, 0.4);
  colMix(paper, warm, tmpA, 0.18);
  colMix(front, coolW, colT.highlight, 0.25); colScale(front, front, 0.05 + 0.03 * envLevel.v);
  colMix(metal, colT.bg, grey, 0.35); colLift(metal, 0.16);
  colMix(hot, colT.hot, colWhite, 0.35);
  colScale(envLow, colT.bg, 0.5);
  colScale(envMidC, lampA, 0.022 + 0.03 * envBass.v);
  colMix(envHigh, colT.bg, lampB, 0.08);
  colMix(envKeyC, coolW, colT.highlight, 0.4); colScale(envKeyC, envKeyC, 0.34);
  colScale(envFillC, lampB, 0.4);
}
function tapeUniforms(u) {
  gl.uniform1i(u.uHist, 0);
  gl.uniform4f(u.uTape, S.col + S.frac, view.xh, view.xl, view.xr);
  gl.uniform3fv(u.uLampA, lampA); gl.uniform3fv(u.uLampB, lampB); gl.uniform3fv(u.uLamp, lampPos);
}
function use(p) { gl.useProgram(p.prog); tapeUniforms(p.u); return p.u; }
function music(u) { gl.uniform4f(u.uMus, envBass.v, envMid.v, envLevel.v, S.flare); }
var f0 = null;

function drawGL(f, dt) {
  if (builtGen !== glGen) {
    try { G = buildGL(); builtGen = glGen; view.w = 0; }
    catch (e) { glFailed = true; console.error('freqgrid: ' + e.message); return; }
  }
  f0 = f;
  colours();
  govBegin(gov);
  postSamples(Q_MSAA[gov.level]);
  var sc = Math.min(1, 1440 / glH) * gov.scale;
  postResize(Math.round(glW * sc), Math.round(glH * sc));
  layout();
  smallTile = glH < 200;
  var asp = glW / glH, drift = S.reduced ? 0 : Math.sin(S.time * 0.126) * DRIFT;
  placeCamera(YAW + drift, asp);
  var sway = S.reduced ? 0 : 1;
  v3Set(lampPos, lerp(view.xl, view.xr, 0.70) + 3 * Math.sin(S.time * 0.21) * sway + 1.6 * dip.x * sway, view.lampY + 0.4 * Math.sin(S.time * 0.17) * sway, -27);
  var alive = chadStep(dt), u;

  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, G.hist);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, HIST, ROWS, gl.RED, gl.UNSIGNED_BYTE, hist);
  audTexUpdate(f);
  gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.depthMask(false);

  // 1. beams, at a third of the resolution
  rtResize(beams, Math.ceil(post.scene.w / 3), Math.ceil(post.scene.h / 3));
  rtBind(beams);
  glBindTex(0, G.hist);
  u = use(G.beam);
  gl.uniformMatrix4fv(u.uInvViewProj, false, cam.invViewProj);
  gl.uniform3fv(u.uEye, cam.eye);
  gl.uniform4f(u.uHaze, 5 + 13 * envMid.v, smallTile ? 14 : Q_STEPS[gov.level], S.time, FLOOR_Y);
  glDrawFullscreen();

  rtResize(beams2, beams.w, beams.h);
  rtBind(beams2);
  gl.useProgram(G.soft.prog); u = G.soft.u;
  glBindTex(0, beams.tex);
  gl.uniform1i(u.uTex, 0);
  gl.uniform2f(u.uTexel, 1 / beams.w, 1 / beams.h);
  glDrawFullscreen();
  glBindTex(0, G.hist);

  // 2. room
  postBegin();
  gl.depthMask(true); gl.clearDepth(1); gl.clearColor(0, 0, 0, 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.depthMask(false);
  u = use(G.room); music(u);
  gl.uniformMatrix4fv(u.uInvViewProj, false, cam.invViewProj);
  gl.uniform3fv(u.uEye, cam.eye); gl.uniform3fv(u.uBg, colT.bg); gl.uniform3fv(u.uPaper, paper);
  gl.uniform1f(u.uTime, S.time); gl.uniform1f(u.uFloor, FLOOR_Y);
  gl.uniform4f(u.uShadow, view.xl, view.xr, 5.2, 1 / Math.max(117.6, view.dist * 1.3));
  glDrawFullscreen();

  // 3. machine
  gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.enable(gl.CULL_FACE);
  u = use(G.part); music(u);
  gl.uniformMatrix4fv(u.uVP, false, cam.viewProj);
  gl.uniform3fv(u.uEye, cam.eye); gl.uniform3fv(u.uBg, colT.bg); gl.uniform3fv(u.uMetal, metal); gl.uniform3fv(u.uHot, hot);
  gl.uniform1f(u.uFloor, FLOOR_Y);
  gl.uniform1fv(u.uPins, pins); gl.uniform1f(u.uHead, -1000);
  envUniforms(u, envLow, envMidC, envHigh, dirKey, envKeyC, dirFill, envFillC);
  for (var s = 0; s < 2; s++) {
    var rx = s ? view.xr : view.xl;
    // the tape runs left to right over the front, so the rollers turn that way
    m4Rotation(mat, 0, 1, 0, S.roll); mat[12] = rx; mat[13] = 0; mat[14] = -ROLL_R;
    gl.uniformMatrix4fv(u.uM, false, mat);
    gl.uniform1f(u.uMode, 0); gl.uniform1f(u.uRibs, 1);
    glDraw(G.mRoller);
    // teeth sit in the sprocket holes: hole centres are at half-integer tape coordinates
    var phase = (S.col + S.frac - (rx - view.xh) - 0.5) / ROLL_R;
    m4Translation(mat, rx, 0, -ROLL_R);
    gl.uniformMatrix4fv(u.uM, false, mat);
    gl.uniform1f(u.uMode, 1); gl.uniform1f(u.uRibs, 0);
    gl.uniform4f(u.uPin, phase, ROLL_R, 0, 0);
    glDraw(G.mTooth, 40);
  }
  gl.uniform1f(u.uMode, 0); gl.uniform1f(u.uRibs, 0);
  m4Translation(mat, view.xh - 0.5, 0, dip.x * -0.9);
  gl.uniformMatrix4fv(u.uM, false, mat);
  gl.uniform1f(u.uHead, view.xh - 0.5);
  glDraw(G.mHead);
  gl.uniform1f(u.uHead, -1000);
  gl.uniform1f(u.uMode, 2);
  gl.uniform1f(u.uHead, view.xh - 0.5);
  gl.uniform4f(u.uPin, 1.15, 0, 0, 0);
  m4Translation(mat, view.xh - 0.5, 0, 3.2 - dip.x * 0.9);
  gl.uniformMatrix4fv(u.uM, false, mat);
  glDraw(G.mPin, ROWS);
  gl.uniform1f(u.uHead, -1000);
  gl.uniform1f(u.uMode, 0);
  for (s = -1; s < 2; s += 2) {               // gate rails
    m4Scaling(mat, view.xr - view.xl - 8.6, 0.34, 0.7);
    mat[12] = (view.xl + view.xr) / 2; mat[13] = s * (TAPE_HALF + 0.42); mat[14] = 0.1;
    gl.uniformMatrix4fv(u.uM, false, mat);
    glDraw(G.mRail);
  }

  // 4. tape
  gl.disable(gl.CULL_FACE);
  glBindTex(1, G.fibre); glBindTex(0, G.hist);
  u = use(G.tape); music(u);
  gl.uniform1i(u.uFibre, 1);
  gl.uniformMatrix4fv(u.uVP, false, cam.viewProj);
  gl.uniform1f(u.uR, ROLL_R); gl.uniform1f(u.uHalf, TAPE_HALF); gl.uniform1f(u.uTime, S.time % (Math.PI * 20));
  gl.uniform4f(u.uWave, (0.03 + 0.24 * envBass.v) * (S.reduced ? 0.4 : 1), S.ripple, S.rippleAmp * Math.exp(-S.ripple * 0.02), 0);
  gl.uniform3fv(u.uEye, cam.eye); gl.uniform3fv(u.uBg, colT.bg); gl.uniform3fv(u.uPaper, paper); gl.uniform3fv(u.uFront, front);
  gl.uniform3fv(u.uHot, hot); gl.uniform3fv(u.uKeyDir, keyDir);
  gl.uniform1f(u.uGlint, 0.15 + 1.6 * envTreble.v);
  var wx = S.reduced ? 0.5 : 0.5 + 0.38 * Math.sin(S.time * 0.23 + 0.4);
  gl.uniform3f(u.uIdle, 0.2 * idleGlow, lerp(view.xh, view.xr, wx), 7.5 + (S.reduced ? 0 : 3 * Math.sin(S.time * 0.31)));
  glDraw(G.mTape);

  // 5. chads
  if (alive > 0 && !smallTile) {
    gl.bindBuffer(gl.ARRAY_BUFFER, G.chadVbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, chadBuf);
    u = use(G.chad);
    gl.uniformMatrix4fv(u.uVP, false, cam.viewProj);
    gl.uniform3fv(u.uEye, cam.eye); gl.uniform3fv(u.uPaper, paper); gl.uniform3fv(u.uFront, front); gl.uniform3fv(u.uKeyDir, keyDir);
    glDraw(G.mChad, alive);
  }

  // 6. light in the air
  gl.depthMask(false); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
  gl.useProgram(G.pen.prog); u = G.pen.u;
  glBindTex(0, audTex.wave);
  gl.uniform1i(u.uWaveTex, 0);
  gl.uniformMatrix4fv(u.uVP, false, cam.viewProj);
  gl.uniform4f(u.uTape, 0, view.xh, view.xl + 3, view.xr - 3);
  gl.uniform4f(u.uPen, TAPE_HALF + 1.35, 1.5, Math.max(0.065, 2.0 * view.dist * Math.tan(cam.fov / 2) / glH), 0.3);
  colMix(penCol, colT.highlight, hot, 0.3); colLift(penCol, 0.4); colScale(penCol, penCol, 0.7 + 1.2 * envLevel.v);
  gl.uniform3fv(u.uCol, penCol);
  glDraw(G.mPen);
  glBindTex(0, G.hist);
  if (!smallTile) {
    u = use(G.dust);
    gl.uniformMatrix4fv(u.uVP, false, cam.viewProj);
    gl.uniform1f(u.uFloor, FLOOR_Y);
    gl.uniform4f(u.uD, S.time % 5000, post.scene.h / Math.tan(cam.fov / 2) / 2, 1.2 + 5 * envTreble.v + 3 * hat.pulse, 0);
    gl.bindVertexArray(glEmptyVao());
    gl.drawArrays(gl.POINTS, 0, Q_DUST[gov.level]);
  }
  gl.disable(gl.DEPTH_TEST);
  gl.useProgram(G.add.prog); u = G.add.u;
  glBindTex(0, beams2.tex);
  gl.uniform1i(u.uTex, 0);
  gl.uniform2f(u.uGain, (0.05 + 0.15 * envMid.v + 0.07 * envLevel.v) * (1 + 0.6 * S.flare), 0.5 * S.flare);
  glDrawFullscreen();

  POST.time = S.time % 100;
  POST.exposure = 1.05 + 0.22 * envLevel.v;
  POST.bloom = 0.55 + 0.35 * envLevel.v;
  postEnd(POST);
  govEnd(gov, dt);
}

// ── Canvas 2D fallback: the same tape, seen flat ────────────────────────────
var f2 = { a: '', b: '' };
function draw2d(f) {
  var ctx = fallbackCtx(f); if (!ctx) return;
  var w = f.size.width, h = f.size.height; if (!(w > 0 && h > 0)) return;
  var t = f.theme || {}, acc = t.accent || '#7c8cdc', acc2 = t.accent2 || '#dc7c8c';
  var th = Math.min(h * 0.74, w * 0.9), p = th / (ROWS + 3.4), y0 = (h - th) / 2, base = y0 + th - 1.7 * p, r, i;
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#07080c'; ctx.fillRect(0, 0, w, h);
  ctx.globalAlpha = 0.10 + 0.16 * envBass.v + 0.08 * S.flare;             // the lamp behind
  ctx.fillStyle = acc; ctx.fillRect(0, y0 - p * 0.6, w, th + p * 1.2);
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#26241f'; ctx.fillRect(0, y0, w, th);                   // the paper
  ctx.globalAlpha = 0.08 + 0.18 * envBass.v;
  ctx.fillStyle = acc; ctx.fillRect(0, y0 + th * 0.3, w, th * 0.7);
  ctx.fillStyle = acc2; ctx.fillRect(0, y0, w, th * 0.3);
  var cols = Math.min(HIST - 2, Math.ceil(w / p) + 1), xh = 2.2 * p, TAU = Math.PI * 2;
  // sprocket holes tick by along both edges
  ctx.globalAlpha = 0.6; ctx.fillStyle = acc2;
  for (i = -3; i < cols; i++) {
    var sx = xh + (S.frac + i + 0.5) * p - p;
    ctx.fillRect(sx - p * 0.18, y0 + p * 0.62, p * 0.36, p * 0.36);
    ctx.fillRect(sx - p * 0.18, y0 + th - p * 0.98, p * 0.36, p * 0.36);
  }
  for (r = 0; r < ROWS; r++) {
    var col = r + 0.5 > ROWS * 0.7 ? acc2 : acc;
    ctx.fillStyle = col;
    var y = base - (r + 0.5) * p;
    for (i = 0; i < cols; i++) {
      var v = hist[r * HIST + ((S.col - i + HIST) % HIST)] / 255, x = xh + (S.frac + i - 0.5) * p;
      if (v < 0.03) { ctx.globalAlpha = 0.16; ctx.fillRect(x - p * 0.06, y - p * 0.06, p * 0.12, p * 0.12); continue; }
      var rad = 0.42 * p * (0.3 + 0.7 * v);
      ctx.globalAlpha = 0.6; ctx.fillStyle = '#07080c';                    // the hole itself, dark
      ctx.beginPath(); ctx.arc(x, y, rad * 1.12, 0, TAU); ctx.fill();
      ctx.fillStyle = col;                                                 // then its light, in proportion
      ctx.globalAlpha = 0.16 * v; ctx.beginPath(); ctx.arc(x, y, rad * 1.7, 0, TAU); ctx.fill();
      ctx.globalAlpha = 0.95 * v; ctx.beginPath(); ctx.arc(x, y, rad, 0, TAU); ctx.fill();
    }
  }
  // the punch head
  ctx.globalAlpha = 1; ctx.fillStyle = '#14161c';
  ctx.fillRect(xh - p * 1.7 + dip.x * p * 0.3, y0 - p * 0.8, p * 1.5, th + p * 1.6);
  for (r = 0; r < ROWS; r++) {
    ctx.fillStyle = r + 0.5 > ROWS * 0.7 ? acc2 : acc;
    ctx.globalAlpha = 0.2 + 0.8 * pins[r];
    ctx.beginPath(); ctx.arc(xh - p * 0.95 + dip.x * p * 0.3, base - (r + 0.5) * p, p * (0.2 + 0.14 * pins[r]), 0, TAU); ctx.fill();
  }
  ctx.globalAlpha = 1;
}

viz.on('frame', function (f) {
  if (!f || !f.size) return;
  var dt = f.dt; if (!(dt > 0)) dt = 0.016; else if (dt > 0.25) dt = 0.25;
  stepAudio(f, dt);
  if (gl && !glFailed) { if (glFrame()) drawGL(f, dt); if (!glFailed) return; }
  draw2d(f);
});
