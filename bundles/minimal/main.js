// Minimal Dots: three orbs over still black water, one each for bass, mid and
// treble. Liquid metal, a glass lantern, a lit pearl. Everything is ray-traced
// analytically in one full-screen shader (no meshes, no marching), then bloomed.
//
// What the music does
//   bass (bins 0-2 of 16)     size, wobble and sag of the metal orb
//   mid (bins 6-8)            size of the glass orb and the light inside it
//   treble (bins 13-15)       size, shimmer and brightness of the pearl
//   kick / snare / hat        one ring in the water under the matching orb
//   level                     how high they float and the light on the wall
//
// Text between "//// KIT:name" and "//// /KIT:name" is pasted unchanged from
// docs/viz-kit/kit.js. The piece itself starts at "THE PIECE".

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

// ===================================================================== THE PIECE

// ---- state shared by the WebGL renderer and the 2D fallback ----
var LABELS = ['BASS', 'MID', 'TREBLE'];
var ENV = [envNew(0.04, 0.35), envNew(0.03, 0.25), envNew(0.015, 0.14)];
var level = envNew(0.15, 0.8), awake = envNew(0.35, 1.6);   // awake: 0 in silence, 1 as soon as anything plays
var beats = [beatNew(0.22), beatNew(0.22, 0.14), beatNew(0.13, 0.1)];
var dip = springNew(2.1, 0.5), idle = idleNew();
var T = 0, wobPh = 0, wobSpeed = 0, shimPh = 0, ripPh = 0;
var en = new Float32Array(3);              // 0..1 energy of each orb
var orb = new Float32Array(12);            // x, y, z, radius
var spots = new Float32Array(6);           // resting x, z
var R_MIN = [0.56, 0.48, 0.30], R_MAX = [0.92, 0.77, 0.50];

// Rings in the water: 4 per orb, reused oldest first.
var NR = 12, ringAge = new Float32Array(NR).fill(99), ringAmp = new Float32Array(NR);
var ringNext = [0, 0, 0], ring = new Float32Array(NR * 4);
var RING_SPEED = [1.75, 1.6, 1.35], RING_LIFE = [1.25, 1.0, 0.55], RING_GAIN = [0.34, 0.26, 0.2];

function bandAvg(s, a) { return ((s[a] || 0) + (s[a + 1] || 0) + (s[a + 2] || 0)) / 3; }
function sat(x) { return x > 0 ? (x < 1 ? x : 1) : 0; }
function mix1(a, b, t) { return a + (b - a) * t; }
function ss(a, b, x) { x = sat((x - a) / (b - a)); return x * x * (3 - 2 * x); }

function dropRing(o, strength) {
  if (level.v < 0.02) return;            // stray onsets in silence leave the water alone
  var i = o * 4 + ringNext[o];
  ringNext[o] = (ringNext[o] + 1) & 3;
  ringAge[i] = 0; ringAmp[i] = strength;
}

function stepAudio(f, dt) {
  var s = viz.bins(16) || [], on = f.onset || {}, calm = f.reducedMotion ? 0.45 : 1, i;
  T += dt;
  for (i = 0; i < 3; i++) {
    // The spectrum never quite reaches zero; take the floor off.
    var x = sat((bandAvg(s, i === 0 ? 0 : i === 1 ? 6 : 13) - 0.05) / 0.88);
    en[i] = envStep(ENV[i], Math.pow(x, 0.8), dt);
  }
  envStep(level, f.level || 0, dt);
  envStep(awake, ss(0.015, 0.12, f.level || 0), dt);
  idleStep(idle, f.level || 0, dt);
  if (beatStep(beats[0], on.kick || 0, dt, 0.26)) { dropRing(0, 0.55 + 0.6 * beats[0].strength); springKick(dip, -0.10 * calm * (0.5 + beats[0].strength)); }
  if (beatStep(beats[1], on.snare || 0, dt, 0.2)) dropRing(1, 0.5 + 0.6 * beats[1].strength);
  if (beatStep(beats[2], on.hat || 0, dt, 0.12)) dropRing(2, 0.5 + 0.8 * beats[2].strength);
  springStep(dip, 0, dt);
  wobPh += dt * (1.1 + 4.6 * en[0]) * calm;
  ripPh += dt * 13 * calm;
  shimPh += dt * (0.6 + 5.5 * en[2]) * calm;
  for (i = 0; i < NR; i++) if (ringAge[i] < 90) ringAge[i] += dt * (f.reducedMotion ? 0.6 : 1);
}

// Places the orbs. `tall` 0 = a row, 1 = a diagonal running away from us.
function layout(tall, spread) {
  spots[0] = mix1(-spread, -0.51, tall); spots[1] = mix1(0.35, 3.8, tall);
  spots[2] = mix1(0.06, 0.72, tall); spots[3] = mix1(0, -0.6, tall);
  spots[4] = mix1(spread, -0.42, tall); spots[5] = mix1(0.35, -4.9, tall);
  var lift = 0.13 * sat(level.v * 1.5) + 0.09 * awake.v - 0.07;
  for (var i = 0; i < 3; i++) {
    var breathe = Math.sin(T * 1.047 + i * 1.9);
    var r = mix1(R_MIN[i], R_MAX[i], en[i]) * (1 + breathe * 0.018 * (0.4 + idle.v));
    orb[i * 4] = spots[i * 2];
    orb[i * 4 + 1] = 0.95 + lift + breathe * 0.035 + (i === 0 ? dip.x : 0);
    orb[i * 4 + 2] = spots[i * 2 + 1];
    orb[i * 4 + 3] = r;
  }
  for (i = 0; i < NR; i++) {
    var o = i >> 2, a = ringAge[i], k = i * 4;
    ring[k] = spots[o * 2]; ring[k + 1] = spots[o * 2 + 1];
    ring[k + 2] = 0.12 + a * RING_SPEED[o];
    ring[k + 3] = a > 6 ? 0 : ringAmp[i] * RING_GAIN[o] * Math.exp(-a / RING_LIFE[o]) * sat(a * 9);
  }
}

