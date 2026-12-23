// Starfield: a first-person flight through open space. Bass is the throttle,
// a kick sends a shell of light out through the stars. See README.md.
// The marked KIT blocks are pasted from docs/viz-kit/kit.js.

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

function smooth01(t) { return t * t * (3 - 2 * t); }

// ════════════════════════════════════════════════════════════════════════════
// The flight.
//
// Everything lives in "flight space": the camera sits at the origin and looks
// along +z, and the world slides toward it. Nothing is simulated per star: a
// star is a few random constants, and the vertex shader works out where it is
// from how far we have travelled. The CPU keeps the distance as a double and
// hands the shader small wrapped numbers, so it never loses precision.
//
//   stars    four nested boxes of increasing depth (LAYERS). One box would put
//            nearly every star far away; nesting gives equal numbers at every
//            distance, which is what makes the parallax and the streaks.
//   suns     a few dozen bright ones with diffraction spikes.
//   gas      a real volume, ray-marched at low resolution through a baked 3D
//            noise texture and lit by a light source far ahead.
//   shells   a kick lights a sphere that expands from that same source, over
//            the stars and through the gas, until it passes the camera.
// ════════════════════════════════════════════════════════════════════════════
var LAYERS = [
  // depth, stars, world radius / depth, brightness
  { L: 640, n: 9000, r: 0.00052, b: 0.8 },
  { L: 210, n: 10000, r: 0.00060, b: 1.0 },
  { L: 72, n: 8000, r: 0.00062, b: 1.0 },
  { L: 24, n: 4500, r: 0.00042, b: 0.5 }      // the finest dust, right in front of us
];
var STARS = 0;
for (var li = 0; li < LAYERS.length; li++) { LAYERS[li].first = STARS; STARS += LAYERS[li].n; }
var SUNS = 170, SUN_L = 150;
var LIGHT_Z = 135;             // how far ahead the light source is
var SHELLS = 4;
// The original ran at 0.005 of its depth per 1/60 s when idle and 0.045 at full
// bass. Same 1:9 ratio here, in flight units per second.
var V_IDLE = 6, V_BASS = 48;
var CALM_STREAK = 6;           // reduced motion: longest streak, in CSS pixels

var Q_STARS = [1, 0.85, 0.65, 0.5, 0.35], Q_GAS = [0.5, 0.42, 0.34, 0.28, 0.22], Q_STEPS = [26, 22, 18, 15, 12];

// ── What the music has done so far ──────────────────────────────────────────
var A = {
  bass: envNew(0.05, 0.6), mid: envNew(0.08, 0.5), treb: envNew(0.04, 0.25), level: envNew(0.15, 0.8),
  slowMid: envNew(1.2, 2.5), throttle: envNew(0.05, 0.6),
  kick: beatNew(0.26), snare: beatNew(0.26), hat: envNew(0.01, 0.16), idle: idleNew()
};
var S = {
  T: 0, travel: 0, step: 0, speed: V_IDLE, warp: 0, surge: 0, twinkle: 0, gas: 0, weave: 0, bank: 0,
  vpx: 0, vpy: 0, roll: 0, bendx: 0, bendy: 0, streak: 0, ping: 0, swell: 0, share: 1, calm: false
};
var shellR = new Float32Array(SHELLS), shellS = new Float32Array(SHELLS), shellAge = new Float32Array(SHELLS).fill(9);
var shellNext = 0, sinceKick = 9;

function stepAudio(f, dt) {
  var b = f.bands || {}, o = f.onset || {};
  S.calm = !!f.reducedMotion;
  envStep(A.bass, b.bass, dt); envStep(A.mid, b.mid, dt); envStep(A.treb, b.treble, dt);
  envStep(A.level, f.level, dt); envStep(A.slowMid, b.mid, dt); envStep(A.hat, o.hat, dt);
  beatStep(A.kick, o.kick, dt, 0.22);
  beatStep(A.snare, o.snare, dt, 0.16);
  idleStep(A.idle, f.level, dt);
  audSpectrum(f, dt, 0.05, 0.5);
  S.T += dt;

  // Throttle. The surge is the shove a kick adds; it coasts away.
  if (A.kick.hit) S.surge = Math.max(S.surge, A.kick.strength);
  S.surge *= Math.exp(-dt / 0.28);
  var want = V_IDLE + V_BASS * clampN(A.bass.v + S.surge * 0.22);
  if (S.calm) want = Math.min(want, V_IDLE * 2);
  var was = S.speed;
  S.speed += (want - S.speed) * expK(dt, 0.05);
  S.warp = clampN((S.speed - V_IDLE) / V_BASS);
  // The average over the frame, so distance does not depend on the frame rate.
  S.step = (was + S.speed) * 0.5 * dt;
  S.travel += S.step;
  // The shutter opens as we speed up: points when drifting, lines at full bass.
  S.streak = S.speed * (0.022 + 0.13 * Math.pow(S.warp, 0.8));

  S.twinkle += dt * (1.1 + 7 * A.hat.v + 1.5 * A.treb.v);
  S.gas += dt * (0.010 + 0.05 * A.slowMid.v);
  S.weave += dt * (0.10 + 0.22 * A.slowMid.v);
  S.bank += dt * (0.09 + 0.25 * A.slowMid.v);
  S.ping = A.snare.pulse;
  S.swell = A.kick.pulse * (S.calm ? 0.3 : 1);

  for (var i = 0; i < SHELLS; i++) {
    shellAge[i] += dt;
    var t = shellAge[i] / 0.62;
    if (t >= 1.15) { shellR[i] = 0; if (t < 9) shellS[i] = 0; continue; }
    shellR[i] = LIGHT_Z * 1.12 * Math.pow(t, 0.8);
  }
  sinceKick += dt;
  if (A.kick.hit) {
    // Kicks that come fast overlap on screen, so each one adds less light: a run
    // of them glows instead of flickering. At 120 bpm every kick gets its full due.
    var fresh = smooth01(clampN((sinceKick - 0.1) / 0.36));
    sinceKick = 0;
    shellAge[shellNext] = dt; shellR[shellNext] = 0;
    shellS[shellNext] = Math.min(0.88, 0.45 + A.kick.strength * 0.6) * (S.calm ? 0.4 : 1) * (0.15 + 0.85 * fresh);
    shellNext = (shellNext + 1) % SHELLS;
  }
}
function clampN(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }

