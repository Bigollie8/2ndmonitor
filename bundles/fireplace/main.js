// Fireplace: a stone hearth, an iron grate, burning logs, and a fire that is
// the only real light in the room.
//
// Seven flame columns ride seven slices of the spectrum (low notes on the
// left), blended into one fire. Three point lights follow the left, middle and
// right of that fire, so the music also plays across the stones, the logs and
// the shadows on the hearth. Kicks throw sparks up the chimney, snares crack a
// log, hats pop embers, treble quickens the flames.
//
// Layout: 1. kit blocks (pasted from docs/viz-kit)  2. audio and sparks, shared
// by both renderers  3. models  4. shaders  5. WebGL frame  6. 2D fallback.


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

// The five regular solids as raw polygons { v: [[x,y,z]...], f: [[i,j,k,..]...] }
// with circumradius 1. kind: 'tetra' | 'cube' | 'octa' | 'dodeca' | 'icosa'.
// Feed the result to meshFacet() for a hard-edged model, or use meshIcosphere().
function meshPlatonic(kind) {
  var t = (1 + Math.sqrt(5)) / 2, v, f, i;
  if (kind === 'tetra') {
    v = [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]];
    f = [[0, 1, 2], [0, 3, 1], [0, 2, 3], [1, 3, 2]];
  } else if (kind === 'cube') {
    v = [];
    for (i = 0; i < 8; i++) v.push([i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1]);
    f = [[0, 2, 6, 4], [1, 5, 7, 3], [0, 4, 5, 1], [2, 3, 7, 6], [0, 1, 3, 2], [4, 6, 7, 5]];
  } else if (kind === 'octa') {
    v = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
    f = [[0, 2, 4], [2, 1, 4], [1, 3, 4], [3, 0, 4], [2, 0, 5], [1, 2, 5], [3, 1, 5], [0, 3, 5]];
  } else {
    v = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t],
         [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]];
    f = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
         [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
    if (kind === 'dodeca') {
      // The dual of the icosahedron: one vertex per face, one pentagon per vertex.
      var dv = [], df = [];
      for (i = 0; i < f.length; i++) {
        var A = v[f[i][0]], B = v[f[i][1]], C = v[f[i][2]];
        dv.push([A[0] + B[0] + C[0], A[1] + B[1] + C[1], A[2] + B[2] + C[2]]);
      }
      for (i = 0; i < v.length; i++) {
        var ax = v[i], around = [];
        // any two axes perpendicular to this vertex, to sort its faces by angle
        var ux = ax[1], uy = -ax[0], uz = 0;
        if (Math.abs(ux) + Math.abs(uy) < 1e-6) { ux = 0; uy = ax[2]; uz = -ax[1]; }
        var wx = ax[1] * uz - ax[2] * uy, wy = ax[2] * ux - ax[0] * uz, wz = ax[0] * uy - ax[1] * ux;
        for (var k = 0; k < f.length; k++) {
          if (f[k].indexOf(i) < 0) continue;
          var c = dv[k];
          around.push([k, Math.atan2(c[0] * wx + c[1] * wy + c[2] * wz, c[0] * ux + c[1] * uy + c[2] * uz)]);
        }
        around.sort(function (p, q) { return p[1] - q[1]; });
        df.push(around.map(function (p) { return p[0]; }));
      }
      v = dv; f = df;
    }
  }
  for (i = 0; i < v.length; i++) {
    var l = Math.hypot(v[i][0], v[i][1], v[i][2]);
    v[i] = [v[i][0] / l, v[i][1] / l, v[i][2] / l];
  }
  return { v: v, f: f };
}

// A smooth sphere from a subdivided icosahedron: even triangles, no poles.
// subdiv 0 = 20 faces, 1 = 80, 2 = 320, 3 = 1280, 4 = 5120.
function meshIcosphere(r, subdiv) {
  var ico = meshPlatonic('icosa'), V = ico.v.slice(), F = ico.f, cache = {}, i;
  function mid(a, b) {
    var key = a < b ? a * 100000 + b : b * 100000 + a;
    if (cache[key] !== undefined) return cache[key];
    var x = V[a][0] + V[b][0], y = V[a][1] + V[b][1], z = V[a][2] + V[b][2], l = Math.hypot(x, y, z);
    V.push([x / l, y / l, z / l]);
    return (cache[key] = V.length - 1);
  }
  for (var s = 0; s < subdiv; s++) {
    var G = [];
    for (i = 0; i < F.length; i++) {
      var a = F[i][0], b = F[i][1], c = F[i][2], ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
      G.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
    }
    F = G;
  }
  var P = [], N = [], U = [], I = [];
  for (i = 0; i < V.length; i++) {
    P.push(V[i][0] * r, V[i][1] * r, V[i][2] * r); N.push(V[i][0], V[i][1], V[i][2]);
    U.push(Math.atan2(V[i][2], V[i][0]) / (Math.PI * 2) + 0.5, Math.acos(Math.max(-1, Math.min(1, V[i][1]))) / Math.PI);
  }
  for (i = 0; i < F.length; i++) I.push(F[i][0], F[i][1], F[i][2]);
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

// Recompute smooth normals from the triangles (after you displace vertices).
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


// ════════════════════════════════════════════════════════════════════════════
// 2. Audio state and sparks (shared by WebGL and the 2D fallback)
// ════════════════════════════════════════════════════════════════════════════
var COLS = 7, PROF = 64, SPARKS = 600;
var envBass = envNew(0.04, 0.30), envMid = envNew(0.08, 0.45), envTreble = envNew(0.03, 0.22);
var envLoud = envNew(0.7, 2.6), kick = beatNew(0.26), snare = beatNew(0.26), hat = beatNew(0.14, 0.07);
var idle = idleNew(), punch = springNew(2.6, 0.55, 0), logJolt = springNew(5, 0.35, 0);
var S = {
  t: 0, flow: 0, sway: 0, puffY: 9, puffA: 0, crack: 0, crackX: 0, reduced: false,
  ember: 0.5, popAcc: 0, kickAcc: 0, roar: 0
};
var colH = new Float32Array(COLS).fill(0.2);      // each column's height, 0..1
var prof = new Float32Array(PROF);                // the blended skyline of the fire, 0..1
var lightBase = new Float32Array(3).fill(0.5);    // where each light has been over the last second or so
var lights = new Float32Array(3).fill(0.4);       // left, middle, right of the fire
// The three shapes the hearth is built in. OW/OH: half width and height of the
// opening, FW: half width of the fire, FH: the tallest flame, all in metres-ish.
var LAYOUTS = [
  { OW: 2.42, OH: 2.0, FW: 1.52, FH: 1.62, span: 7.4, top: 2.9, viewH: 2.5, viewW: 5.6, cy: 0.86, mantel: 0 },
  { OW: 1.86, OH: 2.02, FW: 1.18, FH: 1.62, span: 4.6, top: 4.0, viewH: 3.74, viewW: 5.2, cy: 1.37, mantel: 1 },
  { OW: 1.34, OH: 2.3, FW: 0.86, FH: 1.75, span: 3.0, top: 6.4, viewH: 4.6, viewW: 3.75, cy: 1.9, mantel: 1 }
];
var layoutId = 1, LY = LAYOUTS[1];
function pickLayout(aspect) {
  // a little hysteresis, so dragging a tile edge does not rebuild twice
  var a = aspect * (layoutId === 0 ? 1.06 : layoutId === 2 ? 0.94 : 1);
  var n = a > 2.25 ? 0 : a < 1.12 ? 2 : 1;
  LY = LAYOUTS[n];
  if (n !== layoutId) { layoutId = n; return true; }
  return false;
}

// Spark pool: position, life (1 -> 0), velocity, decay, size, kind.
// kind 0/1/2: rises and cools to accent (every third to accent2).
// kind >= 3: a heavy ember that arcs out and bounces on the hearth.
var sp = {
  x: new Float32Array(SPARKS), y: new Float32Array(SPARKS), z: new Float32Array(SPARKS), life: new Float32Array(SPARKS),
  vx: new Float32Array(SPARKS), vy: new Float32Array(SPARKS), vz: new Float32Array(SPARKS), dec: new Float32Array(SPARKS),
  size: new Float32Array(SPARKS), kind: new Uint8Array(SPARKS), next: 0, serial: 0
};
function spark(x, y, z, vx, vy, vz, secs, size, heavy) {
  var i = sp.next; sp.next = (i + 1) % SPARKS;
  sp.x[i] = x; sp.y[i] = y; sp.z[i] = z; sp.vx[i] = vx; sp.vy[i] = vy; sp.vz[i] = vz;
  sp.life[i] = 1; sp.dec[i] = 1 / secs; sp.size[i] = size;
  sp.kind[i] = (sp.serial++ % 3) + (heavy ? 3 : 0);
}
function rnd(a, b) { return a + Math.random() * (b - a); }

function stepSparks(dt) {
  var calm = S.reduced ? 0.45 : 1, i, n, x, k;
  if (kick.hit) {
    n = Math.round((12 + kick.strength * 48) * calm);
    k = 0.6 + kick.strength * 0.8;
    for (i = 0; i < n; i++) {
      x = (rnd(-1, 1) + rnd(-1, 1)) * 0.5 * LY.FW;
      spark(x, rnd(0.25, 0.7), rnd(-0.6, -0.2), x * 0.35 + rnd(-0.45, 0.45) * k, rnd(0.7, 2.7) * k * calm, rnd(-0.1, 0.35), rnd(0.7, 2.0), rnd(0.6, 1.5), false);
    }
  }
  if (snare.hit) {
    // a log cracks: a flare in the bark and a small spray out over the hearth
    S.crack = Math.min(1, 0.45 + snare.strength); S.crackX = rnd(-0.8, 0.8) * LY.FW;
    n = Math.round((5 + snare.strength * 16) * calm);
    k = Math.random() < 0.5 ? -1 : 1;
    for (i = 0; i < n; i++) spark(S.crackX, 0.48, -0.12, k * rnd(0.2, 1.7), rnd(0.5, 1.9), rnd(0.2, 1.3), rnd(0.8, 1.6), rnd(0.6, 1.2), true);
  }
  if (hat.hit) {
    n = S.reduced ? 1 : 2 + (hat.strength * 4 | 0);
    for (i = 0; i < n; i++) spark(rnd(-1, 1) * LY.FW, 0.2, rnd(-0.3, -0.05), rnd(-0.3, 0.3), rnd(0.9, 1.9), rnd(0, 0.3), rnd(0.5, 1.1), rnd(0.5, 0.9), false);
  }
  // a steady trickle: a lone spark now and then at rest, a stream when it roars
  S.popAcc += dt * (0.9 + S.roar * 26) * calm;
  while (S.popAcc > 1) {
    S.popAcc -= 1;
    x = (rnd(-1, 1) + rnd(-1, 1)) * 0.5 * LY.FW;
    spark(x, rnd(0.3, 0.6), rnd(-0.6, -0.15), rnd(-0.2, 0.2), rnd(0.5, 1.5) * calm, rnd(-0.05, 0.12), rnd(0.9, 2.6), rnd(0.45, 1.1), false);
  }
  var drag = Math.exp(-dt * 0.9), t = S.t;
  for (i = 0; i < SPARKS; i++) {
    if (sp.life[i] <= 0) continue;
    sp.life[i] -= dt * sp.dec[i];
    if (sp.kind[i] >= 3) {
      sp.vy[i] -= 3.6 * dt;
      if (sp.y[i] < 0.015 && sp.vy[i] < 0) { sp.y[i] = 0.015; sp.vy[i] *= -0.35; sp.vx[i] *= 0.6; sp.vz[i] *= 0.6; }
    } else {
      // hot air carries it up; two travelling waves stand in for turbulence
      var a = sp.y[i] * 3.1 - t * 1.9 + i * 1.7, b = sp.y[i] * 6.7 + t * 2.6 + i * 2.9;
      sp.vx[i] += (Math.sin(a) * 1.5 + Math.sin(b) * 1.1) * dt;
      sp.vz[i] += Math.cos(a * 1.3) * 0.35 * dt;
      sp.vy[i] += (0.75 + S.roar * 0.6) * dt;
      sp.vx[i] *= drag; sp.vy[i] *= drag; sp.vz[i] *= drag;
      if (sp.z[i] > -0.06 && sp.y[i] > 1.0) sp.vz[i] -= 1.4 * dt;   // drawn back up the flue
    }
    sp.x[i] += sp.vx[i] * dt; sp.y[i] += sp.vy[i] * dt; sp.z[i] += sp.vz[i] * dt;
  }
}

function stepAudio(f, dt) {
  var b = f.bands || {}, o = f.onset || {}, i, k;
  S.reduced = f.reducedMotion === true;
  envStep(envBass, b.bass || 0, dt);
  envStep(envMid, b.mid || 0, dt);
  envStep(envTreble, b.treble || 0, dt);
  envStep(envLoud, f.level || 0, dt);
  idleStep(idle, f.level || 0, dt);
  audSpectrum(f, dt, 0.04, 0.40);
  beatStep(kick, o.kick || 0, dt, 0.28);
  beatStep(snare, o.snare || 0, dt, 0.2);
  beatStep(hat, o.hat || 0, dt, 0.12);
  S.t += dt;
  var calm = S.reduced ? 0.5 : 1, bass = envBass.v, tre = envTreble.v;
  S.flow += dt * (3 + tre * 10) * 0.235 * calm;            // treble sets the flicker speed
  S.sway += dt * (0.35 + envMid.v * 0.9) * calm;
  // how well the fire is burning: slow, from banked coals to a roar
  S.roar = clamp01(envLoud.v * 2.1);
  if (kick.hit) {
    if (!S.reduced) { springKick(punch, kick.strength * 0.55); springKick(logJolt, kick.strength * 0.35); }
    S.puffY = 0; S.puffA = kick.strength * calm;
  }
  springStep(punch, 0, dt); springStep(logJolt, 0, dt);
  S.puffY += dt * 2.6; S.puffA *= Math.exp(-dt / 0.38);
  S.crack *= Math.exp(-dt / 0.20);
  var emberT = 0.42 + 0.10 * Math.sin(S.t * 0.7) * calm + bass * 0.75 + S.roar * 0.25 + kick.pulse * 0.45 * calm;
  S.ember += (emberT - S.ember) * expK(dt, 0.07);

  // Seven columns: bin * 0.7 + bass * 0.5, as ever, over a base that the slow
  // loudness sets. Part of the average is taken off so peaks still stand out.
  var sum = 0, e;
  for (i = 0; i < COLS; i++) {
    e = 0;
    for (k = 0; k < 9; k++) e += audSpec[i * 9 + k];
    colH[i] = e / 9; sum += e / 9;
  }
  sum /= COLS;
  for (i = 0; i < COLS; i++) {
    e = Math.max(0, colH[i] * 1.25 - sum * 0.38 - 0.03) * 0.95 + bass * 0.42;
    var wander = Math.sin(S.flow * (0.9 + i * 0.13) + i * 2.1) * 0.5 + Math.sin(S.flow * (1.7 - i * 0.09) + i * 4.7) * 0.5;
    var edge = 1 - 0.40 * Math.pow(Math.abs(i - 3) / 3, 2);
    e = 0.27 + S.roar * 0.11 + e * 0.92 + punch.x * 0.16;
    colH[i] = Math.min(1, Math.max(0.12, e * edge * (1 + wander * 0.16)));
  }
  // Blend them into one skyline; the waveform jitters the tips a little.
  var w = f.waveform, wn = w ? w.length : 0;
  for (i = 0; i < PROF; i++) {
    var u = (i / (PROF - 1) * 1.24 - 0.12) * (COLS - 1), hs = 0, ws = 0;     // columns 0..6, with a margin
    for (k = 0; k < COLS; k++) { var d = (u - k) * 1.5, g = Math.exp(-d * d); hs += g * colH[k]; ws += g; }
    var ends = smooth01((u + 0.85) / 1.7) * smooth01((COLS - 0.15 - u) / 1.7);
    var jit = wn ? ((w[(i * 0.25 | 0) * (wn >> 4)] || 128) - 128) / 128 : 0;
    prof[i] = Math.max(0, (hs / (ws + 0.02) * (0.86 + 0.14 * Math.min(1, ws)) + jit * 0.035) * ends);
  }
  // Each light follows its third of the fire. Modulation is held to a gentle
  // range so the room glows and breathes but never strobes.
  for (i = 0; i < 3; i++) {
    var h3 = (colH[i * 2] + colH[i * 2 + 1] + colH[i * 2 + (i === 2 ? 1 : 2)]) / 3 + (i === 2 ? (colH[6] - colH[5]) / 3 : 0);
    var fl = Math.sin(S.flow * 3.1 + i * 2.2) * 0.05 + Math.sin(S.flow * 5.3 + i * 4.1) * 0.035;
    var target = 0.34 + h3 * 0.95 + bass * 0.12 + fl;
    lights[i] += (target - lights[i]) * expK(dt, S.reduced ? 0.35 : 0.07);
    lightBase[i] += (target - lightBase[i]) * expK(dt, 1.2);
    // a hard limit on flicker: never more than a quarter off that slow base
    lights[i] = Math.min(lightBase[i] * 1.25, Math.max(lightBase[i] * 0.75, lights[i]));
  }
  stepSparks(dt);
}

// ════════════════════════════════════════════════════════════════════════════
// 3. Models. Everything solid goes into one mesh. Vertex slots follow glMesh():
//    position, normal, uv = (material, seed), bary = (occlusion, a, b)
// ════════════════════════════════════════════════════════════════════════════
var M_STONE = 0, M_BRICK = 1, M_SLAB = 2, M_WOOD = 3, M_IRON = 4, M_LOG = 5, M_COAL = 6, M_WAX = 7, M_FLOOR = 8, M_GLAZE = 9, M_MORTAR = 10, M_END = 11, M_BARK = 12;
var ANDIRON_Z = 0.03, FIRE_Z = -0.42;

function makeRand(seed) {
  return function () { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 4294967296; };
}
function jh(x, y, z) { var n = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 1274126177); n = Math.imul(n ^ (n >>> 13), 1103515245); return ((n ^ (n >>> 16)) >>> 0) / 4294967296; }
function jnoise(x, y, z) {
  var i = Math.floor(x), j = Math.floor(y), k = Math.floor(z), u = smooth01(x - i), v = smooth01(y - j), w = smooth01(z - k);
  function l(a, b, t) { return a + (b - a) * t; }
  return l(l(l(jh(i, j, k), jh(i + 1, j, k), u), l(jh(i, j + 1, k), jh(i + 1, j + 1, k), u), v),
           l(l(jh(i, j, k + 1), jh(i + 1, j, k + 1), u), l(jh(i, j + 1, k + 1), jh(i + 1, j + 1, k + 1), u), v), w) * 2 - 1;
}

