// Loudness console 2.0 - the meter bridge of a mastering desk behind dark glass.
//
// Everything drawn as data IS data. Two channel meters (a wide RMS column and a
// thin PEAK column each), a peak-hold line with its value, clip lamps, five
// seconds of level history on the very same decibel scale, a correlation needle
// with a fading memory of where it has been, and four exact numbers.
//
// Deliberately labelled RMS, not LUFS: these are plain RMS windows with no
// K-weighting and no gating, so calling them LUFS would be wrong.
//
// Reads f.waveformL / f.waveformR (0.8.4). A mono source has left === right, so
// both meters track together and correlation reads 1.00. That is correct for
// mono, not a fault.
//
// Layout of this file: kit blocks (see docs/viz-kit), then the measurement (one
// allocation-free pass, shared by both renderers), the layout (also shared),
// the WebGL2 renderer, the Canvas 2D fallback, and the frame callback.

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


// ---------------------------------------------------------------------------
// Measurement. The arithmetic here is the instrument: change it with care.
// ---------------------------------------------------------------------------
var CENTER = 128;
var SCALE = 1 / 127;
var HIST = 160;                       // samples of history ...
var TICK = 1 / 30;                    // ... one every 1/30 s: 5.3 s across
var DB_MARKS = [0, -3, -6, -12, -18, -24, -36, -48, -60];
var CLIP_DB = -0.1, CLIP_HOLD = 2;

function db(v) { return 20 * Math.log10(Math.max(v, 1e-6)); }
/** dBFS -> 0..1 over a 60 dB window: the meters, the scale and the chart all use it. */
function norm(d) { return Math.max(0, Math.min(1, (d + 60) / 60)); }

var M = {
  ok: false, rmsL: 0, rmsR: 0, rmsM: 0, pkL: 0, pkR: 0, peak: 0, corr: 1,
  holdL: 0, holdR: 0, clipL: 0, clipR: 0,
  acc: 0, ticks: 0, peakMax: 0, kick: 0, snare: 0, hat: 0,
  // What the numbers show: a snapshot taken 15 times a second, so they can be read.
  shown: 1, sPeak: -120, sRms: -120, sCrest: 0, sCorr: 1, sHoldL: -120, sHoldR: -120
};
// Row 0: rms, peak, kick, snare. Row 1: hat. Column HIST is "right now".
var hist = new Float32Array((HIST + 1) * 4 * 2);
var ROW1 = (HIST + 1) * 4;
var TRAIL = 128, trail = new Float32Array(TRAIL);
var kick = beatNew(0.28), snare = beatNew(0.28), hat = beatNew(0.16, 0.07);
var envLo = envNew(0.03, 0.22), envMid = envNew(0.04, 0.26), envHi = envNew(0.02, 0.2);
var envLevel = envNew(0.12, 0.7), glowL = envNew(0.03, 0.28), glowR = envNew(0.03, 0.28);
var idle = idleNew();
var T = 0, sheen = 0.2, thump = 0;

function measure(L, R) {
  var n = Math.min(L.length, R.length);
  var sumL = 0, sumR = 0, sumM = 0, pkL = 0, pkR = 0, dot = 0;
  for (var i = 0; i < n; i++) {
    var l = (L[i] - CENTER) * SCALE;
    var r = (R[i] - CENTER) * SCALE;
    var m = (l + r) * 0.5;
    sumL += l * l; sumR += r * r; sumM += m * m; dot += l * r;
    if (l > pkL) pkL = l; else if (-l > pkL) pkL = -l;
    if (r > pkR) pkR = r; else if (-r > pkR) pkR = -r;
  }
  var denom = Math.sqrt(sumL * sumR);
  M.rmsL = Math.sqrt(sumL / n); M.rmsR = Math.sqrt(sumR / n); M.rmsM = Math.sqrt(sumM / n);
  M.corr = denom > 1e-9 ? Math.max(-1, Math.min(1, dot / denom)) : 1;
  M.pkL = pkL; M.pkR = pkR; M.peak = Math.max(pkL, pkR);
}

function step(f, dt) {
  var on = f.onset || {}, bands = f.bands || {}, i;
  // Degrades gracefully: with no stereo arrays the mono waveform feeds both
  // sides, which is exactly what a mono source looks like.
  var L = f.waveformL || f.waveform, R = f.waveformR || f.waveform;
  M.ok = !!(L && R && L.length && R.length);
  T += dt;
  if (!f.reducedMotion) sheen = (sheen + dt / 19) % 1;
  if (!M.ok) return;
  measure(L, R);

  // Peak-hold falls slowly so a transient stays readable.
  M.holdL = Math.max(M.holdL - dt * 0.35, M.pkL);
  M.holdR = Math.max(M.holdR - dt * 0.35, M.pkR);
  M.clipL = db(M.pkL) >= CLIP_DB ? CLIP_HOLD : Math.max(0, M.clipL - dt);
  M.clipR = db(M.pkR) >= CLIP_DB ? CLIP_HOLD : Math.max(0, M.clipR - dt);

  if (beatStep(kick, on.kick || 0, dt, 0.22)) M.kick = kick.strength;
  if (beatStep(snare, on.snare || 0, dt, 0.2)) M.snare = snare.strength;
  if (beatStep(hat, on.hat || 0, dt, 0.12)) M.hat = hat.strength;
  thump = kick.pulse * (f.reducedMotion ? 0.3 : 1);
  envStep(envLo, bands.bass || 0, dt); envStep(envMid, bands.mid || 0, dt); envStep(envHi, bands.treble || 0, dt);
  envStep(envLevel, f.level || 0, dt); idleStep(idle, f.level || 0, dt);
  var nl = norm(db(M.rmsL)), nr = norm(db(M.rmsR)), nm = norm(db(M.rmsM)), np = norm(db(M.peak));
  envStep(glowL, nl, dt); envStep(glowR, nr, dt);
  audSpectrum(f, dt, 0.03, 0.25);

  // History: one sample per tick. Peaks are the highest since the last tick, so none is missed.
  if (np > M.peakMax) M.peakMax = np;
  M.acc += dt;
  if (M.acc >= TICK) {
    var steps = Math.min(HIST, Math.floor(M.acc / TICK + 1e-6));
    M.acc = Math.max(0, M.acc - steps * TICK) % TICK;
    for (i = 0; i < steps; i++) {
      hist.copyWithin(0, 4, HIST * 4);
      hist.copyWithin(ROW1, ROW1 + 4, ROW1 + HIST * 4);
      var at = (HIST - 1) * 4, last = i === steps - 1;
      hist[at] = nm; hist[at + 1] = M.peakMax;
      hist[at + 2] = last ? M.kick : 0; hist[at + 3] = last ? M.snare : 0;
      hist[ROW1 + at] = last ? M.hat : 0;
    }
    M.ticks = (M.ticks + steps) % 7200;
    M.kick = M.snare = M.hat = 0;
    M.peakMax = np;
  }
  hist[HIST * 4] = nm; hist[HIST * 4 + 1] = np;

  // The needle's memory: time spent at each position, fading over about 5 s.
  var keep = Math.exp(-dt / 1.7);
  for (i = 0; i < TRAIL; i++) trail[i] *= keep;
  var b = (M.corr * 0.5 + 0.5) * (TRAIL - 1), bi = Math.min(TRAIL - 2, b | 0), bf = b - bi;
  trail[bi] += dt * (1 - bf); trail[bi + 1] += dt * bf;

  // ... and at once when a peak jumps well above what is showing.
  M.shown += dt;
  if (M.shown >= 1 / 15 || db(M.peak) > M.sPeak + 3) {
    M.shown = M.shown >= 1 / 15 ? M.shown % (1 / 15) : 0;
    M.sPeak = db(M.peak); M.sRms = db(M.rmsM); M.sCrest = M.sPeak - M.sRms; M.sCorr = M.corr;
    M.sHoldL = db(M.holdL); M.sHoldR = db(M.holdR);
  }
  if (M.holdL === M.pkL) M.sHoldL = db(M.holdL);
  if (M.holdR === M.pkR) M.sHoldR = db(M.holdR);
}

