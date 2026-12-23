// Ridgeline 2 - the last few seconds of the spectrum as an engraved plate.
//
// The top line is the music right now. Twelve times a second a copy of it is
// left behind on the paper and slides smoothly down the page, so the plate
// reads top to bottom as history. Every line is the edge of its own sheet of
// paper: it hides the lines behind it, casts a soft shadow on them, and its
// slopes are shaded with fine pen strokes. Lines printed on a kick keep the
// accent ink all the way down, so the rhythm is visible as evenly spaced
// coloured lines.
//
// Flat on purpose: this is a chart, not a landscape. Everything is drawn in
// one instanced strip per line; heights live in a small float texture.
// The code between KIT markers is pasted from docs/viz-kit/kit.js.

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
// State shared by both renderers
// ---------------------------------------------------------------------------
var COLS = 384;               // samples across one line
var STRIDE = COLS + 2;        // + kick and snare marks
var ROWS = 64;                // history kept (more than any layout shows)
var TICK = 1 / 12;            // seconds between printed lines, at any frame rate
var DATA = 0.90;              // share of the half-width that carries the spectrum
var F_LO = 30, F_HI = 16000;  // what bins 0 and 63 stand for

// Two numbers per sample: the clean curve, and the live tremor on top of it.
// Row ROWS is the live line, the rest is a ring of printed ones.
var hist = new Float32Array((ROWS + 1) * STRIDE * 2);
var LIVE = ROWS * STRIDE * 2;
var head = 0, printed = 0, acc = 0, T = 0, dirtyFrom = 0, dirtyN = 0;
var markKick = 0, markSnare = 0;

var kick = beatNew(0.28, 0.16), snare = beatNew(0.28, 0.16), hat = beatNew(0.16, 0.08);
var eBass = envNew(0.04, 0.30), eMid = envNew(0.06, 0.40), eTreb = envNew(0.03, 0.20), eLev = envNew(0.12, 0.7);
var punch = springNew(3.2, 0.42), idle = idleNew();
idle.v = 1; idle.quiet = 2;             // start on the calm page, not on a blank one
var flash = 0;                                 // snare flash of the live line, slew-limited
var wavePos = new Float32Array([999, 999]), waveAmp = new Float32Array(2), waveNext = 0;
var shape = new Float32Array(64), pre = new Float32Array(65);

// Where every sample sits: spectrum position, interpolation, edge taper.
var cBin = new Uint8Array(COLS), cFrac = new Float32Array(COLS), cTaper = new Float32Array(COLS), cX = new Float32Array(COLS);
(function () {
  for (var i = 0; i < COLS; i++) {
    var x = Math.abs(i / (COLS - 1) * 2 - 1) / DATA;
    cX[i] = x;
    if (x >= 1) { cBin[i] = 63; continue; }
    var b = x * 63;
    cBin[i] = Math.min(62, b | 0);
    cFrac[i] = b - cBin[i];
    var t = clamp1((1 - x) / 0.30);
    cTaper[i] = t * t * (3 - 2 * t);
  }
})();
function clamp1(x) { return x <= 0 ? 0 : x >= 1 ? 1 : x; }

// Peaks. A loud spectrum is high everywhere, which would draw a table and not
// a ridge, so each bin is also measured against its own neighbourhood.
function stepShape(dt) {
  var i, a, b, v;
  for (i = 0; i < 64; i++) pre[i + 1] = pre[i] + Math.max(0, audSpec[i] - 0.045);
  for (i = 0; i < 64; i++) {
    a = Math.max(0, i - 6); b = Math.min(64, i + 7);
    v = Math.max(0, audSpec[i] - 0.045);
    shape[i] = v * 0.42 + Math.max(0, v - (pre[b] - pre[a]) / (b - a) * 0.92) * 2.3;
  }
}

function stepLive(f) {
  var w = f.waveform, wn = w ? w.length : 0, o = LIVE;
  var gBass = 0.92 + 0.42 * eBass.v + 0.30 * punch.x, gTreb = 1 + 0.55 * eTreb.v;
  for (var i = 0; i < COLS; i++, o += 2) {
    var tp = cTaper[i], h = 0, tr = 0;
    if (tp > 0) {
      var b = cBin[i], k = cFrac[i];
      var p1 = shape[b], p2 = shape[b + 1], p0 = b > 0 ? shape[b - 1] : p2, p3 = b < 62 ? shape[b + 2] : p2;
      h = p1 + 0.5 * k * (p2 - p0 + k * (2 * p0 - 5 * p1 + 4 * p2 - p3 + k * (3 * (p1 - p2) + p3 - p0)));
      if (h < 0) h = 0;
      var x = cX[i], c = clamp1((0.42 - x) / 0.24), e = clamp1((x - 0.45) / 0.3);
      h *= tp * (1 + (gBass - 1) * c) * (1 + (gTreb - 1) * e);
      if (h > 0.62) h = 0.62 + 0.38 * (1 - Math.exp((0.62 - h) / 0.38));
      if (wn > 8) {
        var j = Math.min(wn - 3, (i / (COLS - 1) * (wn - 3)) | 0);
        tr = ((w[j] + w[j + 1] + w[j + 2]) / 3 - 128) / 128 * tp * (0.012 + 0.20 * h);
        if (!(tr === tr)) tr = 0;
      }
    }
    hist[o] = h; hist[o + 1] = tr;
  }
  hist[LIVE + COLS * 2] = clamp1(kick.pulse * 1.6);
  hist[LIVE + COLS * 2 + 2] = clamp1(snare.pulse * 1.5);
}

function printLine() {
  head = (head + 1) % ROWS;
  var o = head * STRIDE * 2;
  hist.copyWithin(o, LIVE, LIVE + STRIDE * 2);
  hist[o + COLS * 2] = markKick;
  hist[o + COLS * 2 + 2] = markSnare;
  markKick = markSnare = 0;
  printed++;
  dirtyN = Math.min(ROWS, dirtyN + 1);
}

