// Pixel LED 2.0 - a real LED matrix display, standing on a polished desk.
//
// The picture is still the one this visualizer always drew: a quantised grid,
// bass on the left, floor(v * rows) lit cells per column, a colour change at
// 65% and 85% of the height. What changed is that the grid is now an object:
//   - every light is a glassy dome in its own moulded well (one instanced
//     mesh, no per-instance data: the vertex shader works its cell out from
//     gl_InstanceID and reads its colour from a cols x rows texture);
//   - the same texture, blurred twice on the CPU, is the light the LEDs throw
//     on their neighbours, the case, the wall and the desk;
//   - the desk traces its reflection back to the panel, so it mirrors real
//     pixels near the case and melts into a colour pool further away.
// It is also a display: a new song's title scrolls across it once.
//
// What drives what: spectrum -> bars and falling peak pixels; bass -> light
// pool on the desk and wall; mid -> the middle colour zone; treble -> shimmer
// on the right third; kick -> bottom rows flare and a faint wave climbs the
// unlit cells; snare -> two scan lines run from the centre to the edges;
// hat -> stray pixels near the top; level -> overall drive.
//
// All state lives in stepAudio(), shared by the WebGL and the 2D renderer.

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

// ════════════════════════════════════════════════════════════════════════════
// The display: grid layout, pixel text, cell brightness
// ════════════════════════════════════════════════════════════════════════════

var PX = 1.12;            // cell pitch across (rows are 1 apart): slightly wide pixels
var BEZEL = 0.9;          // case edge to grid
var MAXC = 80, MAXR = 30, MAXN = MAXC * MAXR;

var COLS = 0, ROWS = 0;
var val = new Float32Array(MAXC);      // smoothed column value
var litRows = new Int32Array(MAXC);
var peakRow = new Float32Array(MAXC), peakHold = new Float32Array(MAXC);
var bar = new Float32Array(MAXN);      // spectrum brightness, with afterglow
var peak = new Float32Array(MAXN);     // peak pixels, with afterglow
var fx = new Float32Array(MAXN);       // waves, scan lines, stray pixels, idle pattern
var scan = new Float32Array(MAXC);     // snare scan line, per column
var fxMix = new Float32Array(MAXN);    // 0 accent .. 1 accent2 for fx
var txt = new Float32Array(MAXN);      // title text
var cell = new Float32Array(MAXN * 4); // composed linear colour + brightness
var near = new Float32Array(MAXN * 4); // light reaching the neighbours
var wide = new Float32Array(MAXN * 4); // light reaching the room
var blurTmp = new Float32Array(MAXN * 4);
var inkOf = new Uint8Array(MAXN);      // which flat colour the 2D fallback uses for a cell

// The grid follows the tile: a strip gets a strip display, 16:9 the original
// 32 x 20, a tall tile a portrait one.
function layout(w, h) {
  var a = w / h, c, r;
  if (a > 2.3) { r = 16; c = Math.round(a * 17.3 / 4) * 4; c = c < 40 ? 40 : c > MAXC ? MAXC : c; }
  else if (a < 0.95) { c = 20; r = 24; }
  else { c = 32; r = 20; }
  if (c === COLS && r === ROWS) return;
  COLS = c; ROWS = r;
  bar.fill(0); peak.fill(0); fx.fill(0); txt.fill(0); val.fill(0); peakRow.fill(0); peakHold.fill(0);
  if (ticker.on) tickerStart(ticker.title);
}

// 5 x 7 pixel letters, five columns each, bit 0 at the top. ASCII 32 to 126.
var FONT = '000000000000005f00000007000700147f147f14242a7f2a12231308646236495522500005030000001c2241000041221c00' +
  '082a1c2a0808083e080800503000000808080808006060000020100804023e5149453e00427f40004261514946214145' +
  '4b311814127f1027454545393c4a49493001710905033649494936064949291e003636000000563600000008142241' +
  '14141414144122140800020151090632497941 3e7e1111117e7f494949363e414141227f4141221c7f494949417f0909' +
  '01013e414151327f0808087f00417f41002040413f017f081422417f404040407f0204027f7f0408107f3e4141413e7f' +
  '090909063e4151215e7f09192946464949493101017f01013f4040403f1f2040201f7f2018207f63140814630304780403' +
  '6151494543007f414100020408102000 41417f000402010204404040404000010204002054545478 7f48444438' +
  '3844444420384444487f3854545418087e090102 081454543c7f0804047800447d40002040443d00007f10284400' +
  '00417f40007c041804787c0804047838444444387c14141408081414187c7c080404084854545420043f4440203c4040' +
  '207c1c2040201c3c4030403c44281028440c5050503c4464544c44000836410000007f00000041360800020102 0402';
FONT = FONT.replace(/ /g, '');

var ticker = { on: false, title: '', bits: null, w: 0, h: 0, x: 0, hold: 0, dim: 0, still: false, pages: [] };
var lastTitle = null, titleAgain = 0;

function bitsFromFont(s) {
  var n = s.length, w = n * 6 - 1, b = new Uint8Array(Math.max(1, w) * 7);
  for (var i = 0; i < n; i++) {
    var k = s.charCodeAt(i) - 32;
    for (var c = 0; c < 5; c++) {
      var v = parseInt(FONT.substr((k * 5 + c) * 2, 2), 16) || 0;
      for (var r = 0; r < 7; r++) if (v >> r & 1) b[r * w + i * 6 + c] = 1;
    }
  }
  ticker.bits = b; ticker.w = w; ticker.h = 7;
}
// Any other script: let the system font draw it small, then keep the dark pixels.
function bitsFromCanvas(s) {
  if (typeof document === 'undefined' || !document.createElement) return false;
  try {
    var c = document.createElement('canvas'); if (!c.getContext) return false;
    var x = c.getContext('2d', { willReadFrequently: true }), h = 13, font = 'bold 12px sans-serif';
    if (!x || !x.getImageData) return false;
    x.font = font;
    var w = Math.min(480, Math.ceil(x.measureText(s).width));
    if (!(w > 0)) return false;
    c.width = w; c.height = h;
    x.font = font; x.textBaseline = 'middle'; x.fillStyle = '#fff'; x.fillText(s, 0, h / 2 + 0.5);
    var d = x.getImageData(0, 0, w, h).data, b = new Uint8Array(w * h);
    for (var i = 0; i < w * h; i++) b[i] = d[i * 4 + 3] > 110 ? 1 : 0;
    ticker.bits = b; ticker.w = w; ticker.h = h;
    return true;
  } catch (e) { return false; }
}
// With reduced motion the title is not scrolled but shown a line at a time.
function pageUp(s) {
  var max = Math.floor((COLS + 1) / 6), words = s.split(' '), line = '';
  for (var i = 0; i < words.length; i++) {
    var w = words[i];
    if (line && line.length + 1 + w.length > max) { ticker.pages.push(line); line = ''; }
    while (w.length > max) { ticker.pages.push(w.slice(0, max)); w = w.slice(max); }
    if (w) line = line ? line + ' ' + w : w;
  }
  if (line) ticker.pages.push(line);
}
function tickerStart(title) {
  var s = String(title);
  try { s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC'); } catch (e) { /* keep as is */ }
  s = s.replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2013\u2014]/g, '-').replace(/\u2026/g, '...').replace(/\s+/g, ' ').trim();
  if (s.length > 48) s = s.slice(0, 46) + '..';
  ticker.on = false; ticker.pages.length = 0; ticker.title = title; ticker.still = still;   // nothing of the last title survives
  if (!s) return;
  s = s.toUpperCase();              // capitals read best at seven pixels
  if (/^[ -~]+$/.test(s)) { if (still) { pageUp(s); s = ticker.pages.shift(); } bitsFromFont(s); } else if (!bitsFromCanvas(s)) return;
  ticker.on = true; ticker.x = COLS; ticker.hold = 3;
}

