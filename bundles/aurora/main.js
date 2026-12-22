// Aurora — a snowy valley at night under three curtains of northern light.
//
// Real geometry: a polar terrain mesh with a lake, branch-by-branch spruces, a
// cabin, and three curling ribbons for the curtains. The sky is drawn twice,
// once upside down and small: that picture is both the lake's reflection and
// the light that falls on the snow, so the land follows the aurora exactly.
//   bass   near curtain (bins 0-22)     mids  middle curtain (22-42)
//   treble far curtain (50-63)          kick  lifts the curtains, sends a pulse along the near one
//   snare  rays flicker (middle)        hat   stars and snow crystals glint
//   level  overall brightness, so how lit the valley is
// Blocks between KIT markers come from docs/viz-kit/kit.js.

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
// Audio and motion state (shared by the WebGL scene and the 2D fallback)
// ════════════════════════════════════════════════════════════════════════════
// Three curtains, each owned by one part of the music:
//   0 near  bass    bins 0..22     the large low curtain
//   1 mid   mids    bins 22..42    the middle curtain, second colour
//   2 far   treble  bins 50..63    the high, finely rippled curtain
var BIN0 = [0, 22, 50], BIN1 = [22, 42, 63];
var envB = envNew(0.05, 0.38), envM = envNew(0.07, 0.45), envT = envNew(0.04, 0.28);
var envL = envNew(0.18, 1.1);
var beatK = beatNew(0.26), beatS = beatNew(0.26), beatH = beatNew(0.14, 0.07);
var liftS = springNew(1.5, 0.5);
var energy = new Float32Array(3);         // 0..1 per curtain
var phase = [2.1, 0.4, 4.4];              // slow folding, radians
var ripPh = [0, 1.3, 2.6];                // fast ripple
var rayPh = [0, 9.1, 17.7];               // striation drift
var mean = new Float32Array(3);           // average of each curtain's own bins
var pulseAge = [9, 9], pulseAmp = [0, 0], pulseDir = [1, -1], pulseNext = 0;
var T = 0, drive = 0, calm = false;
var glow = new Float32Array(3);           // brightness of each curtain

// Opens up the quiet end, so a soft passage already moves the sky.
function open01(x) { return !(x > 0) ? 0 : x >= 1 ? 1 : Math.pow(x, 0.72); }

function stepAudio(f, dt) {
  var b = f.bands || ZERO_BANDS, o = f.onset || ZERO_BANDS, i, k;
  calm = !!f.reducedMotion;
  envStep(envB, open01((b.bass || 0) * 1.6), dt);
  envStep(envM, open01((b.mid || 0) * 1.7), dt);
  envStep(envT, open01((b.treble || 0) * 2.0), dt);
  envStep(envL, open01((f.level || 0) * 1.6), dt);
  energy[0] = envB.v; energy[1] = envM.v; energy[2] = envT.v;
  drive = envL.v;
  if (beatStep(beatK, o.kick || 0, dt, calm ? 0.5 : 0.24)) {
    springKick(liftS, beatK.strength * (calm ? 0.1 : 0.34));
    if (!calm) {
      pulseAge[pulseNext] = 0; pulseAmp[pulseNext] = 0.5 + beatK.strength;
      pulseNext = 1 - pulseNext;
    }
  }
  beatStep(beatS, o.snare || 0, dt, 0.15);
  beatStep(beatH, o.hat || 0, dt, 0.12);
  springStep(liftS, 0, dt);
  audSpectrum(f, dt, 0.035, 0.24);
  for (k = 0; k < 3; k++) {
    var s = 0;
    for (i = BIN0[k]; i <= BIN1[k]; i++) s += audSpec[i];
    mean[k] = s / (BIN1[k] - BIN0[k] + 1);
  }
  for (i = 0; i < 2; i++) pulseAge[i] = Math.min(9, pulseAge[i] + dt);
  var slow = calm ? 0.45 : 1;
  phase[0] += dt * slow * (0.075 + 0.16 * energy[0]);
  phase[1] += dt * slow * (0.095 + 0.20 * energy[1]);
  phase[2] += dt * slow * (0.110 + 0.24 * energy[2]);
  for (k = 0; k < 3; k++) {
    ripPh[k] += dt * slow * (0.5 + (1.6 + k * 0.6) * energy[k]);
    rayPh[k] += dt * slow * (0.55 + (2.0 + k) * energy[k]);
  }
  glow[0] = 0.125 + 0.24 * drive + 0.46 * energy[0] + (calm ? 0.08 : 0.24) * beatK.pulse;
  glow[1] = 0.085 + 0.18 * drive + 0.46 * energy[1] + (calm ? 0 : 0.14) * beatS.pulse;
  glow[2] = 0.055 + 0.12 * drive + 0.55 * energy[2];
  for (k = 0; k < 3; k++) if (glow[k] > 0.5) glow[k] = 0.5 + (glow[k] - 0.5) * 0.5;
  T += dt;
}
var ZERO_BANDS = { bass: 0, mid: 0, treble: 0, kick: 0, snare: 0, hat: 0 };

// ── Colours ─────────────────────────────────────────────────────────────────
// Everything comes from the theme. Curtain colours are normalised to the same
// brightness so a dark album still makes light; a near-grey one gets a slight
// cool/warm split so the curtains can still be told apart.
var C = {
  a: new Float32Array(3), b: new Float32Array(3), aTop: new Float32Array(3), bTop: new Float32Array(3),
  cBody: new Float32Array(3), cTop: new Float32Array(3), aLow: new Float32Array(3), bLow: new Float32Array(3), cLow: new Float32Array(3),
  night: new Float32Array(3), lamp: new Float32Array(3), l1: new Float32Array(3), l2: new Float32Array(3), fog: new Float32Array(3)
};
var COOL = [0.55, 1.0, 0.86], WARM = [0.98, 0.72, 1.0];
function vividish(o, src, luma, tint) {
  var mx = Math.max(src[0], src[1], src[2]), mn = Math.min(src[0], src[1], src[2]);
  var sat = mx > 1e-4 ? (mx - mn) / mx : 0, grey = 1 - smooth01(sat / 0.35);
  colSat(o, src, 1.45 + 0.9 * (1 - smooth01(sat / 0.75)));
  var l = Math.max(colLuma(o), 1e-3), tl = colLuma(tint);
  for (var i = 0; i < 3; i++) o[i] = lerp(o[i] / l, tint[i] / tl, grey * 0.5) * luma;
  mx = Math.max(o[0], o[1], o[2]);
  if (mx > 1.15) { l = 1.15 / mx; o[0] *= l; o[1] *= l; o[2] *= l; }
  return o;
}
var colReady = false;
function stepColours() {
  if (colT.changed || !colReady) {
    colReady = true;
    vividish(C.a, colT.accent, 0.5, COOL);
    vividish(C.b, colT.accent2, 0.4, WARM);
    colMix(C.aTop, C.a, C.b, 0.75);
    vividish(C.bTop, colT.contrast, 0.34, WARM); colMix(C.bTop, C.bTop, C.a, 0.22);
    colMix(C.cBody, C.a, C.b, 0.32);
    vividish(C.cTop, colT.support, 0.36, WARM); colMix(C.cTop, C.cTop, C.b, 0.5);
    colMix(C.aLow, C.a, colWhite, 0.42); colMix(C.bLow, C.b, colWhite, 0.35); colMix(C.cLow, C.cBody, colWhite, 0.3);
    colSat(C.night, C.a, 0.32); var l = 0.011 / Math.max(colLuma(C.night), 1e-3);
    C.night[0] *= l * 0.8; C.night[1] *= l * 0.92; C.night[2] *= l * 1.12; C.night[2] += 0.0045;
    colSat(C.lamp, colT.highlight, 1.35); colLift(C.lamp, 0.4);
  }
  // Light the curtains throw on the land.
  var g0 = glow[0] * 0.72, g2 = glow[2] * 0.25;
  for (var i = 0; i < 3; i++) {
    C.l1[i] = C.a[i] * g0 + C.cBody[i] * g2;
    C.l2[i] = C.b[i] * glow[1] * 0.72;
    C.fog[i] = C.night[i] * 1.25 + (C.l1[i] + C.l2[i]) * 0.03;
  }
}

