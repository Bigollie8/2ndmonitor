// Waveform Tunnel: a flight down an endless tunnel built out of the sound.
//
// THE WALL is a row of blades (fins). Each blade's inner edge is cut to the
// shape of the waveform, mirrored left and right so the ring closes without a
// seam. Blades beyond CAST_D still follow the live sound; as each one crosses
// that depth its shape sets, and it then travels past the camera unchanged. So
// the far tunnel dances and the near tunnel is the last few seconds, solid.
// A kick lights the blade that is setting at that moment: the spacing of the
// lit blades is the rhythm of the song.
//
// SIX HOOPS (the six layers of the original style) hang at fixed depths and
// are the lamps of the scene: near pair = bass, middle = mids, far = treble,
// each carrying that part of the live waveform. They alternate accent/accent2.
//
// Everything that moves lives in stepAudio(), shared by the WebGL2 picture and
// the Canvas 2D fallback, and advances by dt. The blocks between "KIT:" marks
// are pasted from docs/viz-kit/kit.js; the rest is this visualizer.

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
// Shared state
// ---------------------------------------------------------------------------
var TAU = Math.PI * 2;
var HOOPS = 6;
var WN = 96;              // waveform points from the bottom of the ring to the top
var ROWS = 64;            // blades kept in the history (ring buffer)
var COLS = WN + 4;        // + per-blade: beat, flash, hue, energy
var FINS = 62;            // blades drawn
var GAP = 0.6;            // distance between blades
var CAST_D = 6.5;         // depth at which a blade's shape sets
var DUST_L = 22;
var FAR_D = 36;            // depth of the last blades

var hist = new Float32Array(COLS * ROWS);
var raw = new Float32Array(WN), tmpA = new Float32Array(WN), tmpB = new Float32Array(WN);
// live waveform split in three: [low, mid, high, all] per point
var live = new Float32Array(WN * 4);
var liveSpec = new Float32Array(WN);

var eBass = envNew(0.035, 0.28), eMid = envNew(0.05, 0.32), eTreb = envNew(0.02, 0.2);
var eLevel = envNew(0.15, 0.6), eSpeed = envNew(0.35, 0.9), eBend = envNew(1.6, 2.4), eHat = envNew(0.008, 0.12);
var bKick = beatNew(0.26, 0.14), bSnare = beatNew(0.26, 0.14);
var idle = idleNew();
var snap = springNew(3.2, 0.34), glowS = envNew(0.03, 0.4), breathe = envNew(0.05, 0.4);
var S = {
  t: 0, tA: 0, tB: 0, tC: 0, clock: 0, dist: 0, speed: 0.5, base: 0, frac: 0, chase: 99, chaseV: 0,
  roll: 0, reduced: false, mean: 0.2, since: 9, calm: 1
};
// Centre line: four sine bends. phase, wave number, x amplitude, y amplitude.
var BEND_K = [0.115, 0.187, 0.098, 0.163];
var BEND_X = [1.9, 0.7, 0, 0];
var BEND_Y = [0, 0, 0.62, 0.3];
var bendP = new Float32Array(16);
var hoopAmp = new Float32Array(HOOPS), hoopD = new Float32Array(HOOPS), hoopR = new Float32Array(HOOPS);
var HOOP_FRAC = [0.76, 0.565, 0.415, 0.3, 0.215, 0.15];   // half-height on screen
var HOOP_RHO = 0.56;
var sec = { a: 2.2, b: 1, th: 0.7, tv: 0.233 };           // cross-section and view
(function () {
  for (var r = 0; r < ROWS; r++) hist[r * COLS + WN + 2] = 0.5 + 0.5 * Math.sin(r / ROWS * TAU * 3);
})();

function mix(a, b, t) { return a + (b - a) * t; }
function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
function lin(x, x0, x1) { return clamp((x - x0) / (x1 - x0), 0, 1); }

// The tunnel is as wide as the tile: a strip gets a low wide gallery, a tall
// tile gets an upright arch.
function layout(asp) {
  if (!(asp > 0)) asp = 1.8;
  var wide = lin(asp, 1.78, 3), low = lin(asp, 0.75, 1.78);
  sec.b = mix(mix(1.25, 1.12, low), 1.0, wide);
  sec.a = asp > 3 ? Math.min(2.25 + (asp - 3) * 0.3, 3) : mix(mix(1.0, 1.62, low), 2.25, wide);
  sec.th = asp > 3 ? 0.72 + (asp - 3) * 0.06 : mix(mix(0.56, 0.8, low), 0.72, wide);
  sec.tv = sec.th / asp;
  for (var i = 0; i < HOOPS; i++) hoopD[i] = sec.b * HOOP_RHO / (sec.tv * HOOP_FRAC[i]);
  // On narrow tiles the width is the limit, not the height.
  var over = (sec.a * HOOP_RHO / (hoopD[0] * sec.th)) / 0.8;
  if (over > 1) for (i = 0; i < HOOPS; i++) hoopD[i] *= over;
}

function bendX(d) {
  var x = 0;
  for (var i = 0; i < 4; i++) { var p = bendP[i * 4], k = bendP[i * 4 + 1]; x += bendP[i * 4 + 2] * (Math.sin(p + k * d) - Math.sin(p) - 0.9 * k * d * Math.cos(p)); }
  return x;
}
function bendY(d) {
  var y = 0;
  for (var i = 0; i < 4; i++) { var p = bendP[i * 4], k = bendP[i * 4 + 1]; y += bendP[i * 4 + 3] * (Math.sin(p + k * d) - Math.sin(p) - 0.9 * k * d * Math.cos(p)); }
  return y;
}

function boxBlur(src, dst, r) {        // running mean, clamped ends
  var s = 0, n = WN, w = 2 * r + 1, i;
  for (i = -r; i <= r; i++) s += src[i < 0 ? 0 : i];
  for (i = 0; i < n; i++) {
    dst[i] = s / w;
    var a = i + r + 1, b = i - r;
    s += src[a >= n ? n - 1 : a] - src[b < 0 ? 0 : b];
  }
}

