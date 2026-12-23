// Bounce - sixteen lacquered balls play a row of tuned metal bars.
//
// One ball and one bar per frequency band, bass on the left. Band energy
// throws a ball off its bar; from there it is plain ballistics, so the low end
// thuds in tall slow arcs while the hats chatter on the short bars. A landing
// dips and rings the bar, sends a pulse of light along its inlay and throws
// sparks. Each ball carries its own light, which pools on the bar as it falls
// and washes over the ribbed wall behind.
//
// Layout of this file: kit blocks (pasted unchanged from docs/viz-kit/kit.js),
// the shared simulation, the WebGL2 renderer, the Canvas 2D fallback.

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

//// KIT:mesh (only meshMake, meshPlatonic, meshIcosphere, meshLathe, meshTorus, meshFixWinding)
function meshMake(P, N, U, I) {
  return {
    pos: new Float32Array(P), nrm: new Float32Array(N), uv: U ? new Float32Array(U) : null,
    idx: I ? (P.length / 3 > 65535 ? new Uint32Array(I) : new Uint16Array(I)) : null, bary: null
  };
}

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
// BOUNCE
// ════════════════════════════════════════════════════════════════════════════

var N = 16;

// ── The instrument: graduated like a marimba, widest and longest at the bass ─
// World units: the row is 16 wide and centred on x = 0; bar tops are at y = 0.
var KX = new Float32Array(N), KW = new Float32Array(N), KL = new Float32Array(N), BR = new Float32Array(N), TL = new Float32Array(N);
(function () {
  var x = -8;
  for (var i = 0; i < N; i++) {
    var t = i / (N - 1), slot = 1.3 - 0.6 * t;
    KX[i] = x + slot / 2; x += slot;
    KW[i] = slot * 0.44;            // half width of the bar
    KL[i] = 2.15 - 1.05 * t;        // half length of the bar
    BR[i] = slot * 0.41;            // ball radius
    TL[i] = 4.3 - 3.0 * Math.pow(t, 0.8); // resonator length
  }
})();

// ── Shared simulation, used by BOTH renderers ───────────────────────────────
// Heights are fractions of "H", the usable arc height, so timing is the same at
// any tile shape. Gravity 2.6 H/s2 and the 0.55 H full-scale apex are the
// original's numbers, and so is the launch rule: a ball leaves its bar only while
// touching it, only when its raw band e is over 0.12, and peaks at 0.55 e^2 H.
var GRAV = 2.6, APEX = 0.55, FLOOR_E = 0.12, STEP = 1 / 120;
// How many screen heights one H is drawn as. Real music rarely fills a band, so
// the view sits closer than e = 1 needs and eases back before a ball could leave
// the frame. It scales every ball alike and never touches the simulation.
var ZOOM_MAX = 2.2, zoom = ZOOM_MAX;
// Reduced motion: 0 = the full show, 1 = calm. CALM_H is the most a ball rises.
var calm = -1, CALM_H = 0.10, CALM_V = 0.09;
var y = new Float32Array(N), vy = new Float32Array(N), squash = new Float32Array(N), trail = new Float32Array(N);
var glow = new Float32Array(N);
var kAmp = new Float32Array(N), kAge = new Float32Array(N), kFlash = new Float32Array(N), kRing = new Float32Array(N), kOff = new Float32Array(N);
var spinA = new Float32Array(N), spinB = new Float32Array(N), spinV = new Float32Array(N), top01 = new Float32Array(N), topHold = new Float32Array(N), topGo = new Float32Array(N), yWas = new Float32Array(N), topLit = new Float32Array(N), kHz = new Float32Array(N);
var envBass = envNew(0.04, 0.30), envMid = envNew(0.06, 0.40), envTreble = envNew(0.03, 0.22), envLevel = envNew(0.12, 0.7);
var kick = beatNew(0.26), snare = beatNew(0.28), hat = beatNew(0.18);
var idle = idleNew(), thump = springNew(5, 0.35);
var T = 0, hopIn = 1.5, reduced = false, worldH = 6;
var seed = 20261;
function rnd() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
for (var i0 = 0; i0 < N; i0++) { spinA[i0] = 0.5 + rnd() * 1.6; spinB[i0] = 0.4 + rnd() * 2.3; kAge[i0] = 9; kHz[i0] = 7 + 7 * i0 / (N - 1); }

// Sparks: a fixed pool, ballistic. x y z, vx vy vz, life left, colour index.
var MAXS = 256, sp = new Float32Array(MAXS * 8), spNext = 0;
function spark(b, n, power) {
  for (var k = 0; k < n; k++) {
    var o = spNext * 8, a = rnd() * 6.2832, s = (0.5 + rnd() * 1.4) * power;
    spNext = (spNext + 1) % MAXS;
    sp[o] = KX[b] + Math.cos(a) * BR[b] * 0.4; sp[o + 1] = 0.04; sp[o + 2] = Math.sin(a) * BR[b] * 0.4;
    sp[o + 3] = Math.cos(a) * s * 1.7; sp[o + 4] = (1.6 + rnd() * 3.4) * power; sp[o + 5] = Math.sin(a) * s * 1.7;
    sp[o + 6] = 0.3 + rnd() * 0.45; sp[o + 7] = b;
  }
}

// Something hits a bar: it dips and rings, and light runs along its inlay.
function strike(b, dip, flash, ring) {
  kAmp[b] = Math.min(0.24, kAmp[b] * Math.exp(-kAge[b] * 7) + dip);
  kAge[b] = 0;
  kFlash[b] = Math.max(kFlash[b], Math.min(1, flash));
  kRing[b] = Math.max(kRing[b], Math.min(1, ring));
}

function land(b, speed) {
  var hit = Math.min(1, speed / 1.6);
  squash[b] = hit;
  if (reduced || hit < 0.03) return;
  strike(b, hit * (0.26 - 0.12 * b / N), hit * 1.35, hit * 1.45);
  spinV[b] *= 0.35;
  var n = Math.round((hit - 0.16) * 26 * (snare.pulse > 0.2 ? 2 : 1));
  if (n > 0) spark(b, Math.min(n, 18), 0.6 + hit * 0.9);
}

function launch(b, apex) {
  vy[b] = Math.sqrt(2 * GRAV * apex);
  y[b] = 0;
  if (apex * 0.8 >= topGo[b]) { topGo[b] = apex * 0.8; topHold[b] = 0.6; }
  // A real leap picks a new spin; a chattering ball keeps rolling the same way.
  var way = apex > 0.04 ? (rnd() < 0.5 ? -1 : 1) : spinV[b] < 0 ? -1 : 1;
  spinV[b] = way * vy[b] * 4.4;
}

// The drums strike the bars themselves, each its own part of the row: kick the
// long ones, snare the middle, hats the short ones. The balls' flight is left to
// their bands.
function drums() {
  var b, s;
  if (kick.hit) for (b = 0; b < 5; b++) { s = kick.strength * (1 - b / 7); strike(b, s * 0.20, s * 0.75, s * 1.3); }
  if (snare.hit) for (b = 5; b < 11; b++) { s = snare.strength; strike(b, s * 0.10, s * 0.6, s * 1.2); if (y[b] < 0.1) spark(b, 3, 0.5 + s * 0.6); }
  if (hat.hit) for (b = 11; b < N; b++) { s = hat.strength; strike(b, s * 0.05, s * 0.8, s * 1.4); }
}

