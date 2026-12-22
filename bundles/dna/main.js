// Double helix 2.0: a glass molecular model turning in dim fluid.
// 26 rungs, one frequency bin each. Bass stretches the twist, every kick sends
// a wave of light down both backbones, and a hard kick unzips the strand.
// All motion is computed in the vertex shader from a handful of uniforms.
// The kit blocks (docs/viz-kit/kit.js) keep their marker lines; KIT:post has
// four small additions for depth of field, marked by "lens" / "DNA".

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
  'uniform sampler2D uLens;',   // DNA: the out-of-focus half-resolution picture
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
  '  vec4 soft = texture(uLens, vUv);',
  '  c = mix(c, soft.rgb, smoothstep(0.10, 0.42, soft.a));',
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
  lensDraw(P.lens);                          // DNA: depth of field, see FS_LENS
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
  gl.uniform1i(post.fin.u.uLens, 2);
  glBindTex(2, lens.pre.tex);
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

//// KIT:mesh
function meshMake(P, N, U, I) {
  return {
    pos: new Float32Array(P), nrm: new Float32Array(N), uv: U ? new Float32Array(U) : null,
    idx: I ? (P.length / 3 > 65535 ? new Uint32Array(I) : new Uint16Array(I)) : null, bary: null
  };
}
function meshUVSphere(r, segs, rings) {
  var P = [], N = [], U = [], I = [];
  for (var i = 0; i <= rings; i++) {
    var th = i / rings * Math.PI, st = Math.sin(th), ct = Math.cos(th);
    for (var j = 0; j <= segs; j++) {
      var ph = j / segs * Math.PI * 2, x = st * Math.cos(ph), z = st * Math.sin(ph);
      P.push(x * r, ct * r, z * r); N.push(x, ct, z); U.push(j / segs, i / rings);
    }
  }
  for (var a = 0; a < rings; a++) for (var b = 0; b < segs; b++) {
    var p = a * (segs + 1) + b, q = p + segs + 1;
    I.push(p, p + 1, q, p + 1, q + 1, q);
  }
  return meshMake(P, N, U, I);
}
//// /KIT:mesh

// ---------------------------------------------------------------------------
// Audio and motion state, shared by the WebGL scene and the 2D fallback.
var bass = envNew(0.045, 0.32), mid = envNew(0.08, 0.4), treble = envNew(0.035, 0.2), level = envNew(0.15, 0.6);
var kick = beatNew(0.26), snare = beatNew(0.27), hat = beatNew(0.15);
var bins26 = new Float32Array(26), glow26 = new Float32Array(26), wave26 = new Float32Array(26);
var S = { time: 0, rot: 0.35, unwind: 0, opening: 0, charge: 1, size: 1, front: 0.2, pulse: 0, glint: 0, glintSeed: 0, snare: 0, push: 0, reduced: false };
// Up to three light waves run along the strand at once, one per kick.
var kickPos = new Float32Array([9, 9, 9]), kickAmp = new Float32Array(3), kickNext = 0;
var empty = {};

function stepAudio(f, dt) {
  var b = f.bands || empty, o = f.onset || empty, i;
  S.reduced = !!f.reducedMotion;
  envStep(bass, b.bass || 0, dt); envStep(mid, b.mid || 0, dt);
  envStep(treble, b.treble || 0, dt); envStep(level, f.level || 0, dt);
  beatStep(kick, o.kick || 0, dt, 0.3); beatStep(snare, o.snare || 0, dt, 0.25); beatStep(hat, o.hat || 0, dt, 0.13);

  // A full unzip needs a few seconds of rest first, so a drop tears the ladder
  // open while a steady hard beat only loosens it on every hit.
  S.charge = Math.min(1, S.charge + dt / 5);
  if (o.kick > 0.65) {                             // a hard kick unzips the strand
    if (S.unwind < 0.1) {
      S.front = 0.2;                               // starting at the near end
      S.size = 0.35 + 0.65 * S.charge; S.charge = 0;
    }
    S.unwind = Math.max(S.unwind, Math.min(1, 0.3 + o.kick));
  }
  if (kick.hit) {
    kickPos[kickNext] = -0.06;
    kickAmp[kickNext] = Math.min(1, 0.35 + kick.strength) * (S.reduced ? 0.35 : 1);
    kickNext = (kickNext + 1) % 3;
  }
  for (i = 0; i < 3; i++) {
    kickPos[i] = Math.min(9, kickPos[i] + dt * (S.reduced ? 0.6 : 1.25));
    kickAmp[i] *= Math.exp(-dt / 0.75);
  }
  S.unwind = Math.max(0, S.unwind - dt * 1.4);
  S.front = Math.min(0.8, S.front + dt * 0.55);
  var open = Math.min(S.reduced ? 0.25 : 1, smooth01(Math.min(1, S.unwind * 1.35)) * S.size);
  S.opening += (open - S.opening) * expK(dt, open > S.opening ? 0.07 : 0.22);
  S.pulse += (kick.pulse - S.pulse) * expK(dt, S.reduced ? 0.5 : 0.03);
  S.snare += (snare.pulse - S.snare) * expK(dt, S.reduced ? 0.5 : 0.03);
  S.push += (snare.pulse - S.push) * expK(dt, 0.16);
  S.glint += (hat.pulse - S.glint) * expK(dt, S.reduced ? 0.5 : 0.02);
  if (hat.hit) S.glintSeed = (S.glintSeed + 1) % 512;

  var raw = viz.bins(26), ka = expK(dt, 0.025), kr = expK(dt, 0.30), kw = expK(dt, 0.15), w = f.waveform, mean = 0;
  for (i = 0; i < 26; i++) {
    var x = raw[i] || 0; if (!(x === x)) x = 0;
    bins26[i] += (x - bins26[i]) * (x > bins26[i] ? ka : kr);
    mean += bins26[i] / 26;
    var v = w && w.length ? ((w[Math.min(w.length - 1, Math.floor(i * w.length / 26))] || 128) - 128) / 128 : 0;
    wave26[i] += (v - wave26[i]) * kw;
  }
  // Glow is contrast-stretched against the average, so in a loud passage the
  // notes that are really playing still stand out from their neighbours.
  for (i = 0; i < 26; i++) {
    var g = clamp01(bins26[i] * 1.4 - mean * 0.7);
    glow26[i] = Math.pow(g, 1.4) * 1.35;
  }
  S.time += dt;
  S.rot += dt * (S.reduced ? 0.22 : 0.8 + level.v * 2.2);
}

