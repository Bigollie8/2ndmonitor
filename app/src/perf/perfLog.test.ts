import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RingBuffer,
  SessionLog,
  CSV_COLUMNS,
  DEFAULT_CAPACITY,
  DEFAULT_INTERVAL_MS,
  MAX_TOP_DRAWERS,
  MAX_VIZ_COSTS,
  VIZ_NOTES,
  csvEscape,
  encodeDrawers,
  encodeVizCosts,
  formatSpan,
  keepVizRows,
  readUsedJSHeap,
  sortCounts,
  stats,
  summarize,
  toCSV,
  topDrawers,
  topSurfaces,
  type PerfSample,
} from './perfLog';
import { VIZ_SCHEMA, createVizCost, takeRow, type VizCostSample } from './vizCost';

function sample(over: Partial<PerfSample> = {}): PerfSample {
  return {
    t: 1_700_000_000_000,
    gpu: 10,
    gpuMax: 12,
    fps: 60,
    perfMode: 'balanced',
    vizMode: 'milkdrop',
    surfaces: ['viz:milkdrop'],
    longTasks: 0,
    longTaskMs: 0,
    resizeFires: 0,
    roFires: 0,
    topDrawers: [{ name: 'milkdrop', count: 60 }],
    memory: 50_000_000,
    ...over,
  };
}

// ─── Ring buffer ─────────────────────────────────────────────────────────────

test('ring buffer never exceeds capacity and keeps the newest samples in order after wrap', () => {
  const ring = new RingBuffer<number>(4);
  for (let i = 1; i <= 10; i++) {
    ring.push(i);
    assert.ok(ring.size <= 4, `size ${ring.size} exceeded capacity at push ${i}`);
  }
  assert.equal(ring.size, 4);
  // Oldest → newest, exactly the last four pushed.
  assert.deepEqual(ring.toArray(), [7, 8, 9, 10]);
  assert.equal(ring.last(), 10);
});

test('ring buffer before wrap returns everything pushed, in order', () => {
  const ring = new RingBuffer<string>(5);
  ring.push('a'); ring.push('b'); ring.push('c');
  assert.deepEqual(ring.toArray(), ['a', 'b', 'c']);
  assert.equal(ring.size, 3);
  assert.equal(ring.last(), 'c');
});

test('ring buffer stays ordered through several full wraps', () => {
  const ring = new RingBuffer<number>(3);
  for (let i = 0; i < 100; i++) ring.push(i);
  assert.deepEqual(ring.toArray(), [97, 98, 99]);
  ring.push(100);
  assert.deepEqual(ring.toArray(), [98, 99, 100]);
});

test('ring buffer clear releases everything and accepts new pushes', () => {
  const ring = new RingBuffer<number>(3);
  ring.push(1); ring.push(2); ring.push(3); ring.push(4);
  ring.clear();
  assert.equal(ring.size, 0);
  assert.deepEqual(ring.toArray(), []);
  assert.equal(ring.last(), undefined);
  ring.push(9);
  assert.deepEqual(ring.toArray(), [9]);
});

test('ring buffer rejects a non-positive capacity', () => {
  assert.throws(() => new RingBuffer(0), RangeError);
  assert.throws(() => new RingBuffer(-1), RangeError);
  assert.throws(() => new RingBuffer(1.5), RangeError);
});

test('default capacity and interval retain two hours', () => {
  assert.equal(DEFAULT_CAPACITY * DEFAULT_INTERVAL_MS, 2 * 60 * 60 * 1000);
});

// ─── Aggregation ─────────────────────────────────────────────────────────────

test('stats computes min/avg/max/p95 on known data', () => {
  // 1..100 → min 1, max 100, avg 50.5, nearest-rank p95 = value at rank 95.
  const samples = Array.from({ length: 100 }, (_, i) => sample({ gpu: i + 1 }));
  const s = stats(samples, (x) => x.gpu);
  assert.ok(s);
  assert.equal(s.n, 100);
  assert.equal(s.min, 1);
  assert.equal(s.max, 100);
  assert.equal(s.avg, 50.5);
  assert.equal(s.p95, 95);
});