var envBass = envNew(0.03, 0.32), envMid = envNew(0.06, 0.4), envTreb = envNew(0.02, 0.2), envLevel = envNew(0.12, 0.8);
var kick = beatNew(0.28), snare = beatNew(0.28), hat = beatNew(0.16, 0.08);
var idle = idleNew(); idle.quiet = 2; idle.v = 1;    // start in the idle look, not on an empty panel
var T = 0, still = false;
var waveAge = 9, waveAmp = 0, waveX = 0.5, scanAge = 9, scanAmp = 0, flare = 0;
var rnd = 0x1f123bb5;
function rand() { rnd ^= rnd << 13; rnd ^= rnd >>> 17; rnd ^= rnd << 5; return (rnd >>> 0) / 4294967296; }

function stepTicker(f, dt) {
  var t = f.track && typeof f.track.title === 'string' ? f.track.title : '';
  if (t !== lastTitle) { lastTitle = t; titleAgain = 0; if (t) tickerStart(t); else { ticker.on = false; ticker.pages.length = 0; } }
  if (t && !ticker.on && idle.v > 0.9) { titleAgain += dt; if (titleAgain > 22) { titleAgain = 0; tickerStart(t); } }
  if (ticker.on) {
    if (ticker.still !== still) tickerStart(ticker.title);      // the setting changed mid-title: lay it out again
    if (still) { ticker.hold -= dt; if (ticker.hold <= 0) { if (ticker.pages.length) { bitsFromFont(ticker.pages.shift()); ticker.hold = 2.2; } else ticker.on = false; } }
    else { ticker.x -= dt * 27; if (ticker.x < -ticker.w - 2) ticker.on = false; }
  }
  ticker.dim += ((ticker.on ? 1 : 0) - ticker.dim) * expK(dt, ticker.on ? 0.2 : 0.05);
}

function stepAudio(f, dt) {
  var c, r, i, b = f.bands || {}, o = f.onset || {};
  still = !!f.reducedMotion;
  T += dt;
  envStep(envBass, b.bass, dt); envStep(envMid, b.mid, dt); envStep(envTreb, b.treble, dt); envStep(envLevel, f.level, dt);
  beatStep(kick, o.kick, dt, 0.13); beatStep(snare, o.snare, dt, 0.2); beatStep(hat, o.hat, dt, 0.1);
  idleStep(idle, f.level || 0, dt);
  stepTicker(f, dt);
  flare += (kick.pulse - flare) * expK(dt, still ? 0.15 : 0.012);
  waveAge += dt; scanAge += dt;
  if (kick.hit && !still) { waveAge = 0; waveAmp = Math.min(1, 0.45 + kick.strength * 0.6); }
  if (snare.hit && !still) { scanAge = 0; scanAmp = Math.min(1, 0.4 + snare.strength * 0.7); }

  // Bars. The value is smoothed on release only; the row count is the same
  // floor(v * rows) reading as ever.
  var bins = viz.bins(COLS), rel = expK(dt, 0.1), glow = Math.exp(-dt / 0.09), glowPeak = Math.exp(-dt / 0.03);
  var glowFx = Math.exp(-dt / 0.11), glowTxt = Math.exp(-dt / 0.016);
  for (i = 0; i < COLS * ROWS; i++) { bar[i] *= glow; peak[i] *= glowPeak; fx[i] *= glowFx; txt[i] *= glowTxt; }
  for (c = 0; c < COLS; c++) {
    var v = bins[c] || 0; v = v > 1 ? 1 : v > 0 ? v : 0;
    val[c] = v > val[c] ? v : val[c] + (v - val[c]) * rel;
    var lit = Math.floor(val[c] * ROWS + 1e-4), at = c * ROWS;
    litRows[c] = lit;
    for (r = 0; r < lit; r++) {
      var g = (r + 1) / lit; g = 0.26 + 0.74 * g * g * g;  // brightest at the tip: gives each column a shape
      if (g > bar[at + r]) bar[at + r] = g;
      peak[at + r] = 0;
    }
    if (lit >= peakRow[c]) { peakRow[c] = lit; peakHold[c] = 0.5; }
    else if (peakHold[c] > 0) peakHold[c] -= dt;
    else peakRow[c] = Math.max(lit, peakRow[c] - dt / 0.07);
    var pr = Math.ceil(peakRow[c]) - 1;
    if (pr >= lit && pr < ROWS && peakRow[c] > 0.5) peak[at + pr] = 1;
  }

  // The unlit cells are never quite asleep.
  var calm = 1 - smooth01((envLevel.v - 0.03) / 0.3), idleAmp = Math.max(idle.v, calm * 0.32) * (1 - 0.8 * ticker.dim);
  var wr = waveAge * 30, wAmp = waveAge < 1 ? waveAmp * Math.exp(-waveAge * 2.6) * 0.42 : 0;
  var sx = 0.5 + scanAge / 0.2 * 0.52, sAmp = scanAge < 0.24 ? scanAmp * 0.55 * Math.min(1, scanAge * 40 + 0.3) * (1 - scanAge * 2.5) : 0;
  var ts = still ? T * 0.4 : T, cx = (COLS - 1) / 2;
  for (c = 0; c < COLS; c++) {
    var u = c / (COLS - 1);
    // idle: two slow ribbons crossing the panel
    var y1 = ROWS * (0.5 + 0.27 * Math.sin(u * 5.2 - ts * 0.7) * Math.cos(ts * 0.13 + u * 1.3));
    var y2 = ROWS * (0.5 + 0.30 * Math.sin(u * 3.7 + ts * 0.43 + 2.0));
    var sd = (sx - 0.5) * COLS - Math.abs(c - cx);           // columns behind the scan line
    scan[c] = sAmp > 0 && sd > -0.6 ? sAmp * Math.exp(-Math.max(0, sd) * 1.1) : 0;
    for (r = 0; r < ROWS; r++) {
      i = c * ROWS + r;
      var a = 0, m = 0;
      if (idleAmp > 0.01) {
        var d1 = (r + 0.5 - y1) / 1.25, d2 = (r + 0.5 - y2) / 1.0;
        var g1 = Math.exp(-d1 * d1), g2 = Math.exp(-d2 * d2) * 0.6;
        a = (g1 + g2) * 0.5 * idleAmp; m = g2 / (g1 + g2 + 1e-5) * 0.8 + u * 0.2;
      }
      if (wAmp > 0.004) {
        var dx = (c - cx) * PX * 0.35, dd = Math.sqrt(dx * dx + (r + 1) * (r + 1)) - wr;
        var wv = dd > 0 ? Math.exp(-dd * dd * 1.2) : Math.exp(-dd * dd * 0.12);
        if (wv * wAmp > a) { a = wv * wAmp; m = 0.35; }
      }
      if (a > fx[i]) { fx[i] = a; fxMix[i] = m; }
    }
  }
  if (hat.hit && !still) for (var k = 0; k < 4; k++) {
    i = ((rand() * COLS) | 0) * ROWS + ROWS - 1 - ((rand() * ROWS * 0.4) | 0);
    fx[i] = Math.max(fx[i], 0.5); fxMix[i] = 0.5;
  }

  if (ticker.on) {
    var x0 = ticker.still ? Math.max(1, Math.round((COLS - ticker.w) / 2)) : Math.round(ticker.x);
    var top = Math.floor((ROWS + ticker.h) / 2) - 1;
    for (c = 0; c < COLS; c++) {
      var tx = c - x0; if (tx < 0 || tx >= ticker.w) continue;
      for (r = 0; r < ticker.h; r++) if (ticker.bits[r * ticker.w + tx] && top - r >= 0 && top - r < ROWS) txt[c * ROWS + top - r] = 1;
    }
  }
  colTheme(f.theme);
  if (colT.changed) themeCols();
  compose();
}

