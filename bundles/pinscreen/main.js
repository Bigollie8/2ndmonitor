// pinscreen: the album cover as a wall of thousands of sliding steel pins.
//
// Every pin is real geometry with a coloured, domed cap. The music pushes the
// pins from behind; each one is a small damped spring, so they overshoot and
// settle. Three passes a frame:
//   1. STATE  one texel per pin: cap colour (from the cover) and final height
//   2. LIGHT  one texel per pin: how high the shadow of its neighbours reaches,
//             how buried it is, and which way the relief slopes
//   3. PINS   the instanced pins themselves, reading both textures
// The KIT blocks below are pasted from docs/viz-kit/kit.js; the piece itself
// starts at "THE PIN WALL".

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
// THE PIN WALL
// World units: the cover is the square -1..1 in x and y, the wall is the plane
// z = 0 (pins at rest) and +z points at the viewer.
// ════════════════════════════════════════════════════════════════════════════
var MAX_PINS = 19000;
var PLATE_Z = -0.17;                 // the glowing plate behind the pins
var ROW = 0.8660254;                 // hex packing: row spacing / pin spacing

// ── Audio state (shared by both renderers) ──────────────────────────────────
var envBass = envNew(0.05, 0.34), envMid = envNew(0.07, 0.42), envTreble = envNew(0.02, 0.2), envLevel = envNew(0.12, 0.75);
var kick = beatNew(0.26, 0.13), snare = beatNew(0.3, 0.16), hat = beatNew(0.16, 0.07);
var idle = idleNew(), punch = springNew(3.2, 0.42), reliefSpring = springNew(2.2, 0.55);
var S = { time: 0, band: 0, yaw: 0, light: 0, mean: 0, relief: 0.05, reduced: false, half: 3.4, flankLen: 2.2, sweepDir: 1 };

var RIP = 8, ripR = new Float32Array(RIP).fill(99), ripA = new Float32Array(RIP), ripNext = 0;
var SWP = 3, swpX = new Float32Array(SWP).fill(99), swpA = new Float32Array(SWP), swpD = new Float32Array(SWP).fill(1), swpNext = 0;

// One-dimensional tables, rebuilt every frame. A pin only needs a few look-ups.
var LN = 512;
var R_MAX = 6;                                             // radius covered by the ring tables
var ringH = new Float32Array(LN), ringG = new Float32Array(LN);
var sweepH = new Float32Array(LN), sweepG = new Float32Array(LN);
var bandH = new Float32Array(LN), swellH = new Float32Array(LN), swellG = new Float32Array(LN);
var WN = 128, waveY = new Float32Array(WN), waveAmp = 0;

// The flank landscape: distance from the cover = frequency, distance from the
// centre line = how long ago. Peaks are born on the centre line and roll away.
var FQ = 64, HT = 48, HSTEP = 1 / 50;
var hist = new Float32Array(FQ * (HT + 2)), histHead = 0, histAcc = 0;
var land = new Float32Array(FQ * HT), landRow = new Float32Array(FQ), landAge = new Float32Array(HT);
(function () { for (var i = 0; i < HT; i++) { var a = i / (HT - 1); landAge[i] = Math.exp(-a * 1.35) * (1 - 0.55 * a * a); } })();

function pushLand() {
  histHead = (histHead + 1) % (HT + 2);
  hist.set(landRow, histHead * FQ);
}

