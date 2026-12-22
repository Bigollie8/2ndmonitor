// Polyhedra 2.0 - a dark-glass crystal whose spikes are the spectrum, inside a
// slow galaxy of faceted solids.
//
// What you hear -> what you see:
//   spectrum  each of the crystal's 20 faces rises into a spike for its own
//             slice of the spectrum (a stellated icosahedron that reshapes
//             itself to the music); each orbiting shard swells and lights its
//             edges for its own slice too, bass on the inner ring, treble outside
//   bass      the crystal breathes and its inner light swells
//   kick      the crystal punches outward and settles on a spring, flashes, and
//             a shockwave travels out through the ring of shards
//   mids      how fast the ring orbits and undulates
//   snare     the shards' edges flare and their tumbling speeds up
//   treble    dust brightness and shard spin
//   hats      the dust twinkles
//   level     the halo behind the crystal and how far the camera leans in
//   silence   the crystal slowly ripples on its own; the ring keeps drifting
//
// This file is the worked example for docs/viz-kit: everything between a
// "//// KIT:name" line and its "//// /KIT:name" line is pasted unchanged from
// docs/viz-kit/kit.js. The bundle's own code starts at "POLYHEDRA" below.
// WebGL2 first; without it (and in the node tests) the Canvas 2D fallback at
// the bottom draws the same crystal as shaded, depth-sorted facets.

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

//// KIT:mesh (only meshMake, meshPlatonic, meshFacet)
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

// Hard-edged model from polygons: every face gets its own vertices, one flat
// normal, and `bary` coordinates for drawing crisp anti-aliased outlines in the
// fragment shader (see edgeLine() in KIT:glsl-light). Faces with more than
// three sides are fanned from their centre, and their bary is arranged so only
// the OUTLINE of the polygon reads as an edge, not the fan's spokes.
// Faces of a convex solid around the origin are re-wound outward automatically.
function meshFacet(poly, radius) {
  var P = [], N = [], B = [], r = radius || 1, v = poly.v;
  for (var i = 0; i < poly.f.length; i++) {
    var f = poly.f[i], n = f.length, cx = 0, cy = 0, cz = 0, k;
    for (k = 0; k < n; k++) { cx += v[f[k]][0]; cy += v[f[k]][1]; cz += v[f[k]][2]; }
    cx /= n; cy /= n; cz /= n;
    var a = v[f[0]], b = v[f[1]], c = v[f[2]];
    var nx = (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]);
    var ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
    var nz = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    var l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    var flip = nx * cx + ny * cy + nz * cz < 0;
    if (flip) { nx = -nx; ny = -ny; nz = -nz; }
    if (n === 3) {
      var o = flip ? [0, 2, 1] : [0, 1, 2];
      for (k = 0; k < 3; k++) {
        var p = v[f[o[k]]];
        P.push(p[0] * r, p[1] * r, p[2] * r); N.push(nx, ny, nz);
        B.push(k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0);
      }
    } else {
      for (k = 0; k < n; k++) {
        var p0 = v[f[k]], p1 = v[f[(k + 1) % n]];
        if (flip) { var sw = p0; p0 = p1; p1 = sw; }
        P.push(cx * r, cy * r, cz * r, p0[0] * r, p0[1] * r, p0[2] * r, p1[0] * r, p1[1] * r, p1[2] * r);
        N.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
        B.push(1, 1, 1, 0, 1, 1, 0, 1, 1); // only .x falls to 0, and only on the outline
      }
    }
  }
  var m = meshMake(P, N, null, null);
  m.bary = new Float32Array(B);
  return m;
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
// POLYHEDRA
// ════════════════════════════════════════════════════════════════════════════

// ── Shared state: audio envelopes and motion, used by BOTH renderers ────────
var envBass = envNew(0.04, 0.30), envMid = envNew(0.06, 0.40), envTreble = envNew(0.03, 0.22), envLevel = envNew(0.12, 0.7);
var kick = beatNew(0.26), snare = beatNew(0.28), hat = beatNew(0.18);
var idle = idleNew();
var punch = springNew(2.4, 0.32);          // the crystal's overshoot when a kick lands
var S = { mean: 0, time: 0, orbit: 0, spin: 0, wob: 0, yaw: 0.7, coreYaw: 0, coreRoll: 0, coreVel: 0, flash: 0, reduced: false };
var waves = new Float32Array(12);          // 3 shockwaves: front radius, strength, width, unused
var waveNext = 0;
for (var wi = 0; wi < 3; wi++) { waves[wi * 4] = 99; waves[wi * 4 + 2] = 1; }