// ---- colours ----
var cOrb = new Float32Array(9), cWall = new Float32Array(3), cWater = new Float32Array(3), cStrip = new Float32Array(3);
var cA = new Float32Array(3), cB = new Float32Array(3), cC = new Float32Array(3);
function hueTurn(c, deg) {              // rotation about the grey axis
  var a = deg * Math.PI / 180, co = Math.cos(a), k = (1 - co) / 3, q = Math.sqrt(1 / 3) * Math.sin(a);
  var r = c[0], g = c[1], b = c[2];
  c[0] = Math.max(0, r * (co + k) + g * (k - q) + b * (k + q));
  c[1] = Math.max(0, r * (k + q) + g * (co + k) + b * (k - q));
  c[2] = Math.max(0, r * (k - q) + g * (k + q) + b * (co + k));
}
function colours(theme) {
  colTheme(theme);
  if (!colT.changed) return;
  cA.set(colT.accent); cB.set(colT.accent2);
  colLift(cA, 0.26); colLift(cB, 0.26);
  var la = colLuma(cA), lb = colLuma(cB);
  var diff = Math.abs(cA[0] / la - cB[0] / lb) + Math.abs(cA[1] / la - cB[1] / lb) + Math.abs(cA[2] / la - cB[2] / lb);
  if (diff < 0.35) hueTurn(cB, 25);
  colSat(cA, cA, 1.06); colSat(cB, cB, 1.12);
  colMix(cC, cA, colWhite, 0.5);
  cOrb.set(cA, 0); cOrb.set(cB, 3); cOrb.set(cC, 6);
  colScale(cWall, cA, 0.0105 / Math.max(0.05, colLuma(cA)));
  colSat(cWall, cWall, 0.55);
  colScale(cWater, cWall, 0.16);
  colMix(cStrip, colWhite, colT.support, 0.12);
}

