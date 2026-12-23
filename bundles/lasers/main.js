// Lasers - a concert hall full of haze. Two banks of six laser beams stand at
// the lower left and right of the stage; each beam is a solid shaft of light
// with smoke curling through it, and lands as a moving dot on the walls and
// ceiling. In front of it all, a crowd.
//
// The KIT: blocks are pasted from docs/viz-kit/kit.js. The visualizer itself
// starts at the LASERS banner below.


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
function meshMake(P, N, U, I) {
  return {
    pos: new Float32Array(P), nrm: new Float32Array(N), uv: U ? new Float32Array(U) : null,
    idx: I ? (P.length / 3 > 65535 ? new Uint32Array(I) : new Uint16Array(I)) : null, bary: null
  };
}

function meshBox(sx, sy, sz) {
  var P = [], N = [], U = [], I = [], hx = sx / 2, hy = sy / 2, hz = sz / 2;
  // per face: normal, then the two in-plane axes (u x v = normal)
  var F = [[1, 0, 0, 0, 0, -1, 0, 1, 0], [-1, 0, 0, 0, 0, 1, 0, 1, 0], [0, 1, 0, 1, 0, 0, 0, 0, -1],
           [0, -1, 0, 1, 0, 0, 0, 0, 1], [0, 0, 1, 1, 0, 0, 0, 1, 0], [0, 0, -1, -1, 0, 0, 0, 1, 0]];
  for (var f = 0; f < 6; f++) {
    var a = F[f], b = P.length / 3;
    for (var k = 0; k < 4; k++) {
      var su = (k === 1 || k === 2) ? 1 : -1, sv = k >= 2 ? 1 : -1;
      P.push((a[0] + a[3] * su + a[6] * sv) * hx, (a[1] + a[4] * su + a[7] * sv) * hy, (a[2] + a[5] * su + a[8] * sv) * hz);
      N.push(a[0], a[1], a[2]);
      U.push(su * 0.5 + 0.5, sv * 0.5 + 0.5);
    }
    I.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  return meshMake(P, N, U, I);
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

function meshCylinder(rTop, rBottom, h, segs, caps) {
  var y = h / 2, prof = caps
    ? [0, -y, rBottom, -y, rBottom, -y, rTop, y, rTop, y, 0, y]
    : [rBottom, -y, rTop, y];
  return meshLathe(prof, segs);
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

function meshTransform(mesh, m) {
  var p = mesh.pos, nm = mesh.nrm;
  for (var i = 0; i < p.length; i += 3) {
    var x = p[i], y = p[i + 1], z = p[i + 2];
    p[i] = m[0] * x + m[4] * y + m[8] * z + m[12];
    p[i + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
    p[i + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
    x = nm[i]; y = nm[i + 1]; z = nm[i + 2];
    var nx = m[0] * x + m[4] * y + m[8] * z, ny = m[1] * x + m[5] * y + m[9] * z, nz = m[2] * x + m[6] * y + m[10] * z;
    var l = Math.hypot(nx, ny, nz) || 1;
    nm[i] = nx / l; nm[i + 1] = ny / l; nm[i + 2] = nz / l;
  }
  return mesh;
}

function meshMerge(list, tagParts) {
  var P = [], N = [], U = [], I = [], base = 0;
  for (var m = 0; m < list.length; m++) {
    var s = list[m], n = s.pos.length / 3, i;
    for (i = 0; i < s.pos.length; i++) { P.push(s.pos[i]); N.push(s.nrm[i]); }
    for (i = 0; i < n; i++) U.push(tagParts ? m : (s.uv ? s.uv[i * 2] : 0), s.uv ? s.uv[i * 2 + 1] : 0);
    if (s.idx) for (i = 0; i < s.idx.length; i++) I.push(s.idx[i] + base);
    else for (i = 0; i < n; i++) I.push(base + i);
    base += n;
  }
  return meshMake(P, N, U, I);
}
//// /KIT:mesh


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
// LASERS
// World: metres, y up, the viewer near the origin looking down -z. The hall is
// W wide each way and H high, and both follow the shape of the tile, so the
// rig always sits just inside the frame.
// ════════════════════════════════════════════════════════════════════════════
var EYE_Y = 2.3, BACK = -24, BANK_Z = -16.6, BANK_Y = 2.42, TRUSS_Z = -15, SHIFT = 0.5;
var SPLITS = 3, BEAMS = 12 * SPLITS, SCANS = 8, MAXB = BEAMS + SCANS;

// ── Shared state: audio envelopes and motion, used by BOTH renderers ────────
var envBass = envNew(0.03, 0.28), envMid = envNew(0.06, 0.4), envTreble = envNew(0.02, 0.18), envLevel = envNew(0.12, 0.7), envSlow = envNew(1.2, 2.5);
var kick = beatNew(0.3), snare = beatNew(0.3), hat = beatNew(0.16, 0.09);
var idle = idleNew(), cross = springNew(1.7, 0.42), hop = springNew(2.6, 0.5);
var S = { t: 0, sweep: 0.6, slam: 0, wind: 0, kickGlow: 0, snareGlow: 0, reduced: false, mean: 0 };
var energy = new Float32Array(12);
// The rig plays "looks": how the six beams of a bank are phased, spread and
// tilted. It eases to the next look every 16 kicks, as an operator would.
//            phase step, spread, tilt base, tilt swing, sweep amount
var LOOKS = [[0.55, 1.00, 0.16, 0.42, 0.40], [0.18, 0.72, 0.30, 0.55, 0.62], [1.05, 1.12, 0.05, 0.30, 0.30], [2.09, 0.90, 0.24, 0.62, 0.46]];
var look = new Float32Array(LOOKS[0]);
var scanA = new Float32Array(SCANS), scanB = new Float32Array(SCANS), scanTA = new Float32Array(SCANS), scanTB = new Float32Array(SCANS), scanI = new Float32Array(SCANS);
var WV = 64, wavS = new Float32Array(WV);
var rngS = 0x2545f491;
function rnd() { rngS ^= rngS << 13; rngS ^= rngS >>> 17; rngS ^= rngS << 5; return (rngS >>> 0) / 4294967296; }
for (var si = 0; si < SCANS; si++) { scanA[si] = scanTA[si] = (si / 7 - 0.5) * 0.9; scanB[si] = scanTB[si] = 0.35; }

function stepAudio(f, dt) {
  var b = f.bands || {}, o = f.onset || {}, i, k;
  S.reduced = f.reducedMotion === true;
  envStep(envBass, b.bass || 0, dt); envStep(envMid, b.mid || 0, dt); envStep(envTreble, b.treble || 0, dt);
  envStep(envLevel, f.level || 0, dt); envStep(envSlow, f.level || 0, dt);
  idleStep(idle, f.level || 0, dt);
  audSpectrum(f, dt, 0.02, 0.2);
  beatStep(kick, o.kick || 0, dt, 0.26); beatStep(snare, o.snare || 0, dt, 0.3); beatStep(hat, o.hat || 0, dt, 0.12);
  if (kick.hit && !S.reduced) {
    S.slam = Math.min(1, S.slam + kick.strength * 0.9);
    springKick(cross, 0.35 + kick.strength * 0.5);
    springKick(hop, kick.strength * 0.8);
  }
  S.slam = Math.max(0, S.slam - dt * 1.8);
  springStep(cross, 0, dt); springStep(hop, 0, dt);
  S.kickGlow += (kick.pulse - S.kickGlow) * expK(dt, S.reduced ? 0.4 : kick.pulse > S.kickGlow ? 0.01 : 0.08);
  S.snareGlow += (snare.pulse - S.snareGlow) * expK(dt, S.reduced ? 0.6 : snare.pulse > S.snareGlow ? 0.015 : 0.08);
  var calm = S.reduced ? 0.45 : 1;
  S.t += dt;
  S.sweep += dt * (0.28 + envMid.v * 2.2 + S.slam * 4.2) * calm;
  S.wind += dt * (0.5 + envLevel.v * 0.9 + envBass.v * 0.6) * calm;

  // Twelve bands, one a beam: low six on the left bank, high six on the right.
  // The treble is always quieter, so tilt it up; and take away part of the
  // average so that what stands out in the mix stands out in the room.
  var sum = 0;
  for (i = 0; i < 12; i++) {
    var lo = Math.floor(i * 64 / 12), hi = Math.floor((i + 1) * 64 / 12), m = 0;
    for (k = lo; k < hi; k++) m += audSpec[k];
    energy[i] = m / (hi - lo) * (1 + i * 0.09);
    sum += energy[i];
  }
  S.mean += (sum / 12 - S.mean) * expK(dt, 0.25);
  for (i = 0; i < 12; i++) {
    var e = clamp01((energy[i] - 0.05 - S.mean * 0.42) * 1.9);
    var rest = 0.16 + 0.12 * (0.5 + 0.5 * Math.sin(S.t * 0.5 + i * 1.9));   // standby beams never go out
    energy[i] = Math.max(e, rest * (1 - envLevel.v * 0.6));
  }
  var L = LOOKS[(kick.count >> 4) % LOOKS.length], kl = expK(dt, 1.1);
  for (i = 0; i < 5; i++) look[i] += (L[i] - look[i]) * kl;

  // Truss scanners: each hat throws half of them to a new angle.
  if (hat.hit) for (i = hat.count & 1; i < SCANS; i += 2) {
    var pat = hat.count % 3;
    scanTA[i] = pat === 0 ? (i / 7 - 0.5) * 1.6 : pat === 1 ? (0.5 - i / 7) * 1.2 : Math.sin(hat.count * 1.7) * 0.7;
    scanTB[i] = 0.15 + 0.55 * ((hat.count * 0.618 + i * 0.13) % 1);
    scanI[i] = Math.max(scanI[i], hat.strength);
  }
  for (i = 0; i < SCANS; i++) {
    k = expK(dt, S.reduced ? 0.6 : 0.03);
    scanA[i] += (scanTA[i] - scanA[i]) * k; scanB[i] += (scanTB[i] - scanB[i]) * k;
    scanI[i] *= Math.exp(-dt / (S.reduced ? 0.6 : 0.16));
  }
  // The waveform, smoothed enough to be a wave and not a scribble.
  var w = f.waveform;
  for (i = 0; i < WV; i++) {
    var v = 0;
    if (w && w.length === 1024) for (k = 0; k < 8; k++) v += w[i * 16 + k * 2] - 128;
    v = v / 1024 + 0.012 * Math.sin(i * 0.22 + S.t * 0.9) + 0.008 * Math.sin(i * 0.41 - S.t * 0.6);
    wavS[i] += (v - wavS[i]) * expK(dt, 0.045);
  }
}

// Direction of beam i on `side` (0 left, 1 right), opened by `split` (-1..1).
// `wide` stretches the fan across the hall on wide tiles.
var dirV = new Float32Array(3);
function beamDir(side, i, split, wide) {
  var inward = side === 0 ? 1 : -1, u = (i + 0.5) / 6;
  var a = lerp(-0.60, 1.0 * wide, u) * look[1] + Math.sin(S.sweep + i * look[0]) * (look[4] + S.slam * 0.22) + cross.x * (1.5 - u);              // a kick throws both fans inward, across each other
  a = Math.max(-1.0, Math.min(1.42, a));
  a += split * (0.012 + (energy[side * 6 + i] * 0.055 + S.kickGlow * 0.03) * smooth01(envLevel.v * 2.4 - 0.3));
  var tilt = look[2] + look[3] * Math.sin(S.sweep * 0.43 + i * 0.8 + side * 1.1);
  var x = Math.sin(a), y = Math.cos(a) * Math.cos(tilt), z = Math.cos(a) * Math.sin(tilt) + x * Math.sin(tilt * 0.55);
  var l = Math.hypot(x, y, z);
  dirV[0] = x * inward / l; dirV[1] = y / l; dirV[2] = z / l;
  return dirV;
}

// ── Models ──────────────────────────────────────────────────────────────────
function setUV(m, x, y) {
  var n = m.pos.length / 3; m.uv = new Float32Array(n * 2);
  for (var i = 0; i < n; i++) { m.uv[i * 2] = x; m.uv[i * 2 + 1] = y; }
  return m;
}
function move(m, x, y, z, sx, sy, sz) {
  for (var i = 0; i < m.pos.length; i += 3) {
    m.pos[i] = m.pos[i] * sx + x; m.pos[i + 1] = m.pos[i + 1] * sy + y; m.pos[i + 2] = m.pos[i + 2] * sz + z;
    var a = m.nrm[i] / sx, b = m.nrm[i + 1] / sy, c = m.nrm[i + 2] / sz, l = Math.hypot(a, b, c) || 1;
    m.nrm[i] = a / l; m.nrm[i + 1] = b / l; m.nrm[i + 2] = c / l;
  }
  return m;
}
// One person from the hips up. uv.x says which part a vertex belongs to:
// 0 body, 1 / 2 left and right arm (uv.y runs shoulder to hand), 3 phone.
function personMesh() {
  var body = setUV(move(meshLathe([0.165, 0.55, 0.16, 0.85, 0.185, 1.08, 0.212, 1.27, 0.205, 1.36, 0.15, 1.43, 0.07, 1.47, 0.056, 1.50, 0.058, 1.56], 12), 0, 0, 0, 1.12, 1, 0.62), 0, 0);
  var head = setUV(move(meshLathe([0.052, 1.50, 0.060, 1.545, 0.074, 1.575, 0.083, 1.62, 0.090, 1.665, 0.092, 1.705, 0.084, 1.745, 0.062, 1.775, 0.03, 1.79, 0, 1.793], 14), 0, 0, 0, 0.92, 1, 1.12), 0, 0);
  var hair = setUV(move(meshLathe([0.056, -0.13, 0.078, -0.10, 0.091, -0.05, 0.096, 0.0, 0.092, 0.04, 0.078, 0.076, 0.053, 0.1, 0.026, 0.111, 0, 0.114], 12), 0, 1.69, 0.012, 0.98, 1, 1.12), 4, 0);
  var earL = setUV(move(meshUVSphere(1, 6, 5), -0.087, 1.665, 0, 0.012, 0.030, 0.018), 0, 0), earR = setUV(move(meshUVSphere(1, 6, 5), 0.087, 1.665, 0, 0.012, 0.030, 0.018), 0, 0);
  var parts = [body, head, hair, earL, earR];
  for (var s = 0; s < 2; s++) {
    var P = [], prof = [0.052, 0, 0.049, 0.2, 0.038, 0.48, 0.037, 0.55, 0.026, 0.86, 0.038, 0.93, 0.034, 1.0, 0.012, 1.08, 0, 1.09];
    for (var i = 0; i < prof.length; i += 2) P.push(prof[i], prof[i + 1]);
    var arm = meshLathe(P, 7), n = arm.pos.length / 3;
    arm.uv = new Float32Array(n * 2);
    for (i = 0; i < n; i++) { arm.uv[i * 2] = 1 + s; arm.uv[i * 2 + 1] = arm.pos[i * 3 + 1]; }
    parts.push(arm);
  }
  parts.push(setUV(meshBox(0.066, 0.13, 0.012), 3, 1));
  return meshMerge(parts);
}

// Box trusses as a list of tube segments: x is in units of W, y of truss height.
function trussSegments() {
  var A = [], i, k;
  function seg(x0, y0, z0, x1, y1, z1, r) { A.push(x0, y0, z0, r, x1, y1, z1, 0); }
  function run(z, half, n, s, r) {
    for (k = 0; k < 4; k++) seg(-half, k & 1 ? s : -s, z + (k & 2 ? s : -s), half, k & 1 ? s : -s, z + (k & 2 ? s : -s), r);
    for (i = 0; i < n; i++) {
      var a = lerp(-half, half, i / n), b = lerp(-half, half, (i + 1) / n), up = i & 1 ? 1 : -1;
      seg(a, -s * up, z + s, b, s * up, z + s, r * 0.55); seg(a, s * up, z - s, b, -s * up, z - s, r * 0.55);
      seg(a, -s, z - s, b, -s, z + s, r * 0.5);
      seg(a, -s, z - s, a, s, z - s, r * 0.5); seg(a, -s, z + s, a, s, z + s, r * 0.5);
    }
  }
  run(TRUSS_Z, 1.02, 34, 0.24, 0.035);
  run(-21, 1.02, 30, 0.22, 0.032);
  // Hoist chains up to the roof.
  for (i = 0; i < 5; i++) { seg((i - 2) * 0.42, 0.2, TRUSS_Z, (i - 2) * 0.42, 9, TRUSS_Z, 0.014); seg((i - 2) * 0.42, 0.2, -21, (i - 2) * 0.42, 9, -21, 0.014); }
  return new Float32Array(A);
}

// Everything that is a box. Position: x = ox + kx * W, y = oy + ky * trussY.
// A negative width is in units of W. Kinds: 0 plain, 1 speaker, 2 stage deck,
// 3 laser housing, 4 booth.
function boxList() {
  var A = [], i, s;
  function box(ox, kx, oy, ky, z, w, h, d, pitch, kind) { A.push(ox, oy, z, kx, w, h, d, ky, pitch, kind, rnd(), 0); }
  box(0, 0, 0.85, 0, -20.2, -2.0, 1.7, 7.6, 0, 2);
  box(0, 0, 2.27, 0, -19.0, 3.5, 1.05, 0.9, 0, 4);
  box(0, 0, 1.82, 0, -19.6, 5.2, 0.26, 2.6, 0, 0);
  for (i = -1; i <= 1; i++) box(i * 0.95, 0, 2.85, 0, -19.0, 0.62, 0.13, 0.5, -0.12, 0);     // decks and mixer
  for (s = -1; s <= 1; s += 2) {
    box(0, s * 0.80, 2.42, 0, BANK_Z - 0.32, 2.5, 0.42, 0.55, 0, 3);
    box(0, s * 0.80, 1.96, 0, BANK_Z - 0.4, 2.7, 0.5, 0.9, 0, 0);
    for (i = 0; i < 9; i++) {                                                                 // hung line array, curling in
      var c = i / 8;
      box(s * 0.1, s * 0.92, -0.72 - i * 0.40, 1, TRUSS_Z - 0.3 + c * c * 0.35, 1.25, 0.37, 0.72, c * c * 0.26, 1);
    }
    for (i = 0; i < 3; i++) box(s * (3.0 + i * 1.15), 0, 2.15 + (i & 1) * 0.02, 0, -21.4, 1.1, 0.9 + (i === 1 ? 0.75 : 0), 0.8, 0, 1);   // backline
    box(s * 2.6, 0, 1.9, 0, -17.2, 0.8, 0.38, 0.55, -0.5, 1);                                  // floor monitors
  }
  for (i = 0; i < SCANS; i++) box(0, (i - 3.5) / 3.5 * 0.66, -0.38, 1, TRUSS_Z, 0.34, 0.16, 0.3, 0, 0);   // scanner bases
  return new Float32Array(A);
}

var CROWD = 0;
function crowdList() {
  // Rows from the back of the crowd to the front, jittered, then ordered by how
  // far out of the middle of the picture they stand, so narrow tiles draw fewer.
  var L = [], z = -13.2, r = 0;
  while (z < -4.4) {
    var gap = lerp(0.62, 0.74, rnd()), half = -z * 1.12 + 0.8;
    for (var x = -half + (r & 1) * 0.35; x < half; x += gap * (0.86 + rnd() * 0.3)) {
      if (rnd() < 0.05) continue;
      L.push([x, z + (rnd() - 0.5) * 0.5, 0.93 + rnd() * 0.15, rnd() * 6.28, rnd() + (z > -7.5 ? 0.45 : 0), rnd(), rnd(), (rnd() - 0.5) * 0.7]);
    }
    z += lerp(0.85, 1.15, rnd()); r++;
  }
  L.sort(function (a, b) { return Math.abs(a[0] / a[1]) - Math.abs(b[0] / b[1]); });
  CROWD = L.length;
  crowdEdge = new Float32Array(CROWD);
  var D = new Float32Array(CROWD * 8);
  for (var i = 0; i < CROWD; i++) { for (var k = 0; k < 8; k++) D[i * 8 + k] = L[i][k]; crowdEdge[i] = Math.abs(L[i][0] / L[i][1]); }
  return D;
}
var crowdEdge = null;

// Smoke: a 64-cube of tiling noise, made once. Every shaft, sheet and cloud
// samples the same drifting field, which is why the smoke hangs together.
function smokeTexture() {
  var N = 64, D = new Uint8Array(N * N * N), F = new Float32Array(N * N * N), oct, x, y, z, amp = 0.5, tot = 0;
  for (oct = 0; oct < 4; oct++) {
    var p = 4 << oct, G3 = new Float32Array(p * p * p), i;
    for (i = 0; i < G3.length; i++) G3[i] = rnd();
    var a0 = new Int32Array(N), a1 = new Int32Array(N), w = new Float32Array(N);
    for (i = 0; i < N; i++) { var q = i * p / N, fl = q | 0; a0[i] = fl; a1[i] = (fl + 1) % p; w[i] = smooth01(q - fl); }
    for (z = 0; z < N; z++) for (y = 0; y < N; y++) {
      var z0 = a0[z] * p * p, z1 = a1[z] * p * p, y0 = a0[y] * p, y1 = a1[y] * p, wz = w[z], wy = w[y], o = (z * N + y) * N;
      for (x = 0; x < N; x++) {
        var x0 = a0[x], x1 = a1[x], wx = w[x];
        var c00 = G3[z0 + y0 + x0] + (G3[z0 + y0 + x1] - G3[z0 + y0 + x0]) * wx, c01 = G3[z0 + y1 + x0] + (G3[z0 + y1 + x1] - G3[z0 + y1 + x0]) * wx;
        var c10 = G3[z1 + y0 + x0] + (G3[z1 + y0 + x1] - G3[z1 + y0 + x0]) * wx, c11 = G3[z1 + y1 + x0] + (G3[z1 + y1 + x1] - G3[z1 + y1 + x0]) * wx;
        var c0 = c00 + (c01 - c00) * wy, c1 = c10 + (c11 - c10) * wy;
        F[o + x] += (c0 + (c1 - c0) * wz) * amp;
      }
    }
    tot += amp; amp *= 0.55;
  }
  for (x = 0; x < F.length; x++) D[x] = clamp01((F[x] / tot - 0.5) * 1.9 + 0.5) * 255;
  var t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_3D, t);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage3D(gl.TEXTURE_3D, 0, gl.R8, N, N, N, 0, gl.RED, gl.UNSIGNED_BYTE, D);
  gl.generateMipmap(gl.TEXTURE_3D);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.REPEAT); gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.REPEAT);
  return t;
}

// ── Shaders ─────────────────────────────────────────────────────────────────
var HEAD = '#version 300 es\nprecision highp float;\nprecision highp sampler3D;\n';
// Uniforms every program shares. uLA / uLB: the light each bank throws into the
// room; uHall: W, H, truss height, time.
var COMMON = [
  'uniform mat4 uVP;',
  'uniform vec3 uCam;',
  'uniform vec4 uHall;',
  'uniform vec3 uLA, uLB, uFog, uAmb;',
  'uniform vec4 uMus;',                     // bass, treble, kick, wind
  'float h21(vec2 p){ vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }',
  'vec3 bankPos(float s){ return vec3(s * 0.80 * uHall.x, 2.6, -16.4); }',
  // Light from both banks on a surface: broad, soft, coloured.
  'vec3 bankLight(vec3 p, vec3 N, float wrap){',
  '  vec3 a = bankPos(-1.0) - p, b = bankPos(1.0) - p; float da = dot(a, a), db = dot(b, b);',
  '  return uLA * max((dot(N, a) * inversesqrt(da) + wrap) / (1.0 + wrap), 0.0) / (1.0 + da * 0.035)',
  '       + uLB * max((dot(N, b) * inversesqrt(db) + wrap) / (1.0 + wrap), 0.0) / (1.0 + db * 0.035);',
  '}',
  'vec3 fogged(vec3 c, vec3 p){ float d = length(p - uCam); return mix(uFog, c, exp(-d * 0.028)); }', ''
].join('\n');
var SMOKE = [
  'uniform sampler3D uSmoke;',
  'float smoke(vec3 p){',
  '  vec3 w = vec3(uMus.w * 0.35, -uMus.w * 0.10, uMus.w * 0.16);',
  '  float a = texture(uSmoke, (p + w) * 0.052).r, b = texture(uSmoke, (p * vec3(1.0, 1.25, 1.0) + w * 1.7 + a * 1.6) * 0.17).r;',
  '  return a * 0.62 + b * 0.38;',
  '}', ''
].join('\n');

var FS_ROOM = HEAD + COMMON + [
  'in vec2 vUv; in vec3 vRay; out vec4 o;',
  'uniform vec3 uColA, uColB;',
  'void main(){',
  '  vec3 d = normalize(vRay), lo = vec3(-uHall.x, 0.0, -24.0), hi = vec3(uHall.x, uHall.y, 2.0);',
  '  vec3 t3 = (mix(lo, hi, step(0.0, d)) - uCam) / (d + vec3(equal(d, vec3(0.0))) * 1e-5);',
  '  float t = min(t3.x, min(t3.y, t3.z));',
  '  vec3 p = uCam + d * t, N, c, alb = vec3(0.10);',
  '  float occ = 1.0, wash = 0.0;',
  '  if (t == t3.z) {',                                                 // drapes behind the stage
  '    float ph = p.x * 5.2 + sin(p.x * 1.7) * 1.4 + sin(p.y * 0.35 + p.x) * 0.25, f = cos(ph);',
  '    N = normalize(vec3(-sin(ph) * 0.9, 0.0, 1.0)); occ = 0.35 + 0.65 * smoothstep(-1.0, 0.7, f);',
  '    float k = p.x / uHall.x * 3.5, near = abs(fract(k) - 0.5) * 2.0;',
  '    wash = exp(-near * near * 2.6) * exp(-max(p.y - 1.7, 0.0) * mix(0.62, 0.30, uMus.x));',
  '    alb = vec3(0.13);',
  '  } else if (t == t3.x) {',                                          // side walls: tall ribs with panels between
  '    float s = sign(d.x), q = fract(p.z / 1.5) * 1.5, rib = smoothstep(0.0, 0.05, q) - smoothstep(0.26, 0.31, q);',
  '    float edge = smoothstep(0.05, 0.0, abs(q - 0.02)) - smoothstep(0.05, 0.0, abs(q - 0.29));',
  '    N = normalize(vec3(-s, 0.0, edge * 1.6)); occ = mix(0.55, 1.0, rib) * (1.0 - 0.5 * smoothstep(0.03, 0.0, abs(fract(p.y / 2.2) - 0.5) * 2.2 - 0.02));',
  '  } else if (d.y > 0.0) {',                                          // roof: steel deck and purlins
  '    float q = fract(p.z / 2.4) * 2.4, beam = 1.0 - smoothstep(0.14, 0.18, abs(q - 1.2));',
  '    float cor = sin(p.x * 14.0);',
  '    N = normalize(vec3(cor * 0.35 * (1.0 - beam), -1.0, (smoothstep(0.1, 0.0, abs(q - 1.05)) - smoothstep(0.1, 0.0, abs(q - 1.35))) * 1.3));',
  '    occ = mix(0.7, 1.15, beam); alb = vec3(0.085);',
  '  } else { N = vec3(0.0, 1.0, 0.0); alb = vec3(0.03); }',
  '  c = alb * occ * (bankLight(p, N, 0.25) + uAmb * (0.5 + 0.5 * N.y * 0.3));',
  '  c += mix(uColA, uColB, smoothstep(-0.7, 0.7, p.x / uHall.x)) * wash * occ * (0.018 + uMus.x * 0.26);',
  '  o = vec4(fogged(c, p), 1.0);',
  '}'
].join('\n');

var VS_SEG = HEAD + COMMON + [
  'layout(location = 0) in vec3 aPos; layout(location = 1) in vec3 aNrm;',
  'layout(location = 4) in vec4 aA; layout(location = 5) in vec4 aB;',
  'out vec3 vW, vN;',
  'void main(){',
  '  vec3 a = vec3(aA.x * uHall.x, uHall.z + aA.y, aA.z), b = vec3(aB.x * uHall.x, uHall.z + aB.y, aB.z), d = normalize(b - a);',
  '  vec3 s = normalize(cross(d, abs(d.z) > 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(0.0, 0.0, 1.0))), u = cross(s, d);',
  '  vN = s * aNrm.x + u * aNrm.z;',
  '  vW = mix(a, b, aPos.y + 0.5) + vN * aA.w; gl_Position = uVP * vec4(vW, 1.0);',
  '}'
].join('\n');
// Painted steel: lit by the banks, with a hard highlight down one side.
var FS_SEG = HEAD + COMMON + [
  'in vec3 vW, vN; out vec4 o;',
  'void main(){',
  '  vec3 N = normalize(vN), V = normalize(uCam - vW);',
  '  vec3 c = bankLight(vW, N, 0.2) * 0.34 + uAmb * 0.12;',
  '  vec3 Ha = normalize(normalize(bankPos(-1.0) - vW) + V), Hb = normalize(normalize(bankPos(1.0) - vW) + V);',
  '  c += uLA * pow(max(dot(N, Ha), 0.0), 24.0) * 0.5 + uLB * pow(max(dot(N, Hb), 0.0), 24.0) * 0.5;',
  '  o = vec4(fogged(c, vW), 1.0);',
  '}'
].join('\n');

var VS_BOX = HEAD + COMMON + [
  'layout(location = 0) in vec3 aPos; layout(location = 1) in vec3 aNrm; layout(location = 2) in vec2 aUv;',
  'layout(location = 4) in vec4 aP; layout(location = 5) in vec4 aS; layout(location = 6) in vec4 aK;',
  'out vec3 vW, vN, vL; out vec2 vUv; flat out vec4 vK; flat out vec3 vS;',
  'void main(){',
  '  vec3 sz = aS.xyz; if (sz.x < 0.0) sz.x *= -uHall.x;',
  '  vec3 q = aPos * sz; float c = cos(aK.x), s = sin(aK.x);',
  '  q = vec3(q.x, c * q.y - s * q.z, s * q.y + c * q.z);',
  '  vN = vec3(aNrm.x, c * aNrm.y - s * aNrm.z, s * aNrm.y + c * aNrm.z);',
  '  vW = q + vec3(aP.x + aP.w * uHall.x, aP.y + aS.w * uHall.z, aP.z);',
  '  vL = aNrm; vUv = aUv; vK = aK; vS = sz; gl_Position = uVP * vec4(vW, 1.0);',
  '}'
].join('\n');
var FS_BOX = HEAD + COMMON + [
  'in vec3 vW, vN, vL; in vec2 vUv; flat in vec4 vK; flat in vec3 vS; out vec4 o;',
  'uniform vec3 uColA, uColB; uniform float uSpec[12];',
  'void main(){',
  '  vec3 N = normalize(vN), V = normalize(uCam - vW), em = vec3(0.0); float alb = 0.07, k = vK.y;',
  '  vec2 m = vUv * (abs(vL.z) > 0.5 ? vS.xy : abs(vL.x) > 0.5 ? vS.zy : vS.xz), sz = abs(vL.z) > 0.5 ? vS.xy : abs(vL.x) > 0.5 ? vS.zy : vS.xz;',
  '  vec2 e2 = min(m, sz - m); float edge = 1.0 - smoothstep(0.0, 0.035, min(e2.x, e2.y));',
  '  vec3 mixC = mix(uColA, uColB, smoothstep(-0.8, 0.8, vW.x / uHall.x));',
  '  if (k > 0.5 && k < 1.5 && vL.z > 0.5) {',                          // speaker: mesh grille over two cones
  '    vec2 c = vec2(abs(m.x - sz.x * 0.5) - sz.x * 0.25, m.y - sz.y * 0.5); float r = length(c) / (sz.y * 0.42);',
  '    float g = 0.5 + 0.5 * sin(m.x * 170.0) * sin(m.y * 170.0);',
  '    alb = 0.05 + 0.05 * g; N = normalize(N + vec3(c, 0.0) * (r < 1.0 ? -1.6 : 0.0));',
  '    em = mixC * (r < 1.0 ? (1.0 - r) * uMus.x * 0.16 : 0.0);',
  '  } else if (k > 1.5 && k < 2.5) {',                                 // stage: glossy top, light strip along the lip
  '    if (vL.y > 0.5) { alb = 0.06; vec3 R = reflect(-V, N);',
  '      for (int s = 0; s < 2; s++) { vec3 b = bankPos(float(s) * 2.0 - 1.0) - vW; em += (s == 0 ? uLA : uLB) * exp(-abs(b.x) * 0.9) * 0.10; } }',
  '    if (vL.z > 0.5) em = mixC * (exp(-abs(m.y - sz.y + 0.05) * 42.0) * (0.55 + uMus.x * 2.6 + uMus.z * 1.4) + exp(-(sz.y - m.y) * 2.4) * (0.03 + uMus.x * 0.10));',
  '  } else if (k > 2.5 && k < 3.5) {',                                 // laser housing: six apertures
  '    if (vL.z > 0.5) { float q = fract(m.x / sz.x * 6.0) - 0.5; float r = length(vec2(q * sz.x / 6.0, m.y - sz.y * 0.5));',
  '      em = mixC * (smoothstep(0.085, 0.07, r) * 1.2 + smoothstep(0.016, 0.0, abs(r - 0.12)) * 0.35); }',
  '    edge *= 2.0;',
  '  } else if (k > 3.5) {',                                            // booth front: a small LED wall with the spectrum on it
  '    if (vL.z > 0.5) { vec2 g = vec2(24.0, 9.0), c = floor(vUv * g), q = fract(vUv * g) - 0.5; float x = abs(c.x - 11.5) - 0.5;',
  '      float h = uSpec[int(min(x, 11.0))] * 10.0, on = smoothstep(0.0, 0.8, h - c.y);',
  '      float px = smoothstep(0.40, 0.26, max(abs(q.x), abs(q.y)));',
  '      em = mix(uColA, uColB, vUv.x) * px * (0.04 + on * (0.55 + 0.9 * c.y / 9.0)); }',
  '  }',
  '  vec3 L = bankLight(vW, N, 0.2), c = L * alb + uAmb * alb * (0.6 + 0.4 * N.y);',
  '  c += (uLA + uLB + uAmb * 2.0) * edge * 0.018;',
  '  c += uAmb * pow(1.0 - max(dot(N, V), 0.0), 4.0) * 0.05;',
  '  o = vec4(fogged(c, vW) + em, 1.0);',
  '}'
].join('\n');

// Scanner heads: a lathed barrel that turns to face where it fires.
var VS_HEAD = HEAD + COMMON + [
  'layout(location = 0) in vec3 aPos; layout(location = 1) in vec3 aNrm;',
  'layout(location = 4) in vec4 aP; layout(location = 5) in vec4 aD;',
  'out vec3 vW, vN; out vec2 vE;',
  'void main(){',
  '  vec3 d = -aD.xyz, s = normalize(cross(d, vec3(0.0, 0.0, 1.0))), u = cross(s, d);',
  '  mat3 M = mat3(s, d, -u); vN = M * aNrm; vW = aP.xyz + M * aPos;',
  '  vE = vec2(aPos.y, aD.w); gl_Position = uVP * vec4(vW, 1.0);',
  '}'
].join('\n');
var FS_HEAD = HEAD + COMMON + [
  'in vec3 vW, vN; in vec2 vE; out vec4 o; uniform vec3 uColC;',
  'void main(){',
  '  vec3 N = normalize(vN), V = normalize(uCam - vW);',
  '  vec3 c = bankLight(vW, N, 0.3) * 0.16 + uAmb * 0.10 + (uLA + uLB) * pow(1.0 - max(dot(N, V), 0.0), 3.0) * 0.12;',
  '  c *= 0.6 + 0.4 * step(0.0, sin(vE.x * 130.0));',
  '  c = fogged(c, vW) + uColC * smoothstep(-0.27, -0.285, vE.x) * (0.05 + vE.y * 5.0);',
  '  o = vec4(c, 1.0);',
  '}'
].join('\n');

var VS_CROWD = HEAD + COMMON + [
  'layout(location = 0) in vec3 aPos; layout(location = 1) in vec3 aNrm; layout(location = 2) in vec2 aUv;',
  'layout(location = 4) in vec4 aI; layout(location = 5) in vec4 aJ;',   // x, z, height, phase / arm seed, phone seed, seed, turn
  'uniform vec4 uCr;',                      // how lively, arms in the air, kick hop, phones out
  'out vec3 vW, vN; flat out float vPh;',
  'void main(){',
  '  vec3 p = aPos, n = aNrm; float t = uHall.w, ph = aI.w; vPh = 0.0;',
  '  bool holds = aJ.y > 0.90; float up = smoothstep(aJ.x, aJ.x + 0.22, uCr.y * 1.35 - 0.28);',
  '  float ph2 = holds ? uCr.w : 0.0;',
  '  if (aUv.x > 3.5) { float kind = fract(ph * 5.3); vec3 q = p - vec3(0.0, 1.69, 0.0);',
  '    q *= kind < 0.35 ? vec3(0.86) : kind < 0.7 ? vec3(1.0, 1.0, 1.05) : vec3(1.04, 1.04, 1.12); if (kind > 0.78 && q.y < 0.0) { q.x *= 1.0 + q.y * q.y * 14.0; q.y *= 1.9; } p = q + vec3(0.0, 1.69, 0.0); }',
  '  else if (aUv.x > 0.5) {',
  '    float side = aUv.x < 1.5 ? -1.0 : 1.0, r = up; if (side < 0.0 && aJ.z < 0.45) r *= 0.0;',
  '    if (side > 0.0) r = max(r, ph2);',
  '    float th = mix(0.10, 2.55 + 0.4 * sin(ph * 3.0), r) + r * (sin(t * 3.1 + ph) * 0.10 * uCr.x - uCr.z * 0.35);',
  '    float bend = mix(0.25, (0.55 - 0.9 * fract(ph * 7.0)) * 0.9 + uCr.z * 0.6, r);',
  '    vec2 d1 = vec2(side * sin(th), -cos(th)), d2 = vec2(side * sin(th + bend), -cos(th + bend));',
  '    float a = min(aUv.y, 0.5), b = max(aUv.y - 0.5, 0.0); vec2 q = vec2(side * 0.215, 1.375) + (d1 * a + d2 * b) * 0.60;',
  '    vec2 dd = aUv.y > 0.5 ? d2 : d1, pp = vec2(-dd.y, dd.x);',
  '    if (aUv.x > 2.5) { vPh = 1.0; p = vec3(q, -0.03) + aPos * step(0.5, ph2) + vec3(0.0, 0.05, 0.0); }',
  '    else { p = vec3(q + pp * aPos.x, aPos.z - 0.05 * r * aUv.y); n = vec3(pp * aNrm.x + dd * aNrm.y, aNrm.z); }',
  '  }',
  '  float c = cos(aJ.w), s = sin(aJ.w); if (vPh > 0.5) { c = 1.0; s = 0.0; }',
  '  p.xz = mat2(c, s, -s, c) * p.xz; n.xz = mat2(c, s, -s, c) * n.xz;',
  '  p *= aI.z;',
  '  float sway = sin(t * (0.5 + aJ.z * 0.4) + ph) * (0.03 + uCr.x * 0.05);',
  '  p.x += sway * p.y; p.y += uCr.z * (0.05 + 0.13 * aJ.z) + uCr.x * 0.05 * abs(sin(t * 6.2832 + ph * 0.25));',
  '  vW = p + vec3(aI.x, 0.0, aI.y); vN = n; gl_Position = uVP * vec4(vW, 1.0);',
  '}'
].join('\n');
var FS_CROWD = HEAD + COMMON + [
  'in vec3 vW, vN; flat in float vPh; out vec4 o; uniform vec3 uColC; uniform vec2 uScan;',
  'void main(){',
  '  vec3 N = normalize(vN), V = normalize(uCam - vW); if (dot(N, V) < 0.0) N = -N;',
  '  float f = 1.0 - max(dot(N, V), 0.0), rim = smoothstep(0.35, 1.0, f); rim *= rim * (0.35 + 0.65 * max(N.y * 0.75 + 0.45, 0.0));',
  '  float cloth = 0.75 + 0.5 * h21(floor(vW.xy * 60.0));',
  '  vec3 a = normalize(bankPos(-1.0) - vW), b = normalize(bankPos(1.0) - vW), m = normalize(vec3(0.0, 4.0, -18.0) - vW);',
  '  vec3 c = uLA * rim * pow(max(dot(N, a) * 0.6 + 0.4, 0.0), 2.0) + uLB * rim * pow(max(dot(N, b) * 0.6 + 0.4, 0.0), 2.0);',
  '  c *= 0.95 * cloth; c += uAmb * (rim * max(dot(N, m) * 0.5 + 0.5, 0.0) * 0.5 + 0.012);',
  '  c += (uLA + uLB) * max(N.y, 0.0) * 0.022 * cloth; c += uColC * uScan.x * max(N.y, 0.0) * rim * 0.5;',
  '  c = mix(uFog * 0.8, c, exp(-length(vW - uCam) * 0.035));',
  '  if (vPh > 0.5) c = N.z > 0.5 ? mix(uColC, vec3(1.0), 0.5) * 0.32 : vec3(0.01);',
  '  o = vec4(c, 1.0);',
  '}'
].join('\n');

// A shaft of light: a strip turned to the viewer, clipped just in front of the
// eye, with never less than about a pixel of core so far beams do not crawl.
var VS_BEAM = HEAD + COMMON + [
  'layout(location = 4) in vec4 aA; layout(location = 5) in vec4 aB; layout(location = 6) in vec4 aC;',
  'uniform vec3 uPx;',                      // target width, height, pixels per radian-ish
  'out vec3 vW; out vec3 vS; flat out vec4 vC; flat out float vP;',
  'const float Q = 13.0;',
  'void main(){',
  '  float s = float(gl_VertexID & 1) * 2.0 - 1.0, k = float(gl_VertexID >> 1) / 28.0;',
  '  vec4 a = uVP * vec4(aA.xyz, 1.0), b = uVP * vec4(aB.xyz, 1.0); float te = 1.0;',
  '  if (b.w < 0.5) te = (a.w - 0.5) / (a.w - b.w);',
  '  float wa = a.w, wb = mix(a.w, b.w, te), t = te * k * wa / mix(wb, wa, k);',   // even steps on screen
  '  vec3 P = mix(aA.xyz, aB.xyz, t); vec4 c = mix(a, b, t), e = mix(a, b, te);',
  '  vec2 dir = normalize((e.xy / e.w - a.xy / a.w) * uPx.xy + vec2(1e-5, 0.0));',
  '  float r = aA.w * uPx.z / c.w, rp = max(r, 0.8);',
  '  c.xy += vec2(-dir.y, dir.x) * s * (rp * Q) * 2.0 / uPx.xy * c.w;',
  '  vec3 V = normalize(uCam - P), D = normalize(aB.xyz - aA.xyz); float fw = max(dot(V, D), 0.0), sn = length(cross(V, D));',
  '  float g = (0.62 + 1.5 * fw * fw * fw) / max(sn, 0.30) * min(1.0, 0.35 + 0.65 * r / rp);',
  '  g *= smoothstep(0.5, 5.0, c.w);',                                   // melts away before it reaches the lens
  '  vW = P; vS = vec3(s * Q, length(P - aA.xyz), g); vC = aC; vP = aB.w; gl_Position = c;',
  '}'
].join('\n');
var FS_BEAM = HEAD + COMMON + SMOKE + [
  'in vec3 vW; in vec3 vS; flat in vec4 vC; flat in float vP; out vec4 o;',
  'void main(){',
  '  float d = abs(vS.x), q = 1.0 - d / 13.0, n = smoothstep(0.34, 0.76, smoke(vW)); n *= n * (1.6 - 0.6 * n);',
  '  float core = exp(-d * d * 0.9), halo = 0.085 * q * q / (1.0 + d * d * 0.22);',
  '  float at = exp(-vS.y * 0.022) * (1.0 + 1.6 * exp(-vS.y * 0.7));',
  '  float sq = vS.y * 34.0 + uHall.w * 7.0, sg = floor(sq); float sp = mix(h21(vec2(sg, vC.a)), h21(vec2(sg + 1.0, vC.a)), fract(sq)); sp = sp * sp * sp * uMus.y * (vC.a > 39.0 ? 0.6 : 1.4) * vS.z * smoothstep(22.0, 4.0, length(uCam - vW) - 8.0);',
  '  float I = (core * (0.20 + 1.35 * n + sp) + halo * (0.12 + 2.6 * n)) * vP * at * vS.z;',
  '  vec3 c = vC.rgb * I + vec3(1.0) * core * core * I * 0.16;',
  '  o = vec4(c, 0.0);',
  '}'
].join('\n');

// Where a beam lands: a hot dot, laser speckle and a pool of light, laid flat
// on the surface and smeared along the beam.
var VS_HIT = HEAD + COMMON + [
  'layout(location = 4) in vec4 aA; layout(location = 5) in vec4 aN; layout(location = 6) in vec4 aC; layout(location = 7) in vec4 aD;',
  'out vec2 vQ; out vec3 vW; flat out vec4 vC; flat out float vP;',
  'void main(){',
  '  vec2 q = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0 - 1.0;',
  '  vec3 N = aN.xyz, t = aD.xyz - N * dot(aD.xyz, N); float l = length(t); t = l > 0.02 ? t / l : normalize(cross(N, vec3(0.3, 0.5, 0.8)));',
  '  vec3 b = cross(N, t); float st = 1.0 / max(abs(dot(aD.xyz, N)), 0.35);',
  '  vW = aA.xyz + N * 0.03 + (t * q.x * st + b * q.y) * aA.w; vQ = q; vC = aC; vP = aN.w; gl_Position = uVP * vec4(vW, 1.0);',
  '}'
].join('\n');
var FS_HIT = HEAD + COMMON + [
  'in vec2 vQ; in vec3 vW; flat in vec4 vC; flat in float vP; out vec4 o;',
  'void main(){',
  '  float r = length(vQ); if (r > 1.0) discard; float e = 1.0 - r;',
  '  vec3 cell = floor(vW * 26.0); float sp = h21(cell.xy + cell.z * 7.3 + floor(uHall.w * 9.0) * 0.37);',
  '  float I = exp(-r * r * 620.0) * 7.0 + exp(-r * 9.0) * 0.5 * (0.45 + 1.1 * sp * (0.6 + uMus.y)) + e * e * 0.075;',
  '  o = vec4((vC.rgb * I + exp(-r * r * 900.0) * 2.0) * vP, 0.0);',
  '}'
].join('\n');

// Lens glare on the apertures and scanner heads.
var VS_FLARE = HEAD + COMMON + [
  'layout(location = 4) in vec4 aA; layout(location = 5) in vec4 aC; uniform vec3 uPx; out vec2 vQ; flat out vec4 vC;',
  'void main(){',
  '  vec2 q = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0 - 1.0; vec4 c = uVP * vec4(aA.xyz, 1.0);',
  '  c.xy += q * vec2(3.4, 1.0) * aA.w * uPx.z / c.w * 2.0 / uPx.xy * c.w; c.z -= 0.02 * c.w; vQ = q * vec2(3.4, 1.0); vC = aC; gl_Position = c;',
  '}'
].join('\n');
var FS_FLARE = HEAD + [
  'in vec2 vQ; flat in vec4 vC; out vec4 o;',
  'void main(){',
  '  float r = length(vQ), f = max(1.0 - r, 0.0), sx = max(1.0 - abs(vQ.x) / 3.4, 0.0);',
  '  float I = exp(-r * r * 90.0) * 5.0 + f * f * f * 0.42 + exp(-abs(vQ.y) * 60.0) * sx * sx * sx * 0.55;',
  '  o = vec4((vC.rgb * I + exp(-r * r * 150.0) * 2.0) * vC.a, 0.0);',
  '}'
].join('\n');

// Sheets of light, drawn small and soft: the smoke cuts them into marble.
var SHEET_FN = [
  'float sheet(vec3 p, vec3 N, float along){',
  '  float n = smoke(p * 1.35), v = abs(dot(N, normalize(uCam - p)));',
  '  float cut = smoothstep(0.36, 0.80, n); cut = cut * cut * 1.5 + 0.05;',
  '  return cut / max(v, 0.16) * (1.0 / (1.0 + along * 0.10)) * smoothstep(0.8, 5.0, length(uCam - p));',
  '}', ''
].join('\n');
var VS_FAN = HEAD + COMMON + [
  'layout(location = 4) in vec4 aA; layout(location = 5) in vec4 aB; layout(location = 6) in vec4 aE; layout(location = 7) in vec4 aC;',
  'out vec3 vW; out float vL; flat out vec3 vN; flat out vec4 vC;',
  'void main(){',
  '  vec3 p = gl_VertexID == 0 ? aA.xyz : gl_VertexID == 1 ? aB.xyz : gl_VertexID == 2 ? vec3(aA.w, aA.yz) : aE.xyz;',
  '  vN = normalize(cross(aB.xyz - aA.xyz, aE.xyz - aA.xyz) + 1e-5); vL = (gl_VertexID & 1) == 0 ? 0.0 : length(p - aA.xyz);',
  '  vW = p; vC = aC; gl_Position = uVP * vec4(p, 1.0);',
  '}'
].join('\n');
var FS_FAN = HEAD + COMMON + SMOKE + SHEET_FN + [
  'in vec3 vW; in float vL; flat in vec3 vN; flat in vec4 vC; out vec4 o;',
  'void main(){ float s = sheet(vW, vN, vL); if (!(s < 40.0)) s = 0.0; o = vec4(vC.rgb * vC.a * s, 1.0); }'
].join('\n');
// The liquid sky: a sheet thrown from high over the stage out over the crowd,
// its far edge drawn by the waveform.
var VS_SKY = HEAD + COMMON + [
  'uniform float uWv[64]; out vec3 vW; out vec3 vQ;',
  'void main(){',
  '  float x = float(gl_VertexID >> 1) / 63.0, far = float(gl_VertexID & 1), h = uWv[gl_VertexID >> 1];',
  '  vec3 a = vec3(0.0, uHall.z - 1.15, -20.6), b = vec3((x - 0.5) * 2.6 * uHall.x, uHall.z - 0.35 + h * 9.0, -5.0);',
  '  b.y += sin(x * 5.0 + uHall.w * 0.35) * 0.35;',
  '  vW = mix(a, b, far); vQ = vec3(x, far, far * length(b - a)); gl_Position = uVP * vec4(vW, 1.0);',
  '}'
].join('\n');
var FS_SKY = HEAD + COMMON + SMOKE + SHEET_FN + [
  'in vec3 vW; in vec3 vQ; out vec4 o; uniform vec3 uColA, uColB; uniform float uSky;',
  'void main(){',
  '  vec3 N = normalize(cross(dFdx(vW), dFdy(vW)) + 1e-9); float a = vQ.x;',
  '  float g = floor(a * 46.0), f = fract(a * 46.0), ray = mix(h21(vec2(g, 3.0)), h21(vec2(g + 1.0, 3.0)), smoothstep(0.0, 1.0, f));',
  '  float I = sheet(vW, N, vQ.z) * (0.45 + 0.9 * ray) * smoothstep(0.0, 0.12, a) * smoothstep(1.0, 0.88, a);',
  '  if (!(I < 40.0)) I = 0.0; o = vec4(mix(uColA, uColB, smoothstep(0.2, 0.8, a)) * I * uSky, 1.0);',
  '}'
].join('\n');

// The air itself: a short march through the smoke, lit by both banks, the
// wash lights over the stage and the fog lying on the deck.
var FS_AIR = HEAD + COMMON + SMOKE + [
  'in vec2 vUv; in vec3 vRay; out vec4 o; uniform vec3 uColA, uColB; uniform vec2 uAir;',
  'void main(){',
  '  vec3 d = normalize(vRay), sum = vec3(0.0); float t1 = 25.0 / max(-d.z, 0.3);',
  '  t1 = min(t1, (d.y > 0.0 ? uHall.y - uCam.y : -uCam.y) / (abs(d.y) < 1e-4 ? 1e-4 : d.y)); t1 = min(t1, uHall.x / max(abs(d.x), 1e-4));',
  '  float t0 = 5.0, st = max(t1 - t0, 0.0) / 9.0, j = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));',
  '  for (int i = 0; i < 9; i++) {',
  '    vec3 p = uCam + d * (t0 + (float(i) + j) * st); float n = texture(uSmoke, (p + vec3(uMus.w * 0.35, -uMus.w * 0.1, uMus.w * 0.16)) * vec3(0.045, 0.07, 0.045)).r;',
  '    n = smoothstep(0.30, 0.85, n); float low = exp(-max(p.y - 1.6, 0.0) * 0.55);',
  '    vec3 a = p - bankPos(-1.0), b = p - bankPos(1.0);',
  '    vec3 L = uLA / (1.0 + dot(a, a) * 0.10) + uLB / (1.0 + dot(b, b) * 0.10) + uAmb * 0.045;',
  '    float k = p.x / uHall.x * 3.5, u = abs(fract(k) - 0.5) / 3.5 * uHall.x, dr = uHall.z - p.y, w = 0.14 + max(dr, 0.0) * 0.13;',  // seven soft wash lights
  '    float cone = exp(-(u * u) / (w * w)) * exp(-pow((p.z + 21.0) / (w * 1.6 + 0.6), 2.0)) * step(0.0, dr) / (0.6 + dr * 0.5) * step(abs(k), 3.0);',
  '    vec3 wc = mix(uColA, uColB, smoothstep(-0.7, 0.7, p.x / uHall.x));',
  '    sum += (L * (0.10 + n * 0.9) + wc * cone * (0.3 + n) * uAir.y + wc * low * step(p.z, -14.0) * n * uAir.x) * st;',
  '  }',
  '  o = vec4(sum * 0.042, 1.0);',
  '}'
].join('\n');
var FS_COPY = '#version 300 es\nprecision highp float;\nin vec2 vUv; out vec4 o; uniform sampler2D uTex;\nuniform vec4 uC;\nvoid main(){ vec2 d = uC.xy; vec3 c = texture(uTex, vUv).rgb * 0.2;\n c += (texture(uTex, vUv + d).rgb + texture(uTex, vUv - d).rgb + texture(uTex, vUv + vec2(d.x, -d.y)).rgb + texture(uTex, vUv + vec2(-d.x, d.y)).rgb) * 0.2;\n o = vec4(c * uC.z, 0.0); }';
var VS_COPY = '#version 300 es\nout vec2 vUv; uniform float uZ;\nvoid main(){ vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)); vUv = p; gl_Position = vec4(p * 2.0 - 1.0, uZ, 1.0); }';

// ── WebGL renderer ──────────────────────────────────────────────────────────
var G = null, glFailed = false, builtGen = -1;
var cam = camNew(40, 0.3, 60), gov = govNew({ budgetMs: 9 });
var POST = { exposure: 1.0, bloom: 0.75, threshold: 0.9, knee: 0.6, radius: 1.1, vignette: 0.42, grain: 0.035, aberration: 0, saturation: 1.05, time: 0 };
var Q_MSAA = [4, 4, 2, 0, 0], Q_CROWD = [1, 1, 0.9, 0.8, 0.7], Q_AIR = [0.5, 0.42, 0.36, 0.33, 0.3];
var beamD = new Float32Array(MAXB * 12), hitD = new Float32Array(BEAMS * 16), flareD = new Float32Array((12 + SCANS) * 8), fanD = new Float32Array(10 * 16), headD = new Float32Array(SCANS * 8);
var nBeam = 0, nHit = 0, nFlare = 0, nFan = 0;
var ends = new Float32Array(12 * 4), srcs = new Float32Array(12 * 3);
var lA = new Float32Array(3), lB = new Float32Array(3), lC = new Float32Array(3), roomA = new Float32Array(3), roomB = new Float32Array(3), fogC = new Float32Array(3), ambC = new Float32Array(3);
var hall = new Float32Array(4), mus = new Float32Array(4);
var air = null;

// A laser is one pure colour: take the theme's hue and push it to full
// strength. Near-grey covers become a white laser with a breath of their tint.
function laserColour(o, c) {
  var hi = Math.max(c[0], c[1], c[2], 1e-4), lo = Math.min(c[0], c[1], c[2]) / hi, keep = lerp(0.85, 0.34, smooth01((1 - lo) / 0.3));
  for (var i = 0; i < 3; i++) o[i] = (c[i] / hi - lo) / Math.max(1 - lo, 0.02) * (1 - lo * keep) + lo * keep;
  return colScale(o, o, 1.0 / (0.55 + 0.9 * colLuma(o)));   // blue lasers need more light than green to look as bright
}

function instanced(verts, layout, stride, count) {
  var vao = gl.createVertexArray(), buf = gl.createBuffer(), m = { vao: vao, count: verts, buf: buf };
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, stride * 4 * count, gl.DYNAMIC_DRAW);
  glInstances(m, buf, layout, stride);
  return m;
}
function upload(m, data, n, stride) {
  gl.bindBuffer(gl.ARRAY_BUFFER, m.buf);
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, n * stride);
}