function stepAudio(f, dt) {
  var bd = f.bands || {}, o = f.onset || {}, bins = viz.bins(N), b, k;
  reduced = f.reducedMotion === true;
  calm = calm < 0 ? (reduced ? 1 : 0) : calm + ((reduced ? 1 : 0) - calm) * expK(dt, 0.25);
  T += dt;
  // Calm mode hears the same music through slower ears, so light swells and never blinks.
  envBass.a = reduced ? 0.5 : 0.04; envBass.r = reduced ? 1.2 : 0.30;
  envTreble.a = reduced ? 0.5 : 0.03; envTreble.r = reduced ? 1.2 : 0.22;
  envLevel.a = reduced ? 0.6 : 0.12; envLevel.r = reduced ? 1.4 : 0.7;
  envStep(envBass, bd.bass || 0, dt); envStep(envMid, bd.mid || 0, dt);
  envStep(envTreble, bd.treble || 0, dt); envStep(envLevel, f.level || 0, dt);
  idleStep(idle, f.level || 0, dt);
  beatStep(kick, o.kick || 0, dt, 0.16); beatStep(snare, o.snare || 0, dt, 0.15); beatStep(hat, o.hat || 0, dt, 0.08);
  if (!reduced) { drums(); if (kick.hit) springKick(thump, -kick.strength * 0.16); }
  springStep(thump, 0, dt);

  // One lazy hop now and then while nothing plays.
  if (idle.v > 0.6 && !reduced) {
    hopIn -= dt;
    if (hopIn <= 0) {
      hopIn = 1.3 + rnd() * 1.8;
      b = Math.min(N - 1, (rnd() * N) | 0);
      if (y[b] <= 0) launch(b, 0.05 + rnd() * 0.05);
    }
  } else hopIn = 0.6;

  // Fixed small steps, so an arc is the same arc at 15 and at 144 fps.
  var n = Math.max(1, Math.ceil(dt / STEP - 1e-6)), h = dt / n, hiY = 0, hiApex = 0.01, kV = expK(h, 0.2);
  for (b = 0; b < N; b++) {
    var e = bins ? +bins[b] : 0; if (!(e === e)) e = 0;
    var g = clamp01((e - 0.06) * 1.25);
    glow[b] += (g - glow[b]) * expK(dt, reduced ? (g > glow[b] ? 0.45 : 1.1) : g > glow[b] ? 0.03 : 0.28 + envMid.v * 0.3);
    if (reduced) {
      // Calm: no leaps. Each ball floats slowly to a height that follows its band.
      var goal = CALM_H * glow[b];
      for (k = 0; k < n; k++) {
        var want = Math.max(-CALM_V, Math.min(CALM_V, (goal - y[b]) * 1.2));
        vy[b] += (want - vy[b]) * kV;
        y[b] += vy[b] * h;
        if (y[b] < 0) { y[b] = 0; vy[b] = 0; }
      }
    } else for (k = 0; k < n; k++) {
      if (y[b] <= 0 && vy[b] <= 0) {
        if (e > FLOOR_E) launch(b, APEX * Math.min(1, e * e)); else break;
      }
      y[b] += vy[b] * h - 0.5 * GRAV * h * h;
      vy[b] -= GRAV * h;
      if (y[b] <= 0 && vy[b] < 0) { var sv = -vy[b]; y[b] = 0; vy[b] = 0; land(b, sv); }
    }
    if (y[b] > hiY) hiY = y[b];
    var ap = y[b] + (vy[b] > 0 ? vy[b] * vy[b] / (2 * GRAV) : 0); if (ap > hiApex) hiApex = ap;
    squash[b] = Math.max(0, squash[b] - dt * 6);
    trail[b] += (y[b] - trail[b]) * expK(dt, 0.075);
    // The hoop waits a little below the coming peak, so the ball jumps through it.
    // In calm mode it settles round its ball and stays there.
    topHold[b] -= dt;
    if (reduced) { topGo[b] = y[b]; topHold[b] = 0; }
    else if (topHold[b] <= 0) topGo[b] = Math.max(0, topGo[b] - dt * 0.16);
    var was = top01[b];
    top01[b] += (topGo[b] - was) * expK(dt, reduced ? 0.25 : 0.07);
    if (!reduced && topGo[b] > 0.03 && (y[b] - top01[b]) * (yWas[b] - was) < 0) topLit[b] = 1; else topLit[b] *= Math.exp(-dt / 0.3);
    yWas[b] = y[b];
    kAge[b] += dt;
    kFlash[b] *= Math.exp(-dt / (0.16 + 0.25 * envMid.v));
    kRing[b] *= Math.exp(-dt / 0.3);
    // The bar rings: an exact damped sine of the time since the hit.
    kOff[b] = -kAmp[b] * Math.exp(-kAge[b] * 7) * Math.sin(kAge[b] * kHz[b] * 6.2832) + Math.max(-0.12, Math.min(0.12, thump.x));
    if (reduced) spinV[b] += (0.35 * glow[b] - spinV[b]) * expK(dt, 0.4);
    else if (y[b] <= 0) spinV[b] *= Math.exp(-dt * 5);
    spinA[b] += spinV[b] * dt;
    spinB[b] += (spinV[b] * 0.31 + (y[b] <= 0 ? 0.12 * Math.sin(T * 0.4 + b) : 0)) * dt;
  }
  var zoomTo = Math.min(ZOOM_MAX, APEX / hiApex);
  zoom += (zoomTo - zoom) * expK(dt, zoomTo < zoom ? 0.14 : 4);
  if (zoom * hiY > APEX) zoom = APEX / hiY;
  for (k = 0; k < MAXS; k++) {
    var q = k * 8;
    if (sp[q + 6] <= 0) continue;
    if (reduced) sp[q + 6] = Math.min(sp[q + 6], 0.15);   // let the last ones fade out
    sp[q + 6] -= dt; sp[q] += sp[q + 3] * dt; sp[q + 1] += sp[q + 4] * dt; sp[q + 2] += sp[q + 5] * dt;
    sp[q + 4] -= 9 * dt;
    if (sp[q + 1] < 0.02 && sp[q + 4] < 0) { sp[q + 1] = 0.02; sp[q + 4] *= -0.35; }
  }
}

