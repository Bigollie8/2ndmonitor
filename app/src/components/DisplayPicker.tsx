import { useCallback, useEffect, useState } from 'react';
import type { Display } from '../state/placement';
import { canPlace, usePlacement, windowPlacement } from '../state/windowPlacement';

const MAP_W = 260;
const MAP_H = 110;

/** A small map of the user's monitors, laid out as they are on the desk.
 *  Clicking one moves the hub there. `fallback` stands in while there is
 *  nothing to choose. */
export function DisplayPicker({ accent, fallback = null }: { accent: string; fallback?: React.ReactNode }) {
  const { on, filling } = usePlacement();
  const [displays, setDisplays] = useState<Display[]>([]);
  const refresh = useCallback(() => {
    if (!canPlace) return;
    void windowPlacement.displays().then(setDisplays).catch((err) => console.warn('displays unavailable:', err));
  }, []);
  useEffect(() => {
    refresh();
    let off: (() => void) | undefined;
    let gone = false;
    if (canPlace) {
      void import('@tauri-apps/api/event')
        .then(({ listen }) => listen('hub://displays-changed', refresh))
        .then((un) => { if (gone) un(); else off = un; })
        .catch(() => { /* the map is right as of opening */ });
    }
    return () => { gone = true; off?.(); };
  }, [refresh]);

  if (displays.length < 2) return <>{fallback}</>;
  const left = Math.min(...displays.map((d) => d.x));
  const top = Math.min(...displays.map((d) => d.y));
  const wide = Math.max(...displays.map((d) => d.x + d.w)) - left;
  const tall = Math.max(...displays.map((d) => d.y + d.h)) - top;
  const k = Math.min(MAP_W / wide, MAP_H / tall);
  return (
    <div role="group" aria-label="Monitors" style={{ position: 'relative', width: wide * k, height: tall * k }}>
      {displays.map((d, i) => {
        const here = d.id === on;
        return (
          <button
            key={d.id} type="button" aria-pressed={here}
            aria-label={`Display ${i + 1}, ${d.w} by ${d.h}${d.primary ? ', main' : ''}`}
            title={`${d.w} × ${d.h}${d.primary ? ' · main display' : ''}${here && filling ? ' · filled' : ''}`}
            onClick={() => { windowPlacement.moveTo(d.id).catch((err) => console.warn('move failed:', err)); }}
            style={{
              position: 'absolute', left: (d.x - left) * k + 1, top: (d.y - top) * k + 1,
              width: d.w * k - 2, height: d.h * k - 2, padding: 0, cursor: 'pointer',
              fontSize: 13, fontWeight: 600, borderRadius: 4,
              color: here ? accent : 'rgba(255,255,255,0.75)',
              background: here ? `${accent}22` : 'var(--control-bg, rgba(255,255,255,0.08))',
              border: `1px solid ${here ? accent : 'var(--control-border, rgba(255,255,255,0.2))'}`,
            }}
          >{i + 1}</button>
        );
      })}
    </div>
  );
}