function stepAudio(f, dt) {
  var on = f.onset || {}, bands = f.bands || {}, calm = !!f.reducedMotion;
  T += dt;
  audSpectrum(f, dt, 0.022, 0.16);
  envStep(eBass, bands.bass, dt); envStep(eMid, bands.mid, dt); envStep(eTreb, bands.treble, dt); envStep(eLev, f.level, dt);
  idleStep(idle, f.level, dt);
  if (beatStep(kick, on.kick, dt, 0.22)) {
    markKick = Math.min(1, 0.45 + kick.strength);
    springKick(punch, calm ? 0.15 : 0.55 * Math.min(1, kick.strength * 1.5));
    wavePos[waveNext] = 0; waveAmp[waveNext] = Math.min(1, 0.35 + kick.strength); waveNext ^= 1;
  }
  if (beatStep(snare, on.snare, dt, 0.14)) markSnare = Math.min(1, 0.45 + snare.strength);
  beatStep(hat, on.hat, dt, 0.18);
  springStep(punch, 0, dt);
  for (var i = 0; i < 2; i++) {
    if (wavePos[i] < 200) wavePos[i] += dt * L.n / (calm ? 1.6 : 0.62);
    waveAmp[i] *= Math.exp(-dt / 0.7);
  }
  flash += ((calm ? 0.35 : 1) * snare.pulse - flash) * expK(dt, snare.pulse > flash ? 0.012 : 0.09);
  stepShape(dt);
  stepLive(f);
  acc += dt;
  while (acc >= TICK) { acc -= TICK; printLine(); }
}

// ---------------------------------------------------------------------------
// Layout, in the pixels of whoever is drawing
// ---------------------------------------------------------------------------
var L = { n: 40, w: 0, h: 0, u: 1, x0: 0, x1: 0, top: 0, sp: 1, amp: 1, bottom: 0, text: false };
function layout(w, h, dpr) {
  var cw = w / dpr, ch = h / dpr, ar = w / h;
  L.w = w; L.h = h;
  L.text = ch >= 210 && cw >= 360;
  L.u = dpr * Math.max(0.8, Math.min(2.6, Math.min(ch / 520, cw / 860)));
  L.n = ch < 160 ? 18 : ar > 2.3 ? 25 : ar > 1.1 ? 32 : 42;
  var m = L.text ? Math.max(58 * L.u, w * 0.055) : w * 0.03;
  L.x0 = m; L.x1 = w - m;
  L.amp = Math.min(h * (ar > 2.3 ? 0.30 : 0.27), (L.x1 - L.x0) * 0.34);
  L.top = L.amp * 1.06 + h * (L.text ? 0.055 : 0.03);
  L.bottom = L.text ? h - 40 * L.u : h * 0.95;
  L.sp = (L.bottom - L.top) / (L.n - 1);
}
function xOfFreq(hz) {              // -> 0..1 of the half-width
  return (Math.log(hz / F_LO) / Math.log(F_HI / F_LO) * 64 - 0.5) / 63 * DATA;
}
function freqOfBin(b) { return F_LO * Math.pow(F_HI / F_LO, (b + 0.5) / 64); }
function hzText(hz) {
  if (hz < 1000) return Math.round(hz < 200 ? hz : hz / 10) * (hz < 200 ? 1 : 10) + ' Hz';
  return (hz / 1000).toFixed(1) + ' kHz';
}
function liveAt(u) {                // height of the live line at -1..1
  var x = (u * 0.5 + 0.5) * (COLS - 1), i = Math.max(0, Math.min(COLS - 2, x | 0)), k = x - i;
  return Math.max(0, (hist[LIVE + i * 2] + hist[LIVE + i * 2 + 1]) * (1 - k) + (hist[LIVE + i * 2 + 2] + hist[LIVE + i * 2 + 3]) * k);
}

// Two annotated peaks: the strongest low note (left) and high note (right).
function peakNew(lo, hi, side) { return { lo: lo, hi: hi, side: side, bin: lo + 4, x: (lo + 4) / 63, a: 0, age: 9, txt: '', u: 0, roof: 0 }; }
var peaks = [peakNew(2, 21, -1), peakNew(25, 52, 1)];
function stepPeaks(dt) {
  for (var p = 0; p < 2; p++) {
    var P = peaks[p], best = P.lo, i;
    for (i = P.lo; i <= P.hi; i++) if (shape[i] > shape[best]) best = i;
    P.age += dt;
    if (P.age > 0.5 && best !== P.bin && shape[best] > shape[P.bin] * 1.2 + 0.03) { P.bin = best; P.age = 0; P.txt = ''; }
    if (!P.txt) P.txt = hzText(freqOfBin(P.bin));
    P.x += (P.bin / 63 - P.x) * expK(dt, 0.07);
    P.a += ((shape[P.bin] > 0.16 ? 1 : 0) - P.a) * expK(dt, 0.18);
  }
}

// ---------------------------------------------------------------------------
// WebGL2
// ---------------------------------------------------------------------------
var GLSL_PAPER = [
  'uniform sampler2D uPaperTex;',
  'uniform vec3 uPaper;',
  'uniform vec4 uView;',             // width, height, unit, level
  'vec3 paper(vec2 px){',
  '  float n = texture(uPaperTex, px / (uView.z * 420.0)).r;',
  '  float n2 = texture(uPaperTex, px.yx / (uView.z * 1500.0) + 0.37).r;',
  '  vec2 q = px / uView.xy - vec2(0.5, 0.42);',
  '  float v = 1.0 - 0.75 * smoothstep(0.05, 0.62, dot(q, q) * 1.6);',
  '  return uPaper * v * (0.62 + 0.52 * n + 0.34 * n2) * (1.0 + 0.25 * uView.w);',
  '}'
].join('\n');

var FS_PAPER = [
  '#version 300 es',
  'precision highp float;',
  GLSL_PAPER,
  'in vec2 vUv;',
  'out vec4 o;',
  'void main(){ o = vec4(paper(vec2(vUv.x, 1.0 - vUv.y) * uView.xy), 1.0); }'
].join('\n');