function buildGL() {
  var g = {}, L4 = [[4, 4], [5, 4], [6, 4], [7, 4]], L3 = [[4, 4], [5, 4], [6, 4]], L2 = [[4, 4], [5, 4]];
  postInit({ samples: 4, levels: 6 });
  air = rtNew({ hdr: true, small: true });
  g.room = glProgram(GLSL_RAY_VS, FS_ROOM, 'hall'); g.seg = glProgram(VS_SEG, FS_SEG, 'truss'); g.box = glProgram(VS_BOX, FS_BOX, 'boxes');
  g.head = glProgram(VS_HEAD, FS_HEAD, 'scanner heads'); g.crowd = glProgram(VS_CROWD, FS_CROWD, 'crowd');
  g.beam = glProgram(VS_BEAM, FS_BEAM, 'beams'); g.hit = glProgram(VS_HIT, FS_HIT, 'spots'); g.flare = glProgram(VS_FLARE, FS_FLARE, 'glare');
  g.fan = glProgram(VS_FAN, FS_FAN, 'fans'); g.sky = glProgram(VS_SKY, FS_SKY, 'sky'); g.air = glProgram(GLSL_RAY_VS, FS_AIR, 'air'); g.copy = glProgram(VS_COPY, FS_COPY, 'copy');
  g.smoke = smokeTexture();
  var segs = trussSegments(), boxes = boxList(), people = crowdList();
  g.mSeg = glMesh(meshCylinder(1, 1, 1, 7, false)); glInstances(g.mSeg, segs, L2, 8); g.nSeg = segs.length / 8;
  g.mBox = glMesh(meshBox(1, 1, 1)); glInstances(g.mBox, boxes, L3, 12); g.nBox = boxes.length / 12;
  g.mCrowd = glMesh(personMesh()); glInstances(g.mCrowd, people, L2, 8);
  g.mDj = glMesh(personMesh()); glInstances(g.mDj, new Float32Array([0, -20.0, 1.0, 2.0, 0.25, 0, 0.9, 0]), L2, 8);
  g.mHead = glMesh(meshLathe([0, -0.29, 0.10, -0.29, 0.10, -0.29, 0.125, -0.27, 0.125, -0.16, 0.10, -0.14, 0.105, 0.04, 0.07, 0.12, 0, 0.13], 14));
  g.headBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, g.headBuf); gl.bufferData(gl.ARRAY_BUFFER, headD.byteLength, gl.DYNAMIC_DRAW);
  glInstances(g.mHead, g.headBuf, L2, 8);
  g.beams = instanced(58, L3, 12, MAXB); g.hits = instanced(4, L4, 16, BEAMS); g.flares = instanced(4, L2, 8, 12 + SCANS); g.fans = instanced(4, L4, 16, 10);
  return g;
}