function sceneNew(L) {
  // where the camera can be: tiles of every shape, with the slow drift
  var E = [], y = L.cy + 0.16, z = L.viewH / 2 / Math.tan(cam.fov / 2) * 0.97;
  for (var i = 0; i < 4; i++) E.push(i & 1 ? 0.06 : -0.06, y, i & 2 ? 14 : z);
  return { P: [], N: [], U: [], B: [], I: [], eyes: E };
}
// Append a kit mesh. ao: number or function(x, y, z, ny). ab: optional function(vertex index) -> writes abTmp.
var abTmp = [0, 0];
function add(sc, m, mat, seed, ao, ab) {
  var n = m.pos.length / 3, i, k, p = m.pos, q = m.nrm, E = sc.eyes;
  // The camera never leaves its chair, so the back of a closed shape is never
  // seen. Those triangles are dropped here and cost nothing to draw.
  var solid = mat !== M_BRICK && mat !== M_MORTAR && mat !== M_FLOOR, seen = new Uint8Array(n), at = new Int32Array(n).fill(-1);
  for (i = 0; i < n; i++) {
    seen[i] = solid ? 0 : 1;
    for (k = 0; k < 12 && !seen[i]; k += 3) {
      var ex = E[k] - p[i * 3], ey = E[k + 1] - p[i * 3 + 1], ez = E[k + 2] - p[i * 3 + 2];
      if (ex * q[i * 3] + ey * q[i * 3 + 1] + ez * q[i * 3 + 2] > -0.12 * Math.hypot(ex, ey, ez)) seen[i] = 1;
    }
  }
  function put(i) {
    if (at[i] >= 0) return at[i];
    var x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2];
    sc.P.push(x, y, z); sc.N.push(q[i * 3], q[i * 3 + 1], q[i * 3 + 2]); sc.U.push(mat, seed);
    if (ab) ab(i); else { abTmp[0] = m.uv ? m.uv[i * 2] : 0; abTmp[1] = m.uv ? m.uv[i * 2 + 1] : 0; }
    sc.B.push(typeof ao === 'function' ? ao(x, y, z, q[i * 3 + 1]) : ao, abTmp[0], abTmp[1]);
    return (at[i] = sc.P.length / 3 - 1);
  }
  for (i = 0; i < m.idx.length; i += 3) {
    var a = m.idx[i], b = m.idx[i + 1], c = m.idx[i + 2];
    if (seen[a] || seen[b] || seen[c]) sc.I.push(put(a), put(b), put(c));
  }
}
function move(m, x, y, z) { for (var i = 0; i < m.pos.length; i += 3) { m.pos[i] += x; m.pos[i + 1] += y; m.pos[i + 2] += z; } return m; }

// A flat rectangle: origin o, edges u and v (normal = u x v), nu x nv cells.
function quad(o, u, v, nu, nv) {
  var P = [], N = [], U = [], I = [], i, j;
  var n = v3Normalize([0, 0, 0], v3Cross([0, 0, 0], u, v));
  for (j = 0; j <= nv; j++) for (i = 0; i <= nu; i++) {
    var a = i / nu, b = j / nv;
    P.push(o[0] + u[0] * a + v[0] * b, o[1] + u[1] * a + v[1] * b, o[2] + u[2] * a + v[2] * b);
    N.push(n[0], n[1], n[2]); U.push(a, b);
  }
  for (j = 0; j < nv; j++) for (i = 0; i < nu; i++) { var k = j * (nu + 1) + i; I.push(k, k + 1, k + nu + 2, k, k + nu + 2, k + nu + 1); }
  return meshMake(P, N, U, I);
}

// One rough-cut stone: a pillow over a four-cornered outline, with rounded
// arrises, a wandering edge and a lumpy face. c = [blx,bly, brx,bry, trx,try, tlx,tly].
// Rows of vertices sit where the shape bends: close together over the rounded
// arris, wide apart on the face, where the normal texture carries the detail.
var ARRIS = 0.055;
function stoneRows(len) {
  var e = ARRIS / (len * 0.5), m = Math.max(1, Math.round((len - ARRIS * 2) / 0.26)), o = [-1, -1 + e * 0.13, -1 + e * 0.45], i;
  if (e > 0.8) return [-1, -1 + e * 0.13, -1 + e * 0.45, 0, 1 - e * 0.45, 1 - e * 0.13, 1];
  for (i = 0; i <= m; i++) o.push((-1 + e) + (2 - e * 2) * i / m);
  o.push(1 - e * 0.45, 1 - e * 0.13, 1);
  return o;
}
function stone(c, z, depth, seed, rough) {
  var P = [], N = [], U = [], I = [], i, j;
  var w = Math.hypot(c[2] - c[0], c[3] - c[1]), h = Math.hypot(c[6] - c[0], c[7] - c[1]);
  var us = stoneRows(w), vs = stoneRows(h), n = us.length, nv = vs.length;
  for (j = 0; j < nv; j++) for (i = 0; i < n; i++) {
    var u = us[i], v = vs[j];
    var pu = u * (1 - 0.05 * Math.pow(Math.abs(v), 6)), pv = v * (1 - 0.05 * Math.pow(Math.abs(u), 6));
    var a = pu * 0.5 + 0.5, b = pv * 0.5 + 0.5;
    var x = (c[0] * (1 - a) + c[2] * a) * (1 - b) + (c[6] * (1 - a) + c[4] * a) * b;
    var y = (c[1] * (1 - a) + c[3] * a) * (1 - b) + (c[7] * (1 - a) + c[5] * a) * b;
    var ex = Math.max(0, 1 - Math.abs(u)) * w * 0.5, ey = Math.max(0, 1 - Math.abs(v)) * h * 0.5, r = ARRIS;
    var dx = Math.max(0, 1 - ex / r), dy = Math.max(0, 1 - ey / r);
    var round = Math.sqrt(Math.max(0, 1 - Math.min(1, dx * dx + dy * dy)));
    var inner = Math.min(1, Math.min(ex, ey) / 0.03);
    x += jnoise(x * 5, y * 5, seed * 97) * 0.016; y += jnoise(x * 5, y * 5, seed * 97 + 40) * 0.016;
    var lump = jnoise(x * 3.1, y * 3.1, seed * 61) * 0.6 + jnoise(x * 8, y * 8, seed * 61) * 0.4;
    P.push(x, y, z - 0.03 + (depth + 0.03) * round + lump * rough * inner); N.push(0, 0, 1); U.push(a, b);
  }
  for (j = 0; j < nv - 1; j++) for (i = 0; i < n - 1; i++) { var k = j * n + i; I.push(k, k + 1, k + n + 1, k, k + n + 1, k + n); }
  return meshNormals(meshMake(P, N, U, I));
}

// A bevelled, slightly uneven block (mantel beam, hearth slab, corbels).
function block(x0, y0, z0, x1, y1, z1, bev, wob, seg, seed) {
  var P = [], N = [], U = [], I = [], cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, cz = (z0 + z1) / 2;
  var hx = (x1 - x0) / 2, hy = (y1 - y0) / 2, hz = (z1 - z0) / 2;
  var F = [[1, 0, 0, 0, 0, -1, 0, 1, 0], [-1, 0, 0, 0, 0, 1, 0, 1, 0], [0, 1, 0, 1, 0, 0, 0, 0, -1], [0, -1, 0, 1, 0, 0, 0, 0, 1], [0, 0, 1, 1, 0, 0, 0, 1, 0], [0, 0, -1, -1, 0, 0, 0, 1, 0]];
  var H = [hx, hy, hz];
  for (var f = 0; f < 6; f++) {
    var a = F[f], base = P.length / 3;
    var lu = Math.abs(a[3]) * hx + Math.abs(a[4]) * hy + Math.abs(a[5]) * hz, lv = Math.abs(a[6]) * hx + Math.abs(a[7]) * hy + Math.abs(a[8]) * hz;
    var nu = Math.max(6, Math.round(lu * seg)), nv = Math.max(6, Math.round(lv * seg));
    for (var j = 0; j <= nv; j++) for (var i = 0; i <= nu; i++) {
      var su = i === 0 ? -1 : i === nu ? 1 : i === 1 ? -1 + bev * 0.6 / lu : i === nu - 1 ? 1 - bev * 0.6 / lu : (i - 1) / (nu - 2) * 2 - 1;
      var sv = j === 0 ? -1 : j === nv ? 1 : j === 1 ? -1 + bev * 0.6 / lv : j === nv - 1 ? 1 - bev * 0.6 / lv : (j - 1) / (nv - 2) * 2 - 1;
      if (i === 2) su = -1 + bev * 1.4 / lu; else if (i === nu - 2) su = 1 - bev * 1.4 / lu;
      if (j === 2) sv = -1 + bev * 1.4 / lv; else if (j === nv - 2) sv = 1 - bev * 1.4 / lv;
      var q = [(a[0] + a[3] * su + a[6] * sv) * hx, (a[1] + a[4] * su + a[7] * sv) * hy, (a[2] + a[5] * su + a[8] * sv) * hz], c = [0, 0, 0], d = [0, 0, 0], k;
      for (k = 0; k < 3; k++) { c[k] = Math.max(-(H[k] - bev), Math.min(H[k] - bev, q[k])); d[k] = q[k] - c[k]; }
      var l = Math.hypot(d[0], d[1], d[2]) || 1;
      d[0] /= l; d[1] /= l; d[2] /= l;
      var px = cx + c[0], py = cy + c[1], pz = cz + c[2], g = bev + jnoise(px * 2.3, py * 5 + seed, pz * 5) * wob + jnoise(px * 7, py * 9 + seed, pz * 9) * wob * 0.4;
      P.push(px + d[0] * g, py + d[1] * g, pz + d[2] * g); N.push(d[0], d[1], d[2]); U.push(su * 0.5 + 0.5, sv * 0.5 + 0.5);
    }
    for (j = 0; j < nv; j++) for (i = 0; i < nu; i++) { k = base + j * (nu + 1) + i; I.push(k, k + 1, k + nu + 2, k, k + nu + 2, k + nu + 1); }
  }
  return meshMake(P, N, U, I);
}