function stepAudio(f, dt) {
  var b = f.bands || {}, o = f.onset || {};
  S.reduced = f.reducedMotion === true;
  envStep(envBass, b.bass || 0, dt);
  envStep(envMid, b.mid || 0, dt);
  envStep(envTreble, b.treble || 0, dt);
  envStep(envLevel, f.level || 0, dt);
  idleStep(idle, f.level || 0, dt);
  audSpectrum(f, dt, 0.025, 0.2);
  var sum = 0;
  for (var j = 0; j < 64; j++) sum += audSpec[j];
  S.mean = sum / 64;
  beatStep(kick, o.kick || 0, dt, 0.3);
  beatStep(snare, o.snare || 0, dt, 0.22);
  beatStep(hat, o.hat || 0, dt, 0.12);
  if (kick.hit) {
    // Reduced motion: no punch, no spin jolt, and a slow, faint wave.
    if (!S.reduced) { springKick(punch, kick.strength * 0.5); S.coreVel += kick.strength * 1.4; }
    waves[waveNext * 4] = 1.2;
    waves[waveNext * 4 + 1] = kick.strength * (S.reduced ? 0.25 : 1);
    waveNext = (waveNext + 1) % 3;
  }
  springStep(punch, 0, dt);
  // The flash follows the kick pulse but may only rise so fast when the user
  // asked for less flashing.
  var flashTarget = kick.pulse;
  S.flash += (flashTarget - S.flash) * expK(dt, S.reduced ? 0.5 : (flashTarget > S.flash ? 0.012 : 0.1));
  for (var i = 0; i < 3; i++) {
    waves[i * 4] += dt * (S.reduced ? 1.6 : 4.6);
    waves[i * 4 + 1] *= Math.exp(-dt / 0.75);
    waves[i * 4 + 2] = 0.55 + waves[i * 4] * 0.07;
  }
  var calm = S.reduced ? 0.5 : 1;
  S.time += dt;
  S.orbit += dt * (0.10 + envMid.v * 0.55 + envLevel.v * 0.15) * calm;
  S.spin += dt * (0.35 + envTreble.v * 1.6 + snare.pulse * 3.0 * calm);
  S.wob += dt * (0.3 + envMid.v * 1.2) * calm;
  S.yaw += dt * (0.045 + envLevel.v * 0.05) * calm;
  S.coreVel *= Math.exp(-dt / 0.45);
  S.coreYaw += dt * (0.10 + envMid.v * 0.35 + S.coreVel) * calm;
  S.coreRoll += dt * 0.05 * calm;
}

// The crystal: an icosahedron with every face split into three around a
// centre vertex ("apex") that the vertex shader pushes outward. Slots follow
// glMesh(): 0 = position, 1 = the face's direction, 2 = (is apex, spectrum
// position), 3 = bary with .z = 1 at the apex.
function coreMesh() {
  var ico = meshPlatonic('icosa'), P = [], D = [], U = [], B = [];
  for (var i = 0; i < 20; i++) {
    var fc = ico.f[i], a = ico.v[fc[0]], b = ico.v[fc[1]], c = ico.v[fc[2]];
    var gx = (a[0] + b[0] + c[0]) / 3, gy = (a[1] + b[1] + c[1]) / 3, gz = (a[2] + b[2] + c[2]) / 3;
    var l = Math.hypot(gx, gy, gz), nx = gx / l, ny = gy / l, nz = gz / l;
    // Scatter the spectrum over the solid (7 is coprime with 20) so neighbours
    // differ and the shape stays balanced instead of growing one loud side.
    var bin = 0.03 + 0.8 * (((i * 7) % 20) / 19);
    var e = [[a, b], [b, c], [c, a]];
    for (var k = 0; k < 3; k++) {
      var p0 = e[k][0], p1 = e[k][1];
      var cx = (p1[1] - p0[1]) * (gz - p0[2]) - (p1[2] - p0[2]) * (gy - p0[1]);
      var cy = (p1[2] - p0[2]) * (gx - p0[0]) - (p1[0] - p0[0]) * (gz - p0[2]);
      var cz = (p1[0] - p0[0]) * (gy - p0[1]) - (p1[1] - p0[1]) * (gx - p0[0]);
      if (cx * nx + cy * ny + cz * nz < 0) { var sw = p0; p0 = p1; p1 = sw; }
      P.push(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], gx, gy, gz);
      D.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
      U.push(0, bin, 0, bin, 1, bin);
      B.push(1, 0, 0, 0, 1, 0, 0, 0, 1);
    }
  }
  var m = meshMake(P, D, U, null);
  m.bary = new Float32Array(B);
  return m;
}

// ── WebGL renderer ──────────────────────────────────────────────────────────
var SHARD_KINDS = ['tetra', 'octa', 'cube', 'icosa', 'dodeca'];
var SHARDS_EACH = 96;                         // x5 kinds = 480 instanced solids
var DUST = 12000;
// Quality ladder, indexed by gov.level (0 = full).
var Q_SHARDS = [1, 1, 0.75, 0.6, 0.45], Q_DUST = [1, 1, 0.6, 0.4, 0.25], Q_MSAA = [4, 4, 4, 2, 0];