// ---------------------------------------------------------------------------
// Models. Every mesh is static and lives in a local frame; the vertex shader
// bends it onto the helix. Attribute 3 carries (material, edge, heart).
// Base local frame: x runs from the middle of the pair out to the backbone
// (0 .. BASE_LEN), y lies in the base plane, z is its thickness.
var BASE_LEN = 1.62, MAT_PANE = 0, MAT_BOND = 1, MAT_ATOM = 2, MAT_STICK = 3;

function partNewMesh() { return { P: [], N: [], M: [], I: [] }; }
function partVert(o, x, y, z, nx, ny, nz, mat, edge, heart) {
  o.P.push(x, y, z); o.N.push(nx, ny, nz); o.M.push(mat, edge, heart);
  return o.P.length / 3 - 1;
}
function partSphere(o, x, y, z, r, mat, segs, rings) {
  var m = meshUVSphere(1, segs, rings), at = o.P.length / 3, i;
  for (i = 0; i < m.pos.length; i += 3) partVert(o, x + m.pos[i] * r, y + m.pos[i + 1] * r, z + m.pos[i + 2] * r, m.nrm[i], m.nrm[i + 1], m.nrm[i + 2], mat, 1, 0);
  for (i = 0; i < m.idx.length; i++) o.I.push(at + m.idx[i]);
}
function partRod(o, x0, y0, x1, y1, r, mat, sides) {
  var dx = x1 - x0, dy = y1 - y0, l = Math.hypot(dx, dy) || 1, px = -dy / l, py = dx / l, at = o.P.length / 3;
  for (var e = 0; e < 2; e++) for (var j = 0; j <= sides; j++) {
    var a = j / sides * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
    partVert(o, (e ? x1 : x0) + px * c * r, (e ? y1 : y0) + py * c * r, s * r, px * c, py * c, s, mat, 1, 0);
  }
  for (j = 0; j < sides; j++) { var p = at + j, q = p + sides + 1; o.I.push(p, q, p + 1, p + 1, q, q + 1); }
}
// One ring of the base: a bevelled glass pane, a bond along every side and an
// atom on every corner. `skip` leaves out the side it shares with its neighbour.
function partRing(o, corners, skip, t) {
  var n = corners.length, cx = 0, cy = 0, i, s;
  for (i = 0; i < n; i++) { cx += corners[i][0] / n; cy += corners[i][1] / n; }
  for (i = 0; i < n; i++) {
    var a = corners[i], b = corners[(i + 1) % n];
    for (s = -1; s <= 1; s += 2) {
      var c0 = partVert(o, cx, cy, s * t * 1.5, 0, 0, s, MAT_PANE, 1, 1);
      var ea = partVert(o, a[0], a[1], s * t * 0.55, (a[0] - cx) * 0.9, (a[1] - cy) * 0.9, s, MAT_PANE, 0, 0);
      var eb = partVert(o, b[0], b[1], s * t * 0.55, (b[0] - cx) * 0.9, (b[1] - cy) * 0.9, s, MAT_PANE, 0, 0);
      o.I.push(c0, ea, eb);
    }
    if (i !== skip) {
      partRod(o, a[0], a[1], b[0], b[1], 0.042, MAT_BOND, 7);
      partSphere(o, a[0], a[1], 0, 0.078, MAT_ATOM, 10, 6);
    }
  }
}
function ringCorners(cx, cy, r, n, turn) {
  var c = [];
  for (var i = 0; i < n; i++) { var a = turn + i / n * Math.PI * 2; c.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]); }
  return c;
}
function partFinish(o) { var m = meshMake(o.P, o.N, null, o.I); m.bary = new Float32Array(o.M); return m; }
// The sugar that ties a base to its backbone: a small five-sided ring on a stick.
function partSugar(o, from) {
  partRod(o, from, 0, 1.24, 0, 0.05, MAT_STICK, 8);
  var c = ringCorners(1.40, 0, 0.17, 5, Math.PI);
  for (var i = 0; i < 5; i++) {
    var a = c[i], b = c[(i + 1) % 5];
    partRod(o, a[0], a[1], b[0], b[1], 0.045, MAT_STICK, 7);
    partSphere(o, a[0], a[1], 0, 0.065, MAT_STICK, 8, 6);
  }
  partRod(o, 1.55, 0, BASE_LEN, 0, 0.05, MAT_STICK, 8);
}
// The large base reaches past the middle; the small one leaves it room.
function meshLargeBase() {
  var o = partNewMesh(), r = 0.36, cx = 0.21;
  var hex = ringCorners(cx, 0, r, 6, 0.5236);           // flat side facing the backbone
  partRing(o, hex, 5, 0.05);
  var x = cx + r * 0.866, h = r * 0.5;                   // the five-ring shares that side
  partRing(o, [[x, h], [x, -h], [x + 0.32, -0.285], [x + 0.53, 0], [x + 0.32, 0.285]], -1, 0.05);
  partRod(o, cx - r * 0.866, h, cx - r * 0.866 - 0.13, h + 0.09, 0.032, MAT_BOND, 6);
  partSphere(o, cx - r * 0.866 - 0.13, h + 0.09, 0, 0.06, MAT_ATOM, 8, 6);
  partSugar(o, x + 0.53);
  return partFinish(o);
}
function meshSmallBase() {
  var o = partNewMesh(), r = 0.36, cx = 0.66;
  partRing(o, ringCorners(cx, 0, r, 6, 0), -1, 0.05);
  partRod(o, cx - r * 0.5, r * 0.866, cx - r * 0.5 - 0.09, r * 0.866 + 0.13, 0.032, MAT_BOND, 6);
  partSphere(o, cx - r * 0.5 - 0.09, r * 0.866 + 0.13, 0, 0.06, MAT_ATOM, 8, 6);
  partSugar(o, cx + r);
  return partFinish(o);
}
// Distant strands only need the idea of a rung.
function meshPlainRung() {
  var o = partNewMesh();
  partRod(o, 0.04, 0, BASE_LEN, 0, 0.12, MAT_BOND, 6);
  return partFinish(o);
}
// Tube in parameter space: x = distance along the strand, yz = the unit circle.
function meshParamTube(segs, sides) {
  var P = [], N = [], I = [];
  for (var i = 0; i <= segs; i++) for (var j = 0; j <= sides; j++) {
    var a = j / sides * Math.PI * 2; P.push(i / segs, Math.cos(a), Math.sin(a)); N.push(0, Math.cos(a), Math.sin(a));
  }
  for (i = 0; i < segs; i++) for (j = 0; j < sides; j++) { var p = i * (sides + 1) + j, q = p + sides + 1; I.push(p, q, p + 1, p + 1, q, q + 1); }
  return meshMake(P, N, null, I);
}

// 26 rungs carry the music. EXT more continue past each end of the frame, so
// the strand never shows a cut end.
var EXT = 9, RUNGS = 26 + EXT * 2;