// ════════════════════════════════════════════════════════════════════════════
// The land, computed once on the CPU. Units are roughly metres / 3. The camera
// stands at the origin, 3.2 above the lake (y = 0), looking down -z.
// ════════════════════════════════════════════════════════════════════════════
var EYE_Y = 3.2;
function jhash(x, y) {
  var h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
function jnoise(x, y) {
  var i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j;
  u = u * u * u * (u * (u * 6 - 15) + 10); v = v * v * v * (v * (v * 6 - 15) + 10);
  var a = jhash(i, j), b = jhash(i + 1, j), c = jhash(i, j + 1), d = jhash(i + 1, j + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
// Distance-like value to the shore: negative on the lake.
function lakeSd(x, z) {
  var dx = (x - 3) / 47, dz = (z + 46) / 33, r = Math.sqrt(dx * dx + dz * dz);
  return (r - 1) * 32 + (jnoise(x * 0.09 + 5, z * 0.09) - 0.5) * 11 + (jnoise(x * 0.31, z * 0.31 + 9) - 0.5) * 2.6;
}
// Mountains are placed by hand: [bearing, distance, height, spread]. Each is a
// cone whose flanks are cut by ridged noise, so it has real faces and gullies.
var PEAKS = [
  [-1.12, 150, 52, 62], [-0.86, 165, 47, 58], [-0.66, 150, 34, 42], [-0.50, 190, 47, 54], [-0.33, 178, 27, 40], [-0.20, 215, 43, 54],
  [-0.05, 200, 25, 40], [0.10, 225, 47, 60], [0.22, 185, 22, 34], [0.34, 200, 38, 48], [0.50, 170, 33, 42], [0.64, 195, 54, 58],
  [0.84, 160, 42, 52], [1.08, 165, 56, 64]
];
for (var pk = 0; pk < PEAKS.length; pk++) { var pq = PEAKS[pk], pa = pq[0], pr = pq[1]; pq[0] = Math.sin(pa) * pr; pq[1] = -Math.cos(pa) * pr; }
function mountains(x, z, r) {
  var wx = x + 9 * (jnoise(x * 0.045, z * 0.045 + 40) - 0.5), wz = z + 9 * (jnoise(x * 0.045 + 70, z * 0.045) - 0.5);
  var amp = 0.5, fr = 1 / 30, s = 0, w = 1, o, n;
  for (o = 0; o < 5; o++) {
    n = 1 - Math.abs(2 * jnoise(wx * fr + o * 17.3, wz * fr - o * 9.1) - 1);
    n *= n; s += n * amp * w; w = Math.min(1, 0.3 + n); amp *= 0.5; fr *= 2.1;
  }
  var best = 0, second = 0;
  for (o = 0; o < PEAKS.length; o++) {
    var p = PEAKS[o], dx = wx - p[0], dz = wz - p[1], d = Math.sqrt(dx * dx + dz * dz) / p[3];
    if (d > 1.2) continue;
    // Buttresses radiate from the summit.
    var a = Math.atan2(dz, dx), but = Math.abs(jnoise(a * 2.2 + o * 7, d * 1.4 + o) * 2 - 1);
    var v = 1.06 - d * (0.86 + 0.42 * but);
    v = v <= 0 ? 0 : p[2] * (0.35 * v + 0.65 * v * Math.sqrt(v));
    if (v > best) { second = best; best = v; } else if (v > second) second = v;
  }
  var base = best + second * 0.12;
  return smooth01((r - 78) / 40) * (base * (0.72 + 0.42 * s) + s * 7);
}
function landH(x, z) {
  var sd = lakeSd(x, z), r = Math.sqrt(x * x + z * z), h;
  if (sd < 0) h = Math.max(sd * 0.09, -1.2);
  else h = 0.9 * (1 - Math.exp(-sd * 0.22)) + sd * 0.018 * (0.4 + jnoise(x * 0.05, z * 0.05));
  h += smooth01(sd / 6) * (jnoise(x * 0.12 + 3, z * 0.12) - 0.5) * 1.5;
  h = lerp(Math.min(h, 0.55 + 0.12 * h), h, smooth01((r - 14) / 14));
  if (r > 78) h += mountains(x, z, r);
  return h;
}

// A polar grid around the camera: triangles stay about the same size on screen
// from the bank at our feet to the far ridge. Rings are indexed far to near, so
// the reflection pass can draw it without a depth buffer.
function buildLand() {
  var NA = 460, NR = 124, R0 = 5, R1 = 270, A = 1.22;
  var n = (NA + 1) * (NR + 1), pos = new Float32Array(n * 3), nrm = new Float32Array(n * 3), i, j, k = 0;
  for (j = 0; j <= NR; j++) {
    var r = R0 * Math.pow(R1 / R0, j / NR), e = Math.max(0.12, r * 0.012);
    for (i = 0; i <= NA; i++, k += 3) {
      var a = -A + 2 * A * i / NA, x = Math.sin(a) * r, z = -Math.cos(a) * r;
      var h = landH(x, z), hx = landH(x + e, z) - h, hz = landH(x, z + e) - h;
      if (j === NR) h = -30;
      pos[k] = x; pos[k + 1] = h; pos[k + 2] = z;
      var l = 1 / Math.sqrt(hx * hx + hz * hz + e * e);
      nrm[k] = -hx * l; nrm[k + 1] = e * l; nrm[k + 2] = -hz * l;
    }
  }
  function index(step) {
    var out = new Uint32Array((NA / step) * (NR / step) * 6), q = 0;
    for (var jj = NR - step; jj >= 0; jj -= step) for (var ii = 0; ii < NA; ii += step) {
      var p = jj * (NA + 1) + ii, u = p + step * (NA + 1);
      out[q++] = p; out[q++] = p + step; out[q++] = u; out[q++] = u; out[q++] = p + step; out[q++] = u + step;
    }
    return out;
  }
  var full = glMesh({ pos: pos, nrm: nrm, idx: index(1) });
  var coarse = glMesh({ pos: pos, nrm: nrm, idx: index(2) });
  return { full: full, coarse: coarse };
}

// Tiny triangle collector for the props. uv = (snow, inner shade).
function soupNew() { return { p: [], n: [], t: [] }; }
function soupTri(s, a, b, c, n, ta, tb, tc) {
  s.p.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  for (var i = 0; i < 3; i++) s.n.push(n[0], n[1], n[2]);
  s.t.push(ta[0], ta[1], tb[0], tb[1], tc[0], tc[1]);
}
function soupMesh(s) { return glMesh({ pos: new Float32Array(s.p), nrm: new Float32Array(s.n), uv: new Float32Array(s.t) }); }

// A spruce with real branches: whorls of drooping boughs, each a rib with
// side twigs. One unit tall.
function buildSpruce(seed) {
  var s = soupNew(), W = 24, rnd = function (i, j) { return jhash(i * 7 + seed * 131, j * 13 + 5); };
  var i, j, k;
  for (i = 0; i < 5; i++) {
    var a0 = i / 5 * 6.2832, a1 = (i + 1) / 5 * 6.2832, nn = [Math.cos(a0 + 0.6), 0, Math.sin(a0 + 0.6)];
    soupTri(s, [Math.cos(a0) * 0.016, -0.04, Math.sin(a0) * 0.016], [0, 0.97, 0], [Math.cos(a1) * 0.016, -0.04, Math.sin(a1) * 0.016], nn, [0, 0.4], [0, 0.4], [0, 0.4]);
  }
  for (i = 0; i < W; i++) {
    var t = (i + 0.3) / W, y = 0.07 + 0.9 * t, R = (0.235 * Math.pow(1 - t, 0.82) + 0.012) * (0.86 + 0.28 * rnd(i, 1));
    var nb = Math.round(9 - 4 * t);
    for (j = 0; j < nb; j++) {
      var az = (j + 0.7 * rnd(i, j + 20)) / nb * 6.2832 + i * 2.4, L = R * (0.72 + 0.42 * rnd(i, j + 40));
      var ca = Math.cos(az), sa = Math.sin(az), droop = 0.42 + 0.25 * rnd(i, j + 60) - 0.35 * t, sn = rnd(i, j + 80);
      var rib = function (f) { return [ca * L * f, y - L * droop * (f * 1.5 - 0.62 * f * f), sa * L * f]; };
      var nrmB = [ca * 0.55, 0.8, sa * 0.55], TW = i > 18 ? 3 : 5;
      for (k = 0; k < TW; k++) {
        var f0 = 0.16 + 0.8 * k / TW, f1 = f0 + 0.22, p0 = rib(f0), p1 = rib(Math.min(f1, 1.04));
        var ln = L * (0.44 - 0.3 * f0) * (0.8 + 0.5 * rnd(i * 31 + j, k)), side;
        for (side = -1; side <= 1; side += 2) {
          var pf = rib(f0 + 0.2), tip = [pf[0] - sa * ln * side, pf[1] - ln * 0.36, pf[2] + ca * ln * side];
          soupTri(s, p0, p1, tip, [nrmB[0] - sa * side * 0.4, 0.75, nrmB[2] + ca * side * 0.4], [sn, f0], [sn, f1], [sn * 0.4, 1]);
        }
      }
      var e0 = rib(0.62), e1 = rib(1.16), w = L * 0.09;
      soupTri(s, [e0[0] - sa * w, e0[1], e0[2] + ca * w], [e0[0] + sa * w, e0[1], e0[2] - ca * w], e1, nrmB, [sn, 0.7], [sn, 0.7], [sn, 1]);
    }
  }
  return soupMesh(s);
}
// The same tree seen from far away: four ragged skirts.
function buildFarSpruce() {
  var s = soupNew(), N = 7;
  for (var i = 0; i < 4; i++) {
    var y = 0.08 + i * 0.2, R = 0.2 - i * 0.038, top = [0, y + 0.4 - i * 0.02, 0];
    for (var j = 0; j < N * 2; j++) {
      var a = (j / (N * 2)) * 6.2832 + i, b = ((j + 1) / (N * 2)) * 6.2832 + i;
      var ra = R * (j & 1 ? 0.62 : 1), rb = R * (j & 1 ? 1 : 0.62), m = (a + b) / 2;
      soupTri(s, [Math.cos(a) * ra, y - (j & 1 ? 0 : 0.03), Math.sin(a) * ra], top, [Math.cos(b) * rb, y - (j & 1 ? 0.03 : 0), Math.sin(b) * rb],
        [Math.cos(m) * 0.8, 0.6, Math.sin(m) * 0.8], [0.5, 1], [0.9, 0.5], [0.5, 1]);
    }
  }
  return soupMesh(s);
}
// A small cabin on the far shore, for scale. uv.y > 1.5 marks a lit window.
function buildCabin() {
  var s = soupNew(), W = 1.5, D = 1.1, H = 1.15, P = 1.05, o = 0.28;
  function quad(a, b, c, d, n, uv) { soupTri(s, a, b, c, n, uv, uv, uv); soupTri(s, a, c, d, n, uv, uv, uv); }
  var wall = [0, 0.6], snow = [1, 1], lit = [0, 2];
  quad([-W, -0.6, D], [W, -0.6, D], [W, H, D], [-W, H, D], [0, 0, 1], wall);
  quad([-W, -0.6, -D], [-W, -0.6, D], [-W, H, D], [-W, H, -D], [-1, 0, 0], wall);
  quad([W, -0.6, D], [W, -0.6, -D], [W, H, -D], [W, H, D], [1, 0, 0], wall);
  soupTri(s, [-W, H, D], [-W, H, -D], [-W, H + P, 0], [-1, 0, 0], wall, wall, wall);
  soupTri(s, [W, H, D], [W, H, -D], [W, H + P, 0], [1, 0, 0], wall, wall, wall);
  var e = [-W - o, H + P + 0.12, 0], g = [W + o, H + P + 0.12, 0];
  quad([-W - o, H - 0.2, D + o], [W + o, H - 0.2, D + o], g, e, [0, 0.72, 0.7], snow);
  quad([W + o, H - 0.2, -D - o], [-W - o, H - 0.2, -D - o], e, g, [0, 0.72, -0.7], snow);
  quad([0.7, H + 0.4, -0.3], [1.05, H + 0.4, -0.3], [1.05, H + P + 0.65, -0.3], [0.7, H + P + 0.65, -0.3], [0, 0, 1], wall);
  quad([-1.05, 0.28, D + 0.02], [-0.45, 0.28, D + 0.02], [-0.45, 0.85, D + 0.02], [-1.05, 0.85, D + 0.02], [0, 0, 1], lit);
  quad([0.5, 0.28, D + 0.02], [1.1, 0.28, D + 0.02], [1.1, 0.85, D + 0.02], [0.5, 0.85, D + 0.02], [0, 0, 1], lit);
  quad([-W - 0.02, 0.28, -0.3], [-W - 0.02, 0.28, 0.3], [-W - 0.02, 0.85, 0.3], [-W - 0.02, 0.85, -0.3], [-1, 0, 0], lit);
  return soupMesh(s);
}
var CABIN = [21, 0, -80, 1.25];

function buildForest() {
  var out = [], tries = 0;
  while (out.length < 620 * 7 && tries < 12000) {
    tries++;
    var a = (jhash(tries, 1) * 2 - 1) * 1.05, r = 50 + 68 * Math.sqrt(jhash(tries, 2));
    var x = Math.sin(a) * r, z = -Math.cos(a) * r, sd = lakeSd(x, z);
    if (sd < 1.2 || jnoise(x * 0.07 + 11, z * 0.07) < 0.4 + 0.012 * sd) continue;
    if (Math.abs(x - CABIN[0]) < 4.5 && z > CABIN[2] - 3) continue;
    var hgt = 1.7 + 4.6 * Math.pow(jhash(tries, 3), 1.7);
    out.push(x, landH(x, z) - 0.15, z, hgt, jhash(tries, 4) * 6.28, 0.75 + 0.45 * jhash(tries, 5), jhash(tries, 6));
  }
  return new Float32Array(out);
}

// Framing pines, placed relative to the tile: [side position (1 = tile edge),
// distance, height as a share of the sky, model]. Re-seated when the shape changes.
var NEAR = [
  [-0.97, 15, 0.80, 0], [-0.80, 19, 0.52, 1], [-1.10, 22, 0.98, 1], [-0.70, 27, 0.34, 0], [-0.89, 31, 0.44, 1],
  [0.99, 16, 0.70, 1], [0.86, 21, 0.45, 0], [1.10, 20, 0.92, 0], [0.76, 30, 0.30, 1], [0.94, 28, 0.55, 0]
];
var nearData = [new Float32Array(NEAR.length * 7), new Float32Array(NEAR.length * 7)], nearCount = [0, 0], nearAspect = -1;
function seatPines(L) {
  if (Math.abs(nearAspect - L.aspect) < 0.01 && nearGen === glGen) return;
  nearAspect = L.aspect; nearGen = glGen; nearCount[0] = nearCount[1] = 0;
  for (var i = 0; i < NEAR.length; i++) {
    var p = NEAR[i], m = p[3], d = nearData[m], k = nearCount[m]++ * 7, x = p[0] * p[1] * L.tanH, z = -p[1];
    var y = Math.max(0.1, landH(x, z)), hgt = p[2] * p[1] * L.sky * L.pine + EYE_Y - y;
    d[k] = x; d[k + 1] = y - 0.1; d[k + 2] = z; d[k + 3] = hgt; d[k + 4] = i * 1.7; d[k + 5] = L.pineW; d[k + 6] = jhash(i, 77);
  }
  for (m = 0; m < 2; m++) { gl.bindBuffer(gl.ARRAY_BUFFER, G.spruce[m].inst); gl.bufferSubData(gl.ARRAY_BUFFER, 0, nearData[m]); }
}
var nearGen = -1;

function buildStars() {
  var N = 3600, d = new Float32Array(N * 5), i, k = 0;
  for (i = 0; i < N; i++, k += 5) {
    var az = (jhash(i, 11) * 2 - 1) * 1.35, el;
    if (i % 3 === 0) el = 0.36 + az * 0.34 + (jhash(i, 12) + jhash(i, 13) + jhash(i, 14) - 1.5) * 0.24;    // the milky way
    else el = Math.asin(jhash(i, 12) * 0.97);
    d[k] = Math.sin(az) * Math.cos(el); d[k + 1] = Math.sin(el); d[k + 2] = -Math.cos(az) * Math.cos(el);
    var m = jhash(i, 15); d[k + 3] = Math.pow(m, i % 3 === 0 ? 60 : 26); d[k + 4] = jhash(i, 16);
  }
  var vao = gl.createVertexArray(), b = gl.createBuffer();
  gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, d, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0);
  gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, 12);
  gl.bindVertexArray(null);
  return { vao: vao, count: N };
}

// Tiling noise: R white noise, G soft fbm, B ridged fbm, A second fbm.
function buildNoise() {
  var N = 256, px = new Uint8Array(N * N * 4), x, y, o;
  function tn(u, v, P, s) {
    var i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j, i1 = (i + 1) % P, j1 = (j + 1) % P;
    a = a * a * (3 - 2 * a); b = b * b * (3 - 2 * b); i %= P; j %= P;
    return lerp(lerp(jhash(i + s, j), jhash(i1 + s, j), a), lerp(jhash(i + s, j1), jhash(i1 + s, j1), a), b);
  }
  for (y = 0; y < N; y++) for (x = 0; x < N; x++) {
    var f = 0, r = 0, g = 0, am = 0.5, P = 4;
    for (o = 0; o < 5; o++) {
      var u = x / N * P, v = y / N * P;
      f += am * tn(u, v, P, 1000 * o); g += am * tn(u, v, P, 1000 * o + 500);
      var q = 1 - Math.abs(2 * tn(u, v, P, 1000 * o + 9000) - 1); r += am * q * q; am *= 0.5; P *= 2;
    }
    o = (y * N + x) * 4;
    px[o] = jhash(x, y + 333) * 255; px[o + 1] = f * 262; px[o + 2] = Math.min(255, r * 262); px[o + 3] = g * 262;
  }
  var t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, N, N, 0, gl.RGBA, gl.UNSIGNED_BYTE, px);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  return t;
}