// ── Shaders ─────────────────────────────────────────────────────────────────
// The one projection everything shares. `bend` curves the road ahead so the
// flow lines arc instead of being ruler-straight; `vp` moves the point we are
// heading for around the tile.
var GLSL_FLIGHT = [
  'uniform vec2 uTan;',       // half-width and half-height of the view at depth 1
  'uniform vec2 uVp;',
  'uniform vec2 uBend;',
  'uniform vec2 uRoll;',      // cos, sin
  'vec2 project(vec3 p){',
  '  vec2 q = p.xy + uBend * p.z * p.z;',
  '  q = vec2(q.x * uRoll.x - q.y * uRoll.y, q.x * uRoll.y + q.y * uRoll.x);',
  '  return q / (p.z * uTan) + uVp;',
  '}',
  'uniform vec4 uShell[' + SHELLS + '];',    // radius, strength, half-thickness
  'uniform vec3 uLight;',
  'float shellAt(vec3 p){',
  '  float s = 0.0, r = length(p - uLight);',
  '  for (int i = 0; i < ' + SHELLS + '; i++){ float x = (r - uShell[i].x) / uShell[i].z; s += uShell[i].y * exp(-x * x); }',
  '  return s;',
  '}',
  ''
].join('\n');

// Shared by stars and suns: where is this star now, and which lap is it on?
var GLSL_STAR_PLACE = [
  'layout(location = 4) in vec4 aA;',    // x, y, z in 0..1, seed
  'layout(location = 5) in vec4 aB;',    // magnitude, colour, phase, rank
  'uniform vec4 uBox;',                  // half-width, half-height, depth, travelled fraction
  'uniform float uLap;',
  'uniform vec3 uCol[6];',
  'uniform sampler2D uGas;',
  'uniform vec2 uRes;',
  'uniform float uUnit;',                // pixels per 1/720 of the tile height
  'uniform float uStreak;',
  'uniform float uTwinkle;',
  'uniform float uShift;',               // treble: blue-shift toward the point of travel
  // A new lap gives the star a new place, so the sky never repeats.
  'vec3 place(){',
  '  float z = aA.z - uBox.w, lap = uLap;',
  '  if (z < 0.0) { z += 1.0; lap += 1.0; }',
  '  vec2 xy = fract(aA.xy + hash22(vec2(mod(lap, 64.0) + 3.0, aA.w * 911.0))) * 2.0 - 1.0;',
  '  return vec3(xy * uBox.xy, max(z, 1e-4) * uBox.z);',
  '}',
  'vec3 starColour(vec2 ndc){',
  '  float k = aB.y * 5.0; int i = int(k);',
  '  vec3 c = mix(uCol[i], uCol[min(i + 1, 5)], smoothstep(0.6, 1.0, fract(k)));',
  '  float centre = exp(-dot(ndc - uVp, ndc - uVp) * 2.2);',
  '  return mix(c, uCol[5], centre * uShift);',
  '}',
  ''
].join('\n');

var VS_STAR = [
  '#version 300 es',
  'precision highp float;',
  'layout(location = 0) in vec3 aPos;',
  GLSL_NOISE, GLSL_FLIGHT, GLSL_STAR_PLACE,
  'uniform vec4 uLook;',      // world radius, brightness, faintest rank shown, longest streak in px
  'out vec2 vP;',             // px along the streak (0 = tail), px across
  'flat out vec2 vS;',        // streak length, radius
  'flat out vec3 vC;',
  'void main(){',
  '  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);',
  '  vec3 p = place();',
  '  float L = uBox.z, near = p.z / L;',
  '  vec2 head = project(p), tail = project(vec3(p.xy, p.z + uStreak));',
  '  if (any(greaterThan(abs(tail), vec2(1.12)))) return;',
  '  vec2 h = head * uRes, t = tail * uRes, d = h - t;',
  '  float len = length(d);',
  '  vec2 dir = len > 1e-3 ? d / len : vec2(1.0, 0.0);',
  '  if (len > uLook.w) { len = uLook.w; t = h - dir * len; }',
  '  float mag = aB.x;',
  '  float flare = shellAt(p);',
  '  float want = uLook.x * (0.55 + 2.6 * mag) / (p.z * uTan.y) * uRes.y * (1.0 + 0.5 * min(flare, 1.5));',
  // Never thinner than a pixel or so: a star that small gets dimmer instead,
  // which is what stops the far field from sparkling as it moves.
  '  float lo = max(0.85, 0.72 * uUnit), r = clamp(want, lo, 2.7 * uUnit);',
  '  float e = min(want / lo, 1.0); e *= e;',
  '  float tw = sin(uTwinkle * (0.7 + 1.6 * fract(aB.z * 7.31)) + aB.z * 6.2832);',
  '  e *= 1.0 + 0.55 * tw * smoothstep(0.12, 0.5, near);',
  '  e *= (0.6 + 6.0 * mag) * uLook.y;',
  '  e *= smoothstep(1.0, 0.78, near) * smoothstep(0.0, 0.035, near);',
  '  e *= smoothstep(aB.w - 0.12, aB.w + 0.02, uLook.z);',
  '  e *= mix(1.0, (2.2 * r) / (2.2 * r + len), 0.62);',
  '  e *= 1.0 + 2.2 * min(flare, 1.2);',
  // Gas in front of a far star dims and reddens it.
  '  float gas = textureLod(uGas, head * 0.5 + 0.5, 0.0).a;',
  '  vec3 through = pow(vec3(gas), vec3(0.7, 0.95, 1.15));',
  '  vec3 c = starColour(head) * mix(vec3(1.0), through, smoothstep(6.0, 110.0, p.z));',
  '  vC = c * e;',
  '  if (max(vC.r, max(vC.g, vC.b)) < 0.004) return;',
  '  float pad = r * 2.3;',
  '  vec2 q = vec2(mix(-pad, len + pad, aPos.x * 0.5 + 0.5), aPos.y * pad);',
  '  vP = q; vS = vec2(len, r);',
  '  gl_Position = vec4((t + dir * q.x + vec2(-dir.y, dir.x) * q.y) / uRes, 0.0, 1.0);',
  '}'
].join('\n');
var FS_STAR = [
  '#version 300 es',
  'precision highp float;',
  'in vec2 vP;',
  'flat in vec2 vS;',
  'flat in vec3 vC;',
  'out vec4 o;',
  'void main(){',
  '  float t = clamp(vP.x / max(vS.x, 1e-3), 0.0, 1.0);',
  '  float s = vS.x > 0.5 ? t : 1.0;',
  '  vec2 d = vec2(vP.x - clamp(vP.x, 0.0, vS.x), vP.y);',
  // The streak tapers and fades toward the tail; the head stays a round point.
  '  float w = vS.y * mix(0.62, 0.78, s);',
  '  float body = exp(-dot(d, d) / (w * w)) * s * sqrt(s);',
  '  vec2 hd = vec2(vP.x - vS.x, vP.y);',
  '  float head = exp(-dot(hd, hd) / (vS.y * vS.y * 0.68));',
  '  float a = max(body, head) + head * 0.35 * smoothstep(1.0, 6.0, vS.x);',
  '  float hot = smoothstep(0.55, 1.0, head) * 0.45;',
  '  float l = max(vC.r, max(vC.g, vC.b));',
  '  o = vec4(mix(vC, vec3(l), hot) * a, 1.0);',
  '}'
].join('\n');