test('stats ignores null and non-finite picks and returns null when nothing is left', () => {
  const samples = [
    sample({ gpu: null }),
    sample({ gpu: 20 }),
    sample({ gpu: Number.NaN }),
    sample({ gpu: 40 }),
  ];
  const s = stats(samples, (x) => x.gpu);
  assert.ok(s);
  assert.equal(s.n, 2);
  assert.equal(s.min, 20);
  assert.equal(s.max, 40);
  assert.equal(s.avg, 30);
  assert.equal(s.p95, 40);
  assert.equal(stats([sample({ gpu: null })], (x) => x.gpu), null);
  assert.equal(stats([], (x) => x.gpu), null);
});

test('stats p95 on a single value is that value', () => {
  const s = stats([sample({ fps: 42 })], (x) => x.fps);
  assert.ok(s);
  assert.deepEqual(s, { n: 1, min: 42, avg: 42, max: 42, p95: 42 });
});

test('topDrawers sums per-name counts across samples and ranks by total', () => {
  const samples = [
    sample({ topDrawers: [{ name: 'a', count: 5 }, { name: 'b', count: 1 }] }),
    sample({ topDrawers: [{ name: 'b', count: 10 }, { name: 'c', count: 2 }] }),
    sample({ topDrawers: [{ name: 'a', count: 3 }] }),
  ];
  assert.deepEqual(topDrawers(samples), [
    { name: 'b', count: 11 },
    { name: 'a', count: 8 },
    { name: 'c', count: 2 },
  ]);
  assert.deepEqual(topDrawers(samples, 1), [{ name: 'b', count: 11 }]);
  assert.deepEqual(topDrawers([]), []);
});

test('topSurfaces counts how many samples each surface was mounted in', () => {
  const samples = [
    sample({ surfaces: ['viz', 'gallery'] }),
    sample({ surfaces: ['viz'] }),
    sample({ surfaces: ['viz', 'onboarding'] }),
  ];
  assert.deepEqual(topSurfaces(samples), [
    { name: 'viz', count: 3 },
    { name: 'gallery', count: 1 },
    { name: 'onboarding', count: 1 },
  ]);
});

test('sortCounts drops zero counts, sorts desc then by name, and honours the cap', () => {
  const m = new Map<string, number>([['z', 2], ['a', 2], ['idle', 0], ['hot', 9]]);
  assert.deepEqual(sortCounts(m), [
    { name: 'hot', count: 9 },
    { name: 'a', count: 2 },
    { name: 'z', count: 2 },
  ]);
  assert.deepEqual(sortCounts(m, 2), [
    { name: 'hot', count: 9 },
    { name: 'a', count: 2 },
  ]);
  assert.ok(MAX_TOP_DRAWERS > 0);
});

test('summarize totals the counters and measures the span between first and last sample', () => {
  const t0 = 1_700_000_000_000;
  const samples = [
    sample({ t: t0, gpu: 10, fps: 60, longTasks: 1, longTaskMs: 80, resizeFires: 1, roFires: 2 }),
    sample({ t: t0 + 2000, gpu: 30, fps: 30, longTasks: 2, longTaskMs: 120, resizeFires: 0, roFires: 5 }),
    sample({ t: t0 + 4000, gpu: 20, fps: 60, longTasks: 0, longTaskMs: 0, resizeFires: 0, roFires: 0 }),
  ];
  const s = summarize(samples);
  assert.equal(s.samples, 3);
  assert.equal(s.spanMs, 4000);
  assert.equal(s.gpu?.avg, 20);
  assert.equal(s.gpu?.max, 30);
  assert.equal(s.fps?.avg, 50);
  assert.equal(s.longTaskCount, 3);
  assert.equal(s.longTaskMs, 200);
  assert.equal(s.resizeFires, 1);
  assert.equal(s.roFires, 7);
  assert.deepEqual(s.topDrawers, [{ name: 'milkdrop', count: 180 }]);
  assert.deepEqual(s.topSurfaces, [{ name: 'viz:milkdrop', count: 3 }]);
});