function put4(D, o, a, b, c, d) { D[o] = a; D[o + 1] = b; D[o + 2] = c; D[o + 3] = d; }

// Aim every beam and find where it lands: one ray against the hall each.
function aimRig(W, H, wide) {
  var i, s, side, k; nBeam = nHit = nFlare = nFan = 0;
  var gain = 1 + S.kickGlow * (S.reduced ? 0.3 : 1.3);
  for (side = 0; side < 2; side++) for (i = 0; i < 6; i++) {
    var n = side * 6 + i, e = energy[n], col = side === 0 ? lA : lB, dirS = side === 0 ? -1 : 1;
    var ox = dirS * 0.80 * W - dirS * (i - 2.5) * 2.5 / 6, oy = BANK_Y, oz = BANK_Z + 0.02;
    srcs[n * 3] = ox; srcs[n * 3 + 1] = oy; srcs[n * 3 + 2] = oz;
    var pw = (0.10 + e * 1.45) * gain, look0 = 0;
    for (s = 0; s < SPLITS; s++) {
      var sp = s === 0 ? 0 : s === 1 ? -1 : 1, d = beamDir(side, i, sp, wide), q = s === 0 ? pw : pw * 0.42 * smooth01(envLevel.v * 2.4 - 0.3);
      if (q < 0.012) continue;
      var tx = ((d[0] > 0 ? W : -W) - ox) / (d[0] || 1e-5), ty = ((d[1] > 0 ? H : 0) - oy) / (d[1] || 1e-5), tz = ((d[2] > 0 ? 1.5 : BACK) - oz) / (d[2] || 1e-5);
      var t = Math.min(tx, ty, tz), hx = ox + d[0] * t, hy = oy + d[1] * t, hz = oz + d[2] * t;
      var b = nBeam++ * 12;
      put4(beamD, b, ox, oy, oz, 0.020 + e * 0.022 * (s ? 0.6 : 1)); put4(beamD, b + 4, hx, hy, hz, q * 2.6); put4(beamD, b + 8, col[0], col[1], col[2], n * 3.1 + s);
      if (hz < -1 && hz > BACK - 0.1) {
        var h = nHit++ * 16;
        put4(hitD, h, hx, hy, hz, (s ? 0.9 : 1.5) + e * 0.9);
        put4(hitD, h + 4, t === tx ? (d[0] > 0 ? -1 : 1) : 0, t === ty ? (d[1] > 0 ? -1 : 1) : 0, t === tz ? 1 : 0, q * 1.1 * (1 + S.kickGlow * (S.reduced ? 0 : 1.2)));
        put4(hitD, h + 8, col[0], col[1], col[2], n); put4(hitD, h + 12, d[0], d[1], d[2], 0);
      }
      if (s === 0) { put4(ends, n * 4, hx, hy, hz, e); look0 = Math.max(d[2], 0); }
    }
    k = nFlare++ * 8;
    put4(flareD, k, ox, oy, oz + 0.03, 0.42 + e * 0.5 + look0 * 0.4); put4(flareD, k + 4, col[0], col[1], col[2], (0.22 + e * 0.75) * (0.7 + look0) * gain);
  }
  // A faint plane of light between neighbours: the nearer together, the denser.
  for (side = 0; side < 2; side++) for (i = 0; i < 5; i++) {
    var a = side * 6 + i, c = a + 1, f = nFan++ * 16, w = Math.hypot(ends[a * 4] - ends[c * 4], ends[a * 4 + 1] - ends[c * 4 + 1], ends[a * 4 + 2] - ends[c * 4 + 2]);
    col = side === 0 ? lA : lB;
    var I = (0.03 + 0.55 * ends[a * 4 + 3] * ends[c * 4 + 3] + S.kickGlow * 0.10) * 1.1 / (1 + w * 0.10);
    put4(fanD, f, srcs[a * 3], BANK_Y, BANK_Z, srcs[c * 3]);
    put4(fanD, f + 4, ends[a * 4], ends[a * 4 + 1], ends[a * 4 + 2], 0); put4(fanD, f + 8, ends[c * 4], ends[c * 4 + 1], ends[c * 4 + 2], 0);
    put4(fanD, f + 12, col[0], col[1], col[2], I);
  }
  for (i = 0; i < SCANS; i++) {
    var x = (i - 3.5) / 3.5 * 0.66 * W, y = hall[2] - 0.62, dx = Math.sin(scanA[i]), dz = Math.sin(scanB[i]) * 1.25, dy = -1, l = Math.hypot(dx, dy, dz);
    dx /= l; dy /= l; dz /= l; k = i * 8;
    put4(headD, k, x, y, TRUSS_Z, 0); put4(headD, k + 4, dx, dy, dz, scanI[i]);
    var pwS = scanI[i] * (0.5 + envSlow.v) * 1.5;
    if (pwS > 0.012) {
      var T = (1.5 - y) / dy; b = nBeam++ * 12;
      put4(beamD, b, x + dx * 0.28, y + dy * 0.28, TRUSS_Z + dz * 0.28, 0.016); put4(beamD, b + 4, x + dx * T, 1.5, TRUSS_Z + dz * T, pwS * 1.9); put4(beamD, b + 8, lC[0], lC[1], lC[2], i * 5.7 + 40);
      k = nFlare++ * 8; put4(flareD, k, x + dx * 0.3, y + dy * 0.3, TRUSS_Z + dz * 0.3, 0.35); put4(flareD, k + 4, lC[0], lC[1], lC[2], pwS * 0.9);
    }
  }
}

