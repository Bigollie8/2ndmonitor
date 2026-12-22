// Particles 2.0  -  a sculpture made of tens of thousands of points of light,
// photographed with a shallow-focus lens.
//
// What it always was: every particle hangs on a spring from a wandering home;
// a bass spike throws them outward from the centre; drag and the spring bring
// them back. What is new is that the homes now form something: a lotus on
// water, a torus knot, a chain, a sheet of silk, a braid, a ringed world. The
// physics runs on the graphics card (transform feedback), the spring is solved
// exactly and the pushes are averaged over the frame, so it flies the same way
// at 15 and 144 fps.
//
// The constants of the original are kept: spring 0.018 and drag 0.86 per 1/60 s
// tick, spike = bass minus its slow average (0.92 per tick), push falling off
// with distance. Bass is the first 8 of 64 bins mixed with the overall level.
//
// Blocks between KIT: markers are pasted from docs/viz-kit/kit.js.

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
// (only the simulated half of the block is used here)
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



// ════════════════════════════ shared audio + motion ═════════════════════════

var TAU = Math.PI * 2;
var N_SHAPES = 6;             // 0 lotus, 1 knot, 2 silk, 3 chain, 4 ringed world, 5 braid
var ORDER = [0, 1, 2, 3, 4, 5];
var HOLD = 46, MORPH = 6;     // seconds a sculpture is held, seconds a change takes

var envBass = envNew(0.03, 0.26), envMid = envNew(0.06, 0.4), envTreb = envNew(0.03, 0.2), envLev = envNew(0.12, 0.8);
var envHat = envNew(0.008, 0.12);
var kick = beatNew(0.2), snare = beatNew(0.22);
var idle = idleNew();
var S = {
  t: 0,                       // seconds, wrapped long after anyone notices
  bass: 0, ref: 0, spike: 0,  // the original's bass follower and spike
  push: 0,                    // instant shove on a kick (speed, world units / s)
  flow: 0,                    // how far the sculpture has turned
  open: 0.3,                  // how far the lotus has opened
  glow: 0,                    // slew-limited brightness bump on a kick
  still: 0,                   // 1 with reduced motion
  idx: 0, from: ORDER[0], to: ORDER[0], morph: 1, held: 0, title: null,
  shock: new Float32Array([9, 0, 9, 0]),   // two shells: radius, strength
  ripple: new Float32Array([9, 0, 9, 0]),  // two ripples: position, strength
  nextShock: 0, nextRipple: 0
};

function nextShape() {
  if (S.morph < 1) return;
  S.idx = (S.idx + 1) % N_SHAPES;
  S.from = S.to; S.to = ORDER[S.idx]; S.morph = 0; S.held = 0;
}

function stepAudio(f, dt) {
  var b = f.bands || {}, o = f.onset || {}, spec = viz.bins(64), i, sum = 0, low = Math.min(8, spec ? spec.length : 0);
  S.still = f.reducedMotion ? 1 : 0;
  S.t += dt; if (S.t > 36000) S.t -= 36000;
  for (i = 0; i < low; i++) sum += spec[i] || 0;
  var level = f.level > 0 ? f.level : 0;
  S.bass = Math.min(1.5, ((low ? sum / low : 0) * 0.7 + level * 0.6) * 1.6 + 0.08);
  var d = Math.pow(0.92, dt * 60);
  S.ref = S.ref * d + S.bass * (1 - d);
  S.spike = Math.max(0, S.bass - S.ref);

  envStep(envBass, Math.max(0, S.bass - 0.12), dt);
  envStep(envMid, b.mid, dt); envStep(envTreb, b.treble, dt); envStep(envLev, level, dt);
  envStep(envHat, o.hat, dt);
  beatStep(kick, o.kick, dt, 0.2); beatStep(snare, o.snare, dt, 0.25);
  idleStep(idle, level, dt);
  audSpectrum(f, dt, 0.02, 0.22);

  S.push = 0;
  if (kick.hit) {
    S.push = (0.5 + kick.strength) * (S.still ? 0.35 : 1);
    if (!S.still) { S.shock[S.nextShock * 2] = 0; S.shock[S.nextShock * 2 + 1] = 0.4 + kick.strength; S.nextShock ^= 1; }
  }
  if (snare.hit) { S.ripple[S.nextRipple * 2] = -1.25; S.ripple[S.nextRipple * 2 + 1] = (0.4 + snare.strength) * (S.still ? 0.5 : 1); S.nextRipple ^= 1; }
  for (i = 0; i < 2; i++) {
    S.shock[i * 2] += dt * 2.6; S.shock[i * 2 + 1] *= Math.exp(-dt * 3.2);
    S.ripple[i * 2] += dt * (S.still ? 2 : 3.6); S.ripple[i * 2 + 1] *= Math.exp(-dt * 1.6);
  }
  S.glow += (kick.pulse - S.glow) * expK(dt, kick.pulse > S.glow ? 0.03 : 0.18);
  S.flow += dt * (0.13 + envMid.v * 0.16) * (S.still ? 0.4 : 1);
  S.open += (0.34 + Math.min(1, envBass.v * 0.45 + envLev.v * 0.9 + envMid.v * 0.25) * 0.64 - S.open) * expK(dt, 0.35);

  // A new sculpture on a new song, or when one has been up for a while.
  var title = f.track && f.track.title ? f.track.title : null;
  if (title && S.title && title !== S.title) nextShape();
  if (title) S.title = title;
  if (S.morph < 1) S.morph = Math.min(1, S.morph + dt / MORPH);
  else { S.held += dt; if (S.held > HOLD) nextShape(); }
}

// ═══════════════════════════════ the sculptures ═════════════════════════════
// World units: the visible half-height at the sculpture is 1. uFit = (long half
// extent, half height for compact forms, 1 when the long axis is vertical, 1 when the tile
// is wide enough for companions). Every shape gets a point's fixed (u, v) and
// hashes and returns its home, the surface normal (gN) and whether that surface
// is two-sided (gTwo).

