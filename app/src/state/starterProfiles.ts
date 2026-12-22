import type { Profile } from '../types';
import type { BuiltinTileType, Orientation, Rect, TileInstance } from './layout';
import { ALL_TILE_TYPES, arrangeTiles, migrateLegacyProfileToOrientations, newId } from './layout';
import { defaultSize } from '../phone/phoneLayout';

/** Accent colors assigned to profiles in creation order (seeded three first,
 *  then user-created ones cycle through the rest). */
export const PROFILE_DEFAULT_COLORS = ['#a78bfa', '#f59e0b', '#22d3ee', '#22c55e', '#f472b6', '#60a5fa', '#facc15', '#f97316'];

export type StarterKind = 'work' | 'gaming' | 'chill';
/** Tiles the setup flow offers on top of a starter set. */
export type StarterExtra = 'discord' | 'claude';

/** The tiles a fresh install starts with, per seeded profile. Deliberately a
 *  small subset of the catalog: seeding every tile type (28 as of 0.6.0) fills
 *  the screen with overlapping tiles. Each set has its own arrangement in
 *  `starterRects`. Order must follow ALL_TILE_TYPES (the canonical render
 *  order), which also paints the visualizer first. */
export const STARTER_TILE_SETS: Record<StarterKind, BuiltinTileType[]> = {
  work:   ['viz', 'spotify', 'mixer', 'notes', 'sysmon', 'clock'],
  gaming: ['viz', 'spotify', 'mixer', 'sysmon', 'clock'],
  chill:  ['viz', 'spotify', 'clock'],
};

/** What each starter gives you — shown on the setup cards and empty screens. */
export const STARTER_INFO: Record<StarterKind, { name: string; subtitle: string }> = {
  work:   { name: 'Work',   subtitle: 'Music, mixer and todos beside the visualizer' },
  gaming: { name: 'Gaming', subtitle: 'Wide visualizer over a strip of stats and music' },
  chill:  { name: 'Chill',  subtitle: 'Full-screen visualizer with music and a clock on top' },
};

// Starter rects are written in pixels at 1080p (the default window size) and
// stored as fractions. The 64px top and 40px bottom margins clear the 56/32px
// bars there, and every larger screen gets the same picture with more room.
type Px = [type: BuiltinTileType, x: number, y: number, w: number, h: number];
type Weighted = [type: BuiltinTileType, weight: number];
const TOP = 64;
const GAP = 10;

/** Lay `items` side by side (or stacked) across one span, sized by weight. */
function split(items: Weighted[], axis: 'x' | 'y', x: number, y: number, w: number, h: number): Px[] {
  const sum = items.reduce((a, [, weight]) => a + weight, 0);
  const unit = ((axis === 'x' ? w : h) - GAP * (items.length - 1)) / sum;
  let at = axis === 'x' ? x : y;
  return items.map(([type, weight]) => {
    const size = weight * unit;
    const px: Px = axis === 'x' ? [type, at, y, size, h] : [type, x, at, w, size];
    at += size + GAP;
    return px;
  });
}

function landscapePx(kind: StarterKind, extras: StarterExtra[]): Px[] {
  const X = 15, W = 1890, H = 976;
  const RAIL = 420;
  const picked = (['discord', 'claude'] as const).filter((e) => extras.includes(e));
  if (kind === 'work') {
    const rail: Weighted[] = [['discord', 1.1], ['spotify', 1.9], ['claude', 1.4], ['mixer', 1.2], ['notes', 1]];
    const right = X + RAIL + GAP, rightW = W - RAIL - GAP, strip = 270;
    return [
      ['viz', right, TOP, rightW, H - strip - GAP],
      ...split(rail.filter(([t]) => (t !== 'discord' && t !== 'claude') || picked.includes(t)), 'y', X, TOP, RAIL, H),
      ...split([['sysmon', 1.4], ['clock', 2]], 'x', right, TOP + H - strip, rightW, strip),
    ];
  }
  if (kind === 'gaming') {
    const strip = 300, vizH = H - strip - GAP;
    const vizW = picked.length ? W - RAIL - GAP : W;
    return [
      ['viz', X, TOP, vizW, vizH],
      ...split(picked.map((t): Weighted => [t, 1]), 'y', X + vizW + GAP, TOP, RAIL, vizH),
      ...split([['spotify', 1], ['mixer', 0.95], ['sysmon', 1.5], ['clock', 1.5]], 'x', X, TOP + H - strip, W, strip),
    ];
  }
  // Chill: the visualizer is the whole screen. Tiles float at its sides,
  // clear of its own controls along the top and bottom edges.
  return [
    ['viz', 0, 56, 1920, 992],
    ['spotify', 24, 130, 380, 330],
    ['clock', 1436, 130, 460, 270],
    ...(picked.includes('discord') ? [['discord', 24, 470, 380, 300] as Px] : []),
    ...(picked.includes('claude') ? [['claude', 1436, 410, 460, 360] as Px] : []),
  ];
}