test('summarize of an empty or single-sample log has zero span and null stats where empty', () => {
  const empty = summarize([]);
  assert.equal(empty.samples, 0);
  assert.equal(empty.spanMs, 0);
  assert.equal(empty.gpu, null);
  assert.equal(empty.fps, null);
  const one = summarize([sample()]);
  assert.equal(one.samples, 1);
  assert.equal(one.spanMs, 0);
});

test('formatSpan renders hh:mm without wrapping hours', () => {
  assert.equal(formatSpan(0), '00:00');
  assert.equal(formatSpan(59_999), '00:00');
  assert.equal(formatSpan(60_000), '00:01');
  assert.equal(formatSpan(2 * 3_600_000 + 5 * 60_000), '02:05');
  assert.equal(formatSpan(26 * 3_600_000), '26:00');
  assert.equal(formatSpan(-5), '00:00');
});

// ─── CSV ─────────────────────────────────────────────────────────────────────

test('csvEscape quotes only when needed and doubles embedded quotes', () => {
  assert.equal(csvEscape('plain'), 'plain');
  assert.equal(csvEscape(12.5), '12.5');
  assert.equal(csvEscape(null), '');
  assert.equal(csvEscape(undefined), '');
  assert.equal(csvEscape('a,b'), '"a,b"');
  assert.equal(csvEscape('say "hi"'), '"say ""hi"""');
  assert.equal(csvEscape('line\nbreak'), '"line\nbreak"');
});

test('encodeDrawers produces name:count;name:count and sanitises separators in names', () => {
  assert.equal(encodeDrawers([{ name: 'a', count: 3 }, { name: 'b', count: 1 }]), 'a:3;b:1');
  assert.equal(encodeDrawers([{ name: 'x:y;z', count: 2 }]), 'x_y_z:2');
  assert.equal(encodeDrawers([]), '');
});

test('toCSV emits a header row plus one flattened row per sample', () => {
  const s = sample({
    t: Date.UTC(2026, 8, 6, 12, 0, 0),
    gpu: 12.3456,
    gpuMax: 20,
    surfaces: ['viz', 'gallery'],
    longTaskMs: 83.26,
    topDrawers: [{ name: 'a', count: 3 }, { name: 'b', count: 1 }],
    memory: 123456,
    cpu: 7.123,
    ramMb: 256.789,
    ...cutNothing,
    viz: [row({ name: 'a', sent: 61, answered: 60, ms: 1.23, maxMs: 4, level: 1, scale: 0.85, width: 1920, height: 1080 })],
    vizRows: 3, vizCut: 2, vizCutSent: 7, vizCutAnswered: 5, vizCutLongestWaitMs: 12.5,
  });
  const csv = toCSV([s]);
  const lines = csv.split('\n');
  assert.equal(lines[0], CSV_COLUMNS.join(','));
  assert.equal(lines[1], [
    String(s.t), '2026-09-06T12:00:00.000Z', '12.35', '20', '60', 'balanced', 'milkdrop',
    '2', 'viz|gallery', '0', '83.3', '0', '0', 'a:3;b:1', '123456', '7.12', '256.79',
    '[a] id=1 elapsed=2000 px=1920x1080 ticks=0 sent=61 answered=60 perSec=30 sentPerSec=30.5'
      + ' waiting=0 slices=8 sliceMin=0 sliceMax=0 empty=8 tail=0 tailAnswered=0 handled=0 errors=0 noHandler=0 contextLost=0 ms=1.23 max=4 level=1 scale=0.85 firstRow=1',
    '2', '3', '3', '7', '5', '12.5',
  ].join(','));
  assert.equal(lines[2], '', 'file ends with a trailing newline');
  assert.equal(lines.length, 3);
});