var GLSL_STRAND = `
precision highp float;
uniform mat4 uVP;
uniform float uBins[26], uGlow[26], uWave[26];
uniform vec3 uKickPos, uKickAmp;
uniform vec4 uShape;   // rotation, bass, opening, opening centre
uniform vec4 uMusic;   // mid, kick pulse, snare, hat
uniform vec4 uLayout;  // length of the 26 rungs, radius, roll, yaw
uniform vec4 uPlace;   // offset xyz, detail (1 = the hero strand, 0 = far away)
uniform vec4 uLens;    // focus depth, sharp range, 1 / falloff, time
uniform vec3 uEyeV, uFwd;
const float GROOVE = 2.55;  // the two backbones are not opposite: wide and narrow grooves
float pick(float a, float b, float t){ return mix(a, b, t * t * (3. - 2. * t)); }
float note(float q){ float v = clamp(q * 25., 0., 25.); int i = int(v); return pick(uBins[i], uBins[min(25, i + 1)], fract(v)); }
float glowAt(float q){ float v = clamp(q * 25., 0., 25.); int i = int(v); return pick(uGlow[i], uGlow[min(25, i + 1)], fract(v)); }
float waveAt(float q){ float v = clamp(q * 25., 0., 25.); int i = int(v); return pick(uWave[i], uWave[min(25, i + 1)], fract(v)); }
float kickAt(float q){ vec3 d = (vec3(q) - uKickPos) / .062; return dot(exp(-d * d), uKickAmp); }
float opened(float q){
  float d = (q - uShape.w) / .27;
  return uShape.z * exp(-d * d) * .82 + kickAt(q) * .20;
}
vec3 axisAt(float q){
  float t = uLens.w;
  return vec3((q - .5) * uLayout.x,
    sin(q * 5.1 + t * .31) * .12 + waveAt(q) * .05,
    cos(q * 4.3 - t * .23) * .12);
}
float phaseAt(float q){ return (q - .5) * 6.2831853 * (2.45 - uShape.y * .75) * (1. - uShape.z * .55) + uShape.x; }
float radiusAt(float q){ return uLayout.y * (1. + .15 * note(q) + .08 * uShape.y); }
vec3 backbone(float q, float side){
  float a = phaseAt(q) + side * GROOVE, r = radiusAt(q) + opened(q) * 1.05;
  return axisAt(q) + vec3(0., sin(a), cos(a)) * r;
}
vec3 orient(vec3 p){
  float cy = cos(uLayout.w), sy = sin(uLayout.w); p = vec3(cy * p.x + sy * p.z, p.y, -sy * p.x + cy * p.z);
  float cr = cos(uLayout.z), sr = sin(uLayout.z); return vec3(cr * p.x - sr * p.y, sr * p.x + cr * p.y, p.z);
}
float hash(float x){ return fract(sin(x * 12.9898 + 4.137) * 43758.5453); }
float cocAt(vec3 w){
  float d = dot(w - uEyeV, uFwd) - uLens.x;
  return clamp(sign(d) * max(abs(d) - uLens.y, 0.) * uLens.z, -1., 1.);
}
`;