var VS_SHARD = [
  '#version 300 es',
  'precision highp float;',
  'layout(location = 0) in vec3 aPos;',
  'layout(location = 3) in vec3 aBary;',
  'layout(location = 4) in vec4 aI0;',      // orbit radius, phase, height, size
  'layout(location = 5) in vec4 aI1;',      // spin axis xyz, seed
  'uniform mat4 uViewProj;',
  'uniform sampler2D uSpec;',
  'uniform vec4 uMotion;',                  // orbit angle, spin angle, undulation phase, unused
  'uniform vec4 uWave[3];',                 // shockwaves: front radius, strength, width
  'out vec3 vW;',
  'out vec3 vBary;',
  'out vec4 vTint;',                        // spectrum position, energy, seed, wave
  'mat3 rotAxis(vec3 a, float t){',
  '  float c = cos(t), s = sin(t), k = 1.0 - c;',
  '  return mat3(k * a.x * a.x + c, k * a.x * a.y + s * a.z, k * a.x * a.z - s * a.y,',
  '              k * a.x * a.y - s * a.z, k * a.y * a.y + c, k * a.y * a.z + s * a.x,',
  '              k * a.x * a.z + s * a.y, k * a.y * a.z - s * a.x, k * a.z * a.z + c);',
  '}',
  'void main(){',
  '  float rad = aI0.x, seed = aI1.w;',
  '  float bin = clamp((rad - 2.0) / 3.2, 0.0, 1.0);',                 // inner ring = bass, outer = treble
  '  float e = texture(uSpec, vec2(0.03 + bin * 0.85, 0.5)).r;',
  '  e = min(pow(e, 1.3) * (1.0 + bin * 1.1), 1.0);',                            // treble is always quieter: tilt it up
  '  float w = 0.0;',
  '  for (int i = 0; i < 3; i++){ float d = (rad - uWave[i].x) / uWave[i].z; w += uWave[i].y * exp(-d * d); }',
  '  float ang = aI0.y + uMotion.x * (2.8 / (rad * sqrt(rad)));',     // inner shards orbit faster, like a real disc
  '  float r = rad + w * 0.5;',
  '  float y = aI0.z * (0.10 + rad * 0.07) * (1.0 + w * 1.5) + sin(ang * 2.0 + uMotion.z) * 0.05 * rad;',
  '  vec3 c = vec3(cos(ang) * r, y, sin(ang) * r);',
  '  float s = aI0.w * (0.8 + e * 0.8 + w * 0.5);',
  '  vec3 p = rotAxis(normalize(aI1.xyz), uMotion.y * (0.4 + seed * 1.2) + seed * 40.0) * (aPos * s) + c;',
  '  vW = p;',
  '  vBary = aBary;',
  '  vTint = vec4(bin, e, seed, w);',
  '  gl_Position = uViewProj * vec4(p, 1.0);',
  '}'
].join('\n');

var FS_SHARD = [
  '#version 300 es',
  'precision highp float;',
  'in vec3 vW;',
  'in vec3 vBary;',
  'in vec4 vTint;',
  'uniform vec3 uCamPos;',
  'uniform vec3 uColA, uColB, uColHot, uFogCol;',
  'uniform vec4 uCoreLight;',               // rgb = colour x intensity of the crystal's light
  'uniform vec4 uShP;',                     // fog density, edge gain, unused, unused
  'out vec4 o;',
  GLSL_LIGHT,
  'void main(){',
  '  vec3 V = normalize(uCamPos - vW);',
  '  vec3 N = flatNormal(vW);',
  '  if (dot(N, V) < 0.0) N = -N;',
  '  vec3 base = mix(uColA, uColB, smoothstep(0.1, 0.9, clamp(vTint.x + (vTint.z - 0.5) * 0.5, 0.0, 1.0)));',
  '  float ndv = max(dot(N, V), 0.0);',
  // Tinted metal: it shows the studio environment, coloured by its own hue.
  '  vec3 col = envStudio(reflect(-V, N)) * fresnel3(ndv, base * 0.8 + 0.09);',
  // Lit from inside the scene by the crystal at the origin: this is what ties
  // the swarm to the core, and why a kick is seen everywhere at once.
  '  vec3 L = -vW; float d2 = dot(L, L); L *= inversesqrt(d2);',
  '  col += pbrDirect(N, V, L, base, 0.38, 0.75, uCoreLight.rgb) * (2.4 / (1.0 + d2 * 0.3));',
  '  float e = vTint.y;',
  '  float line = edgeLine(vBary, 1.1);',
  '  col += mix(base, uColHot, 0.12 + e * 0.3) * line * (0.34 + e * e * uShP.y + vTint.w * 1.6);',
  '  col += base * (e * e * 0.06 + vTint.w * 0.15);',
  '  col = fogExp2(col, length(uCamPos - vW), uFogCol, uShP.x);',
  '  o = vec4(col, 1.0);',
  '}'
].join('\n');

var VS_CORE = [
  '#version 300 es',
  'precision highp float;',
  'layout(location = 0) in vec3 aPos;',
  'layout(location = 1) in vec3 aDir;',
  'layout(location = 2) in vec2 aApexBin;',
  'layout(location = 3) in vec3 aBary;',
  'uniform mat4 uViewProj;',
  'uniform mat4 uModel;',
  'uniform sampler2D uSpec;',
  'uniform vec4 uCoreP;',                   // scale, resting spike, spike gain, idle amount
  'uniform float uMean;',                   // average of the spectrum
  'uniform float uTime;',
  'out vec3 vW;',
  'out vec3 vBary;',
  'out vec2 vE;',
  'void main(){',
  '  float e = texture(uSpec, vec2(aApexBin.y, 0.5)).r;',
  '  e *= 1.0 + aApexBin.y * 1.3;',                                    // treble is always quieter: tilt it up
  '  e = clamp((e - uMean * 0.55) * 1.7, 0.0, 1.0);',                 // keep what stands out above the average
  '  e = e * sqrt(e);',
  // In silence the faces ripple slowly on their own, so it never freezes.
  '  float rest = uCoreP.w * (0.5 + 0.5 * sin(uTime * 0.7 + aApexBin.y * 43.0)) * 0.3;',
  '  float h = uCoreP.y + e * uCoreP.z + rest;',
  '  vec4 w = uModel * vec4((aPos + aDir * (aApexBin.x * h)) * uCoreP.x, 1.0);',
  '  vW = w.xyz;',
  '  vBary = aBary;',
  '  vE = vec2(e, aApexBin.y);',
  '  gl_Position = uViewProj * w;',
  '}'
].join('\n');