// Lock onto a rising zero crossing so the shape holds still from frame to
// frame, shrink to WN points, and split it into slow, middle and fast ripples.
function stepWave(f, dt) {
  var w = f.waveform, n = w ? w.length : 0, i, j;
  if (n >= 64) {
    var span = Math.floor(n * 0.66), best = 0, bs = -1, lim = n - span - 2;
    for (i = 1; i < lim; i += 2) {
      if (w[i - 1] < 128 && w[i + 1] >= 128) { var sl = w[Math.min(n - 1, i + 6)] - w[Math.max(0, i - 6)]; if (sl > bs) { bs = sl; best = i; } }
    }
    var st = span / WN, m = Math.max(1, Math.floor(st));
    for (i = 0; i < WN; i++) {
      var a = best + Math.floor(i * st), s = 0;
      for (j = 0; j < m; j++) s += w[Math.min(n - 1, a + j)];
      s = s / m / 128 - 1;
      raw[i] = s === s ? s : 0;
    }
  } else for (i = 0; i < WN; i++) raw[i] = 0;
  boxBlur(raw, tmpB, 7); boxBlur(tmpB, tmpA, 7);          // tmpA = low
  boxBlur(raw, tmpB, 2);                                   // tmpB = low + mid
  var kl = expK(dt, 0.06), kh = expK(dt, 0.04), sum = 0;
  for (i = 0; i < WN; i++) {
    var lo = tmpA[i], md = tmpB[i] - lo, hi = raw[i] - tmpB[i], o = i * 4;
    live[o] += (lo * 1.5 - live[o]) * kl;
    live[o + 1] += (md * 2.2 - live[o + 1]) * kl;
    live[o + 2] += (hi * 3 - live[o + 2]) * kh;
    var x = i / (WN - 1) * 63, q = Math.min(62, x | 0), v = mix(audSpec[q], audSpec[q + 1], x - q);
    liveSpec[i] = v; sum += v;
  }
  S.mean = sum / WN;
  boxBlur(liveSpec, tmpB, 3); liveSpec.set(tmpB);
}

function stepAudio(f, dt) {
  var b = f.bands || S, on = f.onset || S, i, r;
  S.reduced = !!f.reducedMotion;
  envStep(eBass, b.bass || 0, dt); envStep(eMid, b.mid || 0, dt); envStep(eTreb, b.treble || 0, dt);
  envStep(eLevel, f.level || 0, dt);
  envStep(eHat, on.hat || 0, dt);
  beatStep(bKick, on.kick || 0, dt, 0.22);
  beatStep(bSnare, on.snare || 0, dt, 0.2);
  idleStep(idle, f.level || 0, dt);
  audSpectrum(f, dt, 0.02, 0.18);
  stepWave(f, dt);
  if (bKick.hit && !S.reduced) springKick(snap, -0.55 * Math.min(1, 0.45 + bKick.strength));
  springStep(snap, 0, dt);
  // Kicks closer together than about 0.35 s light the big areas less each time:
  // a fast roll swells the light and does not strobe it.
  S.since += dt;
  if (bKick.hit) { S.calm = clamp(S.since / 0.35, 0.3, 1); S.since = 0; }
  envStep(glowS, bKick.pulse * S.calm, dt);
  envStep(breathe, eBass.v, dt);
  if (bSnare.hit) { S.chase = 1; S.chaseV = Math.min(1, 0.5 + bSnare.strength); }
  S.chase += dt * 34; S.chaseV *= Math.exp(-dt / 0.35);

  // The original clock: t += 0.04 a tick at 60 Hz.
  S.t = (S.t + 0.04 * dt * 60) % (TAU * 100);
  S.tA = (S.tA + 0.04 * dt * 60 * 1.5) % TAU;
  S.tB = (S.tB + 0.04 * dt * 60 * 0.7) % TAU;
  S.clock = (S.clock + dt) % 3600;

  // Flight
  var want = S.reduced ? 0.4 : 0.55 + 2.5 * Math.min(1, envStep(eSpeed, f.level || 0, dt) * 1.9);
  S.speed += (want - S.speed) * expK(dt, 0.4);
  S.dist += S.speed * dt;
  var nb = Math.floor(S.dist / GAP);
  S.frac = S.dist / GAP - nb;
  // Fresh blades at the far end start plain.
  for (i = Math.max(S.base + 1, nb - ROWS + 1); i <= nb; i++) {
    r = ((i + ROWS - 1) % ROWS) * COLS;
    for (var c = 0; c < WN; c++) hist[r + c] = 0;
    hist[r + WN] = 0; hist[r + WN + 1] = 0; hist[r + WN + 3] = 0;
  }
  S.base = nb;
  envStep(eBend, eMid.v, dt);
  var bend = 0.8 + 0.7 * Math.min(1, eBend.v * 1.6);
  for (i = 0; i < 4; i++) {
    bendP[i * 4] = (S.dist * BEND_K[i] + i * 1.7) % TAU; bendP[i * 4 + 1] = BEND_K[i];
    bendP[i * 4 + 2] = BEND_X[i] * bend; bendP[i * 4 + 3] = BEND_Y[i] * bend;
  }
  S.roll = S.reduced ? 0 : 0.06 * Math.sin(S.clock * 0.23) + 0.05 * Math.sin(bendP[0] + 0.6);

  // Blades still ahead of the casting point follow the live sound, each a
  // little later than the one before, so shapes ripple away down the tunnel.
  var cast = Math.ceil((CAST_D + S.frac * GAP) / GAP), hue = clamp(0.5 + (eTreb.v - eBass.v) * 1.6 + 0.4 * Math.sin(S.clock * 0.5), 0, 1);
  for (var j = 0; j < FINS; j++) {
    r = ((nb + j) % ROWS) * COLS;
    var fl = hist[r + WN + 1];
    hist[r + WN + 1] = fl * Math.exp(-dt / 0.3);
    if (j < cast) continue;
    var q = j - cast, kk = expK(dt, 0.03 + q * 0.028), odd = (nb + j) % 3;
    var wl = odd === 0 ? 1.1 : 0.75, wm = odd === 1 ? 1.2 : 0.7, wh = odd === 2 ? 0.5 : 0.12;
    for (i = 0; i < WN; i++) {
      var o = i * 4, v = live[o] * wl + live[o + 1] * wm + live[o + 2] * wh + (liveSpec[i] - S.mean) * 0.75;
      v = v / (1 + Math.abs(v) * 0.7);
      hist[r + i] += (v - hist[r + i]) * kk;
    }
    hist[r + WN + 2] += (hue - hist[r + WN + 2]) * kk;
    hist[r + WN + 3] += (Math.min(1, eLevel.v * 1.6) - hist[r + WN + 3]) * kk;
  }
  if (bKick.hit) {
    r = ((nb + cast) % ROWS) * COLS;
    hist[r + WN] = Math.min(1, 0.55 + bKick.strength * 0.8); hist[r + WN + 1] = S.calm;
  }
  var e;
  for (i = 0; i < HOOPS; i++) {
    e = i < 2 ? eBass.v : i < 4 ? eMid.v : eTreb.v * 1.25;
    hoopAmp[i] = (30 + i * 6) * (0.6 + e * 1.8) / 100;
    hoopR[i] = HOOP_RHO * (1 + snap.x * 0.3);
  }
}