function common(p) {
  var u = p.u;
  gl.useProgram(p.prog);
  gl.uniformMatrix4fv(u.uVP, false, cam.viewProj); gl.uniformMatrix4fv(u.uInvViewProj, false, cam.invViewProj);
  gl.uniform3fv(u.uCam, cam.eye); gl.uniform4fv(u.uHall, hall); gl.uniform4fv(u.uMus, mus);
  gl.uniform3fv(u.uLA, roomA); gl.uniform3fv(u.uLB, roomB); gl.uniform3fv(u.uFog, fogC); gl.uniform3fv(u.uAmb, ambC);
  gl.uniform3fv(u.uColA, lA); gl.uniform3fv(u.uColB, lB); gl.uniform3fv(u.uColC, lC);
  gl.uniform1i(u.uSmoke, 2);
  return u;
}

// Lay the small air picture over the scene, at depth z, slightly softened.
function layAir(gain, z) {
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.depthMask(false);
  gl.useProgram(G.copy.prog); glBindTex(0, air.tex); gl.uniform1i(G.copy.u.uTex, 0);
  gl.uniform4f(G.copy.u.uC, 0.9 / air.w, 0.9 / air.h, gain, 0); gl.uniform1f(G.copy.u.uZ, z);
  glDrawFullscreen();
  gl.disable(gl.BLEND); gl.depthMask(true);
}

