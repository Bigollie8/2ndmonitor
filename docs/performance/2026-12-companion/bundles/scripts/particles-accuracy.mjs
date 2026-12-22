// CPU port of the integration loop in bundles/particles SIM_VS, to see how far the
// flight drifts from the 60 fps one when a frame is played in fewer, longer steps.
// Usage: node particles-accuracy.mjs
const N = 3000, SECS = 12, BEAT = 0.5;
let seed = 1; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
const mix = (a, b, t) => a + (b - a) * t, ss = (a, b, x) => { x = Math.min(1, Math.max(0, (x - a) / (b - a))); return x * x * (3 - 2 * x); };
const eddy = (x, y, z, t) => [Math.sin(z * 2.3 + t) + Math.cos(y * 1.9 - t * 0.7), Math.sin(x * 2.1 - t * 0.8) + Math.cos(z * 2.6 + t * 0.5), Math.sin(y * 2.4 + t * 0.6) + Math.cos(x * 1.8 + t)];
const pts = Array.from({ length: N }, () => {
  const a = rnd() * 6.2832, b = rnd() * 6.2832;                       // a torus stands in for the sculptures
  return { h: [rnd(), rnd(), rnd()], g: rnd(), home: [(1.0 + 0.3 * Math.cos(b)) * Math.cos(a), (0.55 + 0.2 * Math.cos(b)) * Math.sin(a), 0.3 * Math.sin(b)] };
});
const old = dt => Math.max(1, Math.ceil(dt * 60 - 0.05));
function run(fps, stepsFn, mids, loud) {
  const dt = 1 / fps, steps = stepsFn(dt), snaps = [];
  const P = pts.map(q => [...q.home, 0, 0, 0]);
  let ref = 0.2, flow = 0;
  for (let fr = 1; fr <= SECS * fps; fr++) {
    const t = fr * dt, ph = t % BEAT + (BEAT - t % BEAT < 1e-6 ? -BEAT : 0), bass = 0.08 + loud * (0.35 + 0.75 * Math.exp(-ph / 0.12));
    const d = Math.pow(0.92, dt * 60); ref = ref * d + bass * (1 - d);
    const spike = Math.max(0, bass - ref), hit = ph < dt - 1e-6 && ph >= -1e-6 ? 1 : 0, push = hit * (0.5 + 0.5 * loud) * 2.6;
    flow += dt * (0.13 + mids * 0.16);
    const h = dt / steps, k5 = 5.0029, bp = spike * 34 * (Math.exp(k5 * h) - 1) / (k5 * h) / 1.04289;
    for (let i = 0; i < N; i++) {
      const q = pts[i], s = P[i], light = Math.pow(q.g, 5), w0 = 8.05 * mix(1.15, 0.52, light), z = 4.52 * mix(1, 0.55, light);
      const wd = Math.sqrt(Math.max(w0 * w0 - z * z, 0.01)), e = Math.exp(-z * h), cs = Math.cos(wd * h), sn = Math.sin(wd * h);
      for (let n = 1; n <= steps; n++) {
        const left = h * (steps - n), cx = s[0] * 0.4;
        let dx = s[0] - cx, dy = s[1], dz = s[2]; const D = Math.hypot(dx, dy, dz) + 1e-4;
        dx = dx / D + (q.h[0] - 0.5) * 0.9; dy = dy / D + (q.h[1] - 0.5) * 0.9; dz = dz / D + (q.h[2] - 0.5) * 0.9;
        const L = Math.hypot(dx, dy, dz) || 1, fall = (0.6 + 0.4 * ss(0.1, 0.6, D)) / (1 + 1.4 * D), give = (0.035 + 0.1 * q.g + 3.6 * light) * fall;
        const f = give * (bp * Math.exp(k5 * left) * h + (n === 1 ? push : 0)) / L;
        const ox = s[0] - q.home[0], oy = s[1] - q.home[1], oz = s[2] - q.home[2];
        const E = eddy(s[0] * 1.6 + q.h[1], s[1] * 1.6 + q.h[2], s[2] * 1.6 + q.h[0], flow * 0.9), m = Math.min(Math.hypot(ox, oy, oz), 0.6) * mids * h * 22;
        const v = [s[3] + dx * f + E[0] * m, s[4] + dy * f + E[1] * m, s[5] + dz * f + E[2] * m], o = [ox, oy, oz];
        for (let c = 0; c < 3; c++) {
          const kk = (v[c] + z * o[c]) / wd, nv = e * (v[c] * cs - (z * v[c] + w0 * w0 * o[c]) / wd * sn);
          s[c] = q.home[c] + e * (o[c] * cs + kk * sn); s[3 + c] = nv;
        }
      }
    }
    if (t > 2 && Math.abs(t * 10 - Math.round(t * 10)) < 1e-6) snaps.push(P.map(s => s.slice(0, 3)));
  }
  return snaps;
}
const off = snaps => { const a = []; for (const s of snaps) s.forEach((p, i) => a.push(Math.hypot(p[0] - pts[i].home[0], p[1] - pts[i].home[1], p[2] - pts[i].home[2]))); a.sort((x, y) => x - y); return [a.reduce((x, y) => x + y) / a.length, a[(a.length * 0.99) | 0], a[a.length - 1]]; };
const diff = (a, b) => { let s = 0, n = 0; a.forEach((sa, k) => sa.forEach((p, i) => { const q = b[k][i]; s += Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); n++; })); return s / n; };
console.log('units: 1 = half height of the sculpture. "drift" = mean distance from where the same point is at 60 fps');
for (const [name, mids, loud] of [['normal music (mids 0.25)', 0.25, 0.7], ['very loud (mids 0.6)', 0.6, 1]]) {
  console.log('\n' + name); const ref = run(60, old, mids, loud); const r = off(ref);
  console.log('  60 fps             steps 1  spread mean', r[0].toFixed(4), 'p99', r[1].toFixed(3), 'max', r[2].toFixed(3));
  for (const fps of [30, 20, 10]) for (const [lab, fn] of [['today', old], ['1 step', () => 1], ['2 steps', () => 2]]) {
    const s = run(fps, fn, mids, loud), o = off(s);
    console.log(' ', String(fps).padStart(2), 'fps', lab.padEnd(8), 'steps', String(fn(1 / fps)).padStart(2), ' spread mean', o[0].toFixed(4), 'p99', o[1].toFixed(3), 'max', o[2].toFixed(3), ' drift', diff(s, ref).toFixed(4));
  }
}
