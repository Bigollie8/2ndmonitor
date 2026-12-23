// Braids - five silk cords, plaited in real space.
//
// Each cord follows a figure-eight lane (y = sin a, z = sin 2a), a fifth of a
// turn behind its neighbour, so every over and under is true geometry with
// real shadows. Every cord is a three-ply rope with a glowing thread laid into
// one groove, and it listens to its own fifth of the spectrum.
//
//   mids      tighten the weave          level   thickens cords, speeds travel
//   bass      swells the whole braid     kick    a knot of light runs the length
//   snare     snaps it taut, and sends a second knot back the other way
//   treble    stands the stray fibres up and makes them glint
//   hat       lights the drifting lint   waveform  ripples the cords
//
// The first part of this file is copied from docs/viz-kit/kit.js.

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

// ── Audio and motion: one state, shared by both renderers ───────────────────
var TAU = Math.PI * 2;
var WRAP = TAU * 64;               // every pattern repeats after 64 turns
var NW = 32;                       // control points of the smoothed waveform
var NH = 128, HRATE = 60;          // light travels as a history: 128 slots, 60 a second

var envMid = envNew(0.12, 0.7), envBass = envNew(0.05, 0.45), envTreb = envNew(0.03, 0.22);
var envLevel = envNew(0.12, 0.7), envHat = envNew(0.01, 0.25);
var kick = beatNew(0.22), snare = beatNew(0.24), idle = idleNew();
var snap = springNew(3.4, 0.32), thump = springNew(3.0, 0.45);
idle.v = 1; idle.quiet = 2;
var BAND_LO = [0, 8, 19, 32, 46], BAND_HI = [8, 19, 32, 46, 62], BAND_GAIN = [1.0, 1.05, 1.2, 1.5, 1.9];
var bandEnv = [envNew(0.03, 0.2), envNew(0.03, 0.2), envNew(0.03, 0.2), envNew(0.02, 0.16), envNew(0.02, 0.14)];
var wavePts = new Float32Array(NW), waveNow = new Float32Array(NW);
var hist = new Uint8Array(NH * 5 * 4), histPos = 0, histAcc = 0;

// t: weave phase. k: weave wavenumber. amp / depth: half-size of the plait.
// rad: cord radius. All lengths are in tile heights (at a 3:1 strip).
var S = { t: 0, time: 0, k: 3.7, amp: 0.2, depth: 0.12, rad: 0.05, calm: 0, flash: 0, transit: 1.2 };

function idleGlow(time, s) {
  var x = time / 3.6 + s * 0.4; x -= Math.floor(x);
  x = (x - 0.5) * 7;
  return Math.exp(-x * x);
}
function histWrite(slot, time) {
  for (var s = 0; s < 5; s++) {
    var o = (s * NH + slot) * 4, b = bandEnv[s].v, g = idleGlow(time, s) * (0.1 + 0.5 * idle.v);
    hist[o] = 255 * clamp01(b);
    hist[o + 1] = 255 * clamp01(S.calm ? S.flash * 0.35 : S.kickGlow);
    hist[o + 2] = 255 * clamp01(S.calm ? 0 : S.snareGlow);
    hist[o + 3] = 255 * clamp01(g);
  }
}
S.kickGlow = 0; S.snareGlow = 0;
(function () { for (var i = 0; i < NH; i++) histWrite(i, (i - NH) / HRATE); })();

// Low-pass the waveform to 32 points, starting at a rising zero crossing so
// the ripple holds still instead of shivering, then ease it over time.
function stepWave(f, dt) {
  var w = f.waveform, n = w ? w.length : 0, i, j, start = 0;
  if (n >= 256) {
    var lim = n >> 2, prev = 0;
    for (i = 0; i < lim; i += 4) {
      var a = 0;
      for (j = 0; j < 32; j += 4) a += w[i + j] - 128;
      if (i > 0 && prev < 0 && a >= 0) { start = i; break; }
      prev = a;
    }
    var span = (n - lim - 1) / (NW - 1), half = Math.max(1, span | 0);
    for (i = 0; i < NW; i++) {
      var c = start + i * span, sum = 0, wt = 0;
      for (j = -half; j <= half; j += 2) {
        var at = (c + j) | 0; if (at < 0) at = 0; else if (at >= n) at = n - 1;
        var g = 1 - Math.abs(j) / (half + 1);
        sum += (w[at] - 128) * g; wt += g;
      }
      waveNow[i] = sum / (wt * 128);
    }
  } else waveNow.fill(0);
  var kk = expK(dt, S.calm ? 0.25 : 0.07);
  for (i = 0; i < NW; i++) {
    var v = waveNow[i] * 2.2 / (1 + Math.abs(waveNow[i]) * 1.8);
    if (!(v === v)) v = 0;
    wavePts[i] += (v - wavePts[i]) * kk;
  }
}