// ---------------------------------------------------------------------------
// Shaders
// ---------------------------------------------------------------------------
var GLSL_COMMON = [
  '#version 300 es',
  'precision highp float;',
  'uniform vec4 uBend[4];',
  'uniform vec4 uSec;',          // a, b, 1/tanH, 1/tanV
  'uniform vec4 uCam;',          // cos roll, sin roll, breath, unused
  'const float TAU = 6.2831853;',
  'vec2 bendAt(float d){',
  '  vec2 o = vec2(0.0);',
  '  for (int i = 0; i < 4; i++) { vec4 b = uBend[i]; o += b.zw * (sin(b.x + b.y * d) - sin(b.x) - 0.9 * b.y * d * cos(b.x)); }',
  '  return o;',
  '}',
  'vec2 section(float th){',     // super-ellipse
  '  vec2 c = vec2(cos(th), sin(th));',
  '  return uSec.xy * sign(c) * pow(abs(c) + 1e-5, vec2(0.84));',
  '}',
  'vec4 project(vec3 p){',       // p.z = depth ahead of the camera
  '  vec2 q = vec2(p.x * uCam.x - p.y * uCam.y, p.x * uCam.y + p.y * uCam.x);',
  '  return vec4(q * uSec.zw, p.z * 1.00334 - 0.10017, p.z);',
  '}',
  ''
].join('\n');

var GLSL_FOG = [
  'uniform vec3 uGlow, uHaze;',
  // Dark near the camera, luminous toward the end: the blades become
  // silhouettes in front of the light.
  'vec3 fogTo(vec3 c, float d){',
  '  float f = 1.0 - exp(-d * d * 0.0034);',
  '  float g = smoothstep(4.0, 37.0, d);',
  '  return mix(c, uHaze + uGlow * g * g * g * 0.34, f);',
  '}',
  ''
].join('\n');

var VS_FIN = [
  GLSL_COMMON,
  'layout(location = 0) in vec3 aP;',          // around 0..1, profile row, -
  'uniform sampler2D uHist;',
  'uniform vec4 uRow;',                        // first history row, row offset within a gap, first instance, unused
  'out vec3 vPos; out vec3 vN; out vec2 vSec; out vec4 vA; flat out vec4 vFin; out float vRow; out float vH;',
  'const float PZ[7] = float[7](-0.45, -0.13, -0.045, 0.0, 0.0, 0.022, 0.15);',
  'const float PH[7] = float[7](0.0, 0.0, 0.10, 0.42, 0.92, 1.0, 0.985);',
  'const float PN[7] = float[7](0.0, 0.25, 0.86, 0.985, 0.93, 0.35, 0.0);',
  'float relief(float u, int row, float ph){',
  '  float m = abs(fract(u + 0.25) * 2.0 - 1.0);',             // mirrored left and right
  '  m = 0.5 + 0.5 * cos(m * 3.14159265);',      // eased, so the two halves meet without a crease
  '  float x = m * ' + (WN - 1) + '.0; int i = int(x); float k = x - float(i);',
  '  int j = min(i + 1, ' + (WN - 1) + ');',
  '  float w = mix(texelFetch(uHist, ivec2(i, row), 0).r, texelFetch(uHist, ivec2(j, row), 0).r, k);',
  '  float th = u * TAU;',
  '  float moulding = 0.05 * sin(th * 6.0 + ph) + 0.03 * sin(th * 4.0 - ph * 2.0);',
  '  return clamp(0.2 + moulding + w * 0.34, 0.05, 0.5) * (0.6 + 0.4 * uSec.y);',
  '}',
  'void main(){',
  '  int inst = gl_InstanceID + int(uRow.z);',
  '  int row = (int(uRow.x) + inst) % ' + ROWS + ';',
  '  float ph = float(row) * TAU * 5.0 / ' + ROWS + '.0;',
  '  int r = int(aP.y);',
  '  float au = fract(aP.x), th = au * TAU, du = 0.0045;   // the last column lands exactly on the first',
  '  float hh = relief(au, row, ph), h0 = relief(au - du, row, ph), h1 = relief(au + du, row, ph);',
  '  float k = PH[r];',
  '  vec2 s = section(th) * uCam.z, s0 = section(th - du * TAU) * uCam.z, s1 = section(th + du * TAU) * uCam.z;',
  '  vec2 p = s - normalize(s) * hh * k;',
  '  vec2 p0 = s0 - normalize(s0) * h0 * k, p1 = s1 - normalize(s1) * h1 * k;',
  '  vec2 t = normalize(p1 - p0);',
  '  vec2 n2 = vec2(-t.y, t.x);',                              // inward (theta runs counter-clockwise)
  '  float d = float(inst) * ' + GAP.toFixed(2) + ' - uRow.y + PZ[r];',
  '  vec3 pos = vec3(p + bendAt(d), d);',
  '  vPos = pos; vSec = s; vRow = aP.y; vH = hh * k;',
  '  vN = normalize(vec3(n2 * sqrt(max(0.0, 1.0 - PN[r] * PN[r])), -PN[r]));',
  '  float m = 1.0 - abs(fract(aP.x + 0.25) * 2.0 - 1.0);',
  '  vA = vec4(aP.x, k, m, hh);',
  '  vFin = vec4(texelFetch(uHist, ivec2(' + WN + ', row), 0).r, texelFetch(uHist, ivec2(' + (WN + 1) + ', row), 0).r, texelFetch(uHist, ivec2(' + (WN + 2) + ', row), 0).r, texelFetch(uHist, ivec2(' + (WN + 3) + ', row), 0).r);',
  '  gl_Position = project(pos);',
  '}'
].join('\n');

