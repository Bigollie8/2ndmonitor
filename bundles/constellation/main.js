// Constellation: a cloud of stars joined by threads of light, in real depth.
//
// The behaviour is the one it always had: stars wander around a home position,
// link to near neighbours, scatter when a kick lands and spring back. Now the
// cloud is a 3D web of hubs and filaments that the camera floats inside.
//
//   kick    a shockwave leaves the heart star, pushes stars, lights threads
//   snare   the threads are plucked and shiver, stars are jolted
//   hat     a handful of small stars spark
//   bass    star size and glow, brightness of the gas clouds
//   mid     how far a star can reach: loud mids knit the web together
//   treble  twinkle of the deep field, glints along the threads
//   level   camera drift, focus, overall light
//   spectrum  each hub star has its own band and glows with it
//
// Simulation runs on the CPU (typed arrays, nothing allocated per frame) and
// is shared by the WebGL2 renderer and the Canvas 2D fallback.
// Blocks between "//// KIT:name" lines are pasted from docs/viz-kit/kit.js.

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



// ═══════════════════════════════════════════════════════════
// CONSTELLATION
// ═══════════════════════════════════════════════════════════
// World units: at the focus plane one unit is one tile height.

var MAX_N = 560;            // stars
var SLOTS = 8, WANT = 6;    // links a star can hold / aims for (spares let old links fade out)
var HUBS = 22;              // bright anchor stars; number 0 is the heart, at the centre
var MAX_LINK = MAX_N * SLOTS, MAX_TRI = 520;

// ── Audio and motion state, used by BOTH renderers ──────────────────────────
var envBass = envNew(0.04, 0.30), envMid = envNew(0.07, 0.45), envTreble = envNew(0.03, 0.22), envLevel = envNew(0.12, 0.8);
var kick = beatNew(0.26), snare = beatNew(0.28), hat = beatNew(0.16);
var S = { time: 0, yaw: 0.35, flash: 0, pluck: 0, pluckT: 0, mean: 0, reduced: false, n: 0, R: 0, aspect: 0, reach: 0.2, links: 0, tris: 0, slice: 0 };
var waves = new Float32Array(12);          // 3 shockwaves: front radius, strength, width, age
var waveNext = 0;
for (var wi = 0; wi < 3; wi++) { waves[wi * 4] = 99; waves[wi * 4 + 2] = 1; }

// ── The stars ───────────────────────────────────────────────────────────────
var bx = new Float32Array(MAX_N), by = new Float32Array(MAX_N), bz = new Float32Array(MAX_N);    // place in a unit disc
var hx = new Float32Array(MAX_N), hy = new Float32Array(MAX_N), hz = new Float32Array(MAX_N);    // home right now
var px = new Float32Array(MAX_N), py = new Float32Array(MAX_N), pz = new Float32Array(MAX_N);    // position
var vx = new Float32Array(MAX_N), vy = new Float32Array(MAX_N), vz = new Float32Array(MAX_N);    // velocity per 1/60 s
var ph = new Float32Array(MAX_N * 3), wf = new Float32Array(MAX_N * 3);                          // wander phase and speed
var sz = new Float32Array(MAX_N), tint = new Uint8Array(MAX_N), spark = new Float32Array(MAX_N), glow = new Float32Array(MAX_N);
var nbId = new Int16Array(MAX_N * SLOTS).fill(-1), nbA = new Float32Array(MAX_N * SLOTS), nbOn = new Uint8Array(MAX_N * SLOTS);
var nearId = new Int16Array(WANT), nearD = new Float32Array(WANT);
var linkBuf = new Float32Array(MAX_LINK * 8), triBuf = new Float32Array(MAX_TRI * 12), nodeBuf = new Float32Array(MAX_N * 8);

var seed = 0x2f6e2b1;
function rnd() { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 4294967296; }
function rndG() { return (rnd() + rnd() + rnd() - 1.5) * 0.82; }

(function plant() {
  var i, j, k, tries;
  // Hubs: spread out by keeping the best of a few throws ("best candidate").
  for (i = 1; i < HUBS; i++) {
    var best = -1;
    for (tries = 0; tries < 14; tries++) {
      var a = rnd() * 6.2832, r = Math.sqrt(rnd()) * 0.96, x = Math.sin(a) * r, z = Math.cos(a) * r, y = (rnd() - 0.5) * 0.86, near = 9;
      for (j = 0; j < i; j++) near = Math.min(near, Math.hypot(x - bx[j], (y - by[j]) * 0.7, z - bz[j]));
      if (near > best) { best = near; bx[i] = x; by[i] = y; bz[i] = z; }
    }
  }
  // Filaments: every hub reaches to its two or three nearest hubs.
  var fa = [], fb = [];
  for (i = 0; i < HUBS; i++) {
    var order = [];
    for (j = 0; j < HUBS; j++) if (j !== i) order.push([Math.hypot(bx[i] - bx[j], by[i] - by[j], bz[i] - bz[j]), j]);
    order.sort(function (p, q) { return p[0] - q[0]; });
    for (k = 0; k < (i ? 2 : 5); k++) if (k > 0 || order[k][1] > i || !i) { fa.push(i); fb.push(order[k][1]); }
  }
  // Everything else: strung along filaments, gathered at hubs, or loose.
  for (i = HUBS; i < MAX_N; i++) {
    var kind = rnd(), s;
    if (kind < 0.56) {
      k = (rnd() * fa.length) | 0; s = rnd();
      var bow = Math.sin(s * 3.1416) * 0.06 * Math.sin(k * 7.3);
      bx[i] = lerp(bx[fa[k]], bx[fb[k]], s) + rndG() * 0.055 + bow;
      by[i] = lerp(by[fa[k]], by[fb[k]], s) + rndG() * 0.09 - bow;
      bz[i] = lerp(bz[fa[k]], bz[fb[k]], s) + rndG() * 0.055;
    } else if (kind < 0.74) {
      k = (rnd() * HUBS) | 0;
      bx[i] = bx[k] + rndG() * 0.13; by[i] = by[k] + rndG() * 0.22; bz[i] = bz[k] + rndG() * 0.13;
    } else {
      var a2 = rnd() * 6.2832, r2 = Math.sqrt(rnd());
      bx[i] = Math.sin(a2) * r2; bz[i] = Math.cos(a2) * r2; by[i] = (rnd() - 0.5) * 1.05;
    }
  }
  for (i = 0; i < MAX_N; i++) {
    var u = rnd();
    sz[i] = i === 0 ? 0.0125 : i < HUBS ? 0.0052 + 0.0032 * rnd() : 0.0012 + 0.0034 * u * u * u;
    tint[i] = i === 0 ? 0 : i < HUBS ? 2 + (i % 4) : (rnd() < 0.7 ? 1 : 0);
    for (k = 0; k < 3; k++) { ph[i * 3 + k] = rnd() * 6.2832; wf[i * 3 + k] = 0.10 + rnd() * 0.22; }
  }
})();