function stepAudio(f, dt) {
  var b = f.bands || {}, o = f.onset || {}, i, k, x;
  S.reduced = !!f.reducedMotion;
  var calm = S.reduced ? 0.5 : 1;
  S.time += dt;
  envStep(envBass, b.bass, dt); envStep(envMid, b.mid, dt); envStep(envTreble, b.treble, dt); envStep(envLevel, f.level, dt);
  beatStep(kick, o.kick, dt, 0.28); beatStep(snare, o.snare, dt, 0.2); beatStep(hat, o.hat, dt, 0.12);
  idleStep(idle, f.level || 0, dt);
  audSpectrum(f, dt, 0.018, 0.17);
  var level = envLevel.v, bass = envBass.v, mid = envMid.v;

  S.band += dt * (0.5 + mid * 2.4) * calm;
  S.yaw += dt * (S.reduced ? 0 : 0.18);
  S.light += dt * 0.09;

  // Kick: a ring leaves the centre of the cover.
  if (kick.hit) {
    ripR[ripNext] = 0.02; ripA[ripNext] = (0.45 + 0.85 * Math.min(1, kick.strength)) * calm;
    ripNext = (ripNext + 1) % RIP;
    if (!S.reduced) springKick(punch, 0.25 + kick.strength * 0.5);
  }
  springStep(punch, 0, dt);
  for (i = 0; i < RIP; i++) if (ripR[i] < 90) { ripR[i] += dt * (S.reduced ? 1.2 : 2.3 + ripR[i] * 0.25); if (ripR[i] > R_MAX) ripR[i] = 99; }
  // Snare: a straight edge crosses the wall, from alternating sides.
  if (snare.hit) {
    S.sweepDir = -S.sweepDir;
    swpD[swpNext] = S.sweepDir; swpX[swpNext] = -(S.half + 0.2) * S.sweepDir; swpA[swpNext] = (0.5 + 0.7 * Math.min(1, snare.strength)) * calm;
    swpNext = (swpNext + 1) % SWP;
  }
  for (i = 0; i < SWP; i++) if (swpX[i] < 90) { swpX[i] += swpD[i] * dt * (S.half * 2 + 0.6) / (S.reduced ? 2.4 : 0.85); if (Math.abs(swpX[i]) > S.half + 0.5) swpX[i] = 99; }

  // How deeply the cover is sculpted: the overall level, with a nudge per kick.
  S.relief = springStep(reliefSpring, 0.055 + level * 0.25 + bass * 0.05 + (S.reduced ? 0 : kick.pulse * 0.05), dt);

  // Spectrum -> landscape row. Part of the average is taken away so that a loud,
  // full mix still has peaks and valleys.
  var sum = 0;
  for (i = 2; i < 60; i++) sum += audSpec[i];
  S.mean = sum / 58;
  for (i = 0; i < FQ; i++) {
    x = 1.5 + i / (FQ - 1) * 56; k = x | 0;
    var fr = x - k, e = audSpec[k] * (1 - fr) + audSpec[k + 1] * fr;
    e = clamp01((e * (0.95 + 0.6 * i / FQ) - S.mean * 0.55 - 0.035) * 1.75);
    landRow[i] = e * (0.35 + 0.65 * e);
  }
  histAcc += dt;
  var guard = 0;
  while (histAcc >= HSTEP && guard++ < 16) { histAcc -= HSTEP; pushLand(); }
  if (guard >= 16) histAcc = 0;
  var frac = clamp01(histAcc / HSTEP), n = HT + 2;
  for (k = 0; k < HT; k++) {
    var r0 = ((histHead - k + n) % n) * FQ, r1 = ((histHead - k + 1 + n) % n) * FQ, at = k * FQ, ag = landAge[k];
    for (i = 0; i < FQ; i++) {
      var older = hist[r0 + i], newer = k === 0 ? landRow[i] : hist[r1 + i];
      land[at + i] = (older + (newer - older) * frac) * ag;
    }
  }

  // Tables.
  // The calmer the music, the more a slow field of dunes shapes the wall.
  var calmA = 1 - clamp01(level * 3.2), swellA = 0.02 + 0.07 * calmA, sw = S.time * 0.55, dune = 0.062 * calmA, dT = S.time * 0.21;
  for (i = 0; i < LN; i++) {
    var r = i / (LN - 1) * R_MAX, h = 0, g = 0, d, q;
    for (k = 0; k < RIP; k++) {
      if (ripR[k] > 90) continue;
      var wd = 0.13 + ripR[k] * 0.035, amp = ripA[k] / (1 + ripR[k] * 0.38);
      d = (r - ripR[k]) / wd;
      if (d > 3 || d < -7) continue;
      q = Math.exp(-d * d); h += amp * (q - 0.42 * Math.exp(-(d + 2.1) * (d + 2.1) * 0.6)); g += amp * q;
    }
    ringH[i] = h * 0.27; ringG[i] = g;
    var wx = (i / (LN - 1) * 2 - 1) * R_MAX; h = 0;
    for (k = 0; k < SWP; k++) { if (swpX[k] > 90) continue; d = (wx - swpX[k]) / 0.085; if (d * d < 9) h += swpA[k] * Math.exp(-d * d); }
    sweepH[i] = h * 0.1 + dune * (Math.sin(wx * 2.7 + dT) + 0.6 * Math.sin(wx * 4.9 - dT * 1.7)); sweepG[i] = h * 0.8;
    bandH[i] = (Math.sin(wx * 5.2 - S.band * 2.0) * 0.6 + Math.sin(wx * 2.3 + S.band * 1.1) * 0.4) * mid * 0.075;
    q = Math.sin(wx * 1.5 - sw); q = q > 0 ? q * q * q : 0;
    swellH[i] = q * swellA + dune * 0.9 * Math.sin(wx * 3.3 - dT * 1.3); swellG[i] = q * (0.10 + 0.24 * idle.v) * calmA;
  }
  // Waveform ridge across the cover (box-filtered to one value per column).
  var w = f.waveform, ka = expK(dt, 0.035), nW = w ? w.length : 0;
  for (i = 0; i < WN; i++) {
    x = 0;
    if (nW >= WN) { var st = (nW / WN) | 0, p0 = i * st; for (k = 0; k < st; k++) x += w[p0 + k] - 128; x /= st * 128; }
    waveY[i] += (x * 0.95 - waveY[i]) * ka;
  }
  waveAmp = clamp01(level * 3) * 0.075 * (1 - idle.v);
}

// ── The pins: positions and springs on the CPU ──────────────────────────────
var pin = {
  n: 0, cols: 0, rows: 0, pitch: 0, key: '',
  h: new Float32Array(MAX_PINS), v: new Float32Array(MAX_PINS), hatG: new Float32Array(MAX_PINS), stiff: new Float32Array(MAX_PINS),
  dome: new Float32Array(MAX_PINS), y: new Float32Array(MAX_PINS), edge: new Float32Array(MAX_PINS), outer: new Float32Array(MAX_PINS), ph: new Float32Array(MAX_PINS),
  rI: new Uint16Array(MAX_PINS), xI: new Uint16Array(MAX_PINS), dI: new Uint16Array(MAX_PINS), wI: new Uint8Array(MAX_PINS), lI: new Int16Array(MAX_PINS),
  up: new Float32Array(MAX_PINS * 2)
};
var rng = 0x2545f491;
function rnd() { rng ^= rng << 13; rng ^= rng >>> 17; rng ^= rng << 5; return (rng >>> 0) / 4294967296; }

// halfW/halfH: how much wall the camera can ever see. alongY: a tall tile, so
// the spectrum runs up and down from the cover instead of left and right.
function layPins(halfW, halfH, pitch, alongY) {
  var cols = Math.ceil(halfW * 2 / pitch / 4) * 4 + 2, rows = Math.ceil(halfH * 2 / (pitch * ROW) / 4) * 4 + 1;
  while (cols * rows > MAX_PINS) { pitch *= 1.02; cols = Math.ceil(halfW * 2 / pitch / 4) * 4 + 2; rows = Math.ceil(halfH * 2 / (pitch * ROW) / 4) * 4 + 1; }
  pin.cols = cols; pin.rows = rows; pin.pitch = pitch; pin.n = cols * rows;
  S.half = alongY ? halfH : halfW;
  S.flankLen = Math.max(0.3, S.half * 0.93 - 1);
  for (var j = 0, i = 0; j < rows; j++) for (var c = 0; c < cols; c++, i++) {
    var x = (c - (cols - 1) / 2 + ((j & 1) ? 0.25 : -0.25)) * pitch, y = (j - (rows - 1) / 2) * pitch * ROW;
    var r = Math.hypot(x, y), a = alongY ? y : x, b = alongY ? x : y, m = Math.max(Math.abs(x), Math.abs(y));
    pin.h[i] = pin.v[i] = pin.hatG[i] = 0;
    pin.stiff[i] = 0.85 + 0.3 * rnd();
    pin.ph[i] = rnd() * 6.2832;
    pin.y[i] = y;
    pin.rI[i] = Math.min(LN - 1, Math.round(r / R_MAX * (LN - 1)));
    pin.xI[i] = Math.max(0, Math.min(LN - 1, Math.round((a / R_MAX * 0.5 + 0.5) * (LN - 1))));
    pin.dI[i] = Math.max(0, Math.min(LN - 1, Math.round(((x * 0.8 + y * 0.6) / R_MAX * 0.5 + 0.5) * (LN - 1))));
    pin.wI[i] = Math.max(0, Math.min(WN - 1, Math.round((x * 0.5 + 0.5) * (WN - 1))));
    var inside = m <= 1.0;
    pin.dome[i] = inside ? Math.max(0, (1 - x * x) * (1 - y * y)) : 0;
    pin.edge[i] = inside ? smooth01((1 - Math.abs(x)) / 0.22) : 0;
    var fd = (Math.abs(a) - 1 - pitch * 2) / S.flankLen;            // 0 at the cover, 1 at the far end
    pin.outer[i] = clamp01((fd - 0.45) * 1.8);
    pin.lI[i] = fd < 0 ? -1 : Math.min(FQ - 1, Math.round(clamp01(fd) * (FQ - 1))) + FQ * Math.min(HT - 1, Math.round(Math.abs(b) / 1.25 * (HT - 1)));
  }
}

