// Smoke: three incense sticks on a black lacquer table, backlit like smoke
// photography. The air is a real fluid simulation on the graphics card; the
// smoke itself is three long silk-thin tubes carried by that air, added up into a soft volume.
// Left stick = bass, centre = mids, right = treble. Kicks flare the embers and
// send a dense coloured knot up each plume; snares are gusts, hats are sparks.
// The KIT: blocks are pasted from docs/viz-kit/kit.js.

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

//// KIT:mesh (only the parts used here)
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

// ---------------------------------------------------------------------------
// Smoke: shared audio and motion state (both renderers read this)
// ---------------------------------------------------------------------------
var NP = 3;                                   // plumes: bass, mid, treble
var S = {
  t: 0, reduced: false,
  bass: envNew(0.05, 0.34), mid: envNew(0.08, 0.42), treb: envNew(0.04, 0.24), level: envNew(0.18, 0.9),
  slowMid: envNew(0.7, 1.6),
  kick: beatNew(0.28), snare: beatNew(0.3, 0.16), hat: beatNew(0.16, 0.09), idle: idleNew(),
  flare: 0, puff: 0, puffRow: 0, haze: 0, light: 0, draught: 0, draughtPhase: 1.3, kickImp: 0,
  gust: 0, gustY: 1, gustDir: 1, gustImp: 0, rnd: 7,
  drive: new Float32Array(NP),                // 0..1 how hard each stick is burning
  ash: new Float32Array([0.62, 0.25, 0.85]), ashFall: 0
};
// Our own little generator, so chance does not depend on the frame rate.
function rnd() { S.rnd = (S.rnd * 16807) % 2147483647; return S.rnd / 2147483647; }

function stepAudio(f, dt) {
  var b = f.bands || {}, o = f.onset || {}, i;
  S.reduced = !!f.reducedMotion;
  S.t += dt;
  envStep(S.bass, b.bass || 0, dt); envStep(S.mid, b.mid || 0, dt); envStep(S.treb, b.treble || 0, dt);
  envStep(S.level, f.level || 0, dt); envStep(S.slowMid, b.mid || 0, dt);
  idleStep(S.idle, f.level || 0, dt);
  beatStep(S.kick, o.kick || 0, dt, 0.26); beatStep(S.snare, o.snare || 0, dt, 0.3); beatStep(S.hat, o.hat || 0, dt, 0.15);

  S.drive[0] += (clamp01(S.bass.v * 1.9) - S.drive[0]) * expK(dt, 0.05);
  S.drive[1] += (clamp01(S.mid.v * 1.9) - S.drive[1]) * expK(dt, 0.05);
  S.drive[2] += (clamp01(S.treb.v * 2.3) - S.drive[2]) * expK(dt, 0.05);

  var kp = S.kick.pulse * (S.reduced ? 0.35 : 1);
  S.flare += (kp - S.flare) * expK(dt, kp > S.flare ? (S.reduced ? 0.2 : 0.012) : 0.2);
  S.puff *= Math.exp(-dt / 0.1);
  S.kickImp = 0;
  if (S.kick.hit) {
    S.puff = Math.min(1, 0.45 + S.kick.strength) * (S.reduced ? 0.45 : 1);
    S.kickImp = Math.min(1, 0.35 + S.kick.strength) * (S.reduced ? 0.3 : 1);
  }
  S.puffRow += (S.puff - S.puffRow) * expK(dt, S.puff > S.puffRow ? 0.07 : 0.16);
  S.gustImp = 0;
  S.gust *= Math.exp(-dt / 0.35);
  if (S.snare.hit && !S.reduced) {
    S.gustDir = -S.gustDir; S.gustY = 0.75 + rnd() * 0.85;
    S.gustImp = 0.5 + S.snare.strength; S.gust = 1;
  }
  // Mids set how strongly the cross-draught leans on the plumes; its direction
  // swings slowly, a little faster while the mids are busy.
  S.draughtPhase += dt * (0.16 + S.slowMid.v * (S.reduced ? 0.15 : 0.6));
  var lean = 0.015 + S.slowMid.v * 0.17;
  S.draught += ((Math.sin(S.draughtPhase) * 0.75 + Math.sin(S.draughtPhase * 0.43 + 1.0) * 0.45) * lean - S.draught) * expK(dt, 0.7);
  S.haze += (clamp01(S.level.v * 1.35) - S.haze) * expK(dt, 0.8);
  S.light += (clamp01(S.level.v * 1.4) - S.light) * expK(dt, 0.25);
  // Ash grows on each tip for a minute or so, then drops.
  for (i = 0; i < NP; i++) S.ash[i] += dt / (52 + i * 13) * (0.7 + S.drive[i] * 0.8);
}

// ---------------------------------------------------------------------------
// WebGL2: the simulation
// ---------------------------------------------------------------------------
var ROWS = 560, COLS = 57, ROW_RATE = 84, REFL_ROWS = 150;      // the smoke sheets: rows are born ROW_RATE times a second
var H_TOP = 2.2;                               // the simulated air reaches this high (world units)
var VIEW_H = 2.0, EYE_Y = 0.62, FLOOR_FRAC = 0.15;

var GLSL_BICUBIC = [
  // Cubic B-spline filtering in four bilinear reads: no visible grid when a
  // small texture is spread over a big tile.
  'vec4 cubic(sampler2D t, vec2 uv, vec2 size){',
  '  vec2 p = uv * size - 0.5, i = floor(p), f = p - i, f2 = f * f, f3 = f2 * f;',
  '  vec2 w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0, w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0, w3 = f3 / 6.0, w2 = 1.0 - w0 - w1 - w3;',
  '  vec2 g0 = w0 + w1, g1 = w2 + w3, a = (i - 0.5 + w1 / g0) / size, b = (i + 1.5 + w3 / g1) / size;',
  '  return (texture(t, a) * g0.x + texture(t, vec2(b.x, a.y)) * g1.x) * g0.y + (texture(t, vec2(a.x, b.y)) * g0.x + texture(t, b) * g1.x) * g1.y;',
  '}', ''].join('\n');

var FS_HEAD = ['#version 300 es', 'precision highp float;', 'precision highp sampler2D;', 'in vec2 vUv;', 'out vec4 o;',
  'uniform vec2 uTexel;', 'uniform vec4 uDom;', ''].join('\n');   // uDom: x0, y0, width, height

// The steady air: a gentle rise plus the draught, which is still at the table.
var GLSL_AIR = [
  'uniform vec2 uAir;',
  'vec2 air(float y){ return vec2(uAir.x * smoothstep(0.25, 1.9, y), uAir.y * smoothstep(0.05, 0.35, y)); }', ''].join('\n');

var FS_CURL = FS_HEAD + [
  'uniform sampler2D uVel;',
  'void main(){',
  '  float l = texture(uVel, vUv - vec2(uTexel.x, 0.0)).y, r = texture(uVel, vUv + vec2(uTexel.x, 0.0)).y;',
  '  float b = texture(uVel, vUv - vec2(0.0, uTexel.y)).x, t = texture(uVel, vUv + vec2(0.0, uTexel.y)).x;',
  '  float h = uDom.w * uTexel.y;',
  '  o = vec4((r - l - t + b) / (2.0 * h), 0.0, 0.0, 1.0);',
  '}'].join('\n');

var FS_VEL = FS_HEAD + GLSL_AIR + [
  'uniform sampler2D uVel, uCurl, uDye;',
  'uniform float uDt, uVort, uBuoy;',
  'uniform vec4 uEm[3];',                      // x, y, heat, haze per second
  'uniform vec4 uEm2[3];',                     // tint per second, impulse, radius, side push
  'uniform vec4 uGust;',                       // speed, height, unused, unused
  'void main(){',
  '  vec2 p = uDom.xy + vUv * uDom.zw;',
  '  vec2 v0 = texture(uVel, vUv).xy;',
  '  vec2 q = vUv - (v0 + air(p.y)) * uDt / uDom.zw;',
  '  vec2 v = texture(uVel, q).xy;',
  '  float T = texture(uDye, vUv).b;',
  '  v.y += uBuoy * T * uDt;',
  // Vorticity confinement: hands back the fine curls the grid smooths away.
  '  float c = texture(uCurl, vUv).x;',
  '  float cl = abs(texture(uCurl, vUv - vec2(uTexel.x, 0.0)).x), cr = abs(texture(uCurl, vUv + vec2(uTexel.x, 0.0)).x);',
  '  float cb = abs(texture(uCurl, vUv - vec2(0.0, uTexel.y)).x), ct = abs(texture(uCurl, vUv + vec2(0.0, uTexel.y)).x);',
  '  vec2 g = vec2(cr - cl, ct - cb); g /= length(g) + 1e-3;',
  '  v += vec2(g.y, -g.x) * c * uVort * (uDom.w * uTexel.y) * uDt;',
  '  for (int i = 0; i < 3; i++){',
  '    vec2 d = (p - uEm[i].xy - vec2(0.0, 0.03)) / uEm2[i].z;',
  '    float w = exp(-dot(d, d) * 0.45);',
  '    v.y += uEm2[i].y * w;',
  '    v.x += uEm2[i].w * w * uDt;',
  '  }',
  '  float gy = (p.y - uGust.y) / 0.3;',
  '  v.x += uGust.x * exp(-gy * gy);',
  '  v *= exp(-uDt * 0.42);',
  '  v *= min(1.0, 2.6 / (length(v) + 1e-4));',
  '  o = vec4(v, 0.0, 1.0);',
  '}'].join('\n');

var FS_DIV = FS_HEAD + [
  'uniform sampler2D uVel;',
  'void main(){',
  '  float l = texture(uVel, vUv - vec2(uTexel.x, 0.0)).x, r = texture(uVel, vUv + vec2(uTexel.x, 0.0)).x;',
  '  float b = texture(uVel, vUv - vec2(0.0, uTexel.y)).y, t = texture(uVel, vUv + vec2(0.0, uTexel.y)).y;',
  '  if (vUv.y < uTexel.y) b = -texture(uVel, vUv).y;',      // the table top stops the air
  '  o = vec4(0.5 * (r - l + t - b), 0.0, 0.0, 1.0);',
  '}'].join('\n');

var FS_JACOBI = FS_HEAD + [
  'uniform sampler2D uP, uDiv;',
  'uniform float uKeep;',
  'void main(){',
  '  if (vUv.x < uTexel.x || vUv.x > 1.0 - uTexel.x || vUv.y > 1.0 - uTexel.y) { o = vec4(0.0); return; }',   // open sides and top
  '  float s = texture(uP, vUv - vec2(uTexel.x, 0.0)).x + texture(uP, vUv + vec2(uTexel.x, 0.0)).x + texture(uP, vUv - vec2(0.0, uTexel.y)).x + texture(uP, vUv + vec2(0.0, uTexel.y)).x;',
  '  o = vec4((s * uKeep - texture(uDiv, vUv).x) * 0.25, 0.0, 0.0, 1.0);',
  '}'].join('\n');

var FS_GRAD = FS_HEAD + [
  'uniform sampler2D uP, uVel;',
  'void main(){',
  '  vec2 g = vec2(texture(uP, vUv + vec2(uTexel.x, 0.0)).x - texture(uP, vUv - vec2(uTexel.x, 0.0)).x, texture(uP, vUv + vec2(0.0, uTexel.y)).x - texture(uP, vUv - vec2(0.0, uTexel.y)).x);',
  '  o = vec4(texture(uVel, vUv).xy - 0.5 * g, 0.0, 1.0);',
  '}'].join('\n');

