import React, { memo, useLayoutEffect, useRef } from 'react';
import type { Playback } from '../state/tauri';
import { isAppHidden, subscribeVisibility } from '../state/framePace';
import { isSeek, playbackFraction, playbackPosition, progressStepMs } from '../state/playbackProgress';

function fmtMMSS(seconds: number): string {
  if (!isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  return `${Math.floor(total / 60)}:${(total % 60).toString().padStart(2, '0')}`;
}

/** Song position bar with its two times, shared by the visualizer overlay
 *  ('inline': times beside the bar) and the music tile ('stacked': times below,
 *  plus a knob).
 *
 *  Moves by writing transforms straight to the elements once or twice a second.
 *  The bars it replaces re-rendered their whole tile four times a second and
 *  ran width/left transitions back to back, which made the page lay itself out
 *  on every display frame for as long as music played. */
export const PlaybackProgress = memo(function PlaybackProgress({ playback, accent, accent2, variant }: {
  playback: Playback | null;
  accent: string;
  accent2: string;
  variant: 'inline' | 'stacked';
}) {
  const fillRef = useRef<HTMLDivElement | null>(null);
  const knobRef = useRef<HTMLDivElement | null>(null);
  const positionRef = useRef<HTMLSpanElement | null>(null);
  const shownRef = useRef<number | null>(null);
  const duration = playback?.duration ?? 0;
  const havePlayback = !!playback && duration > 0;

  useLayoutEffect(() => {
    const paint = () => {
      const now = performance.now();
      const fraction = playbackFraction(playback, now);
      const ease = shownRef.current !== null && isSeek(shownRef.current, fraction, duration);
      shownRef.current = fraction;
      const transition = ease ? 'transform var(--dur-fast) var(--ease-standard)' : 'none';
      if (fillRef.current) {
        fillRef.current.style.transition = transition;
        fillRef.current.style.transform = `scaleX(${fraction})`;
      }
      if (knobRef.current) {
        knobRef.current.style.transition = transition;
        knobRef.current.style.transform = `translateX(${fraction * 100}%)`;
      }
      const label = havePlayback ? fmtMMSS(playbackPosition(playback, now)) : '—';
      if (positionRef.current && positionRef.current.textContent !== label) positionRef.current.textContent = label;
    };
    let id = 0;
    const sync = () => {
      window.clearInterval(id);
      id = 0;
      if (isAppHidden()) return;
      paint();
      if (havePlayback && playback.playing) id = window.setInterval(paint, progressStepMs(duration));
    };
    sync();
    const unsubscribe = subscribeVisibility(sync);
    return () => { window.clearInterval(id); unsubscribe(); };
  }, [playback, duration, havePlayback]);

  const inline = variant === 'inline';
  const time: React.CSSProperties = {
    fontSize: 10, color: `rgba(255,255,255,${inline ? 0.5 : 0.4})`,
    fontFamily: '"JetBrains Mono", ui-monospace, monospace',
  };
  // Left empty: the effect above owns this text.
  const position = <span ref={positionRef} style={time} />;
  const total = <span style={time}>{havePlayback ? fmtMMSS(duration) : '—'}</span>;
  const bar = (
    <div style={{
      ...(inline ? { flex: 1 } : {}), height: 3,
      background: `rgba(255,255,255,${inline ? 0.15 : 0.1})`,
      borderRadius: 2, position: 'relative', overflow: 'hidden',
    }}>
      <div ref={fillRef} style={{ position: 'absolute', inset: 0, transformOrigin: 'left' }}>
        <div className="accent-fill" style={{ '--fill-a': accent2, '--fill-b': accent } as React.CSSProperties} />
      </div>
      {!inline && (
        // Full-width carrier, so a percentage translate is a share of the bar.
        <div ref={knobRef} style={{ position: 'absolute', inset: 0 }}>
          <div style={{
            position: 'absolute', left: 0, top: '50%', transform: 'translate(-50%,-50%)',
            width: 9, height: 9, background: '#fff', borderRadius: 999,
            boxShadow: `0 0 8px ${accent}`,
          }} />
        </div>
      )}
    </div>
  );
  if (inline) return <>{position}{bar}{total}</>;
  return (
    <>
      {bar}
      <div style={{ ...time, display: 'flex', justifyContent: 'space-between', marginTop: 4 }}>{position}{total}</div>
    </>
  );
});
