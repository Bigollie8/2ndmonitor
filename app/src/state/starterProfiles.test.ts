import test from 'node:test';
import assert from 'node:assert/strict';
import {
  seedStarterProfiles, starterKindOf, starterTiles, withStarterExtras, STARTER_TILE_SETS,
  type StarterExtra, type StarterKind,
} from './starterProfiles';
import {
  ALL_TILE_TYPES, CHROME_BOTTOM_PX, CHROME_TOP_PX, DEFAULT_BUNDLE_TILE_RECT, DEFAULT_LANDSCAPE_LAYOUT,
  MIN_SIZE_PX, rectsOverlap, refitTiles, renderRectFrac, repairPileTiles, type Orientation,
} from './layout';

test('seedStarterProfiles: three profiles named Work/Gaming/Chill', () => {
  const profiles = seedStarterProfiles();
  assert.equal(profiles.length, 3);
  assert.deepEqual(profiles.map((p) => p.name), ['Work', 'Gaming', 'Chill']);
  for (const p of profiles) {
    assert.ok(p.id.length > 0);
    assert.ok(p.color.startsWith('#'));
  }
});

test('seedStarterProfiles: curated tile subsets, never the full catalog', () => {
  const profiles = seedStarterProfiles();
  const expected = [STARTER_TILE_SETS.work, STARTER_TILE_SETS.gaming, STARTER_TILE_SETS.chill];
  profiles.forEach((p, i) => {
    const want = expected[i]!;
    // The regression this guards: fresh installs used to get every tile type
    // (all 28) placed at once. Starter sets must stay a small curated subset.
    assert.ok(want.length <= 8, `starter set ${i} too large: ${want.length}`);
    assert.ok(want.length < ALL_TILE_TYPES.length);
    assert.deepEqual(p.landscape.tiles.map((t) => t.type), want);
    assert.deepEqual(p.portrait.tiles.map((t) => t.type), want);
  });
});

test('seedStarterProfiles: starter sets follow ALL_TILE_TYPES order', () => {
  for (const set of Object.values(STARTER_TILE_SETS)) {
    const indices = set.map((t) => ALL_TILE_TYPES.indexOf(t));
    assert.ok(indices.every((n) => n >= 0), 'unknown tile type in starter set');
    assert.deepEqual(indices, [...indices].sort((a, b) => a - b));
  }
});

const KINDS: StarterKind[] = ['work', 'gaming', 'chill'];
const EXTRAS: StarterExtra[][] = [[], ['discord'], ['claude'], ['discord', 'claude']];
const CANVAS: Record<Orientation, { w: number; h: number }[]> = {
  landscape: [{ w: 1920, h: 1080 }, { w: 1536, h: 864 }, { w: 2560, h: 1440 }],
  portrait: [{ w: 1080, h: 1920 }, { w: 864, h: 1536 }, { w: 1440, h: 2560 }],
};

/** Every starter layout setup can produce, at every canvas, as drawn. */
function eachLayout(check: (label: string, tiles: { type: string; x: number; y: number; w: number; h: number }[],
  canvas: { w: number; h: number }, kind: StarterKind) => void) {
  for (const kind of KINDS) for (const orientation of ['landscape', 'portrait'] as const) {
    for (const extras of EXTRAS) for (const canvas of CANVAS[orientation]) {
      const px = starterTiles(kind, orientation, extras).map((t) => {
        const r = renderRectFrac(t.rect, canvas);
        return { type: t.type as string, x: r.x * canvas.w, y: r.y * canvas.h, w: r.w * canvas.w, h: r.h * canvas.h };
      });
      check(`${kind}/${orientation}/${extras.join('+') || 'plain'} @${canvas.w}x${canvas.h}`, px, canvas, kind);
    }
  }
}

test('starter layouts: no tile covers another, except tiles floating on the Chill visualizer', () => {
  eachLayout((label, tiles, _canvas, kind) => {
    for (const a of tiles) for (const b of tiles) {
      if (a === b || (kind === 'chill' && (a.type === 'viz' || b.type === 'viz'))) continue;
      // 1px slack for float noise and the bar clamp.
      const inner = { x: a.x + 1, y: a.y + 1, w: a.w - 2, h: a.h - 2 };
      assert.ok(!rectsOverlap(inner, b), `${label}: ${a.type} overlaps ${b.type}`);
    }
  });
});

