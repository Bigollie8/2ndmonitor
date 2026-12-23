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

// Spectrogram / illuminated frequency archive. Kit blocks are prepended below.
// Instrument invariants: 64 log bands, 30–16000 Hz, 120 CSS px/s, heat = 1.4*v.
var ROWS = 4096, BINS = 68;
var history = new Uint8Array(ROWS * BINS), column = new Uint8Array(BINS);
var previous = new Float32Array(BINS), current = new Float32Array(BINS);
var profile = new Float32Array(128), wave = new Float32Array(128);
var head = 0, fraction = 0, elapsed = 0, level = 0, bass = 0, mid = 0, treble = 0;
var written = 0, hits = new Float32Array(3);
var ramp = new Uint8Array(256 * 4), cssRamp = new Array(256);
var accent = new Float32Array(3), accent2 = new Float32Array(3);
var labA = new Float32Array(3), labB = new Float32Array(3), color = new Float32Array(3);
var themeA = '', themeB = '', changedTheme = true;
var rect = new Float32Array(4), sizeW = 0, sizeH = 0, small = false;
var G = null, built = -1, failed = false, atlas = null, atlasCtx = null;
var fallbackW = 0, fallbackH = 0, fallbackScroll = 0;
var fbHistory=null,fbHistoryCtx=null,fbPixels=null,fbHead=0,fbThemeA='',fbThemeB='';
var frequencies = [50, 100, 200, 500, 1000, 2000, 5000, 10000];
var frequencyLabels = ['50', '100', '200', '500', '1k', '2k', '5k', '10k'];