// ---------------------------------------------------------------------------
// Layout, in target pixels, y down. `s` is target pixels per CSS pixel.
// ---------------------------------------------------------------------------
var Y = {
  w: 0, h: 0, s: 0, u: 1, small: false, tall: false, desk: 0, horizon: 0,
  mx: 0, rmsW: 0, pkW: 0, gap: 0, chGap: 0, top: 0, bot: 0, mEnd: 0, scaleX: 0,
  chart: false, cx: 0, cw: 0, ctop: 0, cbot: 0, cScale: false, lane: 0, corrY: 0, corrH: 0,
  bands: false, bx: 0, bw: 0, bgap: 0,
  nx: 0, ny: 0, nw: 0, nh: 0, cols: 1, num: 0, unit: 0,
  p: new Float32Array(20), pn: 0
};
function panel(x, y, w, h) { var i = Y.pn++ * 4; Y.p[i] = x; Y.p[i + 1] = y; Y.p[i + 2] = w; Y.p[i + 3] = h; }
function layout(w, h, s) {
  if (Y.w === w && Y.h === h && Y.s === s) return false;
  var R = Math.round;
  Y.w = w; Y.h = h; Y.s = s; Y.pn = 0;
  var tall = Y.tall = w < h * 1.05;
  var small = Y.small = w / s < 520 || h / s < 215;
  var u = tall ? Math.min(h / 720, w / 540) : Math.min(h / 380, w / 900);
  u = Y.u = Math.max(u, (small ? 0.72 : 0.85) * s);
  var m = R(Math.min(12 * u, h * 0.05)), g = R(8 * u), pad = R(12 * u);
  Y.desk = small ? 0 : R(h * (tall ? 0.09 : 0.125));
  Y.horizon = h - Y.desk;
  var y0 = m, y1 = Y.horizon - (small ? m : R(7 * u));
  var headH = R((small ? 17 : 23) * u), foot = R(Math.max((small ? 17 : 42) * u, 20 * s));
  Y.lane = R((small ? 8 : 17) * u);
  Y.bands = !small;
  Y.gap = Math.max(1, R(3 * u)); Y.chGap = R(9 * u);
  var scaleW = R(27 * u), blockEnd = tall ? R(y0 + (y1 - y0) * 0.53) : y1;
  Y.top = y0 + headH + Y.lane;
  Y.bot = blockEnd - (tall && !small ? R(26 * u) : foot);

  // Meters.
  Y.rmsW = R(Math.max((small ? 15 : 24) * u, Math.min(w * (tall ? 0.085 : 0.036), 58 * u)));
  Y.pkW = Math.max(3, R(Y.rmsW * 0.27));
  Y.mx = m + pad;
  Y.mEnd = Y.mx + 2 * (Y.rmsW + Y.gap + Y.pkW) + Y.chGap;
  Y.scaleX = Y.mEnd + R(5 * u);
  var x = Y.scaleX + scaleW;

  // Numbers, from the right.
  var nw = tall ? 0 : R(Math.min((small ? 96 : 150) * u, w * 0.34)), nx = w - m - nw;
  Y.bw = R(9 * u); Y.bgap = R(14 * u);
  var bandsW = Y.bands ? 3 * Y.bw + 2 * Y.bgap + 2 * pad : 0;
  if (tall) {
    var mp = x + R(3 * u) - m;
    panel(m, y0, mp, blockEnd - y0);
    var tx = m + mp + g;
    if (Y.bands) { Y.bx = tx + pad; panel(tx, y0, bandsW, blockEnd - y0); tx += bandsW + g; }
    nx = tx; nw = w - m - nx;
    Y.nx = nx; Y.ny = y0; Y.nw = nw; Y.nh = blockEnd - y0;
    panel(nx, y0, nw, Y.nh);
    var cy = blockEnd + g;
    Y.chart = y1 - cy > 70 * u; Y.cScale = true;
    Y.cx = m + pad; Y.cw = w - 2 * m - pad - scaleW - R(5 * u);
    Y.ctop = cy + headH + Y.lane; Y.cbot = y1 - foot;
    if (Y.chart) panel(m, cy, w - 2 * m, y1 - cy);
  } else {
    var cEnd = nx - g - (Y.bands ? bandsW + g : 0);
    Y.nx = nx; Y.ny = y0; Y.nw = nw; Y.nh = y1 - y0;
    Y.cx = x; Y.cw = cEnd - x - (small ? R(6 * u) : pad);
    Y.chart = Y.cw > 60 * u; Y.cScale = false;
    Y.ctop = Y.top; Y.cbot = Y.bot;
    // Meters and chart share one sheet, because they share one scale.
    panel(m, y0, (Y.chart ? cEnd : x) - m, y1 - y0);
    if (Y.bands) { Y.bx = nx - g - bandsW + pad; panel(nx - g - bandsW, y0, bandsW, y1 - y0); }
    if (!Y.chart) { Y.nx = nx = x + g; Y.nw = nw = w - m - nx; }
    panel(nx, y0, nw, y1 - y0);
  }
  Y.corrH = Math.max(3, R((small ? 0 : 8) * u));
  Y.corrY = Y.cbot + R(17 * u);
  Y.cols = Y.nh / u < 118 && Y.nw / u > 170 ? 2 : 1;
  var rowH = Y.nh / (4 / Y.cols), colW = Y.nw / Y.cols;
  // Bahnschrift digits advance about 0.54 em: "-60.0 dB" must fit a column.
  Y.num = Math.max(8, R(Math.min(rowH * 0.56, (colW - 1.7 * pad) / 3.12, 64 * u)));
  Y.unit = Math.max(7, R(Math.max(9 * u, Y.num * 0.3)));
  return true;
}
function chX(ch) { return Y.mx + ch * (Y.rmsW + Y.gap + Y.pkW + Y.chGap); }

// ---------------------------------------------------------------------------
// Colours beyond the kit's: a bar colour that is never too dark to read, and
// one semantic warning colour that can never disappear into the theme.
// ---------------------------------------------------------------------------
var cBar = new Float32Array(3), cPeak = new Float32Array(3), cWarn = new Float32Array(3), cBand = new Float32Array(3);
var C_LABEL = [0.21, 0.21, 0.225], C_DIM = [0.11, 0.11, 0.118], C_VALUE = [0.76, 0.76, 0.78];
function toS(c) { return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055; }
function colours(theme) {
  colTheme(theme);
  if (!colT.changed) return false;
  cBar.set(colT.accent); colLift(cBar, 0.3); colSat(cBar, cBar, 1.12);
  cBand.set(colT.accent2); colLift(cBand, 0.24); colSat(cBand, cBand, 1.12);
  cPeak.set(colT.highlight); colLift(cPeak, 0.5);
  var r = toS(cBar[0]), g = toS(cBar[1]), b = toS(cBar[2]);
  var hi = Math.max(r, g, b), lo = Math.min(r, g, b), d = hi - lo, hue = 0;
  if (d > 1e-4) hue = hi === r ? ((g - b) / d) * 60 : hi === g ? 120 + ((b - r) / d) * 60 : 240 + ((r - g) / d) * 60;
  if (hue < 0) hue += 360;
  if (d > 0.12 && (hue < 25 || hue > 335)) { cWarn[0] = 1.15; cWarn[1] = 1.08; cWarn[2] = 1; }   // white-hot
  else { cWarn[0] = 1; cWarn[1] = 0.135; cWarn[2] = 0.11; }
  return true;
}

// ---------------------------------------------------------------------------
// WebGL2 renderer. Four passes into one HDR target (glass, fixed parts, chart,
// live parts), then bloom, then a final pass that adds the desk reflection.
// ---------------------------------------------------------------------------
var GLSL_COMMON = [
  'precision highp float;',
  'uniform vec2 uRes;',
  'uniform float uU;',              // layout unit in pixels
  'uniform vec4 uBar[2];',          // each channel's lit column: x, top, bottom, strength
  'uniform vec3 uBarCol, uWarn, uPeak;',
  'float hash21(vec2 p){ vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }',
  'float rr(vec2 p, vec2 b, float r){ vec2 q = abs(p) - b + r; return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r; }',
  // Light the lit columns throw across the glass: distance to a glowing segment.
  'vec3 spill(vec2 p, float R){',
  '  float s = 0.0;',
  '  for (int i = 0; i < 2; i++) {',
  '    vec2 q = p - vec2(uBar[i].x, clamp(p.y, uBar[i].y, uBar[i].z));',
  '    s += uBar[i].w * R * R / (R * R + dot(q, q));',
  '  }',
  '  return uBarCol * s;',
  '}',
  ''
].join('\n');

var FS_GLASS = [
  '#version 300 es',
  GLSL_COMMON,
  'uniform vec3 uBg, uAccent2;',
  'uniform vec4 uS;',               // horizon, backlight, idle breath, unused
  'in vec2 vUv;',
  'out vec4 o;',
  'void main(){',
  '  vec2 p = vec2(vUv.x, 1.0 - vUv.y) * uRes;',
  '  float t = p.y / uRes.y;',
  // The chassis: dark anodised metal, brushed sideways, lit from above.
  '  float row = floor(p.y);',
  '  float fine = hash21(vec2(floor((p.x + 97.0 * hash21(vec2(row, 3.0)) * uU) / (38.0 * uU)), row));',
  '  float wide = hash21(vec2(floor((p.x + 311.0 * hash21(vec2(row, 9.0)) * uU) / (160.0 * uU)), row + 0.5));',
  '  float brush = 0.62 + 0.42 * fine + 0.34 * wide;',
  '  float sky = exp(-pow((vUv.x - 0.36) * 1.9, 2.0)) * 0.6 + exp(-pow((vUv.x - 0.93) * 4.0, 2.0)) * 0.35;',
  '  vec3 metal = vec3(0.0125) + uBg * 0.9;',
  '  vec3 c = metal * (0.45 + 1.25 * exp(-t * 2.2)) * (0.55 + sky) * brush;',
  '  c += mix(uBarCol, uAccent2, smoothstep(0.1, 0.95, vUv.x)) * (0.003 + 0.012 * uS.y + 0.004 * uS.z) * brush;',
  '  c += spill(p, 34.0 * uU) * 0.045 * brush;',
  '  if (p.y > uS.x) c *= 0.34;',
  '  o = vec4(c, 1.0);',
  '}'
].join('\n');