// ════════════════════════════════════════════════════════════════════════════
// Shaders
// ════════════════════════════════════════════════════════════════════════════
// A curtain is a ribbon hanging from a path that curls like smoke seen from
// below. uFlip = 1 for the sky, negative for its mirror image in the lake.
var VS_CURTAIN = [
  '#version 300 es',
  'precision highp float;',
  'uniform mat4 uVP; uniform vec3 uEye; uniform float uFlip;',
  'uniform vec4 uPath;',     // half width, distance, curl radius, ripple size
  'uniform vec4 uPh;',       // fold phase, ripple phase, seed, curl count
  'uniform vec4 uAlt;',      // edge altitude, height, spectrum lift, spectrum stretch
  'uniform vec3 uBin;',      // first bin, span (0..1), mean
  'uniform vec4 uPulse;',    // position, size, position, size
  'uniform float uShim;',
  GLSL_AUDIO,
  'layout(location = 0) in vec3 aPos;',      // s (-1..1), v (0..1)
  'out float vS; out float vV; out float vEdge; out float vLoud; out float vPulse; out float vDepth;',
  'vec2 path(float s){',
  '  float q = s * 3.14159;',
  '  float r = uPath.z * (0.62 + 0.38 * sin(q * 1.3 + uPh.x * 0.7 + uPh.z));',
  '  float a = q * uPh.w + uPh.x + 0.8 * sin(q * 1.7 - uPh.x * 0.6 + uPh.z);',
  '  float x = uPath.x * s + r * sin(a);',
  '  float z = -uPath.y * (1.0 + 0.36 * sin(q * 0.85 + uPh.z * 2.3 + uPh.x * 0.4)) + r * 1.35 * cos(a);',
  '  z += uPath.w * (sin(q * 11.0 + uPh.y) + 0.6 * sin(q * 19.0 - uPh.y * 1.3 + 2.0));',
  '  x += uPath.w * 0.7 * sin(q * 14.0 - uPh.y * 0.8);',
  '  return vec2(x, min(z, -0.36 * uPath.y));',
  '}',
  'void main(){',
  '  float s = aPos.x, v = aPos.y;',
  '  vec2 p = path(s), d = path(s + 0.004) - path(s - 0.004);',
  // Smoothed spectrum along the ribbon: a loud note is a bulge in one place.
  '  float b = uBin.x + (s * 0.5 + 0.5) * uBin.y, w = uBin.y * 0.07;',
  '  float e = spec(b) * 0.4 + (spec(b - w) + spec(b + w)) * 0.22 + (spec(b - 2.0 * w) + spec(b + 2.0 * w)) * 0.08;',
  '  float bump = e - uBin.z;',
  '  vec2 pd = (vec2(s) - uPulse.xz) * 5.5; pd = uPulse.yw * exp(-pd * pd);',
  '  float pulse = pd.x + pd.y;',
  '  float y0 = uAlt.x + uAlt.z * bump + uAlt.y * 0.07 * pulse + uShim * wave(s * 0.5 + 0.5);',
  '  float hh = uAlt.y * (1.0 + uAlt.w * bump + 0.3 * pulse);',
  '  vec3 P = vec3(p.x + v * hh * (0.13 + 0.07 * sin(s * 5.0 + uPh.x)), y0 + v * hh, p.y + v * hh * 0.1);',
  '  vec2 n = normalize(vec2(-d.y, d.x) + 1e-5), look = normalize(p - uEye.xz);',
  '  float nv = abs(dot(n, look)); vEdge = 1.55 / (nv + 0.3) * (0.03 + 0.97 * smoothstep(0.0, 0.92, nv));',      // seen at a slant, a sheet is a deeper column of light; the turn itself fades out
  '  vS = s; vV = v; vLoud = clamp(0.5 + 2.2 * bump + e * 0.35, 0.0, 1.6); vPulse = pulse; vDepth = -p.y / uPath.y;',
  '  gl_Position = uVP * vec4(P.x, P.y * uFlip, P.z, 1.0);',
  '  gl_Position.z = gl_Position.w * 0.9998;',                    // always behind the mountains
  '}'
].join('\n');
var FS_CURTAIN = [
  '#version 300 es',
  'precision highp float;',
  'uniform sampler2D uNoise;',
  'uniform vec3 uLow, uBody, uTop;',
  'uniform vec4 uK;',        // brightness, striation drift, striation contrast, seed
  'in float vS; in float vV; in float vEdge; in float vLoud; in float vPulse; in float vDepth;',
  'out vec4 o;',
  'void main(){',
  // Clamped: at the rim of an edge-on triangle MSAA extrapolates, and exp() of that is infinite.
  '  float v = clamp(vV, 0.0, 1.0), edge = clamp(vEdge, 0.0, 4.2), loud = clamp(vLoud, 0.0, 1.35), pulse = clamp(vPulse, 0.0, 2.0);',
  '  float s = vS + uK.w * 0.37;',
  '  float big = texture(uNoise, vec2(s * 0.022, uK.y * 0.0031 + uK.w)).r;',
  '  float n1 = texture(uNoise, vec2(s * 0.105 + 0.3, uK.y * 0.0057 + uK.w * 2.0)).r;',
  '  float n2 = texture(uNoise, vec2(s * 0.42, uK.y * 0.0088 - uK.w)).r;',
  '  float ray = smoothstep(0.12, 0.92, n1 * 0.62 + n2 * 0.38);',
  '  ray = ray * ray * 1.9 + 0.12;',
  '  float c = uK.z * mix(0.45, 1.0, smoothstep(0.0, 0.35, v));',
  '  float hgt = mix(0.13, 0.4, big * 0.45 + n1 * 0.55) * (0.72 + 0.4 * loud);',
  '  float body = exp(-v / hgt) + 0.16 * exp(-v * 2.4) * ray;',
  '  float rim = exp(-v * 30.0);',
  '  float bottom = smoothstep(0.0, 0.028, v);',
  '  float I = bottom * (body * mix(1.0, ray, c) + rim * 0.55 * mix(1.0, ray, 0.5));',
  '  I *= (0.32 + 0.68 * smoothstep(0.18, 0.62, big)) * (0.35 + 0.75 * loud) * (1.0 + 1.0 * pulse);',
  '  I *= edge * smoothstep(1.0, 0.72, abs(vS)) * smoothstep(1.0, 0.6, v);',
  '  I *= clamp(1.35 - 0.35 * vDepth, 0.5, 1.2);',
  '  vec3 col = mix(uBody, uTop, smoothstep(0.1, 0.55, v));',
  '  col = mix(col, uLow, rim * 0.75);',
  // Roll off by brightness, not per channel, so loud passages keep their colour.
  '  I *= uK.x; I /= 1.0 + 0.55 * I;',
  '  o = vec4(col * I * 1.12, 1.0);',
  '}'
].join('\n');