var FS_FIN = [
  '#version 300 es',
  'precision highp float;',
  'in vec3 vPos; in vec3 vN; in vec2 vSec; in vec4 vA; flat in vec4 vFin; in float vRow; in float vH;',
  'out vec4 o;',
  'uniform vec4 uHoop[6];',        // centre x, y, depth, radius factor
  'uniform vec3 uHoopC[6];',       // light colour
  'uniform vec3 uBase, uAcc, uAcc2, uBeat;',
  'uniform vec4 uMix;',            // edge gain, treble, snare front depth, snare strength
  'uniform vec4 uMix2;',           // spectrum mean, beat gain, transmission, lamp light on the wall
  GLSL_FOG,
  GLSL_AUDIO,
  'void main(){',
  '  float d = vPos.z;',
  '  vec3 V = normalize(-vPos);',
  '  vec3 N = normalize(vN);',
  '  vec2 inw = -normalize(vSec);',
  '  bool face = vRow > 1.5;',
  // Fine grooves echo the cut edge down the face, like a turned record.
  '  float g = (vA.w - vH) * 84.0, gw = fwidth(g);',
  '  float groove = face ? sin(g * 6.2831853 * 0.5) * (1.0 - smoothstep(0.35, 0.9, gw)) : 0.0;',
  '  N = normalize(N + vec3(inw * groove * 0.2, 0.0));',
  '  float sp = spec(vA.z * 0.94 + 0.02);',
  '  float lane = max(0.0, sp - uMix2.x * 0.95);',
  '  vec3 col = uBase * 0.02;',
  '  float ao = face ? mix(0.06, 1.0, vA.y * vA.y) : 0.3;',
  '  vec3 dif = vec3(0.0), spc = vec3(0.0), thru = vec3(0.0);',
  '  for (int i = 0; i < 6; i++) {',
  '    vec4 h = uHoop[i];',
  '    vec3 L = vec3(h.xy + vSec * h.w, h.z) - vPos;',
  '    float r2 = max(dot(L, L), 1e-4);',
  '    L *= inversesqrt(r2);',
  '    float at = 1.0 / (0.10 + r2 * 2.2) * (1.0 - smoothstep(1.0, 9.0, r2));',
  '    float nl = dot(N, L);',
  '    float s = max(dot(N, normalize(L + V)), 0.0); s *= s; s *= s; s *= s; s *= s; s *= s;',
  '    dif += uHoopC[i] * (at * max(nl, 0.0));',
  '    spc += uHoopC[i] * (at * s * s * step(0.0, nl));',
  '    thru += uHoopC[i] * (at * max(-nl, 0.0));',
  '  }',
  '  dif *= uMix2.w; spc *= uMix2.w; thru *= uMix2.w;',
  '  col += (uBase * dif * 0.15 + spc * 0.38) * ao;',
  '  if (face) col += thru * uMix2.z * 0.5 * (0.25 + uBase) * vA.y * vA.y * 0.16;',     // smoked-glass blades: lamps behind shine through
  // Light from the far end catches the cut edge.
  '  vec3 tint = mix(uAcc, uAcc2, vFin.z);',
  '  float px = fwidth(vRow);',
  '  float edge = smoothstep(4.35 - px, 4.6, vRow) * (1.0 - 0.94 * smoothstep(5.0, 5.12 + px, vRow));',
  '  float snare = uMix.w * exp(-abs(d - uMix.z) * 0.45);',
  '  float e = 0.035 + lane * lane * 16.0 + lane * 0.5;',
  '  col += tint * edge * e * uMix.x;',
  '  col += mix(tint, vec3(1.0), 0.25) * edge * snare * 0.8;',
  '  float bt = vFin.x * uMix2.y;',
  '  float fl = vFin.y * uMix2.y;',
  '  col += uBeat * edge * (bt * 1.7 + fl * 3.2);',
  '  if (face) col += uBeat * (bt * 0.10 + fl * 0.3) * (vA.y * vA.y);',
  // Lamps set into the wall between the blades: a spectrum along the ring.
  '  if (!face) {',
  '    float c = vA.x * 48.0, w = fwidth(c), q = abs(fract(c) - 0.5);',
  '    float ln = (1.0 - smoothstep(0.05, 0.05 + w + 0.02, q)) * smoothstep(0.02, 0.2, vRow) * (1.0 - smoothstep(0.75, 0.95, vRow));',
  '    col += tint * ln * (0.04 + lane * 1.6 + snare * 0.9);',
  '  }',
  '  o = vec4(min(fogTo(col, d), vec3(40.0)), 1.0);',
  '}'
].join('\n');

// Behind the last blade: the tunnel carries on as rings running out to a bright
// core, so the far end reads as distance and not as a flat disc.
var FS_FAR = [
  '#version 300 es',
  'precision highp float;',
  'in vec2 vUv;',
  'uniform vec4 uFar;',            // centre x, y, scale x, y (1 = the rim of the opening)
  'uniform vec4 uFar2;',           // travel 0..1, ring strength, -, -
  'uniform vec3 uGlow, uHaze;',
  'out vec4 o;',
  'void main(){',
  '  float r = length((vUv - uFar.xy) * uFar.zw);',
  '  float z = 5.0 / max(r, 0.08) + uFar2.x, w = fwidth(z);',
  '  float ring = smoothstep(0.55, 0.95, abs(fract(z) * 2.0 - 1.0)) * (1.0 - smoothstep(0.12, 0.45, w)) * uFar2.y;',
  '  float core = exp(-r * r * 4.5), halo = exp(-r * r * 2.0);',
  '  o = vec4(uHaze + uGlow * (0.31 + 0.3 * halo + 0.7 * core) * (1.0 - 0.28 * ring), 1.0);',
  '}'
].join('\n');

var VS_HOOP = [
  GLSL_COMMON,
  GLSL_AUDIO,
  'layout(location = 0) in vec3 aP;',          // around 0..1, tube angle 0..1
  'uniform sampler2D uLive;',
  'uniform vec4 uHoop[6];',
  'uniform float uAmp[6];',
  'uniform vec4 uT;',                          // clock phases A, B, spectrum mean, tube radius
  'out vec3 vN; out vec3 vPos; flat out int vI; out float vW;',
  'vec2 ring(float u, int i, out float w){',
  '  float th = u * TAU, ph = float(i) * 0.6;',
  '  float m = 0.5 + 0.5 * cos(abs(fract(u + 0.25) * 2.0 - 1.0) * 3.14159265);',
  '  float x = m * ' + (WN - 1) + '.0; int a = int(x); float k = x - float(a);',
  '  vec4 lv = mix(texelFetch(uLive, ivec2(a, 0), 0), texelFetch(uLive, ivec2(min(a + 1, ' + (WN - 1) + '), 0), 0), smoothstep(0.0, 1.0, k));',
  '  w = i < 2 ? lv.x * 0.9 + lv.y * 0.35 : i < 4 ? lv.x * 0.25 + lv.y * 1.1 + lv.z * 0.2 : lv.y * 0.45 + lv.z * 1.3;',
  '  w = w / (1.0 + abs(w) * 0.8);',
  '  float s = sin(uT.x + th * 3.0 + ph) * 0.20 + sin(uT.y - th * 2.0 + ph) * 0.15 + w * 0.85 + (spec(m) - uT.z) * 0.45;',
  '  float r = uHoop[i].w * clamp(1.0 + s * uAmp[i] * 0.8, 0.6, 1.36);',
  '  return section(th) * r;',
  '}',
  'void main(){',
  '  int i = gl_InstanceID; float w, w1;',
  '  vec2 p = ring(fract(aP.x), i, w), q0 = ring(fract(aP.x) - 0.003, i, w1), q1 = ring(fract(aP.x) + 0.003, i, w1);',
  '  vec2 t = normalize(q1 - q0), n2 = vec2(-t.y, t.x);',
  '  float a = aP.y * TAU, d = uHoop[i].z;',
  '  vec3 n = vec3(n2 * cos(a), sin(a));',
  '  float rad = uT.w * (0.6 + 0.05 * d) * (1.0 + 0.5 * abs(w));',
  '  vec3 pos = vec3(p + uHoop[i].xy, d) + n * rad;',
  '  vN = n; vPos = pos; vI = i; vW = abs(w);',
  '  gl_Position = project(pos);',
  '}'
].join('\n');
var FS_HOOP = [
  '#version 300 es',
  'precision highp float;',
  'in vec3 vN; in vec3 vPos; flat in int vI; in float vW;',
  'uniform vec3 uHoopC[6];',
  GLSL_FOG,
  'out vec4 o;',
  'void main(){',
  '  float f = max(dot(normalize(vN), normalize(-vPos)), 0.0);',
  '  vec3 c = uHoopC[vI];',
  '  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));',
  '  vec3 col = c * (0.55 + 0.75 * f * f) * (0.85 + vW * 0.8) + vec3(l) * pow(f, 5.0) * 0.55;',
  '  o = vec4(mix(col, fogTo(col, vPos.z), 0.45), 1.0);',
  '}'
].join('\n');