var VS_RIDGE = [
  '#version 300 es',
  'precision highp float;',
  'precision highp sampler2D;',
  'uniform sampler2D uHist;',
  'uniform vec4 uView;',
  'uniform vec4 uPlot;',             // x0, x1, top, spacing
  'uniform vec4 uRow;',              // head, fraction of a tick, rows shown, printed count
  'uniform vec4 uShape;',            // amp, segments, idle, time
  'uniform vec4 uExt;',              // shadow reach, glow reach, line half-width live, line half-width old
  'out vec2 vPos;',
  'out float vCrest;',
  'out float vSlope;',
  'out float vU;',
  'flat out vec4 vRow;',             // position down the page, fade, half-width, stroke seed
  'flat out vec2 vMark;',
  'flat out float vBase;',
  'const int COLS = ' + COLS + ';',
  'const int ROWS = ' + ROWS + ';',
  'float at(int i, int r, float tr){ vec2 t = texelFetch(uHist, ivec2(clamp(i, 0, COLS - 1), r), 0).rg; return t.r + t.g * tr; }',
  'void main(){',
  '  int k = gl_InstanceID;',
  '  float p = k == 0 ? 0.0 : float(k - 1) + uRow.y;',
  '  int r = k == 0 ? ROWS : (int(uRow.x) - (k - 1) + ROWS * 2) % ROWS;',
  '  float tr = mix(1.0, 0.45, smoothstep(0.0, 4.0, p));',
  '  float t = float(gl_VertexID >> 1) / uShape.y;',
  '  float fx = t * float(COLS - 1);',
  '  int i = int(floor(fx)); float f = fx - float(i);',
  '  float a = at(i - 1, r, tr), b = at(i, r, tr), c = at(i + 1, r, tr), d = at(i + 2, r, tr);',
  '  float c1 = 0.5 * (c - a), c2 = a - 2.5 * b + 2.0 * c - 0.5 * d, c3 = 0.5 * (d - a) + 1.5 * (b - c);',
  '  float h = b + f * (c1 + f * (c2 + f * c3));',
  '  float sl = (c1 + f * (2.0 * c2 + f * 3.0 * c3)) * float(COLS - 1);',
  '  h *= uShape.x; sl *= uShape.x;',
  // Silence: slow swells pass under the page, the lines ride over them.
  '  float u = t * 2.0 - 1.0;',
  '  float edge = 1.0 - u * u; edge *= edge;',
  '  float T = uShape.w, q = p / uRow.z;',
  '  float A = u * 5.2 + q * 2.4 - T * 0.32, B = u * 2.3 - q * 4.1 + T * 0.21, C = u * 11.0 + q * 6.0 + T * 0.27;',
  '  float s = 0.55 + 0.43 * sin(A) * cos(B) + 0.12 * sin(C);',
  '  float ds = 0.43 * (cos(A) * 5.2 * cos(B) - sin(A) * sin(B) * 2.3) + 0.12 * cos(C) * 11.0;',
  '  float ia = uShape.z * uShape.x * 0.30;',
  '  h += ia * s * edge;',
  '  sl += ia * (ds * edge + s * 2.0 * (1.0 - u * u) * (-2.0 * u)) * 2.0;',
  '  h = max(h, 0.0);',
  '  float W = uPlot.y - uPlot.x;',
  '  float base = uPlot.z + p * uPlot.w;',
  '  vCrest = base - h;',
  '  vSlope = sl / W;',
  '  vBase = base;',
  '  vU = u;',
  '  float reach = (k == 0 ? uExt.y : uExt.x) + 3.0;',
  '  vec2 px = vec2(uPlot.x + W * t, (gl_VertexID & 1) == 0 ? vCrest - reach : base + 3.0 * uView.z);',
  '  vPos = px;',
  '  float age = p / (uRow.z - 1.0);',
  '  vRow = vec4(p, 1.0 - smoothstep(uRow.z - 3.0, uRow.z - 1.0, p), mix(uExt.z, uExt.w, smoothstep(0.0, 7.0, p)), mod(uRow.w - float(k), 512.0));',
  '  vMark = vec2(texelFetch(uHist, ivec2(COLS, r), 0).r, texelFetch(uHist, ivec2(COLS + 1, r), 0).r);',
  '  gl_Position = vec4(px.x / uView.x * 2.0 - 1.0, 1.0 - px.y / uView.y * 2.0, 0.0, 1.0);',
  '}'
].join('\n');