// Haze, accent-tinted haze and heat, carried by the flow.
var FS_DYE = FS_HEAD + GLSL_AIR + [
  'uniform sampler2D uVel, uDye;',
  'uniform float uDt;',
  'uniform vec4 uEm[3];',
  'uniform vec4 uEm2[3];',
  'uniform vec3 uKeep3;',
  'void main(){',
  '  vec2 p = uDom.xy + vUv * uDom.zw;',
  '  vec2 q = vUv - (texture(uVel, vUv).xy + air(p.y)) * uDt / uDom.zw;',
  '  vec3 d = texture(uDye, q).rgb * uKeep3;',
  '  for (int i = 0; i < 3; i++){',
  '    vec2 r = (p - uEm[i].xy) / uEm2[i].z;',
  '    float w = exp(-dot(r, r));',
  '    d.r += uEm[i].w * w * uDt;',
  '    d.g += uEm2[i].x * w * uDt;',
  '    d.b = max(d.b, uEm[i].z * exp(-dot(r, r) * 0.28));',
  '  }',
  '  o = vec4(d, 1.0);',
  '}'].join('\n');

// The crisp part of the smoke. Each plume is a sheet of points, like a strip of
// silk pulled out of the ember; every point drifts with the simulated air. One
// texel is one point: x = birth slot (a ring), y = place across the strip.
var FS_SHEET = ['#version 300 es', 'precision highp float;', 'precision highp sampler2D;', 'precision highp int;',
  'in vec2 vUv;', 'out vec4 o;', 'uniform vec4 uDom;', GLSL_AIR, GLSL_NOISE,
  'uniform sampler2D uPos, uVel;',
  'uniform ivec4 uRing;',                      // newest slot, rows, columns, 1 = lay out from scratch
  'uniform float uFrac, uRate, uDt, uTime;',
  'uniform vec4 uSeed[3];',                    // ember x, y, z, width
  'uniform vec4 uTwist[3];',                   // cos, sin of the strip, start speed, noise frequency
  'uniform float uSwell, uSpread;', 'uniform int uBorn;',
  'uniform vec3 uStir;',                       // flutter per plume
  // A swirling flow made of sines (no divergence, no kinks), in three sizes.
  'vec3 abc(vec3 p){ return vec3(sin(p.z) + cos(p.y), sin(p.x) * 0.8 + cos(p.z), sin(p.y) + cos(p.x) * 0.8); }',
  'const mat3 TURN = mat3(0.36, 0.48, -0.8, -0.8, 0.6, 0.0, 0.48, 0.64, 0.6);',
  'vec3 flow(vec3 p, float age, int k){',
  '  vec2 uv = (p.xy - uDom.xy) / uDom.zw;',
  // Read the air a few cells wide: smoke this fine should bend, not jitter.
  '  vec2 e = vec2(0.034, 0.0);',
  '  vec2 s = texture(uVel, uv).xy * 0.28;',
  '  s += (texture(uVel, uv + e.xy / uDom.zw).xy + texture(uVel, uv - e.xy / uDom.zw).xy + texture(uVel, uv + e.yx / uDom.zw).xy + texture(uVel, uv - e.yx / uDom.zw).xy) * 0.18;',
  '  float hi = smoothstep(0.85, 1.6, p.y);',
  // High up the smoke has cooled: it slows and spreads, so the curls stay in view.
  '  s = s * 0.9 * vec2(1.0, 1.0 - 0.45 * hi) + air(p.y) * vec2(1.0, 1.0 - 0.4 * hi);',
  '  s.x += (p.x - uSeed[k].x) * (uSpread + 0.12 * hi);',
  '  float a = smoothstep(0.35, 1.9, age);',
  '  float fr = uTwist[k].w;',
  '  vec3 q = p * fr + vec3(float(k) * 7.3, -uTime * 0.2 * fr, uTime * 0.07);',
  '  vec3 q1 = TURN * q * 1.9, q2 = TURN * (TURN * q) * 4.1, q3 = TURN * q2 * 2.1 + 5.0;',
  '  vec3 c = (abc(q1) * TURN) * 0.42 + (abc(q2 + sin(q1.yzx) * 0.8) * TURN * TURN) * 0.3 * a + (abc(q3) * TURN) * 0.12 * a * a;',
  '  c.z *= 0.8;',
  '  return vec3(s, 0.0) + c * (uStir[k] * (0.05 + a));',
  '}',
  'void main(){',
  '  ivec2 c = ivec2(gl_FragCoord.xy);',
  '  int k = c.y / uRing.z, col = c.y - k * uRing.z;',
  '  int back = (uRing.x - c.x + uRing.y) % uRing.y;',
  '  float age = (float(back) + uFrac) / uRate;',
  '  float u = float(col) / float(uRing.z - 1) * 6.2831853;',
  // A flattened tube: incense smoke is hollow, so its edges read brighter.
  '  vec2 el = vec2(cos(u) * 0.5, sin(u) * 0.2) * uSeed[k].w * 0.22; ',
  '  vec3 seed = uSeed[k].xyz + vec3(uTwist[k].x * el.x - uTwist[k].y * el.y, 0.0, uTwist[k].y * el.x + uTwist[k].x * el.y);',
  // The very first picture: a drawn plume that already bends and opens.
  '  if (uRing.w == 1) {',
  '    float b = smoothstep(0.4, 3.2, age), h = float(k) * 2.1;',
  '    vec3 off = vec3(sin(age * 1.9 + h) * 0.17 + sin(age * 4.6 + h * 1.7 + u * 0.4) * 0.06, sin(age * 3.7 + h) * 0.07, cos(age * 2.3 + h) * 0.1) * b;',
  '    o = vec4(seed + (seed - uSeed[k].xyz) * (1.5 + 5.0 * b) + off + vec3(0.0, age * (0.36 - 0.08 * b), 0.0), 1.0); return;',
  '  }',
  // Counted, not judged by age: a rounding error here left a row at the spot its
  // slot held seven seconds ago, which drew a long shard through the plume.
  '  if (back < uBorn) { o = vec4(seed + vec3(0.0, uTwist[k].z * age, 0.0), 1.0); return; }',
  '  vec3 p = texelFetch(uPos, c, 0).xyz;',
  '  vec3 m = p + flow(p, age, k) * uDt * 0.5;',
  // Close to the ember the hot jet drives the smoke straight up.
  '  vec3 v = flow(m, age, k);',
  '  v.y = max(v.y, uTwist[k].z * (1.0 - smoothstep(0.0, 0.5, age)));',
  // The tube swells as it cools, pushing away from its far side.
  '  int half_ = (uRing.z - 1) / 2, opp = col >= half_ ? col - half_ : col + half_;',
  '  vec3 w = p - texelFetch(uPos, ivec2(c.x, k * uRing.z + opp), 0).xyz;',
  '  float wl = length(w);',
  '  v += w * uSwell * (1.0 - smoothstep(0.12, 0.32, wl)) * smoothstep(0.1, 0.6, age);',
  // It leaves the ember as a thread and opens to its full width just above.
  '  v += w * 9.0 * clamp(1.0 - wl / uSeed[k].w, 0.0, 1.0) * (1.0 - smoothstep(0.35, 0.8, age));',
  '  o = vec4(p + v * uDt, 1.0);',
  '}'].join('\n');

// ---------------------------------------------------------------------------
// WebGL2: drawing
// ---------------------------------------------------------------------------
var GLSL_ROOM = [
  'uniform vec3 uKeyCol, uFillCol, uAmb;',
  'uniform vec4 uRoom;',                       // half width of the view, light amount, time, kick
  // The dark wall, with two soft pools of light: this is the backlight.
  'vec3 room(vec2 p){',
  '  vec2 a = (p - vec2(-uRoom.x * 0.42, 1.25)) / vec2(uRoom.x * 0.62 + 0.35, 1.15);',
  '  vec2 b = (p - vec2(uRoom.x * 0.5, 0.95)) / vec2(uRoom.x * 0.52 + 0.3, 1.0);',
  '  return uAmb + uKeyCol * exp(-dot(a, a) * 1.5) * uRoom.y + uFillCol * exp(-dot(b, b) * 1.6) * uRoom.y;',
  '}', ''].join('\n');

var FS_STAGE = ['#version 300 es', 'precision highp float;', 'in vec2 vUv;', 'in vec3 vRay;', 'out vec4 o;',
  GLSL_NOISE, GLSL_ROOM,
  'uniform sampler2D uRefl;',
  'uniform vec3 uCamPos;',
  'uniform vec4 uLamp[3];',                    // ember x, y, z, brightness
  'uniform vec4 uFoot[3];',                    // bowl x, z, radius, on
  'uniform vec3 uEmber;',
  'uniform vec2 uReflPx;',
  'const float WALL = -2.3, EDGE = -1.35;',
  'void main(){',
  '  vec3 d = normalize(vRay);',
  '  float tw = (WALL - uCamPos.z) / d.z;',
  '  vec3 w = uCamPos + d * tw;',
  '  float plaster = fbm2(w.xy * 3.1, 4);',
  '  vec3 col = room(w.xy) * (0.72 + 0.55 * plaster);',
  '  float tt = d.y < 0.0 ? -uCamPos.y / d.y : 1e6;',
  '  vec3 p = uCamPos + d * tt;',
  '  if (d.y < 0.0 && p.z > EDGE) {',
  '    float f = 1.0 - max(-d.y, 0.0); f = 0.05 + 0.95 * f * f * f * f * f;',
  '    float grain = vnoise2(p.xz * vec2(3.0, 46.0)) * 0.6 + vnoise2(p.xz * vec2(9.0, 150.0)) * 0.4;',
  '    vec3 rd = vec3(d.x, -d.y, d.z);',
  '    vec3 rw = p + rd * ((WALL - p.z) / rd.z);',
  '    vec3 mirror = room(rw.xy) * 0.75;',
  '    float r = clamp(0.35 + max(p.z, 0.0) * 1.2, 0.0, 2.6);',
  '    vec2 uv = vUv + (vec2(grain, vnoise2(p.xz * 21.0)) - 0.5) * vec2(0.0012, 0.004);',
  '    vec3 s = texture(uRefl, uv).rgb * 0.22;',
  '    for (int i = 1; i <= 4; i++){',
  '      float k = float(i) * r; float wt = 0.2 - float(i) * 0.026;',
  '      vec2 e = vec2(uReflPx.x * k * 0.45, uReflPx.y * k * 1.7);',
  '      s += (texture(uRefl, uv + e).rgb + texture(uRefl, uv - e).rgb + texture(uRefl, uv + vec2(-e.x, e.y)).rgb + texture(uRefl, uv + vec2(e.x, -e.y)).rgb) * wt * 0.36;',
  '    }',
  '    mirror += s;',
  '    float sh = 1.0;',
  '    vec3 lamp = vec3(0.0);',
  '    for (int i = 0; i < 3; i++){',
  '      vec2 q = (p.xz - uFoot[i].xy) / (uFoot[i].z * 1.25);',
  '      sh *= 1.0 - uFoot[i].w * 0.8 * exp(-dot(q, q) * 1.6);',
  '      vec3 l = uLamp[i].xyz - p; float l2 = dot(l, l);',
  '      lamp += uEmber * uLamp[i].w * (l.y / sqrt(l2)) / (0.05 + l2) * 0.0016;',
  // Each ember's long soft streak in the lacquer.
  '      vec3 H = normalize(l / sqrt(l2) - d); H.xz += (vec2(grain) - 0.5) * vec2(0.012, 0.05); float e2 = dot(H.xz, H.xz) / max(H.y * H.y, 1e-3);',
  '      lamp += uEmber * uLamp[i].w * (exp(-e2 * 420.0) * 0.16 + exp(-e2 * 60.0) * 0.02);',
  '    }',
  '    col = (uAmb * 0.6 + lamp) * (0.55 + grain * 0.9) * sh + mirror * f * (0.78 + 0.3 * grain) * mix(1.0, sh, 0.6);',
  // The far edge of the table catches the light as one thin line.
  '    float ed = (p.z - EDGE);',
  '    col += room(vec2(p.x, 0.75)) * exp(-ed * ed * 900.0) * 0.6;',
  '  }',
  '  o = vec4(col, 1.0);',
  '}'].join('\n');