// A log from A to B: knobbly, slightly bent, with sawn ends.
function log(sc, A, B, r, seed, mat, endMat) {
  var ax = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], len = v3Len(ax); v3Normalize(ax, ax);
  var up = Math.abs(ax[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  var s = v3Normalize([0, 0, 0], v3Cross([0, 0, 0], up, ax)), t = v3Cross([0, 0, 0], ax, s);
  var hero = mat === M_LOG, nl = Math.max(7, Math.round(len * (hero ? 20 : 12))), na = hero ? 30 : 22, P = [], N = [], U = [], I = [], i, j, k, ab = [];
  function rad(a, l) {
    var ca = Math.cos(a), sa = Math.sin(a);
    var knob = jnoise(ca * 1.3 + seed * 9, sa * 1.3, l * 2.2), ridge = Math.abs(jnoise(ca * 5 + seed * 5, sa * 5, l * 2.6));
    var flat = Math.max(0, Math.cos(a - seed * 6.28) - 0.72) * 0.55;      // one split face
    return r * (1 + knob * (hero ? 0.27 : 0.16) - ridge * 0.13 - flat);
  }
  for (i = 0; i <= nl; i++) for (j = 0; j <= na; j++) {
    var l = i / nl, a = j / na * Math.PI * 2, rr = rad(a, l * len);
    var bendS = Math.sin(l * 3.1 + seed * 7) * r * 0.22, bendT = Math.cos(l * 2.6 + seed * 11) * r * 0.16;
    var cs = Math.cos(a) * rr + bendS, sn = Math.sin(a) * rr + bendT;
    for (k = 0; k < 3; k++) P.push(A[k] + ax[k] * l * len + s[k] * cs + t[k] * sn);
    N.push(0, 0, 0); U.push(j / na, l * len); ab.push(j / na, l * len);
  }
  for (i = 0; i < nl; i++) for (j = 0; j < na; j++) { k = i * (na + 1) + j; I.push(k, k + 1, k + na + 2, k, k + na + 2, k + na + 1); }
  var m = meshNormals(meshMake(P, N, U, I));
  // outward normals, and no seam where the ring closes
  var c0 = 0;
  for (k = 0; k < 3; k++) c0 += m.nrm[k] * (s[k]);
  if (c0 < 0) { for (i = 0; i < m.nrm.length; i++) m.nrm[i] = -m.nrm[i]; for (i = 0; i < m.idx.length; i += 3) { var sw = m.idx[i + 1]; m.idx[i + 1] = m.idx[i + 2]; m.idx[i + 2] = sw; } }
  for (i = 0; i <= nl; i++) for (k = 0; k < 3; k++) {
    var p0 = (i * (na + 1)) * 3 + k, p1 = (i * (na + 1) + na) * 3 + k, av = (m.nrm[p0] + m.nrm[p1]) / 2; m.nrm[p0] = m.nrm[p1] = av;
  }
  var aoFn = function (x, y, z, ny) { return 0.72 + 0.28 * ny; };
  add(sc, m, mat, seed, aoFn);
  for (var e = 0; e < 2; e++) {
    P = []; N = []; U = []; I = [];
    var li = e ? nl : 0, sg = e ? 1 : -1, RR = [0, 0.9, 1], nr = RR.length;
    bendS = Math.sin((e ? 1 : 0) * 3.1 + seed * 7) * r * 0.22; bendT = Math.cos((e ? 1 : 0) * 2.6 + seed * 11) * r * 0.16;
    for (i = 0; i < nr; i++) for (j = 0; j <= na; j++) {
      var src = (li * (na + 1) + j) * 3;
      for (k = 0; k < 3; k++) {
        var ce = A[k] + ax[k] * (e ? len : 0) + s[k] * bendS + t[k] * bendT;
        P.push(ce + (m.pos[src + k] - ce) * RR[i] + ax[k] * sg * (i < nr - 1 ? 0.012 : 0)); N.push(ax[k] * sg);
      }
      U.push(RR[i], j / na);
    }
    for (i = 0; i < nr - 1; i++) for (j = 0; j < na; j++) { k = i * (na + 1) + j; I.push(k, k + 1, k + na + 2, k, k + na + 2, k + na + 1); }
    var cap = meshFixWinding(meshMake(P, N, U, I));
    add(sc, cap, endMat, seed + e * 0.37, 0.9);
  }
}

function tube(sc, pts, r, seed, ao) { add(sc, meshTube(pts, r, 9, false), M_IRON, seed, ao === undefined ? 0.85 : ao); }
function lathe(sc, prf, segs, x, y, z, mat, seed, ao) { add(sc, move(meshLathe(prf, segs), x, y, z), mat, seed, ao === undefined ? 0.9 : ao); }

// Courses of random stones filling a rectangle.
function courses(sc, R, x0, x1, y0, y1, ao, big) {
  if (x1 - x0 < 0.05 || y1 - y0 < 0.05) return;
  var y = y0, g = 0.017;
  while (y < y1 - 0.01) {
    var h = (0.26 + R() * 0.16) * big;
    if (y1 - y - h < 0.2) h = y1 - y;
    var x = x0;
    while (x < x1 - 0.01) {
      var w = h * (1.1 + R() * 1.5);
      if (x1 - x - w < 0.24) w = x1 - x;
      if (w > h * 3) w /= 2;
      var sd = R(), d = 0.05 + R() * 0.075;
      // now and then a course is two thin stones instead of one
      if (h > 0.3 && R() < 0.22) {
        var hy = y + h * (0.4 + R() * 0.2);
        add(sc, stone([x + g, y + g, x + w - g, y + g, x + w - g, hy - g, x + g, hy - g], 0, d, sd, 0.022), M_STONE, sd, ao);
        sd = R();
        add(sc, stone([x + g, hy + g, x + w - g, hy + g, x + w - g, y + h - g, x + g, y + h - g], 0, 0.05 + R() * 0.07, sd, 0.022), M_STONE, sd, ao);
      } else add(sc, stone([x + g, y + g, x + w - g, y + g, x + w - g, y + h - g, x + g, y + h - g], 0, d, sd, 0.026), M_STONE, sd, ao);
      x += w;
    }
    y += h;
  }
}

function buildScene(L) {
  var sc = sceneNew(L), R = makeRand(0x51ab37 + 7), i, k, OW = L.OW, OH = L.OH, FW = L.FW, D = 1.0, bw = OW * 0.8, FLOOR = -0.17;
  var archH = 0.36, wallTop = L.top, mY = OH + archH + 0.05, mH = 0.27, mD = 0.46, mW = Math.min(OW + 0.95, L.span);
  // occlusion baked per vertex: under the mantel, near the floor, in the jambs
  function wallAO(x, y, z) {
    var a = 1;
    a *= 0.55 + 0.45 * smooth01(y / 0.35);
    if (L.mantel) { a *= 1 - 0.6 * smooth01(1 - (mY - y) / 0.35) * (y < mY + 0.02 ? 1 : 0) * smooth01((mW - Math.abs(x)) / 0.2 + 0.4); a *= 1 - 0.5 * smooth01(1 - (y - mY - mH) / 0.3) * (y > mY + mH - 0.02 ? 1 : 0); }
    return a * (0.45 + 0.55 * smooth01((z + 0.03) / 0.07));
  }
  // mortar behind the stones
  add(sc, quad([-L.span, FLOOR, 0], [L.span - OW, 0, 0], [0, wallTop - FLOOR, 0], 10, 14), M_MORTAR, 0.1, wallAO);
  add(sc, quad([OW, FLOOR, 0], [L.span - OW, 0, 0], [0, wallTop - FLOOR, 0], 10, 14), M_MORTAR, 0.1, wallAO);
  add(sc, quad([-OW, OH, 0], [OW * 2, 0, 0], [0, wallTop - OH, 0], 12, 12), M_MORTAR, 0.1, wallAO);
  // jambs up to the top of the lintel, then full-width courses above
  courses(sc, R, -L.span, -OW, 0, OH + archH, wallAO, 1);
  courses(sc, R, OW, L.span, 0, OH + archH, wallAO, 1);
  var aboveY = L.mantel ? mY + mH - 0.06 : OH + archH;
  if (L.mantel) courses(sc, R, -L.span, L.span, OH + archH, aboveY, wallAO, 1);
  courses(sc, R, -L.span, L.span, aboveY, wallTop, wallAO, 1.06);
  // the lintel: a flat arch of wedge-shaped stones around a taller keystone
  var nV = Math.round(OW * 2 / 0.31) | 1, slope = 0.42;
  for (i = 0; i < nV; i++) {
    var a = -OW + OW * 2 * i / nV, b = -OW + OW * 2 * (i + 1) / nV, g = 0.012, key = i === (nV >> 1);
    var topA = a * (1 + archH * slope / OW * 1.0), topB = b * (1 + archH * slope / OW * 1.0), lift = key ? 0.045 : 0;
    var sd = R();
    topA = Math.max(-OW, Math.min(OW, topA)); topB = Math.max(-OW, Math.min(OW, topB));
    if (topB - topA < 0.03) continue;
    add(sc, stone([a + g, OH - lift + g, b - g, OH - lift + g, topB - g, OH + archH + lift - g, topA + g, OH + archH + lift - g], 0, key ? 0.16 : 0.085 + R() * 0.02, sd, 0.014), M_STONE, sd, wallAO);
  }
  // firebox: brick back and splayed sides, a throat that narrows into the dark
  function boxAO(x, y, z) { return (0.35 + 0.65 * smooth01(y / 0.4)) * (0.5 + 0.5 * smooth01((bw + 0.02 - Math.abs(x)) / 0.35 + (z + D) * 1.2)); }
  var bh = OH + 0.9;
  add(sc, quad([-bw, 0, -D], [bw * 2, 0, 0], [0, bh, 0], 16, 12), M_BRICK, 0.3, boxAO);
  add(sc, quad([-OW, 0, 0.02], [OW - bw, 0, -D - 0.02], [0, bh, 0], 8, 12), M_BRICK, 0.6, boxAO);
  add(sc, quad([bw, 0, -D], [OW - bw, 0, D + 0.02], [0, bh, 0], 8, 12), M_BRICK, 0.8, boxAO);
  add(sc, quad([-OW, OH, 0.0], [OW * 2, 0, 0], [0, 0.7, -0.5], 4, 4), M_BRICK, 0.9, 0.5);  // back of the lintel
  // hearth slab: three big flags inside a raised front, and a plank floor
  function slabAO(x, y, z) { return 0.5 + 0.5 * smooth01((z + 0.1) / 0.35 + smooth01((OW - Math.abs(x)) / 0.3)); }
  var sW = L.mantel ? OW + 1.1 : L.span, cuts = [-sW, -sW * 0.36, sW * 0.3, sW], sF = 1.28;
  for (i = 0; i < 3; i++) add(sc, block(cuts[i] + 0.008, FLOOR, -0.02, cuts[i + 1] - 0.008, 0, sF, 0.022, 0.006, 5, i * 3.7), M_SLAB, 0.2 + i * 0.3, slabAO);
  add(sc, quad([-OW, -0.004, 0], [OW * 2, 0, 0], [0, 0, -D], 12, 6), M_SLAB, 0.55, 0.7);
  add(sc, quad([-L.span - 1, FLOOR, 8], [L.span * 2 + 2, 0, 0], [0, 0, -8], 8, 12), M_FLOOR, 0.4, 0.9);

  // grate: bars running front to back with turned-up tips, on two cross rails
  var nB = 2 * Math.round(FW / 0.27) + 1, gW = FW * 0.98;
  L.barN = nB; L.barW = gW;
  for (i = 0; i < nB; i++) {
    var gx = -gW + gW * 2 * i / (nB - 1), pts = [];
    pts.push(gx, 0.33, -0.86, gx, 0.2, -0.83, gx, 0.145, -0.76);
    pts.push(gx, 0.14, -0.4, gx, 0.145, -0.1, gx, 0.17, -0.045, gx, 0.23, -0.02, gx, 0.31, -0.015);
    tube(sc, pts, function (t) { return 0.017 * (t > 0.97 ? 0.6 : 1); }, i / nB, 0.8);
    lathe(sc, [0, -0.026, 0.019, -0.018, 0.026, 0, 0.019, 0.018, 0, 0.026], 10, gx, 0.33, -0.015, M_IRON, i / nB);
  }
  tube(sc, [-gW - 0.1, 0.12, -0.14, 0, 0.12, -0.14, gW + 0.1, 0.12, -0.14], 0.021, 0.3);
  tube(sc, [-gW - 0.1, 0.12, -0.7, 0, 0.12, -0.7, gW + 0.1, 0.12, -0.7], 0.021, 0.3);
  // andirons: turned posts with a ball finial, a scrolled foot
  var post = [0, 0, 0.075, 0, 0.075, 0, 0.078, 0.025, 0.05, 0.05, 0.03, 0.075, 0.028, 0.1, 0.028, 0.30, 0.028, 0.30, 0.046, 0.315, 0.046, 0.335, 0.028, 0.35, 0.028, 0.35, 0.03, 0.40, 0.043, 0.45, 0.03, 0.50, 0.024, 0.53, 0.024, 0.53, 0.05, 0.545, 0.05, 0.56, 0.026, 0.575, 0.03, 0.59, 0.057, 0.615, 0.071, 0.655, 0.068, 0.695, 0.045, 0.728, 0.018, 0.742, 0.012, 0.765, 0, 0.775];
  for (k = -1; k <= 1; k += 2) {
    var px = k * (FW + 0.12);
    lathe(sc, post, 22, px, 0.03, ANDIRON_Z, M_IRON, 0.5 + k * 0.2, 0.95);
    tube(sc, [px - 0.17, 0.0, 0.10, px - 0.12, 0.03, 0.07, px - 0.05, 0.075, 0.035, px, 0.09, 0.03, px + 0.05, 0.075, 0.035, px + 0.12, 0.03, 0.07, px + 0.17, 0.0, 0.10], 0.019, 0.4);
    tube(sc, [px, 0.12, 0.02, px, 0.13, -0.3, px, 0.12, -0.75], 0.02, 0.4);
  }
  // logs: three below, two crossed on top
  var yb = 0.165;
  log(sc, [-FW * 0.98, yb + 0.125, -0.62], [FW * 0.80, yb + 0.135, -0.66], 0.135, 0.13, M_LOG, M_END);
  log(sc, [-FW * 0.88, yb + 0.12, -0.26], [FW * 0.22, yb + 0.115, -0.20], 0.115, 0.47, M_LOG, M_END);
  log(sc, [FW * 0.10, yb + 0.125, -0.27], [FW * 1.00, yb + 0.13, -0.24], 0.125, 0.71, M_LOG, M_END);
  log(sc, [-FW * 0.72, yb + 0.33, -0.55], [FW * 0.30, yb + 0.35, -0.33], 0.105, 0.29, M_LOG, M_END);
  log(sc, [FW * 0.72, yb + 0.33, -0.56], [-FW * 0.12, yb + 0.50, -0.42], 0.095, 0.87, M_LOG, M_END);
  // the ember bed: lumps of coal heaped under the grate
  var nC = Math.round(210 * FW);
  for (i = 0; i < nC; i++) {
    var cx = (R() + R() - 1) * FW * 1.12, cz = -0.42 + (R() + R() - 1) * 0.44, s = 0.032 + R() * 0.042;
    var hump = 0.10 * Math.exp(-Math.pow(cx / FW * 1.1, 2)) * Math.exp(-Math.pow((cz + 0.42) / 0.3, 2));
    var c = meshIcosphere(1, cz > -0.32 ? 1 : 0), sd2 = R();
    for (k = 0; k < c.pos.length; k += 3) {
      var q = 1 + jnoise(c.pos[k] * 1.6 + i, c.pos[k + 1] * 1.6, c.pos[k + 2] * 1.6) * 0.55;
      c.pos[k] *= q * s * 1.2; c.pos[k + 1] *= q * s * 0.85; c.pos[k + 2] *= q * s;
    }
    add(sc, move(c, cx, s * 0.5 + hump * R(), cz), M_COAL, sd2, 1);
  }
  // firewood stacked on one side of the hearth, tools on the other
  if (layoutId !== 2) {
    var wx = -(OW + (L.mantel ? 0.55 : 0.60)), rr = 0.115, rows = L.mantel ? [3, 2, 1] : [4, 3, 2], yy = rr;
    for (i = 0; i < rows.length; i++) {
      for (k = 0; k < rows[i]; k++) {
        var lx = wx + (k - (rows[i] - 1) / 2) * rr * 2.12 + (R() - 0.5) * 0.02, r2 = rr * (0.86 + R() * 0.2);
        log(sc, [lx, yy, 0.20 + R() * 0.05], [lx + (R() - 0.5) * 0.05, yy + 0.01, 0.84 + R() * 0.08], r2, R(), M_BARK, M_END);
      }
      yy += rr * 1.8;
    }
    var tx = OW + (L.mantel ? 0.5 : 0.72), tz = 0.5;
    lathe(sc, [0, 0, 0.15, 0, 0.15, 0, 0.155, 0.02, 0.12, 0.035, 0.03, 0.055, 0.016, 0.08, 0.016, 0.92, 0.03, 0.94, 0.036, 0.97, 0.02, 1.0, 0, 1.01], 24, tx, 0, tz, M_IRON, 0.2);
    tube(sc, [tx - 0.13, 0.78, tz + 0.02, tx - 0.06, 0.82, tz + 0.02, tx + 0.06, 0.82, tz + 0.02, tx + 0.13, 0.78, tz + 0.02], 0.011, 0.2);
    // poker
    tube(sc, [tx - 0.13, 0.98, tz + 0.05, tx - 0.13, 0.5, tz + 0.05, tx - 0.125, 0.10, tz + 0.05, tx - 0.15, 0.06, tz + 0.05, tx - 0.18, 0.09, tz + 0.05], 0.011, 0.6);
    lathe(sc, [0, -0.02, 0.018, 0, 0.022, 0.05, 0.014, 0.10, 0, 0.11], 12, tx - 0.13, 0.98, tz + 0.05, M_WOOD, 0.4);
    // brush
    tube(sc, [tx + 0.13, 0.98, tz + 0.05, tx + 0.13, 0.36, tz + 0.05], 0.010, 0.7);
    lathe(sc, [0.0, 0, 0.055, 0.01, 0.05, 0.12, 0.028, 0.2, 0.012, 0.24, 0, 0.25], 16, tx + 0.13, 0.12, tz + 0.05, M_BARK, 0.7);
    lathe(sc, [0, -0.02, 0.018, 0, 0.022, 0.05, 0.014, 0.10, 0, 0.11], 12, tx + 0.13, 0.98, tz + 0.05, M_WOOD, 0.8);
  }
  L.candles = [];
  if (L.mantel) {
    var mT = mY + mH;
    add(sc, block(-mW, mY, -0.02, mW, mT, mD, 0.03, 0.012, 9, 5.1), M_WOOD, 0.35, function (x, y, z, ny) { return ny > 0.5 ? 0.75 : 1; });
    for (k = -1; k <= 1; k += 2) {
      add(sc, block(k * (OW + 0.28) - 0.13, mY - 0.2, -0.02, k * (OW + 0.28) + 0.13, mY + 0.01, mD - 0.12, 0.03, 0.006, 14, 2.2 + k), M_WOOD, 0.6, 0.9);
      add(sc, block(k * (OW + 0.28) - 0.10, mY - 0.36, -0.02, k * (OW + 0.28) + 0.10, mY - 0.19, mD - 0.25, 0.03, 0.006, 14, 6.2 + k), M_WOOD, 0.7, 0.8);
    }
    // candles, a glazed jar and a bowl along the shelf
    var cs = layoutId === 2 ? [[-0.98, 0.5, 0.045], [-0.80, 0.34, 0.05], [0.9, 0.42, 0.045]] : [[-1.62, 0.28, 0.05], [-1.42, 0.17, 0.055], [1.12, 0.23, 0.05]];
    for (i = 0; i < cs.length; i++) {
      var h = cs[i][1], r = cs[i][2];
      lathe(sc, [0, 0, r * 1.9, 0, r * 1.9, 0, r * 2.0, 0.012, r * 1.2, 0.02, r * 1.1, 0.03, 0, 0.03], 20, cs[i][0], mT, 0.24, M_IRON, 0.3);
      lathe(sc, [r, 0.02, r * 1.02, h * 0.5, r * 0.98, h - 0.01, r * 0.9, h, r * 0.8, h - 0.004, r * 0.5, h - 0.016, 0, h - 0.018], 20, cs[i][0], mT, 0.24, M_WAX, i * 0.3, 1);
      L.candles.push(cs[i][0], mT + h, 0.24, r);
    }
    var jx = layoutId === 2 ? 0.55 : 1.62;
    lathe(sc, [0, 0, 0.06, 0, 0.06, 0, 0.085, 0.03, 0.115, 0.10, 0.12, 0.16, 0.10, 0.23, 0.06, 0.28, 0.045, 0.31, 0.047, 0.335, 0.062, 0.35, 0.05, 0.352, 0.036, 0.33, 0, 0.32], 32, jx, mT, 0.22, M_GLAZE, 0.2);
    if (layoutId !== 2) lathe(sc, [0, 0, 0.07, 0, 0.07, 0, 0.075, 0.012, 0.14, 0.05, 0.175, 0.10, 0.18, 0.115, 0.17, 0.115, 0.13, 0.06, 0, 0.03], 32, 0.0, mT, 0.22, M_GLAZE, 0.8);
  }
  L.mY = mY; L.mT = mY + mH; L.mD = mD; L.mW = mW;
  var m = meshMake(sc.P, sc.N, sc.U, sc.I);
  m.bary = new Float32Array(sc.B);
  return m;
}

// ════════════════════════════════════════════════════════════════════════════
// 4. Shaders
// ════════════════════════════════════════════════════════════════════════════
// Two tiling noise textures, rendered once. Everything rough, burning or
// smoking in the scene reads these instead of computing noise per pixel.
//   uNoise: r, g = two soft fbm fields, b = cell cracks (0 at a crack), a = fine fbm
//   uBump:  r, g = slope of a rocky height field, b = its height, a = specks
var FS_NOISE = [
  '#version 300 es', 'precision highp float;', 'uniform float uWhich;', 'in vec2 vUv;', 'out vec4 o;',
  'vec2 h2(vec2 p){ vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); q += dot(q, q.yzx + 33.33); return fract((q.xx + q.yz) * q.zy); }',
  'float pn(vec2 p, float per, float s){',
  '  vec2 i = floor(p), f = fract(p), u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);',
  '  #define G(c) dot(normalize(h2(mod(i + c, per) + s) - 0.5 + 1e-4), f - c)',
  '  return mix(mix(G(vec2(0.0)), G(vec2(1.0, 0.0)), u.x), mix(G(vec2(0.0, 1.0)), G(vec2(1.0)), u.x), u.y) * 1.4;',
  '}',
  'float fb(vec2 p, float per, float s, int n){ float a = 0.5, r = 0.0; for (int k = 0; k < 7; k++){ if (k >= n) break; r += a * pn(p * per, per, s + float(k) * 17.0); per *= 2.0; a *= 0.5; } return r; }',
  'float cells(vec2 p, float per){',
  '  p *= per; vec2 i = floor(p), f = fract(p); float a = 9.0, b = 9.0;',
  '  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++){ vec2 g = vec2(float(x), float(y)); vec2 q = g + 0.15 + 0.7 * h2(mod(i + g, per) + 71.0) - f; float d = dot(q, q); if (d < a){ b = a; a = d; } else if (d < b) b = d; }',
  '  return sqrt(b) - sqrt(a);',
  '}',
  'float rock(vec2 p){ float r = 0.0, a = 0.5, per = 5.0; for (int k = 0; k < 6; k++){ float n = pn(p * per, per, 200.0 + float(k) * 13.0); r += a * (k < 3 ? 0.75 - 1.6 * abs(n) : n); per *= 2.0; a *= 0.52; } return r; }',
  'void main(){',
  '  if (uWhich < 0.5) { o = vec4(0.5 + fb(vUv, 4.0, 3.0, 6) * 0.8, 0.5 + fb(vUv, 4.0, 90.0, 6) * 0.8, cells(vUv + 0.03 * vec2(pn(vUv * 8.0, 8.0, 5.0), pn(vUv * 8.0, 8.0, 9.0)), 8.0), 0.5 + fb(vUv, 16.0, 40.0, 4) * 0.85); return; }',
  '  float e = 1.0 / 512.0, h = rock(vUv);',
  '  o = vec4(0.5 + (rock(vUv + vec2(e, 0.0)) - h) * 5.0, 0.5 + (rock(vUv + vec2(0.0, e)) - h) * 5.0, 0.35 + h * 0.8, 0.5 + pn(vUv * 64.0, 64.0, 8.0));',
  '}'
].join('\n');

// The fire's colours, by temperature 0..1: deep red, orange, amber, pale gold.
var GLSL_FIRE = [
  'vec3 fireCol(float t){',
  '  vec3 c = mix(vec3(0.62, 0.030, 0.004), vec3(1.0, 0.135, 0.010), smoothstep(0.0, 0.42, t));',
  '  c = mix(c, vec3(1.0, 0.255, 0.026), smoothstep(0.36, 0.74, t));',
  '  return mix(c, vec3(1.0, 0.60, 0.20), smoothstep(0.70, 1.06, t));',
  '}',
  'uniform sampler2D uProf;',           // height of the fire along its width
  'uniform vec4 uFire;',                // half width, tallest flame, base height, depth
  'float fireH(float x){ return texture(uProf, vec2((x / uFire.x * 0.5 + 0.5 + 0.12) / 1.24, 0.5)).r; }',
  ''
].join('\n');

var VS_SOLID = [
  '#version 300 es',
  'layout(location = 0) in vec3 aPos;', 'layout(location = 1) in vec3 aNrm;', 'layout(location = 2) in vec2 aMat;', 'layout(location = 3) in vec3 aX;',
  'uniform mat4 uViewProj;', 'uniform vec4 uMove;',      // log jolt
  'out vec3 vP; out vec3 vN; out vec3 vX; flat out vec2 vM;',
  'void main(){',
  '  vec3 p = aPos;',
  '  if (aMat.x > 4.5 && aMat.x < 5.5) { p.y += uMove.x * (0.4 + aMat.y); p.x += uMove.x * (aMat.y - 0.5); }',
  '  vP = p; vN = aNrm; vX = aX; vM = aMat;',
  '  gl_Position = uViewProj * vec4(p, 1.0);',
  '}'
].join('\n');

var FS_SOLID = [
  '#version 300 es', 'precision highp float;', 'precision highp int;',
  'in vec3 vP; in vec3 vN; in vec3 vX; flat in vec2 vM;',
  'out vec4 o;',
  'uniform vec3 uCam;',
  'uniform sampler2D uNoise, uBump;',
  'uniform vec4 uLight[3];',            // xyz, strength
  'uniform vec3 uFireCol, uFill, uFill2, uAccent, uAccent2;',
  'uniform vec4 uGlow;',                // ember heat, time, roar, crack flare
  'uniform vec4 uCrack;',               // x of the crack, kick pulse, candle light, soot height
  'uniform vec4 uGeo;',                 // opening half width, andiron x, grate half width, bar count
  'uniform vec4 uShelf;',               // mantel underside, top, depth, half width
  'uniform vec4 uCandle[3];',
  GLSL_FIRE,
  'vec3 tri(vec3 P, vec3 N, float s, float seed, out float h){',
  '  vec3 w = abs(N); w *= w; w *= w; w /= w.x + w.y + w.z;',
  '  vec2 k = vec2(seed * 7.3, seed * 3.7);',
  '  vec4 a = texture(uBump, P.zy * s + k), b = texture(uBump, P.xz * s + k), c = texture(uBump, P.xy * s + k);',
  '  h = a.b * w.x + b.b * w.y + c.b * w.z;',
  '  a -= 0.5; b -= 0.5; c -= 0.5;',
  '  return vec3(0.0, a.g, a.r) * w.x + vec3(b.r, 0.0, b.g) * w.y + vec3(c.r, c.g, 0.0) * w.z;',
  '}',
  // Is the light hidden behind the iron at the front of the grate? Every post
  // is a thin vertical line, so one crossing test each is enough.
  'float postShade(vec3 P, vec3 L, float px, float pz, float r, float top){',
  '  float s = (pz - P.z) / (L.z - P.z); if (s <= 0.0 || s >= 1.0) return 1.0;',
  '  float y = mix(P.y, L.y, s), x = mix(P.x, L.x, s), pen = 0.012 + 0.075 * s;',
  '  float d = abs(x - px);',
  '  float c = 1.0 - smoothstep(r - pen * 0.4, r + pen, d);',
  '  return 1.0 - c * 0.92 * (1.0 - smoothstep(top - 0.05, top + 0.12, y));',
  '}',
  'void main(){',
  '  int m = int(vM.x + 0.5); float seed = vM.y;',
  '  vec3 P = vP, N = normalize(vN), V = normalize(uCam - P); if (!gl_FrontFacing && m != 6) N = -N;',
  '  vec3 alb = vec3(0.2), emi = vec3(0.0); float spec = 0.04, gloss = 12.0, ao = vX.x, h = 0.5, metal = 0.0, wrap = 0.12;',
  '  float T = uGlow.y, room = (uLight[0].w + uLight[1].w + uLight[2].w) * 0.36;',      // the bounded room light
  '  if (m == 0) {',                                                  // rough-cut stone
  '    vec3 g = tri(P, N, 0.62, seed, h); float h2; vec3 g2 = tri(P, N, 2.1, seed + 0.3, h2);',
  '    N = normalize(N - (g * 1.5 + g2 * 0.75) * 1.25);',
  '    float big = texture(uNoise, P.xy * 0.45 + seed * 5.0).r;',
  '    alb = mix(vec3(0.36, 0.31, 0.26), vec3(0.24, 0.245, 0.26), fract(seed * 7.7));',
  '    alb = mix(alb, vec3(0.40, 0.29, 0.19), smoothstep(0.55, 0.95, fract(seed * 13.3)) * 0.8);',
  '    alb *= (0.62 + 0.55 * fract(seed * 23.1)) * (0.45 + 0.75 * h) * (0.75 + 0.5 * big) * (0.8 + 0.4 * h2);',
  '    ao *= 0.55 + 0.6 * h; gloss = 14.0; spec = 0.05;',
  '    float soot = smoothstep(0.9, 0.0, max(abs(P.x) - uGeo.x, 0.0) + max(0.0, P.y - uCrack.w - 0.5)) * smoothstep(0.7, 2.1, P.y); alb *= 1.0 - 0.72 * soot;',
  '  } else if (m == 10) {',                                          // mortar
  '    vec3 g = tri(P, N, 1.7, 0.0, h); N = normalize(N - g * 2.0); alb = vec3(0.13, 0.115, 0.10) * (0.5 + h); ao *= 0.6;',
  '  } else if (m == 1) {',                                           // firebox brick
  '    vec2 q = abs(N.z) > 0.6 ? P.xy : P.zy; q.x += seed * 3.0; q *= vec2(4.4, 11.5);',
  '    q.x += 0.5 * mod(floor(q.y), 2.0); vec2 c = floor(q), f = fract(q) - 0.5;',
  '    float rn = fract(sin(dot(c, vec2(12.7, 78.2))) * 437.5);',
  '    vec3 g = tri(P, N, 1.3, 0.2, h);',
  '    vec2 e = smoothstep(vec2(0.40, 0.34), vec2(0.5), abs(f) + (h - 0.5) * 0.14); float joint = max(e.x, e.y);',
  '    vec3 tx = abs(N.z) > 0.6 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 0.0, 1.0);',
  '    N = normalize(N + (tx * sign(f.x) * e.x + vec3(0.0, 1.0, 0.0) * sign(f.y) * e.y) * (1.0 - joint) * 2.2 - g * 1.7 + tx * (rn - 0.5) * 0.12);',
  '    alb = mix(vec3(0.20, 0.105, 0.07), vec3(0.13, 0.085, 0.07), rn) * (0.5 + 0.8 * h); alb *= (1.0 - 0.42 * joint) * (0.55 + 0.75 * rn);',
  '    float s = smoothstep(0.15, 1.7, P.y + (texture(uNoise, P.xy * 0.5).r - 0.5) * 1.1); alb = mix(alb, vec3(0.018, 0.016, 0.015), s * 0.93) * 0.62;',
  '    ao *= 1.0 - 0.45 * joint; spec = 0.03;',
  '  } else if (m == 2) {',                                           // hearth slab
  '    vec3 g = tri(P, N, 0.5, seed, h); float h2; vec3 g2 = tri(P, N, 2.6, seed, h2);',
  '    N = normalize(N - (g * 0.30 + g2 * 0.16)); alb = vec3(0.105, 0.10, 0.098) * (0.55 + 0.6 * h) * (0.8 + 0.4 * h2); spec = 0.16; gloss = 26.0;',
  '    float ash = smoothstep(0.55, 0.0, P.z) * smoothstep(0.42, 0.75, texture(uNoise, P.xz * 0.9).r + (h - 0.5) * 0.4); alb = mix(alb, vec3(0.26, 0.25, 0.24), ash * 0.5 * step(0.5, N.y)); spec *= 1.0 - ash * 0.7;',
  '  } else if (m == 3) {',                                           // timber
  '    bool endOn = abs(vN.x) > 0.7; vec2 q = endOn ? P.zy * 3.0 : (abs(N.y) > 0.6 ? P.xz : P.xy) * vec2(0.20, 1.9) + seed;',
  '    float a = texture(uNoise, q).a, b = texture(uNoise, q * vec2(1.7, 3.1) + 0.3).r; h = a * 0.6 + b * 0.4;',
  '    h = h * 0.7 + 0.3 * texture(uNoise, q * vec2(3.0, 9.0)).a; float gr = smoothstep(0.66, 0.36, h); vec3 g = tri(P, N, 0.9, seed, a);',
  '    N = normalize(N - g * 0.9 + vec3(0.0, dFdx(h) + dFdy(h), 0.0) * 1.2);',
  '    alb = mix(vec3(0.30, 0.165, 0.080), vec3(0.085, 0.043, 0.022), gr) * (0.65 + 0.5 * b); spec = 0.10; gloss = 22.0;',
  '  } else if (m == 4) {',                                           // wrought iron
  '    vec3 g = tri(P, N, 3.0, seed, h); N = normalize(N - g * 0.55); alb = vec3(0.055, 0.052, 0.052) * (0.7 + 0.6 * h); spec = 0.75; gloss = 34.0; metal = 1.0;',
  '    float hot = smoothstep(0.0, -0.35, P.z) * smoothstep(0.32, 0.05, P.y) * (1.0 - smoothstep(0.75, 1.0, abs(P.x) / uGeo.z)); emi = fireCol(0.12 + 0.3 * uGlow.x) * hot * 0.5 * uGlow.x;',
  '  } else if (m == 5) {',                                           // burning log
  '    vec2 q = vX.yz; vec3 g = tri(P, N, 1.5, seed, h);',
  '    vec2 wq = q + (texture(uNoise, q * vec2(1.0, 0.8) + seed).rg - 0.5) * vec2(0.22, 0.34);',      // bend the cells, so the char never looks tiled
  '    float ck = texture(uNoise, vec2(wq.x, wq.y * 0.95 + seed * 3.0)).b, fine = texture(uNoise, vec2(q.x * 3.0, q.y * 2.4 + seed)).b;',
  '    float slow = texture(uNoise, vec2(q.x + seed, q.y * 0.6 - T * 0.018)).r, br = texture(uNoise, vec2(q.x * 2.0, q.y * 1.1) + vec2(T * 0.03, -T * 0.05)).g;',
  '    N = normalize(N - g * 2.2);',
  '    float x01 = abs(P.x) / uFire.x, burn = smoothstep(1.15, 0.35, x01) * 0.8 + 0.2;',
  // Char is mostly dark. Only drifting patches of it are alight, and inside a
  // patch only the cracks: loud music makes them hotter, hardly wider.
  '    float patchy = smoothstep(0.40, 0.60, br) * smoothstep(0.36, 0.54, slow + 0.10 - vN.y * 0.10) * burn;',
  '    float crackW = 0.018 + 0.10 * patchy;',
  '    float core = 1.0 - smoothstep(0.0, crackW, ck), glow = core * (0.10 + 0.90 * patchy) + 0.22 * (1.0 - smoothstep(0.0, 0.09, fine)) * patchy;',
  '    float heat = (0.35 + 0.65 * patchy) * uGlow.x; heat = heat * 1.25 / (0.55 + heat);',      // a soft ceiling: orange, not white
  '    float near = exp(-pow((P.x - uCrack.x) * 5.5, 2.0)) * uGlow.w * smoothstep(-0.55, -0.2, P.z);',
  '    alb = mix(vec3(0.15, 0.092, 0.057), vec3(0.030, 0.026, 0.025), clamp(burn * 1.5, 0.0, 1.0)) * (0.35 + 0.95 * h);',
  '    float ash = smoothstep(0.60, 0.82, texture(uNoise, q * vec2(2.0, 3.0) + seed).a + vN.y * 0.12) * burn; alb = mix(alb, vec3(0.20, 0.185, 0.175), ash * 0.5);',
  '    ao *= 0.30 + 0.70 * smoothstep(0.0, 0.22, ck);',
  '    emi = fireCol(clamp(heat * 0.70, 0.0, 0.74)) * glow * heat * heat * 2.1;',
  '    emi += fireCol(0.08 + heat * 0.25) * burn * max(0.0, -vN.y + 0.1) * 0.75 * uGlow.x * br * h * h * smoothstep(0.28, 0.62, h);',      // underside, lit by the coals
  '    emi += mix(fireCol(1.0), vec3(1.0, 0.92, 0.8), 0.5) * near * core * 5.0;',      // white heat is for the snare alone
  '  } else if (m == 6) {',                                           // coals
  '    vec3 fn = normalize(cross(dFdx(P), dFdy(P))); if (dot(fn, V) < 0.0) fn = -fn; N = normalize(mix(N, fn, 0.35));',
  '    float a = texture(uNoise, P.xz * 0.8 + vec2(T * 0.012, seed)).r, b = texture(uNoise, P.xz * 1.9 + vec2(-T * 0.035, T * 0.02)).g, c = texture(uNoise, P.xy * 2.6 + seed * 3.0).b;',
  '    float mid = exp(-pow(P.x / uFire.x * 0.95, 2.0)), kind = fract(seed * 9.0);',
  // Each lump has its own temper: some are nearly out, some wear a coat of ash,
  // a few are at full heat. Loudness lifts them all but keeps them apart.
  '    float temper = mix(0.16, 1.0, smoothstep(0.25, 0.95, kind));',
  '    float heat = (0.25 + uGlow.x * 0.85) * temper * (0.45 + 0.9 * a) * (0.6 + 0.8 * b) * (0.5 + 0.7 * mid); heat = heat * 1.15 / (0.45 + heat);',
  '    float ashy = smoothstep(0.0, 0.8, N.y + (a - 0.5) * 0.8) * (1.0 - 0.45 * smoothstep(0.7, 0.95, kind));',
  '    heat *= 1.0 - 0.72 * ashy;',
  '    vec3 g = tri(P, N, 3.4, seed, h); float grit = smoothstep(0.30, 0.75, h); heat *= 0.25 + 1.0 * grit; N = normalize(N - g * 1.8);',
  '    alb = mix(vec3(0.016), vec3(0.115, 0.110, 0.108), ashy * grit); ao *= smoothstep(-0.02, 0.09, P.y);',
  '    float ck = 1.0 - smoothstep(0.0, 0.12, c); vec3 fc = fireCol(clamp(heat * 0.78, 0.0, 0.72));',
  '    emi = fc * heat * heat * (1.15 + 1.3 * ck); emi += uAccent2 * ck * heat * uCrack.y * 0.5;',
  '  } else if (m == 7) {',                                           // candle wax
  '    float up = P.y; alb = vec3(0.55, 0.48, 0.38); wrap = 0.5; spec = 0.12; gloss = 30.0;',
  '    for (int i = 0; i < 3; i++) { vec2 d = P.xz - uCandle[i].xz; float n = step(dot(d, d), 0.02); emi += vec3(1.0, 0.36, 0.09) * n * exp(-(uCandle[i].y - up) * 13.0) * 1.1 * uCrack.z; }',
  '  } else if (m == 8) {',                                           // floor boards
  '    vec2 q = vec2(P.z * 0.2, P.x * 3.4); float id = floor(q.y), fy = fract(q.y); float a = texture(uNoise, vec2(P.z * 0.16 + id * 0.37, P.x * 2.0)).a;',
  '    float gap = smoothstep(0.03, 0.0, min(fy, 1.0 - fy)); alb = mix(vec3(0.11, 0.060, 0.032), vec3(0.045, 0.024, 0.014), a) * (0.7 + 0.5 * fract(id * 0.618)) * (1.0 - 0.8 * gap);',
  '    N = normalize(N + vec3((a - 0.5) * 0.05, 0.0, (a - 0.5) * 0.08)); spec = 0.22 * (1.0 - gap); gloss = 40.0;',
  '  } else if (m == 9) {',                                           // glazed pottery, in the theme's colours
  '    vec3 g = tri(P, N, 2.0, seed, h); N = normalize(N - g * 0.12); vec3 a = seed < 0.5 ? uAccent : uAccent2; alb = a * 0.20 * (0.4 + 1.0 * h) + 0.012; spec = 0.5; gloss = 90.0;',
  '  } else if (m == 11) {',                                          // sawn log end: rings
  '    float w = texture(uNoise, vec2(vX.z, vX.y) * 0.8 + seed).r; float r = vX.y + (w - 0.5) * 0.20, ring = 0.5 + 0.5 * sin(r * 44.0);',
  '    float ray = smoothstep(0.10, 0.0, texture(uNoise, vec2(vX.z * 1.0, vX.y * 0.12 + seed)).b) * smoothstep(0.1, 0.5, vX.y);',
  '    bool lit = P.z < 0.05; float bark = smoothstep(0.88, 0.95, vX.y);',
  '    alb = mix(vec3(0.50, 0.32, 0.17), vec3(0.30, 0.17, 0.085), ring * 0.7) * (1.0 - 0.65 * ray) * (0.75 + 0.5 * w); alb = mix(alb, vec3(0.07, 0.045, 0.03), bark);',
  '    if (lit) { alb = mix(vec3(0.03), alb, 0.12); float ht = (0.35 + uGlow.x) * (0.4 + w); emi = fireCol(ht * 0.7) * ht * (ray * 2.4 + smoothstep(0.75, 0.9, vX.y) * (1.0 - bark) * 0.35 + 0.12); }',
  '  } else {',                                                       // bark
  '    vec3 g = tri(P, N, 1.5, seed, h); float ck = texture(uNoise, vec2(vX.y * 3.0 + (h - 0.5) * 0.10, vX.z * 0.34 + seed)).b; N = normalize(N - g * 2.2);',
  '    alb = mix(vec3(0.045, 0.030, 0.022), vec3(0.17, 0.12, 0.085), 0.25 + 0.75 * smoothstep(0.0, 0.4, ck)) * (0.5 + 0.9 * h); ao *= 0.5 + 0.5 * smoothstep(0.0, 0.2, ck);',
  '  }',

  // The fire lights everything: three lights, soft falloff. Faces in front of
  // the opening see the fire as if it leaned out a little, which rakes the
  // stones from the side and brings out their relief.
  '  bool flatFloor = m == 2 || m == 8;',
  '  float outside = flatFloor ? 0.0 : smoothstep(-0.12, 0.04, P.z);',
  '  vec3 dif = vec3(0.0), spc = vec3(0.0);',
  '  for (int i = 0; i < 3; i++) {',
  '    vec3 lp = uLight[i].xyz; lp.z += outside * 0.86;',
  '    vec3 L = lp - P; float d2 = dot(L, L); L *= inversesqrt(d2);',
  '    float nl = clamp((dot(N, L) + wrap) / (1.0 + wrap), 0.0, 1.0);',
  '    float att = uLight[i].w / (d2 * 0.9 + 0.30);',
  '    if (flatFloor && P.z > 0.0) {',
  '      att *= postShade(P, lp, uGeo.y, 0.03, 0.045, 0.72) * postShade(P, lp, -uGeo.y, 0.03, 0.045, 0.72);',
  '      float s = (-0.015 - P.z) / (lp.z - P.z), x = mix(P.x, lp.x, s) / uGeo.z * 0.5 + 0.5, y = mix(P.y, lp.y, s);',
  '      float c = abs(fract(x * (uGeo.w - 1.0) + 0.5) - 0.5) * 2.0; att *= 1.0 - 0.55 * smoothstep(0.42 + s * 0.4, 0.06, c) * step(abs(x - 0.5), 0.53) * smoothstep(0.42, 0.28, y) * (1.0 - smoothstep(0.25, 0.8, s));',
  '    }',
  '    dif += nl * att;',
  '    vec3 H = normalize(L + V); spc += pow(max(dot(N, H), 0.0), gloss) * (gloss + 8.0) * 0.04 * att * smoothstep(0.0, 0.15, nl);',
  '  }',
  '  float shelf = 1.0;',
  '  if (uShelf.x > 0.0 && P.y > uShelf.x + 0.02) { float a = max(0.0, P.y - uShelf.y + 0.05); shelf = mix(0.10, 0.42, smoothstep(0.0, 1.6, a)); if (m == 3 && P.y < uShelf.y - 0.02) shelf = 0.8; }',
  '  vec3 lit = (alb * (1.0 - metal * 0.4) * dif + mix(vec3(1.0), vec3(1.0, 0.9, 0.8), metal) * spec * spc) * uFireCol * shelf * ao;',
  // candle light on the shelf and the wall behind it
  '  if (uShelf.x > 0.0 && P.y > uShelf.y - 0.35) for (int i = 0; i < 3; i++) { vec3 L = uCandle[i].xyz + vec3(0.0, 0.07, 0.03) - P; float d2 = dot(L, L); L *= inversesqrt(d2); lit += alb * (0.25 + 0.75 * max(dot(N, L), 0.0)) * vec3(1.0, 0.50, 0.17) * uCrack.z * 0.085 / (d2 + 0.03) * ao; if (m == 9) lit += vec3(1.0, 0.55, 0.22) * uCrack.z * (pow(max(dot(N, normalize(L + V)), 0.0), 70.0) * 1.3 + pow(1.0 - max(dot(N, V), 0.0), 4.0) * 0.10 * max(dot(N, L), 0.0)); }',
  // the dim room: two tinted fills from the theme, so nothing is ever black
  '  lit += alb * uFireCol * ao * max(N.z, 0.0) * smoothstep(0.0, 0.5, P.z) * room * 0.16 / (0.6 + 0.12 * dot(P, P));',
  '  float side = 0.5 + 0.5 * N.x; lit += alb * ao * (uFill * (0.6 + 0.4 * N.y) * (1.0 - side * 0.6) + uFill2 * side * 0.8) * (P.z > -0.05 ? 1.0 : 0.25);',
  // bounce inside the firebox
  '  if (P.z < 0.0) lit += alb * uFireCol * ao * 0.10 * room * smoothstep(1.6, 0.0, P.y);',
  // the polished hearth mirrors the fire: find where the reflected ray meets it
  '  if ((flatFloor && N.y > 0.5) || m == 9) {',
  '    float hh; vec3 g = tri(P, vec3(0.0, 1.0, 0.0), 1.4, 0.3, hh); vec3 Nr = m == 9 ? N : normalize(vec3(-g.x * 0.34, 1.0, -g.z * 0.22));',
  '    vec3 R = reflect(-V, Nr); if (R.z < -0.02) {',
  '      float t = (uFire.w - P.z) / R.z; vec3 q = P + R * t; float H = fireH(q.x) * uFire.y; float v = (q.y - uFire.z * 0.5) / max(H, 0.05);',
  '      float body = smoothstep(1.12, 0.15, v) * smoothstep(-0.12, 0.10, v) * smoothstep(1.15, 0.35, abs(q.x) / uFire.x);',
  '      float fr = 0.05 + 0.95 * pow(1.0 - max(dot(Nr, V), 0.0), 5.0);',
  '      lit += fireCol(0.62 - v * 0.40) * (m == 9 ? 1.0 : smoothstep(0.55, 0.95, vN.y)) * body * fr * (m == 8 ? 0.8 : 1.7) * (0.25 + 1.0 * hh * hh) * (0.4 + uGlow.z * 0.6);',
  '    }',
  '  }',
  '  o = vec4(lit + emi, 1.0);',
  '}'
].join('\n');

// Flames: a stack of upright sheets through the firebox, drawn back to front
// and depth-tested, so flames really pass behind and in front of the logs.
var VS_FLAME = [
  '#version 300 es',
  'uniform mat4 uViewProj;', 'uniform vec4 uSheet[12];',  // z, height scale, seed, opacity
  'uniform vec4 uBox;',                                   // half width, bottom, top
  'out vec3 vP; flat out vec4 vS;',
  'void main(){',
  '  vec2 c = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1));',
  '  vS = uSheet[gl_InstanceID];',
  '  vP = vec3((c.x * 2.0 - 1.0) * uBox.x, mix(uBox.y, uBox.z, c.y), vS.x);',
  '  gl_Position = uViewProj * vec4(vP, 1.0);',
  '}'
].join('\n');
var FS_FLAME = [
  '#version 300 es', 'precision highp float;',
  'in vec3 vP; flat in vec4 vS; out vec4 o;',
  'uniform sampler2D uNoise;',
  'uniform vec4 uF;',          // flow, sway (lean), width, tear
  'uniform vec4 uPuff;',       // y, amount, brightness, roar
  'uniform vec3 uTip, uTip2;',
  GLSL_FIRE,
  'void main(){',
  '  float x = vP.x, y = vP.y - uFire.z, t = uF.x, sd = vS.z;',
  '  if (y > uFire.y * 1.25) discard;',
  '  float yy = max(y, 0.0);',
  // three scales of rising turbulence, stronger the higher it gets
  '  vec2 w1 = texture(uNoise, vec2(x * 0.17 + sd, y * 0.13 - t * 0.115 + sd * 3.0)).rg - 0.5;',
  '  vec2 w2 = texture(uNoise, vec2(x * 0.42 + sd * 2.0 + w1.y * 0.20, y * 0.27 - t * 0.265)).gr - 0.5;',
  '  vec2 w3 = texture(uNoise, vec2(x * 1.05 - sd + w2.y * 0.16, y * 0.55 - t * 0.52)).rg - 0.5;',
  '  float g = smoothstep(-0.05, 0.75, yy);',
  '  float xw = x + (w1.x * 1.05 + w2.x * 0.62) * g + w3.x * 0.15 * smoothstep(0.0, 0.5, yy) * uF.w + uF.y * yy * yy;',
  '  float puff = exp(-pow((yy - uPuff.x) * 3.2, 2.0)) * uPuff.y;',
  '  float tg = texture(uNoise, vec2(xw * 0.36 + sd * 2.3, sd + t * 0.022)).g;',
  '  float H = fireH(xw / uF.z) * uFire.y * vS.y * (1.0 + w1.y * 0.9) * mix(0.42, 1.26, smoothstep(0.33, 0.62, tg));',
  '  float v = yy / max(H, 0.02);',
  // tongues: stretched noise carves the body into licks that taper upward
  '  float n = texture(uNoise, vec2(xw * 0.62 + sd * 5.0, y * 0.17 - t * 0.215)).r, n2 = texture(uNoise, vec2(xw * 1.35 + sd, y * 0.34 - t * 0.41)).g;',
  '  float lick = (n - 0.5) * 2.7 + (n2 - 0.5) * 1.1;',
  '  float d = 1.0 - v + lick * (0.24 + 0.95 * smoothstep(0.0, 0.85, v)) + puff * 0.30;',
  '  d -= smoothstep(0.75, 1.3, v) * 0.85;',
  '  float edge = smoothstep(0.0, 0.17, d) ;',
  '  if (edge <= 0.002) discard;',
  // a flame is a shell: brightest just inside its edge, clearer in the middle
  '  float shell = exp(-pow((d - 0.24) * 3.4, 2.0));',
  '  float fil = 1.0 - abs(texture(uNoise, vec2(xw * 0.95 + sd * 7.0, y * 0.15 - t * 0.25)).g - 0.5) * 3.9; fil = max(fil, 0.0); fil *= fil;',
  '  float temp = 0.10 + 0.44 * smoothstep(0.0, 1.0, d) + 0.14 * shell + 0.44 * fil * smoothstep(0.02, 0.5, d) - 0.24 * smoothstep(0.35, 1.1, v) + 0.16 * smoothstep(0.7, 0.1, v) + puff * 0.15;',
  '  temp = clamp(temp, 0.02, 1.08);',
  '  float foot = smoothstep(-0.02, 0.26, yy + (n2 - 0.5) * 0.25);',        // blue-clear where it leaves the wood
  '  float dens = edge * (0.22 + 0.34 * shell + 0.75 * fil) * foot * vS.w * smoothstep(uFire.y * 1.22, uFire.y * 1.02, y);',
  '  vec3 c = fireCol(temp) * (0.34 + 1.35 * temp * temp) * uPuff.z;',
  // salts in the flame: the outermost wisps take the album's colour
  '  float tip = smoothstep(0.75, 0.05, d) * smoothstep(0.62, 1.2, v);',
  '  c = mix(c, mix(uTip, uTip2, smoothstep(0.50, 0.72, n2)) * 0.8, tip * (0.34 + 0.14 * uPuff.w));',
  '  dens *= smoothstep(0.03, 0.22, H); dens = min(dens, 1.0);',
  '  o = vec4(c * dens, dens * 0.74 * (1.0 - tip * 0.92));',
  '}'
].join('\n');

// Smoke in the throat of the chimney, and the soft halo of the fire on the air.
var FS_SMOKE = [
  '#version 300 es', 'precision highp float;',
  'in vec3 vP; flat in vec4 vS; out vec4 o;', 'uniform sampler2D uNoise;', 'uniform vec4 uF; uniform vec4 uSm; uniform vec3 uGlowCol, uSmokeCol;',
  GLSL_FIRE,
  'void main(){',
  '  vec2 p = vP.xy; float a = texture(uNoise, p * vec2(0.22, 0.15) + vec2(0.0, -uF.x * 0.035)).r, b = texture(uNoise, p * vec2(0.45, 0.3) + vec2(a * 0.3, -uF.x * 0.07)).g;',
  '  float s = smoothstep(0.42, 0.78, a * 0.6 + b * 0.5) * smoothstep(0.7, 1.7, p.y) * smoothstep(1.35, 0.5, abs(p.x) / uFire.x);',
  '  float under = exp(-pow(p.x / uFire.x, 2.0) * 1.3) ;',
  '  vec3 c = uSmokeCol + uGlowCol * under * exp(-max(p.y - 1.1, 0.0) * 1.1) * 0.5;',
  '  float al = s * uSm.x; o = vec4(c * al, al);',
  '}'
].join('\n');

var VS_SPARK = [
  '#version 300 es',
  'layout(location = 4) in vec4 aA;', 'layout(location = 5) in vec4 aB;',   // pos, life / vel, size + kind * 10
  'uniform mat4 uViewProj;', 'uniform vec4 uPx;',                            // pixels w, h, size, streak seconds
  'out vec2 vQ; out float vLife; flat out float vKind; out float vLen;',
  'void main(){',
  '  vec2 c = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1)) * 2.0 - 1.0;',
  '  float kind = floor(aB.w / 10.0), size = aB.w - kind * 10.0;',
  '  vec4 h = uViewProj * vec4(aA.xyz, 1.0), t = uViewProj * vec4(aA.xyz - aB.xyz * uPx.w, 1.0);',
  '  vec2 a = h.xy / h.w * uPx.xy * 0.5, b = t.xy / t.w * uPx.xy * 0.5, d = a - b; float L = length(d); vec2 u = L > 0.01 ? d / L : vec2(0.0, 1.0), n = vec2(-u.y, u.x);',
  '  float r = max(1.1, uPx.z * size * (0.55 + 0.45 * aA.w) / h.w);',
  '  vec2 p = mix(b, a, c.y * 0.5 + 0.5) + u * c.y * r + n * c.x * r;',
  '  vQ = c; vLife = aA.w; vKind = kind; vLen = (L * 0.5 + r) / r;',
  '  gl_Position = aA.w > 0.0 ? vec4(p / (uPx.xy * 0.5) * h.w, h.z, h.w) : vec4(2.0, 2.0, 2.0, 1.0);',
  '}'
].join('\n');
var FS_SPARK = [
  '#version 300 es', 'precision highp float;',
  'in vec2 vQ; in float vLife; flat in float vKind; in float vLen; out vec4 o;', 'uniform vec3 uA, uB;', 'uniform float uTw;',
  GLSL_FIRE,
  'void main(){',
  '  vec2 q = vec2(vQ.x, max(0.0, abs(vQ.y) * vLen - (vLen - 1.0))); float d = dot(q, q); if (d > 1.0) discard;',
  '  float a = (1.0 - d); a *= a; a *= mix(0.25, 1.0, vQ.y * 0.5 + 0.5);',          // the tail fades
  '  vec3 cool = mod(vKind, 3.0) > 1.5 ? uB : uA;',
  '  vec3 c = mix(fireCol(0.30 + vLife * 0.62), cool, vKind > 2.5 ? 0.0 : smoothstep(0.62, 0.22, vLife) * 0.85);',
  '  o = vec4(c * a * smoothstep(0.0, 0.22, vLife) * (1.0 + 3.6 * vLife * vLife) * uTw, 0.0);',
  '}'
].join('\n');

var VS_CANDLE = [
  '#version 300 es', 'uniform mat4 uViewProj;', 'uniform vec4 uCandle[3];', 'uniform vec4 uCf;', 'out vec2 vQ; flat out float vI;',
  'void main(){ vec2 c = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1)); vec4 k = uCandle[gl_InstanceID]; vI = float(gl_InstanceID);',
  '  vQ = vec2(c.x * 2.0 - 1.0, c.y); gl_Position = uViewProj * vec4(k.x + (c.x * 2.0 - 1.0) * 0.05, k.y - 0.02 + c.y * 0.17, k.z, 1.0); }'
].join('\n');
var FS_CANDLE = [
  '#version 300 es', 'precision highp float;', 'in vec2 vQ; flat in float vI; out vec4 o;', 'uniform vec4 uCf;', 'uniform sampler2D uNoise;',
  GLSL_FIRE,
  'void main(){',
  '  float w = texture(uNoise, vec2(vI * 0.31, uCf.x * 0.09 + vI * 0.2)).r - 0.5, y = (vQ.y - 0.14) / (0.60 + uCf.y * 0.34 + w * 0.2), x = vQ.x + w * 0.9 * max(y, 0.0) * max(y, 0.0);',
  '  float r = 0.36 * sqrt(max(y, 0.0)) * (1.0 - y) * 1.9; float f = smoothstep(r, r * 0.45, abs(x)) * step(0.0, y) * step(y, 1.0);',
  '  float wick = smoothstep(0.05, 0.02, abs(vQ.x)) * step(0.06, vQ.y) * step(vQ.y, 0.22);',
  '  vec3 c = fireCol(0.62 + 0.45 * smoothstep(0.1, 0.6, y)) * f * (0.8 + 2.6 * smoothstep(0.0, 0.5, y)) * uCf.z; o = vec4(c, max(f * 0.5, wick * (1.0 - f * 0.6))); }'
].join('\n');

// The kit's final pass, plus heat shimmer above the flames and a vignette that
// falls to the theme's darkest colour instead of black.
var FS_FINAL = GLSL_POST_FINAL
  .replace("uniform vec4 uB;", "uniform vec4 uB; uniform sampler2D uNoise; uniform vec4 uHeat, uHeat2; uniform vec3 uVig;")
  .replace("vec2 q = vUv - 0.5;", [
    "vec2 q = vUv - 0.5, uv = vUv;",
    "vec2 hp = (vUv - uHeat.xy) / uHeat.zw; float hm = smoothstep(0.0, 0.25, hp.y) * smoothstep(1.35, 0.5, hp.y) * smoothstep(1.15, 0.6, abs(hp.x));",
    "if (hm > 0.001) uv += (texture(uNoise, vec2(hp.x * 0.9, hp.y * 0.45 - uHeat2.x * 0.5)).rg - 0.5) * hm * uHeat2.y * vec2(uHeat2.z, 1.0);"
  ].join('\n'))
  .replace("c = texture(uScene, vUv).rgb;", "c = texture(uScene, uv).rgb;")
  .replace("c *= 1.0 - uA.z * smoothstep(0.1, 1.0, dot(q, q) * 2.0);", "float vg = uA.z * smoothstep(0.08, 0.95, dot(q, q) * 2.0); c = mix(c, uVig, vg);");

// ════════════════════════════════════════════════════════════════════════════
// 5. The WebGL frame
// ════════════════════════════════════════════════════════════════════════════
var cam = camNew(26, 0.5, 40), gov = govNew({ budgetMs: 9 });
var POST = { exposure: 1.0, bloom: 0.5, threshold: 0.95, knee: 0.7, radius: 1.15, vignette: 0.62, grain: 0.028, aberration: 0, saturation: 1.04, time: 0 };
var G = null, glFailed = false, builtGen = -1, builtLayout = -1;
var Q_MSAA = [4, 4, 2, 0, 0], Q_SHEETS = [9, 8, 7, 6, 5];
var sheetU = new Float32Array(12 * 4), lightU = new Float32Array(12), candleU = new Float32Array(12), sparkData = new Float32Array(SPARKS * 8);
var cA = new Float32Array(3), cB = new Float32Array(3), cC = new Float32Array(3), pTmp = new Float32Array(3), pTmp2 = new Float32Array(3);

function noiseTex(prog, which, size) {
  var t = gl.createTexture(), fb = gl.createFramebuffer();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texStorage2D(gl.TEXTURE_2D, Math.round(Math.log2(size)) + 1, gl.RGBA8, size, size);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
  gl.viewport(0, 0, size, size);
  gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);
  gl.useProgram(prog.prog); gl.uniform1f(prog.u.uWhich, which);
  glDrawFullscreen();
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.deleteFramebuffer(fb);
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.generateMipmap(gl.TEXTURE_2D);
  return t;
}