var GLSL_SHAPES = [
  'const float TAU = 6.2831853;',
  'uniform sampler2D uSpec;',
  'uniform vec4 uFit;',
  'uniform vec4 uForm;',      // flow, lotus opening, seconds, bass
  'uniform vec4 uWind;',      // knot turns, chain links, link half length, thickness breath
  'float spec(float x){ return texture(uSpec, vec2(clamp(x, 0.01, 0.99), 0.5)).r; }',
  'uvec4 pcg4(uvec4 v){ v = v * 1664525u + 1013904223u; v.x += v.y * v.w; v.y += v.z * v.x; v.z += v.x * v.y; v.w += v.y * v.z; v ^= v >> 16u; v.x += v.y * v.w; v.y += v.z * v.x; v.z += v.x * v.y; v.w += v.y * v.z; return v; }',
  'vec4 rnd4(uint i, uint k){ return vec4(pcg4(uvec4(i, k, i * 7u + 3u, 11u)) >> 8u) / 16777216.0; }',
  // An evenly spread (u, v) for any number of points: the R2 sequence in integers.
  'vec2 r2(uint i){ return vec2(uvec2(i * 3242174889u, i * 2447445414u) >> 8u) / 16777216.0; }',
  'mat2 rot(float a){ float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }',
  'vec3 gN; float gTwo; float gMul;',
  // Points gather on fine threads, so surfaces read as woven rather than sandy.
  'float thread(float v, float n, float h){ return h < 0.74 ? (floor(v * n) + 0.5 + (fract(h * 91.7) - 0.5) * 0.10) / n : v; }',
  'vec3 tube(vec3 c, vec3 T, vec3 ref, float a, float r){',
  '  vec3 A = normalize(ref - T * dot(T, ref)), B = cross(T, A);',
  '  gN = A * cos(a) + B * sin(a); gTwo = 0.0;',
  '  return c + gN * r;',
  '}',

  // ── lotus on water
  'vec3 petal(float a, float b, float lean, float curl, float len, float wide){',
  '  float s0 = lean, s1 = lean + curl * a;',
  '  float r = len * (sin(s1) - sin(s0)) / curl, y = len * (cos(s0) - cos(s1)) / curl;',
  '  float w = wide * pow(max(sin(3.14159 * pow(a, 0.72)), 0.0), 0.75) * (1.0 - 0.25 * a);',
  '  float lift = b * b * w * 0.55;',
  '  return vec3(r - sin(s1) * lift + 0.03, y + cos(s1) * lift, b * w);',
  '}',
  'vec3 lotus(vec2 p, vec4 h, vec4 g){',
  '  vec3 q; float sc = 1.0, at = 0.0, turn = uForm.x;',
  '  float pond = 0.30;',
  '  float water = -0.50;',
  '  if (uFit.w > 0.5 && g.w > 0.64) { sc = 0.62; at = (g.w > 0.82 ? 1.0 : -1.0) * uFit.x * 0.70; turn = -uForm.x * 1.3 + at; }',
  '  if (h.x < pond) {',                                            // rings on the water
  '    float R = uFit.x * 1.3, k = p.x;',
  '    float r = 0.18 + k * R; r = (floor(r * 15.0) + 0.5 + (h.y - 0.5) * 0.22) / 15.0;',
  '    float a = p.y * TAU + turn * 0.4;',
  '    q = vec3(cos(a) * r, 0.0, sin(a) * min(r, 0.5 + r * 0.45));',
  '    float e = spec(r / (R + 0.2));',
  '    q.y = water + (0.02 + 0.13 * e) * sin(r * 13.0 - uForm.z * 2.2) * exp(-r * 0.35);',
  '    gN = normalize(vec3(-cos(r * 13.0 - uForm.z * 2.2) * cos(a) * 0.6, 1.0, 0.0)); gTwo = 1.0; gMul = 0.55 * smoothstep(R + 0.2, R * 0.55, r);',
  '    return q;',
  '  }',
  '  gTwo = 1.0; gMul = 1.0;',
  '  if (h.x < pond + 0.05) {',                                     // stamens
  '    float a = floor(p.x * 40.0) / 40.0 * TAU, l = pow(p.y, 0.5), o = 0.12 + 0.20 * fract(a * 7.3);',
  '    q = vec3(cos(a) * o * l, l * (0.34 + 0.08 * sin(a * 9.0)), sin(a) * o * l);',
  '    gN = vec3(cos(a), 0.5, sin(a)); gMul = 1.2 + 2.2 * smoothstep(0.92, 1.0, l);',
  '  } else {',
  '    float ring = h.y < 0.38 ? 0.0 : h.y < 0.70 ? 1.0 : h.y < 0.90 ? 2.0 : 3.0;',
  '    float n = ring < 0.5 ? 8.0 : ring < 1.5 ? 8.0 : ring < 2.5 ? 6.0 : 4.0;',
  '    float k = floor(h.z * n), open = uForm.y;',
  '    float a = pow(p.x, 0.72), b = p.y * 2.0 - 1.0;',
  '    if (g.x < 0.60) b = (floor(p.y * 9.0) + 0.5) / 4.5 - 1.0;',   // veins
  '    else if (g.x < 0.80) b = p.y < 0.5 ? -1.0 : 1.0;',             // and a crisp edge
  '    float lean = mix(1.15, 0.02, open) + ring * mix(0.10, 0.34, open);',
  '    float curl = mix(0.55, 0.85, open) - ring * 0.02;',
  '    lean = min(lean, 1.42);',
  '    float len = 0.98 - ring * 0.12, wide = 0.34 - ring * 0.03;',
  '    q = petal(a, b, lean, curl, len, wide);',
  '    vec3 da = petal(a + 0.02, b, lean, curl, len, wide) - q, db = petal(a, b * 0.96 - 0.02, lean, curl, len, wide) - q;',
  '    vec3 N = cross(da, db); gN = N / max(length(N), 1e-6);',
  '    float y = (k + ring * 0.37) / n * TAU;',
  '    q.xz = rot(y) * q.xz; gN.xz = rot(y) * gN.xz;',
  '    gMul = 0.22 + 0.75 * a * a + (g.x > 0.60 && g.x < 0.80 ? 0.75 * a : 0.0);',
  '    gMul *= 1.0 - 0.19 * ring * smoothstep(0.5, 0.95, open);',     // an open flower shows its inner petals: keep them apart
  '  }',
  '  q.xz = rot(turn) * q.xz; gN.xz = rot(turn) * gN.xz;',
  '  q *= sc * 1.12; q.y += water + 0.03; q.x += at; q.z -= at != 0.0 ? -0.22 : 0.0;',
  '  return q;',
  '}',

  // ── torus knot wound round an ellipse as wide as the tile
  'vec3 knot(vec2 p, vec4 h){',
  '  float r = 0.27, A = uFit.x - r - 0.10, B = min(A, 0.66), t = p.x * TAU;',
  '  float ph = t * 2.0 + uForm.x, th = t * uWind.x;',
  '  float cp = cos(ph), sp = sin(ph), ct = cos(th), st = sin(th);',
  '  vec3 n = normalize(vec3(B * cp, 0.0, A * sp)), ref = n * ct + vec3(0.0, st, 0.0);',
  '  vec3 c = vec3(A * cp, 0.0, B * sp) + ref * r;',
  '  vec3 T = normalize(vec3(-A * sp, 0.0, B * cp) * 2.0 + (n * -st + vec3(0.0, ct, 0.0)) * r * uWind.x);',
  '  float w = thread(p.y, 16.0, h.x) * TAU + t * 6.0;',
  '  gMul = 0.9;',
  '  return tube(c, T, ref, w, (0.070 + 0.060 * spec(abs(c.x) / uFit.x) + 0.02 * uForm.w));',
  '}',

  // ── a sheet of silk; its folds stand up along the spectrum
  'float silkY(float x, float z){',
  '  float t = uForm.z;',
  '  float e = spec(abs(x) / (uFit.x * 1.25));',
  '  return 0.17 * sin(x * 1.7 + t * 0.55 + z * 1.6) + 0.09 * sin(x * 3.6 - t * 0.7 + z * 2.6 + sin(z * 2.0 + t * 0.3))',
  '    + e * 0.62 * exp(-z * z * 3.4) * (0.72 + 0.28 * sin(x * 9.0 + t));',
  '}',
  'vec3 silk(vec2 p, vec4 h){',
  '  float x = (p.x * 2.0 - 1.0) * uFit.x * 1.38, z = (thread(p.y, 58.0, h.x) * 2.0 - 1.0) * 1.15;',
  '  float y = silkY(x, z);',
  '  gN = normalize(vec3(y - silkY(x + 0.03, z), 0.03, y - silkY(x, z + 0.03))); gTwo = 1.0; gMul = 0.80 + 1.1 * smoothstep(0.1, 0.6, y);',
  '  return vec3(x, y - 0.12, z);',
  '}',

  // ── interlocked links
  'vec3 chain(vec2 p, vec4 h, vec4 g){',
  '  float n = uWind.y, a = uWind.z, b = min(a * 0.66, 0.40), k = floor(g.x * n);',
  '  float t = p.x * TAU, c = cos(t), s = sin(t);',
  '  vec3 q = vec3(a * c, b * s, 0.0), T = normalize(vec3(-a * s, b * c, 0.0)), ref = normalize(vec3(b * c, a * s, 0.0));',
  '  float cx = -uFit.x + a + k * (n > 1.5 ? (2.0 * uFit.x - 2.0 * a) / (n - 1.0) : 0.0);',
  '  float w = thread(p.y, 18.0, h.x) * TAU + t * 3.0;',
  '  q = tube(q, T, ref, w, 0.085 + 0.055 * spec(abs(cx) / uFit.x) + 0.02 * uForm.w);',
  '  float tw = k * 1.5708 + uForm.x * 1.6 + 0.6;',
  '  q.yz = rot(tw) * q.yz; gN.yz = rot(tw) * gN.yz; q.x += cx; gMul = 0.95;',
  '  return q;',
  '}',

  // ── a world with rings
  'vec3 world(vec2 p, vec4 h, vec4 g){',
  '  vec3 q;',
  '  if (g.x < 0.60) {',
  '    float y = 1.0 - 2.0 * thread(p.y, 44.0, h.x), r = sqrt(max(1.0 - y * y, 0.0)), a = p.x * TAU + uForm.x * 1.5;',
  '    gN = vec3(cos(a) * r, y, sin(a) * r); gTwo = 0.0; gMul = 0.95;',
  '    float e = spec(abs(y)) * 0.16 * (0.6 + 0.4 * sin(a * 6.0 + y * 7.0));',
  '    q = gN * (0.55 + e);',
  '  } else {',
  '    float R = min(uFit.x * 1.08, 2.7), k = sqrt(p.x), r = mix(0.78, R, k);',
  '    float lane = floor(k * 26.0), gap = fract(sin(lane * 12.99) * 43758.5);',
  '    r += (gap - 0.5) * 0.05; float a = p.y * TAU + uForm.x * 1.4 / pow(r, 1.5) * 1.6;',
  '    q = vec3(cos(a) * r, 0.03 * sin(a * 3.0 + uForm.z * 0.6) + (h.y - 0.5) * 0.02, sin(a) * min(r, 0.55 + r * 0.42));',
  '    gN = vec3(0.0, 1.0, 0.0); gTwo = 1.0; gMul = (0.25 + 1.1 * gap) * (0.6 + 1.2 * spec(k));',
  '  }',
  '  float roll = uFit.w > 0.5 ? -0.09 : -0.22; q.xy = rot(roll) * q.xy; gN.xy = rot(roll) * gN.xy;',
  '  return q;',
  '}',

  // ── three strands, braided
  'vec3 braid(vec2 p, vec4 h, vec4 g){',
  '  float k = floor(g.x * 3.0) * TAU / 3.0, x = (p.x * 2.0 - 1.0) * uFit.x * 1.35, f = 2.15;',
  '  float t = x * f - uForm.x * 2.2 + k;',
  '  vec3 c = vec3(x, 0.46 * sin(t), 0.34 * sin(2.0 * t));',
  '  vec3 T = normalize(vec3(1.0, 0.46 * f * cos(t), 0.68 * f * cos(2.0 * t)));',
  '  float w = thread(p.y, 20.0, h.x) * TAU + x * 4.0;',
  '  gMul = 0.95;',
  '  return tube(c, T, vec3(0.0, 0.3, 1.0), w, 0.085 + 0.085 * spec(abs(x) / (uFit.x * 1.2)));',
  '}',

  'vec3 shape(int id, uint i, vec4 h, vec4 g){',
  '  vec2 p = r2(i); vec3 q; float tilt = 0.40; bool lng = true; gMul = 1.0; gTwo = 0.0;',
  '  if (id == 0) { q = lotus(p, h, g); tilt = 0.36; lng = false; }',
  '  else if (id == 1) { q = knot(p, h); tilt = 0.56; }',
  '  else if (id == 2) { q = silk(p, h); tilt = 0.50; }',
  '  else if (id == 3) { q = chain(p, h, g); tilt = 0.0; }',
  '  else if (id == 4) { q = world(p, h, g); tilt = 0.34; }',
  '  else { q = braid(p, h, g); tilt = 0.12; }',
  '  q.yz = rot(tilt) * q.yz; gN.yz = rot(tilt) * gN.yz;',
  '  if (lng && uFit.z > 0.5) { q.xy = vec2(-q.y, q.x); gN.xy = vec2(-gN.y, gN.x); }',
  '  return q * uFit.y;',
  '}',
  ''
].join('\n');

