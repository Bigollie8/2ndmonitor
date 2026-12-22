import React, { memo, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { isAppHidden, subscribeVisibility } from '../state/framePace';
import { cloudSeconds, CLOUD_ALPHA, skyGradient, skyMood, type SkyMood } from '../state/sky';
import { useReducedMotion } from '../state/motion';
import { ambientSteps } from '../state/ambientMotion';
import type { SunPhase } from '../state/solar';

/** A background that fades to its next value. The old one stays underneath
 *  until the new one covers it, then goes, so at rest this is one flat layer. */
export function FadeLayers({ background, ms }: {
  background: string;
  ms: number;
}) {
  const [layers, setLayers] = useState([{ id: 0, background }]);
  const shown = useRef(background);
  const nextId = useRef(1);
  useEffect(() => {
    if (shown.current !== background) {
      shown.current = background;
      const id = nextId.current++;
      setLayers((prev) => [...prev.slice(-1), { id, background }]);
    }
    const drop = window.setTimeout(() => setLayers((prev) => (prev.length > 1 ? prev.slice(-1) : prev)), ms + 50);
    return () => window.clearTimeout(drop);
  }, [background, ms]);
  return (
    <div style={{ position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: 'none' }}>
      {layers.map((layer) => (
        <div key={layer.id} style={{
          position: 'absolute', inset: 0, background: layer.background,
          animation: layer.id === 0 ? undefined : `fade-layer-in ${ms}ms ease both`,
        }} />
      ))}
    </div>
  );
}

const STARS = [[8, 16], [19, 38], [31, 10], [44, 27], [57, 14], [66, 41], [78, 9], [88, 30], [95, 18]]
  .map(([x, y], i) => `radial-gradient(circle at ${x}% ${y}%, rgba(255,255,255,${i % 2 ? 0.35 : 0.6}) 0 0.6px, transparent 1.2px)`)
  .join(', ');

const cloud = (x: number, y: number, w: number, h: number) =>
  `radial-gradient(ellipse ${w}% ${h}% at ${x}% ${y}%, rgba(255,255,255,${CLOUD_ALPHA}), transparent)`;
// One gradient per layer peaks at a time, so CLOUD_ALPHA is really the most.
const CLOUDS = [
  [cloud(18, 14, 17, 22), cloud(68, 26, 20, 26)].join(', '),
  [cloud(40, 34, 18, 20), cloud(90, 10, 9, 18)].join(', '),
];

const svgTile = (body: string) =>
  `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160">${body}</svg>`)}")`;
const drops = (points: number[][], length: number) => svgTile(points.map(([x, y]) =>
  `<line x1="${x}" y1="${y}" x2="${x}" y2="${y! + length}" stroke="#bcd7ff" stroke-width="1" stroke-linecap="round"/>`).join(''));
const flakes = (points: number[][], r: number) => svgTile(points.map(([x, y]) =>
  `<circle cx="${x}" cy="${y}" r="${r}" fill="#fff"/>`).join(''));

const RAIN = [
  { image: drops([[20, 8], [66, 60], [112, 22], [148, 96], [40, 118], [92, 130]], 14), opacity: 0.2, seconds: 1.3, steps: 26 },
  { image: drops([[10, 40], [50, 90], [84, 12], [130, 66], [120, 126]], 9), opacity: 0.12, seconds: 1.9, steps: 38 },
];
const SNOW = [
  { image: flakes([[20, 20], [74, 66], [128, 34], [50, 122], [140, 112]], 1.6), opacity: 0.38, seconds: 11, steps: 160 },
  { image: flakes([[40, 50], [96, 16], [112, 96], [12, 104], [70, 140], [150, 70]], 1), opacity: 0.25, seconds: 17, steps: 240 },
];

function fallOf(mood: SkyMood) {
  return mood === 'rain' || mood === 'storm' ? RAIN : mood === 'snow' ? SNOW : [];
}

const CLOUD_STEP_MS = 250;

/** Stepped by a timer, not an animation: a running animation makes the
 *  compositor work on every display frame, and "cloudy" can last for days. */
