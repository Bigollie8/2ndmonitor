import React, { useState } from 'react';
import type { Orientation, TileInstance } from '../state/layout';
import { STARTER_INFO, starterTiles, type StarterKind } from '../state/starterProfiles';
import { LayoutPreview } from './profile';

/** What an orientation with no tiles shows instead of a blank screen: every
 *  way out of it. Sits under the edit overlay, so it works in and out of
 *  edit mode. */
export function EmptyCanvas({ accent, color, orientation, otherHasTiles, canUndo, onAddTile, onUseTiles, onCopyOther, onUndo }: {
  accent: string;
  /** The profile's color, for the layout thumbnails. */
  color: string;
  orientation: Orientation;
  otherHasTiles: boolean;
  canUndo: boolean;
  onAddTile: () => void;
  onUseTiles: (tiles: TileInstance[]) => void;
  /** Copies the other orientation's tiles over. Throws when they cannot fit. */
  onCopyOther: () => void;
  onUndo: () => void;
}) {
  const [error, setError] = useState('');
  const other = orientation === 'landscape' ? 'portrait' : 'landscape';
  const secondary: React.CSSProperties = {
    padding: '9px 16px', fontSize: 12.5, fontWeight: 600, cursor: 'pointer',
    borderRadius: 'var(--control-radius, 8px)',
    background: 'transparent', color: 'rgba(255,255,255,0.75)',
    border: '1px solid var(--control-border, rgba(255,255,255,0.15))',
  };
  return (
    <div style={{
      position: 'absolute', inset: '56px 0 32px', zIndex: 1, overflowY: 'auto',
      display: 'flex', padding: 24,
    }}>
      <div style={{ margin: 'auto', width: 720, maxWidth: '100%', textAlign: 'center' }}>
        <h2 style={{ fontSize: 24, fontWeight: 700, margin: '0 0 8px' }}>This screen is empty</h2>
        <p style={{ fontSize: 13, lineHeight: 1.6, color: 'rgba(255,255,255,0.55)', margin: '0 0 20px' }}>
          Add tiles one at a time, or start from a ready-made layout.
        </p>
        <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
          <button onClick={onAddTile} style={{ ...secondary, background: accent, color: '#000', border: '1px solid transparent' }}>Add a tile</button>
          {canUndo && <button onClick={onUndo} style={secondary}>Undo last change</button>}
          {otherHasTiles && (
            <button style={secondary} onClick={() => {
              try { setError(''); onCopyOther(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
            }}>Copy from {other}</button>
          )}
        </div>
        {error && <div role="alert" style={{ marginTop: 10, fontSize: 12, color: '#fca5a5' }}>{error}</div>}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 14, marginTop: 28 }}>
          {(Object.keys(STARTER_INFO) as StarterKind[]).map((kind) => (
            <button
              key={kind}
              onClick={() => onUseTiles(starterTiles(kind, orientation))}
              style={{
                padding: 0, overflow: 'hidden', textAlign: 'left', cursor: 'pointer', color: '#fff',
                borderRadius: 10, background: 'rgba(255,255,255,0.02)', border: '1px solid rgba(255,255,255,0.1)',
              }}
            >
              <LayoutPreview tiles={starterTiles(kind, orientation)} color={color} orientation={orientation} />
              <div style={{ padding: '10px 12px' }}>
                <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 2 }}>{STARTER_INFO[kind].name}</div>
                <div style={{ fontSize: 11, lineHeight: 1.4, color: 'rgba(255,255,255,0.5)' }}>{STARTER_INFO[kind].subtitle}</div>
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
