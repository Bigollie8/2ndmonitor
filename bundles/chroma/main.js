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
//   u.<name> is the location of every selected uniform (arrays without "[0]").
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


// CHROMA / Glass harmonic memory. The legacy chroma measurement is unchanged.
var NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B', '\u2014'];
var chroma = new Float32Array(12), values = new Float32Array(12), peaks = new Float32Array(12);
var history = new Uint8Array(256 * 12 * 2), head = 0, historyClock = 0, historyCount = 0, historyDirty = true;
var best = 0, second = 0, third = 0, quiet = 10, T = 0, displayBest = 12;
var bass = envNew(.05,.4), mid = envNew(.06,.3), treble = envNew(.025,.2), level = envNew(.12,.6);
var kick = beatNew(), snare = beatNew(), hat = beatNew(.16);
var kickAge = 1;
var SHARP = [false,true,false,true,false,false,true,false,true,false,true,false];
var gov = govNew({budgetMs: 6}), G = null, builtGen = -1, failed = false;
var POST = {exposure: 1.05, bloom: .45, threshold: .7, knee: .45, radius: 1, vignette: .28, grain: .012, aberration: 0, saturation: 1, time: 0};
var layout = {w:0,h:0,x:0,y:0,r:0,tall:0,tapeY:0};
function arrange(w,h) {
  layout.w=w; layout.h=h; layout.tall=w/h<1.05?1:0;
  layout.x=w*.5;
  layout.r=layout.tall?Math.min(w*.36,h*.55/2/1.3):Math.min(w*.36,h*.36);
  layout.y=layout.tall?Math.max(12,Math.min(28,h*.035))+layout.r*1.27:h*.5;
  layout.tapeY=layout.y+layout.r*1.32+12;
}
function stepAudio(f,dt) {
  T+=dt;
  var bins=viz.bins(48), k=Math.min(1,Math.min(.1,Math.max(.001,dt))*6);
  // Keep exactly the original 48-bin fold, gain, smoothing and argmax.
  for(var p=0;p<12;p++) {
    var sum=0;
    for(var i=p;i<48;i+=12) sum+=bins[i]||0;
    chroma[p]+=(sum*.25-chroma[p])*k;
    values[p]=Math.max(0,Math.min(1,chroma[p]*1.8));
    peaks[p]=Math.max(values[p],peaks[p]-dt*.25);
  }
  best=0;
  for(var b=1;b<12;b++) if(chroma[b]>chroma[best])best=b;
  second=best===0?1:0;
  for(var j=0;j<12;j++) if(j!==best&&chroma[j]>chroma[second])second=j;
  third=0; while(third===best||third===second)third++;
  for(var q=0;q<12;q++) if(q!==best&&q!==second&&chroma[q]>chroma[third])third=q;
  quiet=(f.level||0)>.015?0:quiet+dt;
  if(quiet<3)displayBest=best;else displayBest=12;
  var bands=f.bands||{},on=f.onset||{};
  bass.a=f.reducedMotion?.35:.05; bass.r=f.reducedMotion?.8:.4;
  envStep(bass,bands.bass||0,dt);envStep(mid,bands.mid||0,dt);
  envStep(treble,bands.treble||0,dt);envStep(level,f.level||0,dt);
  beatStep(kick,on.kick||0,dt,.22);beatStep(snare,on.snare||0,dt,.18);beatStep(hat,on.hat||0,dt,.12);
  kickAge=kick.hit?0:kickAge+dt;
  historyClock+=dt;
  while(historyClock>=1/12.8) {
    historyClock-=1/12.8;head=(head+1)%256;historyCount=Math.min(256,historyCount+1);historyDirty=true;
    // Display-only contrast: preserve the raw fold above, even when display gain clips.
    var mean=0;for(var m=0;m<12;m++)mean+=chroma[m]/12;
    var spread=Math.max(.025,chroma[best]-mean);
    for(var n=0;n<12;n++){
      var at=(n*256+head)*2;
      history[at]=quiet>1?0:Math.round(Math.max(0,Math.min(1,(chroma[n]-mean*.85)/(spread+mean*.15)))*255);
      history[at+1]=quiet>1?0:n===best?255:0;
    }
  }
}
var FS_CHROMA = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 o;
uniform vec4 uLayout;
uniform vec4 uSize;
uniform vec4 uAudio;
uniform vec4 uBeat;
uniform vec4 uState;
uniform vec4 uHistory;
uniform vec4 uNotes;
uniform float uValue[12];
uniform float uPeak[12];
uniform vec3 uA,uB,uBg,uHot;
uniform sampler2D uTape,uAtlas,uWave;
const float PI=3.14159265359;
const float TAU=6.28318530718;
float line(float d,float width,float aa){return 1.-smoothstep(width,width+aa,abs(d));}
float disc(float d,float r,float aa){return 1.-smoothstep(r-aa,r+aa,d);}
float glyph(float n,vec2 p,vec2 size){
 vec2 uv=p/size+.5;
 if(any(lessThan(uv,vec2(.01)))||any(greaterThan(uv,vec2(.99))))return 0.;
 vec2 cell=vec2(mod(n,8.),floor(n/8.));
 return texture(uAtlas,(cell+uv)/vec2(8.,4.)).a;
}
float caption(float row,vec2 p,vec2 size){
 vec2 uv=p/size+.5;
 if(any(lessThan(uv,vec2(0.)))||any(greaterThan(uv,vec2(1.))))return 0.;
 return texture(uAtlas,vec2(uv.x,.5+row*.125+uv.y*.125)).a;
}
vec2 hvalue(float age,float lane){
 float slot=mod(uHistory.x-age*12.8+256.,256.);
 vec2 v=texture(uTape,vec2((slot+.5)/256.,(lane+.5)/12.)).rg;
 return v*(1.-smoothstep(uHistory.z-1.,uHistory.z,age*12.8));
}
void main(){
 vec2 px=vec2(vUv.x,1.-vUv.y)*uSize.xy;
 vec2 p=(px-uLayout.xy)/uLayout.z;
 float aa=1.2/uLayout.z;
 float r=length(p),a=mod(atan(p.x,-p.y)+TAU,TAU);
 float idx=min(11.,floor(a/TAU*12.)), phase=fract(a/TAU*12.);
 int note=int(idx);
 float v=uValue[note], peak=uPeak[note];
 float selected=1.-step(.5,abs(idx-uNotes.x));
 vec3 col=uBg*.55+vec3(.0015);
 // Broad illumination stays behind the instrument; the tape is farther back.
 col+=uB*(.009+.15*uAudio.x)*exp(-dot(p,p)/(.95+uAudio.x*2.));
 col+=uA*(.006+.028*uAudio.w)*exp(-pow(p.y*.65,2.))*exp(-abs(p.x)*.22);
 float lane,age,lanePos,tapeGate;
 if(uLayout.w<.5){
   float edge=uLayout.z*sqrt(max(.08,1.18*1.18-p.y*p.y));
   float span=max(1.,uSize.x*.5-edge-18.);
   age=(abs(px.x-uLayout.x)-edge)/span*20.;
   lanePos=(px.y/uSize.y-.11)/.78*12.;lane=clamp(floor(lanePos),0.,11.);
   tapeGate=smoothstep(-.4,.15,age)*(1.-smoothstep(17.,20.,age))*step(0.,lanePos)*step(lanePos,12.);
 }else{
   age=(px.y-uSize.z)/max(1.,uSize.y-32.-uSize.z)*20.;
   lanePos=(px.x-uSize.x*.1)/(uSize.x*.8)*12.;lane=clamp(floor(lanePos),0.,11.);
   tapeGate=smoothstep(-.4,.3,age)*(1.-smoothstep(17.,20.,age))*step(0.,lanePos)*step(lanePos,12.);
 }
 if(tapeGate>0.&&uSize.y>200.){
   vec2 value=hvalue(max(0.,age-uHistory.y),lane);
   float winner=smoothstep(.15,.85,value.g);
   float d=fract(lanePos)-.5;
   float natural=step(.5,abs(lane-1.))*step(.5,abs(lane-3.))*step(.5,abs(lane-6.))*step(.5,abs(lane-8.))*step(.5,abs(lane-10.));
   vec3 ink=mix(uB,uA,natural);
   float width=.012+pow(value.r,2.)*.025+winner*.065;
   float blur=.012+age*.001;
   float beam=1.-smoothstep(width,width+blur,abs(d));
   float filled=exp(-d*d/(.009+winner*.025));
   float fade=exp(-age*.035);
   col+=ink*tapeGate*(.008*line(d,.004,.012)+fade*(beam*(.015+pow(value.r,3.)*.14+winner*.85)+filled*(value.r*.014+winner*.10)));
   col+=ink*tapeGate*exp(-age*age*3.)*filled*(.025+winner*.3);
 }
 // A soft shadow separates the round instrument from the history plane.
 float shadow=disc(length(p-vec2(.02,.045)),1.25,.12);
 col*=1.-shadow*.8;
 float well=disc(r,1.105,aa);
 vec3 body=mix(uBg*.3+vec3(.004),uA*.009,clamp(.5-p.y*.4,0.,1.));
 float brushed=.5+.5*sin(r*1400.);
 body+=vec3(.0012)*brushed;
 col=mix(col,body,well);
 // Machined bezel: a dark groove between two fine reflection rings.
 float light=.24+.76*pow(.5+.5*cos(a-5.6),5.);
 col+=mix(uB,uHot,.4)*line(r-1.105,.002,aa)*light*.6;
 col+=uA*line(r-1.075,.0015,aa)*(.09+uAudio.x*.07+uBeat.y*.65);
 col+=uHot*line(r-1.012,.001,aa)*.10;
 col+=uB*exp(-pow((r-1.09)*42.,2.))*uBeat.y*.32;
 float tickAngle=abs(fract(a/TAU*120.+.5)-.5);
 float major=1.-step(.6,mod(floor(a/TAU*120.+.5),10.));
 float ticks=(1.-smoothstep(.045,.105,tickAngle))*step(1.026,r)*step(r,1.043+major*.020);
 float glint=pow(max(0.,cos(a-uState.x*.31)),28.);
 float sparkle=pow(max(0.,cos(a*7.-uState.y*2.39996)),90.)*uBeat.z;
 col+=mix(uB,uHot,.3)*ticks*(.12+major*.15+glint*.3+uBeat.y*1.5+sparkle*5.);
 // Capacity wells make the radial measurement readable even in silence.
 float angular=min(phase,1.-phase)*TAU/12.*max(r,.2);
 float sector=step(.42,r)*step(r,1.)*smoothstep(.014,.014+aa,angular);
 float outer=.42+.58*v;
 float dist=max(max(.42-r,r-outer),.014-angular);
 float mask=1.-smoothstep(-aa,aa,dist);
 float radial=clamp((r-.42)/.58,0.,1.);
 vec3 ink=mix(uA,uB,.24*(1.-selected));
 col+=ink*sector*.005;
 // Curved glass: luminous bevel, darker core and narrow moving reflection.
 float bevel=exp(-max(0.,-dist)*110.);
 float side=pow(clamp(phase,0.,1.),8.);
 float sheen=pow(max(0.,cos(a-5.5+sin(uState.x*.12)*.12)),18.);
 float glass=(.025+.14*v+selected*.32)*(1.-radial*.55);
 vec3 material=ink*(glass+bevel*(.06+v*.25+selected*.30)+side*.07);
 material+=ink*uAudio.y*.045;
 material+=ink*exp(-pow((r-.45)*15.,2.))*uBeat.x*.42;
 material+=uHot*exp(-pow((p.y+p.x*.45+.4)*6.,2.))*.055;
 material+=uHot*sheen*(.025+.12*radial)*(.3+uAudio.z);
 float etched=pow(max(0.,cos((r-.42)*TAU*32.)),24.);
 material+=ink*etched*.022;
 col=mix(col,material,mask);
 col+=ink*exp(-abs(dist)*70.)*(.015+v*.045+selected*.06);
 col+=uHot*line(r-outer,.0016,aa)*smoothstep(.018,.03,angular)*mask*(.15+selected*.35);
 float peakR=.42+.58*peak;
 col+=mix(uB,uHot,.5)*line(r-peakR,.001,aa)*step(.032,angular)*(.12+.13*selected)*step(.43,peakR);
 // A recessed hub with a live circular scope, deliberately independent of the meter.
 float hub=disc(r,.385,aa);
 vec3 hubCol=uBg*.3+vec3(.006)+uB*.014*max(0.,.4-p.y);
 col=mix(col,hubCol,hub);
 col+=uHot*line(r-.387,.002+uBeat.x*.003,aa)*(.15+.12*light+uBeat.x*.7);
 float wave=texture(uWave,vec2(a/TAU,.5)).r*2.-1.;
 float scope=.365+wave*.017;
 col+=uA*line(r-scope,.0012,aa)*(.16+.5*uAudio.w);
 col+=uB*exp(-pow((r-.36)*50.,2.))*.018;
 float pulseR=.39+uBeat.w*.74;
 col+=uA*exp(-pow((r-pulseR)/.065,2.))*uBeat.x*.85*step(.385,r);
 float labelAngle=(idx+.5)*TAU/12.;
 vec2 labelPos=vec2(sin(labelAngle),-cos(labelAngle))*1.19;
 float isSharp=step(.5,abs(idx-0.))*step(.5,abs(idx-2.))*step(.5,abs(idx-4.))*step(.5,abs(idx-5.))*step(.5,abs(idx-7.))*step(.5,abs(idx-9.))*step(.5,abs(idx-11.));
 float label=glyph(idx,p-labelPos,vec2(max(18./uLayout.z,.17-isSharp*.015)));
 if(uLayout.z<85.&&isSharp>.5)label=0.;
 col+=mix(uHot,uA,selected*.55)*label*((uLayout.z<85.?.4:.25)+selected*.8);
 float alive=uNotes.w;
 col+=uHot*glyph(uNotes.x,p-vec2(0.,-.015),vec2(.48))*(.30+alive*.6);
 if(uLayout.z>=180.)col+=uB*caption(2.,p-vec2(0.,-.24),vec2(.96,.09))*.5;
 if(uLayout.z>=180.&&uNotes.x<12.){
   col+=uHot*glyph(uNotes.y,p-vec2(-.08,.23),vec2(.092))*.25;
   col+=uHot*glyph(uNotes.z,p-vec2(.08,.23),vec2(.092))*.25;
   col+=uB*disc(length(p-vec2(0.,.23)),.003,aa)*.35;
 }
 // Restrained typography, aligned to the tile rather than attached to the dial.
 if(uLayout.w<.5&&uSize.x>650.&&uSize.y>240.){
   col+=uHot*caption(0.,px-vec2(92.,28.),vec2(320.,20.))*.42;
   col+=uB*caption(3.,px-vec2(uSize.x-103.,uSize.y-25.),vec2(288.,18.))*.28;
 }
 o=vec4(max(col,0.),1.);
}`;
function makeAtlas(cell){
  var c=document.createElement('canvas');c.width=cell*8;c.height=cell*4;
  var x=c.getContext('2d');x.clearRect(0,0,c.width,c.height);x.fillStyle='#ffffff';x.textAlign='center';x.textBaseline='middle';
  x.font='500 '+(cell*.64)+'px "Segoe UI",sans-serif';
  for(var i=0;i<13;i++)x.fillText(NOTES[i],(i%8+.5)*cell,(Math.floor(i/8)+.5)*cell);
  var words=['C H R O M A   /   1 2','H A R M O N I C   M E M O R Y','S T R O N G E S T   N O T E','2 0   S E C O N D   T R A C E'];
  x.font='500 '+(cell*.273)+'px "Segoe UI",sans-serif';
  for(var j=0;j<4;j++)x.fillText(words[j],cell*4,cell*(2.25+j*.5));
  var t=glDataTex(c.width,c.height,gl.RGBA8,gl.RGBA,gl.UNSIGNED_BYTE,gl.LINEAR);
  gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,c);
  return t;
}
function buildGL(cell){
  postInit({samples:0,depth:false,levels:4});
  var result={prog:glProgram(GLSL_FULLSCREEN_VS,FS_CHROMA,'chroma glass'),atlas:makeAtlas(cell),atlasCell:cell,tape:glDataTex(256,12,gl.RG8,gl.RG,gl.UNSIGNED_BYTE,gl.LINEAR)};
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.REPEAT);
  historyDirty=true;
  return result;
}
function drawGL(f,dt){
  arrange(f.size.width,f.size.height);
  var cell=Math.max(128,Math.ceil(layout.r*.48*(f.dpr||1)/64)*64);
  if(builtGen!==glGen){try{G=buildGL(cell);builtGen=glGen;}catch(e){if(gl.isContextLost())return;failed=true;console.error('chroma: '+e.message);return;}}
  colTheme(f.theme);colLift(colT.accent,.22);colLift(colT.accent2,.20);
  if(G.atlasCell!==cell){gl.deleteTexture(G.atlas);G.atlas=makeAtlas(cell);G.atlasCell=cell;}
  govBegin(gov);
  var scale=Math.min(1,1440/glH)*gov.scale;
  postResize(Math.round(glW*scale),Math.round(glH*scale));
  audTexUpdate(f);
  glBindTex(0,G.tape);
  if(historyDirty){gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,256,12,gl.RG,gl.UNSIGNED_BYTE,history);historyDirty=false;}
  glBindTex(1,G.atlas);glBindTex(2,audTex.wave);
  postBegin();gl.disable(gl.DEPTH_TEST);gl.disable(gl.CULL_FACE);gl.disable(gl.BLEND);
  var u=G.prog.u;gl.useProgram(G.prog.prog);
  gl.uniform1i(u.uTape,0);gl.uniform1i(u.uAtlas,1);gl.uniform1i(u.uWave,2);
  gl.uniform4f(u.uLayout,layout.x,layout.y,layout.r,layout.tall);
  gl.uniform4f(u.uSize,layout.w,layout.h,layout.tapeY,0);
  gl.uniform4f(u.uAudio,bass.v,mid.v,treble.v,level.v);
  gl.uniform4f(u.uBeat,f.reducedMotion?0:Math.min(1,kick.strength*1.8)*Math.pow(Math.max(0,1-kickAge/.28),.65),f.reducedMotion?0:snare.pulse,f.reducedMotion?0:hat.pulse,Math.min(1,kickAge/.28));
  gl.uniform4f(u.uState,f.reducedMotion?0:T,hat.count,0,0);
  gl.uniform4f(u.uHistory,head,historyClock,historyCount,0);
  gl.uniform4f(u.uNotes,displayBest,second,third,quiet>0?Math.max(0,1-quiet/3):1);
  gl.uniform1fv(u.uValue,values);gl.uniform1fv(u.uPeak,peaks);
  gl.uniform3fv(u.uA,colT.accent);gl.uniform3fv(u.uB,colT.accent2);gl.uniform3fv(u.uBg,colT.bg);gl.uniform3fv(u.uHot,colT.hot);
  glDrawFullscreen();POST.time=f.reducedMotion?0:T;postEnd(POST);govEnd(gov,dt);
}
var FB={key:'',glow:null,a:'#a0a8af',b:'#b0a8a0',fontR:0,labelFont:'',hubFont:'',captionFont:''};
function fallbackColour(c){
 return 'rgb('+Math.round(Math.pow(Math.min(1,c[0]),1/2.2)*255)+','+Math.round(Math.pow(Math.min(1,c[1]),1/2.2)*255)+','+Math.round(Math.pow(Math.min(1,c[2]),1/2.2)*255)+')';
}
function draw2d(f){
 var ctx=fallbackCtx(f);if(!ctx)return;
 var w=f.size.width,h=f.size.height;if(!(w>0&&h>0))return;
 arrange(w,h);var cx=layout.x,cy=layout.y,r=layout.r;
 colTheme(f.theme);
 if(colT.changed){colLift(colT.accent,.22);colLift(colT.accent2,.20);FB.a=fallbackColour(colT.accent);FB.b=fallbackColour(colT.accent2);}
 var a=FB.a,b=FB.b;
 if(FB.fontR!==r){FB.fontR=r;FB.labelFont=Math.max(11,r*.11)+'px "Segoe UI",sans-serif';FB.hubFont='500 '+r*.33+'px "Segoe UI",sans-serif';FB.captionFont=Math.max(8,r*.039)+'px "Segoe UI",sans-serif';}
 ctx.globalAlpha=1;ctx.fillStyle='#080b0e';ctx.fillRect(0,0,w,h);
 var key=a+'|'+w+'|'+h;
 if(FB.key!==key){FB.key=key;FB.glow=ctx.createRadialGradient(cx,cy,r*.3,cx,cy,r*1.6);FB.glow.addColorStop(0,a);FB.glow.addColorStop(1,'rgba(0,0,0,0)');}
 ctx.globalAlpha=.09+bass.v*.35;ctx.fillStyle=FB.glow;ctx.fillRect(0,0,w,h);
 // A low-cost history path shares the exact same clock and samples as WebGL.
 if(h>200){
  ctx.lineCap='round';
  for(var lane=0;lane<12;lane++){
   ctx.strokeStyle=SHARP[lane]?b:a;
   for(var side=0;side<(layout.tall?1:2);side++){
    var prevX=0,prevY=0;
    for(var j=0;j<128;j++){
     var age=Math.max(0,j/127*20-historyClock),slot=((head-Math.round(age*12.8))%256+256)%256;
     var at=(lane*256+slot)*2,valid=age*12.8<historyCount;
     var value=valid?history[at]/255:0,winner=valid?history[at+1]/255:0;
     var x,y;
     if(layout.tall){x=w*(.1+(lane+.5)/12*.8);y=layout.tapeY+j/127*(h-32-layout.tapeY);}
     else{y=h*(.11+(lane+.5)/12*.78);var edge=r*Math.sqrt(Math.max(.08,1.18*1.18-Math.pow((y-cy)/r,2)));x=cx+(side?1:-1)*(edge+j/127*Math.max(0,w*.5-edge-18));}
     if(j>0){
      var fade=Math.exp(-age*.035)*Math.min(1,(20-age)/2);
      ctx.globalAlpha=Math.max(0,fade*(.025+value*value*.18+winner*.65));
      ctx.lineWidth=1+winner*Math.max(2,h*.006)+value;
      ctx.beginPath();ctx.moveTo(prevX,prevY);ctx.lineTo(x,y);ctx.stroke();
     }
     prevX=x;prevY=y;
    }
   }
  }
 }

 ctx.globalAlpha=1;ctx.beginPath();ctx.arc(cx,cy,r*1.11,0,Math.PI*2);ctx.fillStyle='#0a1014';ctx.fill();
 ctx.strokeStyle=b;ctx.globalAlpha=.38;ctx.lineWidth=1;ctx.stroke();
 for(var q=0;q<12;q++){
  var a0=q*Math.PI/6-Math.PI/2+.03,a1=(q+1)*Math.PI/6-Math.PI/2-.03,am=(a0+a1)*.5;
  var rr=r*(.42+.58*values[q]);
  ctx.beginPath();ctx.arc(cx,cy,r,a0,a1);ctx.arc(cx,cy,r*.42,a1,a0,true);ctx.closePath();ctx.fillStyle=a;ctx.globalAlpha=.045;ctx.fill();
  ctx.beginPath();ctx.arc(cx,cy,rr,a0,a1);ctx.arc(cx,cy,r*.42,a1,a0,true);ctx.closePath();
  ctx.globalAlpha=q===best?.85:.22+values[q]*.35;ctx.fill();ctx.strokeStyle=a;ctx.lineWidth=1;ctx.stroke();
  ctx.beginPath();ctx.arc(cx,cy,r*(.42+.58*peaks[q]),a0+.02,a1-.02);ctx.globalAlpha=.65;ctx.strokeStyle=b;ctx.stroke();
  ctx.font=FB.labelFont;ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillStyle=q===best?'#ffffff':b;ctx.globalAlpha=q===best?1:.55;
  if(r>=85||!SHARP[q])ctx.fillText(NOTES[q],cx+Math.cos(am)*r*1.19,cy+Math.sin(am)*r*1.19);
 }
 ctx.beginPath();
 for(var s=0;s<=128;s++){
  var angle=s/128*Math.PI*2,wa=f.waveform?((f.waveform[(s*8)%1024]||128)-128)/128:0,rad=r*(.365+wa*.017);
  var sx=cx+Math.sin(angle)*rad,sy=cy-Math.cos(angle)*rad;
  if(s===0)ctx.moveTo(sx,sy);else ctx.lineTo(sx,sy);
 }
 ctx.strokeStyle=a;ctx.globalAlpha=.55;ctx.stroke();
 if(!f.reducedMotion){
  var kp=Math.min(1,kick.strength*1.8)*Math.pow(Math.max(0,1-kickAge/.28),.65);
  ctx.strokeStyle=a;ctx.globalAlpha=kp*.5;ctx.lineWidth=r*.07;
  ctx.beginPath();ctx.arc(cx,cy,r*(.39+Math.min(1,kickAge/.28)*.74),0,Math.PI*2);ctx.stroke();
  ctx.globalAlpha=snare.pulse;ctx.lineWidth=2;ctx.strokeStyle=b;
  ctx.beginPath();ctx.arc(cx,cy,r*1.08,0,Math.PI*2);ctx.stroke();
  ctx.globalAlpha=hat.pulse*2;ctx.lineWidth=2;
  for(var hi=0;hi<7;hi++){var ha=hi*Math.PI*2/7+hat.count*2.39996;ctx.beginPath();ctx.moveTo(cx+Math.sin(ha)*r*1.03,cy+Math.cos(ha)*r*1.03);ctx.lineTo(cx+Math.sin(ha)*r*1.07,cy+Math.cos(ha)*r*1.07);ctx.stroke();}
 }
 ctx.font=FB.hubFont;ctx.fillStyle='#eef3f5';ctx.globalAlpha=1;ctx.fillText(NOTES[displayBest],cx,cy-r*.025);
 if(r>=180){ctx.font=FB.captionFont;ctx.globalAlpha=.5;ctx.fillText('STRONGEST NOTE',cx,cy-r*.24);}
 ctx.globalAlpha=1;
}
viz.on('frame',function(f){
 if(!f||!f.size||!(f.size.width>0&&f.size.height>0))return;
 var dt=f.dt;if(!(dt>0))dt=.016;else if(dt>.25)dt=.25;
 stepAudio(f,dt);
 if(gl&&!failed){if(glFrame())drawGL(f,dt);if(!failed)return;}
 draw2d(f);
});