function setShape(w, h) {
  var aspect = w / h;
  if (Math.abs(aspect - S.aspect) < 0.01) return;
  S.aspect = aspect;
  // The disc is as wide as the tile shows at the focus plane, so a strip is
  // full from edge to edge and nothing is stretched to get there.
  S.R = Math.min(3.2, Math.max(0.74, aspect * 0.5 * 1.1));
  var n = Math.round(Math.min(MAX_N, Math.max(330, 74 * Math.PI * S.R * S.R)));
  var first = S.n === 0;
  S.n = n;
  if (first) {
    homes();
    for (var i = 0; i < MAX_N; i++) { px[i] = hx[i]; py[i] = hy[i]; pz[i] = hz[i]; }
    for (i = 0; i < n; i++) neighbours(i);
    for (i = 0; i < n * SLOTS; i++) nbA[i] = 0;
  } else for (var j = 0; j < MAX_N * SLOTS; j++) if (nbId[j] >= n || j >= n * SLOTS) { nbId[j] = -1; nbA[j] = 0; nbOn[j] = 0; }
}

// Homes wander on slow, unrelated sines: links form and break by themselves.
function homes() {
  var t = S.time, R = S.R;
  for (var i = 0; i < MAX_N; i++) {
    var amp = i === 0 ? 0.012 : i < HUBS ? 0.045 : 0.075, q = i * 3;
    var rr = Math.sqrt(bx[i] * bx[i] + bz[i] * bz[i]);
    hx[i] = bx[i] * R + Math.sin(t * wf[q] + ph[q]) * amp;
    hy[i] = by[i] * (1 + 0.45 * rr) + Math.sin(t * wf[q + 1] + ph[q + 1]) * amp;
    hz[i] = bz[i] * R + Math.sin(t * wf[q + 2] + ph[q + 2]) * amp;
  }
}

// Refresh one star's list of nearest homes. A link that drops off the list
// keeps its slot until it has faded, so nothing ever pops.
function neighbours(i) {
  var n = S.n, k, j, s, at = i * SLOTS;
  for (k = 0; k < WANT; k++) { nearId[k] = -1; nearD[k] = 1e9; }
  for (j = 0; j < n; j++) {
    if (j === i) continue;
    var dx = hx[j] - hx[i], dy = hy[j] - hy[i], dz = hz[j] - hz[i], d = dx * dx + dy * dy + dz * dz;
    if (d >= nearD[WANT - 1]) continue;
    for (k = WANT - 1; k > 0 && nearD[k - 1] > d; k--) { nearD[k] = nearD[k - 1]; nearId[k] = nearId[k - 1]; }
    nearD[k] = d; nearId[k] = j;
  }
  // A pair is owned by the lower index when both list each other.
  for (k = 0; k < WANT; k++) {
    j = nearId[k];
    if (j < 0 || j > i) continue;
    for (s = 0; s < SLOTS; s++) if (nbId[j * SLOTS + s] === i && nbOn[j * SLOTS + s]) { nearId[k] = -1; break; }
  }
  for (s = 0; s < SLOTS; s++) {
    var keep = 0;
    for (k = 0; k < WANT; k++) if (nearId[k] >= 0 && nearId[k] === nbId[at + s]) { keep = 1; nearId[k] = -1; }
    nbOn[at + s] = keep;
  }
  for (k = 0; k < WANT; k++) {
    if (nearId[k] < 0) continue;
    for (s = 0; s < SLOTS; s++) if (!nbOn[at + s] && nbA[at + s] < 0.01) { nbId[at + s] = nearId[k]; nbA[at + s] = 0; nbOn[at + s] = 1; break; }
  }
}

function stepAudio(f, dt) {
  var b = f.bands || {}, o = f.onset || {}, i, j;
  S.reduced = f.reducedMotion === true;
  envStep(envBass, b.bass || 0, dt);
  envStep(envMid, b.mid || 0, dt);
  envStep(envTreble, b.treble || 0, dt);
  envStep(envLevel, f.level || 0, dt);
  audSpectrum(f, dt, 0.025, 0.22);
  for (S.mean = 0, j = 0; j < 64; j++) S.mean += audSpec[j] / 64;
  beatStep(kick, o.kick || 0, dt, 0.28);
  beatStep(snare, o.snare || 0, dt, 0.26);
  beatStep(hat, o.hat || 0, dt, 0.12);
  S.time += dt;
  S.flash += (kick.pulse - S.flash) * expK(dt, S.reduced ? 0.5 : (kick.pulse > S.flash ? 0.012 : 0.1));
  S.pluck = S.reduced ? 0 : snare.pulse;
  S.pluckT += dt * 9 * 6.2832;
  S.yaw += S.reduced ? 0 : dt * 0.035 * (0.7 + envLevel.v * 0.9);
  if (kick.hit) {
    waves[waveNext * 4] = 0.02;
    waves[waveNext * 4 + 1] = Math.pow(kick.strength, 0.7) * (S.reduced ? 0.3 : 1);
    waves[waveNext * 4 + 3] = 0;
    waveNext = (waveNext + 1) % 3;
  }
  // One jolt per snare, not one per frame: the same at any frame rate.
  if (snare.hit) {
    var jolt = 0.011 * snare.strength * (S.reduced ? 0.3 : 1);
    for (i = 1; i < MAX_N; i++) { vx[i] += (rnd() - 0.5) * jolt; vy[i] += (rnd() - 0.5) * jolt; vz[i] += (rnd() - 0.5) * jolt; }
  }
  if (hat.hit && !S.reduced && S.n) for (i = 0; i < 9; i++) spark[HUBS + ((rnd() * (S.n - HUBS)) | 0)] = 0.6 + hat.strength;
}