// Zone colours, linear. Emissive colours are pushed a little toward their pure
// hue so the light looks like an LED's and not like paint.
var C0 = new Float32Array(3), C1 = new Float32Array(3), C2 = new Float32Array(3), CW = new Float32Array(3), CB = new Float32Array(3);
function warmHue(c) {            // is this colour red or orange already?
  var mx = Math.max(c[0], c[1], c[2]), mn = Math.min(c[0], c[1], c[2]);
  return mx > 0 && (mx - mn) / mx > 0.45 && c[0] === mx && c[2] <= c[0] * 0.45 && c[1] < c[0] * 0.55;
}
function normMax(o, a, top) { var m = Math.max(a[0], a[1], a[2], 1e-4); return colScale(o, a, top / m); }
// A pale or greyish colour gets more saturation and less power, or a full
// panel of it would burn out to plain white.
function ledCol(o, a) {
  normMax(o, a, 1);
  var chroma = 1 - Math.min(o[0], o[1], o[2]);
  colSat(o, o, 1.35 + 0.9 * (1 - chroma)); normMax(o, o, 1);
  colCap(o, 0.62);
}
function themeCols() {
  ledCol(C0, colT.accent); ledCol(C1, colT.accent2);
  if (warmHue(colT.accent) || warmHue(colT.accent2)) colMix(C2, C0, colWhite, 0.8);
  else { C2[0] = 1; C2[1] = 0.12; C2[2] = 0.035; colMix(C2, C2, C1, 0.12); }
  colMix(CW, C0, colWhite, 0.72);
  colMix(CB, colWhite, C0, 0.12);
  inkStale = true;
}

function compose() {
  var n = COLS * ROWS, dim = 1 - 0.8 * ticker.dim, mid = 0.85 + 0.6 * envMid.v, low = 1 + 0.9 * flare;
  for (var c = 0; c < COLS; c++) for (var r = 0; r < ROWS; r++) {
    var i = c * ROWS + r, h = (r + 1) / ROWS, z = h > 0.85 ? C2 : h > 0.65 ? C1 : C0;
    var b = bar[i] * dim * (z === C1 ? mid : 1);
    if (r < 2) b = b * low + flare * 0.12;
    if (c > COLS * 0.66 && b > 0.05) { var q = Math.sin((i * 78.233 + ((T * 14) | 0) * 12.9898)) * 43758.5453; b *= 1 + (q - Math.floor(q) - 0.5) * (still ? 0.1 : 0.7) * envTreb.v; }
    var p = peak[i] * dim, a = Math.max(0, fx[i] - b * 0.5), m = fxMix[i], t = txt[i];
    if (scan[c] > a) { a = scan[c]; m = 1; }
    var R = z[0] * b + (C0[0] + (C1[0] - C0[0]) * m) * a, G = z[1] * b + (C0[1] + (C1[1] - C0[1]) * m) * a, B = z[2] * b + (C0[2] + (C1[2] - C0[2]) * m) * a;
    if (p > 0.01) { R += (C2[0] * 1.15 - R) * p; G += (C2[1] * 1.15 - G) * p; B += (C2[2] * 1.15 - B) * p; }
    if (t > 0.01) { R += (CW[0] * 0.8 - R) * t; G += (CW[1] * 0.8 - G) * t; B += (CW[2] * 0.8 - B) * t; }
    inkOf[i] = t > 0.01 && t >= b && t >= p ? INK_TEXT : p > 0.01 && p >= b ? INK_HOT : a > b && b < 0.2 ? Math.round(m * 4) : z === C2 ? INK_HOT : z === C1 ? 4 : 0;
    i *= 4;
    cell[i] = R; cell[i + 1] = G; cell[i + 2] = B; cell[i + 3] = Math.min(1.5, Math.max(b + a, p, t));
  }
  if (gl && !glFailed) { blur(near, cell, 1, n); blur(near, near, 1, n); blur(wide, near, 4, n); blur(wide, wide, 4, n); }
}
// Separable running-sum box blur over the column-major cell array. Light that
// runs off the grid is lost, which is what fades the glow at the panel's edges.
function blur(dst, src, rad, n) {
  var k = 1 / (2 * rad + 1), c, r, ch, s, a, b;
  for (c = 0; c < COLS; c++) for (ch = 0; ch < 3; ch++) {
    s = 0; var o = c * ROWS * 4 + ch;
    for (r = 0; r < rad; r++) s += src[o + r * 4];
    for (r = 0; r < ROWS; r++) {
      a = r + rad; b = r - rad - 1;
      if (a < ROWS) s += src[o + a * 4];
      if (b >= 0) s -= src[o + b * 4];
      blurTmp[o + r * 4] = s * k;
    }
  }
  for (r = 0; r < ROWS; r++) for (ch = 0; ch < 3; ch++) {
    s = 0; var q = r * 4 + ch, w = ROWS * 4;
    for (c = 0; c < rad; c++) s += blurTmp[q + c * w];
    for (c = 0; c < COLS; c++) {
      a = c + rad; b = c - rad - 1;
      if (a < COLS) s += blurTmp[q + a * w];
      if (b >= 0) s -= blurTmp[q + b * w];
      dst[q + c * w] = Math.max(0, s * k);
    }
  }
}

// ════════════════════════════════════════════════════════════════════════════
// Models
// ════════════════════════════════════════════════════════════════════════════