var VS_PROP = ['#version 300 es', 'precision highp float;',
  'layout(location=0) in vec3 aPos;', 'layout(location=1) in vec3 aNrm;',
  'uniform mat4 uVP, uModel;', 'uniform vec3 uScale;', 'uniform vec3 uBend;', 'uniform float uFlip;',
  'out vec3 vW, vN, vL;',
  'void main(){',
  '  vec3 p = aPos * uScale;',
  '  float k = aPos.y * aPos.y;',
  '  p.xz += uBend.xy * k; p.y -= uBend.z * k;',
  '  vec4 w = uModel * vec4(p, 1.0);',
  '  vN = mat3(uModel) * (aNrm / uScale);',
  '  vL = aPos; vW = w.xyz;',
  '  w.y *= uFlip;',
  '  gl_Position = uVP * w;',
  '}'].join('\n');

var FS_PROP = ['#version 300 es', 'precision highp float;', 'in vec3 vW, vN, vL;', 'out vec4 o;',
  GLSL_NOISE, GLSL_LIGHT, GLSL_ROOM,
  'uniform int uMat;',                         // 0 brass, 1 ash bed, 2 stick, 3 burning tip
  'uniform vec3 uCamPos, uBrass, uEmber, uHot;',
  'uniform vec4 uLamp[3];',
  'uniform vec4 uTip;',                        // glow, length, seed, unused
  'void main(){',
  '  vec3 V = normalize(uCamPos - vW), N = normalize(vN);',
  '  if (dot(N, V) < 0.0) N = -N;',
  '  vec3 alb = vec3(0.05), emit = vec3(0.0); float rough = 0.6, metal = 0.0;',
  '  if (uMat == 0) {',
  '    float an = atan(vL.x, vL.z);',
  '    float ham = vnoise2(vec2(an * 9.0, vL.y * 70.0));',
  '    float ring = smoothstep(0.35, 0.5, abs(fract(vL.y * 62.0) - 0.5)) * smoothstep(0.03, 0.036, vL.y) * (1.0 - smoothstep(0.062, 0.068, vL.y));',
  '    N = normalize(N + (vec3(vnoise2(vec2(an * 14.0, vL.y * 90.0)), ham, vnoise2(vec2(an * 13.0 + 9.0, vL.y * 80.0))) - 0.5) * 0.16);',
  '    alb = uBrass * (0.8 + 0.3 * ham) * (1.0 - 0.6 * ring); rough = 0.27 + 0.2 * ham; metal = 1.0;',
  '  } else if (uMat == 1) {',
  '    float n = fbm2(vW.xz * 60.0, 4);',
  '    N = normalize(N + (vec3(vnoise2(vW.xz * 90.0), 0.5, vnoise2(vW.xz * 90.0 + 31.0)) - 0.5) * 1.1);',
  '    alb = vec3(0.34, 0.33, 0.32) * (0.4 + 1.1 * n); rough = 1.0;',
  '  } else if (uMat == 2) {',
  '    float coat = smoothstep(0.24, 0.26, vL.y);',
  '    float n = vnoise2(vec2(atan(vL.x, vL.z) * 3.0, vL.y * 90.0));',
  '    alb = mix(vec3(0.36, 0.22, 0.12), vec3(0.11, 0.09, 0.08), coat) * (0.6 + 0.8 * n);',
  '    float up = max((1.0 - vL.y) * uTip.y, 0.0);',
  '    emit = uEmber * uTip.x * exp(-up * 110.0) * (0.5 + n);',
  '    alb = mix(alb, vec3(0.012), exp(-up * 40.0));',
  '  } else {',
  '    float y = vL.y * uTip.y;',
  '    float n = vnoise3(vec3(vL.xz * 2.6, y * 170.0 + uTip.z)), n2 = vnoise3(vec3(vL.xz * 5.0 + 3.0, y * 330.0 + uTip.z));',
  '    alb = vec3(0.46, 0.45, 0.44) * (0.35 + 0.6 * n + 0.35 * n2); rough = 1.0;',
  '    float g = 1.0 - smoothstep(0.010, 0.030, y + (n - 0.5) * 0.016);',
  '    emit = mix(uEmber, uHot, g * g * 0.55) * uTip.x * g * (0.35 + 1.3 * n * n + 0.4 * n2);',
  '    alb *= 1.0 - g * 0.8;',
  '  }',
  '  vec3 L1 = normalize(vec3(-uRoom.x * 0.5, 1.7, -2.0) - vW), L2 = normalize(vec3(uRoom.x * 0.6, 1.4, -1.9) - vW);',
  '  vec3 c = pbrDirect(N, V, L1, alb, rough, metal, uKeyCol * uRoom.y * 26.0) + pbrDirect(N, V, L2, alb, rough, metal, uFillCol * uRoom.y * 24.0);',
  '  for (int i = 0; i < 3; i++){',
  '    vec3 l = uLamp[i].xyz - vW; float l2 = dot(l, l);',
  '    c += pbrDirect(N, V, l / sqrt(l2), alb, max(rough, 0.35), metal, uEmber * uLamp[i].w * 0.055 / (0.012 + l2));',
  '  }',
  '  if (metal > 0.5) {',
  '    vec3 R = reflect(-V, N);',
  '    float hz = R.y / max(length(R.xz), 0.05);',
  '    vec3 e = room(vec2(R.x * uRoom.x * 1.1, clamp(0.55 + hz * 1.6, -1.0, 2.4)));',
  '    float up = smoothstep(0.35, 0.95, R.y);',
  '    c += alb * (e * (R.y > -0.05 ? 3.4 : 0.7) + (uKeyCol + uFillCol) * up * uRoom.y * 1.3);',
  '  } else c += alb * (uAmb * 1.5 + (uKeyCol + uFillCol) * uRoom.y * 0.5) * hemiAO(N);',
  // A little silver from the front keeps the metal readable against the dark.
  '  c += pbrDirect(N, V, normalize(vec3(-0.5, 0.75, 0.8)), alb, max(rough, 0.35), metal, vec3(0.95, 0.97, 1.0) * uRoom.y);',
  '  c *= 0.35 + 0.65 * smoothstep(0.0, 0.06, vW.y);',
  '  o = vec4(c + emit, 1.0);',
  '}'].join('\n');

var VS_SHEET = ['#version 300 es', 'precision highp float;', 'precision highp int;', 'precision highp sampler2D;',
  'layout(location=0) in vec2 aRC;',           // row (0 = just born), column
  'uniform sampler2D uPos, uRow;',
  'uniform mat4 uVP;', 'uniform ivec4 uRing;', 'uniform float uFrac, uRate, uFlip, uMass;', 'uniform vec2 uHalf;',
  'uniform vec3 uCamPos;', 'uniform vec4 uLamp[3];', 'uniform vec2 uTop;',
  'out vec4 vA;',                              // thickness, across, birth time, tint
  'out vec4 vB;',                              // slant, ember glow, height, age
  'vec3 at(int r, int c){ return texelFetch(uPos, ivec2((uRing.x - r + uRing.y) % uRing.y, c + gl_InstanceID * uRing.z), 0).xyz; }',
  'vec2 flat2(vec3 p){ vec4 q = uVP * vec4(p.x, p.y * uFlip, p.z, 1.0); return q.xy / max(q.w, 0.1) * uHalf; }',
  'void main(){',
  '  int r = int(aRC.x), c = int(aRC.y), R = uRing.y - 1, C = uRing.z - 1;',
  '  int r0 = max(r - 1, 0), r1 = min(r + 1, R), c0 = c == 0 ? C - 1 : c - 1, c1 = c == C ? 1 : c + 1;',
  '  vec3 p = at(r, c), pr0 = at(r0, c), pr1 = at(r1, c), pc0 = at(r, c0), pc1 = at(r, c1);',
  '  vec2 f0 = flat2(p), fc0 = flat2(pc0), fc1 = flat2(pc1), fr0 = flat2(pr0), fr1 = flat2(pr1);',
  '  vec2 du = (fc1 - fc0) / 2.0, dv = (fr1 - fr0) / float(r1 - r0);',
  '  vec4 at4 = texelFetch(uRow, ivec2((uRing.x - r + uRing.y) % uRing.y, gl_InstanceID), 0);',
  '  float age = (float(r) + uFrac) / uRate;',
  // Conserved smoke: a patch that is stretched thins out, one that is squeezed
  // or seen edge-on turns dense. That alone draws the bright folds.
  '  float cell = at4.x / (uRate * float(C));',
  '  float lu = length(du), lv = length(dv);',
  '  float area = max(abs(du.x * dv.y - du.y * dv.x), lu * lv * 0.07);',
  // A patch pulled too far has dispersed: let it go before its triangles show.
  // Judged by the longest edge that touches this point, so BOTH ends of a long
  // edge are clear and no stretched triangle can ever be seen.
  '  float eu = max(max(distance(f0, fc0), distance(f0, fc1)), 1e-6), ev = max(distance(f0, fr0), distance(f0, fr1));',
  '  float torn = (1.0 - smoothstep(0.012, 0.05, eu)) * (1.0 - smoothstep(0.018, 0.06, ev));',
  '  float soft = (lu + lv) * 0.0026 + 2e-6;',
  '  float sig = cell / (area + soft + cell * 0.3) * torn;',
  '  float life = 1.0 - smoothstep(0.62, 1.0, float(r) / float(R));',
  '  float u = float(c) / float(C);',
  '  sig *= life * exp(-age * 0.1) * (0.11 + 0.89 * smoothstep(0.25, 2.0, age));',
  // It dissolves before it reaches the top of the picture, raggedly.
  '  float edge = sin(p.x * 5.0 + at4.w * 1.7) * 0.06 + sin(p.x * 11.0 - at4.w * 2.9 + float(gl_InstanceID)) * 0.04;',
  '  sig *= 1.0 - smoothstep(uTop.x, uTop.y, p.y + edge);',
  '  vec3 N = normalize(cross(pc1 - pc0, pr1 - pr0) + vec3(0.0, 0.0, 1e-9));',
  '  if (N.z < 0.0) N = -N;',
  '  vec3 l = p - uLamp[gl_InstanceID].xyz;',
  '  vA = vec4(sig * uMass, u, at4.w, at4.y);',
  '  vB = vec4(N.x, uLamp[gl_InstanceID].w * 0.55 * exp(-dot(l, l) * 60.0), p.y, age);',
  '  gl_Position = uVP * vec4(p.x, p.y * uFlip, p.z, 1.0);',
  '}'].join('\n');