function clamp(v) { return Math.max(0, Math.min(1, v || 0)); }
function follow(v, target, dt, a, r) { return v + (target - v) * (1 - Math.exp(-dt / (target > v ? a : r))); }
function parseColor(s, out) {
  s = (s || '#999999').replace('#', '');
  if (s.length === 3) s = s[0]+s[0]+s[1]+s[1]+s[2]+s[2];
  var n = parseInt(s, 16); if (!isFinite(n)) n = 0x999999;
  out[0] = ((n >> 16) & 255) / 255; out[1] = ((n >> 8) & 255) / 255; out[2] = (n & 255) / 255;
}
function linear(v) { return v <= .04045 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); }
function luminance(r,g,b) {return .2126*linear(r/255)+.7152*linear(g/255)+.0722*linear(b/255);}
function srgb(v) { return v <= .0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1/2.4) - .055; }
function toLab(c, out) {
  var r=linear(c[0]),g=linear(c[1]),b=linear(c[2]);
  var l=Math.cbrt(.4122214708*r+.5363325363*g+.0514459929*b);
  var m=Math.cbrt(.2119034982*r+.6806995451*g+.1073969566*b);
  var s=Math.cbrt(.0883024619*r+.2817188376*g+.6299787005*b);
  out[0]=.2104542553*l+.793617785*m-.0040720468*s;
  out[1]=1.9779984951*l-2.428592205*m+.4505937099*s;
  out[2]=.0259040371*l+.7827717662*m-.808675766*s;
}
function fromLab(L,a,b,out) {
  var l=Math.pow(L+.3963377774*a+.2158037573*b,3);
  var m=Math.pow(L-.1055613458*a-.0638541728*b,3);
  var s=Math.pow(L-.0894841775*a-1.291485548*b,3);
  out[0]=clamp(srgb(4.0767416621*l-3.3077115913*m+.2309699292*s));
  out[1]=clamp(srgb(-1.2684380046*l+2.6097574011*m-.3413193965*s));
  out[2]=clamp(srgb(-.0041960863*l-.7034186147*m+1.707614701*s));
}
function theme(f) {
  var t=f.theme || {}, a=t.accent || '#999999', b=t.accent2 || '#dddddd';
  if(a===themeA && b===themeB) return;
  themeA=a;themeB=b;changedTheme=true;
  parseColor(a,accent);parseColor(b,accent2);toLab(accent,labA);toLab(accent2,labB);
  // Fixed lightness stops preserve amplitude ordering even with a charcoal album.
  // Hue and chroma follow the two album colours in OKLab.
  var lastY=0;
  for(var i=0;i<256;i++) {
    var h=i/255, L, ca, cb, t;
    if(h<.5) { t=h*2;L=.16+.46*t;ca=labA[1]*(.12+.88*t)*.84;cb=labA[2]*(.12+.88*t)*.84; }
    else if(h<.85) {t=(h-.5)/.35;L=.62+.19*t;ca=(labA[1]*(1-t)+labB[1]*t)*.84;cb=(labA[2]*(1-t)+labB[2]*t)*.84;}
    else {t=(h-.85)/.15;L=.81+.17*t;ca=labB[1]*(1-t)*.84;cb=labB[2]*(1-t)*.84;}
    fromLab(L,ca,cb,color);
    var r=Math.round(color[0]*255),g=Math.round(color[1]*255),bb=Math.round(color[2]*255);
    // Gamut clipping and 8-bit rounding can reverse neighbouring lightness
    // levels. Lift only those entries so no album can invert the scale.
    var Y=luminance(r,g,bb);
    while(Y<lastY-1e-10 && (r<255||g<255||bb<255)){
      r=Math.min(255,r+1);g=Math.min(255,g+1);bb=Math.min(255,bb+1);Y=luminance(r,g,bb);
    }
    lastY=Y;
    ramp[i*4]=r;ramp[i*4+1]=g;ramp[i*4+2]=bb;ramp[i*4+3]=255;
    cssRamp[i]='rgb('+r+','+g+','+bb+')';
  }
  fromLab(.72,labA[1]*.8,labA[2]*.8,accent);
  fromLab(.80,labB[1]*.8,labB[2]*.8,accent2);
}
function layout(w,h) {
  sizeW=w;sizeH=h;small=w<320 || h<140;
  rect[0]=small?0:48;rect[1]=small?0:42;
  rect[2]=small?w:w-(w<650?100:142);
  rect[3]=small?h:h-62;
}
function tickY(f) {return rect[3]-Math.log(f/30)/Math.log(16000/30)*(rect[3]-rect[1]);}
function chrome(c,w,h) {
  if(!c || typeof c.fillText!=='function' || small) return;
  var l=rect[0],t=rect[1],r=rect[2],b=rect[3];
  c.font='10px ui-monospace, SFMono-Regular, Consolas, monospace';
  c.textBaseline='middle';c.textAlign='left';c.fillStyle='rgba(224,234,234,.76)';
  c.fillText('S P E C T R O G R A M',l,19);
  c.fillStyle='rgba(220,231,233,.65)';
  if(w>680)c.fillText('30 Hz — 16 kHz  /  64 BANDS',l+225,19);
  c.fillText('LIVE',r+14,19);
  c.textAlign='right';c.fillText('Hz',l-11,t-9);
  for(var i=0;i<frequencies.length;i++) {
    if(h<250 && i%2===0)continue;
    c.fillStyle='rgba(220,231,233,.65)';c.fillText(frequencyLabels[i],l-11,tickY(frequencies[i]));
  }
  c.textAlign='center';
  for(var s=0;r-s*120>=l;s++) {
    var x=r-s*120;
    c.fillStyle='rgba(220,231,233,.65)';c.fillRect(x,b+31,1,4);
    if(s%2===0)c.fillText(s===0?'NOW':'−'+s+'s',x,b+45);
  }
  c.textAlign='left';c.fillStyle='rgba(220,231,233,.65)';
  c.font='10px ui-monospace, SFMono-Regular, Consolas, monospace';
  c.fillText('K',r+8,b+9);c.fillText('S',r+8,b+17);c.fillText('H',r+8,b+25);
  if(w>650){
    c.fillText('L',r+105,b-(b-t)/6);c.fillText('M',r+105,(t+b)/2);c.fillText('H',r+105,t+(b-t)/6);
    c.textAlign='center';c.fillText('1.0',w-22,t-10);c.fillText('0.0',w-22,b+12);
  }
}
function makeAtlas() {
  if(typeof document==='undefined')return;
  if(!atlas){atlas=document.createElement('canvas');atlasCtx=atlas.getContext('2d');}
  if(!atlasCtx)return;
  var scale=Math.min(2,glW/sizeW);
  atlas.width=Math.round(sizeW*scale);atlas.height=Math.round(sizeH*scale);
  atlasCtx.setTransform(scale,0,0,scale,0,0);chrome(atlasCtx,sizeW,sizeH);
  gl.bindTexture(gl.TEXTURE_2D,G.atlas);
  gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,atlas);
}