// ---- the shader ----
var FS_SCENE = [
  '#version 300 es',
  'precision highp float;',
  'uniform vec3 uCam, uRt, uUp, uFw;',
  'uniform vec3 uTan;',                    // tan half-width, tan half-height, pixel angle
  'uniform vec4 uOrb[3];',
  'uniform vec3 uCol[3];',
  'uniform vec3 uEn;',
  'uniform vec4 uWob;',                    // phase, amplitude, sag, kick
  'uniform vec4 uRip;',                    // ripple phase, snare, hat, time
  'uniform vec4 uRing[12];',
  'uniform vec4 uBead[8];',                // axis * frequency, amplitude
  'uniform float uBeadPh[8];',
  'uniform vec3 uWall, uWater, uStrip;',
  'uniform float uPool, uAwake;',
  'uniform vec4 uCap;',                    // a soft shadow on the water behind a caption: centre, 1 / radius
  'uniform vec2 uFloor;',                  // the water goes dark between these heights, leaving room for captions
  'in vec2 vUv;',
  'out vec4 o;',

  'float sq(float x){ return x * x; }',
  'float p5(float x){ x = clamp(1.0 - x, 0.0, 1.0); float y = x * x; return y * y * x; }',
  'float box1(float x, float a, float b, float s){ return smoothstep(a - s, a + s, x) * (1.0 - smoothstep(b - s, b + s, x)); }',

  // The far wall: a gradient with a pool of coloured light behind each orb.
  'vec3 wall(vec3 ro, vec3 rd){',
  '  float t = (-15.0 - ro.z) / min(rd.z, -0.08);',
  '  vec2 q = ro.xy + rd.xy * t;',
  '  vec3 c = uWall * (0.35 + 1.5 * exp(-sq((q.y - 0.6) / 4.2)));',
  '  for (int i = 0; i < 3; i++) {',
  '    vec2 d = (q - vec2(uOrb[i].x * 1.95, 1.2)) / vec2(2.7, 2.6);',
  '    c += uCol[i] * (exp(-dot(d, d)) * uPool * (0.25 + uEn[i]));',
  '  }',
  '  return c * (1.0 - smoothstep(-0.35, 0.5, rd.z));',
  '}',

  // Light each orb lays on the water.
  'vec3 pools(vec3 q){',
  '  vec3 c = vec3(0.0);',
  '  for (int i = 0; i < 3; i++) {',
  '    vec3 v = uOrb[i].xyz - q;',
  '    float d2 = dot(v, v), r = uOrb[i].w;',
  '    float ndl = v.y / sqrt(d2);',
  '    float k = i == 0 ? 0.55 : i == 1 ? 1.5 : 2.6;',
  '    c += uCol[i] * (k * r * r * ndl * ndl / (d2 * d2) * (0.12 + uEn[i] * 1.1));',
  '  }',
  '  return c;',
  '}',

  // The dim room behind the camera. Only the metal shows it: a bright band above
  // a hard dark horizon is what the eye reads as chrome.
  'vec3 room(float y, float z){',
  '  return uStrip * smoothstep(-0.25, 0.6, z) * (0.34 * exp(-y * 3.4) + 0.05) * (0.7 + 0.8 * uEn.x);',
  '}',

  // What an orb sees around it: the room, two soft boxes, the water and its neighbours.
  // At the very rim a neighbour is squeezed thinner than a pixel and would break
  // into bright dots, so rimFade takes neighbours out there.
  'float rimFade = 1.0;',
  'vec3 env(vec3 ro, vec3 rd, int self){',
  '  vec3 c;',
  '  if (rd.y < 0.0) {',
  '    vec3 q = ro - rd * (ro.y / min(rd.y, -0.02));',
  '    float f = 0.08 + 0.92 * p5(-rd.y);',
  '    c = uWater + (self == 0 ? room(-rd.y, rd.z) * 0.30 * smoothstep(0.0, 0.14, -rd.y) : vec3(0.0)) + pools(q) * 0.9 + wall(q, vec3(rd.x, -rd.y, rd.z)) * f;',
  '  } else {',
  '    c = wall(ro, rd) * 2.4;',
  '    float ty = (7.0 - ro.y) / max(rd.y, 0.03);',
  '    vec2 a = ro.xz + rd.xz * ty;',
  '    float strip = box1(a.x, -8.0, 8.0, 0.8) * box1(a.y, -1.6, 1.5, 0.35);',
  '    c += uStrip * strip * 3.4;',
  '    if (self == 0) c += room(rd.y, rd.z) * smoothstep(0.0, 0.035, rd.y);',
  '    c += uStrip * 0.10 * exp(-sq(a.y / 7.0)) * smoothstep(0.0, 0.4, rd.y);',
  '  }',
  '  if (self == 0 && rd.z < 0.0) {',       // two thin upright lamps behind the metal draw its edges
  '    float s = ro.x + rd.x * ((-9.0 - ro.z) / min(rd.z, -0.03));',
  '    s = abs(s - ro.x);',
  '    c += uStrip * box1(s, 13.0, 21.0, 1.2) * smoothstep(-0.12, 0.05, rd.y) * (1.0 - smoothstep(0.45, 0.75, rd.y)) * 0.9;',
  '  }',
  '  if (rd.z > 0.0) {',                    // a tall window behind the camera, to the left
  '    vec2 b = ro.xy + rd.xy * ((13.0 - ro.z) / max(rd.z, 0.03));',
  '    float win = box1(b.x, -17.0, -8.5, 0.5) * box1(b.y, 3.0, 13.0, 0.5);',
  '    win *= 1.0 - 0.75 * box1(b.x, -12.95, -12.55, 0.12);',
  '    c += uStrip * win * 1.1;',
  '  }',
  '  for (int i = 0; i < 3; i++) {',
  '    if (i == self) continue;',
  '    vec3 v = uOrb[i].xyz - ro;',
  '    float b = dot(v, rd);',
  '    if (b < 0.0) continue;',
  '    float d = sqrt(max(dot(v, v) - b * b, 0.0)) / uOrb[i].w;',
  '    float disc = (1.0 - smoothstep(0.9, 1.02, d)) * rimFade;',
  '    float k = i == 0 ? 0.16 + 0.5 * uEn.x : i == 1 ? (0.25 + 1.6 * uEn.y) * exp(-d * d * 1.5) : 0.7 + 1.7 * uEn.z;',
  '    c = mix(c, uCol[i] * k, disc) + uCol[i] * (k * 0.12 * exp(-d * 0.9));',
  '  }',
  '  return c;',
  '}',

  // Liquid metal: radius as a function of direction. Slow lobes, a sag, and a
  // train of rings that runs up from the bottom when a kick lands.
  'float lump(vec3 d){',
  '  float a = uWob.x;',
  '  float w = (d.x * d.y) * sin(a) * 1.3 + (d.y * d.y - 0.33) * sin(a * 0.83 + 1.0) + d.x * d.z * sin(a * 0.61 + 2.1) * 1.2;',
  '  w += 0.42 * sin(3.1 * d.x + 2.3 * d.y + a * 1.27) * sin(2.7 * d.z - 1.9 * d.y + a * 0.71);',
  '  float th = acos(clamp(-d.y, -1.0, 1.0));',
  '  float k = uWob.w * 0.016 * sin(th * 15.0 - uRip.x) * exp(-th * 0.75) * smoothstep(0.0, 0.35, th);',
  '  return 1.0 + uWob.y * w - uWob.z * (d.y * d.y - 0.3 + 0.35 * d.y) + k;',
  '}',

  'vec3 shadeMetal(vec3 c, float r, vec3 p, vec3 rd){',
  '  vec3 d = normalize(p - c);',
  '  vec3 tx = normalize(cross(d, abs(d.y) < 0.9 ? vec3(0, 1, 0) : vec3(1, 0, 0))), ty = cross(d, tx);',
  '  const float e = 0.03;',
  '  float l0 = lump(d);',
  '  vec3 n = normalize(d - tx * ((lump(normalize(d + tx * e)) - l0) / e) - ty * ((lump(normalize(d + ty * e)) - l0) / e));',
  '  float nv = min(dot(n, -rd), 1.0);',
  '  if (nv < 0.03) { n = normalize(n - rd * (0.03 - nv)); nv = 0.03; }',
  '  vec3 rf = reflect(rd, n);',
  '  rimFade = smoothstep(0.16, 0.42, nv);',
  '  vec3 A = uCol[0];',
  '  vec3 F = mix(mix(A, vec3(1.0), 0.17), vec3(1.0), p5(nv) * 0.8 * smoothstep(0.0, 0.2, nv));',
  '  vec3 col = env(p, rf, 0) * F * mix(0.12, 1.0, smoothstep(0.04, 0.30, nv));',
  // A soft body light so the orb keeps its colour when the room around it is dark.
  '  float hemi = 0.5 + 0.5 * n.y;',
  '  col += A * (0.03 + 0.20 * uEn.x + 0.22 * uWob.w) * (0.15 + 0.5 * hemi * hemi) * nv;',
  '  col += A * pow(1.0 - nv, 5.0) * (0.06 + 0.35 * uEn.x);',
  '  return col;',
  '}',

  'vec3 shadeGlass(vec3 c, float r, vec3 p, vec3 rd){',
  '  vec3 n = (p - c) / r;',
  '  float nv = clamp(dot(n, -rd), 0.0, 1.0);',
  '  vec3 B = uCol[1];',
  '  rimFade = smoothstep(0.16, 0.42, nv);',
  '  float light = 0.11 + 0.14 * uAwake + 0.80 * uEn.y + 0.5 * uRip.y;',
  '  float F = 0.04 + 0.96 * p5(nv) * smoothstep(0.0, 0.16, nv);',
  '  vec3 col = env(p, reflect(rd, n), 1) * F * 1.3;',
  '  vec3 ri = refract(rd, n, 1.0 / 1.42);',
  '  float L = -2.0 * dot(p - c, ri);',
  '  vec3 p2 = p + ri * L, n2 = (p2 - c) / r;',
  '  vec3 ro2 = refract(ri, -n2, 1.42);',
  '  if (dot(ro2, ro2) < 0.5) ro2 = reflect(ri, -n2);',
  '  vec3 through = env(p2, ro2, 1);',
  '  col += through * (1.0 - F) * mix(vec3(0.75), B, 0.55) * 0.85;',
  // Closest approach of the ray inside the glass to the centre: the scattered light.
  '  vec3 m = p + ri * (L * 0.5) - c;',
  '  float d = length(m) / r;',
  '  col += B * light * (0.62 * exp(-d * d * 7.0) + 0.16 * (1.0 - d));',
  // The core: a small ball of light with slow currents on its surface.
  '  float rc = 0.27 + 0.09 * uEn.y;',
  '  float hc = rc * rc - d * d;',
  '  float aa = smoothstep(-0.012, 0.012, hc);',
  '  if (aa > 0.0) {',
  '    vec3 q = (m - ri * sqrt(max(hc, 0.0)) * r) / (r * rc);',
  '    float t = uRip.w;',
  '    vec3 w = q * 3.2 + vec3(sin(q.y * 4.0 + t * 0.7), sin(q.z * 4.0 - t * 0.5), sin(q.x * 4.0 + t * 0.6)) * 0.9;',
  '    float ra = 1.0 - abs(sin(w.x + w.y * 1.3 + t * 0.4)), rb = 1.0 - abs(sin(w.z * 1.4 - w.y + 1.0 - t * 0.3));',
  '    float cur = ra * ra * ra + rb * rb * rb;',
  '    float f = clamp(-dot(q, ri), 0.0, 1.0);',
  '    vec3 k = mix(B, vec3(1.0), 0.45 * min(cur, 1.0) * f);',
  '    col = mix(col, k * light * (0.55 + 1.9 * cur) * (0.35 + 0.75 * f), aa);',
  '  }',
  // The lit rim of the shell, and the light the core throws onto its inside.
  '  col += B * light * 0.55 * pow(1.0 - nv, 3.5);',
  '  col += B * light * 0.35 * smoothstep(0.55, 1.0, -n.y) * (1.0 - F);',
  '  return col;',
  '}',

  'vec3 shadeBead(vec3 c, float r, vec3 p, vec3 rd){',
  '  vec3 n = (p - c) / r;',
  '  vec3 g = vec3(0.0); float h = 0.0;',
  '  for (int i = 0; i < 8; i++) {',
  '    float a = dot(n, uBead[i].xyz) + uBeadPh[i];',
  '    g += uBead[i].xyz * (cos(a) * uBead[i].w);',
  '    h += sin(a) * uBead[i].w;',
  '  }',
  '  vec3 m = normalize(n - (g - n * dot(g, n)));',
  '  float nv = clamp(dot(m, -rd), 0.0, 1.0);',
  '  vec3 C = uCol[2];',
  '  rimFade = smoothstep(0.16, 0.42, nv);',
  '  float light = 0.34 + 0.12 * uAwake + 0.70 * uEn.z;',
  // Pearl: light from inside, thinner at the edge, with a drift of the other two hues.
  '  vec3 tint = mix(uCol[0], uCol[1], 0.5 + 0.5 * sin(nv * 5.0 + n.y * 2.0 + uRip.w * 0.25));',
  '  vec3 body = mix(C, tint, 0.34 + 0.5 * (1.0 - nv));',
  '  vec3 col = body * light * (0.26 + 1.05 * nv * nv + h * 1.1);',
  '  float F = 0.05 + 0.95 * p5(nv);',
  '  col += env(p, reflect(rd, m), 2) * F * (1.6 + 2.5 * uRip.z) ;',
  '  col += C * pow(1.0 - nv, 2.5) * light * 0.7;',
  '  return max(col, 0.0);',
  '}',

  // Composite the orbs over `bg`, far to near, each with an analytic soft edge.
  'vec3 orbs(vec3 ro, vec3 rd, vec3 bg, float px, float soft){',
  '  for (int i = 0; i < 3; i++) {',        // the air around each orb glows with it
  '    vec3 v = uOrb[i].xyz - ro; float b = dot(v, rd);',
  '    float d = sqrt(max(dot(v, v) - b * b, 0.0)) - uOrb[i].w;',
  '    bg += uCol[i] * (exp(-max(d, 0.0) * 2.9) * smoothstep(-0.1, 0.9, b) * (i == 0 ? 0.012 + 0.11 * uEn.x + 0.05 * uWob.w : i == 1 ? 0.02 + 0.13 * uEn.y : 0.04 + 0.11 * uEn.z));',
  '  }',
  '  for (int k = 0; k < 3; k++) {',
  '    int i = 2 - k;',
  '    vec3 c = uOrb[i].xyz; float r = uOrb[i].w;',
  '    vec3 v = c - ro;',
  '    float b = dot(v, rd);',
  '    if (b < 0.0) continue;',
  '    vec3 m = ro + rd * b - c;',
  '    float d = length(m);',
  '    if (d > r * 1.3 + 0.05) continue;',
  '    if (i == 0) r *= lump(m / max(d, 1e-4));',
  '    float w = px * b;',
  '    float a = clamp((r - d) / w, 0.0, 1.0);',
  '    if (a <= 0.0) continue;',
  '    a = mix(a, a * a, soft);',            // in the water the rim melts away instead of drawing an outline
  '    float h = sqrt(max(r * r - d * d, 0.0));',
  '    vec3 p = ro + rd * (b - h);',
  '    vec3 s;',
  '    if (i == 0) {',
  '      for (int j = 0; j < 3; j++) {',
  '        float q = uOrb[0].w * lump(normalize(p - c));',
  '        p = ro + rd * (b - sqrt(max(q * q - d * d, 0.0)));',
  '      }',
  '      s = shadeMetal(c, r, p, rd);',
  '    } else if (i == 1) s = shadeGlass(c, r, p, rd);',
  '    else s = shadeBead(c, r, p, rd);',
  '    bg = mix(bg, s, a);',
  '  }',
  '  return bg;',
  '}',

  'void main(){',
  '  vec2 q = vUv * 2.0 - 1.0;',
  '  vec3 rd = normalize(uFw + uRt * (q.x * uTan.x) + uUp * (q.y * uTan.y));',
  '  vec3 bg = wall(uCam, rd);',
  '  float tw = rd.y < -1e-4 ? uCam.y / -rd.y : 1e5;',
  '  vec3 h = uCam + rd * tw;',
  '  bool wet = h.z > -15.0;',
  '  vec2 g = vec2(0.0); vec3 ringCol = vec3(0.0);',
  '  if (wet) {',
  '    float t = uRip.w, far = 1.0 / (1.0 + sq(max(tw - 10.0, 0.0) * 0.09));',
  // Slow swell plus the live rings.
  '    g = vec2(cos(h.x * 1.1 + h.z * 0.7 + t * 0.35), cos(h.z * 1.6 - h.x * 0.5 - t * 0.28)) * 0.007;',
  '    g += vec2(cos(h.x * 3.7 - h.z * 2.3 - t * 0.6), cos(h.z * 4.4 + h.x * 2.9 + t * 0.5)) * 0.0035;',
    '    for (int i = 0; i < 12; i++) {',
  '      vec4 R = uRing[i];',
  '      if (R.w < 0.002) continue;',
  '      vec2 v = h.xz - R.xy;',
  '      float d = length(v), wd = i < 4 ? 0.20 : i < 8 ? 0.15 : 0.085;',
  '      float x = (d - R.z) / wd;',
  '      if (abs(x) > 4.0) continue;',
  '      float s = R.w * exp(-x * x * 0.42) * cos(x * 2.1) / (1.0 + d * 0.28);',
  '      g += v / max(d, 0.05) * s;',
  '      ringCol += uCol[i >> 2] * (max(s, 0.0) / (0.6 + d * d * 0.35));',
  '    }',
  '    g *= mix(0.35, 1.0, far);',
  '  }',
  '  vec3 n = normalize(vec3(-g.x, 1.0, -g.y));',
  '  vec3 r = reflect(rd, n); r.y = abs(r.y) + 1e-3; r = normalize(r);',
  '  float spread = max(length(dFdx(r)), length(dFdy(r)));',   // how far the mirror swings per pixel: the soft edge
  '  if (wet) {',
  '    float F = 0.10 + 0.90 * p5(max(dot(n, -rd), 0.0));',
  '    vec3 refl = wall(h, r);',
  '    refl = orbs(h, r, refl, min(uTan.z * 1.6 + 0.028 + spread * 2.4, 0.13), 1.0);',
  // The orbs keep the room light off the water right beneath them.
  '    float ao = 1.0;',
  '    for (int i = 0; i < 3; i++) {',
  '      vec3 v = uOrb[i].xyz - h; float d2 = dot(v, v);',
  '      ao *= 1.0 - 0.8 * min(sq(uOrb[i].w) / d2, 1.0) * v.y / sqrt(d2);',
  '    }',
  '    vec3 c = uWater * ao + pools(h) * 0.055 + ringCol * 0.55 + refl * min(F * 1.35, 1.0);',
  '    c *= smoothstep(uFloor.x, uFloor.y, vUv.y);',
  '    vec2 cq = (vUv - uCap.xy) * uCap.zw;',
  '    c *= 1.0 - 0.75 * exp(-dot(cq, cq));',
  '    bg = mix(bg, c, smoothstep(-15.0, -7.0, h.z));',
  '  }',
  '  o = vec4(orbs(uCam, rd, bg, uTan.z, 0.0), 1.0);',
  '}'
].join('\n');