// One instanced quad draws every flat part. Kinds:
//   0 text  1 rounded rect  2 sheet of glass  3 light column  4 lamp with halo
//   5 correlation track  6 event marker (0 diamond, 1 blade, 2 dot)
var VS_PART = [
  '#version 300 es',
  'precision highp float;',
  'layout(location = 0) in vec4 aRect;',
  'layout(location = 1) in vec4 aCol;',
  'layout(location = 2) in vec4 aPar;',
  'layout(location = 3) in vec4 aUv;',
  'layout(location = 4) in vec2 aKind;',   // kind, margin in px
  'uniform vec2 uRes;',
  'out vec2 vP; out vec2 vT; out vec2 vW;',
  'flat out vec2 vS; flat out vec4 vC; flat out vec4 vA; flat out int vK;',
  'void main(){',
  '  vec2 c = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));',
  '  vP = c * aRect.zw + (c * 2.0 - 1.0) * aKind.y;',
  '  vW = aRect.xy + vP;',
  '  vT = mix(aUv.xy, aUv.zw, c);',
  '  vS = aRect.zw; vC = aCol; vA = aPar; vK = int(aKind.x + 0.5);',
  '  vec2 n = vW / uRes * 2.0 - 1.0;',
  '  gl_Position = vec4(n.x, -n.y, 0.0, 1.0);',
  '}'
].join('\n');

var FS_PART = [
  '#version 300 es',
  GLSL_COMMON,
  'uniform sampler2D uAtlas, uTrail;',
  'in vec2 vP; in vec2 vT; in vec2 vW;',
  'flat in vec2 vS; flat in vec4 vC; flat in vec4 vA; flat in int vK;',
  'out vec4 o;',
  'float cov(float d){ return clamp(0.5 - d, 0.0, 1.0); }',
  'void main(){',
  '  vec2 q = vP - vS * 0.5, b = vS * 0.5;',
  '  if (vK == 0) {',
  '    float a = texture(uAtlas, vT).a * vC.a;',
  '    o = vec4(vC.rgb * a, a);',
  '  } else if (vK == 1) {',
  '    float a = cov(rr(q, b, vA.x)) * vC.a;',
  '    o = vec4(vC.rgb * a, a * vA.y);',
  '  } else if (vK == 2) {',
  // A window cut into the chassis: a chamfer all round (the lower one catches
  // the room light, each side catches the columns), then dark glass set deep.
  '    float d = rr(q, b, vA.x), a = cov(d);',
  '    float cw = 2.6 * uU, up = 1.0 - vP.y / vS.y;',
  '    float ex = 0.75; vec2 n = vec2(rr(q + vec2(ex, 0.0), b, vA.x) - rr(q - vec2(ex, 0.0), b, vA.x), rr(q + vec2(0.0, ex), b, vA.x) - rr(q - vec2(0.0, ex), b, vA.x));',
  '    n = -n / max(length(n), 1e-4);',                    // chamfer faces inward
  '    vec3 lit = spill(vW, 62.0 * uU);',
  '    vec2 toL = vec2(uBar[1].x, 0.5 * (uBar[1].y + uBar[1].z)) - vW; toL /= max(length(toL), 1.0);',
  '    vec3 bevel = vec3(0.030) * smoothstep(0.25, -1.0, n.y) + vec3(0.0015) + lit * (0.05 + 0.26 * max(0.0, dot(n, toL)));',
  '    float rim = clamp(1.0 - abs(d + cw) / 0.8, 0.0, 1.0);',
  '    bevel += rim * vec3(0.03) * smoothstep(0.6, -1.0, n.y);',
  '    vec3 glass = vC.rgb * (0.30 + 0.5 * up * up) + lit * 0.012;',
  '    glass *= 1.0 - 0.6 * exp((d + cw) / (5.0 * uU)) * smoothstep(-0.2, 1.0, n.y);',  // the top edge shades it
  '    glass += lit * 0.03 * exp((d + cw) / (4.0 * uU));',
  // A window-shaped highlight leaning across the upper right of each pane.
  '    float lean = vP.x - vS.x + vS.y * 0.55 * up;',
  '    glass += vec3(0.0032) * up * smoothstep(-1.0, 1.0, lean / uU) * smoothstep(0.0, 0.5, up);',
  '    vec3 c = mix(glass, bevel, clamp(d + cw + 0.5, 0.0, 1.0));',
  '    o = vec4(c * a, a);',
  '  } else if (vK == 3) {',
  // A light column. vA = level, afterglow, top of the scale is a warning zone, dB per segment.
  '    float d = rr(q, b, 2.5 * uU), a = cov(d);',
  '    float up = vS.y - vP.y, ny = up / vS.y;',
  '    float inner = min(uU * 2.0, vS.x * 0.14);',
  '    float x = q.x / (b.x - inner);',
  '    float body = 1.0 - smoothstep(1.0 - 1.4 / b.x, 1.0, abs(x));',
  '    float pitch = vS.y * vA.w / 60.0, sy = fract(up / pitch);',
  '    float gapPx = max(1.0, 0.9 * uU);',
  '    float seg = smoothstep(0.0, 1.0, min(sy, 1.0 - sy) * pitch - gapPx * 0.5 + 0.5);',
  '    float dome = sqrt(max(0.0, 1.0 - x * x));',
  '    vec3 col = mix(vC.rgb, uWarn, vA.z * smoothstep(0.80, 1.0, ny));',
  '    float lit = clamp(vA.x * vS.y - up + 0.5, 0.0, 1.0);',
  '    float ghost = (1.0 - lit) * clamp(vA.y * vS.y - up + 0.5, 0.0, 1.0);',
  '    float under = max(0.0, vA.x - ny) * vS.y;',
  '    float edgeGlow = exp(-under / (13.0 * uU));',
  '    float bevel = smoothstep(0.55, 0.98, sy) - 0.6 * smoothstep(0.4, 0.02, sy);',
  // Unlit: smoked glass prisms with a reflection down the left shoulder.
  '    float shoulder = exp(-pow((x + 0.52) * 5.0, 2.0));',
  '    vec3 off = vec3(0.0035) + col * 0.012 * dome;',
  '    off += (vec3(0.013) + col * 0.030) * (0.5 + 0.5 * bevel) * dome * seg;',
  '    off += vec3(0.014) * shoulder * seg;',
  '    vec3 glass = off + col * ghost * (0.09 + 0.05 * dome) * seg;',
  // Lit from behind: bright core, softer shoulders, brightest right under the reading.
  '    float energy = (0.26 + 0.44 * ny / max(vA.x, 0.05) + 0.95 * edgeGlow) * (0.26 + 0.74 * dome);',
  '    vec3 on = col * energy * (0.9 + 0.28 * bevel) + vec3(1.0) * pow(dome, 6.0) * edgeGlow * 0.18 + vec3(0.07) * shoulder;',
  '    vec3 c = mix(glass, on * mix(0.2, 1.0, seg), lit);',
  '    c = mix(vec3(0.0012), c, body);',
  // The slot is cut into the panel: shadow at the top, a lit lower lip.
  '    c *= 1.0 - 0.75 * exp(-vP.y / (4.0 * uU)) * (1.0 - lit);',
  '    c += (cov(abs(d + 0.6) - 0.3)) * (vec3(0.03) * smoothstep(0.3, 1.0, vP.y / vS.y) + col * 0.05);',
  '    o = vec4(c * a, a);',
  '  } else if (vK == 4) {',
  // vA = how lit, halo reach in px, corner radius, face darkness when off
  '    float d = rr(q, b, vA.z), a = cov(d);',
  '    float dome = 1.0 - 0.55 * pow(abs(q.y / b.y), 2.0);',
  '    vec3 c = vC.rgb * (0.03 * vA.w + vA.x * 2.6 * dome) + vec3(0.012) * vA.w * smoothstep(0.2, -1.0, q.y / b.y);',
  '    float halo = vA.x * exp(-max(d, 0.0) / vA.y * 3.2) * (1.0 - smoothstep(vA.y * 0.6, vA.y, d));',
  '    o = vec4(c * a + vC.rgb * halo * 0.22 * (1.0 - a), a);',
  '  } else if (vK == 5) {',
  '    float d = rr(q, b, b.y), a = cov(d), x = vP.x / vS.x;',
  '    float n = texture(uTrail, vec2(x * 0.9921875 + 0.00390625, 0.5)).r;',
  '    float t = 1.0 - exp(-n * 7.0);',
  '    float neg = smoothstep(0.5, 0.0, x);',
  '    vec3 col = mix(vC.rgb, uWarn, smoothstep(0.52, 0.47, x));',
  '    vec3 c = vec3(0.003) + col * (0.010 + 0.05 * abs(x - 0.5)) + col * t * 0.62 * (1.0 - 0.45 * pow(q.y / b.y, 2.0));',
  '    c *= 1.0 - 0.6 * exp(-vP.y / (2.0 * uU));',
  '    c += cov(abs(d + 0.6) - 0.3) * (vec3(0.03) * vP.y / vS.y + col * 0.05);',
  '    o = vec4(c * a, a);',
  '  } else {',
  '    float r = vS.x * 0.5, d;',
  '    if (vA.x < 0.5) d = (abs(q.x) + abs(q.y) - r) * 0.7071;',
  '    else if (vA.x < 1.5) d = rr(q, vec2(max(0.8, r * 0.26), r), 0.5);',
  '    else d = length(q) - r * 0.45;',
  '    float a = cov(d) * vC.a;',
  '    o = vec4(vC.rgb * a, a);',
  '  }',
  '}'
].join('\n');

