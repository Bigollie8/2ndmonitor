// Koi pond. You are standing over a garden pond at dusk.
//
//   floor    a bed of stones, modelled and lit once into a texture, with moving
//            light (caustics) and the real shadows of the fish and pads on it
//   koi      seven lofted 3D fish that steer along the original's noise paths;
//            the swimming wave and the bend of a turn live in the vertex shader
//   water    a small wave-equation simulation. Its slope bends the view of
//            everything below, focuses the light on the floor and catches the sky
//   on top   lily pads, two flowers, duckweed and loose petals that ride it
//
// Blocks marked KIT: are pasted from docs/viz-kit/kit.js. The rest is this pond.
// All motion lives in stepAudio/stepPond, shared by WebGL and the 2D fallback.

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


// ════════════════════════════════════════════════════════════════════════════
// The pond itself: state shared by both renderers
// Units: half the SHORT side of the tile is 1. x is right, z is down the screen,
// y is up; the surface is y = 0 and the floor is y = -DEPTH.
// ════════════════════════════════════════════════════════════════════════════
var NF = 7, NP = 7, NFL = 3, NPET = 9, NDUCK = 90;
var DEPTH = 0.95;
var LX = 0.24, LZ = 0.19;            // how far light travels sideways per unit of depth
var TAU = Math.PI * 2;

var eLevel = envNew(0.7, 1.4), eBass = envNew(0.12, 0.55), eMid = envNew(0.12, 0.5), eTreb = envNew(0.04, 0.28);
var bKick = beatNew(0.28, 0.2), bSnare = beatNew(0.26, 0.25), bHat = beatNew(0.16, 0.14);
var reduced = false;
var T = 0, HX = 0, HZ = 0, started = false;
var lastBig = -9, kickTurn = 0, snareTurn = 3;

function noise(x) { // the original's cheap smooth 1D noise: the fish still follow it
  return Math.sin(x) * 0.5 + Math.sin(x * 2.17 + 1.3) * 0.3 + Math.sin(x * 4.3 + 2.1) * 0.2;
}

var LEN = [0.76, 0.70, 0.58, 0.62, 0.54, 0.42, 0.38];
var fish = [];
(function () {
  for (var i = 0; i < NF; i++) {
    fish.push({
      seed: i * 17.3 + 3, home: ((i * 3 % 7) / 6 - 0.5) * 1.25, path: Math.random() * 100, len: LEN[i], x: 0, z: 0, y: -0.35, dir: 0, turn: 0,
      v: 0.2, beat: i * 1.7, amp: 0.06, bend: 0, flick: 0, dart: 0, sx: 0, sz: 0, side: 1, steer: 0, think: i * 0.007, calm: 1, rise: 0, glow: 0, cool: 0, kiss: 0, pop: 0, dph: i * 2.1
    });
  }
})();

// Pads hang off the corners and edges: anchor (-1..1 of the frame), offset, radius.
var PADS = [
  [-1, -1, 0.40, 0.24, 0.40, 0.7], [-1, -1, 0.98, 0.02, 0.22, 2.4], [-1, -1, 0.10, 0.80, 0.17, 4.4],
  [1, 1, -0.38, -0.20, 0.44, 3.6], [1, 1, -1.02, 0.02, 0.25, 5.5], [1, 1, -0.10, -0.86, 0.18, 1.5],
  [1, -1, -0.34, 0.02, 0.24, 2.9]
];
var padX = new Float32Array(NP), padZ = new Float32Array(NP), padR = new Float32Array(NP), padA = new Float32Array(NP);
var padBob = [];
(function () { for (var i = 0; i < NP; i++) padBob.push(springNew(0.9, 0.22)); })();
// Flowers: which pad, offset in pad radii, size, rotation.
var FLOWERS = [[0, 0.86, 0.62, 0.21, 0.3], [3, -0.80, -0.62, 0.235, 1.2], [6, -0.95, 0.55, 0.15, 2.2]];
var petals = [];
(function () {
  for (var i = 0; i < NPET; i++) petals.push({ u: ((i * 0.381966 + 0.13) % 1) * 2 - 1, v: ((i * 0.7548 + 0.31) % 1) * 2 - 1, a: i * 2.4, s: 0.05 + (i % 3) * 0.012 });
})();

// Disturbances waiting to go into the wave simulation: x, z, radius, height.
var MAXDROP = 24, drops = new Float32Array(MAXDROP * 4), nDrop = 0;
function drop(x, z, r, a) {
  if (nDrop >= MAXDROP) return;
  var o = nDrop++ * 4;
  drops[o] = x; drops[o + 1] = z; drops[o + 2] = r; drops[o + 3] = a;
}
// The same events as plain rings, for the 2D fallback.
var rings = [], ringAt = 0;
(function () { for (var i = 0; i < 24; i++) rings.push({ x: 0, z: 0, age: 9, a: 0 }); })();
// A splash presses on the water for a tenth of a second instead of all at once.
var PUSH = 0.1, press = [], pressAt = 0;
(function () { for (var i = 0; i < 10; i++) press.push({ x: 0, z: 0, r: 0, a: 0, left: 0 }); })();
function stepSplashes(dt) {
  for (var i = 0; i < press.length; i++) {
    var p = press[i]; if (p.left <= 0) continue;
    var t = Math.min(dt, p.left); p.left -= t; drop(p.x, p.z, p.r, p.a * t / PUSH);
  }
}
function splash(x, z, r, a) {
  if (reduced) a *= 0.5;
  var q = press[pressAt = (pressAt + 1) % press.length];
  q.x = x; q.z = z; q.r = r; q.a = a; q.left = PUSH;
  var g = rings[ringAt = (ringAt + 1) % rings.length];
  g.x = x; g.z = z; g.age = 0; g.a = Math.min(1, Math.abs(a) * 22);
}

function wrapA(a) { a %= TAU; return a > Math.PI ? a - TAU : a < -Math.PI ? a + TAU : a; }
// The sines bunch up in the middle, so each fish leans toward its own part of the pond.
function pathX(k) { var v = noise(k.path + k.seed) * 0.95 + k.home; return v / Math.sqrt(1 + v * v * 0.55) * 0.92 * BX; }
function pathZ(k) { var v = noise(k.path * 1.31 + k.seed * 2.7) * 1.25; return v / Math.sqrt(1 + v * v * 0.6) * 0.86 * BZ + BM; }

// Water phases, kept wrapped so hours of running never lose precision.
var WAVE = [ // direction x, z, wave number, speed, share of the bass swell
  [0.86, 0.50, 3.1, 0.75, 1], [-0.42, 0.91, 4.3, 0.95, 0.8], [0.25, -0.97, 6.7, 1.3, 0.35],
  [0.95, -0.30, 15, 2.1, 0], [-0.70, -0.71, 21, 2.7, 0], [0.50, 0.87, 27, 3.2, 0]
];
var wavePh = new Float32Array(6), scroll = new Float32Array(8);
function scrollBy(i, v) { scroll[i] = (scroll[i] + v) % 1; }

function stepAudio(f, dt) {
  reduced = !!f.reducedMotion;
  var b = f.bands || { bass: 0, mid: 0, treble: 0 }, o = f.onset || { kick: 0, snare: 0, hat: 0 };
  envStep(eLevel, f.level || 0, dt); envStep(eBass, b.bass, dt); envStep(eMid, b.mid, dt); envStep(eTreb, b.treble, dt);
  beatStep(bKick, o.kick, dt, 0.3); beatStep(bSnare, o.snare, dt, 0.3); beatStep(bHat, o.hat, dt, 0.2);
  audSpectrum(f, dt, 0.05, 0.35);
  T += dt;
}

// ── Keeping whole fish in view ──────────────────────────────────────────────
// The water a koi may use, as a trapezoid the camera sees at swimming depth:
// far and near edges in z, half width at z = 0 and how it changes with z.
var VT = -1, VB = 1, VW0 = 1, VWZ = 0, BX = 1, BZ = 1, BM = 0, EDGE = 0.07;
var bodyX = new Float32Array(4), bodyZ = new Float32Array(4), bodyW = new Float32Array(4), over = new Float32Array(2);
function viewEdge(sx, sy, out) { // where a frame corner meets the plane y = -0.1
  var m = cam.invViewProj, w = m[3] * sx + m[7] * sy - m[11] + m[15];
  var x = (m[0] * sx + m[4] * sy - m[8] + m[12]) / w, y = (m[1] * sx + m[5] * sy - m[9] + m[13]) / w, z = (m[2] * sx + m[6] * sy - m[10] + m[14]) / w;
  var k = (-0.1 - cam.eye[1]) / (y - cam.eye[1]);
  out[0] = cam.eye[0] + (x - cam.eye[0]) * k; out[1] = cam.eye[2] + (z - cam.eye[2]) * k;
}
function setView(asp) {
  // The closest the slow camera drift ever comes, with room for its sideways sway.
  camOrbit(cam, 0, 1.23, camFit(cam, HX, HZ, asp) * 0.973); cam.target[2] = 0.02; camUpdate(cam, asp);
  viewEdge(1, 1, corner); var xt = corner[0], zt = corner[1];
  viewEdge(1, -1, corner); var xb = corner[0], zb = corner[1];
  VT = Math.max(zt, -HZ) + 0.02; VB = Math.min(zb, HZ) - 0.02;
  VWZ = (xb - xt) / (zb - zt); VW0 = xt - VWZ * zt - 0.02;
  BX = VW0 - Math.abs(VWZ) * HZ - 0.16; BZ = (VB - VT) * 0.5 - 0.16; BM = (VB + VT) * 0.5;
  // Seven full-size koi crowd a small pond: on squarish tiles they are a little smaller.
  var size = Math.sqrt(HX * HZ * 4 / 7.1); size = size > 1 ? 1 : size < 0.8 ? 0.8 : size;
  for (var i = 0; i < NF; i++) fish[i].len = LEN[i] * size;
}
// Nose, shoulder, tail root and tail tip of a koi at (x, z), bent by b.
function bodyAt(x, z, dir, b, len) {
  if (b < 0.002 && b > -0.002) b = 0.002;
  var c = Math.cos(dir), n = Math.sin(dir);
  bodyW[0] = len * 0.03; bodyW[1] = len * 0.13; bodyW[2] = len * 0.07; bodyW[3] = len * 0.15;
  for (var i = 0; i < 4; i++) {
    var q = i === 0 ? -0.38 : i === 1 ? 0 : i === 2 ? 0.62 : 1.03, px = -Math.sin(b * q) / b * len, pz = (1 - Math.cos(b * q)) / b * len;
    bodyX[i] = x + c * px - n * pz; bodyZ[i] = z + n * px + c * pz;
  }
}
// How far that body reaches past the safe edge, squared and summed.
// over[] is left holding the shift that would bring it back.
function outside(edge) {
  var sum = 0, sx = 0, sz = 0;
  for (var i = 0; i < 4; i++) {
    var e = edge + bodyW[i], z = bodyZ[i], x = Math.abs(bodyX[i]) - (VW0 + VWZ * z - e), a = VT + e - z, b = z - VB + e;
    if (x > 0) { sum += x * x; if (bodyX[i] > 0) sx = Math.min(sx, -x); else sx = Math.max(sx, x); }
    if (a > 0) { sum += a * a; sz = Math.max(sz, a); } if (b > 0) { sum += b * b; sz = Math.min(sz, -b); }
  }
  over[0] = sx; over[1] = sz;
  return sum;
}
// Slide fish apart and wholly into view. Used at the start and after a change of shape.
function settle() {
  for (var n = 0; n < 60; n++) for (var i = 0; i < NF; i++) {
    var k = fish[i], j, o;
    var mx = k.x - Math.cos(k.dir) * k.len * 0.3, mz = k.z - Math.sin(k.dir) * k.len * 0.3;
    for (j = 0; j < NF; j++) {
      if (j === i) continue; o = fish[j];
      var ox = mx - o.x + Math.cos(o.dir) * o.len * 0.3, oz = mz - o.z + Math.sin(o.dir) * o.len * 0.3, od = Math.hypot(ox, oz) || 1e-3, reach = (k.len + o.len) * 0.52;
      if (od < reach) { k.x += ox / od * (reach - od) * 0.3; k.z += oz / od * (reach - od) * 0.3; }
    }
    bodyAt(k.x, k.z, k.dir, k.bend, k.len);
    outside(EDGE + 0.03); k.x += over[0]; k.z += over[1];
  }
}
// The tile changed shape: carry the whole scene into the new frame at once.
function reshape(rx, rz) {
  var i, k, keep = 1 / (1 + 6 * Math.abs(Math.log(rx / rz)));
  for (i = 0; i < NF; i++) {
    k = fish[i]; k.x *= rx; k.z *= rz;
    k.dir = Math.atan2(Math.sin(k.dir) * rz, Math.cos(k.dir) * rx);
    k.turn *= keep; k.bend *= keep; k.steer *= keep; k.dart *= keep; k.think = 0;
  }
  for (i = 0; i < press.length; i++) { press[i].x *= rx; press[i].z *= rz; }
  for (i = 0; i < rings.length; i++) { rings[i].x *= rx; rings[i].z *= rz; }
  settle();
}
// Pick a turn rate by looking 1.5 s ahead along nine arcs and keeping the best:
// whole body in view first, then clear of other koi, then toward the noise path,
// then not hidden under a big pad. Because it looks ahead, a koi curves away
// from an edge long before it gets there.
var LOOK = 6;
function decide(k, me, tx, tz, cruise) {
  var best = 0, bc = 1e9, bw = 0, c, n, j;
  var LSTEP = 0.09 / cruise; LSTEP = LSTEP < 0.25 ? 0.25 : LSTEP > 0.45 ? 0.45 : LSTEP; // slow fish look further ahead
  var lag = 1 - Math.exp(-LSTEP / 0.4), fade = Math.exp(-LSTEP / 0.42);
  for (c = -4; c <= 4; c++) {
    var rate = c * 0.38, x = k.x, z = k.z, d = k.dir, tu = k.turn, da = k.dart, wall = 0, crowd = 0, cover = 0;
    for (n = 1; n <= LOOK; n++) {
      tu += (rate - tu) * lag; da *= fade; d += tu * LSTEP;
      var sp = cruise + da * 0.55; x += Math.cos(d) * sp * LSTEP; z += Math.sin(d) * sp * LSTEP;
      var b = tu * k.len / Math.max(sp, 0.16); bodyAt(x, z, d, b > 1.3 ? 1.3 : b < -1.3 ? -1.3 : b, k.len);
      wall += outside(EDGE + 0.04);
      var mx = (bodyX[1] + bodyX[2]) * 0.5, mz = (bodyZ[1] + bodyZ[2]) * 0.5, ahead = n * LSTEP;
      for (j = 0; j < NF; j++) {
        if (j === me) continue;
        var o = fish[j], go = o.v * ahead - o.len * 0.3, ox = mx - o.x - Math.cos(o.dir) * go, oz = mz - o.z - Math.sin(o.dir) * go, r = (k.len + o.len) * 0.62, q = ox * ox + oz * oz;
        if (q < r * r) { q = 1 - Math.sqrt(q) / r; crowd += q * q; }
      }
      for (j = 0; j < NP; j++) { var px = mx - padX[j], pz = mz - padZ[j], pr = padR[j] + 0.12; if (px * px + pz * pz < pr * pr) cover += padR[j]; }
    }
    var ax = tx - x, az = tz - z, al = Math.hypot(ax, az) || 1;
    var cost = wall * 90 + crowd * 2.2 + cover * 0.35 + (1 - (Math.cos(d) * ax + Math.sin(d) * az) / al) * 0.30 + rate * rate * 0.05 + Math.abs(rate - k.steer) * 0.05;
    if (cost < bc) { bc = cost; best = rate; bw = wall; }
  }
  k.steer = best;
  k.calm = 1 / (1 + bw * 12); // no clean way round: ease off
}
// Is there open water for a dash?
function roomAhead(k) {
  var d = k.dir + k.turn * 0.3;
  bodyAt(k.x + Math.cos(d) * 0.34, k.z + Math.sin(d) * 0.34, d, 0, k.len);
  return outside(EDGE) < 1e-5;
}