function stepPins(dt) {
  var n = pin.n, i, k, up = pin.up, h = pin.h, v = pin.v, hg = pin.hatG;
  // Hats tick a few single pins outward.
  if (hat.hit && !S.reduced) {
    var ticks = Math.round(n * 0.014 * (0.6 + hat.strength));
    for (k = 0; k < ticks; k++) { i = (rnd() * n) | 0; v[i] += 2.6; hg[i] = 1; }
  }
  var sub = Math.max(1, Math.round(dt * 72)), sh = dt / sub, W = 2 * Math.PI * 5.2;
  var bassA = envBass.v * 0.17, trebA = envTreble.v * (S.reduced ? 0.02 : 0.1), tT = S.time * 17, hk = Math.exp(-dt / 0.16);
  var base = 0.075 + 0.025 * idle.v * Math.sin(S.time * 0.8) + envLevel.v * 0.04, wa = waveAmp, bassG = envBass.v * 0.12;
  var p_rI = pin.rI, p_xI = pin.xI, p_dI = pin.dI, p_lI = pin.lI, p_wI = pin.wI, p_edge = pin.edge, p_dome = pin.dome, p_y = pin.y, p_outer = pin.outer, p_ph = pin.ph, p_stiff = pin.stiff;   // locals: this loop runs for every pin
  for (i = 0; i < n; i++) {
    var r = p_rI[i], x = p_xI[i], dg = p_dI[i], L = p_lI[i], e = p_edge[i];
    var soft = e > 0 ? 1 - 0.6 * e : 1, t = ringH[r] + (sweepH[x] + swellH[dg]) * soft, g = base + ringG[r] * 0.95 + sweepG[x] * 0.6 + hg[i] * 0.8 + swellG[dg];
    if (e > 0) {
      t += p_dome[i] * bassA + bandH[dg] * e;
      g += p_dome[i] * bassG;
      var q = (p_y[i] - waveY[p_wI[i]]) * 13;
      q = 1 - q * q * 0.25;
      if (q > 0) { q *= q * e; t += q * wa; g += q * wa * 7; }
    }
    if (L >= 0) {
      var l = land[L];
      t += l * 0.46;
      g += l * 0.55;
      if (p_outer[i] > 0) t += p_outer[i] * trebA * (0.5 + 0.5 * Math.sin(tT + p_ph[i])) * 0.6;
    }
    var w = W * p_stiff[i], w2 = w * w, c = 1.04 * w, hh = h[i], vv = v[i];
    for (k = 0; k < sub; k++) { vv += (w2 * (t - hh) - c * vv) * sh; hh += vv * sh; }
    if (hh > 0.9) { hh = 0.9; vv = 0; } else if (hh < -0.13) { hh = -0.13; vv = 0; }
    h[i] = hh; v[i] = vv; hg[i] *= hk;
    up[i * 2] = hh; up[i * 2 + 1] = g;
  }
}

// ── Shaders ─────────────────────────────────────────────────────────────────
// Pin index <-> world position.
var GLSL_GRID = [
  'uniform ivec2 uGrid;',               // columns, rows
  'uniform float uPitch;',
  'vec2 pinPos(ivec2 c){ return vec2((float(c.x) - float(uGrid.x - 1) * 0.5 + ((c.y & 1) == 1 ? 0.25 : -0.25)) * uPitch, (float(c.y) - float(uGrid.y - 1) * 0.5) * uPitch * 0.8660254); }',
  'ivec2 pinAt(vec2 w){',
  '  int j = int(floor(w.y / (uPitch * 0.8660254) + float(uGrid.y - 1) * 0.5 + 0.5));',
  '  int i = int(floor(w.x / uPitch - ((j & 1) == 1 ? 0.25 : -0.25) + float(uGrid.x - 1) * 0.5 + 0.5));',
  '  return clamp(ivec2(i, j), ivec2(0), uGrid - 1);',
  '}',
  ''
].join('\n');