var FS_CHART = [
  '#version 300 es',
  GLSL_COMMON,
  'uniform highp sampler2D uHist;',
  'uniform sampler2D uSpec;',
  'uniform vec3 uBand, uContrast;',
  'uniform vec4 uC;',               // lane height, chart height, tick fraction, tick count
  'uniform vec4 uK;',               // silhouette on, live glow, unused, unused
  'in vec2 vP; in vec2 vW;',
  'flat in vec2 vS;',
  'out vec4 o;',
  'const float N = ' + (HIST - 1) + '.0;',
  'float seg(vec2 p, vec2 a, vec2 b){ vec2 d = b - a, e = p - a; return length(e - d * clamp(dot(e, d) / max(dot(d, d), 1e-5), 0.0, 1.0)); }',
  'float hair(float d, float w){ return clamp(0.5 + w * 0.5 - abs(d), 0.0, 1.0); }',
  'float grid(float y, float n, float w){ return hair(y - (1.0 - n) * uC.y, w); }',
  'void main(){',
  '  float W = vS.x, H = uC.y, stp = W / N;',
  '  vec2 p = vec2(vP.x, vP.y - uC.x);',          // y = 0 is 0 dB, y = H is -60 dB
  '  float age = (W - p.x) / stp;',               // in ticks
  '  float fi = N + uC.z - age;',
  '  int i0 = int(floor(min(fi, N)));',
  '  float dR = 1e4, dP = 1e4, vR = 0.0, vK = 0.0, ev = 0.0; vec3 evc = vec3(0.0);',
  '  vec4 a = texelFetch(uHist, ivec2(clamp(i0 - 4, 0, ' + HIST + '), 0), 0);',
  '  float ax = W - (N - float(i0 - 4) + uC.z) * stp, laneY = -uC.x * 0.5;',
  '  for (int k = -3; k <= 4; k++) {',
  '    int i = i0 + k;',
  '    if (i > ' + HIST + ') break;',
  '    if (i < 0) continue;',
  '    vec4 b = texelFetch(uHist, ivec2(i, 0), 0);',
  '    float bx = i == ' + HIST + ' ? W : W - (N - float(i) + uC.z) * stp;',
  '    dR = min(dR, seg(p, vec2(ax, (1.0 - a.x) * H), vec2(bx, (1.0 - b.x) * H)));',
  '    dP = min(dP, seg(p, vec2(ax, (1.0 - a.y) * H), vec2(bx, (1.0 - b.y) * H)));',
  '    if (k == 1) { float t = clamp((p.x - ax) / max(bx - ax, 1e-4), 0.0, 1.0); vR = mix(a.x, b.x, t); vK = mix(a.y, b.y, t); }',
  '    if (p.y < 0.0 && i < ' + HIST + ') {',
  '      vec2 e = vec2(p.x - bx, p.y - laneY);',
  '      if (b.z > 0.0) { float m = clamp(0.5 - (abs(e.x) + abs(e.y) - uU * (3.2 + 2.0 * b.z)) * 0.7071, 0.0, 1.0); evc = mix(evc, uBarCol * 1.7, m); ev = max(ev, m); }',
  '      if (b.w > 0.0) { float m = clamp(0.5 - rr(e, vec2(max(0.8, uU), uU * (3.5 + 2.5 * b.w)), 0.5), 0.0, 1.0); evc = mix(evc, uPeak * 1.5, m); ev = max(ev, m); }',
  '      float ht = texelFetch(uHist, ivec2(i, 1), 0).x;',
  '      if (ht > 0.0) { float m = clamp(0.5 - (length(e) - uU * 1.35), 0.0, 1.0); evc = mix(evc, uBand * 1.6, m * (1.0 - ev)); ev = max(ev, m); }',
  '    }',
  '    a = b; ax = bx;',
  '  }',
  '  float old = clamp(age / N, 0.0, 1.0), fresh = 1.0 - 0.55 * old;',
  '  float fade = smoothstep(0.0, 26.0 * uU, p.x);',
  '  vec3 c = vec3(0.0); float al = 0.0;',
  '  if (p.y >= -1.0) {',
  '    float ny = 1.0 - p.y / H;',
  // The well the trace lives in.
  '    al = 0.8; c = vec3(0.0012) + uBarCol * 0.004 * (1.0 - ny);',
  '    c += uWarn * 0.010 * smoothstep(0.82, 1.0, ny);',
  '    float g = grid(p.y, 1.0, 1.0) * 1.8 + grid(p.y, 0.95, 1.0) * 0.6 + grid(p.y, 0.9, 1.0) * 0.8 + grid(p.y, 0.8, 1.0) + grid(p.y, 0.7, 1.0) * 0.8',
  '      + grid(p.y, 0.6, 1.0) + grid(p.y, 0.4, 1.0) + grid(p.y, 0.2, 1.0) + hair(p.y - H + 0.5, 1.0) * 1.8;',
  '    float sec = age / 30.0; g += hair((fract(sec + 0.5) - 0.5) * 30.0 * stp, 1.0) * 0.7 * step(0.5, sec);',
  '    c += vec3(0.013) * g + uBarCol * 0.007 * g;',
  '    if (uK.x > 0.5) {',
  '      float bx2 = p.x / W * 63.0, bi = floor(bx2), bf = bx2 - bi; bf = bf * bf * (3.0 - 2.0 * bf);',
  '      float s = texture(uSpec, vec2((bi + bf + 0.5) / 64.0, 0.5)).r * 0.72;',
  '      c += uContrast * (0.013 * smoothstep(-0.004, 0.004, s - ny) * (0.15 + 0.85 * ny / max(s, 0.02)) + 0.022 * smoothstep(1.6, 0.4, abs(s - ny) * H));',
  '    }',
  // Between the two traces is the crest: how far peaks stand above the average.
  '    float below = clamp((vR - ny) * H + 0.5, 0.0, 1.0), crest = (1.0 - below) * clamp((vK - ny) * H + 0.5, 0.0, 1.0);',
  '    float hs = 6.0 * uU, hx = p.x + p.y + (uC.z + uC.w) * stp;',
  '    float hatch = clamp(0.5 + 0.4 * uU - abs((fract(hx / hs) - 0.5) * hs) * 0.7071, 0.0, 1.0);',
  '    c += uPeak * crest * fresh * (0.012 + 0.05 * hatch);',
  '    float depth = max(0.0, vR - ny);',
  '    vec3 zone = mix(uBarCol, uWarn, 0.85 * smoothstep(0.80, 1.0, ny));',
  '    c += zone * below * fresh * (0.030 + 0.26 * exp(-depth * 7.5));',
  '    float lw = 0.75 * uU;',
  '    float ln = clamp(lw + 0.5 - dR, 0.0, 1.0);',
  '    c += uPeak * clamp(0.3 * uU + 0.5 - dP, 0.0, 1.0) * 0.42 * fresh;',
  '    c += zone * exp(-dR / (3.6 * uU)) * 0.30 * fresh;',
  '    c = mix(c, zone * 1.55 * fresh + vec3(0.25) * fresh, ln);',
  '    c += uBarCol * exp(-(W - p.x) / (16.0 * uU)) * 0.07 * uK.y;',
  '    c *= mix(0.25, 1.0, fade);',
  '    al = mix(0.3, al, fade);',
  '  } else {',
  '    c = evc * ev * fresh * fade; al = ev * fade;',
  '    c += vec3(0.016) * hair(p.y - laneY, 1.0) * (1.0 - ev) * fade;',
  '  }',
  '  o = vec4(c, al);',
  '}'
].join('\n');