// ── WebGL2 renderer ─────────────────────────────────────────────────────────
// Everything that needs to know about the balls (bars, wall, other balls) reads
// the same uniform arrays and intersects the spheres exactly. That gives real
// reflections and soft shadows without a single extra render pass.
var GLSL_SCENE = [
  'uniform vec4 uBall[16];',   // centre x, centre y, radius, height scale
  'uniform vec4 uCol[16];',    // linear colour, glow
  'uniform vec4 uKey[16];',    // dip, flash, ring age, ring strength
  'uniform vec4 uDim[16];',    // centre x, half width, half length, resonator length
  'uniform vec3 uCam, uSun, uSunCol, uMetal, uWall, uRim, uBg;',
  'uniform vec4 uMisc;',       // sweep x, sweep strength, bass, treble
  'float sphHit(vec3 ro, vec3 rd, vec3 c, float r){',
  '  vec3 oc = ro - c; float b = dot(oc, rd), h = b * b - dot(oc, oc) + r * r;',
  '  return h < 0.0 ? -1.0 : -b - sqrt(h);',
  '}',
  'float sphShadow(vec3 p, vec3 l, vec3 c, float r, float k){',
  '  vec3 oc = p - c; float b = dot(oc, l); if (b > 0.0) return 1.0;',
  '  float d = sqrt(max(dot(oc, oc) - b * b, 0.0)) - r;',
  '  return smoothstep(-0.35, 1.0, k * d / max(-b, 0.05));',
  '}',
  'float sphOcc(vec3 p, vec3 n, vec3 c, float r){ vec3 d = c - p; float l2 = dot(d, d); return clamp(dot(n, d) / sqrt(l2), 0.0, 1.0) * min(r * r / l2, 1.0); }',
  // The studio around the instrument: a dark room, a big soft window overhead,
  // a tinted strip behind on the right, a low strip in front.
  'float boxLight(vec2 p, vec2 c, vec2 s, float e){ vec2 d = abs(p - c) - s; return smoothstep(e, -e, d.x) * smoothstep(e, -e, d.y); }',
  'vec3 room(vec3 d){',
  '  vec3 c = mix(uBg * 0.6, uWall * 0.35 + uBg, smoothstep(-0.6, 0.5, d.y));',
  '  if (d.y > 0.02) { vec2 q = d.xz / d.y; vec2 w2 = q - vec2(-0.62, 0.72); float pane = boxLight(q, vec2(-0.62, 0.72), vec2(0.62, 0.50), 0.05) * smoothstep(0.02, 0.06, abs(w2.x)) * (0.55 + 0.45 * smoothstep(-0.5, 0.5, w2.y)); c += uSunCol * (9.0 * pane + 0.12 * boxLight(q, vec2(-0.7, 0.5), vec2(2.2, 1.6), 1.2)); }',
  '  if (d.z < -0.02) { vec2 q = d.xy / -d.z; c += uRim * (4.0 + 5.0 * uMisc.w) * boxLight(q, vec2(1.7, 0.6), vec2(0.20, 1.1), 0.12); }',
  '  return c;',
  '}',
  'vec3 ballLite(int i, vec3 p, vec3 rd){',
  '  vec4 b = uBall[i]; vec3 n = normalize(p - vec3(b.xy, 0.0)); vec3 c = uCol[i].rgb;',
  '  vec3 o = c * (0.10 + 0.55 * max(dot(n, uSun), 0.0) + uCol[i].a * 0.9);',
  '  return o + room(reflect(rd, n)) * fresnel(max(dot(n, -rd), 0.0), 0.05);',
  '}',
  ''
].join('\n');
var FS_HEAD = ['#version 300 es', 'precision highp float;', GLSL_LIGHT, GLSL_SCENE].join('\n');
var VS_HEAD = ['#version 300 es', 'precision highp float;', 'layout(location=0) in vec3 aPos;', 'layout(location=1) in vec3 aNrm;',
  'uniform mat4 uVP;', 'uniform vec4 uBall[16];', 'uniform vec4 uKey[16];', 'uniform vec4 uDim[16];', 'uniform vec4 uCol[16];',
  'out vec3 vP;', 'out vec3 vN;', 'out vec3 vL;', 'flat out int vI;'].join('\n');

var BAR_H = 0.17;  // half thickness of a bar
var VS_BAR = [VS_HEAD,
  'void main(){',
  '  int i = gl_InstanceID; vI = i; vec4 d = uDim[i];',
  // aPos holds the corner signs, aNrm the direction: a rounded box of any size with one mesh.
  '  float r = 0.075; vec3 half3 = vec3(d.y, ' + BAR_H.toFixed(3) + ', d.z);',
  '  vec3 l = aPos * (half3 - r) + aNrm * r;',
  '  vL = l; vN = aNrm;',
  '  float tilt = uKey[i].x;',
  '  vP = vec3(d.x + l.x, l.y - ' + BAR_H.toFixed(3) + ' + tilt * (1.0 - 0.5 * (l.z * l.z) / (d.z * d.z)), l.z);',
  '  gl_Position = uVP * vec4(vP, 1.0);',
  '}'].join('\n');
var FS_BAR = [FS_HEAD,
  'in vec3 vP, vN, vL; flat in int vI; out vec4 o;',
  'float h21(vec2 p){ vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }',
  'void main(){',
  '  vec4 d = uDim[vI], k = uKey[vI]; vec3 N = normalize(vN), V = normalize(uCam - vP);',
  '  float up = smoothstep(0.7, 1.0, N.y), u = vL.x / d.y, w = abs(vL.z);',
  // brushed metal: fine scratches along the bar, faded before they can shimmer
  '  float px = fwidth(vL.x), sx = vL.x * 90.0; float f0 = floor(sx), ff = fract(sx);',
  '  float br = mix(h21(vec2(f0, float(vI))), h21(vec2(f0 + 1.0, float(vI))), ff) - 0.5;',
  '  br *= clamp(1.0 - px * 60.0, 0.0, 1.0);',
  '  N = normalize(N + up * vec3(u * 0.22 + br * 0.16, 0.0, 0.0));',
  '  vec3 alb = uMetal * (1.0 + br * 0.4); float rough = 0.34;',
  '  vec3 R = reflect(-V, N); float nv = max(dot(N, V), 0.0);',
  '  vec3 F = fresnel3(nv, alb);',
  '  float sh = 1.0, occ = 0.0; vec3 lit = vec3(0.0), refl = room(R); float best = 1e5;',
  '  for (int j = max(vI - 2, 0); j <= min(vI + 2, 15); j++) {',
  '    vec4 b = uBall[j]; vec3 c = vec3(b.xy, 0.0); vec3 bc = uCol[j].rgb; float g = uCol[j].a;',
  '    sh *= sphShadow(vP, uSun, c, b.z, 5.0);',
  '    occ += sphOcc(vP, N, c, b.z);',
  '    vec3 L = c - vP; float l2 = dot(L, L), l1 = sqrt(l2);',
  '    lit += pbrDirect(N, V, L / l1, alb * 0.8 + 0.1, 0.42, 0.55, bc * (0.25 + 5.5 * g) * b.z * 2.0 / (l2 + 0.12));',
  '    float t = sphHit(vP, R, c, b.z);',
  '    if (t > 0.0 && t < best) { best = t; refl = ballLite(j, vP + R * t, R) * (1.0 - 0.35 * smoothstep(0.0, 4.0, t)); }',
  '  }',
  '  vec3 col = pbrDirect(N, V, uSun, alb, rough, 0.9, uSunCol * 3.2) * sh;',
  '  col += alb * (0.05 + 0.10 * max(N.y, 0.0)) * (1.0 - min(occ, 0.9)) * (uWall + uSunCol * 0.25);',
  '  col += refl * F * (0.55 + 0.35 * up) * (best < 1e4 ? 1.0 : 1.0 - min(occ, 0.8));',
  '  col += lit;',
  // light sweep that crosses the bars while nothing plays
  '  float sw = (vP.x + vP.z * 0.35 - uMisc.x); col += alb * uSunCol * exp(-sw * sw * 1.1) * uMisc.y * (0.3 + up);',
  // the inlay: a thin line of light let into the bar, and the pulse that runs along it
  '  float lx = abs(vL.x), e = max(px, 0.004), iw = 0.028;',
  '  float face = max(up, smoothstep(0.7, 1.0, N.z));',
  '  float line = (1.0 - smoothstep(iw - e, iw + e, lx)) * face, groove = (1.0 - smoothstep(iw * 2.0, iw * 2.0 + e * 2.0, lx)) * face;',
  '  float front = k.z * 7.0, wave = k.w * exp(-pow((w - front) / 0.30, 2.0));',
  '  float hold = k.y * exp(-w * 0.9);',
  '  vec3 bc = uCol[vI].rgb; float g = uCol[vI].a;',
  '  col *= 1.0 - 0.7 * groove;',
  '  col += line * mix(bc, vec3(1.0), 0.12) * (0.16 + 0.9 * g + 5.0 * hold + 6.0 * wave);',
  '  col += bc * up * (wave * 0.5 + hold * 0.35) * exp(-lx * 2.2);',
  '  o = vec4(col, 1.0);',
  '}'].join('\n');

var VS_BALL = [VS_HEAD,
  'void main(){',
  '  int i = gl_InstanceID; vI = i; vec4 b = uBall[i]; float s = b.w, sx = 1.0 / sqrt(s);',
  '  vL = aNrm; vN = aNrm / vec3(sx, s, sx);',
  '  vP = vec3(b.x, b.y, 0.0) + aPos * b.z * vec3(sx, s, sx);',
  '  gl_Position = uVP * vec4(vP, 1.0);',
  '}'].join('\n');