function stepAudio(f, dt) {
  var b = f.bands || {}, o = f.onset || {}, i, j;
  S.calm = f.reducedMotion ? 1 : 0;
  envStep(envMid, b.mid || 0, dt); envStep(envBass, b.bass || 0, dt); envStep(envTreb, b.treble || 0, dt);
  envStep(envLevel, f.level || 0, dt); envStep(envHat, o.hat || 0, dt);
  beatStep(kick, o.kick || 0, dt, 0.06); beatStep(snare, o.snare || 0, dt, 0.05);
  idleStep(idle, f.level || 0, dt);
  audSpectrum(f, dt, 0.02, 0.14);
  for (i = 0; i < 5; i++) {
    var m = 0;
    for (j = BAND_LO[i]; j < BAND_HI[i]; j++) m += audSpec[j];
    m = (m / (BAND_HI[i] - BAND_LO[i]) - 0.05) * BAND_GAIN[i] * 1.25;
    envStep(bandEnv[i], m > 0 ? m : 0, dt);
  }
  if (!S.calm) {
    if (kick.hit) springKick(thump, 0.35 + 0.65 * Math.min(1, kick.strength));
    if (snare.hit) springKick(snap, 0.4 + 0.6 * Math.min(1, snare.strength));
  }
  springStep(snap, 0, dt); springStep(thump, 0, dt);
  S.kickGlow = Math.min(1, kick.pulse * 1.7);
  S.snareGlow = Math.min(1, snare.pulse * 1.5);
  S.flash += (Math.min(1, kick.pulse * 2) - S.flash) * expK(dt, 0.4);

  var lv = Math.min(1, envLevel.v), sp = S.calm ? 0.5 : 1;
  S.t = (S.t + dt * (0.6 + lv * 1.8) * sp) % WRAP;
  S.time = (S.time + dt * (S.calm ? 0.6 : 1)) % 3600;
  S.k = 3.15 + Math.pow(Math.min(1, Math.max(0, envMid.v)), 0.7) * 3.1;
  var taut = snap.x > 0.6 ? 0.6 : snap.x < -0.6 ? -0.6 : snap.x;
  var hit = thump.x > 0.8 ? 0.8 : thump.x < -0.5 ? -0.5 : thump.x;
  S.amp = 0.188 + 0.05 * Math.min(1, envBass.v) + 0.022 * hit - 0.045 * taut;
  S.depth = S.amp * 0.54;
  S.rad = 0.044 + 0.015 * Math.sqrt(lv) + 0.004 * hit;
  S.transit = S.calm ? 1.9 : 1.15;
  stepWave(f, dt);

  histAcc += dt * HRATE;
  while (histAcc >= 1) { histAcc -= 1; histPos = (histPos + 1) % NH; histWrite(histPos, S.time); }
}

// Vertical ripple shared by a cord at u (0..1 along the braid): the waveform,
// mostly in common, partly at the cord's own phase, plus a slow sway.
var WAVE_AMP = 0.2;
function waveAt(u) {
  var x = clamp01(u) * (NW - 1), i = x | 0; if (i > NW - 2) i = NW - 2;
  var f = x - i, p1 = wavePts[i], p2 = wavePts[i + 1], p0 = i > 0 ? wavePts[i - 1] : p1, p3 = i < NW - 2 ? wavePts[i + 2] : p2;
  return p1 + 0.5 * f * (p2 - p0 + f * (2 * p0 - 5 * p1 + 4 * p2 - p3 + f * (3 * (p1 - p2) + p3 - p0)));
}
function dispAt(u, x, s) {
  return WAVE_AMP * (0.7 * waveAt(u) + 0.3 * waveAt(u * 0.86 + s * 0.035)) + 0.014 * Math.sin(x * 1.7 + S.time * 0.45);
}
function histAt(s, age, ch) {
  var i = histPos - Math.floor(age * HRATE); i = ((i % NH) + NH) % NH;
  return hist[(s * NH + i) * 4 + ch] / 255;
}

// Five cord colours that stay apart on any palette: hue AND brightness differ.
var cordCol = new Float32Array(15), rimCol = new Float32Array(3), keyCol = new Float32Array(3);
var c3a = new Float32Array(3), c3b = new Float32Array(3);
function putCord(i, c) { cordCol[i * 3] = c[0]; cordCol[i * 3 + 1] = c[1]; cordCol[i * 3 + 2] = c[2]; }
function buildColours() {
  if (!colT.changed) return;
  c3a.set(colT.accent); colLift(c3a, 0.16); colCap(c3a, 0.46); putCord(0, c3a);
  colSat(c3b, colT.highlight, 0.18); colLift(c3b, 0.5); colCap(c3b, 0.58); putCord(1, c3b);
  c3a.set(colT.accent2); colLift(c3a, 0.1); colCap(c3a, 0.3); colSat(c3a, c3a, 1.2); putCord(2, c3a);
  c3a.set(colT.accent); colSat(c3a, c3a, 1.1); colCap(c3a, 0.075); putCord(3, c3a);
  c3a.set(colT.accent2); colCap(c3a, 0.11); colSat(c3a, c3a, 1.25); putCord(4, c3a);
  rimCol.set(colT.accent2); colLift(rimCol, 0.3);
  colMix(keyCol, colWhite, colT.highlight, 0.25);
}

// ── WebGL ───────────────────────────────────────────────────────────────────
var cam = camNew(22, 0.1, 30), gov = govNew({ budgetMs: 9 });
var POST = { exposure: 1.12, bloom: 0.6, threshold: 1.05, knee: 0.5, radius: 1.1, vignette: 0.5, grain: 0.035, aberration: 0, saturation: 1.05, time: 0 };
var G = null, glFailed = false, builtGen = -1;
var Q_FUZZ = [5200, 3800, 2400, 1200, 500], Q_MSAA = [4, 4, 4, 2, 0];
var bgVP = m4(), bgM = m4(), bgT = m4();
var keyDir = new Float32Array(3), rimDir = new Float32Array(3), bgCol = new Float32Array(3);
var V = { x0: -1, x1: 1, tall: 0 };

var GLSL_BRAID = [
  'precision highp float;',
  'const float TAU = 6.2831853;',
  'uniform vec4 uWeave;',          // k, t, amp, depth
  'uniform vec4 uCord;',           // radius, x0, x1, time
  'uniform vec4 uRun;',            // history slots per unit x, head (0..1), treble, hat
  'uniform sampler2D uHist;',
  'uniform vec3 uCol[5];',
  'float laneTh(float x, float s){ return uWeave.x * x + uWeave.y + s * TAU * 0.2; }',
  'vec3 lane(float x, float th){ return vec3(x, sin(th) * uWeave.z, sin(2.0 * th) * uWeave.w); }',
  'vec3 laneTan(float th){ return vec3(1.0, cos(th) * uWeave.z * uWeave.x, 2.0 * cos(2.0 * th) * uWeave.w * uWeave.x); }',
  // x band energy, y kick, z snare (from the far end), w idle glow
  'vec4 runLight(float x, float s){',
  '  float v = (s + 0.5) * 0.2;',
  '  vec4 h = texture(uHist, vec2(uRun.y - (x - uCord.y) * uRun.x, v));',
  '  h.z = texture(uHist, vec2(uRun.y - (uCord.z - x) * uRun.x, v)).z;',
  '  return h;',
  '}',
  ''
].join('\n');