var VS_SUN = [
  '#version 300 es',
  'precision highp float;',
  'layout(location = 0) in vec3 aPos;',
  GLSL_NOISE, GLSL_FLIGHT, GLSL_STAR_PLACE,
  'uniform vec4 uSun;',       // snare ping, brightness, glint clock, unused
  'out vec2 vQ;',
  'flat out vec4 vC;',
  'flat out vec3 vK;',
  'void main(){',
  '  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);',
  '  vec3 p = place();',
  '  float near = p.z / uBox.z;',
  '  vec2 c = project(p);',
  '  float glint = pow(max(0.0, sin(uSun.z * (0.35 + 0.4 * aB.z) + aB.z * 40.0)), 24.0);',
  '  float ping = uSun.x * step(0.35, fract(aB.z * 13.7)) + glint * 0.35;',
  '  float flare = shellAt(p);',
  '  float size = (0.24 + 0.5 * aB.x) / (p.z * uTan.y) * uRes.y;',
  '  float core = clamp(size, 1.4 * uUnit, 6.0 * uUnit);',
  '  float reach = core * (7.0 + 5.0 * aB.x) * (1.0 + 0.9 * ping + 0.35 * min(flare, 1.0));',
  '  reach = min(reach, 190.0 * uUnit);',
  '  if (any(greaterThan(abs(c), vec2(1.0) + reach / uRes))) return;',
  '  float e = min(1.0, size / (1.5 * uUnit)); ',
  '  e *= smoothstep(1.0, 0.7, near) * smoothstep(0.012, 0.09, near);',
  '  float gas = textureLod(uGas, c * 0.5 + 0.5, 0.0).a;',
  '  e *= mix(1.0, gas, smoothstep(10.0, 110.0, p.z));',
  '  e *= uSun.y * (0.8 + 2.4 * aB.x) * (1.0 + 1.4 * ping + 1.1 * min(flare, 1.2));',
  '  vC = vec4(starColour(c) * e, core / reach);',
  '  vK = vec3(ping, aB.z, reach);',
  '  vQ = aPos.xy;',
  '  gl_Position = vec4(c + aPos.xy * reach / uRes, 0.0, 1.0);',
  '}'
].join('\n');
var FS_SUN = [
  '#version 300 es',
  'precision highp float;',
  'in vec2 vQ;',
  'flat in vec4 vC;',
  'flat in vec3 vK;',
  'out vec4 o;',
  'void main(){',
  '  float r = length(vQ); if (r > 1.0) discard;',
  '  float edge = 1.0 - r; edge *= edge;',
  '  float k = r / vC.w;',
  '  float core = 3.4 * exp(-k * k * 1.4);',
  '  float halo = 0.20 / (1.0 + k * k * 0.55);',
  // Four long spikes and four short ones between them, like light through the
  // struts of a telescope.
  '  vec2 a = abs(vQ), b = abs(vec2(vQ.x + vQ.y, vQ.x - vQ.y)) * 0.7071;',
  '  float w = max(vC.w * 0.16, 0.9 / vK.z);',
  '  float s = exp(-a.y / w) * exp(-a.x * 3.4) + exp(-a.x / w) * exp(-a.y * 3.4);',
  '  s += 0.35 * (exp(-b.y / w) * exp(-b.x * 8.0) + exp(-b.x / w) * exp(-b.y * 8.0));',
  '  s *= 0.55 + 1.1 * vK.x;',
  '  float l = max(vC.r, max(vC.g, vC.b));',
  '  vec3 c = mix(vC.rgb, vec3(l), clamp(core * 0.3, 0.0, 0.85));',
  '  o = vec4((c * core + vC.rgb * (halo + s)) * edge, 1.0);',
  '}'
].join('\n');

// The noise volume, baked once: r = cloud shapes, g = fine wisps, b = slow
// colour field, a = dark lanes. It tiles in all three directions.
var VOL = 96;
var FS_BAKE = [
  '#version 300 es',
  'precision highp float;',
  'uniform float uZ;',
  'in vec2 vUv;',
  'out vec4 o;',
  'vec3 h3(vec3 p){ p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.xxy + p.yxx) * p.zyx) * 2.0 - 1.0; }',
  'float gn(vec3 p, float per, float s){',        // gradient noise with period `per`
  '  vec3 i = floor(p), f = fract(p), u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);',
  '  #define G(o) dot(h3(mod(i + o, per) + s), f - o)',
  '  return mix(mix(mix(G(vec3(0,0,0)), G(vec3(1,0,0)), u.x), mix(G(vec3(0,1,0)), G(vec3(1,1,0)), u.x), u.y),',
  '             mix(mix(G(vec3(0,0,1)), G(vec3(1,0,1)), u.x), mix(G(vec3(0,1,1)), G(vec3(1,1,1)), u.x), u.y), u.z);',
  '}',
  'float fb(vec3 p, float per, float s){ float a = 0.5, r = 0.0; for (int i = 0; i < 4; i++){ r += a * gn(p * per, per, s); per *= 2.0; s += 17.0; a *= 0.52; } return r; }',
  'float rd(vec3 p, float per, float s){ float a = 0.5, r = 0.0; for (int i = 0; i < 4; i++){ r += a * (1.0 - abs(gn(p * per, per, s)) * 2.2); per *= 2.0; s += 23.0; a *= 0.5; } return r; }',
  'void main(){',
  '  vec3 p = vec3(vUv, uZ);',
  '  vec3 w = vec3(gn(p * 3.0, 3.0, 5.0), gn(p * 3.0, 3.0, 61.0), gn(p * 3.0, 3.0, 97.0));',
  '  vec3 q = p + w * 0.16;',
  '  float a = fb(q, 3.0, 11.0) * 1.25 + 0.5;',
  '  float b = rd(q + w.zxy * 0.05, 4.0, 131.0);',
  '  float c = gn(p * 2.0, 2.0, 211.0) * 0.95 + 0.5;',
  '  float d = rd(p + w.yzx * 0.12, 3.0, 307.0);',
  '  o = clamp(vec4(a, b, c, d), 0.0, 1.0);',
  '}'
].join('\n');