function placePads() {
  for (var i = 0; i < NP; i++) {
    var p = PADS[i];
    padX[i] = p[0] * HX + p[2] + Math.sin(T * 0.11 + i * 1.9) * 0.022;
    padZ[i] = p[1] * HZ + p[3] + Math.cos(T * 0.09 + i * 2.7) * 0.022;
    padR[i] = p[4];
    padA[i] = p[5] + Math.sin(T * 0.05 + i) * 0.10;
  }
}

function stepPond(dt, w, h) {
  var asp = w / h, i, j, k;
  var hx = asp >= 1 ? asp : 1, hz = asp >= 1 ? 1 : 1 / asp;
  if (hx !== HX || hz !== HZ) {
    var rx = hx / HX, rz = hz / HZ;
    HX = hx; HZ = hz; setView(asp);
    if (started) reshape(rx, rz);
  }
  if (!started) {
    started = true;
    for (i = 0; i < NF; i++) {
      k = fish[i]; k.x = pathX(k); k.z = pathZ(k);
      k.path += 0.12; k.dir = Math.atan2(pathZ(k) - k.z, pathX(k) - k.x);
    }
    settle();
  }
  placePads();

  // A kick: the next rested fish flicks its tail and rings the surface.
  // The first big hit after a quiet stretch brings three of them at once.
  if (bKick.hit) {
    var crowd = bKick.strength > 0.8 && T - lastBig > 4 ? 3 : 1; if (crowd > 1) lastBig = T;
    // First choice: a rested koi with open water ahead. Failing that, one flicks without the dash.
    for (var pass = 0; pass < 2 && crowd > 0; pass++) for (j = 0; j < NF && crowd > 0; j++) {
      k = fish[(kickTurn + j) % NF];
      if (k.cool > 0) continue;
      var open = roomAhead(k); if (!open && !pass) continue;
      k.cool = 1.2; k.flick = reduced ? 0.4 : 1; k.dart = open ? k.flick : 0.15; k.think = 0;
      // Whip the tail toward open water; with plenty of it, alternate.
      bodyAt(k.x, k.z, k.dir, k.bend + 0.55, k.len); var wa = outside(EDGE + 0.05); bodyAt(k.x, k.z, k.dir, k.bend - 0.55, k.len); var wb = outside(EDGE + 0.05);
      k.side = wa < wb ? 1 : wa > wb ? -1 : -k.side;
      splash(k.x - Math.cos(k.dir) * k.len * 0.62, k.z - Math.sin(k.dir) * k.len * 0.62, 0.058 + 0.02 * bKick.strength, -0.135 * (0.7 + 0.4 * bKick.strength)); k.pop = 1;
      if (--crowd <= 0) kickTurn = (kickTurn + j + 3) % NF;
    }
  }
  // A snare: another one comes up to kiss the surface, and the nearest pad bobs.
  if (bSnare.hit) {
    k = fish[snareTurn]; snareTurn = (snareTurn + 2) % NF;
    k.rise = 1; k.kiss = 0.17;
    kissRing(k, 0.012);
    var best = 0, bd = 1e9;
    for (j = 0; j < NP; j++) { var dd = Math.hypot(padX[j] - k.x, padZ[j] - k.z); if (dd < bd) { bd = dd; best = j; } }
    springKick(padBob[best], reduced ? 0.3 : 0.8);
  }
  // A hat: one raindrop.
  if (bHat.hit) splash((Math.random() * 2 - 1) * HX * 0.95, (Math.random() * 2 - 1) * HZ * 0.95, 0.036, -0.021);
  stepSplashes(dt);
  for (j = 0; j < NP; j++) springStep(padBob[j], 0, dt);
  for (j = 0; j < rings.length; j++) rings[j].age += dt;

  // Swim in steps of at most 1/60 s, so the paths hardly depend on the frame rate.
  var steps = Math.max(1, Math.ceil(dt * 60 - 0.05));
  for (i = 0; i < steps; i++) swim(dt / steps);
  for (i = 0; i < NF; i++) {
    k = fish[i];
    k.pop *= Math.exp(-dt / 0.3);
    k.glow += (Math.max(0, (audSpec[3 + i * 8] || 0) - 0.12) - k.glow) * expK(dt, 0.12);
    // A shallow fish leaves a faint wake behind its tail.
    var near = 1 + k.y / 0.36;
    if (near > 0) drop(k.x - Math.cos(k.dir) * k.len * 0.75, k.z - Math.sin(k.dir) * k.len * 0.75, 0.04, Math.sin(k.beat) * near * (k.v + k.dart * 0.55) * dt * 0.055);
  }
  for (i = 0; i < NPET; i++) {
    var pt = petals[i];
    pt.u += dt * (0.006 + 0.003 * Math.sin(i * 3.1)) / HX * 2; pt.v += dt * 0.0045 * Math.sin(T * 0.07 + i * 2) / HZ;
    pt.a += dt * 0.05 * Math.sin(i * 5.3 + T * 0.1);
    if (pt.u > 1.15) pt.u = -1.15;
  }
  for (i = 0; i < 6; i++) wavePh[i] = (wavePh[i] + WAVE[i][3] * dt) % TAU;
  var cs = dt * (0.55 + eMid.v * 1.1);
  scrollBy(0, cs * 0.030); scrollBy(1, cs * 0.021); scrollBy(2, -cs * 0.024); scrollBy(3, cs * 0.027);
  scrollBy(4, dt * 0.021); scrollBy(5, -dt * 0.017); scrollBy(6, -dt * 0.013); scrollBy(7, -dt * 0.019);
}
function swim(dt) {
  for (var i = 0; i < NF; i++) {
    var k = fish[i];
    k.cool -= dt;
    if (k.kiss > 0) { k.kiss -= dt; if (k.kiss <= 0) kissRing(k, 0.008); }
    k.flick *= Math.exp(-dt / 0.42); k.dart *= Math.exp(-dt / 0.42);
    k.rise *= Math.exp(-dt / 0.9);
    var cruise = (0.15 + eLevel.v * 0.42) * (0.75 + k.len * 0.5);

    // Follow a carrot that keeps its distance along the noise path.
    k.think -= dt;
    if (k.think <= 0) {
      k.think += 0.05; if (k.think < 0) k.think = 0.05;
      var tx = pathX(k), tz = pathZ(k), guard = 0;
      while (Math.hypot(tx - k.x, tz - k.z) < 0.62 && guard++ < 24) { k.path += 0.012; tx = pathX(k); tz = pathZ(k); }
      k.path += 0.05 * (0.02 + eLevel.v * 0.06); // never wait for ever on a spot it cannot reach
      decide(k, i, tx, tz, cruise);
    }
    k.turn += (k.steer - k.turn) * expK(dt, 0.36);
    k.dir = wrapA(k.dir + k.turn * dt);
    k.v += (cruise * k.calm - k.v) * expK(dt, 0.6);
    var sp = k.v + k.dart * 0.55;
    k.x += Math.cos(k.dir) * sp * dt; k.z += Math.sin(k.dir) * sp * dt;
    // Whatever steering leaves over, the water does: a slow sideways drift away from
    // the edge and from a fish it is touching. Too gentle to notice.
    bodyAt(k.x, k.z, k.dir, k.bend, k.len); outside(EDGE + 0.03);
    var px = over[0] * 4.5, pz = over[1] * 4.5, lift = 0, mx = k.x - Math.cos(k.dir) * k.len * 0.3, mz = k.z - Math.sin(k.dir) * k.len * 0.3;
    for (var j = 0; j < NF; j++) {
      if (j === i) continue;
      var o = fish[j], ox = mx - o.x + Math.cos(o.dir) * o.len * 0.3, oz = mz - o.z + Math.sin(o.dir) * o.len * 0.3, od = Math.sqrt(ox * ox + oz * oz) || 1e-3, reach = (k.len + o.len) * 0.42;
      if (od < reach) { od = (1 - od / reach) / od; px += ox * od * 0.16; pz += oz * od * 0.16; lift += (i % 2 === j % 2 ? i < j : i % 2 === 0) ? 0.16 : -0.16; }
    }
    k.sx += (px - k.sx) * expK(dt, 0.12); k.sz += (pz - k.sz) * expK(dt, 0.12);
    k.x += k.sx * dt; k.z += k.sz * dt;
    var rel = sp / k.len;
    k.beat = (k.beat + dt * (2.6 + 6.5 * Math.min(rel, 2.2))) % TAU;
    k.amp += (0.05 + 0.045 * Math.min(rel, 1) + k.flick * 0.075 - k.amp) * expK(dt, 0.1);
    var bend = k.turn * k.len / Math.max(sp, 0.16) + k.side * k.flick * 0.5;
    bend = bend > 1.5 ? 1.5 : bend < -1.5 ? -1.5 : bend;
    k.bend += (bend - k.bend) * expK(dt, 0.16);
    k.dph = (k.dph + dt * 0.16) % (TAU * 10);
    var deep = -0.36 - 0.17 * Math.sin(k.dph + i) - 0.05 * Math.sin(k.dph * 2.3);
    deep += lift; if (deep > -0.16) deep = -0.16; else if (deep < -0.62) deep = -0.62; // where two cross, one goes under
    deep += (-0.1 - deep) * Math.min(1, k.rise * 1.2);
    k.y += (deep - k.y) * expK(dt, 0.45);
  }
}
function kissRing(k, a) { splash(k.x + Math.cos(k.dir) * k.len * 0.33, k.z + Math.sin(k.dir) * k.len * 0.33, 0.042, -a * 2.3); }

// ── Colour: everything comes from the album palette ─────────────────────────
var NATURE = { teal: [0.02, 0.085, 0.085], leaf: [0.075, 0.17, 0.05], bone: [0.80, 0.74, 0.65], ink: [0.022, 0.022, 0.028], sun: [1, 0.82, 0.60], sky: [0.42, 0.58, 0.80], stone: [0.235, 0.22, 0.20] };
var C = {
  deep: new Float32Array(3), absorb: new Float32Array(3), stoneA: new Float32Array(3), stoneB: new Float32Array(3),
  leaf: new Float32Array(3), leafRim: new Float32Array(3), bloom: new Float32Array(3), heart: new Float32Array(3),
  sun: new Float32Array(3), sky: new Float32Array(3),
  f0: new Float32Array(NF * 3), f1: new Float32Array(NF * 3), f2: new Float32Array(NF * 3)
};
var tA = new Float32Array(3), tB = new Float32Array(3), tC = new Float32Array(3), tD = new Float32Array(3), ready = false;
function hueOf(o, c, luma) { var l = colLuma(c); return colScale(o, c, luma / Math.max(l, 1e-4)); }
function setFish(i, base, patch, extra) { C.f0.set(base, i * 3); C.f1.set(patch, i * 3); C.f2.set(extra, i * 3); }
function colours(theme) {
  colTheme(theme);
  if (!colT.changed && ready) return;
  ready = true; inkClear();
  hueOf(tA, colT.bg, 0.055); hueOf(tB, colT.main, 0.055); colMix(tA, tA, tB, 0.35);
  // Red water stops reading as water: the warmer the cover, the more pond green goes in.
  var warm = clamp01((tA[0] - tA[2] * 0.75 - tA[1] * 0.25) / 0.05); colMix(tA, tA, NATURE.teal, 0.3 + 0.48 * warm); colSat(tA, tA, 1 + 0.9 * warm);
  C.deep.set(tA);
  var m = Math.max(tA[0], tA[1], tA[2], 1e-4);
  for (var i = 0; i < 3; i++) C.absorb[i] = 0.40 + 0.80 * (1 - tA[i] / m);
  hueOf(tB, colT.support, 0.22); colSat(tB, tB, 0.7); colMix(C.stoneA, NATURE.stone, tB, 0.22 - 0.14 * warm);
  hueOf(tB, colT.accent2, 0.12); colSat(tB, tB, 0.6); colMix(C.stoneB, NATURE.stone, tB, 0.25); colScale(C.stoneB, C.stoneB, 0.62);
  hueOf(tB, colT.accent, 0.13); colSat(tB, tB, 0.8); colMix(C.leaf, NATURE.leaf, tB, 0.25 - 0.13 * warm);
  hueOf(tB, colT.accent2, 0.11); colMix(C.leafRim, C.leaf, tB, 0.38);
  tC.set(colT.accent2); colLift(tC, 0.3); colMix(C.bloom, tC, colWhite, 0.22);
  tC.set(colT.highlight); colLift(tC, 0.45); colMix(C.heart, tC, NATURE.sun, 0.55);
  colMix(C.sun, NATURE.sun, colT.accent, 0.10 - 0.08 * warm); colMix(C.sky, NATURE.sky, colT.accent, 0.35 - 0.27 * warm);
  var bone = NATURE.bone, ink = NATURE.ink;
  tA.set(colT.accent); colSat(tA, tA, 1.2); colLift(tA, 0.24); colCap(tA, 0.55);
  tB.set(colT.accent2); colSat(tB, tB, 1.2); colLift(tB, 0.2); colCap(tB, 0.5);
  tC.set(colT.contrast); colSat(tC, tC, 1.15); colLift(tC, 0.2); colCap(tC, 0.5);
  colScale(tD, bone, 0.9);
  setFish(0, bone, tA, tA); setFish(1, bone, tB, ink); setFish(2, tA, bone, tA); setFish(3, ink, bone, tB);
  setFish(4, bone, tA, ink); setFish(5, tC, tC, tD); setFish(6, tB, bone, tB);
}