var FS_RIDGE = [
  '#version 300 es',
  'precision highp float;',
  GLSL_PAPER,
  'uniform vec4 uRow;',
  'uniform vec4 uShape;',
  'uniform vec4 uExt;',
  'uniform vec3 uInk;',              // old lines
  'uniform vec3 uAcc;',              // accent
  'uniform vec3 uAcc2;',             // second accent
  'uniform vec3 uHot;',
  'uniform vec4 uWave;',             // two kick bands: position, strength, position, strength
  'uniform vec4 uMus;',              // mid, treble, flash, kick
  'uniform vec2 uFeather;',          // one target pixel, stroke pitch
  'in vec2 vPos;',
  'in float vCrest;',
  'in float vSlope;',
  'in float vU;',
  'flat in vec4 vRow;',
  'flat in vec2 vMark;',
  'flat in float vBase;',
  'out vec4 o;',
  'float hash(vec2 p){ vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }',
  // Coverage of a line of half-width hw at distance d. Thinner than a pixel fades instead of breaking up.
  'float line(float d, float hw){ float px = uFeather.x; float e = max(hw, 0.5 * px); return clamp((e + 0.5 * px - d) / px, 0.0, 1.0) * min(1.0, hw / (0.5 * px)); }',
  'void main(){',
  '  float p = vRow.x, U = uView.z;',
  '  float up = vCrest - vPos.y;',                         // above the crest: positive
  '  float n = inversesqrt(1.0 + vSlope * vSlope);',
  '  float dist = abs(up) * n;',
  '  float hgt = max(vBase - vCrest, 0.0);',
  '  float rel = hgt / uShape.x;',
  '  float b0 = (p - uWave.x) / 1.7, b1 = (p - uWave.z) / 1.7;',
  '  float band = uWave.y * exp(-b0 * b0) + uWave.w * exp(-b1 * b1);',
  '  float live = p <= 0.0 ? 1.0 : 0.0;',
  '  float fresh = exp(-p / 3.2);',
  '  float age = p / uRow.z;',
  '  float side = smoothstep(-0.35, 0.35, vSlope);',       // 1 on slopes that face the light (upper left)
  '  float mark = max(vMark.x, vMark.y) * (1.0 - live), sn = step(0.01, vMark.y) * (1.0 - live);',
  '  vec3 inkc = mix(mix(uInk, uAcc, 0.9 * fresh), mix(uAcc, uAcc2 * 1.15, sn), mark);',
  '  vec3 rgb = vec3(0.0); float a = 0.0;',
  '  if (up > 0.0) {',
  '    if (live > 0.5) {',                                 // wet ink lights the paper above it
  '      float g = exp(-up / (uExt.y * 0.26)) * clamp(1.0 - up / uExt.y, 0.0, 1.0);',
  '      rgb = mix(uAcc, uAcc2, smoothstep(0.1, 0.8, abs(vU))) * g * smoothstep(0.0, 0.35, rel) * (0.05 + 0.16 * uView.w + 0.16 * uMus.w + 0.10 * uMus.z);',
  '    } else {',                                          // each sheet shades the ones behind it
  '      a = 0.62 * exp(-up / (uExt.x * 0.36)) * clamp(1.0 - up / uExt.x, 0.0, 1.0) * smoothstep(0.0, 0.10, rel);',
  '    }',
  '  } else {',
  '    float depth = -up;',
  '    vec3 pap = paper(vPos);',
  '    float sheet = exp(-depth / (U * 26.0)) * smoothstep(0.0, 0.25, rel);',
  '    rgb = pap * (1.0 + 1.3 * sheet * (0.35 + 0.65 * side)) + inkc * 0.018 * sheet * (0.4 + side + 2.0 * band);',
  '    a = 1.0;',
  // Pen strokes: they hang from the crest, longer where the ridge is higher,
  // all of them on the lit side, every other one on the far side.
  '    float pitch = uFeather.y;',
  '    float cell = floor(vPos.x / pitch), fx = (fract(vPos.x / pitch) - 0.5) * pitch;',
  '    float h0 = hash(vec2(cell, 3.0)), h1 = hash(vec2(cell, vRow.w + 11.0));',
  '    float r = mix(h0, h1, smoothstep(0.5, 5.0, p) * 0.8);',
  '    float len = hgt * (0.42 + 0.42 * r + 0.20 * uMus.x) * (0.55 + 0.55 * side);',
  '    float keep = max(side, 1.0 - mod(cell, 2.0));',
  '    float body = 1.0 - depth / max(len, 1.0); body = clamp(body, 0.0, 1.0); body = body * (0.35 + 0.65 * body) * (0.7 + 0.5 * h1);',
  '    float st = line(abs(fx + (r - 0.5) * 0.18 * pitch), U * mix(0.56, 0.26, clamp(depth / max(len, 1.0), 0.0, 1.0)));',
  '    vec3 sc = mix(mix(uAcc2, uAcc, side), mix(uAcc, uAcc2, side), sn);',
  '    sc = mix(sc, uInk, 0.35 * (1.0 - fresh) * (1.0 - mark));',
  '    float s = st * body * keep * smoothstep(0.02, 0.2, rel) * (0.22 + 0.50 * side) * (0.75 + 0.9 * uMus.x + 1.3 * band + 0.6 * fresh) * mix(1.0, 0.42, age);',
  '    rgb += sc * s;',
  // Cross-hatching on the tallest peaks.
  '    float dg = (vPos.x + vPos.y * 1.0) * 0.7071;',
  '    float cx = line(abs(fract(dg / pitch) - 0.5) * pitch, U * 0.32) * smoothstep(0.38, 0.62, rel) * (1.0 - smoothstep(0.0, 0.42, depth / max(hgt, 1.0)));',
  '    rgb += sc * cx * 0.20 * mix(1.0, 0.4, age);',
  '  }',
  // The line itself.
  '  float strength = mix(0.78, 0.17, pow(age, 0.75)) * (0.62 + 0.55 * smoothstep(0.0, 0.3, rel)) + 0.5 * mark * (1.0 - 0.6 * age);',
  '  vec3 lc = inkc * strength * (1.0 + 1.1 * band * smoothstep(0.0, 2.5, p));',
  // Steep neighbours run almost on top of each other: thin their ink there, so they
  // stay separate strokes and the shading between them shows.
  '  float crowd = smoothstep(0.8, 6.5, uExt.x / 2.4 * n / U);',
  '  lc *= mix(mix(0.36, 0.8, mark), 1.0, crowd);',
  '  float shoulder = smoothstep(0.35, 0.8, abs(vU)) * uMus.y;',
  '  vec3 wet = mix(uAcc * (1.45 + 0.5 * uView.w + 1.0 * uMus.w + 1.8 * shoulder), uHot * 2.5, clamp(uMus.z * 0.9, 0.0, 0.8));',
  '  lc = mix(lc, wet, live);',
  '  float hw = vRow.z * (1.0 + 0.40 * mark + 0.15 * band);',
  '  float cov = line(dist, hw);',
  '  vec3 under = up > 0.0 ? rgb : rgb;',
  '  rgb = mix(under, lc, cov); a = mix(a, 1.0, cov);',
  '  o = vec4(rgb, a) * vRow.y;',
  '}'
].join('\n');

// Everything typographic: glyph runs from an atlas, dots, rings, rules.
var VS_SPRITE = [
  '#version 300 es',
  'precision highp float;',
  'layout(location = 4) in vec4 aRect;',   // x, y (top left), w, h in pixels
  'layout(location = 5) in vec4 aUv;',
  'layout(location = 6) in vec4 aCol;',
  'layout(location = 7) in vec2 aKind;',   // 0 text, 1 disc, 2 ring, 3 rule; ring thickness
  'uniform vec4 uView;',
  'out vec2 vUv; out vec2 vQ; flat out vec4 vCol; flat out vec2 vKind; flat out vec2 vSize;',
  'void main(){',
  '  vec2 c = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));',
  '  vec2 p = aRect.xy + aRect.zw * c;',
  '  vUv = mix(aUv.xy, aUv.zw, c); vQ = (c - 0.5) * aRect.zw; vCol = aCol; vKind = aKind; vSize = aRect.zw;',
  '  gl_Position = vec4(p.x / uView.x * 2.0 - 1.0, 1.0 - p.y / uView.y * 2.0, 0.0, 1.0);',
  '}'
].join('\n');
var FS_SPRITE = [
  '#version 300 es',
  'precision highp float;',
  'uniform sampler2D uAtlas;',
  'uniform vec2 uFeather;',
  'in vec2 vUv; in vec2 vQ; flat in vec4 vCol; flat in vec2 vKind; flat in vec2 vSize;',
  'out vec4 o;',
  'void main(){',
  '  float a = 1.0, px = uFeather.x;',
  '  if (vKind.x < 0.5) a = pow(texture(uAtlas, vUv).a, 1.35);   // light type on dark paper blooms, thin it',
  '  else if (vKind.x < 1.5) a = clamp((vSize.x * 0.5 - px - length(vQ)) / px + 0.5, 0.0, 1.0);',
  '  else if (vKind.x < 2.5) a = clamp((vKind.y - abs(length(vQ) - vSize.x * 0.5 + vKind.y + px)) / px + 0.5, 0.0, 1.0);',
  '  a *= vCol.a;',
  '  o = vec4(vCol.rgb * a, a);',
  '}'
].join('\n');