// The kit's final pass with two additions: the panel's reflection in the desk
// it stands on, and one slow sheen crossing the glass.
GLSL_POST_FINAL = [
  '#version 300 es',
  'precision highp float;',
  'uniform sampler2D uScene, uBloom;',
  'uniform vec4 uA;',        // exposure, bloom, vignette, grain
  'uniform vec4 uB;',        // time, -, saturation, -
  'uniform vec4 uD;',        // horizon (0..1 from the bottom), thump, sheen position, sheen strength
  'uniform vec2 uPx;',
  'uniform vec3 uTint;',
  'in vec2 vUv;',
  'out vec4 o;',
  'vec3 tonemap(vec3 x){ return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }',
  'float hash(vec2 p){ vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }',
  'void main(){',
  '  vec2 q = vUv - 0.5;',
  '  vec3 c = texture(uScene, vUv).rgb + texture(uBloom, vUv).rgb * uA.y;',
  '  float asp = uPx.y / uPx.x;',
  '  if (vUv.y < uD.x) {',
  '    float k = uD.x - vUv.y, t = k / uD.x;',
  // The desk is brushed: the reflection smears sideways a little and downward more.
  '    float br = hash(vec2(floor(gl_FragCoord.x / 2.0), floor(gl_FragCoord.y))) - 0.5;',
  '    vec2 m = vec2(vUv.x + br * uPx.x * 3.0 * t, uD.x + k * 1.9 + br * uPx.y * 1.2 * t);',
  '    vec2 r = uPx * (0.8 + 8.0 * t) * max(1.0, 1.0 / (uPx.y * 900.0));',
  '    vec3 s = texture(uScene, m).rgb * 0.28;',
  '    s += (texture(uScene, m + vec2(r.x, 0.0)).rgb + texture(uScene, m - vec2(r.x, 0.0)).rgb) * 0.14;',
  '    s += (texture(uScene, m + vec2(0.0, r.y * 1.8)).rgb + texture(uScene, m - vec2(0.0, r.y * 1.8)).rgb) * 0.14;',
  '    s += (texture(uScene, m + r).rgb + texture(uScene, m - r).rgb) * 0.08;',
  '    vec3 bl = texture(uBloom, m).rgb;',
  '    float fr = pow(1.0 - t, 1.6);',
  '    c += (s * 0.46 * fr + bl * uA.y * (0.55 + 0.5 * uD.y) * (0.35 + 0.65 * fr)) * (0.9 + 0.35 * br) * (1.0 + 0.55 * uD.y);',
  // The polished lower edge of the glass.
  '    c += (vec3(0.02) + texture(uBloom, vec2(vUv.x, uD.x + 12.0 * uPx.y)).rgb * 0.8) * exp(-k / (uPx.y * 1.1));',
  '  } else {',
  '    float d = (vUv.x + (vUv.y - uD.x) * asp * 0.55) / (1.0 + asp * 0.55);',
  '    float w = d - uD.z * 1.6 + 0.3;',
  '    float band = exp(-w * w * 260.0) + 0.5 * exp(-(w - 0.10) * (w - 0.10) * 1800.0);',
  '    c += (uTint * 0.6 + 0.4) * band * uD.w;',
  '  }',
  '  c *= uA.x;',
  '  c *= 1.0 - uA.z * smoothstep(0.1, 1.0, dot(q, q) * 2.0);',
  '  c = tonemap(c);',
  '  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));',
  '  c = mix(vec3(l), c, uB.z);',
  '  c = pow(max(c, 0.0), vec3(1.0 / 2.2));',
  '  float n = hash(gl_FragCoord.xy + fract(uB.x * 7.31) * vec2(113.0, 71.0)) - 0.5;',
  '  c += n * (uA.w * (1.0 - 0.6 * l) + 1.5 / 255.0);',
  '  o = vec4(c, 1.0);',
  '}'
].join('\n');

// --- Text: every word and digit is drawn once per size into an atlas, at the
// exact pixel size it is shown at, then placed on whole pixels. No strings are
// built per frame.
var FONT = '"Bahnschrift", "DIN Alternate", "Roboto Condensed", "Segoe UI", system-ui, sans-serif';
var WORDS = ['L', 'R', 'dB', 'RMS + PEAK', 'LEVEL \u00b7 5s', 'KICK', 'SNARE', 'HAT', 'LO', 'MID', 'HI', 'PEAK', 'RMS', 'CREST', 'CORR', 'CLIP', '\u22121', '+1', 'CORRELATION', 'waiting for audio'];
var DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '\u2212', '\u221e'];
var DOT = 10, MINUS = 11, INF = 12;
var A = { cv: null, tex: null, gen: -1, w: 1024, h: 64, word: {}, mark: {}, big: [], tiny: [], unit: null };
function buildAtlas() {
  var u = Y.u, i, cv = A.cv || (A.cv = document.createElement('canvas'));
  var c = cv.getContext('2d'), x = 1, y = 1, rowH = 0, jobs = [];
  function want(font, size, str, track, put) {
    c.font = font; c.letterSpacing = track + 'px';
    var adv = c.measureText(str).width, w = Math.ceil(adv) + 6, h = Math.ceil(size * 1.32) + 4;
    if (x + w + 1 > A.w) { x = 1; y += rowH + 1; rowH = 0; }
    var g = { x: x, y: y, w: w, h: h, adv: adv - track, asc: Math.round(size) + 2, str: str, font: font, track: track };
    x += w + 1; if (h > rowH) rowH = h;
    jobs.push(g); put(g);
  }
  var ls = Math.max(8 * Y.s, 9.5 * u), ms = Math.max(8 * Y.s, 9.5 * u), ts = Math.max(8 * Y.s, 10 * u);
  A.w = Math.min(4096, Math.max(512, Math.ceil(Y.num * 9)));
  A.ls = ls; A.ms = ms;
  WORDS.forEach(function (s) { want('600 ' + ls + 'px ' + FONT, ls, s, ls * 0.09, function (g) { A.word[s] = g; }); });
  DB_MARKS.forEach(function (d) { want('400 ' + ms + 'px ' + FONT, ms, d === 0 ? '0' : '\u2212' + (-d), 0, function (g) { A.mark[d] = g; }); });
  for (i = 0; i < DIGITS.length; i++) {
    (function (k) {
      want('400 ' + Y.num + 'px ' + FONT, Y.num, DIGITS[k], 0, function (g) { A.big[k] = g; });
      want('600 ' + ts + 'px ' + FONT, ts, DIGITS[k], 0, function (g) { A.tiny[k] = g; });
    })(i);
  }
  want('400 ' + Y.unit + 'px ' + FONT, Y.unit, 'dB', 0, function (g) { A.unit = g; });
  A.h = y + rowH + 1;
  cv.width = A.w; cv.height = A.h;
  c.fillStyle = '#fff'; c.textBaseline = 'alphabetic'; c.textAlign = 'left';
  for (i = 0; i < jobs.length; i++) {
    var j = jobs[i];
    c.font = j.font; c.letterSpacing = j.track + 'px';
    c.fillText(j.str, j.x + 3, j.y + j.asc);
  }
  if (A.gen !== glGen) { A.tex = gl.createTexture(); A.gen = glGen; }
  gl.bindTexture(gl.TEXTURE_2D, A.tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cv);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
}

// --- Batches of parts.
var STRIDE = 18, MAXP = 256;
function batchNew() {
  var b = { d: new Float32Array(MAXP * STRIDE), n: 0, buf: gl.createBuffer(), vao: gl.createVertexArray() };
  gl.bindVertexArray(b.vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, b.buf);
  gl.bufferData(gl.ARRAY_BUFFER, b.d.byteLength, gl.DYNAMIC_DRAW);
  for (var i = 0; i < 5; i++) {
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i, i === 4 ? 2 : 4, gl.FLOAT, false, STRIDE * 4, i * 16);
    gl.vertexAttribDivisor(i, 1);
  }
  gl.bindVertexArray(null);
  return b;
}
function put(b, kind, margin, x, y, w, h, c, k, a, p0, p1, p2, p3) {
  if (b.n >= MAXP) return;
  var d = b.d, i = b.n++ * STRIDE;
  d[i] = x; d[i + 1] = y; d[i + 2] = w; d[i + 3] = h;
  d[i + 4] = c[0] * k; d[i + 5] = c[1] * k; d[i + 6] = c[2] * k; d[i + 7] = a;
  d[i + 8] = p0; d[i + 9] = p1; d[i + 10] = p2; d[i + 11] = p3;
  d[i + 16] = kind; d[i + 17] = margin;
}
function text(b, g, x, base, align, c, k) {   // align 0 left, 0.5 centre, 1 right
  if (b.n >= MAXP) return;
  var d = b.d, i = b.n;
  put(b, 0, 0, Math.round(x - 3 - g.adv * align), Math.round(base) - g.asc, g.w, g.h, c, k, 1, 0, 0, 0, 0);
  i = i * STRIDE + 12;
  d[i] = g.x / A.w; d[i + 1] = g.y / A.h; d[i + 2] = (g.x + g.w) / A.w; d[i + 3] = (g.y + g.h) / A.h;
}
function upload(b) {
  gl.bindBuffer(gl.ARRAY_BUFFER, b.buf);
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, b.d, 0, b.n * STRIDE);
}
/** Right-aligned fixed-point number with tabular digits; returns its left edge. */
function number(b, set, v, places, right, base, c, k) {
  var cell = set[0].adv, m = places === 2 ? 100 : 10;
  if (places === 1 && v < -99.9) {
    text(b, set[INF], right, base, 1, c, k); right -= set[INF].adv;
    text(b, set[MINUS], right, base, 1, c, k); return right - set[MINUS].adv;
  }
  var n = Math.round(Math.abs(v) * m), neg = v < 0 && n > 0, i = 0;
  while (i < 7) {
    if (i === places) { text(b, set[DOT], right, base, 1, c, k); right -= set[DOT].adv; i++; continue; }
    text(b, set[n % 10], right - cell * 0.5, base, 0.5, c, k);
    right -= cell; n = (n / 10) | 0; i++;
    if (n === 0 && i > places + 1) break;
  }
  if (neg) { text(b, set[MINUS], right, base, 1, c, k); right -= set[MINUS].adv; }
  return right;
}