var FS_CORE = [
  '#version 300 es',
  'precision highp float;',
  'in vec3 vW;',
  'in vec3 vBary;',
  'in vec2 vE;',
  'uniform vec3 uCamPos;',
  'uniform vec3 uEdgeA, uEdgeB, uHot, uInner;',
  'uniform vec4 uGl;',                      // 0 = inside faces / 1 = outside faces, level, flash, unused
  'out vec4 o;',
  GLSL_LIGHT,
  'void main(){',
  '  vec3 V = normalize(uCamPos - vW);',
  '  vec3 N = flatNormal(vW);',
  '  if (dot(N, V) < 0.0) N = -N;',
  '  float ndv = max(dot(N, V), 0.0);',
  '  float F = fresnel(ndv, 0.08);',
  '  vec3 edgeCol = mix(uEdgeA, uEdgeB, vE.y);',
  '  vec3 refl = min(envStudio(reflect(-V, N)), vec3(1.6)) * mix(vec3(1.0), edgeCol, 0.6) * 0.62;',
  '  vec3 thru = envStudio(refract(-V, N, 0.67)) * edgeCol * 0.3;',            // what the glass bends through
  '  vec3 inner = uInner * (0.05 + uGl.y * 0.35 + uGl.z * 0.8) * ndv * exp(-dot(vW, vW) * 1.1);',   // light pools at the centre
  '  float e = vE.x;',
    // Two kinds of line: the original icosahedron's edges (bary.z = 0), and the
  // ridges running up each spike (bary.x or .y = 0), lit by that face's band.
  '  float baseLine = 1.0 - smoothstep(0.0, max(fwidth(vBary.z), 1e-5) * 1.7, vBary.z);',
  '  float rd = min(vBary.x, vBary.y);',
  '  float ridge = 1.0 - smoothstep(0.0, max(fwidth(rd), 1e-5) * 1.5, rd);',
  '  float tip = vBary.z * vBary.z; tip *= tip;',
  '  vec3 em = edgeCol * (baseLine * (0.45 + uGl.y * 1.6) + ridge * (0.22 + e * 3.2));',
  '  em += mix(edgeCol, uHot, 0.5) * tip * (e * 4.0 + uGl.z * 1.0);',  // loud spikes glow hot at the tip
  '  if (uGl.x < 0.5) {',
  '    o = vec4(em * 0.4 + inner * 0.5 + refl * F * 0.12, 0.0);',     // far side, seen through the glass: pure light
  '  } else {',
  '    o = vec4(uInner * 0.012 + refl * F + (thru + inner) * (1.0 - F) + em, mix(0.72, 0.98, pow(1.0 - ndv, 1.5)));',
  '  }',
  '}'
].join('\n');

var VS_HEART = [
  '#version 300 es',
  'precision highp float;',
  'layout(location = 0) in vec3 aPos;',
  'layout(location = 3) in vec3 aBary;',
  'uniform mat4 uViewProj;',
  'uniform mat4 uModel;',
  'out vec3 vW;',
  'out vec3 vBary;',
  'void main(){ vec4 w = uModel * vec4(aPos, 1.0); vW = w.xyz; vBary = aBary; gl_Position = uViewProj * w; }'
].join('\n');

var FS_HEART = [
  '#version 300 es',
  'precision highp float;',
  'in vec3 vW;',
  'in vec3 vBary;',
  'uniform vec3 uCamPos;',
  'uniform vec4 uGlow;',                    // rgb x intensity
  'uniform vec3 uHot;',
  'out vec4 o;',
  GLSL_LIGHT,
  'void main(){',
  '  vec3 V = normalize(uCamPos - vW);',
  '  vec3 N = flatNormal(vW);',
  '  if (dot(N, V) < 0.0) N = -N;',
  '  float ndv = max(dot(N, V), 0.0);',
  '  vec3 col = uGlow.rgb * (0.35 + 0.65 * ndv * ndv) + uHot * edgeLine(vBary, 1.0) * uGlow.a;',
  '  o = vec4(col, 1.0);',
  '}'
].join('\n');

var FS_BG = [
  '#version 300 es',
  'precision highp float;',
  'in vec2 vUv;',
  'in vec3 vRay;',
  'uniform vec3 uBg, uGlowA, uGlowB;',
  'uniform vec4 uBgP;',                     // time, level, flash, aspect
  'out vec4 o;',
  GLSL_NOISE,
  'void main(){',
  '  vec3 d = normalize(vRay);',
  '  vec2 q = vUv - 0.5; q.x *= uBgP.w;',
  '  float r2 = dot(q, q);',
  '  vec3 c = uBg;',
  '  c += uGlowA * exp(-r2 * 16.0) * (0.05 + uBgP.y * 0.16 + uBgP.z * 0.2);',   // halo behind the crystal
  '  c += uGlowB * exp(-sqrt(r2) * 2.2) * (0.02 + uBgP.y * 0.03);',
  // A faint nebula fixed in WORLD space, so it slides past as the camera
  // orbits: the cheapest parallax there is.
  '  float n = fbm3(d * 2.3 + vec3(0.0, uBgP.x * 0.015, 0.0), 4);',
  '  n = smoothstep(0.42, 0.85, n);',
  '  c += mix(uGlowB, uGlowA, n) * n * (0.025 + uBgP.y * 0.04);',
  '  o = vec4(c, 1.0);',
  '}'
].join('\n');

