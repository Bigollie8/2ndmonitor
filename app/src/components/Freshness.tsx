import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { pollHealth, staleNote } from '../state/pollHealth';
import { readClock, subscribeClock } from '../state/clock';
import { isSettling, subscribeSettling } from '../state/settling';

/** Which poll feeds a tile: usePoll's `healthId`, plus how long its data keeps
 *  when that is longer than the default (see staleNote). */
export interface TileSource { id: string; staleAfterMs?: number }

const CLOCK_MS = 30_000;

/** Re-renders only when the text changes, not on every clock tick. */
function useStaleNote({ id, staleAfterMs }: TileSource) {
  const subscribe = useCallback((l: () => void) => {
    const offHealth = pollHealth.subscribe(l);
    // Before the clock: both hear the window come back, and the clock's tick
    // must already find it settling.
    const offSettling = subscribeSettling(l);
    const offClock = subscribeClock(CLOCK_MS, l);
    return () => { offHealth(); offSettling(); offClock(); };
  }, []);
  const read = () => {
    const row = pollHealth.getSnapshot().find((r) => r.id === id);
    if (!row || (!row.failed && isSettling())) return '';
    // The clock can trail a failure by up to its period; the row's own
    // timestamp can't be in the future.
    const note = staleNote(row, readClock(CLOCK_MS), staleAfterMs);
    return note ? `${note.age}|${note.reason}` : '';
  };
  const text = useSyncExternalStore(subscribe, read);
  if (!text) return null;
  const [age, reason] = text.split('|');
  return { age: age!, reason: reason! };
}

/** Header chip: nothing while the data is fresh, its age in amber once it is
 *  old, and a short "updated" when it recovers. Clicking it retries. */
export function StaleChip({ source }: { source: TileSource }) {
  const note = useStaleNote(source);
  const stale = !!note;
  /** When the old data was from, while it is or was last marked. */
  const staleSince = useRef<number | null>(null);
  const [recovered, setRecovered] = useState(false);
  useEffect(() => {
    const updatedAt = pollHealth.getSnapshot().find((r) => r.id === source.id)?.updatedAt ?? null;
    if (stale) { staleSince.current = updatedAt; setRecovered(false); return; }
    // The mark also goes away while the window is hidden, with nothing new.
    if (staleSince.current === null || updatedAt === null || updatedAt === staleSince.current) return;
    staleSince.current = null;
    setRecovered(true);
    const id = setTimeout(() => setRecovered(false), 1500);
    return () => { clearTimeout(id); setRecovered(false); };
  }, [stale, source.id]);

  const chip: React.CSSProperties = {
    padding: '1px 6px', fontSize: 11, borderRadius: 999, flexShrink: 0, whiteSpace: 'nowrap',
    fontFamily: '"JetBrains Mono", ui-monospace, monospace',
    letterSpacing: 0, textTransform: 'none', fontWeight: 600,
  };
  if (note) {
    const row = pollHealth.getSnapshot().find((r) => r.id === source.id);
    const last = row?.updatedAt ? new Date(row.updatedAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : '';
    return (
      <button
        data-no-drag
        onClick={(e) => { e.stopPropagation(); row?.retry(); }}
        title={`Last updated ${last}. ${note.reason} Click to try again.`}
        style={{
          ...chip, cursor: 'pointer', color: '#fbbf24',
          background: 'rgba(251,191,36,0.12)', border: '1px solid rgba(251,191,36,0.35)',
        }}
      >{note.age}</button>
    );
  }
  if (recovered) {
    return (
      <span style={{
        ...chip, color: '#4ade80',
        background: 'rgba(74,222,128,0.12)', border: '1px solid rgba(74,222,128,0.35)',
      }}>updated</span>
    );
  }
  return null;
}

/** Tile body that eases back while its data is old. */
export function StaleBody({ source, style, children }: {
  source: TileSource; style: React.CSSProperties; children?: React.ReactNode;
}) {
  const note = useStaleNote(source);
  return <div style={{ ...style, opacity: note ? 0.6 : 1, transition: 'opacity var(--dur-slow)' }}>{children}</div>;
}