var FS_SKY = [
  '#version 300 es',
  'precision highp float;',
  'uniform sampler2D uNoise; uniform vec3 uNight, uL1, uL2; uniform float uTime; uniform float uSkyT;',
  'in vec2 vUv; in vec3 vRay;',
  'out vec4 o;',
  'void main(){',
  '  vec3 d = normalize(vRay);',
  '  float el = max(d.y, 0.0) / uSkyT;',
  '  vec3 c = uNight * mix(1.55, 0.5, smoothstep(0.0, 1.0, el));',
  '  vec3 li = uL1 + uL2;',
  '  c += li * 0.034 * exp(-el * 3.6) + li * 0.004;',
  '  float az = atan(d.x, -d.z), e2 = asin(clamp(d.y, -1.0, 1.0));',
  '  float band = (e2 - 0.36 - (az - 0.02) * 0.34) * 4.2;',
  '  vec2 q = vec2(az, e2) * 0.42 + uTime * 0.0002;',
  '  float cl = texture(uNoise, q).g, ds = texture(uNoise, q * 2.7 + 0.4).b;',
  '  float mw = exp(-band * band) * smoothstep(0.3, 0.75, cl) * (1.0 - 0.75 * smoothstep(0.35, 0.8, ds) * exp(-band * band * 5.0));',
  '  c += (uNight * 2.4 + vec3(0.006)) * mw;',
  '  o = vec4(c, 1.0);',
  '}'
].join('\n');
var VS_SKY = GLSL_RAY_VS.replace('gl_Position = vec4(c, 1.0, 1.0);', 'gl_Position = vec4(c, 0.99995, 1.0);');

var VS_STAR = [
  '#version 300 es',
  'precision highp float;',
  'uniform mat4 uVP; uniform vec3 uEye; uniform vec3 uS;',    // pixel scale, time, hat
  'uniform vec2 uRot;',
  'layout(location = 0) in vec3 aDir; layout(location = 1) in vec2 aM;',
  'out float vB; out float vH; flat out float vR;',
  'void main(){',
  '  vec3 d = vec3(aDir.x * uRot.x - aDir.y * uRot.y, aDir.x * uRot.y + aDir.y * uRot.x, aDir.z);',
  '  gl_Position = uVP * vec4(uEye + d * 200.0, 1.0); gl_Position.z = gl_Position.w * 0.9999;',
  '  float tw = 0.72 + 0.28 * sin(uS.y * (1.1 + aM.y * 2.6) + aM.y * 90.0);',
  '  float pick = step(0.8, fract(aM.y * 57.0));',
  '  vB = (0.10 + 0.5 * aM.y * aM.y + 2.2 * aM.x) * tw * (1.0 + pick * uS.z * 2.4) * smoothstep(0.0, 0.16, d.y);',
  '  vH = aM.y; vR = (1.05 + 3.0 * aM.x + pick * uS.z * 0.8) * uS.x;',
  '  gl_PointSize = vR * 2.0;',
  '}'
].join('\n');
var FS_STAR = [
  '#version 300 es',
  'precision highp float;',
  'uniform vec3 uA, uB;',
  'in float vB; in float vH; flat in float vR; out vec4 o;',
  'void main(){',
  '  vec2 p = gl_PointCoord * 2.0 - 1.0; float r2 = dot(p, p);',
  '  float k = exp(-r2 * 6.0) * (1.0 - r2 * 0.5);',
  '  k += 0.5 * smoothstep(3.0, 7.0, vR) * exp(-abs(p.x * p.y) * 90.0) * exp(-r2 * 4.0);',
  '  if (r2 > 1.0) k = 0.0;',
  '  o = vec4(mix(vec3(0.9), mix(uA, uB, vH), 0.38) * k * vB, 1.0);',
  '}'
].join('\n');