function simulate(dt) {
  var n = S.n, i, w, sub = Math.max(1, Math.ceil(dt * 60 - 0.01)), h = dt / sub, k = h * 60;
  homes();
  var springK = 0.012 * k, drag = Math.pow(0.94, k), speed = S.reduced ? 0.9 : 1.9;
  for (var st = 0; st < sub; st++) {
    for (w = 0; w < 3; w++) {
      waves[w * 4] += h * speed;
      waves[w * 4 + 1] *= Math.exp(-h / 0.6);
      waves[w * 4 + 2] = 0.075 + waves[w * 4] * 0.035;
      waves[w * 4 + 3] += h;
    }
    for (i = 0; i < n; i++) {
      var x = px[i], y = py[i], z = pz[i];
      vx[i] += (hx[i] - x) * springK; vy[i] += (hy[i] - y) * springK; vz[i] += (hz[i] - z) * springK;
      if (i > 0) {
        // The only force tied to the centre points outward, and only while a
        // shock front is passing: the cloud can never collapse inward.
        var d = Math.sqrt(x * x + y * y + z * z) + 1e-4, push = 0;
        for (w = 0; w < 3; w++) {
          var e = (d - waves[w * 4]) / waves[w * 4 + 2];
          if (e > -2.5 && e < 2.5) push += waves[w * 4 + 1] * Math.exp(-e * e);
        }
        if (push > 0) { push *= 0.021 * k / (1 + d * 1.6) / d; vx[i] += x * push; vy[i] += y * push; vz[i] += z * push; }
      }
      vx[i] *= drag; vy[i] *= drag; vz[i] *= drag;
      px[i] = x + vx[i] * k; py[i] = y + vy[i] * k; pz[i] = z + vz[i] * k;
    }
  }
  // Star brightness: hubs follow their own band, small stars only spark.
  var fade = Math.exp(-dt / 0.16), kg = expK(dt, 0.05);
  for (i = 0; i < n; i++) {
    spark[i] *= fade;
    if (i > 0 && i < HUBS) {
      var bin = 2 + ((i * 13) % 21) * 2.5, v = audSpec[bin | 0] * (1 + bin * 0.018);
      glow[i] += (clamp01((v - S.mean * 0.55) * 1.9) - glow[i]) * kg;
    }
  }
  // Neighbour lists, a slice at a time (the whole cloud about once a second).
  var slice = Math.min(n, Math.max(1, Math.round(n * dt)));
  for (i = 0; i < slice; i++) { S.slice = (S.slice + 1) % n; neighbours(S.slice); }
  S.reach = 0.175 + envMid.v * 0.17 + envLevel.v * 0.06 + S.flash * 0.02;
  weave(dt);
}

// Links and facets for this frame, into linkBuf / triBuf.
var hitJ = new Int16Array(SLOTS), hitA = new Float32Array(SLOTS);
function weave(dt) {
  var n = S.n, reach = S.reach, up = expK(dt, 0.09), down = expK(dt, 0.32), L = 0, T = 0, i, s, a, b;
  for (i = 0; i < n; i++) {
    var hits = 0, x = px[i], y = py[i], z = pz[i], mine = i < HUBS ? 1.35 : 1;
    for (s = i * SLOTS; s < (i + 1) * SLOTS; s++) {
      var j = nbId[s];
      if (j < 0) continue;
      var dx = px[j] - x, dy = py[j] - y, dz = pz[j] - z, d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      var far = reach * (j < HUBS ? 1.35 : mine), want = nbOn[s] && d < far ? 1 - d / far : 0;
      a = nbA[s] += (want - nbA[s]) * (want > nbA[s] ? up : down);
      if (a < 0.012) continue;
      var q = L * 8;
      linkBuf[q] = x; linkBuf[q + 1] = y; linkBuf[q + 2] = z; linkBuf[q + 3] = a;
      linkBuf[q + 4] = px[j]; linkBuf[q + 5] = py[j]; linkBuf[q + 6] = pz[j]; linkBuf[q + 7] = ((i * 37 + j * 91) % 127) / 127;
      L++;
      if (a > 0.05) { hitJ[hits] = j; hitA[hits++] = a; }
    }
    for (a = 0; a < hits; a++) for (b = a + 1; b < hits && T < MAX_TRI; b++) {
      var p = hitJ[a], r = hitJ[b], ex = px[p] - px[r], ey = py[p] - py[r], ez = pz[p] - pz[r];
      var c = 1 - Math.sqrt(ex * ex + ey * ey + ez * ez) / (reach * 1.25);
      if (c <= 0) continue;
      var fill = Math.min((hitA[a] - 0.05) * (hitA[b] - 0.05) * c * 11, 1), o = T * 12;
      triBuf[o] = x; triBuf[o + 1] = y; triBuf[o + 2] = z;
      triBuf[o + 4] = px[p]; triBuf[o + 5] = py[p]; triBuf[o + 6] = pz[p];
      triBuf[o + 8] = px[r]; triBuf[o + 9] = py[r]; triBuf[o + 10] = pz[r];
      triBuf[o + 3] = triBuf[o + 7] = triBuf[o + 11] = fill;
      T++;
    }
  }
  S.links = L; S.tris = T;
}

var cam = camNew(30, 0.03, 60), focusDist = 1.87;
function aim(aspect) {
  var dist = 0.5 / Math.tan(cam.fov / 2);
  focusDist = dist;
  var pitch = 0.13 + Math.sin(S.time * 0.071) * 0.09;
  camOrbit(cam, S.yaw, pitch, dist * (1 - envLevel.v * 0.03));
  camUpdate(cam, aspect);
}

// ── WebGL renderer ──────────────────────────────────────────────────────────
var DEEP = 7000;                                   // far stars plus drifting motes
var Q_DEEP = [1, 1, 0.7, 0.5, 0.35];               // by gov.level

// Shared lens maths. w = distance from the camera along the view axis.
var GLSL_LENS = [
  'uniform mat4 uViewProj;',
  'uniform vec4 uLens;',      // pixels per unit at w=1, focus distance, aperture in pixels, 1/fog length
  'uniform vec2 uHalf;',      // half the target size in pixels
  'uniform vec4 uWave[3];',   // shockwaves: front radius, strength, width, age
  'float coc(float w){ return min(uLens.z * abs(1.0 - uLens.y / w), uHalf.y * 0.062); }',
  'float fog(float w){ return exp(-max(w - uLens.y * 0.8, 0.0) * uLens.w) * smoothstep(0.16, 0.55, w); }',
  'float shock(vec3 p){',
  '  float r = length(p), s = 0.0;',
  '  for (int i = 0; i < 3; i++){ float d = (r - uWave[i].x) / uWave[i].z; s += uWave[i].y * exp(-d * d); }',
  '  return s;',
  '}',
  ''
].join('\n');