var GLSL_BRAID_VS = [
  'uniform float uWave[32];',
  'uniform mat4 uVP;',
  'float waveAt(float u){',
  '  float x = clamp(u, 0.0, 1.0) * 31.0; int i = min(int(x), 30); float f = x - float(i);',
  '  float p1 = uWave[i], p2 = uWave[i + 1], p0 = uWave[max(i - 1, 0)], p3 = uWave[min(i + 2, 31)];',
  '  return p1 + 0.5 * f * (p2 - p0 + f * (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3 + f * (3.0 * (p1 - p2) + p3 - p0)));',
  '}',
  'float disp(float x, float s){',
  '  float u = (x - uCord.y) / (uCord.z - uCord.y);',
  '  return 0.2 * (0.7 * waveAt(u) + 0.3 * waveAt(u * 0.86 + s * 0.035)) + 0.014 * sin(x * 1.7 + uCord.w * 0.45);',
  '}',
  'float cordR(vec4 g){ return uCord.x * (1.0 + 0.14 * g.x + 0.22 * g.y + 0.13 * g.z); }',
  ''
].join('\n');

var VS_CORD = ['#version 300 es', GLSL_BRAID, GLSL_BRAID_VS,
  'layout(location = 0) in vec2 aGrid;',     // along 0..1, around 0..1
  'out vec3 vP; out vec3 vL; out vec3 vDir; out vec3 vTan; out vec3 vPar; out vec4 vGlow;',
  'flat out float vS;',
  'void main(){',
  '  float s = float(gl_InstanceID), x = mix(uCord.y, uCord.z, aGrid.x), ph = aGrid.y * TAU;',
  '  float th = laneTh(x, s), d = disp(x, s);',
  '  vec3 c = lane(x, th), t = laneTan(th);',
  '  t.y += (disp(x + 0.01, s) - disp(x - 0.01, s)) * 50.0;',
  '  float stretch = length(t); t /= stretch;',
  '  vec3 n1 = normalize(cross(vec3(0.0, 0.0, 1.0), t)), n2 = cross(t, n1);',
  '  vec3 dir = cos(ph) * n1 + sin(ph) * n2;',
  '  float a = 3.0 * ph + 18.0 * th;',        // one turn of `a` is one ply
  '  vec4 g = runLight(x, s);',
  '  float r = cordR(g) * (0.84 + 0.2 * abs(sin(a * 0.5)));',
  '  vL = c + dir * r;',
  '  vP = vL + vec3(0.0, d, 0.0);',
  '  vDir = dir; vTan = t; vPar = vec3(a, ph, th); vGlow = g; vS = s;',
  '  gl_Position = uVP * vec4(vP, 1.0);',
  '}'
].join('\n');

