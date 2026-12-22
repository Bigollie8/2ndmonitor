import type { CSSProperties } from 'react';
import { DELAY_STEP, delayLabel, type useLyricTiming } from '../state/lyricsTiming';

const step: CSSProperties = {
  width: 22, height: 22, padding: 0, fontSize: 13, lineHeight: 1, cursor: 'pointer',
  color: 'rgba(255,255,255,0.85)', background: 'var(--control-bg, rgba(255,255,255,0.06))',
  border: '1px solid var(--control-border, rgba(255,255,255,0.08))', borderRadius: 'var(--control-radius, 6px)',
};

/** Shifts timed lyrics against the sound. */
export function LyricTimingControl({ timing, accent }: { timing: ReturnType<typeof useLyricTiming>; accent: string }) {
  const { delay, ownDelay, setDelay, setOwnDelay } = timing;
  return (
    <div style={{
      flexShrink: 0, display: 'flex', alignItems: 'center', gap: 6, padding: '4px 12px',
      fontSize: 10.5, color: 'var(--text-muted)', borderTop: '1px solid rgba(255,255,255,0.06)',
    }}>
      <button type="button" style={step} aria-label="Show lyrics earlier" title="Lyrics earlier" onClick={() => setDelay(delay - DELAY_STEP)}>−</button>
      <button
        type="button" onDoubleClick={() => setDelay(0)}
        onKeyDown={(e) => { if (e.key === 'Enter') setDelay(0); }}
        title="Lyric timing for this headphone or speaker. Double-click to reset"
        aria-label={`Lyric timing: ${delayLabel(delay)}. Press Enter to reset`}
        style={{ minWidth: 72, padding: 0, background: 'none', border: 'none', color: 'inherit', font: 'inherit', cursor: 'pointer' }}
      ><span role="status">{delayLabel(delay)}</span></button>
      <button type="button" style={step} aria-label="Show lyrics later" title="Lyrics later" onClick={() => setDelay(delay + DELAY_STEP)}>+</button>
      <button
        type="button" aria-pressed={ownDelay} onClick={() => setOwnDelay(!ownDelay)}
        title="Use this timing for this song only"
        style={{
          ...step, width: 'auto', marginLeft: 'auto', padding: '0 8px', fontSize: 10.5, whiteSpace: 'nowrap',
          ...(ownDelay ? { color: accent, background: `${accent}22`, borderColor: `${accent}44` } : {}),
        }}
      >This song only</button>
    </div>
  );
}