// Gas clouds, drawn small (a quarter of the resolution) because they are soft.
var FS_GAS = [
  '#version 300 es',
  'precision highp float;',
  GLSL_NOISE,
  'in vec2 vUv;',
  'in vec3 vRay;',
  'uniform vec3 uBg, uColA, uColB, uColC;',
  'uniform vec4 uGas;',       // time, bass, level, flash
  'uniform vec3 uCam;',
  'out vec4 o;',
  'void main(){',
  '  vec3 d = normalize(vRay);',
  '  vec3 p = d * 1.9 + vec3(4.0, uGas.x * 0.006, 1.7);',
  '  vec3 q = vec3(vnoise3(p * 1.4 + 3.1), vnoise3(p * 1.4 + 17.7), vnoise3(p * 1.4 + 31.3)) - 0.5;',
  '  float a = fbm3(p * 1.5 + q * 2.4, 5);',
  '  float b = fbm3(p * 2.7 - q * 1.8 + 9.0, 4);',
  '  float ridge = 1.0 - abs(2.0 * fbm3(p * 2.1 + q * 3.2 + 21.0, 5) - 0.95) * 1.9;',
  '  float band = exp(-pow((d.y + 0.22 * d.x * d.z + 0.05) * 2.6, 2.0));',      // a tilted galactic band
  '  float body = smoothstep(0.36, 0.86, a) * (0.25 + 0.9 * band);',
  '  float wisps = pow(max(ridge, 0.0), 5.0) * smoothstep(0.35, 0.7, a);',
  '  float dark = smoothstep(0.42, 0.72, b);',                                    // dust lanes
  '  vec3 col = mix(uColA, uColB, smoothstep(0.36, 0.56, b + q.x * 0.5));',
  '  float bass = 0.6 + uGas.y * 0.7 + uGas.z * 0.1;',
  '  vec3 c = uBg * (0.22 + 0.45 * band);',
  '  c += col * body * body * 0.13 * bass * (1.0 - 0.9 * dark);',
  '  c += mix(col, uColC, 0.6) * wisps * 0.12 * bass * (1.0 - 0.5 * dark);',
  // Light from the heart star caught by the gas around it.
  '  float m = length(cross(uCam, d));',
  '  c += mix(uColA, uColC, 0.4) * (0.1 + 1.3 * a * a + wisps) * (exp(-m * m * 9.0) * (0.02 + 0.03 * uGas.y + 0.09 * uGas.w) + exp(-m * 2.4) * 0.018 * uGas.w);',
  '  o = vec4(c, clamp(body + wisps, 0.0, 1.0));',
  '}'
].join('\n');

// Full-resolution backdrop: the gas, scaled up, plus the shock fronts as thin
// glowing bubbles (brightest at the rim, where the line of sight grazes them).
var FS_BACK = [
  '#version 300 es',
  'precision highp float;',
  GLSL_NOISE,
  'in vec2 vUv;',
  'in vec3 vRay;',
  'uniform sampler2D uTex;',
  'uniform vec3 uCam, uColA, uColC;',
  'uniform vec4 uWave[3];',
  'out vec4 o;',
  'void main(){',
  '  vec4 g = texture(uTex, vUv);',
  '  vec3 d = normalize(vRay), c = g.rgb;',
  '  float m = length(cross(uCam, d));',
  '  float s = 0.0;',
  '  for (int i = 0; i < 3; i++){',
  '    float x = (uWave[i].x - m) / uWave[i].z;',
  '    if (uWave[i].y < 0.01 || x < -1.0) continue;',
  // Crisp on the outside, a wake that trails off inside.
  '    float rim = x < 0.0 ? exp(-x * x * 40.0) : 0.62 * exp(-x * 1.6) + 0.38 * exp(-x * x * 60.0);',
  '    s += uWave[i].y * rim * smoothstep(0.0, 0.12, uWave[i].w);',
  '  }',
  '  if (s > 0.001) {',
  '    float tex = vnoise3(d * 9.0) * 0.7 + vnoise3(d * 27.0) * 0.3;',
  '    s *= 0.25 + 1.3 * tex * tex + g.a * 0.7;',
  '    c += mix(uColA, uColC, 0.35) * s * 0.42;',
  '  }',
  '  o = vec4(c, 1.0);',
  '}'
].join('\n');

// Deep field and nearby motes: no buffers, every point is a hash of its index.
var VS_DEEP = [
  '#version 300 es',
  'precision highp float;',
  GLSL_NOISE, GLSL_LENS,
  'uniform vec4 uDeep;',      // time, treble, cloud radius, size scale
  'uniform vec3 uColA, uColB;',
  'out vec4 vC;',
  'out float vS;',
  'void main(){',
  '  float id = float(gl_VertexID);',
  '  vec3 h = hash33(vec3(id * 0.731 + 1.0, id * 0.317 + 5.0, id * 0.113 + 9.0));',
  '  float k = hash11(id * 1.37 + 3.0), mag = hash11(id * 0.77 + 11.0);',
  '  vec3 p; float px, e;',
  '  if (gl_VertexID % 6 == 0) {',
  // Motes inside the web: they drift, and the shock front shoves them along.
  '    float a = h.x * 6.2832, r = sqrt(h.y) * uDeep.z;',
  '    p = vec3(sin(a) * r, (h.z - 0.5) * 1.5, cos(a) * r);',
  '    p += 0.10 * sin(uDeep.x * (0.08 + 0.12 * h.zxy) + h.yzx * 40.0);',
  '    float s = shock(p);',
  '    p += normalize(p + 1e-4) * s * 0.05;',
  '    px = 0.0011; e = 0.30 + s * 4.0;',
  '  } else {',
  '    float a = h.x * 6.2832, y = h.y * 2.0 - 1.0;',
  '    if (k > 0.35) y = y * abs(y) * 0.5 - 0.22 * sin(a) * cos(a);',             // most of them follow the band
  '    float c = sqrt(max(1.0 - y * y, 0.0));',
  '    p = vec3(sin(a) * c, y, cos(a) * c) * (9.0 + 10.0 * k);',
  '    px = 0.0; e = 0.14 + 1.5 * pow(mag, 9.0);',
  '    float tw = 0.5 + 0.5 * sin(uDeep.x * (1.0 + 3.0 * h.z) + k * 60.0);',
  '    e *= 0.65 + 0.35 * tw + uDeep.y * 3.5 * tw * tw * step(0.6, h.z);',
  '  }',
  '  gl_Position = uViewProj * vec4(p, 1.0);',
  '  float w = max(gl_Position.w, 0.02);',
  '  float base = max(px * uLens.x / w, uDeep.w * (px > 0.0 ? 0.6 : 0.62 + 0.75 * mag * mag * mag));',
  '  float rad = base;',
  '  if (px > 0.0) { rad += min(coc(w) * 0.6, 14.0); e *= pow(base / rad, 1.5) * fog(w); }',
  '  vS = rad + 1.0;',
  '  gl_PointSize = vS * 2.0;',
  '  vC = vec4(mix(mix(uColA, uColB, step(0.5, h.z)), vec3(1.0), 0.45 * mag), e);',
  '}'
].join('\n');
var FS_DEEP = [
  '#version 300 es',
  'precision highp float;',
  'in vec4 vC;',
  'in float vS;',
  'out vec4 o;',
  'void main(){',
  '  float d = length(gl_PointCoord - 0.5) * 2.0 * vS;',
  '  o = vec4(vC.rgb * vC.a * smoothstep(vS, max(vS - 2.0, 0.0), d), 1.0);',
  '}'
].join('\n');

