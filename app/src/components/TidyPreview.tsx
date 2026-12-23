import React, { useEffect, useMemo, useRef } from 'react';
import { isNudgeKey } from '../state/nudgeKeys';
import { arrangeTiles, type Orientation, type TileInstance } from '../state/layout';
import { tidyTiles } from '../state/tidy';

export type TidyMode = 'tidy' | 'grid';

const MODES: { id: TidyMode; label: string; hint: string }[] = [
  { id: 'tidy', label: 'Tidy', hint: 'Keeps your arrangement and evens it out' },
  { id: 'grid', label: 'Even grid', hint: 'Every tile the same size, in order' },
];

/** Outlines of where every tile would go, with the choice to go ahead. Nothing
 *  is changed until Apply. */
export function TidyPreview({ accent, tiles, canvas, orientation, topInsetPx, mode, setMode, labelFor, onApply, onCancel }: {
  accent: string;
  tiles: TileInstance[];
  canvas: { w: number; h: number };
  orientation: Orientation;
  topInsetPx: number;
  mode: TidyMode;
  setMode: (mode: TidyMode) => void;
  labelFor: (tile: TileInstance) => string;
  onApply: (tiles: TileInstance[]) => void;
  onCancel: () => void;
}) {
  const plan = useMemo((): { tiles: TileInstance[] | null; problem: string } => {
    try {
      return {
        tiles: mode === 'tidy' ? tidyTiles(tiles, canvas, topInsetPx) : arrangeTiles(tiles, canvas, orientation, topInsetPx),
        problem: '',
      };
    } catch (err) {
      return { tiles: null, problem: err instanceof Error ? err.message : String(err) };
    }
  }, [tiles, canvas, orientation, topInsetPx, mode]);

  // Escape backs out of the preview, not out of edit mode. Arrow keys would
  // nudge the selected tile, which is hidden under the preview.
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const dialogOpen = document.querySelector('[data-modal-panel]') !== null;
      if (isNudgeKey(e, dialogOpen)) { e.preventDefault(); return; }
      if (e.key !== 'Escape' || dialogOpen) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      cancelRef.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const button: React.CSSProperties = {
    padding: '7px 14px', fontSize: 12, fontWeight: 600, borderRadius: 6, cursor: 'pointer',
    background: 'transparent', color: 'rgba(255,255,255,0.8)', border: '1px solid rgba(255,255,255,0.12)',
  };
  return (
    <div style={{ position: 'absolute', inset: 0, zIndex: 58, background: 'rgba(6,7,10,0.78)' }}>
      {plan.tiles?.map((t) => (
        <div key={t.instanceId} style={{
          position: 'absolute', boxSizing: 'border-box', borderRadius: 14,
          left: `${t.rect.x * 100}%`, top: `${t.rect.y * 100}%`, width: `${t.rect.w * 100}%`, height: `${t.rect.h * 100}%`,
          border: `2px dashed ${accent}`, background: `${accent}14`,
          display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center', padding: 8,
          fontSize: 13, fontWeight: 600, color: '#fff',
          // A tile over a backdrop has its own label where the backdrop's would be.
          ...(t.type === 'viz' && { alignItems: 'flex-end' }),
        }}>{labelFor(t)}</div>
      ))}
      <div role="group" aria-label="Tidy up" style={{
        position: 'absolute', bottom: 48, left: '50%', transform: 'translateX(-50%)', maxWidth: '95vw',
        display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: 8, padding: '10px 12px', borderRadius: 10,
        background: 'var(--surface-overlay, rgba(20,22,28,0.98))',
        border: '1px solid rgba(255,255,255,0.12)', boxShadow: '0 12px 40px rgba(0,0,0,0.5)',
      }}>
        {MODES.map((m) => (
          <button key={m.id} title={m.hint} aria-pressed={m.id === mode} onClick={() => setMode(m.id)} style={{
            ...button, ...(m.id === mode && { background: `${accent}20`, color: accent, border: `1px solid ${accent}66` }),
          }}>{m.label}</button>
        ))}
        <span role="status" style={{ fontSize: 12, color: plan.problem ? '#fca5a5' : 'rgba(255,255,255,0.65)', padding: '0 6px' }}>
          {plan.problem || MODES.find((m) => m.id === mode)!.hint}
        </span>
        <button onClick={onCancel} style={button}>Cancel</button>
        <button autoFocus disabled={!plan.tiles} onClick={() => { if (plan.tiles) onApply(plan.tiles); }} style={{
          ...button, border: '1px solid transparent', background: accent, color: '#000', opacity: plan.tiles ? 1 : 0.4,
        }}>Apply</button>
      </div>
    </div>
  );
}