// Shared: how far things sink into the night haze.
var GLSL_AIR = [
  'uniform vec3 uFog; uniform float uTime;',
  'vec3 air(vec3 c, vec3 P, vec3 eye, sampler2D nz){',
  '  float d = length(P - eye);',
  '  float f = 1.0 - exp(-d * d * 0.0000125);',
  '  float bank = texture(nz, vec2(P.x * 0.0052 + uTime * 0.0028, P.z * 0.004 + P.y * 0.03)).g;',
  '  bank = smoothstep(0.22, 0.70, bank) * exp(-max(P.y - 1.0, 0.0) * 0.16) * smoothstep(62.0, 150.0, d);',
  '  c = mix(c, uFog, f);',
  '  return mix(c, uFog * 3.6, bank * 0.8);',
  '}',
  ''
].join('\n');
var VS_LAND = [
  '#version 300 es',
  'precision highp float;',
  'uniform mat4 uVP; uniform float uFlip; uniform float uRise;',
  'layout(location = 0) in vec3 aPos; layout(location = 1) in vec3 aNrm;',
  'out vec3 vP; out vec3 vN; out float vH;',
  'void main(){',
  '  float far = smoothstep(88.0, 150.0, length(aPos.xz));',
  '  float y = max(aPos.y, 0.0); y = mix(y, y * uRise, far);',
  '  vH = aPos.y; vP = vec3(aPos.x, y, aPos.z); vN = aNrm;',
  '  gl_Position = uVP * vec4(aPos.x, y * uFlip, aPos.z, 1.0);',
  '}'
].join('\n');
var FS_LAND = [
  '#version 300 es',
  'precision highp float;',
  'uniform sampler2D uNoise, uMirror;',
  'uniform vec3 uEye, uNight, uL1, uL2, uD1, uD2, uLamp, uLampAt;',
  'uniform vec4 uM;',        // 1/width, 1/height, water roughness, glints
  'uniform float uHorizon;', // 0..1, screen height of the horizon
  'in vec3 vP; in vec3 vN; in float vH;',
  'out vec4 o;',
  GLSL_AIR,
  'float h21(vec2 p){ vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }',
  'void main(){',
  '  vec3 V = uEye - vP; float dist = length(V); V /= dist;',
  '  vec2 uv = gl_FragCoord.xy * uM.xy;',
  '  vec3 c;',
  // Light from the part of the sky above this spot: the mirror image, blurred.
  '  vec3 sky = textureLod(uMirror, vec2(uv.x, uHorizon * 0.42), 5.0).rgb;',
  '  vec2 q = vP.xz;',
  '  vec4 na = texture(uNoise, q * 0.045), nb = texture(uNoise, q * 0.21 + 0.37);',
  '  if (vH < 0.0) {',
  '    vec2 w1 = texture(uNoise, vec2(q.x * 0.03 + uTime * 0.006, q.y * 0.085 - uTime * 0.004)).ga - 0.47;',
  '    vec2 w2 = texture(uNoise, vec2(q.x * 0.11 - uTime * 0.013, q.y * 0.30 + uTime * 0.011)).ag - 0.47;',
  '    vec2 w = (w1 * 0.7 + w2) * uM.z * (0.35 + 14.0 / dist);',
  '    vec2 ru = uv + vec2(w.x * 0.35, w.y); ru.y = min(ru.y, uHorizon - 0.004);',
  '    float st = 0.012 + abs(w.y) * 0.5;',
  '    vec3 r = textureLod(uMirror, ru, 0.6).rgb * 0.4 + textureLod(uMirror, ru + vec2(0.0, st), 1.6).rgb * 0.3 + textureLod(uMirror, ru - vec2(0.0, st), 1.6).rgb * 0.3;',
  '    float F = mix(0.62, 1.0, pow(1.0 - clamp(V.y, 0.0, 1.0), 5.0));',
  '    c = uNight * 0.35 + sky * 0.03 + r * F * 0.92;',
  // Shore ice, broken by the noise.
  '    float ice = smoothstep(-0.55, -0.02, vH + (nb.g - 0.5) * 0.7 + (na.a - 0.5) * 0.5);',
  '    float crack = smoothstep(0.80, 0.95, nb.b);',
  '    vec3 icec = (uNight * 1.6 + sky * 0.34) * (0.62 + 0.5 * crack);',
  '    c = mix(c, icec, ice * 0.85);',
  '  } else {',
  '    vec3 N = normalize(vN);',
  '    float far = smoothstep(70.0, 130.0, dist);',
  '    vec2 g = vec2(na.g - na.a, nb.g - nb.a);',
  '    float face = texture(uNoise, vec2((q.x + q.y * 0.6) * 0.062, vP.y * 0.034)).b * 0.6 + texture(uNoise, vec2((q.x - q.y * 0.5) * 0.17, vP.y * 0.08)).b * 0.4;',
  '    vec2 mf = texture(uNoise, q * 0.017 + vP.y * 0.011).gb - vec2(0.47, 0.35);',
  '    float drift = texture(uNoise, vec2(q.x * 0.035 + q.y * 0.02, q.y * 0.16)).g - texture(uNoise, vec2(q.x * 0.035 + q.y * 0.02 + 0.012, q.y * 0.16 + 0.03)).g;',
  '    N = normalize(N + vec3(drift * 2.6, 0.0, drift * 2.0) * (1.0 - far));',
  '    N = normalize(N + mix(vec3(g.x * 0.5 + g.y * 0.25, 0.0, g.y * 0.5), vec3(mf.x + g.x * 0.5, 0.0, mf.y * 0.9 + g.x * 0.3) * 0.5, far));',
  // Rock shows where it is too steep for snow to stay.
  '    float steep = 1.0 - normalize(vN).y;',
  '    float rock = far * smoothstep(0.41, 0.50, steep + (face - 0.36) * 0.75 + (na.b - 0.4) * 0.2);',
  '    vec3 alb = mix(vec3(0.86), vec3(0.13, 0.125, 0.135) * (0.35 + 1.5 * face), rock);',
  '    float up = 0.5 + 0.5 * N.y;',
  '    vec3 li = uNight * 2.3 * up;',
  '    li += uL1 * (max(dot(N, uD1), 0.0) * mix(0.26, 0.86, far) + 0.03 * up) + uL2 * (max(dot(N, uD2), 0.0) * mix(0.26, 0.86, far) + 0.03 * up);',
  '    li += sky * (0.36 * up) * mix(1.0, 0.12, far);',
  '    li = mix(li, vec3(dot(li, vec3(0.3, 0.55, 0.15))), 0.24);',
  '    vec3 tl = uLampAt - vP; float ld = dot(tl, tl);',
  '    li += uLamp * (0.6 + 0.4 * max(dot(N, tl) / sqrt(ld), 0.0)) * 3.2 / (2.5 + ld);',
  '    c = alb * li;',
  // Glints: single crystals that catch the light at grazing angles.
  '    if (dist < 42.0) {',
  '      vec2 cell = floor(q * 16.0), fp = fract(q * 16.0) - 0.5; float h = h21(cell);',
  '      float tw = fract(h * 91.7 + floor(uTime * 2.0 + h * 7.0) * 0.37);',
  '      float gl = step(0.965, h) * step(0.6, tw) * smoothstep(0.35, 0.0, length(fp)) * smoothstep(42.0, 14.0, dist);',
  '      c += (sky + uNight * 4.0) * gl * uM.w;',
  '    }',
  '    c *= mix(0.72, 1.0, smoothstep(0.0, 0.35, vH));',
  '  }',
  '  o = vec4(air(c, vP, uEye, uNoise), 1.0);',
  '}'
].join('\n');
var FS_LAND_DARK = [
  '#version 300 es',
  'precision highp float;',
  'uniform vec3 uFog, uNight, uL1, uL2, uD1, uD2; in vec3 vP; in vec3 vN; in float vH; out vec4 o;',
  'void main(){ if (vH < 0.02) discard; vec3 N = normalize(vN); float d = length(vP.xz);',
  '  vec3 c = 0.7 * (uNight * 1.4 + uL1 * max(dot(N, uD1), 0.0) * 0.26 + uL2 * max(dot(N, uD2), 0.0) * 0.26);',
  '  o = vec4(mix(c, uFog, 1.0 - exp(-d * d * 0.0000125)), 1.0); }'
].join('\n');