// aA = position, lit amount.  aB = velocity, warmth (which colour the light is).
var SIM_VS = [
  GLSL_SHAPES,
  'uniform vec4 uHit;',       // spike push (accel), kick shove (speed), mids, reduced motion
  'uniform vec4 uMorph;',     // from, to, progress, looseness
  'uniform vec4 uRipple;',    // two travelling ripples: place, strength
  'uniform float uInit;',
  'uniform int uSteps;',      // equal steps this frame is played in
  'vec3 eddy(vec3 p, float t){ return vec3(sin(p.z * 2.3 + t) + cos(p.y * 1.9 - t * 0.7), sin(p.x * 2.1 - t * 0.8) + cos(p.z * 2.6 + t * 0.5), sin(p.y * 2.4 + t * 0.6) + cos(p.x * 1.8 + t)); }',
  'void main(){',
  '  uint i = uint(gl_VertexID);',
  '  vec4 h = rnd4(i, 1u), g = rnd4(i, 2u);',
  '  vec3 home, N, wave = vec3(0.0); float two, mul, at = 0.0;',
  '  bool dust = h.w < 0.022;',
  '  if (dust) {',                                                  // air: loose points through the whole room
  '    float w = uFit.z > 0.5 ? 0.9 : uFit.x * 1.35;',
  '    vec3 d = vec3(g.x, h.x, h.y) * 2.0 - 1.0;',
  '    d = fract((d + vec3(uForm.z * 0.006, uForm.z * 0.004, 0.0)) * 0.5 + 0.5) * 2.0 - 1.0;',
  '    home = d * vec3(w, uFit.z > 0.5 ? 1.5 : 1.1, 1.7) + eddy(d * 1.4, uForm.z * 0.15) * 0.06;',
  '    N = vec3(0.0, 0.0, 1.0); two = 1.0;',
  '    vec3 rim = smoothstep(1.0, 0.86, abs(d)); mul = 0.9 * rim.x * rim.y * rim.z;',
  '  } else {',
  '    float m = smoothstep(0.0, 1.0, clamp(uMorph.z * 1.7 - 0.7 * (0.7 * r2(i).x + 0.3 * g.z), 0.0, 1.0));',
  '    int a = int(uMorph.x), b = int(uMorph.y);',
  '    if (m >= 1.0 || a == b) { home = shape(b, i, h, g); N = gN; two = gTwo; mul = gMul; }',
  '    else {',
  '      home = shape(a, i, h, g); N = gN; two = gTwo; mul = gMul;',
  '      if (m > 0.0) {',
  '        vec3 h2 = shape(b, i, h, g); float hump = sin(m * 3.14159);',
  '        home = mix(home, h2, m) + eddy(home * 1.3 + h.xyz, uForm.z * 0.4) * hump * 0.24;',
  '        N = normalize(mix(N, gN, m) + 1e-4); two = mix(two, gTwo, m); mul = mix(mul, gMul, m);',
  '      }',
  '    }',
  '    float along = (uFit.z > 0.5 ? home.y : home.x) / uFit.x;',
  '    vec2 rp = (vec2(along) - uRipple.xz) / 0.16;',
  '    float rip = uRipple.y * exp(-rp.x * rp.x) + uRipple.w * exp(-rp.y * rp.y);',
  '    wave = N * 0.17; at = along;',
  '    float stray = pow(g.y, 9.0);',                                // a few hang just off the surface
  '    home += eddy(home * 1.7 + h.xyz * 2.0, uForm.z * 0.35) * (0.006 + 0.05 * stray + 0.012 * uMorph.w);',
  '    home += N * stray * 0.10;',
  '    mul += rip * 1.6;',
  '  }',
  '  vec3 p = aA.xyz, v = aB.xyz;',
  '  if (uInit > 0.5 || (dust && distance(p, home) > 1.2) || !(dot(p, p) < 400.0) || !(dot(v, v) < 1e4)) { p = home; v = vec3(0.0); }',
  // A stalled frame is played in two steps, see simSteps. The two things that change quickly, the bass
  // spike and the snare ripple, are wound back to where they were at each step.
  // The kick is one shove, on the first step only.
  '  float dt = uDt / float(uSteps), light = g.y * g.y; light *= light * g.y;',
  '  float w0 = 8.05 * mix(1.15, 0.52, light), z = 4.52 * mix(1.0, 0.55, light);',
  '  float wd = sqrt(max(w0 * w0 - z * z, 0.01)), e = exp(-z * dt), cs = cos(wd * dt), sn = sin(wd * dt);',
  '  float slide = mix(3.6, 2.0, uHit.w), d; vec3 rest = home, off;',
  '  for (int n = 1; n <= uSteps; n++) {',
  '    float left = dt * float(uSteps - n);',
  '    vec2 rq = (vec2(at) - uRipple.xz + slide * left) / 0.16;',
  '    home = rest + wave * (uRipple.y * exp(-rq.x * rq.x) + uRipple.w * exp(-rq.y * rq.y)) * exp(1.6 * left);',
  // Bass throws everything outward from the spine of the form. Most points are
  // heavy and only shudder; a light few fly far and take their time coming back.
  '    vec3 c = uFit.z > 0.5 ? vec3(0.0, clamp(p.y, -1.0, 1.0) * max(uFit.x - 0.55, 0.0) / max(uFit.x, 0.1), 0.0) : vec3(p.x * max(uFit.x - 0.75, 0.0) / max(uFit.x, 0.1), 0.0, 0.0);',
  '    vec3 dir = p - c; d = length(dir) + 1e-4; dir = normalize(dir / d + (h.xyz - 0.5) * 0.9);',
  '    float fall = (0.6 + 0.4 * smoothstep(0.1, 0.6, d)) / (1.0 + 1.4 * d);',   // the heart holds together a little better
  '    float give = (0.035 + 0.10 * g.y + 3.6 * light) * fall * (dust ? 0.5 : 1.0);',
  '    v += dir * give * (uHit.x * exp(5.0029 * left) * dt + (n == 1 ? uHit.y : 0.0));',   // 0.92 per tick, wound back
  '    off = p - home;',
  '    v += eddy(p * 1.6 + h.yzx, uForm.z * 0.9) * min(length(off), 0.6) * uHit.z * dt * 22.0;',
  // The spring, solved exactly (0.018 and 0.86 per tick are w = 8.05, c = 9.05).
  '    off = p - home; vec3 k = (v + z * off) / wd;',
  '    v = e * (v * cs - (z * v + w0 * w0 * off) / wd * sn);',
  '    off = e * (off * cs + k * sn);',
  '    p = home + off;',
  '  }',
  // A key light from the upper left, a cooler one from behind on the right.
  '  vec3 V = normalize(vec3(0.0, 0.0, 3.6) - p);',
  '  float nv = dot(N, V); if (two > 0.5 && nv < 0.0) { N = -N; nv = -nv; }',
  '  float key = max(dot(N, normalize(vec3(-0.55, 0.70, 0.45))), 0.0), back = max(dot(N, normalize(vec3(0.75, -0.25, 0.1))), 0.0);',
  '  float solid = mix(smoothstep(-0.25, 0.25, nv) * 0.88 + 0.12, 1.0, two);',
  '  float lit = (0.10 + 1.75 * key * key * key + 0.85 * back) * solid;',
  '  lit *= mix(0.30, 1.0, smoothstep(-0.75, 0.55, p.z));',
  '  if (dust) lit = 0.6;',
  '  float loose = clamp(length(off) * 3.0, 0.0, 1.0);',
  '  if (!dust) mul *= 1.0 - 0.5 * loose * exp(-d * d * 5.0);',      // loose points must not pile up into a white core
  '  vA = vec4(p, mix(lit, 0.75, loose) * mul);',
  '  vB = vec4(v, clamp(0.5 + (back - key) * 0.75, 0.0, 1.0));',
  '}'
].join('\n');