var FS_STATE = [
  '#version 300 es',
  'precision highp float;',
  'precision highp int;',
  GLSL_GRID,
  'uniform sampler2D uPins, uArtA, uArtB;',
  'uniform vec4 uP;',                   // relief depth, change 0..1, A is a real cover, B is a real cover
  'uniform vec4 uQ;',                   // flank half length, cover level of detail, sink depth, unused
  'uniform vec3 uMain, uContrast, uSupport, uHigh, uBg, uAccent;',
  'out vec4 o;',
  'float luma(vec3 c){ return dot(c, vec3(0.2126, 0.7152, 0.0722)); }',
  // The picture on the wall when a song has no cover: discs over a gradient.
  'vec3 drawn(vec2 p, float s){',
  '  float d = dot(p, vec2(0.6, 0.8));',
  '  vec3 c = mix(uContrast * 0.55, uMain * 0.75, smoothstep(-0.9, 0.9, d));',
  '  float a = 1.0 - smoothstep(0.60 - s, 0.60 + s, length(p - vec2(-0.26, 0.16)));',
  '  float b = 1.0 - smoothstep(0.44 - s, 0.44 + s, length(p - vec2(0.36, -0.22)));',
  '  float r = length(p - vec2(-0.26, 0.16));',
  '  c = mix(c, mix(uHigh, uMain, 0.25 + 0.5 * smoothstep(0.5, -0.5, p.y)), a);',
  '  c = mix(c, uSupport * 0.8, b * 0.9);',
  '  c = mix(c, uHigh * 1.1, a * b);',
  '  c = mix(c, uBg * 2.0 + uContrast * 0.12, (1.0 - smoothstep(0.03, 0.03 + s, abs(r - 0.78))) * (1.0 - b));',
  '  return c;',
  '}',
  'vec3 pic(sampler2D t, float real, vec2 p, float lod){',
  '  if (real < 0.5) return drawn(p, 0.012 * exp2(lod));',
  '  return textureLod(t, vec2(p.x, -p.y) * 0.5 + 0.5, lod).rgb;',
  '}',
  'vec4 wall(sampler2D t, float real, vec2 w){',
  '  vec2 e = max(abs(w) - 1.0, 0.0);',
  '  float d = max(e.x, e.y);',
  // Beyond the cover its own edge colours are mirrored outward and melt away.
  '  vec2 p = sign(w) * (min(abs(w), 1.0) - e * 0.42);',
  '  float lod = d > 0.0 ? uQ.y + 1.6 + d * 1.5 : uQ.y;',
  '  vec3 c = pic(t, real, p, lod);',
  // Relief: brightness against the cover's own average and spread, so flat, dark
  // and busy covers all get a readable sculpture.
  '  float m = 0.0, m2 = 0.0;',
  '  for (int i = 0; i < 16; i++) { float l = sqrt(luma(pic(t, real, vec2(float(i & 3), float(i >> 2)) * 0.5 - 0.75, 5.5))); m += l; m2 += l * l; }',
  '  m /= 16.0; float sd = sqrt(max(m2 / 16.0 - m * m, 0.0));',
  '  float l = 0.55 * sqrt(luma(c)) + 0.45 * sqrt(luma(pic(t, real, p, lod + 2.0)));',
  '  float h = clamp(0.5 + (l - m) / (3.4 * sd + 0.12), 0.0, 1.0);',
  '  return vec4(c, h * h * (3.0 - 2.0 * h));',
  '}',
  'void main(){',
  '  ivec2 id = ivec2(gl_FragCoord.xy);',
  '  vec2 w = pinPos(id);',
  '  vec2 pn = texelFetch(uPins, id, 0).rg;',
  '  vec2 e = abs(w) - 1.0;',
  '  float d = max(e.x, e.y);',
  // A cover change: one front crosses the wall. Pins sink, turn, and rise again.
  '  float k = clamp(uP.y * 1.9 - (w.x / uQ.x * 0.5 + 0.5) * 0.9 + w.y * 0.04, 0.0, 1.0);',
  '  float dip = sin(k * 3.14159265); dip *= dip;',
  '  float turn = uP.y >= 1.0 ? 1.0 : smoothstep(0.42, 0.58, k);',
  '  vec4 a = turn < 1.0 ? wall(uArtA, uP.z, w) : vec4(0.0);',
  '  vec4 b = turn > 0.0 ? wall(uArtB, uP.w, w) : vec4(0.0);',
  '  vec4 c = mix(a, b, turn);',
  '  float inside = 1.0 - smoothstep(0.0, 0.02, d);',
  '  float relief = c.a * uP.x * mix(0.55 * exp(-max(d, 0.0) * 0.8), 1.0, inside);',
  // A one-pin moat frames the cover.
  '  float moat = smoothstep(0.0, uPitch * 0.35, d) * (1.0 - smoothstep(uPitch * 1.35, uPitch * 1.7, d));',
  '  float h = (relief + pn.x * (1.0 - moat)) * (1.0 - dip) - dip * uQ.z - moat * 0.11;',
  '  vec3 col = c.rgb;',
  '  float lift = clamp(pn.x * 2.6, 0.0, 1.0) * (1.0 - inside);',
  '  col *= mix(1.0, 0.62, smoothstep(0.0, 0.5, d));',
  '  col = mix(col, mix(uAccent, uHigh, lift * lift * 0.4), lift * 0.66);',          // risen flank pins take the theme colour
  '  col += (uAccent * 0.25 + 0.012) * 0.09 * exp(-luma(col) * 30.0);',       // floor for very dark covers
  '  o = vec4(col, h);',
  '}'
].join('\n');

var FS_LIGHTMAP = [
  '#version 300 es',
  'precision highp float;',
  'precision highp int;',
  GLSL_GRID,
  'uniform sampler2D uState;',
  'uniform vec3 uKey;',
  'out vec4 o;',
  'float H(vec2 w){ return texelFetch(uState, pinAt(w), 0).a; }',
  'void main(){',
  '  vec2 w = pinPos(ivec2(gl_FragCoord.xy));',
  '  vec2 dir = normalize(uKey.xy);',
  '  float slope = uKey.z / length(uKey.xy);',
  // Walk toward the light: the highest line of shadow that crosses this pin.
  '  float sh = -1.0;',
  '  for (int i = 1; i <= 14; i++) { float k = float(i), d = uPitch * (0.9 * k + 0.07 * k * k); sh = max(sh, H(w + dir * d) - d * slope); }',
  '  float n = 0.0, f = 0.0; vec2 g = vec2(0.0);',
  '  for (int i = 0; i < 6; i++) {',
  '    float a = float(i) * 1.0471976; vec2 q = vec2(cos(a), sin(a));',
  '    float h = H(w + q * uPitch); n += h; g += q * h;',
  '    f += H(w + q.yx * uPitch * 3.6);',
  '  }',
  '  o = vec4(sh, n / 6.0, dot(g, dir) / uPitch, f / 6.0);',
  '}'
].join('\n');

var VS_PIN = [
  '#version 300 es',
  'precision highp float;',
  'precision highp int;',
  'precision highp sampler2D;',
  'layout(location = 0) in vec3 aPos;',     // xy on the unit disc, z in pin radii
  'layout(location = 1) in vec3 aNrm;',     // z of 1 marks a cap vertex
  'layout(location = 2) in vec2 aUv;',      // x: 1 = moves with the pin, 0 = stays at the plate
  GLSL_GRID,
  'uniform mat4 uViewProj;',
  'uniform float uRad;',
  'uniform sampler2D uState, uLight, uPins;',
  'centroid out vec3 vW;',                  // centroid: a shaft seen almost end-on would extrapolate wildly under MSAA
  'centroid out vec3 vL;',                           // disc position and cap flag
  'flat out vec4 vCol;',                    // cap colour, own height
  'flat out vec4 vLit;',                    // shadow line, near and far neighbour height, slope
  'flat out float vGlow;',
  'void main(){',
  '  ivec2 id = ivec2(gl_InstanceID % uGrid.x, gl_InstanceID / uGrid.x);',
  '  vec4 s = texelFetch(uState, id, 0), l = texelFetch(uLight, id, 0);',
  '  vec2 c = pinPos(id);',
  '  vW = vec3(c + aPos.xy * uRad, mix(-0.17, s.a + aPos.z * uRad, aUv.x));',
  '  vL = vec3(aPos.xy, aNrm.z);',
  '  vCol = s; vLit = l.xywz;',
  '  vGlow = texelFetch(uPins, id, 0).g;',
  '  gl_Position = uViewProj * vec4(vW, 1.0);',
  '}'
].join('\n');

