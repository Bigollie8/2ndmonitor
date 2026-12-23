/** What the app says about flashing, everywhere it says it. */
export const FLASH_WARNING = 'Some visualizers flash or flicker with the music, which can affect people with photosensitive epilepsy.';
export const REDUCE_FLASHING_HINT = 'Skips styles marked Flashing when you press V, softens how hard the picture reacts, draws at most 30 frames a second and stops automatic MilkDrop preset changes. It makes flashing less likely but cannot rule it out';

/** Over the visualizer until answered, once. 'flashing' comes before the first
 *  visualizer plays; 'motion' is a suggestion for someone whose system asks
 *  for less motion, and does not hold the picture up. */
export function FlashNotice({ kind, accent, onAnswer }: {
  kind: 'flashing' | 'motion';
  accent: string;
  onAnswer: (reduce: boolean) => void;
}) {
  const button: React.CSSProperties = {
    padding: '8px 14px', fontSize: 12, fontWeight: 600, borderRadius: 'var(--control-radius, 7px)', cursor: 'pointer',
  };
  return (
    <div role="region" aria-label="About flashing visuals" style={{
      position: 'absolute', inset: 0, zIndex: 5, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 14,
      background: kind === 'flashing' ? 'rgba(6,7,10,0.92)' : undefined,
      pointerEvents: kind === 'flashing' ? undefined : 'none',
      animation: 'fade-in var(--dur-base)',
    }}>
      <div style={{
        maxWidth: 420, maxHeight: '100%', overflowY: 'auto', padding: 18, borderRadius: 12, boxSizing: 'border-box', pointerEvents: 'auto',
        background: 'var(--surface-overlay, rgba(20,22,28,0.98))', border: '1px solid rgba(255,255,255,0.12)',
        boxShadow: '0 12px 40px rgba(0,0,0,0.5)',
      }}>
        <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 6 }}>
          {kind === 'flashing' ? 'Before the visualizer starts' : 'Want calmer visuals?'}
        </div>
        <p style={{ margin: '0 0 14px', fontSize: 12.5, lineHeight: 1.55, color: 'rgba(255,255,255,0.72)' }}>
          {kind === 'flashing' ? FLASH_WARNING : 'Reduced motion is on, but visualizers still move with the music.'}
          {' '}Reduce flashing makes them calmer. You can change it any time in Settings, Visualizer.
        </p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <button onClick={() => onAnswer(true)} style={{ ...button, background: `${accent}22`, color: accent, border: `1px solid ${accent}66` }}>Reduce flashing</button>
          <button onClick={() => onAnswer(false)} style={{ ...button, background: 'transparent', color: 'rgba(255,255,255,0.8)', border: '1px solid rgba(255,255,255,0.14)' }}>
            {kind === 'flashing' ? 'Show visualizers as they are' : 'Leave it as it is'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Marks a style known to flash. */
export function FlashingBadge() {
  return (
    <span title={FLASH_WARNING} style={{
      padding: '2px 6px', fontSize: 11, fontWeight: 700, letterSpacing: '.05em', borderRadius: 4, whiteSpace: 'nowrap',
      color: '#fbbf24', background: 'rgba(40,28,4,0.85)', border: '1px solid rgba(245,158,11,0.35)', textTransform: 'uppercase',
      fontFamily: '"JetBrains Mono", ui-monospace, monospace',
    }}>Flashing</span>
  );
}