var FS_CORD = ['#version 300 es', GLSL_BRAID, GLSL_NOISE,
  'uniform vec3 uCam, uKey, uKeyCol, uRim, uRimCol, uAmb;',
  'uniform vec2 uSpot; uniform vec4 uLook;',            // key strength, detail (0 = backdrop copy), gain, bass
  'in vec3 vP; in vec3 vL; in vec3 vDir; in vec3 vTan; in vec3 vPar; in vec4 vGlow;',
  'flat in float vS;',
  'out vec4 o;',
  'void main(){',
  '  vec3 T = normalize(vTan), D = normalize(vDir), E = cross(T, D);',
  '  vec3 Vw = normalize(uCam - vP);',
  '  vec3 base = uCol[int(vS + 0.5)];',
  '  float a = vPar.x, sa = sin(a * 0.5), ca = cos(a * 0.5) * sign(sa);',
  '  float ply = abs(sa);',           // 0 in the groove, 1 on the crown
  // The slope of the rope profile around and along the cord, as a normal.
  '  vec3 N = normalize(D - E * ca * 0.62 - T * ca * 0.6);',
  '  float ao = mix(0.22, 1.0, smoothstep(0.0, 0.75, ply));',
  '  float thread = 0.0, vary = 0.5;',
  '  if (uLook.y > 0.5) {',
  // Yarns inside each ply run nearly along the cord and roll over its crown.
  '    float q = vPar.y * 42.0 + vPar.z * 9.0 + ca * 2.6;',
  '    float w = fwidth(vPar.y * 42.0) + fwidth(vPar.z * 9.0) + fwidth(ply) * 4.0;',
  '    float keep = 1.0 - smoothstep(0.7, 2.4, w);',
  '    thread = sin(q) * keep;',
  '    N = normalize(N + E * cos(q) * 0.34 * keep);',
  '    vec2 cs = vec2(cos(vPar.y), sin(vPar.y));',     // noise on a circle: no seam where the angle wraps
  '    vary = vnoise3(vec3(cs * 6.0, vPar.z * 13.0)) * 0.6 + vnoise3(vec3(cs * 22.0, vPar.z * 5.0)) * 0.4;',
  '    ao *= 0.9 + 0.12 * thread;',
  '  }',
  '  vec3 alb = base * (0.72 + 0.5 * vary);',
  // Neighbouring cords: contact darkening, a cast shadow, and their light.
  '  float shade = 1.0, R = uCord.x; vec3 bounce = vec3(0.0);',
  '  for (int j = 1; j < 5; j++) {',
  '    float s2 = mod(vS + float(j), 5.0), th = laneTh(vL.x, s2);',
  '    vec3 tj = normalize(laneTan(th)), w = vL - lane(vL.x, th);',
  '    w -= tj * dot(w, tj);',
  '    float dl = max(length(w), 1e-3), pr = min(R / dl, 1.1), face = 0.5 - 0.5 * dot(N, w) / dl;',
  '    ao *= 1.0 - 0.72 * min(pr * pr * face * 1.25, 1.0);',
  '    vec3 lp = uKey - tj * dot(uKey, tj); float ll = max(length(lp), 1e-3);',
  '    float side = -dot(w, lp) / ll, miss = sqrt(max(dl * dl - side * side, 0.0));',
  '    shade *= 1.0 - 0.9 * smoothstep(R * 1.35, R * 0.72, miss) * smoothstep(0.2 * R, 1.1 * R, side);',
  '    vec4 g2 = texture(uHist, vec2(uRun.y - (vL.x - uCord.y) * uRun.x, (s2 + 0.5) * 0.2));',
  '    bounce += uCol[int(s2 + 0.5)] * (g2.x * 0.25 + g2.y * 1.3 + g2.w * 0.35) * pr * pr * face;',
  '  }',
  '  float nl = dot(N, uKey), wrap = clamp((nl + 0.08) / 1.08, 0.0, 1.0);',
  '  float nv = clamp(dot(N, Vw), 0.0, 1.0);',
  // Silk: light spreads across the fibres and stays narrow along them.
  '  vec3 F = normalize(T + E * (0.38 + 0.12 * thread));',
  '  vec3 H = normalize(uKey + Vw);',
  '  float fh = dot(F, H), an = sqrt(max(1.0 - fh * fh, 0.0));',
  '  float sheen = pow(an, 22.0) * 0.3 + pow(an, 140.0) * 0.55;',
  '  sheen *= smoothstep(-0.05, 0.7, nl) * (0.55 + 0.6 * vary + 0.35 * thread) * pow(max(dot(N, H), 0.0), 5.0);',
  '  float sp = (vP.x - uCord.y) / (uCord.z - uCord.y) - uSpot.x; float pool = 0.16 + 0.84 * exp(-sp * sp * uSpot.y);',
  '  vec3 lit = uKeyCol * uLook.x * shade * pool;',
  '  vec3 col = alb * (lit * wrap * 1.25 + uAmb * (0.4 + 0.6 * pool) * ao * (0.6 + 0.4 * D.y));',
  '  col += mix(base, vec3(1.0), 0.45) * lit * sheen * ao * 1.5;',
  '  float edge = pow(1.0 - nv, 3.0);',
  '  vec3 Hr = normalize(uRim + Vw); float fr = dot(F, Hr);',
  '  float back = clamp(dot(N, uRim) * 0.8 + 0.2, 0.0, 1.0);',
  '  col += uRimCol * (alb + 0.12) * back * ao * (0.3 + 1.9 * edge);',
  '  col += base * edge * 0.12 * ao;',
  '  col += alb * bounce * 1.5 + bounce * 0.03;',
  // Treble glints: single fibres catching the light.
  '  if (uLook.y > 0.5) {',
  '    vec2 gc = vec2(vPar.y * 6.6845, vPar.z * 11.0); float gl1 = hash21(floor(gc) + vS * 17.0), gf = fract(gc.y); gl1 *= smoothstep(0.0, 0.5, gf) * smoothstep(1.0, 0.5, gf) * 0.12 + 0.88;',
  '    col += mix(base, vec3(1.0), 0.6) * smoothstep(0.86, 1.0, gl1) * smoothstep(0.2, 0.9, ply) * max(thread, 0.0) * uRun.z * shade * wrap * 2.6;',
  '  }',
  // Hold lit cloth under white, so anti-aliased edges stay smooth in HDR.
  '  col *= 1.0 / (1.0 + 0.45 * max(col.r, max(col.g, col.b)));',
  // The glowing thread, laid into every third groove.
  '  float g3 = mod(a / TAU, 3.0); g3 = min(g3, 3.0 - g3);',
  '  float fw = fwidth(a) / TAU; fw = fw > 0.5 ? 0.05 : fw;',
  '  float core = 1.0 - smoothstep(0.085 - fw * 0.5, 0.115 + fw, g3);',
  '  float halo = exp(-g3 * g3 * 14.0);',
  '  float e = 0.3 + vGlow.x * vGlow.x * 1.7 + vGlow.y * 7.5 + vGlow.z * 4.5 + vGlow.w * 1.2;',
  '  float beads = 0.72 + 0.28 * sin(vPar.z * 72.0 + vPar.y * 18.0);',
  '  vec3 ec = mix(base / max(max(base.r, max(base.g, base.b)), 0.05), vec3(1.0), 0.16 + 0.3 * min(vGlow.y + vGlow.z, 1.0));',
  '  col = mix(col, ec * e * 1.7 * beads + base * 0.1 * wrap, core);',
  '  col += ec * alb * e * halo * (1.0 - core) * 1.1;',
  '  o = vec4(col * uLook.z, 1.0);',
  '}'
].join('\n');