var MAP_FS=`#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 vUv;out vec4 frag;
uniform sampler2D uHistory,uRamp,uProfile,uWave;
uniform vec2 uSize;uniform vec4 uRect;
uniform float uHead,uFraction,uTime,uLevel,uBass,uMid,uTreble,uReduced,uWritten;
uniform vec3 uA,uB,uHits;
// The unwritten region uses the host's silent floor for display only.
float hist(float age,int bin){if(age>=uWritten||age>=4096.)return bin<64?10./255.:0.;int row=(int(uHead)-int(age)+8192)%4096;return texelFetch(uHistory,ivec2(clamp(bin,0,67),row),0).r;}
float vertical(float age,float bin){
 int b=int(floor(bin));float f=fract(bin);
 float a=hist(age,clamp(b-1,0,63)),c=hist(age,clamp(b,0,63)),d=hist(age,clamp(b+1,0,63)),e=hist(age,clamp(b+2,0,63));
 float v=c+.5*f*(d-a+f*(2.*a-5.*c+4.*d-e+f*(3.*(c-d)+e-a)));
 return clamp(v,min(c,d),max(c,d));
}
float field(float age,float bin){float x=max(0.,age-uFraction);return mix(vertical(floor(x),bin),vertical(floor(x)+1.,bin),fract(x));}
vec3 heat(float v){return texture(uRamp,vec2(clamp(v*1.4,0.,1.),.5)).rgb;}
float line(float d,float width){return 1.-smoothstep(width,width+1.,abs(d));}
vec3 toLinear(vec3 c){return mix(c/12.92,pow((c+.055)/1.055,vec3(2.4)),step(vec3(.04045),c));}
vec3 toSrgb(vec3 c){return mix(c*12.92,1.055*pow(max(c,0.),vec3(1./2.4))-.055,step(vec3(.0031308),c));}
void main(){
 vec2 p=vec2(vUv.x,1.-vUv.y)*uSize;float l=uRect.x,t=uRect.y,r=uRect.z,b=uRect.w;
 vec3 col=vec3(.022,.027,.031)+uA*.012;
 float age=r-p.x,bin=clamp((b-p.y)/(b-t)*64.-.5,0.,63.);
 bool inplot=p.x>=l&&p.x<=r&&p.y>=t&&p.y<=b;
 if(inplot){
  float v=field(age,bin);float h=clamp(v*1.4,0.,1.);col=heat(v);
  // Explicit 1.5 CSS-pixel taps keep the foil equally raised at DPR 1 and 2.
  // Shade in linear light: diffuse AND the tight shoulder highlight together
  // remain within +/-12% luminance of the unmodified, truthful colour ramp.
  float dy=96./(b-t);
  float dxh=(min(1.,field(age-1.5,bin)*1.4)-min(1.,field(age+1.5,bin)*1.4))/3.;
  float dyh=(min(1.,field(age,bin-dy)*1.4)-min(1.,field(age,bin+dy)*1.4))/3.;
  vec3 normal=normalize(vec3(-dxh*42.,-dyh*42.,1.));
  vec3 light=normalize(vec3(-.55,-.7,1.)),halfLight=normalize(light+vec3(0.,0.,1.));
  float spec=pow(max(0.,dot(normal,halfLight)),64.)-pow(halfLight.z,64.);
  float relief=clamp((dot(normal,light)-light.z)*1.2+spec*.23*smoothstep(.35,.85,h),-.12,.12);
  col=toSrgb(toLinear(col)*(1.+relief));
  vec2 panel=(p-vec2(l,t))/vec2(r-l,b-t);
  col+=uA*.022*(1.-h)*exp(-length((panel-vec2(.7,.4))*vec2(1.,1.4))*2.);
  col+=uA*pow(max(0.,h-.78)/.22,2.)*.055;
  float vline=1.-smoothstep(.3,1.2,abs(mod(age+60.,120.)-60.));
  float octave=1.-smoothstep(.3,1.0,abs(mod(log(30.)+(b-p.y)/(b-t)*log(16000./30.),log(2.))-.0)*(b-t)/log(16000./30.));
  col+=vec3(.034)*vline*(1.-h*.7);col+=vec3(.012)*octave*(1.-h*.7);
  float edge=min(min(p.x-l,r-p.x),min(p.y-t,b-p.y));
  col*=.94+.06*smoothstep(0.,25.,edge);
  col+=vec3(.06)*line(p.y-t,.25)+vec3(.035)*line(p.x-l,.25);
  // The newest level is a hairline above the map, not a global flash.
  if(p.y<t+2.)col=mix(col,uA,.14+hist(floor(max(0.,age-uFraction)),67)*.6);
 }
 if(uRect.x>0.){
  // Exact frequency reference rules, 30 Hz to 16 kHz.
  float freq[8]=float[8](50.,100.,200.,500.,1000.,2000.,5000.,10000.);
  for(int i=0;i<8;i++){
   float y=b-log(freq[i]/30.)/log(16000./30.)*(b-t);
   float rule=line(p.y-y,.2);
   if(p.x>l&&p.x<r)col+=vec3(.035)*rule;
   if(p.x>=l-5.&&p.x<l)col+=vec3(.22)*rule;
  }
  if(p.x>=l&&p.x<=r&&p.y>b+5.&&p.y<b+29.){
   int lane=int((p.y-b-5.)/8.);float v=hist(floor(max(age-uFraction,0.)),64+lane);
   vec3 c=lane==0?uA:lane==1?uB:vec3(.8);
   float centre=b+9.+float(lane)*8.;col+=c*(.065+v*1.3)*line(p.y-centre,.3+min(1.,v*1.8)*2.2);
  }
  float profileWidth=uSize.x>650.?74.:54.;
  if(p.x>r+8.&&p.x<r+14.+profileWidth&&p.y>=t&&p.y<=b){
   vec2 pr=texture(uProfile,vec2((bin+.5)/64.,.5)).rg;
   float magnitude=min(1.,pr.x*1.4),x=r+12.+magnitude*profileWidth,peak=r+12.+min(1.,pr.y*1.4)*profileWidth;
   float region=bin/63.;vec3 c=mix(uA,uB,smoothstep(.23,.72,region));
   c=mix(c,vec3(.9),smoothstep(.68,1.,region)*.45);
   float band=mix(uBass,uMid,smoothstep(.23,.43,region));band=mix(band,uTreble,smoothstep(.57,.77,region));
   float d=p.x-x,across=clamp((p.x-r-12.)/profileWidth,0.,1.);
   col+=c*(.17+across*.26+band*.25)*(1.-smoothstep(-1.,0.,d))*step(r+12.,p.x);
   col+=c*exp(-abs(d)*.4)*.12;
   col+=c*line(d,.55)*.85;
   col+=mix(c,vec3(1.),.35)*line(p.x-peak,.35)*.48;
   col+=vec3(.03)*line(p.x-r-12.,.3);
  }
  if(uSize.x>650.&&p.x>uSize.x-26.&&p.x<uSize.x-18.&&p.y>=t&&p.y<=b)
    col=heat((b-p.y)/(b-t)/1.4);
  // Calm three-band lamps; no synthetic content is added to the history.
  for(int i=0;i<3;i++){
    float y=mix(b,t,(float(i)+.5)/3.);float en=i==0?uBass:i==1?uMid:uTreble;
    float radius=length(p-vec2(r+(uSize.x>650.?98.:78.),y)),power=clamp(en*2.1,0.,1.);
    vec3 lampColor=i==0?uA:i==1?mix(uA,uB,.6):mix(uB,vec3(.95),.45);
    col+=lampColor*((1.-smoothstep(2.,3.,radius))*(.16+power*.72)+exp(-radius*radius/33.)*power*.18);
  }
  if(uSize.x>650.&&p.x>r+12.&&p.x<r+86.&&p.y<40.&&p.y>26.){
    float wav=texture(uWave,vec2((p.x-r-12.)/74.,.5)).r;
    col+=uA*.06*line(p.y-33.,.2);
    col+=uA*line(p.y-33.-clamp(wav*2.,-.9,.9)*6.,.4)*.85;
  }
 }
 if(p.y>=t&&p.y<=b){float strength=.36+uLevel*.30+uHits.x*.48+(1.-uReduced)*.025*sin(uTime*.7);
  col+=uA*exp(-abs(p.x-r)/ (2.6+uHits.x*3.8))*strength*(.15+uHits.x*.2);
  col+=mix(uA,vec3(1.),.3)*line(p.x-r,.4+uHits.x*1.6)*strength;
 }
 frag=vec4(col,1.);
}`;
var FINISH_FS=`#version 300 es
precision highp float;in vec2 vUv;out vec4 frag;
uniform sampler2D uScene,uAtlas;uniform vec2 uPixel,uSize;uniform vec4 uRect;uniform vec3 uHits,uA,uB;
void main(){
 vec3 c=texture(uScene,vUv).rgb;vec3 glow=vec3(0.);
 for(int i=0;i<8;i++){float a=float(i)*.785398;vec2 off=vec2(cos(a),sin(a))*uPixel*3.;
  vec3 n=texture(uScene,vUv+off).rgb;glow+=max(n-.55,0.);}
 c+=glow*.035;
 vec2 p=vec2(vUv.x,1.-vUv.y)*uSize;
 if(p.x>uRect.x&&p.x<uRect.z&&p.y>uRect.y&&p.y<uRect.w){
  float grain=fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))))-.5;
  c+=grain*.0035;
 }
 vec4 ink=texture(uAtlas,vec2(vUv.x,1.-vUv.y));
 if(uRect.x>0.&&p.x>uRect.z+6.&&p.x<uRect.z+17.&&p.y>uRect.w+5.&&p.y<uRect.w+29.){
  int lane=int((p.y-uRect.w-5.)/8.);float hit=uHits[lane];
  ink.rgb=mix(ink.rgb,lane==0?uA:lane==1?uB:vec3(1.),hit);
  ink.a=min(1.,ink.a*(1.+hit*.54));
  c+=(lane==0?uA:lane==1?uB:vec3(.8))*hit*.16*exp(-length(p-vec2(uRect.z+11.,uRect.w+9.+float(lane)*8.))*.3);
 }
 c=mix(c,ink.rgb,ink.a);
 frag=vec4(c,1.);
}`;
function texture(w,h,internal,format,type,data,filter) {
  var tx=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,tx);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,filter||gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,filter||gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D,0,internal,w,h,0,format,type,data);return tx;
}
function buildGL() {
  gl.pixelStorei(gl.UNPACK_ALIGNMENT,1);
  G={ map:glProgram(GLSL_FULLSCREEN_VS,MAP_FS,'spectrogram map'),finish:glProgram(GLSL_FULLSCREEN_VS,FINISH_FS,'spectrogram finish'),
    hist:texture(68,ROWS,gl.R8,gl.RED,gl.UNSIGNED_BYTE,history),ramp:texture(256,1,gl.RGBA8,gl.RGBA,gl.UNSIGNED_BYTE,ramp,gl.LINEAR),
    profile:texture(64,1,gl.RG16F,gl.RG,gl.FLOAT,profile,gl.LINEAR),wave:texture(128,1,gl.R16F,gl.RED,gl.FLOAT,wave,gl.LINEAR),
    atlas:texture(1,1,gl.RGBA8,gl.RGBA,gl.UNSIGNED_BYTE,null,gl.LINEAR),
    scene:texture(1,1,gl.RGBA8,gl.RGBA,gl.UNSIGNED_BYTE,null,gl.LINEAR),fb:gl.createFramebuffer(),w:0,h:0 };
  built=glGen;changedTheme=true;
}
function bind(tx,unit,uniform) {gl.activeTexture(gl.TEXTURE0+unit);gl.bindTexture(gl.TEXTURE_2D,tx);gl.uniform1i(uniform,unit);}
function step(f,dt) {
  elapsed+=dt;var spectrum=viz.bins(64),on=f.onset||{};
  for(var i=0;i<64;i++){
    current[i]=clamp(spectrum[i]);
    profile[i*2]=follow(profile[i*2],current[i],dt,.018,.18);
    profile[i*2+1]=Math.max(profile[i*2],profile[i*2+1]-dt*.19);
  }
  current[64]=clamp(on.kick);current[65]=clamp(on.snare);current[66]=clamp(on.hat);current[67]=clamp(f.level);
  for(i=0;i<3;i++)hits[i]=follow(hits[i],clamp(current[64+i]/(i===0?.55:i===1?.6:.3))*(f.reducedMotion?.25:1),dt,f.reducedMotion?.12:.008,f.reducedMotion?.3:.10);
  var bands=f.bands||{};
  level=follow(level,current[67],dt,.025,.25);bass=follow(bass,clamp(bands.bass),dt,.02,.25);
  mid=follow(mid,clamp(bands.mid),dt,.02,.25);treble=follow(treble,clamp(bands.treble),dt,.02,.25);
  for(i=0;i<128;i++)wave[i]=f.waveform?(f.waveform[i*8]-128)/128:0;
  var oldFraction=fraction;fraction+=dt*120;var n=Math.floor(fraction+1e-8);fraction-=n;
  if(written===0)previous.set(current);
  if(gl&&G&&!glLost){gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,G.hist);}
  for(var k=0;k<n;k++) {
    // Interpolate only between actual samples, at fixed wall-clock columns.
    var mix=clamp((k+1-oldFraction)/(dt*120));head=(head+1)%ROWS;
    for(i=0;i<BINS;i++)column[i]=Math.round((previous[i]+(current[i]-previous[i])*mix)*255);
    history.set(column,head*BINS);
    written=Math.min(ROWS,written+1);
    if(gl&&G&&!glLost)gl.texSubImage2D(gl.TEXTURE_2D,0,0,head,BINS,1,gl.RED,gl.UNSIGNED_BYTE,column);
  }
  previous.set(current);
}
function drawGL(f) {
  var resize=sizeW!==f.size.width||sizeH!==f.size.height;
  if(resize)layout(f.size.width,f.size.height);
  var scale=Math.min(1,1440/glH),w=Math.round(glW*scale),h=Math.round(glH*scale);
  if(G.w!==w||G.h!==h){
    G.w=w;G.h=h;gl.bindTexture(gl.TEXTURE_2D,G.scene);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA8,w,h,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
    gl.bindFramebuffer(gl.FRAMEBUFFER,G.fb);gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,G.scene,0);
    if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw new Error('Incomplete spectrogram target');
    resize=true;
  }
  if(changedTheme){gl.bindTexture(gl.TEXTURE_2D,G.ramp);gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,256,1,gl.RGBA,gl.UNSIGNED_BYTE,ramp);}
  if(resize||changedTheme)makeAtlas();changedTheme=false;
  gl.bindTexture(gl.TEXTURE_2D,G.profile);gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,64,1,gl.RG,gl.FLOAT,profile);
  gl.bindTexture(gl.TEXTURE_2D,G.wave);gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,128,1,gl.RED,gl.FLOAT,wave);
  gl.disable(gl.BLEND);gl.disable(gl.DEPTH_TEST);gl.disable(gl.CULL_FACE);
  gl.bindFramebuffer(gl.FRAMEBUFFER,G.fb);gl.viewport(0,0,w,h);
  gl.useProgram(G.map.prog);var u=G.map.u;
  bind(G.hist,0,u.uHistory);bind(G.ramp,1,u.uRamp);bind(G.profile,2,u.uProfile);bind(G.wave,3,u.uWave);
  gl.uniform2f(u.uSize,sizeW,sizeH);gl.uniform4fv(u.uRect,rect);gl.uniform1f(u.uHead,head);gl.uniform1f(u.uFraction,fraction);
  gl.uniform1f(u.uWritten,written);gl.uniform3fv(u.uHits,hits);
  gl.uniform1f(u.uTime,elapsed);gl.uniform1f(u.uLevel,level);gl.uniform1f(u.uBass,bass);gl.uniform1f(u.uMid,mid);gl.uniform1f(u.uTreble,treble);
  gl.uniform1f(u.uReduced,f.reducedMotion?1:0);gl.uniform3fv(u.uA,accent);gl.uniform3fv(u.uB,accent2);glDrawFullscreen();
  gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.viewport(0,0,glW,glH);gl.useProgram(G.finish.prog);u=G.finish.u;
  bind(G.scene,0,u.uScene);bind(G.atlas,1,u.uAtlas);gl.uniform2f(u.uPixel,1/w,1/h);gl.uniform2f(u.uSize,sizeW,sizeH);gl.uniform4fv(u.uRect,rect);
  gl.uniform3fv(u.uHits,hits);gl.uniform3fv(u.uA,accent);gl.uniform3fv(u.uB,accent2);glDrawFullscreen();
}
function paintFallbackHistory(c,l,t,r,b) {
  if(!fbHistory&&typeof document!=='undefined'){
    var canvas=document.createElement('canvas');
    if(canvas&&typeof canvas.getContext==='function'){
      fbHistory=canvas;fbHistory.width=ROWS;fbHistory.height=64;fbHistoryCtx=canvas.getContext('2d');
      if(fbHistoryCtx)fbPixels=fbHistoryCtx.createImageData(ROWS,64);
    }
  }
  if(!fbPixels)return false;
  var rebuild=fbThemeA!==themeA||fbThemeB!==themeB;
  var n=rebuild?ROWS:(head-fbHead+ROWS)%ROWS;
  for(var col=0;col<n;col++){
    var x=rebuild?col:(fbHead+1+col)%ROWS;
    for(var y=0;y<64;y++){
      var p=(y*ROWS+x)*4,sample=(head-x+ROWS)%ROWS>=written?10:history[x*BINS+63-y];
      var v=Math.min(255,Math.round(sample*1.4))*4;
      fbPixels.data[p]=ramp[v];fbPixels.data[p+1]=ramp[v+1];fbPixels.data[p+2]=ramp[v+2];fbPixels.data[p+3]=255;
    }
    if(!rebuild)fbHistoryCtx.putImageData(fbPixels,0,0,x,0,1,64);
  }
  if(rebuild)fbHistoryCtx.putImageData(fbPixels,0,0);
  fbHead=head;fbThemeA=themeA;fbThemeB=themeB;
  c.fillStyle='#090c0e';c.fillRect(0,0,sizeW,sizeH);
  var width=Math.min(ROWS-1,r-l),start=(head+1+fraction-width+ROWS)%ROWS;
  var first=Math.min(width,ROWS-start);
  c.imageSmoothingEnabled=true;
  c.drawImage(fbHistory,start,0,first,64,r-width,t,first,b-t);
  if(first<width)c.drawImage(fbHistory,0,0,width-first,64,r-width+first,t,width-first,b-t);
  // No readback or repeated grid compositing in the browser fallback.
  return true;
}
function draw2d(f,dt) {
  var c=fallbackCtx(f);if(!c)return;
  var w=f.size.width,h=f.size.height,dpr=f.dpr||1;
  layout(w,h);var l=rect[0],t=rect[1],r=rect[2],b=rect[3];
  if(fallbackW!==w||fallbackH!==h){c.fillStyle=cssRamp[14];c.fillRect(0,0,w,h);fallbackW=w;fallbackH=h;}
  fallbackScroll+=dt*120;var move=Math.floor(fallbackScroll+1e-8);fallbackScroll-=move;
  var painted=paintFallbackHistory(c,l,t,r,b);
  if(!painted&&move>0&&w>move){
    // ImageData coordinates are physical pixels even on a scaled 2D context.
    var pixels=Math.round(move*dpr),pw=Math.round(w*dpr),ph=Math.round(h*dpr);
    var img=c.getImageData(pixels,0,pw-pixels,ph);if(img)c.putImageData(img,0,0);
    for(var i=0;i<64;i++){c.fillStyle=cssRamp[Math.min(255,Math.round(current[i]*1.4*255))];c.fillRect(r-move,b-(i+1)*(b-t)/64,move,(b-t)/64+1);}
  }
  // Minimal recording contexts used by the speed test intentionally lack paths/text.
  if(typeof c.beginPath!=='function')return;
  c.fillStyle='#090c0e';c.fillRect(0,0,w,t);c.fillRect(0,b,w,h-b);c.fillRect(0,0,l,h);c.fillRect(r,0,w-r,h);
  c.strokeStyle='rgba(220,235,235,.09)';c.lineWidth=1;
  for(var j=0;j<frequencies.length;j++){var y=tickY(frequencies[j]);c.beginPath();c.moveTo(l,y);c.lineTo(r,y);c.stroke();}
  c.strokeStyle='rgba(220,235,235,.04)';
  for(var sx=r;sx>=l;sx-=120){c.beginPath();c.moveTo(sx,t);c.lineTo(sx,b);c.stroke();}
  c.strokeStyle=cssRamp[190];c.beginPath();
  for(j=0;j<64;j++){var xx=r+12+Math.min(1,profile[j*2]*1.4)*(w>650?74:54),yy=b-(j+.5)/64*(b-t);if(j===0)c.moveTo(xx,yy);else c.lineTo(xx,yy);}c.stroke();
  c.fillStyle=cssRamp[Math.round(165+hits[0]*75)];c.fillRect(r-hits[0],t,1+hits[0]*2,b-t);
  if(!small&&w>650){
    for(j=0;j<128;j++){c.fillStyle=cssRamp[255-j*2];c.fillRect(w-26,t+j/128*(b-t),8,(b-t)/128+1);}
  }
  // Read the same ring for onset lanes; all three histories survive frame-rate changes.
  if(!small)for(j=0;j<3;j++){
    c.fillStyle=cssRamp[j===0?128:j===1?215:255];
    for(var x=l;x<r;x+=3){var row=(head-Math.floor(r-x)+ROWS)%ROWS;var en=history[row*BINS+64+j]/255,height=1+Math.min(1,en*1.8)*4;c.globalAlpha=.09+en*.9;c.fillRect(x,b+9+j*8-height/2,2,height);}
  }
  c.globalAlpha=1;chrome(c,w,h);
}
viz.on('frame',function(f){
  if(!f||!f.size||!(f.size.width>0&&f.size.height>0))return;
  var dt=Number.isFinite(f.dt)&&f.dt>0?Math.min(.25,f.dt):1/60;
  theme(f);
  if(gl&&!failed&&!glLost&&built!==glGen){try{buildGL();}catch(e){if(gl.isContextLost())return;failed=true;console.error('spectrogram: '+e.message);}}
  step(f,dt);
  if(gl&&!failed){if(glFrame()){try{drawGL(f);}catch(e){if(gl.isContextLost())return;failed=true;console.error('spectrogram: '+e.message);}}if(!failed)return;}
  draw2d(f,dt);
});