test('toCSV leaves null gpu/memory cells empty and escapes commas in mode names', () => {
  const csv = toCSV([sample({ gpu: null, gpuMax: null, memory: null, perfMode: 'custom, 30fps', surfaces: [], topDrawers: [] })]);
  const row = csv.split('\n')[1]!;
  assert.ok(row.includes('"custom, 30fps"'), row);
  const cells = row.split(',');
  // The quoted mode name holds one comma, so the raw split has one extra cell.
  assert.equal(cells.length, CSV_COLUMNS.length + 1);
  // gpu and gpuMax come right after the iso column.
  assert.equal(cells[2], '');
  assert.equal(cells[3], '');
  // The quoted comma shifts everything after it by one.
  assert.equal(cells[CSV_COLUMNS.indexOf('memoryBytes') + 1], '', 'memory cell empty');
  assert.equal(cells[cells.length - 1], '', 'no viz figures, as in an older export');
});

/** A row of a surface that did nothing for 2 s, with these facts changed. */
function row(over: Partial<VizCostSample> = {}): VizCostSample {
  const r = { ...takeRow(createVizCost('idle', 0, 1), 2000), ...over };
  return { ...r, answeredPerSec: r.answered / 2, sentPerSec: r.sent / 2 };
}
const cutNothing = { vizSchema: VIZ_SCHEMA, vizRows: 0, vizCut: 0, vizCutSent: 0, vizCutAnswered: 0, vizCutLongestWaitMs: null };

test('8. nine to twenty surfaces: the cut totals add up, and an idle one goes before a waiting one', () => {
  const busy = (i: number) => row({ name: `busy ${i}`, ticks: 120 + i, sent: 120, answered: 119, longestWaitMs: 8 });
  const frozen = (i: number) => row({ name: `frozen ${i}`, ticks: 120, sent: 4, waitingAtEnd: 9, oldestWaitingMs: 5000 + i });
  // Its row fell between two attempts of the host.
  const quiet = (i: number) => row({ name: `frozen, not asked ${i}`, ticks: 18, waitingAtEnd: 2, oldestWaitingMs: 450 });
  const idle = (i: number) => row({ name: `idle ${i}`, ticks: 500 });
  const removed = (i: number) => row({ name: `removed ${i}`, ticks: 40, sent: 40, answered: 40, longestWaitMs: 9, removed: true });
  let id = 0;
  const make = (n: number, f: (i: number) => VizCostSample) => Array.from({ length: n }, (_, i) => ({ ...f(i), id: ++id }));
  for (const [b, f, q, i, r] of [[9, 0, 0, 0, 0], [3, 3, 0, 4, 0], [10, 2, 1, 4, 1], [15, 1, 0, 4, 0], [12, 4, 0, 0, 4], [0, 0, 0, 20, 0], [20, 0, 0, 0, 0], [0, 20, 0, 0, 0]] as const) {
    const all = [...make(i, idle), ...make(f, frozen), ...make(b, busy), ...make(q, quiet), ...make(r, removed)];
    const why = [b, f, q, i, r].join();
    const k = keepVizRows(all);
    const kept = k.viz!;
    const cut = all.filter((x) => !kept.includes(x));
    assert.equal(kept.length, Math.min(16, all.length), why);
    assert.deepEqual(kept, all.filter((x) => kept.includes(x)), 'by number, as they were made');
    assert.deepEqual([k.vizSchema, k.vizRows, k.vizCut], [3, all.length, cut.length], why);
    const sum = (list: VizCostSample[], pick: (x: VizCostSample) => number) => list.reduce((n, x) => n + pick(x), 0);
    assert.equal(sum(kept, (x) => x.sent) + k.vizCutSent!, sum(all, (x) => x.sent), why);
    assert.equal(sum(kept, (x) => x.answered) + k.vizCutAnswered!, sum(all, (x) => x.answered), why);
    const waits = cut.flatMap((x) => [x.longestWaitMs, x.oldestWaitingMs]).filter((x) => x !== null);
    assert.equal(k.vizCutLongestWaitMs, waits.length ? Math.max(...waits) : null, why);
    if (cut.some((x) => x.name.startsWith('frozen'))) assert.ok(!kept.some((x) => x.name.startsWith('idle')), why);
    const active = kept.filter((x) => !x.name.startsWith('idle'));
    const waited = (x: VizCostSample) => Math.max(x.longestWaitMs ?? -1, x.oldestWaitingMs ?? -1);
    const least = Math.min(...active.map(waited));
    assert.ok(cut.every((x) => waited(x) <= least), `${why}: shortest wait first`);
  }
  assert.equal(MAX_VIZ_COSTS, 16);
});