// ════════════════════════════════════════════════════════════════════════════
// Models, built in code
// ════════════════════════════════════════════════════════════════════════════
function Build() { this.pos = []; this.nrm = []; this.uv = []; this.ext = []; this.idx = []; }
Build.prototype.v = function (x, y, z, nx, ny, nz, u, v, a, b, c) {
  this.pos.push(x, y, z); this.nrm.push(nx, ny, nz); this.uv.push(u, v); this.ext.push(a, b, c);
  return this.pos.length / 3 - 1;
};
Build.prototype.grid = function (base, cols, rows) { // (cols+1) x (rows+1) vertices, row by row
  for (var r = 0; r < rows; r++) for (var c = 0; c < cols; c++) {
    var a = base + r * (cols + 1) + c, b = a + cols + 1;
    this.idx.push(a, b, a + 1, a + 1, b, b + 1);
  }
};
Build.prototype.done = function () {
  return { pos: new Float32Array(this.pos), nrm: new Float32Array(this.nrm), uv: new Float32Array(this.uv), bary: new Float32Array(this.ext), idx: new Uint16Array(this.idx) };
};
// Smooth curve through [x, y] points.
function curve(pts, x) {
  var n = pts.length, i = 0;
  while (i < n - 2 && x > pts[i + 1][0]) i++;
  var p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(n - 1, i + 2)];
  var h = p2[0] - p1[0], t = clamp01((x - p1[0]) / h);
  var m1 = (p2[1] - p0[1]) / (p2[0] - p0[0]) * h, m2 = (p3[1] - p1[1]) / (p3[0] - p1[0]) * h, t2 = t * t, t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * p1[1] + (t3 - 2 * t2 + t) * m1 + (3 * t2 - 2 * t3) * p2[1] + (t3 - t2) * m2;
}
// Half width and half height of a koi, in body lengths, nose (0) to tail root (1).
var KW = [[0, 0.006], [0.015, 0.036], [0.05, 0.064], [0.11, 0.089], [0.2, 0.113], [0.32, 0.128], [0.45, 0.121], [0.6, 0.096], [0.76, 0.061], [0.9, 0.034], [1, 0.024]];
var KH = [[0, 0.004], [0.015, 0.024], [0.05, 0.045], [0.11, 0.070], [0.2, 0.098], [0.32, 0.122], [0.45, 0.122], [0.6, 0.102], [0.76, 0.070], [0.9, 0.046], [1, 0.040]];
// A fish vertex is (s along the spine, sideways, up) in body lengths; the vertex
// shader wraps it round the bending spine. ext.x: 0 body, 1 tail, 2 side fin,
// 3 back fin, 4 eye.
function meshKoiBody() {
  var b = new Build(), S = 36, R = 18, i, j;
  for (i = 0; i <= S; i++) {
    var s = Math.pow(i / S, 1.35), w = curve(KW, s), h = curve(KH, s), e = 0.004;
    var dw = (curve(KW, Math.min(1, s + e)) - curve(KW, Math.max(0, s - e))) / (Math.min(1, s + e) - Math.max(0, s - e));
    for (j = 0; j <= R; j++) {
      var a = j / R * TAU, c = Math.cos(a), n = Math.sin(a), sq = n > 0 ? 0.9 : 1; // slightly flat back
      var nl = Math.hypot(n / w, c / (h * sq)), ny = n / w / nl, nz = c / (h * sq) / nl, l = Math.hypot(1, dw);
      b.v(s, w * n, h * c * (c > 0 ? 0.86 : 1), -dw / l, ny / l, nz / l, a / TAU, s, 0, 0, 0);
    }
  }
  b.grid(0, R, S);
  for (var side = -1; side <= 1; side += 2) { // eyes
    var base = b.pos.length / 3, ES = 6, ER = 8;
    for (i = 0; i <= ES; i++) for (j = 0; j <= ER; j++) {
      var p = i / ES * Math.PI, q = j / ER * TAU, x = Math.sin(p) * Math.cos(q), y = Math.sin(p) * Math.sin(q), z = Math.cos(p);
      b.v(0.085 + x * 0.0145, side * 0.073 + y * 0.013, 0.026 + z * 0.0135, x, y, z, 0, 0, 4, 0, 0);
    }
    b.grid(base, ER, ES);
  }
  return b.done();
}
function meshKoiFins() {
  var b = new Build(), i, j, base, u, v;
  // Tail: a wide forked fan whose two lobes lean apart, so it reads from above.
  base = 0;
  for (i = 0; i <= 10; i++) for (j = 0; j <= 16; j++) {
    v = i / 10; u = j / 16 * 2 - 1;
    var au = Math.abs(u), reach = 0.20 + 0.23 * Math.pow(au, 0.8) - 0.07 * Math.pow(au, 6), spread = 0.022 + 0.145 * Math.pow(v, 0.85);
    b.v(0.965 + reach * v, u * spread * (1 - 0.12 * v * v), 0.012 * u * v + 0.03 * v * (1 - au), 0, -u * 0.25, 1, u, v, 1, 0, 0);
  }
  b.grid(base, 16, 10);
  for (var side = -1; side <= 1; side += 2) {
    // Pectoral, then the smaller pelvic fin.
    for (var kind = 0; kind < 2; kind++) {
      base = b.pos.length / 3;
      var root = kind ? 0.55 : 0.235, rootW = kind ? 0.088 : 0.100, L = kind ? 0.095 : 0.185, sw = kind ? 0.95 : 0.72;
      for (i = 0; i <= 7; i++) for (j = 0; j <= 9; j++) {
        v = i / 7; u = j / 9;
        var an = sw + (u - 0.35) * 0.95, len = L * (0.72 + 0.28 * Math.sin((u * 0.86 + 0.12) * Math.PI)) * v;
        b.v(root + u * 0.045 + Math.sin(an) * len, side * (rootW + Math.cos(an) * len), -0.035 - v * 0.012, 0, side * 0.2, 1, u, v, 2, side, kind);
      }
      b.grid(base, 9, 7);
    }
  }
  base = b.pos.length / 3; // back fin
  for (i = 0; i <= 4; i++) for (j = 0; j <= 14; j++) {
    v = i / 4; u = j / 14;
    var s = 0.36 + u * 0.36, top = curve(KH, s) * 0.86;
    b.v(s + v * 0.055, 0, top - 0.006 + v * 0.085 * Math.pow(Math.sin(Math.PI * Math.pow(u * 0.94 + 0.05, 0.6)), 0.7), 0, 0.8, 0.6, u, v, 3, 0, 0);
  }
  b.grid(base, 14, 4);
  return b.done();
}
// Lily pad: pos.x = radius 0..1, pos.y = angle; the notch opens toward the rim.
function meshPad(R, S) {
  var b = new Build();
  for (var i = 0; i <= R; i++) for (var j = 0; j <= S; j++) {
    var r = Math.pow(i / R, 0.8), gap = 0.10 + 0.05 * r + 0.22 * Math.pow(r, 14);
    b.v(r, gap + (TAU - 2 * gap) * j / S, 0, 0, 1, 0, 0, 0, 0, 0, 0);
  }
  b.grid(0, S, R);
  return b.done();
}
// Petals: pos = (along, across, ring), nrm = (direction, lift angle, length).
function addPetal(b, dir, lift, len, ring) {
  var base = b.pos.length / 3;
  for (var i = 0; i <= 8; i++) for (var j = 0; j <= 6; j++) {
    var l = i / 8, x = j / 6 * 2 - 1, w = 0.225 * Math.pow(Math.sin(Math.PI * Math.pow(l * 0.985 + 0.012, 0.78)), 0.75);
    b.v(l, x * w, ring, dir, lift, len, x, l, 0, 0, 0);
  }
  b.grid(base, 6, 8);
}
function meshFlower() {
  var b = new Build(), i;
  for (i = 0; i < 9; i++) addPetal(b, i / 9 * TAU, 0.16 + (i % 2) * 0.07, 1, 0);
  for (i = 0; i < 8; i++) addPetal(b, (i + 0.5) / 8 * TAU, 0.52 + (i % 2) * 0.06, 0.88, 0.4);
  for (i = 0; i < 7; i++) addPetal(b, (i + 0.25) / 7 * TAU, 0.92, 0.70, 0.75);
  for (i = 0; i < 16; i++) addPetal(b, i * 2.39996, 0.75 + (i % 4) * 0.17, 0.26 + (i % 3) * 0.05, 2);
  return b.done();
}
function meshPetal() { var b = new Build(); addPetal(b, 0, 0.10, 1, 0); return b.done(); }

// ════════════════════════════════════════════════════════════════════════════
// Shaders
// ════════════════════════════════════════════════════════════════════════════
var H = '#version 300 es\nprecision highp float;\nprecision highp int;\n';

// ── Baked once: the stone bed ───────────────────────────────────────────────
// Pass 1: height, stone number, distance to its rim, speckle. Tiles every 5 x 2.5.
var FS_STONES = [H, 'in vec2 vUv; out vec4 o;', GLSL_NOISE,
  'void layer(vec2 p, float sc, vec2 per, float prob, float base, float hgt, float sd, inout vec4 best){',
  '  vec2 q = p * sc, c = floor(q);',
  '  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++){',
  '    vec2 k = c + vec2(x, y), id = mod(k, per);',
  '    vec2 r1 = hash22(id + sd), r2 = hash22(id * 1.7 + sd + 9.3);',
  '    if (r2.x > prob) continue;',
  '    vec2 d = q - (k + 0.5 + (r1 - 0.5) * 0.72);',
  '    float a = r2.y * 6.283, ca = cos(a), sa = sin(a); d = vec2(ca * d.x + sa * d.y, ca * d.y - sa * d.x);',
  '    float rad = mix(0.36, 0.64, r1.x); d /= vec2(rad, rad * mix(0.6, 0.95, r1.y));',
  '    float th = atan(d.y, d.x), e = length(d) * (1.0 + 0.07 * sin(2.0 * th + r1.x * 20.0) + 0.05 * sin(3.0 * th + r1.y * 30.0) + 0.02 * sin(7.0 * th));',
  '    if (e >= 1.0) continue;',
  '    float h = base + hgt * (0.45 * r2.x / prob + 0.75 * pow(1.0 - pow(e, 2.4), 0.6));',
  '    h += (vnoise2(d * 3.0 + r1 * 50.0) - 0.5) * 0.1 * hgt;',
  '    if (h > best.x){',
  '      float vein = smoothstep(0.05, 0.0, abs(vnoise2(d * 2.2 + r2 * 40.0) - 0.5)) * step(0.72, r1.y);',
  '      float tone = 0.62 + 0.5 * r1.y * r1.x + (vnoise2(d * 9.0 + r1 * 80.0) - 0.5) * 0.22 + (hash21(floor(p * 420.0)) - 0.5) * 0.16 + vein * 0.4;',
  '      best = vec4(h, fract(r1.x * 7.7 + r2.y), e, tone);',
  '    }',
  '  }',
  '}',
  'void main(){',
  '  vec2 p = vUv * vec2(5.0, 2.5);',
  '  vec4 b = vec4(0.004 * vnoise2(p * 40.0), 0.5, 1.0, 0.34 + 0.2 * hash21(floor(p * 300.0)));',
  '  layer(p, 15.2, vec2(76.0, 38.0), 0.92, 0.0, 0.030, 3.0, b);',
  '  layer(p, 6.4, vec2(32.0, 16.0), 0.72, 0.004, 0.075, 41.0, b);',
  '  layer(p, 2.8, vec2(14.0, 7.0), 0.42, 0.006, 0.17, 77.0, b);',
  '  o = vec4(b.x * SCALE, b.yz, b.w * 0.6);',
  '}'].join('\n');