// A closed ring of points around a rounded rectangle: 4 corners x (seg + 1).
function ringPoint(o, hx, hy, rad, corner, k, seg) {
  var a = (corner + k / seg) * Math.PI / 2, sx = corner === 0 || corner === 3 ? 1 : -1, sy = corner < 2 ? 1 : -1;
  rad = Math.max(0, Math.min(rad, hx, hy));
  o[0] = sx * (hx - rad) + Math.cos(a) * rad; o[1] = sy * (hy - rad) + Math.sin(a) * rad;
  o[2] = Math.cos(a); o[3] = Math.sin(a);
}
// Skin a stack of rings [hx, hy, radius, z, outward normal part, z normal part, tag].
function loft(rings, seg, close) {
  var P = [], N = [], U = [], I = [], p = [0, 0, 0, 0], per = 4 * (seg + 1), i, c, k;
  for (i = 0; i < rings.length; i++) {
    var R = rings[i];
    for (c = 0; c < 4; c++) for (k = 0; k <= seg; k++) {
      ringPoint(p, R[0], R[1], R[2], c, k, seg);
      P.push(p[0], p[1], R[3]); N.push(p[2] * R[4], p[3] * R[4], R[5]); U.push(R[6], i / rings.length);
    }
  }
  for (i = 0; i < rings.length - 1; i++) {
    if (rings[i][6] !== rings[i + 1][6]) continue;
    for (k = 0; k < per; k++) {
      var a = i * per + k, b = i * per + (k + 1) % per;
      I.push(a, b, a + per, b, b + per, a + per);
    }
  }
  if (close) {
    var L = rings[rings.length - 1], ci = P.length / 3;
    P.push(0, 0, close); N.push(0, 0, 1); U.push(L[6], 1);
    for (k = 0; k < per; k++) I.push((rings.length - 1) * per + k, (rings.length - 1) * per + (k + 1) % per, ci);
  }
  return meshFixWinding(meshMake(P, N, U, I));
}
// One cell: face plate with a hole, the hole's chamfer and walls, and the dome.
function meshCell(seg) {
  var hx = PX / 2, hy = 0.5;
  function w(d, r, z, n, nz, tag) { return [hx - d, hy - d, r, z, n, nz, tag]; }
  return loft([
    w(0, 0, 0, 0, 1, 0), w(0.045, 0.2, 0, 0, 1, 0),
    w(0.045, 0.2, 0, -0.7, 0.7, 1), w(0.085, 0.18, -0.05, -0.9, 0.4, 1), w(0.1, 0.17, -0.5, -1, 0.05, 1),
    w(0.125, 0.17, -0.5, 1, 0, 2), w(0.13, 0.17, -0.12, 0.98, 0.2, 2), w(0.155, 0.17, 0.0, 0.8, 0.6, 2),
    w(0.2, 0.18, 0.08, 0.52, 0.86, 2), w(0.29, 0.16, 0.135, 0.26, 0.97, 2)
  ], seg, 0.165);
}
// The case: back edge, rounded front lip, bezel face, then down to the grid.
function meshCase(W, H) {
  function w(d, z, n, nz, tag) { return [W / 2 + BEZEL - d, H / 2 + BEZEL - d, Math.max(0.12, 1.25 - d), z, n, nz, tag]; }
  return loft([
    w(0.35, -3.4, 0.7, -0.7, 0), w(0, -3.0, 1, 0, 0), w(0, 0.2, 1, 0, 0), w(0.03, 0.38, 0.92, 0.38, 0), w(0.11, 0.5, 0.6, 0.8, 0), w(0.22, 0.55, 0.12, 0.99, 0),
    w(0.22, 0.55, 0, 1, 1), w(0.72, 0.55, 0, 1, 1),
    w(0.72, 0.55, -0.4, 0.9, 2), w(0.78, 0.51, -0.75, 0.66, 2), w(0.82, 0.4, -1, 0.1, 2), w(0.89, 0.0, -1, 0.05, 2)
  ], 8, 0);
}

// ════════════════════════════════════════════════════════════════════════════
// Shaders. "Panel space" has the grid centred on the origin in z = 0, one unit
// per row; uTilt leans it back and uLift stands it on the desk.
// ════════════════════════════════════════════════════════════════════════════

var GLSL_PANEL = [
  'uniform mat4 uViewProj;',
  'uniform vec3 uCam;',
  'uniform vec2 uTilt;',             // cos, sin
  'uniform vec4 uGrid;',             // cols, rows, width, height
  'uniform vec4 uDrive;',            // exposure of the LEDs, bass, kick, detail
  'uniform vec3 uTint;',
  'uniform sampler2D uCell, uNear, uWide;',
  'vec3 toWorld(vec3 p){ return vec3(p.x, p.y * uTilt.x + p.z * uTilt.y, p.z * uTilt.x - p.y * uTilt.y); }',
  'vec3 toPanel(vec3 p){ return vec3(p.x, p.y * uTilt.x - p.z * uTilt.y, p.z * uTilt.x + p.y * uTilt.y); }',
  // grid position -> texture (the data is column-major: s = row, t = column)
  'vec2 cellUv(vec2 p){ return vec2(p.y / uGrid.w + 0.5, p.x / uGrid.z + 0.5); }',
  'vec3 nearAt(vec2 p){ return texture(uNear, cellUv(p)).rgb; }',
  'vec3 wideAt(vec2 p){ return texture(uWide, cellUv(p)).rgb; }',
  // light spilling past the edge of the grid
  'vec3 spill(vec2 p, float reach){ vec2 h = uGrid.zw * 0.5; vec2 d = max(abs(p) - h + 0.5, 0.0); return wideAt(p) * exp(-length(d) / reach); }',
  ''
].join('\n');

var VS_CELL = [
  '#version 300 es', 'precision highp float;', 'precision highp sampler2D;',
  'layout(location = 0) in vec3 aPos;', 'layout(location = 1) in vec3 aNrm;', 'layout(location = 2) in vec2 aUv;',
  GLSL_PANEL,
  'out vec3 vP, vN; out vec2 vL; flat out vec4 vE; flat out vec2 vC; flat out int vPart;',
  'void main(){',
  '  int rows = int(uGrid.y), col = gl_InstanceID / rows, row = gl_InstanceID - col * rows;',
  '  vC = vec2((float(col) + 0.5) * uGrid.z / uGrid.x, float(row) + 0.5) - uGrid.zw * 0.5;',
  '  vE = texelFetch(uCell, ivec2(row, col), 0);',
  '  vPart = int(aUv.x + 0.5); vL = aPos.xy; vN = aNrm;',
  '  vP = aPos + vec3(vC, 0.0);',
  '  gl_Position = uViewProj * vec4(toWorld(vP), 1.0);',
  '}'
].join('\n');

var FS_CELL = [
  '#version 300 es', 'precision highp float;', 'precision highp sampler2D;',
  GLSL_PANEL, GLSL_NOISE, GLSL_LIGHT,
  'in vec3 vP, vN; in vec2 vL; flat in vec4 vE; flat in vec2 vC; flat in int vPart;',
  'out vec4 o;',
  'void main(){',
  '  vec3 N = normalize(vN), V = normalize(toPanel(uCam) - vP);',     // panel space; the env turns with the tilt, which is tiny
  '  float drive = uDrive.x; vec3 E = vE.rgb * drive;',
  '  vec3 col;',
  '  if (vPart == 2) {',
  // the dome: milky epoxy. A hot chip deep inside, seen with parallax; a
  // darker rim; and the room and the lit neighbours in its skin.
  '    vec2 q = vL / vec2(0.44, 0.38);',
  '    N = normalize(vec3(N.xy + q * 0.35, N.z));',
  '    vec2 c = vL - V.xy / max(V.z, 0.3) * 0.22;',
  '    float d2 = dot(c * vec2(0.92, 1.05), c * vec2(0.92, 1.05));',
  '    float chip = exp(-d2 * 26.0), body = exp(-d2 * 5.0);',
  '    float depth = smoothstep(-0.45, 0.05, vP.z);',
  '    float br = max(vE.r, max(vE.g, vE.b));',
  '    col = E * (0.10 + 0.80 * body) * depth;',
  '    col += mix(E, vec3(br * drive), 0.26) * chip * 1.6 * depth;',
  '    vec3 R = reflect(-V, N);',
  '    float nv = max(dot(N, V), 0.0), F = fresnel(nv, 0.045);',
  '    vec3 nb = nearAt(vC + N.xy * 1.5 + R.xy * 0.4) * drive;',
  '    vec3 milk = mix(vec3(0.05), uTint, 0.12) * (0.75 + 0.5 * hash21(vC));',
  '    col += milk * (envStudio(N) * 0.55 + nb * 1.6) * depth;',
  '    col += nb * (F * 2.0 + 0.10 * pow(1.0 - N.z, 1.2)) * depth;',
  '    col += envStudio(R) * F * 0.95 * depth;',
  '  } else if (vPart == 1) {',
  // well wall: lit by its own chip, brightest low down; dark when it is off
  '    float dz = clamp(-vP.z / 0.5, 0.0, 1.0);',
  '    col = E * (0.10 + 0.42 * dz * (1.0 - 0.35 * dz)) + nearAt(vC) * drive * 0.03;',
  '    col += vec3(0.010) * (1.0 - dz) + envStudio(N) * 0.022 * (1.0 - dz);',
  '  } else {',
  // face plate: satin black
  '    vec3 R = reflect(-V, N);',
  '    float g = hash21(floor(vP.xy * 26.0));',
  '    col = vec3(0.013) * (0.8 + 0.4 * g) + uTint * 0.002;',
  '    col += nearAt(vP.xy) * drive * (0.045 + 0.02 * g);',
  '    col += envStudio(normalize(R + (g - 0.5) * 0.12)) * 0.02;',
  '  }',
  '  o = vec4(col, 1.0);',
  '}'
].join('\n');