var FS_BALL = [FS_HEAD,
  'uniform vec4 uAxis[16];',
  'in vec3 vP, vN, vL; flat in int vI; out vec4 o;',
  'void main(){',
  '  vec3 N = normalize(vN), V = normalize(uCam - vP), q = normalize(vL); vec4 b = uBall[vI];',
  '  vec3 c = uCol[vI].rgb; float g = uCol[vI].a, a = dot(q, uAxis[vI].xyz), e = fwidth(a);',
  '  float s = abs(a);',
  // two shells joined at a glowing seam, each with a fine turned groove
  '  float seam = 1.0 - smoothstep(0.045 - e, 0.045 + e, s);',
  '  float lip = smoothstep(0.045, 0.045 + e, s) * (1.0 - smoothstep(0.085, 0.085 + 2.0 * e, s));',
  '  float ring = 1.0 - smoothstep(0.012, 0.012 + e, abs(s - 0.60));',
  '  vec3 alb = c * 0.62; alb *= 1.0 - 0.8 * lip - 0.65 * ring;',
  '  float nv = max(dot(N, V), 0.0); vec3 R = reflect(-V, N);',
  '  float sh = 1.0; vec3 refl = room(R); float hitB = 0.0;',
  '  vec3 inc = vec3(0.0);',
  '  for (int j = max(vI - 1, 0); j <= min(vI + 1, 15); j++) {',
  '    if (j == vI) continue; vec4 n = uBall[j]; vec3 nc = vec3(n.xy, 0.0);',
  '    sh *= sphShadow(vP, uSun, nc, n.z, 5.0);',
  '    vec3 L = nc - vP; float l2 = dot(L, L); inc += uCol[j].rgb * max(dot(N, L) / sqrt(l2), 0.0) * uCol[j].a * n.z * 1.2 / (l2 + 0.1);',
  '    float t = sphHit(vP, R, nc, n.z); if (t > 0.0) { refl = ballLite(j, vP + R * t, R); hitB = 1.0; }',
  '  }',
  // downward reflections find the bars
  '  if (R.y < -0.02 && hitB < 0.5) {',
  '    float t = max(vP.y, 0.0) / -R.y; vec3 p = vP + R * t; float best = 0.0; int bi = vI;',
  '    for (int j = max(vI - 2, 0); j <= min(vI + 2, 15); j++) { float in1 = smoothstep(0.03, -0.03, abs(p.x - uDim[j].x) - uDim[j].y) * smoothstep(0.03, -0.03, abs(p.z) - uDim[j].z); if (in1 > best) { best = in1; bi = j; } }',
  '    float lx = abs(p.x - uDim[bi].x);',
  '    vec3 bar = uMetal * (0.30 + 0.12 * uSunCol) + uCol[bi].rgb * (uCol[bi].a * 0.5 + uKey[bi].y * 1.5) * exp(-lx * 3.0) + uCol[bi].rgb * (0.3 + 2.0 * uCol[bi].a + 4.0 * uKey[bi].y) * smoothstep(0.05, 0.02, lx);',
  '    refl = mix(refl, bar, best);',
  '  }',
  '  float wrap = clamp(dot(N, uSun) * 0.8 + 0.2, 0.0, 1.0);',
  '  vec3 col = alb * (uSunCol * wrap * wrap * mix(0.25, 1.0, sh) * 1.35 + (uWall + uSunCol * 0.2) * (0.16 + 0.16 * N.y) + inc);',
  // the light inside: strongest where you look straight through the shell
  '  col += c * (1.0 - 0.6 * ring) * g * (0.10 + 0.62 * nv * nv * nv);',
  '  float F = min(fresnel(nv, 0.055), 0.42);   // capped: a white-hot edge defeats the anti-aliasing',
  '  vec3 H = normalize(uSun + V); float sp = pow(max(dot(N, H), 0.0), 900.0) * 3.0 * sh;',
  '  col += refl * F * 1.15 + uSunCol * sp;',
  '  col += c * rimLight(N, V, 3.0) * (0.10 + 0.5 * g) + uRim * rimLight(N, V, 4.0) * max(N.x * 0.6 - N.z * 0.6 + 0.3, 0.0) * (0.4 + 1.6 * uMisc.w);',
  '  col += mix(c, vec3(1.0), 0.15) * seam * (0.5 + 4.6 * g);',
  // where it touches: the bar cuts off the light from below
  '  col *= 1.0 - 0.6 * exp(-max(vP.y, 0.0) * 9.0 / b.z) * smoothstep(0.2, -0.9, N.y);',
  '  o = vec4(min(col, vec3(9.0)), 1.0);',
  '}'].join('\n');

// Hoops: a thin ring hovers where each ball last peaked, and lights as it passes.
var VS_HOOP = [VS_HEAD, 'uniform vec4 uHoop[16];', 'out float vA;',
  'void main(){',
  '  int i = gl_InstanceID; vI = i; vec4 b = uBall[i]; vN = aNrm; vL = aPos; vA = uHoop[i].y;',
  '  vP = vec3(b.x, uHoop[i].x, 0.0) + aPos * b.z * 1.42 * uHoop[i].z; gl_Position = uVP * vec4(vP, 1.0);',
  '}'].join('\n');
var FS_HOOP = [FS_HEAD, 'in vec3 vP, vN, vL; in float vA; flat in int vI; out vec4 o;',
  'void main(){',
  '  vec3 N = normalize(vN), V = normalize(uCam - vP); vec3 c = uCol[vI].rgb;',
  '  vec3 col = (uMetal * 0.12 + room(reflect(-V, N)) * uMetal * 0.35) + c * (0.16 + 0.35 * uCol[vI].a + 4.5 * vA);',
  '  o = vec4(col, 1.0);',
  '}'].join('\n');

// Resonator tubes, bar pins and rails share one plain dark-metal shader.
var VS_PART = [VS_HEAD,
  'uniform float uKind;',
  'void main(){',
  '  int i = gl_InstanceID; vL = aPos; vN = aNrm; vec3 p;',
  '  if (uKind < 0.5) { vI = i; vec4 d = uDim[i]; float r = d.y * 0.86; p = vec3(d.x + aPos.x * r, -0.52 + (aPos.y - 1.0) * d.w, aPos.z * r); vL.y = (1.0 - aPos.y) * d.w; }',
  '  else if (uKind < 1.5) { int j = i / 2; vI = j; vec4 d = uDim[j]; float s = (i & 1) == 0 ? 1.0 : -1.0; float r = 0.10 * d.y / 0.57; p = vec3(d.x, 0.0, s * d.z * 0.62) + aPos * r; p.y += uKey[j].x * 0.8; }',
  '  else { vI = 0; float s = i == 0 ? 1.0 : -1.0; p = vec3(aPos.x, aPos.y, s * (1.02 - 0.0305 * (aPos.x + 8.0)) * 1.3 + aPos.z); }',
  '  vP = p; gl_Position = uVP * vec4(p, 1.0);',
  '}'].join('\n');
var FS_PART = [FS_HEAD,
  'uniform float uKind;',
  'in vec3 vP, vN, vL; flat in int vI; out vec4 o;',
  'void main(){',
  '  vec3 N = normalize(vN), V = normalize(uCam - vP), R = reflect(-V, N); vec3 alb = uMetal * (uKind > 0.5 && uKind < 1.5 ? 0.9 : 0.42);',
  '  float under = uKind > 0.5 && uKind < 1.5 ? 1.0 : smoothstep(-0.4, -2.6, vP.y) * 0.75 + 0.15;',
  '  vec3 col = pbrDirect(N, V, uSun, alb, 0.35, 0.9, uSunCol * 2.4) * under + room(R) * fresnel3(max(dot(N, V), 0.0), alb) * 0.6 * under;',
  '  vec3 rl = normalize(vec3(0.75, 0.1, -0.35)); col += alb * uRim * max(dot(N, rl), 0.0) * (0.5 + 1.5 * uMisc.w) * under;',
  '  if (uKind < 0.5) {',
  '    vec4 k = uKey[vI]; vec3 c = uCol[vI].rgb; float g = uCol[vI].a, e = fwidth(vL.y), len = uDim[vI].w;',
  // light spills down out of the bar, and a ring near the foot shows the band
  '    col += c * (g * 0.5 + k.y * 1.3) * exp(-vL.y * 1.5) * 0.5;',
  '    float rg = 1.0 - smoothstep(0.03, 0.03 + e, abs(len - vL.y - 0.32)); col = mix(col, mix(c, vec3(1.0), 0.1) * (0.10 + 1.7 * g + 1.6 * k.y), rg);',
  '  }',
  '  o = vec4(col, 1.0);',
  '}'].join('\n');