// Labels: one small texture, three quads, drawn over the finished picture.
var VS_LABEL = [
  '#version 300 es',
  'uniform vec4 uRect;', 'uniform vec4 uSrc;', 'out vec2 vUv;',
  'void main(){ vec2 p = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)); vUv = uSrc.xy + p * uSrc.zw;',
  '  gl_Position = vec4(uRect.xy + p * uRect.zw, 0.0, 1.0); }'
].join('\n');
var FS_LABEL = [
  '#version 300 es', 'precision mediump float;',
  'uniform sampler2D uTex;', 'uniform vec4 uInk;', 'in vec2 vUv;', 'out vec4 o;',
  'void main(){ o = vec4(uInk.rgb, uInk.a * texture(uTex, vUv).a); }'
].join('\n');
var lab = { canvas: null, ctx: null, tex: null, px: 0, w: 0, h: 0, gen: -1, tw: [0, 0, 0] };
function labelsUpdate(px) {
  if (lab.gen === glGen && lab.px === px) return !!lab.tex;
  if (typeof document === 'undefined') return false;
  if (!lab.canvas) { lab.canvas = document.createElement('canvas'); lab.ctx = lab.canvas.getContext('2d'); }
  if (!lab.ctx) return false;
  if (lab.gen === glGen && lab.tex) gl.deleteTexture(lab.tex);
  lab.gen = glGen; lab.px = px;
  var gap = px * 0.42, x, i, j, c = lab.ctx;
  lab.w = Math.ceil(px * 8); lab.h = Math.ceil(px * 1.6);
  lab.canvas.width = lab.w; lab.canvas.height = lab.h * 3;
  c.font = '600 ' + px + 'px "JetBrains Mono", ui-monospace, monospace';
  c.fillStyle = '#fff'; c.textBaseline = 'middle'; c.textAlign = 'left';
  for (i = 0; i < 3; i++) {
    var s = LABELS[i], tw = -gap;
    for (j = 0; j < s.length; j++) tw += c.measureText(s.charAt(j)).width + gap;
    lab.tw[i] = tw; x = (lab.w - tw) / 2;
    for (j = 0; j < s.length; j++) { c.fillText(s.charAt(j), x, lab.h * (i + 0.5)); x += c.measureText(s.charAt(j)).width + gap; }
  }
  lab.tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, lab.tex);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, lab.canvas);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return true;
}