var DUST_GLSL = [
  'uniform vec4 uDust;',                    // orbit angle, time, hat pulse, treble
  'uniform vec3 uDustA, uDustB;',
  'void particle(in vec4 s, out vec3 pos, out float size, out vec4 col){',
  '  float rad = 1.5 + 6.8 * sqrt(s.x);',
  '  float ang = s.y * 6.2831853 + uDust.x * (2.2 / (rad * sqrt(rad)));',
  '  float y = (s.z - 0.5) * (0.2 + rad * 0.2) + sin(uDust.y * 0.35 + s.w * 40.0) * 0.07;',
  '  pos = vec3(cos(ang) * rad, y, sin(ang) * rad);',
  '  float tw = 0.5 + 0.5 * sin(uDust.y * (0.8 + s.w * 3.0) + s.w * 90.0);',
  '  tw *= tw; tw *= tw;',
  '  size = 0.008 + 0.022 * s.w * s.w;',
  '  col = vec4(mix(uDustA, uDustB, s.z), 0.14 + uDust.w * 0.6 + tw * (0.7 + uDust.z * 5.0));',
  '}'
].join('\n');

var G = null, glFailed = false, builtGen = -1;
var cam = camNew(28, 0.2, 80);
var gov = govNew({ budgetMs: 9 });
var POST = { exposure: 1.0, bloom: 0.6, threshold: 1.0, knee: 0.6, radius: 1.0, vignette: 0.42, grain: 0.035, aberration: 0, saturation: 1.06, time: 0 };
var mModel = m4(), mHeart = m4();
var cA = new Float32Array(3), cB = new Float32Array(3), cC = new Float32Array(3), cD = new Float32Array(3);
var KEY_DIR = [0.45, 0.72, 0.52], FILL_DIR = [-0.74, 0.12, -0.66];

function buildGL() {
  var g = { shards: [] }, i, k;
  postInit({ samples: 4, levels: 5 });
  g.pBg = glProgram(GLSL_RAY_VS, FS_BG, 'background');
  g.pShard = glProgram(VS_SHARD, FS_SHARD, 'shards');
  g.pCore = glProgram(VS_CORE, FS_CORE, 'crystal');
  g.pHeart = glProgram(VS_HEART, FS_HEART, 'heart');
  g.pDust = glProgram(GLSL_PART_VS_HEAD + DUST_GLSL + GLSL_PART_VS_MAIN, GLSL_PART_FS, 'dust');
  g.core = glMesh(coreMesh());
  g.heart = glMesh(meshFacet(meshPlatonic('octa'), 1));
  // One instance buffer for all five kinds of shard; each kind reads its own slice.
  var n = SHARDS_EACH * SHARD_KINDS.length, data = new Float32Array(n * 8), seed = 0x9e3779b1;
  function rnd() { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 4294967296; }
  for (i = 0; i < n; i++) {
    var r = 2.0 + 3.2 * rnd();
    r += 0.22 * Math.sin(r * 4.2);                     // gather into loose rings with gaps
    var ax = rnd() * 2 - 1, ay = rnd() * 2 - 1, az = rnd() * 2 - 1, big = rnd();
    data[i * 8] = r;
    data[i * 8 + 1] = rnd() * Math.PI * 2;
    data[i * 8 + 2] = rnd() + rnd() - 1;               // height: mostly near the plane
    data[i * 8 + 3] = 0.06 + 0.13 * big * big * big;   // a few large, many small
    data[i * 8 + 4] = ax; data[i * 8 + 5] = ay; data[i * 8 + 6] = az + 0.001;
    data[i * 8 + 7] = rnd();
  }
  var inst = null;
  for (k = 0; k < SHARD_KINDS.length; k++) {
    var m = glMesh(meshFacet(meshPlatonic(SHARD_KINDS[k]), 1));
    inst = glInstances(m, inst || data, [[4, 4], [5, 4]], 8, k * SHARDS_EACH);
    g.shards.push(m);
  }
  g.dust = partNew(DUST);
  return g;
}

// envStudio()'s uniforms for one program: a dark studio tinted by the theme.
function setEnv(pu) {
  colScale(cC, colT.bg, 2.5);
  colMix(cD, colT.accent2, colT.support, 0.5); colScale(cD, cD, 0.22);
  gl.uniform3f(pu.uEnvLow, cC[0], cC[1], cC[2]);
  gl.uniform3f(pu.uEnvMid, cD[0], cD[1], cD[2]);
  gl.uniform3f(pu.uEnvHigh, colT.accent[0] * 0.1 + 0.02, colT.accent[1] * 0.1 + 0.02, colT.accent[2] * 0.1 + 0.02);
  gl.uniform4f(pu.uEnvKey, KEY_DIR[0], KEY_DIR[1], KEY_DIR[2], 0);
  gl.uniform3f(pu.uEnvKeyCol, colT.hot[0] * 1.1, colT.hot[1] * 1.1, colT.hot[2] * 1.1);
  gl.uniform4f(pu.uEnvFill, FILL_DIR[0], FILL_DIR[1], FILL_DIR[2], 0);
  gl.uniform3f(pu.uEnvFillCol, colT.accent2[0] * 0.7, colT.accent2[1] * 0.7, colT.accent2[2] * 0.7);
}