// The gas itself. Steps grow with distance (each about 1.2x further than the
// last), so near and far clouds get the same care.
var FS_GAS = [
  '#version 300 es',
  'precision highp float;',
  'precision highp sampler3D;',
  GLSL_FLIGHT,
  'uniform sampler3D uVol;',
  'uniform sampler2D uSpec;',
  'uniform vec3 uOff0;',      // how far each octave of the volume has slid
  'uniform vec3 uOff1;',
  'uniform vec3 uOff2;',
  'uniform vec3 uG0;', 'uniform vec3 uG1;', 'uniform vec3 uG2;', 'uniform vec3 uGCore;', 'uniform vec3 uGShell;', 'uniform vec3 uSky;',
  'uniform vec4 uGlow;',      // gas brightness, core brightness, spectrum amount, thickness
  'uniform int uSteps;',
  'in vec2 vUv;',
  'out vec4 o;',
  'const mat3 R1 = mat3(0.36, 0.48, -0.8, -0.8, 0.6, 0.0, 0.48, 0.64, 0.6);',
  'const float P0 = 1.0 / 150.0, P1 = 1.0 / 43.0, P2 = 1.0 / 14.0;',
  'vec4 vol0(vec3 p){ return textureLod(uVol, p * P0 + uOff0, 0.0); }',
  'float dens(vec3 p, vec4 a, float lod){',
  '  float b = textureLod(uVol, R1 * p * P1 + uOff1, lod).g;',
  // Close to us those wisps are bigger than the view: fold in a finer octave.
  '  float k = 1.0 - smoothstep(24.0, 80.0, p.z);',
  '  if (k > 0.0) b += (textureLod(uVol, R1 * (R1 * p) * P2 + uOff2, 0.0).g - 0.55) * 0.55 * k;',
  '  float d = smoothstep(0.60, 1.02, a.r + (b - 0.60) * 0.75);',
  '  return d * d * 2.6 + 0.035 * smoothstep(0.45, 0.8, a.r);',
  '}',
  'void main(){',
  '  vec2 ndc = (vUv * 2.0 - 1.0 - uVp) * uTan;',
  '  vec2 q = vec2(ndc.x * uRoll.x + ndc.y * uRoll.y, -ndc.x * uRoll.y + ndc.y * uRoll.x);',
  '  float slant = length(vec3(q, 1.0));',
  '  ivec2 ip = ivec2(gl_FragCoord.xy) & 3;',
  '  int m = ip.x ^ ip.y;',
  '  float jit = (float(((m & 1) << 3) | ((ip.y & 1) << 2) | (m & 2) | ((ip.y & 2) >> 1)) + 0.5) / 16.0;',
  '  const float N = 5.0, F = 215.0;',
  '  float n = float(uSteps), ratio = pow(F / N, 1.0 / n);',
  '  float z = N * pow(ratio, jit - 0.5), T = 1.0;',
  '  vec3 c = vec3(0.0);',
  '  for (int i = 0; i < 26; i++){',
  '    if (i >= uSteps || T < 0.03) break;',
  '    vec3 p = vec3(q * z - uBend * z * z, z);',
  '    float dz = z * (ratio - 1.0) * slant;',
  '    vec4 a = vol0(p);',
  '    float d = dens(p, a, 0.0);',
  '    d *= smoothstep(4.0, 26.0, z) * smoothstep(215.0, 150.0, z);',
  '    if (d > 0.004) {',
  '      vec3 l = uLight - p; float dl = length(l); l /= dl;',
  // The light has blown a hollow around itself, and nothing behind it matters.
  '      float r2 = dot(p.xy - uLight.xy, p.xy - uLight.xy) / (z * z);',
  '      d *= smoothstep(16.0, 52.0, dl) * mix(1.0, smoothstep(0.0, 0.035, r2), smoothstep(30.0, 75.0, z));',
       // One look toward the light: how much thinner is the gas that way?
  '      vec4 a2 = vol0(p + l * 9.0);',
  '      float lit = clamp(0.34 + (a.r - a2.r) * 5.0, 0.02, 1.6);',
  '      float fall = 1.0 / (1.0 + dl * dl * 0.0011);',
  '      float x = clamp(log(z / N) / log(F / N), 0.0, 1.0);',
  '      float sp = texture(uSpec, vec2(0.03 + 0.85 * x, 0.5)).r;',
  '      vec3 tint = mix(uG0, uG1, smoothstep(0.32, 0.62, a.b));',
  '      tint = mix(tint, uG2, smoothstep(0.55, 0.85, a.a));',
  '      vec3 e = tint * uGlow.x * (0.25 + uGlow.z * sp) * (0.15 + lit);',
  '      e += mix(tint, uGCore, 0.38) * uGlow.y * lit * lit * fall;',
  '      float ab = 1.0 - exp(-d * dz * uGlow.w);',
  '      c += T * ab * e;',
  '      T *= 1.0 - ab;',
  '    }',
  '    z *= ratio;',
  '  }',
  // The sky behind it all, and the light we are flying toward.
  '  float sky = textureLod(uVol, vec3(q * 0.21 + 0.3, 0.37), 0.0).r;',
  '  c += T * (uSky * (0.25 + 1.5 * sky * sky) );',
  // Shells of light, found exactly: where does this line of sight cross each
  // sphere? Gas glows where the front is passing through it.
  '  vec3 rd = normalize(vec3(q, 1.0));',
  '  vec3 lp = vec3(uLight.xy + uBend * LZ * LZ, LZ);',
  '  for (int i = 0; i < ' + SHELLS + '; i++){',
  '    if (uShell[i].y < 0.01) continue;',
  '    float R = uShell[i].x, b = dot(rd, lp), h = R * R - (dot(lp, lp) - b * b);',
  '    float feather = h / (R * 9.0 + 1.0);',
  '    if (feather < -1.0) continue;',
  '    float sh = sqrt(max(h, 0.0));',
  '    float limb = min(R / (sh + R * 0.10 + 1.0), 7.0) * smoothstep(-1.0, 1.0, feather);',
  // Seen edge-on it is a bright rim; face-on it is almost clear. So the kick is a
  // line that sweeps outward, never a sheet of light over the whole view.
  '    limb *= mix(0.10, 1.0, smoothstep(1.3, 4.5, limb));',
  '    float fe = feather - 0.15, rim = exp(-fe * fe * (fe > 0.0 ? 1.1 : 9.0));',
  '    float s0 = b - sh; if (s0 < 2.0) continue;',
  '    vec3 p = rd * s0; p.xy -= uBend * p.z * p.z;',
  '    vec4 a = vol0(p);',
  // The rim is torn: strong where it crosses gas, a faint thread in the clear.
  '    float d = dens(p, a, 0.0), torn = smoothstep(0.42, 0.85, a.g) * smoothstep(0.30, 0.62, a.r);',
  '    c += mix(1.0, T, 0.6) * uGShell * uShell[i].y * (limb * (0.012 + 0.30 * min(d, 1.2)) + rim * (0.03 + 0.34 * torn + 1.25 * min(d, 0.8)) * (1.0 - 0.8 * smoothstep(48.0, 95.0, R))) * smoothstep(2.0, 24.0, s0);',
  '  }',
  '  o = vec4(c, T);',
  '}'
].join('\n').replace(/\bLZ\b/g, LIGHT_Z.toFixed(1));

