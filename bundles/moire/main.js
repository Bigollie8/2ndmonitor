// Moire: two sheets of finely ruled glass slide over each other. Nothing in the
// file draws the large glowing bands: they are the interference (the "beat")
// between the two sets of rings, lit as if it were folded silk.
//
// One full-screen pass plus bloom. All motion lives in step(), shared by the
// WebGL picture and the Canvas 2D fallback. The //// KIT blocks are copied from
// docs/viz-kit/kit.js.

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

// ---------------------------------------------------------------- motion
// Lengths are counted in ring periods, which is what the eye sees: sliding a
// sheet by one period moves every band by one whole band. Speeds are therefore
// capped in periods per second, or the bands would strobe.
var TAU = Math.PI * 2;
var NK = 3, NS = 2;
var envBass = envNew(0.05, 0.32), envSlow = envNew(0.35, 0.9), envMid = envNew(0.08, 0.45), envTre = envNew(0.03, 0.25), envLev = envNew(0.12, 0.8);
var kick = beatNew(0.26), snare = beatNew(0.3), hat = beatNew(0.15, 0.07), idle = idleNew();
var M = {
  t: 0,          // clock
  sep: 3.6,        // distance between the two centres, in periods
  ang: 0,        // direction of that separation
  flow: 0,       // phase of sheet B: bands stream outward
  line: 0,       // phase of the straight ruling
  rot: 0.35,     // its angle
  eps: 0.03,     // how much coarser sheet B is than sheet A
  zoom: 1,       // ring spacing
  light: 0.6,    // angle of the light that glides over the grooves
  petals: 0,
  soft: 1        // 1 normally, lower with reducedMotion
};
// Travelling ripples: radius (in short sides), strength. xy per slot, kicks then snares.
var ripples = new Float32Array((NK + NS) * 2);
var ripAge = new Float32Array(NK + NS).fill(9), ripAmp = new Float32Array(NK + NS);
var nextK = 0, nextS = 0;

function clampStep(from, to, max) { var d = to - from; return from + (d > max ? max : d < -max ? -max : d); }

function step(f, dt) {
  var b = f.bands || {}, o = f.onset || {}, i, c = M;
  c.soft = f.reducedMotion ? 0.45 : 1;
  var bins = viz.bins(16), low = ((bins[0] || 0) + (bins[1] || 0) + (bins[2] || 0)) / 3;
  low = low * 0.6 + (b.bass || 0) * 0.55;
  envStep(envBass, Math.max(0, low - 0.04), dt);
  envStep(envSlow, envBass.v, dt);
  envStep(envMid, b.mid || 0, dt);
  envStep(envTre, b.treble || 0, dt);
  envStep(envLev, f.level || 0, dt);
  beatStep(kick, o.kick || 0, dt, 0.28);
  beatStep(snare, o.snare || 0, dt, 0.2);
  beatStep(hat, o.hat || 0, dt, 0.1);
  idleStep(idle, f.level || 0, dt);
  audSpectrum(f, dt, 0.025, 0.22);

  var s = c.soft;
  c.t += dt;
  // Quiet music keeps the sheets nearly aligned: a few broad bands. Bass pulls
  // them apart: many bands, fanning out between the two centres.
  var want = 3.4 + 1.2 * Math.sin(c.t * 0.31) + (envMid.v * 6 + envSlow.v * 15) * (0.5 + 0.5 * s);
  c.sep = clampStep(c.sep, c.sep + (want - c.sep) * expK(dt, 0.4), 1.7 * s * dt + 0.0001);
  c.ang = 0.42 * s * Math.sin(c.t * 0.13) + 0.1 * Math.sin(c.t * 0.29 + 1.0);
  c.flow += dt * s * (0.14 + 0.8 * envBass.v);
  c.line += dt * s * (0.12 + 1.3 * envMid.v);
  c.rot += dt * s * (0.004 + 0.012 * envMid.v);
  c.eps = 0.034 + 0.012 * Math.sin(c.t * 0.21 + 2.0);
  c.zoom += (1 + envSlow.v * 0.16 * s - c.zoom) * expK(dt, 0.3);
  c.light += dt * s * (0.16 + 0.5 * envLev.v);
  c.petals += (Math.min(1, envTre.v * 1.8) * s - c.petals) * expK(dt, 0.35);

  if (kick.hit) { ripAge[nextK] = 0; ripAmp[nextK] = Math.min(1, 0.45 + kick.strength) * s; nextK = (nextK + 1) % NK; }
  if (snare.hit) { ripAge[NK + nextS] = 0; ripAmp[NK + nextS] = Math.min(1, 0.4 + snare.strength) * s; nextS = (nextS + 1) % NS; }
  for (i = 0; i < NK + NS; i++) {
    ripAge[i] = Math.min(9, ripAge[i] + dt);
    var isK = i < NK, life = isK ? 1.0 : 0.6, x = ripAge[i] / life;
    ripples[i * 2] = ripAge[i] * (isK ? 1.55 : 1.5) + 0.05;
    ripples[i * 2 + 1] = x < 1 ? ripAmp[i] * (1 - x) * (1 - x * x) : 0;
  }
}