// ---- the WebGL renderer ----
var G = null, glFailed = false, builtGen = -1, gov = govNew({ budgetMs: 8 });
var POST = { exposure: 1.12, bloom: 0.55, threshold: 0.85, knee: 0.5, radius: 1.1, vignette: 0.45, grain: 0.014, aberration: 0, saturation: 1.06, time: 0 };
var CAM_D = 15;
var cam = { x: 0, y: 0, z: 0, tx: 0, ty: 0, pitch: 0 };
var vR = new Float32Array(3), vU = new Float32Array(3), vF = new Float32Array(3);
var bead = new Float32Array(32), beadPh = new Float32Array(8);
(function () {                          // eight fixed directions, finer and finer
  for (var i = 0; i < 8; i++) {
    var y = 1 - (i + 0.5) / 4, r = Math.sqrt(1 - y * y), a = i * 2.39996, k = 13 + i * 4.5;
    bead[i * 4] = Math.cos(a) * r * k; bead[i * 4 + 1] = y * k; bead[i * 4 + 2] = Math.sin(a) * r * k;
  }
})();

function camera(aspect) {
  var tall = 1 - ss(0.72, 1.25, aspect), wide = ss(1.5, 3, aspect);
  var spread = mix1(2.35, 3.1, wide);
  layout(tall, spread);
  var pitch = mix1(mix1(0.17, 0.135, wide), 0.36, tall);
  var hh = Math.max(mix1(mix1(2.1, 1.66, wide), 2.75, tall), mix1(spread + 1.32, 1.72, tall) / aspect);
  var ty = mix1(mix1(0.32, 0.35, wide), 0.35, tall);
  var yaw = 0.022 * Math.sin(T * 0.2094);
  cam.tx = hh * aspect / CAM_D; cam.ty = hh / CAM_D; cam.pitch = pitch;
  var cp = Math.cos(pitch), sp = Math.sin(pitch), cy = Math.cos(yaw), sy = Math.sin(yaw);
  vF[0] = -sy * cp; vF[1] = -sp; vF[2] = -cy * cp;
  vR[0] = cy; vR[1] = 0; vR[2] = -sy;
  vU[0] = -sy * sp; vU[1] = cp; vU[2] = -cy * sp;
  cam.x = -vF[0] * CAM_D - 0.13 * (1 - tall); cam.y = ty - vF[1] * CAM_D; cam.z = -vF[2] * CAM_D;
}
var pr = new Float32Array(2);
function project(x, y, z) {              // to -1..1
  x -= cam.x; y -= cam.y; z -= cam.z;
  var d = x * vF[0] + y * vF[1] + z * vF[2];
  pr[0] = (x * vR[0] + y * vR[1] + z * vR[2]) / d / cam.tx;
  pr[1] = (x * vU[0] + y * vU[1] + z * vU[2]) / d / cam.ty;
}

