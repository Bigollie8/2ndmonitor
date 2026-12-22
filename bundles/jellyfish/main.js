// Jellyfish - a translucent animal swimming through deep water. The bell squeezes
// on the kick, nine tentacles carry the actual waveform, plankton brightens with
// the treble, and the mids set how fast it pulses at rest.
//
// WebGL2, with a Canvas 2D fallback. The "KIT" blocks are copies from
// docs/viz-kit/kit.js (bundles cannot import); the animal starts after them.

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


//// KIT:particles
// Tens of thousands of soft points in one draw call. Needs: context, program.
// STATELESS particles: each one is four random numbers (aSeed), and its
// position is a pure function of those and of uniforms you advance with dt.
// Nothing is simulated or uploaded per frame, so 50,000 cost almost nothing on
// the CPU. This covers orbits, rain, snow, star fields, sparks on a curve,
// dust: anything whose path you can write as a formula.
//   var dust = partNew(20000);
//   var prog = glProgram(GLSL_PART_VS_HEAD + myParticleGlsl + GLSL_PART_VS_MAIN, GLSL_PART_FS, 'dust');
//   myParticleGlsl must define:
//     void particle(in vec4 s, out vec3 pos, out float size, out vec4 col)
//   (size is a radius in WORLD units; col.rgb is HDR linear colour, col.a fades)
//   draw: additive blend (gl.ONE, gl.ONE), depth test on, depth WRITE off:
//     partUniforms(prog.u, cam, minPixels);  partDraw(dust, count);
// Points smaller than `minPixels` are kept at that size and dimmed instead, so
// far particles do not shimmer or vanish.
var GLSL_PART_VS_HEAD = [
  '#version 300 es',
  'precision highp float;',
  'layout(location = 0) in vec4 aSeed;',
  'uniform mat4 uViewProj;',
  'uniform vec4 uPartScale;',   // proj[0][0], proj[1][1], minimum radius in NDC, unused
  'out vec2 vQ;',
  'out vec4 vCol;',
  ''
].join('\n');
var GLSL_PART_VS_MAIN = [
  '',
  'void main(){',
  '  vec3 pos; float size; vec4 col;',
  '  particle(aSeed, pos, size, col);',
  '  vec4 clip = uViewProj * vec4(pos, 1.0);',
  '  vec2 c = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1)) * 2.0 - 1.0;',
  '  float ndc = size * uPartScale.y / max(clip.w, 1e-4);',
  '  float k = max(uPartScale.z / max(ndc, 1e-6), 1.0);',
  '  col.a /= k * k;',
  '  clip.xy += c * size * k * uPartScale.xy;',
  '  vQ = c;',
  '  vCol = col;',
  '  gl_Position = clip;',
  '}'
].join('\n');
var GLSL_PART_FS = [
  '#version 300 es',
  'precision highp float;',
  'in vec2 vQ;',
  'in vec4 vCol;',
  'out vec4 o;',
  'void main(){',
  '  float d = dot(vQ, vQ);',
  '  float a = max(exp(-d * 4.5) - 0.011, 0.0);',   // a soft gaussian dot, exactly 0 at the quad edge
  '  o = vec4(vCol.rgb * vCol.a * a, 1.0);',
  '}'
].join('\n');
function partNew(count) {
  var seeds = new Float32Array(count * 4), s = 0x2545f491;
  for (var i = 0; i < seeds.length; i++) {
    // xorshift: the same cloud every run (Math.random would differ per reload)
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
    seeds[i] = (s >>> 0) / 4294967296;
  }
  var vao = gl.createVertexArray(), buf = gl.createBuffer();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, seeds, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
  gl.vertexAttribDivisor(0, 1);
  gl.bindVertexArray(null);
  return { vao: vao, buf: buf, count: count };
}
function partUniforms(u, cam, minPixels) {
  gl.uniformMatrix4fv(u.uViewProj, false, cam.viewProj);
  gl.uniform4f(u.uPartScale, cam.proj[0], cam.proj[5], 2 * (minPixels || 1) / Math.max(1, glH), 0);
}
function partDraw(p, n) {
  gl.bindVertexArray(p.vao);
  gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n === undefined ? p.count : Math.min(n, p.count));
}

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



// ════════════════════════════════════════════════════════════════════════════
// Jellyfish. Everything above is kit; everything below is this animal.
//
// All geometry is made from flat (u, v) grids bent into shape in the vertex
// shaders: the bell, the four organs, the frilly arms, the tentacles. What ties
// them together is one small float texture holding the last 2.6 seconds of the
// animal's own motion (heading, squeeze, surge, light). A point some way down a
// tentacle reads that history a little late, so a squeeze of the bell visibly
// runs down everything that hangs from it.
// ════════════════════════════════════════════════════════════════════════════

var TAU = Math.PI * 2;

// ── Audio and motion state, shared by both renderers ────────────────────────
var HIST = 128, HRATE = 48;                       // texels wide, samples a second
var hist = new Float32Array(HIST * 3 * 4);        // row 0 motion, row 1 more motion, row 2 waveform
var HROW = HIST * 4, histPrev = new Float32Array(8);
var envBass = envNew(0.08, 0.45), envMid = envNew(0.08, 0.5), envTreble = envNew(0.03, 0.25);
var envLevel = envNew(0.25, 1.1), envWave = envNew(0.05, 0.4);
var kick = beatNew(0.4), snare = beatNew(0.3), hat = beatNew(0.16, 0.07), idle = idleNew();
var squeeze = springNew(5.0, 0.8), surge = springNew(0.32, 0.9);
var fan = new Float32Array(8);                    // one spectrum band per main canal
var waveRaw = new Float32Array(HIST), waveNow = new Float32Array(HIST), waveLow = new Float32Array(1024);
var S = {
  time: 0, phase: 2.2, thrust: 0, reduced: false, c: 0, glow: 0, acc: 0, primed: false,
  spin: 0.35, chase: 0, roll: 0, pitch: 0, beatFill: 0, glide: 0,
  flowX: 0, flowY: 0, flowZ: 0, ray: 0, sway: 0, bgPhase: 0
};

var NONE = {};

// One swimming stroke: a quick squeeze, then a long easy recovery. x in turns.
function stroke(x) {
  x -= Math.floor(x);
  return smooth01(x / 0.24) * (1 - smooth01((x - 0.24) / 0.62));
}

// The waveform as a calm, readable string: low-passed, started at a rising zero
// crossing so a held note stands still instead of flickering, then eased in time.
function stepWave(f, dt) {
  var w = f.waveform, n = w ? w.length : 0, i, sum = 0, W = 14;
  var peak = 0;
  if (n >= 256) {
    if (n > 1024) n = 1024;
    for (i = 0; i < n; i++) {
      sum += w[i] - 128;
      if (i >= W) sum -= w[i - W] - 128;
      waveLow[i] = sum / (W * 128);
    }
    var start = W, best = 0, span = n * 0.55, lim = n - span - 2;
    for (i = W + 1; i < lim; i++) {
      if (waveLow[i - 1] < 0 && waveLow[i] >= 0) {
        var sl = waveLow[Math.min(n - 1, i + 12)] - waveLow[Math.max(W, i - 12)];
        if (sl > best * 1.15) { best = sl; start = i; }
      }
    }
    for (i = 0; i < HIST; i++) {
      var x = start + i / (HIST - 1) * span, k = x | 0, v = waveLow[k] + (waveLow[Math.min(n - 1, k + 1)] - waveLow[k]) * (x - k);
      waveRaw[i] = v;
      if (v > peak) peak = v; else if (-v > peak) peak = -v;
    }
  } else for (i = 0; i < HIST; i++) waveRaw[i] = 0;
  // Gentle automatic gain: a quiet song still moves the strings, silence does not.
  var gain = 1 / Math.max(peak, 0.16), e = expK(dt, S.reduced ? 0.16 : 0.075);
  envStep(envWave, clamp01(peak * 3.2), dt);
  for (i = 0; i < HIST; i++) waveNow[i] += (waveRaw[i] * gain - waveNow[i]) * e;
}

// Copied one by one: a subarray() here would make two objects every frame.
function histKeep() {
  for (var k = 0; k < 4; k++) { histPrev[k] = hist[k]; histPrev[4 + k] = hist[HROW + k]; }
}

function histLive() {
  hist[0] = S.roll; hist[1] = S.pitch; hist[2] = S.c; hist[3] = S.glow;
  hist[HROW] = surge.x; hist[HROW + 1] = snare.pulse; hist[HROW + 2] = S.sway; hist[HROW + 3] = 0;
}

