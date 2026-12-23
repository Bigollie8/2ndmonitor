// Galaxy 2.0 — a living spiral galaxy in a deep stellar field.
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

// ---------------------------------------------------------------------------
// GALAXY
//
// Built the way real spirals work. The three arms are a DENSITY WAVE: a slowly
// turning pattern. The stars are not glued to it. Every star keeps its own
// orbit (inner ones faster), bunches up as it enters an arm, lights up, and
// drifts out the far side. So the disc has honest differential rotation and
// still never winds itself into a smear, however long it runs.
//
// One density field (GLSL_FIELD) is shared by everything: the dust-and-gas
// slab, which is marched through its thickness, and the stars, which look up
// how much dust lies between them and the camera.
//
// Units: r = 0..1 across the disc, times DISC (5) in world space; y is up.
// ---------------------------------------------------------------------------
var STARS = [64000, 48000, 36000, 26000, 18000];
var SLAB = [6, 5, 4, 4, 3];
var TAU = Math.PI * 2;
var S = {
  time: 0, orbit: 0, pattern: 0, stream: 0, twist: 2.7, flare: 0, glow: 0.5, mean: 0,
  reduced: false, waveSlot: 0, novaSlot: 0, arm: 0, novaWait: 0, seed: 7919, clock: 0
};
var bass = envNew(0.05, 0.32), mid = envNew(0.5, 1.2), treble = envNew(0.03, 0.22), level = envNew(0.12, 0.7);
var kick = beatNew(0.26, 0.3), snare = beatNew(0.25, 0.2), hat = beatNew(0.16, 0.14);
var rings = new Float32Array(16), ringUp = new Float32Array(16);
var waves = new Float32Array([-1, 0, -1, 0, -1, 0]);        // radius (0..1), strength
var bolts = new Float32Array(3);                             // snare light, one per arm
var novas = new Float32Array(16);                            // 4 x (radius, phase in arm, age, strength)

function rnd() { S.seed = (S.seed * 16807) % 2147483647; return S.seed / 2147483647; }

function stepAudio(f, dt) {
  var b = f.bands, o = f.onset, i, j;
  S.reduced = !!f.reducedMotion;
  var calm = S.reduced;
  envStep(bass, b ? b.bass : 0, dt); envStep(mid, b ? b.mid : 0, dt);
  envStep(treble, b ? b.treble : 0, dt); envStep(level, f.level || 0, dt);
  beatStep(kick, o ? o.kick : 0, dt, 0.24);
  beatStep(snare, o ? o.snare : 0, dt, 0.3);
  beatStep(hat, o ? o.hat : 0, dt, 0.15);

  // Radius is frequency: ring 0 (the core) is the lowest notes, ring 15 the highest.
  var bins = viz.bins(16), ka = expK(dt, 0.03), kr = expK(dt, 0.35), sum = 0;
  for (i = 0; i < 16; i++) {
    var x = (bins && bins[i]) || 0;
    rings[i] += (x - rings[i]) * (x > rings[i] ? ka : kr);
    sum += rings[i];
  }
  S.mean += (sum / 16 - S.mean) * expK(dt, 0.4);
  // Part of the average comes off, so a loud passage still shows which notes are playing.
  for (i = 0; i < 16; i++) ringUp[i] = Math.max(0, rings[i] * 1.55 - S.mean * 0.75);

  var rate = (0.12 + level.v * 0.35) * (calm ? 0.35 : 1);
  S.time = (S.time + dt) % (TAU * 20);
  S.clock += dt;
  // Each orbit speed is a multiple of 1/64, so this wrap is seamless and the
  // angles keep their precision after hours of running.
  S.orbit = (S.orbit + dt * rate) % (TAU * 64);
  S.pattern = (S.pattern + dt * rate * 0.42) % TAU;
  S.stream = (S.stream + dt * rate * 0.62) % TAU;
  S.twist += ((calm ? 2.7 : 2.5 + mid.v * 1.1) - S.twist) * expK(dt, 1.5);
  S.flare += ((calm ? bass.v * 0.3 : kick.pulse) - S.flare) * expK(dt, calm ? 0.8 : 0.03);
  S.glow += (0.5 + Math.min(1, level.v * 1.5) * 0.62 - S.glow) * expK(dt, 0.25);

  for (j = 0; j < 3; j++) {
    if (waves[j * 2 + 1] > 0) {
      waves[j * 2] += dt * 0.92;
      if (waves[j * 2] > 1.35) waves[j * 2 + 1] = 0;
    }
    bolts[j] *= Math.exp(-dt / (calm ? 0.8 : 0.26));
  }
  if (kick.hit) {
    j = (S.waveSlot++ % 3) * 2;
    waves[j] = 0; waves[j + 1] = Math.min(1, 0.35 + kick.strength) * (calm ? 0.35 : 1);
  }
  if (snare.hit) {
    S.arm = (S.arm + 1) % 3;
    bolts[S.arm] = Math.max(bolts[S.arm], Math.min(1, 0.4 + snare.strength) * (calm ? 0.3 : 1));
  }
  S.novaWait -= dt;
  for (j = 0; j < 4; j++) novas[j * 4 + 2] += dt;
  if (hat.hit && S.novaWait <= 0) {
    S.novaWait = calm ? 1.5 : 0.22;
    j = (S.novaSlot++ % 4) * 4;
    novas[j] = 0.3 + rnd() * 0.6;
    novas[j + 1] = ((rnd() * 3) | 0) * TAU / 3 + (rnd() - 0.5) * 0.35;
    novas[j + 2] = 0;
    novas[j + 3] = calm ? 0.35 : 0.55 + hat.strength;
  }
}