var DRAW_VS = [
  '#version 300 es',
  'precision highp float;',
  'layout(location = 4) in vec4 aA;',
  'layout(location = 5) in vec4 aB;',
  'uniform mat4 uViewProj;',
  'uniform mat4 uView;',
  'uniform vec4 uLens;',      // focus distance, aperture (px), base radius (px), biggest radius (px)
  'uniform vec4 uRes;',       // width, height in pixels, shutter (s), light per point
  'uniform vec4 uShock;',
  'uniform vec4 uSpark;',     // chance, clock, strength, spectrum strength
  'uniform vec4 uFit;',
  'uniform sampler2D uSpec;',
  'uniform vec3 uCol[5];',
  'out vec2 vQ;',
  'flat out vec3 vR;',        // radius px, half streak px, 1 / radius
  'flat out vec3 vCol;',
  'uvec4 pcg4(uvec4 v){ v = v * 1664525u + 1013904223u; v.x += v.y * v.w; v.y += v.z * v.x; v.z += v.x * v.y; v.w += v.y * v.z; v ^= v >> 16u; v.x += v.y * v.w; v.y += v.z * v.x; v.z += v.x * v.y; v.w += v.y * v.z; return v; }',
  'vec4 rnd4(uint i, uint k){ return vec4(pcg4(uvec4(i, k, i * 7u + 3u, 11u)) >> 8u) / 16777216.0; }',
  'void main(){',
  '  uint i = uint(gl_InstanceID);',
  '  vec4 h = rnd4(i, 3u);',
  '  vec3 p = aA.xyz;',
  '  vec4 clip = uViewProj * vec4(p, 1.0);',
  '  vec2 q = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1)) * 2.0 - 1.0;',
  '  float w = max(clip.w, 0.2);',
  '  float persp = uLens.x / w;',
  // Size: mostly fine grain, one in forty a proper bead.
  '  float gem = smoothstep(0.980, 1.0, h.x);',
  '  float r0 = uLens.z * (0.72 + 0.6 * h.y + 1.5 * gem) * persp;',
  '  float coc = max(abs(w - uLens.x) - 0.10, 0.0) / w * uLens.y;',
  '  float r = sqrt(r0 * r0 + coc * coc);',
  // Fewer, brighter discs instead of a fog of faint ones: each point has its own
  // limit of how far out of focus it may go before it bows out.
  '  float lim = uLens.w * (0.10 + 0.90 * h.z * h.z * h.z);',
  '  float keep = 1.0 - smoothstep(lim * 0.8, lim * 1.15, coc);',
  '  float rmin = 0.85, under = min(r / rmin, 1.0); r = max(r, rmin);',
  '  vec4 clip2 = uViewProj * vec4(p + aB.xyz * uRes.z, 1.0);',
  '  vec2 mv = (clip2.xy / max(clip2.w, 0.2) - clip.xy / w) * uRes.xy * 0.5;',
  '  float ml = length(mv); vec2 ax = ml > 0.5 ? mv / ml : vec2(1.0, 0.0);',
  '  float st = min(max(ml - 0.6, 0.0), uRes.y * 0.05) * 0.5;',
  '  float area = (r0 * r0) / (r * r + r * st * 1.27);',
  '  float lum = aA.w * uRes.w * under * under * pow(clamp(area, 0.0, 1.0), 0.74) * keep * (1.0 + 0.7 * gem);',
  // Music: the spectrum lies along the form, a kick sends a shell of light out.
  '  float along = abs(uFit.z > 0.5 ? p.y : p.x) / (uFit.x * 1.15);',
  '  float sp = texture(uSpec, vec2(clamp(along, 0.01, 0.99), 0.5)).r;',
  '  lum *= 1.0 - 0.35 * uSpark.w + uSpark.w * 1.9 * sp;',
  '  float D = length(p * vec3(uFit.z > 0.5 ? 1.0 : 0.62, uFit.z > 0.5 ? 0.62 : 1.0, 1.0));',
  '  vec2 sh = (vec2(D) - uShock.xz) / 0.085;',
  '  float shell = uShock.y * exp(-sh.x * sh.x) + uShock.w * exp(-sh.y * sh.y);',
  '  lum *= 1.0 + 1.5 * shell;',
  '  float tick = uSpark.y + h.w; float tw = fract(tick);',
  '  float pick = rnd4(i, 40u + uint(floor(tick))).x;',
  '  float spark = pick < uSpark.x ? (1.0 - tw) * (1.0 - tw) * uSpark.z : 0.0;',
  '  float warm = aB.w, u = h.y;',
  '  vec3 col = u < 0.42 ? mix(uCol[0], uCol[1], smoothstep(0.50, 0.80, warm)) : u < 0.80 ? mix(uCol[0], uCol[1], smoothstep(0.12, 0.45, warm)) : u < 0.965 ? uCol[2] : uCol[3];',
  '  lum *= 0.7 + 0.6 * fract(h.y * 17.0);',
  '  col = mix(col, uCol[4], 0.55 * smoothstep(0.9, 2.0, aA.w));',
  '  vCol = col * lum + mix(uCol[4], col, 0.35) * (spark * uRes.w * 6.0 * keep * smoothstep(0.12, 0.7, area) + shell * lum * 0.20);',
  '  if (keep <= 0.0 || clip.w < 0.25) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vQ = vec2(0.0); vR = vec3(1.0); return; }',
  '  float pad = r < 3.0 ? r * 1.7 : r + 1.0;',
  '  vec2 e = q * vec2(st + pad, pad);',
  '  vQ = e; vR = vec3(r, st, 1.0 / r);',
  '  vec2 px = ax * e.x + vec2(-ax.y, ax.x) * e.y;',
  '  clip.xy += px * 2.0 / uRes.xy * clip.w; clip.z = 0.0;',
  '  gl_Position = clip;',
  '}'
].join('\n');