function portraitPx(kind: StarterKind, extras: StarterExtra[]): Px[] {
  const X = 14, W = 1052, H = 1816;
  const picked = (['discord', 'claude'] as const).filter((e) => extras.includes(e));
  if (kind === 'chill') {
    return [
      ['viz', 0, 56, 1080, 1832],
      ['spotify', 24, 130, 511, 330],
      ['clock', 545, 130, 511, 330],
      ...split(picked.map((t): Weighted => [t, 1]), 'x', 24, 470, 1032, 300),
    ];
  }
  const rows: { h: number; items: Weighted[] }[] = kind === 'work'
    ? [{ h: 300, items: [['spotify', 1]] }, { h: 260, items: [['mixer', 1], ['notes', 1]] }, { h: 260, items: [['sysmon', 1], ['clock', 1]] }]
    : [{ h: 300, items: [['spotify', 1], ['mixer', 1]] }, { h: 270, items: [['sysmon', 1], ['clock', 1]] }];
  if (picked.length) rows.push({ h: 240, items: picked.map((t): Weighted => [t, 1]) });
  // The visualizer takes whatever the rows leave.
  let y = TOP + H - rows.reduce((a, r) => a + r.h + GAP, 0);
  const out: Px[] = [['viz', X, TOP, W, y - TOP]];
  for (const row of rows) {
    out.push(...split(row.items, 'x', X, y + GAP, W, row.h));
    y += row.h + GAP;
  }
  return out;
}

function starterRects(kind: StarterKind, orientation: Orientation, extras: StarterExtra[]): Map<BuiltinTileType, Rect> {
  const px = orientation === 'portrait' ? portraitPx(kind, extras) : landscapePx(kind, extras);
  const [cw, ch] = orientation === 'portrait' ? [1080, 1920] : [1920, 1080];
  return new Map(px.map(([type, x, y, w, h]) => [type, { x: x / cw, y: y / ch, w: w / cw, h: h / ch }]));
}

/** A starter layout as fresh tiles, in ALL_TILE_TYPES order. */
export function starterTiles(kind: StarterKind, orientation: Orientation, extras: StarterExtra[] = []): TileInstance[] {
  const rects = starterRects(kind, orientation, extras);
  return ALL_TILE_TYPES.filter((type) => rects.has(type))
    .map((type) => ({ instanceId: newId(), type, rect: rects.get(type)! }));
}

/** How far a rect may drift and still count as untouched: more than the
 *  monitor re-fit's bar clamp moves one, less than one snap step. */
const UNTOUCHED = 0.01;

function starterMatch(tiles: TileInstance[], orientation: Orientation): { kind: StarterKind; extras: StarterExtra[] } | null {
  const extras = (['discord', 'claude'] as const).filter((e) => tiles.some((t) => t.type === e));
  for (const kind of Object.keys(STARTER_TILE_SETS) as StarterKind[]) {
    const rects = starterRects(kind, orientation, extras);
    if (tiles.length === rects.size && new Set(tiles.map((t) => t.type)).size === rects.size && tiles.every((t) => {
      const r = rects.get(t.type as BuiltinTileType);
      return !!r && (['x', 'y', 'w', 'h'] as const).every((k) => Math.abs(r[k] - t.rect[k]) <= UNTOUCHED);
    })) return { kind, extras };
  }
  return null;
}

/** Which starter this layout still is, or null once the user has changed it. */
export function starterKindOf(tiles: TileInstance[], orientation: Orientation): StarterKind | null {
  return starterMatch(tiles, orientation)?.kind ?? null;
}

/** Add setup's optional tiles to an untouched starter by re-flowing it, so they
 *  get a slot of their own. Existing tiles keep their id and config. Returns
 *  null for a layout the user has arranged — those must never be moved. */
export function withStarterExtras(tiles: TileInstance[], orientation: Orientation, extras: StarterExtra[]): TileInstance[] | null {
  const match = starterMatch(tiles, orientation);
  if (!match) return null;
  if (extras.every((e) => match.extras.includes(e))) return tiles;
  return starterTiles(match.kind, orientation, [...match.extras, ...extras]).map((next) => {
    const had = tiles.find((t) => t.type === next.type);
    return had ? { ...had, rect: next.rect } : next;
  });
}

/** Build the three profiles a first-ever launch starts with. The onboarding
 *  cards draw these same tiles, so they cannot promise a different screen. */
export function seedStarterProfiles(): Profile[] {
  return (['work', 'gaming', 'chill'] as const).map((kind, i) => ({
    id: newId(),
    name: STARTER_INFO[kind].name,
    color: PROFILE_DEFAULT_COLORS[i]!,
    landscape: { tiles: starterTiles(kind, 'landscape') },
    portrait: { tiles: starterTiles(kind, 'portrait') },
  }));
}

/** Tiles a newly paired phone starts with (src/phone/). A phone screen fits
 *  a handful of tiles, so each profile is a short stack, arranged to fit. */
export const PHONE_STARTER_SETS: { name: string; set: BuiltinTileType[] }[] = [
  { name: 'Phone', set: ['spotify', 'sysmon', 'clock', 'viz', 'mixer'] },
  { name: 'Remote', set: ['spotify', 'streamDeck', 'mixer'] },
];

/** Profiles for a phone's first launch, laid out for its screen in both
 *  orientations (`canvas` is the portrait viewport in CSS px). */
export function seedPhoneProfiles(canvas: { w: number; h: number }): Profile[] {
  const portrait = { w: Math.min(canvas.w, canvas.h), h: Math.max(canvas.w, canvas.h) };
  const landscape = { w: portrait.h, h: portrait.w };
  return PHONE_STARTER_SETS.map(({ name, set }, i) => {
    const tiles = (): TileInstance[] => set.map((type) => ({ instanceId: newId(), type, rect: { x: 0, y: 0, w: 1, h: 1 } }));
    return {
      ...migrateLegacyProfileToOrientations({ id: newId(), name, color: PROFILE_DEFAULT_COLORS[i]! }),
      portrait: { tiles: arrangeTiles(tiles(), portrait, 'portrait') },
      landscape: { tiles: arrangeTiles(tiles(), landscape, 'landscape') },
      phone: { tiles: set.map((type) => ({ instanceId: newId(), type, size: defaultSize(type) })) },
    } as Profile;
  });
}
