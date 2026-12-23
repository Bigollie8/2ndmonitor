// What the command palette lists for what has been typed. Pure: App builds the
// items, components/CommandPalette.tsx draws them.

export type PaletteGroup = 'Actions' | 'Profiles' | 'Visualizers' | 'Tiles' | 'Settings';

export interface PaletteItem {
  /** Stable across launches: recent picks are remembered by it. */
  id: string;
  group: PaletteGroup;
  label: string;
  /** Shown faintly on the right: a shortcut, or where it leads. */
  hint?: string;
  /** Other words that should find it. */
  keywords?: string;
  /** Visualizers only: the style to try while this row is highlighted. */
  vizMode?: string;
  run: () => void;
}

const PER_GROUP = 8;
const RECENT_KEPT = 12;
const RECENT_SHOWN = 5;

/** 4 = the name starts with it, 3 = one of its words does, 2 = inside a word,
 *  1 = a keyword. 0 = no match. */
function wordScore(word: string, label: string, keywords: string): number {
  if (label.startsWith(word)) return 4;
  if (label.split(/[^\p{L}\p{N}]+/u).some((w) => w.startsWith(word))) return 3;
  if (label.includes(word)) return 2;
  return keywords.includes(word) ? 1 : 0;
}

export function filterPalette(
  items: readonly PaletteItem[], query: string, recent: readonly string[],
): { title: string; items: PaletteItem[] }[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    const last = recent.map((id) => items.find((i) => i.id === id)).filter((i): i is PaletteItem => !!i).slice(0, RECENT_SHOWN);
    return [
      { title: 'Recent', items: last },
      ...(['Actions', 'Profiles'] as const).map((group) => ({ title: group, items: items.filter((i) => i.group === group && !last.includes(i)) })),
    ].filter((g) => g.items.length > 0);
  }
  const groups = new Map<string, { item: PaletteItem; score: number }[]>();
  for (const item of items) {
    const scores = words.map((w) => wordScore(w, item.label.toLowerCase(), item.keywords?.toLowerCase() ?? ''));
    if (scores.includes(0)) continue;
    const score = scores.reduce((a, b) => a + b, 0) / words.length + (recent.includes(item.id) ? 0.5 : 0);
    groups.set(item.group, [...(groups.get(item.group) ?? []), { item, score }]);
  }
  return [...groups]
    .map(([title, hits]) => ({ title, hits: hits.sort((a, b) => b.score - a.score) }))
    .sort((a, b) => b.hits[0]!.score - a.hits[0]!.score)
    .map(({ title, hits }) => ({ title, items: hits.slice(0, PER_GROUP).map((h) => h.item) }));
}

export function pushRecent(recent: readonly string[], id: string): string[] {
  return [id, ...recent.filter((r) => r !== id)].slice(0, RECENT_KEPT);
}

const RECENT_KEY = 'hub:palette:recent';

export function loadRecent(): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter((r): r is string => typeof r === 'string') : [];
  } catch { return []; }
}

export function saveRecent(recent: string[]): void {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(recent)); } catch { /* storage off */ }
}