function buildGL() {
  var g = {};
  postInit({ samples: 4, levels: 6 });
  gl.deleteProgram(post.fin.prog);
  post.fin = glProgram(GLSL_FULLSCREEN_VS, FS_FINAL, 'final');
  g.pNoise = glProgram(GLSL_FULLSCREEN_VS, FS_NOISE, 'noise');
  g.noise = noiseTex(g.pNoise, 0, 512);
  g.bump = noiseTex(g.pNoise, 1, 512);
  g.pSolid = glProgram(VS_SOLID, FS_SOLID, 'hearth');
  g.pFlame = glProgram(VS_FLAME, FS_FLAME, 'flames');
  g.pSmoke = glProgram(VS_FLAME, FS_SMOKE, 'smoke');
  g.pSpark = glProgram(VS_SPARK, FS_SPARK, 'sparks');
  g.pCandle = glProgram(VS_CANDLE, FS_CANDLE, 'candles');
  g.prof = glDataTex(PROF, 1, gl.R16F, gl.RED, gl.FLOAT, gl.LINEAR);
  g.sparkBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, g.sparkBuf);
  gl.bufferData(gl.ARRAY_BUFFER, sparkData.byteLength, gl.DYNAMIC_DRAW);
  g.sparks = { vao: gl.createVertexArray(), count: 4, type: 0, inst: null };
  glInstances(g.sparks, g.sparkBuf, [[4, 4], [5, 4]], 8, 0);
  g.solid = null;
  return g;
}
function buildLayout() {
  // Free the last shape's buffers: a tile can be resized all day.
  if (G.solid) { for (var i = 0; i < G.solidBufs.length; i++) gl.deleteBuffer(G.solidBufs[i]); gl.deleteVertexArray(G.solid.vao); }
  var make = gl.createBuffer, made = [];
  gl.createBuffer = function () { var b = make.call(gl); made.push(b); return b; };
  try { G.solid = glMesh(buildScene(LY)); } finally { delete gl.createBuffer; }
  G.solidBufs = made;
  builtLayout = layoutId;
}

