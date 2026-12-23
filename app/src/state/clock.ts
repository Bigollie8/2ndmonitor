/** Shared wall clocks. Tiles stay open for days, so anything that says "5m ago"
 *  or belongs to a date needs a clock that moves; sharing one timer per period
 *  keeps forty tiles from each running their own. */
import { useCallback, useSyncExternalStore } from 'react';
import { subscribeVisibility } from './framePace';

interface Clock {
  now: number;
  listeners: Set<() => void>;
  stop: (() => void) | null;
}

const clocks = new Map<number, Clock>();

function clockFor(intervalMs: number): Clock {
  let c = clocks.get(intervalMs);
  if (!c) {
    c = { now: Date.now(), listeners: new Set(), stop: null };
    clocks.set(intervalMs, c);
  }
  // Nobody was listening, so nothing moved it.
  if (!c.stop && Date.now() - c.now >= intervalMs) c.now = Date.now();
  return c;
}

export function readClock(intervalMs: number): number {
  return clockFor(intervalMs).now;
}

export function subscribeClock(intervalMs: number, listener: () => void): () => void {
  const c = clockFor(intervalMs);
  c.listeners.add(listener);
  if (!c.stop) {
    const tick = () => { c.now = Date.now(); for (const l of c.listeners) l(); };
    const timer = setInterval(tick, intervalMs);
    // Coming back from hidden or sleep, don't wait out the rest of a period.
    const offVisibility = subscribeVisibility(tick);
    c.stop = () => { clearInterval(timer); offVisibility(); };
  }
  return () => {
    c.listeners.delete(listener);
    if (c.listeners.size === 0) { c.stop?.(); c.stop = null; }
  };
}

/** The current time, refreshed every `intervalMs`. */
export function useNow(intervalMs: number): number {
  // Stable, or React would resubscribe after every render, and for a clock's only
  // listener that stops and restarts it each time.
  const subscribe = useCallback((l: () => void) => subscribeClock(intervalMs, l), [intervalMs]);
  return useSyncExternalStore(subscribe, () => readClock(intervalMs));
}

/** Local calendar date as YYYY-MM-DD. toISOString() is the UTC date, which
 *  turns over in the afternoon or evening in the Americas. */
export function localDay(ms: number): string {
  const d = new Date(ms);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

const DAY_CHECK_MS = 60_000;
const subscribeDay = (l: () => void) => subscribeClock(DAY_CHECK_MS, l);
const readDay = () => localDay(readClock(DAY_CHECK_MS));

/** Today's local date; re-renders only when it changes. */
export function useLocalDay(): string {
  return useSyncExternalStore(subscribeDay, readDay);
}