// Pass 2: light it. r = sunlight (facing x shadow), g = open sky, b = tone, a = stone number.
var FS_STONELIT = [H, 'in vec2 vUv; out vec4 o; uniform sampler2D uTex; uniform vec3 uL;',
  'float h(vec2 d){ return textureLod(uTex, vUv + d / vec2(5.0, 2.5), 0.0).r / SCALE; }',
  'void main(){',
  '  vec4 t = textureLod(uTex, vUv, 0.0); float c = t.r / SCALE, e = 0.0032;',
  '  vec3 n = normalize(vec3(h(vec2(-e, 0.0)) - h(vec2(e, 0.0)), 2.0 * e, h(vec2(0.0, -e)) - h(vec2(0.0, e))));',
  '  float sh = 1.0;',
  '  for (int i = 1; i <= 20; i++){ float s = float(i) * 0.0065; sh = min(sh, 1.0 - clamp((h(-uL.xz * s) - c - s * uL.y) * 45.0, 0.0, 1.0)); }',
  '  float ao = 0.0;',
  '  for (int i = 0; i < 16; i++){ float a = float(i) * 2.39996, r = 0.012 + 0.0042 * float(i); ao += clamp((h(vec2(cos(a), sin(a)) * r) - c) / r, 0.0, 1.2); }',
  '  float key = max(dot(n, normalize(vec3(-uL.x, uL.y, -uL.z))), 0.0) * sh;',
  '  o = vec4(key, exp(-ao * 0.16) * (0.55 + 0.45 * n.y), t.a, t.g);',
  '}'].join('\n');
// Water tile: r = one layer of a caustic net, gb = small slopes, a = soft blotches.
var FS_TILE = [H, 'in vec2 vUv; out vec4 o;', GLSL_NOISE,
  'float pn(vec2 p, float per){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);',
  '  return mix(mix(hash21(mod(i, per)), hash21(mod(i + vec2(1.0, 0.0), per)), f.x), mix(hash21(mod(i + vec2(0.0, 1.0), per)), hash21(mod(i + 1.0, per)), f.x), f.y); }',
  'float bump(vec2 u){ return pn(u * 7.0, 7.0) + 0.55 * pn(u * 15.0 + 0.3, 15.0) + 0.3 * pn(u * 31.0 + 0.7, 31.0); }',
  'float net(vec2 u, float n, float sd){',
  '  u += 0.030 * vec2(sin(6.2832 * (u.y * 2.0 + u.x)), sin(6.2832 * (u.x * 2.0 - u.y) + 1.7)) + 0.012 * sin(6.2832 * u.yx * 5.0);',
  '  vec2 q = u * n, c = floor(q); float a = 9.0, b = 9.0;',
  '  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++){ vec2 k = c + vec2(x, y); float d = length(q - k - 0.1 - 0.8 * hash22(mod(k, n) + sd)); if (d < a){ b = a; a = d; } else b = min(b, d); }',
  '  return 1.0 - smoothstep(0.0, 0.62, b - a);',
  '}',
  'void main(){',
  '  float e = 0.004; vec2 u = vUv;',
  '  vec2 g = vec2(bump(u + vec2(e, 0.0)) - bump(u - vec2(e, 0.0)), bump(u + vec2(0.0, e)) - bump(u - vec2(0.0, e)));',
  '  o = vec4(net(u, 5.0, 3.0), 0.5 + g * 2.4, 0.62 * pn(u * 3.0, 3.0) + 0.38 * pn(u * 7.0 + 0.4, 7.0));',
  '}'].join('\n');

// ── The wave simulation ─────────────────────────────────────────────────────
// r = height, g = speed. Without float targets each is packed into two bytes.
var SIM_IO = [
  '#ifdef HDR',
  'vec2 rd(sampler2D t, ivec2 p){ return texelFetch(t, p, 0).rg; }',
  'vec4 wr(vec2 v){ return vec4(v, 0.0, 1.0); }',
  '#else',
  'float un(vec2 b){ return ((b.x * 255.0 * 256.0 + b.y * 255.0) / 65535.0 - 0.5) * 0.25; }',
  'vec2 pk(float v){ float k = floor(clamp(v / 0.25 + 0.5, 0.0, 1.0) * 65535.0 + 0.5), a = floor(k / 256.0); return vec2(a, k - a * 256.0) / 255.0; }',
  'vec2 rd(sampler2D t, ivec2 p){ vec4 c = texelFetch(t, p, 0); return vec2(un(c.rg), un(c.ba)); }',
  'vec4 wr(vec2 v){ return vec4(pk(v.x), pk(v.y)); }',
  '#endif'].join('\n');
var FS_SIM = [H, '@@', SIM_IO,
  'uniform sampler2D uTex; uniform ivec2 uSize; uniform vec2 uRect; uniform vec4 uDrop[24]; uniform int uN; uniform vec4 uPads[7];',
  'out vec4 o;',
  'void main(){',
  '  ivec2 p = ivec2(gl_FragCoord.xy), m = uSize - 1;',
  '  #define S(x, y) rd(uTex, clamp(p + ivec2(x, y), ivec2(0), m)).r',
  '  vec2 c = rd(uTex, p);',
  '  float L = (4.0 * (S(1, 0) + S(-1, 0) + S(0, 1) + S(0, -1)) + S(1, 1) + S(-1, 1) + S(1, -1) + S(-1, -1) - 20.0 * c.x) / 6.0;',
  '  float v = (c.y + 0.21 * L) * 0.9968, h = (c.x + v) * 0.9985;',
  '  vec2 w = ((gl_FragCoord.xy / vec2(uSize)) * 2.0 - 1.0) * uRect;',
  '  for (int i = 0; i < uN; i++){ vec2 d = w - uDrop[i].xy; float q = dot(d, d) / (uDrop[i].z * uDrop[i].z); if (q < 9.0) h += uDrop[i].w * (1.0 - q * 0.5) * exp(-q); }',
  // Pads hold the water still under them, so rings bounce softly off their rims.
  '  for (int i = 0; i < 7; i++){ float d = length(w - uPads[i].xy) - uPads[i].z * 0.96; float k = 1.0 - 0.10 * smoothstep(0.02, -0.04, d); h *= k; v *= k; }',
  // The pond goes on past the frame: soak waves up at the edge of the simulation.
  '  vec2 e = min(gl_FragCoord.xy, vec2(uSize) - gl_FragCoord.xy); float s = mix(0.90, 1.0, smoothstep(0.0, 16.0, min(e.x, e.y))); h *= s; v *= s;',
  '  o = wr(vec2(h, v));',
  '}'].join('\n');