// The march is dithered with a 4x4 pattern; averaging exactly 4x4 texels
// removes the pattern. The second use (uRay.w = 0) smooths the upscale.
var FS_LAY = [
  '#version 300 es',
  'precision highp float;',
  'uniform sampler2D uTex;',
  'uniform vec2 uTexel;',
  'uniform vec4 uLp;',        // where the light is on the tile, aspect, tightness
  'uniform vec4 uRay;',
  'uniform vec3 uHaze;',
  'uniform vec2 uLp2;',       // 1 / (short side)^2, how small the disc is
  'in vec2 vUv;',
  'out vec4 o;',
  'void main(){',
  '  vec4 a = uTexel.xyxy * vec4(-0.5, -0.5, 1.5, 1.5);',
  '  if (uRay.w <= 0.0) a = uTexel.xyxy * vec4(-0.8, -0.8, 0.8, 0.8);',
  '  o = 0.25 * (texture(uTex, vUv + a.xy) + texture(uTex, vUv + a.zy) + texture(uTex, vUv + a.xw) + texture(uTex, vUv + a.zw));',
  '  if (uRay.w <= 0.0) return;',
  // Shafts of light: walk toward the source and count how much of the way is
  // clear. Gaps in the cloud in front of it become beams.
  '  vec2 st = (uLp.xy - vUv) / 16.0 * 0.92;',
  '  float sum = 0.0, wt = 1.0;',
  '  for (int i = 0; i < 16; i++){',
  '    vec2 uv = vUv + st * (float(i) + 0.5);',
  '    vec2 q = (uv - uLp.xy) * vec2(uLp.z, 1.0);',
  '    float t = max(0.0, texture(uTex, uv).a - 0.15) * 1.18;',
  '    sum += t * t * exp(-dot(q, q) * uLp.w) ;',
  '  }',
  '  vec2 q = (vUv - uLp.xy) * vec2(uLp.z, 1.0);',
  '  float g = dot(q, q) * uLp2.x;',
  '  o.rgb += uHaze * uRay.w * sum / 16.0 * 0.24 * exp(-g * 3.5);',
  // The source itself: a small hot disc with a wide soft glow.
  '  float clear = o.a * o.a;',
  '  o.rgb += uRay.rgb * uRay.w * clear * (11.0 / pow(1.0 + g * uLp2.y * 0.8, 2.6) + 0.30 * exp(-g * 300.0)) + uHaze * uRay.w * clear * 0.10 / (1.0 + g * 90.0);',
  '}'
].join('\n');

// ── GPU objects ─────────────────────────────────────────────────────────────
var G = null, glFailed = false, builtGen = -1;
var gov = govNew({ budgetMs: 8 });
var POST = { exposure: 1, bloom: 0.8, threshold: 0.85, knee: 0.6, radius: 1, vignette: 0.5, grain: 0.035, aberration: 0, saturation: 1.06, time: 0 };

function starData(n, magPow) {
  var d = new Float32Array(n * 8);
  for (var i = 0; i < n; i++) {
    var k = i * 8;
    d[k] = Math.random(); d[k + 1] = Math.random(); d[k + 2] = Math.random(); d[k + 3] = Math.random();
    d[k + 4] = Math.pow(Math.random(), magPow);      // many faint, few bright
    d[k + 5] = Math.random() * 0.999; d[k + 6] = Math.random(); d[k + 7] = Math.random();
  }
  return d;
}
var STAR_LAYOUT = [[4, 4], [5, 4]];

function bakeVolume() {
  var t = gl.createTexture(), fb = gl.createFramebuffer(), p = glProgram(GLSL_FULLSCREEN_VS, FS_BAKE, 'gas volume');
  gl.bindTexture(gl.TEXTURE_3D, t);
  gl.texStorage3D(gl.TEXTURE_3D, 1, gl.RGBA8, VOL, VOL, VOL);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.REPEAT);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.viewport(0, 0, VOL, VOL);
  gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);
  gl.useProgram(p.prog);
  for (var z = 0; z < VOL; z++) {
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, t, 0, z);
    gl.uniform1f(p.u.uZ, (z + 0.5) / VOL);
    glDrawFullscreen();
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.deleteFramebuffer(fb);
  gl.deleteProgram(p.prog);
  return t;
}

function buildGL() {
  postInit({ samples: 0, levels: 6, depth: false });
  var quad = { pos: new Float32Array([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0]), idx: new Uint16Array([0, 1, 2, 2, 1, 3]) };
  var data = starData(STARS, 7), buf = gl.createBuffer(), layers = [];
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  for (var i = 0; i < LAYERS.length; i++) {
    var m = glMesh(quad);
    glInstances(m, buf, STAR_LAYOUT, 8, LAYERS[i].first);
    layers.push(m);
  }
  var suns = glMesh(quad);
  glInstances(suns, starData(SUNS, 2.4), STAR_LAYOUT, 8);
  return {
    star: glProgram(VS_STAR, FS_STAR, 'stars'), sun: glProgram(VS_SUN, FS_SUN, 'suns'),
    gas: glProgram(GLSL_FULLSCREEN_VS, FS_GAS, 'gas'), lay: glProgram(GLSL_FULLSCREEN_VS, FS_LAY, 'lay'),
    layers: layers, suns: suns, vol: bakeVolume(), gasRaw: rtNew({ hdr: true }), gasRT: rtNew({ hdr: true })
  };
}

