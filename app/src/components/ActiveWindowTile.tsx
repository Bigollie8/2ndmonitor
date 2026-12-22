import React, { useEffect, useRef, useState } from 'react';
import { HFTile } from './tiles';
import { Redacted, useStreamerHides } from './Redacted';
import {
  AWAY_SECS,
  type DailyUsage,
  accumulateUsage,
  appDisplayName,
  fetchForeground,
  loadUsage,
  saveUsage,
} from '../state/foreground';
import { usePoll } from '../state/usePoll';
import { isAppHidden, subscribeVisibility } from '../state/framePace';
import type { Density } from '../types';

const POLL_MS = 3 * 1000;
const SAVE_MS = 30 * 1000;

function ActiveWindowTileImpl({ density, accent }: { density: Density; accent: string }) {
  const hideText = useStreamerHides('activeWindow');
  const [usage, setUsage] = useState<DailyUsage>(loadUsage);
  /** Same value as the state, readable outside a render (the poll, the saves). */
  const usageRef = useRef(usage);
  const lastTickRef = useRef<number>(Date.now());
  const lastPersistRef = useRef<number>(Date.now());

  const { data: current } = usePoll(
    async () => {
      const now = Date.now();
      const elapsedSecs = (now - lastTickRef.current) / 1000;
      lastTickRef.current = now;

      const info = await fetchForeground();
      if (!info) throw new Error('Could not read the active window');
      const app = info.process_name;
      const idleSecs = info.idle_secs ?? 0;
      const next = accumulateUsage(usageRef.current, { nowMs: now, elapsedSecs, app, idleSecs });
      if (next !== usageRef.current) {
        usageRef.current = next;
        setUsage(next);
      }
      // Every SAVE_MS, not every tick — localStorage writes are fast but we
      // don't need to thrash them.
      if (now - lastPersistRef.current >= SAVE_MS) {
        saveUsage(next);
        lastPersistRef.current = now;
      }
      return { app, title: info.window_title, away: idleSecs >= AWAY_SECS };
    },
    POLL_MS,
    [],
    'Active window',
  );

  // Don't lose the time since the last save when the tile or window goes away.
  useEffect(() => {
    const flush = () => saveUsage(usageRef.current);
    const off = subscribeVisibility(() => { if (isAppHidden()) flush(); });
    window.addEventListener('pagehide', flush);
    return () => { off(); window.removeEventListener('pagehide', flush); flush(); };
  }, []);

  const totalSec = Object.values(usage.perApp).reduce((a, b) => a + b, 0);
  const sorted = Object.entries(usage.perApp)
    .sort(([, a], [, b]) => b - a)
    .slice(0, 8);

  const headRight = (
    <span style={{
      fontSize: 10, color: 'rgba(255,255,255,0.55)',
      fontFamily: '"JetBrains Mono", ui-monospace, monospace',
    }}>{formatTime(totalSec)}</span>
  );

  return (
    <HFTile title="Active windows" headRight={headRight} accent={accent} density={density} style={{ height: '100%' }}>
      <div style={{
        position: 'absolute', inset: 0, padding: 10,
        display: 'flex', flexDirection: 'column', gap: 6,
        overflow: 'hidden',
      }}>
        {/* Current foreground */}
        <div style={{
          padding: '6px 8px', borderRadius: 5,
          background: `${accent}10`,
          border: `1px solid ${accent}33`,
          flexShrink: 0,
        }}>
          <div style={{
            fontSize: 9, color: 'var(--text-muted)',
            textTransform: 'uppercase', letterSpacing: '.06em',
            fontFamily: '"JetBrains Mono", ui-monospace, monospace',
          }}>now</div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
            <span style={{ fontSize: 12, fontWeight: 700, color: '#fff' }}>
              {current?.away ? 'Away' : current?.app ? appDisplayName(current.app) : 'idle'}
            </span>
            {current?.title && !current.away && (
              <span style={{
                fontSize: 10, color: 'var(--text-muted)', flex: 1,
                overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
              }}>{hideText ? <Redacted /> : current.title}</span>
            )}
          </div>
        </div>
        {/* Today's totals */}
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 2 }}>
          {sorted.length === 0 && (
            <div style={{ color: 'var(--text-muted)', fontSize: 11, padding: 4 }}>
              Tracking…
            </div>
          )}
          {sorted.map(([app, sec]) => {
            const pct = totalSec > 0 ? (sec / totalSec) * 100 : 0;
            return (
              <div key={app} style={{ position: 'relative' }}>
                <div style={{
                  position: 'absolute', left: 0, top: 0, bottom: 0,
                  width: `${pct}%`,
                  background: `${accent}18`,
                  borderRadius: 3,
                  pointerEvents: 'none',
                }} />
                <div style={{
                  position: 'relative', display: 'flex', alignItems: 'baseline',
                  gap: 8, padding: '4px 6px', fontSize: 11,
                  fontFamily: '"JetBrains Mono", ui-monospace, monospace',
                }}>
                  <span style={{ flex: 1, color: '#fff', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {appDisplayName(app)}
                  </span>
                  <span style={{ color: accent, minWidth: 50, textAlign: 'right' }}>
                    {formatTime(sec)}
                  </span>
                  <span style={{ color: 'var(--text-muted)', minWidth: 38, textAlign: 'right' }}>
                    {pct.toFixed(0)}%
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </HFTile>
  );
}

function formatTime(sec: number): string {
  if (sec < 60) return `${Math.round(sec)}s`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

/** Memoised (0.7.3 P2): App re-renders on any tweak change, and this tile's
 *  props are primitives or stable identities, so it can bail out. */
export const ActiveWindowTile = React.memo(ActiveWindowTileImpl);