var FS_SHEET_DRAW = ['#version 300 es', 'precision highp float;', 'in vec4 vA;', 'in vec4 vB;', 'out vec4 o;',
  GLSL_NOISE,
  'uniform vec3 uSilver, uKeyTint, uFillTint, uPuffCol, uEmber;', 'uniform float uLight, uDirect;',
  'void main(){',
  '  float s = max(vA.x, 0.0);',
  // Uneven density that belongs to the strip itself, so it folds as it folds:
  // broad soft patches first, only a trace of fine thread.
  '  float q = abs(vA.y - 0.5);',
  '  float st = vnoise2(vec2(q * 9.0, vA.z * 3.1)) * 0.5 + vnoise2(vec2(q * 21.0 + 5.0, vA.z * 6.7)) * 0.27 + vnoise2(vec2(q * 58.0 + 9.0, vA.z * 3.0)) * 0.23;',
  '  s *= 0.16 + 5.0 * st * st * st * 1.35;',
  '  float a = vB.x;',
  '  float kl = smoothstep(0.15, -0.75, a), fl = smoothstep(-0.15, 0.75, a);',
  '  vec3 c = uSilver * 0.42 + uKeyTint * kl * 1.15 + uFillTint * fl * 1.15;',
  '  c *= uLight * (0.55 + 0.45 * smoothstep(0.2, 1.1, vB.z));',
  '  c += uPuffCol * vA.w;',
  '  c += uEmber * vB.y;',
  // Normally this only ADDS UP how much smoke lies along each line of sight; the
  // light is worked out once, in FS_SMOKE. The table's mirror image skips that.
  '  if (uDirect > 0.5) { float th = 1.0 - exp(-s * 1.4); o = vec4(c * th, th * 0.35); }',
  '  else o = vec4(c * s, s);',
  '}'].join('\n');

// A small soft copy of the smoke, for its body and for the light it scatters.
var FS_SOFT = ['#version 300 es', 'precision highp float;', 'in vec2 vUv;', 'out vec4 o;', 'uniform sampler2D uTex;', 'uniform vec2 uStep;',
  'void main(){',
  '  o = texture(uTex, vUv) * 0.25;',
  '  o += (texture(uTex, vUv + uStep) + texture(uTex, vUv - uStep) + texture(uTex, vUv + vec2(uStep.x, -uStep.y)) + texture(uTex, vUv + vec2(-uStep.x, uStep.y))) * 0.125;',
  '  o += (texture(uTex, vUv + vec2(uStep.x * 2.0, 0.0)) + texture(uTex, vUv - vec2(uStep.x * 2.0, 0.0)) + texture(uTex, vUv + vec2(0.0, uStep.y * 2.0)) + texture(uTex, vUv - vec2(0.0, uStep.y * 2.0))) * 0.0625;',
  '}'].join('\n');

// The smoke as a thin volume: total thickness in, light out. Near the ember it
// is a sharp thread; the higher it gets the more it diffuses into its soft copy.
var FS_SMOKE = ['#version 300 es', 'precision highp float;', 'in vec2 vUv;', 'out vec4 o;', GLSL_NOISE,
  'uniform sampler2D uTex, uSoft;', 'uniform vec4 uPx;', 'uniform vec4 uS;',    // texel sizes | half width, view height, time, amount
  'void main(){',
  '  vec2 p = vec2((vUv.x * 2.0 - 1.0) * uS.x, (vUv.y - 0.15) * uS.y);',
  '  float up = smoothstep(0.55, 1.6, p.y);',
  '  vec2 e = uPx.xy * (0.4 + 0.75 * up);',
  '  vec4 a = texture(uTex, vUv) * 0.28 + (texture(uTex, vUv + e) + texture(uTex, vUv - e) + texture(uTex, vUv + vec2(e.x, -e.y)) + texture(uTex, vUv + vec2(-e.x, e.y))) * 0.18;',
  '  vec2 g = uPx.zw * 0.8;',
  '  vec4 b = (texture(uSoft, vUv + g) + texture(uSoft, vUv - g) + texture(uSoft, vUv + vec2(g.x, -g.y)) + texture(uSoft, vUv + vec2(-g.x, g.y))) * 0.25;',
  '  if (b.a < 1e-4 && a.a < 1e-4) { o = vec4(0.0); return; }',
  '  vec4 d = mix(a, b, 0.12 + 0.28 * up);',
  '  vec3 c = d.rgb / max(d.a, 1e-5);',
  '  float n = fbm2(p * 5.5 - vec2(0.0, uS.z * 0.3), 3);',
  '  float s = d.a * uS.w * mix(1.0, 0.25 + 1.5 * n, 0.35 + 0.5 * up);',
  '  float th = 1.0 - exp(-s);',
  // Dense folds stand out against their own soft surroundings: bright thin edges.
  '  float rim = clamp((a.a - b.a) / (a.a + b.a + 0.12), 0.0, 1.0);',
  '  o = vec4(c * th * (0.5 + 0.26 * th + 0.75 * rim), th * 0.4);',
  '}'].join('\n');

var VS_HAZE = ['#version 300 es', 'uniform mat4 uVP;', 'uniform vec4 uDom;', 'out vec2 vUv;', 'out vec2 vP;',
  'void main(){ vec2 c = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)); vUv = c; vP = uDom.xy + c * uDom.zw; gl_Position = uVP * vec4(vP, -0.06, 1.0); }'].join('\n');
var FS_HAZE = ['#version 300 es', 'precision highp float;', 'in vec2 vUv, vP;', 'out vec4 o;',
  GLSL_NOISE, GLSL_BICUBIC,
  'uniform sampler2D uDye;', 'uniform vec2 uSize;', 'uniform vec3 uSilver, uKeyTint, uFillTint, uPuffCol;', 'uniform vec4 uH;',   // half width, light, time, unused
  'void main(){',
  '  vec4 d = cubic(uDye, vUv, uSize);',
  '  float n = fbm2(vP * 4.0 - vec2(0.0, uH.z * 0.16), 3);',
  '  float k = max(d.r, 0.0) * (0.55 + 0.9 * n);',
  '  float side = smoothstep(-0.7, 0.7, vP.x / uH.x);',
  '  vec3 c = (uSilver * 0.45 + mix(uKeyTint, uFillTint, side) * 0.8) * uH.y;',
  '  k = (1.0 - exp(-k)) * smoothstep(0.42, 1.15, vP.y);',
  '  float t = 1.0 - exp(-max(d.g, 0.0) * (0.6 + 0.8 * n)); t *= smoothstep(0.42, 0.9, vP.y);',
  '  float top = 1.0 - 0.8 * smoothstep(1.0, 1.7, vP.y);',
  '  o = vec4(c * k + uPuffCol * t * 0.32, k * 0.25) * top;',
  '}'].join('\n');

// Sparks, dust in the light and the glow around each ember: camera-facing quads.
var VS_DOT = ['#version 300 es', 'precision highp float;',
  'layout(location=4) in vec4 aP;', 'layout(location=5) in vec4 aC;',    // xyz size | rgb stretch
  'uniform mat4 uVP;', 'uniform vec2 uHalf;', 'uniform float uFlip;', 'out vec2 vQ;', 'out vec3 vC;',
  'void main(){',
  '  vec2 q = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0 - 1.0;',
  '  vQ = q; vC = aC.rgb;',
  '  gl_Position = uVP * vec4(aP.x, aP.y * uFlip, aP.z, 1.0);',
  '  gl_Position.xy += q * aP.w / uHalf * 4.7;',
  '}'].join('\n');
var FS_DOT = ['#version 300 es', 'precision highp float;', 'in vec2 vQ;', 'in vec3 vC;', 'out vec4 o;',
  'void main(){ float r = dot(vQ, vQ); if (r > 1.0) discard; float g = exp(-r * 5.0) * (1.0 - r); o = vec4(vC * g, 0.0); }'].join('\n');

var gov = govNew({ budgetMs: 8 });
var Q_JACOBI = [18, 16, 14, 12, 10], Q_MSAA = [4, 4, 2, 0, 0];
var POST = { exposure: 1.0, bloom: 0.75, threshold: 1.05, knee: 0.5, radius: 1.1, vignette: 0.5, grain: 0.022, aberration: 0, saturation: 1, time: 0 };
var cam = camNew(24, 0.2, 40);
var G = null, glFailed = false, builtGen = -1;
var L = { halfW: 1.78, aspect: 0, want: 0, wait: 0, fan: false, nx: 0, ny: 0 };
var dom = new Float32Array([-2, 0, 4, H_TOP]);
var em = new Float32Array(12), em2 = new Float32Array(12), seeds = new Float32Array(12), twist = new Float32Array(12);
var stir = new Float32Array(3), lamps = new Float32Array(12), foot = new Float32Array(12), rowAttr = new Float32Array(12);
var stickM = [m4(), m4(), m4()], bowlM = [m4(), m4(), m4()], tipM = [m4(), m4(), m4()], flakeM = m4();
var stickLen = new Float32Array(3), tmpM = m4();
var flake = { on: false, x: 0, y: 0, z: 0, vy: 0, vx: 0, a: 0, len: 0, rest: 0, floor: 0 };
var WARM = 26, WARM_STEPS = 3, warm = 0;        // warm-up frames left, extra steps in each
var rowHead = 0, rowFrac = 0, rowBirth = 0, ping = { v: 0, d: 0, p: 0, s: 0 };
var NDOT = 160, NSPARK = 40, dots = new Float32Array(NDOT * 8), sparks = [], sparkAt = 0, dotN = 0;
for (var si = 0; si < NSPARK; si++) sparks.push({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0, max: 1 });
var cKey = new Float32Array(3), cFill = new Float32Array(3), cAmb = new Float32Array(3), cSilver = new Float32Array(3), cEmber = new Float32Array(3), cHot = new Float32Array(3);
var cKeyT = new Float32Array(3), cFillT = new Float32Array(3), cPuff = new Float32Array(3), cBrass = new Float32Array(3), cTmp = new Float32Array(3);
var BRASS = [0.83, 0.58, 0.29], GREY = [0.78, 0.8, 0.84], WHITE = [1, 1, 1], ZERO3 = [0, 0, 0], ONE3 = [1, 1, 1];

function floatTex(w, h, fmt, type, internal, filter) {
  var t = gl.createTexture(), f = gl.createFramebuffer();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texStorage2D(gl.TEXTURE_2D, 1, internal, w, h);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindFramebuffer(gl.FRAMEBUFFER, f);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('float target not supported');
  gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
  return { tex: t, fbo: f, w: w, h: h };
}
function dropTex(t) { if (t) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fbo); } }