var FS_PIN = [
  '#version 300 es',
  'precision highp float;',
  'centroid in vec3 vW;',
  'centroid in vec3 vL;',
  'flat in vec4 vCol;',
  'flat in vec4 vLit;',
  'flat in float vGlow;',
  'uniform vec3 uCam, uKey, uGlowA, uGlowB, uTint;',
  'uniform vec4 uS;',                       // specular gain, key strength, flash, unused
  'out vec4 o;',
  // A photo studio in three gradients: dark floor, bright strip, soft ceiling.
  'vec3 studio(vec3 d){',
  '  float t = d.y * 0.5 + 0.5;',
  '  float s1 = (d.y - 0.32) * 4.2, s2 = (d.x + 0.55) * 3.5;',
  '  float strip = exp(-s1 * s1) * 0.9 + exp(-s2 * s2) * 0.45;',
  '  return mix(vec3(0.02), vec3(0.16) + uTint * 0.25, t) + strip * (0.75 + uTint * 0.4);',
  '}',
  'void main(){',
  '  vec3 V = normalize(uCam - vW);',
  '  float lit = smoothstep(-0.018, 0.022, vW.z - vLit.x);',
  // Buried pins and the feet of tall ones sit in their neighbours' shade.
  '  float ao = clamp(1.0 + (vW.z - vLit.y) * 5.0, 0.16, 1.0) * clamp(1.0 + (vW.z - vLit.z) * 2.2, 0.3, 1.0);',
  '  float gmix = smoothstep(0.98, 1.22, max(abs(vW.x), abs(vW.y)));',
  '  vec3 gc = mix(uGlowB, uGlowA, gmix);',
  '  vec3 col;',
  '  if (vL.z > 0.5) {',
  '    float r = min(length(vL.xy), 1.0);',
  '    vec3 N = normalize(vec3(vL.xy * (0.52 + 1.5 * smoothstep(0.72, 1.0, r)), 1.0));',
  '    float nl = max(dot(N, uKey), 0.0);',
  '    vec3 Hh = normalize(uKey + V);',
  '    float nh = max(dot(N, Hh), 0.0);',
  '    float slope = clamp(1.0 - vLit.w * 0.27, 0.42, 1.55);',
  '    vec3 alb = vCol.rgb * (0.72 + 0.28 * clamp(dot(vCol.rgb, vec3(0.33)) * 2.0, 0.0, 1.0));',
  '    vec3 key = vec3(uS.y) * lit * slope;',
  '    float fr = 0.045 + 0.6 * pow(1.0 - max(dot(N, V), 0.0), 4.0);',
  '    col = alb * (key * nl + (0.15 + 0.07 * N.y) * ao);',
  '    col += (pow(nh, 26.0) * 0.16 + pow(nh, 190.0) * 1.5 * uS.x) * key * (0.35 + alb * 0.9);',
  '    col += studio(reflect(-V, N)) * fr * ao * (0.25 + 0.75 * lit);',
  '    col *= 1.0 - 0.35 * smoothstep(0.86, 1.0, r);',
  '    col += (gc * 0.38 + alb * 0.42) * vGlow * vGlow * (0.35 + 0.9 * r * r * r);',
  '  } else {',
  '    vec3 N = normalize(vec3(vL.xy, 1e-4));',
  '    float nl = max(dot(N, uKey), 0.0);',
  '    vec3 steel = mix(vec3(0.40, 0.41, 0.43), vCol.rgb, 0.45);',
  '    vec3 R = reflect(-V, N);',
  '    col = steel * (studio(R) * ao * 0.62 + nl * lit * uS.y * 0.34);',
  '    vec3 Hh = normalize(uKey + V);',
  '    col += steel * pow(max(dot(N, normalize(vec3(Hh.xy, 0.0))), 0.0), 40.0) * lit * uS.y * 0.55;',
  '    float up = max(vW.z + 0.17, 0.0) + 0.07;',
  '    col += gc * vGlow * exp(-up * 6.0) * (1.1 + 1.9 * vGlow);',
  '  }',
  '  o = vec4(col, 1.0);',
  '}'
].join('\n');

var VS_PLATE = [
  '#version 300 es',
  'precision highp float;',
  'uniform mat4 uViewProj;',
  'uniform vec2 uHalf;',
  'out vec2 vP;',
  'void main(){',
  '  vP = (vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0 - 1.0) * uHalf;',
  '  gl_Position = uViewProj * vec4(vP, -0.17, 1.0);',
  '}'
].join('\n');
var FS_PLATE = [
  '#version 300 es',
  'precision highp float;',
  'precision highp int;',
  'in vec2 vP;',
  GLSL_GRID,
  'uniform sampler2D uPins;',
  'uniform vec3 uGlowA, uGlowB, uBase;',
  'out vec4 o;',
  'void main(){',
  '  vec2 uv = (vP / vec2(uPitch, uPitch * 0.8660254) + vec2(uGrid) * 0.5) / vec2(uGrid);',
  '  float g = texture(uPins, uv).g;',
  '  vec3 gc = mix(uGlowB, uGlowA, smoothstep(0.98, 1.22, max(abs(vP.x), abs(vP.y))));',
  '  o = vec4(uBase + gc * (g * 1.1 + g * g * 2.0), 1.0);',
  '}'
].join('\n');