function scaleMarks(b, x, top, h) {
  // Beside the chart the labels sit against its gridlines, with a tick leading in.
  var last = -1e4, lead = Y.chart && !Y.tall, right = Y.cx - 7 * Y.u;
  for (var i = 0; i < DB_MARKS.length; i++) {
    var y = top + (1 - norm(DB_MARKS[i])) * h;
    if (lead) put(b, 1, 1, Y.cx - 5 * Y.u, Math.round(y - 0.5), 4 * Y.u, 1, C_LABEL, 1, 1, 0, 1, 0, 0);
    if (y - last < A.ms * 1.05) continue;           // drop labels that would collide
    text(b, A.mark[DB_MARKS[i]], lead ? right : x + 3 * Y.u, y + A.ms * 0.35, lead ? 1 : 0, i === 0 ? C_VALUE : C_LABEL, i === 0 ? 0.7 : 1);
    last = y;
  }
}

function buildFixed(b) {
  var u = Y.u, i, ch, pad = 12 * u, tint = G.tint;
  b.n = 0;
  colMix(tint, colT.bg, cBar, 0.035); colCap(tint, 0.011);
  for (i = 0; i < Y.pn; i++) put(b, 2, 1, Y.p[i * 4], Y.p[i * 4 + 1], Y.p[i * 4 + 2], Y.p[i * 4 + 3], tint, 1, 1, 7 * u, 0, 0, 0);
  var headY = Y.p[1] + (Y.small ? 13 : 17) * u;
  if (Y.mEnd + 4 * u > Y.mx + A.word['RMS + PEAK'].adv) text(b, A.word['RMS + PEAK'], Y.mx, headY, 0, C_LABEL, 1);
  else text(b, A.word.RMS, Y.mx, headY, 0, C_LABEL, 1);
  text(b, A.word.dB, Y.chart && !Y.tall ? Y.cx - 7 * u : Y.scaleX + 3 * u, headY, Y.chart && !Y.tall ? 1 : 0, C_LABEL, 1);
  scaleMarks(b, Y.scaleX, Y.top, Y.bot - Y.top);
  for (ch = 0; ch < 2; ch++) text(b, ch ? A.word.R : A.word.L, chX(ch) + (Y.rmsW + Y.gap + Y.pkW) * 0.5, Y.bot + A.ls * 1.45, 0.5, C_VALUE, 0.6);
  if (Y.chart) {
    var cHead = Y.ctop - Y.lane - (Y.small ? 4 : 6) * u;
    text(b, A.word['LEVEL \u00b7 5s'], Y.cx, cHead, 0, C_LABEL, 1);
    if (Y.cScale) scaleMarks(b, Y.cx + Y.cw + 4 * u, Y.ctop, Y.cbot - Y.ctop);
    if (!Y.small && Y.cw > 250 * u) {
      var lx = Y.cx + Y.cw;                           // event legend, right to left
      for (i = 2; i >= 0; i--) {
        var g = A.word[i === 0 ? 'KICK' : i === 1 ? 'SNARE' : 'HAT'];
        text(b, g, lx, cHead, 1, C_LABEL, 1);
        lx -= g.adv + 13 * u;
        put(b, 6, 1, Math.round(lx), Math.round(cHead - A.ls * 0.36 - 4 * u), 8 * u, 8 * u, i === 0 ? cBar : i === 1 ? cPeak : cBand, 0.9, 1, i, 0, 0, 0);
        lx -= 9 * u;
      }
    }
    if (!Y.small) {
      var ly = Y.corrY + Y.corrH + A.ls * 1.25;
      text(b, A.word['\u22121'], Y.cx, ly, 0, C_LABEL, 1);
      text(b, A.word['+1'], Y.cx + Y.cw, ly, 1, C_LABEL, 1);
      if (Y.cw > 200 * u) text(b, A.word.CORRELATION, Y.cx + Y.cw * 0.5, ly, 0.5, C_LABEL, 1);
      for (i = 0; i <= 8; i++) put(b, 1, 1, Math.round(Y.cx + Y.cw * i / 8 - (i === 8 ? 1 : 0)), Y.corrY - 5 * u, 1, (i % 4 ? 2 : 3.5) * u, C_LABEL, 0.8, 1, 0, 1, 0, 0);
    }
  }
  if (Y.bands) for (i = 0; i < 3; i++) {
    text(b, A.word[i === 0 ? 'LO' : i === 1 ? 'MID' : 'HI'], Y.bx + i * (Y.bw + Y.bgap) + Y.bw * 0.5, Y.bot + A.ls * 1.45, 0.5, C_LABEL, 1);
  }
  // Number captions, and a hairline between the rows.
  var rows = 4 / Y.cols, rh = Y.nh / rows, cw = Y.nw / Y.cols;
  for (i = 0; i < 4; i++) {
    var cx = Y.nx + (i % Y.cols) * cw, cy = Y.ny + ((i / Y.cols) | 0) * rh;
    text(b, A.word[i === 0 ? 'PEAK' : i === 1 ? 'RMS' : i === 2 ? 'CREST' : 'CORR'], cx + pad * 0.85, cy + numTop(rh) + A.ls * 0.72, 0, C_LABEL, 1);
    if (i >= Y.cols) put(b, 1, 1, cx + pad * 0.85, Math.round(cy), cw - pad * 1.7, 1, C_DIM, 0.35, 1, 0, 1, 0, 0);
  }
}
function numTop(rh) { return Math.max(3 * Y.u, (rh - A.ls - Y.num * 0.98) * 0.5); }

