import type { CSSProperties } from 'react';
import type { Playback } from '../state/tauri';
import { usePlayToggle } from '../state/expectedPlay';

/** Play and pause in one button. The two icons trade places, and the press
 *  shows at once (state/expectedPlay.ts). */
export function PlayButton({ playback, size, style, onResult }: {
  playback?: Playback | null;
  /** Icon size in px. */
  size: number;
  style: CSSProperties;
  /** Told how each press went: what went wrong, or null. */
  onResult?: (error: string | null) => void;
}) {
  const [playing, toggle] = usePlayToggle(playback, onResult);
  const icon = (shown: boolean): CSSProperties => ({
    opacity: shown ? 1 : 0, transform: shown ? 'none' : 'scale(.5)', transformOrigin: 'center',
    transition: 'opacity var(--dur-fast), transform var(--dur-fast) var(--ease-out)',
  });
  const label = playing ? 'Pause' : 'Play';
  return (
    <button
      title={label} aria-label={label} onClick={toggle}
      // White, so its hover has to darken.
      style={{ ...style, '--hover-wash': 'rgba(0,0,0,0.14)' } as CSSProperties}
    >
      <svg aria-hidden width={size} height={size} viewBox="0 0 16 16" fill="currentColor" style={{ display: 'block' }}>
        <path d="M4.5 2.2v11.6L13.6 8z" style={icon(!playing)} />
        <path d="M3.5 2.5h3v11h-3zM9.5 2.5h3v11h-3z" style={icon(playing)} />
      </svg>
    </button>
  );
}
