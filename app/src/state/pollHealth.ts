export interface PollHealth {
  id: string; label: string; intervalMs: number; updatedAt: number | null;
  needsSetup?: boolean; failed: boolean; rateLimited?: boolean; pending: boolean; retry: () => void;
}
let snapshot: PollHealth[] = [];
const listeners = new Set<() => void>();
const emit = () => { for (const listener of listeners) listener(); };
export const pollHealth = {
  subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  getSnapshot: () => snapshot,
  put(value: PollHealth) { snapshot = [...snapshot.filter(r => r.id !== value.id), value]; emit(); },
  patch(id: string, value: Partial<PollHealth>) { if (!snapshot.some(r => r.id === id)) return; snapshot = snapshot.map(r => r.id === id ? { ...r, ...value } : r); emit(); },
  remove(id: string) { snapshot = snapshot.filter(r => r.id !== id); emit(); },
};
export function freshness(row: Pick<PollHealth, 'updatedAt' | 'intervalMs' | 'failed' | 'pending' | 'needsSetup'>, now: number): string {
  if (row.needsSetup) return 'Needs setup';
  if (row.pending) return 'Checking';
  if (row.failed) return row.updatedAt === null ? 'Unavailable' : 'Retrying · showing saved data';
  if (row.updatedAt === null) return 'Waiting';
  return now - row.updatedAt > row.intervalMs * 2 ? 'Stale' : 'Up to date';
}

/** Failing sources get a little grace so one dropped request on a fast poller
 *  doesn't mark the tile. */
const FAILING_GRACE_MS = 30_000;
const MIN_STALE_MS = 2 * 60_000;

/** What a tile's header should say about old data, or null while it is fresh
 *  (or there is no data, which the body explains). `staleAfterMs` overrides the
 *  default for sources whose data outlives their refresh interval. */
export function staleNote(
  row: Pick<PollHealth, 'updatedAt' | 'intervalMs' | 'failed' | 'rateLimited' | 'needsSetup'>,
  now: number,
  staleAfterMs?: number,
): { age: string; reason: string } | null {
  if (row.needsSetup || row.updatedAt === null) return null;
  const age = now - row.updatedAt;
  const limit = staleAfterMs ?? (row.failed ? FAILING_GRACE_MS : Math.max(row.intervalMs * 2, MIN_STALE_MS));
  if (age <= limit) return null;
  return {
    age: formatAge(age),
    reason: !row.failed ? 'No newer data has arrived.'
      : row.rateLimited ? 'The source is limiting requests.'
      : 'The latest check failed.',
  };
}

export function formatAge(ms: number): string {
  const mins = Math.floor(ms / 60_000);
  if (mins < 1) return `${Math.max(0, Math.round(ms / 1000))}s ago`;
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}

/** Providers say "slow down" as HTTP 429 or in words. */
export function isRateLimited(message: string): boolean {
  return /\b429\b|rate.?limit|too many requests/i.test(message);
}