var G = null, glFailed = false, builtGen = -1;
var gov = govNew({ budgetMs: 8 });
var POST = { exposure: 1, bloom: 0.55, threshold: 0.95, knee: 0.5, radius: 1.1, vignette: 0.28, grain: 0.03, aberration: 0, saturation: 1.05, time: 0 };
var cPaper = new Float32Array(3), cInk = new Float32Array(3), cAcc = new Float32Array(3), cAcc2 = new Float32Array(3), cHot = new Float32Array(3), cMark = new Float32Array(3);
var SPR = 14, SPR_MAX = 320, spr = new Float32Array(SPR * SPR_MAX), sprN = 0;

function paperTexture() {
  var n = 512, d = new Uint8Array(n * n), i, k;
  for (i = 0; i < n * n; i++) d[i] = 104 + Math.random() * 34;
  for (k = 0; k < 2600; k++) {                 // fibres: short wandering strokes, wrapped at the edges
    var x = Math.random() * n, y = Math.random() * n, a = Math.random() * 6.283, s = (Math.random() - 0.42) * 46, m = 14 + Math.random() * 46;
    for (i = 0; i < m; i++) {
      a += (Math.random() - 0.5) * 0.28;
      x += Math.cos(a); y += Math.sin(a);
      var j = ((y | 0) & 511) * n + ((x | 0) & 511), v = d[j] + s;
      d[j] = v < 0 ? 0 : v > 255 ? 255 : v;
    }
  }
  var t = glDataTex(n, n, gl.R8, gl.RED, gl.UNSIGNED_BYTE, gl.LINEAR);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, n, n, gl.RED, gl.UNSIGNED_BYTE, d);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  return t;
}

function buildGL() {
  postInit({ samples: 0, levels: 5, depth: false });
  var g = {
    paper: glProgram(GLSL_FULLSCREEN_VS, FS_PAPER, 'paper'),
    ridge: glProgram(VS_RIDGE, FS_RIDGE, 'ridge'),
    sprite: glProgram(VS_SPRITE, FS_SPRITE, 'sprite'),
    paperTex: paperTexture(),
    hist: glDataTex(STRIDE, ROWS + 1, gl.RG32F, gl.RG, gl.FLOAT, gl.NEAREST),
    atlas: gl.createTexture(), vao: gl.createVertexArray(), buf: gl.createBuffer()
  };
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, STRIDE, ROWS + 1, gl.RG, gl.FLOAT, hist);
  gl.bindVertexArray(g.vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, g.buf);
  gl.bufferData(gl.ARRAY_BUFFER, spr.byteLength, gl.DYNAMIC_DRAW);
  var at = 0, sizes = [4, 4, 4, 2];
  for (var i = 0; i < 4; i++) {
    gl.enableVertexAttribArray(4 + i);
    gl.vertexAttribPointer(4 + i, sizes[i], gl.FLOAT, false, SPR * 4, at * 4);
    gl.vertexAttribDivisor(4 + i, 1);
    at += sizes[i];
  }
  gl.bindVertexArray(null);
  type.key = '';
  dirtyN = 0;
  return g;
}

// ---- type -----------------------------------------------------------------
// Drawn with the 2D canvas into one atlas, only when the song, the size or the
// display scale changes. `type.at` maps a string to its place in the atlas.
var SERIF = 'Georgia, "Times New Roman", serif';
var AXIS_HZ = [60, 250, 1000, 4000, 12000], AXIS_TXT = ['60', '250', '1k', '4k', '12k'];
var SECS = ['now', '1 s', '2 s', '3 s', '4 s'];
var type = { key: '', at: {}, canvas: null, title: null, artist: null, small: 11, cssW: 1, fade: 0, who: '' };
function buildType(track) {
  var title = track && track.title ? String(track.title) : '', artist = track && track.artist ? String(track.artist) : '';
  // Typical frames stop here; the key is only assembled when something moved.
  if (type.kt === title && type.ka === artist && type.kw === L.w && type.kh === L.h && type.ku === L.u && type.key) return;
  if (type.kt !== title || type.ka !== artist) type.fade = 0;
  type.kt = title; type.ka = artist; type.kw = L.w; type.kh = L.h; type.ku = L.u; type.key = 'set';
  if (!type.canvas) type.canvas = document.createElement('canvas');
  var c = type.canvas, small = Math.round(Math.max(11.5 * L.u, 11 * L.w / Math.max(1, type.cssW))), big = Math.round(21 * L.u), mid = Math.round(13.5 * L.u);
  c.width = 1024 * Math.max(1, Math.ceil(L.u)); c.height = Math.ceil(big * 1.5 + mid * 1.5 + small * 1.6 * 3 + 12);
  var x = c.getContext('2d'), cx = 2, cy = 2, maxW = Math.min(L.w * 0.34, c.width - 8);
  x.textBaseline = 'top'; x.fillStyle = '#fff';
  type.at = {}; type.small = small;
  function put(s, font, px, limit) {
    x.font = font;
    var w = x.measureText(s).width;
    if (limit && w > limit) { while (s.length > 1 && x.measureText(s + '\u2026').width > limit) s = s.slice(0, -1); s = s.replace(/\s+$/, '') + '\u2026'; w = x.measureText(s).width; }
    var bw = Math.ceil(w) + 4, bh = Math.ceil(px * 1.4);
    if (cx + bw > c.width) { cx = 2; cy += Math.ceil(px * 1.5); }
    x.fillText(s, cx + 1, cy + px * 0.1);
    var r = { w: bw, h: bh, adv: w, u0: cx / c.width, v0: cy / c.height, u1: (cx + bw) / c.width, v1: (cy + bh) / c.height };
    cx += bw + 2;
    return r;
  }
  type.title = title ? put(title, big + 'px ' + SERIF, big, maxW) : null;
  cx = 2; cy += Math.ceil(big * 1.5);
  type.artist = artist ? put(artist, 'italic ' + mid + 'px ' + SERIF, mid, maxW) : null;
  cx = 2; cy += Math.ceil(mid * 1.5);
  var i, f = 'italic ' + small + 'px ' + SERIF;
  for (i = 0; i < SECS.length; i++) type.at[SECS[i]] = put(SECS[i], f, small);
  for (i = 0; i < AXIS_TXT.length; i++) type.at[AXIS_TXT[i]] = put(AXIS_TXT[i], f, small);
  type.at.low = put('30 Hz', f, small); type.at.kick = put('kick', f, small); type.at.snare = put('snare', f, small);
  var g = '0123456789. kHz';
  for (i = 0; i < g.length; i++) type.at['g' + g[i]] = put(g[i], f, small);
  gl.bindTexture(gl.TEXTURE_2D, G.atlas);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, c);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
}