function stepAudio(f, dt) {
  var o = f.onset || NONE, b = f.bands || NONE, i;
  S.reduced = !!f.reducedMotion;
  var soft = S.reduced ? 0.4 : 1;
  S.time += dt;
  if (S.time > 43200) S.time -= 43200;                 // keep shader precision over very long sessions
  envStep(envBass, b.bass || 0, dt);
  envStep(envMid, b.mid || 0, dt);
  envStep(envTreble, b.treble || 0, dt);
  envStep(envLevel, f.level || 0, dt);
  idleStep(idle, f.level || 0, dt);
  audSpectrum(f, dt, 0.05, 0.35);
  for (i = 0; i < 8; i++) {
    var p = 1 + i * 7, m = 0;
    for (var k = 0; k < 6; k++) if (audSpec[p + k] > m) m = audSpec[p + k];
    fan[i] = clamp01((m - 0.05) * (0.9 + i * 0.12));
  }
  beatStep(kick, o.kick || 0, dt, 0.17);
  beatStep(snare, o.snare || 0, dt, 0.3);
  beatStep(hat, o.hat || 0, dt, 0.16);

  // Thrust, exactly as the original: a kick adds, then it bleeds away.
  if (kick.hit) {
    S.thrust = Math.min(1, S.thrust + kick.strength * 0.8);
    springKick(surge, 0.20 * soft * (0.5 + kick.strength));
    S.beatFill = 1;
  }
  if (snare.hit) S.chase = 0;
  S.chase += dt * 2.6;
  S.thrust = Math.max(0, S.thrust - dt * 1.1);
  S.beatFill *= Math.exp(-dt / 1.4);
  // Mids set the resting pulse rate. Kicks take over the squeeze when they come.
  S.phase += dt * (1.45 + envMid.v * 2.2 + S.thrust * soft * 1.2);
  if (S.phase > TAU * 1000) S.phase -= TAU * 1000;
  var own = stroke(S.phase / TAU) * lerp(0.72, 0.2, S.beatFill);
  springStep(squeeze, Math.min(1.25, kick.pulse * 2.4) * soft, dt);
  S.c = clamp01(1 - (1 - own) * (1 - clamp01(squeeze.x)));
  springStep(surge, S.thrust * 0.16 * soft + Math.sin(S.time * 0.31) * 0.10 - 0.05, dt);
  surge.x = Math.max(-0.35, Math.min(0.42, surge.x));
  S.glow += (Math.min(1, kick.pulse * 1.7) * soft - S.glow) * expK(dt, 0.03);

  // Heading wanders slowly; the spin shows the animal from all sides over time.
  S.roll = Math.sin(S.time * 0.17) * 0.07 + Math.sin(S.time * 0.071 + 1.3) * 0.06;
  S.pitch = Math.sin(S.time * 0.113 + 0.6) * 0.10;
  S.spin += dt * (S.reduced ? 0.02 : 0.045);
  S.sway += dt * (0.75 + envLevel.v * 0.5);
  S.bgPhase += dt * (1.2 + envLevel.v * 1.1);
  S.ray += dt * (0.05 + envBass.v * 0.05);
  S.glide = 0.16 + S.thrust * 0.55 * soft + envLevel.v * 0.2;

  stepWave(f, dt);

  // Record the history at a fixed rate, whatever the frame rate is.
  histKeep();
  histLive();
  if (!S.primed) {
    for (i = 1; i < HIST; i++) for (k = 0; k < 4; k++) { hist[i * 4 + k] = hist[k]; hist[HROW + i * 4 + k] = hist[HROW + k]; }
    histKeep();
    S.primed = true;
  }
  S.acc += dt * HRATE;
  // Between two slow frames the record is filled in along a straight line.
  var ticks = dt * HRATE;
  while (S.acc >= 1) {
    S.acc -= 1;
    var back = Math.min(1, S.acc / ticks);
    hist.copyWithin(4, 0, HROW - 4);
    hist.copyWithin(HROW + 4, HROW, HROW * 2 - 4);
    for (k = 0; k < 4; k++) {
      hist[4 + k] = lerp(hist[k], histPrev[k], back);
      hist[HROW + 4 + k] = lerp(hist[HROW + k], histPrev[4 + k], back);
    }
  }
  for (i = 0; i < HIST; i++) hist[HROW * 2 + i * 4] = waveNow[i];
}

// ── Framing ─────────────────────────────────────────────────────────────────
// Bell radius is 1. half = visible half height, (x, y) = the bell's place in the
// frame, lean = how far the heading leans to the left of straight up.
var FR = { half: 3, x: 0, y: 0, lean: 0, sag: 0, len: 5 };
function frameFor(aspect) {
  var wide = smooth01((aspect - 1.5) / 1.5), tall = smooth01((1.5 - aspect) / 0.75);
  FR.half = lerp(lerp(2.35, 1.66, wide), 3.6, tall);
  FR.lean = lerp(lerp(0.72, 1.13, wide), 0.16, tall);
  var hw = FR.half * aspect;
  if (hw < 2.0) { FR.half *= 2.0 / hw; hw = 2.0; }
  FR.x = lerp(lerp(-0.27, -0.43, wide), -0.06, tall) * hw;
  FR.y = lerp(lerp(0.30, 0.17, wide), 0.42, tall) * FR.half;
  FR.sag = lerp(lerp(0.10, 0.02, wide), 0, tall);
  FR.len = lerp(lerp(4.2, 4.8, wide), 5.6, tall);
  return FR;
}

// ── Shaders ─────────────────────────────────────────────────────────────────
var GLSL_ANIMAL = [
  '#version 300 es',
  'precision highp float;',
  'precision highp sampler2D;',
  'layout(location = 0) in vec2 aUv;',
  'uniform mat4 uVP;',
  'uniform vec3 uEye;',
  'uniform sampler2D uHist;',
  'uniform vec4 uT;',        // time, history fraction, spin, sway clock
  'uniform vec4 uPose;',     // position, size
  'uniform vec4 uAng;',      // lean, pitch, 1 = a background animal, its stroke phase (turns)
  'uniform vec4 uTrail;',    // tentacle length, sag, waveform amount, ruffle
  'const float TAU = 6.2831853;',
  'float h11(float p){ p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }',
  'vec4 hrow(int row, float age){',
  '  float x = age * ' + HRATE + '.0, fr = uT.y;',
  '  if (x < fr) return mix(texelFetch(uHist, ivec2(0, row), 0), texelFetch(uHist, ivec2(1, row), 0), x / max(fr, 1e-3));',
  '  x = min(x - fr + 1.0, 126.0);',
  '  int i = int(x);',
  '  return mix(texelFetch(uHist, ivec2(i, row), 0), texelFetch(uHist, ivec2(i + 1, row), 0), x - float(i));',
  '}',
  'float stroke(float x){ x = fract(x); return smoothstep(0.0, 0.24, x) * (1.0 - smoothstep(0.24, 0.86, x)); }',
  // roll, pitch, squeeze, light at some age in seconds
  'vec4 motion(float age){',
  '  if (uAng.z > 0.5) return vec4(uAng.x + 0.12 * sin(uT.x * 0.13 - age * 0.13 + uAng.w), uAng.y, 0.8 * stroke(uAng.w - age * 0.28), 0.0);',
  '  vec4 h = hrow(0, age); h.xy += uAng.xy; return h;',
  '}',
  'float surgeAt(float age){ return uAng.z > 0.5 ? 0.0 : hrow(1, age).x; }',
  'float snareAt(float age){ return uAng.z > 0.5 ? 0.0 : hrow(1, age).y; }',
  'float waveAt(float x){ x = clamp(x, 0.0, 0.999) * 127.0; int i = int(x); return mix(texelFetch(uHist, ivec2(i, 2), 0).x, texelFetch(uHist, ivec2(min(i + 1, 127), 2), 0).x, x - float(i)); }',
  // Local axes of the animal: Y is the way it swims.
  'mat3 axes(vec2 a){',
  '  float cr = cos(a.x), sr = sin(a.x), cp = cos(a.y), sp = sin(a.y);',
  '  return mat3(cr, sr, 0.0,  -sr * cp, cr * cp, sp,  sr * sp, -cr * sp, cp);',
  '}',
  'vec3 bodyPos(){ vec4 m = motion(0.0); return uPose.xyz + axes(m.xy)[1] * surgeAt(0.0) * uPose.w; }',
  // The bell: u around (0..1), v from the apex (0) to the lip (1), c = squeeze there.
  'vec3 bell(float u, float v, float c){',
  '  float a = u * TAU, th = v * 1.80, e = smoothstep(0.62, 1.0, v), m = smoothstep(0.08, 0.95, v);',
  '  float lobe = 1.0 - 2.4 * pow(abs(sin(a * 8.0)), 3.0) * (0.75 + 0.25 * sin(a * 8.0)), r = sin(th), y = cos(th) * 0.80 + 0.06;',
  '  r *= 1.0 + 0.05 * sin(v * 3.1416);',
  '  r += e * e * 0.10 * (1.0 - 1.9 * c);',                       // the lip flares when relaxed, tucks when squeezed
  '  r *= 1.0 - c * 0.40 * m;',
  '  y += c * (0.17 * (1.0 - v) - 0.24 * v * v);',
  '  r *= 1.0 + (0.006 * smoothstep(0.25, 0.8, v) + 0.020 * e) * lobe;',
  '  y -= 0.045 * e * e * lobe;',
  '  r *= 1.0 + 0.018 * m * sin(a * 3.0 + uT.x * 0.6) + 0.014 * m * sin(a * 2.0 - uT.x * 0.43);',
  '  y += 0.022 * m * sin(a * 2.0 + uT.x * 0.5);',
  '  return vec3(cos(a) * r, y, sin(a) * r);',
  '}',
  'vec3 spun(vec3 p){ float c = cos(uT.z), s = sin(uT.z); return vec3(c * p.x - s * p.z, p.y, s * p.x + c * p.z); }',
  // Anything that hangs: root in body space, s 0..1 along, L length, sd seed.
  'vec3 hang(vec3 root, float s, float L, float sd, float loose){',
  '  float age = s * L * 0.21;',
  '  vec4 m0 = motion(0.0), m = motion(age);',
  '  mat3 A0 = axes(m0.xy), A = axes(m.xy);',
  '  float c0 = m0.z, c = m.z;',
  '  vec3 r = spun(root);',
  '  vec2 out2 = r.xz * mix(1.0, (1.0 - 0.36 * c) / (1.0 - 0.36 * c0), smoothstep(0.0, 0.25, s));',
  '  out2 *= 1.0 + 0.22 * s - 0.55 * s * s * loose;',
  '  float t = uT.w, g = s * (0.35 + 0.65 * s) * loose;',
  '  vec2 sw = vec2(sin(t * 0.90 - s * 5.2 + sd * 6.3) + 0.55 * sin(t * 1.43 - s * 9.1 + sd * 17.0), cos(t * 0.77 - s * 4.6 + sd * 9.1) + 0.55 * sin(t * 1.21 - s * 8.3 + sd * 29.0));',
  '  sw *= 0.26 * g;',
  '  float along = s * L;',
  '  vec3 p = A0 * vec3(out2.x, r.y, out2.y) - mix(A0[1], A[1], min(1.0, s * 1.5)) * along;',
  '  p += A0[0] * sw.x + A0[2] * sw.y;',
  '  p -= A0[1] * (surgeAt(0.0) - surgeAt(age)) * 0.9;',
  '  p.y -= uTrail.y * along * along * 0.12;',
  '  return bodyPos() + p * uPose.w;',
  '}',
  ''
].join('\n');