// ── Colours ─────────────────────────────────────────────────────────────────
// Stars: a ramp from one accent through white to the other. Gas: the palette,
// calmed down. Rebuilt only when the album changes.
var starCol = new Float32Array(18), gas0 = new Float32Array(3), gas1 = new Float32Array(3), gas2 = new Float32Array(3);
var gasCore = new Float32Array(3), gasShell = new Float32Array(3), gasRay = new Float32Array(3), gasHaze = new Float32Array(3), skyCol = new Float32Array(3), cTmp = new Float32Array(3);
function norm(o, a, to) {          // same hue, chosen brightness
  var m = Math.max(a[0], a[1], a[2], 1e-3), k = to / m;
  o[0] = a[0] * k; o[1] = a[1] * k; o[2] = a[2] * k;
  return o;
}
function putStar(i, a, white, k) {
  norm(cTmp, a, 1); colMix(cTmp, cTmp, colWhite, white);
  starCol[i * 3] = cTmp[0] * k; starCol[i * 3 + 1] = cTmp[1] * k; starCol[i * 3 + 2] = cTmp[2] * k;
}
function colours(theme) {
  colTheme(theme);
  if (!colT.changed) return;
  putStar(0, colT.accent, 0.12, 1); putStar(1, colT.accent, 0.5, 1); putStar(2, colWhite, 1, 1);
  putStar(3, colT.accent2, 0.5, 1); putStar(4, colT.accent2, 0.12, 1); putStar(5, colT.highlight, 0.72, 1.1);
  norm(gas0, colT.main, 1); colSat(gas0, gas0, 1.35);
  norm(gas1, colT.contrast, 1); colSat(gas1, gas1, 1.35);
  norm(gas2, colT.support, 0.75); colMix(gas2, gas2, colT.accent2, 0.3);
  norm(gasCore, colT.highlight, 1); colSat(gasCore, gasCore, 1.3); colMix(gasCore, gasCore, colWhite, 0.12);
  colMix(gasRay, colT.accent, colT.highlight, 0.5); norm(gasRay, gasRay, 1); colMix(gasRay, gasRay, colWhite, 0.2);
  norm(gasHaze, colT.accent, 1); colMix(gasHaze, gasHaze, colWhite, 0.06);
  norm(gasShell, colT.accent, 1); colMix(gasShell, gasShell, colWhite, 0.18);
  norm(skyCol, colT.main, 0.012); colMix(skyCol, skyCol, colT.bg, 0.5);
}

// ── Drawing ─────────────────────────────────────────────────────────────────
var shellU = new Float32Array(SHELLS * 4), lightU = new Float32Array([0, 0, LIGHT_Z]);
var view = { tx: 1, ty: 1 };
function fract(x) { return x - Math.floor(x); }

function setView(aspect) {
  // The view is set on the short side, and opens up with speed.
  var open = 1 + (S.calm ? 0.05 : 0.36) * S.warp;
  view.ty = Math.max(0.50, 0.40 / aspect) * open;
  view.tx = view.ty * aspect;
  var wide = clampN((aspect - 1.4) / 1.4), amp = 0.55 + 0.45 * clampN(A.slowMid.v * 2.2);
  S.vpx = (0.20 + 0.14 * wide) * amp * (Math.sin(S.weave) * 0.75 + Math.sin(S.weave * 0.47 + 1.9) * 0.35);
  S.vpy = (0.20 - 0.08 * wide) * amp * Math.sin(S.weave * 0.71 + 0.8);
  // The ring covers more of a square tile than of a strip. This keeps a kick from
  // adding more than a quarter to the average brightness of either (measured).
  S.share = 0.74 + 0.26 * wide;
  S.roll = S.calm ? 0 : (0.17 - 0.05 * wide) * Math.sin(S.bank);
  S.bendx = -0.00085 * Math.cos(S.weave) * amp;
  S.bendy = -0.00045 * Math.cos(S.weave * 0.71 + 0.8) * amp;
}
function flightUniforms(u) {
  gl.uniform2f(u.uTan, view.tx, view.ty);
  gl.uniform2f(u.uVp, S.vpx, S.vpy);
  gl.uniform2f(u.uBend, S.bendx, S.bendy);
  gl.uniform2f(u.uRoll, Math.cos(S.roll), Math.sin(S.roll));
  gl.uniform4fv(u.uShell, shellU);
  gl.uniform3fv(u.uLight, lightU);
}
function placeUniforms(u, L, w, h, unit) {
  // The box has to cover the view at its far end, tilted and off-centre.
  var c = Math.cos(S.roll), s = Math.abs(Math.sin(S.roll)), f = 1 / (1 + (S.calm ? 0.05 : 0.36) * S.warp) * 1.36;
  var bx = Math.abs(S.bendx) * L * L, by = Math.abs(S.bendy) * L * L;
  // A bent road leaves the far end of the deepest box; that is fine, it is faded there.
  bx = Math.min(bx, L * 0.25); by = Math.min(by, L * 0.15);
  gl.uniform4f(u.uBox, L * f * (view.tx * c + view.ty * s) * 1.2 + bx, L * f * (view.ty * c + view.tx * s) * 1.12 + by, L, fract(S.travel / L));
  gl.uniform1f(u.uLap, Math.floor(S.travel / L) % 64);
  gl.uniform3fv(u.uCol, starCol);
  gl.uniform1i(u.uGas, 0);
  gl.uniform2f(u.uRes, w * 0.5, h * 0.5);
  gl.uniform1f(u.uUnit, unit);
  gl.uniform1f(u.uStreak, S.streak);
  gl.uniform1f(u.uTwinkle, S.twinkle % 6283.1853);
  gl.uniform1f(u.uShift, clampN(A.treb.v * 1.3) * 0.75);
}