var VS_DNA = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
layout(location=3) in vec3 aMat;
uniform int uKind;     // 0 backbone, 1 phosphates, 3 large base, 4 small base, 5 bond dots
uniform vec2 uRun;     // first rung, rungs along the tube
out vec3 vP, vN, vIn, vMat;
flat out vec4 vId;     // side, pair type, rung parameter, random
out vec4 vE;           // rung glow, kick wave, parameter, defocus
` + GLSL_STRAND + `
void main(){
  float id = float(gl_InstanceID), q, side = 0., type = 0., rnd = 0.; vec3 P, N; vMat = vec3(0.);
  if (uKind == 0) {
    q = (uRun.x + aPos.x * uRun.y) / 25.; side = id;
    vec3 c = backbone(q, side), T = normalize(backbone(q + .002, side) - backbone(q - .002, side));
    vec3 A = normalize(c - axisAt(q)), B = normalize(cross(T, A)), U = cross(B, T);
    float w = .175 * (1. + .22 * uShape.y + .30 * kickAt(q)), h = w * .66;   // a soft ribbon, wider than deep
    P = c + B * aPos.y * w + U * aPos.z * h;
    N = normalize(B * aPos.y * h + U * aPos.z * w);
    vMat = vec3(aPos.y, aPos.z, 0.);
  } else if (uKind == 1) {
    // Phosphate: one large atom with two small ones on its outer face.
    float k = mod(id, 3.), n = floor(id / 3.); side = mod(n, 2.); float r = uRun.x + floor(n / 2.);
    q = r / 25.; rnd = hash(r * 2. + side + 90.);
    vec3 c = backbone(q, side), A = normalize(c - axisAt(q)), T = normalize(backbone(q + .004, side) - c);
    vec3 B = cross(T, A);
    float swell = 1. + note(q) * .16 + kickAt(q) * .22;
    if (k > .5) { c += (A * .17 + B * (k > 1.5 ? .22 : -.22)) * swell; }
    P = c + aPos * (k > .5 ? .115 : .235) * swell; N = aNormal; vMat = vec3(k > .5 ? 1. : 0., 0., 0.);
  } else {
    float r = uRun.x + (uKind == 5 ? floor(id / 3.) : id); q = r / 25.;
    float big = step(.5, hash(r + 40.));
    type = mod(r + 40., 2.); rnd = hash(r + 60.);
    side = uKind == 4 ? 1. - big : big;
    vec3 outer = backbone(q, side), other = backbone(q, 1. - side);
    vec3 X = normalize(outer - other), Z = normalize(axisAt(q + .004) - axisAt(q - .004)), Y = normalize(cross(Z, X)); Z = cross(X, Y);
    float half0 = radiusAt(q) * sin(GROOVE * .5), gap = opened(q);
    if (uKind == 5) {
      float k = mod(id, 3.) - 1.;
      if (type < .5 && k > .5) { gl_Position = vec4(2., 2., 2., 1.); vP = vN = vIn = vec3(0.); vE = vec4(0.); vId = vec4(0.); return; }
      vec3 m = (outer + other) * .5 - X * (.155 * (half0 / 1.62));
      float live = 1. - smoothstep(.12, .45, gap);
      P = m + Y * (k * .19 + (type < .5 ? .095 : 0.)) + aPos * (.042 + .035 * uMusic.z) * live; N = aNormal;
    } else {
      // Each base is twisted a little around its own long axis, like the real
      // thing, and flips outward when the strand unzips.
      float tilt = (hash(r + side * 31. + 7.) - .5) * .5 + (side < .5 ? .32 : -.32) + gap * (side < .5 ? 1.1 : -1.1);
      float ct = cos(tilt), st = sin(tilt);
      vec3 Y2 = Y * ct + Z * st, Z2 = Z * ct - Y * st;
      float fold = 1. - min(.34, gap * .42), sc = half0 / 1.62 * fold, thick = 1. + glowAt(q) * .35;
      P = outer - X * half0 * fold + X * aPos.x * sc + Y2 * aPos.y * 1.08 + Z2 * aPos.z * thick;
      N = normalize(X * aNormal.x + Y2 * aNormal.y + Z2 * aNormal.z);
      vMat = aMat;
    }
  }
  vec3 inward = axisAt(q) - P; float il = length(inward);
  vP = orient(P) + uPlace.xyz; vN = orient(N); vIn = orient(inward / max(il, .001));
  vId = vec4(side, type, q, rnd);
  float shimmer = .5 + .5 * sin(q * 15. - uLens.w * 1.15);
  vE = vec4(.05 + shimmer * shimmer * shimmer * .16 + glowAt(q) * 1.6, kickAt(q), q, cocAt(vP));
  gl_Position = uVP * vec4(vP, 1.);
}`;

var FS_DNA = `#version 300 es
precision highp float;
precision highp int;
in vec3 vP, vN, vIn, vMat; flat in vec4 vId; in vec4 vE;
uniform int uKind;
uniform vec3 uEye, uA, uB, uBase[4], uFluid;
uniform vec4 uMusic;   // mid, kick pulse, snare, hat
uniform vec4 uShade;   // time, treble, fog density, detail
uniform vec2 uFogZ;    // where fog starts, 1 / length
out vec4 o;
// The room the glass reflects: a big softbox upper left, a thin strip behind
// on the right, a dim floor. All tinted from the theme.
vec3 room(vec3 d, float rough){
  float up = d.y * .5 + .5;
  vec3 c = mix(uB * .05, uA * .10 + uFluid, up * up);
  vec2 k = vec2(dot(d, normalize(vec3(.80, .10, .55))), dot(d, normalize(vec3(-.35, .72, -.2))));
  float front = smoothstep(-.1, .5, dot(d, normalize(vec3(-.55, .65, .55))));
  vec2 e = vec2(.30, .24), s = vec2(.05 + rough);
  vec2 box = smoothstep(e + s, e - s, abs(k - vec2(-.28, .62)));
  c += vec3(1.) * box.x * box.y * front * 2.6 * (1. - rough);
  float strip = exp(-pow((dot(d, normalize(vec3(.75, -.12, -.45))) - .80) / (.09 + rough), 2.));
  c += mix(uB, vec3(1.), .25) * strip * 1.25;
  return c;
}
vec3 deep(vec3 c){ return c * c / max(max(c.r, c.g), max(c.b, .001)); }   // same brightness, richer colour
void main(){
  vec3 N = normalize(vN), V = normalize(uEye - vP); if (dot(N, V) < 0.) N = -N;
  vec3 L = normalize(vec3(-.5, .75, .6)), I = normalize(vIn);
  float nv = clamp(dot(N, V), 0., 1.), fr = .045 + .955 * pow(1. - nv, 5.), wrap = dot(N, L) * .5 + .5;
  vec3 R = reflect(-V, N), Tr = refract(-V, N, .72);
  int bi = int(vId.y + .5) * 2;
  vec3 pairA = uBase[bi], pairB = uBase[bi + 1], rung = deep(mix(pairA, pairB, .5)), lit;
  float E = vE.x, spine = 0.;
  vec3 strand = mix(uA, uB, vId.x), hot = mix(strand, vec3(1.), .35);
  if (uKind <= 1) {
    // Gel: light soaks through it, the edge catches the rim, and the glowing
    // rungs next door shine into it from the inside.
    float facing = dot(N, I);
    lit = strand * strand * (.02 + .34 * wrap * wrap * wrap);
    lit += strand * strand * pow(1. - nv, 2.) * .42;                          // thin edges let light through
    lit += rung * E * (.05 + .95 * pow(max(facing * .5 + .5, 0.), 3.)) * .8;
    lit += strand * strand * room(Tr, .22) * .30;
    lit += room(R, uKind == 0 ? .05 : .02) * (fr + .03) * 1.25;
    float film = .5 + .5 * cos(nv * 9. + vE.z * 20. + uShade.x * .4);
    lit += mix(uB, uA, film) * pow(1. - nv, 3.) * (.18 + uShade.y * .9);
    if (uKind == 0) {
      // A filament sealed inside the tube, magnified by the glass around it.
      spine = smoothstep(.925, .992, nv);
      float run = .5 + .5 * sin(vE.z * 46. - uShade.x * 2.2);
      lit += strand * spine * (.28 + uMusic.x * 1.5 + run * .16);
      lit += hot * spine * vE.y * 3.6;
      lit += strand * vE.y * .7;
    } else {
      float inner = pow(nv, 3.);
      lit += strand * inner * (.05 + uMusic.x * .22);
      lit += hot * inner * vE.y * 1.7;
      if (vMat.x > .5) lit *= .85;
    }
  } else if (uKind == 5) {
    lit = mix(uA, vec3(1.), .5) * (.35 + uMusic.z * 5.);
  } else {
    vec3 c = uKind == 3 ? pairA : pairB;
    float mat = vMat.x;
    vec3 heat = mix(deep(c), vec3(1.), min(.16, E * .07));
    if (mat < .5) {
      // Pane: lit from the middle, with a bright line where the bevel meets the bond.
      float edge = 1. - smoothstep(0., .22, vMat.y);
      lit = c * c * (.03 + .16 * wrap) + heat * E * (.35 + 1.25 * vMat.z * vMat.z);
      lit += heat * edge * E * .8;
      lit += room(R, .03) * (fr + .06) * 1.3 + c * c * room(Tr, .2) * .28;
    } else if (mat < 2.5) {
      lit = c * c * (.05 + .30 * wrap * wrap) + heat * E * (mat < 1.5 ? 1.9 : 1.15);
      lit += room(R, .02) * (fr + .05) * 1.4;
    } else {
      // Sugar and stick: backbone material, taking light from its own base.
      lit = strand * strand * (.04 + .32 * wrap * wrap) + c * E * .55 * (1. - smoothstep(.75, 1.5, vMat.y));
      lit += strand * E * .12;
      lit += room(R, .03) * (fr + .05) * 1.4 + strand * vE.y * .7;
    }
  }
  float fog = 1. - exp(-max(0., (-vP.z - uFogZ.x) * uFogZ.y));
  lit = mix(lit, uFluid * 1.2, fog * uShade.z);
  o = vec4(lit, vE.w);
}`;

// Star glints that jump to new atoms on every hi-hat.
var VS_GLINT = `#version 300 es
uniform vec4 uGlint;   // seed, strength, size, aspect
uniform vec3 uTint;
out vec2 vUv; out vec3 vCol;
` + GLSL_STRAND + `
void main(){
  float id = float(gl_InstanceID), a = hash(id * 3.7 + uGlint.x * 1.31), b = hash(id * 5.3 + uGlint.x * 2.17);
  float r = floor(a * 26.), side = step(.5, b), q = r / 25.;
  vec3 c = backbone(q, side); c += normalize(c - axisAt(q)) * .16;
  vec3 w = orient(c); w += normalize(uEyeV - w) * .3;
  vec2 k = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1)) * 2. - 1.;
  vUv = k; gl_Position = uVP * vec4(w, 1.);
  float s = uGlint.z * (.5 + b * .8) * uGlint.y;
  gl_Position.xy += k * s * vec2(1. / uGlint.w, 1.) * gl_Position.w;
  vCol = mix(uTint, vec3(1.), .5) * uGlint.y * (1. - .7 * abs(cocAt(w)));
}`;
var FS_GLINT = `#version 300 es
precision highp float; in vec2 vUv; in vec3 vCol; out vec4 o;
void main(){
  vec2 p = abs(vUv); float r = length(vUv);
  float star = exp(-p.x * 26.) * exp(-p.y * 4.5) + exp(-p.y * 26.) * exp(-p.x * 4.5);
  float a = (star * 1.6 + exp(-r * r * 60.) * 2.4) * smoothstep(1., .6, r);
  o = vec4(vCol * a, 0.);
}`;

var FS_FLUID = `#version 300 es
precision highp float;
in vec2 vUv; uniform vec3 uA, uB, uFluid; uniform vec4 uP; uniform vec2 uQ; out vec4 o;
float h(vec2 p){ vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
void main(){
  float asp = uP.w; vec2 p = (vUv - .5) * vec2(asp, 1.) / sqrt(max(asp, 1.));
  float t = uP.x;
  float murk = n(p * 2.3 + vec2(t * .021, -t * .013)) * .6 + n(p * 5.1 - vec2(t * .017, t * .02)) * .4;
  vec2 lamp = vec2(-.42 * sqrt(max(asp, 1.)), .62);
  vec2 d = p - lamp; float ang = atan(d.x, -d.y), len = length(d);
  float beams = n(vec2(ang * 7. + t * .035, t * .05)) * .6 + n(vec2(ang * 17. - t * .05, 3.)) * .4;
  beams = pow(smoothstep(.30, .95, beams), 1.6) * exp(-len * 1.15);
  vec3 c = uFluid * (.18 + murk * .55);
  c += uA * exp(-len * len * 1.5) * (.016 + .016 * murk);
  c += mix(uA, vec3(1.), .15) * beams * (.022 + uP.y * .11);
  vec2 e = p - vec2(.46 * sqrt(max(asp, 1.)), -.42);
  c += uB * exp(-dot(e, e) * 2.4) * (.010 + murk * .018);
  // The whole fluid lifts a little around the strand when the kick lands.
  c += mix(uA, uB, vUv.x) * exp(-dot(p, p) * 3.) * (uQ.x * .035 + uP.z * .012);
  o = vec4(c, .4);
}`;

// Motes: real points in the volume, drawn as lens discs that grow with defocus.
var VS_MOTE = `#version 300 es
precision highp float;
uniform mat4 uVP; uniform vec4 uP; uniform vec4 uSize; uniform vec3 uA, uB, uBox; uniform vec4 uLens; uniform vec3 uEyeV, uFwd;
out vec2 vUv; out vec4 vCol;
float hash(float x){ return fract(sin(x * 127.1 + 31.7) * 43758.5453); }
void main(){
  float id = float(gl_InstanceID), d = hash(id + 14.);
  vec3 p = vec3(hash(id), hash(id + 211.), hash(id + 421.)) - .5;
  p.y = fract(p.y + .5 + uP.x * (.004 + .006 * d)) - .5;
  p *= uBox;
  p += vec3(sin(uP.x * .21 + id), cos(uP.x * .17 + id * 1.7), sin(uP.x * .13 + id * .7)) * .22;
  p += normalize(p + vec3(0., .001, 0.)) * uP.z * (.5 + d) * .55;      // the snare pushes them outward
  vec4 c = uVP * vec4(p, 1.);
  float depth = dot(p - uEyeV, uFwd);
  float blur = min(1., max(abs(depth - uLens.x) - uLens.y, 0.) * uLens.z * .8);
  float near = smoothstep(1.5, 4., depth);
  float r = (mix(.55, 1.5, d * d) + blur * 13.) * uSize.z;
  vec2 k = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1)) * 2. - 1.;
  vUv = k; gl_Position = c; gl_Position.xy += k * r / uSize.xy * 2. * c.w;
  float tw = .6 + .4 * sin(uP.x * (1. + d * 2.) + id);
  float light = (.35 + uP.y * 2.2 + uP.z * .8) * tw * near;
  vCol = vec4(mix(mix(uA, uB, hash(id + 8.)), vec3(1.), .25) * light * mix(.75, .016, sqrt(blur)), blur);
}`;
var FS_MOTE = `#version 300 es
precision highp float; in vec2 vUv; in vec4 vCol; out vec4 o;
void main(){
  float r = length(vUv);
  float disc = smoothstep(1., .82, r) * (.65 + .55 * smoothstep(.55, .92, r));   // a lens disc has a brighter rim
  float dot_ = exp(-r * r * 5.) * smoothstep(1., .7, r);
  o = vec4(vCol.rgb * mix(dot_, disc, smoothstep(.05, .35, vCol.a)), 0.);
}`;

// Depth of field. The scene's alpha holds signed defocus: below 0 is nearer
// than the focus, above 0 is farther. Half resolution, golden-angle disc.
var FS_LENS = `#version 300 es
precision highp float;
uniform sampler2D uTex; uniform vec4 uP;   // texel x, texel y, radius in texels, taps
in vec2 vUv; out vec4 o;
void main(){
  vec4 c = texture(uTex, vUv);
  float me = abs(c.a), wsum = .6, near = 0.; vec3 sum = min(c.rgb, vec3(12.)) * .6;
  float n = uP.w;
  for (int i = 0; i < 28; i++) {
    float fi = float(i); if (fi >= n) break;
    float r = sqrt((fi + .5) / n), a = fi * 2.39996;
    vec4 s = texture(uTex, vUv + vec2(cos(a), sin(a)) * r * uP.z * uP.xy);
    float reach = s.a > c.a + .06 ? min(abs(s.a), me) : abs(s.a);
    float w = smoothstep(-.12, .10, reach - r);
    sum += min(s.rgb, vec3(12.)) * w; wsum += w;
    near += (s.a < c.a - .06) ? w : 0.;
  }
  o = vec4(sum / wsum, max(me, min(1., near / n * 2.5)));
}`;

// Averages a 2x2 or 4x4 block: once before the disc blur, so it never sees a
// single bright pixel, and once after, to close the gaps between its samples.
var FS_SOFTEN = `#version 300 es
precision highp float;
uniform sampler2D uTex; uniform vec4 uP; in vec2 vUv; out vec4 o;
void main(){
  vec2 d = uP.xy * uP.z;
  o = (texture(uTex, vUv + d) + texture(uTex, vUv - d) + texture(uTex, vUv + vec2(d.x, -d.y)) + texture(uTex, vUv + vec2(-d.x, d.y))) * .25;
  if (uP.w > .5) { vec2 e = d * 1.8; o = o * .5 + (texture(uTex, vUv + vec2(e.x, 0.)) + texture(uTex, vUv - vec2(e.x, 0.)) + texture(uTex, vUv + vec2(0., e.y)) + texture(uTex, vUv - vec2(0., e.y))) * .125; }
}`;

var lens = { rt: null, pre: null, prog: null, soften: null };
var LENS_TAPS = [26, 20, 16, 12, 10];
function lensDraw(radius) {
  var s = post.scene;
  rtResize(lens.rt, s.w >> 1, s.h >> 1); rtResize(lens.pre, s.w >> 1, s.h >> 1);
  gl.useProgram(lens.soften.prog); gl.uniform1i(lens.soften.u.uTex, 0);
  rtBind(lens.pre); glBindTex(0, s.tex);
  gl.uniform4f(lens.soften.u.uP, 1 / s.w, 1 / s.h, 0.75, 0); glDrawFullscreen();
  gl.useProgram(lens.prog.prog); rtBind(lens.rt); glBindTex(0, lens.pre.tex);
  gl.uniform1i(lens.prog.u.uTex, 0);
  gl.uniform4f(lens.prog.u.uP, 1 / s.w, 1 / s.h, radius, LENS_TAPS[gov.level]);
  glDrawFullscreen();
  gl.useProgram(lens.soften.prog); rtBind(lens.pre); glBindTex(0, lens.rt.tex);
  gl.uniform4f(lens.soften.u.uP, 1 / lens.rt.w, 1 / lens.rt.h, 0.8, 1); glDrawFullscreen();
}

// Four base colours in two complementary pairs, from whatever the album gives.
var strandA = new Float32Array(3), strandB = new Float32Array(3), baseCol = new Float32Array(12), fluid = new Float32Array(3), cTmp = new Float32Array(3), baseTmp = [new Float32Array(3), new Float32Array(3), new Float32Array(3), new Float32Array(3)];
function hueTurn(o, a, ang) {                  // rotate around the grey axis, keep it positive
  var c = Math.cos(ang), s = Math.sin(ang) * 0.57735, k = (1 - c) / 3, r = a[0], g = a[1], b = a[2], l = colLuma(a);
  o[0] = Math.max(0, r * (c + k) + g * (k - s) + b * (k + s));
  o[1] = Math.max(0, r * (k + s) + g * (c + k) + b * (k - s));
  o[2] = Math.max(0, r * (k - s) + g * (k + s) + b * (c + k));
  var l2 = colLuma(o); if (l2 > 1e-4) colScale(o, o, l / l2);
  return o;
}
function colDist(a, b) {
  var la = Math.max(a[0], a[1], a[2], 1e-3), lb = Math.max(b[0], b[1], b[2], 1e-3);
  return Math.abs(a[0] / la - b[0] / lb) + Math.abs(a[1] / la - b[1] / lb) + Math.abs(a[2] / la - b[2] / lb);
}
function buildColours() {
  var t = baseTmp, i;
  t[0].set(colT.accent); t[1].set(colT.accent2);
  // Third colour: halfway between the two main ones. When those cancel out to
  // grey, or are nearly the same, borrow from the rest of the album palette.
  colMix(t[2], colT.accent, colT.accent2, 0.5);
  var hi = Math.max(t[2][0], t[2][1], t[2][2]), lo = Math.min(t[2][0], t[2][1], t[2][2]);
  if (hi - lo < hi * 0.4 || colDist(t[0], t[1]) < 0.35) {
    var aHi = Math.max(t[0][0], t[0][1], t[0][2]), aLo = Math.min(t[0][0], t[0][1], t[0][2]);
    t[2].set(colT.support);
    if (aHi - aLo > aHi * 0.6 || colDist(t[2], t[0]) < 0.35 || colDist(t[2], t[1]) < 0.35) {
      hueTurn(t[2], colT.accent, 0.95); hueTurn(cTmp, colT.accent, -0.95);
      if (colDist(cTmp, colT.accent2) < colDist(t[2], colT.accent2)) t[2].set(cTmp);
    }
  } else colSat(t[2], t[2], 1.35);
  // Fourth: the second colour, turned toward the third.
  hueTurn(t[3], colT.accent2, 0.6); hueTurn(cTmp, colT.accent2, -0.6);
  if (colDist(cTmp, t[2]) < colDist(t[3], t[2])) t[3].set(cTmp);
  for (i = 0; i < 4; i++) {
    colSat(t[i], t[i], 1.3);
    colLift(t[i], i > 1 ? 0.2 : 0.16);
    var m = Math.max(t[i][0], t[i][1], t[i][2]); if (m > 0.95) colScale(t[i], t[i], 0.95 / m);
    if (colDist(colT.accent, colWhite) < 0.25) colScale(t[i], t[i], i === 1 ? 0.55 : i === 2 ? 1.25 : i === 3 ? 0.38 : 1);
    baseCol.set(t[i], i * 3);
  }
  colLift(colMix(strandA, colT.accent, colT.accent, 0), 0.22); colLift(colMix(strandB, colT.accent2, colT.accent2, 0), 0.22);
  colMix(cTmp, colT.accent, colT.accent2, 0.4); colSat(cTmp, cTmp, 1.25);
  colScale(fluid, cTmp, 0.022 / Math.max(0.05, colLuma(cTmp)) * 0.5);
}

var cam = camNew(30, 0.3, 120), gov = govNew({ budgetMs: 8 }), G = null, builtGen = -1, glFailed = false;
var POST = { exposure: 1.15, bloom: 0.8, threshold: 0.9, knee: 0.5, radius: 1.1, vignette: 0.42, grain: 0.022, aberration: 0.006, saturation: 1.08, time: 0 };
var fwd = new Float32Array(3);

function buildGL() {
  postInit({ samples: 4, levels: 5 });
  lens.rt = rtNew({ hdr: true }); lens.pre = rtNew({ hdr: true });
  lens.soften = glProgram(GLSL_FULLSCREEN_VS, FS_SOFTEN, 'dna soften');
  lens.prog = glProgram(GLSL_FULLSCREEN_VS, FS_LENS, 'dna lens');
  return {
    dna: glProgram(VS_DNA, FS_DNA, 'dna strand'), bg: glProgram(GLSL_FULLSCREEN_VS, FS_FLUID, 'dna fluid'),
    mote: glProgram(VS_MOTE, FS_MOTE, 'dna motes'), glint: glProgram(VS_GLINT, FS_GLINT, 'dna glints'),
    tube: glMesh(meshParamTube(560, 14)), tubeFar: glMesh(meshParamTube(160, 6)),
    ball: glMesh(meshUVSphere(1, 22, 14)), ballLow: glMesh(meshUVSphere(1, 10, 6)),
    large: glMesh(meshLargeBase()), small: glMesh(meshSmallBase()), plain: glMesh(meshPlainRung())
  };
}
function strandUniforms(u, L) {
  gl.uniformMatrix4fv(u.uVP, false, cam.viewProj);
  gl.uniform3fv(u.uEyeV, cam.eye); gl.uniform3fv(u.uFwd, fwd);
  gl.uniform1fv(u.uBins, bins26); gl.uniform1fv(u.uGlow, glow26); gl.uniform1fv(u.uWave, wave26);
  gl.uniform3fv(u.uKickPos, kickPos); gl.uniform3fv(u.uKickAmp, kickAmp);
  gl.uniform4f(u.uShape, S.rot, bass.v, S.opening, S.front);
  gl.uniform4f(u.uMusic, mid.v, S.pulse, S.snare, S.glint);
  gl.uniform4f(u.uLayout, L.span, L.rad, L.roll, L.yaw);
  gl.uniform4f(u.uPlace, 0, 0, 0, 1);
  gl.uniform4f(u.uLens, L.focus, L.sharp, L.soft, S.time);
}
var L = { span: 15, rad: 1.7, roll: 0, yaw: 0, focus: 0, sharp: 0, soft: 0 };
var QN = [900, 700, 520, 380, 260];

function drawGL(f, dt) {
  if (builtGen !== glGen) {
    try { G = buildGL(); builtGen = glGen; colT.k0 = ''; } catch (e) { if (gl.isContextLost()) return; glFailed = true; console.error('dna: ' + e.message); return; }
  }
  colTheme(f.theme); if (colT.changed) buildColours();
  govBegin(gov);
  var scale = Math.min(1, 1440 / glH) * gov.scale;
  postSamples(gov.level > 2 ? 0 : gov.level > 1 ? 2 : 4);
  postResize(Math.max(1, Math.round(glW * scale)), Math.max(1, Math.round(glH * scale)));

  // Framing. wide = 1 on a 3:1 strip, 0 at 16:9; tall tiles stand the strand up.
  var aspect = glW / glH, tall = aspect < 1.15, wide = clamp01((aspect - 1.7) / 1.2);
  L.span = 14.6; L.rad = 1.7;
  L.roll = tall ? 1.36 : lerp(0.27, 0.075, wide);
  L.yaw = tall ? 0.36 : lerp(0.56, 0.30, wide);
  var dist = tall ? camFit(cam, 2.7, 7.3, aspect) : camFit(cam, lerp(7.1, 8.1, wide), 2.5, aspect);
  if (!S.reduced) dist *= 1 + 0.17 * wide * S.opening;          // step back so the open strand still fits a strip
  var sway = S.reduced ? 0 : Math.sin(S.time * 0.21) * 0.05;
  cam.target[0] = tall ? 0 : lerp(-1.0, -0.75, wide); cam.target[1] = tall ? -0.8 : -0.15; cam.target[2] = 0;
  camOrbit(cam, sway, tall ? 0 : 0.05 + sway * 0.4, dist - S.pulse * (S.reduced ? 0 : 0.18));
  camUpdate(cam, aspect);
  v3Normalize(fwd, v3Sub(fwd, cam.target, cam.eye));
  L.focus = dist - 1.7; L.sharp = 1.7; L.soft = 1 / 5.2;

  postBegin();
  gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE); gl.disable(gl.DEPTH_TEST); gl.depthMask(true); gl.clearDepth(1);
  gl.clear(gl.DEPTH_BUFFER_BIT);
  var u = G.bg.u;
  gl.useProgram(G.bg.prog);
  gl.uniform3fv(u.uA, colT.accent); gl.uniform3fv(u.uB, colT.accent2); gl.uniform3fv(u.uFluid, fluid);
  gl.uniform4f(u.uP, S.time, mid.v, level.v, aspect); gl.uniform2f(u.uQ, S.pulse, 0);
  glDrawFullscreen();

  gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
  gl.useProgram(G.dna.prog); u = G.dna.u;
  strandUniforms(u, L);
  gl.uniform3fv(u.uEye, cam.eye); gl.uniform3fv(u.uA, strandA); gl.uniform3fv(u.uB, strandB);
  gl.uniform3fv(u['uBase[0]'] || u.uBase, baseCol); gl.uniform3fv(u.uFluid, fluid);
  gl.uniform4f(u.uShade, S.time, treble.v, 0.92, 1); gl.uniform2f(u.uFogZ, 1.2, 1 / 9);
  gl.uniform2f(u.uRun, -EXT, 26 + EXT * 2 - 1);
  gl.uniform1i(u.uKind, 1); glDraw(G.ball, RUNGS * 6);
  gl.uniform1i(u.uKind, 0); glDraw(G.tube, 2);
  gl.uniform1i(u.uKind, 3); glDraw(G.large, RUNGS);
  gl.uniform1i(u.uKind, 4); glDraw(G.small, RUNGS);
  gl.uniform1i(u.uKind, 5); glDraw(G.ballLow, RUNGS * 3);

  // Two more strands far behind, always out of focus: the fluid has depth.
  for (var g = 0; g < 2; g++) {
    var far = g ? -17 : -11, up = tall ? 0 : g ? -3.3 : 3.4, across = tall ? (g ? 4.5 : -4.2) : g ? 3 : -2;
    gl.uniform4f(u.uLayout, 15, 1.5, (tall ? 1.2 : 0) + (g ? -0.42 : 0.30), g ? 0.5 : -0.45);
    gl.uniform4f(u.uPlace, across, up, far, 0);
    gl.uniform4f(u.uShape, S.rot * (g ? -0.4 : 0.55) + 2, bass.v * 0.5, 0, 0);
    gl.uniform4f(u.uShade, S.time, treble.v, 1, 0); gl.uniform2f(u.uFogZ, 1.2, g ? 1 / 6 : 1 / 5.5);
    gl.uniform1i(u.uKind, 0); glDraw(G.tubeFar, 2);
    gl.uniform1i(u.uKind, 3); glDraw(G.plain, RUNGS);
    gl.uniform1i(u.uKind, 4); glDraw(G.plain, RUNGS);
  }

  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.depthMask(false);
  gl.bindVertexArray(glEmptyVao());
  gl.useProgram(G.mote.prog); u = G.mote.u;
  gl.uniformMatrix4fv(u.uVP, false, cam.viewProj); gl.uniform3fv(u.uEyeV, cam.eye); gl.uniform3fv(u.uFwd, fwd);
  gl.uniform4f(u.uLens, L.focus, L.sharp, L.soft, S.time);
  gl.uniform4f(u.uP, S.time, treble.v, S.reduced ? 0 : S.push, 0);
  gl.uniform4f(u.uSize, post.scene.w, post.scene.h, Math.max(0.6, post.scene.h / 760), 0);
  gl.uniform3fv(u.uA, colT.accent); gl.uniform3fv(u.uB, colT.accent2);
  gl.uniform3f(u.uBox, tall ? 13 : 24, tall ? 20 : 11, 24);
  gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, QN[gov.level]);
  if (S.glint > 0.02) {
    gl.useProgram(G.glint.prog); u = G.glint.u;
    strandUniforms(u, L);
    gl.uniform4f(u.uGlint, S.glintSeed, Math.min(1, S.glint * 2.2), Math.min(0.24, 0.16 * Math.max(1, aspect * 0.5)), aspect);
    gl.uniform3fv(u.uTint, colT.accent);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, S.reduced ? 3 : 9);
  }
  gl.disable(gl.BLEND); gl.depthMask(true);

  POST.exposure = 0.78 + 0.40 * clamp01(level.v * 2.2) + 0.05 * S.pulse;
  POST.time = S.time;
  POST.lens = post.scene.h * 0.0135;
  postEnd(POST);
  govEnd(gov, dt);
}
// Fallback uses the very same audio/rotation state; fixed storage, depth passes.
var F2={x:new Float32Array(130),y:new Float32Array(130),z:new Float32Array(130)};
function draw2d(f){
 var ctx=fallbackCtx(f);if(!ctx)return;
 var w=f.size.width,h=f.size.height;if(!(w>0&&h>0))return;
 var theme=f.theme||empty,a=theme.accent||'#9cb6c8',b=theme.accent2||'#c7b3cc';
 ctx.globalAlpha=1;ctx.fillStyle='#05090e';ctx.fillRect(0,0,w,h);
 var bg=ctx.createRadialGradient(w*.45,h*.45,0,w*.5,h*.5,Math.max(w,h)*.6);
 bg.addColorStop(0,a);bg.addColorStop(1,'#05090e');ctx.globalAlpha=.08;ctx.fillStyle=bg;ctx.fillRect(0,0,w,h);
 var tall=w/h<1.1,len=(tall?h:w)*.81,amp=Math.min(tall?w*.27:h*.26,len*.18),roll=tall?-Math.PI/2-.08:-.10;
 var c=Math.cos(roll),s=Math.sin(roll);
 for(var side=0;side<2;side++)for(var i=0;i<65;i++){
  var q=i/64,ix=Math.min(25,Math.round(q*25)),phase=(q-.5)*Math.PI*(4.4-bass.v*1.4)*(1-S.opening*.58)+S.rot+side*Math.PI;
  var x=(q-.5)*len,y=Math.sin(phase)*amp*(1+bins26[ix]*.18),z=Math.cos(phase),k=side*65+i;
  F2.x[k]=w*.5+c*x-s*y;F2.y[k]=h*.5+s*x+c*y;F2.z[k]=z;
 }
 ctx.lineCap='round';ctx.lineJoin='round';
 for(var pass=0;pass<3;pass++){
  if(pass===1){
   for(var r=0;r<26;r++){
    var ix=Math.round(r/25*64),e=bins26[r],x1=F2.x[ix],y1=F2.y[ix],x2=F2.x[65+ix],y2=F2.y[65+ix];
    var gap=.025+S.opening*.18;
    for(var side=0;side<2;side++){
     ctx.strokeStyle=side?b:a;ctx.globalAlpha=.4+e*.5;ctx.lineWidth=2+amp*.022+e*2;
     ctx.shadowColor=ctx.strokeStyle;ctx.shadowBlur=(2+e*7)*(f.dpr||1);
     ctx.beginPath();ctx.moveTo(side?x2:x1,side?y2:y1);
     var t=side?.5+gap:.5-gap;ctx.lineTo(x1+(x2-x1)*t,y1+(y2-y1)*t);ctx.stroke();
    }
   }
  }else{
   for(var side=0;side<2;side++)for(var i=0;i<64;i++){
    var k=side*65+i,z=F2.z[k];if((z>=0)!==(pass===2))continue;
    ctx.strokeStyle=side?b:a;ctx.globalAlpha=.40+(z+1)*.23;ctx.lineWidth=2.5+amp*.03+(z+1)*.4;
    ctx.shadowColor=ctx.strokeStyle;ctx.shadowBlur=5*(f.dpr||1);
    ctx.beginPath();ctx.moveTo(F2.x[k],F2.y[k]);ctx.lineTo(F2.x[k+1],F2.y[k+1]);ctx.stroke();
   }
   ctx.shadowBlur=0;
   for(var side=0;side<2;side++)for(var r=0;r<26;r++){
    var k=side*65+Math.round(r/25*64),z=F2.z[k];if((z>=0)!==(pass===2))continue;
    ctx.fillStyle=side?b:a;ctx.globalAlpha=.5+(z+1)*.22;ctx.beginPath();ctx.arc(F2.x[k],F2.y[k],Math.max(2,amp*.045),0,Math.PI*2);ctx.fill();
    ctx.fillStyle='#ffffff';ctx.globalAlpha=.5;ctx.beginPath();ctx.arc(F2.x[k]-1,F2.y[k]-1,Math.max(.6,amp*.012),0,Math.PI*2);ctx.fill();
   }
  }
 }
 ctx.shadowBlur=0;ctx.globalAlpha=1;
}
viz.on('frame',function(f){
 if(!f||!f.size)return;var dt=f.dt;if(!(dt>0))dt=.016;else dt=Math.min(dt,.25);
 stepAudio(f,dt);
 if(gl&&!glFailed){if(glFrame())drawGL(f,dt);if(!glFailed)return;}
 draw2d(f);
});