// Stray fibres: short curved hairs standing off the cords, seen against light.
var VS_FUZZ = ['#version 300 es', GLSL_BRAID, GLSL_BRAID_VS, GLSL_NOISE,
  'uniform vec3 uRimCol, uKeyCol;',
  'out vec4 vC;',
  'void main(){',
  '  float id = float(gl_InstanceID), s = mod(id, 5.0);',
  '  float j = float((gl_VertexID + 1) / 2) / 7.0;',
  '  vec2 h = hash22(vec2(id, 3.7)), h2 = hash22(vec2(id, 91.3));',
  '  float span = 8.0 * TAU;',
  '  float x = (mod(h.x * span - uWeave.y, span) - span * 0.5) / uWeave.x;',
  '  if (x < uCord.y || x > uCord.z) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vC = vec4(0.0); return; }',
  '  float th = laneTh(x, s);',
  '  vec3 c = lane(x, th), t = normalize(laneTan(th));',
  '  c.y += disp(x, s);',
  '  vec3 n1 = normalize(cross(vec3(0.0, 0.0, 1.0), t)), n2 = cross(t, n1);',
  '  float ph = h.y * TAU + j * (h2.y - 0.5) * 1.5;',
  '  vec3 dir = cos(ph) * n1 + sin(ph) * n2;',
  '  vec4 g = runLight(x, s);',
  '  float len = (0.007 + 0.03 * h2.x * h2.x * h2.x) * (0.8 + 0.7 * uRun.z + 0.5 * g.y);',
  '  float wob = sin(uCord.w * (1.0 + h2.y) + id) * 0.25;',
  '  vec3 p = c + dir * (cordR(g) * 0.96 + len * sin(j * 1.7)) + t * len * (h2.y - 0.5 + wob * 0.4) * 3.0 * j * j;',
  '  p.y -= len * j * j * 0.35;',
  '  vec3 b = uCol[int(s + 0.5)];',
  '  vC = vec4(mix(b, uRimCol, 0.4) * (0.5 + 0.5 * dir.y + uRun.z * 0.9) + b * (g.y * 2.5 + g.x * 0.5 + g.w * 0.5), (1.0 - j * 0.9) * 0.36);',
  '  gl_Position = uVP * vec4(p, 1.0);',
  '}'
].join('\n');
var FS_FUZZ = '#version 300 es\nprecision highp float; in vec4 vC; out vec4 o; void main(){ o = vec4(vC.rgb * vC.a, vC.a); }';

// Lint in the air: small discs, softer and larger away from the focal plane.
var VS_LINT = ['#version 300 es', GLSL_BRAID, GLSL_NOISE,
  'uniform mat4 uVP; uniform vec4 uLint;',   // px per unit at w = 1, camera distance, calm, half height
  'out vec4 vC;',
  'void main(){',
  '  vec3 h = hash33(vec3(float(gl_VertexID), 5.1, 9.7)), h2 = hash33(vec3(float(gl_VertexID), 77.0, 2.3));',
  '  float tm = uCord.w;',
  '  float L = uCord.z - uCord.y + 0.6;',
  '  vec3 p;',
  '  p.x = uCord.y - 0.3 + mod(h.x * L - tm * (0.012 + 0.03 * h2.x), L);',
  '  p.y = (fract(h.y + tm * (0.004 + 0.012 * h2.y)) - 0.5) * 1.5 + 0.03 * sin(tm * 0.5 + h2.z * 30.0);',
  '  p.z = (h.z - 0.5) * 1.9;',
  '  vec4 q = uVP * vec4(p, 1.0);',
  '  float blur = abs(q.w - uLint.y);',
  '  float px = uLint.x / q.w * (0.0035 + 0.022 * blur * (0.5 + h2.z));',
  '  gl_PointSize = clamp(px, 1.5, 60.0);',
  '  float near = exp(-p.y * p.y * 5.0);',
  '  float puff = step(0.55, fract(h2.y * 7.0)) * uRun.w;',
  '  float edge = smoothstep(0.75, 0.5, abs(p.y));',
  '  vC = vec4(uCol[int(mod(float(gl_VertexID), 5.0))] * 0.6 + 0.12, edge * (0.12 + 0.35 * near + 2.2 * puff) * min(1.0, 5.0 / px) * (0.35 + 0.65 * h.z));',
  '  gl_Position = q;',
  '}'
].join('\n');
var FS_LINT = [
  '#version 300 es', 'precision highp float;', 'in vec4 vC; out vec4 o;',
  'void main(){ float r = length(gl_PointCoord * 2.0 - 1.0); float d = smoothstep(1.0, 0.65, r) * (0.75 + 0.35 * r); o = vec4(vC.rgb * vC.a * d, 0.0); }'
].join('\n');

// The studio behind: a pool of light on a dark wall, the plait's soft shadow,
// and two more plaits far out of focus.
var FS_WALL = [
  '#version 300 es', 'precision highp float;',
  'uniform sampler2D uSoft;',
  'uniform vec3 uBg, uPool, uPool2;',
  'uniform vec4 uW;',       // aspect, bass, tall, flash
  'in vec2 vUv; out vec4 o;',
  'void main(){',
  '  vec2 p = (vUv - 0.5) * vec2(uW.x, 1.0) * 2.0; float m = min(uW.x, 1.0); p /= m;',
  '  vec2 q = uW.z > 0.5 ? vec2(-p.y, p.x) : p;',
  '  vec2 a = q - vec2(-0.9, 0.55), b = q - vec2(1.5, -0.3);',
  '  vec3 c = uBg * (0.7 + 0.25 * p.y);',
  '  c += uPool * exp(-dot(a * vec2(0.55, 0.9), a * vec2(0.55, 0.9))) * (0.55 + 0.7 * uW.y + 0.3 * uW.w);',
  '  c += uPool2 * exp(-dot(b * vec2(0.6, 1.0), b * vec2(0.6, 1.0))) * (0.5 + 0.5 * uW.y);',
  '  float sh = q.y + 0.42;',
  '  c *= 1.0 - 0.55 * exp(-sh * sh * 7.0);',
  '  c += texture(uSoft, vUv).rgb;',
  '  o = vec4(c, 1.0);',
  '}'
].join('\n');