function buildGL() {
  // A restored context forgets its extensions, so ask again on every build.
  glCaps.hdr = !!gl.getExtension('EXT_color_buffer_float');
  gl.getExtension('OES_texture_float_linear');
  glCaps.timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  if (!glCaps.hdr) throw new Error('no float render targets');
  postInit({ samples: 4, levels: 5 });
  var g = {};
  g.pCurl = glProgram(GLSL_FULLSCREEN_VS, FS_CURL, 'curl'); g.pVel = glProgram(GLSL_FULLSCREEN_VS, FS_VEL, 'velocity');
  g.pDiv = glProgram(GLSL_FULLSCREEN_VS, FS_DIV, 'divergence'); g.pJac = glProgram(GLSL_FULLSCREEN_VS, FS_JACOBI, 'pressure');
  g.pGrad = glProgram(GLSL_FULLSCREEN_VS, FS_GRAD, 'project'); g.pDye = glProgram(GLSL_FULLSCREEN_VS, FS_DYE, 'haze step');
  g.pSheet = glProgram(GLSL_FULLSCREEN_VS, FS_SHEET, 'sheet step');
  g.pStage = glProgram(GLSL_RAY_VS, FS_STAGE, 'stage'); g.pProp = glProgram(VS_PROP, FS_PROP, 'props');
  g.pSoft = glProgram(GLSL_FULLSCREEN_VS, FS_SOFT, 'soft copy'); g.pSmoke = glProgram(GLSL_FULLSCREEN_VS, FS_SMOKE, 'smoke light');
  g.pDraw = glProgram(VS_SHEET, FS_SHEET_DRAW, 'sheet'); g.pHaze = glProgram(VS_HAZE, FS_HAZE, 'haze'); g.pDot = glProgram(VS_DOT, FS_DOT, 'dots');

  // A footed brass bowl: rolled lip, thin wall, engraved bands (in the shader).
  g.bowl = glMesh(meshLathe([0.001, 0.0, 0.058, 0.0, 0.064, 0.004, 0.062, 0.010, 0.044, 0.017, 0.042, 0.022, 0.062, 0.027, 0.090, 0.040, 0.108, 0.060,
    0.116, 0.080, 0.119, 0.092, 0.124, 0.095, 0.126, 0.100, 0.122, 0.105, 0.115, 0.104, 0.110, 0.096, 0.106, 0.080, 0.104, 0.074], 72));
  g.bed = glMesh(meshLathe([0.109, 0.080, 0.095, 0.083, 0.070, 0.088, 0.045, 0.094, 0.022, 0.099, 0.008, 0.101, 0.001, 0.101], 40));
  g.stick = glMesh(meshLathe([0.45, 0, 0.45, 0.235, 0.62, 0.247, 0.95, 0.262, 1.0, 0.29, 1.0, 1.0], 14));
  var tip = [];
  for (var i = 0; i <= 12; i++) tip.push(1.02 - 0.32 * Math.pow(i / 12, 3), i / 12);
  tip.push(0.45, 1.01, 0.001, 1.015);
  g.tip = glMesh(meshLathe(tip, 14));

  // The sheet grid.
  var V = new Float32Array(ROWS * COLS * 2), I = new Uint16Array((ROWS - 1) * (COLS - 1) * 6), a = 0;
  for (var r = 0; r < ROWS; r++) for (var c = 0; c < COLS; c++) { V[(r * COLS + c) * 2] = r; V[(r * COLS + c) * 2 + 1] = c; }
  for (r = 0; r < ROWS - 1; r++) for (c = 0; c < COLS - 1; c++) {
    var q = r * COLS + c;
    I[a++] = q; I[a++] = q + 1; I[a++] = q + COLS; I[a++] = q + 1; I[a++] = q + COLS + 1; I[a++] = q + COLS;
  }
  g.grid = gl.createVertexArray(); g.gridN = a;
  gl.bindVertexArray(g.grid);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, V, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, I, gl.STATIC_DRAW);
  g.dotVao = gl.createVertexArray(); g.dotBuf = gl.createBuffer();
  gl.bindVertexArray(g.dotVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, g.dotBuf); gl.bufferData(gl.ARRAY_BUFFER, dots.byteLength, gl.DYNAMIC_DRAW);
  for (i = 0; i < 2; i++) { gl.enableVertexAttribArray(4 + i); gl.vertexAttribPointer(4 + i, 4, gl.FLOAT, false, 32, i * 16); gl.vertexAttribDivisor(4 + i, 1); }
  gl.bindVertexArray(null);

  g.pos = [floatTex(ROWS, COLS * NP, gl.RGBA, gl.FLOAT, gl.RGBA32F, gl.NEAREST), floatTex(ROWS, COLS * NP, gl.RGBA, gl.FLOAT, gl.RGBA32F, gl.NEAREST)];
  g.row = floatTex(ROWS, NP, gl.RGBA, gl.FLOAT, gl.RGBA32F, gl.NEAREST);
  g.refl = rtNew({ hdr: true, depth: true, samples: 0 });
  g.smoke = rtNew({ hdr: true, samples: 4 }); g.half = rtNew({ hdr: true }); g.soft = rtNew({ hdr: true });
  g.vel = g.dye = g.prs = null; g.curl = g.div = null;
  return g;
}

// Where everything stands, for this tile shape.
function layout(aspect) {
  L.aspect = aspect; L.halfW = VIEW_H / 2 * aspect; L.fan = aspect < 1.12;
  var spread = L.fan ? 0 : L.halfW * lerp(0.4, 0.56, clamp01((aspect - 1.6) / 1.4));
  for (var i = 0; i < NP; i++) {
    var s = i - 1, x = s * spread, z = L.fan ? 0 : [0.10, -0.12, 0.05][i], base = L.fan ? 0.13 : 0.115;
    var roll = L.fan ? -s * 0.62 : [-0.11, 0.06, 0.13][i], pitch = L.fan ? (s === 0 ? -0.1 : 0.06) : [0.05, -0.08, 0.04][i];
    var len = L.fan ? (s === 0 ? 0.36 : 0.33) : [0.30, 0.34, 0.28][i];
    m4Model(bowlM[i], x, 0, z, i * 1.7, 0, 0, L.fan ? 1.5 : 1.32);
    m4Model(stickM[i], x + (L.fan ? s * 0.02 : 0), base, z, 0, pitch, roll, 1);
    stickLen[i] = len;
    var m = stickM[i], ex = m[12] + m[4] * len, ey = m[13] + m[5] * len, ez = m[14] + m[6] * len;
    m4Copy(tipM[i], m); tipM[i][12] = ex; tipM[i][13] = ey; tipM[i][14] = ez;
    lamps[i * 4] = ex; lamps[i * 4 + 1] = ey; lamps[i * 4 + 2] = ez;
    foot[i * 4] = x; foot[i * 4 + 1] = z; foot[i * 4 + 2] = L.fan ? 0.165 : 0.145; foot[i * 4 + 3] = L.fan && i > 0 ? 0 : 1;
  }
  var w = L.halfW * 2 + 0.5;
  dom[0] = -w / 2; dom[1] = 0; dom[2] = w; dom[3] = H_TOP;
}

function buildSim() {
  var ny = Math.max(72, Math.min(230, Math.round(Math.sqrt(70000 * H_TOP / dom[2])))), nx = Math.min(1024, Math.round(ny * dom[2] / H_TOP)), i;
  if (G.vel) { for (i = 0; i < 2; i++) { dropTex(G.vel[i]); dropTex(G.dye[i]); dropTex(G.prs[i]); } dropTex(G.curl); dropTex(G.div); }
  L.nx = nx; L.ny = ny;
  G.vel = []; G.dye = []; G.prs = [];
  for (i = 0; i < 2; i++) {
    G.vel.push(floatTex(nx, ny, gl.RGBA, gl.HALF_FLOAT, gl.RGBA16F, gl.LINEAR));
    G.dye.push(floatTex(nx, ny, gl.RGBA, gl.HALF_FLOAT, gl.RGBA16F, gl.LINEAR));
    G.prs.push(floatTex(nx, ny, gl.RGBA, gl.HALF_FLOAT, gl.RGBA16F, gl.NEAREST));
  }
  G.curl = floatTex(nx, ny, gl.RGBA, gl.HALF_FLOAT, gl.RGBA16F, gl.LINEAR);
  G.div = floatTex(nx, ny, gl.RGBA, gl.HALF_FLOAT, gl.RGBA16F, gl.NEAREST);
  // Start from a drawn plume, then run the air a little fast for the first half
  // second: a few steps a frame, never one long burst.
  rowBirth = Math.max(rowBirth, 40);
  seedRows();
  sheetStep(0, true);
  warm = WARM;
}

function into(t) { gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo); gl.viewport(0, 0, t.w, t.h); }
function useSim(p) {
  gl.useProgram(p.prog);
  gl.uniform2f(p.u.uTexel, 1 / L.nx, 1 / L.ny); gl.uniform4fv(p.u.uDom, dom);
  gl.uniform2f(p.u.uAir, S.draught, 0.17);
}

// Per-plume constants (bass, mid, treble), kept out of the frame so nothing is allocated.
var K0 = [1.15, 0.95, 0.85], K1 = [1.05, 0.85, 0.75], K2 = [1.05, 1, 0.8], K3 = [0.07, 0.055, 0.035], K4 = [0.5, -0.62, 0.95], K5 = [1.55, 2.0, 3.1], K6 = [0.2, 0.2, 0.17],
  K7 = [0.5, 0.7, 1.1], W0 = [0.032, 0.028, 0.019], W1 = [0.034, 0.02, 0.007];
function simForces(first) {
  for (var i = 0; i < NP; i++) {
    var d = S.drive[i], k = i * 4, w = S.t * (0.7 + i * 0.23) + i * 2.1;
    em[k] = lamps[k]; em[k + 1] = lamps[k + 1] + 0.012;
    var fat = i === 0 ? 1 + d * 0.9 : i === 1 ? 1 + d * 0.35 : 0.85;
    em[k + 2] = (i === 0 ? 0.36 + d * 0.28 : i === 1 ? 0.36 + d * 0.22 : 0.33 + d * 0.32) + S.puff * 0.6;
    em[k + 3] = (0.32 + d * 2.0 + S.haze * 2.2) * (i === 2 ? 0.75 : 1);
    em2[k] = S.puff * 4 * (i === 2 ? 0.7 : 1);
    em2[k + 1] = first ? S.kickImp * K0[i] : 0;
    em2[k + 2] = 0.036 * fat + S.puff * 0.018;
    em2[k + 3] = (Math.sin(w) + Math.sin(w * 2.3 + 1.0) * 0.6) * (0.06 + d * 0.22);
  }
}

// ease: below 1 on long steps only, see drawGL.
function fluidStep(dt, iters, first, ease) {
  var p, i, v = ping.v, d = ping.d;
  simForces(first);
  gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);
  useSim(p = G.pCurl); into(G.curl); glBindTex(0, G.vel[v].tex); gl.uniform1i(p.u.uVel, 0); glDrawFullscreen();
  useSim(p = G.pVel); into(G.vel[1 - v]);
  glBindTex(1, G.curl.tex); glBindTex(2, G.dye[d].tex);
  gl.uniform1i(p.u.uVel, 0); gl.uniform1i(p.u.uCurl, 1); gl.uniform1i(p.u.uDye, 2);
  gl.uniform1f(p.u.uDt, dt); gl.uniform1f(p.u.uBuoy, 0.95); gl.uniform1f(p.u.uVort, (3 + S.drive[2] * 8) * ease);
  gl.uniform4fv(p.u.uEm, em); gl.uniform4fv(p.u.uEm2, em2);
  gl.uniform4f(p.u.uGust, first ? S.gustImp * S.gustDir * 0.2 : 0, S.gustY, 0, 0);
  glDrawFullscreen(); v = 1 - v;
  useSim(p = G.pDiv); into(G.div); glBindTex(0, G.vel[v].tex); gl.uniform1i(p.u.uVel, 0); glDrawFullscreen();
  useSim(p = G.pJac); glBindTex(1, G.div.tex); gl.uniform1i(p.u.uP, 0); gl.uniform1i(p.u.uDiv, 1);
  gl.activeTexture(gl.TEXTURE0);
  for (i = 0; i < iters; i++) {
    gl.uniform1f(p.u.uKeep, i === 0 ? 0.85 : 1);
    into(G.prs[1 - ping.p]); gl.bindTexture(gl.TEXTURE_2D, G.prs[ping.p].tex); glDrawFullscreen(); ping.p = 1 - ping.p;
  }
  useSim(p = G.pGrad); into(G.vel[1 - v]); glBindTex(0, G.prs[ping.p].tex); glBindTex(1, G.vel[v].tex);
  gl.uniform1i(p.u.uP, 0); gl.uniform1i(p.u.uVel, 1); glDrawFullscreen(); v = 1 - v;
  useSim(p = G.pDye); into(G.dye[1 - d]); glBindTex(0, G.vel[v].tex); glBindTex(1, G.dye[d].tex);
  gl.uniform1i(p.u.uVel, 0); gl.uniform1i(p.u.uDye, 1); gl.uniform1f(p.u.uDt, dt);
  gl.uniform4fv(p.u.uEm, em); gl.uniform4fv(p.u.uEm2, em2);
  gl.uniform3f(p.u.uKeep3, Math.exp(-dt * 0.3), Math.exp(-dt * 0.75), Math.exp(-dt * 1.15));
  glDrawFullscreen();
  ping.v = v; ping.d = 1 - d;
}

