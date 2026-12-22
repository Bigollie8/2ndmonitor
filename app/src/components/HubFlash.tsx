import { useEffect, useState } from 'react';
import { DUR, exitMs } from '../state/motion';

const SHOWN_MS = 900;
const FADE_MS = DUR.base;

export interface Flash { text: string; color?: string; at: number }

/** A word across the hub, big enough to read from the other end of the desk:
 *  the answer to a shortcut pressed while looking at another screen. Key it by
 *  `flash.at` so a second press starts again. */
export function HubFlash({ flash, accent, onDone }: { flash: Flash; accent: string; onDone: () => void }) {
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    const fade = setTimeout(() => setLeaving(true), SHOWN_MS);
    const done = setTimeout(onDone, SHOWN_MS + exitMs(FADE_MS));
    return () => { clearTimeout(fade); clearTimeout(done); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const color = flash.color ?? accent;
  return (
    <div role="status" style={{
      position: 'fixed', inset: 0, zIndex: 2600, pointerEvents: 'none',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      opacity: leaving ? 0 : 1, transition: `opacity var(--dur-base) var(--ease-in)`,
    }}>
      <span style={{
        padding: '18px 40px', borderRadius: 18, maxWidth: '86vw',
        fontSize: 'clamp(32px, 6vw, 84px)', fontWeight: 700, letterSpacing: '-0.02em', lineHeight: 1.15, textAlign: 'center',
        color: '#fff', background: 'rgba(8,9,12,0.86)', border: `2px solid ${color}`,
        boxShadow: '0 24px 80px rgba(0,0,0,0.6)',
      }}>{flash.text}</span>
    </div>
  );
}