var DRAW_FS = [
  '#version 300 es',
  'precision highp float;',
  'in vec2 vQ;',
  'flat in vec3 vR;',
  'flat in vec3 vCol;',
  'out vec4 o;',
  'void main(){',
  '  vec2 a = abs(vQ); a.x = max(a.x - vR.y, 0.0);',
  '  float c = length(a) * vR.z, k;',
  '  if (vR.x < 3.0) k = exp(-c * c * 1.9) * smoothstep(1.7, 1.1, c) * 1.25;',
  '  else {',                                                       // an out-of-focus disc: six rounded sides, brighter at the rim
  '    float hx = max(a.x * 0.866 + a.y * 0.5, a.y) * vR.z * 1.06;',
  '    float d = mix(c, hx, 0.55), disc = smoothstep(1.0, 1.0 - 1.6 * vR.z, d);',
  '    float edge = smoothstep(0.55, 0.95, d);',
  '    k = mix(exp(-c * c * 1.9) * 1.25, disc * (0.72 + 0.75 * edge * edge), smoothstep(3.0, 5.0, vR.x));',
  '  }',
  '  o = vec4(vCol * k, 1.0);',
  '}'
].join('\n');

// The room: a dark studio with a pool of theme light behind the sculpture.
var BG_FS = [
  '#version 300 es',
  'precision highp float;',
  'in vec2 vUv;',
  'out vec4 o;',
  'uniform vec4 uP;',         // aspect, glow, seconds, unused
  'uniform vec3 uBg, uA, uB;',
  'void main(){',
  '  vec2 q = (vUv - 0.5) * vec2(2.0 * uP.x, 2.0), e = q / vec2(max(uP.x * 0.85, 0.8), 1.0);',
  '  float t = uP.z * 0.05;',
  '  float g1 = exp(-dot(e - vec2(-0.28 + 0.1 * sin(t), 0.22), e - vec2(-0.28 + 0.1 * sin(t), 0.22)) * 1.7);',
  '  float g2 = exp(-dot(e - vec2(0.42, -0.20 + 0.1 * cos(t * 1.3)), e - vec2(0.42, -0.20 + 0.1 * cos(t * 1.3))) * 1.9);',
  '  float floorL = exp(-pow((e.y + 0.95) * 2.4, 2.0)) * exp(-e.x * e.x * 1.2);',
  '  vec3 c = uBg * (0.55 + 0.35 * vUv.y) + (uA * g1 * 0.008 + uB * g2 * 0.011 + mix(uA, uB, 0.5) * floorL * 0.010) * uP.y;',
  '  o = vec4(c, 1.0);',
  '}'
].join('\n');