test('8. what is cut does not hang on one tick more or less', () => {
  const main = (ticks: number, sent: number) => row({ id: 9, name: 'main', ticks, sent, answered: sent });
  const previews = Array.from({ length: 16 }, (_, i) => row({ id: i < 8 ? i + 1 : i + 2, name: 'p (preview)', ticks: 120, sent: 15, answered: 15 }));
  for (const [ticks, sent] of [[119, 119], [120, 120], [118, 60]] as const) {
    const k = keepVizRows([...previews, main(ticks, sent)]);
    assert.ok(k.viz!.some((r) => r.name === 'main'), `${ticks} ticks`);
    assert.deepEqual(k.viz!.map((r) => r.id), Array.from({ length: 16 }, (_, i) => i + 1), 'the newest preview goes, whatever the order they came in');
    assert.deepEqual([k.vizCut, k.vizCutSent], [1, 15]);
  }
});

test('8. a slow or frozen main visualizer keeps its row, however little it sent', () => {
  // A preview usually has a frame on its way when the sample is taken.
  const previews = Array.from({ length: 16 }, (_, i) => row({ id: i + 1, name: 'p (preview)', ticks: 120, sent: 30, answered: 29, longestWaitMs: 9, waitingAtEnd: 1, oldestWaitingMs: 4 }));
  for (const main of [
    row({ id: 17, name: 'main', ticks: 120, sent: 20, answered: 20, longestWaitMs: 90 }),
    row({ id: 17, name: 'main', ticks: 120, sent: 20, answered: 20, longestWaitMs: 2 }),
    row({ id: 17, name: 'main', ticks: 120, sent: 4, answered: 0, waitingAtEnd: 4, oldestWaitingMs: 1500 }),
  ]) for (const all of [[...previews, main], [main, ...previews]]) {
    const k = keepVizRows(all);
    assert.deepEqual(k.viz!.map((r) => r.id), [...Array.from({ length: 15 }, (_, i) => i + 1), 17]);
    assert.deepEqual([k.vizRows, k.vizCut, k.vizCutSent, k.vizCutAnswered, k.vizCutLongestWaitMs], [17, 1, 30, 29, 9]);
  }
});