// The room itself: a ribbed acoustic wall curving into a dark floor.
var FS_BACK = [FS_HEAD,
  'in vec2 vUv; in vec3 vRay; out vec4 o;',
  'uniform float uSweepIdle;','const float WZ = -4.6, FY = -5.6;',
  'void main(){',
  '  vec3 rd = normalize(vRay); float tw = rd.z < -1e-3 ? (WZ - uCam.z) / rd.z : 1e4, tf = rd.y < -1e-3 ? (FY - uCam.y) / rd.y : 1e4;',
  '  bool wall = tw < tf; vec3 p = uCam + rd * min(min(tw, tf), 200.0);',
  '  float rib = p.x / 0.46, e = fwidth(rib), fade = clamp(1.4 - e * 3.0, 0.0, 1.0); float ph = fract(rib) - 0.5;',
  '  vec3 n; float ao = 1.0;',
  '  if (wall) { float s = ph * 2.0; n = normalize(vec3(s * 0.95 * fade, 0.0, 1.0)); ao = mix(1.0, 1.0 - 0.75 * pow(abs(s), 6.0), fade); ao *= 0.35 + 0.65 * smoothstep(FY, FY + 4.0, p.y); }',
  '  else { n = vec3(0.0, 1.0, 0.0); ao = 0.35 + 0.5 * smoothstep(0.0, 5.0, p.z - WZ); }',
  '  vec3 inc = vec3(0.0); float sh = 1.0;',
  '  for (int j = 0; j < 16; j++) {',
  '    vec4 b = uBall[j]; vec3 L = vec3(b.xy, -3.1) - p; float l2 = dot(L, L) + 0.15;',
  '    inc += uCol[j].rgb * (uCol[j].a * (0.5 + uCol[j].a) + 0.03) * b.z * max(dot(n, L), 0.0) / (l2 * sqrt(l2)) * 4.6;',
  '    if (!wall) { vec3 M = vec3(uDim[j].x, -0.5 - uDim[j].w, 0.0) - p; float m2 = dot(M, M) + 0.2; inc += uCol[j].rgb * (uCol[j].a + uKey[j].y) * uDim[j].y * max(M.y, 0.0) / (m2 * sqrt(m2)) * 3.5; }',
  '  }',
  // a soft pool of studio light high on the wall, left of centre
  '  vec2 q = (p.xy - vec2(-2.5, 3.2)) / vec2(10.0, 5.5); float pool = exp(-dot(q, q));',
  '  vec3 L2 = normalize(vec3(-0.75, 0.55, 0.6));',
  '  vec3 col = uWall * (uSunCol * ((0.20 + 0.30 * uSweepIdle) * pool + 0.02) * max(dot(n, L2), 0.0) * (1.0 + 0.4 * uMisc.z) + inc * 0.55 + uRim * 0.10 * max(n.x, 0.0)) * ao;',
  '  col += uBg * 0.5;',
  '  float dist = length(p.xz); col = mix(uBg * 0.7, col, exp(-dist * dist * 0.0016));',
  '  o = vec4(col, 1.0);',
  '}'].join('\n');

// Light in the air: comet trails, sparks and dust, all as additive quads.
var VS_TRAIL = ['#version 300 es', 'precision highp float;',
  'uniform mat4 uVP; uniform vec4 uBall[16]; uniform vec4 uCol[16]; uniform vec4 uTrail[16]; uniform vec3 uRight;',
  'out vec2 vQ; flat out vec4 vC;',
  'void main(){',
  '  vec2 q = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)); int i = gl_InstanceID; vec4 b = uBall[i];',
  '  vQ = vec2(q.x * 2.0 - 1.0, q.y); float w = b.z * mix(0.96, 0.25, q.y);',
  '  vec3 p = vec3(b.x, mix(b.y, uTrail[i].x, q.y), 0.0) + uRight * vQ.x * w;',
  '  vC = vec4(uCol[i].rgb, uTrail[i].y); gl_Position = uVP * vec4(p, 1.0);',
  '}'].join('\n');
var FS_TRAIL = ['#version 300 es', 'precision highp float;', 'in vec2 vQ; flat in vec4 vC; out vec4 o;',
  'void main(){ float a = (1.0 - vQ.x * vQ.x); a *= (1.0 - vQ.y) * (1.0 - vQ.y); o = vec4(vC.rgb * a * vC.a, 1.0); }'].join('\n');
var VS_SPARK = ['#version 300 es', 'precision highp float;',
  'layout(location=4) in vec4 aA; layout(location=5) in vec4 aB;',
  'uniform mat4 uVP; uniform vec4 uCol[16]; uniform vec3 uCam; uniform float uPx;',
  'out vec2 vQ; flat out vec4 vC;',
  'void main(){',
  '  vec2 q = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0 - 1.0; vQ = q;',
  '  vec3 p = aA.xyz, v = vec3(aA.w, aB.xy); float life = aB.z; vec3 dir = normalize(v + vec3(0.0, 1e-3, 0.0));',
  '  vec3 side = normalize(cross(dir, uCam - p)); float dist = length(uCam - p);',
  '  float w = max(0.017, dist * uPx * 0.9), l = max(w * 1.5, min(length(v) * 0.045, 0.32));',
  '  p += side * q.x * w + dir * q.y * l; float a = clamp(life * 3.5, 0.0, 1.0);',
  '  vC = vec4(mix(uCol[int(aB.w + 0.5)].rgb, vec3(1.0), 0.15 * a) * a * a * 11.0, 1.0);',
  '  gl_Position = life > 0.0 ? uVP * vec4(p, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);',
  '}'].join('\n');
var FS_SPARK = ['#version 300 es', 'precision highp float;', 'in vec2 vQ; flat in vec4 vC; out vec4 o;',
  'void main(){ float a = max(1.0 - dot(vQ, vQ), 0.0); o = vec4(vC.rgb * a * a, 1.0); }'].join('\n');
var VS_DUST = ['#version 300 es', 'precision highp float;',
  'uniform mat4 uVP; uniform vec3 uTint; uniform vec4 uD; uniform float uH;',   // time, kick, level, points per unit
  'flat out vec3 vC;',
  'float h(float p){ p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }',
  'void main(){',
  '  float i = float(gl_VertexID) + 1.0; vec4 r = vec4(h(i * 1.7), h(i * 3.1 + 7.0), h(i * 5.3 + 3.0), h(i * 7.9 + 1.0));',
  '  vec3 p = vec3((fract(r.x + uD.x * 0.006 * (r.w - 0.3)) - 0.5) * 24.0, fract(r.y + uD.x * (0.008 + 0.012 * r.z)) * uH - 1.0, r.z * 8.0 - 3.6);',
  '  p.x += sin(uD.x * 0.3 + r.w * 40.0) * 0.3; gl_Position = uVP * vec4(p, 1.0);',
  '  float tw = 0.5 + 0.5 * sin(uD.x * (0.5 + r.w) + r.x * 50.0); float edge = smoothstep(-1.0, 0.5, p.y) * smoothstep(uH - 1.0, uH - 3.0, p.y);',
  '  gl_PointSize = clamp((0.035 + 0.05 * r.w * r.w) * uD.w / gl_Position.w, 1.5, 40.0);',
  '  vC = uTint * edge * tw * (0.10 + 0.5 * uD.z + 0.35 * uD.y);',
  '}'].join('\n');