function drawGL(f, dt) {
  if (builtGen !== glGen) {
    try { G = buildGL(); builtGen = glGen; } catch (err) {
      if (gl.isContextLost()) return;   // lost while building: try again once it is back
      glFailed = true; G = null;
      if (typeof console !== 'undefined') console.error('lasers: WebGL set-up failed, using 2D. ' + (err && err.message));
      return;
    }
  }
  var u, i, q = gov.level, aspect = glW / glH, level = envLevel.v, bass = envBass.v;
  colTheme(f.theme);
  laserColour(lA, colT.accent); laserColour(lB, colT.accent2);
  laserColour(lC, colT.highlight); colMix(lC, lC, colWhite, 0.55);

  // Lens and hall follow the tile. The picture is shifted up in the lens
  // instead of tilting the camera, so the walls stay upright.
  var tan = Math.max(0.30, Math.min(0.68, 0.56 / Math.sqrt(aspect))), W = Math.max(5.5, 14.6 * aspect * tan), H = EYE_Y + 22 * tan;
  hall[0] = W; hall[1] = H; hall[2] = EYE_Y + 18.3 * tan; hall[3] = S.t;
  mus[0] = bass; mus[1] = envTreble.v; mus[2] = S.kickGlow; mus[3] = S.wind;
  var push = S.reduced ? 0 : envSlow.v * 1.6, sway = S.reduced ? 0 : 1;
  v3Set(cam.eye, Math.sin(S.t * 0.13) * 0.45 * sway, EYE_Y + Math.sin(S.t * 0.17) * 0.06 * sway, -push);
  v3Set(cam.target, cam.eye[0] * 0.3, cam.eye[1], -18);
  cam.fov = 2 * Math.atan(tan); cam.aspect = aspect;
  m4Perspective(cam.proj, cam.fov, aspect, cam.near, cam.far);
  cam.proj[9] = SHIFT;
  m4LookAt(cam.view, cam.eye, cam.target, cam.up);
  m4Mul(cam.viewProj, cam.proj, cam.view); m4Invert(cam.invViewProj, cam.viewProj);

  aimRig(W, H, lerp(0.85, 1.45, clamp01((aspect - 0.7) / 2)));
  var eA = 0, eB = 0;
  for (i = 0; i < 6; i++) { eA += energy[i] / 6; eB += energy[6 + i] / 6; }
  colScale(roomA, lA, 0.20 + eA * 0.62 + S.kickGlow * 0.34); colScale(roomB, lB, 0.20 + eB * 0.62 + S.kickGlow * 0.34);
  for (i = 0; i < 3; i++) { var a0 = roomA[i] + roomB[i]; ambC[i] = a0 * 0.5; fogC[i] = a0 * 0.010 + colT.bg[i] * 0.35; }

  govBegin(gov);
  var scale = Math.min(1, 1440 / glH) * gov.scale, w = Math.round(glW * scale), h = Math.round(glH * scale);
  postSamples(Q_MSAA[q]); postResize(w, h);
  w = post.scene.w; h = post.scene.h;
  rtResize(air, Math.max(2, Math.round(w * Q_AIR[q])), Math.max(2, Math.round(h * Q_AIR[q])));
  upload(G.beams, beamD, nBeam, 12); if (nHit) upload(G.hits, hitD, nHit, 16); upload(G.flares, flareD, nFlare, 8); upload(G.fans, fanD, nFan, 16);
  gl.bindBuffer(gl.ARRAY_BUFFER, G.headBuf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, headD);
  gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_3D, G.smoke); gl.activeTexture(gl.TEXTURE0);

  // 1. The air, small: smoke, fans and the liquid sky.
  rtBind(air);
  gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND); gl.depthMask(false);
  u = common(G.air); gl.uniform2f(u.uAir, 0.10 + bass * 0.32, 0.45 + bass * 2.6 + S.kickGlow * 1.2);
  glDrawFullscreen();
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
  common(G.fan); gl.bindVertexArray(G.fans.vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, nFan);
  var sky = S.reduced ? level * 0.12 : level * 0.10 + S.snareGlow * 0.85;
  if (sky > 0.004) {
    u = common(G.sky); gl.uniform1fv(u.uWv, wavS); gl.uniform1f(u.uSky, sky);
    gl.bindVertexArray(glEmptyVao()); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 128);
  }

  // 2. Solid things.
  postBegin();
  gl.disable(gl.BLEND); gl.depthMask(true); gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT);
  gl.disable(gl.DEPTH_TEST);
  common(G.room); glDrawFullscreen();
  layAir(0.62, 1);                                    // most of the air hangs behind the rig, so the rig reads against it
  gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK);
  u = common(G.box); gl.uniform1fv(u.uSpec, energy); glDraw(G.mBox, G.nBox);
  gl.disable(gl.CULL_FACE);
  common(G.seg); glDraw(G.mSeg, G.nSeg);
  common(G.head); glDraw(G.mHead, SCANS);
  var scanSum = 0; for (i = 0; i < SCANS; i++) scanSum += scanI[i];
  u = common(G.crowd); gl.uniform2f(u.uScan, scanSum * 0.5, 0);
  var lively = S.reduced ? 0.15 : smooth01(level * 2.2 - 0.2), arms = clamp01(envSlow.v * 2.6 - 0.25);
  gl.uniform4f(u.uCr, lively, arms, S.reduced ? 0 : hop.x, smooth01(1.2 - arms * 3) * (1 - idle.v) * smooth01(level * 12));
  var need = aspect * tan * 1.08 + 0.05, count = 0;
  while (count < CROWD && crowdEdge[count] < need) count++;
  glDraw(G.mCrowd, Math.round(count * Q_CROWD[q]));
  // The performer: the same figure, up on the riser behind the booth.
  hall[3] = S.t; gl.uniform3f(u.uCam, cam.eye[0], cam.eye[1] - 1.9, cam.eye[2]);
  m4Translation(mDj, 0, 1.9, 0); m4Mul(mDj, cam.viewProj, mDj); gl.uniformMatrix4fv(u.uVP, false, mDj);
  gl.uniform4f(u.uCr, lively * 0.6, arms, S.reduced ? 0 : hop.x * 0.5, 0);
  glDraw(G.mDj, 1);

  // 3. Light. All of it adds; nothing writes depth.
  layAir(0.38, (cam.proj[10] * -13.6 + cam.proj[14]) / 13.6);                   // the rest in front of it, behind the crowd
  gl.depthMask(false); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
  if (nHit) { common(G.hit); gl.bindVertexArray(G.hits.vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, nHit); }
  u = common(G.beam); gl.uniform3f(u.uPx, w, h, h * 0.5 / tan);
  gl.bindVertexArray(G.beams.vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 58, nBeam);
  u = common(G.flare); gl.uniform3f(u.uPx, w, h, h * 0.5 / tan);
  gl.bindVertexArray(G.flares.vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, nFlare);
  gl.disable(gl.BLEND); gl.depthMask(true);

  POST.time = S.t;
  postEnd(POST);
  govEnd(gov, dt);
}
var mDj = m4();