var VS_DUST = [
  GLSL_COMMON,
  'layout(location = 0) in vec4 aS;',          // around, radius, depth, seed
  'uniform vec4 uD;',                          // travelled (0..1 of the loop), streak length, px height, clock
  'uniform vec4 uD2;',                         // hat, base brightness, aspect, treble
  'out vec2 vQ; out float vB; flat out float vS;',
  'void main(){',
  '  float d = fract(aS.z - uD.x) * ' + DUST_L + '.0 + 0.35;',
  '  vec2 c = section(aS.x * TAU) * aS.y;',
  '  c += 0.03 * vec2(sin(uD.w * 0.7 + aS.w * 40.0), cos(uD.w * 0.55 + aS.w * 70.0));',
  '  int v = gl_VertexID; vec2 q = vec2(float(v & 1), float(v >> 1)) * 2.0 - 1.0;',
  '  float L = uD.y;',
  '  vec4 a = project(vec3(c + bendAt(d), d)), b = project(vec3(c + bendAt(d + L), d + L));',
  '  vec2 sa = a.xy / a.w, sb = b.xy / b.w, dir = (sa - sb) * vec2(uD2.z, 1.0);',
  '  float len = length(dir); dir = len > 1e-5 ? dir / len : vec2(1.0, 0.0);',
  '  float px = max(uD.z * (0.0014 + 0.006 / d) * (0.6 + aS.w), 1.3) * 2.0 / uD.z;',
  '  vec2 nrm = vec2(-dir.y, dir.x);',
  '  vec2 at = q.x > 0.0 ? sa : sb;',
  '  at += (dir * q.x + nrm * q.y) * px * 0.5 / vec2(uD2.z, 1.0);',
  '  float tw = 0.5 + 0.5 * sin(uD.w * (2.0 + aS.w * 5.0) + aS.w * 90.0);',
  '  float glint = step(0.62, fract(aS.w * 13.7)) * uD2.x * 5.0;',
  '  vB = (uD2.y * (0.35 + 0.65 * tw) + glint + uD2.w * tw) * smoothstep(0.35, 1.2, d) * exp(-d * 0.11);',
  '  vQ = q; vS = fract(aS.w * 7.3);',
  '  gl_Position = vec4(at * a.w, a.z, a.w);',
  '}'
].join('\n');
var FS_DUST = [
  '#version 300 es',
  'precision highp float;',
  'in vec2 vQ; in float vB; flat in float vS;',
  'uniform vec3 uAcc, uAcc2;',
  'out vec4 o;',
  'void main(){',
  '  float a = (1.0 - vQ.y * vQ.y) * (1.0 - vQ.x * vQ.x);',
  '  o = vec4(mix(mix(uAcc, uAcc2, vS), vec3(1.0), 0.35) * a * vB, 0.0);',
  '}'
].join('\n');

// The kit's final pass plus light shafts: a short radial walk through the
// bloom texture toward the end of the tunnel.
var FS_FINAL = GLSL_POST_FINAL
  .replace('uniform vec4 uB;', 'uniform vec4 uB; uniform vec4 uRay; uniform sampler2D uShaft; uniform vec4 uHot; uniform vec3 uHotP;')
  .replace('  c *= uA.x;', [
    '  if (uRay.z > 0.001) {',
    '    vec2 st = (uRay.xy - vUv) * 0.115; vec2 p = vUv + st * (0.4 + 0.25 * grainHash(gl_FragCoord.xy + 17.0)); vec3 r = vec3(0.0); float w = 1.0;',
    '    for (int i = 0; i < 7; i++) { r += min(texture(uShaft, p).rgb, vec3(6.0)) * w; p += st; w *= 0.86; }',
    '    c += r * uRay.z;',
    '    vec2 hq = (vUv - uHotP.xy) * vec2(uHotP.z, 1.0) * uHot.w; float hd = dot(hq, hq); c += uHot.rgb * (exp(-hd * 9.0) * 0.3 + exp(-hd * 0.6) * 0.06);',
    '  }',
    '  c *= uA.x;'].join('\n'));

// ---------------------------------------------------------------------------
// WebGL2 picture
// ---------------------------------------------------------------------------
var G = null, builtGen = -1, glFailed = false;
var gov = govNew({ budgetMs: 9 });
var Q_MSAA = [4, 4, 2, 0, 0], Q_DUST = [1500, 1100, 700, 400, 250];
var POST = { exposure: 1.05, bloom: 0.44, threshold: 0.95, knee: 0.6, radius: 1.1, vignette: 0.55, grain: 0.016, aberration: 0, saturation: 1.05, time: 0 };
var uHoop = new Float32Array(HOOPS * 4), uHoopC = new Float32Array(HOOPS * 3);
var cBase = new Float32Array(3), cA = new Float32Array(3), cB = new Float32Array(3), cBeat = new Float32Array(3);
var cGlow = new Float32Array(3), cHaze = new Float32Array(3), cTmp = new Float32Array(3);

function stripMesh(seg, rows) {        // (around, row) grid
  var pos = new Float32Array((seg + 1) * rows * 3), idx = new Uint16Array(seg * (rows - 1) * 6), k = 0, n = 0;
  for (var r = 0; r < rows; r++) for (var i = 0; i <= seg; i++) { pos[k++] = i / seg; pos[k++] = r; pos[k++] = 0; }
  for (r = 0; r < rows - 1; r++) for (i = 0; i < seg; i++) {
    var a = r * (seg + 1) + i, b = a + seg + 1;
    idx[n++] = a; idx[n++] = b; idx[n++] = a + 1; idx[n++] = a + 1; idx[n++] = b; idx[n++] = b + 1;
  }
  return glMesh({ pos: pos, idx: idx });
}
function floatTex(w, h, internal, format) { return glDataTex(w, h, internal, format, gl.FLOAT, gl.NEAREST); }