function buildGL() {
  postInit({ samples: 0, levels: 6, depth: false });
  return { scene: glProgram(GLSL_FULLSCREEN_VS, FS_SCENE, 'orbs'), label: glProgram(VS_LABEL, FS_LABEL, 'label') };
}

function drawGL(f, dt) {
  if (builtGen !== glGen) {
    try { G = buildGL(); builtGen = glGen; }
    catch (e) { if (gl.isContextLost()) return; glFailed = true; console.error('minimal: ' + e.message); return; }
  }
  var u = G.scene.u, i, aspect = glW / glH;
  camera(aspect);
  govBegin(gov);
  var k = Math.min(1, 1920 / glW, 1440 / glH) * gov.scale;
  postResize(Math.round(glW * k), Math.round(glH * k));
  postBegin();
  gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND);
  gl.useProgram(G.scene.prog);
  gl.uniform3f(u.uCam, cam.x, cam.y, cam.z);
  gl.uniform3fv(u.uRt, vR); gl.uniform3fv(u.uUp, vU); gl.uniform3fv(u.uFw, vF);
  gl.uniform3f(u.uTan, cam.tx, cam.ty, 2 * cam.ty / post.scene.h);
  gl.uniform4fv(u.uOrb, orb);
  gl.uniform3fv(u.uCol, cOrb);
  gl.uniform3fv(u.uEn, en);
  gl.uniform4f(u.uWob, wobPh, 0.012 + 0.075 * en[0], 0.07 * en[0], beats[0].pulse);
  gl.uniform4f(u.uRip, ripPh, beats[1].pulse, beats[2].pulse, T);
  gl.uniform4fv(u.uRing, ring);
  for (i = 0; i < 8; i++) {
    bead[i * 4 + 3] = (0.0025 + 0.010 * audSpec[48 + i * 2]) * (0.35 + en[2]) * 12 / (13 + i * 4.5);
    beadPh[i] = shimPh * (1 + i * 0.23) * (i & 1 ? -1 : 1) + i * 1.7;
  }
  gl.uniform4fv(u.uBead, bead); gl.uniform1fv(u.uBeadPh, beadPh);
  gl.uniform3fv(u.uWall, cWall); gl.uniform3fv(u.uWater, cWater); gl.uniform3fv(u.uStrip, cStrip);
  gl.uniform1f(u.uPool, 0.022 + 0.024 * awake.v + 0.04 * sat(level.v * 1.4));
  gl.uniform1f(u.uAwake, awake.v);
  captionSpace(f, aspect);
  gl.uniform4f(u.uCap, cap.x, cap.y, cap.rx, cap.ry); gl.uniform2f(u.uFloor, cap.lo, cap.hi);
  glDrawFullscreen();
  POST.time = T;
  postEnd(POST);
  govEnd(gov, dt);
  drawLabels(aspect);
}