function buildLive(b) {
  var u = Y.u, h = Y.bot - Y.top, ch, i, y;
  b.n = 0;
  var pitch = h / 60, per = pitch >= 3.4 * Y.s ? 1 : pitch * 2 >= 3.4 * Y.s ? 2 : 3;
  if (!M.ok) {
    for (ch = 0; ch < 2; ch++) {
      put(b, 3, 1, chX(ch), Y.top, Y.rmsW, h, cBar, 1, 1, 0, 0, 1, per);
      put(b, 3, 1, chX(ch) + Y.rmsW + Y.gap, Y.top, Y.pkW, h, cPeak, 0.8, 1, 0, 0, 1, per);
    }
    var wt = A.word['waiting for audio'], wx = Y.cx + Y.cw * 0.5, wy = (Y.ctop + Y.cbot) * 0.5;
    if (!Y.chart) { wx = Y.w * 0.5; wy = Y.horizon * 0.5; }
    text(b, wt, wx, wy, 0.5, C_VALUE, 0.8);
    return;
  }
  for (ch = 0; ch < 2; ch++) {
    var x = chX(ch), px = x + Y.rmsW + Y.gap, full = Y.rmsW + Y.gap + Y.pkW;
    var rms = norm(db(ch ? M.rmsR : M.rmsL)), pk = norm(db(ch ? M.pkR : M.pkL));
    var hold = norm(db(ch ? M.holdR : M.holdL)), clip = ch ? M.clipR : M.clipL;
    put(b, 3, 1, x, Y.top, Y.rmsW, h, cBar, 1, 1, rms, (ch ? glowR : glowL).v, 1, per);
    put(b, 3, 1, px, Y.top, Y.pkW, h, cPeak, 0.8, 1, pk, hold, 1, per);
    y = Math.round(Y.top + (1 - hold) * h - Math.max(1, u) * 0.5);
    var hot = hold > 0.985 ? cWarn : C_VALUE;
    put(b, 1, 1, x, y, full, Math.max(1, Math.round(1.4 * u)), hot, 1.5, 1, 0, 1, 0, 0);
    // The hold value rides its line, inside the column; it flips below near the top.
    if (hold > 0.02 && Y.rmsW > A.tiny[0].adv * 3.6) {
      var th = A.tiny[0].adv * 1.75, below = y - Y.top < th + 4 * u;
      var ty = below ? y + 3 * u + Math.max(1, u) : y - th - 2 * u;
      put(b, 1, 1, x + 2 * u, ty, Y.rmsW - 4 * u, th, C_DIM, 0.02, 0.82, 2 * u, 1, 0, 0);
      number(b, A.tiny, ch ? M.sHoldR : M.sHoldL, 1, x + Y.rmsW * 0.5 + A.tiny[0].adv * 1.75, ty + th * 0.5 + A.tiny[0].adv * 0.62, C_VALUE, 1);
    }
    var lh = Math.max(3, Math.round((Y.small ? 3 : 5) * u));
    put(b, 4, 26 * u, x, Math.round(Y.top - Y.lane * 0.5 - lh * 0.5), full, lh, cWarn, 1, 1, Math.min(1, clip * 3), 24 * u, 1.5 * u, 1);
  }
  if (Y.chart) {
    y = Y.ctop + (1 - hist[HIST * 4]) * (Y.cbot - Y.ctop);
    put(b, 4, 14 * u, Y.cx + Y.cw - 2.6 * u, y - 2.6 * u, 5.2 * u, 5.2 * u, colT.hot, 0.7, 1, 0.95, 13 * u, 2.6 * u, 0);
    if (!Y.small) {
      put(b, 5, 1, Y.cx, Y.corrY, Y.cw, Y.corrH, cBar, 1, 1, 0, 0, 0, 0);
      var nw = Math.max(2, 2.4 * u), nx = Y.cx + (M.corr * 0.5 + 0.5) * Y.cw;
      nx = Math.max(Y.cx, Math.min(Y.cx + Y.cw - nw, nx - nw * 0.5));
      put(b, 4, 16 * u, nx, Y.corrY - 4 * u, nw, Y.corrH + 8 * u, M.corr < 0 ? cWarn : colT.hot, 0.7, 1, 0.9, 15 * u, nw * 0.5, 0);
    }
  }
  if (Y.bands) for (i = 0; i < 3; i++) {
    var v = Math.min(1, (i === 0 ? envLo : i === 1 ? envMid : envHi).v);
    put(b, 3, 1, Y.bx + i * (Y.bw + Y.bgap), Y.top, Y.bw, h, cBand, 1, 1, v, v, 0, per * 2);
  }
  var rows = 4 / Y.cols, rh = Y.nh / rows, cw = Y.nw / Y.cols, pad = 12 * u * 0.85;
  for (i = 0; i < 4; i++) {
    var right = Y.nx + (i % Y.cols + 1) * cw - pad, base = Y.ny + ((i / Y.cols) | 0) * rh + numTop(rh) + A.ls + Y.num * 0.93;
    if (i < 3) text(b, A.unit, right, base, 1, C_LABEL, 1.2);
    right -= A.unit.adv + Y.num * 0.1;
    var warn = (i === 3 && M.sCorr < 0) || (i === 0 && M.sPeak >= CLIP_DB);
    number(b, A.big, i === 0 ? M.sPeak : i === 1 ? M.sRms : i === 2 ? M.sCrest : M.sCorr, i === 3 ? 2 : 1, right, base, warn ? cWarn : C_VALUE, 1);
  }
}

var gov = govNew({ budgetMs: 7, steps: [1, 0.85, 0.72, 0.6] });
var POST = { exposure: 1.12, bloom: 0.5, threshold: 0.62, knee: 0.4, radius: 1, vignette: 0.34, grain: 0.02, aberration: 0, saturation: 1.05, time: 0 };
var G = null, glFailed = false, builtGen = -1;
var uBar = new Float32Array(8);

function buildGL() {
  postInit({ samples: 0, levels: 6, depth: false });
  function dataTex(w, h, internal, format) {
    return glDataTex(w, h, internal, format, gl.FLOAT, gl.NEAREST);
  }
  Y.w = 0;                                     // force a layout and an atlas
  return {
    glass: glProgram(GLSL_FULLSCREEN_VS, FS_GLASS, 'console glass'),
    part: glProgram(VS_PART, FS_PART, 'console part'),
    chart: glProgram(VS_PART, FS_CHART, 'console chart'),
    fixed: batchNew(), live: batchNew(), well: batchNew(),
    hist: dataTex(HIST + 1, 2, gl.RGBA32F, gl.RGBA),
    trail: glDataTex(TRAIL, 1, gl.R8, gl.RED, gl.UNSIGNED_BYTE, gl.LINEAR),
    trailB: new Uint8Array(TRAIL), tint: new Float32Array(3)
  };
}
function common(p) {
  gl.useProgram(p.prog);
  gl.uniform2f(p.u.uRes, Y.w, Y.h);
  gl.uniform1f(p.u.uU, Y.u);
  gl.uniform4fv(p.u.uBar, uBar);
  gl.uniform3fv(p.u.uBarCol, cBar); gl.uniform3fv(p.u.uWarn, cWarn); gl.uniform3fv(p.u.uPeak, cPeak);
}
function drawBatch(b) { gl.bindVertexArray(b.vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, b.n); }

function drawGL(f, dt) {
  var i, u;
  if (builtGen !== glGen) {
    try { G = buildGL(); builtGen = glGen; }
    catch (e) { if (gl.isContextLost()) return; glFailed = true; console.error('console: ' + e.message); return; }
  }
  var k = Math.min(1, 2160 / glH) * gov.scale;
  postResize(Math.max(1, Math.round(glW * k)), Math.max(1, Math.round(glH * k)));
  var w = post.scene.w, h = post.scene.h, sized = layout(w, h, (f.size.width > 0 ? w / f.size.width : 1));
  if (sized) buildAtlas();
  var tinted = colours(f.theme);
  govBegin(gov);

  if (sized || tinted) { buildFixed(G.fixed); upload(G.fixed); }
  buildLive(G.live); upload(G.live);
  for (i = 0; i < 2; i++) {
    var v = (i ? glowR : glowL).v;
    uBar[i * 4] = chX(i) + Y.rmsW * 0.5;
    uBar[i * 4 + 1] = Y.bot - v * (Y.bot - Y.top); uBar[i * 4 + 2] = Y.bot;
    uBar[i * 4 + 3] = v * v * 0.9;
  }

  postBegin();
  gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);
  common(G.glass); u = G.glass.u;
  gl.uniform3fv(u.uBg, colT.bg); gl.uniform3fv(u.uAccent2, cBand);
  gl.uniform4f(u.uS, Y.horizon, envLevel.v, idle.v * (0.5 + 0.5 * Math.sin(T * 0.7)), 0);
  glDrawFullscreen();

  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);   // premultiplied
  common(G.part); u = G.part.u;
  gl.uniform1i(u.uAtlas, 0); gl.uniform1i(u.uTrail, 1);
  for (i = 0; i < TRAIL; i++) { var t = trail[i] * 255; G.trailB[i] = t > 255 ? 255 : (t + 0.5) | 0; }
  glBindTex(1, G.trail);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, TRAIL, 1, gl.RED, gl.UNSIGNED_BYTE, G.trailB);
  glBindTex(0, A.tex);
  drawBatch(G.fixed);

  if (Y.chart && M.ok) {
    common(G.chart); u = G.chart.u;
    gl.activeTexture(gl.TEXTURE3);
    audTexUpdate(f);
    glBindTex(2, G.hist);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, HIST + 1, 2, gl.RGBA, gl.FLOAT, hist);
    glBindTex(3, audTex.spec);
    gl.uniform1i(u.uHist, 2); gl.uniform1i(u.uSpec, 3);
    gl.uniform3fv(u.uBand, cBand); gl.uniform3fv(u.uContrast, colT.contrast);
    gl.uniform4f(u.uC, Y.lane, Y.cbot - Y.ctop, M.acc / TICK, M.ticks);
    gl.uniform4f(u.uK, Y.small ? 0 : 1, 0.4 + 0.6 * envLevel.v, 0, 0);
    G.well.n = 0;
    put(G.well, 0, 0, Y.cx, Y.ctop - Y.lane, Y.cw, Y.cbot - Y.ctop + Y.lane, cBar, 1, 1, 0, 0, 0, 0);
    upload(G.well); drawBatch(G.well);
    common(G.part);
    glBindTex(0, A.tex);
  }
  drawBatch(G.live);
  gl.bindVertexArray(null);

  gl.useProgram(post.fin.prog); u = post.fin.u;
  gl.uniform4f(u.uD, Y.desk / h, thump, sheen, 0.011 + 0.010 * idle.v);
  gl.uniform2f(u.uPx, 1 / w, 1 / h);
  gl.uniform3fv(u.uTint, cBar);
  POST.time = T;
  postEnd(POST);
  govEnd(gov, dt);
}

