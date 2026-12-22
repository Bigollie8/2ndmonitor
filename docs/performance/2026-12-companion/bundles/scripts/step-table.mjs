// Simulation steps and simulated time per frame, before and after, taken from the real
// stepping lines: "before" is read from git commit 93caad2, "after" from the working copy.
// A line that cannot be found stops the script. Usage: node step-table.mjs
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../../../../', import.meta.url)), BASE = '93caad2';
const src = (id, old) => old ? execFileSync('git', ['-C', root, 'show', `${BASE}:bundles/${id}/main.js`], { encoding: 'utf8', maxBuffer: 1e8 }) : readFileSync(`${root}bundles/${id}/main.js`, 'utf8');
const cut = (s, re) => { const m = s.match(re); if (!m) throw new Error('not found: ' + re); return m[0]; };
const DTS = [1 / 144, 1 / 120, 1 / 60, 1 / 50, 1 / 30, 1 / 24, 1 / 20, 0.1, 0.25];
const make = {
  inkdrop: s => { const f = new Function('dt', `var steps, h; ${cut(s, /  steps = dt > .*h = Math\.min.*;/)} return [steps, h, ''];`); return () => f; },
  smoke: s => { const f = new Function('dt', `${cut(s, /  var left = Math\.min\(dt, 0\.1\).*;/)} return [n, h, typeof ease === 'undefined' ? '' : 'curl push x' + ease.toFixed(3)];`); return () => f; },
  particles: s => { const u = cut(s, /gl\.uniform1i\(u\.uSteps, (\w+)\(dt\)\);/).match(/, (\w+)\(/)[1]; const f = new Function('dt', `${cut(s, new RegExp(`function ${u}\\(dt\\) \\{.*\\}`))} var n = ${u}(dt); return [n, dt / n, ''];`); return () => f; },
  murmuration: s => { const l = cut(s, /  var fl = G\.flock, u = G\.sim\.u,.*;/).replace('G.flock', '{}').replace('G.sim.u', '0'); const f = new Function('dt', `${l} var n = typeof steps === 'undefined' ? 1 : steps; return [n, h, ''];`); return () => f; },
  koipond: s => { // run the real block with the drawing calls stubbed, counting passes; averaged over many frames
    const vars = cut(s, /var CELL = 0\.0115, STEP.*;/), a = s.indexOf('  simDebt = Math.min(simDebt + dt'), b = s.indexOf('  gl.useProgram(G.pSlope.prog)');
    if (a < 0 || b < 0) throw new Error('koipond block');
    return () => new Function(`${vars} var simDebt = 0, cnt = 0, tick = 1, time = 0, RX = 1, RZ = 1, nDrop = 0, drops, uPads, G = { cur: 0, sim: [{}, {}], pSim: { u: {} }, pSimLong: { u: {} } };
      var gl = new Proxy({}, { get: (t, k) => k === 'uniform4f' ? (l, a, b, r) => { tick = r; } : () => {} }), into = () => {}, glBindTex = into, glDrawFullscreen = () => { cnt++; time += tick * STEP; };
      return function (dt) { var u; cnt = 0; time = 0; tick = 1; ${s.slice(a, b)} return [cnt, time / (cnt || 1), 'pass = ' + tick.toFixed(2) + ' ticks']; };`)();
  }
};
let bad = 0;
for (const id of Object.keys(make)) {
  const A = make[id](src(id, true)), B = make[id](src(id, false));
  console.log(`\n${id}\n| dt | frame rate | steps before | steps after | time before (ms) | time after (ms) | note |\n|---|---|---|---|---|---|---|`);
  for (const dt of DTS) {
    const run = F => { const f = F(); let n = 0, t = 0, mx = 0, r; const N = id === 'koipond' ? 600 : 1; for (let i = 0; i < N; i++) { r = f(dt); n += r[0]; t += r[0] * r[1]; mx = Math.max(mx, r[0]); } return { n: n / N, t: t / N, mx, h: r[1], note: r[2] }; };
    const a = run(A), b = run(B), c = x => id === 'koipond' ? `${x.n.toFixed(2)} (most ${x.mx})` : String(x.n);
    const same = a.n === b.n && a.h === b.h; if (dt <= 1 / 60 && !same) bad++; if (b.mx > a.mx || b.n > a.n + 1e-9) bad++;
    console.log(`| ${dt.toFixed(4)} | ${(1 / dt).toFixed(0)} | ${c(a)} | ${c(b)} | ${(a.t * 1e3).toFixed(1)} | ${(b.t * 1e3).toFixed(1)} | ${same ? 'same as before' : ''}${b.note && !same ? ' ' + b.note : ''} |`);
  }
}
// koipond's 60 fps shader must be the same text as before.
const sim = (s, call) => new Function('H', 'SIM_IO', `${s.slice(s.indexOf(s.includes('function simSrc') ? 'function simSrc' : 'var FS_SIM'), s.indexOf('// Slope (rg)'))} return ${call};`)('<H>', '<IO>');
const same = sim(src('koipond', true), 'FS_SIM') === sim(src('koipond', false), 'FS_SIM');
console.log(`\nkoipond: tick shader text identical to ${BASE}: ${same}`);
if (process.argv[2] === 'shader') console.log(sim(src('koipond', false), 'simSrc(true)'));
// Every dt at or below the old single-step limit must be untouched.
for (const [id, lim] of [['inkdrop', 0.034], ['smoke', 0.0251], ['particles', 1.05 / 60 - 1e-9], ['murmuration', 0.034]]) {
  const f = make[id](src(id, true))(), g = make[id](src(id, false))(); let k = 0;
  for (let i = 1; i <= 20000; i++) { const dt = lim * i / 20000, a = f(dt), b = g(dt); if (a[0] !== 1 || a[0] !== b[0] || a[1] !== b[1] || (b[2] && b[2] !== 'curl push x1.000')) k++; }
  console.log(`${id}: 20000 values of dt up to ${lim.toFixed(4)} s, ${k} differ`); bad += k;
}
{ const f = make.koipond(src('koipond', true))(), g = make.koipond(src('koipond', false))(); let k = 0, r = 7; for (let i = 0; i < 20000; i++) { r = r * 16807 % 2147483647; const dt = 0.004 + 0.02099 * r / 2147483647, a = f(dt), b = g(dt); if (a[0] !== b[0] || b[0] && b[1] !== a[1]) k++; } console.log(`koipond: 20000 jittered frames of 4 to 24.99 ms in a row, ${k} differ`); bad += k; }
console.log(bad || !same ? 'FAILED' : 'OK: 60 fps untouched, never more steps than before'); process.exitCode = bad || !same ? 1 : 0;