function buildGL() {
  postInit({ samples: 4, levels: 6 });
  post.fin = glProgram(GLSL_FULLSCREEN_VS, FS_FINAL, 'tunnel final');
  var g = {
    fin: glProgram(VS_FIN, FS_FIN, 'blades'), hoop: glProgram(VS_HOOP, FS_HOOP, 'hoops'), dust: glProgram(VS_DUST, FS_DUST, 'dust'),
    end: glProgram(GLSL_FULLSCREEN_VS, FS_FAR, 'far end'),
    near: stripMesh(256, 7), far: stripMesh(144, 7), tube: null, histTex: floatTex(COLS, ROWS, gl.R32F, gl.RED), liveTex: floatTex(WN, 1, gl.RGBA32F, gl.RGBA)
  };
  // Hoop tube: same grid, tube angle as the second coordinate 0..1.
  var seg = 288, side = 8, p = new Float32Array((seg + 1) * (side + 1) * 3), k = 0, r, i;
  for (r = 0; r <= side; r++) for (i = 0; i <= seg; i++) { p[k++] = i / seg; p[k++] = r / side; p[k++] = 0; }
  var idx = new Uint16Array(seg * side * 6), n = 0;
  for (r = 0; r < side; r++) for (i = 0; i < seg; i++) {
    var a = r * (seg + 1) + i, b = a + seg + 1;
    idx[n++] = a; idx[n++] = b; idx[n++] = a + 1; idx[n++] = a + 1; idx[n++] = b; idx[n++] = b + 1;
  }
  g.tube = glMesh({ pos: p, idx: idx });
  var seedV = 7, N = Q_DUST[0], ds = new Float32Array(N * 4);
  function rnd() { seedV = (seedV * 16807) % 2147483647; return seedV / 2147483647; }
  for (i = 0; i < N; i++) { ds[i * 4] = rnd(); ds[i * 4 + 1] = 0.12 + 0.6 * Math.sqrt(rnd()); ds[i * 4 + 2] = rnd(); ds[i * 4 + 3] = rnd(); }
  g.dustVao = gl.createVertexArray();
  gl.bindVertexArray(g.dustVao);
  var buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, ds, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0); gl.vertexAttribDivisor(0, 1);
  gl.bindVertexArray(null);
  return g;
}

function common(p) {
  gl.uniform4fv(p.u.uBend, bendP);
  gl.uniform4f(p.u.uSec, sec.a, sec.b, 1 / sec.th, 1 / sec.tv);
  gl.uniform4f(p.u.uCam, Math.cos(S.roll), Math.sin(S.roll), 1 + breathe.v * 0.07 + snap.x * 0.05, 0);
  gl.uniform3fv(p.u.uGlow, cGlow); gl.uniform3fv(p.u.uHaze, cHaze);
}

// Emissive theme colour at an even strength, whatever the album looks like.
function lamp(o, c) {
  var m = Math.max(c[0], c[1], c[2], 1e-3);
  colScale(o, c, 0.9 / m);
  colSat(o, o, 1.35);
  return o;
}
function theme(t) { if (colTheme(t).changed) themeGen++; }
// The light at the end: how strong, and where between the two theme colours.
function glowNow() { return 0.5 + 0.12 * (0.5 + 0.5 * Math.sin(S.clock * 0.8)) * idle.v + eLevel.v * 1.1 + glowS.v * (S.reduced ? 0.5 : 1); }
function glowMix() { return 0.35 + 0.3 * Math.sin(S.clock * 0.11); }
function colours() {
  lamp(cA, colT.accent); lamp(cB, colT.accent2);
  lamp(cBeat, colT.highlight); colMix(cBeat, cBeat, colWhite, 0.25);
  colMix(cTmp, colT.bg, colT.main, 0.35); lamp(cBase, cTmp); colMix(cBase, cBase, colWhite, 0.7); colScale(cBase, cBase, 0.3);
  var bg = S.reduced ? 0.5 : 1;
  colMix(cTmp, cA, cB, glowMix());
  colScale(cGlow, cTmp, glowNow());
  colMix(cHaze, colT.bg, cTmp, 0.02); colScale(cHaze, cHaze, 0.8);
  for (var i = 0; i < HOOPS; i++) {
    var c = i % 2 ? cB : cA, e = i < 2 ? eBass.v : i < 4 ? eMid.v : eTreb.v * 1.3;
    var I = 0.75 + 1.9 * Math.min(1, e * 1.3) + 0.5 * glowS.v * bg;
    uHoopC[i * 3] = c[0] * I; uHoopC[i * 3 + 1] = c[1] * I; uHoopC[i * 3 + 2] = c[2] * I;
    var d = hoopD[i];
    uHoop[i * 4] = bendX(d); uHoop[i * 4 + 1] = bendY(d); uHoop[i * 4 + 2] = d; uHoop[i * 4 + 3] = hoopR[i];
  }
}