function sprite(x, y, w, h, kind, th, c, k, a) {
  if (sprN >= SPR_MAX || a <= 0.003) return -1;
  var o = sprN++ * SPR;
  spr[o] = x; spr[o + 1] = y; spr[o + 2] = w; spr[o + 3] = h;
  spr[o + 8] = c[0] * k; spr[o + 9] = c[1] * k; spr[o + 10] = c[2] * k; spr[o + 11] = a;
  spr[o + 12] = kind; spr[o + 13] = th;
  return o;
}
function dot(x, y, r, c, k, a) { sprite(x - r - 1, y - r - 1, r * 2 + 2, r * 2 + 2, 1, 0, c, k, a); }
function ring(x, y, r, th, c, k, a) { sprite(x - r - 1, y - r - 1, r * 2 + 2, r * 2 + 2, 2, th, c, k, a); }
function rule(x, y, w, h, c, k, a) { sprite(x, y, w, h, 3, 0, c, k, a); }
// align 0 left, 0.5 centre, 1 right; y is the middle of the text
function word(r, x, y, align, c, k, a) {
  if (!r) return;
  var o = sprite(Math.round(x - r.adv * align - 1), Math.round(y - r.h * 0.45), r.w, r.h, 0, 0, c, k, a);
  if (o < 0) return;
  spr[o + 4] = r.u0; spr[o + 5] = r.v0; spr[o + 6] = r.u1; spr[o + 7] = r.v1;
}
var glyphs = {};
(function () { var g = '0123456789. kHz'; for (var i = 0; i < g.length; i++) glyphs[g[i]] = 'g' + g[i]; })();
function digits(s, x, y, c, k, a) {
  var i, w = 0, r;
  for (i = 0; i < s.length; i++) { r = type.at[glyphs[s[i]]]; if (r) w += r.adv; }
  x -= w / 2;
  for (i = 0; i < s.length; i++) { r = type.at[glyphs[s[i]]]; if (r) { word(r, x, y, 0, c, k, a); x += r.adv; } }
}

// Specks of ink thrown off the crest by the hats.
var SP = 48, spX = new Float32Array(SP), spY = new Float32Array(SP), spV = new Float32Array(SP), spU = new Float32Array(SP), spA = new Float32Array(SP), spNext = 0;
function stepSpecks(f, dt) {
  var i;
  if (hat.hit && !f.reducedMotion) {
    for (i = 0; i < 5; i++) {
      var u = (Math.random() < 0.5 ? -1 : 1) * (0.22 + Math.random() * 0.56), h = liveAt(u);
      if (h < 0.03) continue;
      spX[spNext] = u; spY[spNext] = h; spU[spNext] = (Math.random() - 0.5) * 0.05; spV[spNext] = 0.20 + Math.random() * 0.34; spA[spNext] = 0.5 + Math.random() * 0.5;
      spNext = (spNext + 1) % SP;
    }
  }
  var drag = Math.exp(-dt * 3), fade = Math.exp(-dt / 0.22);
  for (i = 0; i < SP; i++) {
    if (spA[i] < 0.01) continue;
    spX[i] += spU[i] * dt; spY[i] += spV[i] * dt; spV[i] *= drag; spA[i] *= fade;
  }
}