var GLSL_SKIN = [
  'uniform vec3 uA;',        // accent
  'uniform vec3 uB;',        // second accent
  'uniform vec3 uHot;',
  'uniform vec3 uWater;',    // surface water colour
  'uniform vec4 uGlow;',     // overall glow, bass, idle, haze (0 near .. 1 lost in the water)
  ''
].join('\n');

var VS_BELL = GLSL_ANIMAL + [
  'uniform vec4 uLayer;',    // size, drop, how far down it reaches, unused
  'out vec3 vW; out vec3 vN; out vec3 vL; out vec2 vUv; out float vC;',
  'void main(){',
  '  float v = max(aUv.y, 0.004) * uLayer.z, u = aUv.x;',
  '  float c = motion(v * 0.075).z, c2 = motion((v + 0.012) * 0.075).z;',
  '  vec3 p = bell(u, v, c), pu = bell(u + 0.004, v, c), pv = bell(u, v + 0.012, c2);',
  '  vec3 n = normalize(cross(pu - p, pv - p));',
  '  vL = p; p = p * uLayer.x; p.y -= uLayer.y;',
  '  mat3 A = axes(motion(0.0).xy);',
  '  vW = bodyPos() + A * spun(p) * uPose.w;',
  '  vN = A * spun(n);',
  '  vUv = vec2(u, v); vC = c;',
  '  gl_Position = uVP * vec4(vW, 1.0);',
  '}'
].join('\n');

var FS_BELL = [
  '#version 300 es',
  'precision highp float;',
  'in vec3 vW; in vec3 vN; in vec3 vL; in vec2 vUv; in float vC;',
  'out vec4 o;',
  'uniform vec3 uEye;',
  'uniform float uFan[8];',
  'uniform vec4 uRim;',      // chase position (turns), chase strength, 1 = outer skin, time
  'uniform vec2 uFace;',     // brightness, light (kick)
  GLSL_SKIN, GLSL_NOISE,
  'float ln(float d, float w, float aa){ return 1.0 - smoothstep(w - aa, w + aa, d); }',
  'void main(){',
  '  vec3 V = normalize(uEye - vW), N = normalize(vN);',
  '  float nv = abs(dot(N, V)), fr = pow(1.0 - nv, 2.4), edge = pow(1.0 - nv, 6.0);',
  '  float v = vUv.y, x = vUv.x * 8.0, outer = uRim.z;',
  // Canals: eight trunks that branch twice on the way to the lip.
  '  float wob = 0.05 * sin(v * 17.0 + floor(x + 0.5) * 2.1);',
  '  float aa = fwidth(x) * 0.8 + 0.002, w = 0.018 / max(v, 0.18) * 0.5;',
  '  float q = abs(fract(x + wob + 0.5) - 0.5);',
  '  float q1 = abs(q - 0.25 * smoothstep(0.36, 0.74, v)), q2 = abs(q1 - 0.115 * smoothstep(0.62, 0.90, v));',
  '  float thin = min(1.0, w * 1.4 / aa);',
  '  float reach = smoothstep(0.16, 0.30, v) * (1.0 - smoothstep(0.90, 0.95, v));',
  '  float trunk = ln(q, w * 1.3, aa) * (1.0 - 0.6 * smoothstep(0.4, 0.8, v)), twig = max(ln(q1, w * 0.9, aa) * smoothstep(0.34, 0.42, v), ln(q2, w * 0.65, aa) * smoothstep(0.60, 0.68, v) * 0.8) * thin;',
  '  int bin = int(mod(floor(x + 0.5), 8.0));',
  '  float f = uFan[bin];',
  '  float canal = max(trunk, twig) * reach;',
  // Muscle fibres, freckles and light dancing down from the surface.
  '  float fib = 0.5 + 0.5 * cos(vUv.x * 6.2831853 * 112.0);',
  '  fib *= smoothstep(0.45, 0.9, v) * (1.0 - smoothstep(0.35, 0.8, fwidth(vUv.x * 112.0)));',
  '  float fk = smoothstep(0.70, 0.86, vnoise3(vL * 15.0 + 3.0)) * smoothstep(0.02, 0.25, v) * (1.0 - smoothstep(0.7, 0.95, v));',
  '  float up = max(N.y, 0.0);',
  '  float ca = vnoise3(vec3(vW.xz * 3.1 + vW.y, uRim.w * 0.45)), cb = vnoise3(vec3(vW.zx * 3.7 - vW.y, uRim.w * 0.38 + 9.0));',
  '  float caustic = pow(1.0 - abs(ca - cb), 14.0) * up;',
  '  float lip = smoothstep(0.86, 0.93, v), ring = ln(abs(v - 0.945), 0.007, fwidth(v));',
  // Sense organs: a bright bead in every notch of the lip, lit in turn by the snare.
  '  float ds = abs(fract(vUv.x * 16.0) - 0.5), row = (v - 0.972) * 5.2;',
  '  float bead = exp(-(ds * ds * 26.0 + row * row * 34.0) * 6.0);',
  '  float dc = abs(fract(vUv.x - uRim.x + 0.5) - 0.5);',
  '  float chase = uRim.y * exp(-dc * dc * 90.0);',
  '  float glow = uGlow.x;',
  '  vec3 sheen = mix(uB, uA, smoothstep(0.1, 0.8, fr + 0.25 * sin(vUv.y * 5.0 + nv * 4.0)));',
  '  vec3 col = sheen * (0.035 + 0.20 * fr) * glow;',
  '  col += uWater * (0.15 + 0.9 * up) * (0.30 + 0.70 * fr);',                                  // light from the surface soaking through
  '  col += (uWater * 3.0 + uA * 0.12) * caustic * 0.5 * outer;',
  '  col += mix(uA, uHot, 0.25) * edge * (0.40 + 0.60 * glow);',
  '  col += mix(uB, uHot, 0.25) * canal * (0.05 + 0.12 * glow + 1.5 * f * f) * mix(1.0, 0.25, outer);',
  '  col += mix(uA, uHot, 0.5) * fk * 0.13 * glow * outer;',
  '  col += uA * fib * 0.10 * glow;',
  '  col += uA * lip * (0.04 + 0.13 * glow + 0.45 * uFace.y) + mix(uA, uHot, 0.3) * ring * (0.14 + 0.28 * glow + 0.7 * uFace.y);',
  '  col += uHot * bead * outer * (0.35 + 0.75 * glow + 7.0 * chase);',
  '  float al = clamp(0.06 + 0.42 * fr + 0.20 * lip + 0.16 * canal + 0.12 * fk, 0.0, 0.85) * mix(0.55, 0.85, outer);',
  '  float clear = 1.0 - uGlow.w;',
  '  o = vec4(col * uFace.x * clear, al * clear);',
  '}'
].join('\n');