// ══════════════════════════════════ drawing ═════════════════════════════════

var MAX_N = 90000;
// The 2D fallback's steps: at most 1/60 s each. The slack keeps timer noise from doubling them.
function stepsFor(dt) { return Math.max(1, Math.ceil(dt * 60 - 0.05)); }
// The GPU plays a frame in one step down to 20 fps, two after that: the spring is exact at
// any step and the pushes are averaged, so more steps cost work without changing the flight.
function simSteps(dt) { return dt > 0.0525 ? 2 : 1; }
// The bass push at the end of a frame, averaged over one step of h seconds: the
// spike fades by 0.92 per 1/60 s, and long steps must not catch only its tail.
// Exactly spike * 34 at 60 fps.
function bassPush(h) { return S.spike * 34 * (S.still ? 0.35 : 1) * (Math.exp(5.0029 * h) - 1) / (5.0029 * h) / 1.04289; }
var Q_N = [1, 0.8, 0.62, 0.48, 0.36];
var cam = camNew(31, 0.1, 40), gov = govNew({ budgetMs: 8 });
var POST = { exposure: 1, bloom: 0.8, threshold: 0.55, knee: 0.6, radius: 1, vignette: 0.42, grain: 0.028, aberration: 0, saturation: 1.08, time: 0 };
var G = null, glFailed = false, builtGen = -1;
var cols = new Float32Array(15), cTmp = new Float32Array(3), cBg = new Float32Array(3), cA = new Float32Array(3), cB = new Float32Array(3);
var fit = new Float32Array(4), wind = new Float32Array(4);