// ---------------------------------------------------------------- WebGL
var FS_MOIRE = [
  '#version 300 es',
  'precision highp float;',
  'uniform vec2 uRes;',
  'uniform vec2 uCA, uCB;',        // the two centres, px
  'uniform vec4 uPer;',            // period A, period B, period C, short side (px)
  'uniform vec4 uPh;',             // flow, line phase, petals, max band order
  'uniform vec4 uRot;',            // cos, sin of ruling; cos, sin of light
  'uniform vec2 uRip[5];',
  'uniform float uSpecMean;',            // average of the spectrum: only peaks light up
  'uniform vec4 uMus;',            // level, mid, hat, kick
  'uniform vec3 uColA, uColB, uColF, uColC, uBg, uHot;',
  GLSL_AUDIO,
  'in vec2 vUv;',
  'out vec4 o;',
  'const float TAU = 6.2831853;',
  // How well a grating survives sampling: 0 = finer than the pixels, 1 = sharp.
  'float resolved(float p){ return smoothstep(2.5, 4.0, p); }',
  // Coverage of a periodic line. ph in periods (lines at integers), p = the REAL
  // local period in px (one over the phase's screen-space gradient, so relief,
  // petals and ripples count), duty = half width as a part of the period.
  // Where the period is too fine for the pixels the line becomes its own exact
  // average (the integral of the same profile over half a period), so the tone
  // holds and nothing crawls.
  'float edgeInt(float t){ return t - t * t * t + 0.5 * t * t * t * t; }',
  'float rule(float ph, float p, float duty){',
  '  float w = duty * p, half_ = 0.5 * p;',
  '  float d = abs(fract(ph + 0.5) - 0.5) * p;',
  '  float gain = min(1.0, w + 0.35);',
  '  float c = 1.0 - smoothstep(w - 0.75, w + 0.75, d);',
  '  float t0 = clamp((0.75 - w) / 1.5, 0.0, 1.0), t1 = clamp((half_ - w + 0.75) / 1.5, 0.0, 1.0);',
  '  float mean = (clamp(w - 0.75, 0.0, half_) + 1.5 * (edgeInt(t1) - edgeInt(t0))) / half_;',
  '  return gain * mix(mean, c, resolved(p));',
  '}',
  // Local period in px of a continuous phase.
  'float periodPx(float ph){ return 1.0 / max(length(vec2(dFdx(ph), dFdy(ph))), 1e-4); }',
  'float hash(vec2 p){ vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }',
  'float bump(float r, vec2 k, float w){ float x = (r - k.x) / w; return k.y * exp(-x * x); }',
  'void main(){',
  '  vec2 px = gl_FragCoord.xy;',
  '  vec2 a = px - uCA, b = px - uCB;',
  '  float ra = length(a), rb = length(b);',
  '  vec2 ua = a / max(ra, 1.0), ub = b / max(rb, 1.0);',
  '  float S = uPer.w;',
  // Ripples: a kick bends sheet A outward from its centre, a snare sheet B.
  '  float sa = ra / S, sb = rb / S;',
  '  float wk = bump(sa, uRip[0], 0.12) + bump(sa, uRip[1], 0.12) + bump(sa, uRip[2], 0.12);',
  '  float ws = bump(sb, uRip[3], 0.07) + bump(sb, uRip[4], 0.07);',
  // Phases of the two ring sheets. Treble gives sheet B twelve faint petals.
  '  float th = rb > 0.5 ? atan(b.y, b.x) : 0.0;',
  '  float pet = uPh.z * 0.42 * cos(th * 12.0) * smoothstep(0.03, 0.3, sb);',
  '  float fa = ra / uPer.x + wk * 1.25;',
  '  float fb = rb / uPer.y - uPh.x + pet + ws * 0.9;',
  // The beat: whole numbers are where the two sheets coincide.
  '  float beat = fa - fb;',
  '  vec2 g = ua / uPer.x - ub / uPer.y;',
  '  float gm = length(g);',
  '  float bandPx = 1.0 / max(gm, 1e-5);',
  '  float open = smoothstep(0.9, 3.4, bandPx / uPer.x);',   // 0 where bands are too fine to read
  '  float cs = cos(beat * TAU), sn = sin(beat * TAU);',
  '  float crest = max(0.0, 0.5 + 0.5 * cs);',
  // The bands as relief: the rulings ride over them, crowding on one flank.
  '  float lift = cs * open;',
  '  vec2 n = g / (gm + 0.0012);',
  '  float side = sn * dot(n, uRot.zw) * open;',             // -1 shaded flank .. 1 lit flank
  '  fa += lift * 0.24; fb += lift * 0.24;',
  // Straight ruling underneath, with its own (parabolic) bands against sheet A.
  '  vec2 c0 = px - uRes * 0.5;',
  '  float fc = dot(c0, uRot.xy) / uPer.z + uPh.y;',
  '  float bc = fa - fc;',
  '  float gc = length(ua / uPer.x - uRot.xy / uPer.z) * uPer.x;',
  '  float crestC = (0.5 + 0.5 * cos(bc * TAU)) * (1.0 - smoothstep(0.3, 1.0, gc));',
  // Spectrum: each band order listens to its own part of the music.
  '  float ord = abs(beat - uPh.x) / uPh.w;',
  '  float hear = spec(clamp(ord * 0.9 + 0.02, 0.0, 0.98));',
  '  float hearR = spec(clamp(sa * 0.62, 0.0, 0.98));',
  // Line weights: engraved lines swell on the crest and with their frequency.
  '  float base = uPer.x * 0.085;',
  '  float wA = base * (0.62 + 0.9 * crest * open + 0.9 * hearR);',
  '  float wB = base * (0.55 + 0.9 * crest * open);',
  // Widths stay a share of the period, so lines still crowd on the folds.
  '  float pA = periodPx(fa), pB = periodPx(fb);',
  '  float lA = rule(fa, pA, wA / uPer.x);',
  '  float lB = rule(fb, pB, wB / uPer.y);',
  '  float shB = rule(fb - 0.17, pB, wB * 2.2 / uPer.y);',         // sheet B's soft shadow on A
  '  float lC = rule(fc, uPer.z, base * 0.6 / uPer.z);',
  // Light gliding over concentric grooves: the bow-tie glint of ruled glass.
  '  float ta = dot(vec2(-ua.y, ua.x), uRot.zw), tb = dot(vec2(-ub.y, ub.x), vec2(-uRot.w, uRot.z));',
  '  float gA = exp(-ta * ta * 22.0), gB = exp(-tb * tb * 30.0);',
  '  float lev = uMus.x;',
  '  float glow = pow(crest, mix(3.0, 6.0, uMus.z)) * open;',
  '  float peak = max(0.0, hear - uSpecMean * 0.8);',
  '  float power = 0.30 + 0.34 * lev + 1.7 * peak;',
  '  float lit = 0.12 + 0.88 * smoothstep(-0.9, 0.75, side);',
  // Colour drifts along the band orders, so neighbours never quite match.
  '  float hue = 0.5 + 0.5 * cos(beat * TAU / 7.0 + sa * 1.4);',
  '  vec3 band = mix(uColF, uColA, hue);',
  '  float pool = exp(-dot(c0, c0) / dot(uRes, uRes) * 3.2);',
  // A lamp between the centres, flaring with the kick: the picture's hot middle.
  '  float lamp = 1.0 / (1.0 + dot(c0, c0) / (S * S) * 5.0);',
  '  float key = 0.62 + (0.5 + 0.75 * lev + 0.9 * uMus.w) * lamp;',
  '  power *= key; lit *= 0.75 + 0.35 * key;',
  '  vec3 col = uBg * (0.35 + 0.9 * pool);',
  '  col += band * (glow * power * 0.15 + max(side, 0.0) * 0.045 * (0.5 + lev)) * (0.4 + 0.7 * pool);',
  '  col += uColC * crestC * (0.012 + 0.06 * uMus.y);',
  '  col += uColC * lC * (0.05 + 0.22 * uMus.y) * (0.35 + crestC);',
  '  float near = mix(0.34, 1.0, open);',
  '  vec3 inkA = uColA * (0.13 + 0.06 * lev + gA * 0.55 + max(0.0, hearR - uSpecMean) * 1.1) * lit * near + band * glow * (0.35 + 0.65 * lit) * power * 1.15;',
  '  vec3 inkB = uColB * (0.085 + 0.04 * lev + gB * 0.3) * lit * near + mix(band, uHot, 0.22) * glow * (0.35 + 0.65 * lit) * power * 0.75;',
  '  inkA += mix(band, uHot, 0.4) * wk * 1.5; inkB += uHot * ws * 1.0;',
  // A narrow polished highlight along the lit shoulder of every fold.
  '  float gloss = pow(max(0.0, side), 7.0) * (0.25 + 0.5 * lev);',
  '  inkA += uHot * gloss * 0.8; inkB += uHot * gloss * 0.6;',
  '  col *= 1.0 - 0.35 * lB;',
  '  col += inkA * lA * (1.0 - 0.55 * shB * (1.0 - lB) * (1.0 - glow));',
  '  col += inkB * lB;',
  // Glints where a line of A crosses a line of B on a crest: the hats.
  // (Only where both rulings are sharp: the cells would be pixel noise otherwise.)
  '  vec2 cell = vec2(floor(fa + 0.5), floor(fb + 0.5));',
  '  float tw = hash(cell) * resolved(pA) * resolved(pB);',
  '  col += uHot * lA * lB * glow * step(0.72, tw) * (0.2 + 7.0 * uMus.z) * (0.4 + hear);',
  // Registration marks: a hairline cross and a graduated ring at each centre.
  '  float R = min(uPer.x * 5.0, S * 0.12);',
  '  for (int i = 0; i < 2; i++) {',
  '    vec2 q = i == 0 ? a : b; float r = i == 0 ? ra : rb;',
  '    float an = r > 0.5 ? atan(q.y, q.x) / TAU * 60.0 : 0.0;',
  '    float maj = step(abs(fract(an / 5.0 + 0.5) - 0.5), 0.12);',
  '    float gap = TAU * r / 60.0;',               // px between ticks: too close becomes an even tone
  '    float tick = 1.0 - smoothstep(0.1, 1.1, abs(fract(an + 0.5) - 0.5) * gap);',
  '    tick = mix(min(1.0, 1.2 / max(gap, 0.01)), tick, resolved(gap));',
  '    tick *= clamp(r - R + 0.5, 0.0, 1.0) * clamp(R * (1.09 + 0.08 * maj) - r + 0.5, 0.0, 1.0);',
  '    float cr = (1.0 - smoothstep(0.0, 1.0, min(abs(q.x), abs(q.y)))) * clamp(R * 0.42 - r + 0.5, 0.0, 1.0) * clamp(r - uPer.x * 0.25 + 0.5, 0.0, 1.0);',
  '    float veil = 1.0 - smoothstep(R * 0.95, R * 1.25, r);',
  '    float ring = 1.0 - smoothstep(0.1, 1.1, abs(r - R));',
  '    col *= 1.0 - 0.8 * veil;',
  '    col += (i == 0 ? uColA : uColB) * (tick + cr + ring) * (0.45 + 1.2 * uMus.w);',
  '    col += uHot * (1.0 - smoothstep(0.0, uPer.x * 0.2, r)) * (0.8 + 4.0 * uMus.w);',
  '  }',
  '  o = vec4(max(col, 0.0), 1.0);',
  '}'
].join('\n');