// Four horseshoe-shaped organs: real tubes, ruffled, sitting under the dome.
var VS_ORGAN = GLSL_ANIMAL + [
  'out vec3 vW; out vec3 vN; out vec2 vUv;',
  'vec3 path(float s, float q){',
  '  float a = (s - 0.5) * 4.9, R = 0.165 * (1.0 + 0.10 * sin(a * 9.0 + q * 2.0));',
  '  float ca = q * 1.5707963 + 0.7853981;',
  '  vec2 l = vec2(-cos(a) * R + 0.30, sin(a) * R * 1.12);',
  '  return vec3(cos(ca) * l.x - sin(ca) * l.y, 0.36 - 1.1 * dot(l, l) * 0.55 + 0.02 * sin(a * 11.0), sin(ca) * l.x + cos(ca) * l.y);',
  '}',
  'void main(){',
  '  float q = float(gl_InstanceID), s = aUv.y, a = aUv.x * TAU;',
  '  vec3 p = path(s, q), d = normalize(path(s + 0.01, q) - path(s - 0.01, q));',
  '  vec3 sd = normalize(cross(d, vec3(0.0, 1.0, 0.0))), up = cross(sd, d);',
  '  float rad = 0.048 * sqrt(max(0.0, 1.0 - pow(abs(s * 2.0 - 1.0), 6.0))) * (1.0 + 0.15 * sin(s * 62.0));',
  '  vec3 n = sd * cos(a) + up * sin(a);',
  '  float c = motion(0.04).z;',
  '  p += n * rad; p.xz *= 1.0 - 0.10 * c; p.y += 0.12 * c;',
  '  mat3 A = axes(motion(0.0).xy);',
  '  vW = bodyPos() + A * spun(p) * uPose.w; vN = A * spun(n); vUv = aUv;',
  '  gl_Position = uVP * vec4(vW, 1.0);',
  '}'
].join('\n');
var FS_ORGAN = [
  '#version 300 es',
  'precision highp float;',
  'in vec3 vW; in vec3 vN; in vec2 vUv;',
  'out vec4 o;',
  'uniform vec3 uEye;',
  GLSL_SKIN,
  'void main(){',
  '  vec3 V = normalize(uEye - vW), N = normalize(vN);',
  '  float nv = max(dot(N, V), 0.0), fr = pow(1.0 - nv, 2.0);',
  '  float band = 0.75 + 0.25 * sin(vUv.y * 62.0);',
  '  vec3 col = mix(uB, uHot, 0.30 * nv * nv) * (0.20 + 0.20 * uGlow.x + 1.5 * uGlow.y) * band * (0.25 + 0.75 * nv) + uB * fr * 0.28;',
  '  o = vec4(col, 0.80) * (1.0 - uGlow.w);',
  '}'
].join('\n');

// Oral arms: ruffled ribbons. aUv.x runs across, aUv.y down.
var VS_ARM = GLSL_ANIMAL + [
  'out vec3 vW; out vec3 vN; out vec3 vP;',   // vP: across -1..1, along 0..1, seed
  'out float vLight;',
  'vec3 arm(float e, float s, float id){',
  '  float sd = h11(id * 7.3 + 1.7), ca = id * 0.7853981 * 2.0 + floor(id / 4.0) * 0.7853981;',
  '  float inner = floor(id / 4.0);',
  '  float L = mix(3.3, 2.3, inner) * (0.86 + 0.28 * sd) * uTrail.x / 5.0;',
  '  vec3 root = vec3(cos(ca), 0.0, sin(ca)) * mix(0.13, 0.07, inner); root.y = 0.27;',
  '  root.xz *= 1.0 + 1.3 * s * (1.0 - s);',
  '  vec3 p = hang(root, s, L, sd * 0.35 + id * 0.13, 0.62);',
  '  float w = mix(0.05, 0.25, smoothstep(0.0, 0.20, s)) * pow(1.0 - s, 0.62) * mix(1.0, 0.75, inner);',
  '  float tw = ca + uT.z + s * 3.4 * (sd - 0.5) + 0.5 * sin(uT.w * 0.4 + id - s * 3.0);',
  '  mat3 A = axes(motion(s * L * 0.21).xy);',
  '  vec3 across = A[0] * cos(tw) + A[2] * sin(tw), nrm = A[0] * -sin(tw) + A[2] * cos(tw);',
  '  float ae = abs(e), ru = 0.75 + uTrail.w * snareAt(s * 0.35) * 1.3;',
  '  float ph = s * L * 13.0 + sign(e) * 1.7 + id * 2.0 - uT.w * 1.3;',
  '  float fr = (sin(ph) + 0.38 * sin(ph * 1.7 + 1.0)) * pow(ae, 1.6);',
  '  p += across * e * w * (1.0 - 0.18 * ae + 0.10 * cos(ph) * ae) * uPose.w;',
  '  p += nrm * (fr * 0.085 * ru * smoothstep(0.02, 0.2, s) * (1.0 - 0.6 * s) + 0.07 * ae * ae * w * 4.0) * uPose.w;',
  '  p += A[1] * sin(ph * 1.0 + 1.6) * 0.030 * ae * ru * uPose.w;',
  '  return p;',
  '}',
  'void main(){',
  '  float id = float(gl_InstanceID), e = aUv.x * 2.0 - 1.0, s = aUv.y;',
  '  vec3 p = arm(e, s, id), pe = arm(e + 0.06, s, id), ps = arm(e, min(s + 0.006, 1.0), id);',
  '  vN = cross(pe - p, ps - p); vN = normalize(vN + vec3(0.0, 0.0, 1e-5));',
  '  vW = p; vP = vec3(e, s, id); vLight = motion(s * 0.55).w;',
  '  gl_Position = uVP * vec4(p, 1.0);',
  '}'
].join('\n');
var FS_ARM = [
  '#version 300 es',
  'precision highp float;',
  'in vec3 vW; in vec3 vN; in vec3 vP; in float vLight;',
  'out vec4 o;',
  'uniform vec3 uEye;',
  GLSL_SKIN, GLSL_NOISE,
  'void main(){',
  '  vec3 V = normalize(uEye - vW), N = normalize(vN);',
  '  float nv = abs(dot(N, V)), fr = pow(1.0 - nv, 1.6);',
  '  float e = abs(vP.x), s = vP.y;',
  '  float lace = vnoise2(vec2(vP.x * 5.0, s * 60.0) + vP.z * 13.0), fine = vnoise2(vec2(vP.x * 13.0, s * 150.0) + vP.z * 31.0);',
  '  float hem = smoothstep(0.72, 0.98, e), mid = exp(-vP.x * vP.x * 26.0);',
  '  float cut = 1.0 - smoothstep(0.80, 1.0, e + (lace - 0.5) * 0.34);',
  '  float tip = (1.0 - smoothstep(0.72, 1.0, s)) * smoothstep(0.0, 0.05, s);',
  '  vec3 base = mix(uB, uA, smoothstep(0.25, 1.0, s) * 0.55);',
  '  float g = uGlow.x;',
  '  vec3 col = base * (0.05 + 0.26 * fr + 0.22 * lace * fine) * (0.20 + 0.60 * g);',
  '  col += mix(base, uHot, 0.55) * hem * cut * (0.13 + 0.36 * g);',
  '  col += mix(base, uHot, 0.3) * mid * (0.04 + 0.14 * g);',
  '  col += uWater * max(N.y * sign(dot(N, V)), 0.0) * 0.5;',
  '  col += mix(uA, uHot, 0.35) * vLight * (0.07 + 0.55 * hem + 0.25 * mid);',
  '  float al = (0.12 + 0.36 * fr + 0.20 * lace + 0.20 * hem) * cut * tip * (1.0 - uGlow.w);',
  '  o = vec4(col * (cut * tip * (1.0 - uGlow.w)), al);',
  '}'
].join('\n');

