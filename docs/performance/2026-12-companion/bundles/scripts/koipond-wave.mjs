// CPU port of koipond's wave pass: is it stable, does it run at the right speed and keep
// the same energy, when a pass covers r ticks of 1/120 s instead of one?
// Usage: node koipond-wave.mjs
const nx = 256, ny = 256, CELL = 0.0115;
const at = (i, j) => Math.min(ny - 1, Math.max(0, j)) * nx + Math.min(nx - 1, Math.max(0, i));
const ss = (a, b, x) => { x = Math.min(1, Math.max(0, (x - a) / (b - a))); return x * x * (3 - 2 * x); };
function run(fps, plan, secs = 1.5) {
  let h = new Float32Array(nx * ny), v = new Float32Array(nx * ny), h2 = new Float32Array(nx * ny), v2 = new Float32Array(nx * ny), debt = 0, passes = 0, mostPasses = 0;
  const dt = 1 / fps, frames = Math.round(secs * fps), snap = {}, cx = nx / 2 - 20, cy = ny / 2 + 10; let peak = 0;
  for (let fr = 1; fr <= frames; fr++) {
    const p = plan(dt, debt); debt = p.debt; let first = fr <= Math.round(0.1 * fps); const amt = 0.05 / Math.round(0.1 * fps); mostPasses = Math.max(mostPasses, p.n);
    for (let q = 0; q < p.n; q++) {
      passes++; const r = p.r, k1 = Math.pow(0.9968, r), k2 = Math.pow(0.9985, r), pad = 1 - Math.pow(0.9, r), edge = Math.pow(0.9, r);
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const k = j * nx + i, L = (4 * (h[at(i + 1, j)] + h[at(i - 1, j)] + h[at(i, j + 1)] + h[at(i, j - 1)]) + h[at(i + 1, j + 1)] + h[at(i - 1, j + 1)] + h[at(i + 1, j - 1)] + h[at(i - 1, j - 1)] - 20 * h[k]) / 6;
        let nv = (v[k] + 0.21 * r * L) * k1, nh = (h[k] + nv * r) * k2;
        if (first) { const R = 0.06 / CELL, d2 = ((i - cx) ** 2 + (j - cy) ** 2) / (R * R); if (d2 < 9) nh += amt * (1 - d2 * 0.5) * Math.exp(-d2); }
        const pd = (Math.hypot(i - 200, j - 200) - 26) * CELL, pk = 1 - pad * ss(0.02, -0.04, pd) , e = Math.min(i + 0.5, j + 0.5, nx - i - 0.5, ny - j - 0.5), s = edge + (1 - edge) * ss(0, 16, e);
        h2[k] = nh * pk * s; v2[k] = nv * pk * s;
      }
      [h, h2] = [h2, h]; [v, v2] = [v2, v]; first = false;
    }
    const t = fr * dt; for (const T of [0.5, 1, 1.5]) if (Math.abs(t - T) < 1e-6) snap[T] = Float32Array.from(h);
    for (let k = 0; k < nx * ny; k += 7) if (Math.abs(h[k]) > peak) peak = Math.abs(h[k]);
    if (!(peak < 1e3)) return { blew: t, passes: passes / fr, mostPasses };
  }
  return { snap, passes: passes / frames, mostPasses, peak };
}
const T = 1 / 120;
const today = (dt, debt) => { debt = Math.min(debt + dt, T * 9); let n = 0; while (debt >= T - 1e-12) { debt -= T; n++; } return { n, r: 1, debt: Math.max(0, debt) }; };
const fixed = n => dt => ({ n, r: dt / T / n, debt: 0 });
const now = (dt, debt) => { const s = Math.min(debt + dt, T * 9); if (dt < 0.025) return today(dt, debt); const n = Math.ceil(s / (T * 1.7)); return { n, r: s / T / n, debt: 0 }; };
const rms = a => Math.sqrt(a.reduce((s, x) => s + x * x, 0) / a.length);
const reach = a => { let s = 0, w = 0; for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const e = a[j * nx + i] ** 2, d = Math.hypot(i - nx / 2 + 20, j - ny / 2 - 10); s += e * d; w += e; } return s / w * CELL; };
console.log('Scheme: v += C2*L, h += v. Largest eigenvalue of the 9-point L is 16/3, so it needs C2*r^2 < 0.75: r < ' + Math.sqrt(0.75 / 0.21).toFixed(3) + ' ticks');
const ref = run(60, today);
for (const [l, f, p] of [['60 fps', 60, today], ['30 fps today', 30, today], ['30 fps, 2 passes', 30, fixed(2)], ['30 fps, new', 30, now], ['24 fps today', 24, today], ['24 fps, new', 24, now], ['20 fps today', 20, today], ['20 fps, 3 passes', 20, fixed(3)], ['20 fps, new', 20, now], ['10 fps, new', 10, now], ['10 fps today', 10, today]]) {
  const a = run(f, p); if (a.blew) { console.log(l.padEnd(18), 'passes', a.passes.toFixed(1), ' BLOWS UP after', a.blew.toFixed(2), 's'); continue; }
  console.log(l.padEnd(18), 'passes', a.passes.toFixed(2), '(most', a.mostPasses + ')', [0.5, 1].filter(t => a.snap[t]).map(t => { let d = 0; a.snap[t].forEach((x, i) => d += (x - ref.snap[t][i]) ** 2); return ` t=${t}: rms ${(rms(a.snap[t]) * 1e4).toFixed(2)}e-4, ring reach ${reach(a.snap[t]).toFixed(3)}, difference ${(Math.sqrt(d / a.snap[t].length) / rms(ref.snap[t]) * 100).toFixed(0)}%`; }).join(''));
}
