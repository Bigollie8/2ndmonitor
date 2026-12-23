import React, { memo, useLayoutEffect, useRef, useState } from 'react';
import { mediaControls, type Playback } from '../state/tauri';
import { isAppHidden, subscribeVisibility } from '../state/framePace';
import { isSeek, playbackFraction, playbackPosition, progressStepMs, seekPosition } from '../state/playbackProgress';

function fmtMMSS(seconds: number): string {
  if (!isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  return `${Math.floor(total / 60)}:${(total % 60).toString().padStart(2, '0')}`;
}

/** Song position bar with its two times, shared by the visualizer overlay
 *  ('inline': times beside the bar) and the music tile ('stacked': times below,
 *  and a knob to drag when the player lets us seek).
 *
 *  Moves by writing transforms straight to the elements once or twice a second.
 *  The bars it replaces re-rendered their whole tile four times a second and
 *  ran width/left transitions back to back, which made the page lay itself out
 *  on every display frame for as long as music played. */
export const PlaybackProgress = memo(function PlaybackProgress({ playback, trackKey, accent, accent2, variant }: {
  playback: Playback | null;
  /** Which song this is: a drag or key seek is dropped when it changes. */
  trackKey?: string | null;
  accent: string;
  accent2: string;
  variant: 'inline' | 'stacked';
}) {
  const fillRef = useRef<HTMLDivElement | null>(null);
  const knobRef = useRef<HTMLDivElement | null>(null);
  const positionRef = useRef<HTMLSpanElement | null>(null);
  const shownRef = useRef<number | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  /** Position in seconds being dragged to or stepped to; the song's own
   *  position does not move the bar meanwhile. */
  const pendingRef = useRef<number | null>(null);
  const draggingRef = useRef(false);
  const keyTimerRef = useRef(0);
  const paintRef = useRef<() => void>(() => {});
  /** Pointer position along the bar, 0..1, for the time preview. */
  const [hover, setHover] = useState<number | null>(null);
  const duration = playback?.duration ?? 0;
  const havePlayback = !!playback && duration > 0;
  const seekable = variant === 'stacked' && havePlayback && !!playback.canSeek;
  // Another song, or the slider is gone: whatever was being aimed at is over.
  // A layout effect, so it is cleared before the one below paints.
  useLayoutEffect(() => () => {
    window.clearTimeout(keyTimerRef.current);
    pendingRef.current = null;
    draggingRef.current = false;
  }, [trackKey, seekable]);

  useLayoutEffect(() => {
    const paint = () => {
      const now = performance.now();
      const pending = havePlayback ? pendingRef.current : null;
      const seconds = pending ?? playbackPosition(playback, now);
      const fraction = pending !== null ? Math.min(1, pending / duration) : playbackFraction(playback, now);
      const ease = pending === null && shownRef.current !== null && isSeek(shownRef.current, fraction, duration);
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
      const label = havePlayback ? fmtMMSS(seconds) : '—';
      if (positionRef.current && positionRef.current.textContent !== label) {
        positionRef.current.textContent = label;
        barRef.current?.setAttribute('aria-valuenow', String(Math.floor(seconds)));
        barRef.current?.setAttribute('aria-valuetext', `${label} of ${fmtMMSS(duration)}`);
      }
    };
    paintRef.current = paint;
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
  }, [playback, duration, havePlayback, seekable]);

  const inline = variant === 'inline';
  const time: React.CSSProperties = {
    fontSize: 11, color: `rgba(255,255,255,${inline ? 0.5 : 0.4})`,
    fontFamily: '"JetBrains Mono", ui-monospace, monospace',
  };
  // Left empty: the effect above owns this text.
  const position = <span ref={positionRef} style={time} />;
  const total = <span style={time}>{havePlayback ? fmtMMSS(duration) : '—'}</span>;
  const track = (
    <div style={{
      ...(inline ? { flex: 1 } : {}), height: 3,
      background: `rgba(255,255,255,${inline ? 0.15 : 0.1})`,
      borderRadius: 2, position: 'relative', overflow: 'hidden',
    }}>
      <div ref={fillRef} style={{ position: 'absolute', inset: 0, transformOrigin: 'left' }}>
        <div className="accent-fill" style={{ '--fill-a': accent2, '--fill-b': accent } as React.CSSProperties} />
      </div>
    </div>
  );
  if (inline) return <>{position}{track}{total}</>;

  const fractionAt = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return rect.width > 0 ? Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) : 0;
  };
  const aim = (seconds: number) => {
    pendingRef.current = seekPosition(seconds, duration);
    paintRef.current();
  };
  const commit = () => {
    const target = pendingRef.current;
    pendingRef.current = null;
    if (target !== null) void mediaControls.seek(target);
  };
  const cancel = () => {
    draggingRef.current = false;
    pendingRef.current = null;
    setHover(null);
    paintRef.current();
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const from = pendingRef.current ?? playbackPosition(playback, performance.now());
    const to = e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? from - 5
      : e.key === 'ArrowRight' || e.key === 'ArrowUp' ? from + 5
      : e.key === 'Home' ? 0 : null;
    if (to === null) return;
    e.preventDefault();
    aim(to);
    // One jump for a held key, not thirty a second.
    window.clearTimeout(keyTimerRef.current);
    keyTimerRef.current = window.setTimeout(commit, 300);
  };
  return (
    <>
      {seekable ? (
        <div
          ref={barRef}
          role="slider" tabIndex={0} aria-label="Position in the song"
          aria-valuemin={0} aria-valuemax={Math.floor(duration)}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            e.currentTarget.focus({ preventScroll: true });
            e.currentTarget.setPointerCapture(e.pointerId);
            window.clearTimeout(keyTimerRef.current);
            draggingRef.current = true;
            aim(fractionAt(e) * duration);
          }}
          onPointerMove={(e) => {
            const at = fractionAt(e);
            setHover(at);
            if (draggingRef.current) aim(at * duration);
          }}
          onPointerUp={() => { if (draggingRef.current) { draggingRef.current = false; commit(); } }}
          onPointerCancel={cancel}
          onPointerLeave={() => { if (!draggingRef.current) setHover(null); }}
          onKeyDown={onKeyDown}
          // Taller than it looks: the visible bar is 3px, too thin to hit.
          style={{ position: 'relative', padding: '7px 0', margin: '-7px 0', cursor: 'pointer', touchAction: 'none', borderRadius: 4 }}
        >
          {track}
          {/* Full-width carrier, so a percentage translate is a share of the bar. */}
          <div ref={knobRef} style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
            <div style={{
              position: 'absolute', left: 0, top: '50%', transform: 'translate(-50%,-50%)',
              width: 9, height: 9, background: '#fff', borderRadius: 999,
              boxShadow: `0 0 8px ${accent}`,
            }} />
          </div>
          {hover !== null && (
            <span style={{
              position: 'absolute', bottom: 'calc(100% - 3px)', left: `clamp(18px, ${hover * 100}%, calc(100% - 18px))`,
              transform: 'translateX(-50%)', pointerEvents: 'none', padding: '1px 5px', borderRadius: 4,
              fontSize: 11, lineHeight: 1.4, color: '#fff', background: 'rgba(0,0,0,0.75)',
              fontFamily: '"JetBrains Mono", ui-monospace, monospace',
            }}>{fmtMMSS(seekPosition(hover * duration, duration))}</span>
          )}
        </div>
      ) : track}
      <div style={{ ...time, display: 'flex', justifyContent: 'space-between', marginTop: 4 }}>{position}{total}</div>
    </>
  );
});