function margins(f, dt) {
  var U = L.u, i, k, y, W = L.x1 - L.x0, cxp = (L.x0 + L.x1) / 2, half = W / 2;
  var frac = acc / TICK, px = Math.max(1, U * 0.8);
  sprN = 0;
  // Percussion score: a dot for each printed kick, a ring for each snare.
  var lane = L.text ? 13 * U : Math.min(L.x0 * 0.5, 9 * U), r = Math.max(1.6 * L.w / 1920, 2.3 * U);
  for (k = 0; k < L.n; k++) {
    var p = k + frac, o = ((head - k + ROWS * 2) % ROWS) * STRIDE * 2 + COLS * 2, fade = 1 - p / (L.n - 1);
    if (fade <= 0 || k >= printed) break;
    y = L.top + p * L.sp;
    fade = Math.min(1, fade * 1.6);
    var pop = Math.exp(-p / 2.2);
    if (hist[o] > 0) dot(L.x0 - lane, y, r * (1 + 0.7 * pop), cAcc, 0.9 + 1.8 * pop, fade);
    if (hist[o + 2] > 0) ring(L.x1 + lane, y, r * (1.25 + 0.7 * pop), Math.max(0.5, 0.5 * U), cAcc2, 0.9 + 1.8 * pop, fade);
  }
  for (i = 0; i < SP; i++) {
    if (spA[i] > 0.02) dot(cxp + spX[i] * half, L.top - spY[i] * L.amp, U * (0.8 + 0.9 * spA[i]), cAcc2, 1.6, spA[i]);
  }
  if (!L.text) return;
  type.fade += (1 - type.fade) * expK(dt, 0.5);
  var ink = 0.34, tk = 5 * U;
  // Time down the left side: true, because lines are printed 12 a second.
  for (i = 0; i * 12 < L.n; i++) {
    y = L.top + i * 12 * L.sp;
    rule(L.x0 - lane - tk * 2.4, y - px / 2, tk, px, cInk, 1, ink);
    word(type.at[SECS[i]], L.x0 - lane - tk * 3, y, 1, cInk, 1, ink * 1.5);
  }
  word(type.at.kick, L.x0 - lane, L.top - 13 * U, 0.5, cAcc, 1, 0.55 + 0.45 * kick.pulse);
  word(type.at.snare, L.x1 + lane, L.top - 13 * U, 0.5, cAcc2, 1, 0.55 + 0.45 * snare.pulse);
  // Frequency along the bottom, mirrored like the plot.
  y = L.bottom + 11 * U;
  rule(cxp - half * DATA, y, W * DATA, px, cInk, 1, ink * 0.8);
  rule(cxp - px / 2, y, px, tk, cInk, 1, ink * 1.4);
  word(type.at.low, cxp, y + tk + 8 * U, 0.5, cInk, 1, ink * 1.5);
  for (i = 0; i < AXIS_HZ.length; i++) {
    var dx = xOfFreq(AXIS_HZ[i]) * half;
    if (dx < (type.at.low.adv + type.at[AXIS_TXT[i]].adv) / 2 + 8 * U) continue;
    for (k = -1; k < 2; k += 2) {
      rule(cxp + k * dx - px / 2, y, px, tk, cInk, 1, ink * 1.2);
      word(type.at[AXIS_TXT[i]], cxp + k * dx, y + tk + 8 * U, 0.5, cInk, 1, ink * 1.5);
    }
  }
  // The caption, and a hairline that fills as the song plays.
  var cy = 24 * U, cx0 = L.x0 - lane - tk * 2.4;
  if (type.title) {
    word(type.title, cx0, cy, 0, cInk, 1.05, 0.92 * type.fade);
    word(type.artist, cx0, cy + 21 * U, 0, cInk, 1, 0.55 * type.fade);
    var pb = f.playback, len = 118 * U;
    if (pb && pb.duration > 0) {
      var q = clamp1(pb.position / pb.duration);
      y = cy + (type.artist ? 37 : 19) * U;
      rule(cx0, y, len, px, cInk, 1, 0.22 * type.fade);
      rule(cx0, y, len * q, px, cAcc, 1.1, 0.95 * type.fade);
      dot(cx0 + len * q, y + px / 2, 1.9 * U, cAcc, 1.3, type.fade);
    }
  }
  // Two peaks are annotated like a figure in a paper.
  for (i = 0; i < 2; i++) {
    var P = peaks[i], u = P.side * P.x * DATA, x = cxp + u * half, a = P.a * (1 - idle.v);
    if (a < 0.02) continue;
    var hit = i === 0 ? kick.pulse : hat.pulse * 1.6;
    // Sit on the summit itself, and keep the label clear of taller neighbours.
    var bestU = u, top = 0, roof = 0, s, v;
    for (s = -8; s <= 8; s++) {
      v = liveAt(u + s * 0.007);
      if (v > roof) roof = v;
      if (s > -4 && s < 4 && v > top) { top = v; bestU = u + s * 0.007; }
    }
    P.u += (bestU - P.u) * (Math.abs(bestU - P.u) > 0.08 ? 1 : expK(dt, 0.05));
    P.roof += (roof - P.roof) * expK(dt, roof > P.roof ? 0.02 : 0.2);
    x = cxp + P.u * half;
    y = L.top - liveAt(P.u) * L.amp;
    var rr = 3.1 * U * (1 + 0.5 * hit), ly = Math.max(10 * U, L.top - P.roof * L.amp - 23 * U);
    ring(x, y, rr, Math.max(0.5, 0.6 * U), cHot, 1.1 + 1.6 * hit, a);
    if (y - rr - ly > 9 * U) rule(x - px / 2, ly + 7 * U, px, y - rr - ly - 8 * U, cInk, 1, 0.5 * a);
    digits(P.txt, x, ly, cInk, 1.05, 0.85 * a);
  }
}

function drawGL(f, dt) {
  if (builtGen !== glGen) {
    try { G = buildGL(); builtGen = glGen; }
    catch (e) { if (gl.isContextLost()) return; glFailed = true; console.error('ridgeline: ' + e.message); return; }
  }
  colTheme(f.theme);
  var dpr = f.size.width > 0 ? glW / f.size.width : 1, u;
  layout(glW, glH, dpr);
  type.cssW = f.size.width;
  if (L.text) buildType(f.track);
  stepPeaks(dt);
  stepSpecks(f, dt);

  // Inks. Paper is nearly neutral; the old ink is off-white with a breath of the accent.
  colMix(cPaper, colWhite, colT.accent, 0.55); colScale(cPaper, cPaper, 0.0115 / Math.max(0.05, colLuma(cPaper)));
  colMix(cInk, colWhite, colT.accent, 0.12); colScale(cInk, cInk, 0.60 / colLuma(cInk));
  cAcc.set(colT.accent); colLift(cAcc, 0.34); cAcc2.set(colT.accent2); colLift(cAcc2, 0.26);
  colMix(cHot, cAcc, colWhite, 0.78);

  // Only new lines and the live one go to the graphics card.
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, G.hist);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  for (var i = 0; i < dirtyN; i++) {
    var r = (head - i + ROWS) % ROWS;
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, r, STRIDE, 1, gl.RG, gl.FLOAT, hist, r * STRIDE * 2);
  }
  dirtyN = 0;
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, ROWS, STRIDE, 1, gl.RG, gl.FLOAT, hist, LIVE);

  margins(f, dt);
  if (sprN) {
    gl.bindBuffer(gl.ARRAY_BUFFER, G.buf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, spr, 0, sprN * SPR);
  }

  govBegin(gov);
  var sc = Math.min(1, 1600 / glH) * gov.scale, feather = 1 / sc, idl = idle.v;
  postResize(Math.round(glW * sc), Math.round(glH * sc));
  postBegin();
  gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND);
  glBindTex(1, G.paperTex);

  gl.useProgram(G.paper.prog); u = G.paper.u;
  gl.uniform1i(u.uPaperTex, 1); gl.uniform3fv(u.uPaper, cPaper); gl.uniform4f(u.uView, glW, glH, L.u, eLev.v);
  glDrawFullscreen();

  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.useProgram(G.ridge.prog); u = G.ridge.u;
  var seg = Math.min(COLS * 2, Math.max(120, Math.round((L.x1 - L.x0) * sc / 2.5)));
  gl.uniform1i(u.uPaperTex, 1); gl.uniform1i(u.uHist, 0);
  glBindTex(0, G.hist);
  gl.uniform3fv(u.uPaper, cPaper); gl.uniform4f(u.uView, glW, glH, L.u, eLev.v);
  gl.uniform4f(u.uPlot, L.x0, L.x1, L.top, L.sp);
  gl.uniform4f(u.uRow, head, acc / TICK, L.n, printed);
  gl.uniform4f(u.uShape, L.amp, seg, idl, T);
  gl.uniform4f(u.uExt, L.sp * 2.4, L.h * 0.16, L.u * (0.80 + 0.40 * eBass.v), L.u * 0.52);
  gl.uniform3fv(u.uInk, cInk); gl.uniform3fv(u.uAcc, cAcc); gl.uniform3fv(u.uAcc2, cAcc2); gl.uniform3fv(u.uHot, cHot);
  var calm = f.reducedMotion ? 0.35 : 1;
  gl.uniform4f(u.uWave, wavePos[0], waveAmp[0] * calm, wavePos[1], waveAmp[1] * calm);
  gl.uniform4f(u.uMus, Math.min(1, eMid.v * 1.5), Math.min(1, eTreb.v * 1.6), Math.min(1, flash * 1.5), kick.pulse * calm);
  gl.uniform2f(u.uFeather, feather, Math.max(L.u * 3.7, 3.4 * feather));
  gl.bindVertexArray(glEmptyVao());
  gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (seg + 1) * 2, L.n + 1);

  if (sprN) {
    gl.useProgram(G.sprite.prog); u = G.sprite.u;
    gl.uniform1i(u.uAtlas, 0); glBindTex(0, G.atlas);
    gl.uniform4f(u.uView, glW, glH, L.u, 0); gl.uniform2f(u.uFeather, feather, 0);
    gl.bindVertexArray(G.vao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, sprN);
  }
  gl.bindVertexArray(null);
  POST.time = f.reducedMotion ? 0 : T;
  POST.bloom = 0.55 + 0.35 * flash;
  postEnd(POST);
  govEnd(gov, dt);
}