// One pin: an n-sided shaft and a domed cap with a bevelled rim.
function pinMesh(n, fine) {
  var P = [], N = [], U = [], I = [], i, k, a, base;
  for (i = 0; i <= n; i++) {
    a = i / n * Math.PI * 2;
    P.push(Math.cos(a), Math.sin(a), 0, Math.cos(a), Math.sin(a), -0.34);
    N.push(Math.cos(a), Math.sin(a), 0, Math.cos(a), Math.sin(a), 0);
    U.push(0, 0, 1, 0);
  }
  for (i = 0; i < n; i++) { k = i * 2; I.push(k, k + 2, k + 1, k + 1, k + 2, k + 3); }
  var rings = fine ? [[1, -0.34], [0.86, -0.08], [0.5, 0.12]] : [[1, -0.34]];
  base = P.length / 3;
  for (k = 0; k < rings.length; k++) for (i = 0; i < n; i++) {
    a = i / n * Math.PI * 2;
    P.push(Math.cos(a) * rings[k][0], Math.sin(a) * rings[k][0], rings[k][1]); N.push(0, 0, 1); U.push(1, 0);
  }
  P.push(0, 0, 0.2); N.push(0, 0, 1); U.push(1, 0);
  for (k = 0; k < rings.length - 1; k++) for (i = 0; i < n; i++) {
    var j = (i + 1) % n, q = base + k * n, t = q + n;
    I.push(q + i, q + j, t + i, t + i, q + j, t + j);
  }
  for (i = 0; i < n; i++) I.push(base + (rings.length - 1) * n + i, base + (rings.length - 1) * n + (i + 1) % n, base + rings.length * n);
  return { pos: new Float32Array(P), nrm: new Float32Array(N), uv: new Float32Array(U), idx: new Uint16Array(I) };
}

// ── WebGL renderer ──────────────────────────────────────────────────────────
var G = null, glFailed = false, builtGen = -1;
var FOV = 31;
var cam = camNew(FOV, 0.3, 30), probe = camNew(FOV, 0.3, 30);
var gov = govNew({ budgetMs: 8 });
var Q_MSAA = [4, 4, 2, 0, 0], Q_PINS = [1, 1, 1.14, 1.14, 1.35];
var YAW = 0.105, PITCH = 0.17, PITCH_SWAY = 0.035;
var POST = { exposure: 1.0, bloom: 0.55, threshold: 1.05, knee: 0.5, radius: 1.0, vignette: 0.42, grain: 0.028, aberration: 0, saturation: 1.05, time: 0 };
var KEY = new Float32Array(3), cA = new Float32Array(3), cB = new Float32Array(3), cC = new Float32Array(3);

// The cover on the wall (B) and the one it replaces (A).
var art = { src: null, realA: 0, realB: 0, k: 1, a: null, b: null, wait: 0, gen: -1 };

function rtFloat(w, h) {               // one texel per pin; 8-bit cannot hold heights, so this needs float
  var t = glDataTex(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.NEAREST), fb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('float targets are not available');
  return { tex: t, fbo: fb };
}
function artTex() {
  var t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([40, 40, 40, 255]));
  gl.generateMipmap(gl.TEXTURE_2D);
  return t;
}
function buildGL() {
  if (!glCaps.hdr) throw new Error('float targets are not available');
  postInit({ samples: 4, levels: 5 });
  var g = {
    pState: glProgram(GLSL_FULLSCREEN_VS, FS_STATE, 'pin state'), pLight: glProgram(GLSL_FULLSCREEN_VS, FS_LIGHTMAP, 'pin light'),
    pPin: glProgram(VS_PIN, FS_PIN, 'pins'), pPlate: glProgram(VS_PLATE, FS_PLATE, 'plate'),
    lo: glMesh(pinMesh(6, false)), mid: glMesh(pinMesh(8, false)), hi: glMesh(pinMesh(12, true)),
    state: null, light: null, pins: null, gridKey: ''
  };
  art.a = artTex(); art.b = artTex(); art.src = null; art.realA = art.realB = 0; art.k = 1; art.first = true;
  return g;
}

function uploadArt(src) {
  gl.bindTexture(gl.TEXTURE_2D, art.b);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, src);
  gl.generateMipmap(gl.TEXTURE_2D);
}
function stepArt(f, dt) {
  var src = f.track && f.track.art && f.track.art.width > 0 ? f.track.art : null;
  if (art.k < 1) art.k = Math.min(1, art.k + dt / (S.reduced ? 3.2 : 2.2));
  if (src === art.src) { art.wait = 0; return; }
  // Between songs the cover is often missing for a moment: do not flip to the
  // drawn picture and straight back.
  if (!src) { art.wait += dt; if (art.wait < 1.5) return; }
  if (art.k < 0.55) return;                             // let a running change pass its midpoint
  art.wait = 0;
  var t = art.a; art.a = art.b; art.b = t; art.realA = art.realB;
  art.realB = 0;
  if (src) { try { uploadArt(src); art.realB = 1; } catch (e) { art.realB = 0; } }
  art.src = src;
  art.k = art.first ? 1 : 0;                            // the very first cover is simply there
  art.first = false;
}

// How far the wall must reach so no camera position ever sees past it.
function wallReach(dist, aspect, ty) {
  var hx = 0, hy = 0, m = probe.invViewProj;
  for (var i = 0; i < 8; i++) {
    probe.target[1] = ty;
    camOrbit(probe, (i & 1) ? YAW : -YAW, (i & 2) ? PITCH + PITCH_SWAY : PITCH - PITCH_SWAY, dist);
    camUpdate(probe, aspect);
    var x = 1, y = (i & 4) ? 1 : -1;
    for (var s = -1; s <= 1; s += 2) {
      x = s;
      var aw = m[3] * x + m[7] * y - m[11] + m[15], ax = (m[0] * x + m[4] * y - m[8] + m[12]) / aw, ay = (m[1] * x + m[5] * y - m[9] + m[13]) / aw, az = (m[2] * x + m[6] * y - m[10] + m[14]) / aw;
      var ex = probe.eye[0], ey = probe.eye[1], ez = probe.eye[2], t = (ez - PLATE_Z) / (ez - az);
      hx = Math.max(hx, Math.abs(ex + (ax - ex) * t)); hy = Math.max(hy, Math.abs(ey + (ay - ey) * t));
    }
  }
  reach[0] = hx; reach[1] = hy;
}
var reach = [3, 1.2];

