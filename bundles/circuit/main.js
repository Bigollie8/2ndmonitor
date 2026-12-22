// Circuit board - a macro shot of a populated PCB. The board is laid out once
// from a fixed seed (parts, then a small autorouter for the copper) and never
// changes: only the electricity moves.
//
// Order of this file: viz-kit blocks, THE BOARD (layout + router), SHADERS,
// AUDIO AND SIGNALS, WEBGL, CANVAS 2D FALLBACK.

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
// Only the builders this piece uses.
function meshMake(P, N, U, I) {
  return {
    pos: new Float32Array(P), nrm: new Float32Array(N), uv: U ? new Float32Array(U) : null,
    idx: I ? (P.length / 3 > 65535 ? new Uint32Array(I) : new Uint16Array(I)) : null, bary: null
  };
}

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

// The final pass and postEnd() live in the DEPTH OF FIELD section below: this piece
// replaces the kit's versions.
var post = { scene: null, mips: [], used: 0, down: null, up: null, fin: null };
function postInit(o) {
  o = o || {};
  post.scene = rtNew({ hdr: true, depth: o.depth !== false, samples: o.samples === undefined ? 4 : o.samples });
  post.mips = [];
  for (var i = 0; i < (o.levels || 5); i++) post.mips.push(rtNew({ hdr: true, small: true }));
  post.down = glProgram(GLSL_FULLSCREEN_VS, GLSL_POST_DOWN, 'bloom down');
  post.up = glProgram(GLSL_FULLSCREEN_VS, GLSL_POST_UP, 'bloom up');
  post.fin = glProgram(GLSL_FULLSCREEN_VS, GLSL_FINAL, 'final');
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
// THE BOARD: where every part sits and how the copper runs. Deterministic.
// World units: x -16..16 (long axis), z -9..6.5 (+z is the near edge), y up.
// ════════════════════════════════════════════════════════════════════════════
var BX0 = -16, BZ0 = -9, BW = 32, BD = 15.5, CELL = 0.25, GX = 128, GZ = 62;
var LED_COLS = 16, LED_ROWS = 6, LED_PITCH = 0.95, LED_Z = 5.72, LED_DZ = 0.36;
var CPU = { x: -1.25, z: -1.5, h: 2.3 };
var DISP = { x: 4.7, z: -5.1 };
var BANKS = [-12.0, -4.7, 10.9, -4.7];       // capacitor bank centres: x, z, x, z
// materials (the fragment shader switches on these)
var M_CHIP = 0, M_CERAMIC = 1, M_RESISTOR = 2, M_LED = 3, M_IND = 4, M_METAL = 5, M_PLASTIC = 6, M_SUBSTRATE = 7,
    M_DIE = 8, M_DISPLAY = 9, M_FERRITE = 10, M_GOLD = 11, M_CAN = 12, M_COIL = 13, M_LEG = 14, M_ANODIZED = 15;
// route classes
var R_KICK = 0, R_FEED = 1, R_BUS = 2, R_CAP = 3;

var rng = 12345;
function rand() { rng = (rng * 1103515245 + 12345) & 0x7fffffff; return rng / 0x7fffffff; }

var occ = new Uint8Array(GX * GZ);           // 0 free, 1 part, 2 copper, 3 reserved pin
var boxes = [], legs = [], cans = [], coils = [];
var routes = [], vias = [], stubs = [], pads = [], silkBox = [], silkText = [], feet = [];
function cx(x) { return Math.floor((x - BX0) / CELL); }
function cz(z) { return Math.floor((z - BZ0) / CELL); }
function wx(i) { return BX0 + (i + 0.5) * CELL; }
function wz(j) { return BZ0 + (j + 0.5) * CELL; }
function inst(list, x, y, z, yaw, hx, hy, hz, r, mat, p1, p2, tilt) { list.push([x, y, z, yaw, hx, hy, hz, r, mat, p1 || 0, p2 || 0, tilt || 0]); }
function block(x, z, hw, hd, v) {
  for (var j = Math.max(0, cz(z - hd + 0.01)); j <= Math.min(GZ - 1, cz(z + hd - 0.01)); j++)
    for (var i = Math.max(0, cx(x - hw + 0.01)); i <= Math.min(GX - 1, cx(x + hw - 0.01)); i++) occ[j * GX + i] = v;
}
function isFree(x, z, hw, hd) {
  if (x - hw < BX0 + 0.3 || x + hw > BX0 + BW - 0.3 || z - hd < BZ0 + 0.3 || z + hd > BZ0 + BD - 0.3) return false;
  for (var j = cz(z - hd); j <= cz(z + hd); j++) for (var i = cx(x - hw); i <= cx(x + hw); i++) if (occ[j * GX + i]) return false;
  return true;
}
// footprint for the baked contact shadow: centre, half size, height, round?
function foot(x, z, hw, hd, h, round) { feet.push([x, z, hw, hd, h, round ? 1 : 0]); }

var DX = [1, 1, 0, -1, -1, -1, 0, 1], DZ = [0, 1, 1, 1, 0, -1, -1, -1];
var SIDE_E = 0, SIDE_S = 2, SIDE_W = 4, SIDE_N = 6;
// A row of pins on one side of a part, on the routing grid. Reserved cells
// keep other nets from sealing the pin in.
function pinRow(x, z, hw, hd, side, reach) {
  var out = [], dx = DX[side], dz = DZ[side], along = dx ? hd : hw, n, i;
  for (n = -40; n <= 40; n++) {
    var a = dx ? wz(cz(z) + n) : wx(cx(x) + n), rel = a - (dx ? z : x);
    if (Math.abs(rel) > along - 0.17) continue;
    var px = dx ? x + dx * (hw + reach) : a, pz = dx ? a : z + dz * (hd + reach);
    i = { x: px, z: pz, gx: cx(px + dx * 0.13), gz: cz(pz + dz * 0.13), dir: side, used: false };
    occ[i.gz * GX + i.gx] = 3;
    out.push(i);
  }
  return out;
}
function silk(x, z, hw, hd) { silkBox.push([x, z, hw, hd]); }
function label(s, x, z, size) { silkText.push([s, x, z, size || 0.26]); }

// A leaded chip: epoxy body plus gull-wing legs on the given sides.
function chip(name, x, z, hw, hd, sides, mark) {
  var pins = {}, h = 0.17, k, i, p;
  block(x, z, hw + 0.36, hd + 0.36, 1);
  inst(boxes, x, 0.07 + h, z, 0, hw, h, hd, 0.045, M_CHIP, mark, rand());
  foot(x, z, hw, hd, 0.4);
  silk(x, z, hw + (sides.indexOf(0) >= 0 ? 0.46 : 0.1), hd + (sides.indexOf(2) >= 0 ? 0.46 : 0.1));
  label(name, x - hw, z - hd - 0.62);
  for (k = 0; k < sides.length; k++) {
    var row = pinRow(x, z, hw, hd, sides[k], 0.34);
    pins[sides[k]] = row;
    for (i = 0; i < row.length; i++) {
      p = row[i];
      var dx = DX[p.dir], dz = DZ[p.dir];
      inst(legs, p.x - dx * 0.34, 0, p.z - dz * 0.34, Math.atan2(-dz, dx), 1, 1, 1, 0, M_LEG, 0, rand());
      pads.push([p.x - dx * 0.06, p.z - dz * 0.06, dx ? 0.15 : 0.075, dx ? 0.075 : 0.15, 0]);
    }
  }
  return pins;
}
// A two-terminal part. kind: M_CERAMIC, M_RESISTOR or M_IND.
function passive(x, z, vertical, mat, p1, big) {
  var L = big ? 0.3 : 0.21, W = big ? 0.17 : 0.115, H = mat === M_RESISTOR ? 0.055 : mat === M_IND ? 0.08 : W * 0.9;
  inst(boxes, x, H + 0.015, z, vertical ? Math.PI / 2 : 0, L, H, W, 0.022, mat, p1, rand());
  foot(x, z, vertical ? W : L, vertical ? L : W, H * 2);
  for (var s = -1; s <= 1; s += 2) pads.push([x + (vertical ? 0 : s * L * 0.94), z + (vertical ? s * L * 0.94 : 0), vertical ? W * 1.15 : 0.12, vertical ? 0.12 : W * 1.15, 0]);
}

// ── The router: A* over (cell, direction), 45-degree turns only ─────────────
var ROUTE_N = GX * GZ * 8;
var rCost = new Float32Array(ROUTE_N), rFrom = new Int32Array(ROUTE_N), rStamp = new Int32Array(ROUTE_N), rGen = 0;
var hKey = new Float32Array(120000), hVal = new Int32Array(120000), hN = 0;
function hPush(k, v) {
  if (hN >= 119999) return;
  var i = hN++;
  while (i > 0) { var p = (i - 1) >> 1; if (hKey[p] <= k) break; hKey[i] = hKey[p]; hVal[i] = hVal[p]; i = p; }
  hKey[i] = k; hVal[i] = v;
}
function hPop() {
  var top = hVal[0], k = hKey[--hN], v = hVal[hN], i = 0;
  for (;;) {
    var c = i * 2 + 1; if (c >= hN) break;
    if (c + 1 < hN && hKey[c + 1] < hKey[c]) c++;
    if (hKey[c] >= k) break;
    hKey[i] = hKey[c]; hVal[i] = hVal[c]; i = c;
  }
  hKey[i] = k; hVal[i] = v;
  return top;
}
function cellOpen(i, j, wide, goal, start) {
  if (i < 1 || j < 1 || i >= GX - 1 || j >= GZ - 1) return false;
  var c = j * GX + i;
  if (c === goal || c === start) return true;
  if (occ[c]) return false;
  if (wide) for (var k = 0; k < 8; k++) { var o = occ[(j + DZ[k]) * GX + i + DX[k]]; if (o === 2) return false; }
  return true;
}
function route(a, b, cls, half) {
  if (!a || !b || a.used || b.used) return null;
  var wide = half > 0.09, goal = b.gz * GX + b.gx, start = a.gz * GX + a.gx, gen = ++rGen, s, k, found = -1;
  var want = (b.dir + 4) & 7;
  hN = 0;
  s = start * 8 + a.dir; rCost[s] = 0; rFrom[s] = -1; rStamp[s] = gen; hPush(0, s);
  while (hN > 0) {
    s = hPop();
    var cell = s >> 3, d = s & 7, i = cell % GX, j = (cell / GX) | 0, g = rCost[s];
    if (cell === goal) { found = s; break; }
    for (k = -1; k <= 1; k++) {
      var nd = (d + k + 8) & 7, ni = i + DX[nd], nj = j + DZ[nd];
      if (!cellOpen(ni, nj, wide, goal, start)) continue;
      if ((nd & 1) && (occ[j * GX + ni] === 2 && occ[nj * GX + i] === 2)) continue;     // would cross a diagonal
      var nc = nj * GX + ni;
      if (nc === goal) { var turn = Math.abs(nd - want); if (turn > 1 && turn < 7) continue; }
      var c = g + ((nd & 1) ? 1.414 : 1) + (k ? 0.7 : 0);
      // running alongside existing copper is cheaper, so nets gather into buses
      if (occ[(nj + DZ[(nd + 2) & 7]) * GX + ni + DX[(nd + 2) & 7]] === 2 || occ[(nj + DZ[(nd + 6) & 7]) * GX + ni + DX[(nd + 6) & 7]] === 2) c -= 0.12;
      var ns = nc * 8 + nd;
      if (rStamp[ns] === gen && rCost[ns] <= c) continue;
      rStamp[ns] = gen; rCost[ns] = c; rFrom[ns] = s;
      var ex = Math.abs(ni - b.gx), ez = Math.abs(nj - b.gz);
      hPush(c + 0.86 * (Math.max(ex, ez) + 0.414 * Math.min(ex, ez)), ns);
    }
  }
  if (found < 0 || rCost[found] > 95) return null;
  var pts = [], last = -1;
  pts.push(b.x, b.z);
  for (s = found; s >= 0; s = rFrom[s]) {
    var q = s >> 3, qi = q % GX, qj = (q / GX) | 0;
    occ[q] = 2;
    if (wide) for (k = 0; k < 8; k++) { var w = (qj + DZ[k]) * GX + qi + DX[k]; if (!occ[w]) occ[w] = 2; }
    if ((s & 7) !== last || rFrom[s] < 0) pts.push(wx(qi), wz(qj));
    last = s & 7;
  }
  pts.push(a.x, a.z);
  // reverse to run a -> b and drop points that repeat or sit on a straight line
  var out = [], n = pts.length / 2;
  for (k = n - 1; k >= 0; k--) {
    var x = pts[k * 2], z = pts[k * 2 + 1], m = out.length;
    if (m >= 2 && Math.hypot(x - out[m - 2], z - out[m - 1]) < 0.02) continue;
    if (m >= 4) {
      var ax = out[m - 2] - out[m - 4], az = out[m - 1] - out[m - 3], bx = x - out[m - 2], bz = z - out[m - 1];
      if (Math.abs(ax * bz - az * bx) < 1e-3 && ax * bx + az * bz > 0) { out[m - 2] = x; out[m - 1] = z; continue; }
    }
    out.push(x, z);
  }
  var len = 0;
  for (k = 2; k < out.length; k += 2) len += Math.hypot(out[k] - out[k - 2], out[k + 1] - out[k - 1]);
  a.used = b.used = true;
  var r = { id: routes.length, p: out, len: len, cls: cls, half: half, x: out[0], z: out[1] };
  routes.push(r);
  return r;
}
// Connect `n` pins from two rows, spread over each row, in order.
function bus(A, B, n, cls, half, flip, a0, b0) {
  for (var i = 0; i < n; i++) route(A[(a0 || 0) + i], B[flip ? (b0 || 0) + n - 1 - i : (b0 || 0) + i], cls, half);
}
function pin(x, z, dir) { return { x: x, z: z, gx: cx(x), gz: cz(z), dir: dir, used: false }; }

(function buildBoard() {
  var i, j, k, x, z, p;
  // The processor: substrate, package frame, silicon under glass.
  block(CPU.x, CPU.z, CPU.h + 0.12, CPU.h + 0.12, 1);
  inst(boxes, CPU.x, 0.09, CPU.z, 0, CPU.h, 0.07, CPU.h, 0.02, M_SUBSTRATE, 0, 0);
  inst(boxes, CPU.x, 0.25, CPU.z, 0, CPU.h - 0.42, 0.13, CPU.h - 0.42, 0.06, M_CHIP, 15, 0);
  inst(boxes, CPU.x, 0.36, CPU.z, 0, CPU.h - 0.72, 0.045, CPU.h - 0.72, 0.02, M_DIE, 0, 0);
  foot(CPU.x, CPU.z, CPU.h, CPU.h, 0.4);
  silk(CPU.x, CPU.z, CPU.h + 0.14, CPU.h + 0.14);
  label('U1', CPU.x - CPU.h, CPU.z - CPU.h - 0.42, 0.34);
  for (i = 0; i < 11; i++) for (k = 0; k < 4; k++) {        // decoupling parts on the substrate rim
    var t = (i - 5) * 0.36, e = CPU.h - 0.2;
    if (rand() < 0.12) continue;
    x = k === 0 ? t : k === 1 ? t : k === 2 ? -e : e; z = k === 0 ? -e : k === 1 ? e : t;
    inst(boxes, CPU.x + x, 0.22, CPU.z + z, k > 1 ? Math.PI / 2 : 0, 0.12, 0.055, 0.065, 0.015, M_CERAMIC, 0, rand());
  }
  var U = {};
  for (k = 0; k < 8; k += 2) U[k] = pinRow(CPU.x, CPU.z, CPU.h, CPU.h, k, 0.1);

  var DL = chip('U2', -6.5, 0.9, 0.95, 0.95, [0, 2, 4, 6], 0);
  var DR = chip('U3', 4.5, 0.9, 0.95, 0.95, [0, 2, 4, 6], 1);
  var RA = chip('U4', -5.0, -5.4, 0.62, 1.15, [0, 4], 2);
  var RB = chip('U5', -8.2, -5.4, 0.62, 1.15, [0, 4], 3);
  var QR = chip('U6', 8.5, -0.7, 0.82, 0.82, [0, 2, 4, 6], 4);
  var SL = chip('U7', -11.1, 1.5, 0.6, 0.95, [0, 4], 5);
  var SR = chip('U8', 12.1, 1.3, 0.6, 0.95, [0, 4], 6);
  var QB = chip('U9', 1.35, -7.2, 0.8, 0.55, [2, 6], 7);

  // Two banks of electrolytic capacitors.
  var CB = [[], []];
  for (k = 0; k < 2; k++) for (j = 0; j < 2; j++) for (i = 0; i < 3; i++) {
    x = BANKS[k * 2] + (i - 1) * 1.42; z = BANKS[k * 2 + 1] + (j - 0.5) * 1.42;
    var tall = (i + j + k) % 3 === 0 ? 0.78 : 0.62;
    block(x, z, 0.68, 0.68, 1);
    inst(boxes, x, 0.09, z, 0, 0.6, 0.09, 0.6, 0.05, M_PLASTIC, 0, 0);
    inst(cans, x, 0.16 + tall, z, rand() < 0.5 ? 0 : Math.PI / 2, 0.55, tall, 0.55, 0, M_CAN, k, rand());
    foot(x, z, 0.55, 0.55, tall * 2 + 0.15, true);
    silk(x, z, 0.66, 0.66);
    if (j === 1) { label('C' + (k * 3 + i + 1), x - 0.3, z + 0.98); CB[k].push(pin(x, z + 0.8, 2)); }
    pads.push([x, z + 0.62, 0.2, 0.16, 0], [x, z - 0.62, 0.2, 0.16, 0]);
  }
  // Copper toroids.
  var TOR = [-13.9, -7.1, 0.85, 8.0, -6.9, 0.9, 13.9, -7.2, 0.8];
  for (i = 0; i < 3; i++) {
    x = TOR[i * 3]; z = TOR[i * 3 + 1]; k = TOR[i * 3 + 2];
    block(x, z, k + 0.1, k + 0.1, 1);
    inst(coils, x, 0.36, z, i, k, k, k, 0, M_COIL, 0, rand());
    foot(x, z, k, k, 0.6, true); silk(x, z, k + 0.12, k + 0.12); label('L' + (i + 1), x - k, z + k + 0.36);
  }
  // The tilted display, its base and ribbon contacts.
  block(DISP.x, DISP.z, 2.35, 0.75, 1);
  inst(boxes, DISP.x, 0.92, DISP.z, 0, 2.2, 0.06, 1.0, 0.04, M_DISPLAY, 0, 0, 0.98);
  inst(boxes, DISP.x, 0.42, DISP.z - 0.1, 0, 1.6, 0.42, 0.14, 0.03, M_PLASTIC, 0, 0);
  foot(DISP.x, DISP.z, 2.2, 0.55, 1.6); silk(DISP.x, DISP.z, 2.36, 0.8); label('DS1', DISP.x - 2.3, DISP.z + 1.1);
  var DP = pinRow(DISP.x, DISP.z, 1.4, 0.76, 2, 0.05);
  // Heat sink at the back.
  block(-2.2, -7.4, 2.3, 0.95, 1);
  inst(boxes, -2.2, 0.2, -7.4, 0, 2.2, 0.1, 0.85, 0.02, M_ANODIZED, 0, 0);
  for (i = 0; i < 12; i++) inst(boxes, -2.2 + (i - 5.5) * 0.36, 0.78, -7.4, 0, 0.055, 0.52, 0.82, 0.02, M_ANODIZED, 0, rand());
  foot(-2.2, -7.4, 2.2, 0.85, 1.2);
  // Pin header along the far edge.
  block(-9.2, -8.1, 3.3, 0.5, 1);
  inst(boxes, -9.2, 0.22, -8.1, 0, 3.2, 0.2, 0.42, 0.03, M_PLASTIC, 0, 0);
  for (i = 0; i < 16; i++) for (j = 0; j < 2; j++) inst(boxes, -9.2 + (i - 7.5) * 0.4, 0.7, -8.1 + (j - 0.5) * 0.4, 0, 0.05, 0.42, 0.05, 0.02, M_GOLD, 0, 0);
  foot(-9.2, -8.1, 3.2, 0.42, 0.6); label('J2', -12.4, -7.35);
  // Crystal, power inductors, a shielded module.
  block(2.35, -2.9, 0.65, 0.4, 1); inst(boxes, 2.35, 0.2, -2.9, 0, 0.55, 0.19, 0.25, 0.18, M_METAL, 0, 0.3); foot(2.35, -2.9, 0.55, 0.25, 0.4); label('Y1', 2.75, -2.35);
  var IND = [7.1, 2.4, -8.9, 2.65, -13.6, 3.6];
  for (i = 0; i < 3; i++) { x = IND[i * 2]; z = IND[i * 2 + 1]; block(x, z, 0.55, 0.55, 1); inst(boxes, x, 0.25, z, 0, 0.46, 0.23, 0.46, 0.08, M_FERRITE, 8 + i, 0); foot(x, z, 0.46, 0.46, 0.5); silk(x, z, 0.54, 0.54); }
  block(13.6, -1.7, 1.2, 0.85, 1); inst(boxes, 13.6, 0.24, -1.7, 0, 1.1, 0.2, 0.75, 0.05, M_METAL, 11, 0.7); foot(13.6, -1.7, 1.1, 0.75, 0.45);

  // The spectrum: 16 columns of LED bars, lowest level nearest the viewer.
  block(0, LED_Z - LED_DZ * 2.5, 8.0, 1.25, 1);
  var LP = [];
  for (i = 0; i < LED_COLS; i++) {
    x = (i - 7.5) * LED_PITCH;
    for (j = 0; j < LED_ROWS; j++) {
      z = LED_Z - j * LED_DZ;
      inst(boxes, x, 0.085, z, 0, 0.36, 0.07, 0.125, 0.03, M_LED, i, j);
      foot(x, z, 0.36, 0.125, 0.15);
      pads.push([x - 0.36, z, 0.07, 0.1, 0], [x + 0.36, z, 0.07, 0.1, 0]);
    }
    p = pin(x, LED_Z - LED_DZ * 5 - 0.42, 6); p.x = wx(p.gx); p.z = wz(p.gz); occ[p.gz * GX + p.gx] = 3;
    vias.push([p.x, p.z, 0.1]);
    LP.push(p);
  }
  silk(0, LED_Z - LED_DZ * 2.5, 7.75, 1.15);
  label('D1', -8.35, LED_Z + 0.05); label('D16', 7.9, LED_Z + 0.05);

  // Copper. Widest first, then the short feeds, then the long buses.
  var W = U[4], E = U[0], N = U[6], So = U[2];
  for (i = 0; i < 3; i++) route(pin(-15.7, -1.65 + i * 0.75, 0), W[3 + i * 4], R_KICK, 0.14);
  route(CB[0][2], W[1], R_CAP, 0.1); route(CB[0][1], W[0], R_CAP, 0.05); route(CB[0][0], RB[4][6], R_CAP, 0.05);
  route(CB[1][0], QR[6][2], R_CAP, 0.05); route(CB[1][1], QR[0][1], R_CAP, 0.05); route(CB[1][2], QR[0][3], R_CAP, 0.05);
  var dls = DL[2], dle = DL[0], drs = DR[2], dre = DR[0], drw = DR[4];
  for (i = 0; i < 4; i++) route(dls[i + 1], LP[i], R_FEED, 0.05);
  route(dle[6], LP[4], R_FEED, 0.05); route(dle[5], LP[5], R_FEED, 0.05);
  for (i = 6; i < 10; i++) route(So[4 + (i - 6) * 3], LP[i], R_FEED, 0.05);
  route(drw[5], LP[10], R_FEED, 0.05);
  for (i = 11; i < 15; i++) route(drs[i - 10], LP[i], R_FEED, 0.05);
  route(dre[5], LP[15], R_FEED, 0.05);
  for (i = 0; i < 4; i++) route(So[3 - i], dle[4 - i], R_BUS, 0.05);
  bus(E, drw, 5, R_BUS, 0.05, false, 11, 0);
  bus(N, RA[0], 7, R_BUS, 0.05, true, 0, 1);
  for (i = 6; i >= 0; i--) route(N[10 + i], DP[1 + i], R_BUS, 0.05);
  bus(RA[4], RB[0], 5, R_BUS, 0.05, false, 1, 1);
  bus(E, QR[4], 5, R_BUS, 0.05, false, 4, 0);
  bus(DR[6], SR[4], 3, R_BUS, 0.05, true, 1, 4);
  bus(DL[6], RB[0], 4, R_BUS, 0.05, true, 1, 6);
  bus(DL[4], SL[0], 4, R_BUS, 0.05, false, 1, 1);
  bus(QR[2], SR[4], 4, R_BUS, 0.05, true, 1, 1);
  bus(DR[0], QR[2], 2, R_BUS, 0.05, false, 0, 0);
  bus(N, QB[2], 3, R_BUS, 0.05, false, 7, 0);
  bus(DR[6], QR[4], 2, R_BUS, 0.05, true, 4, 5);

  // Unused pins escape to a via; every via gets a little copper of its own.
  function stub(P) {
    if (P.used || rand() < 0.25) return;
    var n = 2 + Math.floor(rand() * 3), d = P.dir, gx = P.gx, gz = P.gz, pts = [P.x, P.z, wx(gx), wz(gz)], ok = 0;
    if (rand() < 0.6) d = (d + (rand() < 0.5 ? 1 : 7)) & 7;
    for (var s = 0; s < n; s++) {
      var nx = gx + DX[d], nz = gz + DZ[d];
      if (!cellOpen(nx, nz, false, -1, -1) || ((d & 1) && occ[gz * GX + nx] === 2 && occ[nz * GX + gx] === 2)) break;
      gx = nx; gz = nz; ok++; occ[gz * GX + gx] = 2;
    }
    if (!ok) return;
    pts.push(wx(gx), wz(gz)); stubs.push(pts); vias.push([wx(gx), wz(gz), 0.095]);
  }
  var all = [U, DL, DR, RA, RB, QR, SL, SR, QB];
  for (i = 0; i < all.length; i++) for (k in all[i]) for (j = 0; j < all[i][k].length; j++) stub(all[i][k][j]);

  // Eight indicator LEDs, one per band, by position along the board.
  for (i = 0; i < 8; i++) for (j = 0; j < 200; j++) {
    x = -11.5 + i * 3.3 + (rand() - 0.5) * 2.4; z = -7.8 + rand() * 11;
    if (!isFree(x, z, 0.42, 0.26)) continue;
    block(x, z, 0.4, 0.25, 1); passive(x, z, false, M_IND, i, false); silk(x, z, 0.4, 0.2); break;
  }
  // Small resistors and capacitors wherever there is room, in tidy pairs.
  var placed = 0;
  for (i = 0; i < 2600 && placed < 96; i++) {
    x = wx(Math.floor(rand() * GX)); z = wz(Math.floor(rand() * GZ));
    var vert = rand() < 0.5, mat = rand() < 0.5 ? M_CERAMIC : M_RESISTOR, big = rand() < 0.25, run = 1 + Math.floor(rand() * 3);
    for (k = 0; k < run; k++) {
      var px = x + (vert ? k * 0.5 : 0), pz = z + (vert ? 0 : k * 0.5);
      if (!isFree(px, pz, vert ? 0.2 : 0.38, vert ? 0.38 : 0.2)) break;
      block(px, pz, vert ? 0.25 : 0.4, vert ? 0.4 : 0.25, 1);
      passive(px, pz, vert, mat, 0, big);
      if (k === 0 && rand() < 0.6) label((mat === M_CERAMIC ? 'C' : 'R') + (20 + placed), px - 0.2, pz + (vert ? 0.62 : 0.4) * (run > 1 && !vert ? -1 : 1), 0.17);
      placed++;
    }
  }
  // Stitching vias in the open ground plane.
  for (i = 0; i < 1500 && vias.length < 420; i++) {
    x = wx(Math.floor(rand() * GX)); z = wz(Math.floor(rand() * GZ));
    if (isFree(x, z, 0.1, 0.1)) { vias.push([x, z, 0.075]); occ[cz(z) * GX + cx(x)] = 1; }
  }
})();

// Which routes start at the processor, at a driver, and so on: pulses pick from these.
var byClass = [[], [], [], []], fromCpu = [], cpuFeeds = [];
(function () {
  for (var i = 0; i < routes.length; i++) {
    var r = routes[i];
    byClass[r.cls].push(r);
    if (Math.max(Math.abs(r.x - CPU.x), Math.abs(r.z - CPU.z)) < CPU.h + 0.4) (r.cls === R_FEED ? cpuFeeds : fromCpu).push(r);
  }
})();

// ════════════════════════════════════════════════════════════════════════════
// SHADERS
// Light that belongs to the board (pulses in the copper, LEDs, the warm
// processor, the capacitor discharge) is first drawn into a small top-down
// LIGHT MAP. The board and every part then read that map, so a pulse really
// does light the solder, legs and cans it runs past.
// ════════════════════════════════════════════════════════════════════════════
var GLSL_HEAD = '#version 300 es\nprecision highp float;\nprecision highp int;\n';

// A photographer's studio: dark, one long softbox low behind the board (it
// draws the gloss across the soldermask), one overhead, a coloured side fill.
var GLSL_ENV = [
  'uniform vec3 uEnvLow, uEnvHigh, uKeyCol, uFillCol;',
  'uniform float uBox;',                         // height of the back softbox, follows the camera pitch
  'float boxMask(vec2 p, vec2 lo, vec2 hi, float s){ vec2 a = smoothstep(lo - s, lo + s, p) * (1.0 - smoothstep(hi - s, hi + s, p)); return a.x * a.y; }',
  'vec3 env(vec3 d, float rough){',
  '  float s = 0.03 + rough * 0.5;',
  '  vec3 c = mix(uEnvLow, uEnvHigh, smoothstep(-0.3, 1.0, d.y));',
  '  if (d.z < 0.0) { vec2 p = d.xy / max(-d.z, 0.05); c += uKeyCol * boxMask(p, vec2(-0.75, uBox), vec2(1.1, uBox + 0.16), s) * 1.9; }',
  '  if (d.y > 0.0) { vec2 q = d.xz / max(d.y, 0.05); c += uKeyCol * boxMask(q, vec2(-0.9, -0.2), vec2(0.6, 0.2), s) * 0.9; }',
  '  float f = max(dot(d, vec3(-0.80, 0.35, 0.49)), 0.0); f *= f;',
  '  c += uFillCol * f * f * 0.9;',
  '  return c;',
  '}',
  'const vec3 KEY = vec3(0.46, 0.72, -0.52);',
  'vec3 fres(float c, vec3 f0){ float m = clamp(1.0 - c, 0.0, 1.0); float m2 = m * m; return f0 + (1.0 - f0) * m2 * m2 * m; }',
  'float ggx(vec3 N, vec3 V, vec3 L, float r){ vec3 H = normalize(L + V); float n = max(dot(N, H), 0.0), a = r * r, a2 = a * a, d = n * n * (a2 - 1.0) + 1.0; return a2 / (3.1416 * d * d + 1e-5) * max(dot(N, L), 0.0) * 0.25; }',
  // circle of confusion, packed 0..1 around 0.5 so it also survives an 8-bit target
  'uniform vec3 uLens;',                         // focus distance, strength, near limit
  'float cocOf(float dist){ float c = (dist - uLens.x) / dist * uLens.y; return 0.5 + 0.5 * clamp(c, -uLens.z, 1.0); }',
  ''
].join('\n');

// Top-down light map lookup. uv from world xz.
var GLSL_MAPUV = 'vec2 boardUv(vec2 p){ return (p - vec2(' + BX0.toFixed(2) + ', ' + BZ0.toFixed(2) + ')) / vec2(' + BW.toFixed(2) + ', ' + BD.toFixed(2) + '); }\n';

// ── Copper strips: the glow in and around every route ───────────────────────
// Drawn twice: wide into the light map, narrow over the board.
var VS_STRIP = [GLSL_HEAD,
  'layout(location = 0) in vec4 aPos;',          // x, z, miter x, miter z
  'layout(location = 1) in vec4 aData;',         // side, distance along, route, half width
  'layout(location = 2) in vec2 aRoute;',        // length, class
  'uniform mat4 uViewProj;',
  'uniform sampler2D uPulses;',                  // 4 texels per route: head, strength, tail, kind
  'uniform vec2 uStrip;',                        // extra half width, 1 = draw into the light map
  'out vec3 vS;',                                // across (units), along, half width
  'out vec2 vWorld;',
  'flat out vec2 vRoute;',
  'flat out vec4 vP0, vP1, vP2, vP3;',
  'void main(){',
  '  float hw = aData.w + uStrip.x;',
  '  vec2 p = aPos.xy + aPos.zw * aData.x * hw;',
  '  vS = vec3(aData.x * hw, aData.y, aData.w); vRoute = aRoute; vWorld = p;',
  '  int r = int(aData.z + 0.5);',
  '  vP0 = texelFetch(uPulses, ivec2(0, r), 0); vP1 = texelFetch(uPulses, ivec2(1, r), 0);',
  '  vP2 = texelFetch(uPulses, ivec2(2, r), 0); vP3 = texelFetch(uPulses, ivec2(3, r), 0);',
  '  if (uStrip.y > 0.5) gl_Position = vec4((p - vec2(' + BX0.toFixed(1) + ', ' + BZ0.toFixed(1) + ')) / vec2(' + BW.toFixed(1) + ', ' + BD.toFixed(1) + ') * 2.0 - 1.0, 0.0, 1.0);',
  '  else gl_Position = uViewProj * vec4(p.x, 0.012, p.y, 1.0);',
  '}'].join('\n');
var FS_STRIP = [GLSL_HEAD,
  'in vec3 vS; in vec2 vWorld;',
  'flat in vec2 vRoute;',
  'flat in vec4 vP0, vP1, vP2, vP3;',
  'uniform vec2 uStrip;',
  'uniform vec3 uKind[4];',                      // kick, snare, data, hat
  'uniform vec3 uHot;',
  'uniform vec4 uIdle;',                         // standing current per class
  'uniform sampler2D uSpec;',
  'out vec4 o;',
  'vec3 pulse(vec4 P){',
  '  if (P.y < 0.002) return vec3(0.0);',
  '  float d = P.x - vS.y;',
  '  float tail = smoothstep(-0.07, 0.03, d) * exp(-max(d, 0.0) / P.z);',
  '  float head = exp(-d * d * 60.0);',
  '  int k = int(P.w + 0.5);',
  '  if (k == 2) { float b = fract(vS.y * 3.2 - P.x * 3.2 + 0.5); tail *= 0.15 + 1.2 * smoothstep(0.30, 0.38, b) * (1.0 - smoothstep(0.72, 0.80, b)); }',   // data travels as bits
  '  return (uKind[k] * tail + mix(uKind[k], uHot, 0.75) * head * 1.3) * P.y;',
  '}',
  'void main(){',
  '  int cls = int(vRoute.y + 0.5);',
  '  vec3 c = pulse(vP0) + pulse(vP1) + pulse(vP2) + pulse(vP3);',
  // every trace also idles at the level of its own band, by position along the board
  '  float band = texture(uSpec, vec2(clamp((vWorld.x + 13.0) / 26.0, 0.02, 0.98), 0.5)).r;',
  '  c += (cls == 3 ? uKind[1] : uKind[0]) * uIdle[cls] * (0.35 + band * 1.3);',
  '  float a = abs(vS.x), f;',
  '  if (uStrip.y > 0.5) { float w = vS.z + uStrip.x; float q = a / w; f = exp(-q * q * 7.0) * 0.8 + 0.2 * (1.0 - q) * (1.0 - q); o = vec4(c * f, 1.0); return; }',
  '  float w = fwidth(a);',
  '  f = 1.0 - smoothstep(vS.z - w * 0.7, vS.z + w * 0.7 + 0.006, a);',
  '  f *= 0.75 + 0.45 * (1.0 - a / (vS.z + 1e-3));',
  '  o = vec4(c * max(f, 0.0), 0.0);',
  '}'].join('\n');

// ── Light map base: warmth under the processor, bank discharge, display spill ─
var FS_LIGHTBASE = [GLSL_HEAD, GLSL_ENV.split('\n').filter(function (l) { return l.indexOf('boxMask(vec2') > 0; }).join('\n'),
  'in vec2 vUv; out vec4 o;',
  'uniform vec3 uHeat, uRingCol, uDispCol;',
  'uniform vec4 uRing;',                          // left radius, right radius, strength, flash
  'uniform vec4 uBanks;',
  'uniform vec3 uKickWave;',                      // radius, strength
  'uniform vec3 uWaveCol;',
  'float rings(vec2 p, vec2 c, float r){ float d = length((p - c) * vec2(0.8, 1.0)); float q = (d - r) / (0.25 + r * 0.12); return exp(-q * q) + 0.25 * smoothstep(r + 0.2, 0.0, d); }',
  'void main(){',
  '  vec2 p = vec2(' + BX0.toFixed(1) + ', ' + BZ0.toFixed(1) + ') + vUv * vec2(' + BW.toFixed(1) + ', ' + BD.toFixed(1) + ');',
  '  vec2 q = abs(p - vec2(' + CPU.x + ', ' + CPU.z.toFixed(1) + ')) - ' + CPU.h.toFixed(2) + ';',
  '  float d = length(max(q, 0.0));',
  '  vec3 c = uHeat * (exp(-d * 2.2) + 0.22 * exp(-d * 0.55));',
  '  float kq = (d - uKickWave.x) / (0.2 + uKickWave.x * 0.16);',
  '  c += uWaveCol * exp(-kq * kq) * uKickWave.y;',
  '  c += uRingCol * uRing.z * (rings(p, uBanks.xy, uRing.x) + rings(p, uBanks.zw, uRing.x));',
  '  vec2 s = p - vec2(' + DISP.x.toFixed(1) + ', ' + (DISP.z + 1.3).toFixed(1) + ');',
  '  c += uDispCol * exp(-dot(s * vec2(0.42, 0.9), s * vec2(0.42, 0.9)));',
  '  o = vec4(c, 1.0);',
  '}'].join('\n');

// ── LED pools in the light map ──────────────────────────────────────────────
var GLSL_LED = [
  'uniform float uLed[16];',
  'uniform float uPeak[16];',
  'uniform float uInd[8];',
  'uniform vec3 uLedA, uLedB, uIndCol, uLedHot;',
  // row j of 6 lights as the column\'s level rises past it, with an analogue edge
  'float ledOn(int i, float j){ return smoothstep(0.0, 1.0, uLed[i] * 6.0 - j + 0.15); }',
  'vec3 ledCol(int i, float j){',
  '  vec3 c = mix(uLedA, uLedB, smoothstep(1.0, 5.0, j)) * (0.035 + 1.0 * ledOn(i, j));',
  '  float pk = 1.0 - smoothstep(0.35, 0.6, abs(uPeak[i] * 6.0 - 0.5 - j));',
  '  return c + mix(uLedB, uLedHot, 0.25) * pk * 0.5 * smoothstep(0.02, 0.1, uPeak[i]);',
  '}', ''].join('\n');
var VS_POOL = [GLSL_HEAD, GLSL_LED,
  'layout(location = 4) in vec4 aL;',            // x, z, column or band, row (-1 = indicator)
  'out vec2 vQ; flat out vec3 vC;',
  'void main(){',
  '  vec2 q = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0 - 1.0;',
  '  vQ = q; int i = int(aL.z + 0.5);',
  '  bool led = aL.w >= 0.0;',
  '  vC = led ? ledCol(i, aL.w) * 0.55 : uIndCol * uInd[i] * 1.5;',
  '  vec2 p = aL.xy + q * (led ? vec2(0.95, 0.75) : vec2(1.5));',
  '  gl_Position = vec4((p - vec2(' + BX0.toFixed(1) + ', ' + BZ0.toFixed(1) + ')) / vec2(' + BW.toFixed(1) + ', ' + BD.toFixed(1) + ') * 2.0 - 1.0, 0.0, 1.0);',
  '}'].join('\n');
var FS_POOL = [GLSL_HEAD, 'in vec2 vQ; flat in vec3 vC; out vec4 o;',
  'void main(){ float d = dot(vQ, vQ); if (d > 1.0) discard; float f = 1.0 - d; o = vec4(vC * f * f * (0.4 + 1.6 * exp(-d * 5.0)), 1.0); }'].join('\n');

// ── The board surface ───────────────────────────────────────────────────────
var VS_BOARD = [GLSL_HEAD,
  'uniform mat4 uViewProj; out vec3 vW;',
  'void main(){ vec2 q = vec2(float(gl_VertexID & 1), 1.0 - float(gl_VertexID >> 1));',
  '  vW = vec3(' + BX0.toFixed(1) + ' + q.x * ' + BW.toFixed(1) + ', 0.0, ' + BZ0.toFixed(1) + ' + q.y * ' + BD.toFixed(1) + '); gl_Position = uViewProj * vec4(vW, 1.0); }'].join('\n');
var FS_BOARD = [GLSL_HEAD, GLSL_NOISE, GLSL_ENV, GLSL_MAPUV,
  'in vec3 vW; out vec4 o;',
  'uniform sampler2D uArt, uShade, uLight, uMirror;',
  'uniform vec3 uCam, uMask, uMaskCu, uSilk;',
  'uniform vec2 uRes, uTexel;',                  // drawing size, art texel
  'uniform vec3 uBoard;',                        // mirror strength, treble shimmer, softbox gloss
  'void main(){',
  '  vec2 uv = boardUv(vW.xz);',
  '  vec4 t = texture(uArt, uv);',               // r copper, g silkscreen, b bare metal
  '  vec2 e = uTexel * 1.5;',
  '  float dx = texture(uArt, uv + vec2(e.x, 0.0)).r - texture(uArt, uv - vec2(e.x, 0.0)).r;',
  '  float dz = texture(uArt, uv + vec2(0.0, e.y)).r - texture(uArt, uv - vec2(0.0, e.y)).r;',
  '  vec2 sh = texture(uShade, uv).rg;',
  '  vec3 toCam = uCam - vW; float dist = length(toCam); vec3 V = toCam / dist;',
  '  float n1 = vnoise2(vW.xz * 2.3), n2 = vnoise2(vW.xz * 23.0);',
  '  vec3 N = normalize(vec3(-dx * 0.55 + (n1 - 0.5) * 0.022 + (n2 - 0.5) * 0.02, 1.0, -dz * 0.55 + (vnoise2(vW.zx * 2.1 + 9.0) - 0.5) * 0.022 + (n2 - 0.5) * 0.014));',
  '  float nv = max(dot(N, V), 0.02);',
  '  float metal = smoothstep(0.35, 0.75, t.b), silk = t.g * (1.0 - metal);',
  '  float ao = 1.0 - sh.r * 0.72, sun = 1.0 - sh.g * 0.85;',
  '  vec3 L = textureLod(uLight, uv, 0.0).rgb + textureLod(uLight, uv, 3.0).rgb * 0.5;',
  // soldermask over fibreglass, over copper where there is some
  '  vec3 alb = mix(uMask, uMaskCu, t.r) * (0.92 + 0.16 * n2);',
  '  alb = mix(alb, uSilk, silk * 0.85);',
  '  vec3 col = alb * (uEnvHigh * 1.2 * ao + uKeyCol * max(dot(N, KEY), 0.0) * 0.62 * sun + L * 2.1);',
  '  vec3 R = reflect(-V, N); R.y = abs(R.y);',
  '  float rough = 0.07 + 0.09 * n1 + silk * 0.4;',
  '  vec3 F = fres(nv, vec3(0.036)) * (1.0 - silk * 0.7);',
  '  col += env(R, rough) * F * mix(1.0, sun, 0.4) * ao * 0.62 * uBoard.z;',
  '  col += uKeyCol * ggx(N, V, KEY, rough + 0.12) * 0.08 * sun * uBoard.z;',
  // bare pads, vias and gold fingers
  '  if (metal > 0.001) {',
  '    vec3 mc = mix(vec3(0.78, 0.77, 0.74), vec3(0.95, 0.68, 0.30), t.a);',
  '    vec3 m = mc * (env(R, 0.22) * 0.9 * ao + uEnvHigh * 0.5 + L * 0.9 + uKeyCol * ggx(N, V, KEY, 0.34) * (0.7 + uBoard.y) * sun);',
  '    col = mix(col, m, metal);',
  '  }',
  // what stands on the board, mirrored in the gloss
  '  vec2 suv = gl_FragCoord.xy / uRes + vec2(N.x, -N.z * 0.6) * 0.22;',
  '  vec3 mir = textureLod(uMirror, suv, 0.6 + rough * 4.0).rgb;',
  '  col += min(mir, vec3(6.0)) * (F * 1.5 + metal * 0.25) * uBoard.x;',
  '  o = vec4(col, cocOf(dist));',
  '}'].join('\n');

// ── Everything that stands on the board, all instanced ──────────────────────
// uGeo 0: a rounded box built from corner signs plus a unit normal, so the
// edge radius stays round at any size. uGeo 1: an ordinary mesh, scaled.
var VS_PART = [GLSL_HEAD,
  'layout(location = 0) in vec3 aPos; layout(location = 1) in vec3 aNrm;',
  'layout(location = 4) in vec4 aI0; layout(location = 5) in vec4 aI1; layout(location = 6) in vec4 aI2;',
  'uniform mat4 uViewProj; uniform int uGeo; uniform float uFlip;',
  'out vec3 vW, vN, vL, vLN; flat out vec4 vI; flat out vec4 vH;',
  'void main(){',
  '  vec3 h = aI1.xyz; float r = min(aI1.w, min(h.x, min(h.y, h.z)));',
  '  vec3 p, n;',
  '  if (uGeo == 0) { p = aPos * (h - r) + aNrm * r; n = aNrm; }',
  '  else { p = aPos * h; n = normalize(aNrm / h); }',
  '  vL = p; vLN = n;',
  '  float ct = cos(aI2.w), st = sin(aI2.w), c = cos(aI0.w), s = sin(aI0.w);',
  '  p.yz = vec2(ct * p.y - st * p.z, st * p.y + ct * p.z); n.yz = vec2(ct * n.y - st * n.z, st * n.y + ct * n.z);',
  '  p.xz = vec2(c * p.x + s * p.z, -s * p.x + c * p.z); n.xz = vec2(c * n.x + s * n.z, -s * n.x + c * n.z);',
  '  vW = p + aI0.xyz; vN = n; vI = aI2; vH = vec4(h, r);',
  '  gl_Position = uViewProj * vec4(vW.x, vW.y * uFlip, vW.z, 1.0);',
  '}'].join('\n');
var FS_PART = ['', GLSL_NOISE, GLSL_ENV, GLSL_MAPUV, GLSL_LED,
  'in vec3 vW, vN, vL, vLN; flat in vec4 vI; flat in vec4 vH; out vec4 o;',
  'uniform sampler2D uLight, uText, uSpec, uWave;',
  'uniform vec3 uCam, uHeat, uMask, uDieA, uDieB, uDieC, uTopCol;',
  'uniform vec4 uChip;',                         // bass, kick flash, level, time
  'uniform vec4 uParts;',                        // capacitor flash, treble shimmer, idle, display gain
  'float spec(float x){ return texture(uSpec, vec2(clamp(x, 0.008, 0.992), 0.5)).r; }',
  // The silicon: a floorplan of 8 x 8 blocks, bass in the middle, treble at the rim.
  'vec3 die(vec2 p, vec3 V, vec3 N, out vec3 refl){',
  '  vec2 g = (p * 0.5 + 0.5) * 8.0; vec2 id = floor(g), f = fract(g);',
  '  float h1 = hash21(id + 3.0), h2 = hash21(id + 71.0);',
  // neighbouring blocks sometimes merge, so the floorplan is not a chessboard
  '  vec2 b2 = floor(id * 0.5); float hb = hash21(b2 + 11.0);',
  '  if (hb > 0.55) { f = fract(g * 0.5); id = b2 * 2.0 + 0.5; h1 = hash21(b2 + 5.0); h2 = hash21(b2 + 9.0); }',
  '  else if (hb > 0.3) { f = vec2(f.x, fract(g.y * 0.5)); id.y = b2.y * 2.0 + 0.5; h1 = hash21(vec2(id.x, b2.y) + 5.0); }',
  '  vec2 cid = (id + 0.5) / 8.0 * 2.0 - 1.0;',
  '  float rad = clamp(max(abs(cid.x), abs(cid.y)) * 0.85 + (h2 - 0.5) * 0.25, 0.0, 1.0);',
  '  float s = spec(0.02 + rad * 0.86);',
  '  vec2 m = min(f, 1.0 - f); float edge = min(m.x, m.y);',
  '  vec2 fw = fwidth(g);',
  '  float gap = smoothstep(0.03, 0.03 + max(fw.x, fw.y) * 1.2, edge);',
  // rows of standard cells inside each block
  '  vec2 q = p * (h1 > 0.5 ? vec2(1.0, 46.0) : vec2(46.0, 1.0));',
  '  float ln = h1 > 0.5 ? q.y : q.x, lw = fwidth(ln);',
  '  float cells = mix(0.5, smoothstep(0.25, 0.5, abs(fract(ln) - 0.5)), clamp(1.2 - lw * 1.5, 0.0, 1.0));',
  '  float bits = hash21(floor(p * 23.0) + id * 7.0);',
  '  float busy = smoothstep(0.35, 1.0, bits + s * 0.8);',
  '  float act = s * s * 0.85 + s * 0.10 + uParts.z * 0.10 * (0.5 + 0.5 * sin(uChip.w * 0.9 - rad * 5.0 + h1 * 1.5));',
  '  vec3 tone = mix(uDieA, uDieB, smoothstep(0.35, 0.95, h2 * 0.5 + rad * 0.6));',
  '  vec3 e = tone * act * (0.35 + 0.9 * cells) * (0.55 + 0.9 * busy) * gap;',
  '  e += mix(uDieA, uLedHot, 0.45) * (1.0 - gap) * (0.04 + uChip.x * 0.45 + uChip.y * 1.1);',        // the grid between blocks carries bass and kick
  '  float c0 = exp(-dot(p, p) * 2.6);',
  '  e += mix(uDieA, uLedHot, 0.3) * c0 * (uChip.y * 0.5 + uChip.x * 0.15) * (0.4 + 0.6 * cells);',
  '  vec2 ea = 1.0 - abs(p); float bond = smoothstep(0.05, 0.03, min(ea.x, ea.y));',
  '  float pad = step(0.4, fract((ea.x < ea.y ? p.y : p.x) * 17.0)) * bond;',
  // thin-film colour, turning with the view
  '  float ph = dot(V, vec3(3.1, 2.2, 4.0)) + h1 * 2.2 + rad * 1.3 + p.x * 0.9;',
  '  vec3 film = mix(uDieA, uDieB, 0.5 + 0.5 * sin(ph * 2.1)); film = mix(film, uDieC, 0.5 + 0.5 * sin(ph * 3.3 + 1.7));',
  '  refl = (film * 0.42 + 0.03) * (0.35 + 0.65 * cells) * mix(0.4, 1.0, gap) + vec3(0.9, 0.65, 0.3) * pad;',
  '  return e * (1.0 - bond) + uDieA * bond * (0.05 + uChip.x * 0.2);',
  '}',
  'float wav(float x){ float s = 0.0; for (int i = -2; i <= 2; i++) s += texture(uWave, vec2(x + float(i) * 0.0035, 0.5)).r; return s * 0.4 - 1.0; }',
  'vec3 screen(vec2 p){',                        // p -1..1, y up
  '  vec2 fw = fwidth(p);',
  '  float w = wav(0.5 + p.x * 0.2);',
  '  float w2 = wav(0.5 + (p.x + fw.x) * 0.2);',
  '  float bx = fract(uChip.w * 0.16) * 2.6 - 1.3, bd = (p.x - bx) * 9.0;',       // silence: a slow blip crosses the screen
  '  float y = w * uParts.w * (1.0 - p.x * p.x * 0.35) + uParts.z * 0.55 * exp(-bd * bd) * sin(bd * 2.2);',
  '  float y2 = w2 * uParts.w * (1.0 - p.x * p.x * 0.35) + uParts.z * 0.55 * exp(-(bd + 9.0 * fw.x) * (bd + 9.0 * fw.x)) * sin((bd + 9.0 * fw.x) * 2.2);',
  '  float sl = (y2 - y) / max(fw.x, 1e-5), dd = abs(p.y - y) / sqrt(1.0 + sl * sl * 0.18);',
  '  float line = smoothstep(0.03 + fw.y, 0.01, dd), glow = exp(-dd * 11.0);',
  '  vec2 gr = abs(fract(p * vec2(6.0, 3.0) + 0.5) - 0.5) / (fw * vec2(6.0, 3.0));',
  '  float grid = (1.0 - smoothstep(0.4, 1.3, min(gr.x, gr.y))) * 0.10;',
  '  float in1 = smoothstep(1.0, 0.985, abs(p.x)) * smoothstep(1.0, 0.97, abs(p.y));',
  '  return (uLedB * (grid + 0.035) + mix(uLedB, uLedHot, 0.6) * line * 2.4 + uLedB * glow * 0.3) * in1;',
  '}',
  'void main(){',
  '#ifdef MIRROR',
  '  if (vW.y < 0.02) discard;',
  '#endif',
  '  int m = int(vI.x + 0.5);',
  '  vec3 N = normalize(vN), toCam = uCam - vec3(vW.x, vW.y, vW.z); float dist = length(toCam); vec3 V = toCam / dist;',
  '  vec3 LN = normalize(vLN);',
  '  float top = smoothstep(0.85, 0.97, LN.y);',
  '  vec2 u = vL.xz / vH.xz;',                   // -1..1 across the top
  '  vec3 alb = vec3(0.02), em = vec3(0.0); float rough = 0.5, metal = 0.0, spk = 1.0;',
  '  float rnd = vI.z;',
  '  if (m == 0) {',                             // black epoxy, laser-etched marking
  '    float gr = hash21(floor(vL.xz * 90.0)) * 0.5 + vnoise2(vL.xz * 40.0) * 0.5;',
  '    alb = vec3(0.017 + 0.010 * gr); rough = 0.42 + 0.16 * gr;',
  '    if (vI.y < 14.5 && top > 0.0) {',
  '      vec2 ar = vH.x > vH.z ? vec2(1.0, vH.z / vH.x) : vec2(vH.x / vH.z, 1.0);',
  '      vec2 q = vH.x >= vH.z ? u * ar : vec2(-u.y, u.x) * ar.yx; q = q / 0.92;',
  '      float cell = vI.y; vec2 tuv = (vec2(mod(cell, 4.0), floor(cell / 4.0)) + vec2(q.x, q.y) * 0.5 + 0.5) / 4.0;',
  '      float ink = max(abs(q.x), abs(q.y)) < 0.98 ? texture(uText, tuv).r : 0.0;',
  '      alb += ink * 0.22 * top; rough = mix(rough, 0.7, ink);',
  '    }',
  '  } else if (m == 1 || m == 2) {',            // chip capacitor / resistor
  '    float cap = smoothstep(0.60, 0.64, abs(vL.x) / vH.x);',
  '    alb = m == 1 ? mix(vec3(0.20, 0.125, 0.07), vec3(0.13, 0.10, 0.085), rnd) : mix(vec3(0.60), vec3(0.012), top); rough = m == 1 ? 0.45 : 0.3;',
  '    if (m == 2) { vec2 q = vL.xz / vH.z; float g = step(abs(q.y), 0.45) * step(abs(q.x), 0.85); alb += g * step(0.45, hash21(floor(q * vec2(4.5, 5.0)) + rnd * 91.0)) * 0.35 * top * (1.0 - cap); }',
  '    alb = mix(alb, vec3(0.80, 0.79, 0.77), cap); metal = cap; rough = mix(rough, 0.28, cap);',
  '  } else if (m == 3) {',                      // LED bar
  '    float w = smoothstep(0.80, 0.74, abs(u.x)) * smoothstep(0.92, 0.75, abs(u.y)) * top;',
  '    float ends = smoothstep(0.86, 0.90, abs(u.x));',
  '    vec3 lc = ledCol(int(vI.y + 0.5), rnd);',
  '    alb = mix(vec3(0.16), vec3(0.8, 0.79, 0.77), ends); metal = ends; rough = 0.3;',
  '    alb = mix(alb, vec3(0.03), w);',
  '    float die = exp(-dot(u * vec2(1.6, 1.0), u * vec2(1.6, 1.0)) * 2.0);',
  '    float br = dot(lc, vec3(0.333));',
  '    em = lc * w * (0.9 + 1.5 * die) + mix(lc, uLedHot * br, 0.35) * w * die * 1.1 + lc * (1.0 - w) * 0.22 * (1.0 - ends); spk = mix(1.0, 0.3, w);',
  '  } else if (m == 4) {',                      // indicator
  '    float cap = smoothstep(0.60, 0.64, abs(vL.x) / vH.x), g = uInd[int(vI.y + 0.5)];',
  '    alb = mix(vec3(0.5), vec3(0.8, 0.79, 0.77), cap); metal = cap; rough = 0.3;',
  '    em = mix(uIndCol, uLedHot, 0.12) * (1.0 - cap) * (0.05 + g * 2.0);',
  '  } else if (m == 5) {',                      // stamped metal can
  '    alb = vec3(0.70, 0.70, 0.69); metal = 1.0; rough = 0.26 + 0.05 * vnoise2(vL.xz * vec2(4.0, 90.0));',
  '    if (vI.y > 7.5) { vec2 tuv = (vec2(mod(vI.y, 4.0), floor(vI.y / 4.0)) + u * vec2(0.5, 0.5 * vH.z / vH.x) + 0.5) / 4.0; alb *= 1.0 - 0.75 * texture(uText, tuv).r * top; }',
  '  } else if (m == 6) { alb = vec3(0.022); rough = 0.45;',
  '  } else if (m == 7) {',                      // processor substrate
  '    alb = uMask * 0.7 + 0.004; rough = 0.25;',
  '    vec2 q = abs(vL.xz); float e = vH.x - max(q.x, q.y);',
  '    vec2 d = fract(vL.xz * 7.0) - 0.5; float dot1 = smoothstep(0.20, 0.13, length(d)) * step(e, 0.12) * top;',
  '    alb = mix(alb, vec3(0.9, 0.65, 0.3), dot1); metal = dot1;',
  '  } else if (m == 8) {',                      // silicon behind glass
  '    vec3 rf; vec3 e = die(vL.xz / (vH.xz * 0.95), V, N, rf);',
  '    vec2 q = abs(u); float rim = smoothstep(0.945, 0.96, max(q.x, q.y));',
  '    alb = mix(rf, vec3(0.75, 0.66, 0.5), rim); metal = 1.0; rough = mix(0.34, 0.25, rim); em = e * (1.0 - rim) * top;',
  '  } else if (m == 9) {',                      // display
  '    vec2 q = vec2(u.x / 0.93, -(u.y - 0.0) / 0.84); float s = step(max(abs(q.x), abs(q.y)), 1.0) * top;',
  '    alb = mix(vec3(0.03), vec3(0.004), s); rough = mix(0.4, 0.12, s); if (s > 0.0) em = screen(q); spk = mix(1.0, 0.5, s);',
  '  } else if (m == 10) {',                     // moulded inductor
  '    alb = vec3(0.075) + 0.02 * vnoise2(vL.xz * 50.0); rough = 0.6;',
  '    vec2 tuv = (vec2(mod(vI.y, 4.0), floor(vI.y / 4.0)) + u * 0.5 + 0.5) / 4.0; alb += 0.35 * texture(uText, tuv).r * top;',
  '  } else if (m == 11) { alb = vec3(0.95, 0.68, 0.30); metal = 1.0; rough = 0.22;',
  '  } else if (m == 12) {',                     // electrolytic can
  '    float r = length(u); alb = vec3(0.74, 0.74, 0.745); metal = 1.0;',
  '    rough = 0.26; float br = vnoise2(vec2(atan(vL.z, vL.x) * 30.0, vL.y * 3.0)); rough += br * 0.08;',
  '    if (LN.y > 0.8) {',
  '      float rg = vnoise2(vec2(r * 46.0, 1.0)); rough = 0.3 + rg * 0.1;',
  '      float seg = smoothstep(-0.36, -0.39, u.x) * step(r, 0.86); alb = mix(alb, vec3(0.02), seg); metal = 1.0 - seg;',   // polarity mark
  '      vec2 k = abs(vec2(u.x + u.y, u.x - u.y)) * 0.707; float vent = smoothstep(0.035, 0.015, min(k.x, k.y)) * step(r, 0.55);',
  '      alb *= 1.0 - vent * 0.7; em = uTopCol * uParts.x * (vent * 4.0 + 0.22 * exp(-r * r * 3.0));',
  '    } else em = uTopCol * uParts.x * 0.10 * smoothstep(-0.3, 1.0, vL.y / vH.y);',
  '  } else if (m == 13) {',                     // enamelled copper wound on a ring
  '    float a = atan(vL.z, vL.x), wn = a * 5.4113 + 0.0; float t = fract(wn) * 2.0 - 1.0;',
  '    float gap = smoothstep(2.86, 2.92, abs(a));',
  '    vec3 tg = normalize(vec3(-vN.z * 0.0 - sin(a), 0.0, cos(a)));',
  '    N = normalize(N * sqrt(max(1.0 - t * t * 0.8, 0.05)) + tg * t * 0.85 * (1.0 - gap));',
  '    alb = mix(vec3(0.83, 0.36, 0.17), vec3(0.05), gap); metal = 1.0 - gap; rough = 0.24; spk = 0.35 + 0.65 * sqrt(max(1.0 - t * t, 0.0));',
  '  } else if (m == 14) { alb = vec3(0.80, 0.79, 0.77); metal = 1.0; rough = 0.24 + 0.1 * rnd;',
  '  } else { alb = mix(vec3(0.03), uMask * 1.5, 0.6); metal = 0.5; rough = 0.4; }',
  '  float nv = max(dot(N, V), 0.03), h = max(vW.y, 0.0);',
  '  float ao = 0.35 + 0.65 * smoothstep(0.0, 0.5, h + max(N.y, 0.0) * 0.5);',
  '  vec2 luv = boardUv(vW.xz + N.xz * (0.25 + h * 0.5));',
  // the board lights its parts from below and from the side
  '  vec3 L = textureLod(uLight, luv, 2.0 + h).rgb * exp(-h * 0.9) * (0.75 - 0.6 * N.y);',
  '  float row = clamp((vW.x + 7.6) / 15.2, 0.0, 1.0);',
  '  float dz = 4.8 - vW.z; vec3 ld = normalize(vec3(0.0, 0.35 - vW.y, dz + 0.001));',
  '  L += uLedA * spec(row) * max(dot(N, ld), 0.0) * 1.1 / (0.8 + dz * dz * 0.22) * step(vI.x, 2.5) ;',
  '  L += uHeat * 0.5 * exp(-length(vW - vec3(' + CPU.x + ', 0.3, ' + CPU.z.toFixed(1) + ')) * 0.7);',
  '  if (m == 8) L *= 0.12;',
  '  vec3 R = reflect(-V, N);',
  '  vec3 f0 = mix(vec3(0.045), alb, metal), F = fres(nv, f0);',
  '  vec3 dif = alb * (1.0 - metal);',
  '  vec3 col = dif * (uEnvHigh * 1.5 * ao * (0.6 + 0.4 * N.y) + uKeyCol * max(dot(N, KEY), 0.0) * 0.8 + L * 2.0);',
  // reflections: studio above the horizon, the lit board below it
  '  vec3 er = R.y > 0.0 ? env(R, rough) : textureLod(uLight, boardUv(vW.xz + R.xz * (h / max(-R.y, 0.15))), 1.5 + rough * 4.0).rgb * 0.8 + uMask * 0.6;',
  '  float g = 1.0 - rough * 0.55;',
  '  col += er * F * g * spk * ao;',
  '  col += (L * 0.55 + uEnvHigh * 0.35) * f0 * metal;',
  '  col += uKeyCol * F * ggx(N, V, KEY, rough) * (0.8 + uParts.y * metal);',
  '  col += em;',
  '  o = vec4(col, cocOf(dist));',
  '}'].join('\n');

// ── Backdrop: the dark room behind the board ────────────────────────────────
var FS_BACK = [GLSL_HEAD, 'in vec2 vUv; in vec3 vRay; out vec4 o; uniform vec3 uBg, uGlowA, uGlowB; uniform vec2 uBack;',
  'void main(){ vec3 d = normalize(vRay); float y = d.y + 0.25;',
  '  vec3 c = uBg * 0.7 + uGlowA * 0.05 * (0.5 + uBack.x) * exp(-pow((d.x + 0.25) * 2.6, 2.0) - y * y * 18.0) + uGlowB * 0.04 * (0.5 + uBack.x) * exp(-pow((d.x - 0.32) * 3.0, 2.0) - y * y * 14.0);',
  '  o = vec4(c, 1.0); }'].join('\n');

// ════════════════════════════════════════════════════════════════════════════
// DEPTH OF FIELD, then bloom and the final pass.
// The scene's alpha channel holds the circle of confusion. A half-size copy is
// gathered with a golden-angle disc: a sample counts when its own blur circle
// is wide enough to reach this pixel, so sharp things do not smear. A second
// small gather fills the gaps between the first one's samples.
// ════════════════════════════════════════════════════════════════════════════
var FS_DOF = [GLSL_HEAD, 'in vec2 vUv; out vec4 o; uniform sampler2D uTex; uniform vec2 uPx; uniform float uRad; uniform int uTaps;',
  'void main(){',
  '  vec4 c = texture(uTex, vUv); float cc = abs(c.a * 2.0 - 1.0) * uRad, cz = c.a;',
  '  vec3 sum = min(c.rgb, vec3(12.0)); float tot = 1.0, cov = cc;',
  '  float n = float(uTaps), a = 0.0;',
  '  for (int i = 1; i <= uTaps; i++) {',
  '    a += 2.39996; float r = sqrt(float(i) / n) * uRad;',
  '    vec4 s = texture(uTex, vUv + vec2(cos(a), sin(a)) * r * uPx);',
  '    float sc = abs(s.a * 2.0 - 1.0) * uRad;',
  '    if (s.a > cz) sc = min(sc, cc * 2.0);',    // something behind may not bleed over something in front
  '    float w = smoothstep(r - 0.75, r + 0.75, sc);',
  '    sum += mix(sum / tot, min(s.rgb, vec3(12.0)), w); tot += 1.0; cov = max(cov, sc * w);',
  '  }',
  '  o = vec4(sum / tot, cov / max(uRad, 0.001));',
  '}'].join('\n');
var FS_HALF = [GLSL_HEAD, 'in vec2 vUv; out vec4 o; uniform sampler2D uTex; uniform vec2 uPx;',
  'void main(){ vec4 a = texture(uTex, vUv + uPx * vec2(-0.5, -0.5)), b = texture(uTex, vUv + uPx * vec2(0.5, -0.5)), c = texture(uTex, vUv + uPx * vec2(-0.5, 0.5)), d = texture(uTex, vUv + uPx * vec2(0.5, 0.5));',
  '  float wa = 1.0 / (1.0 + max(a.r, max(a.g, a.b)) * 0.3), wb = 1.0 / (1.0 + max(b.r, max(b.g, b.b)) * 0.3), wc = 1.0 / (1.0 + max(c.r, max(c.g, c.b)) * 0.3), wd = 1.0 / (1.0 + max(d.r, max(d.g, d.b)) * 0.3);',
  '  o = vec4((a.rgb * wa + b.rgb * wb + c.rgb * wc + d.rgb * wd) / (wa + wb + wc + wd), (a.a + b.a + c.a + d.a) * 0.25); }'].join('\n');
var FS_FILL = [GLSL_HEAD, 'in vec2 vUv; out vec4 o; uniform sampler2D uTex; uniform vec2 uPx; uniform float uRad;',
  'void main(){ vec4 c = texture(uTex, vUv), s = c; float r = c.a * uRad;',
  '  for (int i = 0; i < 9; i++) { float a = float(i) * 2.39996 + 0.7; s += texture(uTex, vUv + vec2(cos(a), sin(a)) * sqrt((float(i) + 0.6) / 9.0) * r * uPx); }',
  '  o = s * 0.1; }'].join('\n');
var GLSL_FINAL = GLSL_HEAD + [
  'uniform sampler2D uScene, uBloom, uDof;',
  'uniform vec4 uA, uB;',                         // exposure, bloom, vignette, grain; time, fringe, saturation, blur radius
  'uniform vec2 uDofPx;',
  'in vec2 vUv; out vec4 o;',
  'vec3 tonemap(vec3 x){ return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }',
  'float grainHash(vec2 p){ vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }',
  'vec3 soft(vec2 uv){',
  '  vec4 b = (texture(uDof, uv + uDofPx * vec2(0.5, 0.5)) + texture(uDof, uv + uDofPx * vec2(-0.5, 0.5)) + texture(uDof, uv + uDofPx * vec2(0.5, -0.5)) + texture(uDof, uv + uDofPx * vec2(-0.5, -0.5))) * 0.25;',
  '  vec4 s = texture(uScene, uv);',
  '  float k = max(abs(s.a * 2.0 - 1.0), b.a) * uB.w;',
  '  return mix(s.rgb, b.rgb, smoothstep(0.4, 1.6, k));',
  '}',
  'void main(){',
  '  vec2 q = vUv - 0.5; vec3 c;',
  '  vec2 off = q * dot(q, q) * uB.y;',
  '  c = soft(vUv);',
  '  if (dot(q, q) > 0.12) { c.r = soft(vUv + off).r; c.b = soft(vUv - off).b; }',
  '  c += texture(uBloom, vUv).rgb * uA.y;',
  '  c *= uA.x * (1.0 - uA.z * smoothstep(0.08, 1.0, dot(q, q) * 2.0));',
  '  c = tonemap(c);',
  '  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));',
  '  c = pow(max(mix(vec3(l), c, uB.z), 0.0), vec3(1.0 / 2.2));',
  '  float n = grainHash(gl_FragCoord.xy + fract(uB.x * 7.31) * vec2(113.0, 71.0)) - 0.5;',
  '  c += n * (uA.w * (1.0 - 0.6 * l) + 1.5 / 255.0);',
  '  o = vec4(c, 1.0);',
  '}'].join('\n');

// ════════════════════════════════════════════════════════════════════════════
// AUDIO AND SIGNALS: shared by both renderers, all dt-correct.
// ════════════════════════════════════════════════════════════════════════════
var envBass = envNew(0.035, 0.28), envMid = envNew(0.06, 0.4), envTreble = envNew(0.03, 0.2), envLevel = envNew(0.12, 0.8);
var kick = beatNew(0.26), snare = beatNew(0.28), hat = beatNew(0.17, 0.09);
var idle = idleNew();
var S = { t: 0, flash: 0, wave: 99, waveAmp: 0, ring: 99, ringAmp: 0, cap: 0, beat: 2.7, data: 0, reduced: false, glide: 0, twinkle: 0 };
var led = new Float32Array(LED_COLS), peak = new Float32Array(LED_COLS), peakHold = new Float32Array(LED_COLS), ind = new Float32Array(8);
var idleAmp = new Float32Array(4);

// Pulses live in a fixed pool; nothing is allocated while the music plays.
var P_KICK = 0, P_SNARE = 1, P_DATA = 2, P_HAT = 3, MAXP = 80;
var pulses = [];
for (var pi = 0; pi < MAXP; pi++) pulses.push({ on: false, r: null, x: 0, v: 0, s: 0, tail: 0, kind: 0, hop: 0 });
function pulseAdd(r, kind, speed, strength, tail, hop) {
  if (!r) return;
  var best = null, n = 0, i, p;
  for (i = 0; i < MAXP; i++) {
    p = pulses[i];
    if (!p.on) { if (!best || best.on) best = p; continue; }
    if (p.r === r) { n++; if (n >= 4) { best = p; break; } }        // a route shows four at most
  }
  if (!best) return;
  best.on = true; best.r = r; best.x = 0; best.v = speed * (S.reduced ? 0.5 : 1); best.s = strength; best.tail = tail; best.kind = kind; best.hop = hop || 0;
}
function pick(list) { return list.length ? list[Math.floor(Math.random() * list.length) % list.length] : null; }
var feedCursor = 0, outCursor = 0;
function fanOut(n, speed, strength) {
  for (var i = 0; i < n; i++) { outCursor = (outCursor + 5) % fromCpu.length; pulseAdd(fromCpu[outCursor], P_KICK, speed, strength * 1.5, 0.8, 1); }
}

function stepAudio(f, dt) {
  var b = f.bands || {}, o = f.onset || {}, i, j, v;
  S.reduced = f.reducedMotion === true;
  envStep(envBass, b.bass || 0, dt); envStep(envMid, b.mid || 0, dt); envStep(envTreble, b.treble || 0, dt); envStep(envLevel, f.level || 0, dt);
  idleStep(idle, f.level || 0, dt);
  audSpectrum(f, dt, 0.02, 0.25);
  beatStep(kick, o.kick || 0, dt, 0.24); beatStep(snare, o.snare || 0, dt, 0.26); beatStep(hat, o.hat || 0, dt, 0.12);
  S.t += dt; S.glide += dt * (S.reduced ? 0 : 1);

  // 16 columns of four bins each, with a falling peak light.
  var mean = 0;
  for (i = 0; i < 64; i++) mean += audSpec[i];
  mean /= 64;
  for (i = 0; i < LED_COLS; i++) {
    v = 0;
    for (j = 0; j < 4; j++) v += audSpec[i * 4 + j] * 0.17 + Math.max(0, audSpec[i * 4 + j] - v) * 0.08;
    v = Math.pow(clamp01((v - 0.045 - mean * 0.12) * 1.35), 0.85);
    // silence: a slow swell wanders along the lowest row
    var w = Math.sin(S.t * 0.8 - i * 0.42); w = w > 0 ? w * w * w : 0;
    v = Math.max(v, idle.v * w * 0.2);
    led[i] = v;
    if (v >= peak[i]) { peak[i] = v; peakHold[i] = 0.35; }
    else { peakHold[i] -= dt; if (peakHold[i] < 0) peak[i] = Math.max(0, peak[i] - dt * 0.55); }
  }
  for (i = 0; i < 8; i++) {
    v = 0; for (j = 0; j < 8; j++) v += audSpec[i * 8 + j]; v = Math.max(0, v / 8 - 0.04);
    // treble makes the small lights flicker, each on its own clock
    var fl = 1 - Math.min(0.6, envTreble.v * 1.4) * (0.5 + 0.5 * Math.sin(S.t * (7 + i * 1.7) + i * 2.1)) * (S.reduced ? 0.2 : 1);
    ind[i] = v * 1.5 * fl;
  }
  ind[2] = Math.max(ind[2], idle.v * (0.32 + 0.3 * Math.sin(S.t * 1.5)));       // the status light breathes

  if (kick.hit) {
    v = kick.strength;
    for (i = 0; i < byClass[R_KICK].length; i++) pulseAdd(byClass[R_KICK][i], P_KICK, (1.6 + v * 2.4) * 12.5, 1.2 + v * 2.4, 1.8, 3);
    fanOut(6, 11 + v * 8, 0.55 + v);
    S.wave = 0; S.waveAmp = v * (S.reduced ? 0.25 : 1);
  }
  if (snare.hit) {
    v = snare.strength;
    for (i = 0; i < byClass[R_CAP].length; i++) pulseAdd(byClass[R_CAP][i], P_SNARE, 9 + v * 8, 1.2 + v * 2.0, 1.3, 1);
    S.ring = 0; S.ringAmp = v;
  }
  if (hat.hit) {
    for (i = 0; i < 3; i++) if (Math.random() < 0.6) { feedCursor = (feedCursor + 7) % byClass[R_FEED].length; pulseAdd(byClass[R_FEED][feedCursor], P_HAT, 8.5, 0.8 + hat.strength * 1.4, 0.35, 0); }
  }
  // mids: a steady stream of data on the buses
  S.data += dt * (envMid.v * 30 + envLevel.v * 12) * (S.reduced ? 0.4 : 1);
  while (S.data > 1) { S.data -= 1; pulseAdd(pick(byClass[R_BUS]), P_DATA, 3.2 + envMid.v * 3, 0.9 + envMid.v * 1.1, 1.1, 0); }
  // silence: a heartbeat walks in from the connector every three seconds or so
  if (idle.v > 0.5 || S.t < 1.4) {
    S.beat += dt;
    if (S.beat > 3.2) { S.beat = 0; pulseAdd(byClass[R_KICK][0], P_KICK, 7, 0.5, 2.4, 2); pulseAdd(pick(byClass[R_BUS]), P_DATA, 2.4, 0.5, 1.0, 0); }
  }

  for (i = 0; i < MAXP; i++) {
    var p = pulses[i];
    if (!p.on) continue;
    var was = p.x < p.r.len;
    p.x += p.v * dt;
    if (was && p.x >= p.r.len && p.hop > 0) {
      // arrival: the processor (or driver) passes it on, a little weaker
      if (p.hop >= 2) { S.flash = Math.max(S.flash, p.s * (S.reduced ? 0.15 : 0.35)); fanOut(p.hop === 3 ? 2 : 1, p.v * 0.6, p.s * 0.6); }
      else if (Math.random() < 0.5) pulseAdd(pick(byClass[R_FEED]), p.kind, p.v * 0.7, p.s * 0.55, 0.6, 0);
    }
    if (p.x > p.r.len + p.tail * 4) p.on = false;
  }
  S.flash += ((kick.pulse) * (S.reduced ? 0.3 : 1) - S.flash) * expK(dt, kick.pulse > S.flash ? (S.reduced ? 0.12 : 0.015) : 0.12);
  S.cap += ((snare.pulse) * (S.reduced ? 0.15 : 1) - S.cap) * expK(dt, snare.pulse > S.cap ? (S.reduced ? 0.15 : 0.012) : 0.12);
  S.wave += dt * (S.reduced ? 3 : 11); S.waveAmp *= Math.exp(-dt / 0.28);
  S.ring += dt * (S.reduced ? 3 : 8); S.ringAmp *= Math.exp(-dt / 0.3);

  var base = 0.05 + idle.v * 0.03 + envLevel.v * 0.05;
  idleAmp[0] = base * 1.4 + envBass.v * 0.3; idleAmp[1] = base * 1.1 + envTreble.v * 0.15; idleAmp[2] = base; idleAmp[3] = base + envBass.v * 0.08;
}

// ════════════════════════════════════════════════════════════════════════════
// WEBGL
// ════════════════════════════════════════════════════════════════════════════
var G = null, glFailed = false, builtGen = -1;
var cam = camNew(22, 1, 120);
var gov = govNew({ budgetMs: 9 });
var POST = { exposure: 1, bloom: 0.62, threshold: 1.0, knee: 0.7, radius: 1, vignette: 0.55, grain: 0.02, aberration: 0.005, saturation: 1.05, time: 0 };
var Q_MSAA = [4, 4, 2, 2, 0], Q_TAPS = [24, 20, 16, 12, 8];
var pulseTex = null, pulseData = null;
var kindCol = new Float32Array(12), cMask = new Float32Array(3), cMaskCu = new Float32Array(3), cSilk = new Float32Array(3), cLow = new Float32Array(3), cHigh = new Float32Array(3),
    cKey = new Float32Array(3), cFill = new Float32Array(3), cHeat = new Float32Array(3), cLedA = new Float32Array(3), cLedB = new Float32Array(3), cInd = new Float32Array(3), cHot = new Float32Array(3), cTmp = new Float32Array(3), cTop = new Float32Array(3), cDieC = new Float32Array(3);
var rtLight = null, rtMirror = null, rtDof = null, rtHalf = null;
var mirrorBlank = null;   // the mirror texture whose every mip is already black

// Corner-sign box: see VS_PART. Each face is a 5 x 5 patch of quads whose outer
// two rings are the rounded edge.
function roundBox() {
  var P = [], N = [], I = [], A = [-1, -0.5, 0, 0, 0.5, 1], F = [[0, 1, 2], [1, 2, 0], [2, 0, 1]], f, s, i, j;
  for (f = 0; f < 3; f++) for (s = -1; s <= 1; s += 2) {
    var b = P.length / 3;
    for (j = 0; j < 6; j++) for (i = 0; i < 6; i++) {
      var n = [0, 0, 0], c = [0, 0, 0], ax = F[f];
      n[ax[0]] = s; n[ax[1]] = Math.tan(A[i] * 0.7854); n[ax[2]] = Math.tan(A[j] * 0.7854);
      c[ax[0]] = s; c[ax[1]] = i < 3 ? -1 : 1; c[ax[2]] = j < 3 ? -1 : 1;
      var l = Math.hypot(n[0], n[1], n[2]);
      P.push(c[0], c[1], c[2]); N.push(n[0] / l, n[1] / l, n[2] / l);
    }
    for (j = 0; j < 5; j++) for (i = 0; i < 5; i++) {
      var q = b + j * 6 + i;
      if (s > 0) I.push(q, q + 1, q + 7, q, q + 7, q + 6); else I.push(q, q + 7, q + 1, q, q + 6, q + 7);
    }
  }
  return meshMake(P, N, null, I);
}
function canMesh() {
  return meshLathe([0.90, -1, 0.99, -0.95, 1, -0.90, 1, -0.60, 1, -0.60, 0.94, -0.55, 0.94, -0.50, 1, -0.45, 1, -0.45, 1, 0.90, 0.985, 0.955, 0.94, 0.99, 0.90, 1, 0.86, 0.985, 0.86, 0.985, 0, 0.985], 40);
}
function legMesh() {
  var m = meshExtrude([0, 0.20, 0, 0.155, 0.07, 0.150, 0.13, 0.02, 0.16, 0, 0.34, 0, 0.34, 0.045, 0.19, 0.045, 0.14, 0.185, 0.11, 0.20], 0.115);
  return m;
}
function instances(m, list) {
  var d = new Float32Array(list.length * 12);
  for (var i = 0; i < list.length; i++) for (var k = 0; k < 12; k++) d[i * 12 + k] = list[i][k];
  glInstances(m, d, [[4, 4], [5, 4], [6, 4]], 12);
  m.n = list.length;
  return m;
}

// The strips: one quad per route segment, mitred at the 45-degree corners.
function stripMesh() {
  var P = [], D = [], R = [], I = [], r, k;
  for (r = 0; r < routes.length; r++) {
    var rt = routes[r], p = rt.p, n = p.length / 2, at = 0, b = P.length / 4;
    for (k = 0; k < n; k++) {
      var i0 = Math.max(0, k - 1), i1 = Math.min(n - 1, k + 1);
      var ax = p[k * 2] - p[i0 * 2], az = p[k * 2 + 1] - p[i0 * 2 + 1], bx = p[i1 * 2] - p[k * 2], bz = p[i1 * 2 + 1] - p[k * 2 + 1];
      var la = Math.hypot(ax, az), lb = Math.hypot(bx, bz);
      at += la;
      if (!la) { ax = bx / lb; az = bz / lb; } else { ax /= la; az /= la; }
      if (!lb) { bx = ax; bz = az; } else { bx /= lb; bz /= lb; }
      var mx = -(az + bz), mz = ax + bx, ml = Math.hypot(mx, mz) || 1; mx /= ml; mz /= ml;
      var q = 1 / Math.max(0.5, mx * -az + mz * ax);
      for (var s = -1; s <= 1; s += 2) { P.push(p[k * 2], p[k * 2 + 1], mx * q, mz * q); D.push(s, at, r, rt.half); R.push(rt.len, rt.cls); }
      if (k < n - 1) { var v = b + k * 2; I.push(v, v + 1, v + 2, v + 1, v + 3, v + 2); }
    }
  }
  var vao = gl.createVertexArray(); gl.bindVertexArray(vao);
  [[0, P, 4], [1, D, 4], [2, R, 2]].forEach(function (a) {
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(a[1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(a[0]); gl.vertexAttribPointer(a[0], a[2], gl.FLOAT, false, 0, 0);
  });
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(I), gl.STATIC_DRAW);
  gl.bindVertexArray(null);
  return { vao: vao, count: I.length, type: gl.UNSIGNED_SHORT };
}

function newCanvas(w, h) { var c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
function canvasTex(c, unitScale) {
  var t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, c);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  var ext = gl.getExtension('EXT_texture_filter_anisotropic');
  if (ext) gl.texParameterf(gl.TEXTURE_2D, ext.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
  return t;
}
// The board's artwork, drawn once. r = copper, g = silkscreen, b = bare metal.
function bakeArt() {
  var W = Math.min(4096, gl.getParameter(gl.MAX_TEXTURE_SIZE)), K = W / BW, H = Math.round(BD * K), c = newCanvas(W, H), x = c.getContext('2d'), i, k, p;
  function sx(v) { return (v - BX0) * K; } function sz(v) { return (v - BZ0) * K; }
  function path(q) { x.beginPath(); x.moveTo(sx(q[0]), sz(q[1])); for (var n = 2; n < q.length; n += 2) x.lineTo(sx(q[n]), sz(q[n + 1])); }
  function disc(a, b, r) { x.beginPath(); x.arc(sx(a), sz(b), r * K, 0, 6.2832); x.fill(); }
  x.fillStyle = '#000'; x.fillRect(0, 0, W, H);
  // ground pour, pulled back from the board edge, cut away around every net
  x.fillStyle = '#5c0000'; x.fillRect(sx(BX0 + 0.22), sz(BZ0 + 0.22), (BW - 0.44) * K, (BD - 0.44) * K);
  x.lineJoin = 'miter'; x.lineCap = 'round'; x.strokeStyle = '#000'; x.fillStyle = '#000';
  for (i = 0; i < routes.length; i++) { path(routes[i].p); x.lineWidth = (routes[i].half * 2 + 0.13) * K; x.stroke(); }
  for (i = 0; i < stubs.length; i++) { path(stubs[i]); x.lineWidth = 0.21 * K; x.stroke(); }
  for (i = 0; i < pads.length; i++) { p = pads[i]; x.fillRect(sx(p[0] - p[2] - 0.05), sz(p[1] - p[3] - 0.05), (p[2] * 2 + 0.1) * K, (p[3] * 2 + 0.1) * K); }
  for (i = 0; i < vias.length; i++) if (vias[i][2] > 0.08) disc(vias[i][0], vias[i][1], vias[i][2] + 0.055);
  x.strokeStyle = '#ff0000';
  for (i = 0; i < routes.length; i++) { path(routes[i].p); x.lineWidth = routes[i].half * 2 * K; x.stroke(); }
  for (i = 0; i < stubs.length; i++) { path(stubs[i]); x.lineWidth = 0.085 * K; x.stroke(); }
  // gold fingers of the edge connector
  for (i = 0; i < 26; i++) { x.fillStyle = '#ff00ff'; x.fillRect(sx(-15.92), sz(-4.4 + i * 0.25), 1.15 * K, 0.16 * K); }
  // silkscreen
  x.globalCompositeOperation = 'lighter'; x.strokeStyle = '#00ff00'; x.fillStyle = '#00ff00'; x.lineWidth = 0.035 * K;
  for (i = 0; i < silkBox.length; i++) {
    p = silkBox[i];
    // corner brackets rather than a full outline on the larger parts
    var hw = p[2], hd = p[3], e = Math.min(0.45, hw * 0.6, hd * 0.6);
    for (k = 0; k < 4; k++) {
      var a = k & 1 ? 1 : -1, b = k & 2 ? 1 : -1;
      x.beginPath(); x.moveTo(sx(p[0] + a * (hw - e)), sz(p[1] + b * hd)); x.lineTo(sx(p[0] + a * hw), sz(p[1] + b * hd)); x.lineTo(sx(p[0] + a * hw), sz(p[1] + b * (hd - e))); x.stroke();
    }
    if (hw > 0.6 && hd > 0.6) disc(p[0] - hw - 0.14, p[1] - hd + 0.1, 0.055);
  }
  x.textBaseline = 'middle';
  for (i = 0; i < silkText.length; i++) { p = silkText[i]; x.font = '600 ' + Math.round(p[3] * K) + 'px "JetBrains Mono", Consolas, Menlo, monospace'; x.fillText(p[0], sx(p[1]), sz(p[2])); }
  x.font = '700 ' + Math.round(0.5 * K) + 'px Consolas, Menlo, monospace'; x.fillText('SIGNAL PATH', sx(9.6), sz(4.5));
  x.font = '500 ' + Math.round(0.24 * K) + 'px Consolas, Menlo, monospace'; x.fillText('AUDIO PROCESSOR  REV C', sx(9.6), sz(4.95)); x.fillText('16 BAND  12-22', sx(9.6), sz(5.27));
  x.fillText('J1  LINE IN', sx(-14.5), sz(-3.05));
  x.beginPath(); for (i = 0; i <= 60; i++) { var u = i / 60; x.lineTo(sx(9.6 + u * 3.4), sz(3.85 + Math.sin(u * 25) * 0.24 * Math.sin(u * 3.14))); } x.lineWidth = 0.05 * K; x.stroke();
  // bare metal: pads and vias
  x.globalCompositeOperation = 'source-over'; x.fillStyle = '#b400ff';
  for (i = 0; i < pads.length; i++) { p = pads[i]; x.fillRect(sx(p[0] - p[2]), sz(p[1] - p[3]), p[2] * 2 * K, p[3] * 2 * K); }
  for (i = 0; i < vias.length; i++) { p = vias[i]; x.fillStyle = '#c800ff'; disc(p[0], p[1], p[2]); x.fillStyle = '#000'; disc(p[0], p[1], p[2] * 0.48); }
  for (i = 0; i < 4; i++) { var mx = i & 1 ? 15.2 : -15.2, mz = i & 2 ? 5.7 : -8.2; x.fillStyle = '#c800ff'; disc(mx, mz, 0.42); x.fillStyle = '#000'; disc(mx, mz, 0.24); }
  return canvasTex(c);
}
// r = contact occlusion, g = the key light's soft shadow
function bakeShade() {
  var W = 1024, K = W / BW, H = Math.round(BD * K), c = newCanvas(W, H), x = c.getContext('2d'), i, s, OFF = 4000;
  function shape(p, dx, dz, grow) {
    var X = (p[0] + dx - BX0) * K - OFF, Z = (p[1] + dz - BZ0) * K, w = (p[2] + grow) * K, d = (p[3] + grow) * K;
    x.beginPath(); if (p[5]) x.arc(X, Z, w, 0, 6.2832); else x.rect(X - w, Z - d, w * 2, d * 2); x.fill();
  }
  x.fillStyle = '#000'; x.fillRect(0, 0, W, H);
  x.globalCompositeOperation = 'lighten'; x.shadowOffsetX = OFF; x.fillStyle = '#fff';
  for (i = 0; i < feet.length; i++) {
    var p = feet[i], h = p[4];
    x.shadowColor = '#ff0000'; x.shadowBlur = (0.12 + Math.min(h, 1) * 0.55) * K; shape(p, 0, 0, 0.03 + h * 0.05);
    x.shadowColor = '#00ff00';
    for (s = 0; s <= 6; s++) { x.shadowBlur = (0.05 + h * s / 6 * 0.32) * K; shape(p, -0.46 / 0.72 * h * s / 6, 0.52 / 0.72 * h * s / 6, 0); }
  }
  return canvasTex(c);
}
function bakeText() {
  var c = newCanvas(1024, 1024), x = c.getContext('2d'), i, k;
  var L = [['LX4016', 'DRV 2612', 'LOW-MID'], ['LX4016', 'DRV 2612', 'MID-HIGH'], ['DM 64K16', '2609 -7', ''], ['DM 64K16', '2609 -7', ''], ['QF 220', 'SPLIT', '2611'], ['AN 08', '2604', ''], ['AN 08', '2604', ''], ['RG 33', '2602', ''],
           ['4R7', '', ''], ['6R8', '', ''], ['2R2', '', ''], ['CLK MODULE', '48.000', '']];
  x.fillStyle = '#000'; x.fillRect(0, 0, 1024, 1024); x.fillStyle = '#fff'; x.strokeStyle = '#fff'; x.textAlign = 'center'; x.textBaseline = 'middle';
  for (i = 0; i < L.length; i++) {
    var X = (i % 4) * 256 + 128, Y = Math.floor(i / 4) * 256 + 128, big = i >= 8 && i < 11;
    for (k = 0; k < 3; k++) { x.font = (k ? '500 ' : '700 ') + (big ? 104 : k ? 27 : 40) + 'px Consolas, Menlo, monospace'; x.fillText(L[i][k], X, Y + (big ? 0 : (k - 0.7) * 38)); }
    if (!big) { x.beginPath(); x.arc(X - 88, Y + (i > 1 && i !== 4 ? 44 : 84), 8, 0, 6.2832); x.fill(); }
  }
  return canvasTex(c);
}

function buildGL() {
  var g = {}, i, d;
  postInit({ samples: 4, levels: 5 });
  g.pBack = glProgram(GLSL_RAY_VS, FS_BACK, 'backdrop');
  g.pBoard = glProgram(VS_BOARD, FS_BOARD, 'board');
  g.pStrip = glProgram(VS_STRIP, FS_STRIP, 'copper');
  g.pPart = glProgram(VS_PART, GLSL_HEAD + FS_PART, 'parts');
  g.pMirror = glProgram(VS_PART, GLSL_HEAD + '#define MIRROR\n' + FS_PART, 'mirrored parts');
  g.pBase = glProgram(GLSL_FULLSCREEN_VS, FS_LIGHTBASE, 'light map');
  g.pPool = glProgram(VS_POOL, FS_POOL, 'light pools');
  g.pDof = glProgram(GLSL_FULLSCREEN_VS, FS_DOF, 'depth of field');
  g.pHalf = glProgram(GLSL_FULLSCREEN_VS, FS_HALF, 'half size');
  g.pFill = glProgram(GLSL_FULLSCREEN_VS, FS_FILL, 'blur fill');
  g.art = bakeArt(); g.shade = bakeShade(); g.text = bakeText();
  g.box = instances(glMesh(roundBox()), boxes);
  g.can = instances(glMesh(canMesh()), cans);
  g.coil = instances(glMesh(meshTorus(0.66, 0.34, 72, 14)), coils);
  g.leg = instances(glMesh(legMesh()), legs);
  g.strip = stripMesh();
  // one quad of light per LED
  var pool = [];
  for (i = 0; i < boxes.length; i++) if (boxes[i][8] === M_LED || boxes[i][8] === M_IND) pool.push(boxes[i][0], boxes[i][2], boxes[i][9], boxes[i][8] === M_LED ? boxes[i][10] : -1);
  g.pool = { vao: gl.createVertexArray(), n: pool.length / 4 };
  glInstances(g.pool, new Float32Array(pool), [[4, 4]], 4);
  pulseData = new Float32Array(routes.length * 16);
  pulseTex = glDataTex(4, routes.length, gl.RGBA32F, gl.RGBA, gl.FLOAT, gl.NEAREST);
  rtLight = rtNew({ hdr: true, small: true }); rtMirror = rtNew({ hdr: true, small: true, depth: true }); rtDof = rtNew({ hdr: true }); rtHalf = rtNew({ hdr: true });
  return g;
}
function mipmapped(rt, w, h) {
  if (!rtResize(rt, w, h)) return;
  // texStorage2D in the kit allocates one level; this target wants a full chain
  gl.deleteTexture(rt.tex);
  rt.tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, rt.tex);
  gl.texStorage2D(gl.TEXTURE_2D, 1 + Math.floor(Math.log2(Math.max(rt.w, rt.h))), rt.hdr ? gl.R11F_G11F_B10F : gl.RGBA8, rt.w, rt.h);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindFramebuffer(gl.FRAMEBUFFER, rt.fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, rt.tex, 0);
}

function colours() {
  var grey, i;
  // soldermask: the accent's hue, dark; copper under it a little lighter
  colSat(cMask, colT.accent, 0.95); colLift(cMask, 0.06); colCap(cMask, 0.017);
  colMix(cMaskCu, cMask, colT.accent, 0.06); colCap(cMaskCu, 0.055); colLift(cMaskCu, 0.045);
  colMix(cSilk, colT.highlight, colWhite, 0.75); colScale(cSilk, cSilk, 0.55);
  colMix(cKey, colT.highlight, colWhite, 0.78); colScale(cKey, cKey, 0.85 / Math.max(0.3, colLuma(cKey)));
  cTmp.set(colT.accent2); colLift(cTmp, 0.2); colScale(cFill, cTmp, 0.8);
  colScale(cLow, colT.bg, 1.0);
  colMix(cHigh, colT.accent, colWhite, 0.45); colScale(cHigh, cHigh, 0.075 / Math.max(0.1, colLuma(cHigh)));
  colSat(cLedA, colT.accent, 1.45); colLift(cLedA, 0.24); colCap(cLedA, 0.5);
  colSat(cLedB, colT.accent2, 1.9); colLift(cLedB, 0.26); colCap(cLedB, 0.5);
  colMix(cInd, cLedB, colT.contrast, 0.3); colLift(cInd, 0.22);
  colMix(cHot, cLedA, colWhite, 0.8);
  colMix(cDieC, colT.highlight, colT.support, 0.4); colLift(cDieC, 0.2);
  kindCol.set(cLedA, 0); kindCol.set(cLedB, 3);
  colMix(cTmp, colT.support, colT.highlight, 0.5); colLift(cTmp, 0.3); kindCol.set(cTmp, 6);
  colMix(cTmp, colT.highlight, colWhite, 0.65); kindCol.set(cTmp, 9);
}
function setEnv(u, box) {
  gl.uniform3fv(u.uEnvLow, cLow); gl.uniform3fv(u.uEnvHigh, cHigh); gl.uniform3fv(u.uKeyCol, cKey); gl.uniform3fv(u.uFillCol, cFill); gl.uniform1f(u.uBox, box);
}
function setLeds(u) {
  gl.uniform1fv(u.uLed, led); gl.uniform1fv(u.uPeak, peak); gl.uniform1fv(u.uInd, ind);
  gl.uniform3fv(u.uLedA, cLedA); gl.uniform3fv(u.uLedB, cLedB); gl.uniform3fv(u.uIndCol, cInd); gl.uniform3fv(u.uLedHot, cHot);
}
// What must never leave the picture, as x, y, z corners: the LED bars, the
// processor and the little screen. Both renderers frame these.
var KEEP = { x0: -(7.5 * LED_PITCH + 0.4), x1: 7.5 * LED_PITCH + 0.4, z0: DISP.z - 0.85, z1: LED_Z + 0.2 };
var keepPts = (function () {
  var out = [];
  function box(x0, x1, z0, z1, y) { out.push(x0, y, z0, x1, y, z0, x0, y, z1, x1, y, z1); }
  box(KEEP.x0, KEEP.x1, LED_Z - (LED_ROWS - 1) * LED_DZ - 0.18, KEEP.z1, 0.15);
  box(CPU.x - CPU.h, CPU.x + CPU.h, CPU.z - CPU.h, CPU.z + CPU.h, 0.5);
  box(DISP.x - 2.2, DISP.x + 2.2, DISP.z - 0.56, DISP.z - 0.56, 1.78);          // the screen leans back: its top edge
  box(DISP.x - 2.2, DISP.x + 2.2, DISP.z + 0.56, DISP.z + 0.56, 0.1);
  return new Float32Array(out);
})();
// Place the camera for a given direction so every corner above lands within
// `m` (0..1) of the frame's half size. Exact, not a search: in camera axes each
// corner asks |a - eye| <= k * depth, which gives the nearest legal distance per
// axis and, at the distance used, the range the eye may slide in. The glide
// (gx, -1..1) only ever moves inside that range; `low` (0..1) uses spare height
// to sit the LED bars near the bottom of the frame instead of centring. Returns the distance to y = 0.2.
function camFrame(cam, yaw, pitch, aspect, m, gx, low) {
  var sy = Math.sin(yaw), cy = Math.cos(yaw), sp = Math.sin(pitch), cp = Math.cos(pitch);
  var t = Math.tan(cam.fov / 2) * m, kx = t * aspect, ky = Math.tan(cam.fov / 2) * Math.max(m, Math.min(0.94, m * (0.72 + aspect * 0.12)));   // a strip may use more of its height
  var xl = 1e9, xh = -1e9, yl = 1e9, yh = -1e9;
  for (var i = 0; i < keepPts.length; i += 3) {
    var px = keepPts[i], py = keepPts[i + 1], pz = keepPts[i + 2];
    var a = px * cy - pz * sy, b = -px * sp * sy + py * cp - pz * sp * cy, c = px * cp * sy + py * sp + pz * cp * cy;
    xl = Math.min(xl, a - kx * c); xh = Math.max(xh, a + kx * c); yl = Math.min(yl, b - ky * c); yh = Math.max(yh, b + ky * c);
  }
  var d = Math.max((xh - xl) / (2 * kx), (yh - yl) / (2 * ky)) * 1.05;          // 5% of air for the glide
  var room = Math.min(0.6, kx * d - (xh - xl) / 2);
  var ex = (xh + xl) / 2 + gx * room, ey = (yh + yl) / 2 + low * Math.max(0, ky * d - (yh - yl) / 2);
  cam.eye[0] = ex * cy - ey * sp * sy + d * cp * sy;
  cam.eye[1] = ey * cp + d * sp;
  cam.eye[2] = -ex * sy - ey * sp * cy + d * cp * cy;
  var dist = (cam.eye[1] - 0.2) / sp;
  cam.target[0] = cam.eye[0] - cp * sy * dist; cam.target[1] = 0.2; cam.target[2] = cam.eye[2] - cp * cy * dist;
  return dist;
}
function drawParts(prog, flip, box, lens) {
  var u = prog.u;
  gl.useProgram(prog.prog);
  gl.uniformMatrix4fv(u.uViewProj, false, cam.viewProj);
  gl.uniform1f(u.uFlip, flip);
  gl.uniform3f(u.uCam, cam.eye[0], cam.eye[1] * flip, cam.eye[2]);
  gl.uniform1i(u.uLight, 0); gl.uniform1i(u.uText, 1); gl.uniform1i(u.uSpec, 2); gl.uniform1i(u.uWave, 3);
  glBindTex(0, rtLight.tex); glBindTex(1, G.text); glBindTex(2, audTex.spec); glBindTex(3, audTex.wave);
  gl.uniform3fv(u.uHeat, cHeat); gl.uniform3fv(u.uMask, cMask); gl.uniform3fv(u.uDieA, cLedA); gl.uniform3fv(u.uDieB, cLedB); gl.uniform3fv(u.uDieC, cDieC); gl.uniform3fv(u.uTopCol, cTop);
  gl.uniform4f(u.uChip, envBass.v, S.flash, envLevel.v, S.t);
  gl.uniform4f(u.uParts, S.cap, envTreble.v * 1.5 + hat.pulse, idle.v, 0.95);
  gl.uniform3f(u.uLens, lens[0], lens[1], lens[2]);
  setEnv(u, box); setLeds(u);
  gl.uniform1i(u.uGeo, 0); glDraw(G.box, G.box.n);
  gl.uniform1i(u.uGeo, 1); glDraw(G.can, G.can.n); glDraw(G.coil, G.coil.n); glDraw(G.leg, G.leg.n);
}
var lens = [30, 1, 1];

function endFrame(w, h) {
  var i, n, src, taps = Q_TAPS[gov.level], P = POST, hdr = post.scene.hdr;
  rtResolve(post.scene);
  gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND); gl.depthMask(false);
  // depth of field, at half size
  rtResize(rtHalf, w >> 1, h >> 1); rtResize(rtDof, w >> 1, h >> 1);
  var rad = Math.max(2, (h >> 1) * 0.022), u = G.pHalf.u;
  rtBind(rtDof); gl.useProgram(G.pHalf.prog); gl.uniform1i(u.uTex, 0); glBindTex(0, post.scene.tex);
  gl.uniform2f(u.uPx, 1 / w, 1 / h); glDrawFullscreen();
  rtBind(rtHalf); u = G.pDof.u; gl.useProgram(G.pDof.prog); gl.uniform1i(u.uTex, 0); glBindTex(0, rtDof.tex);
  gl.uniform2f(u.uPx, 1 / rtDof.w, 1 / rtDof.h); gl.uniform1f(u.uRad, rad); gl.uniform1i(u.uTaps, taps);
  glDrawFullscreen();
  rtBind(rtDof); u = G.pFill.u; gl.useProgram(G.pFill.prog); gl.uniform1i(u.uTex, 0); glBindTex(0, rtHalf.tex);
  gl.uniform2f(u.uPx, 1 / rtDof.w, 1 / rtDof.h); gl.uniform1f(u.uRad, rad * 1.3 / Math.sqrt(taps)); glDrawFullscreen();
  // bloom (the kit's chain)
  n = post.used; src = post.scene;
  gl.useProgram(post.down.prog); gl.uniform1i(post.down.u.uTex, 0);
  for (i = 0; i < n; i++) {
    rtBind(post.mips[i]); gl.bindTexture(gl.TEXTURE_2D, src.tex);
    gl.uniform2f(post.down.u.uTexel, 1 / src.w, 1 / src.h);
    gl.uniform4f(post.down.u.uPre, hdr ? P.threshold : Math.min(P.threshold, 0.72), P.knee, i === 0 ? 1 : 0, 0);
    glDrawFullscreen(); src = post.mips[i];
  }
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
  gl.useProgram(post.up.prog); gl.uniform1i(post.up.u.uTex, 0);
  for (i = n - 1; i > 0; i--) {
    rtBind(post.mips[i - 1]); gl.bindTexture(gl.TEXTURE_2D, post.mips[i].tex);
    gl.uniform2f(post.up.u.uTexel, 1 / post.mips[i].w, 1 / post.mips[i].h); gl.uniform2f(post.up.u.uUp, P.radius, 0.85);
    glDrawFullscreen();
  }
  gl.disable(gl.BLEND);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, glW, glH);
  u = post.fin.u;
  gl.useProgram(post.fin.prog);
  gl.uniform1i(u.uScene, 0); gl.uniform1i(u.uBloom, 1); gl.uniform1i(u.uDof, 2);
  glBindTex(2, rtDof.tex); glBindTex(1, n > 0 ? post.mips[0].tex : post.scene.tex); glBindTex(0, post.scene.tex);
  gl.uniform4f(u.uA, P.exposure, n > 0 ? P.bloom / (1 + 0.6 * (n - 1)) : 0, P.vignette, P.grain);
  gl.uniform4f(u.uB, P.time, P.aberration, P.saturation, rad * 0.5);
  gl.uniform2f(u.uDofPx, 1 / rtDof.w, 1 / rtDof.h);
  glDrawFullscreen();
  gl.depthMask(true);
}