// Tentacles: strips that always face the camera, shaded as round threads.
// Instances: the nine waveform strings first, then plain long ones, then the
// short fringe round the lip.
var VS_TENT = GLSL_ANIMAL + [
  'uniform vec4 uPix;',      // proj[0][0], proj[1][1], one pixel in NDC height, first id
  'uniform vec4 uKind;',     // 0 string / 1 plain / 2 fringe, how many, width, unused
  'out vec3 vP; out float vLight; out float vAmp; out float vId; out float vThin;',
  'vec3 at(float s, float id, float sd, float L, vec3 root){',
  '  float loose = uKind.x > 1.5 ? 0.35 : 1.0;',
  '  vec3 p = hang(root, s, L, sd, loose);',
  '  if (uKind.x < 0.5) {',
  '    float wv = waveAt(0.02 + 0.07 * id / 9.0 + s * 0.90);',
  '    vec3 ax = axes(motion(s * L * 0.21).xy)[1];',
  '    vec3 side = normalize(cross(ax, uEye - p));',
  '    p += side * wv * uTrail.z * smoothstep(0.03, 0.55, s) * uPose.w;',
  '  }',
  '  return p;',
  '}',
  'void main(){',
  '  float id = float(gl_InstanceID), n = uKind.y, sd = h11(id * 3.7 + 11.0 + uKind.x * 40.0);',
  '  float s = aUv.y, u = (id + 0.5 * uKind.x + (uKind.x > 1.5 ? 0.0 : 0.24 * (sd - 0.5))) / n;',
  '  float L = uKind.x < 0.5 ? uTrail.x * (0.86 + 0.24 * sd) : uKind.x < 1.5 ? uTrail.x * (0.50 + 0.62 * sd) : 0.34 + 0.42 * sd * sd;',
  '  vec3 root = bell(u, uKind.x > 1.5 ? 0.985 : 0.955, motion(0.073).z);',
  '  float ds = uKind.x > 1.5 ? 0.05 : 0.012;',
  '  vec3 p = at(s, id, sd, L, root), p2 = at(s + ds, id, sd, L, root);',
  '  vec4 c = uVP * vec4(p, 1.0), c2 = uVP * vec4(p2, 1.0);',
  '  vec2 asp = vec2(uPix.y / uPix.x, 1.0), d = (c2.xy / c2.w - c.xy / c.w) * asp;',
  '  vec2 nr = normalize(vec2(-d.y, d.x) + 1e-6);',
  '  float w = uKind.z * uPose.w * pow(max(1.0 - s, 0.0), 0.7) * mix(1.0, 0.72, smoothstep(0.0, 0.1, s));',
  '  float ndc = w * uPix.y / c.w, k = max(uPix.z * 1.1 / max(ndc, 1e-6), 1.0);',
  '  float e = aUv.x * 2.0 - 1.0;',
  '  c.xy += nr / asp * e * ndc * k * c.w;',
  '  vP = vec3(e, s, L); vThin = 1.0 / k; vId = id; vLight = motion(s * L * 0.17).w;',
  '  vAmp = uKind.x < 0.5 ? abs(waveAt(0.02 + 0.07 * id / 9.0 + s * 0.90)) * min(uTrail.z * 2.2, 1.0) : 0.0;',
  '  gl_Position = c;',
  '}'
].join('\n');
var FS_TENT = [
  '#version 300 es',
  'precision highp float;',
  'in vec3 vP; in float vLight; in float vAmp; in float vId; in float vThin;',
  'out vec4 o;',
  'uniform vec4 uKind;',
  'uniform float uTime;',
  GLSL_SKIN,
  'void main(){',
  '  float e = abs(vP.x), s = vP.y;',
  '  float core = exp(-e * e * 7.0), body = 1.0 - smoothstep(0.55, 1.0, e);',
  '  float str = uKind.x < 0.5 ? 1.0 : 0.0;',
  '  vec3 base = uKind.x > 1.5 ? mix(uA, uHot, 0.25) : mod(vId, 2.0) < 0.5 ? uB : uA;',
  '  float bead = 0.5 + 0.5 * sin(s * vP.z * 34.0 + vId);',
  '  bead = mix(0.6, 0.35 + 0.9 * bead * bead, (1.0 - smoothstep(0.3, 1.2, fwidth(s * vP.z * 34.0))) * vThin);',
  '  float band = 0.5 + 0.5 * sin(s * 7.0 - uTime * 1.1 + vId * 1.7);',
  '  float g = uGlow.x, tip = 1.0 - smoothstep(0.55, 1.0, s);',
  '  float br = mix(0.16, 0.42, str) * (0.40 + 0.85 * g) * (0.65 + 0.35 * band) + str * vAmp * 1.1;',
  '  vec3 col = base * br * (0.35 * body + 0.95 * core) * bead * 1.5;',
  '  col += mix(base, uHot, 0.5) * vLight * core * mix(0.6, 1.8, str);',
  '  float al = body * mix(0.10, 0.30, str) * tip;',
  '  o = vec4(col * tip, al) * (vThin * smoothstep(0.0, 0.015, s) * (1.0 - uGlow.w));',
  '}'
].join('\n');

// Open water: lighter toward the surface, with shafts of light coming down.
var FS_WATER = [
  '#version 300 es',
  'precision highp float;',
  'in vec2 vUv;',
  'out vec4 o;',
  'uniform vec3 uTop; uniform vec3 uDeep; uniform vec3 uHalo;',
  'uniform vec4 uP;',        // aspect, light clock, shaft strength, time
  'uniform vec4 uBell;',     // the bell on screen (uv), glow radius (heights), glow
  GLSL_NOISE,
  'void main(){',
  '  vec2 p = vec2((vUv.x - 0.5) * uP.x, vUv.y);',
  '  vec2 src = vec2(-0.10 * uP.x, 1.75), d = p - src;',
  '  float a = atan(d.x, -d.y), r = length(d);',
  '  float murk = fbm2(p * 1.7 + vec2(uP.w * 0.015, -uP.w * 0.02), 3);',
  '  float n1 = vnoise2(vec2(a * 9.0 + uP.y * 1.3, uP.y * 1.1)), n2 = vnoise2(vec2(a * 23.0 - uP.y * 2.1, uP.y * 1.7 + 7.0)), n3 = vnoise2(vec2(a * 51.0 + uP.y * 2.7, uP.y * 2.0 + 3.0));',
  '  float shaft = smoothstep(0.42, 0.95, n1) * (0.45 + 0.55 * n2) + 0.40 * smoothstep(0.5, 1.0, n2) * n3;',
  '  float fall = pow(clamp(vUv.y * 0.92 + 0.10, 0.0, 1.0), 1.7);',
  '  float pool = exp(-pow(abs(p.x - src.x * 0.6) / (0.62 * uP.x), 2.0) * 1.3);',
  '  vec3 c = mix(uDeep, uTop, (0.10 + 0.52 * pow(vUv.y, 1.8)) * (0.45 + 0.55 * pool) * (0.72 + 0.56 * murk));',
  '  c += uTop * shaft * fall * (0.35 + 0.65 * pool) * uP.z * (0.75 + 0.5 * murk);',
  '  vec2 q = (vUv - uBell.xy) * vec2(uP.x, 1.0);',
  '  c += uHalo * exp(-dot(q, q) / (uBell.z * uBell.z)) * uBell.w * (0.7 + 0.6 * murk);',
  '  o = vec4(c, 1.0);',
  '}'
].join('\n');

// Plankton: a box of drifting specks that wraps around the animal. Out-of-focus
// ones open up into soft discs.
var VS_PLANK = GLSL_PART_VS_HEAD + [
  'uniform vec3 uBox; uniform vec3 uFlow; uniform vec3 uCtr;',
  'uniform vec3 uA; uniform vec3 uB; uniform vec3 uHot;',
  'uniform vec4 uPl;',       // time, base brightness, hat flash, hat count
  'uniform vec4 uNear;',     // bell position, its light',
  'out float vSoft;',
  'float ph(float p){ p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }',
  'void particle(in vec4 s, out vec3 pos, out float size, out vec4 col){',
  '  pos = (fract(s.xyz + uFlow / uBox) - 0.5) * uBox;',
  '  vec3 rim = 1.0 - smoothstep(0.42, 0.5, abs(pos / uBox));',
  '  pos += uCtr;',
  '  pos += 0.10 * vec3(sin(uPl.x * 0.5 + s.w * 60.0), cos(uPl.x * 0.37 + s.x * 50.0), sin(uPl.x * 0.41 + s.y * 40.0));',
  '  float mote = pow(s.w, 9.0), r0 = 0.0055 + 0.017 * mote;',
  '  float coc = max(abs(pos.z + 0.6) - 1.8, 0.0) * mix(0.0030, 0.0125, step(0.86, ph(s.y * 571.0 + 3.0)));',
  '  size = r0 + coc;',
  '  vec3 d = pos - uNear.xyz; float nr = exp(-dot(d, d) * 0.32);',
  '  float tw = 0.65 + 0.35 * sin(uPl.x * (0.6 + s.y * 1.4) + s.x * 40.0);',
  '  float pick = step(0.90, ph(s.x * 917.0 + s.y * 331.0 + uPl.w * 7.7));',
  '  float br = uPl.y * tw * (0.5 + 1.6 * mote) + pick * uPl.z * (1.5 + 6.0 * nr) + nr * (0.35 + 2.2 * uNear.w) * 0.5;',
  '  vec3 c = mix(mix(uA, uB, step(0.5, s.w)), uHot, 0.45);',
  '  col = vec4(c * br * 2.6, rim.x * rim.y * rim.z * (r0 * r0) / (size * size) * (1.0 + 1.5 * smoothstep(0.0, 0.05, coc)));',
  '  vSoft = smoothstep(0.004, 0.03, coc);',
  '}'
].join('\n') + GLSL_PART_VS_MAIN;
var FS_PLANK = [
  '#version 300 es',
  'precision highp float;',
  'in vec2 vQ; in vec4 vCol; in float vSoft;',
  'out vec4 o;',
  'void main(){',
  '  float d = length(vQ);',
  '  float dot0 = max(exp(-d * d * 4.5) - 0.011, 0.0), disc = (1.0 - smoothstep(0.72, 1.0, d)) * (0.45 + 0.55 * d * d);',
  '  o = vec4(vCol.rgb * vCol.a * mix(dot0, disc, vSoft), 0.0);',
  '}'
].join('\n');

// ── GL set-up ───────────────────────────────────────────────────────────────
// A flat grid of (u, v) in 0..1: cols across, rows down. Wound so that du x dv
// faces the viewer.
function uvGrid(cols, rows) {
  var P = new Float32Array((cols + 1) * (rows + 1) * 2), I = new Uint16Array(cols * rows * 6), i, j, n = 0;
  for (j = 0; j <= rows; j++) for (i = 0; i <= cols; i++) { P[n++] = i / cols; P[n++] = j / rows; }
  n = 0;
  for (j = 0; j < rows; j++) for (i = 0; i < cols; i++) {
    var a = j * (cols + 1) + i, b = a + 1, c = a + cols + 1, d = c + 1;
    I[n++] = a; I[n++] = b; I[n++] = c; I[n++] = b; I[n++] = d; I[n++] = c;
  }
  var vao = gl.createVertexArray(), vb = gl.createBuffer(), ib = gl.createBuffer();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, vb);
  gl.bufferData(gl.ARRAY_BUFFER, P, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, I, gl.STATIC_DRAW);
  gl.bindVertexArray(null);
  return { vao: vao, count: I.length, type: gl.UNSIGNED_SHORT, inst: null };
}