// Threads: ribbons that always face the camera. Eight segments, so a snare can
// pluck them into a standing wave. Edges are soft by construction (no MSAA).
// Each part of the cloud leans toward one of the two theme colours.
var GLSL_REGION = 'float region(vec3 p){ return smoothstep(-0.45, 0.45, sin(p.x * 2.7 + 0.6) * cos(p.z * 2.3 - 0.4) + 0.5 * sin(p.y * 3.1 + p.x)); }';
var LINK_VERTS = 18;
var VS_LINK = [
  '#version 300 es',
  'precision highp float;',
  'layout(location = 4) in vec4 aA;',        // star A, strength
  'layout(location = 5) in vec4 aB;',        // star B, seed
  GLSL_LENS,
  'uniform sampler2D uSpec;',
  'uniform vec4 uPluck;',                    // amount, phase, time, line half-width
  'out vec3 vP;',
  'out vec4 vL;',                            // along 0..1, across, gain, strength
  'flat out vec3 vE;',                       // seed, own band, reveal
  'void main(){',
  '  float t = float(gl_VertexID >> 1) / 8.0, side = float(gl_VertexID & 1) * 2.0 - 1.0;',
  '  vec4 ca = uViewProj * vec4(aA.xyz, 1.0), cb = uViewProj * vec4(aB.xyz, 1.0);',
  '  if (min(ca.w, cb.w) < 0.12) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }',
  '  vP = mix(aA.xyz, aB.xyz, t);',
  '  vec4 c = mix(ca, cb, t);',
  '  vec2 dir = (cb.xy / cb.w - ca.xy / ca.w) * uHalf;',
  '  float len = length(dir);',
  '  dir = len > 0.01 ? dir / len : vec2(1.0, 0.0);',
  '  vec2 nrm = vec2(-dir.y, dir.x);',
  '  float real = uPluck.w * uLens.x / c.w, base = max(real, 0.62), blur = coc(c.w) * 0.8;',
  '  float half_ = base + blur;',
  '  float bend = sin(t * 3.14159 * (aB.w > 0.6 ? 2.0 : 1.0)) * sin(uPluck.y + aB.w * 40.0) * uPluck.x * min(len * 0.09, uLens.x / c.w * 0.014);',
  '  float ext = half_ * 1.9 + 0.8;',
  '  c.xy += (nrm * (side * ext + bend)) / uHalf * c.w;',
  '  gl_Position = c;',
  '  float gain = pow(base / half_, 1.1) * mix(0.75, 1.0, min(real / base, 1.0)) * fog(c.w) * smoothstep(0.13, 0.32, min(ca.w, cb.w));',
  '  vL = vec4(t, side * ext / half_, gain, aA.w);',
  '  vE = vec3(aB.w, texture(uSpec, vec2(0.05 + aB.w * 0.8, 0.5)).r, smoothstep(0.0, 0.3, aA.w) * 0.58);',
  '}'
].join('\n');
var FS_LINK = [
  '#version 300 es',
  'precision highp float;',
  'in vec3 vP;',
  'in vec4 vL;',
  'flat in vec3 vE;',
  'uniform vec4 uWave[3];',
  GLSL_REGION,
  'uniform vec4 uLit;',                      // level, treble, snare flash, time
  'uniform vec3 uColA, uColB, uColC;',
  'out vec4 o;',
  'void main(){',
  '  float t = vL.x, m = abs(2.0 * t - 1.0);',
  '  float line = exp(-vL.y * vL.y * 1.7);',
  // A thread grows out of both stars and meets in the middle.
  '  float shown = smoothstep(vE.z + 0.04, vE.z - 0.04, min(t, 1.0 - t));',
  '  float e = min(vL.w * 1.7, 1.0) * (0.16 + 0.26 * m * m * m) * (1.0 + uLit.x * 1.4);',
  '  float r = length(vP), s = 0.0;',
  '  for (int i = 0; i < 3; i++){ float d = (r - uWave[i].x) / (uWave[i].z * 0.9); s += uWave[i].y * exp(-d * d); }',
  // A bead of light runs along each thread, as bright as the band it listens to.
  '  float dirn = vE.x > 0.5 ? t : 1.0 - t;',
  '  float bead = fract(dirn - uLit.w * (0.25 + vE.x * 0.45) + vE.x * 9.0);',
  '  bead = exp(-pow((bead - 0.5) * 11.0, 2.0)) * max(vE.y - 0.12, 0.0);',
  '  float glint = pow(max(0.0, sin(t * 47.0 + vE.x * 90.0 + uLit.w * 7.0) * sin(t * 31.0 - uLit.w * 5.0)), 6.0) * uLit.y;',
  '  float pluck = uLit.z * (1.0 - m) * 0.55;',
  '  vec3 own = mix(uColA, uColB, region(vP));',
  '  vec3 c = own * e;',
  '  c += mix(own, uColC, 0.4) * vL.w * (s * 3.2 + bead * 1.7 + glint * 3.0 + pluck);',
  '  o = vec4(c * line * shown * vL.z, 1.0);',
  '}'
].join('\n');