// Slope (rg), height (b) and curvature (a) of the simulated plus the standing waves.
var FS_SLOPE = [H, '@@', SIM_IO,
  'uniform sampler2D uTex; uniform ivec2 uSize; uniform vec2 uRect; uniform vec4 uWave[6]; uniform vec2 uAmp[6];',
  'out vec4 o;',
  'void main(){',
  '  ivec2 p = ivec2(gl_FragCoord.xy), m = uSize - 1;',
  '  float a = S(-1, 1), b = S(0, 1), c = S(1, 1), d = S(-1, 0), e = S(0, 0), f = S(1, 0), g = S(-1, -1), h = S(0, -1), i = S(1, -1);'.replace(/S\(/g, 'SS('),
  '  vec2 cell = 2.0 * uRect / vec2(uSize);',
  '  vec2 gr = vec2((c + 2.0 * f + i) - (a + 2.0 * d + g), (a + 2.0 * b + c) - (g + 2.0 * h + i)) / (8.0 * cell);',
  '  float lap = (4.0 * (b + d + f + h) + a + c + g + i - 20.0 * e) / (6.0 * cell.x * cell.x);',
  '  vec2 w = ((gl_FragCoord.xy / vec2(uSize)) * 2.0 - 1.0) * uRect;',
  '  for (int k = 0; k < 6; k++){ float ph = dot(w, uWave[k].xy) * uWave[k].z - uWave[k].w + sin(dot(w, uWave[(k + 2) % 6].xy) * 1.7) * 0.8, s = uAmp[k].x; gr += uWave[k].xy * s * cos(ph); e += s / uWave[k].z * sin(ph); lap -= s * uWave[k].z * sin(ph); }',
  '  vec4 r = vec4(gr, e * 8.0, lap * 0.05);',
  '  #ifdef HDR', '  o = r;', '  #else', '  o = clamp(r * 0.5 + 0.5, 0.0, 1.0);', '  #endif',
  '}'].join('\n').replace('void main(){', '#define SS(x, y) rd(uTex, clamp(p + ivec2(x, y), ivec2(0), m)).r\nvoid main(){');
var SLOPE_RD = [
  'uniform sampler2D uSlope; uniform vec2 uRect;',
  'vec4 slope(vec2 w){ vec4 s = textureLod(uSlope, w / uRect * 0.5 + 0.5, 0.0);',
  '#ifndef HDR', '  s = s * 2.0 - 1.0;', '#endif', '  return s; }'].join('\n');

// ── Light under water, shared by the floor and the fish ─────────────────────
var UNDER = [SLOPE_RD,
  'uniform sampler2D uTile; uniform sampler2D uShade; uniform vec4 uScr; uniform vec2 uLight; uniform vec4 uMus;', // uMus: treble, bass, level, mid
  'uniform vec3 uDeep; uniform vec3 uAbs; uniform vec3 uSun; uniform vec3 uSky;',
  'const float DEP = 0.95;',
  // Sunlight reaching a point under water: dancing net x ring lenses x tree dapple.
  'vec3 sunAt(vec3 p){',
  '  vec2 e = p.xz + uLight * p.y;', // where this light came through the surface
  '  vec4 s = slope(e);',
  '  vec2 q = p.xz + s.xy * 0.35;',
  '  float a = texture(uTile, q * 0.50 + uScr.xy).r, b = texture(uTile, vec2(0.8 * q.x - 0.6 * q.y, 0.6 * q.x + 0.8 * q.y) * 0.71 + uScr.zw).r;',
  '  float c = min(a, b); c = pow(c, 5.0) * (3.4 + 3.0 * uMus.x) + 0.10 * a * b;',
  '  float lens = clamp(1.0 - s.a * (0.9 + p.y * -0.9), 0.35, 2.6);',
  '  float dap = smoothstep(0.26, 0.66, texture(uTile, e * 0.11 + uScr.xw * 0.25).a);',
  '  return uSun * (0.34 + 1.75 * c) * lens * mix(0.24, 1.15, dap);',
  '}',
  'vec2 shadeAt(vec3 p, float lod){',
  '  vec2 u = (p.xz + uLight * (DEP + p.y)) / uRect * 0.5 + 0.5, t = vec2(0.016) / uRect;',
  '  return (textureLod(uShade, u + t * vec2(1.0, 0.4), lod).rg + textureLod(uShade, u + t * vec2(-0.4, 1.0), lod).rg + textureLod(uShade, u - t * vec2(1.0, 0.4), lod).rg + textureLod(uShade, u - t * vec2(-0.4, 1.0), lod).rg) * 0.25;',
  '}',
  'vec3 murk(vec3 c, float d){ vec3 k = exp(-uAbs * d * (1.05 - 0.22 * uMus.y)); return c * k + uDeep * (1.0 - exp(-d * 1.1)) * (0.26 + 0.55 * uMus.y); }'
].join('\n');

var FS_FLOOR = [H, '@@', 'in vec2 vUv; in vec3 vRay; out vec4 o;', UNDER,
  'uniform sampler2D uStone; uniform vec3 uCam; uniform vec3 uStoneA; uniform vec3 uStoneB;',
  'void main(){',
  '  vec3 p = uCam + vRay * ((-DEP - uCam.y) / vRay.y);',
  '  vec4 t = texture(uStone, p.xz / vec2(5.0, 2.5) + vec2(0.13, 0.41));',
  '  float big = texture(uTile, p.xz * 0.13 + 0.37).a, silt = smoothstep(0.50, 0.70, big);',
  '  float tone = t.b / 0.6;',
  '  vec3 alb = mix(uStoneB, uStoneA, smoothstep(0.2, 0.75, t.a)) * tone; alb = mix(alb, uStoneA * vec3(1.25, 1.12, 0.95), step(0.86, t.a) * 0.75);',
  '  alb = mix(alb, uDeep * 1.6 + uStoneB * 0.30, silt * 0.80);',
  '  vec2 sh = shadeAt(p, 2.4);',
  // Calmer highlights than the koi get: the stones are the stage, not the show.
  '  vec3 sf = sunAt(p); sf *= 1.0 / (1.0 + 0.26 * max(sf.r, max(sf.g, sf.b)));',
  '  vec3 l = sf * (t.r * 1.5 + 0.10) * (1.0 - 0.92 * smoothstep(0.0, 0.7, sh.r)) * (1.0 - 0.86 * sh.g);',
  '  l += uSky * t.g * 0.20 * (1.0 - 0.7 * sh.g) * (1.0 - 0.9 * smoothstep(0.0, 0.8, sh.r));',
  '  o = vec4(murk(alb * l * 0.80, 0.52 + 0.62 * (1.0 - big)), 1.0);',
  '}'].join('\n');

// ── Koi ─────────────────────────────────────────────────────────────────────
var VS_KOI = [H,
  'layout(location = 0) in vec3 aPos; layout(location = 1) in vec3 aNrm; layout(location = 2) in vec2 aUv; layout(location = 3) in vec3 aExt;',
  'uniform mat4 uVP; uniform vec4 uF0[7]; uniform vec4 uF1[7]; uniform vec4 uF2[7]; uniform float uFlat; uniform vec2 uRect; uniform vec2 uLight;',
  'out vec3 vB; out vec3 vN; out vec3 vW; out vec2 vUv; flat out float vPart; flat out int vId;',
  'void main(){',
  '  vec4 a = uF0[gl_InstanceID], b = uF1[gl_InstanceID], c = uF2[gl_InstanceID];',
  '  float s = aPos.x, lat = aPos.y, up = aPos.z; vec3 nn = aNrm;',
  '  if (aExt.x > 1.5 && aExt.x < 2.5){',                       // paddling side fins
  '    float f = sin(c.y + aExt.y * 0.9 - aUv.y * 1.2 + aExt.z * 2.0) * aUv.y;',
  '    up += f * 0.045; s += f * 0.018; lat -= aExt.y * abs(f) * 0.012; nn.x += f * 0.5;',
  '  } else if (aExt.x > 2.5 && aExt.x < 3.5) lat += (0.030 + 0.022 * sin(b.y - s * 5.0)) * aUv.y;',
  '  else if (aExt.x > 0.5 && aExt.x < 1.5) up += 0.022 * sin(b.y * 1.0 - aUv.y * 3.0 + aUv.x * 2.5) * aUv.y;',
  // The spine: an arc for the turn, plus a wave that grows toward the tail.
  '  float q = s - 0.35, k = abs(b.w) < 0.002 ? 0.002 : b.w;',
  '  vec2 p = vec2(-sin(k * q), 1.0 - cos(k * q)) / k, t = vec2(cos(k * q), -sin(k * q)), n = vec2(-t.y, t.x);',
  '  float ph = 5.6 * s - b.y, env = 0.13 - 0.22 * s + 0.92 * s * s, w = b.z * env * sin(ph), dw = b.z * (env * 5.6 * cos(ph) + (1.84 * s - 0.22) * sin(ph));',
  '  p += n * w; t = normalize(t - n * dw); n = vec2(-t.y, t.x);',
  '  float cr = cos(c.w), sr = sin(c.w); vec2 lu = vec2(cr * lat - sr * up, sr * lat + cr * up);',
  '  vec2 nl = vec2(cr * nn.y - sr * nn.z, sr * nn.y + cr * nn.z);',
  '  vec2 l = p + n * lu.x, m = -nn.x * t + nl.x * n;',
  '  mat2 R = mat2(cos(a.w), sin(a.w), -sin(a.w), cos(a.w));',
  '  l = R * l * b.x; m = R * m;',
  '  vW = vec3(a.x + l.x, a.y + lu.y * b.x, a.z + l.y); vN = vec3(m.x, nl.y, m.y);',
  '  vB = aPos; vUv = aUv; vPart = aExt.x; vId = gl_InstanceID;',
  '  gl_Position = uFlat > 0.5 ? vec4((vW.xz + uLight * (0.95 + vW.y)) / uRect, 0.0, 1.0) : uVP * vec4(vW, 1.0);',
  '}'].join('\n');
var FS_KOI = [H, '@@', 'in vec3 vB; in vec3 vN; in vec3 vW; in vec2 vUv; flat in float vPart; flat in int vId; out vec4 o;', UNDER, GLSL_NOISE,
  'uniform vec3 uCam; uniform vec4 uF1[7]; uniform vec4 uF2[7]; uniform vec3 uC0[7]; uniform vec3 uC1[7]; uniform vec3 uC2[7]; uniform vec4 uPat[7];',
  'void main(){',
  '  vec3 N = normalize(vN), V = normalize(uCam - vW), L = normalize(vec3(-0.44, 0.85, -0.35)); if (vPart > 0.5 && dot(N, V) < 0.0) N = -N;',
  '  vec3 c0 = uC0[vId], c1 = uC1[vId], c2 = uC2[vId]; vec4 pt = uPat[vId]; float sd = uF2[vId].x, s = vB.x, alpha = 1.0;',
  '  vec2 q = vec2(s * 3.1, vB.y * 10.5) + sd * vec2(3.7, 1.9);',
  '  float n1 = vnoise2(q) * 0.68 + vnoise2(q * 2.3 + 5.0) * 0.32, n2 = vnoise2(q * 1.7 + 31.0) * 0.6 + vnoise2(q * 4.1 + 17.0) * 0.4;',
  '  float e1 = 0.016 + fwidth(n1), e2 = 0.016 + fwidth(n2);',
  '  float m1 = smoothstep(pt.x - e1, pt.x + e1, n1), m2 = smoothstep(pt.y - e2, pt.y + e2, n2);',
  '  vec3 alb, sky = uSky * (0.55 + 0.45 * N.y);',
  '  vec3 sun = sunAt(vW); float pad = shadeAt(vW, 2.0).g; sun *= 1.0 - 0.8 * pad; sun *= 1.30 / (1.0 + 0.55 * colMax(sun));',
  '  float gloss = 0.5, wrap = 0.25;',
  '  if (vPart < 0.5){',
  '    float back = smoothstep(-0.35, 0.35, N.y);',
  '    m1 *= back; m2 *= back;',
  '    alb = mix(mix(c0, c1, m1), c2, m2);',
  '    alb = mix(alb, c0 * 0.5 + vec3(0.42), (1.0 - back) * 0.4);',
  // Scales: overlapping arcs in offset rows; they stop at the head.
  '    vec2 g = vec2(s * 40.0, vB.y * 52.0); float row = floor(g.x); g.y += 0.5 * mod(row, 2.0); vec2 h = vec2(fract(g.x), fract(g.y) - 0.5);',
  '    float arc = length(vec2(h.x, h.y * 1.35)), fw = max(fwidth(s * 40.0), fwidth(vB.y * 52.0)), keep = smoothstep(0.20, 0.27, s) * (1.0 - smoothstep(0.92, 1.0, s)) * (1.0 - smoothstep(0.35, 0.9, fw)) * back;',
  '    float line = smoothstep(0.62, 0.86, arc) * smoothstep(1.15, 0.90, arc);',
  '    alb *= 1.0 - keep * (0.46 * line - 0.16 * (1.0 - arc)); gloss = mix(0.35, 1.0, keep * (1.0 - line));',
  // Head: gill edge, nostrils and a slightly bare, paler crown.
  '    float gill = smoothstep(0.012, 0.0, abs(s - 0.205 + 3.2 * vB.y * vB.y)) * smoothstep(0.03, 0.06, abs(vB.y)); alb *= 1.0 - 0.45 * gill;',
  '    alb *= 1.0 - 0.6 * smoothstep(0.008, 0.004, length(vec2(s - 0.042, abs(vB.y) - 0.024)));',
  '    alb = mix(alb, alb * 0.75 + 0.1, smoothstep(0.17, 0.08, s) * 0.35);',
  // A faint dark line of the spine gives the back its ridge.
  '    alb *= 1.0 - 0.16 * smoothstep(0.012, 0.0, abs(vB.y)) * smoothstep(0.2, 0.35, s);',
  '  } else if (vPart > 3.5){ alb = vec3(0.006); gloss = 2.5; }',
  '  else {',
  '    float v = vUv.y, rays = vPart < 1.5 ? vUv.x * 17.0 : vUv.x * 13.0, r = abs(fract(rays) - 0.5) * 2.0, wr = fwidth(rays);',
  '    r = mix(smoothstep(0.35, 0.95, r), 0.4, smoothstep(0.3, 0.9, wr));',
  '    alb = mix(c0, c1, vPart < 1.5 ? 0.35 : pt.z); alb = mix(alb, vec3(colMax(alb)), 0.22);',
  '    alpha = mix(0.92, 0.30, smoothstep(0.0, 0.75, v)) + 0.32 * r * (1.0 - 0.5 * v); alpha *= smoothstep(1.0, 0.90, v) * (vPart < 1.5 ? 1.0 : smoothstep(0.0, 0.08, vUv.x) * smoothstep(1.0, 0.92, vUv.x));',
  '    N = normalize(N + vec3(0.0, 1.4, 0.0)); gloss = 0.25; wrap = 0.6;',
  '  }',
  '  float d = clamp((dot(N, L) + wrap) / (1.0 + wrap), 0.0, 1.0);',
  '  vec3 col = alb * (sun * d * 1.9 + uSun * d * 0.42 + sky * 0.50 + uDeep);',
  '  col += alb * uF2[vId].z * (0.10 + 0.38 * d);',                    // its own slice of the spectrum, as light on the back
  '  vec3 hv = normalize(L + V); float sp = pow(max(dot(N, hv), 0.0), 38.0); sun = sun / (1.0 + 0.35 * sun);',
  '  col += (sun * sp * 0.42 + uSky * pow(max(N.y, 0.0), 14.0) * 0.045) * gloss;',
  '  col *= vPart < 0.5 ? 0.13 + 0.87 * smoothstep(0.0, 0.97, N.y) : 0.9;',
  // A soft shoulder: a sunlit back stays a surface and never blooms like a lamp.
  '  float mx = colMax(col); col *= 1.0 / (1.0 + 0.8 * max(mx - 0.72, 0.0));',
  '  o = vec4(murk(col, -vW.y * 0.55), alpha);',
  '}'].join('\n').replace('void main(){', 'float colMax(vec3 c){ return max(c.r, max(c.g, c.b)); }\nvoid main(){');
var FS_MASK = [H, 'uniform vec4 uCol; out vec4 o; void main(){ o = uCol; }'].join('\n');

// ── The surface ─────────────────────────────────────────────────────────────
var FS_WATER = [H, '@@', 'in vec2 vUv; in vec3 vRay; out vec4 o;', SLOPE_RD, GLSL_NOISE,
  'uniform sampler2D uUnder; uniform sampler2D uTile; uniform vec4 uScr2; uniform vec3 uCam; uniform vec2 uToUv; uniform vec3 uSun; uniform vec3 uSky; uniform vec4 uMus;',
  'void main(){',
  '  vec3 V = normalize(vRay), P = uCam + vRay * (-uCam.y / vRay.y);',
  '  vec4 s = slope(P.xz);',
  '  vec2 d1 = texture(uTile, P.xz * 0.55 + uScr2.xy).gb - 0.5, d2 = texture(uTile, P.zx * 0.83 + uScr2.zw).gb - 0.5;',
  '  vec2 g = s.xy + (d1 + d2) * (0.045 + 0.05 * uMus.x);',
  '  vec2 r = g * 0.24; r *= 1.0 / (1.0 + 20.0 * length(r) + 0.55 * abs(s.a));',
  '  vec2 k = vec2(r.x, -r.y) * uToUv;',
  '  vec3 c = vec3(texture(uUnder, vUv + k * 0.93).r, texture(uUnder, vUv + k).g, texture(uUnder, vUv + k * 1.07).b);',
  '  vec3 N = normalize(vec3(-g.x * 1.25, 1.0, -g.y * 1.25)), R = reflect(normalize(mix(vec3(0.0, -0.943, -0.334), V, 0.25)), N);',
  '  float F = 0.028 + 0.97 * pow(1.0 - max(dot(N, -V), 0.0), 5.0);',
  // Dusk sky: cool overhead, a broad warm glow low on the light's side, soft cloud.
  '  float cl = texture(uTile, R.xz * 0.42 + uScr2.xw * 0.2).a;',
  '  vec3 Ls = normalize(vec3(-0.62, 0.70, -0.60)); float sd = max(dot(R, Ls), 0.0);',
  '  vec3 sky = uSky * (0.25 + 0.9 * smoothstep(0.35, 0.75, cl)) + uSun * (pow(sd, 10.0) * 0.55);',
  '  c = c * (1.0 - F) + sky * F * 1.15;',
  '  c += uSun * (pow(sd, 90.0) * 1.7 + pow(sd, 700.0) * 7.0) * (0.55 + 0.9 * uMus.x);',
  // Crests carry a thin light of their own, so a ring reads even over dark water.
  '  vec3 gl = mix(uSky, uSun, 0.35); float cr = smoothstep(0.05, 0.42, -s.a), tr = smoothstep(0.05, 0.42, s.a), sl = clamp(dot(s.xy, vec2(0.72, 0.69)), 0.0, 0.7);',
  '  c += gl * (cr * (0.13 + 0.9 * sl) + sl * sl * 1.6);',
  '  c *= 1.0 - 0.42 * tr; c *= 1.0 - 0.55 * clamp(dot(s.xy, vec2(-0.72, -0.69)) - 0.06, 0.0, 0.7);',
  // Treble: pinpoint sparkle that drifts and comes and goes.
  '  vec2 gq = (P.xz + g * 0.4) * 9.0, id = floor(gq), h2 = hash22(id); float z = texture(uTile, P.xz * 0.5 - uScr2.xw * 2.0).a;',
  '  vec2 gd = fract(gq) - 0.25 - 0.5 * h2; float tw = pow(max(sin(6.2832 * (uScr2.y * -(3.0 + floor(h2.x * 5.0)) + uScr2.z * 4.0 + h2.y * 7.0)), 0.0), 6.0);',
  '  float pt = exp(-dot(gd, gd) * 900.0) + 0.55 * (exp(-abs(gd.x) * 22.0 - abs(gd.y) * 260.0) + exp(-abs(gd.y) * 34.0 - abs(gd.x) * 260.0));',
  '  c += mix(uSun, vec3(1.0), 0.5) * pt * tw * step(0.45, h2.y) * smoothstep(0.48, 0.70, z) * (0.15 + 11.0 * uMus.x);',
  '  o = vec4(c, 1.0);',
  '}'].join('\n');

// ── On the surface ──────────────────────────────────────────────────────────
var VS_PAD = [H, '@@', 'layout(location = 0) in vec3 aPos; layout(location = 4) in vec4 aI; layout(location = 5) in vec4 aJ;', SLOPE_RD,
  'uniform mat4 uVP; uniform float uFlat; uniform vec2 uLight;',
  'out vec2 vQ; out vec3 vW; out vec3 vN; out vec4 vJ;',
  'void main(){',
  '  float r = aPos.x, th = aPos.y, wob = aJ.x;',
  '  float edge = 1.0 + 0.018 * sin(th * 3.0 + wob * 9.0) + 0.012 * sin(th * 7.0 + wob * 17.0);',
  '  vec2 d = vec2(cos(th + aI.w), sin(th + aI.w)), c = aI.xy; float R = aI.z;',
  '  vec4 s0 = slope(c);',
  '  float curl = pow(r, 9.0), rip = 0.35 + 0.65 * sin(th * 5.0 + wob * 30.0) * sin(th * 2.0 + wob);',
  '  float y = 0.012 + R * (0.085 * curl * max(rip, 0.0) + 0.020 * r * sin(th * 4.0 + wob * 12.0)) ;',
  '  vec2 tilt = s0.xy * 0.55 + aJ.yz;',
  '  vec2 xz = d * r * edge * R;',
  '  y += dot(tilt, xz) + s0.b * 0.1;',
  '  vN = normalize(vec3(-tilt.x, 1.0, -tilt.y) - vec3(d.x, 0.0, d.y) * (curl * 0.9 * max(rip, 0.0) - 0.10 * r));',
  '  vW = vec3(c.x + xz.x, y, c.y + xz.y); vQ = vec2(r, th); vJ = aJ;',
  '  gl_Position = uFlat > 0.5 ? vec4((vW.xz + uLight * 0.95) / uRect, 0.0, 1.0) : uVP * vec4(vW, 1.0);',
  '}'].join('\n');
var FS_PAD = [H, 'in vec2 vQ; in vec3 vW; in vec3 vN; in vec4 vJ; out vec4 o;', GLSL_NOISE,
  'uniform vec3 uCam; uniform vec3 uLeaf; uniform vec3 uRim; uniform vec3 uSun; uniform vec3 uSky; uniform vec4 uFl[3]; uniform vec4 uMus; uniform sampler2D uTile; uniform vec4 uScr; uniform vec2 uLight;',
  'float ln(float x, float w, float aa){ return smoothstep(w + aa, w, abs(x)); }',
  'void main(){',
  '  float r = vQ.x, th = vQ.y, tiny = vJ.w; vec3 N = normalize(vN), V = normalize(uCam - vW), L = normalize(vec3(-0.42, 0.80, -0.34));',
  '  float n = vnoise2(vW.xz * 7.0 + vJ.x * 40.0), f = vnoise2(vW.xz * 34.0 + vJ.x * 90.0);',
  '  vec3 alb = uLeaf * (0.62 + 0.55 * r * r + 0.45 * (n - 0.4) + 0.22 * (f - 0.5)) * (0.82 + 0.4 * vJ.x);',
  '  float puff = 0.0;',
  '  if (tiny < 0.5){',
  // Radial veins that fork twice on their way to the rim.
  '    float a = th / 6.2832 * 19.0 + 0.06 * sin(r * 9.0 + vJ.x * 9.0), cell = fract(a) - 0.5, un = r * 0.33, aa = fwidth(vW.x) * 3.5 + 0.001;',
  '    float fk = 0.25 * smoothstep(0.36, 0.80, r), fk2 = 0.125 * smoothstep(0.66, 1.0, r);',
  '    float c1 = abs(cell) - fk, c2 = abs(c1) - fk2;',
  '    float v = ln(c2 * un * 0.95, 0.0022 * (1.35 - r), aa * 0.35) * smoothstep(1.02, 0.85, r);',
  '    puff = c1 * 4.0 * smoothstep(0.1, 0.5, r);',
  '    alb = mix(alb, uLeaf * 1.9 + 0.03, v * 0.55);',
  '    alb = mix(alb, uLeaf * 2.2 + 0.04, smoothstep(0.10, 0.02, r) * 0.7);',
  '    vec2 tg = vec2(-sin(th), cos(th)); N = normalize(N + vec3(tg.x, 0.0, tg.y) * puff * 0.10 + vec3(f - 0.5, 0.0, n - 0.5) * 0.10);',
  '    float worn = smoothstep(0.55, 1.10, n + 0.35 * r * r); alb = mix(alb, uRim * 0.8, worn * 0.7);',
  '  }',
  '  alb = mix(alb, uRim * 1.25, smoothstep(0.93, 0.99, r) * 0.8);',
  '  float dap = smoothstep(0.26, 0.66, texture(uTile, vW.xz * 0.11 + uScr.xw * 0.25).a), sh = 1.0;',
  '  for (int i = 0; i < 3; i++){ vec2 q = vW.xz - uFl[i].xy - vec2(0.05, 0.04) * uFl[i].z * 5.0; sh *= 1.0 - 0.62 * smoothstep(1.15, 0.35, length(q) / uFl[i].z); }',
  '  float d = max(dot(N, L), 0.0); vec3 hv = normalize(L + V);',
  '  vec3 col = alb * (uSun * d * mix(0.40, 1.30, dap) * sh + uSky * (0.18 + 0.20 * N.y) * mix(1.0, sh, 0.5));',
  '  col += uSun * pow(max(dot(N, hv), 0.0), 26.0) * 0.075 * sh * (0.6 + dap) + uSky * pow(1.0 - max(dot(N, V), 0.0), 3.0) * 0.05;',
  // Beads of water, each with a lit rim and one highlight.
  '  if (tiny < 0.5){ vec2 g = vW.xz * 17.0 + vJ.x * 70.0, id = floor(g), h = hash22(id), q = fract(g) - 0.3 - 0.4 * h; float rad = 0.10 + 0.17 * h.x, e = length(q) / rad;',
  '    if (hash21(id + 7.0) > 0.86 && e < 1.0 && r < 0.93){ float up = dot(q / rad, normalize(uLight)); col = col * (0.72 + 0.55 * smoothstep(-0.2, 1.0, up) * e) + uSky * 0.03; col += uSun * smoothstep(0.30, 0.12, length(q / rad + normalize(uLight) * 0.42)) * (1.1 + 2.0 * uMus.x) * (0.3 + 0.7 * dap) * sh; } }',
  '  o = vec4(col, 1.0);',
  '}'].join('\n');
var VS_PETAL = [H, '@@', 'layout(location = 0) in vec3 aPos; layout(location = 1) in vec3 aNrm;', SLOPE_RD,
  'uniform mat4 uVP; uniform vec4 uAt[9]; uniform float uOpen; uniform float uFlat; uniform vec2 uLight;',
  'out vec3 vP; out vec3 vN; out vec3 vW; flat out float vTone;',
  'void main(){',
  '  vec4 a = uAt[gl_InstanceID]; float l = aPos.x, x = aPos.y, len = aNrm.z;',
  '  float up = aNrm.y * (1.30 - 0.45 * uOpen), e = up + 0.35 * l, em = up + 0.175 * l, dr = aNrm.x + a.w;',
  '  vec2 f = vec2(cos(dr), sin(dr)), t = vec2(-f.y, f.x); float cup = x * x * 2.2 * len;',
  '  float out_ = l * cos(em) * len + 0.03, y = l * sin(em) * len;',
  '  vec3 n = vec3(-f.x * sin(e), cos(e), -f.y * sin(e)) - vec3(t.x, 0.0, t.y) * x * 3.4;',
  '  vec4 s = slope(a.xy);',
  '  vec2 q = (f * (out_ - cup * sin(e)) + t * x * len) * a.z;',
  '  vW = vec3(a.x + q.x, 0.028 + (y + cup * cos(e)) * a.z + dot(s.xy * 0.6, q) + s.b * 0.1, a.y + q.y);',
  '  vN = n; vP = vec3(l, x, aPos.z); vTone = fract(sin(aNrm.x * 37.0 + float(gl_InstanceID) * 3.1) * 91.0);',
  '  gl_Position = uFlat > 0.5 ? vec4((vW.xz + uLight * (0.95 + vW.y)) / uRect, 0.0, 1.0) : uVP * vec4(vW, 1.0);',
  '}'].join('\n');
var FS_PETAL = [H, 'in vec3 vP; in vec3 vN; in vec3 vW; flat in float vTone; out vec4 o;',
  'uniform vec3 uCam; uniform vec3 uBloomC; uniform vec3 uHeart; uniform vec3 uSun; uniform vec3 uSky; uniform vec4 uMus;',
  'void main(){',
  '  vec3 N = normalize(vN), V = normalize(uCam - vW), L = normalize(vec3(-0.42, 0.80, -0.34)); if (dot(N, V) < 0.0) N = -N;',
  '  float l = vP.x; vec3 alb = mix(uBloomC * 0.35 + 0.42, uBloomC, smoothstep(0.1, 0.95, l)) * (0.88 + 0.14 * vTone);',
  '  alb *= 0.93 + 0.07 * cos(vP.y * 130.0); alb *= mix(0.50, 1.0, smoothstep(0.0, 0.5, l + vP.z * 0.1));',
  '  if (vP.z > 1.5) alb = uHeart * (0.55 + 0.6 * l);',
  '  float d = clamp((dot(N, L) + 0.35) / 1.35, 0.0, 1.0), back = pow(clamp(dot(V, -L) * 0.5 + 0.5, 0.0, 1.0), 2.0) * 0.3;',
  '  vec3 col = alb * (uSun * (d * 0.78 + back) + uSky * (0.16 + 0.12 * N.y)) * mix(1.0, 0.55, clamp(vP.z, 0.0, 1.0) * smoothstep(0.75, 0.1, l));',
  '  if (vP.z > 1.5) col += uHeart * uMus.w * 0.5;',
  '  o = vec4(col, 1.0);',
  '}'].join('\n');

// ════════════════════════════════════════════════════════════════════════════
// WebGL renderer
// ════════════════════════════════════════════════════════════════════════════
var cam = camNew(24, 1, 30), gov = govNew({ budgetMs: 9 });
cam.up[1] = 0.35; cam.up[2] = -0.94;
var POST = { exposure: 1.12, bloom: 0.55, threshold: 0.95, knee: 0.5, radius: 1.1, vignette: 0.55, grain: 0.028, aberration: 0, saturation: 1.06, time: 0 };
var G = null, glFailed = false, builtGen = -1;
var Q_MSAA = [4, 4, 2, 0, 0], Q_UNDER = [0.9, 0.85, 0.8, 0.8, 0.75];
var CELL = 0.0115, STEP = 1 / 120;
var RX = 1, RZ = 1, simDebt = 0;
var uf0 = new Float32Array(NF * 4), uf1 = new Float32Array(NF * 4), uf2 = new Float32Array(NF * 4);
// Pattern per fish: cover of patch 1, cover of patch 2 (higher = less), fin tint.
var PAT = new Float32Array([0.50, 9, 0.1, 0, 0.53, 0.70, 0.1, 0, 0.66, 9, 0.0, 0, 0.55, 0.60, 0.6, 0, 0.56, 0.68, 0.1, 0, 9, 0.74, 0.0, 0, 0.60, 9, 0.2, 0]);
var uPads = new Float32Array(NP * 4), padInst = new Float32Array(NP * 8), uFlow = new Float32Array(NFL * 4), uFlow9 = new Float32Array(36), uPet = new Float32Array(NPET * 4);
var uWave = new Float32Array(24), uAmp = new Float32Array(12), duckX = -1, duckZ = -1;
var sunNow = new Float32Array(3), corner = new Float32Array(2);

function texTarget(w, h, internal, format, type, mips, wrap) {
  var t = gl.createTexture(), fb = gl.createFramebuffer();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texStorage2D(gl.TEXTURE_2D, mips ? Math.floor(Math.log2(Math.max(w, h))) + 1 : 1, internal, w, h);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
  return { tex: t, fbo: fb, w: w, h: h, ok: gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE };
}
function freeTarget(t) { if (t) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fbo); } }
function into(t) { gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo); gl.viewport(0, 0, t.w, t.h); }