var VS_PART = [
  '#version 300 es', 'precision highp float;', 'precision highp sampler2D;',
  'layout(location = 0) in vec3 aPos;', 'layout(location = 1) in vec3 aNrm;', 'layout(location = 2) in vec2 aUv;',
  GLSL_PANEL,
  'uniform vec4 uAt;',        // where this part goes (panel space), scale
  'uniform vec4 uSpin;',      // cos, sin of a turn about z; 1 = stands in world space
  'out vec3 vP, vN, vL; out vec2 vUv;',
  'void main(){',
  '  vec3 p = aPos * uAt.w, n = aNrm;',
  '  vL = aPos; vUv = aUv;',
  '  p.xy = mat2(uSpin.x, uSpin.y, -uSpin.y, uSpin.x) * p.xy; n.xy = mat2(uSpin.x, uSpin.y, -uSpin.y, uSpin.x) * n.xy;',
  '  p += uAt.xyz;',
  '  vN = n; vP = p;',
  '  gl_Position = uViewProj * vec4(uSpin.z > 0.5 ? p : toWorld(p), 1.0);',
  '}'
].join('\n');

var FS_PART = [
  '#version 300 es', 'precision highp float;', 'precision highp sampler2D;',
  GLSL_PANEL, GLSL_NOISE, GLSL_LIGHT,
  'uniform int uKind;',       // 0 case, 1 screw, 2 foot, 3 smoked front
  'uniform vec4 uLamp;',      // standby lamp: x, y, brightness
  'uniform vec3 uLampCol;',
  'in vec3 vP, vN, vL; in vec2 vUv;',
  'out vec4 o;',
  'float line(float d, float w){ float a = fwidth(d) + 1e-5; return 1.0 - smoothstep(w, w + a, abs(d)); }',
  'void main(){',
  '  vec3 N = normalize(vN), V = normalize(toPanel(uCam) - vP), R = reflect(-V, N);',
  '  float drive = uDrive.x, nv = max(dot(N, V), 0.0);',
  '  if (uKind == 3) {',
  // smoked acrylic: nothing but its reflections, a sheen and the dust on it
  '    float F = fresnel(V.z, 0.04);',
  '    vec3 refl = envStudio(R);',
  '    float band = smoothstep(0.55, 0.0, abs(vP.x * 0.9 / uGrid.w - vP.y * 0.55 / uGrid.w - (uCam.x / 60.0) * 2.2 + 0.55));',
  '    vec3 c = refl * F * 0.35 + uEnvKeyCol * band * band * 0.006;',
  '    float dust = hash21(floor(vP.xy * 18.0)); dust = step(0.9955, dust);',
  '    vec2 dq = fract(vP.xy * 18.0) - 0.5;',
  '    c += dust * smoothstep(0.35, 0.1, length(dq)) * (nearAt(vP.xy) * drive * 0.5 + 0.02) * uDrive.w;',
  '    o = vec4(c, 0.0); return;',
  '  }',
  '  vec3 alb = mix(vec3(0.020), uTint * 0.05, 0.18), col; float rough = 0.42;',
  '  if (uKind == 0 && vUv.x < 0.5 && N.z < 0.9) rough = 0.3;',
  '  float grain = vnoise2(vP.xy * vec2(3.0, 46.0));',                       // brushed along x
  '  if (uKind == 0) alb *= 0.8 + 0.4 * grain;',
  '  col = alb * envStudio(N) * 0.9;',
  '  vec3 Rr = normalize(R + vec3(0.0, (grain - 0.5) * 0.10, 0.0));',
  '  col += envStudio(Rr) * fresnel(nv, 0.05) * (uKind == 0 ? 0.75 : 0.4);',
  '  if (uKind == 0) {',
  '    vec2 h = uGrid.zw * 0.5;',
  '    vec2 inP = clamp(vP.xy, -h + 0.5, h - 0.5);',
  '    if (vUv.x > 1.5) {',                                                 // recess wall: a clear mirror of the edge pixels
  '      float down = clamp(1.0 - vP.z / 0.55, 0.0, 1.0);',
  '      col += nearAt(inP) * drive * (0.10 + 0.55 * down);',
  '    } else {',
  '      col += spill(vP.xy, 1.6) * drive * (vUv.x > 0.5 ? 0.05 : 0.02 + 0.10 * max(N.z, 0.0));',
  '    }',
  '    if (vUv.x > 0.5 && vUv.x < 1.5 && uDrive.w > 0.0) {',
  // printed scale: a mark every four columns, longer every eight, and one at
  // each row height where the colour changes
  '      float pc = uGrid.z / uGrid.x, below = -h.y - vP.y, ink = 0.0;',
  '      float cx = vP.x + h.x, k = floor(cx / (pc * 4.0) + 0.5);',
  '      float len = mod(k, 2.0) < 0.5 ? 0.34 : 0.2;',
  '      if (abs(vP.x) < h.x + 0.05) ink += line(cx - k * pc * 4.0, 0.03) * step(0.26, below) * step(below, 0.26 + len);',
  '      float side = abs(vP.x) - h.x, y = vP.y + h.y;',
  '      float z1 = floor(0.65 * uGrid.y), z2 = floor(0.85 * uGrid.y);',
  '      float r4 = floor(y / 4.0 + 0.5) * 4.0;',
  '      if (side > 0.0 && abs(vP.y) < h.y + 0.05) ink += (line(y - r4, 0.03) * step(0.26, side) * step(side, 0.44) + line(y - z1, 0.045) * step(0.26, side) * step(side, 0.62) + line(y - z2, 0.045) * step(0.26, side) * step(side, 0.62));',
  '      col += min(ink, 1.0) * uDrive.w * (vec3(0.055) + spill(vP.xy, 2.0) * drive * 0.12);',
  '      float ld = length(vP.xy - uLamp.xy);',
  '      col += uLampCol * uLamp.z * (1.0 - smoothstep(0.07, 0.10, ld)) * 3.0 + uLampCol * uLamp.z * 0.10 * exp(-ld * 7.0);',
  '    }',
  '  } else if (uKind == 1) {',
  '    float slot = 1.0 - smoothstep(0.10, 0.14, abs(vL.y));',
  '    float ring = smoothstep(0.86, 0.98, length(vL.xy));',
  '    col = envStudio(normalize(R + vec3(0.0, sin(length(vL.xy) * 60.0) * 0.06, 0.0))) * 0.42 + 0.01;',
  '    col += spill(vP.xy, 1.6) * drive * 0.12;',
  '    col *= (1.0 - 0.92 * slot) * (1.0 - 0.7 * ring);',
  '  }',
  '  o = vec4(col, 1.0);',
  '}'
].join('\n');