var VS_PROP = [
  '#version 300 es',
  'precision highp float;',
  'uniform mat4 uVP; uniform float uFlip; uniform float uTime; uniform float uWind;',
  'layout(location = 0) in vec3 aPos; layout(location = 1) in vec3 aNrm; layout(location = 2) in vec2 aUv;',
  'layout(location = 4) in vec4 aAt; layout(location = 5) in vec3 aVar;',   // xyz + height; yaw, width, seed
  'out vec3 vP; out vec3 vN; out vec2 vUv; out float vSeed;',
  'void main(){',
  '  float c = cos(aVar.x), s = sin(aVar.x);',
  '  vec3 p = aPos * vec3(aVar.y, 1.0, aVar.y), n = aNrm;',
  '  p = vec3(c * p.x + s * p.z, p.y, c * p.z - s * p.x); n = vec3(c * n.x + s * n.z, n.y, c * n.z - s * n.x);',
  '  p = p * aAt.w + aAt.xyz;',
  '  float sw = aPos.y * aPos.y * aAt.w * uWind;',
  '  p.x += sw * (sin(uTime * 0.9 + aVar.z * 20.0) + 0.4 * sin(uTime * 2.3 + aVar.z * 31.0 + aPos.y * 9.0));',
  '  vP = p; vN = n; vUv = aUv; vSeed = aVar.z;',
  '  gl_Position = uVP * vec4(p.x, p.y * uFlip, p.z, 1.0);',
  '}'
].join('\n');
var FS_PROP = [
  '#version 300 es',
  'precision highp float;',
  'uniform sampler2D uNoise; uniform vec3 uEye, uNight, uL1, uL2, uD1, uD2, uLamp;',
  'in vec3 vP; in vec3 vN; in vec2 vUv; in float vSeed; out vec4 o;',
  GLSL_AIR,
  'void main(){',
  '  if (vUv.y > 1.5) { o = vec4(uLamp * 2.1, 1.0); return; }',
  '  vec3 N = normalize(vN), V = normalize(uEye - vP);',
  '  float nz = texture(uNoise, vP.xz * 0.5 + vP.y * 0.7).g;',
  '  float snow = smoothstep(0.35, 0.75, vUv.x * 0.75 + nz * 0.55 - 0.12) * smoothstep(0.1, 0.5, vUv.y);',
  '  vec3 alb = mix(vec3(0.045, 0.05, 0.05), vec3(0.66), snow * 0.8) * mix(0.35, 1.0, vUv.y);',
  '  float rim = pow(1.0 - abs(dot(N, V)), 3.0);',
  '  vec3 li = uNight * 1.7 + uL1 * (max(dot(N, uD1), 0.0) * 0.34 + 0.05) + uL2 * (max(dot(N, uD2), 0.0) * 0.34 + 0.05);',
  '  vec3 c = alb * li + (uL1 + uL2) * rim * 0.035 * vUv.y;',
  '  o = vec4(air(c, vP, uEye, uNoise), 1.0);',
  '}'
].join('\n');

// Two banks of mist standing between the forest and the mountains.
var VS_MIST = [
  '#version 300 es',
  'precision highp float;',
  'uniform mat4 uVP; out vec2 vUv; flat out float vI;',
  'void main(){',
  '  int k = gl_VertexID; float s = float(k >> 1) / 40.0, v = float(k & 1); vI = float(gl_InstanceID);',
  '  float r = vI < 0.5 ? 121.0 : 91.0, a = (s * 2.0 - 1.0) * 1.2;',
  '  vUv = vec2(s, v);',
  '  gl_Position = uVP * vec4(sin(a) * r, -1.0 + v * (vI < 0.5 ? 17.0 : 6.5), -cos(a) * r, 1.0);',
  '}'
].join('\n');
var FS_MIST = [
  '#version 300 es',
  'precision highp float;',
  'uniform sampler2D uNoise; uniform vec3 uCol; uniform float uTime;',
  'in vec2 vUv; flat in float vI; out vec4 o;',
  'void main(){',
  '  float a = texture(uNoise, vec2(vUv.x * 1.3 + uTime * 0.0022 + vI * 0.4, vUv.y * 0.12 + uTime * 0.0012)).g;',
  '  float b = texture(uNoise, vec2(vUv.x * 3.1 - uTime * 0.0034, vUv.y * 0.3 + vI * 0.3)).a;',
  '  float m = smoothstep(0.30, 0.78, a * 0.65 + b * 0.35 + 0.16 * (1.0 - vUv.y));',
  '  m *= smoothstep(1.0, 0.25, vUv.y) * smoothstep(0.0, 0.12, vUv.y);',
  '  o = vec4(uCol, m * (vI < 0.5 ? 0.85 : 0.55));',
  '}'
].join('\n');

// Ice crystals drifting in the air between us and the lake.
var VS_FLAKE = [
  '#version 300 es',
  'precision highp float;',
  'uniform mat4 uVP; uniform vec4 uF;',     // time, pixel scale, hat, half width per depth
  'out float vB;',
  'float h11(float p){ p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }',
  'void main(){',
  '  float i = float(gl_VertexID), a = h11(i + 1.0), b = h11(i + 71.3), c = h11(i + 191.7), e = h11(i + 431.1);',
  '  float z = 3.0 + 26.0 * a * a;',
  '  float w = z * uF.w * 1.25;',
  '  float x = (fract(b + uF.x * (0.006 + 0.01 * e)) * 2.0 - 1.0) * w + 0.35 * sin(uF.x * 0.5 + e * 40.0);',
  '  float y = fract(c - uF.x * (0.010 + 0.016 * e)) * 11.0;',
  '  gl_Position = uVP * vec4(x, y, -z, 1.0);',
  '  float tw = pow(0.5 + 0.5 * sin(uF.x * (1.3 + 3.0 * e) + e * 60.0), 6.0);',
  '  vB = (0.10 + 0.55 * tw + uF.z * step(0.72, e) * 1.3) * smoothstep(0.0, 1.0, y) * smoothstep(11.0, 8.0, y);',
  '  gl_PointSize = clamp((8.0 + 6.0 * b) / z, 1.3, 3.2) * uF.y;',
  '}'
].join('\n');
var FS_FLAKE = [
  '#version 300 es',
  'precision highp float;',
  'uniform vec3 uCol; in float vB; out vec4 o;',
  'void main(){ vec2 p = gl_PointCoord * 2.0 - 1.0; float k = max(0.0, 1.0 - dot(p, p)); o = vec4(uCol * k * k * vB, 1.0); }'
].join('\n');

// ════════════════════════════════════════════════════════════════════════════
// The scene
// ════════════════════════════════════════════════════════════════════════════
var cam = camNew(40, 0.5, 420), gov = govNew({ budgetMs: 8 });
var POST = { exposure: 1.1, bloom: 0.62, threshold: 0.6, knee: 0.4, radius: 1.1, vignette: 0.5, grain: 0.028, aberration: 0, saturation: 1.08, time: 0 };
var G = null, glFailed = false, builtGen = -1;
var L = { aspect: 0, hy: -0.4, tanV: 0.3, tanH: 0.9, sky: 0.4, pine: 1, pineW: 1, rise: 1 };
var MSAA = [4, 4, 2, 0, 0], FLAKES = [420, 320, 220, 120, 60];
var MIRROR_K = -0.44;                 // the mirror is squeezed a little so more sky fits in the lake
var mirror = { w: 0, h: 0, tex: null, fbo: null, gen: -1 };
var D1 = new Float32Array([-0.86, 0.42, 0.30]), D2 = new Float32Array([0.88, 0.34, 0.34]);
var lampAt = new Float32Array(3), lampC = new Float32Array(3), flakeC = new Float32Array(3), mistC = new Float32Array(3);
v3Normalize(D1, D1); v3Normalize(D2, D2);

function buildGL() {
  postInit({ samples: 4, levels: 6 });
  var g = {
    pCurtain: glProgram(VS_CURTAIN, FS_CURTAIN, 'curtain'), pSky: glProgram(VS_SKY, FS_SKY, 'sky'),
    pStar: glProgram(VS_STAR, FS_STAR, 'stars'), pLand: glProgram(VS_LAND, FS_LAND, 'land'),
    pDark: glProgram(VS_LAND, FS_LAND_DARK, 'land mirror'), pProp: glProgram(VS_PROP, FS_PROP, 'props'),
    pFlake: glProgram(VS_FLAKE, FS_FLAKE, 'crystals'),
    pMist: glProgram(VS_MIST, FS_MIST, 'mist'),
    noise: buildNoise(), land: buildLand(), stars: buildStars(),
    spruce: [buildSpruce(1), buildSpruce(2)], far: buildFarSpruce(), cabin: buildCabin(), ribbon: null, forestN: 0
  };
  var LAY = [[4, 4], [5, 3]], i, j;
  for (i = 0; i < 2; i++) glInstances(g.spruce[i], new Float32Array(NEAR.length * 7), LAY, 7);
  var forest = buildForest(); g.forestN = forest.length / 7;
  glInstances(g.far, forest, LAY, 7);
  CABIN[1] = Math.max(0.4, landH(CABIN[0], CABIN[2])) + 0.3;
  glInstances(g.cabin, new Float32Array([CABIN[0], CABIN[1], CABIN[2], CABIN[3], 0.32, 1, 0]), LAY, 7);
  v3Set(lampAt, CABIN[0] - 0.6, CABIN[1] + 0.6, CABIN[2] + 3.2);
  // One ribbon for all three curtains: s along it, v up it.
  var NS = 560, VS = [0, 0.03, 0.1, 0.25, 0.5, 1], NV = VS.length, pos = new Float32Array((NS + 1) * NV * 3), idx = new Uint16Array(NS * (NV - 1) * 6), k = 0;
  for (i = 0; i <= NS; i++) for (j = 0; j < NV; j++) { pos[k++] = i / NS * 2 - 1; pos[k++] = VS[j]; pos[k++] = 0; }
  k = 0;
  for (i = 0; i < NS; i++) for (j = 0; j < NV - 1; j++) {
    var p = i * NV + j;
    idx[k++] = p; idx[k++] = p + NV; idx[k++] = p + 1; idx[k++] = p + 1; idx[k++] = p + NV; idx[k++] = p + NV + 1;
  }
  g.ribbon = glMesh({ pos: pos, idx: idx });
  return g;
}