function buildGL() {
  postInit({ samples: 4, levels: 5 });
  gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.depthMask(false);
  var hdr = glCaps.hdr;
  if (hdr) { var probe = texTarget(8, 8, gl.RGBA16F, 0, 0, false, gl.CLAMP_TO_EDGE); hdr = probe.ok; freeTarget(probe); }
  var def = hdr ? '#define HDR' : '', g = { hdr: hdr, sim: [null, null], cur: 0, slope: null, shade: null, sw: 0, sh: 0 };
  function pr(vs, fs, n) { return glProgram(vs.replace('@@', def), fs.replace('@@', def), n); }

  // Bake the stones and the water tile (once per context).
  var big = Math.min(2560, gl.getParameter(gl.MAX_TEXTURE_SIZE)), sc = hdr ? '4.0' : '4.0';
  var p1 = glProgram(GLSL_FULLSCREEN_VS, FS_STONES.replace(/SCALE/g, sc), 'stones'), p2 = glProgram(GLSL_FULLSCREEN_VS, FS_STONELIT.replace(/SCALE/g, sc), 'stone light'), p3 = glProgram(GLSL_FULLSCREEN_VS, FS_TILE, 'tile');
  var raw = texTarget(big, big >> 1, hdr ? gl.RGBA16F : gl.RGBA8, 0, 0, false, gl.REPEAT);
  into(raw); gl.useProgram(p1.prog); glDrawFullscreen();
  g.stone = texTarget(big, big >> 1, gl.RGBA8, 0, 0, true, gl.REPEAT);
  into(g.stone); gl.useProgram(p2.prog); glBindTex(0, raw.tex); gl.uniform1i(p2.u.uTex, 0); gl.uniform3f(p2.u.uL, 0.44, 0.62, 0.35); glDrawFullscreen();
  glBindTex(0, g.stone.tex); gl.generateMipmap(gl.TEXTURE_2D);
  g.tile = texTarget(1024, 1024, gl.RGBA8, 0, 0, true, gl.REPEAT);
  into(g.tile); gl.useProgram(p3.prog); glDrawFullscreen();
  glBindTex(0, g.tile.tex); gl.generateMipmap(gl.TEXTURE_2D);
  freeTarget(raw); gl.deleteProgram(p1.prog); gl.deleteProgram(p2.prog); gl.deleteProgram(p3.prog);

  g.under = rtNew({ hdr: true, depth: true, samples: 4 });
  g.pSim = pr(GLSL_FULLSCREEN_VS, FS_SIM, 'waves'); g.pSlope = pr(GLSL_FULLSCREEN_VS, FS_SLOPE, 'slope');
  g.pFloor = pr(GLSL_RAY_VS, FS_FLOOR, 'floor'); g.pKoi = pr(VS_KOI, FS_KOI, 'koi'); g.pKoiM = pr(VS_KOI, FS_MASK, 'koi shadow');
  g.pWater = pr(GLSL_RAY_VS, FS_WATER, 'water');
  g.pPad = pr(VS_PAD, FS_PAD, 'pad'); g.pPadM = pr(VS_PAD, FS_MASK, 'pad shadow');
  g.pPetal = pr(VS_PETAL, FS_PETAL, 'petal'); g.pPetalM = pr(VS_PETAL, FS_MASK, 'petal shadow');
  g.koi = glMesh(meshKoiBody()); g.fins = glMesh(meshKoiFins());
  g.pad = glMesh(meshPad(12, 96)); g.padBuf = glInstances(g.pad, padInst, [[4, 4], [5, 4]], 8);
  g.duck = glMesh(meshPad(2, 14)); g.duckBuf = glInstances(g.duck, new Float32Array(NDUCK * 8), [[4, 4], [5, 4]], 8);
  g.flower = glMesh(meshFlower()); g.petal = glMesh(meshPetal());
  duckX = duckZ = -1;
  return g;
}