// Facets: where three stars link to each other the space between them becomes
// a pane of tinted glass that glints as it turns.
var VS_TRI = [
  '#version 300 es',
  'precision highp float;',
  'layout(location = 0) in vec4 aP;',
  GLSL_LENS,
  'out vec3 vP;',
  'out vec3 vB;',
  'out float vA;',
  'void main(){',
  '  int k = gl_VertexID % 3;',
  '  vB = vec3(k == 0, k == 1, k == 2);',
  '  vP = aP.xyz;',
  '  gl_Position = uViewProj * vec4(aP.xyz, 1.0);',
  '  float w = gl_Position.w;',
  '  vA = aP.w * fog(max(w, 0.02)) * (1.0 - smoothstep(0.012, 0.05, coc(max(w, 0.05)) / uHalf.y));',
  '}'
].join('\n');
var FS_TRI = [
  '#version 300 es',
  'precision highp float;',
  'in vec3 vP;',
  'in vec3 vB;',
  'in float vA;',
  GLSL_REGION,
  'uniform vec3 uCam, uColA, uColB, uColC;',
  'uniform vec4 uWave[3];',
  'uniform vec2 uFill;',                     // strength, flash
  'out vec4 o;',
  'void main(){',
  '  vec3 n = normalize(cross(dFdx(vP), dFdy(vP)) + 1e-12);',
  '  vec3 v = normalize(uCam - vP);',
  '  if (dot(n, v) < 0.0) n = -n;',
  '  vec3 l = normalize(-vP + vec3(0.0, 0.05, 0.0)), h = normalize(l + v);',      // lit by the heart star
  '  float fres = pow(1.0 - abs(dot(n, v)), 2.0);',
  '  float spec = pow(abs(dot(n, h)), 24.0);',
  '  float e = min(vB.x, min(vB.y, vB.z));',
  '  float aa = smoothstep(0.0, fwidth(e) * 0.8, e);',
  '  float inner = exp(-e * 9.0);',
  '  float r = length(vP), s = 0.0;',
  '  for (int i = 0; i < 3; i++){ float d = (r - uWave[i].x) / (uWave[i].z * 1.3); s += uWave[i].y * exp(-d * d); }',
  '  vec3 own = mix(uColA, uColB, clamp(region(vP) + n.y * 0.3, 0.0, 1.0));',
  '  vec3 c = own * (0.025 + 0.09 * fres + 0.07 * inner);',
  '  c += mix(own, uColC, 0.6) * spec * (0.10 + uFill.y * 0.12);',
  '  c += mix(own, uColC, 0.15) * min(s, 0.8) * (0.05 + 0.25 * inner + 0.3 * fres);',
  '  o = vec4(c * vA * aa * uFill.x, 1.0);',
  '}'
].join('\n');

// Stars. In focus: a hot core, a halo and (for the hubs) fine spikes. Out of
// focus: a soft lens disc holding the same amount of light.
var VS_STAR = [
  '#version 300 es',
  'precision highp float;',
  'layout(location = 4) in vec4 aP;',        // position, radius
  'layout(location = 5) in vec4 aQ;',        // colour index, energy, spark, spikes
  GLSL_LENS,
  'uniform vec3 uTint[6];',
  'uniform float uSwell;',
  'out vec2 vD;',
  'flat out vec4 vR;',                       // core px, blur px, light, spikes
  'flat out vec3 vCol;',
  'flat out float vMax;',
  'void main(){',
  '  vec2 q = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0 - 1.0;',
  '  vec4 c = uViewProj * vec4(aP.xyz, 1.0);',
  '  if (c.w < 0.12) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }',
  '  float s = shock(aP.xyz);',
  '  float real = aP.w * uSwell * (1.0 + s * 0.5) * uLens.x / c.w, core = max(real, 0.85);',
  '  float blur = coc(c.w), focus = core / (core + blur);',
  '  float light = (aQ.y + s * 2.2 + aQ.z * 2.5) * fog(c.w) * min(real / core + 0.35, 1.0);',
  '  float spikes = max(aQ.w, aQ.z * 0.8) * focus * focus;',
  '  float ext = max(core * (6.0 + 3.0 * min(aQ.y, 2.0)) * focus, (core + blur) * 1.15) + 1.5;',
  '  ext = max(ext, core * 17.0 * spikes);',
  '  vD = q * ext; vMax = ext;',
  '  vR = vec4(core, blur, light, spikes);',
  '  vCol = uTint[int(aQ.x + 0.5)];',
  '  c.xy += vD / uHalf * c.w;',
  '  gl_Position = c;',
  '}'
].join('\n');
var FS_STAR = [
  '#version 300 es',
  'precision highp float;',
  'in vec2 vD;',
  'flat in vec4 vR;',
  'flat in vec3 vCol;',
  'flat in float vMax;',
  'out vec4 o;',
  'void main(){',
  '  float d = length(vD), core = vR.x, blur = vR.y, rad = core + blur, f = core / rad;',
  '  float win = max(1.0 - d * d / (vMax * vMax), 0.0); win *= win;',
  // Lens disc: slightly brighter toward its rim, like a real lens.
  '  float u = d / rad;',
  '  float disc = smoothstep(1.0 + 1.0 / rad, 1.0 - 1.0 / rad - 0.12, u) * (0.62 + 0.5 * u * u);',
  '  vec3 c = mix(vCol, vec3(1.0), 0.15) * disc * pow(f, 1.45) * 1.5 * (1.0 - f * f);',
  '  float hot = exp(-d * d / (core * core) * 1.1);',
  '  float halo = core * core / (d * d + core * core * 1.6) * win;',
  '  float ff = f * f;',
  '  c += (mix(vCol, vec3(1.0), 0.72) * hot * 2.2 + vCol * halo * 0.62) * ff;',
  '  if (vR.w > 0.01) {',
  '    vec2 a = abs(vD) / core;',
  '    float w = 0.16 + 0.5 / core;',
  '    float sp = exp(-a.x * 0.32) * exp(-a.y * a.y / (w * w)) + exp(-a.y * 0.32) * exp(-a.x * a.x / (w * w));',
  '    c += mix(vCol, vec3(1.0), 0.45) * sp * vR.w * win * 0.9;',
  '  }',
  '  o = vec4(c * vR.z, 1.0);',
  '}'
].join('\n');