// The final pass gets a lens: the two ends of the braid fall out of focus.
var DOF_FINAL = GLSL_POST_FINAL
  .replace('in vec2 vUv;', 'uniform vec4 uDof;\nuniform vec2 uPx;\nin vec2 vUv;\n' + [
    // Multisampling averages light, not what the eye sees, so bright cloth on a
    // dark wall still steps. This smooths along such edges in a display-like space.
    'vec3 eye(vec2 o){ vec3 v = min(texture(uScene, vUv + o * uPx).rgb, vec3(12.0)); return v / (v + 0.3); }',
    'float lum(vec3 v){ return dot(v, vec3(0.3, 0.59, 0.11)); }',
    'vec3 smoothEdge(vec3 c){',
    '  float a = lum(eye(vec2(-0.75, -0.75))), b = lum(eye(vec2(0.75, -0.75))), d = lum(eye(vec2(-0.75, 0.75))), e = lum(eye(vec2(0.75, 0.75)));',
    '  float hi = max(max(a, b), max(d, e)), lo = min(min(a, b), min(d, e));',
    '  if (hi - lo < 0.09) return c;',
    '  vec2 g = vec2((d + e) - (a + b), (a + d) - (b + e));',
    '  g /= max(min(abs(g.x), abs(g.y)) + (a + b + d + e) * 0.03, 0.004);',
    '  g = clamp(g, vec2(-6.0), vec2(6.0));',
    '  vec3 n = (eye(g * -0.1667) + eye(g * 0.1667)) * 0.5, w = n * 0.5 + (eye(g * -0.5) + eye(g * 0.5)) * 0.25;',
    '  float lw = lum(w); if (lw < lo || lw > hi) w = n;',
    '  return 0.3 * w / max(1.0 - w, vec3(0.02));',
    '}'
  ].join('\n'))   // axis xy, focus, strength in px
  .replace("  c += texture(uBloom", [
    '  c = smoothEdge(c);',
    '  float along = dot(q, uDof.xy) - uDof.z;',
    '  float coc = uDof.w * smoothstep(0.2, 0.62, abs(along)) ;',
    '  if (coc > 0.6) {',
    '    vec3 s = c; float ang = grainHash(gl_FragCoord.xy) * 6.283;',
    '    for (int i = 1; i <= 14; i++) {',
    '      float r = sqrt(float(i) / 14.0) * coc, th = ang + float(i) * 2.39996;',
    '      s += min(texture(uScene, vUv + vec2(cos(th), sin(th)) * r * uPx).rgb, vec3(2.5));',
    '    }',
    '    c = s / 15.0;',
    '  }',
    '  c += texture(uBloom'].join('\n'));

function gridMesh(rings, sides) {
  var v = new Float32Array((rings + 1) * (sides + 1) * 2), ix = new Uint16Array(rings * sides * 6), n = 0, i, j;
  for (i = 0; i <= rings; i++) for (j = 0; j <= sides; j++) { v[n++] = i / rings; v[n++] = j / sides; }
  n = 0;
  for (i = 0; i < rings; i++) for (j = 0; j < sides; j++) {
    var a = i * (sides + 1) + j, b = a + sides + 1;
    ix[n++] = a; ix[n++] = b; ix[n++] = a + 1; ix[n++] = a + 1; ix[n++] = b; ix[n++] = b + 1;
  }
  var vao = gl.createVertexArray(); gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, v, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, ix, gl.STATIC_DRAW);
  gl.bindVertexArray(null);
  return { vao: vao, count: ix.length, type: gl.UNSIGNED_SHORT };
}