var G = null, glFailed = false, builtGen = -1;
var cam = camNew(27, 0.5, 60), gov = govNew({ budgetMs: 9 });
var POST = { exposure: 1.0, bloom: 0.75, threshold: 0.6, knee: 0.55, radius: 1.15, vignette: 0.5, grain: 0.028, aberration: 0, saturation: 1.06, time: 0 };
var Q_MSAA = [4, 4, 2, 0, 0], Q_PLANK = [1, 0.8, 0.6, 0.45, 0.3], PLANKTON = 2600;
var wTop = new Float32Array(3), wDeep = new Float32Array(3), wHalo = new Float32Array(3), wCool = new Float32Array(3), wTmp = new Float32Array(3);
var cA = new Float32Array(3), cB = new Float32Array(3), cHot = new Float32Array(3);
var scr = new Float32Array(3), bellAt = new Float32Array(3), headX = 0, headY = 1, headZ = 0;
// Two far companions: place (share of the half frame), depth, size, lean, pitch, phase offset, haze.
var FAR = [
  [0.62, 0.44, -7.5, 0.80, -0.38, -0.25, 0.37, 0.66],
  [-0.72, -0.50, -13.0, 0.85, 0.50, -0.2, 0.81, 0.82]
];

function buildGL() {
  postInit({ samples: 4, levels: 6, depth: false });
  var tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, HIST, 3);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return {
    hist: tex,
    pWater: glProgram(GLSL_FULLSCREEN_VS, FS_WATER, 'water'),
    pBell: glProgram(VS_BELL, FS_BELL, 'bell'),
    pOrgan: glProgram(VS_ORGAN, FS_ORGAN, 'organs'),
    pArm: glProgram(VS_ARM, FS_ARM, 'arms'),
    pTent: glProgram(VS_TENT, FS_TENT, 'tentacles'),
    pPlank: glProgram(VS_PLANK, FS_PLANK, 'plankton'),
    bell: uvGrid(224, 44), bellFar: uvGrid(112, 18), organ: uvGrid(8, 56), arm: uvGrid(12, 190), tent: uvGrid(1, 128), fringe: uvGrid(1, 14),
    plank: partNew(PLANKTON)
  };
}

// The water takes the coolest colour the album offers and leans it toward blue,
// so it still reads as water when the cover is all reds.
function waterColours() {
  var best = -9, k, c, v, list = WATER_PICK;
  for (k = 0; k < list.length; k++) {
    c = colT[list[k]];
    v = (c[2] - c[0]) / (c[0] + c[1] + c[2] + 0.01);
    if (v > best) { best = v; wCool.set(c); }
  }
  colScale(wCool, wCool, 1 / Math.max(colLuma(wCool), 0.02));     // unit luma: only the hue matters
  wTmp[0] = 0.18; wTmp[1] = 1.05; wTmp[2] = 2.6;
  colMix(wCool, wCool, wTmp, 0.42);
  colScale(wTop, wCool, 0.040 / colLuma(wCool));
  colScale(wDeep, wCool, 0.0022 / colLuma(wCool));
}
// The animal glows, so its two colours never go below a floor however dark the cover.
function animalColours(minA, minB) {
  colLift(colSat(cA, colT.accent, 1.25), minA); colLift(colSat(cB, colT.accent2, 1.25), minB);
  colMix(cHot, cA, colWhite, 0.62);
}
var WATER_PICK = ['accent', 'accent2', 'main', 'contrast', 'support'];

var AN = { x: 0, y: 0, z: 0, size: 1, lean: 0, pitch: 0, bg: 0, phase: 0, haze: 0, glow: 0 };
function animalUniforms(u) {
  gl.uniformMatrix4fv(u.uVP, false, cam.viewProj);
  gl.uniform3fv(u.uEye, cam.eye);
  gl.uniform1i(u.uHist, 0);
  gl.uniform4f(u.uT, S.time, S.acc, S.spin + AN.phase * 9, S.sway + AN.phase * 40);
  gl.uniform4f(u.uPose, AN.x, AN.y, AN.z, AN.size);
  gl.uniform4f(u.uAng, AN.lean, AN.pitch, AN.bg, AN.phase + (AN.bg ? S.bgPhase / TAU : 0));
  gl.uniform4f(u.uTrail, AN.bg ? 3.6 : FR.len, FR.sag, AN.bg ? 0 : envWave.v * (S.reduced ? 0.22 : 0.40), 1);
  gl.uniform3fv(u.uA, cA);
  gl.uniform3fv(u.uB, cB);
  gl.uniform3fv(u.uHot, cHot);
  gl.uniform3fv(u.uWater, wTop);
  gl.uniform4f(u.uGlow, AN.glow, AN.bg ? 0.1 : envBass.v, idle.v, AN.haze);
}
function drawBell(mesh, outer, back, bright) {
  var u = G.pBell.u;
  gl.uniform4f(u.uLayer, outer ? 1 : 0.90, outer ? 0 : 0.015, outer ? 1 : 0.93, 0);
  gl.uniform4f(u.uRim, S.chase, S.reduced || AN.bg ? 0 : snare.pulse * (S.chase < 1.3 ? 1 : 0), outer ? 1 : 0, S.time);
  gl.uniform2f(u.uFace, bright, AN.bg ? 0 : S.glow);
  gl.cullFace(back ? gl.FRONT : gl.BACK);
  glDraw(mesh);
}
function drawTent(kind, count, total, width, mesh) {
  gl.uniform4f(G.pTent.u.uKind, kind, total, width, 0);
  glDraw(mesh, count);
}
function useAnimal(p) { gl.useProgram(p.prog); animalUniforms(p.u); return p.u; }

function drawAnimal(q) {
  var u, bg = AN.bg;
  // Far side of the bell first, then what is inside, then what hangs, then the near side.
  gl.enable(gl.CULL_FACE);
  u = useAnimal(G.pBell);
  gl.uniform1fv(u.uFan, fan);
  drawBell(bg ? G.bellFar : G.bell, true, true, 0.62);
  if (!bg) drawBell(G.bell, false, true, 0.8);
  gl.disable(gl.CULL_FACE);

  u = useAnimal(G.pTent);
  gl.uniform4f(u.uPix, cam.proj[0], cam.proj[5], 2 / Math.max(1, post.scene.h), 0);
  gl.uniform1f(u.uTime, S.time);
  if (bg) drawTent(1, 9, 9, 0.016, G.tent);
  else {
    drawTent(1, q > 2 ? 8 : 16, q > 2 ? 8 : 16, 0.0085, G.tent);
    drawTent(2, 112, 112, 0.0065, G.fringe);
  }
  useAnimal(G.pArm);
  glDraw(G.arm, bg ? 4 : 8);
  if (!bg) {
    u = useAnimal(G.pTent);
    drawTent(0, 9, 9, 0.021, G.tent);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    useAnimal(G.pOrgan);
    gl.disable(gl.CULL_FACE);
    glDraw(G.organ, 4);
    gl.enable(gl.CULL_FACE);
  }
  gl.enable(gl.CULL_FACE);
  gl.useProgram(G.pBell.prog);
  if (!bg) drawBell(G.bell, false, false, 0.9);
  drawBell(bg ? G.bellFar : G.bell, true, false, 1);
  gl.disable(gl.CULL_FACE);
}