function drawGL(f, dt) {
  if (builtGen !== glGen) {
    try { G = buildGL(); builtGen = glGen; colT.k0 = ''; }
    catch (e) { if (gl.isContextLost()) return; glFailed = true; console.error('starfield: ' + (e && e.message)); return; }
  }
  colours(f.theme);
  govBegin(gov);
  var q = gov.level, sc = Math.min(1, 1440 / glH) * gov.scale, i;
  var w = Math.max(1, Math.round(glW * sc)), h = Math.max(1, Math.round(glH * sc));
  postResize(w, h);
  setView(w / h);
  for (i = 0; i < SHELLS; i++) {
    shellU[i * 4] = shellR[i];
    shellU[i * 4 + 1] = shellS[i] * S.share * smooth01(clampN(shellAge[i] / 0.06)) * (1 - smooth01(clampN((shellAge[i] - 0.26) / 0.32)));
    shellU[i * 4 + 2] = 5 + shellR[i] * 0.05;
  }
  audTexUpdate(f);
  var lvl = A.level.v, idle = A.idle.v;

  // Gas, small.
  var gs = Q_GAS[q] * Math.min(1, 1300 / h);
  if (h < 420) gs = Math.min(0.6, gs * 1.5);
  rtResize(G.gasRaw, Math.ceil(w * gs), Math.ceil(h * gs));
  rtResize(G.gasRT, G.gasRaw.w, G.gasRaw.h);
  rtBind(G.gasRaw);
  gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.depthMask(false);
  gl.useProgram(G.gas.prog);
  var u = G.gas.u, z0 = S.travel / 150, z1 = S.travel / 43, z2 = S.travel / 14;
  flightUniforms(u);
  gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, audTex.spec);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_3D, G.vol);
  gl.uniform1i(u.uVol, 0); gl.uniform1i(u.uSpec, 1);
  gl.uniform3f(u.uOff0, fract(0.21 + S.gas * 0.31), fract(0.4 + S.gas * 0.17), fract(z0));
  // The second octave is turned, so its offset is the turned travel direction.
  gl.uniform3f(u.uOff1, fract(0.48 * z1 + S.gas), fract(0.64 * z1 - S.gas * 0.7), fract(0.6 * z1));
  gl.uniform3f(u.uOff2, fract(-0.0512 * z2 - S.gas * 1.3), fract(0.9984 * z2), fract(-0.024 * z2 + S.gas));
  gl.uniform3fv(u.uG0, gas0); gl.uniform3fv(u.uG1, gas1); gl.uniform3fv(u.uG2, gas2);
  gl.uniform3fv(u.uGCore, gasCore); gl.uniform3fv(u.uGShell, gasShell); gl.uniform3fv(u.uSky, skyCol);
  gl.uniform4f(u.uGlow, 0.055 + 0.035 * lvl, 0.7 + 0.75 * lvl + 0.16 * S.share * S.swell, 0.4 + 1.6 * lvl, 0.075);
  gl.uniform1i(u.uSteps, Q_STEPS[q]);
  glDrawFullscreen();

  rtBind(G.gasRT);
  glBindTex(0, G.gasRaw.tex);
  gl.useProgram(G.lay.prog);
  gl.uniform1i(G.lay.u.uTex, 0);
  gl.uniform2f(G.lay.u.uTexel, 1 / G.gasRaw.w, 1 / G.gasRaw.h);
  // The same projection as the shaders, for the one point that matters.
  var qx = S.bendx * LIGHT_Z / view.tx, qy = S.bendy * LIGHT_Z / view.ty, cr = Math.cos(S.roll), sr = Math.sin(S.roll);
  var ax = view.tx / view.ty;
  gl.uniform4f(G.lay.u.uLp, 0.5 + 0.5 * (S.vpx + qx * cr - qy * sr / ax), 0.5 + 0.5 * (S.vpy + qx * sr * ax + qy * cr), w / h, w < h ? 30 : 16);
  gl.uniform3fv(G.lay.u.uHaze, gasHaze);
  gl.uniform2f(G.lay.u.uLp2, w < h ? (h / w) * (h / w) : 1, 9000 - 6200 * clampN(lvl * 1.1 + 0.75 * S.share * S.swell));
  gl.uniform4f(G.lay.u.uRay, gasRay[0], gasRay[1], gasRay[2], 0.38 + 0.8 * lvl + 0.16 * S.share * S.swell);
  glDrawFullscreen();

  // Lay the gas down, then everything else adds light on top.
  postBegin();
  glBindTex(0, G.gasRT.tex);
  gl.uniform4f(G.lay.u.uRay, 0, 0, 0, 0);
  glDrawFullscreen();

  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
  var unit = h / 720, small = clampN(0.5 + w * h / 700000), lift = Math.max(1, Math.min(3, 420 / h)), shown = 0.62 + 0.55 * lvl;
  // Reduced motion: no streak longer than 6 CSS pixels, whatever the display scale
  // or the resolution we are really drawing at.
  var longest = S.calm ? CALM_STREAK * w / Math.max(1, f.size.width) : 1e4;
  if (w < h) unit = Math.max(unit * 0.8, w / 720);
  if (h < 500) unit = Math.max(unit, Math.min(1, h / 420));
  gl.useProgram(G.star.prog);
  u = G.star.u;
  flightUniforms(u);
  for (i = 0; i < LAYERS.length; i++) {
    var ly = LAYERS[i];
    placeUniforms(u, ly.L, w, h, unit);
    gl.uniform4f(u.uLook, ly.r * ly.L, ly.b * (0.95 + 0.35 * lvl) * lift, shown, longest);
    glDraw(G.layers[i], Math.round(ly.n * Q_STARS[q] * small));
  }
  if (h > 150) {
    // The suns leave streaks like any star, then get their glare on top.
    placeUniforms(u, SUN_L, w, h, unit);
    gl.uniform4f(u.uLook, 0.0011 * SUN_L, 0.55, 2, longest);
    glDraw(G.suns, SUNS);
    gl.useProgram(G.sun.prog);
    u = G.sun.u;
    flightUniforms(u);
    placeUniforms(u, SUN_L, w, h, unit);
    gl.uniform4f(u.uSun, S.calm ? S.ping * 0.4 : S.ping, 0.85 + 0.3 * lvl, S.T % 6283.1853, 0);
    glDraw(G.suns, SUNS);
  }
  POST.time = S.T % 100;
  POST.aberration = S.calm ? 0 : 0.002 + 0.009 * S.warp + 0.006 * clampN(A.treb.v);
  POST.exposure = 1.05 + 0.1 * idle;
  postEnd(POST);
  govEnd(gov, dt);
}