function buildGL() {
  postInit({ samples: 4, levels: 5 });
  post.fin = glProgram(GLSL_FULLSCREEN_VS, DOF_FINAL, 'final');
  var h = glDataTex(NH, 5, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  return {
    cord: glProgram(VS_CORD, FS_CORD, 'cord'), fuzz: glProgram(VS_FUZZ, FS_FUZZ, 'fuzz'),
    lint: glProgram(VS_LINT, FS_LINT, 'lint'), wall: glProgram(GLSL_FULLSCREEN_VS, FS_WALL, 'wall'),
    fine: gridMesh(620, 24), mid: gridMesh(400, 18), coarse: gridMesh(200, 9), hist: h,
    soft: [rtNew({ depth: true }), rtNew({ small: true }), rtNew({ small: true }), rtNew({ small: true })]
  };
}

function braidUniforms(u, x0, x1) {
  gl.uniform4f(u.uWeave, S.k, S.t, S.amp, S.depth);
  gl.uniform4f(u.uCord, S.rad, x0, x1, S.time);
  gl.uniform4f(u.uRun, S.transit * HRATE / NH / (x1 - x0), (histPos + 0.5 + histAcc) / NH, Math.min(1, envTreb.v * 1.6), Math.min(1, envHat.v));
  gl.uniform1i(u.uHist, 0);
  gl.uniform3fv(u.uCol, cordCol);
  gl.uniform1fv(u.uWave, wavePts);
}

function layout() {
  var asp = glW / glH, tall = asp < 0.9 ? 1 : 0, long = tall ? 1 / asp : asp;
  var hp = lerp(0.37, 0.43, clamp01((long - 1.3) / 1.4));
  var tanv = Math.tan(cam.fov / 2), dist = hp / (tall ? tanv * asp : tanv);
  dist *= 1 - 0.012 * Math.sin(S.time * 0.21) - 0.012 * (S.calm ? 0 : thump.x);
  var yaw = (long > 4 ? 0.1 : 0.16) + 0.03 * Math.sin(S.time * 0.13), pitch = 0.1 + 0.02 * Math.sin(S.time * 0.17);
  camOrbit(cam, -yaw, pitch, dist);
  cam.up[0] = tall ? -1 : 0; cam.up[1] = tall ? 0 : 1;
  camUpdate(cam, asp);
  var th = hp * long / dist, cy = Math.cos(yaw), sy = Math.sin(yaw);
  V.x0 = -dist * th / (cy + sy * th) - 0.2; V.x1 = dist * th / Math.max(0.3, cy - sy * th) + 0.35;
  V.tall = tall; V.dist = dist; V.asp = asp;
  // Lights hang from the camera, so a hanging plait is lit like a lying one.
  var m = cam.view;
  for (var i = 0; i < 3; i++) {
    var r = m[i * 4], up = m[i * 4 + 1], bk = m[i * 4 + 2];
    keyDir[i] = -0.5 * r + 0.78 * up + 0.5 * bk;
    rimDir[i] = 0.5 * r + 0.42 * up - 0.72 * bk;
  }
  v3Normalize(keyDir, keyDir); v3Normalize(rimDir, rimDir);
}

function cordPass(mesh, vp, x0, x1, detail, gain) {
  var u = G.cord.u, bass = Math.min(1, envBass.v);
  gl.useProgram(G.cord.prog);
  glBindTex(0, G.hist);
  braidUniforms(u, x0, x1);
  gl.uniformMatrix4fv(u.uVP, false, vp);
  gl.uniform3fv(u.uCam, cam.eye); gl.uniform3fv(u.uKey, keyDir); gl.uniform3fv(u.uKeyCol, keyCol);
  gl.uniform3fv(u.uRim, rimDir); gl.uniform3fv(u.uRimCol, rimCol);
  colMix(bgCol, colT.accent, colT.accent2, 0.5); colLift(bgCol, 0.15); colMix(bgCol, bgCol, colWhite, 0.25);
  gl.uniform3f(u.uAmb, bgCol[0] * 0.15, bgCol[1] * 0.15, bgCol[2] * 0.15);
  gl.uniform4f(u.uLook, 0.62 + 0.3 * Math.sqrt(Math.min(1, envLevel.v)) + 0.25 * bass, detail, gain, bass);
  gl.uniform2f(u.uSpot, 0.42 + 0.14 * Math.sin(S.time * 0.23), detail ? 8 : 0);
  gl.enable(gl.CULL_FACE);
  glDraw(mesh, 5);
}

function downPass(src, dst, first) {
  rtBind(dst);
  gl.bindTexture(gl.TEXTURE_2D, src.tex);
  gl.uniform2f(post.down.u.uTexel, 1 / src.w, 1 / src.h);
  gl.uniform4f(post.down.u.uPre, 0, 0.001, first ? 1 : 0, 0);
  glDrawFullscreen();
}

function drawGL(f, dt) {
  if (builtGen !== glGen) {
    try { G = buildGL(); builtGen = glGen; colT.k0 = ''; }
    catch (e) { if (gl.isContextLost()) return; glFailed = true; console.error('braids: ' + e.message); return; }
  }
  colTheme(f.theme); buildColours();
  govBegin(gov);
  var lv = gov.level, sc = Math.min(1, 1440 / Math.min(glW, glH)) * gov.scale;
  postSamples(Q_MSAA[lv]);
  postResize(Math.round(glW * sc), Math.round(glH * sc));
  var W = post.scene.w, H = post.scene.h, i, so = G.soft;
  layout();
  gl.bindTexture(gl.TEXTURE_2D, G.hist);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, NH, 5, gl.RGBA, gl.UNSIGNED_BYTE, hist);

  // Two distant plaits, drawn small and blurred away.
  var q = Math.min(1, 270 / Math.min(W, H));
  for (i = 0; i < 4; i++) rtResize(so[i], Math.max(8, W * q / (1 << i)), Math.max(8, H * q / (1 << i)));
  rtBind(so[0]);
  gl.disable(gl.BLEND); gl.depthMask(true); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LESS); gl.cullFace(gl.BACK); gl.frontFace(gl.CCW);
  gl.clearColor(0, 0, 0, 1); gl.clearDepth(1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  for (i = 0; i < 2; i++) {
    m4Rotation(bgM, 0, 0, 1, i ? -0.62 : 0.5);
    m4Translation(bgT, i ? 1.0 : -0.75, i ? 0.05 : 0.1, i ? -2.6 : -1.9);
    m4Mul(bgM, bgT, bgM); m4Mul(bgVP, cam.viewProj, bgM);
    cordPass(G.coarse, bgVP, -2.6, 2.6, 0, i ? 0.22 : 0.34);
  }
  gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.depthMask(false);
  gl.useProgram(post.down.prog); gl.uniform1i(post.down.u.uTex, 0); gl.activeTexture(gl.TEXTURE0);
  downPass(so[0], so[1], 0); downPass(so[1], so[2], 0); downPass(so[2], so[3], 0);
  gl.useProgram(post.up.prog); gl.uniform1i(post.up.u.uTex, 0); gl.uniform2f(post.up.u.uUp, 1.3, 1);
  for (i = 3; i > 1; i--) {
    rtBind(so[i - 1]);
    gl.bindTexture(gl.TEXTURE_2D, so[i].tex);
    gl.uniform2f(post.up.u.uTexel, 1 / so[i].w, 1 / so[i].h);
    glDrawFullscreen();
  }

  postBegin();
  gl.depthMask(true); gl.clear(gl.DEPTH_BUFFER_BIT); gl.depthMask(false);
  var u = G.wall.u, p = 0.05;
  gl.useProgram(G.wall.prog);
  glBindTex(0, so[1].tex); gl.uniform1i(u.uSoft, 0);
  gl.uniform3f(u.uBg, colT.bg[0] + 0.0015, colT.bg[1] + 0.0015, colT.bg[2] + 0.0015);
  gl.uniform3f(u.uPool, colT.accent[0] * p, colT.accent[1] * p, colT.accent[2] * p);
  gl.uniform3f(u.uPool2, rimCol[0] * p, rimCol[1] * p, rimCol[2] * p);
  gl.uniform4f(u.uW, V.asp, Math.min(1, envBass.v), V.tall, S.flash);
  glDrawFullscreen();

  gl.depthMask(true); gl.enable(gl.DEPTH_TEST);
  cordPass(lv < 2 && Math.min(W, H) > 420 ? G.fine : G.mid, cam.viewProj, V.x0, V.x1, 1, 1);
  gl.disable(gl.CULL_FACE); gl.depthMask(false); gl.enable(gl.BLEND);

  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  u = G.fuzz.u; gl.useProgram(G.fuzz.prog); glBindTex(0, G.hist);
  braidUniforms(u, V.x0, V.x1);
  gl.uniformMatrix4fv(u.uVP, false, cam.viewProj);
  gl.uniform3fv(u.uRimCol, rimCol);
  gl.bindVertexArray(glEmptyVao());
  gl.drawArraysInstanced(gl.LINES, 0, 14, Q_FUZZ[lv]);

  gl.blendFunc(gl.ONE, gl.ONE);
  u = G.lint.u; gl.useProgram(G.lint.prog);
  braidUniforms(u, V.x0, V.x1);
  gl.uniformMatrix4fv(u.uVP, false, cam.viewProj);
  gl.uniform4f(u.uLint, H / Math.tan(cam.fov / 2) * 0.5 * (V.tall ? V.asp : 1), V.dist, S.calm, 0);
  gl.drawArrays(gl.POINTS, 0, Math.min(W, H) > 300 ? 260 : 90);

  gl.useProgram(post.fin.prog);
  gl.uniform4f(post.fin.u.uDof, V.tall ? 0 : 1, V.tall ? -1 : 0, -0.04, lv < 3 && Math.min(W, H) > 300 ? Math.min(W, H) * 0.009 : 0);
  gl.uniform2f(post.fin.u.uPx, 1 / W, 1 / H);
  POST.time = S.time;
  postEnd(POST);
  govEnd(gov, dt);
}