// Size the simulation to the water in view plus a margin. A new tile shape
// starts with a still surface.
function fitWater() {
  var x = 0, z = 0;
  for (var i = 0; i < 4; i++) {
    var cx = i & 1 ? 1 : -1, cy = i & 2 ? 1 : -1, m = cam.invViewProj;
    var ax = m[0] * cx + m[4] * cy - m[8] + m[12], ay = m[1] * cx + m[5] * cy - m[9] + m[13], az = m[2] * cx + m[6] * cy - m[10] + m[14], aw = m[3] * cx + m[7] * cy - m[11] + m[15];
    ax /= aw; ay /= aw; az /= aw;
    var k = (-DEPTH - cam.eye[1]) / (ay - cam.eye[1]);
    x = Math.max(x, Math.abs(cam.eye[0] + (ax - cam.eye[0]) * k)); z = Math.max(z, Math.abs(cam.eye[2] + (az - cam.eye[2]) * k));
  }
  corner[0] = x + 0.3; corner[1] = z + 0.3;
  var w = Math.min(1024, Math.ceil(2 * corner[0] / CELL / 8) * 8), h = Math.min(1024, Math.ceil(2 * corner[1] / CELL / 8) * 8);
  if (w === G.sw && h === G.sh) return;
  G.sw = w; G.sh = h; RX = w * CELL * 0.5; RZ = h * CELL * 0.5;
  if (RX < corner[0]) RX = corner[0]; if (RZ < corner[1]) RZ = corner[1];
  freeTarget(G.sim[0]); freeTarget(G.sim[1]); freeTarget(G.slope); freeTarget(G.shade);
  var fmt = G.hdr ? gl.RGBA16F : gl.RGBA8;
  for (i = 0; i < 2; i++) {
    G.sim[i] = texTarget(w, h, fmt, 0, 0, false, gl.CLAMP_TO_EDGE);
    into(G.sim[i]);
    if (G.hdr) gl.clearColor(0, 0, 0, 1); else gl.clearColor(128 / 255, 0, 128 / 255, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }
  G.slope = texTarget(w, h, fmt, 0, 0, false, gl.CLAMP_TO_EDGE);
  G.shade = texTarget(w, h, gl.RGBA8, 0, 0, true, gl.CLAMP_TO_EDGE);
}

// Duckweed gathers against the pads. Laid out once per tile shape.
function layDuckweed() {
  if (HX === duckX && HZ === duckZ) return;
  duckX = HX; duckZ = HZ;
  var d = new Float32Array(NDUCK * 8), s = 7;
  function rnd() { s = (s * 16807) % 2147483647; return s / 2147483647; }
  for (var i = 0; i < NDUCK; i++) {
    var p = i % NP, a = rnd() * TAU, r = PADS[p][4] + 0.02 + Math.pow(rnd(), 2.2) * 0.26, o = i * 8;
    a = Math.floor(a / 1.3) * 1.3 + (rnd() - 0.5) * 0.7;
    d[o] = PADS[p][0] * HX + PADS[p][2] + Math.cos(a) * r; d[o + 1] = PADS[p][1] * HZ + PADS[p][3] + Math.sin(a) * r;
    d[o + 2] = 0.011 + rnd() * 0.014; d[o + 3] = rnd() * TAU; d[o + 4] = rnd(); d[o + 7] = 1;
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, G.duckBuf); gl.bufferData(gl.ARRAY_BUFFER, d, gl.STATIC_DRAW);
}

function fillUniforms() {
  var i, o;
  for (i = 0; i < NF; i++) {
    var k = fish[i]; o = i * 4;
    uf0[o] = k.x; uf0[o + 1] = k.y; uf0[o + 2] = k.z; uf0[o + 3] = k.dir;
    uf1[o] = k.len; uf1[o + 1] = k.beat; uf1[o + 2] = k.amp; uf1[o + 3] = k.bend;
    uf2[o] = i * 1.37 + 0.6; uf2[o + 1] = T * (1.6 + i * 0.13) % TAU; uf2[o + 2] = k.glow + k.pop * (reduced ? 0.15 : 0.4); uf2[o + 3] = k.bend * 0.28 + 0.05 * Math.sin(k.beat);
  }
  for (i = 0; i < NP; i++) {
    o = i * 4; uPads[o] = padX[i]; uPads[o + 1] = padZ[i]; uPads[o + 2] = padR[i];
    o = i * 8; padInst[o] = padX[i]; padInst[o + 1] = padZ[i]; padInst[o + 2] = padR[i]; padInst[o + 3] = padA[i];
    padInst[o + 4] = (i * 0.618 + 0.21) % 1; padInst[o + 5] = padBob[i].x * 0.16; padInst[o + 6] = padBob[i].x * -0.12; padInst[o + 7] = 0;
  }
  for (i = 0; i < NFL; i++) {
    var fl = FLOWERS[i], p = fl[0]; o = i * 4;
    uFlow9[o] = uFlow[o] = padX[p] + fl[1] * padR[p]; uFlow9[o + 1] = uFlow[o + 1] = padZ[p] + fl[2] * padR[p]; uFlow9[o + 2] = uFlow[o + 2] = fl[3]; uFlow9[o + 3] = uFlow[o + 3] = fl[4] + padBob[p].x * 0.1;
  }
  for (i = 0; i < NPET; i++) { o = i * 4; uPet[o] = petals[i].u * HX; uPet[o + 1] = petals[i].v * HZ; uPet[o + 2] = petals[i].s; uPet[o + 3] = petals[i].a; }
  var swell = reduced ? 0.012 : 0.014 + eBass.v * 0.085;
  for (i = 0; i < 6; i++) {
    o = i * 4; uWave[o] = WAVE[i][0]; uWave[o + 1] = WAVE[i][1]; uWave[o + 2] = WAVE[i][2]; uWave[o + 3] = wavePh[i];
    uAmp[i * 2] = WAVE[i][4] > 0 ? swell * WAVE[i][4] : 0.011 + eLevel.v * 0.012;
  }
}
function setUnder(p) {
  var u = p.u;
  gl.useProgram(p.prog);
  gl.uniform1i(u.uSlope, 0); gl.uniform1i(u.uTile, 1); gl.uniform1i(u.uShade, 2); gl.uniform1i(u.uStone, 3); gl.uniform1i(u.uUnder, 3);
  gl.uniform2f(u.uRect, RX, RZ); gl.uniform2f(u.uLight, LX, LZ);
  gl.uniform4f(u.uScr, scroll[0], scroll[1], scroll[2], scroll[3]); gl.uniform4f(u.uScr2, scroll[4], scroll[5], scroll[6], scroll[7]);
  gl.uniform4f(u.uMus, eTreb.v, eBass.v, eLevel.v, eMid.v);
  gl.uniform3fv(u.uDeep, C.deep); gl.uniform3fv(u.uAbs, C.absorb); colScale(sunNow, C.sun, 0.62 + eLevel.v * 1.25); gl.uniform3fv(u.uSun, sunNow); gl.uniform3fv(u.uSky, C.sky);
  gl.uniform3fv(u.uCam, cam.eye); gl.uniformMatrix4fv(u.uVP, false, cam.viewProj); gl.uniformMatrix4fv(u.uInvViewProj, false, cam.invViewProj);
  gl.uniform1f(u.uFlat, 0);
  return u;
}
function setKoi(u) { gl.uniform4fv(u.uF0, uf0); gl.uniform4fv(u.uF1, uf1); gl.uniform4fv(u.uF2, uf2); }

function drawGL(f, dt) {
  if (builtGen !== glGen) {
    try { G = buildGL(); builtGen = glGen; }
    catch (e) { if (gl.isContextLost()) return; glFailed = true; console.error('koipond: ' + (e && e.message)); return; }
  }
  govBegin(gov);
  var i, u, s = gov.scale * Math.min(1, 1440 / Math.min(glW, glH)), w = Math.max(2, Math.round(glW * s)), h = Math.max(2, Math.round(glH * s));
  postSamples(Q_MSAA[gov.level]);
  postResize(w, h);
  var ms = Math.min(Q_MSAA[gov.level], glCaps.maxSamples);
  if (G.under.samples !== ms) { G.under.samples = ms; G.under.w = 0; }
  rtResize(G.under, w * Q_UNDER[gov.level], h * Q_UNDER[gov.level]);

  // Nearly straight down, drifting by a hair.
  var asp = glW / glH, drift = reduced ? 0.3 : 1;
  camOrbit(cam, 0, 1.23, camFit(cam, HX, HZ, asp) * (0.985 - 0.012 * Math.sin(T * 0.07) * drift));
  cam.eye[0] = Math.sin(T * 0.052) * 0.10 * drift; cam.eye[2] += Math.sin(T * 0.041 + 1) * 0.06 * drift;
  cam.target[2] = 0.02;
  camUpdate(cam, asp);
  fitWater(); layDuckweed(); fillUniforms();
  gl.bindBuffer(gl.ARRAY_BUFFER, G.padBuf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, padInst);

  // 1. Waves: fixed 120 Hz steps, whatever the frame rate.
  gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.depthMask(false); gl.colorMask(true, true, true, true);
  simDebt = Math.min(simDebt + dt, STEP * 9);
  gl.useProgram(G.pSim.prog); u = G.pSim.u;
  gl.uniform1i(u.uTex, 0); gl.uniform2i(u.uSize, G.sw, G.sh); gl.uniform2f(u.uRect, RX, RZ); gl.uniform4fv(u.uPads, uPads); gl.uniform4fv(u.uDrop, drops);
  gl.uniform1i(u.uN, nDrop);
  while (simDebt >= STEP) {
    simDebt -= STEP;
    into(G.sim[1 - G.cur]); glBindTex(0, G.sim[G.cur].tex); glDrawFullscreen();
    G.cur = 1 - G.cur;
    if (nDrop) { nDrop = 0; gl.uniform1i(u.uN, 0); }
  }
  gl.useProgram(G.pSlope.prog); u = G.pSlope.u;
  gl.uniform1i(u.uTex, 0); gl.uniform2i(u.uSize, G.sw, G.sh); gl.uniform2f(u.uRect, RX, RZ); gl.uniform4fv(u.uWave, uWave); gl.uniform2fv(u.uAmp, uAmp);
  into(G.slope); glBindTex(0, G.sim[G.cur].tex); glDrawFullscreen();

  // 2. Shadows, seen along the light onto the floor: red = fish, green = pads.
  glBindTex(0, G.slope.tex); glBindTex(1, G.tile.tex); glBindTex(2, G.stone.tex);
  into(G.shade); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
  u = setUnder(G.pKoiM); gl.uniform1f(u.uFlat, 1); setKoi(u); gl.uniform4f(u.uCol, 1, 0, 0, 0); glDraw(G.koi, NF); gl.uniform4f(u.uCol, 0.45, 0, 0, 0); glDraw(G.fins, NF);
  u = setUnder(G.pPadM); gl.uniform1f(u.uFlat, 1); gl.uniform4f(u.uCol, 0, 1, 0, 0); glDraw(G.pad, NP); glDraw(G.duck, NDUCK);
  u = setUnder(G.pPetalM); gl.uniform1f(u.uFlat, 1); gl.uniform1f(u.uOpen, 0.5); gl.uniform4f(u.uCol, 0, 0.7, 0, 0); gl.uniform4fv(u.uAt, uFlow9); glDraw(G.flower, NFL); gl.uniform4fv(u.uAt, uPet); glDraw(G.petal, NPET);
  gl.disable(gl.BLEND);
  glBindTex(2, G.shade.tex); gl.generateMipmap(gl.TEXTURE_2D);

  // 3. Everything under water.
  rtBind(G.under);
  gl.depthMask(true); gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT); gl.depthMask(false);
  glBindTex(3, G.stone.tex);
  u = setUnder(G.pFloor); gl.uniform3fv(u.uStoneA, C.stoneA); gl.uniform3fv(u.uStoneB, C.stoneB); glDrawFullscreen();
  gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true);
  u = setUnder(G.pKoi); setKoi(u); gl.uniform3fv(u.uC0, C.f0); gl.uniform3fv(u.uC1, C.f1); gl.uniform3fv(u.uC2, C.f2); gl.uniform4fv(u.uPat, PAT);
  glDraw(G.koi, NF);
  gl.depthMask(false); gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  glDraw(G.fins, NF);
  gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);
  rtResolve(G.under);

  // 4. The surface bends it, then the things that float.
  postBegin();
  gl.depthMask(true); gl.clear(gl.DEPTH_BUFFER_BIT); gl.depthMask(false);
  glBindTex(3, G.under.tex);
  u = setUnder(G.pWater); gl.uniform2f(u.uToUv, 0.5 / HX * (HX > asp ? HX / asp : 1), 0.5 / HZ); glDrawFullscreen();
  gl.enable(gl.DEPTH_TEST); gl.depthMask(true);
  u = setUnder(G.pPad); gl.uniform3fv(u.uLeaf, C.leaf); gl.uniform3fv(u.uRim, C.leafRim); gl.uniform4fv(u.uFl, uFlow);
  glDraw(G.pad, NP); glDraw(G.duck, NDUCK);
  u = setUnder(G.pPetal); gl.uniform3fv(u.uBloomC, C.bloom); gl.uniform3fv(u.uHeart, C.heart); gl.uniform1f(u.uOpen, clamp01(0.25 + eMid.v * 1.3));
  gl.uniform4fv(u.uAt, uFlow9); glDraw(G.flower, NFL);
  gl.uniform4fv(u.uAt, uPet); glDraw(G.petal, NPET);
  gl.disable(gl.DEPTH_TEST);

  POST.time = T % 100;
  postEnd(POST);
  govEnd(gov, dt);
}