var FS_DUST = ['#version 300 es', 'precision highp float;', 'flat in vec3 vC; out vec4 o;',
  'void main(){ vec2 q = gl_PointCoord * 2.0 - 1.0; float a = max(1.0 - dot(q, q), 0.0); o = vec4(vC * a, 1.0); }'].join('\n');

// A rounded box whose size is decided in the vertex shader: positions are the
// corner signs, normals the directions on a cube-sphere.
function meshRoundBox(m) {
  var P = [], Q = [], I = [], F = [[0, 1, 2, 1], [1, 2, 0, 1], [2, 0, 1, 1], [0, 2, 1, -1], [1, 0, 2, -1], [2, 1, 0, -1]], a = [], i, j;
  for (i = 0; i <= m; i++) a.push([Math.tan((i / m - 1) * Math.PI / 4), -1]);
  for (i = 0; i <= m; i++) a.push([Math.tan(i / m * Math.PI / 4), 1]);
  for (var f = 0; f < 6; f++) {
    var c = F[f], base = P.length / 3, n = a.length;
    for (j = 0; j < n; j++) for (i = 0; i < n; i++) {
      var s = [0, 0, 0], d = [0, 0, 0];
      s[c[0]] = c[3]; d[c[0]] = c[3]; s[c[1]] = a[i][1]; d[c[1]] = a[i][0]; s[c[2]] = a[j][1]; d[c[2]] = a[j][0];
      var l = Math.hypot(d[0], d[1], d[2]);
      P.push(s[0], s[1], s[2]); Q.push(d[0] / l, d[1] / l, d[2] / l);
    }
    for (j = 0; j < n - 1; j++) for (i = 0; i < n - 1; i++) { var v = base + j * n + i; I.push(v, v + 1, v + n, v + 1, v + n + 1, v + n); }
  }
  return meshMake(P, Q, null, I);
}
function meshRail(r, segs) {
  var m = meshLathe([r, -8.35, r, 8.35, r, 8.35, 0, 8.35], segs), p = m.pos, q = m.nrm;
  for (var i = 0; i < p.length; i += 3) { var x = p[i]; p[i] = p[i + 1]; p[i + 1] = -x - 0.45; x = q[i]; q[i] = q[i + 1]; q[i + 1] = -x; }
  return m;
}

var cam = camNew(26, 1, 160), gov = govNew({ budgetMs: 9 });
var POST = { exposure: 1, bloom: 0.75, threshold: 1.0, knee: 0.6, radius: 1, vignette: 0.42, grain: 0.03, aberration: 0, saturation: 1.05, time: 0 };
var G = null, glFailed = false, builtGen = -1;
var uBall = new Float32Array(64), uCol = new Float32Array(64), uKey = new Float32Array(64), uDim = new Float32Array(64), uAxis = new Float32Array(64), uTrail = new Float32Array(64), uHoop = new Float32Array(64);
var cSun = new Float32Array(3), cMetal = new Float32Array(3), cWall = new Float32Array(3), cRim = new Float32Array(3), cBg = new Float32Array(3), cA = new Float32Array(3), cB = new Float32Array(3), cTmp = new Float32Array(3);
var cGrey = [0.5, 0.5, 0.5], sun = new Float32Array([-0.42, 0.80, 0.43]), right = new Float32Array(3), pt = new Float32Array(3);
v3Normalize(sun, sun);
for (var di = 0; di < N; di++) { uDim[di * 4] = KX[di]; uDim[di * 4 + 1] = KW[di]; uDim[di * 4 + 2] = KL[di]; uDim[di * 4 + 3] = TL[di]; }

// Frame the row for any tile shape: a low side-on view for strips, higher for
// 16:9 so the bars and resonators show, and a steep diagonal for tall tiles.
var DRIFT_YAW = 0.035, DRIFT_PITCH = 0.018, INSET = 0.95;
var view = { aspect: -1, yaw: 0, pitch: 0, dist: 20, tx: 0, ty: 0 };
// The outermost points of the instrument: every corner of the two end bars, and the rail ends.
var EDGE = [];
(function () {
  for (var e = 0; e < 2; e++) {
    var i = e * (N - 1), rx = e ? 8.35 : -8.35, rz = (1.02 - 0.0305 * (rx + 8)) * 1.3;
    for (var a = -1; a < 2; a += 2) for (var c = -1; c < 2; c += 2) EDGE.push(KX[i] + a * KW[i], 0, c * KL[i], KX[i] + a * KW[i], -0.36, c * KL[i]);
    EDGE.push(rx, -0.45, rz, rx, -0.45, -rz);
  }
})();
function frameRow(aspect) {
  if (view.aspect === aspect) return;
  view.aspect = aspect;
  var wide = smooth01((aspect - 1.6) / 1.3), tall = smooth01((1.45 - aspect) / 0.7), k, d, i;
  view.yaw = -lerp(lerp(0.20, 0.17, wide), 0.62, tall);
  view.pitch = lerp(lerp(0.36, 0.235, wide), 0.42, tall);
  var keyY = lerp(lerp(-0.34, -0.50, wide), -0.24, tall), tn = Math.tan(cam.fov / 2);
  view.tx = 0; view.ty = 2; view.dist = 30;
  var topY = 5;
  for (k = 0; k < 40; k++) {
    var l = 9, r = -9, lo = 9, hw = view.dist * tn;
    cam.target[0] = view.tx; cam.target[1] = view.ty; cam.target[2] = 0;
    // Measure at both ends of the camera's drift: what fits there always fits.
    for (d = -1; d < 2; d += 2) {
      camOrbit(cam, view.yaw + d * DRIFT_YAW, view.pitch + DRIFT_PITCH, view.dist); camUpdate(cam, aspect);
      for (i = 0; i < EDGE.length; i += 3) {
        m4Point(pt, cam.viewProj, EDGE[i], EDGE[i + 1], EDGE[i + 2]);
        if (pt[0] < l) l = pt[0]; if (pt[0] > r) r = pt[0]; if (pt[1] < lo) lo = pt[1];
      }
    }
    camOrbit(cam, view.yaw, view.pitch, view.dist); camUpdate(cam, aspect);
    m4Point(pt, cam.viewProj, 0, 0, 0);
    var err = pt[1] - keyY;
    if (lo - err < -INSET) err = lo + INSET;
    m4Point(pt, cam.viewProj, KX[1], topY, 0);
    topY += (0.90 - pt[1]) * hw * 0.7;
    view.dist *= 1 + ((r - l) / 2 / INSET - 1) * 0.7;
    view.tx += (r + l) / 2 * hw * aspect * 0.7;
    view.ty += err * hw * 0.7;
  }
  worldH = Math.max(1, Math.min(topY - BR[1] * 2, 13) / APEX);
}

// Album colours are often pastel. Deepen a tint into a paint colour, but leave a
// true grey alone: a grey cover gets pearl balls, not an invented hue.
function lacquer(c) {
  var hi = Math.max(c[0], c[1], c[2]), lo = Math.min(c[0], c[1], c[2]), sat = hi > 0 ? (hi - lo) / hi : 0;
  colSat(c, c, 1.2 + 0.5 * smooth01((sat - 0.08) / 0.25) * (1 - smooth01((sat - 0.7) / 0.3)));
  colCap(c, 0.5);
}