function setFire(u) {
  gl.uniform1i(u.uNoise, 0); gl.uniform1i(u.uBump, 1); gl.uniform1i(u.uProf, 2);
  gl.uniform4f(u.uFire, LY.FW, LY.FH, 0.24, FIRE_Z);
  gl.uniformMatrix4fv(u.uViewProj, false, cam.viewProj);
}

function drawGL(f, dt) {
  var i, u, q;
  if (builtGen !== glGen) {
    try { G = buildGL(); builtGen = glGen; builtLayout = -1; } catch (err) {
      if (gl.isContextLost()) return;   // lost while building: try again once it is back
      glFailed = true; G = null;
      if (typeof console !== 'undefined') console.error('fireplace: WebGL set-up failed, using 2D. ' + (err && err.message));
      return;
    }
  }
  if (builtLayout !== layoutId) buildLayout();
  colTheme(f.theme);
  govBegin(gov);
  q = gov.level;
  var scale = Math.min(1, 1440 / glH) * gov.scale, aspect = glW / glH;
  postSamples(Q_MSAA[q]);
  postResize(Math.round(glW * scale), Math.round(glH * scale));

  // Camera: a chair in front of the hearth, with a push in and out you would
  // only notice if it stopped.
  var dist = camFit(cam, LY.viewW / 2, LY.viewH / 2, aspect);
  dist = Math.min(dist, 3.1 / Math.tan(cam.fov / 2));        // a sliver of a tile crops the jambs, never shows past the wall
  dist *= 1 + 0.012 * Math.sin(S.t * 0.157) * (S.reduced ? 0 : 1);
  var cx = (S.reduced ? 0 : 0.05) * Math.sin(S.t * 0.11);
  v3Set(cam.target, 0, LY.cy, 0); v3Set(cam.eye, cx, LY.cy + 0.16, dist);
  camUpdate(cam, aspect);

  // Fire data
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  glBindTex(2, G.prof);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, PROF, 1, gl.RED, gl.FLOAT, prof);
  glBindTex(1, G.bump); glBindTex(0, G.noise);

  var bass = envBass.v, tre = envTreble.v, mid = envMid.v, calm = S.reduced ? 0.4 : 1;
  for (i = 0; i < 3; i++) {
    lightU[i * 4] = (i - 1) * LY.FW * 0.68 + Math.sin(S.flow * 2.3 + i * 2) * 0.05;
    lightU[i * 4 + 1] = 0.62 + lights[i] * 0.42 + Math.sin(S.flow * 3.7 + i * 1.3) * 0.03;
    lightU[i * 4 + 2] = -0.36;
    lightU[i * 4 + 3] = lights[i] * (i === 1 ? 1.0 : 0.95);
  }
  for (i = 0; i < 12; i++) candleU[i] = LY.candles[i] !== undefined ? LY.candles[i] : -99;
  var candle = LY.mantel ? 0.8 + tre * 0.7 + hat.pulse * 0.5 * calm + Math.sin(S.flow * 2.7) * 0.04 : 0;

  postBegin();
  gl.disable(gl.BLEND);
  gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true);
  gl.disable(gl.CULL_FACE);
  gl.clearColor(0.002, 0.002, 0.003, 1); gl.clearDepth(1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

  // 1. Everything solid, one draw.
  u = G.pSolid.u; gl.useProgram(G.pSolid.prog); setFire(u);
  gl.uniform3fv(u.uCam, cam.eye);
  gl.uniform4fv(u.uLight, lightU);
  gl.uniform4fv(u.uCandle, candleU);
  gl.uniform3f(u.uFireCol, 2.9, 0.98, 0.25);
  colSat(cA, colT.accent, 1.1); colScale(cA, cA, 0.055 / Math.max(0.15, colLuma(cA)));
  colSat(cB, colT.accent2, 1.1); colScale(cB, cB, 0.045 / Math.max(0.15, colLuma(cB)));
  gl.uniform3fv(u.uFill, cA); gl.uniform3fv(u.uFill2, cB);
  gl.uniform3fv(u.uAccent, colT.accent); gl.uniform3fv(u.uAccent2, colT.accent2);
  gl.uniform4f(u.uGlow, S.ember, S.t, S.roar, S.crack * calm);
  gl.uniform4f(u.uCrack, S.crackX, kick.pulse * calm, candle, LY.OH);
  gl.uniform4f(u.uGeo, LY.OW, LY.FW + 0.12, LY.barW, LY.barN);
  if (LY.mantel) gl.uniform4f(u.uShelf, LY.mY, LY.mT, LY.mD, LY.mW); else gl.uniform4f(u.uShelf, 0, 0, 0, 0);
  gl.uniform4f(u.uMove, logJolt.x * 0.05, 0, 0, 0);
  glDraw(G.solid);

  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.depthMask(false);
  gl.bindVertexArray(glEmptyVao());

  // 2. Smoke, behind the flames.
  u = G.pSmoke.u; gl.useProgram(G.pSmoke.prog); setFire(u);
  sheetU[0] = -0.8; sheetU[1] = 1; sheetU[2] = 0; sheetU[3] = 1;
  gl.uniform4fv(u.uSheet, sheetU);
  gl.uniform4f(u.uBox, LY.OW, 0.5, LY.OH + 0.6, 0);
  gl.uniform4f(u.uF, S.flow, 0, 1, 1);
  gl.uniform4f(u.uSm, 0.16 + mid * 0.35, 0, 0, 0);
  gl.uniform3f(u.uGlowCol, 0.55 * lights[1], 0.17 * lights[1], 0.04 * lights[1]);
  colScale(cC, colT.bg, 1.0); gl.uniform3f(u.uSmokeCol, cC[0] + 0.012, cC[1] + 0.010, cC[2] + 0.010);
  gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 1);

  // 3. Flames, back to front.
  var n = Q_SHEETS[q];
  for (i = 0; i < n; i++) {
    var k = n > 1 ? i / (n - 1) : 0.5, c = 1 - Math.abs(k * 2 - 0.9);
    sheetU[i * 4] = lerp(-0.80, -0.085, k);
    sheetU[i * 4 + 1] = i === n - 1 ? 0.50 : lerp(0.66, 1.0, smooth01(c + 0.15));
    sheetU[i * 4 + 2] = (i * 0.6180339) % 1;
    sheetU[i * 4 + 3] = (i >= n - 2 ? 0.62 : 0.9) * Math.sqrt(9 / n);
  }
  u = G.pFlame.u; gl.useProgram(G.pFlame.prog); setFire(u);
  gl.uniform4fv(u.uSheet, sheetU);
  gl.uniform4f(u.uBox, Math.min(LY.OW, LY.FW * 1.42), 0.18, 0.24 + LY.FH * 1.25, 0);
  gl.uniform4f(u.uF, S.flow * 2.0, Math.sin(S.sway) * (0.05 + mid * 0.16) * calm, 1.0 + mid * 0.22, 0.6 + tre * 1.6);
  gl.uniform4f(u.uPuff, S.puffY, S.puffA, 0.86 + bass * 0.28, S.roar);
  // deep versions of the album colours: burning salts, not pastel paint
  colSat(cA, colT.accent, 1.7); colSat(cB, colT.accent2, 1.7); colCap(cA, 0.20); colCap(cB, 0.17);
  gl.uniform3fv(u.uTip, cA); gl.uniform3fv(u.uTip2, cB);
  gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);

  // 4. Candle flames.
  if (LY.mantel) {
    u = G.pCandle.u; gl.useProgram(G.pCandle.prog); setFire(u);
    gl.uniform4fv(u.uCandle, candleU);
    gl.uniform4f(u.uCf, S.flow * 2, tre + hat.pulse * 0.6 * calm, 1.1 + tre * 0.6, 0);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 3);
  }

  // 5. Sparks: only the living, packed at the front in pool order.
  var live = 0;
  for (i = 0; i < SPARKS; i++) {
    if (sp.life[i] <= 0) continue;
    var b = live++ * 8;
    sparkData[b + 3] = sp.life[i];
    sparkData[b] = sp.x[i]; sparkData[b + 1] = sp.y[i]; sparkData[b + 2] = sp.z[i];
    sparkData[b + 4] = sp.vx[i]; sparkData[b + 5] = sp.vy[i]; sparkData[b + 6] = sp.vz[i];
    sparkData[b + 7] = sp.kind[i] * 10 + sp.size[i];
  }
  if (live > 0) {   // (a length of 0 would mean "all of it" to bufferSubData)
    gl.bindBuffer(gl.ARRAY_BUFFER, G.sparkBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, sparkData, 0, live * 8);
    u = G.pSpark.u; gl.useProgram(G.pSpark.prog); setFire(u);
    gl.uniform4f(u.uPx, post.scene.w, post.scene.h, 0.0085 * post.scene.h * cam.proj[5] * 0.5, 0.045);
    gl.uniform3f(u.uA, colT.accent[0] * 1.3, colT.accent[1] * 1.3, colT.accent[2] * 1.3);
    gl.uniform3f(u.uB, colT.accent2[0] * 1.3, colT.accent2[1] * 1.3, colT.accent2[2] * 1.3);
    gl.uniform1f(u.uTw, 0.9 + hat.pulse * calm);
    gl.bindVertexArray(G.sparks.vao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, live);
  }

  // 6. Bloom, shimmer, tone mapping.
  m4Point(pTmp, cam.viewProj, 0, 0.75, FIRE_Z);
  m4Point(pTmp2, cam.viewProj, LY.FW * 1.1, LY.OH, FIRE_Z);
  u = post.fin.u; gl.useProgram(post.fin.prog);
  glBindTex(3, G.noise); gl.uniform1i(u.uNoise, 3);
  gl.uniform4f(u.uHeat, pTmp[0] * 0.5 + 0.5, pTmp[1] * 0.5 + 0.5, (pTmp2[0] - pTmp[0]) * 0.5, (pTmp2[1] - pTmp[1]) * 0.5);
  gl.uniform4f(u.uHeat2, S.flow, (S.reduced ? 0.004 : 0.008) * (0.4 + S.roar), 1 / aspect, 0);
  gl.uniform3f(u.uVig, colT.bg[0] * 0.35, colT.bg[1] * 0.35, colT.bg[2] * 0.35);
  POST.time = S.t;
  postEnd(POST);
  govEnd(gov, dt);
}