// What the strip being born right now is made of: how much smoke, how much of
// the kick's colour. One texel per plume, written once per row.
function rowNow(slot) {
  for (var i = 0; i < NP; i++) {
    var d = S.drive[i], k = i * 4;
    rowAttr[k] = (0.52 + d * K1[i]) * K2[i] + S.puffRow * 1.3;
    rowAttr[k + 1] = S.puffRow * 1.3; rowAttr[k + 2] = d; rowAttr[k + 3] = rowBirth;
  }
  gl.bindTexture(gl.TEXTURE_2D, G.row.tex);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, slot, 0, 1, NP, gl.RGBA, gl.FLOAT, rowAttr);
}
function seedRows() {
  gl.activeTexture(gl.TEXTURE0);
  for (var i = 0, b = rowBirth; i < ROWS; i++) { rowBirth = b - ((rowHead - i + ROWS) % ROWS) / ROW_RATE; rowNow(i); }
  rowBirth = b;
}

function sheetStep(dt, reset) {
  var p = G.pSheet, i, e = rowFrac + dt * ROW_RATE, n = Math.floor(e);
  gl.activeTexture(gl.TEXTURE0);
  rowFrac = e - n;
  if (n > ROWS) n = ROWS;
  for (i = 0; i < n; i++) { rowHead = (rowHead + 1) % ROWS; rowBirth += 1 / ROW_RATE; if (rowBirth > 4000) rowBirth -= 3960; rowNow(rowHead); }
  for (i = 0; i < NP; i++) {
    var d = S.drive[i], k = i * 4;
    seeds[k] = lamps[k]; seeds[k + 1] = lamps[k + 1] + 0.002; seeds[k + 2] = lamps[k + 2];
    seeds[k + 3] = (W0[i] + d * W1[i] + S.puff * K3[i]) * (L.fan ? 0.78 : 1);
    // The strip slowly turns as it leaves the ember, which winds the ribbon.
    var a = S.t * K4[i] + i * 1.9 + Math.sin(S.t * 0.37 + i) * 0.9;
    twist[k] = Math.cos(a); twist[k + 1] = Math.sin(a);
    twist[k + 2] = 0.34 + d * 0.12 + S.puff * 0.2; twist[k + 3] = K5[i];
    stir[i] = K6[i] * (1 + d * K7[i]) * (S.reduced ? 0.75 : 1);
  }
  gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);
  gl.useProgram(p.prog); into(G.pos[1 - ping.s]);
  glBindTex(0, G.pos[ping.s].tex); glBindTex(1, G.vel[ping.v].tex);
  gl.uniform1i(p.u.uPos, 0); gl.uniform1i(p.u.uVel, 1);
  gl.uniform4i(p.u.uRing, rowHead, ROWS, COLS, reset ? 1 : 0);
  gl.uniform1f(p.u.uFrac, rowFrac); gl.uniform1f(p.u.uRate, ROW_RATE); gl.uniform1f(p.u.uDt, dt); gl.uniform1f(p.u.uTime, S.t);
  gl.uniform4fv(p.u.uDom, dom); gl.uniform2f(p.u.uAir, S.draught, 0.17);
  gl.uniform4fv(p.u.uSeed, seeds); gl.uniform4fv(p.u.uTwist, twist); gl.uniform3fv(p.u.uStir, stir); gl.uniform1i(p.u.uBorn, n); gl.uniform1f(p.u.uSwell, 0.42); gl.uniform1f(p.u.uSpread, L.fan ? 0.1 : 0.03);
  glDrawFullscreen();
  ping.s = 1 - ping.s;
}
function simStepAll(dt, iters, first, ease) { fluidStep(dt, iters, first, ease); sheetStep(dt, false); }

// ---------------------------------------------------------------------------
// WebGL2: one frame
// ---------------------------------------------------------------------------
function colours() {
  var a = colT.accent, b = colT.accent2;
  var lift = 0.28 + S.light * 0.68 + S.flare * 0.28;
  colMix(cTmp, a, WHITE, 0.3); colLift(cTmp, 0.3); colCap(cTmp, 0.42); colScale(cKey, cTmp, 0.1);
  colMix(cTmp, b, WHITE, 0.25); colLift(cTmp, 0.3); colCap(cTmp, 0.42); colScale(cFill, cTmp, 0.1);
  colScale(cAmb, colT.bg, 0.22); cAmb[0] += 0.0006; cAmb[1] += 0.0006; cAmb[2] += 0.0008;
  colMix(cTmp, a, b, 0.5); colMix(cSilver, GREY, cTmp, 0.1);
  colSat(cKeyT, a, 1.15); colLift(cKeyT, 0.32); colCap(cKeyT, 0.6);
  colSat(cFillT, b, 1.2); colLift(cFillT, 0.28); colCap(cFillT, 0.55);
  colMix(cPuff, a, colT.hot, 0.2); colLift(cPuff, 0.3); colScale(cPuff, cPuff, 1.15);
  colSat(cEmber, a, 1.25); colLift(cEmber, 0.22); cHot.set(colT.hot);
  colMix(cBrass, BRASS, colT.hot, 0.18);
  return lift;
}

function stepSparks(dt) {
  var i, s;
  if (S.hat.hit && !S.reduced && glH > 200) {
    var n = 1 + (S.hat.strength > 0.25 ? 1 : 0);
    for (i = 0; i < n; i++) {
      var e = rnd() < 0.5 ? 2 : rnd() < 0.5 ? 0 : 1;
      s = sparks[sparkAt]; sparkAt = (sparkAt + 1) % NSPARK;
      var a = rnd() * 6.283, sp = 0.12 + rnd() * 0.3;
      s.x = lamps[e * 4]; s.y = lamps[e * 4 + 1] + 0.01; s.z = lamps[e * 4 + 2];
      s.vx = Math.cos(a) * sp; s.vz = Math.sin(a) * sp * 0.6; s.vy = 0.35 + rnd() * 0.55; s.max = s.life = 0.5 + rnd() * 0.5;
    }
  }
  for (i = 0; i < NSPARK; i++) {
    s = sparks[i]; if (s.life <= 0) continue;
    s.life -= dt; s.vy -= 1.5 * dt; s.vx *= Math.exp(-dt * 0.8); s.x += s.vx * dt; s.y += s.vy * dt; s.z += s.vz * dt;
    if (s.y < 0.006) { s.y = 0.006; s.vy = -s.vy * 0.35; }
  }
  // Ash: when a tip has grown long enough the next kick shakes it off.
  for (i = 0; i < NP; i++) if (S.ash[i] > 1 && !flake.on && (S.kick.hit || S.ash[i] > 1.15)) {
    flake.on = true; flake.len = 0.05; flake.x = lamps[i * 4]; flake.y = lamps[i * 4 + 1] + 0.03; flake.z = lamps[i * 4 + 2] + 0.02;
    flake.vy = 0; flake.vx = (rnd() - 0.5) * 0.08; flake.a = 0; flake.rest = 0; flake.floor = L.fan ? 0.16 : 0.14; S.ash[i] = 0.05;
  }
  if (flake.on) {
    if (flake.y > flake.floor) { flake.vy -= 1.1 * dt; flake.vy *= Math.exp(-dt * 1.2); flake.y += flake.vy * dt; flake.x += flake.vx * dt; flake.a += dt * 3.2; }
    else { flake.rest += dt; if (flake.rest > 6) flake.on = false; }
  }
}

function putDot(x, y, z, size, c, k) {
  if (dotN >= NDOT) return;
  var o = dotN++ * 8;
  dots[o] = x; dots[o + 1] = y; dots[o + 2] = z; dots[o + 3] = size;
  dots[o + 4] = c[0] * k; dots[o + 5] = c[1] * k; dots[o + 6] = c[2] * k; dots[o + 7] = 0;
}
function fillDots() {
  var i, s, k;
  dotN = 0;
  for (i = 0; i < NP; i++) {
    k = lamps[i * 4 + 3];
    putDot(lamps[i * 4], lamps[i * 4 + 1] + 0.01, lamps[i * 4 + 2] + 0.02, 0.11 + S.flare * 0.12, cEmber, 0.05 * k);
    putDot(lamps[i * 4], lamps[i * 4 + 1] + 0.01, lamps[i * 4 + 2] + 0.02, 0.022 + S.flare * 0.012, cHot, 0.6 * k);
  }
  for (i = 0; i < NSPARK; i++) { s = sparks[i]; if (s.life > 0) { k = s.life / s.max; putDot(s.x, s.y, s.z, 0.0085, cHot, 14 * k * k); } }
  // Dust drifting through the backlight.
  for (i = 0; i < 90; i++) {
    var h1 = (i * 0.61803) % 1, h2 = (i * 0.75487) % 1, h3 = (i * 0.56984) % 1;
    var x = ((h1 + S.t * (0.004 + h3 * 0.006)) % 1 * 2 - 1) * L.halfW * 1.1 + Math.sin(S.t * 0.2 + i) * 0.05;
    var y = 0.15 + (h2 + S.t * (0.006 + h1 * 0.008)) % 1 * 1.75, z = -0.9 + h3 * 2.2;
    var tw = 0.5 + 0.5 * Math.sin(S.t * (0.7 + h2) + i * 1.7);
    putDot(x, y, z, 0.0045 + h2 * 0.004, i & 1 ? cKeyT : cFillT, tw * tw * (0.10 + S.treb.v * 0.9) * Math.min(1, y * 2, (1.9 - y) * 4));
  }
}