function mirrorResize(w, h) {
  if (mirror.gen === glGen && mirror.w === w && mirror.h === h) return;
  if (mirror.gen === glGen && mirror.tex) { gl.deleteTexture(mirror.tex); gl.deleteFramebuffer(mirror.fbo); }
  mirror.gen = glGen; mirror.w = w; mirror.h = h;
  mirror.tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, mirror.tex);
  gl.texStorage2D(gl.TEXTURE_2D, 1 + Math.floor(Math.log2(Math.max(w, h))), post.scene.hdr ? gl.R11F_G11F_B10F : gl.RGBA8, w, h);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  mirror.fbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, mirror.fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, mirror.tex, 0);
}

// The lens follows the tile shape: a strip gets a flat wide view, a tall tile
// looks further up. The horizon always sits in the lower third.
function layout(aspect) {
  var fov = aspect >= 1.78 ? lerp(47, 33, clamp01((aspect - 1.78) / 1.25)) : lerp(64, 47, clamp01((aspect - 0.7) / 1.08));
  if (aspect > 3.2) fov = Math.max(20, 33 * 3.2 / aspect);
  L.aspect = aspect; cam.fov = fov * Math.PI / 180;
  L.tanV = Math.tan(cam.fov / 2); L.tanH = L.tanV * aspect;
  L.hy = aspect > 2.4 ? -0.40 : aspect > 1.2 ? -0.37 : -0.48;
  L.sky = L.tanV * (1 - L.hy);
  L.pine = aspect > 1.2 ? 1 : 0.6; L.pineW = aspect > 2.4 ? 0.95 : 0.85;
  L.rise = lerp(0.66, 0.92, clamp01((L.sky - 0.41) / 0.2));
}

// Per curtain: distance, curl radius, curls, edge height, tallness, ripple, seed.
var SHAPE = [
  [84, 23, 1.7, 0.36, 0.98, 0.9, 0.6],
  [118, 24, 2.3, 0.44, 0.92, 1.3, 2.9],
  [165, 25, 3.0, 0.56, 0.72, 1.7, 4.7]
];
function drawCurtains(flip) {
  var p = G.pCurtain, u = p.u, k;
  gl.useProgram(p.prog);
  gl.uniformMatrix4fv(u.uVP, false, cam.viewProj); gl.uniform3fv(u.uEye, cam.eye); gl.uniform1f(u.uFlip, flip);
  gl.uniform1i(u.uSpec, 0); gl.uniform1i(u.uWave, 1); gl.uniform1i(u.uNoise, 2);
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
  for (k = 2; k >= 0; k--) {
    var s = SHAPE[k], d = s[0], unit = d * L.sky, e = energy[k];
    var grow = 0.55 + 0.32 * drive + 0.34 * e;
    gl.uniform4f(u.uPath, d * Math.max(L.tanH, 0.72) * 1.35, d, s[1] * (0.8 + 0.35 * e), s[5] * (0.35 + 1.1 * e));
    gl.uniform4f(u.uPh, phase[k], ripPh[k], s[6], s[2]);
    gl.uniform4f(u.uAlt, unit * (s[3] - 0.03 * drive + 0.16 * liftS.x), unit * s[4] * grow, unit * (k === 2 ? 0.62 : 0.46), 1.3);
    gl.uniform3f(u.uBin, (BIN0[k] + 0.5) / 64, (BIN1[k] - BIN0[k]) / 64, mean[k]);
    if (k === 0) {
      var a0 = pulseAge[0] / 0.62, a1 = pulseAge[1] / 0.62;
      gl.uniform4f(u.uPulse, pulseDir[0] * (a0 * 2.6 - 1.3), a0 < 1 ? pulseAmp[0] * (1 - a0 * 0.6) : 0, pulseDir[1] * (a1 * 2.6 - 1.3), a1 < 1 ? pulseAmp[1] * (1 - a1 * 0.6) : 0);
    } else gl.uniform4f(u.uPulse, 0, 0, 0, 0);
    gl.uniform1f(u.uShim, k === 0 && !calm ? unit * 0.012 : 0);
    gl.uniform4f(u.uK, glow[k] * (k === 0 ? 1.15 : k === 1 ? 1.1 : 1.0), rayPh[k], Math.min(1, 0.62 + 0.2 * e + (k === 1 && !calm ? 0.6 * beatS.pulse : 0)), s[6]);
    gl.uniform3fv(u.uLow, k === 0 ? C.aLow : k === 1 ? C.bLow : C.cLow);
    gl.uniform3fv(u.uBody, k === 0 ? C.a : k === 1 ? C.b : C.cBody);
    gl.uniform3fv(u.uTop, k === 0 ? C.aTop : k === 1 ? C.bTop : C.cTop);
    glDraw(G.ribbon);
  }
  gl.disable(gl.BLEND);
}
function lights(u) {
  gl.uniform3fv(u.uNight, C.night); gl.uniform3fv(u.uL1, C.l1); gl.uniform3fv(u.uL2, C.l2);
  gl.uniform3fv(u.uD1, D1); gl.uniform3fv(u.uD2, D2); gl.uniform3fv(u.uFog, C.fog);
  gl.uniform3fv(u.uEye, cam.eye); gl.uniform3fv(u.uLamp, lampC); gl.uniform1f(u.uTime, T); gl.uniform1i(u.uNoise, 2);
}
function drawProps(flip, near) {
  var u = G.pProp.u;
  gl.useProgram(G.pProp.prog); lights(u);
  gl.uniformMatrix4fv(u.uVP, false, cam.viewProj); gl.uniform1f(u.uFlip, flip);
  gl.uniform1f(u.uWind, 0.0);
  glDraw(G.far, G.forestN); glDraw(G.cabin, 1);
  if (near) {
    gl.uniform1f(u.uWind, calm ? 0.002 : 0.004 + 0.007 * energy[1]);
    glDraw(G.spruce[0], nearCount[0]); glDraw(G.spruce[1], nearCount[1]);
  }
}
function drawSky() {
  var u = G.pSky.u;
  gl.useProgram(G.pSky.prog);
  gl.uniformMatrix4fv(u.uInvViewProj, false, cam.invViewProj); gl.uniform1i(u.uNoise, 2);
  gl.uniform3fv(u.uNight, C.night); gl.uniform3fv(u.uL1, C.l1); gl.uniform3fv(u.uL2, C.l2);
  gl.uniform1f(u.uTime, T); gl.uniform1f(u.uSkyT, L.sky);
  glDrawFullscreen();
}