function drawGL(f, dt) {
  if (builtGen !== glGen) {
    try { G = buildGL(); builtGen = glGen; }
    catch (e) { if (gl.isContextLost()) return; glFailed = true; console.error('jellyfish: ' + e.message); return; }
  }
  var q = gov.level, u, i, level = envLevel.v, bass = envBass.v;
  colTheme(f.theme);
  if (colT.changed) waterColours();
  animalColours(0.24, 0.20);

  govBegin(gov);
  var scale = Math.min(1, 1440 / glH) * gov.scale, aspect = glW / glH;
  postSamples(Q_MSAA[q]);
  postResize(Math.round(glW * scale), Math.round(glH * scale));

  frameFor(aspect);
  var dist = FR.half / Math.tan(cam.fov / 2), orbit = S.reduced ? 0 : Math.sin(S.time * TAU / 120) * 0.10;
  camOrbit(cam, orbit, -0.05, dist);
  camUpdate(cam, aspect);

  // Where the animal is and which way it points.
  var lean = FR.lean + S.roll, pitch = -0.30 + S.pitch;
  headX = -Math.sin(lean) * Math.cos(pitch); headY = Math.cos(lean) * Math.cos(pitch); headZ = Math.sin(pitch);
  var px = FR.x + Math.sin(S.time * 0.09) * 0.10, py = FR.y + Math.sin(S.time * 0.21) * 0.06;
  bellAt[0] = px + headX * surge.x; bellAt[1] = py + headY * surge.x; bellAt[2] = headZ * surge.x;
  S.flowX -= headX * S.glide * dt; S.flowY -= (headY * S.glide + 0.05) * dt; S.flowZ -= headZ * S.glide * dt;

  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, G.hist);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, HIST, 3, gl.RGBA, gl.FLOAT, hist);

  postBegin();
  gl.disable(gl.DEPTH_TEST);
  gl.disable(gl.BLEND);
  gl.disable(gl.CULL_FACE);
  gl.depthMask(false);

  // 1. Water and light shafts.
  u = G.pWater.u;
  gl.useProgram(G.pWater.prog);
  colMix(wHalo, cA, cB, 0.4);
  m4Point(scr, cam.viewProj, bellAt[0], bellAt[1], bellAt[2]);
  gl.uniform3fv(u.uTop, wTop);
  gl.uniform3fv(u.uDeep, wDeep);
  gl.uniform3fv(u.uHalo, wHalo);
  gl.uniform4f(u.uP, aspect, S.ray + 3.1, 0.42 + bass * 1.15, S.time);
  gl.uniform4f(u.uBell, scr[0] * 0.5 + 0.5, scr[1] * 0.5 + 0.5, 1.15 / FR.half, 0.010 + level * 0.022 + S.glow * 0.030);
  glDrawFullscreen();

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

  // 2. Companions far off, farthest first.
  for (i = FAR.length - 1; i >= 0; i--) {
    var F = FAR[i], away = (dist - F[2]) / dist;
    AN.x = F[0] * FR.half * aspect * away + Math.sin(S.time * 0.05 + i * 2) * 0.5;
    AN.y = F[1] * FR.half * away * (i === 0 && aspect < 1.2 ? 1.6 : 1) + Math.sin(S.time * 0.07 + i) * 0.4;
    AN.z = F[2]; AN.size = F[3]; AN.lean = F[4]; AN.pitch = F[5]; AN.bg = 1; AN.phase = F[6]; AN.haze = F[7]; AN.glow = 0.3 + level * 0.7;
    drawAnimal(q);
  }

  // 3. The animal.
  AN.x = px; AN.y = py; AN.z = 0; AN.size = 1 + envMid.v * 0.05; AN.lean = FR.lean; AN.pitch = -0.30;
  AN.bg = 0; AN.phase = 0; AN.haze = 0; AN.glow = 0.30 + level * 0.95 + S.glow * 0.25;
  drawAnimal(q);

  // 4. Plankton, light only.
  gl.blendFunc(gl.ONE, gl.ONE);
  u = G.pPlank.u;
  gl.useProgram(G.pPlank.prog);
  partUniforms(u, cam, 0.9 * scale);
  var bw = FR.half * aspect * 3.4 + 2, bh = FR.half * 3.4 + 2;
  S.flowX %= bw; S.flowY %= bh; S.flowZ %= 12;
  gl.uniform3f(u.uBox, bw, bh, 12);
  gl.uniform3f(u.uFlow, S.flowX, S.flowY, S.flowZ);
  gl.uniform3f(u.uCtr, 0, 0, -2.6);
  gl.uniform3fv(u.uA, cA); gl.uniform3fv(u.uB, cB); gl.uniform3fv(u.uHot, cHot);
  gl.uniform4f(u.uPl, S.time, 0.16 + envTreble.v * 0.75, hat.pulse * (S.reduced ? 0.5 : 1.6), hat.count % 97);
  gl.uniform4f(u.uNear, bellAt[0], bellAt[1], bellAt[2], S.glow);
  partDraw(G.plank, Math.round(PLANKTON * Q_PLANK[q]));
  gl.disable(gl.BLEND);

  POST.time = S.time;
  postEnd(POST);
  govEnd(gov, dt);
}

// ── Canvas 2D fallback ──────────────────────────────────────────────────────
// The same animal as layered translucent paths. No blur filters: they are slow
// on exactly the machines that end up here. Every colour comes from the lifted
// theme colours, never the raw strings, and is rebuilt only when the album
// colours or the tile size change.
var D2 = { w: 0, h: 0, water: null, shaft: null, dome: null, halo: null, a: '', b: '', hot: '' };
function colours2d(ctx, th, w, h, unit) {
  colTheme(th);
  if (D2.water && !colT.changed && D2.w === w && D2.h === h) return;
  D2.w = w; D2.h = h;
  waterColours();
  animalColours(0.26, 0.20);
  D2.a = css2d(cA, 1); D2.b = css2d(cB, 1); D2.hot = css2d(cHot, 1);
  D2.water = ctx.createLinearGradient(0, 0, 0, h);
  D2.water.addColorStop(0, css2d(wTop, 0.55)); D2.water.addColorStop(0.55, css2d(wTop, 0.16)); D2.water.addColorStop(1, css2d(wDeep, 0.9));
  D2.shaft = ctx.createLinearGradient(0, 0, 0, h * 0.92);
  D2.shaft.addColorStop(0, css2d(wTop, 6)); D2.shaft.addColorStop(1, css2d(wTop, 6, 0));
  D2.dome = ctx.createRadialGradient(0, -unit * 0.15, unit * 0.1, 0, -unit * 0.05, unit * 1.12);
  D2.dome.addColorStop(0, css2d(cB, 0.75)); D2.dome.addColorStop(0.5, css2d(cB, 0.45)); D2.dome.addColorStop(0.82, css2d(cA, 0.6)); D2.dome.addColorStop(1, D2.a);
  D2.halo = ctx.createRadialGradient(0, -unit * 0.2, unit * 0.3, 0, -unit * 0.2, unit * 2.1);
  D2.halo.addColorStop(0, css2d(cA, 1, 0.55)); D2.halo.addColorStop(0.4, css2d(cA, 1, 0.20)); D2.halo.addColorStop(1, css2d(cA, 1, 0));
}

// How squeezed the bell was `age` seconds ago, read between two samples.
function pastSqueeze(age) {
  var x = Math.min(HIST - 2, age * HRATE), i = x | 0;
  return lerp(hist[i * 4 + 2], hist[i * 4 + 6], x - i);
}

// A companion far off in the murk: a dome, a lip and a few threads.
function far2d(ctx, i, w, h, level) {
  var F = FAR[i], r = h / 2 / FR.half * (i ? 0.36 : 0.5), c = 0.8 * stroke(S.bgPhase / TAU + F[6]), k, s, x;
  var lean = Math.min(1, (w - 2 * r) / Math.max(1, w));
  ctx.save();
  ctx.translate(w / 2 + F[0] * w / 2 * lean + 5 * Math.sin(S.time * 0.05 + i * 2), h / 2 - F[1] * h / 2 + 4 * Math.sin(S.time * 0.07 + i));
  ctx.rotate(-F[4]);
  var R = r * (1 - c * 0.26), lip = r * (0.12 + c * 0.12), a = (i ? 0.45 : 0.75) * (0.7 + 0.5 * level);
  ctx.strokeStyle = D2.b;
  ctx.lineWidth = 1;
  for (k = 0; k < 7; k++) {
    ctx.beginPath();
    ctx.moveTo((k - 3) / 3.3 * R, lip);
    for (s = 1; s <= 16; s++) {
      x = (k - 3) / 3.3 * R * (1 - 0.4 * s / 16) + swayAt(s / 16, k * 0.23 + i) * r;
      ctx.lineTo(x, lip + s / 16 * r * (1.7 + 0.5 * ((k * 3) % 4) / 3));
    }
    ctx.globalAlpha = a * 0.28;
    ctx.stroke();
  }
  dome2d(ctx, R, r * (0.80 + c * 0.14), lip, 1);
  ctx.fillStyle = D2.a; ctx.globalAlpha = a * 0.16; ctx.fill();
  ctx.strokeStyle = D2.a; ctx.globalAlpha = a * 0.50; ctx.stroke();
  ctx.restore();
}