// Where the captions go. In a row they share a strip along the bottom that the
// water fades out above, so no reflection ever runs behind them. On a portrait
// tile each one stands to the right of its orb, clear of its largest size.
var cap = { on: false, px: 0, x: 0, y: 0, rx: 0, ry: 0, lo: 0, hi: 0, at: new Float32Array(6) };
function captionSpace(f, aspect) {
  var ch = f.size.height, cw = f.size.width, i;
  var tall = 1 - ss(0.72, 1.25, aspect);
  cap.on = ch >= 180 && cw >= 300;
  cap.x = cap.y = -9; cap.rx = cap.ry = 1; cap.lo = 0; cap.hi = 0.2;
  if (!cap.on) return;
  var size = Math.max(11, Math.min(16, Math.min(ch * 0.018 + 6, cw * 0.022)));
  cap.px = Math.max(6, Math.round(size * glH / ch));
  var line = cap.px / glH;                         // one em as a fraction of the height
  for (i = 0; i < 3; i++) {
    if (tall > 0.5) {
      // The metal orb's caption sits by its lower flank: the glass orb's reflection is level with its middle.
      project(spots[i * 2] + R_MAX[i] * (i === 0 ? 0.76 : 1.12), i === 0 ? 0.09 : 1.02, spots[i * 2 + 1]);
      cap.at[i * 2] = pr[0] * 0.5 + 0.5 + line * 0.9 / aspect;
      cap.at[i * 2 + 1] = pr[1] * 0.5 + 0.5;
    } else {
      project(spots[i * 2], 0, spots[i * 2 + 1]);
      cap.at[i * 2] = pr[0] * 0.5 + 0.5; cap.at[i * 2 + 1] = line * 1.7;
    }
  }
  if (tall > 0.5) {
    cap.x = cap.at[0] + line * 1.9 / aspect; cap.y = cap.at[1];
    cap.rx = aspect / (line * 3.6); cap.ry = 1 / (line * 1.7);
  } else { cap.lo = line * 2.6; cap.hi = cap.lo + 0.13; }
}
function drawLabels(aspect) {
  if (!cap.on || !labelsUpdate(cap.px)) return;
  var u = G.label.u, tall = 1 - ss(0.72, 1.25, aspect), i;
  gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
  gl.useProgram(G.label.prog);
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, lab.tex);
  gl.uniform1i(u.uTex, 0);
  gl.bindVertexArray(glEmptyVao());
  for (i = 0; i < 3; i++) {
    var x = cap.at[i * 2] * glW + (tall > 0.5 ? lab.tw[i] / 2 : 0), y = cap.at[i * 2 + 1] * glH;
    x = Math.min(glW - lab.tw[i] / 2 - cap.px * 0.6, x);
    x = Math.round(x - lab.w / 2); y = Math.round(y - lab.h / 2);
    gl.uniform4f(u.uRect, x / glW * 2 - 1, y / glH * 2 - 1, lab.w / glW * 2, lab.h / glH * 2);
    gl.uniform4f(u.uSrc, 0, (i + 1) / 3, 1, -1 / 3);
    gl.uniform4f(u.uInk, 1, 1, 1, 0.56 + 0.3 * en[i]);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  gl.disable(gl.BLEND);
}