function drawGL(f, dt) {
  if (builtGen !== glGen) {
    try { G = buildGL(); builtGen = glGen; }
    catch (e) { if (gl.isContextLost()) return; glFailed = true; console.error('aurora: ' + e.message); return; }
  }
  govBegin(gov);
  var sc = Math.min(1, 1440 / glH) * gov.scale, W = Math.max(1, Math.round(glW * sc)), H = Math.max(1, Math.round(glH * sc)), u, i;
  postSamples(MSAA[gov.level]); postResize(W, H);
  layout(glW / glH); seatPines(L);
  var pan = calm ? 0 : Math.sin(T * 0.07);
  v3Set(cam.eye, pan * 0.9, EYE_Y, 0);
  var yaw = pan * 0.05, pitch = Math.atan(-L.hy * L.tanV);
  v3Set(cam.target, cam.eye[0] + Math.sin(yaw), EYE_Y + Math.tan(pitch), -Math.cos(yaw));
  camUpdate(cam, L.aspect);
  audTexUpdate(f);
  for (i = 0; i < 3; i++) { lampC[i] = C.lamp[i] * (0.8 + 0.12 * Math.sin(T * 1.7) * Math.sin(T * 0.63) + 0.35 * energy[0]); mistC[i] = C.night[i] * 2.6 + (C.l1[i] + C.l2[i]) * 0.25; flakeC[i] = 0.03 + 0.5 * (C.l1[i] + C.l2[i]) * 0.5; }
  glBindTex(0, audTex.spec); glBindTex(1, audTex.wave); glBindTex(2, G.noise);

  // 1. The sky upside down, small: the lake's reflection and the snow's light.
  var mw = Math.min(640, W), mh = Math.max(16, Math.round(mw / L.aspect)); if (mh > 480) { mh = 480; mw = Math.max(16, Math.round(mh * L.aspect)); }
  gl.activeTexture(gl.TEXTURE3); mirrorResize(mw, mh);
  gl.bindTexture(gl.TEXTURE_2D, null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, mirror.fbo); gl.viewport(0, 0, mw, mh);
  gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND); gl.depthMask(false);
  gl.clearColor(C.fog[0], C.fog[1], C.fog[2], 1); gl.clear(gl.COLOR_BUFFER_BIT);
  drawCurtains(MIRROR_K);
  u = G.pDark.u; gl.useProgram(G.pDark.prog); lights(u);
  gl.uniformMatrix4fv(u.uVP, false, cam.viewProj); gl.uniform1f(u.uFlip, MIRROR_K); gl.uniform1f(u.uRise, L.rise);
  glDraw(G.land.coarse);
  drawProps(MIRROR_K, false);
  gl.bindTexture(gl.TEXTURE_2D, mirror.tex); gl.generateMipmap(gl.TEXTURE_2D);
  gl.activeTexture(gl.TEXTURE0);

  // 2. The scene, nearest first so hidden pixels cost nothing.
  postBegin();
  gl.clearColor(0, 0, 0, 1); gl.clearDepth(1); gl.depthMask(true);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
  drawProps(1, true);
  u = G.pLand.u; gl.useProgram(G.pLand.prog); lights(u);
  gl.uniform1i(u.uMirror, 3); gl.uniformMatrix4fv(u.uVP, false, cam.viewProj); gl.uniform1f(u.uFlip, 1); gl.uniform1f(u.uRise, L.rise);
  gl.uniform3fv(u.uLampAt, lampAt); gl.uniform1f(u.uHorizon, L.hy * 0.5 + 0.5);
  gl.uniform4f(u.uM, 1 / W, 1 / H, calm ? 0.03 : 0.035 + 0.075 * energy[0], 1.2 + 9 * beatH.pulse);
  glDraw(G.land.full);
  gl.depthMask(false);
  drawSky();
  // Stars and curtains first, then the mist over them (it stands in front).
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
  u = G.pStar.u; gl.useProgram(G.pStar.prog);
  gl.uniformMatrix4fv(u.uVP, false, cam.viewProj); gl.uniform3fv(u.uEye, cam.eye);
  var ra = Math.sin(T * 0.0021) * 0.35;
  gl.uniform2f(u.uRot, Math.cos(ra), Math.sin(ra));
  gl.uniform3f(u.uS, Math.max(0.75, H / 800), T, calm ? 0 : beatH.pulse);
  gl.uniform3fv(u.uA, C.a); gl.uniform3fv(u.uB, C.b);
  gl.bindVertexArray(G.stars.vao); gl.drawArrays(gl.POINTS, 0, G.stars.count);
  drawCurtains(1);
  gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  u = G.pMist.u; gl.useProgram(G.pMist.prog);
  gl.uniformMatrix4fv(u.uVP, false, cam.viewProj); gl.uniform1i(u.uNoise, 2); gl.uniform1f(u.uTime, T); gl.uniform3fv(u.uCol, mistC);
  gl.bindVertexArray(glEmptyVao()); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 82, 2);
  gl.blendFunc(gl.ONE, gl.ONE);
  u = G.pFlake.u; gl.useProgram(G.pFlake.prog);
  gl.uniformMatrix4fv(u.uVP, false, cam.viewProj);
  gl.uniform4f(u.uF, T, Math.max(0.8, H / 720), calm ? 0 : beatH.pulse, L.tanH); gl.uniform3fv(u.uCol, flakeC);
  gl.bindVertexArray(glEmptyVao()); gl.drawArrays(gl.POINTS, 0, FLAKES[gov.level]);
  gl.disable(gl.BLEND);

  glBindTex(3, null);
  POST.time = T % 97;
  postEnd(POST);
  govEnd(gov, dt);
}

// ════════════════════════════════════════════════════════════════════════════
// Canvas 2D fallback: the same three curtains, drawn as fine vertical rays
// ════════════════════════════════════════════════════════════════════════════
function css(c, k, a) {
  function ch(v) { v = clamp01(v * k); return Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055)); }
  return 'rgba(' + ch(c[0]) + ',' + ch(c[1]) + ',' + ch(c[2]) + ',' + a + ')';
}
var RIDGE = [];
for (var ri = 0; ri <= 96; ri++) {
  var rn = 0, ra2 = 0.6, rf = 5;
  for (var ro = 0; ro < 4; ro++) { rn += ra2 * (1 - Math.abs(2 * jnoise(ri / 96 * rf + ro * 9, 3.3) - 1)); ra2 *= 0.45; rf *= 2.2; }
  RIDGE.push(rn);
}
function draw2d(f) {
  var ctx = fallbackCtx(f); if (!ctx) return;
  var w = f.size.width, h = f.size.height, i, k; if (!(w > 0 && h > 0)) return;
  var hor = h * 0.74, g = ctx.createLinearGradient(0, 0, 0, hor);
  ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
  g.addColorStop(0, css(C.night, 0.6, 1)); g.addColorStop(1, css(C.fog, 2.2, 1));
  ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  for (i = 0; i < 150; i++) {
    var tw = 0.5 + 0.5 * Math.sin(T * (0.8 + jhash(i, 3) * 1.6) + i), z = 0.7 + 1.3 * Math.pow(jhash(i, 4), 5);
    ctx.fillStyle = 'rgba(255,255,255,' + (0.12 + tw * 0.4).toFixed(3) + ')';
    ctx.fillRect(jhash(i, 1) * w, jhash(i, 2) * hor * 0.9, z, z);
  }
  ctx.globalCompositeOperation = 'lighter';
  var N = 150, sw = w / N;
  for (k = 2; k >= 0; k--) {
    var body = k === 0 ? C.a : k === 1 ? C.b : C.cBody, top = k === 0 ? C.aTop : k === 1 ? C.bTop : C.cTop;
    var low = k === 0 ? C.aLow : k === 1 ? C.bLow : C.cLow;
    var gr = ctx.createLinearGradient(0, 0, 0, -1);
    gr.addColorStop(0, css(low, 1, 0)); gr.addColorStop(0.03, css(low, 1, 0.9)); gr.addColorStop(0.14, css(body, 0.9, 0.5));
    gr.addColorStop(0.5, css(top, 0.7, 0.16)); gr.addColorStop(1, css(top, 0.6, 0));
    ctx.fillStyle = gr;
    for (i = 0; i <= N; i++) {
      var s = i / N, bin = BIN0[k] + s * (BIN1[k] - BIN0[k]), b0 = bin | 0, fr = bin - b0;
      var e = lerp(audSpec[b0], audSpec[Math.min(63, b0 + 1)], fr) - mean[k];
      var fold = Math.sin(s * (5 + k * 2) + phase[k] * 2 + k) * 0.6 + Math.sin(s * (11 + k * 4) - phase[k] * 3) * 0.4;
      var ray = jnoise(s * 60 + k * 31, rayPh[k] * 0.35);
      var y = hor * (0.72 - k * 0.12 + fold * 0.13 - e * 0.5 - liftS.x * 0.14);
      var tall = hor * (0.45 + 0.35 * energy[k]) * (0.6 + 0.7 * ray);
      ctx.save();
      ctx.globalAlpha = clamp01(glow[k] * 1.6 * (0.25 + 0.75 * ray));
      ctx.translate(i * sw, y); ctx.scale(1, tall); ctx.fillRect(-sw, -1, sw * 2, 1);
      ctx.restore();
    }
  }
  ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
  for (k = 0; k < 2; k++) {
    ctx.fillStyle = css(k ? C.night : C.fog, k ? 0.7 : 0.9, 1);
    ctx.beginPath(); ctx.moveTo(0, h);
    for (i = 0; i <= 96; i++) ctx.lineTo(i / 96 * w, hor - h * (k ? 0.02 + 0.07 * RIDGE[96 - i] : 0.03 + 0.17 * RIDGE[i]));
    ctx.lineTo(w, h); ctx.closePath(); ctx.fill();
  }
  g = ctx.createLinearGradient(0, hor, 0, h);
  colMix(flakeC, C.l1, C.l2, 0.5);
  g.addColorStop(0, css(flakeC, 0.10, 1)); g.addColorStop(1, css(flakeC, 0.42, 1));
  ctx.fillStyle = g; ctx.beginPath(); ctx.moveTo(0, h);
  for (i = 0; i <= 48; i++) ctx.lineTo(i / 48 * w, hor + h * 0.035 * (jnoise(i * 0.16, 8) + 0.4));
  ctx.lineTo(w, h); ctx.closePath(); ctx.fill();
}

viz.on('frame', function (f) {
  if (!f || !f.size) return;
  var dt = f.dt; if (!(dt > 0)) dt = 0.016; else if (dt > 0.25) dt = 0.25;
  stepAudio(f, dt);
  colTheme(f.theme); stepColours();
  if (gl && !glFailed) { if (glFrame()) drawGL(f, dt); if (!glFailed) return; }
  draw2d(f);
});