function fitGrid(dist, aspect, ty) {
  var key = glW + 'x' + glH + ':' + Q_PINS[gov.level];
  if (G.gridKey === key) return;
  G.gridKey = key;
  wallReach(dist, aspect, ty);
  // A pin is about 1/74 of the tile height, but never under 6 pixels.
  var visible = 2 * dist * Math.tan(cam.fov / 2);
  var px = Math.max(6.2, Math.min(glH, glW * 1.1) / 74) * Q_PINS[gov.level];
  layPins(reach[0] + 0.04, reach[1] + 0.04, visible * px / glH, aspect < 0.95);
  if (G.state) { gl.deleteTexture(G.state.tex); gl.deleteFramebuffer(G.state.fbo); gl.deleteTexture(G.light.tex); gl.deleteFramebuffer(G.light.fbo); gl.deleteTexture(G.pins); }
  G.state = rtFloat(pin.cols, pin.rows); G.light = rtFloat(pin.cols, pin.rows);
  // 32-bit floats upload without a conversion; the plate needs them filterable.
  G.pins = glDataTex(pin.cols, pin.rows, gl.getExtension('OES_texture_float_linear') ? gl.RG32F : gl.RG16F, gl.RG, gl.FLOAT, gl.LINEAR);
}
function gridUniforms(u) { gl.uniform2i(u.uGrid, pin.cols, pin.rows); gl.uniform1f(u.uPitch, pin.pitch); }

function drawGL(f, dt) {
  if (builtGen !== glGen) {
    try { G = buildGL(); builtGen = glGen; } catch (err) {
      if (gl.isContextLost()) return;   // lost while building: try again once it is back
      glFailed = true; G = null;
      if (typeof console !== 'undefined') console.error('pinscreen: WebGL set-up failed, using 2D. ' + (err && err.message));
      return;
    }
  }
  var u, aspect = glW / glH, level = envLevel.v;
  colTheme(f.theme);
  stepArt(f, dt);

  // Fit the cover, with a little of the wall showing around it.
  var dist = camFit(cam, 1.12, 1.13, aspect), ty = aspect < 0.95 ? -0.06 : 0;
  fitGrid(dist, aspect, ty);
  stepPins(dt);

  govBegin(gov);
  var scale = Math.min(1, 1440 / glH) * gov.scale;
  postSamples(Q_MSAA[gov.level]);
  postResize(Math.round(glW * scale), Math.round(glH * scale));

  cam.target[1] = ty;
  camOrbit(cam, Math.sin(S.yaw) * YAW, PITCH + Math.sin(S.yaw * 0.63 + 1) * PITCH_SWAY, dist * (1 - punch.x * 0.018));
  camUpdate(cam, aspect);
  var la = 2.5 + Math.sin(S.light * 2.1) * 0.22;       // the key light drifts around the upper left
  KEY[0] = Math.cos(la) * 0.80; KEY[1] = Math.sin(la) * 0.80; KEY[2] = 0.60;

  // Pin heights and glow.
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  glBindTex(0, G.pins);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, pin.cols, pin.rows, gl.RG, gl.FLOAT, pin.up);
  gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);
  gl.viewport(0, 0, pin.cols, pin.rows);

  // 1. State.
  gl.bindFramebuffer(gl.FRAMEBUFFER, G.state.fbo);
  u = G.pState.u;
  gl.useProgram(G.pState.prog);
  gridUniforms(u);
  glBindTex(1, art.a); glBindTex(2, art.b);
  gl.uniform1i(u.uPins, 0); gl.uniform1i(u.uArtA, 1); gl.uniform1i(u.uArtB, 2);
  gl.uniform4f(u.uP, S.relief, art.k, art.realA, art.realB);
  gl.uniform4f(u.uQ, reach[0], Math.max(0, Math.log2(128 * pin.pitch) - 0.35), S.reduced ? 0.05 : 0.12, 0);
  gl.uniform3fv(u.uMain, colT.main); gl.uniform3fv(u.uContrast, colT.contrast); gl.uniform3fv(u.uSupport, colT.support);
  gl.uniform3fv(u.uHigh, colT.highlight); gl.uniform3fv(u.uBg, colT.bg); gl.uniform3fv(u.uAccent, colT.accent);
  glDrawFullscreen();

  // 2. Shadow and occlusion.
  gl.bindFramebuffer(gl.FRAMEBUFFER, G.light.fbo);
  u = G.pLight.u;
  gl.useProgram(G.pLight.prog);
  gridUniforms(u);
  glBindTex(1, G.state.tex);
  gl.uniform1i(u.uState, 1);
  gl.uniform3fv(u.uKey, KEY);
  glDrawFullscreen();

  // 3. The wall.
  colScale(cC, colT.bg, 0.5);
  postBegin();
  gl.clearColor(cC[0], cC[1], cC[2], 1); gl.clearDepth(1); gl.depthMask(true);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK);
  colScale(cA, colT.accent, 1.25); colScale(cB, colT.accent2, 1.25);
  glBindTex(2, G.light.tex);
  u = G.pPin.u;
  gl.useProgram(G.pPin.prog);
  gridUniforms(u);
  gl.uniformMatrix4fv(u.uViewProj, false, cam.viewProj);
  gl.uniform1f(u.uRad, pin.pitch * 0.44);
  gl.uniform1i(u.uPins, 0); gl.uniform1i(u.uState, 1); gl.uniform1i(u.uLight, 2);
  gl.uniform3fv(u.uCam, cam.eye); gl.uniform3fv(u.uKey, KEY);
  gl.uniform3fv(u.uGlowA, cA); gl.uniform3fv(u.uGlowB, cB); gl.uniform3fv(u.uTint, colT.accent);
  gl.uniform4f(u.uS, 0.8 + envTreble.v * 2.2, 1.25 + level * 0.3, kick.pulse, 0);
  var px = pin.pitch / (2 * dist * Math.tan(cam.fov / 2)) * glH * scale;
  glDraw(px < 11 ? G.lo : px < 26 ? G.mid : G.hi, pin.n);

  u = G.pPlate.u;
  gl.disable(gl.CULL_FACE);
  gl.useProgram(G.pPlate.prog);
  gridUniforms(u);
  gl.uniformMatrix4fv(u.uViewProj, false, cam.viewProj);
  gl.uniform2f(u.uHalf, reach[0] + 0.3, reach[1] + 0.3);
  gl.uniform1i(u.uPins, 0);
  gl.uniform3fv(u.uGlowA, cA); gl.uniform3fv(u.uGlowB, cB); gl.uniform3fv(u.uBase, colT.bg);
  gl.bindVertexArray(glEmptyVao());
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

  POST.time = S.time;
  postEnd(POST);
  govEnd(gov, dt);
}