var G = null, glFailed = false, builtGen = -1;
var gov = govNew({ budgetMs: 8, steps: [1, 0.88, 0.76, 0.66] });
var POST = { exposure: 1.15, bloom: 0.75, threshold: 0.85, knee: 0.5, radius: 1, vignette: 0.5, grain: 0.025, aberration: 0.0016, saturation: 1.05, time: 0 };
var cB = new Float32Array(3), cF = new Float32Array(3);

function buildGL() {
  postInit({ samples: 0, levels: 5, depth: false });
  return { p: glProgram(GLSL_FULLSCREEN_VS, FS_MOIRE, 'moire') };
}

function drawGL(f, dt) {
  if (builtGen !== glGen) {
    try { G = buildGL(); builtGen = glGen; }
    catch (e) { if (gl.isContextLost()) return; glFailed = true; console.error('moire: ' + e.message); return; }
  }
  colTheme(f.theme);
  colMix(cB, colT.accent2, colWhite, 0.6);
  cF.set(colT.accent2);
  govBegin(gov);
  // The lines need real pixels, but not more than about five million of them.
  var k = Math.min(1, Math.sqrt(5e6 / (glW * glH))) * gov.scale;
  postResize(Math.round(glW * k), Math.round(glH * k));
  audTexUpdate(f);
  postBegin();
  gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND);
  var w = post.scene.w, h = post.scene.h, S = Math.min(w, h), u = G.p.u, c = M;
  var per = Math.max(5, S * 0.0135) * c.zoom;
  var ang = c.ang + (h > w ? Math.PI / 2 : 0), dx = Math.cos(ang) * c.sep * per * 0.5, dy = Math.sin(ang) * c.sep * per * 0.5;
  gl.useProgram(G.p.prog);
  gl.uniform2f(u.uRes, w, h);
  gl.uniform2f(u.uCA, w * 0.5 - dx, h * 0.5 - dy);
  gl.uniform2f(u.uCB, w * 0.5 + dx, h * 0.5 + dy);
  gl.uniform4f(u.uPer, per, per * (1 + c.eps), per * 1.06, S);
  gl.uniform4f(u.uPh, c.flow % 448, c.line % 1, c.petals, c.sep + 4);
  gl.uniform4f(u.uRot, Math.cos(c.rot), Math.sin(c.rot), Math.cos(c.light), Math.sin(c.light));
  gl.uniform2fv(u.uRip, ripples);
  var mean = 0; for (var i = 0; i < 64; i++) mean += audSpec[i] / 64;
  gl.uniform1f(u.uSpecMean, mean);
  gl.uniform4f(u.uMus, Math.min(1, envLev.v * 1.5), Math.min(1, envMid.v * 1.4), Math.min(1, hat.pulse * 2) * c.soft, kick.pulse * c.soft);
  gl.uniform3fv(u.uColA, colT.accent);
  gl.uniform3fv(u.uColB, cB);
  gl.uniform3fv(u.uColF, cF);
  gl.uniform3fv(u.uColC, colT.support);
  gl.uniform3fv(u.uBg, colT.bg);
  gl.uniform3fv(u.uHot, colT.hot);
  gl.uniform1i(u.uSpec, 0);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, audTex.spec);
  glDrawFullscreen();
  POST.time = c.t % 1000;
  postEnd(POST);
  govEnd(gov, dt);
}