function buildGL() {
  postInit({ samples: 4, levels: 6 });
  var g = {
    bar: glProgram(VS_BAR, FS_BAR, 'bars'), ball: glProgram(VS_BALL, FS_BALL, 'balls'), hoop: glProgram(VS_HOOP, FS_HOOP, 'hoops'), part: glProgram(VS_PART, FS_PART, 'parts'),
    back: glProgram(GLSL_RAY_VS, FS_BACK, 'room'), trail: glProgram(VS_TRAIL, FS_TRAIL, 'trails'),
    spark: glProgram(VS_SPARK, FS_SPARK, 'sparks'), dust: glProgram(VS_DUST, FS_DUST, 'dust'),
    mBar: glMesh(meshRoundBox(4)), mBall: glMesh(meshIcosphere(1, 4)), mHoop: glMesh(meshTorus(1, 0.022, 64, 8)),
    mTube: glMesh(meshLathe([0, 0, 0.7, 0, 0.94, 0.012, 1, 0.04, 1, 1], 40)),
    mPin: glMesh(meshLathe([1.25, -0.2, 1.25, 0.12, 1.1, 0.25, 1.1, 0.25, 0.8, 0.32, 0.8, 0.32, 0.72, 0.6, 0.45, 0.78, 0, 0.85], 20)),
    mRail: glMesh(meshRail(0.11, 16)), sBuf: gl.createBuffer(), sVao: gl.createVertexArray()
  };
  gl.bindVertexArray(g.sVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, g.sBuf);
  gl.bufferData(gl.ARRAY_BUFFER, sp.byteLength, gl.DYNAMIC_DRAW);
  for (var i = 0; i < 2; i++) { gl.enableVertexAttribArray(4 + i); gl.vertexAttribPointer(4 + i, 4, gl.FLOAT, false, 32, i * 16); gl.vertexAttribDivisor(4 + i, 1); }
  gl.bindVertexArray(null);
  return g;
}

function sceneUniforms(p) {
  var u = p.u;
  gl.useProgram(p.prog);
  gl.uniformMatrix4fv(u.uVP, false, cam.viewProj);
  gl.uniform4fv(u.uBall, uBall); gl.uniform4fv(u.uCol, uCol); gl.uniform4fv(u.uKey, uKey); gl.uniform4fv(u.uDim, uDim);
  gl.uniform3fv(u.uCam, cam.eye); gl.uniform3fv(u.uSun, sun); gl.uniform3fv(u.uSunCol, cSun);
  gl.uniform3fv(u.uMetal, cMetal); gl.uniform3fv(u.uWall, cWall); gl.uniform3fv(u.uRim, cRim); gl.uniform3fv(u.uBg, cBg);
  gl.uniform4f(u.uMisc, sweepX, sweepA, envBass.v, envTreble.v);
}
var sweepX = 0, sweepA = 0;

function drawGL(f, dt) {
  if (builtGen !== glGen) {
    try { G = buildGL(); builtGen = glGen; }
    catch (e) { if (gl.isContextLost()) return; glFailed = true; console.error('bounce: ' + e.message); return; }
  }
  var th = colTheme(f.theme), b, o, aspect = glW / glH;
  // Lacquer colours: bright enough to read as objects whatever the album cover.
  cA.set(th.accent); cB.set(th.accent2); colLift(cA, 0.24); colLift(cB, 0.24);
  lacquer(cA); lacquer(cB);
  colMix(cMetal, th.support, cGrey, 0.55); colLift(cMetal, 0.42);
  colMix(cWall, th.support, cGrey, 0.4); colLift(cWall, 0.26); colCap(cWall, 0.3);
  colMix(cSun, th.highlight, colWhite, 0.78); colScale(cSun, cSun, 0.85 + 0.3 * envLevel.v);
  colLift(colMix(cRim, th.accent2, th.contrast, 0.5), 0.2);
  cBg.set(th.bg);

  govBegin(gov);
  var s = Math.min(1, 1440 / glH) * gov.scale;
  postSamples(gov.level < 2 ? 4 : gov.level < 4 ? 2 : 0);
  postResize(Math.round(glW * s), Math.round(glH * s));

  frameRow(aspect);
  var drift = 1 - calm, wH = worldH * zoom;
  cam.target[0] = view.tx; cam.target[1] = view.ty; cam.target[2] = 0;
  camOrbit(cam, view.yaw + drift * DRIFT_YAW * Math.sin(T * 0.14), view.pitch + drift * DRIFT_PITCH * Math.sin(T * 0.19 + 1), view.dist * (1 - thump.x * 0.03));
  camUpdate(cam, aspect);
  right[0] = cam.view[0]; right[1] = cam.view[4]; right[2] = cam.view[8];

  sweepX = -13 + 26 * ((T * 0.1) % 1); sweepA = 0.12 + idle.v * 0.6;
  for (b = 0; b < N; b++) {
    o = b * 4;
    var up = y[b] > 0, sy = (1 - 0.4 * squash[b]) * (up ? 1 + 0.12 * Math.min(1, Math.abs(vy[b]) / 1.4) : 1);
    uBall[o] = KX[b]; uBall[o + 2] = BR[b]; uBall[o + 3] = sy;
    uBall[o + 1] = y[b] * wH + BR[b] * sy + (up ? 0 : kOff[b]);
    var c = b % 2 ? cA : cB;
    uCol[o] = c[0]; uCol[o + 1] = c[1]; uCol[o + 2] = c[2];
    uCol[o + 3] = Math.max(glow[b], 0.09 + idle.v * (0.08 + 0.08 * Math.sin(T * 0.9 - b * 0.55)));
    uKey[o] = kOff[b]; uKey[o + 1] = kFlash[b]; uKey[o + 2] = kAge[b]; uKey[o + 3] = kRing[b];
    var st = Math.sin(spinA[b]);
    uAxis[o] = st * Math.cos(spinB[b]); uAxis[o + 1] = Math.cos(spinA[b]); uAxis[o + 2] = st * Math.sin(spinB[b]);
    uHoop[o] = top01[b] * wH + BR[b]; uHoop[o + 1] = topLit[b] * smooth01(top01[b] * 20);
    uHoop[o + 2] = smooth01((top01[b] - 0.02) * 30);   // folds away to nothing at rest
    uTrail[o] = trail[b] * wH + BR[b];
    uTrail[o + 1] = (1 - calm) * smooth01(Math.abs(trail[b] - y[b]) * wH * 0.9) * (0.9 + 1.6 * glow[b]);
  }

  postBegin();
  gl.clearColor(cBg[0], cBg[1], cBg[2], 1); gl.clearDepth(1); gl.depthMask(true); gl.disable(gl.BLEND);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.enable(gl.CULL_FACE);
  sceneUniforms(G.ball); gl.uniform4fv(G.ball.u.uAxis, uAxis); glDraw(G.mBall, N);
  sceneUniforms(G.hoop); gl.uniform4fv(G.hoop.u.uHoop, uHoop); glDraw(G.mHoop, N);
  sceneUniforms(G.bar); glDraw(G.mBar, N);
  sceneUniforms(G.part);
  gl.uniform1f(G.part.u.uKind, 0); glDraw(G.mTube, N);
  gl.uniform1f(G.part.u.uKind, 1); glDraw(G.mPin, N * 2);
  gl.uniform1f(G.part.u.uKind, 2); glDraw(G.mRail, 2);
  sceneUniforms(G.back); gl.uniform1f(G.back.u.uSweepIdle, 1 - smooth01(envLevel.v * 3)); gl.uniformMatrix4fv(G.back.u.uInvViewProj, false, cam.invViewProj); glDrawFullscreen();

  gl.depthMask(false); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.disable(gl.CULL_FACE);
  gl.useProgram(G.trail.prog);
  gl.uniformMatrix4fv(G.trail.u.uVP, false, cam.viewProj); gl.uniform4fv(G.trail.u.uBall, uBall); gl.uniform4fv(G.trail.u.uCol, uCol);
  gl.uniform4fv(G.trail.u.uTrail, uTrail); gl.uniform3fv(G.trail.u.uRight, right);
  gl.bindVertexArray(glEmptyVao()); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, N);
  gl.useProgram(G.dust.prog);
  gl.uniformMatrix4fv(G.dust.u.uVP, false, cam.viewProj); gl.uniform3fv(G.dust.u.uTint, th.highlight);
  gl.uniform4f(G.dust.u.uD, T % 3600, reduced ? 0 : kick.pulse, envLevel.v, post.scene.h / (2 * Math.tan(cam.fov / 2)));
  gl.uniform1f(G.dust.u.uH, worldH * APEX + 4);
  gl.drawArrays(gl.POINTS, 0, gov.level < 2 ? 260 : 120);
  if (glH >= 160) {
    gl.useProgram(G.spark.prog);
    gl.uniformMatrix4fv(G.spark.u.uVP, false, cam.viewProj); gl.uniform4fv(G.spark.u.uCol, uCol); gl.uniform3fv(G.spark.u.uCam, cam.eye);
    gl.uniform1f(G.spark.u.uPx, Math.tan(cam.fov / 2) / post.scene.h * 2);
    gl.bindVertexArray(G.sVao); gl.bindBuffer(gl.ARRAY_BUFFER, G.sBuf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, sp);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, MAXS);
  }
  gl.bindVertexArray(null);
  POST.time = T; POST.bloom = 0.6 + 0.35 * envLevel.v; POST.exposure = 1.0 + 0.12 * envLevel.v;
  postEnd(POST);
  govEnd(gov, dt);
}