// ---- the Canvas 2D fallback: the same three orbs, painted ----
function css(o, k, a) {
  function ch(i) { var v = Math.min(1, cOrb[o * 3 + i] * k); return Math.round(255 * Math.pow(v, 1 / 2.2)); }
  return 'rgba(' + ch(0) + ',' + ch(1) + ',' + ch(2) + ',' + a + ')';
}
function glow2d(ctx, x, y, rx, ry, o, a) {
  ctx.save(); ctx.translate(x, y); ctx.scale(1, ry / rx);
  var g = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
  g.addColorStop(0, css(o, 1, a)); g.addColorStop(0.4, css(o, 1, a * 0.4)); g.addColorStop(1, css(o, 1, 0));
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, rx, 0, Math.PI * 2); ctx.fill(); ctx.restore();
}
function orb2d(ctx, x, y, r, o) {
  var g;
  if (o === 0) {
    g = ctx.createLinearGradient(0, y - r, 0, y + r);
    g.addColorStop(0, css(0, 0.5, 1)); g.addColorStop(0.16, css(0, 2.4, 1)); g.addColorStop(0.3, css(0, 0.35 + 0.3 * en[0], 1));
    g.addColorStop(0.56, css(0, 0.12 + 0.2 * en[0], 1)); g.addColorStop(0.62, css(0, 0.03, 1)); g.addColorStop(1, css(0, 0.3 + 0.5 * en[0], 1));
  } else if (o === 1) {
    var l = 0.4 + 1.4 * en[1];
    g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, css(1, l * 2.2, 1)); g.addColorStop(0.34, css(1, l, 1)); g.addColorStop(0.42, css(1, l * 0.3, 1));
    g.addColorStop(0.9, css(1, 0.05, 1)); g.addColorStop(1, css(1, 0.3 + l * 0.4, 1));
  } else {
    g = ctx.createRadialGradient(x - r * 0.2, y - r * 0.25, 0, x, y, r);
    g.addColorStop(0, css(2, 1.2 + en[2], 1)); g.addColorStop(0.7, css(2, 0.5 + 0.6 * en[2], 1)); g.addColorStop(1, css(2, 0.3 + 0.4 * en[2], 1));
  }
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.32)';
  ctx.beginPath(); ctx.ellipse(x, y - r * 0.68, r * 0.42, r * 0.1, 0, 0, Math.PI * 2); ctx.fill();
}
function draw2d(f) {
  var ctx = fallbackCtx(f), w = f.size.width, h = f.size.height, i, k;
  if (!ctx || !(w > 0 && h > 0)) return;
  layout(0, 1);
  var u = Math.min(h / 4.1, w / 9.4), line = h / 2 + Math.min(h * 0.2, u * 0.85), sp = Math.min(w * 0.3, u * 3.6);
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = '#050609'; ctx.fillRect(0, 0, w, h);
  for (i = 0; i < 3; i++) glow2d(ctx, w / 2 + (i - 1) * sp, line - u * 1.1, u * 3, u * 2.2, i, 0.10 + 0.2 * en[i]);
  for (k = 0; k < 2; k++) {              // reflections first, then the orbs
    for (i = 0; i < 3; i++) {
      var y = orb[i * 4 + 1] * u, r = orb[i * 4 + 3] * u;
      orb2d(ctx, w / 2 + (i - 1) * sp, k ? line - y : line + y, r, i);
    }
    if (!k) {
      var v = ctx.createLinearGradient(0, line, 0, h);
      v.addColorStop(0, 'rgba(4,5,8,0.62)');
      v.addColorStop(h >= 180 ? Math.max(0.3, 1 - 36 / (h - line)) : 1, 'rgba(4,5,8,0.99)'); v.addColorStop(1, 'rgba(4,5,8,0.99)');
      ctx.fillStyle = v; ctx.fillRect(0, line, w, h - line);
      for (i = 0; i < 3; i++) glow2d(ctx, w / 2 + (i - 1) * sp, line + u * 0.12, u * 1.5, u * 0.26, i, 0.14 + 0.5 * en[i]);
      ctx.lineWidth = Math.max(1, u * 0.018);
      for (i = 0; i < NR; i++) {
        var a = ring[i * 4 + 3];
        if (a < 0.01) continue;
        ctx.strokeStyle = css(i >> 2, 1.2, Math.min(0.7, a * 3));
        ctx.beginPath(); ctx.ellipse(w / 2 + ((i >> 2) - 1) * sp, line + u * 0.12, ring[i * 4 + 2] * u, ring[i * 4 + 2] * u * 0.17, 0, 0, Math.PI * 2); ctx.stroke();
      }
    }
  }
  if (h >= 180) {
    ctx.fillStyle = 'rgba(255,255,255,0.62)'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = '600 12px "JetBrains Mono", ui-monospace, monospace';
    for (i = 0; i < 3; i++) ctx.fillText(LABELS[i], w / 2 + (i - 1) * sp, Math.min(h - 18, line + u * 2.2 + 14));
  }
}

viz.on('frame', function (f) {
  if (!f || !f.size) return;
  var dt = f.dt;
  if (!(dt > 0)) dt = 0.016; else if (dt > 0.25) dt = 0.25;
  stepAudio(f, dt);
  audSpectrum(f, dt, 0.015, 0.14);
  colours(f.theme);
  if (gl && !glFailed) { if (glFrame()) drawGL(f, dt); if (!glFailed) return; }
  draw2d(f);
});