test('8. the order of cutting: idle, then previews, then the rest; shortest wait, fewest sent, highest number', () => {
  const p = 'p (preview)';
  const order = [ // first to go first
    row({ id: 1, name: 'main, idle', ticks: 900 }),
    row({ id: 9, name: p, sent: 5, answered: 5, longestWaitMs: 3 }),
    row({ id: 8, name: p, sent: 6, answered: 6, longestWaitMs: 3 }),
    row({ id: 7, name: p, sent: 6, answered: 6, longestWaitMs: 3 }),
    row({ id: 10, name: p, sent: 1, answered: 1, longestWaitMs: 4 }),
    row({ id: 11, name: p, waitingAtEnd: 1, oldestWaitingMs: 900 }),
    row({ id: 12, name: 'main', sent: 50, answered: 50, longestWaitMs: 2 }),
    row({ id: 13, name: 'main', sent: 4, waitingAtEnd: 4, oldestWaitingMs: 1500 }),
    row({ id: 14, name: 'main', sent: 1, answered: 1, longestWaitMs: 1600 }),
  ];
  const filler = Array.from({ length: 15 }, (_, i) => row({ id: 20 + i, name: 'main', sent: 200, answered: 200, longestWaitMs: 5000 }));
  for (let n = 1; n < order.length; n++) {
    // Sixteen places: the filler has all but as many as are left.
    const all = [...filler.slice(0, 16 - (order.length - n)), ...order].reverse();
    const k = keepVizRows(all);
    assert.deepEqual(all.filter((r) => !k.viz!.includes(r)).map((r) => r.id).sort(), order.slice(0, n).map((r) => r.id).sort(), `${n} cut`);
    assert.equal(k.vizCutSent! + k.viz!.reduce((s, r) => s + r.sent, 0), all.reduce((s, r) => s + r.sent, 0));
  }
});

test('8. a surface that changed bundle has two rows of one number, the ended one first', () => {
  const rows = [row({ id: 2, name: 'old', removed: true }), row({ id: 1 }), row({ id: 2, name: 'new' })];
  assert.deepEqual(keepVizRows(rows).viz!.map((r) => [r.id, r.name]), [[1, 'idle'], [2, 'old'], [2, 'new']]);
});

/** Split CSV text the way RFC 4180 says. */
function parseCSV(text: string): string[][] {
  const rows: string[][] = [[]];
  let cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { rows.at(-1)!.push(cell); cell = ''; }
    else if (ch === '\n') { rows.at(-1)!.push(cell); cell = ''; rows.push([]); }
    else cell += ch;
  }
  return rows.slice(0, -1);
}

test('11. CSV: whatever a bundle is called, it is one cell in one row that is not a formula', () => {
  const names = ['a,b', 'say "hi"', 'x\r\ny', 'two words', 'a=b', '=1+1', '-2', '+3', '@sum', '\tz', ']; [fake] sent=9', '', 'x\u2028y', '\ud800', '=cmd|calc', 'Größe (preview)'];
  for (const name of names) {
    const csv = toCSV([sample({ ...cutNothing, viz: [row({ name }), row({ name: 'second' })] })]);
    assert.equal(csv.split(/[\r\n\u2028]/).length, 3, `${JSON.stringify(name)}: two lines and the end`);
    const [head, cells] = parseCSV(csv) as [string[], string[]];
    assert.deepEqual([head.length, cells.length], [CSV_COLUMNS.length, CSV_COLUMNS.length]);
    const cell = cells[CSV_COLUMNS.indexOf('viz')]!;
    assert.equal(cell[0], '[');
    const parts = cell.split(';');
    assert.equal(parts.length, 2, cell);
    assert.match(parts[0]!, /^\[[^\[\]=;]*\] id=1 elapsed=2000 /);
    assert.equal(parts[0]!.match(/ sent=/g)?.length, 1, 'a name cannot pose as a figure');
    assert.ok(parts[1]!.startsWith('[second] '));
  }
  assert.ok(encodeVizCosts([row({ name: 'Größe (preview)' })]).startsWith('[Größe (preview)] '), 'ordinary names are untouched');
  assert.equal(encodeVizCosts(undefined), '');
});