test('starter layouts: no holes — tiles cover at least 90% of the area between the bars', () => {
  eachLayout((label, tiles, canvas) => {
    const step = 8;
    let hit = 0, total = 0;
    for (let x = step / 2; x < canvas.w; x += step) {
      for (let y = CHROME_TOP_PX + step / 2; y < canvas.h - CHROME_BOTTOM_PX; y += step) {
        total++;
        if (tiles.some((t) => x >= t.x && x < t.x + t.w && y >= t.y && y < t.y + t.h)) hit++;
      }
    }
    assert.ok(hit / total >= 0.9, `${label}: only ${(100 * hit / total).toFixed(1)}% covered`);
  });
});

test('starter layouts: readable sizes on a 1080p monitor', () => {
  eachLayout((label, tiles, canvas) => {
    if (Math.min(canvas.w, canvas.h) !== 1080) return;
    for (const t of tiles) {
      assert.ok(t.w >= MIN_SIZE_PX.w && t.h >= MIN_SIZE_PX.h, `${label}: ${t.type} is ${t.w}x${t.h}`);
      if (t.type === 'spotify') assert.ok(t.h >= 260 && t.w >= 300, `${label}: player is ${t.w}x${t.h}`);
      assert.ok(t.y >= CHROME_TOP_PX - 0.01 && t.y + t.h <= canvas.h - CHROME_BOTTOM_PX + 0.01, `${label}: ${t.type} under a bar`);
    }
  });
});

test('starter layouts: the three really differ', () => {
  const viz = KINDS.map((k) => starterTiles(k, 'landscape').find((t) => t.type === 'viz')!.rect);
  assert.ok(viz[1]!.w > viz[0]!.w + 0.1, 'gaming visualizer is wider than work');
  assert.ok(viz[2]!.w * viz[2]!.h > viz[1]!.w * viz[1]!.h + 0.1, 'chill visualizer is the largest');
});

test('starter layouts survive the one-time pile repair', () => {
  for (const kind of KINDS) {
    const tiles = starterTiles(kind, 'landscape');
    assert.equal(repairPileTiles(tiles, DEFAULT_LANDSCAPE_LAYOUT, DEFAULT_BUNDLE_TILE_RECT.landscape), tiles);
  }
});

test('withStarterExtras: re-flows an untouched starter and keeps its tiles', () => {
  const before = starterTiles('work', 'landscape');
  before[1] = { ...before[1]!, config: { keep: true } };
  const after = withStarterExtras(before, 'landscape', ['discord', 'claude'])!;
  assert.deepEqual(after.map((t) => ({ type: t.type, rect: t.rect })),
    starterTiles('work', 'landscape', ['discord', 'claude']).map((t) => ({ type: t.type, rect: t.rect })));
  for (const t of before) {
    const kept = after.find((x) => x.instanceId === t.instanceId);
    assert.ok(kept, `${t.type} kept its identity`);
    assert.deepEqual(kept.config, t.config);
  }
  // Running setup again with the same picks changes nothing further.
  assert.deepEqual(withStarterExtras(after, 'landscape', ['discord']), after);
});

test('withStarterExtras: still recognises a starter after the monitor re-fit', () => {
  const refit = refitTiles(starterTiles('work', 'landscape'), { w: 1536, h: 864 });
  assert.ok(withStarterExtras(refit, 'landscape', ['claude']));
});

test('withStarterExtras: never re-flows a layout the user arranged', () => {
  const tiles = starterTiles('gaming', 'landscape');
  const moved = tiles.map((t) => (t.type === 'clock' ? { ...t, rect: { ...t.rect, x: t.rect.x - 0.05 } } : t));
  assert.equal(starterKindOf(moved, 'landscape'), null);
  assert.equal(withStarterExtras(moved, 'landscape', ['discord']), null);
  assert.equal(withStarterExtras(tiles.slice(1), 'landscape', ['discord']), null);
  assert.equal(withStarterExtras([], 'landscape', ['discord']), null);
});

test('seedStarterProfiles: all instanceIds unique across profiles', () => {
  const profiles = seedStarterProfiles();
  const ids = profiles.flatMap((p) => [...p.landscape.tiles, ...p.portrait.tiles].map((t) => t.instanceId));
  assert.equal(new Set(ids).size, ids.length);
});