var G = null, glFailed = false, builtGen = -1;
var gov = govNew({ budgetMs: 8 });
var POST = { exposure: 1, bloom: 0.75, threshold: 0.95, knee: 0.5, radius: 1.1, vignette: 0.45, grain: 0.03, aberration: 0, saturation: 1.05, time: 0 };
var cA = new Float32Array(3), cB = new Float32Array(3), cC = new Float32Array(3), tints = new Float32Array(18);

function dynBuffer(bytes) {
  var b = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, b);
  gl.bufferData(gl.ARRAY_BUFFER, bytes, gl.DYNAMIC_DRAW);
  return b;
}
function buildGL() {
  postInit({ samples: 0, levels: 6, depth: false });
  var g = {
    gas: glProgram(GLSL_RAY_VS, FS_GAS, 'gas'), back: glProgram(GLSL_RAY_VS, FS_BACK, 'backdrop'),
    deep: glProgram(VS_DEEP, FS_DEEP, 'deep field'), link: glProgram(VS_LINK, FS_LINK, 'threads'),
    tri: glProgram(VS_TRI, FS_TRI, 'facets'), star: glProgram(VS_STAR, FS_STAR, 'stars'),
    gasRt: rtNew({ hdr: true }), linkBuf: dynBuffer(linkBuf.byteLength), triBuf: dynBuffer(triBuf.byteLength), nodeBuf: dynBuffer(nodeBuf.byteLength),
    linkM: { vao: gl.createVertexArray() }, nodeM: { vao: gl.createVertexArray() }, triVao: gl.createVertexArray()
  };
  glInstances(g.linkM, g.linkBuf, [[4, 4], [5, 4]], 8, 0);
  glInstances(g.nodeM, g.nodeBuf, [[4, 4], [5, 4]], 8, 0);
  gl.bindVertexArray(g.triVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, g.triBuf);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 16, 0);
  gl.bindVertexArray(null);
  return g;
}

function use(p) {
  var u = p.u;
  gl.useProgram(p.prog);
  gl.uniformMatrix4fv(u.uViewProj, false, cam.viewProj);
  gl.uniformMatrix4fv(u.uInvViewProj, false, cam.invViewProj);
  gl.uniform4f(u.uLens, post.scene.h * 0.5 / Math.tan(cam.fov / 2), focusDist * (1 - envLevel.v * 0.05), post.scene.h * 0.011, 0.62);
  gl.uniform2f(u.uHalf, post.scene.w / 2, post.scene.h / 2);
  gl.uniform4fv(u.uWave, waves);
  gl.uniform3fv(u.uCam, cam.eye);
  gl.uniform3fv(u.uColA, cA);
  gl.uniform3fv(u.uColB, cB);
  gl.uniform3fv(u.uColC, cC);
  return u;
}
function upload(buf, data, floats) {
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, floats);
}

function drawGL(f, dt) {
  if (builtGen !== glGen) {
    try { G = buildGL(); builtGen = glGen; } catch (err) {
      if (gl.isContextLost()) return;   // lost while building: try again once it is back
      glFailed = true; G = null;
      if (typeof console !== 'undefined') console.error('constellation: WebGL set-up failed, using 2D. ' + (err && err.message));
      return;
    }
  }
  var level = envLevel.v, bass = envBass.v, flash = S.flash, n = S.n, i, u, q;
  colTheme(f.theme);
  cA.set(colT.accent); colLift(cA, 0.22);
  cB.set(colT.accent2); colLift(cB, 0.22);
  colMix(cC, cA, colWhite, 0.6);
  for (i = 0; i < 6; i++) {
    var src = i === 0 ? cC : i === 1 ? cB : i === 2 ? colT.main : i === 3 ? colT.contrast : i === 4 ? colT.highlight : cA;
    tints[i * 3] = src[0]; tints[i * 3 + 1] = src[1]; tints[i * 3 + 2] = src[2];
  }

  govBegin(gov);
  var scale = Math.min(1, 1440 / glH) * gov.scale;
  postResize(Math.round(glW * scale), Math.round(glH * scale));
  aim(glW / glH);
  rtResize(G.gasRt, Math.max(8, post.scene.w >> 2), Math.max(8, post.scene.h >> 2));
  audTexUpdate(f);

  // Star instances.
  for (i = 0; i < n; i++) {
    q = i * 8;
    nodeBuf[q] = px[i]; nodeBuf[q + 1] = py[i]; nodeBuf[q + 2] = pz[i];
    if (i === 0) { nodeBuf[q + 3] = sz[0] * (0.9 + flash * 0.4); nodeBuf[q + 5] = 0.9 + level * 0.5 + bass * 0.5 + flash * 1.1; nodeBuf[q + 7] = 0.55 + flash * 0.9; }
    else if (i < HUBS) { nodeBuf[q + 3] = sz[i] * (1 + glow[i] * 0.55); nodeBuf[q + 5] = 0.75 + glow[i] * 2.1; nodeBuf[q + 7] = 0.22 + glow[i] * 0.75; }
    else { nodeBuf[q + 3] = sz[i]; nodeBuf[q + 5] = 0.62 + level * 0.35; nodeBuf[q + 7] = 0; }
    nodeBuf[q + 4] = tint[i]; nodeBuf[q + 6] = spark[i];
  }
  upload(G.nodeBuf, nodeBuf, n * 8);
  if (S.links) upload(G.linkBuf, linkBuf, S.links * 8);
  if (S.tris) upload(G.triBuf, triBuf, S.tris * 12);

  gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND);
  // 1. Gas, small.
  rtBind(G.gasRt);
  u = use(G.gas);
  gl.uniform3fv(u.uBg, colT.bg);
  gl.uniform4f(u.uGas, S.time, bass, level, flash);
  glDrawFullscreen();
  // 2. Backdrop and shock fronts.
  postBegin();
  glBindTex(0, G.gasRt.tex);
  u = use(G.back);
  gl.uniform1i(u.uTex, 0);
  glDrawFullscreen();

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE);
  // 3. Deep field and motes.
  u = use(G.deep);
  gl.uniform4f(u.uDeep, S.time, envTreble.v, S.R * 1.1, Math.max(0.8, post.scene.h / 1000));
  gl.bindVertexArray(glEmptyVao());
  gl.drawArrays(gl.POINTS, 0, Math.round(DEEP * Q_DEEP[gov.level]));
  // 4. Facets.
  if (S.tris) {
    u = use(G.tri);
    gl.uniform2f(u.uFill, 0.5 + envMid.v * 1.2 + level * 0.3, flash);
    gl.bindVertexArray(G.triVao);
    gl.drawArrays(gl.TRIANGLES, 0, S.tris * 3);
  }
  // 5. Threads.
  if (S.links) {
    glBindTex(0, audTex.spec);
    u = use(G.link);
    gl.uniform1i(u.uSpec, 0);
    gl.uniform4f(u.uPluck, S.pluck, S.pluckT, S.time, 0.00095);
    gl.uniform4f(u.uLit, level, envTreble.v, S.pluck, S.time);
    gl.bindVertexArray(G.linkM.vao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, LINK_VERTS, S.links);
  }
  // 6. Stars.
  u = use(G.star);
  gl.uniform3fv(u.uTint, tints);
  gl.uniform1f(u.uSwell, 1 + bass * 0.6 + flash * 0.3);
  gl.bindVertexArray(G.nodeM.vao);
  gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
  gl.bindVertexArray(null);
  gl.disable(gl.BLEND);

  POST.time = S.time;
  POST.exposure = 1.05 + level * 0.15 + flash * (S.reduced ? 0 : 0.1);
  postEnd(POST);
  govEnd(gov, dt);
}