function drawGL(f, dt) {
  var u, i, k;
  if (builtGen !== glGen) {
    try { G = buildGL(); builtGen = glGen; } catch (err) {
      if (gl.isContextLost()) return;   // lost while building: try again once it is back
      glFailed = true; G = null;
      if (typeof console !== 'undefined') console.error('circuit: WebGL set-up failed, using 2D. ' + (err && err.message));
      return;
    }
  }
  colTheme(f.theme);
  if (colT.changed || !cMask[0] && !cMask[1] && !cMask[2]) colours();
  govBegin(gov);
  var scale = Math.min(1, 1440 / glH) * gov.scale, w = Math.max(2, Math.round(glW * scale)), h = Math.max(2, Math.round(glH * scale));
  postSamples(Q_MSAA[gov.level]); postResize(w, h);

  // Camera. A strip looks low across the board; squarer tiles look down more;
  // a tall tile turns so the long axis runs away from the viewer. The distance
  // and position then come from camFrame, so nothing that matters is cropped.
  var aspect = glW / glH, tall = smooth01((1.2 - aspect) / 0.4), sq = clamp01((2.7 - aspect) / 1.0) * (1 - tall);
  var slim = clamp01((0.7 - aspect) / 0.35), strip = clamp01((aspect - 3.2) / 2);
  var pitch = lerp(lerp(0.43, 0.66, sq) - strip * 0.05, 0.84 + slim * 0.26, tall), yaw = lerp(lerp(-0.09, -0.16, sq), -1.36, tall);
  var gl1 = Math.sin(S.glide * 0.0785), gl2 = Math.sin(S.glide * 0.052 + 1.0);
  yaw += gl2 * 0.035; pitch += gl1 * 0.012;
  var dist = camFrame(cam, yaw, pitch, aspect, lerp(0.89, 0.8, tall), gl1, 0.9 * (1 - tall));
  cam.near = dist * 0.25; cam.far = dist + 60;
  camUpdate(cam, aspect);
  // focus on the line between the LED bars and the processor
  m4Point(cTmp, cam.view, -0.6, 0.2, 1.3);
  lens[0] = -cTmp[2]; lens[1] = dist * 0.115 * lerp(1, 0.55, tall); lens[2] = 0.8;
  var box = Math.tan(pitch) * 0.62;

  audTexUpdate(f);
  // pulses -> texture, four slots per route
  pulseData.fill(0);
  for (i = 0; i < MAXP; i++) {
    var p = pulses[i]; if (!p.on) continue;
    var at = p.r.id * 16;
    for (k = 0; k < 4 && pulseData[at + 1] > 0; k++) at += 4;
    if (k === 4) continue;
    pulseData[at] = p.x; pulseData[at + 1] = p.s; pulseData[at + 2] = p.tail; pulseData[at + 3] = p.kind;
  }
  gl.bindTexture(gl.TEXTURE_2D, pulseTex); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 4, routes.length, gl.RGBA, gl.FLOAT, pulseData);

  var bass = envBass.v;
  colScale(cHeat, cLedA, 0.10 + bass * 1.4 + S.flash * 1.15 + idle.v * 0.06);
  colMix(cTop, cLedB, colWhite, 0.35);

  // 1. The light map.
  mipmapped(rtLight, 1024, 496); rtBind(rtLight);
  gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND); gl.depthMask(false);
  u = G.pBase.u; gl.useProgram(G.pBase.prog);
  gl.uniform3fv(u.uHeat, cHeat);
  gl.uniform3f(u.uRingCol, cLedB[0], cLedB[1], cLedB[2]);
  gl.uniform4f(u.uRing, 0.6 + S.ring, 0, S.ringAmp * 1.7 * (S.reduced ? 0.2 : 1), 0);
  gl.uniform4f(u.uBanks, BANKS[0], BANKS[1], BANKS[2], BANKS[3]);
  gl.uniform3f(u.uKickWave, S.wave, S.waveAmp * 0.9, 0); gl.uniform3fv(u.uWaveCol, cLedA);
  k = 0.25 + envLevel.v * 0.8; gl.uniform3f(u.uDispCol, cLedB[0] * k, cLedB[1] * k, cLedB[2] * k);
  glDrawFullscreen();
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
  u = G.pStrip.u; gl.useProgram(G.pStrip.prog);
  gl.uniform1i(u.uPulses, 0); gl.uniform1i(u.uSpec, 1); glBindTex(0, pulseTex); glBindTex(1, audTex.spec);
  gl.uniform2f(u.uStrip, 0.42, 1);
  gl.uniform3fv(u.uKind, kindCol); gl.uniform3fv(u.uHot, cHot); gl.uniform4fv(u.uIdle, idleAmp);
  glDraw(G.strip);
  u = G.pPool.u; gl.useProgram(G.pPool.prog); setLeds(u);
  gl.bindVertexArray(G.pool.vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, G.pool.n);
  gl.disable(gl.BLEND);
  gl.bindTexture(gl.TEXTURE_2D, rtLight.tex); gl.generateMipmap(gl.TEXTURE_2D);

  // 2. The parts again, upside down: what the glossy soldermask reflects.
  mipmapped(rtMirror, w >> 1, h >> 1); rtBind(rtMirror);
  gl.depthMask(true); gl.clearColor(0, 0, 0, 1); gl.clearDepth(1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  if (gov.level < 3) {
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.enable(gl.CULL_FACE); gl.cullFace(gl.FRONT);
    drawParts(G.pMirror, -1, box, lens);
    gl.cullFace(gl.BACK);
  }
  // The board always samples these mips, so when the mirror switches off (or its
  // texture is remade) they must go black once; after that they stay black.
  if (gov.level < 3 || mirrorBlank !== rtMirror.tex) {
    gl.bindTexture(gl.TEXTURE_2D, rtMirror.tex); gl.generateMipmap(gl.TEXTURE_2D);
    mirrorBlank = gov.level < 3 ? null : rtMirror.tex;
  }

  // 3. The picture.
  postBegin();
  gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.depthMask(true); gl.clear(gl.DEPTH_BUFFER_BIT); gl.depthMask(false);
  u = G.pBack.u; gl.useProgram(G.pBack.prog);
  gl.uniformMatrix4fv(u.uInvViewProj, false, cam.invViewProj); gl.uniform3fv(u.uBg, colT.bg); gl.uniform3fv(u.uGlowA, cLedA); gl.uniform3fv(u.uGlowB, cLedB); gl.uniform2f(u.uBack, envLevel.v, 0);
  glDrawFullscreen();
  gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK);
  drawParts(G.pPart, 1, box, lens);
  gl.disable(gl.CULL_FACE);
  u = G.pBoard.u; gl.useProgram(G.pBoard.prog);
  gl.uniformMatrix4fv(u.uViewProj, false, cam.viewProj);
  gl.uniform1i(u.uArt, 0); gl.uniform1i(u.uShade, 1); gl.uniform1i(u.uLight, 2); gl.uniform1i(u.uMirror, 3);
  glBindTex(0, G.art); glBindTex(1, G.shade); glBindTex(2, rtLight.tex); glBindTex(3, rtMirror.tex);
  gl.uniform3fv(u.uCam, cam.eye); gl.uniform3fv(u.uMask, cMask); gl.uniform3fv(u.uMaskCu, cMaskCu); gl.uniform3fv(u.uSilk, cSilk);
  gl.uniform2f(u.uRes, w, h); gl.uniform2f(u.uTexel, 1 / 4096, 1 / 1984);
  // looking almost along the board, or diagonally into the key light, the gloss would grey the soldermask
  gl.uniform3f(u.uBoard, 1, envTreble.v * 1.5 + hat.pulse, 1 - 2.8 * tall * (1 - tall) - clamp01((0.52 - pitch) / 0.12) * 0.5 * (1 - tall));
  gl.uniform3f(u.uLens, lens[0], lens[1], lens[2]);
  setEnv(u, box);
  gl.bindVertexArray(glEmptyVao()); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  // light inside the copper: added on top, leaving the blur channel alone
  gl.depthMask(false); gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE);
  u = G.pStrip.u; gl.useProgram(G.pStrip.prog);
  gl.uniformMatrix4fv(u.uViewProj, false, cam.viewProj);
  glBindTex(0, pulseTex); glBindTex(1, audTex.spec);
  gl.uniform2f(u.uStrip, 0.02, 0);
  glDraw(G.strip);
  gl.disable(gl.BLEND); gl.depthMask(true);

  POST.time = S.t;
  POST.exposure = 1.02 + envLevel.v * 0.12 + S.flash * (S.reduced ? 0 : 0.05);
  endFrame(w, h);
  govEnd(gov, dt);
}