// ── Canvas 2D fallback: the same simulation, drawn as layered flat shapes ───
function disc(ctx, x, yy, rx, ry) { ctx.beginPath(); ctx.ellipse(x, yy, rx, ry, 0, 0, 6.2832); ctx.fill(); }
var css1 = '', css2 = '';
function cssOf(c) {
  var s = 'rgb(';
  for (var i = 0; i < 3; i++) s += Math.round(255 * Math.pow(clamp01(c[i]), 1 / 2.2)) + (i < 2 ? ',' : ')');
  return s;
}
function draw2d(f, dt) {
  var ctx = fallbackCtx(f); if (!ctx) return;
  var w = f.size.width, h = f.size.height; if (!(w > 0 && h > 0)) return;
  var b, x, k;
  colTheme(f.theme);
  if (colT.changed || !css1) {   // the same lift as the 3D view, so a dark cover still gives visible balls
    cA.set(colT.accent); cB.set(colT.accent2); css1 = cssOf(colLift(cA, 0.24)); css2 = cssOf(colLift(cB, 0.24));
  }
  var a1 = css1, a2 = css2;
  var u = w / 17, floor = h * 0.76, H = Math.max(1, (floor - u) * 0.94 / APEX) * zoom, deep = Math.min(h * 0.16, u * 1.3);
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1; ctx.fillStyle = '#07080c'; ctx.fillRect(0, 0, w, h);
  // ribbed wall
  for (k = 0; k < 34; k++) { ctx.globalAlpha = 0.05; ctx.fillStyle = k % 2 ? a1 : a2; ctx.fillRect(k * w / 34, 0, w / 34 * 0.55, h); }
  ctx.globalAlpha = 0.55; ctx.fillStyle = '#07080c'; ctx.fillRect(0, floor + deep * 0.4, w, h);
  for (b = 0; b < N; b++) {
    x = w / 2 + KX[b] * u;
    var c = b % 2 ? a1 : a2, hw = KW[b] * u, r = BR[b] * u, dip = kOff[b] * u, len = deep * KL[b] / KL[0];
    var sy = 1 - 0.4 * squash[b], sx = 1 / Math.sqrt(sy), by = floor - y[b] * H - r * sy - (y[b] > 0 ? 0 : dip), hgt = Math.min(1, y[b] * 2);
    // resonator, bar, end face
    ctx.globalAlpha = 0.16; ctx.fillStyle = '#c8ccd8'; ctx.fillRect(x - hw * 0.8, floor + len, hw * 1.6, TL[b] * u * 0.5);
    ctx.globalAlpha = 0.5; ctx.fillRect(x - hw, floor - len * 0.55 - dip, hw * 2, len * 1.4);
    ctx.globalAlpha = 0.25; ctx.fillStyle = '#ffffff'; ctx.fillRect(x - hw, floor - len * 0.55 - dip, hw * 0.3, len * 1.4);
    ctx.globalAlpha = 0.45; ctx.fillStyle = '#07080c'; ctx.fillRect(x - hw, floor + len * 0.85 - dip, hw * 2, u * 0.2);
    ctx.globalAlpha = 0.5 - hgt * 0.35; ctx.fillStyle = '#000000'; disc(ctx, x, floor - dip, r * (0.9 + hgt * 0.7), r * 0.3);
    ctx.globalCompositeOperation = 'lighter'; ctx.fillStyle = c;
    ctx.globalAlpha = Math.min(1, 0.2 + glow[b] * 0.4 + kFlash[b] * 0.6); ctx.fillRect(x - Math.max(1, u * 0.03), floor - len * 0.55 - dip, Math.max(2, u * 0.06), len * 1.4);
    ctx.globalAlpha = 0.4 * kFlash[b]; ctx.fillRect(x - hw, floor - len * 0.55 - dip, hw * 2, len * 1.4);
    ctx.globalAlpha = 0.018 + glow[b] * 0.035;
    for (k = 1; k < 9; k++) disc(ctx, x, by, r * (1 + k * 0.11), r * (1 + k * 0.11));
    if (top01[b] > 0.03) {   // the hoop near the last peak
      ctx.globalAlpha = 0.35 + 0.65 * topLit[b]; ctx.strokeStyle = c; ctx.lineWidth = Math.max(1, u * 0.04);
      ctx.beginPath(); ctx.ellipse(x, floor - top01[b] * H - r, r * 1.4, r * 0.34, 0, 0, 6.2832); ctx.stroke();
    }
    var ty = floor - trail[b] * H - r;
    for (k = 1; k < 5; k++) { ctx.globalAlpha = 0.16 * (1 - k / 5) * (1 - calm); disc(ctx, x, by + (ty - by) * k / 4, r * (1 - k * 0.12), r * (1 - k * 0.12)); }
    ctx.globalCompositeOperation = 'source-over';
    // ball: dark edge, body, lit side, window highlight
    ctx.globalAlpha = 1; disc(ctx, x, by, r * sx, r * sy);
    ctx.globalAlpha = 0.34; ctx.fillStyle = '#05060a'; disc(ctx, x, by, r * sx, r * sy);
    ctx.fillStyle = c; ctx.globalAlpha = 0.55; disc(ctx, x - r * 0.08, by - r * 0.1, r * sx * 0.86, r * sy * 0.84);
    ctx.fillStyle = '#ffffff'; ctx.globalAlpha = 0.12 + glow[b] * 0.15; disc(ctx, x - r * 0.18, by - r * 0.24, r * sx * 0.58, r * sy * 0.54);
    ctx.globalAlpha = 0.75; disc(ctx, x - r * 0.32, by - r * 0.44, r * 0.2, r * 0.11);
  }
  ctx.globalCompositeOperation = 'lighter';
  for (k = 0; k < MAXS; k++) {
    var q = k * 8; if (sp[q + 6] <= 0) continue;
    ctx.globalAlpha = Math.min(1, sp[q + 6] * 2.5); ctx.fillStyle = sp[q + 7] % 2 ? a1 : a2;
    ctx.fillRect(w / 2 + sp[q] * u - 1, floor - sp[q + 1] * u + sp[q + 2] * u * 0.3 - 1, 2, 3);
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