// Desk and wall share one full-screen pass: each pixel's ray is met with the
// two planes, so both run to the edge of any tile without a mesh.
var FS_ROOM = [
  '#version 300 es', 'precision highp float;', 'precision highp sampler2D;',
  GLSL_PANEL, GLSL_NOISE, GLSL_LIGHT,
  'uniform vec4 uRoom;',      // desk height, wall distance, time, pool strength
  'in vec2 vUv; in vec3 vRay;',
  'out vec4 o;',
  'vec3 wallCol(vec3 w){',
  '  vec2 h = uGrid.zw * 0.5 + 0.9;',
  '  vec2 d = max(abs(w.xy) - h, 0.0); float dist = length(d);',
  '  vec3 halo = wideAt(clamp(w.xy, -h, h) * 0.86);',
  '  float weave = 0.85 + 0.3 * vnoise2(w.xy * vec2(2.2, 2.2)) * vnoise2(w.xy * 0.35 + 4.0);',
  '  vec3 c = halo * uDrive.x * 0.30 * exp(-dist * 0.20) * weave * uRoom.w;',
  '  c += (uEnvMid * 0.10 + uTint * 0.0035) * weave * (0.35 + 0.65 * exp(-length((w.xy - vec2(-h.x * 0.5, h.y)) / vec2(26.0, 15.0))));',
  '  return c;',
  '}',
  'void main(){',
  '  vec3 rd = normalize(vRay), ro = uCam, col;',
  '  float tw = (uRoom.y - ro.z) / min(rd.z, -1e-3);',
  '  float td = rd.y < -1e-4 ? (uRoom.x - ro.y) / rd.y : 1e5;',
  '  if (td > tw) { col = wallCol(ro + rd * tw); }',
  '  else {',
  '    vec3 P = ro + rd * td;',
  // lacquer over dark wood: a faint grain in the colour, a ripple in the normal
  '    float g = vnoise2(P.xz * vec2(0.35, 5.0) + vnoise2(P.xz * 0.4) * 3.0);',
  '    float fine = vnoise2(P.xz * vec2(1.5, 24.0));',
  '    vec3 N = normalize(vec3((vnoise2(P.xz * 0.9) - 0.5) * 0.006, 1.0, (vnoise2(P.xz * 0.7 + 9.0) - 0.5) * 0.010));',
  '    vec3 R = reflect(rd, N); float F = fresnel(max(-dot(rd, N), 0.0), 0.05);',
  '    vec3 pp = toPanel(P), pr = toPanel(R);',
  '    float t = (0.1 - pp.z) / min(pr.z, -1e-3);',
  '    vec2 q = pp.xy + pr.xy * t; vec2 h = uGrid.zw * 0.5;',
  '    vec2 over = abs(q) - h;',
  '    vec3 refl = vec3(0.0);',
  '    if (pp.z > 0.1) {',
  '      if (max(over.x, over.y) < 0.9) {',
  '        float up = q.y + h.y;',                                          // height on the panel: the higher, the softer
  '        float soft = smoothstep(0.0, 7.0, up);',
  '        vec2 cu = vec2(q.x * uGrid.x / uGrid.z, q.y) + uGrid.xy * 0.5, cf = fract(cu) - 0.5;',
  '        vec3 sharp = vec3(0.0);',
  '        if (max(over.x, over.y) < 0.0) sharp = texelFetch(uCell, ivec2(int(cu.y), int(cu.x)), 0).rgb;',
  '        float w = mix(0.16, 0.36, soft);',
  '        vec2 e = smoothstep(vec2(0.36 + w * 0.5), vec2(0.36 - w), abs(cf));',
  '        vec2 fade = smoothstep(vec2(0.6), vec2(-0.6), over);',
  '        refl = mix(sharp * e.x * e.y * 1.35, nearAt(q) * 1.05, soft * 0.75 + 0.08) * fade.x * fade.y * uDrive.x;',
  '      } else refl = wallCol(P + R * ((uRoom.y - P.z) / min(R.z, -1e-3)));',
  '      refl += (max(over.x, over.y) > 0.0 && max(over.x, over.y) < 0.9) ? vec3(0.006) : vec3(0.0);',
  '    }',
  '    float front = max(P.z - uTilt.y * h.y, 0.0);',
  '    vec3 pool = wideAt(vec2(P.x * 0.96, -h.y * 0.55)) * exp(-front * 0.16) * exp(-max(abs(P.x) - h.x, 0.0) * 0.25);',
  '    vec3 wood = mix(vec3(0.030, 0.026, 0.023), vec3(0.075, 0.062, 0.052), g * 0.7 + fine * 0.3);',
  '    col = wood * (pool * uDrive.x * 1.9 * uRoom.w + envStudio(N) * 0.30);',
  '    col += refl * (0.22 + F * 1.4) * (0.88 + 0.24 * fine) * exp(-front * 0.03);',
  // the case's own contact shadow
  '    vec2 b = vec2(max(abs(P.x) - h.x - 0.4, 0.0), max(P.z - 0.9 - uTilt.y * h.y, 0.0));',
  '    col *= 1.0 - 0.8 * exp(-length(b) * 1.5);',
  '    if (P.z < 0.0) col *= 0.5;',
  '  }',
  '  o = vec4(col, 1.0);',
  '}'
].join('\n');

// ════════════════════════════════════════════════════════════════════════════
// Drawing
// ════════════════════════════════════════════════════════════════════════════

var cam = camNew(27, 1, 400), gov = govNew({ budgetMs: 9 });
var Q_MSAA = [4, 4, 2, 2, 0];
var POST = { exposure: 1.0, bloom: 0.5, threshold: 0.85, knee: 0.5, radius: 0.9, vignette: 0.42, grain: 0.02, aberration: 0.0, saturation: 1.06, time: 0 };
var G = null, glFailed = false, builtGen = -1, meshC = 0, meshR = 0;
var TILT = 0.105, tc = Math.cos(TILT), ts_ = Math.sin(TILT), deskY = 0, WALL = -9;
var envLow = new Float32Array(3), envMidC = new Float32Array(3), envHigh = new Float32Array(3), envKeyC = new Float32Array(3), envFillC = new Float32Array(3);
var KEY = [-0.42, 0.62, 0.663], FILL = [0.86, 0.18, 0.477];
var viewShift = 0;