// ---------------------------------------------------------------------------
// Canvas 2D fallback: the same page with plain strokes
// ---------------------------------------------------------------------------
function css(c, k) {
  return 'rgb(' + b8(c[0] * k) + ',' + b8(c[1] * k) + ',' + b8(c[2] * k) + ')';
}
function b8(v) { v = v <= 0 ? 0 : v >= 1 ? 1 : Math.pow(v, 1 / 2.2); return Math.round(v * 255); }
var STEP2D = 4;
// Colour and font strings for the page. Rebuilt only when the theme or the type size moves.
var S2 = { paper: '', ink: '', kick: '', snare: '', title: '', artist: '', unit: 0, titleFont: '', artistFont: '' };
function styles2d() {
  if (colT.changed || !S2.paper) {
    colMix(cInk, colWhite, colT.accent, 0.12); colScale(cInk, cInk, 0.60 / colLuma(cInk));
    cAcc.set(colT.accent); colLift(cAcc, 0.34); cAcc2.set(colT.accent2); colLift(cAcc2, 0.26);
    colMix(cPaper, colWhite, colT.accent, 0.5); colScale(cPaper, cPaper, 0.0055 / colLuma(cPaper));
    S2.paper = css(cPaper, 1); S2.ink = css(cInk, 0.8); S2.kick = css(cAcc, 0.85); S2.snare = css(cAcc2, 0.85);
    S2.title = css(cInk, 0.9); S2.artist = css(cInk, 0.45);
  }
  if (S2.unit !== L.u) {
    S2.unit = L.u;
    S2.titleFont = Math.round(21 * L.u) + 'px ' + SERIF;
    S2.artistFont = 'italic ' + Math.round(13.5 * L.u) + 'px ' + SERIF;
  }
}
function draw2d(f) {
  var ctx = fallbackCtx(f);
  if (!ctx) return;
  var w = f.size.width, h = f.size.height, k, j;
  if (!(w > 0 && h > 0)) return;
  colTheme(f.theme);
  layout(w, h, 1);
  styles2d();
  var paper = S2.paper, liveInk = css(cAcc, 1 + 1.5 * flash), W = L.x1 - L.x0, frac = acc / TICK, ia = idle.v * L.amp * 0.30;
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, w, h);
  ctx.lineJoin = 'round';
  for (k = 0; k <= L.n; k++) {
    var p = k === 0 ? 0 : k - 1 + frac, age = p / (L.n - 1);
    if (age >= 1) break;
    var o = k === 0 ? LIVE : ((head - (k - 1) + ROWS * 2) % ROWS) * STRIDE * 2;
    var base = L.top + p * L.sp, sm = k === 0 ? 0 : hist[o + COLS * 2 + 2], mark = k === 0 ? 0 : Math.max(sm, hist[o + COLS * 2]), q = p / L.n;
    ctx.beginPath();
    ctx.moveTo(L.x0, base);
    var lx = L.x0, ly = base;
    for (j = 0; j < COLS; j += STEP2D) {
      var t = j / (COLS - 1), u = t * 2 - 1, e = 1 - u * u;
      var s = 0.55 + 0.43 * Math.sin(u * 5.2 + q * 2.4 - T * 0.32) * Math.cos(u * 2.3 - q * 4.1 + T * 0.21);
      var x = L.x0 + t * W, y = base - Math.max(0, hist[o + j * 2] + hist[o + j * 2 + 1] * 0.5) * L.amp - ia * s * e * e;
      ctx.quadraticCurveTo(lx, ly, (lx + x) / 2, (ly + y) / 2);
      lx = x; ly = y;
    }
    ctx.lineTo(L.x1, base);
    // The sheet is always solid, or the lines behind would show through it. Only its ink fades.
    ctx.globalAlpha = 1;
    ctx.fillStyle = paper;
    ctx.fill();
    var bd = (p - wavePos[0]) / 1.7, bd2 = (p - wavePos[1]) / 1.7;
    var band = waveAmp[0] * Math.exp(-bd * bd) + waveAmp[1] * Math.exp(-bd2 * bd2);
    ctx.globalAlpha = k === 0 ? 1 : Math.min(1, (1 - 0.72 * age) * (1 + band) + 0.3 * mark * (1 - age)) * Math.min(1, (1 - age) * 8);
    ctx.strokeStyle = k === 0 ? liveInk : mark > 0 ? (sm > 0 ? S2.snare : S2.kick) : S2.ink;
    ctx.lineWidth = L.u * (k === 0 ? 2 : mark > 0 ? 1.5 : 1.1);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  if (L.text && f.track && f.track.title) {
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = S2.title;
    ctx.font = S2.titleFont;
    ctx.fillText(String(f.track.title), 22 * L.u, 24 * L.u, w * 0.34);
    ctx.fillStyle = S2.artist;
    ctx.font = S2.artistFont;
    ctx.fillText(String(f.track.artist || ''), 22 * L.u, 45 * L.u, w * 0.34);
  }
}

viz.on('frame', function (f) {
  if (!f || !f.size) return;
  var dt = f.dt;
  if (!(dt > 0)) dt = 0.016; else if (dt > 0.25) dt = 0.25;
  stepAudio(f, dt);
  if (gl && !glFailed) {
    if (glFrame()) drawGL(f, dt);
    if (!glFailed) return;
  }
  draw2d(f);
});