function CloudLayer({ background, seconds, moving }: { background: string; seconds: number; moving: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const still = useReducedMotion();
  const at = useRef(0); // share of one crossing, kept across a pause or a change of wind
  useEffect(() => {
    if (!moving || still) return;
    const id = window.setInterval(() => {
      at.current = (at.current + CLOUD_STEP_MS / 1000 / seconds) % 1;
      if (ref.current) ref.current.style.transform = `translate3d(${-50 * at.current}%, 0, 0)`;
    }, CLOUD_STEP_MS);
    return () => window.clearInterval(id);
  }, [moving, still, seconds]);
  return (
    <div ref={ref} style={{
      position: 'absolute', top: 0, bottom: 0, left: 0, width: '200%', willChange: 'transform',
      backgroundImage: background, backgroundSize: '50% 100%', backgroundRepeat: 'repeat-x',
    }} />
  );
}

/** The sky behind the forecast: a gradient for the sun's phase, clouds that
 *  drift with the wind, rain, snow, and a slow far-off glow in a storm. Whole
 *  textures move, never single drops, and only transform and opacity change.
 *  Nothing moves while the window is hidden, under reduced motion, or when
 *  `moving` is false; the picture itself stays. */
export const WeatherScene = memo(function WeatherScene({ code, windMph, phase, moving }: {
  code: number;
  windMph: number;
  phase: SunPhase;
  moving: boolean;
}) {
  const hidden = useSyncExternalStore(subscribeVisibility, isAppHidden);
  const mood = skyMood(code);
  const playState = moving && !hidden ? 'running' : 'paused';
  const drift = cloudSeconds(windMph);
  return (
    <div aria-hidden style={{ position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: 'none' }}>
      <FadeLayers background={skyGradient(phase, mood)} ms={3000} />
      {phase === 'night' && (mood === 'clear' || mood === 'cloudy') && (
        <div style={{ position: 'absolute', inset: 0, background: STARS }} />
      )}
      {mood !== 'clear' && CLOUDS.map((background, i) => (
        <CloudLayer key={i} background={background} seconds={drift * (i + 1)} moving={playState === 'running'} />
      ))}
      {fallOf(mood).map((layer, i) => (
        <div key={`${mood}${i}`} style={{ position: 'absolute', inset: '-20%', transform: 'rotate(9deg)' }}>
          <div style={{
            position: 'absolute', inset: '-160px 0 0', opacity: layer.opacity, backgroundImage: layer.image,
            animation: `sky-fall ${layer.seconds}s steps(${layer.steps}) infinite`, animationPlayState: playState,
          }} />
        </div>
      ))}
      {mood === 'storm' && (
        <div style={{
          position: 'absolute', inset: 0, opacity: 0,
          background: 'radial-gradient(ellipse 60% 70% at 70% 0%, rgba(167,139,250,0.16), transparent)',
          // The flash itself takes 1.2 s of the 24: stepped so the long dark part costs nothing.
          animation: `sky-glow 24s ${ambientSteps(1.2)} infinite`, animationPlayState: playState,
        }} />
      )}
    </div>
  );
});

const CLOUD_PATH = 'M7 19a4.2 4.2 0 0 1-.4-8.4A5.6 5.6 0 0 1 17.4 9.5 4.8 4.8 0 0 1 17.2 19Z';

/** Weather drawn in layers, so it looks the same on every Windows version and
 *  shows a moon at night. */
export function WeatherIcon({ code, night = false, size, label }: {
  code: number;
  night?: boolean;
  size: number;
  label?: string;
}) {
  const mood = skyMood(code);
  const small = mood !== 'clear';
  const covered = mood === 'overcast' || mood === 'storm';
  // Only showers leave room for the sun or moon beside a rain or snow cloud.
  const peeks = mood === 'clear' || mood === 'cloudy' || (code >= 80 && code <= 86);
  return (
    <svg
      width={size} height={size} viewBox="0 0 24 24" style={{ display: 'block', flexShrink: 0 }}
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
    >
      {peeks && (night ? (
        <path
          transform={small ? 'translate(9.5 0.5) scale(0.56)' : undefined}
          d="M20 14.500A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.500Z" fill="#cbd5f5"
        />
      ) : (
        <g transform={small ? 'translate(9 -0.5) scale(0.6)' : undefined}>
          <g stroke="#fbbf24" strokeWidth="1.8" strokeLinecap="round">
            {[0, 45, 90, 135, 180, 225, 270, 315].map((a) => <line key={a} x1="12" y1="1.8" x2="12" y2="4" transform={`rotate(${a} 12 12)`} />)}
          </g>
          <circle cx="12" cy="12" r="5.6" fill="#fbbf24" />
          <circle cx="10.8" cy="10.8" r="3" fill="#fde68a" opacity="0.6" />
        </g>
      ))}
      {covered && <path d={CLOUD_PATH} transform="translate(5.5 -2.5) scale(0.8)" fill="#64748b" />}
      {small && <path d={CLOUD_PATH} transform={mood === 'cloudy' || covered ? undefined : 'translate(0 -3)'} fill={mood === 'storm' ? '#94a3b8' : '#dbe3ee'} />}
      {(mood === 'rain') && (
        <g stroke="#60a5fa" strokeWidth="1.6" strokeLinecap="round">
          <line x1="8.5" y1="18.5" x2="7.5" y2="21.5" /><line x1="12.5" y1="18.5" x2="11.5" y2="21.5" /><line x1="16.5" y1="18.5" x2="15.5" y2="21.5" />
        </g>
      )}
      {mood === 'snow' && (
        <g fill="#e0f2fe"><circle cx="8" cy="19.5" r="1.2" /><circle cx="12" cy="21.5" r="1.2" /><circle cx="16" cy="19.5" r="1.2" /></g>
      )}
      {mood === 'fog' && (
        <g stroke="#94a3b8" strokeWidth="1.5" strokeLinecap="round"><line x1="5" y1="19" x2="19" y2="19" /><line x1="7.5" y1="22" x2="16.5" y2="22" /></g>
      )}
      {mood === 'storm' && <path d="M12.8 13.5 9.5 18.300h2.500l-1 4 4-5.300h-2.600l1.4-3.500Z" fill="#facc15" />}
    </svg>
  );
}