function buildGL() {
  postInit({ samples: 4, levels: 5 });
  meshC = meshR = 0;
  return {
    cell: glProgram(VS_CELL, FS_CELL, 'led'), part: glProgram(VS_PART, FS_PART, 'case'), room: glProgram(GLSL_RAY_VS, FS_ROOM, 'room'),
    led: glMesh(meshCell(4)), ledLow: glMesh(meshCell(2)), body: null, glass: null,
    screw: glMesh(meshScrew()), foot: glMesh(meshBox(3.2, 1, 3.4)),
    tCell: null, tNear: null, tWide: null
  };
}
function meshScrew() {         // a low button head, turned to face +z
  var m = meshLathe([1, 0, 1, 0.12, 0.92, 0.26, 0.7, 0.36, 0.35, 0.42, 0, 0.43], 20), p = m.pos, n = m.nrm;
  for (var i = 0; i < p.length; i += 3) { var y = p[i + 1]; p[i + 1] = -p[i + 2]; p[i + 2] = y; y = n[i + 1]; n[i + 1] = -n[i + 2]; n[i + 2] = y; }
  return m;
}
// glMesh gives every mesh its own buffers and only the vertex array remembers
// them, so read them back from it (0..3 are the attributes glMesh can set).
function freeMesh(m) {
  if (!m) return;
  gl.bindVertexArray(m.vao);
  var bufs = [gl.getParameter(gl.ELEMENT_ARRAY_BUFFER_BINDING)], i;
  for (i = 0; i < 4; i++) bufs.push(gl.getVertexAttrib(i, gl.VERTEX_ATTRIB_ARRAY_BUFFER_BINDING));
  gl.bindVertexArray(null);
  gl.deleteVertexArray(m.vao);
  for (i = 0; i < bufs.length; i++) if (bufs[i]) gl.deleteBuffer(bufs[i]);
}
function buildGrid() {
  if (meshC === COLS && meshR === ROWS) return;
  meshC = COLS; meshR = ROWS;
  freeMesh(G.body); freeMesh(G.glass);
  G.body = glMesh(meshCase(COLS * PX, ROWS));
  G.glass = glMesh(meshMake([-COLS * PX / 2 - 0.1, -ROWS / 2 - 0.1, 0.36, COLS * PX / 2 + 0.1, -ROWS / 2 - 0.1, 0.36, COLS * PX / 2 + 0.1, ROWS / 2 + 0.1, 0.36, -COLS * PX / 2 - 0.1, ROWS / 2 + 0.1, 0.36],
    [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], [0, 0, 1, 0, 1, 1, 0, 1], [0, 1, 2, 0, 2, 3]));
  if (G.tCell) { gl.deleteTexture(G.tCell); gl.deleteTexture(G.tNear); gl.deleteTexture(G.tWide); }
  G.tCell = glDataTex(ROWS, COLS, gl.RGBA16F, gl.RGBA, gl.FLOAT, gl.NEAREST);
  G.tNear = glDataTex(ROWS, COLS, gl.RGBA16F, gl.RGBA, gl.FLOAT, gl.LINEAR);
  G.tWide = glDataTex(ROWS, COLS, gl.RGBA16F, gl.RGBA, gl.FLOAT, gl.LINEAR);
}
function upload(unit, tex, data) {
  glBindTex(unit, tex);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, ROWS, COLS, gl.RGBA, gl.FLOAT, data);
}

// Aim, then back off exactly far enough that all eight corners of the case fit
// between the margins, whatever the tile's shape. The bottom margin is wider:
// that is where the desk goes.
function aim(aspect) {
  var k = still ? 0.35 : 1, tall = aspect < 1;
  var yaw = 0.13 * Math.sin(T * 0.157 - 0.9) * k - 0.05, pitch = (tall ? 0.19 : 0.13) + 0.03 * Math.sin(T * 0.113 + 1.0) * k;
  var cp = Math.cos(pitch), fxx = -Math.sin(yaw) * cp, fy = -Math.sin(pitch), fz = -Math.cos(yaw) * cp;
  var rx = Math.cos(yaw), rz = -Math.sin(yaw), ux = -rz * fy, uy = rz * fxx - rx * fz, uz = rx * fy;
  // right = (rx, 0, rz); up = right x forward
  var ty = Math.tan(cam.fov / 2), tx = ty * aspect, top = 0.955, bot = tall ? -0.80 : -0.74, side = 0.955;
  var W = COLS * PX / 2 + BEZEL, H = ROWS / 2 + BEZEL, d = 1, s = (top + bot) / 2, half = (top - bot) / 2;
  for (var i = 0; i < 8; i++) {
    var x = i & 1 ? W : -W, py = i & 2 ? H : -H, pz = i & 4 ? 0.55 : -3.4;
    var y = py * tc + pz * ts_, z = pz * tc - py * ts_;
    var a = rx * x + rz * z, b = ux * x + uy * y + uz * z, c = fxx * x + fy * y + fz * z;
    d = Math.max(d, Math.abs(a) / (tx * side) - c, Math.abs(b) / (ty * half) - c);
  }
  cam.eye[0] = -fxx * d; cam.eye[1] = -fy * d; cam.eye[2] = -fz * d;
  cam.aspect = aspect;
  m4Perspective(cam.proj, cam.fov, aspect, cam.near, cam.far);
  cam.proj[9] = -s;
  m4LookAt(cam.view, cam.eye, cam.target, cam.up);
  m4Mul(cam.viewProj, cam.proj, cam.view);
  m4Invert(cam.invViewProj, cam.viewProj);
}

function panelUniforms(p, drive, detail) {
  var u = p.u;
  gl.useProgram(p.prog);
  gl.uniformMatrix4fv(u.uViewProj, false, cam.viewProj);
  gl.uniform3fv(u.uCam, cam.eye);
  gl.uniform2f(u.uTilt, tc, ts_);
  gl.uniform4f(u.uGrid, COLS, ROWS, COLS * PX, ROWS);
  gl.uniform4f(u.uDrive, drive, envBass.v, flare, detail);
  gl.uniform3fv(u.uTint, C0);
  gl.uniform1i(u.uCell, 0); gl.uniform1i(u.uNear, 1); gl.uniform1i(u.uWide, 2);
  envUniforms(u, envLow, envMidC, envHigh, KEY, envKeyC, FILL, envFillC);
}
function part(u, mesh, kind, x, y, z, s, c, sn, world) {
  gl.uniform1i(u.uKind, kind); gl.uniform4f(u.uAt, x, y, z, s); gl.uniform4f(u.uSpin, c, sn, world, 0);
  glDraw(mesh);
}