// ════════════════════════════════════════════════════════════════════════════
// 6. Canvas 2D fallback: the same hearth and the same fire, painted flat
// ════════════════════════════════════════════════════════════════════════════
var FB = { id: -1, rect: null, n: 0 };
function stones2d() {
  // the courses again, as plain rectangles: x, y, w, h, shade
  var R = makeRand(4711), out = [], L = LY, y = 0;
  while (y < L.top) {
    var h = 0.27 + R() * 0.14, x = -L.span;
    while (x < L.span) {
      var w = h * (1.2 + R() * 1.4);
      var inside = y < L.OH - 0.05;
      if (inside && x < -L.OW && x + w > -L.OW) w = -L.OW - x;
      if (inside && x >= -L.OW - 0.001 && x < L.OW) { x = L.OW; continue; }
      if (w > 0.06) out.push(x, y, w, inside ? Math.min(h, L.OH - y) : h, 0.5 + R() * 0.5);
      x += Math.max(w, 0.02);
    }
    y += h;
    if (y < L.OH && y > L.OH - 0.16) y = L.OH;
  }
  FB.rect = new Float32Array(out); FB.n = out.length / 5; FB.id = layoutId;
}
var F_COL = ['#7a1604', '#d8430a', '#ff8a1e', '#ffd884'];
function draw2d(f, dt) {
  var ctx = fallbackCtx(f);
  if (!ctx) return;
  var w = f.size.width, h = f.size.height;
  if (!(w > 0 && h > 0)) return;
  if (FB.id !== layoutId) stones2d();
  var th = f.theme || {}, accent = th.accent || '#7c8cdc', accent2 = th.accent2 || '#dc7c8c';
  var L = LY, k = Math.max(h / 6.2, Math.min(h / L.viewH, w / L.viewW)), cx = w / 2, by = h / 2 + L.cy * k, i, j, g;   // world -> pixels
  var glow = (lights[0] + lights[1] + lights[2]) / 3;
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#070505';
  ctx.fillRect(0, 0, w, h);
  // stones, each lit by how near it is to the fire
  for (i = 0; i < FB.n; i++) {
    var x = FB.rect[i * 5], y = FB.rect[i * 5 + 1], sw = FB.rect[i * 5 + 2], sh = FB.rect[i * 5 + 3], sd = FB.rect[i * 5 + 4];
    var mx = x + sw / 2, my = y + sh / 2, side = lights[mx < -0.5 ? 0 : mx > 0.5 ? 2 : 1];
    var lit = side * 1.5 / (1 + (mx * mx) * 0.35 + (my - 0.7) * (my - 0.7) * 0.5) * sd;
    var px = cx + x * k, py = by - (y + sh) * k, pw = sw * k, ph = sh * k;
    ctx.globalAlpha = 1; ctx.fillStyle = '#15110f'; ctx.fillRect(px + 1, py + 1, pw - 2, ph - 2);
    ctx.globalAlpha = Math.min(0.5, lit * 0.42); ctx.fillStyle = '#c0703a'; ctx.fillRect(px + 2, py + 2, pw - 4, ph - 4);
    ctx.globalAlpha = Math.min(0.5, lit * 0.35); ctx.fillStyle = '#ffb070';
    ctx.fillRect(mx < 0 ? px + pw - 4 : px + 2, py + 3, 2, ph - 6);
    ctx.globalAlpha = 0.07; ctx.fillStyle = accent; ctx.fillRect(px + 2, py + 2, pw - 4, 1);
  }
  // hearth
  ctx.globalAlpha = 1; ctx.fillStyle = '#0c0a0a'; ctx.fillRect(0, by, w, h - by);
  // the glow on the back wall and on the hearth
  g = ctx.createRadialGradient(cx, by - 0.6 * k, 2, cx, by - 0.6 * k, L.OW * 1.25 * k);
  g.addColorStop(0, 'rgba(255,120,36,0.55)'); g.addColorStop(0.5, 'rgba(180,54,12,0.22)'); g.addColorStop(1, 'rgba(90,20,4,0)');
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = Math.min(1, glow * 0.85); ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  // coals
  for (i = 0; i < 40; i++) {
    var ex = ((i * 0.618034) % 1 * 2 - 1) * L.FW, er = (0.03 + 0.03 * ((i * 0.377) % 1)) * k;
    ctx.globalAlpha = Math.min(1, S.ember * (0.5 + 0.35 * Math.sin(S.t * 0.8 + i * 2.4)));
    ctx.fillStyle = F_COL[1 + i % 2];
    ctx.beginPath(); ctx.arc(cx + ex * k, by - (0.05 + 0.05 * ((i * 0.77) % 1)) * k, er, 0, Math.PI * 2); ctx.fill();
  }
  ctx.globalCompositeOperation = 'source-over';
  // logs
  ctx.lineCap = 'round';
  for (i = 0; i < 3; i++) {
    var x0 = (i === 0 ? -0.98 : i === 1 ? -0.72 : 0.72) * L.FW, x1 = (i === 0 ? 0.98 : i === 1 ? 0.3 : -0.12) * L.FW, y0 = i ? 0.46 : 0.27, y1 = i === 2 ? 0.62 : i ? 0.5 : 0.28;
    ctx.globalAlpha = 1; ctx.strokeStyle = '#1b0f0a'; ctx.lineWidth = 0.23 * k;
    ctx.beginPath(); ctx.moveTo(cx + x0 * k, by - y0 * k); ctx.lineTo(cx + x1 * k, by - y1 * k); ctx.stroke();
    ctx.globalAlpha = Math.min(0.9, S.ember * 0.7 + S.crack * 0.3); ctx.strokeStyle = F_COL[1]; ctx.lineWidth = 0.022 * k;
    ctx.beginPath(); ctx.moveTo(cx + x0 * k, by - (y0 - 0.07) * k); ctx.lineTo(cx + x1 * k, by - (y1 - 0.07) * k); ctx.stroke();
  }
  // flames: seven tongues, four layers each, light on light
  ctx.globalCompositeOperation = 'lighter';
  for (var layer = 0; layer < 5; layer++) {
    ctx.fillStyle = layer === 0 ? accent : F_COL[layer - 1];
    ctx.globalAlpha = layer === 0 ? 0.10 : 0.20 + layer * 0.06;
    for (i = 0; i < COLS; i++) {
      var fx = (i / (COLS - 1) * 2 - 1) * L.FW * 0.94, tall = colH[i] * L.FH * (1.12 - layer * 0.17), hw = L.FW * (0.26 - layer * 0.036);
      var wob = Math.sin(S.flow * 2.7 + i * 1.9 + layer * 0.35) * 0.09 + Math.sin(S.flow * 4.9 + i) * 0.04;
      var X = cx + fx * k, Y = by - 0.2 * k, W = hw * k, T = tall * k, B = wob * k;
      ctx.beginPath();
      ctx.moveTo(X - W * 0.7, Y);
      ctx.bezierCurveTo(X - W * 1.25, Y - T * 0.35, X - W * 0.2 - B, Y - T * 0.6, X + B * 1.6, Y - T);
      ctx.bezierCurveTo(X + W * 0.35 - B, Y - T * 0.62, X + W * 1.25, Y - T * 0.33, X + W * 0.7, Y);
      ctx.closePath();
      ctx.fill();
    }
  }
  // sparks: short streaks along their path
  for (i = 0; i < SPARKS; i++) {
    var life = sp.life[i];
    if (life <= 0 || (sp.y[i] > L.OH && sp.z[i] < 0)) continue;
    ctx.globalAlpha = Math.min(1, life * 1.4);
    ctx.strokeStyle = life > 0.5 || sp.kind[i] >= 3 ? F_COL[3 - (life < 0.7 ? 1 : 0)] : (sp.kind[i] === 2 ? accent2 : accent);
    ctx.lineWidth = Math.max(1, sp.size[i] * 0.012 * k);
    var qx = cx + sp.x[i] * k, qy = by - sp.y[i] * k;
    ctx.beginPath(); ctx.moveTo(qx, qy); ctx.lineTo(qx - sp.vx[i] * 0.03 * k, qy + (sp.vy[i] * 0.03 + 0.004) * k); ctx.stroke();
  }
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
}

viz.on('frame', function (f) {
  if (!f || !f.size) return;
  var dt = f.dt;
  if (!(dt > 0)) dt = 0.016; else if (dt > 0.25) dt = 0.25;
  if (f.size.width > 0 && f.size.height > 0) pickLayout(f.size.width / f.size.height);
  stepAudio(f, dt);
  if (gl && !glFailed) {
    if (glFrame()) drawGL(f, dt);
    if (!glFailed) return;
  }
  draw2d(f, dt);
});