// ---------------------------------------------------------------- Canvas 2D
// The same two sheets with real arcs. No extracted glow: here the bands are
// only what the lines make by themselves.
var css = { k0: '', k1: '', a: '', b: '', bg: '' };
function cssRgb(c, k) {
  var s = 'rgb(';
  for (var i = 0; i < 3; i++) s += Math.round(255 * Math.pow(Math.min(1, c[i] * k), 1 / 2.2)) + (i < 2 ? ',' : ')');
  return s;
}
function rings(ctx, x, y, per, phase, count, from, to) {
  ctx.beginPath();
  for (var i = Math.floor(count * from); i < count * to; i++) {
    var r = (i + phase) * per;
    if (r < 0.5) continue;
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  }
  ctx.stroke();
}
function draw2d(f) {
  var ctx = fallbackCtx(f);
  if (!ctx) return;
  var w = f.size.width, h = f.size.height, c = M, i;
  if (!(w > 0 && h > 0)) return;
  colTheme(f.theme);
  if (css.k0 !== colT.k0 || css.k1 !== colT.k1) {
    css.k0 = colT.k0; css.k1 = colT.k1;
    colMix(cB, colT.accent2, colWhite, 0.6);
    css.a = cssRgb(colT.accent, 1); css.b = cssRgb(cB, 1); css.bg = cssRgb(colT.bg, 0.6);
  }
  var far = Math.sqrt(w * w + h * h) * 0.5;
  var per = Math.max(5, Math.min(w, h) * 0.0135, far / 90) * c.zoom;
  var ang = c.ang + (h > w ? Math.PI / 2 : 0), dx = Math.cos(ang) * c.sep * per * 0.5, dy = Math.sin(ang) * c.sep * per * 0.5;
  var count = Math.ceil(far / per + c.sep), lev = Math.min(1, envLev.v * 1.5);
  ctx.globalAlpha = 1;
  ctx.fillStyle = css.bg;
  ctx.fillRect(0, 0, w, h);
  ctx.lineWidth = 0.8;
  // the straight ruling
  var cr = Math.cos(c.rot), sr = Math.sin(c.rot), n = Math.ceil(far / per);
  ctx.strokeStyle = css.a;
  ctx.globalAlpha = 0.07 + 0.16 * Math.min(1, envMid.v);
  ctx.beginPath();
  for (i = -n; i <= n; i++) {
    var q = (i + c.line % 1) * per * 1.06;
    ctx.moveTo(w * 0.5 + cr * q - sr * far, h * 0.5 + sr * q + cr * far);
    ctx.lineTo(w * 0.5 + cr * q + sr * far, h * 0.5 + sr * q - cr * far);
  }
  ctx.stroke();
  // sheet A in eight zones, each as bright as its part of the spectrum
  ctx.lineWidth = Math.max(1, per * 0.22);
  for (i = 0; i < 8; i++) {
    ctx.globalAlpha = Math.min(1, 0.4 + 0.15 * lev + 0.45 * audSpec[i * 7 + 2]);
    rings(ctx, w * 0.5 - dx, h * 0.5 - dy, per, 0, count, i / 8, (i + 1) / 8);
  }
  ctx.strokeStyle = css.b;
  ctx.globalAlpha = 0.42 + 0.2 * lev;
  rings(ctx, w * 0.5 + dx, h * 0.5 + dy, per * (1 + c.eps), c.flow % 1, count, 0, 1);
  // kick and snare: a bright wave running out over the rings
  for (i = 0; i < NK + NS; i++) {
    if (ripples[i * 2 + 1] < 0.01) continue;
    var sgn = i < NK ? -1 : 1, at = ripples[i * 2] * Math.min(w, h) / per;
    ctx.strokeStyle = i < NK ? css.a : css.b;
    ctx.globalAlpha = Math.min(1, ripples[i * 2 + 1]);
    ctx.beginPath();
    for (var j = 0; j < 5; j++) {
      var rr = (Math.floor(at) + j) * per;
      ctx.moveTo(w * 0.5 + sgn * dx + rr, h * 0.5 + sgn * dy);
      ctx.arc(w * 0.5 + sgn * dx, h * 0.5 + sgn * dy, rr, 0, TAU);
    }
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

viz.on('frame', function (f) {
  if (!f || !f.size) return;
  var dt = f.dt;
  if (!(dt > 0)) dt = 0.016; else if (dt > 0.25) dt = 0.25;
  step(f, dt);
  if (gl && !glFailed) { if (glFrame()) drawGL(f, dt); if (!glFailed) return; }
  draw2d(f);
});