function drawGL(f, dt) {
  if (builtGen !== glGen) {
    // First frame, or the context came back: (re)build every GPU object.
    try { G = buildGL(); builtGen = glGen; } catch (err) {
      if (gl.isContextLost()) return;   // lost while building: try again once it is back
      glFailed = true; G = null;
      if (typeof console !== 'undefined') console.error('polyhedra: WebGL set-up failed, using 2D. ' + (err && err.message));
      return;
    }
  }
  var level = envLevel.v, bass = envBass.v, flash = S.flash;
  var u, i, q = gov.level;
  colTheme(f.theme);

  govBegin(gov);
  // Internal resolution: never above 1440 lines (4K tiles), times the governor.
  var scale = Math.min(1, 1440 / glH) * gov.scale;
  postSamples(Q_MSAA[q]);
  postResize(Math.round(glW * scale), Math.round(glH * scale));

  // Camera: fit the ring to whatever shape the tile is. Tall tiles look down
  // on the ring, wide strips look across it.
  var aspect = glW / glH, tall = clamp01((1.3 - aspect) / 0.8);
  var pitch = lerp(0.25, 0.85, tall) + Math.sin(S.time * 0.11) * 0.04;
  var dist = camFit(cam, lerp(4.6, 3.0, tall), 2.3, aspect);
  dist *= 1 - level * 0.04 - (S.reduced ? 0 : punch.x * 0.035);
  camOrbit(cam, S.yaw, pitch, dist);
  camUpdate(cam, aspect);

  audTexUpdate(f);
  glBindTex(0, audTex.spec);

  // Lighting colours, all derived from the theme.
  var coreI = 0.2 + level * 0.6 + bass * 0.3 + flash * 1.6;
  colMix(cA, colT.accent, colT.highlight, 0.35);        // the crystal's inner light
  colScale(cB, colT.bg, 1.6);                           // fog = background
  postBegin();
  gl.disable(gl.BLEND);
  gl.disable(gl.DEPTH_TEST);
  gl.depthMask(true);
  gl.clearDepth(1);
  gl.clear(gl.DEPTH_BUFFER_BIT);

  // 1. Background (covers every pixel, so no colour clear is needed).
  u = G.pBg.u;
  gl.useProgram(G.pBg.prog);
  gl.uniformMatrix4fv(u.uInvViewProj, false, cam.invViewProj);
  gl.uniform3fv(u.uBg, colT.bg);
  gl.uniform3fv(u.uGlowA, colT.accent);
  gl.uniform3fv(u.uGlowB, colT.accent2);
  gl.uniform4f(u.uBgP, S.time, level, flash, aspect);
  glDrawFullscreen();

  // 2. The swarm: five instanced draws, opaque.
  gl.enable(gl.DEPTH_TEST);
  gl.depthFunc(gl.LEQUAL);
  gl.enable(gl.CULL_FACE);
  gl.cullFace(gl.BACK);
  u = G.pShard.u;
  gl.useProgram(G.pShard.prog);
  gl.uniformMatrix4fv(u.uViewProj, false, cam.viewProj);
  gl.uniform3fv(u.uCamPos, cam.eye);
  gl.uniform1i(u.uSpec, 0);
  gl.uniform4f(u.uMotion, S.orbit, S.spin, S.wob, 0);
  gl.uniform4fv(u.uWave, waves);
  gl.uniform3fv(u.uColA, colT.main);
  gl.uniform3fv(u.uColB, colT.contrast);
  gl.uniform3fv(u.uColHot, colT.hot);
  gl.uniform3fv(u.uFogCol, cB);
  gl.uniform4f(u.uCoreLight, cA[0] * coreI, cA[1] * coreI, cA[2] * coreI, 0);
  gl.uniform4f(u.uShP, 0.83 / (dist + 5), 2.0 + snare.pulse * 3.5, 0, 0);
  setEnv(u);
  var each = Math.max(8, Math.round(SHARDS_EACH * Q_SHARDS[q]));
  for (i = 0; i < G.shards.length; i++) glDraw(G.shards[i], each);

  // 3. The heart: a small bright solid inside the crystal, counter-rotating.
  var coreScale = 1 + bass * 0.10 + (S.reduced ? 0 : punch.x * 0.16);
  m4Model(mModel, 0, 0, 0, S.coreYaw, 0.42 + Math.sin(S.time * 0.17) * 0.12, S.coreRoll, 1);
  m4Model(mHeart, 0, 0, 0, -S.coreYaw * 1.7, S.time * 0.31, 0.4, 0.26 + bass * 0.10 + flash * 0.10);
  u = G.pHeart.u;
  gl.useProgram(G.pHeart.prog);
  gl.uniformMatrix4fv(u.uViewProj, false, cam.viewProj);
  gl.uniformMatrix4fv(u.uModel, false, mHeart);
  gl.uniform3fv(u.uCamPos, cam.eye);
  var heartI = 1.6 + level * 2.6 + flash * 5.0;
  gl.uniform4f(u.uGlow, cA[0] * heartI, cA[1] * heartI, cA[2] * heartI, 0.5 + flash * 1.2);
  gl.uniform3fv(u.uHot, colT.hot);
  glDraw(G.heart);

  // 4. The crystal, as glass: far faces first (light only), then near faces
  //    blended over everything behind them.
  u = G.pCore.u;
  gl.useProgram(G.pCore.prog);
  gl.uniformMatrix4fv(u.uViewProj, false, cam.viewProj);
  gl.uniformMatrix4fv(u.uModel, false, mModel);
  gl.uniform3fv(u.uCamPos, cam.eye);
  gl.uniform1i(u.uSpec, 0);
  gl.uniform1f(u.uTime, S.time);
  gl.uniform4f(u.uCoreP, coreScale, 0.10, 1.25, idle.v);
  gl.uniform1f(u.uMean, S.mean);
  gl.uniform3fv(u.uEdgeA, colT.accent);
  gl.uniform3fv(u.uEdgeB, colT.accent2);
  gl.uniform3fv(u.uHot, colT.hot);
  gl.uniform3fv(u.uInner, cA);
  setEnv(u);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.depthMask(false);
  gl.cullFace(gl.FRONT);
  gl.uniform4f(u.uGl, 0, level, flash, 0);
  glDraw(G.core);
  gl.depthMask(true);
  gl.cullFace(gl.BACK);
  gl.uniform4f(u.uGl, 1, level, flash, 0);
  glDraw(G.core);

  // 5. Dust: additive, tested against depth but never writing it.
  gl.depthMask(false);
  gl.disable(gl.CULL_FACE);
  gl.blendFunc(gl.ONE, gl.ONE);
  u = G.pDust.u;
  gl.useProgram(G.pDust.prog);
  partUniforms(u, cam, 1.1 * scale);
  gl.uniform4f(u.uDust, S.orbit, S.time, hat.pulse, envTreble.v);
  gl.uniform3fv(u.uDustA, colT.accent);
  gl.uniform3fv(u.uDustB, colT.accent2);
  partDraw(G.dust, Math.round(DUST * Q_DUST[q]));
  gl.disable(gl.BLEND);
  gl.depthMask(true);

  // 6. Bloom, tone mapping, vignette and grain, out to the screen.
  POST.time = S.time;
  POST.exposure = 1.0 + flash * (S.reduced ? 0.03 : 0.12);
  postEnd(POST);
  govEnd(gov, dt);
}