test('11. CSV: a figure that is not there is left out, and the rest are named', () => {
  const full = encodeVizCosts([row({
    id: 4, firstRow: false,
    ticks: 288, tickGap: { min: 6.9, p50: 6.94, p95: 6.95, max: 14 }, tickLate: { p50: 0.2, p95: 1.5, max: 3 },
    sentGap: { min: 13, p50: 13.9, p95: 20.8, max: 21 }, answerGap: { min: 12, p50: 13.8, p95: 20.9, max: 22 },
    longestWaitMs: 8.1, waitingAtEnd: 1, oldestWaitingMs: 3, contextLost: 2, gpuMs: 4.5, removed: true, tailMs: 249.9, tailAnswered: 14,
  })]);
  assert.equal(full, '[idle] id=4 elapsed=2000 ticks=288 tick50=6.94 tick95=6.95 tickMax=14 late50=0.2 late95=1.5 lateMax=3'
    + ' sent=0 sentGapMin=13 sentGap50=13.9 sentGap95=20.8 sentGapMax=21 answered=0 gapMin=12 gap50=13.8 gap95=20.9 gapMax=22'
    + ' perSec=0 sentPerSec=0 wait=8.1 waiting=1 oldest=3 slices=8 sliceMin=0 sliceMax=0 empty=8 tail=249.9 tailAnswered=14'
    + ' handled=0 errors=0 noHandler=0 contextLost=2 gpu=4.5 removed=1');
});

test('11. JSON: an export made under older rules loads, and is written again without the new notes', () => {
  const oldRow = { name: 'a', fps: null, partial: true, stalled: false, sent: 31, answered: 30, ms: 1.5, maxMs: 2, gpuMs: null, level: null, scale: null, width: 0, height: 0 };
  for (const notes of [undefined, ['what the old rows meant']]) {
    const json = {
      version: 1 as const, intervalMs: 2000, capacity: 3600, exportedAt: 'x', ...(notes && { notes }), future: { x: 1 },
      samples: [{ ...sample(), viz: [oldRow], vizCut: 2, alsoNew: 5 }, sample()],
    };
    const log = SessionLog.fromJSON(JSON.parse(JSON.stringify(json)));
    const again = log.toJSON();
    assert.equal('vizSchema' in again, false);
    assert.deepEqual(again.notes, notes, 'its own notes stay with it');
    assert.equal('notes' in again, notes !== undefined);
    assert.deepEqual(again.samples, json.samples);
    const cells = parseCSV(log.toCSV())[1]!;
    assert.equal(cells.length, CSV_COLUMNS.length);
    assert.equal(cells[CSV_COLUMNS.indexOf('viz')], '[a] sent=31 answered=30 ms=1.5 max=2');
    assert.equal(cells[CSV_COLUMNS.indexOf('vizSchema')], '');
  }
});

test('the JSON export explains every field, and the CSV is only a table', () => {
  const text = VIZ_NOTES.join('\n');
  for (const word of [...Object.keys(row()), ...Object.keys(keepVizRows([])).filter((k) => k !== 'viz'), 'min', 'p50', 'p95', 'max', 'n', 'minAnswered', 'maxAnswered', 'emptyCount']) {
    assert.match(text, new RegExp(`\\b${word}\\b`), word);
  }
  assert.doesNotMatch(text, /\b(partial|stalled|frozen|steady|fault)\b/i, 'facts, not verdicts');
  assert.match(text, /p50 equal to p95 means the same within that 3%, not that the pace was even/);
  assert.match(text, /smaller than the resolution \(3%\) is not evidence of a difference/);
  assert.match(text, /compared only between rows with the same n,/);
  assert.ok(VIZ_NOTES.every((n) => !/[\r\n]/.test(n)));
  assert.deepEqual(toCSV([sample()]).split('\n').map((l) => l.split(',').length), [CSV_COLUMNS.length, CSV_COLUMNS.length, 1]);
  const log = new SessionLog({ collect: () => sample() });
  assert.deepEqual([log.toJSON().vizSchema, log.toJSON().notes], [3, VIZ_NOTES]);
  const back = SessionLog.fromJSON(log.toJSON());
  assert.deepEqual([back.toJSON().vizSchema, back.toJSON().notes], [3, VIZ_NOTES]);
});