function draw2d(f, dt) {
  var ctx = fallbackCtx(f);
  if (!ctx) return;
  var w = f.size.width, h = f.size.height;
  if (!(w > 0 && h > 0)) return;
  var i, k, x, y, s, u, layer;
  frameFor(w / h);
  var unit = h / 2 / FR.half, level = envLevel.v, c = S.c;
  colours2d(ctx, f.theme, w, h, unit);
  var A = D2.a, B = D2.b;
  ctx.globalAlpha = 1;
  ctx.fillStyle = D2.water;
  ctx.fillRect(0, 0, w, h);

  // Shafts of light from the surface: three nested sheets each, so the sides are soft.
  ctx.fillStyle = D2.shaft;
  for (i = 0; i < 6; i++) {
    var sx = w * (0.1 + i * 0.15 + 0.03 * Math.sin(S.time * 0.1 + i * 2)), sw = h * (0.05 + 0.04 * ((i * 7) % 3));
    ctx.globalAlpha = 0.030 + 0.015 * Math.sin(S.time * 0.23 + i * 1.7) + envBass.v * 0.02;
    for (layer = 0; layer < 3; layer++) {
      var m = 0.4 + layer * 0.45, mid = sx + sw * 0.5 + h * 0.1;
      ctx.beginPath();
      ctx.moveTo(sx - sw * 0.4 * m, 0); ctx.lineTo(sx + sw * 0.4 * m, 0); ctx.lineTo(mid + sw * 1.5 * m, h * 0.92); ctx.lineTo(mid - sw * 1.5 * m, h * 0.92);
      ctx.closePath();
      ctx.fill();
    }
  }
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  far2d(ctx, 1, w, h, level);
  far2d(ctx, 0, w, h, level);

  // Plankton, some near, some far.
  ctx.fillStyle = D2.hot;
  for (i = 0; i < 90; i++) {
    var s1 = (i * 0.61803) % 1, s2 = (i * 0.75487) % 1, s3 = (i * 0.56984) % 1;
    x = (s1 * w + S.time * 5 * (0.3 + s3) + 9 * Math.sin(S.time * 0.4 + i) + w) % w;
    y = (s2 * h + S.time * 8 * (0.3 + s3)) % h;
    ctx.globalAlpha = Math.min(1, (0.22 + envTreble.v * 0.6) * (0.35 + s3) * (0.7 + 0.3 * Math.sin(S.time * (1 + s1) + i)) + ((i + hat.count) % 9 === 0 ? hat.pulse * 0.7 : 0));
    ctx.beginPath();
    ctx.arc(x, y, 0.7 + s3 * s3 * 1.9, 0, TAU);
    ctx.fill();
  }

  // Body space: origin at the bell, -y is the way it swims.
  ctx.save();
  ctx.translate(w / 2 + FR.x * unit, h / 2 - FR.y * unit);
  ctx.rotate(-(FR.lean + S.roll));
  ctx.translate(0, -surge.x * unit);
  var R = unit * (1 + envMid.v * 0.05) * (1 - c * 0.26), top = unit * (0.80 + c * 0.14), lip = unit * (0.12 + c * 0.12);

  // Everything alive adds light to the water, so it can never be darker than it.
  ctx.globalCompositeOperation = 'lighter';
  ctx.fillStyle = D2.halo;
  ctx.globalAlpha = Math.min(1, 0.22 + level * 0.30 + S.glow * 0.22);
  ctx.fillRect(-unit * 2.2, -unit * 2.4, unit * 4.4, unit * 4.4);

  // Oral arms: filled, ruffled ribbons with a bright hem.
  for (i = 0; i < 4; i++) {
    var L = unit * (2.6 + 0.5 * ((i * 3) % 4) / 3) * FR.len / 5, bx = (i - 1.5) * R * 0.16;
    ctx.beginPath();
    for (k = -72; k <= 72; k++) {
      s = 1 - Math.abs(k) / 72;
      var sd = k < 0 ? -1 : 1;
      var wide = unit * 0.13 * Math.min(1, s * 6 + 0.25) * Math.pow(1 - s, 0.6) * (1 + 0.45 * Math.sin(s * 34 + sd * 1.7 + i * 2 - S.sway * 1.3) * (1 + snare.pulse));
      x = bx * (1 + s) + swayAt(s, i * 0.31 + 0.1) * unit * 0.7 + sd * wide; y = s * L;
      if (k === -72) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fillStyle = B; ctx.strokeStyle = B;
    ctx.globalAlpha = 0.15 + level * 0.16;
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.globalAlpha = 0.09 + level * 0.10;
    ctx.stroke();
    ctx.lineWidth = 1.1;
    ctx.globalAlpha = 0.50 + level * 0.35;
    ctx.stroke();
  }

  // Tentacles: nine strings with the waveform on them, eight plain ones.
  for (i = 0; i < 17; i++) {
    var str = i < 9, len = unit * FR.len * (str ? 0.95 : 0.6 + 0.4 * ((i * 5) % 7) / 6);
    u = str ? (i - 4) / 4.4 : (i - 12.5) / 4.1;
    ctx.beginPath();
    ctx.moveTo(u * R, lip);
    for (k = 1; k <= 96; k++) {
      s = k / 96;
      var late = 1 - pastSqueeze(s * len / unit * 0.21) * 0.24 + c * 0.24;
      x = u * R * late * (1 + 0.2 * s - 0.5 * s * s) + swayAt(s, i * 0.17) * unit;
      if (str) {
        var wx = 2 + i + s * 115, wi = wx | 0, wv = lerp(waveNow[wi], waveNow[wi + 1], wx - wi);
        x += wv * envWave.v * (S.reduced ? 0.22 : 0.40) * unit * smooth01(s / 0.55);
      }
      ctx.lineTo(x, lip + s * len);
    }
    ctx.strokeStyle = i % 2 ? A : B;
    ctx.globalAlpha = str ? 0.15 + level * 0.14 + S.glow * 0.12 : 0.22 + level * 0.14;
    ctx.lineWidth = str ? 5 : 1;
    ctx.stroke();
    if (str) { ctx.globalAlpha = Math.min(1, 0.55 + level * 0.3 + S.glow * 0.2); ctx.lineWidth = 1.5; ctx.stroke(); }
  }

  // Bell: outer skin, inner bell, canals, organs, lip.
  dome2d(ctx, R, top, lip, 1);
  ctx.fillStyle = D2.dome; ctx.globalAlpha = 0.24 + level * 0.12 + S.glow * 0.08; ctx.fill();
  ctx.strokeStyle = A; ctx.globalAlpha = 0.045 + S.glow * 0.035;
  for (layer = 1; layer < 6; layer++) { ctx.lineWidth = unit * 0.034 * layer; ctx.stroke(); }
  ctx.globalAlpha = 0.62; ctx.lineWidth = 1.8; ctx.stroke();
  dome2d(ctx, R * 0.86, top * 0.86, lip * 0.6, 0.5);
  ctx.fillStyle = B; ctx.globalAlpha = 0.10 + level * 0.08; ctx.fill();
  ctx.strokeStyle = B; ctx.globalAlpha = 0.30 + level * 0.15; ctx.lineWidth = 1; ctx.stroke();
  ctx.strokeStyle = D2.hot;
  for (i = 0; i < 8; i++) {
    u = Math.sin((i - 3.5) / 8 * Math.PI) * 0.94;
    ctx.beginPath();
    ctx.moveTo(u * R * 0.16, -top * 0.80);
    ctx.quadraticCurveTo(u * R * 0.92, -top * 0.62, u * R * 0.95, lip * 0.5);
    ctx.globalAlpha = Math.min(1, 0.12 + fan[i] * 0.45); ctx.lineWidth = 1 + fan[i];
    ctx.stroke();
  }
  ctx.strokeStyle = ctx.fillStyle = B;
  for (i = 0; i < 4; i++) {
    u = i - 1.5;
    ctx.beginPath();
    ctx.ellipse(u * R * 0.25, -top * (0.47 - 0.04 * u * u), R * (0.105 - 0.018 * Math.abs(u)), top * 0.095, u * 0.2, 0, TAU);
    ctx.globalAlpha = 0.10 + envBass.v * 0.30;
    ctx.fill();
    ctx.lineWidth = unit * 0.075;
    ctx.stroke();
    ctx.globalAlpha = 0.20 + envBass.v * 0.40; ctx.lineWidth = unit * 0.028;
    ctx.stroke();
  }
  ctx.fillStyle = D2.hot;
  for (i = 0; i < 9; i++) {
    u = (i - 4) / 4.3;
    var off = i / 9 - S.chase, lit = S.reduced ? 0 : snare.pulse * Math.exp(-off * off * 40);
    ctx.beginPath();
    ctx.arc(u * R, lip * (1.15 - 0.35 * u * u), unit * (0.014 + lit * 0.02) + 0.5, 0, TAU);
    ctx.globalAlpha = Math.min(1, 0.6 + lit);
    ctx.fill();
  }
  ctx.restore();
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
}
function css2d(c, k, a) {
  var r = Math.pow(clamp01(c[0] * k), 1 / 2.2) * 255, g = Math.pow(clamp01(c[1] * k), 1 / 2.2) * 255, b = Math.pow(clamp01(c[2] * k), 1 / 2.2) * 255;
  return 'rgba(' + (r | 0) + ',' + (g | 0) + ',' + (b | 0) + ',' + (a === undefined ? 1 : a) + ')';
}
function swayAt(s, sd) {
  return 0.26 * s * (0.35 + 0.65 * s) * (Math.sin(S.sway * 0.9 - s * 5.2 + sd * 6.3) + 0.55 * Math.sin(S.sway * 1.43 - s * 9.1 + sd * 17));
}
// A dome with a scalloped lip, in body space.
function dome2d(ctx, R, top, lip, lobe) {
  ctx.beginPath();
  ctx.moveTo(-R, lip * 0.6);
  ctx.bezierCurveTo(-R * 1.08, -top * 0.72, -R * 0.60, -top, 0, -top);
  ctx.bezierCurveTo(R * 0.60, -top, R * 1.08, -top * 0.72, R, lip * 0.6);
  for (var i = 0; i < 8; i++) {
    var a = 1 - (i + 0.5) / 4, b = 1 - (i + 1) / 4;
    ctx.quadraticCurveTo(a * R, lip * (1.5 + lobe * 0.9 - a * a * 0.6), b * R, lip * (1.15 - 0.55 * b * b));
  }
  ctx.closePath();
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