// --- shaders ---------------------------------------------------------------
var GLSL_FIELD = `
precision highp sampler2D;
uniform sampler2D uNoise;      // r: billows  g: filaments  b: fine grain  a: broad warp
uniform vec4 uSpin;            // pattern angle, gas stream angle, winding, star orbit
uniform vec4 uAudio;           // bass, treble, glow, time
uniform float uFlare;
uniform float uRings[16];
uniform vec2 uWaves[3];
uniform vec3 uBolts;
uniform vec3 uColA, uColB, uWarm, uNeb;
const float DISC = 5.0;
float wind(float r){ return uSpin.z * log(r + 0.075); }
// Angle measured from the arm pattern: arms sit at 0, 1/3 and 2/3 of a turn.
float armPhase(vec2 p, float r){ return atan(p.y, p.x) + wind(r) - uSpin.x; }
mat2 rot(float a){ float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
// Noise coordinates combed along the spiral, so clouds stretch into filaments.
vec2 comb(vec2 p, float r, float spin){ return rot(wind(r) * 0.42 - spin) * p; }
float ringAt(float r){
  float x = clamp(r, 0.0, 0.999) * 15.0; int i = int(x);
  return mix(uRings[i], uRings[min(i + 1, 15)], fract(x));
}
float waveAt(float r){
  float w = 0.0;
  for (int i = 0; i < 3; i++) {
    float d = r - uWaves[i].x;
    d /= d > 0.0 ? 0.035 : 0.13;                       // a steep front and a long wake
    w += exp(-d * d) * uWaves[i].y * (1.0 - 0.55 * clamp(uWaves[i].x, 0.0, 1.0));
  }
  return w;
}
float boltAt(float ph){
  vec3 c = cos(vec3(ph) - vec3(0.0, 2.0943951, 4.1887902));
  return dot(smoothstep(0.35, 0.95, c), uBolts);
}
vec3 armTint(float ph){ return mix(uColA, uColB, smoothstep(0.2, 0.8, 0.5 + 0.5 * sin(ph + 0.4))); }
float rim(float r){ return 1.0 - smoothstep(0.66, 1.1, r); }
// How much of the dust lane is at this spot: the inner (concave) edge of each arm.
float laneAt(float ph3, float r){
  float a = 0.5 + 0.5 * cos(ph3 + 1.05), b = 0.5 + 0.5 * cos(ph3 * 2.0 + 0.4);
  a *= a; a *= a;
  return (a * a * 1.05 + a * 0.3 + b * b * b * 0.2) * smoothstep(0.05, 0.2, r) * (1.0 - smoothstep(0.62, 1.05, r));
}
`;