function drawGL(f, dt) {
  if (builtGen !== glGen) {
    try { G = buildGL(); builtGen = glGen; }
    catch (e) { if (gl.isContextLost()) return; glFailed = true; console.error('tunnel: ' + e.message); return; }
  }
  theme(f.theme);
  layout(glW / glH);
  colours();
  // Loud music pulls the lamps back off the wall, most on tall tiles where the
  // rings sit closest together, so there is still dark between them.
  var loud = Math.min(1, eLevel.v * 1.5), tall = 1 - lin(glW / glH, 0.75, 1.9), crowd = loud * (0.28 + 0.3 * tall);
  var lv = gov.level, p;
  govBegin(gov);
  postSamples(Q_MSAA[lv]);
  var sc = Math.min(1, 1440 / glH) * gov.scale;
  postResize(Math.round(glW * sc), Math.round(glH * sc));
  audTexUpdate(f);
  gl.bindTexture(gl.TEXTURE_2D, G.histTex);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, COLS, ROWS, gl.RED, gl.FLOAT, hist);
  gl.bindTexture(gl.TEXTURE_2D, G.liveTex);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, WN, 1, gl.RGBA, gl.FLOAT, live);

  postBegin();
  gl.clearColor(cHaze[0] + cGlow[0] * 0.5, cHaze[1] + cGlow[1] * 0.5, cHaze[2] + cGlow[2] * 0.5, 1);
  gl.clearDepth(1); gl.depthMask(true);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);
  var cr = Math.cos(S.roll), sr = Math.sin(S.roll), vx = bendX(FAR_D) / FAR_D, vy = bendY(FAR_D) / FAR_D;
  var ex = 0.5 + 0.5 * (vx * cr - vy * sr) / sec.th, ey = 0.5 + 0.5 * (vx * sr + vy * cr) / sec.tv;
  p = G.end; gl.useProgram(p.prog);
  gl.uniform4f(p.u.uFar, ex, ey, 2 * FAR_D * sec.th / sec.a, 2 * FAR_D * sec.tv / sec.b);
  gl.uniform4f(p.u.uFar2, (S.dist / 7.2) % 1, 1, 0, 0);
  gl.uniform3fv(p.u.uGlow, cGlow); gl.uniform3fv(p.u.uHaze, cHaze);
  glDrawFullscreen();
  gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
  glBindTex(0, G.histTex); glBindTex(1, audTex.spec); glBindTex(2, audTex.wave); glBindTex(3, G.liveTex);

  p = G.hoop; gl.useProgram(p.prog); common(p);
  gl.uniform1i(p.u.uSpec, 1); gl.uniform1i(p.u.uWave, 2); gl.uniform1i(p.u.uLive, 3);
  gl.uniform4fv(p.u.uHoop, uHoop); gl.uniform3fv(p.u.uHoopC, uHoopC); gl.uniform1fv(p.u.uAmp, hoopAmp);
  gl.uniform4f(p.u.uT, S.tA, S.tB, S.mean, 0.024);
  glDraw(G.tube, HOOPS);

  p = G.fin; gl.useProgram(p.prog); common(p);
  gl.uniform1i(p.u.uHist, 0); gl.uniform1i(p.u.uSpec, 1);
  gl.uniform4fv(p.u.uHoop, uHoop); gl.uniform3fv(p.u.uHoopC, uHoopC);
  gl.uniform3fv(p.u.uBase, cBase); gl.uniform3fv(p.u.uAcc, cA); gl.uniform3fv(p.u.uAcc2, cB); gl.uniform3fv(p.u.uBeat, cBeat);
  gl.uniform4f(p.u.uMix, 0.55, eTreb.v, S.chase, S.chaseV * (S.reduced ? 0.35 : 1));
  gl.uniform4f(p.u.uMix2, S.mean, S.reduced ? 0.5 : 1, 0.8, 1 - crowd);
  var first = 1, nearN = lv < 3 ? 18 : 8;
  gl.uniform4f(p.u.uRow, S.base % ROWS, S.frac * GAP, first, 0);
  glDraw(G.near, nearN);
  gl.uniform4f(p.u.uRow, S.base % ROWS, S.frac * GAP, first + nearN, 0);
  glDraw(G.far, FINS - 1 - nearN);

  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.depthMask(false);
  p = G.dust; gl.useProgram(p.prog); common(p);
  gl.uniform3fv(p.u.uAcc, cA); gl.uniform3fv(p.u.uAcc2, cB);
  gl.uniform4f(p.u.uD, (S.dist / DUST_L) % 1, 0.012 + S.speed * 0.028, post.scene.h, S.clock);
  gl.uniform4f(p.u.uD2, eHat.v * (S.reduced ? 0.4 : 1), 0.28, glW / glH, eTreb.v * 0.8);
  gl.bindVertexArray(G.dustVao);
  gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, Q_DUST[lv]);
  gl.depthMask(true);

  // Vanishing point on screen, for the shafts.
  vx = bendX(20) / 20; vy = bendY(20) / 20;
  gl.useProgram(post.fin.prog);
  gl.uniform4f(post.fin.u.uRay, 0.5 + 0.5 * (vx * cr - vy * sr) / sec.th, 0.5 + 0.5 * (vx * sr + vy * cr) / sec.tv, 0.004 + 0.007 * eLevel.v, 0);
  gl.uniform4f(post.fin.u.uHot, cGlow[0], cGlow[1], cGlow[2], FAR_D * sec.tv / (sec.b * 2.2));
  gl.uniform3f(post.fin.u.uHotP, ex, ey, glW / glH);
  gl.uniform1i(post.fin.u.uShaft, 2);
  glBindTex(2, post.mips[post.used > 2 ? 2 : 0].tex);
  POST.time = S.clock;
  POST.bloom = mix(0.3, 0.44, lin(glW / glH, 0.75, 2.2)) * (1 - loud * (0.18 + 0.2 * tall));
  POST.exposure = 1.0 + 0.15 * idle.v + 0.1 * eLevel.v;
  postEnd(POST);
  govEnd(gov, dt);
}