function drawProps(vp, flip, light) {
  var p = G.pProp, u = p.u, i;
  gl.useProgram(p.prog);
  gl.uniformMatrix4fv(u.uVP, false, vp); gl.uniform1f(u.uFlip, flip);
  gl.uniform3fv(u.uCamPos, cam.eye); gl.uniform3fv(u.uBrass, cBrass); gl.uniform3fv(u.uEmber, cEmber); gl.uniform3fv(u.uHot, cHot);
  gl.uniform4fv(u.uLamp, lamps); roomUniforms(u, light);
  gl.uniform3fv(u.uScale, ONE3); gl.uniform3fv(u.uBend, ZERO3);
  for (i = 0; i < (L.fan ? 1 : NP); i++) {
    gl.uniformMatrix4fv(u.uModel, false, bowlM[L.fan ? 1 : i]);
    gl.uniform1i(u.uMat, 0); glDraw(G.bowl);
    gl.uniform1i(u.uMat, 1); glDraw(G.bed);
  }
  var r = Math.max(0.0092, 2.1 / (glH * gov.scale));
  for (i = 0; i < NP; i++) {
    var glow = lamps[i * 4 + 3], al = 0.032 + 0.066 * Math.min(1, S.ash[i]);
    gl.uniform4f(u.uTip, glow * 2.2, stickLen[i], i * 17.3, 0);
    gl.uniform1i(u.uMat, 2); gl.uniform3f(u.uScale, r, stickLen[i], r); gl.uniform3fv(u.uBend, ZERO3);
    gl.uniformMatrix4fv(u.uModel, false, stickM[i]); glDraw(G.stick);
    gl.uniform4f(u.uTip, glow * 2.2, al, i * 17.3, 0);
    gl.uniform1i(u.uMat, 3); gl.uniform3f(u.uScale, r * 0.96, al, r * 0.96);
    var cur = S.ash[i] * S.ash[i] * 0.03;
    gl.uniform3f(u.uBend, i === 1 ? -cur : cur, cur * 0.5, cur * 0.5);
    gl.uniformMatrix4fv(u.uModel, false, tipM[i]); glDraw(G.tip);
  }
  if (flake.on) {
    m4Model(flakeM, flake.x, flake.y, flake.z, 0.4, 0.3, 0.5 + flake.a, 1);
    gl.uniform4f(u.uTip, 0, flake.len, 5, 0); gl.uniform3f(u.uScale, r * 0.9, flake.len, r * 0.9);
    gl.uniform3f(u.uBend, 0.02, 0.01, 0.01); gl.uniformMatrix4fv(u.uModel, false, flakeM); glDraw(G.tip);
  }
}
function roomUniforms(u, light) {
  gl.uniform3fv(u.uKeyCol, cKey); gl.uniform3fv(u.uFillCol, cFill); gl.uniform3fv(u.uAmb, cAmb);
  gl.uniform4f(u.uRoom, L.halfW, light, S.t, S.flare);
}
function drawSheets(vp, flip, light, k, rows, direct) {
  var p = G.pDraw, u = p.u;
  gl.useProgram(p.prog);
  glBindTex(0, G.pos[ping.s].tex); glBindTex(1, G.row.tex);
  gl.uniform1i(u.uPos, 0); gl.uniform1i(u.uRow, 1);
  gl.uniformMatrix4fv(u.uVP, false, vp); gl.uniform1f(u.uFlip, flip);
  gl.uniform4i(u.uRing, rowHead, ROWS, COLS, 0); gl.uniform1f(u.uFrac, rowFrac); gl.uniform1f(u.uRate, ROW_RATE);
  gl.uniform1f(u.uMass, 0.5); gl.uniform2f(u.uHalf, L.halfW, VIEW_H / 2);
  gl.uniform4fv(u.uLamp, lamps);
  gl.uniform3fv(u.uSilver, cSilver); gl.uniform3fv(u.uKeyTint, cKeyT); gl.uniform3fv(u.uFillTint, cFillT); gl.uniform3fv(u.uPuffCol, cPuff); gl.uniform3fv(u.uEmber, cEmber);
  gl.uniform1f(u.uLight, light * k); gl.uniform1f(u.uDirect, direct); gl.uniform2f(u.uTop, L.fan ? 0.92 : 1.0, L.fan ? 1.58 : 1.64);
  gl.bindVertexArray(G.grid);
  gl.drawElementsInstanced(gl.TRIANGLES, (rows - 1) * (COLS - 1) * 6, gl.UNSIGNED_SHORT, 0, NP);
}
// Adds up the smoke along every line of sight, then makes the soft copy.
var Q_SMOKE = [0.9, 0.85, 0.8, 0.75, 0.7], Q_SMOKE_MSAA = [4, 2, 0, 0, 0];
function softPass(from, to, w, h) {
  rtResize(to, w, h); rtBind(to);
  gl.bindTexture(gl.TEXTURE_2D, from.tex); gl.uniform2f(G.pSoft.u.uStep, 1 / from.w, 1 / from.h);
  glDrawFullscreen();
}
function smokeLayer(w, h, light) {
  var t = G.smoke, ms = Math.min(Q_SMOKE_MSAA[gov.level], glCaps.maxSamples), k = Q_SMOKE[gov.level];
  if (h < 500) k = 1;
  if (t.samples !== ms) { t.samples = ms; t.w = 0; }
  rtResize(t, Math.round(w * k), Math.round(h * k)); rtBind(t);
  gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
  gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
  drawSheets(cam.viewProj, 1, light, 1, ROWS, 0);
  rtResolve(t);
  gl.disable(gl.BLEND);
  gl.useProgram(G.pSoft.prog); gl.activeTexture(gl.TEXTURE0); gl.uniform1i(G.pSoft.u.uTex, 0);
  softPass(t, G.half, t.w >> 1, t.h >> 1); softPass(G.half, G.soft, t.w >> 2, t.h >> 2);
}
function drawDots(vp, flip) {
  gl.useProgram(G.pDot.prog);
  gl.uniformMatrix4fv(G.pDot.u.uVP, false, vp); gl.uniform2f(G.pDot.u.uHalf, L.halfW, VIEW_H / 2); gl.uniform1f(G.pDot.u.uFlip, flip);
  gl.bindVertexArray(G.dotVao);
  gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, dotN);
}

function drawGL(f, dt) {
  var aspect = glW / glH, i;
  if (builtGen !== glGen) {
    try { G = buildGL(); colTheme(f.theme); layout(aspect); buildSim(); builtGen = glGen; }
    catch (e) { if (gl.isContextLost()) return; glFailed = true; if (typeof console !== 'undefined') console.error('smoke: WebGL set-up failed, using 2D. ' + (e && e.message)); return; }
  }
  // A new tile shape: wait until the resize settles, then lay the table again.
  if (Math.abs(aspect / L.aspect - 1) > 0.015) {
    if (Math.abs(aspect / (L.want || 1) - 1) > 0.005) { L.want = aspect; L.wait = 0; }
    L.wait += dt;
    if (L.wait > 0.2) { layout(aspect); buildSim(); L.want = 0; }
  }
  colTheme(f.theme);
  var lift = colours();
  govBegin(gov);

  // One step down to 20 fps and two after a stall: a slow frame often means the card is
  // busy, so it must not ask for more passes. The push that keeps the fine curls alive is
  // eased off on steps over 0.0251 s, or it would leave grain in the flow.
  var left = Math.min(dt, 0.1), n = left > 0.0505 ? 2 : 1, h = left / n, ease = h > 0.0251 ? Math.sqrt(0.0251 / h) : 1;
  if (warm > 0) { warm--; for (i = 0; i < WARM_STEPS; i++) simStepAll(0.04, 8, false, 1); }
  for (i = 0; i < n; i++) simStepAll(h, Q_JACOBI[gov.level], i === 0, ease);
  stepSparks(dt);
  for (i = 0; i < NP; i++) {
    var br = 0.5 + 0.5 * Math.sin(S.t * (0.9 + i * 0.17) + i * 2.2);
    lamps[i * 4 + 3] = 0.85 + br * 0.35 + S.drive[i] * 0.9 + S.flare * 3.4;
  }
  fillDots();
  gl.bindBuffer(gl.ARRAY_BUFFER, G.dotBuf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, dots, 0, dotN * 8);

  // Camera: low, nearly level with the embers, drifting a few degrees.
  var va = glW / glH, dist = VIEW_H / 2 / Math.tan(cam.fov / 2), mv = S.reduced ? 0.4 : 1;
  cam.target[0] = 0; cam.target[1] = VIEW_H * (0.5 - FLOOR_FRAC); cam.target[2] = 0;
  cam.eye[0] = Math.sin(S.t * 0.11) * 0.34 * mv; cam.eye[1] = EYE_Y + Math.sin(S.t * 0.083 + 1) * 0.05 * mv; cam.eye[2] = dist - S.light * 0.06;
  camUpdate(cam, va);

  var sc = Math.min(1, 1440 / glH) * gov.scale, w = Math.max(2, Math.round(glW * sc)), hh = Math.max(2, Math.round(glH * sc));
  postSamples(Q_MSAA[gov.level]);
  postResize(w, hh);

  // The table's mirror image, at half size.
  rtResize(G.refl, w >> 1, hh >> 1); rtBind(G.refl);
  gl.depthMask(true); gl.clearColor(0, 0, 0, 1); gl.clearDepth(1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND);
  drawProps(cam.viewProj, -1, lift);
  gl.depthMask(false); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  drawSheets(cam.viewProj, -1, lift, 0.9, REFL_ROWS, 1);
  gl.blendFunc(gl.ONE, gl.ONE); drawDots(cam.viewProj, -1);

  smokeLayer(w, hh, lift);

  postBegin();
  gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.depthMask(true); gl.clear(gl.DEPTH_BUFFER_BIT); gl.depthMask(false);
  var p = G.pStage, u = p.u;
  gl.useProgram(p.prog);
  gl.uniformMatrix4fv(u.uInvViewProj, false, cam.invViewProj); gl.uniform3fv(u.uCamPos, cam.eye);
  glBindTex(0, G.refl.tex); gl.uniform1i(u.uRefl, 0); gl.uniform2f(u.uReflPx, 1 / (hh * 0.5) * 0.7 / va, 0.0016);
  gl.uniform4fv(u.uLamp, lamps); gl.uniform4fv(u.uFoot, foot); gl.uniform3fv(u.uEmber, cEmber); roomUniforms(u, lift);
  glDrawFullscreen();
  gl.depthMask(true); gl.enable(gl.DEPTH_TEST);
  drawProps(cam.viewProj, 1, lift);
  gl.depthMask(false); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  p = G.pHaze; u = p.u;
  gl.useProgram(p.prog);
  gl.uniformMatrix4fv(u.uVP, false, cam.viewProj); gl.uniform4fv(u.uDom, dom);
  glBindTex(0, G.dye[ping.d].tex); gl.uniform1i(u.uDye, 0); gl.uniform2f(u.uSize, L.nx, L.ny);
  gl.uniform3fv(u.uSilver, cSilver); gl.uniform3fv(u.uKeyTint, cKeyT); gl.uniform3fv(u.uFillTint, cFillT); gl.uniform3fv(u.uPuffCol, cPuff);
  gl.uniform4f(u.uH, L.halfW, lift * 0.8, S.t, 0);
  gl.bindVertexArray(glEmptyVao()); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  gl.disable(gl.DEPTH_TEST);
  p = G.pSmoke; u = p.u;
  gl.useProgram(p.prog);
  glBindTex(0, G.smoke.tex); glBindTex(1, G.soft.tex); gl.uniform1i(u.uTex, 0); gl.uniform1i(u.uSoft, 1);
  gl.uniform4f(u.uPx, 1 / G.smoke.w, 1 / G.smoke.h, 1 / G.soft.w, 1 / G.soft.h);
  gl.uniform4f(u.uS, L.halfW, VIEW_H, S.t, 0.62 * (1 - 0.5 * warm / WARM));
  glDrawFullscreen();
  gl.enable(gl.DEPTH_TEST);
  gl.blendFunc(gl.ONE, gl.ONE); drawDots(cam.viewProj, 1);
  gl.bindVertexArray(null);
  POST.time = S.t;
  postEnd(POST);
  govEnd(gov, dt);
}