// ════════════════════════════════════════════════════════════════════════════
// CANVAS 2D FALLBACK: the same board from straight above, same signals.
// ════════════════════════════════════════════════════════════════════════════
var F2 = { key: '', bg: '', mask: '', copper: '', pour: '', a: '', b: '', hot: '' };
function css(c, k) {
  function g(v) { v = Math.max(0, Math.min(1, v * k)); return Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055)); }
  return 'rgb(' + g(c[0]) + ',' + g(c[1]) + ',' + g(c[2]) + ')';
}
function at2d(ctx, r, d, X, Y, K, rad) {
  if (d < 0 || d > r.len) return;
  for (var k = 2, p = r.p; k < p.length; k += 2) {
    var l = Math.hypot(p[k] - p[k - 2], p[k + 1] - p[k - 1]);
    if (d <= l || k === p.length - 2) {
      var t = Math.min(1, d / l);
      ctx.beginPath(); ctx.arc(X + lerp(p[k - 2], p[k], t) * K, Y + lerp(p[k - 1], p[k + 1], t) * K, rad, 0, 6.2832); ctx.fill();
      return;
    }
    d -= l;
  }
}
function draw2d(f, dt) {
  var ctx = fallbackCtx(f); if (!ctx) return;
  var w = f.size.width, h = f.size.height, i, k, p;
  if (!(w > 0 && h > 0)) return;
  colTheme(f.theme);
  if (colT.changed || !F2.bg) { colours(); F2.bg = '1'; F2.rail = css(cMask, 0.4); F2.mask = css(cMask, 0.8); F2.copper = css(cMaskCu, 1.7); F2.a = css(cLedA, 1.4); F2.b = css(cLedB, 1.4); F2.hot = css(cHot, 1); F2.part = css(cMask, 0.18); F2.edge = css(cMaskCu, 0.9); }
  // Contain: the LED bars, processor and screen always fit. A tall tile turns
  // the board a quarter, bass at the bottom, as the 3D view does.
  var kw = KEEP.x1 - KEEP.x0, kh = KEEP.z1 - KEEP.z0;
  var K = Math.min(w / kw, h / kh), Kt = Math.min(w / kh, h / kw), turn = Kt > K;
  K = Math.max(K, Kt) * 0.88;
  var X = -(KEEP.x0 + KEEP.x1) / 2 * K, Y = -(KEEP.z0 + KEEP.z1) / 2 * K;
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = F2.rail; ctx.fillRect(0, 0, w, h);
  ctx.save(); ctx.translate(w / 2, h / 2); if (turn) ctx.rotate(-Math.PI / 2);
  ctx.fillStyle = F2.mask; ctx.fillRect(X + BX0 * K, Y + BZ0 * K, BW * K, BD * K);
  ctx.strokeStyle = F2.edge; ctx.lineWidth = Math.max(1, 0.05 * K); ctx.strokeRect(X + BX0 * K, Y + BZ0 * K, BW * K, BD * K);
  ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.strokeStyle = F2.copper;
  for (i = 0; i < routes.length; i++) {
    p = routes[i].p; ctx.lineWidth = Math.max(1, routes[i].half * 2 * K);
    ctx.beginPath(); ctx.moveTo(X + p[0] * K, Y + p[1] * K);
    for (k = 2; k < p.length; k += 2) ctx.lineTo(X + p[k] * K, Y + p[k + 1] * K);
    ctx.stroke();
  }
  ctx.fillStyle = F2.copper;
  for (i = 0; i < 110; i++) { p = vias[i]; ctx.beginPath(); ctx.arc(X + p[0] * K, Y + p[1] * K, Math.max(1, p[2] * K), 0, 6.2832); ctx.fill(); }
  // glow under the processor, then the parts
  ctx.globalCompositeOperation = 'lighter'; ctx.fillStyle = F2.a;
  for (i = 0; i < 5; i++) { ctx.globalAlpha = 0.03 + envBass.v * 0.09 + S.flash * 0.1; k = (CPU.h + 0.15 + i * 0.22) * K; ctx.fillRect(X + CPU.x * K - k, Y + CPU.z * K - k, k * 2, k * 2); }
  ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1; ctx.lineWidth = 1; ctx.strokeStyle = F2.edge; ctx.fillStyle = F2.part;
  for (i = 0; i < feet.length; i++) {
    p = feet[i];
    ctx.beginPath();
    if (p[5]) ctx.arc(X + p[0] * K, Y + p[1] * K, p[2] * K, 0, 6.2832); else ctx.rect(X + (p[0] - p[2]) * K, Y + (p[1] - p[3]) * K, p[2] * 2 * K, p[3] * 2 * K);
    ctx.fill(); ctx.stroke();
  }
  ctx.globalCompositeOperation = 'lighter';
  // the die: 8 x 8 blocks, bass in the middle
  var c = (CPU.h - 0.8) * 2 / 8 * K;
  for (i = 0; i < 64; i++) {
    var gx = i % 8 - 3.5, gz = (i >> 3) - 3.5, v = audSpec[Math.min(63, Math.round(Math.max(Math.abs(gx), Math.abs(gz)) / 3.5 * 50 + ((i * 7) % 5)))];
    ctx.globalAlpha = clamp01(0.06 + v * v * 0.9 + S.flash * 0.3); ctx.fillStyle = (i * 5) % 7 < 3 ? F2.b : F2.a;
    ctx.fillRect(X + CPU.x * K + (gx - 0.42) * c, Y + CPU.z * K + (gz - 0.42) * c, c * 0.84, c * 0.84);
  }
  // LED bars
  for (i = 0; i < LED_COLS; i++) for (k = 0; k < LED_ROWS; k++) {
    var on = clamp01(led[i] * 6 - k + 0.15), top = Math.abs(peak[i] * 6 - 0.5 - k) < 0.5;
    ctx.globalAlpha = 0.07 + 0.9 * Math.max(on, top ? 0.5 : 0); ctx.fillStyle = k > 3 || top ? F2.b : F2.a;
    ctx.fillRect(X + ((i - 7.5) * LED_PITCH - 0.34) * K, Y + (LED_Z - k * LED_DZ - 0.12) * K, 0.68 * K, 0.24 * K);
  }
  // capacitor flash
  ctx.fillStyle = F2.b;
  for (i = 0; i < cans.length; i++) { ctx.globalAlpha = clamp01(0.05 + S.cap * 0.7); ctx.beginPath(); ctx.arc(X + cans[i][0] * K, Y + cans[i][2] * K, 0.4 * K, 0, 6.2832); ctx.fill(); }
  // the screen
  if (f.waveform && f.waveform.length) {
    ctx.strokeStyle = F2.b; ctx.globalAlpha = 0.9; ctx.lineWidth = Math.max(1, 0.06 * K); ctx.beginPath();
    for (i = 0; i <= 64; i++) { v = (f.waveform[Math.min(f.waveform.length - 1, i * 8)] - 128) / 128; k = X + (DISP.x - 2 + i / 16) * K; if (i) ctx.lineTo(k, Y + (DISP.z - v * 0.5) * K); else ctx.moveTo(k, Y + (DISP.z - v * 0.5) * K); }
    ctx.stroke();
  }
  // signals
  for (i = 0; i < MAXP; i++) {
    var q = pulses[i]; if (!q.on) continue;
    var R = Math.max(1.2, (q.kind === P_KICK ? 0.16 : 0.09) * K);
    ctx.fillStyle = q.kind === P_SNARE ? F2.b : q.kind === P_HAT ? F2.hot : F2.a;
    for (k = 7; k >= 0; k--) { ctx.globalAlpha = clamp01(q.s * 0.8 * Math.exp(-k * 0.4)); at2d(ctx, q.r, q.x - k * q.tail * 0.22, X, Y, K, R); }
  }
  ctx.restore();
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
}

viz.on('frame', function (f) {
  if (!f || !f.size) return;
  var dt = f.dt; if (!(dt > 0)) dt = 0.016; else if (dt > 0.25) dt = 0.25;
  stepAudio(f, dt);
  if (gl && !glFailed) { if (glFrame()) drawGL(f, dt); if (!glFailed) return; }
  draw2d(f, dt);
});