// ── Canvas 2D fallback ──────────────────────────────────────────────────────
// The same cloud, projected by hand: glow behind, threads in six batches by
// strength, stars as discs sized by depth. No shadowBlur, no strings per link.
var sx = new Float32Array(MAX_N), sy = new Float32Array(MAX_N), sr = new Float32Array(MAX_N), sw = new Float32Array(MAX_N);
var F2 = { glow: null, key: '' };
function draw2d(f) {
  var ctx = fallbackCtx(f);
  if (!ctx) return;
  var w = f.size.width, h = f.size.height, i, b, n = S.n;
  var theme = f.theme || {}, accent = theme.accent || '#7c8cdc', accent2 = theme.accent2 || '#dc7c8c';
  aim(w / h);
  var m = cam.viewProj, unit = h * 0.5 / Math.tan(cam.fov / 2), swell = 1 + envBass.v * 0.6 + S.flash * 0.4;
  for (i = 0; i < n; i++) {
    var x = px[i], y = py[i], z = pz[i], d = Math.max(0.15, m[3] * x + m[7] * y + m[11] * z + m[15]);
    sw[i] = d;
    sx[i] = w * (0.5 + 0.5 * (m[0] * x + m[4] * y + m[8] * z + m[12]) / d);
    sy[i] = h * (0.5 - 0.5 * (m[1] * x + m[5] * y + m[9] * z + m[13]) / d);
    sr[i] = Math.min(Math.max(0.6, sz[i] * swell * (1 + glow[i] * 0.5 + spark[i]) * unit / d), h * 0.03) * smooth01((d - 0.16) / 0.4);
  }
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#04050a';
  ctx.fillRect(0, 0, w, h);
  var key = accent + accent2 + w + 'x' + h;
  if (F2.key !== key) {
    F2.glow = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.max(w, h) * 0.6);
    F2.glow.addColorStop(0, accent);
    F2.glow.addColorStop(0.45, accent2);
    F2.glow.addColorStop(1, 'rgba(0,0,0,0)');
    F2.key = key;
  }
  ctx.globalAlpha = 0.07 + envBass.v * 0.08 + S.flash * 0.05;
  ctx.fillStyle = F2.glow;
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = accent;
  ctx.lineWidth = 1;
  for (b = 0; b < 6; b++) {
    ctx.globalAlpha = 0.1 + b * 0.14;
    ctx.beginPath();
    for (i = 0; i < n; i++) for (var s = i * SLOTS; s < (i + 1) * SLOTS; s++) {
      var j = nbId[s];
      if (j < 0 || nbA[s] < 0.012) continue;
      var far = Math.max(sw[i], sw[j]), near = Math.min(sw[i], sw[j]);
      if (near < 0.3) continue;
      var a = Math.min(nbA[s] * 1.6, 1) * Math.exp(-Math.max(0, far - focusDist * 0.8) * 0.6);
      if (Math.min(5, (a * 6) | 0) !== b) continue;
      ctx.moveTo(sx[i], sy[i]);
      ctx.lineTo(sx[j], sy[j]);
    }
    ctx.stroke();
  }
  ctx.fillStyle = accent;
  ctx.globalAlpha = 0.07;                          // five nested discs make a soft halo
  for (var ring = 1; ring <= 5; ring++) {
    ctx.beginPath();
    for (i = 0; i < HUBS; i++) { b = sr[i] * (1 + ring * (0.45 + glow[i] * 0.3)); ctx.moveTo(sx[i] + b, sy[i]); ctx.arc(sx[i], sy[i], b, 0, Math.PI * 2); }
    ctx.fill();
  }
  ctx.fillStyle = accent2;
  ctx.globalAlpha = 0.85;
  ctx.beginPath();
  for (i = HUBS; i < n; i++) { ctx.moveTo(sx[i] + sr[i], sy[i]); ctx.arc(sx[i], sy[i], sr[i], 0, Math.PI * 2); }
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  for (i = 0; i < HUBS; i++) { ctx.moveTo(sx[i] + sr[i], sy[i]); ctx.arc(sx[i], sy[i], sr[i], 0, Math.PI * 2); }
  ctx.fill();
  ctx.globalAlpha = 1;
}

viz.on('frame', function (f) {
  if (!f || !f.size) return;
  var w = f.size.width, h = f.size.height;
  if (!(w > 0 && h > 0)) return;
  var dt = f.dt;
  if (!(dt > 0)) dt = 0.016; else if (dt > 0.25) dt = 0.25;
  setShape(w, h);
  stepAudio(f, dt);
  simulate(dt);
  if (gl && !glFailed) {
    if (glFrame()) drawGL(f, dt);
    if (!glFailed) return;
  }
  draw2d(f);
});