// ── Canvas 2D fallback: the same wall seen flat ─────────────────────────────
function at1(t, x) { var i = Math.round(x); return t[i < 0 ? 0 : i >= LN ? LN - 1 : i]; }
function draw2d(f, dt) {
  var ctx = fallbackCtx(f);
  if (!ctx) return;
  var w = f.size.width, h = f.size.height;
  if (!(w > 0 && h > 0)) return;
  var th = f.theme || {}, A = th.accent || '#7c8cdc', B = th.accent2 || '#dc7c8c', src = f.track && f.track.art;
  var tall = w / h < 0.95, half = Math.min(w, h) * 0.45, cx = w / 2, cy = h / 2, i, k, x, y;
  S.half = (tall ? h : w) / 2 / half; S.flankLen = Math.max(0.3, S.half - 1.05);
  ctx.globalAlpha = 1; ctx.fillStyle = '#07080c'; ctx.fillRect(0, 0, w, h);

  // Flanks: the cover's own edges stretched outward, under rows of pin heads.
  var real = !!(src && src.width > 0);
  if (real) {
    ctx.globalAlpha = 0.35;
    if (tall) { ctx.drawImage(src, 0, 0, src.width, 14, 0, 0, w, cy - half); ctx.drawImage(src, 0, src.height - 14, src.width, 14, 0, cy + half, w, h - cy - half); }
    else { ctx.drawImage(src, 0, 0, 14, src.height, 0, 0, cx - half, h); ctx.drawImage(src, src.width - 14, 0, 14, src.height, cx + half, 0, w - cx - half, h); }
  }
  var step = Math.max(8, Math.sqrt(w * h / 2200)), rowS = step * ROW, nR = Math.ceil(h / rowS), nC = Math.ceil(w / step) + 1, gap = step * 0.6;
  for (k = 0; k < nR; k++) for (i = 0; i < nC; i++) {
    x = (i + (k & 1) * 0.5) * step; y = (k + 0.5) * rowS;
    if (Math.abs(x - cx) < half + gap && Math.abs(y - cy) < half + gap) continue;
    var wx = (x - cx) / half, wy = (cy - y) / half, a = tall ? wy : wx, b = tall ? wx : wy, fd = clamp01((Math.abs(a) - 1) / S.flankLen);
    var e = Math.abs(a) > 1 ? land[Math.round(fd * (FQ - 1)) + FQ * Math.min(HT - 1, Math.round(Math.abs(b) / 1.25 * (HT - 1)))] : 0;
    e += at1(ringH, Math.hypot(wx, wy) / R_MAX * (LN - 1)) * 2.4 + at1(sweepH, (a / R_MAX * 0.5 + 0.5) * (LN - 1)) * 3 + at1(swellH, ((wx * 0.8 + wy * 0.6) / R_MAX * 0.5 + 0.5) * (LN - 1)) * 6;
    e = clamp01(e);
    ctx.globalAlpha = 0.24 + e * 0.76; ctx.fillStyle = fd > 0.2 + 0.6 * ((i * 0.618034 + k * 0.381966) % 1) ? B : A;
    ctx.beginPath(); ctx.arc(x, y - e * step * 0.35, step * (0.33 + e * 0.2), 0, 6.2832); ctx.fill();
    ctx.globalAlpha = 0.10 + e * 0.6; ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.arc(x - step * 0.12, y - step * 0.13 - e * step * 0.35, step * 0.09, 0, 6.2832); ctx.fill();
  }

  // The cover, breathing with the bass.
  var s = half * (1 + envBass.v * 0.035 + (S.reduced ? 0 : punch.x * 0.02)), x0 = cx - s, y0 = cy - s, d = s * 2;
  ctx.globalAlpha = 1;
  if (real) ctx.drawImage(src, x0, y0, d, d);
  else {
    ctx.fillStyle = B; ctx.fillRect(x0, y0, d, d);
    ctx.globalAlpha = 0.55; ctx.fillStyle = '#07080c'; ctx.fillRect(x0, y0, d, d);
    ctx.globalAlpha = 0.9; ctx.fillStyle = A; ctx.beginPath(); ctx.arc(cx - s * 0.26, cy - s * 0.16, s * 0.6, 0, 6.2832); ctx.fill();
    ctx.globalAlpha = 0.75; ctx.fillStyle = B; ctx.beginPath(); ctx.arc(cx + s * 0.36, cy + s * 0.22, s * 0.44, 0, 6.2832); ctx.fill();
  }
  // Rings and the waveform ridge, clipped to the cover.
  ctx.save(); ctx.beginPath(); ctx.rect(x0, y0, d, d); ctx.clip();
  ctx.strokeStyle = '#fff';
  for (k = 0; k < RIP; k++) {
    if (ripR[k] > 1.6) continue;
    ctx.globalAlpha = Math.min(0.5, ripA[k] * 0.4) * (1 - ripR[k] / 1.6); ctx.lineWidth = s * 0.16;
    ctx.beginPath(); ctx.arc(cx, cy, ripR[k] * s, 0, 6.2832); ctx.stroke();
  }
  ctx.globalAlpha = Math.min(0.6, waveAmp * 7); ctx.lineWidth = s * 0.05; ctx.strokeStyle = A; ctx.beginPath();
  for (i = 0; i < WN; i += 2) { x = x0 + i / (WN - 1) * d; y = cy - waveY[i] * s; if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); }
  ctx.stroke();
  // Cut it into pins: dark seams, and a lit edge on each.
  var n = Math.max(12, Math.min(44, Math.round(d / 8))), c = d / n;
  ctx.globalAlpha = 0.6; ctx.fillStyle = '#05060a';
  for (i = 0; i <= n; i++) { ctx.fillRect(x0 + i * c - c * 0.1, y0, c * 0.2, d); ctx.fillRect(x0, y0 + i * c - c * 0.1, d, c * 0.2); }
  ctx.globalAlpha = 0.12 + envTreble.v * 0.25; ctx.fillStyle = '#fff';
  for (i = 0; i < n; i++) { ctx.fillRect(x0 + i * c + c * 0.12, y0, c * 0.12, d); ctx.fillRect(x0, y0 + i * c + c * 0.12, d, c * 0.12); }
  ctx.restore();
  ctx.globalAlpha = 1;
}

// ── Frame loop ──────────────────────────────────────────────────────────────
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