// ── Canvas 2D fallback ──────────────────────────────────────────────────────
// Where two lanes cross, one has z > 0 and the other z < 0, always. So drawing
// every z < 0 run first and every z > 0 run second gives a true weave.
var NP = 96;
function css(r, g, b, k, a) {
  var q = function (v) { v = clamp01(v * k); return Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055)); };
  return 'rgba(' + q(r) + ',' + q(g) + ',' + q(b) + ',' + a + ')';
}
var css2 = { body: ['', '', '', '', ''], lite: ['', '', '', '', ''], glow: ['', '', '', '', ''], wall: '', edge: '', dark: 'rgba(0,0,0,0.42)' };
function buildCss() {
  for (var s = 0; s < 5; s++) {
    var r = cordCol[s * 3], g = cordCol[s * 3 + 1], b = cordCol[s * 3 + 2];
    css2.body[s] = css(r, g, b, 0.6, 1); css2.lite[s] = css(r + 0.08, g + 0.08, b + 0.08, 1.3, 0.8);
    css2.glow[s] = css(r + 0.3, g + 0.3, b + 0.3, 1.5, 1);
  }
  css2.wall = css(colT.accent[0], colT.accent[1], colT.accent[2], 0.09, 1);
  css2.edge = css(colT.bg[0], colT.bg[1], colT.bg[2], 0.6, 1);
}
function draw2d(f, dt) {
  var ctx = fallbackCtx(f); if (!ctx) return;
  var w = f.size.width, h = f.size.height; if (!(w > 0 && h > 0)) return;
  colTheme(f.theme);
  if (colT.changed || !css2.wall) { buildColours(); buildCss(); }
  var tall = w / h < 0.9, L = tall ? h : w, H = tall ? w : h, unit = H * 1.18, len = L / unit, x0 = -len / 2;
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = css2.edge; ctx.fillRect(0, 0, w, h);
  var gr = ctx.createLinearGradient(0, 0, tall ? w : 0, tall ? 0 : h);
  if (gr && gr.addColorStop) { gr.addColorStop(0, css2.wall); gr.addColorStop(1, css2.edge); ctx.fillStyle = gr; ctx.fillRect(0, 0, w, h); }
  ctx.lineJoin = 'round';
  // Shadows of a pass go down before its cords, so they only fall on what is behind.
  for (var pass = 0; pass < 2; pass++) for (var cast = 1; cast >= 0; cast--) for (var s = 0; s < 5; s++) {
    var i = 0;
    while (i <= NP) {
      var a = S.k * (x0 + len * i / NP) + S.t + s * TAU / 5;
      if ((Math.sin(2 * a) >= 0) !== (pass === 1)) { i++; continue; }
      var from = i > 0 ? i - 1 : 0;
      while (i <= NP && (Math.sin(2 * (S.k * (x0 + len * i / NP) + S.t + s * TAU / 5)) >= 0) === (pass === 1)) i++;
      var to = Math.min(NP, i), mid = (from + to) / 2 / NP;
      var glow = histAt(s, mid * S.transit, 0) * 0.5 + histAt(s, mid * S.transit, 1) + histAt(s, mid * S.transit, 3) * 0.4;
      var r = S.rad * unit * (1 + 0.15 * glow);
      for (var layer = cast ? 0 : 1; layer < (cast ? 1 : 4); layer++) {
        var off = layer === 2 ? -r * 0.42 : layer === 3 ? r * 0.1 : 0;
        ctx.beginPath();
        for (var p = from; p <= to; p++) {
          var u = p / NP, x = x0 + len * u, th = S.k * x + S.t + s * TAU / 5;
          var y = -(Math.sin(th) * S.amp + dispAt(u, x, s)) * unit + off + H / 2;
          if (p === from) { if (tall) ctx.moveTo(y, u * L); else ctx.moveTo(u * L, y); }
          else if (tall) ctx.lineTo(y, u * L); else ctx.lineTo(u * L, y);
        }
        ctx.lineCap = 'butt';
        ctx.strokeStyle = layer === 0 ? css2.dark : layer === 1 ? css2.body[s] : layer === 2 ? css2.lite[s] : css2.glow[s];
        ctx.lineWidth = layer === 0 ? r * 2.35 : layer === 1 ? r * 2 : layer === 2 ? r * 0.5 : r * 0.22;
        ctx.globalAlpha = layer === 3 ? clamp01(0.12 + glow) : layer === 2 ? 0.7 : 1;
        ctx.stroke();
      }
    }
  }
  ctx.globalAlpha = 1;
}

viz.on('frame', function (f) {
  if (!f || !f.size) return;
  var dt = f.dt; if (!(dt > 0)) dt = 0.016; else if (dt > 0.25) dt = 0.25;
  stepAudio(f, dt);
  if (gl && !glFailed) { if (glFrame()) drawGL(f, dt); if (!glFailed) return; }
  draw2d(f, dt);
});