test('toCSV of no samples is just the header', () => {
  assert.equal(toCSV([]), CSV_COLUMNS.join(',') + '\n');
});

// ─── SessionLog + JSON round-trip ────────────────────────────────────────────

test('SessionLog.tick pulls from the collector and wraps at capacity', () => {
  let i = 0;
  const log = new SessionLog({ capacity: 3, intervalMs: 2000, collect: () => sample({ t: ++i }) });
  assert.equal(log.size, 0);
  for (let k = 0; k < 5; k++) log.tick();
  assert.equal(log.size, 3);
  assert.deepEqual(log.samples().map((s) => s.t), [3, 4, 5]);
  assert.equal(log.last()?.t, 5);
  log.clear();
  assert.equal(log.size, 0);
});

test('SessionLog swallows a throwing collector instead of dying', () => {
  let calls = 0;
  const origWarn = console.warn;
  console.warn = () => {};
  try {
    const log = new SessionLog({
      capacity: 5,
      collect: () => {
        calls++;
        if (calls === 2) throw new Error('probe broke');
        return sample({ t: calls });
      },
    });
    log.tick(); log.tick(); log.tick();
    assert.deepEqual(log.samples().map((s) => s.t), [1, 3]);
  } finally {
    console.warn = origWarn;
  }
});

test('the summary is worked out once for each new sample', () => {
  let i = 0;
  const log = new SessionLog({ capacity: 3, collect: () => sample({ t: ++i }) });
  for (let k = 0; k < 5; k++) { // past the capacity too
    log.tick();
    const s = log.summary();
    assert.equal(log.summary(), s, 'asked again, not worked out again');
    assert.deepEqual(s, summarize(log.samples()));
  }
  log.clear();
  assert.equal(log.summary().samples, 0);
});

test('JSON export round-trips through fromJSON with order and metadata intact', () => {
  let i = 0;
  const log = new SessionLog({ capacity: 4, intervalMs: 5000, collect: () => sample({ t: ++i, gpu: i * 10 }) });
  for (let k = 0; k < 6; k++) log.tick();
  const text = log.toJSONString();
  const parsed = JSON.parse(text);
  assert.equal(parsed.version, 1);
  assert.equal(parsed.intervalMs, 5000);
  assert.equal(parsed.capacity, 4);
  assert.equal(typeof parsed.exportedAt, 'string');
  assert.equal(parsed.samples.length, 4);

  const back = SessionLog.fromJSON(parsed);
  assert.equal(back.capacity, 4);
  assert.equal(back.intervalMs, 5000);
  assert.deepEqual(back.samples(), log.samples());
  assert.deepEqual(back.summary(), log.summary());
  // A restored log is read-only unless given a collector.
  const origWarn = console.warn;
  console.warn = () => {};
  try {
    back.tick();
    assert.equal(back.size, 4);
  } finally {
    console.warn = origWarn;
  }
});

test('fromJSON rejects an unknown version', () => {
  assert.throws(
    () => SessionLog.fromJSON({ version: 2, intervalMs: 1, capacity: 1, exportedAt: '', samples: [] } as never),
    /unsupported perf log version 2/,
  );
});

test('SessionLog.toCSV and summary agree with the standalone helpers', () => {
  let i = 0;
  const log = new SessionLog({ capacity: 10, collect: () => sample({ t: 1000 * ++i }) });
  log.tick(); log.tick();
  assert.equal(log.toCSV(), toCSV(log.samples()));
  assert.deepEqual(log.summary(), summarize(log.samples()));
});

// ─── Purity / node-safety ────────────────────────────────────────────────────

test('module is DOM-free: readUsedJSHeap is null-or-number under node and nothing needs window', () => {
  assert.equal(typeof (globalThis as { window?: unknown }).window, 'undefined');
  const v = readUsedJSHeap();
  assert.ok(v === null || (typeof v === 'number' && Number.isFinite(v)));
});