function buildGL() {
  postInit({ samples: 0, levels: 6, depth: false });
  var sim = simNew(MAX_N, SIM_VS, function () {});
  return { sim: sim, init: 1, draw: glProgram(DRAW_VS, DRAW_FS, 'points'), bg: glProgram(GLSL_FULLSCREEN_VS, BG_FS, 'room') };
}

// The two main colours, kept bright and apart from each other even when the
// cover is dark or grey.
function themeColours() {
  cA.set(colT.accent); cB.set(colT.accent2);
  colSat(cA, cA, 1.3); colSat(cB, cB, 1.5);
  colLift(cA, 0.27); colLift(cB, 0.25);
  var diff = Math.abs(cA[0] - cB[0]) + Math.abs(cA[1] - cB[1]) + Math.abs(cA[2] - cB[2]);
  if (diff < 0.35) { colMix(cA, cA, colWhite, 0.32); colScale(cB, cB, 0.8); }
  cols.set(cA, 0); cols.set(cB, 3);
  cTmp.set(colT.support); colLift(cTmp, 0.24); cols.set(cTmp, 6);
  cTmp.set(colT.highlight); colLift(cTmp, 0.4); cols.set(cTmp, 9);
  colMix(cTmp, colT.hot, colWhite, 0.4); cols.set(cTmp, 12);
  cBg.set(colT.bg); colCap(cBg, 0.007);
}

function layout(aspect) {
  var tall = aspect < 0.95, lng = tall ? 1 / Math.max(aspect, 0.35) : aspect, unit = tall ? Math.min(1, aspect * 1.12) : 1;
  // `unit` scales the whole form on tall tiles; the long extent is measured in it.
  fit[0] = Math.min(4.2, Math.max(0.95, (tall ? 0.84 / unit : lng * 0.83)));
  fit[1] = unit; fit[2] = tall ? 1 : 0; fit[3] = !tall && aspect > 2.35 ? 1 : 0;
  var q = Math.round(fit[0] * 2.6); if (q % 2 === 0) q++;
  wind[0] = Math.max(3, q);
  var n = Math.max(2, Math.round((2 * fit[0] / 0.58 - 2) / 1.44) + 1);
  wind[1] = n; wind[2] = 2 * fit[0] / (2 + 1.44 * (n - 1)); wind[3] = 0;
}

// One transform-feedback pass: every point moves on by the whole of dt.
function movePoints(dt) {
  gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);
  var u = G.sim.prog.u, bass = envBass.v;
  gl.useProgram(G.sim.prog.prog);
  glBindTex(0, audTex.spec);
  gl.uniform1i(u.uSpec, 0);
  gl.uniform1f(u.uDt, dt);
  gl.uniform1i(u.uSteps, simSteps(dt));
  gl.uniform4fv(u.uFit, fit);
  gl.uniform4fv(u.uWind, wind);
  gl.uniform4f(u.uForm, S.flow, S.open, S.t, Math.min(1, bass));
  gl.uniform4f(u.uHit, bassPush(dt / simSteps(dt)), S.push * 2.6, envMid.v, S.still);
  gl.uniform4f(u.uMorph, S.from, S.to, S.morph, Math.min(1, bass));
  gl.uniform4fv(u.uRipple, S.ripple);
  gl.uniform1f(u.uInit, G.init); G.init = 0;
  simStep(G.sim);
}

function drawGL(f, dt) {
  if (builtGen !== glGen) {
    try { G = buildGL(); builtGen = glGen; }
    catch (e) { if (gl.isContextLost()) return; glFailed = true; if (typeof console !== 'undefined') console.error('particles: ' + e.message); return; }
  }
  colTheme(f.theme);
  if (colT.changed) themeColours();
  govBegin(gov);
  var cap = Math.min(1, 1440 / glH) * gov.scale;
  postResize(Math.max(2, Math.round(glW * cap)), Math.max(2, Math.round(glH * cap)));
  var W = post.scene.w, H = post.scene.h, aspect = glW / glH, u;
  layout(aspect);
  audTexUpdate(f);

  var n = Math.min(MAX_N, Math.round((34000 + W * H * 0.028) * Math.min(1, Math.sqrt(W * H / 400000)) * Q_N[gov.level])) | 0;
  G.sim.count = n;
  var slow = S.still ? 0.4 : 1, lev = Math.min(1, envLev.v * 1.3), bass = envBass.v;

  movePoints(dt);

  // ── the lens
  var D = 1 / Math.tan(cam.fov / 2);
  camOrbit(cam, Math.sin(S.t * 0.11) * 0.10 * slow, 0.03 + Math.sin(S.t * 0.083) * 0.035 * slow, D);
  camUpdate(cam, aspect);

  postBegin();
  gl.depthMask(false);
  gl.useProgram(G.bg.prog); u = G.bg.u;
  gl.uniform4f(u.uP, aspect, 0.75 + lev * 0.7 + S.glow * 0.25, S.t, 0);
  gl.uniform3fv(u.uBg, cBg); gl.uniform3fv(u.uA, cA); gl.uniform3fv(u.uB, cB);
  glDrawFullscreen();

  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
  gl.useProgram(G.draw.prog); u = G.draw.u;
  gl.uniform1i(u.uSpec, 0);
  gl.uniformMatrix4fv(u.uViewProj, false, cam.viewProj);
  var focus = D - 0.34 + Math.sin(S.t * 0.31) * (0.10 + 0.10 * lev) * slow;
  var base = Math.max(H * 0.00100, 0.52) * (0.86 + Math.min(1.2, bass) * 0.42);
  gl.uniform4f(u.uLens, focus, H * 0.075, base, H * 0.030);
  // Keep the total light the same whatever the tile size and point count.
  var dens = (W * H) / (n * base * base) / 24;
  gl.uniform4f(u.uRes, W, H, S.still ? 0.004 : 0.017, 1.45 * Math.min(2.2, Math.max(0.35, dens)));
  gl.uniform4fv(u.uShock, S.shock);
  var hat = S.still ? 0 : Math.min(1, envHat.v * 2.2);
  gl.uniform4f(u.uSpark, 0.0012 + 0.016 * hat + 0.006 * Math.min(1, envTreb.v * 1.5) * (1 - 0.8 * S.still), S.t * (S.still ? 3 : 9), 1 + hat, Math.min(1, lev * 2.2));
  gl.uniform4fv(u.uFit, fit);
  gl.uniform3fv(u.uCol, cols);
  simDraw(G.sim, n);

  POST.exposure = (0.80 + 0.30 * Math.min(1, lev * 1.6)) * (1 + 0.2 * Math.min(1, S.glow));
  POST.bloom = 0.7 + 0.25 * lev;
  POST.time = S.t;
  postEnd(POST);
  govEnd(gov, dt);
}