// ════════════════════════════════════════════════════════════════════════════
// Canvas 2D fallback: the same pond, flatter
// ════════════════════════════════════════════════════════════════════════════
// Colour strings are built once per theme in 40 brightness steps, then reused:
// ink() picks one and leaves the opacity to globalAlpha.
var INK = [], INKSTEP = 0.05;
function inkSet(c, o) { var t = { c: c, o: o, s: [] }; for (var i = 0; i < 40; i++) t.s.push(''); INK.push(t); return t; }
var iDeep = inkSet(C.deep, 0), iStoneA = inkSet(C.stoneA, 0), iStoneB = inkSet(C.stoneB, 0), iSky = inkSet(C.sky, 0), iSun = inkSet(C.sun, 0), iLeaf = inkSet(C.leaf, 0), iRim = inkSet(C.leafRim, 0), iBloom = inkSet(C.bloom, 0), iHeart = inkSet(C.heart, 0);
var iF0 = [], iF1 = [], iF2 = [];
(function () { for (var i = 0; i < NF; i++) { iF0.push(inkSet(C.f0, i * 3)); iF1.push(inkSet(C.f1, i * 3)); iF2.push(inkSet(C.f2, i * 3)); } })();
function inkClear() { for (var i = 0; i < INK.length; i++) for (var j = 0; j < 40; j++) INK[i].s[j] = ''; }
function inkByte(v) { return Math.pow(Math.min(1, v), 1 / 2.2) * 255 | 0; }
function ink(ctx, t, k, a) {
  var i = Math.round(k / INKSTEP), s; i = i < 0 ? 0 : i > 39 ? 39 : i;
  s = t.s[i];
  if (!s) { k = i * INKSTEP; s = t.s[i] = 'rgb(' + inkByte(t.c[t.o] * k) + ',' + inkByte(t.c[t.o + 1] * k) + ',' + inkByte(t.c[t.o + 2] * k) + ')'; }
  ctx.globalAlpha = a < 0 ? 0 : a > 1 ? 1 : a;
  return s;
}
function dark(ctx, a) { ctx.globalAlpha = a; return '#000'; }
var spX = new Float32Array(16), spZ = new Float32Array(16), spNX = new Float32Array(16), spNZ = new Float32Array(16);
var SN = 13; // spine points: nose to tail root, then two for the fin
function spine2d(k) { // the vertex shader's spine, on the CPU
  for (var i = 0; i < SN; i++) {
    var s = i < 11 ? i / 10 : 1 + (i - 10) * 0.18, q = s - 0.35, b = Math.abs(k.bend) < 0.002 ? 0.002 : k.bend;
    var px = -Math.sin(b * q) / b, pz = (1 - Math.cos(b * q)) / b, tx = Math.cos(b * q), tz = -Math.sin(b * q);
    var w = k.amp * (0.13 - 0.22 * s + 0.92 * s * s) * Math.sin(5.6 * s - k.beat);
    px += -tz * w; pz += tx * w;
    var c = Math.cos(k.dir), n = Math.sin(k.dir);
    spX[i] = k.x + (c * px - n * pz) * k.len; spZ[i] = k.z + (n * px + c * pz) * k.len;
    spNX[i] = c * -tz - n * tx; spNZ[i] = n * -tz + c * tx;
  }
}
function body2d(ctx, k, grow, ox, oz) {
  var i, w;
  ctx.beginPath();
  ctx.moveTo(spX[0] + ox, spZ[0] + oz);
  for (i = 0; i <= 10; i++) { w = curve(KW, i ? i / 10 : 0.02) * k.len * grow; ctx.lineTo(spX[i] + spNX[i] * w + ox, spZ[i] + spNZ[i] * w + oz); }
  for (i = 10; i >= 0; i--) { w = -curve(KW, i ? i / 10 : 0.02) * k.len * grow; ctx.lineTo(spX[i] + spNX[i] * w + ox, spZ[i] + spNZ[i] * w + oz); }
  ctx.closePath(); ctx.fill();
}
function tail2d(ctx, k, ox, oz) {
  var L = k.len, a = 0.14 * L;
  ctx.beginPath(); ctx.moveTo(spX[10] + ox, spZ[10] + oz);
  ctx.quadraticCurveTo(spX[11] + spNX[11] * a * 0.9 + ox, spZ[11] + spNZ[11] * a * 0.9 + oz, spX[12] + spNX[12] * a + ox, spZ[12] + spNZ[12] * a + oz);
  ctx.quadraticCurveTo(spX[11] + ox, spZ[11] + oz, spX[12] - spNX[12] * a + ox, spZ[12] - spNZ[12] * a + oz);
  ctx.quadraticCurveTo(spX[11] - spNX[11] * a * 0.9 + ox, spZ[11] - spNZ[11] * a * 0.9 + oz, spX[10] + ox, spZ[10] + oz);
  ctx.fill();
}
function draw2d(f) {
  var ctx = fallbackCtx(f); if (!ctx) return;
  var w = f.size.width, h = f.size.height, i, j, k;
  ctx.globalAlpha = 1;
  ctx.fillStyle = ink(ctx, iDeep, 0.55 + eBass.v * 0.5, 1); ctx.fillRect(0, 0, w, h);
  ctx.save();
  ctx.translate(w / 2, h / 2); var u = Math.min(w, h) / 2; ctx.scale(u, u);
  // Stones, then a slow net of light over them.
  for (i = 0; i < 90; i++) {
    var sx = (((i * 0.618034) % 1) * 2 - 1) * (HX + 0.1), sz = (((i * 0.754878) % 1) * 2 - 1) * (HZ + 0.1), sr = 0.05 + ((i * 0.37) % 1) * ((i * 0.37) % 1) * 0.17;
    ctx.fillStyle = ink(ctx, i % 3 ? iStoneA : iStoneB, 0.13 + ((i * 0.83) % 1) * 0.13, 1);
    ctx.beginPath(); ctx.ellipse(sx, sz, sr, sr * 0.72, i * 1.3, 0, TAU); ctx.fill();
    ctx.fillStyle = ink(ctx, iSky, 1, 0.05);
    ctx.beginPath(); ctx.ellipse(sx - sr * 0.2, sz - sr * 0.18, sr * 0.6, sr * 0.38, i * 1.3, 0, TAU); ctx.fill();
  }
  ctx.strokeStyle = ink(ctx, iSun, 1, 0.07 + eTreb.v * 0.12); ctx.lineWidth = 0.02;
  for (i = 0; i < 9; i++) {
    ctx.beginPath();
    for (j = 0; j <= 48; j++) {
      var cx = (j / 48 * 2 - 1) * HX, cz = (i / 8 * 2 - 1) * HZ + 0.10 * Math.sin(cx * 3.1 + wavePh[0] + i * 1.7) + 0.06 * Math.sin(cx * 7.3 - wavePh[1] + i * 2.9);
      if (j) ctx.lineTo(cx, cz); else ctx.moveTo(cx, cz);
    }
    ctx.stroke();
  }
  ctx.fillStyle = dark(ctx, 0.30);
  for (i = 0; i < NP; i++) { ctx.beginPath(); ctx.arc(padX[i] + 0.22, padZ[i] + 0.18, padR[i], 0, TAU); ctx.fill(); }
  for (i = 0; i < NF; i++) {
    k = fish[i]; spine2d(k);
    ctx.fillStyle = dark(ctx, 0.28); body2d(ctx, k, 1.05, LX * (DEPTH + k.y), LZ * (DEPTH + k.y)); tail2d(ctx, k, LX * (DEPTH + k.y), LZ * (DEPTH + k.y));
  }
  for (i = 0; i < NF; i++) {
    k = fish[i]; spine2d(k);
    var lit = 0.55 + k.glow * 0.5 + k.y * 0.35;
    ctx.fillStyle = ink(ctx, iF0[i], lit, 0.55); tail2d(ctx, k, 0, 0);
    for (j = -1; j <= 1; j += 2) { // side fins
      var fx = spX[3] + spNX[3] * j * 0.15 * k.len, fz = spZ[3] + spNZ[3] * j * 0.15 * k.len;
      ctx.beginPath(); ctx.ellipse(fx, fz, 0.10 * k.len, 0.045 * k.len, k.dir - j * (2.2 + 0.2 * Math.sin(k.beat)), 0, TAU); ctx.fill();
    }
    ctx.fillStyle = ink(ctx, iF0[i], lit * 0.6, 1); body2d(ctx, k, 1, 0, 0);
    ctx.fillStyle = ink(ctx, iF0[i], lit, 1); body2d(ctx, k, 0.8, 0, 0);
    for (j = 0; j < 3; j++) { // patches
      var at = 2 + j * 3, pw = curve(KW, at / 10) * k.len;
      ctx.fillStyle = ink(ctx, j === 1 ? iF2[i] : iF1[i], lit, 0.92);
      ctx.beginPath(); ctx.ellipse(spX[at] + spNX[at] * pw * 0.25 * (j - 1), spZ[at] + spNZ[at] * pw * 0.25 * (j - 1), k.len * (0.11 - j * 0.02), pw * 0.68, Math.atan2(-spNX[at], spNZ[at]), 0, TAU); ctx.fill();
    }
    ctx.fillStyle = dark(ctx, 0.85);
    for (j = -1; j <= 1; j += 2) { ctx.beginPath(); ctx.arc(spX[1] + spNX[1] * j * 0.06 * k.len, spZ[1] + spNZ[1] * j * 0.06 * k.len, 0.014 * k.len, 0, TAU); ctx.fill(); }
  }
  for (i = 0; i < rings.length; i++) {
    var g = rings[i]; if (g.age > 2.2) continue;
    var fade = (1 - g.age / 2.2) * g.a;
    ctx.lineWidth = 0.012; ctx.strokeStyle = ink(ctx, iSky, 1.5, fade * 0.5);
    ctx.beginPath(); ctx.arc(g.x, g.z, 0.03 + g.age * 0.6, 0, TAU); ctx.stroke();
    ctx.strokeStyle = dark(ctx, fade * 0.3);
    ctx.beginPath(); ctx.arc(g.x, g.z, 0.015 + g.age * 0.57, 0, TAU); ctx.stroke();
  }
  for (i = 0; i < NP; i++) {
    var r = padR[i] * (1 + padBob[i].x * 0.03);
    ctx.save(); ctx.translate(padX[i], padZ[i]); ctx.rotate(padA[i]);
    ctx.fillStyle = ink(ctx, iRim, 0.8, 1); ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, r, 0.2, TAU - 0.2); ctx.closePath(); ctx.fill();
    ctx.fillStyle = ink(ctx, iLeaf, 0.8, 1); ctx.beginPath(); ctx.moveTo(r * 0.05, 0); ctx.arc(0, 0, r * 0.95, 0.22, TAU - 0.22); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = ink(ctx, iLeaf, 1.7, 0.55); ctx.lineWidth = 0.005; ctx.beginPath();
    for (j = 0; j < 15; j++) { var a = 0.35 + j / 14 * (TAU - 0.7); ctx.moveTo(0, 0); ctx.lineTo(Math.cos(a) * r * 0.9, Math.sin(a) * r * 0.9); }
    ctx.stroke(); ctx.restore();
  }
  for (i = 0; i < NFL; i++) {
    var fl = FLOWERS[i], qx = padX[fl[0]] + fl[1] * padR[fl[0]], qz = padZ[fl[0]] + fl[2] * padR[fl[0]];
    for (var ring = 0; ring < 3; ring++) {
      ctx.fillStyle = ink(ctx, iBloom, 0.5 + ring * 0.2, 1);
      for (j = 0; j < 9; j++) { var pa = fl[4] + (j + ring * 0.5) / 9 * TAU, pr = fl[3] * (0.62 - ring * 0.17); ctx.beginPath(); ctx.ellipse(qx + Math.cos(pa) * pr, qz + Math.sin(pa) * pr, pr * 0.62, pr * 0.27, pa, 0, TAU); ctx.fill(); }
    }
    ctx.fillStyle = ink(ctx, iHeart, 0.9, 1); ctx.beginPath(); ctx.arc(qx, qz, fl[3] * 0.17, 0, TAU); ctx.fill();
  }
  ctx.fillStyle = ink(ctx, iSun, 1, Math.min(0.8, 0.08 + eTreb.v * 0.8));
  for (i = 0; i < 26; i++) {
    var gx = (((i * 0.618034 + 0.2) % 1) * 2 - 1) * HX, gz = (((i * 0.754878 + 0.4) % 1) * 2 - 1) * HZ, tw = Math.max(0, Math.sin(wavePh[i % 6] + i * 2.4));
    ctx.beginPath(); ctx.ellipse(gx, gz, 0.018 * tw, 0.004 * tw, 0, 0, TAU); ctx.fill();
  }
  ctx.globalAlpha = 1;
  ctx.restore();
}

viz.on('frame', function (f) {
  if (!f || !f.size) return;
  var w = f.size.width, h = f.size.height, dt = f.dt;
  if (!(dt > 0)) dt = 0.016; else if (dt > 0.25) dt = 0.25;
  stepAudio(f, dt);
  if (!(w > 0 && h > 0)) return;
  colours(f.theme);
  stepPond(dt, w, h);
  if (gl && !glFailed) { if (glFrame()) drawGL(f, dt); else nDrop = 0; if (!glFailed) return; }
  nDrop = 0;
  draw2d(f);
});