// ---------------------------------------------------------------------------
// Canvas 2D fallback: the same blades and hoops as outlines.
// Colours are made into strings once per theme; opacity is globalAlpha. The
// ring tables, the two path radii and the drawing state below are all reused.
// ---------------------------------------------------------------------------
var P2 = 120, FB_RAMP = 24;
var fbX = new Float32Array(P2), fbY = new Float32Array(P2), fbLen = new Float32Array(P2), fbTh = new Float32Array(P2);
var fbI = new Uint8Array(P2), fbJ = new Uint8Array(P2), fbK = new Float32Array(P2), fbR = new Float32Array(P2);
var fbRamp = [], fbStyle = { a: '', b: '', beat: '', bg: '' };
var fbGrad = { ctx: null, r: 0, theme: -1, a: null, b: null };
var themeGen = 0, fbTheme = -1;
(function () {
  for (var n = 0; n < P2; n++) {
    var u = n / P2, x = (0.5 + 0.5 * Math.cos(Math.abs(((u + 0.25) % 1) * 2 - 1) * Math.PI)) * (WN - 1);
    fbTh[n] = u * TAU; fbI[n] = Math.min(WN - 1, Math.floor(x)); fbJ[n] = Math.min(WN - 1, fbI[n] + 1); fbK[n] = x - fbI[n];
  }
})();
function css(c, k, a) {
  return 'rgba(' + Math.round(255 * Math.pow(clamp(c[0] * k, 0, 1), 0.4545)) + ',' + Math.round(255 * Math.pow(clamp(c[1] * k, 0, 1), 0.4545)) + ',' + Math.round(255 * Math.pow(clamp(c[2] * k, 0, 1), 0.4545)) + ',' + a + ')';
}
function fbColours() {                 // only when the album colours change
  if (fbTheme === themeGen) return;
  fbTheme = themeGen;
  for (var i = 0; i < FB_RAMP; i++) { colMix(cTmp, cA, cB, i / (FB_RAMP - 1)); fbRamp[i] = css(cTmp, 1, 1); }
  fbStyle.a = css(cA, 1, 1); fbStyle.b = css(cB, 1, 1); fbStyle.beat = css(cBeat, 1, 1);
  colMix(cTmp, cA, cB, 0.35); colMix(cTmp, colT.bg, cTmp, 0.02);
  fbStyle.bg = css(cTmp, 0.18, 1);
}
function fbGlow(ctx, c, r) {
  var g = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
  g.addColorStop(0, css(c, 0.8, 0.95)); g.addColorStop(0.12, css(c, 0.42, 0.7)); g.addColorStop(0.35, css(c, 0.13, 0.4)); g.addColorStop(1, css(c, 0.02, 0));
  return g;
}
function fbGradients(ctx, w, h) {      // only when the theme or the tile size changes
  var r = Math.max(w, h) * 0.45;
  if (fbGrad.ctx === ctx && fbGrad.r === r && fbGrad.theme === themeGen) return;
  fbGrad.ctx = ctx; fbGrad.r = r; fbGrad.theme = themeGen;
  fbGrad.a = fbGlow(ctx, cA, r); fbGrad.b = fbGlow(ctx, cB, r);
}
function se(v) { return v < 0 ? -Math.pow(-v, 0.84) : Math.pow(v, 0.84); }
function fbSection() {
  for (var n = 0; n < P2; n++) {
    fbX[n] = sec.a * se(Math.cos(fbTh[n])); fbY[n] = sec.b * se(Math.sin(fbTh[n]));
    fbLen[n] = Math.sqrt(fbX[n] * fbX[n] + fbY[n] * fbY[n]);
  }
}
function finRadii(row, ph, br) {
  for (var n = 0; n < P2; n++) {
    var th = fbTh[n], v = mix(hist[row + fbI[n]], hist[row + fbJ[n]], fbK[n]);
    fbR[n] = br - clamp(0.2 + 0.05 * Math.sin(th * 6 + ph) + 0.03 * Math.sin(th * 4 - ph * 2) + v * 0.34, 0.05, 0.5) / fbLen[n];
  }
}
function hoopRadii(li) {
  for (var n = 0; n < P2; n++) {
    var o = fbI[n] * 4, q = fbJ[n] * 4, k = fbK[n], th = fbTh[n], p = li * 0.6;
    var lo = mix(live[o], live[q], k), md = mix(live[o + 1], live[q + 1], k), hi = mix(live[o + 2], live[q + 2], k);
    var v = li < 2 ? lo * 0.9 + md * 0.35 : li < 4 ? lo * 0.25 + md * 1.1 + hi * 0.2 : md * 0.45 + hi * 1.3;
    v = v / (1 + Math.abs(v) * 0.8);
    var s = Math.sin(S.tA + th * 3 + p) * 0.2 + Math.sin(S.tB - th * 2 + p) * 0.15 + v * 0.85 + (mix(liveSpec[fbI[n]], liveSpec[fbJ[n]], k) - S.mean) * 0.45;
    fbR[n] = hoopR[li] * clamp(1 + s * hoopAmp[li] * 0.8, 0.6, 1.36);
  }
}
function fbTrace(ctx, w, h, d) {       // the ring in fbR, at depth d
  var ox = bendX(d), oy = bendY(d), cr = Math.cos(S.roll), sr = Math.sin(S.roll);
  var kx = w * 0.5 / sec.th / d, ky = h * 0.5 / sec.tv / d;
  ctx.beginPath();
  for (var n = 0; n < P2; n++) {
    var x = fbX[n] * fbR[n] + ox, y = fbY[n] * fbR[n] + oy;
    var X = w * 0.5 + (x * cr - y * sr) * kx, Y = h * 0.5 - (x * sr + y * cr) * ky;
    if (n === 0) ctx.moveTo(X, Y); else ctx.lineTo(X, Y);
  }
  ctx.closePath();
}
function draw2d(f, dt) {
  var ctx = fallbackCtx(f); if (!ctx) return;
  var w = f.size.width, h = f.size.height; if (!(w > 0 && h > 0)) return;
  theme(f.theme); layout(w / h); colours(); fbColours(); fbGradients(ctx, w, h); fbSection();
  var j, r, d, row, br = 1 + breathe.v * 0.07 + snap.x * 0.05, cr = Math.cos(S.roll), sr = Math.sin(S.roll);
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  ctx.fillStyle = fbStyle.bg;
  ctx.fillRect(0, 0, w, h);
  // The light at the end: one gradient per theme colour, cross-faded.
  var bx = bendX(20) / 20, by = bendY(20) / 20;
  var gx = w * 0.5 + (bx * cr - by * sr) * w * 0.5 / sec.th, gy = h * 0.5 - (bx * sr + by * cr) * h * 0.5 / sec.tv;
  var glow = clamp(0.3 + glowNow() * 0.35, 0, 1), m = glowMix();
  ctx.translate(gx, gy);
  ctx.globalAlpha = glow * (1 - m); ctx.fillStyle = fbGrad.a; ctx.fillRect(-gx, -gy, w, h);
  ctx.globalAlpha = glow * m; ctx.fillStyle = fbGrad.b; ctx.fillRect(-gx, -gy, w, h);
  ctx.translate(-gx, -gy);
  ctx.lineJoin = 'round';
  for (j = 40; j >= 2; j -= j > 20 ? 2 : 1) {
    r = (S.base + j) % ROWS; row = r * COLS;
    d = j * GAP - S.frac * GAP;
    if (d < 0.6) continue;
    var near = Math.exp(-d * 0.09), beat = Math.min(1, (hist[row + WN] + hist[row + WN + 1]) * (S.reduced ? 0.5 : 1));
    finRadii(row, r * TAU * 5 / ROWS, br);
    fbTrace(ctx, w, h, d);
    var lw = Math.max(0.8, h * 0.006 * 3 / d), al = (0.3 + 0.35 * hist[row + WN + 3]) * near;
    ctx.strokeStyle = fbRamp[Math.round(clamp(hist[row + WN + 2], 0, 1) * (FB_RAMP - 1))];
    ctx.globalAlpha = clamp(al * 0.4, 0, 1); ctx.lineWidth = lw * 3.2; ctx.stroke();   // the blade's thickness
    ctx.globalAlpha = clamp(al, 0, 1); ctx.lineWidth = lw; ctx.stroke();
    if (beat > 0.05) { ctx.strokeStyle = fbStyle.beat; ctx.globalAlpha = clamp(beat * 0.6 * near, 0, 1); ctx.stroke(); }
  }
  for (var li = HOOPS - 1; li >= 0; li--) {
    var base = Math.max(1.2, h * 0.009 * (1 - li * 0.11));
    hoopRadii(li);
    fbTrace(ctx, w, h, hoopD[li]);
    ctx.strokeStyle = li % 2 ? fbStyle.b : fbStyle.a;
    ctx.globalAlpha = 0.07; ctx.lineWidth = base * 9; ctx.stroke();
    ctx.globalAlpha = 0.14; ctx.lineWidth = base * 4; ctx.stroke();
    ctx.globalAlpha = 0.95 - li * 0.09; ctx.lineWidth = base; ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

viz.on('frame', function (f) {
  if (!f || !f.size) return;
  var dt = f.dt; if (!(dt > 0)) dt = 0.016; else if (dt > 0.25) dt = 0.25;
  stepAudio(f, dt);
  if (gl && !glFailed) { if (glFrame()) drawGL(f, dt); if (!glFailed) return; }
  draw2d(f, dt);
});