// ── Canvas 2D fallback ──────────────────────────────────────────────────────
// The same crystal as flat-shaded, depth-sorted facets, with a ring of small
// diamonds. No per-frame allocation: every array below is made once.
var ICO2 = meshPlatonic('icosa');
var F2 = {
  pts: new Float32Array(32 * 3),      // 12 corners + 20 apexes, rotated
  sx: new Float32Array(32), sy: new Float32Array(32),
  tri: new Uint8Array(60 * 3), bin: new Uint8Array(60),
  order: new Uint8Array(60), depth: new Float32Array(60), shade: new Float32Array(60),
  glow: null, glowKey: ''
};
(function () {
  for (var i = 0; i < 20; i++) {
    var fc = ICO2.f[i];
    for (var k = 0; k < 3; k++) {
      var t = (i * 3 + k) * 3;
      F2.tri[t] = fc[k]; F2.tri[t + 1] = fc[(k + 1) % 3]; F2.tri[t + 2] = 12 + i;
      F2.bin[i * 3 + k] = Math.round(2 + 49 * (((i * 7) % 20) / 19));
      F2.order[i * 3 + k] = i * 3 + k;
    }
  }
})();

function draw2d(f, dt) {
  var ctx = fallbackCtx(f);
  if (!ctx) return;
  var w = f.size.width, h = f.size.height;
  if (!(w > 0 && h > 0)) return;
  var theme = f.theme || {}, accent = theme.accent || '#7c8cdc', accent2 = theme.accent2 || '#dc7c8c';
  var level = envLevel.v, bass = envBass.v, i, k;
  var cx = w / 2, cy = h / 2, unit = Math.min(w / 5.2, h / 4.4);

  ctx.globalAlpha = 1;
  ctx.fillStyle = '#05060a';
  ctx.fillRect(0, 0, w, h);
  // Halo: one cached gradient per size and colour, faded with globalAlpha.
  var key = accent + '|' + w + '|' + h;
  if (F2.glowKey !== key) {
    F2.glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, unit * 2.6);
    F2.glow.addColorStop(0, accent);
    F2.glow.addColorStop(1, 'rgba(0,0,0,0)');
    F2.glowKey = key;
  }
  ctx.globalAlpha = Math.min(0.6, 0.10 + level * 0.3 + S.flash * 0.2);
  ctx.fillStyle = F2.glow;
  ctx.fillRect(0, 0, w, h);

  // Rotate the 12 corners and the 20 apexes (centroid pushed out by its band).
  m4Model(mModel, 0, 0, 0, S.coreYaw, 0.42 + Math.sin(S.time * 0.17) * 0.12, S.coreRoll, 1);
  var m = mModel, scale = 1 + bass * 0.10 + (S.reduced ? 0 : punch.x * 0.16);
  for (i = 0; i < 32; i++) {
    var x, y, z;
    if (i < 12) { x = ICO2.v[i][0]; y = ICO2.v[i][1]; z = ICO2.v[i][2]; }
    else {
      var fc = ICO2.f[i - 12], a = ICO2.v[fc[0]], b = ICO2.v[fc[1]], c = ICO2.v[fc[2]];
      var e = audSpec[F2.bin[(i - 12) * 3]];
      var rest = idle.v * (0.5 + 0.5 * Math.sin(S.time * 0.7 + i * 2.1)) * 0.3;
      e = clamp01((e - S.mean * 0.55) * 1.7); e *= Math.sqrt(e);
      var push = 1 + (0.10 + e * 1.25 + rest) / 0.7947;   // 0.7947 = centroid distance
      x = (a[0] + b[0] + c[0]) / 3 * push; y = (a[1] + b[1] + c[1]) / 3 * push; z = (a[2] + b[2] + c[2]) / 3 * push;
    }
    var X = (m[0] * x + m[4] * y + m[8] * z) * scale, Y = (m[1] * x + m[5] * y + m[9] * z) * scale, Z = (m[2] * x + m[6] * y + m[10] * z) * scale;
    var p = 7 / (7 - Z);
    F2.pts[i * 3] = X; F2.pts[i * 3 + 1] = Y; F2.pts[i * 3 + 2] = Z;
    F2.sx[i] = cx + X * p * unit; F2.sy[i] = cy - Y * p * unit;
  }

  ring2d(ctx, f, cx, cy, unit, accent, accent2, false);    // the far half of the ring

  // Facets: depth and light per triangle, then an insertion sort (the order
  // barely changes between frames, so this is close to linear).
  for (i = 0; i < 60; i++) {
    var i0 = F2.tri[i * 3] * 3, i1 = F2.tri[i * 3 + 1] * 3, i2 = F2.tri[i * 3 + 2] * 3, P = F2.pts;
    var ux = P[i1] - P[i0], uy = P[i1 + 1] - P[i0 + 1], uz = P[i1 + 2] - P[i0 + 2];
    var vx = P[i2] - P[i0], vy = P[i2 + 1] - P[i0 + 1], vz = P[i2 + 2] - P[i0 + 2];
    var nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, l = Math.hypot(nx, ny, nz) || 1;
    F2.depth[i] = P[i0 + 2] + P[i1 + 2] + P[i2 + 2];
    F2.shade[i] = nz / l < 0 ? -1 : 0.12 + 0.88 * Math.max(0, (nx * 0.42 + ny * 0.66 + nz * 0.62) / l);
  }
  for (i = 1; i < 60; i++) {
    var o = F2.order[i], d = F2.depth[o];
    for (k = i - 1; k >= 0 && F2.depth[F2.order[k]] > d; k--) F2.order[k + 1] = F2.order[k];
    F2.order[k + 1] = o;
  }
  ctx.lineJoin = 'round';
  for (i = 0; i < 60; i++) {
    var t = F2.order[i], sh = F2.shade[t];
    if (sh < 0) continue;                                  // facing away
    var q0 = F2.tri[t * 3], q1 = F2.tri[t * 3 + 1], q2 = F2.tri[t * 3 + 2], en = audSpec[F2.bin[t]];
    ctx.beginPath();
    ctx.moveTo(F2.sx[q0], F2.sy[q0]); ctx.lineTo(F2.sx[q1], F2.sy[q1]); ctx.lineTo(F2.sx[q2], F2.sy[q2]);
    ctx.closePath();
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#0a0c14';
    ctx.fill();
    ctx.globalAlpha = Math.min(0.9, sh * (0.22 + level * 0.25) + en * 0.35);
    ctx.fillStyle = (t / 3 | 0) % 2 ? accent : accent2;
    ctx.fill();
    ctx.globalAlpha = Math.min(1, 0.35 + en * 0.9 + S.flash * 0.3);
    ctx.lineWidth = 1 + en * 1.6;
    ctx.strokeStyle = (t / 3 | 0) % 2 ? accent2 : accent;
    ctx.stroke();
  }
  ring2d(ctx, f, cx, cy, unit, accent, accent2, true);     // the near half
  ctx.globalAlpha = 1;
}