function drawGL(f, dt) {
  if (builtGen !== glGen) {
    try { G = buildGL(); builtGen = glGen; }
    catch (e) { if (gl.isContextLost()) return; glFailed = true; console.error('pixelled: ' + e.message); return; }
  }
  buildGrid();
  govBegin(gov);
  var s = Math.min(1, 1440 / glH) * gov.scale;
  postSamples(Q_MSAA[gov.level]);
  postResize(Math.round(glW * s), Math.round(glH * s));
  aim(glW / glH);
  deskY = -(ROWS / 2 + BEZEL) * tc - 3.4 * ts_ - 0.12;
  colMix(envLow, colWhite, C0, 0.3); colScale(envLow, envLow, 0.02);
  colMix(envMidC, colWhite, C0, 0.25); colScale(envMidC, envMidC, 0.10);
  colMix(envHigh, colWhite, C1, 0.25); colScale(envHigh, envHigh, 0.16);
  colScale(envKeyC, CB, 1.5); colMix(envFillC, colWhite, C1, 0.5); colScale(envFillC, envFillC, 0.35);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  upload(0, G.tCell, cell); upload(1, G.tNear, near); upload(2, G.tWide, wide);

  var drive = 1.15 + 0.35 * envLevel.v + 0.3 * flare, detail = smooth01((glH / ROWS - 10) / 10);
  postBegin();
  gl.disable(gl.BLEND); gl.depthMask(true); gl.clearColor(0, 0, 0, 1); gl.clearDepth(1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.enable(gl.CULL_FACE);

  panelUniforms(G.cell, drive, detail);
  // small cells, or a machine that is already struggling: 180 triangles each, not 300
  glDraw(glH / ROWS < 30 || gov.level > 1 ? G.ledLow : G.led, COLS * ROWS);

  var u = G.part.u, W = COLS * PX / 2, H = ROWS / 2, sp = 0.62;
  panelUniforms(G.part, drive, detail);
  gl.uniform4f(u.uLamp, W - 0.1, -H - 0.42, 0.5 + 0.5 * envLevel.v + flare * 1.2, 0);
  gl.uniform3fv(u.uLampCol, C2);
  part(u, G.body, 0, 0, 0, 0, 1, 1, 0, 0);
  if (detail > 0) for (var i = 0; i < 4; i++) {
    var a = 0.6 + i * 1.9;
    part(u, G.screw, 1, (i & 1 ? 1 : -1) * (W + BEZEL - sp), (i & 2 ? 1 : -1) * (H + BEZEL - sp), 0.55, 0.17, Math.cos(a), Math.sin(a), 0);
  }
  part(u, G.foot, 2, -W * 0.7, deskY + 0.35, -1.9, 1, 1, 0, 1);
  part(u, G.foot, 2, W * 0.7, deskY + 0.35, -1.9, 1, 1, 0, 1);

  // room last, only where nothing covers it
  panelUniforms(G.room, drive, detail);
  gl.uniformMatrix4fv(G.room.u.uInvViewProj, false, cam.invViewProj);
  gl.uniform4f(G.room.u.uRoom, deskY, WALL, T, 0.75 + 0.7 * envBass.v + 0.5 * flare);
  gl.disable(gl.CULL_FACE);
  glDrawFullscreen();

  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.depthMask(false);
  panelUniforms(G.part, drive, detail);
  part(u, G.glass, 3, 0, 0, 0, 1, 1, 0, 0);
  gl.depthMask(true); gl.disable(gl.BLEND);

  POST.time = T;
  POST.bloom = 0.42 + 0.18 * envBass.v + 0.12 * flare;
  postEnd(POST);
  govEnd(gov, dt);
}

// ════════════════════════════════════════════════════════════════════════════
// Canvas 2D fallback: the same panel, face on
// ════════════════════════════════════════════════════════════════════════════

// Eleven colour strings, remade only when the theme changes. Brightness is
// opacity over the dark panel, so no string is built per cell or per frame.
var INK_HOT = 5, INK_TEXT = 6, INK_WELL = 7, INK_BACK = 8, INK_CASE = 9, INK_HOLE = 10;
var ink = [], inkStale = true;
function makeInks() {
  inkStale = false;
  for (var i = 0; i < 5; i++) ink[i] = css(colMix(tmpC, C0, C1, i / 4), 1);   // 0 accent .. 4 accent2
  ink[INK_HOT] = css(C2, 1); ink[INK_TEXT] = css(CW, 0.8); ink[INK_WELL] = css(CB, 0.03);
  ink[INK_BACK] = css(C0, 0.004); ink[INK_CASE] = css(CB, 0.022); ink[INK_HOLE] = css(CB, 0.004);
}
function css(c, k) {
  var o = 'rgb(';
  for (var i = 0; i < 3; i++) { var v = Math.min(1, c[i] * k); v = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055; o += Math.round(v * 255) + (i < 2 ? ',' : ')'); }
  return o;
}
var tmpC = new Float32Array(3);
function draw2d(f) {
  var ctx = fallbackCtx(f); if (!ctx) return;
  var w = f.size.width, h = f.size.height; if (!(w > 0 && h > 0)) return;
  var u = Math.min(w * 0.95 / (COLS * PX + BEZEL * 2), h * 0.84 / (ROWS + BEZEL * 2)), pw = COLS * PX * u, ph = ROWS * u;
  var x0 = (w - pw) / 2, y0 = h * 0.05 + BEZEL * u, b = BEZEL * u, base = y0 + ph, i, c, r;
  ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
  if (inkStale) makeInks();
  ctx.fillStyle = ink[INK_BACK]; ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = ink[INK_CASE]; ctx.fillRect(x0 - b, y0 - b, pw + b * 2, ph + b * 2);
  ctx.fillStyle = ink[INK_HOLE]; ctx.fillRect(x0 - b * 0.2, y0 - b * 0.2, pw + b * 0.4, ph + b * 0.4);
  var cw = PX * u, g = Math.max(0.5, u * 0.1), floorY = base + b * 1.2, n = COLS * ROWS, x, y, br, k, was = -1;
  ctx.fillStyle = ink[INK_WELL];
  for (i = 0; i < n; i++) { c = (i / ROWS) | 0; ctx.fillRect(x0 + c * cw + g, base - (i - c * ROWS + 1) * u + g, cw - g * 2, u - g * 2); }
  // light first (spill and desk), then the pixels over it, then their centres
  for (var pass = 0; pass < 3; pass++) {
    if (pass === 2) ctx.fillStyle = '#fff';
    for (i = 0; i < n; i++) {
      br = cell[i * 4 + 3]; if (br < 0.03) continue;
      c = (i / ROWS) | 0; r = i - c * ROWS; x = x0 + c * cw; y = base - (r + 1) * u;
      k = Math.pow(Math.min(1, (br - 0.03) * 1.05), 0.6);        // linear light -> screen, from nothing up
      if (pass === 2) { ctx.globalAlpha = 0.34 * Math.min(1, br); ctx.fillRect(x + cw * 0.32, y + u * 0.3, cw * 0.36, u * 0.4); continue; }
      if (inkOf[i] !== was) { was = inkOf[i]; ctx.fillStyle = ink[was]; }
      if (pass === 1) { ctx.globalAlpha = k; ctx.fillRect(x + g, y + g, cw - g * 2, u - g * 2); continue; }
      ctx.globalAlpha = 0.22 * k; ctx.fillRect(x - g, y - g, cw + g * 2, u + g * 2);
      var ry = floorY + r * u * 0.5;
      if (r < 9 && ry < h) { ctx.globalAlpha = 0.24 * k * (1 - r / 9); ctx.fillRect(x + g, ry, cw - g * 2, u * 0.42); }
    }
  }
  ctx.globalAlpha = 1;
}

viz.on('frame', function (f) {
  if (!f || !f.size) return;
  var dt = f.dt; if (!(dt > 0)) dt = 0.016; else if (dt > 0.25) dt = 0.25;
  if (!(f.size.width > 0 && f.size.height > 0)) return;
  layout(f.size.width, f.size.height);
  stepAudio(f, dt);
  if (gl && !glFailed) { if (glFrame()) drawGL(f, dt); if (!glFailed) return; }
  draw2d(f);
});