// ═════════════════════════ Canvas 2D: no WebGL2 here ════════════════════════
// The same springs and the same shove, a few hundred points on a knot.

var F_N = 460, F = null;
function fbInit() {
  F = { x: new Float32Array(F_N), y: new Float32Array(F_N), vx: new Float32Array(F_N), vy: new Float32Array(F_N), r: new Float32Array(F_N), g: new Float32Array(F_N), z: new Float32Array(F_N), a: new Float32Array(F_N), q: new Float32Array(F_N), set: false };
  for (var i = 0; i < F_N; i++) { F.r[i] = 0.5 + Math.random() * 1.5; F.g[i] = 0.35 + 3.4 * Math.pow(Math.random(), 4); F.a[i] = Math.random() * TAU; F.q[i] = 0.03 + 0.09 * Math.sqrt(Math.random()); }
}
function draw2d(f, dt) {
  var ctx = fallbackCtx(f); if (!ctx) return;
  var w = f.size.width, h = f.size.height;
  if (!(w > 0 && h > 0)) return;
  if (!F) fbInit();
  var th = f.theme || {}, a1 = th.accent || '#7c8cdc', a2 = th.accent2 || '#dc7c8c';
  ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = a2; ctx.globalAlpha = 0.06; ctx.fillRect(0, 0, w, h);

  var tall = h > w, s = Math.min(w, h) * 0.5, L = Math.max(w, h) / Math.min(w, h) * 0.8 - 0.3, q = Math.max(3, Math.round(L * 2.6) | 1), i, c, pass;
  if (L < 0.6) L = 0.6;
  var steps = stepsFor(dt), step = dt / steps, shove = bassPush(step) * step, n, d, k, vx, vy, ox, oy;
  var z = 4.52, w0 = 8.05, wd = Math.sqrt(w0 * w0 - z * z), e = Math.exp(-z * step), cs = Math.cos(wd * step), sn = Math.sin(wd * step);
  for (i = 0; i < F_N; i++) {
    var t = i / F_N * TAU, ph = t * 2 + S.flow, wn = t * q, R = 0.30 * Math.cos(wn);
    var X = (L + R) * Math.cos(ph), Zz = (0.75 + R) * Math.sin(ph), Y = 0.30 * Math.sin(wn) + 0.02 * Math.sin(S.t * 0.7 + i);
    X += Math.cos(F.a[i]) * F.q[i]; Y += Math.sin(F.a[i]) * F.q[i];
    var hx = X, hy = Y * 0.82 - Zz * 0.5;
    F.z[i] = Zz * 0.82 + Y * 0.5;
    if (tall) { c = hx; hx = -hy; hy = c; }
    if (!F.set) { F.x[i] = hx; F.y[i] = hy; }
    for (n = 1; n <= steps; n++) {                   // same steps as the shader: see SIM_VS
      d = Math.sqrt(F.x[i] * F.x[i] + F.y[i] * F.y[i]) + 1e-4;
      k = (shove * Math.exp(5.0029 * step * (steps - n)) + (n === 1 ? S.push * 2.4 : 0)) * F.g[i] / (1 + d) / d;
      vx = F.vx[i] + F.x[i] * k; vy = F.vy[i] + F.y[i] * k; ox = F.x[i] - hx; oy = F.y[i] - hy;
      F.x[i] = hx + e * (ox * cs + (vx + z * ox) / wd * sn); F.y[i] = hy + e * (oy * cs + (vy + z * oy) / wd * sn);
      F.vx[i] = e * (vx * cs - (z * vx + w0 * w0 * ox) / wd * sn); F.vy[i] = e * (vy * cs - (z * vy + w0 * w0 * oy) / wd * sn);
    }
  }
  F.set = true;
  ctx.globalCompositeOperation = 'lighter';
  var size = Math.max(0.6, s / 190) * (0.7 + S.bass * 1.1);
  for (pass = 0; pass < 3; pass++) {                 // halo, body, hot centre
    for (c = 0; c < 2; c++) {
      ctx.fillStyle = pass === 2 ? '#ffffff' : c ? a2 : a1;
      for (i = c; i < F_N; i += 2) {
        var near = 0.5 + 0.5 * Math.max(-1, Math.min(1, F.z[i])), blur = Math.abs(F.z[i] - 0.3);
        var r = F.r[i] * size * (0.6 + near * 0.7);
        ctx.globalAlpha = pass === 0 ? 0.05 + 0.07 * near : pass === 1 ? (0.35 + 0.6 * near) * (1 - 0.4 * blur) : 0.5 * near * (1 - 0.6 * blur);
        ctx.beginPath();
        ctx.arc(w / 2 + F.x[i] * s, h / 2 + F.y[i] * s, Math.max(0.3, pass === 0 ? r * (3 + blur * 2) : pass === 1 ? r * (1 + blur) : r * 0.45), 0, TAU);
        ctx.fill();
      }
    }
  }
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
}

viz.on('frame', function (f) {
  if (!f || !f.size) return;
  var dt = f.dt; if (!(dt > 0)) dt = 0.016; else if (dt > 0.25) dt = 0.25;
  stepAudio(f, dt);
  if (gl && !glFailed) { if (glFrame()) drawGL(f, dt); if (!glFailed) return; }
  draw2d(f, dt);
});