// ── Canvas 2D fallback ──────────────────────────────────────────────────────
// The same rig, flat: soft beams drawn twice, dots where they land, a truss
// and a crowd in silhouette. Colours are the theme's own strings, faded with
// globalAlpha, so nothing is built per frame but the beam gradients.
var heads2d = null;
function glow2d(ctx, x, y, r, colour, alpha) {
  var g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, colour); g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g; ctx.globalAlpha = Math.min(1, alpha);
  ctx.fillRect(x - r, y - r, r * 2, r * 2);
}
function draw2d(f, dt) {
  var ctx = fallbackCtx(f); if (!ctx) return;
  var w = f.size.width, h = f.size.height; if (!(w > 0 && h > 0)) return;
  var th = f.theme || {}, A = th.accent || '#7c8cdc', B = th.accent2 || '#dc7c8c', i, s, p, side;
  var L = w * 0.17, R = w * 0.83, T = h * 0.27, D = h * 0.76;         // back wall
  ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
  ctx.fillStyle = '#05060a'; ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#0b0d14'; ctx.fillRect(L, T, R - L, D - T);
  ctx.strokeStyle = '#1b1f2b'; ctx.lineWidth = 1; ctx.beginPath();
  ctx.moveTo(0, 0); ctx.lineTo(L, T); ctx.lineTo(R, T); ctx.lineTo(w, 0); ctx.moveTo(L, T); ctx.lineTo(L, D); ctx.moveTo(R, T); ctx.lineTo(R, D); ctx.stroke();
  // Truss.
  var ty = h * 0.15, tt = Math.max(4, h * 0.035), n = 28;
  ctx.strokeStyle = '#3a4256'; ctx.lineWidth = Math.max(1, h * 0.004); ctx.beginPath();
  ctx.moveTo(0, ty); ctx.lineTo(w, ty); ctx.moveTo(0, ty + tt); ctx.lineTo(w, ty + tt);
  for (i = 0; i < n; i++) { ctx.moveTo(i * w / n, i & 1 ? ty : ty + tt); ctx.lineTo((i + 1) * w / n, i & 1 ? ty + tt : ty); }
  ctx.stroke();
  // Beams, light on light.
  ctx.globalCompositeOperation = 'lighter'; ctx.lineCap = 'butt';
  var air2 = 0.10 + envLevel.v * 0.22 + envBass.v * 0.10;             // haze round each bank
  glow2d(ctx, w * 0.12, h * 0.70, Math.max(w * 0.42, h * 0.6), A, air2); glow2d(ctx, w * 0.88, h * 0.70, Math.max(w * 0.42, h * 0.6), B, air2);
  var wide = lerp(0.85, 1.35, clamp01((w / h - 0.7) / 2)), unit = Math.min(h, w) / 400, gain = 1 + S.kickGlow * (S.reduced ? 0.3 : 0.9);
  for (side = 0; side < 2; side++) for (i = 0; i < 6; i++) {
    var e = energy[side * 6 + i], d = beamDir(side, i, 0, wide), x0 = w * (side ? 0.88 : 0.12) + (side ? -1 : 1) * (i - 2.5) * w * 0.013, y0 = h * 0.76;
    var z = 1 + Math.max(d[2], -0.5) * 0.9, dx = d[0] * z, dy = -d[1] * z;
    var tEnd = Math.min(Math.abs(((dx > 0 ? w : 0) - x0) / (dx || 1e-5)), Math.abs((y0 - h * 0.05) / (dy || -1e-5)));
    var x1 = x0 + dx * tEnd, y1 = y0 + dy * tEnd;
    var g = ctx.createLinearGradient(x0, y0, x1, y1);
    g.addColorStop(0, side ? B : A); g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.strokeStyle = g;
    for (p = 0; p < 6; p++) {
      ctx.globalAlpha = Math.min(1, (p === 5 ? 0.95 : 0.035 + p * 0.022) * (0.4 + e) * gain);
      ctx.lineWidth = unit * (p === 5 ? 1.5 : 30 / (1 + p * p * 0.9)) * (1 + e * 0.8);
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
    }
    glow2d(ctx, x1, y1, unit * (22 + e * 26), side ? B : A, 0.30 + e * 0.5 * gain); glow2d(ctx, x1, y1, unit * 7, '#ffffff', 0.35 + e * 0.5);
    glow2d(ctx, x0, y0, unit * (16 + e * 24), side ? B : A, 0.35 + e * 0.5 * gain); glow2d(ctx, x0, y0, unit * 6, '#ffffff', 0.4 + e * 0.5);
  }
  // Scanners on the hats.
  ctx.strokeStyle = '#ffffff';
  for (i = 0; i < SCANS; i++) if (scanI[i] > 0.02) {
    var sx = w * (0.5 + (i - 3.5) / 3.5 * 0.32), sy = ty + tt;
    ctx.globalAlpha = Math.min(0.5, scanI[i] * 0.8); ctx.lineWidth = unit * 1.2;
    ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(sx + Math.sin(scanA[i]) * h * 0.7, h * 0.86); ctx.stroke();
  }
  // Stage lip.
  ctx.globalAlpha = Math.min(1, 0.25 + envBass.v * 0.8); ctx.fillStyle = A; ctx.fillRect(0, D, w / 2, Math.max(1, h * 0.006));
  ctx.fillStyle = B; ctx.fillRect(w / 2, D, w / 2, Math.max(1, h * 0.006));
  // Crowd: two rows of heads and shoulders.
  ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
  if (!heads2d) { heads2d = new Float32Array(160); for (i = 0; i < 160; i++) heads2d[i] = rnd(); }
  for (s = 0; s < 2; s++) {
    var size = h * (s ? 0.05 : 0.034), step = size * 2.5, cy = h * (s ? 0.93 : 0.86), m = Math.min(80, Math.ceil(w / step) + 1);
    ctx.fillStyle = s ? '#05070b' : '#0a0d14';
    for (i = 0; i < m; i++) {
      var r = heads2d[i + s * 80], x = (i + r * 0.6 - 0.3) * step, y = cy + (r - 0.5) * size - (S.reduced ? 0 : hop.x * size * (0.4 + r));
      ctx.beginPath(); ctx.arc(x, y, size * 0.52, 0, 6.2832); ctx.fill();
      ctx.beginPath(); ctx.arc(x, y + size * 1.65, size * 1.15, 3.1416, 6.2832); ctx.fill();
      ctx.fillRect(x - size * 1.15, y + size * 1.6, size * 2.3, h);
    }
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