// Baked once: a tiling 512 x 512 noise texture, four kinds in four channels.
var FS_NOISE = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 o;
float h(vec2 p, float per, float s){ p = mod(p, per) + s; vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float n(vec2 p, float per, float s){ vec2 i = floor(p), f = p - i; f = f*f*f*(f*(f*6.0-15.0)+10.0);
  return mix(mix(h(i,per,s), h(i+vec2(1,0),per,s), f.x), mix(h(i+vec2(0,1),per,s), h(i+vec2(1,1),per,s), f.x), f.y); }
float fbm(vec2 u, float per, float s){ float v = 0.0, a = 0.5; for (int i = 0; i < 6; i++) { v += a * n(u * per, per, s); per *= 2.0; a *= 0.52; s += 17.0; } return v; }
float ridge(vec2 u, float per, float s){ float v = 0.0, a = 0.55, w = 1.0; for (int i = 0; i < 6; i++) { float x = 1.0 - abs(n(u * per, per, s) * 2.0 - 1.0); x *= x; v += a * x * w; w = clamp(x * 1.5, 0.0, 1.0); per *= 2.0; a *= 0.55; s += 29.0; } return v; }
float st(float x, float k){ return clamp((x - 0.5) * k + 0.5, 0.0, 1.0); }
void main(){
  vec2 u = vUv, w = vec2(fbm(u, 4.0, 3.0), fbm(u, 4.0, 71.0)) - 0.5;
  o = vec4(st(fbm(u + w * 0.22, 5.0, 11.0), 1.9), clamp(ridge(u + w * 0.18, 5.0, 131.0) * 0.95, 0.0, 1.0),
           st(fbm(u + w * 0.05, 24.0, 211.0), 1.9), st(fbm(u, 3.0, 307.0), 2.0));
}`;

// Deep space: a trace of far-off haze so the frame is never flat black.
var FS_SKY = `#version 300 es
precision highp float;
in vec2 vUv; in vec3 vRay; out vec4 o;
uniform sampler2D uNoise; uniform vec3 uBg, uColA, uColB; uniform float uGlow;
void main(){
  vec3 d = normalize(vRay); vec2 w = d.xz * d.xz; w /= w.x + w.y + 1e-4;
  vec4 n = texture(uNoise, d.zy * 0.34) * w.x + texture(uNoise, d.xy * 0.34 + 0.4) * w.y;
  float haze = smoothstep(0.35, 1.0, n.r * 0.65 + n.a * 0.5);
  vec3 c = uBg * 0.45 + mix(uColA, uColB, smoothstep(0.3, 0.7, n.a)) * haze * haze * 0.021 * (0.6 + uGlow * 0.5);
  o = vec4(c, 1.0);
}`;

// The disc: gas that shines and dust that hides, marched through its thickness.
var VS_SLAB = `#version 300 es
precision highp float;
uniform mat4 uViewProj;
out vec2 vP;
void main(){ vec2 c = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1)) * 2.0 - 1.0; vP = c * 1.18; gl_Position = uViewProj * vec4(vP.x * 5.0, 0.0, vP.y * 5.0, 1.0); }`;
var FS_SLAB = `#version 300 es
precision highp float;
in vec2 vP; out vec4 o;
uniform vec3 uEye; uniform int uSteps;
` + GLSL_FIELD + `
void main(){
  float r0 = length(vP);
  if (r0 > 1.18) discard;
  vec2 slope = (uEye.xz / DISC - vP) / (uEye.y / DISC);      // how far the ray slides per unit of height
  vec2 g0 = comb(vP, r0, uSpin.y);
  vec4 wide = texture(uNoise, comb(vP, r0, uSpin.x) * 0.42 + 0.17);
  vec4 fine = texture(uNoise, g0 * 3.1);
  float warp = (wide.a - 0.5) * 2.3 + (wide.r - 0.5) * 0.8;
  float ring = ringAt(r0), wv = waveAt(r0), edge = rim(r0 + (wide.r - 0.5) * 0.28);
  float n = float(uSteps), thick = 0.05 * (1.0 + uAudio.x * 0.5);
  vec3 L = vec3(0.0), T = vec3(1.0);
  for (int i = 0; i < 8; i++) {
    if (i >= uSteps) break;
    float y = 1.0 - (float(i) + 0.5) * 2.0 / n;               // +1 (near side) to -1
    vec2 p = vP + slope * y * thick;
    float r = length(p), ph = armPhase(p, r), ph3 = ph * 3.0 + warp;
    vec4 g = texture(uNoise, comb(p, r, uSpin.y) * 1.05 + y * 0.045);
    float c = 0.5 + 0.5 * cos(ph3), arm = c * c * (0.35 + 0.65 * c * c);
    // Dust: puffy near the mid-plane, torn into filaments by the noise.
    float lane = laneAt(ph3, r);
    float tex = g.g * 0.75 + g.r * 0.5 + (fine.r - 0.5) * 0.34;
    float dust = smoothstep(0.62 - lane * 0.55, 1.12 - lane * 0.5, tex) * (lane + 0.10) * edge * smoothstep(0.03, 0.14, r);
    dust *= exp(-(y - 0.35) * (y - 0.35) * 2.6) * 19.0 / n;
    // Light from the core catches the side of a cloud that faces it.
    float toward = texture(uNoise, comb(p * (1.0 - 0.022 / (r + 0.12)), r, uSpin.y) * 1.05 + y * 0.045).g;
    float lit = clamp((g.g - toward) * 2.6 + 0.25, 0.0, 1.3) * exp(-r * 3.4) * (0.55 + uFlare * 1.5);
    vec3 tint = armTint(ph);
    // Gas glow: old warm starlight everywhere, young light in the arms.
    vec3 e = uWarm * exp(-r * 6.0) * 0.36 + mix(uWarm, tint, 0.22) * exp(-r * 2.6) * 0.085;
    e += tint * arm * (0.10 + g.r * g.r * 1.1) * exp(-r * 1.15) * 0.60;
    e *= (0.42 + ring * 0.85) * edge * (1.0 + wv * 1.1) * uAudio.z * (0.55 + 0.45 * smoothstep(0.6, -0.4, y));
    // Star nurseries: tight islands of colour strung along the arms.
    float knot = smoothstep(0.60, 1.0, g.b * 0.55 + fine.g * 0.35 + g.r * 0.3) * arm * smoothstep(0.1, 0.25, r) * edge;
    e += uNeb * knot * knot * (0.5 + ring * 0.9 + boltAt(ph) * 3.2 + wv * 0.8) * uAudio.z * 0.9;
    e += mix(uWarm, tint, 0.35) * dust * lit * 0.22;
    vec3 a = exp(-dust * vec3(0.82, 1.0, 1.22));              // dust reddens what shines through it
    L += T * e * (2.4 / n);
    T *= a;
  }
  L *= 0.86 + fine.b * 0.3;
  o = vec4(L, 1.0 - dot(T, vec3(0.3333)));
}`;

// Everything made of points looks its dust up here: light left after the clouds
// between a point at height y (disc units) and the camera.
var GLSL_VEIL = `
vec3 veil(vec2 p, float r, float ph3, float y){
  vec4 g = textureLod(uNoise, comb(p, r, uSpin.y) * 1.05, 1.0);
  float lane = laneAt(ph3, r);
  float d = smoothstep(0.62 - lane * 0.55, 1.12 - lane * 0.5, g.g * 0.75 + g.r * 0.5) * (lane + 0.10) * smoothstep(0.03, 0.14, r);
  return exp(-d * 9.0 * smoothstep(0.05, -0.015, y) * vec3(0.82, 1.0, 1.22));
}
float warpAt(vec2 p, float r){
  vec4 w = textureLod(uNoise, comb(p, r, uSpin.x) * 0.42 + 0.17, 1.0);
  return (w.a - 0.5) * 2.3 + (w.r - 0.5) * 0.8;
}
`;
var GLSL_STARS = GLSL_FIELD + GLSL_VEIL + `
void particle(in vec4 s, out vec3 pos, out float size, out vec4 col){
  vec4 h = fract(s.yzwx * vec4(97.0, 131.0, 113.0, 151.0) + s.wxyz * 7.0);
  float lum = h.x * h.x; lum *= lum; lum *= lum; lum *= lum;         // most stars are faint, a few blaze
  vec3 star; float en;
  size = 0.0050 + lum * 0.017;
  if (s.w < 0.20) {                                            // the bulge: old, golden, spheroidal
    float r = 0.012 + 0.26 * pow(s.x, 2.1) * (1.0 + uAudio.x * 0.22);
    float ca = s.y * 2.0 - 1.0, sa = sqrt(1.0 - ca * ca);
    float a = s.z * 6.2831853 + uSpin.w * (floor((1.7 - r) * 64.0) / 64.0);
    pos = vec3(cos(a) * sa, ca * 0.62, sin(a) * sa) * r * DISC;
    star = mix(uWarm, vec3(1.0), h.y * 0.4);
    en = (0.44 + lum * 2.0) * (0.5 + ringAt(r) * 0.5 + uFlare * 0.6) * exp(-r * 4.0);
    if (pos.y < 0.0) star *= veil(pos.xz / DISC, length(pos.xz) / DISC, armPhase(pos.xz, length(pos.xz) / DISC) * 3.0, pos.y / DISC);
  } else if (s.w < 0.955) {                                    // the disc
    float r = 0.05 + 1.06 * pow(s.x, 0.66);
    float a = s.y * 6.2831853 + uSpin.w * (floor((1.6 - r) * 64.0) / 64.0);
    vec2 p = vec2(cos(a), sin(a)) * r;
    float w = warpAt(p, r), ph3 = armPhase(p, r) * 3.0 + w + (h.w - 0.5) * 0.7;
    a -= sin(ph3) * (0.52 + 0.36 * h.y) / 3.0;                                // the density wave: bunch up inside the arms
    p = vec2(cos(a), sin(a)) * r;
    float ph = armPhase(p, r); ph3 = ph * 3.0 + w;
    float c = 0.5 + 0.5 * cos(ph3), arm = c * c * c, wv = waveAt(r);
    float y = (s.z + h.z - 1.0) * (0.018 + 0.05 * exp(-r * 6.0) + 0.012 * r) * (1.0 + uAudio.x * 0.6);
    pos = vec3(p.x, y + wv * 0.012, p.y) * DISC;
    vec3 young = mix(armTint(ph), vec3(0.86, 0.95, 1.12), 0.25 + 0.5 * h.y);
    vec3 old = mix(uWarm, vec3(1.0, 0.9, 0.8), 0.4);
    star = mix(old, young, clamp(arm * 1.5 + r * 0.35, 0.0, 1.0));
    if (h.w > 0.965) star = uWarm * vec3(1.25, 0.8, 0.55);     // orange giants
    en = (0.10 + arm * 0.95) * (0.42 + ringAt(r) * 1.15) * (0.80 + lum * 4.2) * exp(-r * 0.9) * (1.0 + wv * 1.8);
    en *= 1.0 + smoothstep(0.55, 0.8, r) * (0.18 + uAudio.y * 1.5) * sin(h.y * 260.0 + uAudio.w * (2.0 + floor(h.z * 6.0)));
    en *= 1.0 - smoothstep(0.78, 1.1, r + (h.z - 0.5) * 0.25);
    size *= 1.0 + wv * 0.35;
    star *= veil(p, r, ph3, y);
  } else {                                                     // the halo: loners and globular clusters
    float clump = floor(h.y * 26.0), cl = step(0.42, h.w);
    vec4 q = mix(s, fract(vec4(clump) * vec4(0.6180, 0.7549, 0.5698, 0.4312) + 0.13), cl);
    float ca = q.y * 2.0 - 1.0, sa = sqrt(1.0 - ca * ca), rr = 0.16 + 0.8 * q.x;
    float a = q.z * 6.2831853 + uSpin.w * 0.09375;
    pos = vec3(cos(a) * sa, ca * 0.7, sin(a) * sa) * rr * DISC;
    vec3 j = vec3(s.x, s.y, s.z) * 2.0 - 1.0;
    pos += cl * j * dot(j, j) * 0.075;
    star = mix(uWarm, vec3(1.0), 0.35);
    en = (0.13 + 0.12 * cl + lum * 0.8) * (0.7 + uAudio.y * 1.3 * (0.5 + 0.5 * sin(h.z * 90.0 + uAudio.w * 3.0)));
    size *= 0.8;
  }
  col = vec4(star, en * uAudio.z * 1.35);
}`;
var FS_STAR = `#version 300 es
precision highp float; in vec2 vQ; in vec4 vCol; out vec4 o;
void main(){ float d = dot(vQ, vQ); if (d > 1.0) discard; float a = max(exp(-d * 5.0) - 0.0067, 0.0) + exp(-d * 26.0) * 1.4; o = vec4(vCol.rgb * (vCol.a * a), 1.0); }`;

// Glowing clouds that stand clear of the disc along the arms.
var GLSL_CLOUD = `
out vec3 vS;
` + GLSL_FIELD + GLSL_VEIL + `
void particle(in vec4 s, out vec3 pos, out float size, out vec4 col){
  float r = 0.13 + 0.8 * s.x, arm = floor(s.y * 3.0), off = (fract(s.y * 3.0) - 0.4) * 0.34;
  float a = arm * 2.0943951 + off - wind(r) + uSpin.x;
  vec2 p = vec2(cos(a), sin(a)) * r;
  float w = warpAt(p, r); a -= w / 3.0; p = vec2(cos(a), sin(a)) * r;
  float ph = armPhase(p, r), y = (s.w - 0.5) * 0.05, wv = waveAt(r);
  pos = vec3(p.x, y, p.y) * DISC;
  size = (0.16 + s.z * s.z * 0.60) * (1.0 + uAudio.x * 0.15);
  float en = (0.035 + ringAt(r) * 0.06 + boltAt(ph) * 0.26 + wv * 0.05) * (1.0 - smoothstep(0.7, 1.0, r)) * smoothstep(-0.05, 0.6, r);
  float pick = fract(s.w * 53.0);
  col = vec4(mix(uNeb, armTint(ph), smoothstep(0.35, 0.6, pick)) * veil(p, r, ph * 3.0 + w, y + 0.012), en * uAudio.z * 1.15);
  vS = vec3(s.xz * 5.0, s.w * 6.28);
}`;
// Clouds lie in the disc, tipped a little toward the camera so they keep some
// height when the galaxy is seen nearly edge on.
var GLSL_CLOUD_MAIN = `
uniform vec3 uEye;
void main(){
  vec3 pos; float size; vec4 col;
  particle(aSeed, pos, size, col);
  vec2 c = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1)) * 2.0 - 1.0;
  vec3 v = normalize(uEye - pos), x = normalize(vec3(v.z, 0.0, -v.x)), up = cross(v, x);
  vec3 z = normalize(mix(vec3(-v.x, 0.0, -v.z), up, 0.3));
  vQ = c; vCol = col;
  gl_Position = uViewProj * vec4(pos + (x * c.x * 1.35 + z * c.y) * size, 1.0);
}`;
var FS_CLOUD = `#version 300 es
precision highp float; in vec2 vQ; in vec4 vCol; in vec3 vS; out vec4 o; uniform sampler2D uNoise;
void main(){
  float d = dot(vQ, vQ); if (d > 1.0) discard;
  float c = cos(vS.z), s = sin(vS.z);
  vec4 n = texture(uNoise, mat2(c, s, -s, c) * vQ * 0.17 + vS.xy);
  float f = 1.0 - d; f *= f;
  float m = smoothstep(0.95 - f * 0.75, 1.45 - f * 0.6, n.r * 0.65 + n.g * 0.65);
  o = vec4(vCol.rgb * vCol.a * (f * f * 0.12 + m * m * 1.8) + mix(vCol.rgb, vec3(1.0), 0.6) * vCol.a * exp(-d * 90.0) * 0.7, 1.0);
}`;

// Landmark stars with fine diffraction spikes; the first four are the hat novas.
var GLSL_BEACON = `
uniform vec4 uNova[4];
flat out float vHot;
` + GLSL_FIELD + GLSL_VEIL + `
void particle(in vec4 s, out vec3 pos, out float size, out vec4 col){
  float r, a, y; vec3 tint; float en;
  if (gl_InstanceID < 4) {
    vec4 n = uNova[gl_InstanceID];
    r = n.x; a = n.y - wind(r) + uSpin.x; y = 0.03; tint = vec3(1.0);
    en = n.w * (1.0 - exp(-n.z * 60.0)) * exp(-n.z * 4.2) * 2.6; size = 0.30 + 0.5 * n.w * exp(-n.z * 5.0);
  } else {
    r = 0.16 + 0.78 * s.x; a = s.y * 6.2831853 + uSpin.w * (floor((1.6 - r) * 64.0) / 64.0); y = (s.z - 0.3) * 0.05;
    float ph3 = armPhase(vec2(cos(a), sin(a)) * r, r) * 3.0;
    a -= sin(ph3) * 0.8 / 3.0;
    size = 0.13 + s.w * s.w * 0.22;
    tint = vec3(1.0); en = (0.20 + 0.55 * ringAt(r) + waveAt(r) * 0.7) * (0.75 + 0.25 * sin(s.z * 60.0 + uAudio.w * 2.0));
  }
  vec2 p = vec2(cos(a), sin(a)) * r;
  float ph = armPhase(p, r);
  tint = mix(mix(armTint(ph), uWarm, step(0.8, s.z)), tint, 0.45);
  if (gl_InstanceID >= 4) tint *= veil(p, r, ph * 3.0 + warpAt(p, r), y);
  pos = vec3(p.x, y, p.y) * DISC;
  col = vec4(tint, en * uAudio.z * 1.5); vHot = 1.0;
}`;
var FS_BEACON = `#version 300 es
precision highp float; in vec2 vQ; in vec4 vCol; flat in float vHot; out vec4 o;
void main(){
  float d = dot(vQ, vQ); vec2 q = abs(vQ); float fall = max(0.0, 1.0 - max(q.x, q.y)); fall *= fall;
  float sp = (exp(-q.y * 46.0) + exp(-q.x * 46.0)) * fall * fall;
  float a = exp(-d * 190.0) * 5.0 + exp(-d * 24.0) * 0.32 + sp * 0.62;
  o = vec4(vCol.rgb * vCol.a * a * vHot, 1.0);
}`;

// The heart: a steep, cuspy glow drawn half behind the dust and half in front.
var GLSL_CORE = GLSL_FIELD + `
uniform float uShare;
void particle(in vec4 s, out vec3 pos, out float size, out vec4 col){
  pos = vec3(0.0, 0.03, 0.0); size = 2.5 * (1.0 + uAudio.x * 0.16 + uFlare * 0.10);
  col = vec4(uWarm, uShare * (0.40 + uAudio.x * 0.22 + uFlare * 0.75) * (0.35 + uAudio.z * 0.75));
}`;
var FS_CORE = `#version 300 es
precision highp float; in vec2 vQ; in vec4 vCol; out vec4 o;
void main(){
  float d = length(vQ); if (d > 1.0) discard;
  float f = 1.0 - d; f *= f;
  float cusp = exp(-d * 34.0) * 7.0 + exp(-d * 12.0) * 1.15 + exp(-d * 5.0) * 0.26;
  o = vec4(mix(vCol.rgb, vec3(1.0), exp(-d * 24.0) * 0.7) * vCol.a * cusp * f, 1.0);
}`;

// The deep field: far stars on a sphere, and other galaxies.
var GLSL_FAR = `
uniform vec3 uColA, uColB, uWarm; uniform float uGlow;
void particle(in vec4 s, out vec3 pos, out float size, out vec4 col){
  float e = mix(-1.25, 0.75, s.y), a = s.x * 6.2831853, b = s.w * s.w; b *= b; b *= b * b;
  pos = vec3(cos(a) * cos(e), sin(e), sin(a) * cos(e)) * 90.0;
  size = 0.055 + b * 0.16;
  col = vec4(mix(mix(uColA, uColB, s.z), mix(uWarm, vec3(0.8, 0.9, 1.1), fract(s.z * 9.0)), 0.6), (0.16 + s.z * 0.25 + b * 1.6) * (0.7 + 0.3 * uGlow));
}`;
var GLSL_ISLE = `
uniform vec3 uColA, uColB, uWarm; uniform float uGlow;
out vec4 vK;
void particle(in vec4 s, out vec3 pos, out float size, out vec4 col){
  float e = mix(-1.1, 0.5, s.y), a = (float(gl_InstanceID) + s.x * 0.8) * 0.41;
  pos = vec3(cos(a) * cos(e), sin(e), sin(a) * cos(e)) * 88.0;
  size = 1.1 + s.z * s.z * 3.4;
  col = vec4(mix(uColA, uColB, step(0.5, s.w)), 0.30 * (0.7 + 0.4 * uGlow));
  vK = vec4(cos(s.w * 6.28), sin(s.w * 6.28), mix(0.22, 0.95, fract(s.w * 17.0)), s.z);
}`;
var FS_ISLE = `#version 300 es
precision highp float; in vec2 vQ; in vec4 vCol; in vec4 vK; out vec4 o; uniform vec3 uWarm;
void main(){
  vec2 q = mat2(vK.x, vK.y, -vK.y, vK.x) * vQ; q.y /= vK.z;
  float d = length(q); if (d > 1.0) discard;
  float arm = 0.5 + 0.5 * cos(2.0 * atan(q.y, q.x) + 5.0 * log(d + 0.05) + vK.w * 40.0);
  float f = (1.0 - d) * (1.0 - d);
  o = vec4((vCol.rgb * exp(-d * 3.4) * (0.4 + arm * 0.9) + uWarm * exp(-d * 15.0) * 3.0) * f * vCol.a, 1.0);
}`;

// --- scene -----------------------------------------------------------------
var cam = camNew(30, 0.5, 200), gov = govNew({ budgetMs: 8 });
var POST = { exposure: 1.0, bloom: 0.6, threshold: 0.85, knee: 0.6, radius: 1, vignette: 0.32, grain: 0.022, aberration: 0, saturation: 1.06, time: 0 };
var G = null, builtGen = -1, glFailed = false;
var colA = new Float32Array(3), colB = new Float32Array(3), colWarm = new Float32Array(3), colNeb = new Float32Array(3);
var STARLIGHT = [0.80, 0.92, 1.15], EMBER = [1.0, 0.74, 0.46], HYDROGEN = [1.0, 0.16, 0.30];   // blackbody tints, mixed UNDER the album colours
var view = { aspect: 0, pitch: 0.5, dist: 14, shift: 0 };

function buildGL() {
  postInit({ samples: 0, levels: 6, depth: false });
  var g = {}, bake = glProgram(GLSL_FULLSCREEN_VS, FS_NOISE, 'noise bake'), N = 512;
  g.noise = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, g.noise);
  gl.texStorage2D(gl.TEXTURE_2D, 10, gl.RGBA8, N, N);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  var af = gl.getExtension('EXT_texture_filter_anisotropic');
  if (af) gl.texParameterf(gl.TEXTURE_2D, af.TEXTURE_MAX_ANISOTROPY_EXT, 4);
  var fb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, g.noise, 0);
  gl.viewport(0, 0, N, N);
  gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);
  gl.useProgram(bake.prog);
  glDrawFullscreen();
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.deleteFramebuffer(fb);
  gl.deleteProgram(bake.prog);
  gl.bindTexture(gl.TEXTURE_2D, g.noise);
  gl.generateMipmap(gl.TEXTURE_2D);

  g.sky = glProgram(GLSL_RAY_VS, FS_SKY, 'deep space');
  g.slab = glProgram(VS_SLAB, FS_SLAB, 'gas and dust');
  g.stars = glProgram(GLSL_PART_VS_HEAD + GLSL_STARS + GLSL_PART_VS_MAIN, FS_STAR, 'stars');
  g.cloud = glProgram(GLSL_PART_VS_HEAD + GLSL_CLOUD + GLSL_CLOUD_MAIN, FS_CLOUD, 'nebulae');
  g.beacon = glProgram(GLSL_PART_VS_HEAD + GLSL_BEACON + GLSL_PART_VS_MAIN, FS_BEACON, 'beacons');
  g.core = glProgram(GLSL_PART_VS_HEAD + GLSL_CORE + GLSL_PART_VS_MAIN, FS_CORE, 'core');
  g.far = glProgram(GLSL_PART_VS_HEAD + GLSL_FAR + GLSL_PART_VS_MAIN, FS_STAR, 'deep field');
  g.isle = glProgram(GLSL_PART_VS_HEAD + GLSL_ISLE + GLSL_PART_VS_MAIN, FS_ISLE, 'far galaxies');
  g.points = partNew(STARS[0]);
  return g;
}

// Colours only change with the album, so this runs only when they do.
function mixColours() {
  colMix(colA, colT.accent, STARLIGHT, 0.22); colLift(colA, 0.30);
  colMix(colB, colT.accent2, STARLIGHT, 0.22); colLift(colB, 0.30);
  // The core leans toward whichever album colour is warmer.
  var a = colT.accent, b = colT.accent2, w = a[0] - a[2] > b[0] - b[2] ? a : b;
  colMix(colWarm, EMBER, w, 0.10); colLift(colWarm, 0.5);
  // Nurseries: the second album colour pulled toward hydrogen's own rose, so
  // they stand apart from the arms they sit in, whatever the palette.
  colMix(colNeb, colT.accent2, HYDROGEN, 0.46); colSat(colNeb, colNeb, 1.12); colLift(colNeb, 0.2);
}

function field(p, scale) {
  var u = p.u;
  gl.useProgram(p.prog);
  partUniforms(u, cam, 0.62 * Math.max(1, glH / 1000) / scale);
  gl.uniform1i(u.uNoise, 0);
  gl.uniform4f(u.uSpin, S.pattern, S.stream, S.twist, S.orbit);
  gl.uniform4f(u.uAudio, bass.v, treble.v, S.glow, S.time);
  gl.uniform1f(u.uFlare, S.flare);
  gl.uniform1f(u.uGlow, S.glow);
  if (u.uRings) gl.uniform1fv(u.uRings, ringUp);
  if (u.uWaves) gl.uniform2fv(u.uWaves, waves);
  gl.uniform3fv(u.uBolts, bolts);
  gl.uniform3fv(u.uColA, colA); gl.uniform3fv(u.uColB, colB);
  gl.uniform3fv(u.uWarm, colWarm); gl.uniform3fv(u.uNeb, colNeb);
}

// Pick a lens, a distance and a height above the disc so that its near and far
// rims just fill the frame, whatever its shape. Runs only when the shape changes.
var REACH = 5.1, HALF = 0.38;
function fitView(aspect) {
  var eff = Math.max(aspect, 1 / aspect), t = HALF / Math.min(eff, 4.4), lo = 0.16, hi = 1.05, p = 0.5, i;
  view.aspect = aspect;
  cam.fov = 2 * Math.atan(aspect >= 1 ? t : t * eff);
  view.dist = REACH / (HALF * 0.97);
  var c;
  for (i = 0; i < 16; i++) {
    p = (lo + hi) / 2;
    c = Math.cos(p) * REACH;
    if (Math.sin(p) * REACH * 0.5 * (1 / (view.dist - c) + 1 / (view.dist + c)) < t * 1.0) lo = p; else hi = p;
  }
  view.pitch = p;
  c = Math.cos(p) * REACH;
  view.shift = Math.sin(p) * REACH * 0.5 * (1 / (view.dist - c) - 1 / (view.dist + c)) / t * 0.8;
}

function placeCamera() {
  var aspect = glW / glH, tall = aspect < 1;
  if (view.aspect !== aspect) fitView(aspect);
  // Drift in and out over a minute and a half, and circle in about four minutes.
  var breath = S.reduced ? 0 : 0.5 - 0.5 * Math.cos(S.clock * TAU / 90);
  var yaw = (S.reduced ? S.clock * 0.004 : S.clock * TAU / 240) % TAU, dist = view.dist * (1 - 0.23 * breath);
  var roll = (tall ? Math.PI / 2 : 0) - 0.07 + (S.reduced ? 0 : 0.03 * Math.sin(S.clock * TAU / 71));
  var pitch = view.pitch * (1 - 0.10 * breath) + (S.reduced ? 0 : 0.02 * Math.sin(S.clock * TAU / 53));
  camOrbit(cam, yaw, pitch, dist);
  cam.up[0] = Math.cos(yaw) * Math.sin(roll); cam.up[1] = Math.cos(roll); cam.up[2] = -Math.sin(yaw) * Math.sin(roll);
  camUpdate(cam, aspect);
  // A lens shift centres the disc: perspective makes its near half the larger one.
  cam.proj[tall ? 8 : 9] = (tall ? 0.6 : -1) * view.shift;
  m4Mul(cam.viewProj, cam.proj, cam.view);
  m4Invert(cam.invViewProj, cam.viewProj);
}

function drawGL(f, dt) {
  if (builtGen !== glGen) {
    try { G = buildGL(); builtGen = glGen; colT.k0 = ''; }
    catch (e) { if (gl.isContextLost()) return; glFailed = true; console.error('galaxy: ' + e.message); return; }
  }
  colTheme(f.theme);
  if (colT.changed) mixColours();
  govBegin(gov);
  var scale = Math.min(1, 1440 / glH) * gov.scale;
  postResize(Math.round(glW * scale), Math.round(glH * scale));
  placeCamera();
  postBegin();
  gl.disable(gl.CULL_FACE); gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.depthMask(false);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, G.noise);

  field(G.sky, scale);
  gl.uniformMatrix4fv(G.sky.u.uInvViewProj, false, cam.invViewProj);
  gl.uniform3fv(G.sky.u.uBg, colT.bg);
  glDrawFullscreen();

  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
  field(G.far, scale); partDraw(G.points, 6000);
  field(G.isle, scale); partDraw(G.points, 46);
  field(G.core, scale); gl.uniform1f(G.core.u.uShare, 0.62); partDraw(G.points, 1);

  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  field(G.slab, scale);
  gl.uniform3fv(G.slab.u.uEye, cam.eye);
  gl.uniform1i(G.slab.u.uSteps, SLAB[gov.level]);
  gl.bindVertexArray(glEmptyVao());
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

  gl.blendFunc(gl.ONE, gl.ONE);
  field(G.cloud, scale); gl.uniform3fv(G.cloud.u.uEye, cam.eye); partDraw(G.points, 210);
  field(G.stars, scale); partDraw(G.points, STARS[gov.level]);
  field(G.core, scale); gl.uniform1f(G.core.u.uShare, 0.38); partDraw(G.points, 1);
  field(G.beacon, scale); gl.uniform4fv(G.beacon.u.uNova, novas); partDraw(G.points, 74);

  POST.time = S.reduced ? 0 : S.time;
  postEnd(POST);
  govEnd(gov, dt);
}

// --- Canvas 2D fallback ----------------------------------------------------
// The same clock, the same orbits and the same density wave, with fewer stars.
var F2_N = 1800, F2 = { s: new Float32Array(F2_N * 5), glow: null, core: null, key: '', pa: null, pb: null, px: 1 };
(function () { for (var i = 0; i < F2.s.length; i++) F2.s[i] = rnd(); })();
function puff(c, col) {
  var g = c.createRadialGradient(0, 0, 0, 0, 0, 1), i;
  // A soft falloff made of one colour at stepped alphas (works for #rrggbb).
  for (i = 0; i <= 6; i++) {
    var k = 1 - i / 6, al = Math.round(k * k * k * 255).toString(16);
    g.addColorStop(i / 6, /^#[0-9a-f]{6}$/i.test(col) ? col + (al.length < 2 ? '0' + al : al) : i < 6 ? col : 'rgba(0,0,0,0)');
  }
  return g;
}
function draw2d(f) {
  var c = fallbackCtx(f); if (!c) return;
  var w = f.size.width, h = f.size.height; if (!(w > 0 && h > 0)) return;
  var th = f.theme || {}, a = th.accent || '#9dbac7', b = th.accent2 || '#b9a7cf', s = F2.s, i, j;
  c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
  c.fillStyle = '#04050a'; c.fillRect(0, 0, w, h);
  var tall = w < h, major = tall ? h : w, minor = tall ? w : h;
  var R = Math.min(major * 0.47, minor * 1.35), tilt = Math.min(0.62, minor * 0.47 / R);
  F2.px = Math.max(1, R / 420);
  c.save(); c.translate(w / 2, h / 2);
  c.rotate((tall ? Math.PI / 2 : 0) - 0.07);
  if (F2.key !== a + b) {
    F2.key = a + b;
    F2.glow = c.createRadialGradient(0, 0, 0, 0, 0, 1);
    F2.glow.addColorStop(0, a); F2.glow.addColorStop(0.5, b); F2.glow.addColorStop(1, 'rgba(0,0,0,0)');
    F2.core = c.createRadialGradient(0, 0, 0, 0, 0, 1);
    F2.pa = puff(c, a); F2.pb = puff(c, b);
    F2.core.addColorStop(0, 'rgba(255,248,232,1)'); F2.core.addColorStop(0.12, 'rgba(255,232,196,0.75)');
    F2.core.addColorStop(0.4, 'rgba(255,206,150,0.2)'); F2.core.addColorStop(1, 'rgba(255,190,130,0)');
  }
  c.globalCompositeOperation = 'lighter';
  c.save(); c.scale(R, R * tilt); c.fillStyle = F2.glow; c.globalAlpha = 0.05 + level.v * 0.05; c.fillRect(-1, -1, 2, 2); c.restore();
  // Glowing gas along the arms, underneath the stars.
  for (i = 0; i < 132; i++) {
    var q = i * 5, pr = 0.1 + 0.85 * ((i / 3 | 0) + s[q]) / 44, pp = (i % 3) * TAU / 3 + (s[q + 1] - 0.5) * 0.4;
    var pa = pp - S.twist * Math.log(pr + 0.075) + S.pattern, ps = R * (0.05 + s[q + 2] * 0.09) * (1 + bass.v * 0.2);
    c.save(); c.translate(Math.cos(pa) * pr * R, Math.sin(pa) * pr * R * tilt); c.scale(ps * 1.5, ps * (0.5 + tilt * 0.8));
    c.globalAlpha = Math.min(0.8, (0.13 + ringUp[Math.min(15, (pr * 16) | 0)] * 0.2 + bolts[i % 3] * 0.22) * (1.15 - pr * 0.8) * Math.min(1, 0.25 + pr * 1.8) * (0.6 + S.glow * 0.6));
    c.fillStyle = Math.sin(pp + 0.4) < 0 ? F2.pa : F2.pb; c.fillRect(-1, -1, 2, 2); c.restore();
  }
  for (i = 0; i < F2_N; i++) {
    var k = i * 5, r = 0.05 + 0.95 * Math.pow(s[k], 0.66), wnd = S.twist * Math.log(r + 0.075);
    var ang = s[k + 1] * TAU + S.orbit * (((1.6 - r) * 64) | 0) / 64;
    ang -= Math.sin((ang + wnd - S.pattern) * 3) * 0.8 / 3;
    var ph = ang + wnd - S.pattern, m = 0.5 + 0.5 * Math.cos(ph * 3), wv = 0;
    for (j = 0; j < 3; j++) { var d = (r - waves[j * 2]) / 0.08; if (d > -3 && d < 3) wv += Math.exp(-d * d) * waves[j * 2 + 1]; }
    var en = (0.14 + m * m * 0.7) * (0.45 + ringUp[Math.min(15, (r * 16) | 0)] * 1.2) * (1 + wv);
    if (r > 0.6) en *= 1 + (0.2 + treble.v) * Math.sin(S.time * 3 + s[k + 3] * 60);
    en *= 1.7; c.globalAlpha = en <= 0 ? 0 : en > 1 ? 1 : en;
    c.fillStyle = r < 0.2 ? '#ffeed6' : Math.sin(ph + 0.4) < 0 ? a : b;
    c.beginPath();
    c.arc(Math.cos(ang) * r * R, Math.sin(ang) * r * R * tilt + (s[k + 3] - 0.5) * R * 0.03, (0.45 + s[k + 4] * s[k + 4] * 1.2) * F2.px + wv * 0.4, 0, TAU);
    c.fill();
  }
  var cr = R * (0.24 + bass.v * 0.05 + S.flare * 0.05);
  c.scale(cr, cr * 0.8); c.globalAlpha = Math.min(1, 0.6 + S.flare * 0.4); c.fillStyle = F2.core; c.fillRect(-1, -1, 2, 2);
  c.restore();
  c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
}

viz.on('frame', function (f) {
  if (!f || !f.size) return;
  var dt = f.dt; if (!(dt > 0)) dt = 1 / 60; else if (dt > 0.25) dt = 0.25;
  stepAudio(f, dt);
  if (!(f.size.width > 0 && f.size.height > 0)) return;
  if (gl && !glFailed) { if (glFrame()) drawGL(f, dt); if (!glFailed) return; }
  draw2d(f);
});