// ── Canvas 2D fallback ──────────────────────────────────────────────────────
// The same flight with 600 stars. Places come from a hash of the star and its
// lap (not Math.random), so the picture is the same at any frame rate.
var FN = 600, fx = new Float32Array(FN), fy = new Float32Array(FN), fz = new Float32Array(FN), fsz = new Float32Array(FN), fcol = new Uint8Array(FN), flap = new Uint16Array(FN);
var NO_THEME = {};
function fhash(n) { var s = Math.sin(n * 127.1 + 11.7) * 43758.5453; return s - Math.floor(s); }
function fplace(i) { var l = flap[i]; fx[i] = fhash(i * 2.13 + l * 57.31) * 2 - 1; fy[i] = fhash(i * 3.71 + l * 91.17 + 5.3) * 2 - 1; }
for (var fi = 0; fi < FN; fi++) {
  fz[fi] = Math.random();
  fsz[fi] = fi % 14 === 0 ? 3.4 : fi % 4 === 0 ? 2.1 : 1.2;
  fcol[fi] = fi % 5 === 0 ? 2 : fi % 2;
  fplace(fi);
}
// Colours are whole strings made once per album; brightness is globalAlpha, so
// the star loop builds no strings.
var fbInk = ['rgb(124,140,220)', 'rgb(220,124,140)', 'rgb(240,244,255)'], fbGlowG = [null, null, null];
var fbK0 = '', fbK1 = '', fbRgb = [0, 0, 0];
function fbTheme(ctx, th) {
  if (fbGlowG[0] && th.accent === fbK0 && th.accent2 === fbK1) return;
  fbK0 = th.accent; fbK1 = th.accent2;
  for (var i = 0; i < 3; i++) {
    if (i < 2 && colHex(i ? fbK1 : fbK0, fbRgb)) {
      for (var j = 0; j < 3; j++) fbRgb[j] = Math.round(255 * Math.pow(Math.min(1, fbRgb[j]), 1 / 2.2));
      fbInk[i] = 'rgb(' + fbRgb[0] + ',' + fbRgb[1] + ',' + fbRgb[2] + ')';
    }
    // A glow of radius 1 at the origin: fbGlow() moves and scales it.
    var rgb = fbInk[i].slice(4, -1), g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    g.addColorStop(0, 'rgba(' + rgb + ',1)');
    g.addColorStop(0.2, 'rgba(' + rgb + ',0.7)');
    g.addColorStop(0.45, 'rgba(' + rgb + ',0.3)');
    g.addColorStop(0.72, 'rgba(' + rgb + ',0.07)');
    g.addColorStop(1, 'rgba(' + rgb + ',0)');
    fbGlowG[i] = g;
  }
}
function fbGlow(ctx, x, y, r, which, a) {
  ctx.save();
  ctx.translate(x, y); ctx.scale(r, r);
  ctx.globalAlpha = a;
  ctx.fillStyle = fbGlowG[which];
  ctx.fillRect(-1, -1, 2, 2);
  ctx.restore();
}
function draw2d(f, dt) {
  var ctx = fallbackCtx(f); if (!ctx) return;
  var w = f.size.width, h = f.size.height; if (!(w > 0 && h > 0)) return;
  var i;
  fbTheme(ctx, f.theme || NO_THEME);
  setView(w / h);
  var cx = w * (0.5 + S.vpx * 0.5), cy = h * (0.5 - S.vpy * 0.5), big = Math.max(w, h), lvl = A.level.v;
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = 'rgb(5,6,10)';
  ctx.fillRect(0, 0, w, h);
  ctx.globalCompositeOperation = 'lighter';
  fbGlow(ctx, w * (0.24 + 0.05 * Math.sin(S.gas * 3)), h * 0.7, big * 0.5, 0, 0.12 + 0.12 * lvl);
  fbGlow(ctx, w * (0.78 + 0.05 * Math.cos(S.gas * 2.3)), h * 0.3, big * 0.45, 1, 0.11 + 0.12 * lvl);
  fbGlow(ctx, cx, cy, big * 0.2, 0, 0.12 + 0.22 * lvl);
  // The star we are heading for.
  var sun = Math.min(w, h) * (0.085 + 0.05 * lvl + 0.02 * S.swell);
  fbGlow(ctx, cx, cy, sun, 0, 0.85);
  fbGlow(ctx, cx, cy, sun * 0.45, 2, 1);

  // The original's speed: 0.005 of the depth per 1/60 s, plus bass.
  var go = S.step / V_IDLE * 0.3 * 0.5, tail = S.streak / V_IDLE * 0.3 * 0.55, unit = Math.max(0.8, Math.min(2.2, h / 420));
  ctx.lineCap = 'round';
  for (i = 0; i < FN; i++) {
    fz[i] -= go;
    while (fz[i] <= 0) { fz[i] += 1; flap[i] = (flap[i] + 1) % 997; fplace(i); }
    var z = fz[i] + 0.012, near = 1 - fz[i];
    var x = fx[i] / z * w * 0.42 + cx, y = fy[i] / z * h * 0.42 + cy;
    var ink = fbInk[fcol[i]];
    var hit = 0;
    for (var s = 0; s < SHELLS; s++) {
      if (shellAge[s] > 0.6) continue;
      var dd = (fz[i] - (1 - shellAge[s] / 0.55)) * 7;
      hit += shellS[s] * Math.exp(-dd * dd);
    }
    var al = Math.min(1, near * 1.15 + 0.22 + hit * 0.4), sz = Math.max(0.9, fsz[i] * unit * (0.35 + near * 1.1) * (1 + hit * 0.22));
    if (x > -60 && x < w + 60 && y > -60 && y < h + 60) {
      var tz = z + tail, tx = fx[i] / tz * w * 0.42 + cx - x, ty = fy[i] / tz * h * 0.42 + cy - y;
      if (S.calm) {
        var tl = Math.sqrt(tx * tx + ty * ty);
        if (tl > CALM_STREAK) { tx *= CALM_STREAK / tl; ty *= CALM_STREAK / tl; }
      }
      ctx.globalAlpha = al * 0.6;
      ctx.strokeStyle = ink;
      ctx.lineWidth = sz * 0.6;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + tx, y + ty);
      ctx.stroke();
    }
    ctx.globalAlpha = al;
    ctx.fillStyle = ink;
    ctx.fillRect(x - sz / 2, y - sz / 2, sz, sz);
  }
  // The kick, as a ring of light racing outward.
  for (i = 0; i < SHELLS; i++) {
    var t = shellAge[i] / 0.55;
    if (t >= 1 || shellS[i] <= 0) continue;
    // Several widths laid over each other make a soft edge.
    ctx.strokeStyle = fbInk[0];
    ctx.globalAlpha = (w < h ? 0.028 : 0.042) * S.share * shellS[i] * (1 - t) * Math.min(1, t * 6);
    for (var k = 1; k <= 5; k++) {
      ctx.lineWidth = (1 + 11 * t) * k * unit;
      ctx.beginPath();
      ctx.arc(cx, cy, 2 + big * 0.62 * t * t, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
}

viz.on('frame', function (f) {
  if (!f || !f.size) return;
  var dt = f.dt; if (!(dt > 0)) dt = 0.016; else if (dt > 0.25) dt = 0.25;
  stepAudio(f, dt);
  if (gl && !glFailed) { if (glFrame()) drawGL(f, dt); if (!glFailed) return; }
  draw2d(f, dt);
});