// 48 diamonds on a tilted ring; `front` picks which half to draw.
function ring2d(ctx, f, cx, cy, unit, accent, accent2, front) {
  // Spread the ring to the tile's width: wide strips get a wide ring.
  var spread = Math.max(0.5, Math.min(1, f.size.width / (unit * 11)));
  for (var i = 0; i < 48; i++) {
    var s = (i * 0.61803399) % 1, rad = 2.1 + 3.0 * ((i * 0.38196601) % 1);
    var ang = i * 2.39996 + S.orbit * (2.8 / (rad * Math.sqrt(rad)));
    var z = Math.sin(ang) * rad;
    if ((z > 0) !== front) continue;
    var bin = Math.min(63, Math.round(2 + (rad - 2) / 3.2 * 52)), e = Math.min(1, audSpec[bin] * (1 + (rad - 2) / 3.2 * 1.1));
    var wave = 0;
    for (var k = 0; k < 3; k++) { var d = (rad - waves[k * 4]) / waves[k * 4 + 2]; wave += waves[k * 4 + 1] * Math.exp(-d * d); }
    var p = 7 / (7 - z * 0.35), r = (rad + wave * 0.5) * spread;
    var x = cx + Math.cos(ang) * r * p * unit, y = cy + (z * 0.2 * spread + (s - 0.5) * 0.3) * p * unit;
    var size = unit * (0.045 + 0.075 * s) * (0.7 + e * 1.0 + wave * 0.6) * p, rot = S.spin * (0.4 + s) + i;
    var ca = Math.cos(rot) * size, sa = Math.sin(rot) * size;
    ctx.beginPath();
    ctx.moveTo(x + ca, y + sa); ctx.lineTo(x - sa * 0.6, y + ca * 0.6); ctx.lineTo(x - ca, y - sa); ctx.lineTo(x + sa * 0.6, y - ca * 0.6);
    ctx.closePath();
    ctx.globalAlpha = Math.min(1, (front ? 0.45 : 0.22) + e * 0.5 + wave * 0.5);
    ctx.fillStyle = i % 2 ? accent : accent2;
    ctx.fill();
  }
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