// ---------------------------------------------------------------------------
// Canvas 2D fallback: the same layout and the same numbers, plainly lit.
// ---------------------------------------------------------------------------
function css(c, a) {
  return 'rgba(' + Math.round(255 * Math.min(1, toS(c[0]))) + ',' + Math.round(255 * Math.min(1, toS(c[1]))) + ',' + Math.round(255 * Math.min(1, toS(c[2]))) + ',' + a + ')';
}
function fmt(v) { return v < -99.9 ? '\u2212\u221e' : v.toFixed(1).replace('-', '\u2212'); }
function draw2d(f) {
  var ctx = fallbackCtx(f); if (!ctx) return;
  var w = f.size.width, h = f.size.height, i, j, y;
  if (!(w > 0 && h > 0)) return;
  layout(w, h, 1); colours(f.theme);
  var u = Y.u, mh = Y.bot - Y.top, small = Math.max(8, 9.5 * u), FN = 'px "Bahnschrift", "DIN Alternate", ui-monospace, sans-serif';
  ctx.fillStyle = css(colT.bg, 1);
  ctx.fillRect(0, 0, w, h);
  ctx.textBaseline = 'alphabetic';
  if (!M.ok) {
    ctx.font = '600 ' + small + FN; ctx.textAlign = 'center'; ctx.fillStyle = 'rgba(255,255,255,0.5)';
    ctx.fillText('waiting for audio', w / 2, h / 2);
    return;
  }
  for (i = 0; i < Y.pn; i++) {
    ctx.fillStyle = 'rgba(255,255,255,0.035)';
    ctx.fillRect(Y.p[i * 4], Y.p[i * 4 + 1], Y.p[i * 4 + 2], Y.p[i * 4 + 3]);
    ctx.fillStyle = 'rgba(255,255,255,0.10)';
    ctx.fillRect(Y.p[i * 4], Y.p[i * 4 + 1], Y.p[i * 4 + 2], 1);
  }
  function word(s, x, base, align) { ctx.textAlign = align || 'left'; ctx.fillText(s, x, base); }
  function column(x, cw, v, colour, warn) {
    ctx.fillStyle = 'rgba(0,0,0,0.55)'; ctx.fillRect(x, Y.top, cw, mh);
    var g = ctx.createLinearGradient(0, Y.bot, 0, Y.top);
    g.addColorStop(0, css(colour, 0.6)); g.addColorStop(0.82, css(colour, 1)); g.addColorStop(1, css(warn ? cWarn : colour, 1));
    ctx.fillStyle = g; ctx.fillRect(x, Y.bot - v * mh, cw, v * mh);
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    for (var s = 3; s < 60; s += 3) ctx.fillRect(x, Y.top + s / 60 * mh - 0.5, cw, 1);
  }
  for (i = 0; i < 2; i++) {
    var x = chX(i), hold = norm(db(i ? M.holdR : M.holdL));
    column(x, Y.rmsW, norm(db(i ? M.rmsR : M.rmsL)), cBar, true);
    column(x + Y.rmsW + Y.gap, Y.pkW, norm(db(i ? M.pkR : M.pkL)), cPeak, true);
    ctx.fillStyle = '#fff'; ctx.fillRect(x, Y.bot - hold * mh - 1, Y.rmsW + Y.gap + Y.pkW, 2);
    ctx.fillStyle = css(cWarn, (i ? M.clipR : M.clipL) > 0 ? 1 : 0.14);
    ctx.fillRect(x, Y.top - Y.lane * 0.5 - 2, Y.rmsW + Y.gap + Y.pkW, 4);
    ctx.font = '600 ' + small + FN; ctx.fillStyle = 'rgba(255,255,255,0.7)';
    word(i ? 'R' : 'L', x + (Y.rmsW + Y.gap + Y.pkW) / 2, Y.bot + small * 1.45, 'center');
  }
  ctx.fillStyle = 'rgba(255,255,255,0.5)';
  var headY = Y.p[1] + (Y.small ? 13 : 17) * u, last = -99;
  word('RMS', Y.mx, headY);
  for (i = 0; i < DB_MARKS.length; i++) {
    y = Y.top + (1 - norm(DB_MARKS[i])) * mh;
    if (y - last < small * 1.05) continue;
    word(String(DB_MARKS[i]).replace('-', '\u2212'), Y.scaleX + 3 * u, y + small * 0.35); last = y;
  }
  if (Y.chart) {
    var ch = Y.cbot - Y.ctop, stp = Y.cw / (HIST - 1), fr = M.acc / TICK;
    word('LEVEL \u00b7 5s', Y.cx, Y.ctop - Y.lane - 5 * u);
    ctx.fillStyle = 'rgba(255,255,255,0.07)';
    for (i = 0; i < DB_MARKS.length; i++) ctx.fillRect(Y.cx, Y.ctop + (1 - norm(DB_MARKS[i])) * ch - 0.5, Y.cw, 1);
    for (j = 1; j >= 0; j--) {
      ctx.beginPath();
      for (i = 0; i <= HIST; i++) {
        var hx = i === HIST ? Y.cx + Y.cw : Math.max(Y.cx, Y.cx + Y.cw - (HIST - 1 - i + fr) * stp), hy = Y.ctop + (1 - hist[i * 4 + j]) * ch;
        if (i === 0) ctx.moveTo(hx, hy); else ctx.lineTo(hx, hy);
      }
      ctx.strokeStyle = j ? css(cPeak, 0.4) : css(cBar, 1); ctx.lineWidth = j ? 1 : 1.6; ctx.stroke();
      if (!j) { ctx.lineTo(Y.cx + Y.cw, Y.cbot); ctx.lineTo(Y.cx, Y.cbot); ctx.closePath(); ctx.fillStyle = css(cBar, 0.16); ctx.fill(); }
    }
    if (!Y.small) {
      ctx.fillStyle = 'rgba(0,0,0,0.5)'; ctx.fillRect(Y.cx, Y.corrY, Y.cw, Y.corrH);
      ctx.fillStyle = M.corr < 0 ? css(cWarn, 1) : '#fff';
      ctx.fillRect(Y.cx + (M.corr * 0.5 + 0.5) * (Y.cw - 3), Y.corrY - 3, 3, Y.corrH + 6);
      ctx.fillStyle = 'rgba(255,255,255,0.5)';
      y = Y.corrY + Y.corrH + small * 1.25;
      word('\u22121', Y.cx, y); word('+1', Y.cx + Y.cw, y, 'right'); word('CORRELATION', Y.cx + Y.cw / 2, y, 'center');
    }
  }
  if (Y.bands) for (i = 0; i < 3; i++) {
    x = Y.bx + i * (Y.bw + Y.bgap);
    column(x, Y.bw, Math.min(1, (i === 0 ? envLo : i === 1 ? envMid : envHi).v), cBand, false);
    ctx.fillStyle = 'rgba(255,255,255,0.5)';
    word(i === 0 ? 'LO' : i === 1 ? 'MID' : 'HI', x + Y.bw / 2, Y.bot + small * 1.45, 'center');
  }
  var rows = 4 / Y.cols, rh = Y.nh / rows, cw = Y.nw / Y.cols;
  for (i = 0; i < 4; i++) {
    var nx = Y.nx + (i % Y.cols) * cw, ny = Y.ny + ((i / Y.cols) | 0) * rh + Math.max(3 * u, (rh - small - Y.num * 0.98) / 2);
    ctx.font = '600 ' + small + FN; ctx.fillStyle = 'rgba(255,255,255,0.5)';
    word(i === 0 ? 'PEAK' : i === 1 ? 'RMS' : i === 2 ? 'CREST' : 'CORR', nx + 10 * u, ny + small * 0.72);
    ctx.font = '400 ' + Y.num + FN; ctx.fillStyle = i === 3 && M.sCorr < 0 ? css(cWarn, 1) : '#fff';
    word(i === 0 ? fmt(M.sPeak) : i === 1 ? fmt(M.sRms) : i === 2 ? fmt(M.sCrest) : M.sCorr.toFixed(2).replace('-', '\u2212'), nx + cw - 10 * u - Y.unit * 1.5, ny + small + Y.num * 0.93, 'right');
    ctx.font = '400 ' + Y.unit + FN; ctx.fillStyle = 'rgba(255,255,255,0.5)';
    if (i < 3) word('dB', nx + cw - 10 * u, ny + small + Y.num * 0.93, 'right');
  }
}

// ---------------------------------------------------------------------------
viz.on('frame', function (f) {
  if (!f || !f.size) return;
  var dt = f.dt; if (!(dt > 0)) dt = 0.016; else if (dt > 0.25) dt = 0.25;
  step(f, dt);
  if (gl && !glFailed) { if (glFrame()) drawGL(f, dt); if (!glFailed) return; }
  draw2d(f);
});