// ---------------------------------------------------------------------------
// Canvas 2D fallback: the same three sticks. Each plume is a few drifting
// threads drawn as overlapping soft puffs, sharp at the ember, wide and faint above.
// ---------------------------------------------------------------------------
var F_FIL = 6, F_PTS = 90, F_RATE = 20;        // threads per plume, puffs per thread, puffs per second
var fx = new Float32Array(NP * F_FIL * F_PTS), fy = new Float32Array(NP * F_FIL * F_PTS), fk = new Float32Array(NP * F_PTS), fd = new Float32Array(NP * F_PTS), fHead = 0, fFrac = 0, fInit = false;
var fSoft = { ctx: null, img: false, k0: '', k1: '', g: [null, null, null] }, fRgb = new Float32Array(3);
function fbSeed(p, j) { return Math.sin(S.t * (0.5 + p * 0.2) + p + j * 1.05) * (0.005 + S.drive[p] * 0.007 + S.puffRow * 0.006); }
function fbMove(q, p, j, dt) {
  var x = fx[q], y = fy[q], a = smooth01((y - 0.06) / 0.42), k = p * 2.1 + S.t * 0.35, z = j * 0.33, g = (y - S.gustY * 0.45) * 5;
  // Each thread sits at its own depth (z), so neighbours part company as they rise.
  var vx = (Math.sin(y * 8.5 - k * 1.3 + p + z) * 0.10 + Math.sin(y * 19 + x * 16 - k * 2.1 + z * 2.2) * 0.075 * (0.8 + S.drive[2] * 0.6)) * a;
  var vy = 0.21 - 0.075 * a + (Math.cos(x * 21 + y * 7 - k + z) * 0.055 + Math.cos(x * 34 - k * 1.7 + z * 2) * 0.045) * a;
  fx[q] = x + (vx + S.draught * 0.45 * y + S.gust * S.gustDir * 0.12 * Math.exp(-g * g)) * dt;
  fy[q] = y + vy * dt;
}
function fbStep(dt) {
  var p, j, i, q, n, e;
  if (!fInit) {                                // draw the plumes in before anyone looks
    fInit = true;
    for (p = 0; p < NP; p++) for (i = 0; i < F_PTS; i++) {
      fd[p * F_PTS + (fHead - i + F_PTS) % F_PTS] = 0;
      for (j = 0; j < F_FIL; j++) {
        q = (p * F_FIL + j) * F_PTS + (fHead - i + F_PTS) % F_PTS; fx[q] = fbSeed(p, j); fy[q] = 0;
        for (n = 0; n < i; n++) fbMove(q, p, j, 1 / F_RATE);
      }
    }
  }
  e = fFrac + dt * F_RATE; n = Math.min(F_PTS, Math.floor(e)); fFrac = e - Math.floor(e);
  for (p = 0; p < NP; p++) for (j = 0; j < F_FIL; j++) for (i = 0; i < F_PTS; i++) fbMove((p * F_FIL + j) * F_PTS + i, p, j, dt);
  for (i = 0; i < n; i++) {
    fHead = (fHead + 1) % F_PTS;
    for (p = 0; p < NP; p++) {
      fk[p * F_PTS + fHead] = S.puffRow; fd[p * F_PTS + fHead] = S.drive[p];
      for (j = 0; j < F_FIL; j++) { q = (p * F_FIL + j) * F_PTS + fHead; fx[q] = fbSeed(p, j); fy[q] = 0.21 * (n - 1 - i + fFrac) / F_RATE; }
    }
  }
}
// One round, soft-edged puff per colour, one unit in radius; rebuilt only when
// the theme or the canvas changes.
function fbPuffs(ctx, theme) {
  colTheme(theme);
  if (fSoft.ctx === ctx && fSoft.k0 === colT.k0 && fSoft.k1 === colT.k1) return;
  fSoft.ctx = ctx; fSoft.k0 = colT.k0; fSoft.k1 = colT.k1;
  fSoft.img = false;
  for (var i = 0; i < 3; i++) {
    colMix(fRgb, GREY, i === 1 ? colT.accent2 : colT.accent, i === 2 ? 0.85 : i === 1 ? 0.5 : 0.22);
    colLift(fRgb, 0.3);
    var s = 'rgba(' + Math.round(255 * Math.pow(clamp01(fRgb[0]), 0.4545)) + ',' + Math.round(255 * Math.pow(clamp01(fRgb[1]), 0.4545)) + ',' + Math.round(255 * Math.pow(clamp01(fRgb[2]), 0.4545)) + ',';
    var g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    for (var k = 0; k <= 8; k++) { var r = k / 8; g.addColorStop(r, s + ((1 - r) * Math.exp(-r * r * 3.2)).toFixed(3) + ')'); }
    fSoft.g[i] = g;
    // Stamping a small picture of the puff is quicker and smoother than filling
    // a gradient a thousand times; where there is no page, the gradient does.
    var c = typeof document !== 'undefined' && document.createElement ? document.createElement('canvas') : null, x = c && c.getContext ? c.getContext('2d') : null;
    if (x && typeof HTMLCanvasElement !== 'undefined' && c instanceof HTMLCanvasElement) {
      c.width = c.height = 64; x.setTransform(32, 0, 0, 32, 32, 32); x.fillStyle = g; x.fillRect(-1, -1, 2, 2);
      fSoft.g[i] = c; fSoft.img = true;
    }
  }
}
function fbStamp(ctx, i) {
  if (fSoft.img) ctx.drawImage(fSoft.g[i], -1, -1, 2, 2);
  else { ctx.fillStyle = fSoft.g[i]; ctx.fillRect(-1, -1, 2, 2); }
}
function fbPlume(ctx, p, cx, tipY, u) {
  for (var j = 0; j < F_FIL; j++) {
    var b = (p * F_FIL + j) * F_PTS;
    for (var i = 0; i < F_PTS - 1; i++) {
      var s = (fHead - i + F_PTS) % F_PTS, q = b + s, q1 = b + (s + F_PTS - 1) % F_PTS;
      var dx = fx[q1] - fx[q], dy = fy[q] - fy[q1], len = Math.sqrt(dx * dx + dy * dy), t = i / (F_PTS - 1), y = fy[q];
      var fade = (1 - smooth01((y - 0.34) / 0.36)) * (1 - t) * Math.min(1, (i + 1) / 3) / (1 + Math.pow(len / 0.03, 3));
      if (fade < 0.01) continue;
      var kick = fk[p * F_PTS + s], d = fd[p * F_PTS + s], r = 0.0045 + 0.030 * t * (1 + d * 0.5) + kick * 0.004;
      // Where a thread bunches up it is denser; where it is pulled out it thins.
      var a = fade * (0.17 + 0.10 * d + 0.14 * kick) * (0.62 + 0.38 * Math.sin(i * 0.31 + j * 2.4 - (fHead - s) * 0.02)) * (1 - 0.55 * t);
      ctx.save();
      ctx.translate(cx + (fx[q] + fx[q1]) * 0.5 * u, tipY - (y + fy[q1]) * 0.5 * u);
      ctx.rotate(Math.atan2(dy, dx));
      ctx.scale((len * 1.1 + r) * u, r * u);
      ctx.globalAlpha = Math.min(1, a); fbStamp(ctx, kick > 0.35 && j % 2 ? 2 : j % 3 === 1 ? 1 : 0);
      ctx.restore();
      if (j === (i >> 2) % F_FIL && i % 4 === 0) {   // now and then a broad, barely visible veil
        var v = (0.03 + 0.09 * t) * u;
        ctx.save(); ctx.translate(cx + fx[q] * u, tipY - y * u); ctx.scale(v, v);
        ctx.globalAlpha = fade * (0.07 + 0.1 * d); fbStamp(ctx, p === 1 ? 1 : 0); ctx.restore();
      }
    }
  }
}
function draw2d(f, dt) {
  fbStep(dt);
  var ctx = fallbackCtx(f); if (!ctx) return;
  var w = f.size.width, h = f.size.height; if (!(w > 0 && h > 0)) return;
  var th = f.theme || {}, acc = th.accent || '#7c8cdc', acc2 = th.accent2 || '#dc7c8c', p, i, g;
  var floor = h * 0.86, asp = w / h, gap = asp < 1.1 ? w * 0.16 : w * lerp(0.2, 0.28, clamp01((asp - 1.6) / 1.4)), tipY = h * 0.68, u = h * 0.95;
  ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
  ctx.fillStyle = '#050507'; ctx.fillRect(0, 0, w, h);
  for (i = 0; i < 2; i++) {                    // two pools of light on the wall
    g = ctx.createRadialGradient(w * (i ? 0.75 : 0.28), h * 0.42, 0, w * (i ? 0.75 : 0.28), h * 0.42, Math.max(h * 0.9, w * 0.35));
    g.addColorStop(0, i ? acc2 : acc); g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.globalAlpha = 0.07 + S.light * 0.08 + S.flare * 0.03; ctx.fillStyle = g; ctx.fillRect(0, 0, w, floor);
  }
  ctx.globalAlpha = 1; g = ctx.createLinearGradient(0, floor, 0, h);
  g.addColorStop(0, '#15151a'); g.addColorStop(1, '#040405'); ctx.fillStyle = g; ctx.fillRect(0, floor, w, h - floor);
  ctx.globalAlpha = 0.25 + S.light * 0.3; ctx.fillStyle = acc2; ctx.fillRect(0, floor, w, 1);
  ctx.globalCompositeOperation = 'lighter';
  fbPuffs(ctx, th);
  var cx;
  for (p = 0; p < NP; p++) fbPlume(ctx, p, w * 0.5 + (p - 1) * gap, tipY, u);
  ctx.globalCompositeOperation = 'source-over';
  for (p = 0; p < NP; p++) {
    cx = w * 0.5 + (p - 1) * gap;
    var r = h * 0.05, by = floor + h * 0.055;
    ctx.globalAlpha = 1; ctx.strokeStyle = '#2b2320'; ctx.lineWidth = Math.max(1.5, h * 0.007);
    ctx.beginPath(); ctx.moveTo(cx, by - r * 0.7); ctx.lineTo(cx, tipY); ctx.stroke();
    g = ctx.createLinearGradient(cx - r, 0, cx + r, 0);
    g.addColorStop(0, '#d9b578'); g.addColorStop(0.3, '#5a4122'); g.addColorStop(0.75, '#2a1d0f'); g.addColorStop(1, '#b08a52');
    ctx.fillStyle = g; ctx.beginPath(); ctx.ellipse(cx, by - r * 0.7, r, r * 0.95, 0, 0, Math.PI); ctx.fill();
    ctx.fillStyle = '#77716a'; ctx.beginPath(); ctx.ellipse(cx, by - r * 0.7, r, r * 0.2, 0, 0, Math.PI * 2); ctx.fill();
    ctx.globalCompositeOperation = 'lighter';
    var er = h * (0.035 + S.flare * 0.05 + S.drive[p] * 0.01);
    g = ctx.createRadialGradient(cx, tipY, 0, cx, tipY, er);
    g.addColorStop(0, '#ffffff'); g.addColorStop(0.16, acc); g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.globalAlpha = Math.min(1, 0.65 + S.flare * 0.4 + 0.1 * Math.sin(S.t * 0.9 + p * 2)); ctx.fillStyle = g; ctx.fillRect(cx - er, tipY - er, er * 2, er * 2);
    ctx.globalCompositeOperation = 'source-over';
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
