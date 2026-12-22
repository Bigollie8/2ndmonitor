import React, { lazy, Suspense, useEffect, useRef, useState, type MutableRefObject } from 'react';
import { createAutoGain } from '../state/autoGain';
import type { VizMode, Track } from '../types';
import { type SpectrumState, type Playback, mediaControls } from '../state/tauri';
import { useAudioSourceStatus } from '../state/useAudioSource';
import { useLyrics, currentLineIndex, trackKeyOf } from '../state/lyrics';
import { useLyricTiming } from '../state/lyricsTiming';
import { recordDraw, useRegisterSurface } from '../perf/debug';
import { isAppHidden } from '../state/framePace';
import { animateFrame, createAnimatePace, lowerFpsCap, oweFrames, startIntro } from '../state/animatePace';
import { wakeFrameLoops } from '../state/frameLoop';
import { DUR, useReducedMotion } from '../state/motion';
import { stageFaded, stageFor, stagePainted, steadyStage } from '../state/vizStage';
import { EASE, easeFps, easeVizBudget } from '../state/powerMode';
import { getVizBudget, setVizBudget } from '../state/vizBudget';
import { visualsResting } from '../state/visualRest';
import { countVizFrame } from '../state/vizFrames';
import { ArtBackdrop } from './art-backdrop';
import { CoverArt, TrackText } from './CoverArt';
import { usePlayToggle } from '../state/expectedPlay';
import { PlaybackProgress } from './playback-progress';
import { PlayButton } from './PlayButton';
import { FlashNotice } from './FlashNotice';
import { BrowserPlayer, type Bookmark } from './browser-player';
import { bundleIdOf, isBundleMode, resolveVizSurface, resolvedVizModeLabel, takesArtBackdrop } from '../state/contentRegistry';
import { useVizStyles } from './useVizStyles';
import { NARROW_W, useTileBox } from '../phone/tileBox';
import { Icon } from './Icon';

// Every style except the two engines is now a marketplace bundle rendered by
// SandboxVizSurface — there is no per-style React component left to import.
// The engines stay lazy for the same reason they always were: MilkDrop pulls
// in butterchurn + its preset pack, and Scripted pulls in the editor chrome.
const VizMilkdrop = lazy(() => import('./viz-milkdrop').then((m) => ({ default: m.VizMilkdrop })));
const VizScripted = lazy(() => import('./viz-scripted').then((m) => ({ default: m.VizScripted })));
const SandboxVizSurface = lazy(() => import('./viz-sandbox-surface').then((m) => ({ default: m.SandboxVizSurface })));

/** Per-frame DPR cap for viz canvases. On a 4K monitor at DPR=2, dropping to 1
 *  cuts canvas pixel work 4x with no perceptible loss for music visualizers. */
let vizDprCap = 1;
export function setVizDprCap(cap: number) { vizDprCap = cap; }
export function getVizDpr(): number {
  const dpr = typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1;
  return Math.min(dpr, vizDprCap);
}

/** Frames-per-second cap. 0 means no cap (native rAF). Otherwise, viz tick
 *  bodies skip drawing when `now - lastDraw < 1000/maxFps`. */
let vizMaxFps = 0;
export function setVizMaxFps(fps: number) { vizMaxFps = fps; wakeFrameLoops(); }
/** 0 = uncapped (rAF native rate). Otherwise the configured cap in fps. */
export function getVizMaxFps(): number { return vizMaxFps; }

/** Whether a silent visualizer holds its last picture (every mode except
 *  Uncapped) or keeps its slow idle animation going. */
let vizHoldWhenQuiet = false;
export function setVizHoldWhenQuiet(hold: boolean) { vizHoldWhenQuiet = hold; wakeFrameLoops(); }
export function getVizHoldWhenQuiet(): boolean { return vizHoldWhenQuiet; }

/** Step back for a game or the battery. Call after the setters above and
 *  setVizBudget: it only lowers what the performance mode allows. */
export function easeViz() {
  vizDprCap = Math.min(vizDprCap, EASE.dpr);
  vizMaxFps = easeFps(vizMaxFps);
  setVizBudget(easeVizBudget(getVizBudget()));
  vizHoldWhenQuiet = true;
  wakeFrameLoops();
}

/** Reads N values from spectrumRef.current.bands by resampling, applies
 *  sensitivity, and per-bin smooths. Falls back to a procedural fake
 *  spectrum when no live audio. Returns a callable that mutates `out`
 *  in place each frame — much faster than allocating per-frame.
 *
 *  Also exposes per-band means (`bands.bass/mid/treble`) and onset envelopes
 *  (`onset.kick/snare/hat`) that decay between transients — these are stable
 *  object references mutated in place each `read()` call. */
export function makeSpectrumReader(
  N: number,
  spectrumRef: MutableRefObject<SpectrumState> | undefined,
  sensitivity: number,
  smoothing: number,
  /** Adaptive gain (0.8.6): boost quiet LIVE sources toward a target level so
   *  reactivity doesn't depend on app volume. Applies on top of sensitivity,
   *  never below 1x, and only to real audio — the procedural fallback is
   *  already authored at display level. See state/autoGain.ts. */
  autoGain = false,
) {
  const out = new Float32Array(N);
  const smoothed = new Float32Array(N);
  const agc = createAutoGain();
  let t = 0;
  // For onset detection: slow-tracked baseline per region.
  let bassBaseline = 0, midBaseline = 0, trebleBaseline = 0;
  // Decaying onset envelopes — peak on transient, decay over ~150ms.
  let kickEnv = 0, snareEnv = 0, hatEnv = 0;
  // Procedural beat clock for fallback (120 bpm).
  let beatPhase = 0;
  const sm = Math.max(0, Math.min(0.95, smoothing));
  const bands = { bass: 0, mid: 0, treble: 0 };
  const onset = { kick: 0, snare: 0, hat: 0 };
  const reader = {
    out,
    bands,
    onset,
    /** Total gain of the last read: sensitivity times the adaptive part. */
    gain: sensitivity,
    /** Call once per frame; mutates `out`, `bands`, `onset` in place.
     *  Returns the bass scalar (mean of low ~12.5% of bins).
     *
     *  `dtSec` is the real elapsed time since the previous call (clamped by
     *  the caller). Before 0.8.7 every call assumed a fixed 40ms step while
     *  actually running at the display FPS cap, so the AGC's time constants,
     *  the onset decay, and the fallback's 120bpm clock all ran 2-6x fast
     *  depending on Performance Mode and refresh rate. All per-frame decay
     *  factors below were tuned against that 40ms step, so they are rescaled
     *  by pow(k, dtSec/0.04) — behaviour at a true 25fps is bit-identical to
     *  the old tuning, and every other rate now matches it in wall-clock. */
    read(dtSec = 0.04): number {
      const dtScale = dtSec / 0.04;
      t += dtSec;
      beatPhase += dtSec;
      const live = spectrumRef?.current.live === true;
      const liveBands = spectrumRef?.current.bands;
      const srcLen = liveBands?.length ?? 64;
      // One adaptive gain per FRAME, derived from the raw peak — a per-bin
      // gain would flatten the spectrum's shape. Stays 1 unless autoGain is
      // on AND real audio is flowing, so the fallback and the loud path are
      // bit-identical to pre-0.8.6 behaviour.
      let gain = 1;
      if (autoGain && live && liveBands) {
        let peak = 0;
        for (let i = 0; i < liveBands.length; i++) {
          const v = liveBands[i] ?? 0;
          if (v > peak) peak = v;
        }
        gain = agc.step(peak, dtSec);
      }
      reader.gain = sensitivity * gain;
      const smDt = Math.pow(sm, dtScale);
      let bassSum = 0, midSum = 0, trebleSum = 0;
      // Musical thirds in log-frequency space (Rust emits 30Hz–16kHz log-spaced).
      // bass = 30–250Hz (kick, bass guitar), mid = 250Hz–2kHz (vocals, snare body),
      // treble = 2–16kHz (cymbals, air). Old 12.5/37.5/50 split made "bass" cover
      // only sub-bass (30–66Hz) so kicks read as mid and reactivity felt skewed.
      const bassN = Math.max(1, Math.floor(N * 0.338));
      const midEnd = Math.max(bassN + 1, Math.floor(N * 0.669));
      let bassCount = 0, midCount = 0, trebleCount = 0;
      for (let i = 0; i < N; i++) {
        let raw: number;
        if (live && liveBands) {
          raw = liveBands[Math.floor((i / N) * srcLen)] ?? 0;
        } else {
          // Procedural fallback — same shape as the design's fake spectrum,
          // with kick/snare/hat boosts so onset-driven visuals still animate.
          const x = i / N;
          const env = Math.pow(1 - x, 1.2) * 0.55 + 0.18;
          const a = Math.sin(t * 1.6 + i * 0.18) * 0.18;
          const b = Math.sin(t * 0.7 + i * 0.05) * 0.12;
          const c = Math.sin(t * 4.2 + i * 1.1) * 0.06;
          const noise = (Math.sin(i * 1.7 + t) * 0.5 + Math.cos(i * 0.9 + t * 2) * 0.5) * 0.08;
          // 120 bpm fake onsets as CONTINUOUS envelopes (0.9.14). The old
          // shapes were hard on/off gates (kick: 8% of the beat then zero,
          // snare: a 2%-wide step, hat: a 4% step), so the idle motion
          // snapped instead of breathing: the "choppy/jumpy idle" report.
          // Each is now a smooth attack/decay curve of the beat phase; the
          // live-audio branch above is untouched.
          const beatT = (beatPhase % 0.5) / 0.5;
          const fkick = (1 - Math.exp(-beatT * 40)) * Math.exp(-beatT * 4.5);
          const sn = (beatT - 0.5) / 0.045;
          const fsnare = Math.exp(-sn * sn);
          const hatT = (beatPhase * 4) % 1;
          const fhat = 0.6 * (1 - Math.exp(-hatT * 50)) * Math.exp(-hatT * 9);
          const kickBoost = i < bassN ? fkick * 0.6 : 0;
          const snareBoost = i >= bassN && i < midEnd ? fsnare * 0.4 : 0;
          const hatBoost = i >= midEnd ? fhat * 0.3 : 0;
          raw = env + a + b + c + noise + kickBoost + snareBoost + hatBoost;
        }
        const scaled = raw * sensitivity * gain;
        const prev = smoothed[i] ?? 0;
        const v = prev * smDt + scaled * (1 - smDt);
        smoothed[i] = v;
        const clamped = Math.max(0.04, Math.min(1, v));
        out[i] = clamped;
        if (i < bassN) { bassSum += clamped; bassCount++; }
        else if (i < midEnd) { midSum += clamped; midCount++; }
        else { trebleSum += clamped; trebleCount++; }
      }
      const bass = bassSum / Math.max(1, bassCount);
      const mid = midSum / Math.max(1, midCount);
      const treble = trebleSum / Math.max(1, trebleCount);
      bands.bass = bass;
      bands.mid = mid;
      bands.treble = treble;

      // Onset detection: spike above slow baseline triggers a peak that
      // decays over ~150ms. Threshold and decay tuned so kicks read distinctly.
      const baseDt = Math.pow(0.92, dtScale);
      const envDt = Math.pow(0.82, dtScale);
      bassBaseline = bassBaseline * baseDt + bass * (1 - baseDt);
      midBaseline = midBaseline * baseDt + mid * (1 - baseDt);
      trebleBaseline = trebleBaseline * baseDt + treble * (1 - baseDt);
      const kickHit = Math.max(0, bass - bassBaseline * 1.25);
      const snareHit = Math.max(0, mid - midBaseline * 1.25);
      const hatHit = Math.max(0, treble - trebleBaseline * 1.25);
      kickEnv = Math.max(kickEnv * envDt, Math.min(1, kickHit * 4));
      snareEnv = Math.max(snareEnv * envDt, Math.min(1, snareHit * 4));
      hatEnv = Math.max(hatEnv * envDt, Math.min(1, hatHit * 4));
      onset.kick = kickEnv;
      onset.snare = snareEnv;
      onset.hat = hatEnv;

      return bass;
    },
  };
  return reader;
}

export interface VizProps {
  accent: string;
  accent2: string;
  /** Live audio-spectrum ref. When live, viz reads from `bands`/`level`; otherwise falls back to a synthetic envelope. */
  spectrumRef?: MutableRefObject<SpectrumState>;
  /** Multiplier applied to band amplitudes before clamping. Default 1. */
  sensitivity?: number;
  /** Exponential smoothing factor on bands (0=no smoothing, 0.95=heavy). Default 0. */
  smoothing?: number;
  /** Adaptive gain — boost quiet live sources toward a target (0.8.6). */
  autoGain?: boolean;
  /** When true, viz freezes — skips reader.read() and drawing each frame. */
  paused?: boolean;
  /** Follow the performance mode's rule for silence: hold the last picture
   *  until there is sound again. Set for the dashboard's own visualizer;
   *  previews leave it out and keep animating. */
  followSound?: boolean;
  /** Frame-rate ceiling for this surface alone, on top of the performance
   *  mode's cap. Set for previews; the dashboard's own visualizer omits it. */
  maxFps?: number;
  /** Currently playing track. Visualizers that surface album art (e.g. vinyl)
   *  read `track.cover` — a CSS background string that's either a gradient
   *  fallback or `center / cover no-repeat url("...")` when GSMTC has art. */
  track?: Track | null;
  /** Live playback state. Used by playback-aware viz (vinyl stops spinning
   *  when not playing; cassette shows the track length on the label). */
  playback?: Playback | null;
  /** True when rendered as a gallery-grid thumbnail. Styles that allocate
   *  scarce resources (MilkDrop's WebGL context) render a cheap placeholder
   *  instead — Chromium caps live WebGL contexts around 16 and the gallery
   *  mounts every style at once. */
  preview?: boolean;
  /** Opens the content library, optionally deep-linked to a rail id (e.g.
   *  `'preset:all'`). Surfaces with an in-picker discovery affordance —
   *  currently only MilkDrop's "Get more presets →" — call this instead of
   *  owning any content-library UI themselves. */
  onOpenLibrary?: (rail?: string) => void;
  /** The surface has something to show: its first picture, or an error. */
  onFirstPaint?: () => void;
  /** Being replaced by another style. Keeps moving until the fade is over, but
   *  at a low rate, and must not save settings or change presets any more. */
  retired?: boolean;
}

/** Combined visibility + frame-rate gate. Each viz calls `shouldDraw()` once
 *  per rAF; returns true only when (a) not paused, (b) document not hidden,
 *  and (c) enough time has elapsed since the last successful draw to honour
 *  the global FPS cap and the surface's own. A true answer has been counted as a
 *  draw, so the caller must draw. `parked()` then tells the caller whether the last refusal
 *  can only be lifted from outside, so its loop may stop until it is woken (see
 *  state/frameLoop.ts).
 *
 *  `name` (optional): when provided + perfDebug is on, every successful draw is
 *  recorded for per-viz draw-rate attribution and long-task heuristic tagging. */
export function useAnimateGate(
  paused?: boolean,
  name?: string,
  /** When given, the gate stages the frame rate down while `live` is false —
   *  see state/idlePace.ts for the policy and the measurements behind it.
   *  Surfaces without real-audio semantics (previews) simply omit it. */
  liveRef?: { current: { live: boolean } },
  /** See VizProps.followSound. */
  followSound?: boolean,
  /** See VizProps.maxFps. The lower of this and the global cap applies. */
  maxFps?: number,
): {
  shouldDraw(): boolean;
  parked(): boolean;
  /** The picture is missing or the wrong size: draw it even if paused. */
  redraw(): void;
  /** New content: draw it and let it play briefly before any hold. */
  intro(): void;
} {
  // Frame pumps retain their original closure; read changing inputs via refs.
  const inputs = useRef({ paused, liveRef, followSound, maxFps });
  inputs.current = { paused, liveRef, followSound, maxFps };
  const pace = useRef(createAnimatePace(performance.now()));
  return {
    shouldDraw(): boolean {
      const current = inputs.current;
      if (!animateFrame(performance.now(), pace.current,
        !!current.paused || (!!current.followSound && visualsResting()), current.liveRef?.current.live,
        lowerFpsCap(vizMaxFps, current.maxFps),
        !!current.followSound && vizHoldWhenQuiet, isAppHidden())) return false;
      if (name) recordDraw(name);
      if (current.followSound) countVizFrame(pace);
      return true;
    },
    parked: () => pace.current.parked,
    redraw: () => oweFrames(pace.current, 2),
    intro: () => startIntro(pace.current),
  };
}

export function HiFiVizSurface({ mode, accent, accent2, spectrumRef, sensitivity, smoothing, autoGain, paused, followSound, maxFps, track, playback, preview, catalogRemoved, onOpenLibrary }: { mode: VizMode; catalogRemoved: string[] } & VizProps) {
  // `catalogRemoved` is a prop, not read from the tweaks store here — useTweaks
  // is instantiated exactly once (App.tsx) and threaded down as props.
  const { styles: vizStyles, loaded: vizStylesLoaded } = useVizStyles(catalogRemoved);
  const target = resolveVizSurface(mode, vizStyles, vizStylesLoaded);
  // Register what is actually MOUNTED as the surface — the resolved target,
  // not `mode`. The HUD displays it and spike snapshots include it under
  // `vizMode`; naming the requested style while the fallback is the thing
  // holding the GPU is worse than not instrumenting it at all. Must come after
  // the resolution above, hence after useVizStyles — both are unconditional,
  // so hook order is stable.
  useRegisterSurface(`viz:${resolvedVizModeLabel(target, mode)}${paused ? ':paused' : ''}`);
  // `preview` is forwarded: viz-gallery passes it for grid cards and
  // VizMilkdrop swaps its WebGL surface for a cheap placeholder when set
  // (Chromium caps live WebGL contexts around 16). It was accepted by the type
  // and silently dropped here before, so MilkDrop's gallery card allocated a
  // real context; with only two built-in cards left that is now MilkDrop's
  // card and Scripted's, and the placeholder is the whole point of the flag.
  const props = { accent, accent2, spectrumRef, sensitivity, smoothing, autoGain, paused, followSound, maxFps, track, playback, preview, onOpenLibrary };
  // `target` (resolved above) is the whole decision. `resolveVizSurface`
  // (state/contentRegistry.ts) owns it and is node-tested; it never returns a
  // hardcoded id, only something present in `vizStyles` — or 'pending'/'empty'.
  // Everything below is rendering, no policy.
  //
  // The three-state gate lives inside it and is load-bearing: `vizStylesLoaded`
  // separates "the catalog isn't knowable yet" from "it is, and this id isn't
  // in it". `vizMode` can already be a `bundle:` mode on the very first render
  // (useTweaks's synchronous localStorage load runs before that effect fires),
  // and guessing either way in that window shows a wrong-style flash: guess
  // "absent" and an installed bundle flashes the fallback before snapping to
  // its sandbox; guess "present" and a genuinely-uninstalled id flashes the
  // sandbox's error banner. Note `loaded` now also waits on boot seeding, so
  // an upgrading user's not-yet-seeded `bundle:` selection sits at 'pending'
  // rather than mounting MilkDrop for a moment — see state/seedStatus.ts.
  //
  // `fallback={null}` renders a blank frame while a lazy chunk fetches rather
  // than unmounting anything outside this component (the VizOverlay chrome in
  // VizHero is a sibling, not a Suspense descendant, so it stays mounted).
  const surface = (id: string, extra: Pick<VizProps, 'onFirstPaint' | 'retired'>) => {
    if (id === 'pending') return null; // not yet known — render nothing, not a guess
    if (id === 'empty') return <VizEmptyState accent={accent} />;
    switch (id) {
      case 'milkdrop': return <VizMilkdrop {...props} {...extra} />;
      case 'scripted': return <VizScripted {...props} {...extra} />;
      default: {
        // Every remaining style is a marketplace bundle: same sandbox runtime
        // as Scripted, without the authoring chrome. `resolveVizSurface` only
        // ever names an entry it found in `vizStyles`, so the folder is
        // installed and SandboxVizSurface will not hit its "visualizers_read"
        // error banner.
        const bundleId = bundleIdOf(id);
        return bundleId === null ? null : <SandboxVizSurface {...props} {...extra} bundleId={bundleId} />;
      }
    }
  };
  // Only the dashboard's own visualizer fades between styles, and only while it
  // is seen: a pick from the gallery changes behind it. Battery mode (and any
  // cap that low) is not asked to run two at once.
  const reduced = useReducedMotion();
  const canFade = !!followSound && !paused && !reduced && !(vizMaxFps > 0 && vizMaxFps <= 30);
  return <VizStage id={target.kind === 'style' ? target.mode : target.kind} canFade={canFade} surface={surface} />;
}

/** How long the old style waits for the new one's first picture. */
const STAGE_WAIT_MS = 1500;

/** Mounts the wanted style, keeping the previous one underneath until the new
 *  one has drawn and faded in, so a change never passes through black. */
function VizStage({ id, canFade, surface }: {
  /** A style's mode, or 'pending' / 'empty'. */
  id: string;
  canFade: boolean;
  surface: (id: string, extra: Pick<VizProps, 'onFirstPaint' | 'retired'>) => React.ReactNode;
}) {
  const [stored, setStage] = useState(() => steadyStage(id));
  const isStyle = (s: string) => s !== 'pending' && s !== 'empty';
  const stage = stageFor(stored, id, canFade && isStyle(id) && isStyle(stored.current));
  if (stage !== stored) setStage(stage);
  const { current, incoming, fading } = stage;
  useEffect(() => {
    if (!incoming) return;
    const timer = fading
      ? window.setTimeout(() => setStage(stageFaded), DUR.slow * 1.25 + 50) // the slowest theme's fade
      : window.setTimeout(() => setStage((s) => stagePainted(s, incoming)), STAGE_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [incoming, fading]);
  return (
    <>
      {[current, incoming].map((layer) => layer !== null && (
        <div key={layer} style={{
          position: 'absolute', inset: 0,
          opacity: layer === incoming && !fading ? 0 : 1,
          transition: layer === incoming ? 'opacity var(--dur-slow) linear' : undefined,
          pointerEvents: incoming && layer === current ? 'none' : undefined,
        }}>
          <Suspense fallback={null}>
            {surface(layer, {
              retired: incoming !== null && layer === current,
              onFirstPaint: () => setStage((s) => stagePainted(s, layer)),
            })}
          </Suspense>
        </div>
      ))}
    </>
  );
}

/** Shown when the merged catalog is genuinely empty — every built-in engine
 *  tombstoned and no visualizer bundle installed. Reachable now that all
 *  fifteen styles are removable content: before this wave `bars` was compiled
 *  in and the surface could always fall back to it. Without this the tile is
 *  an unexplained black rectangle with no hint that the fix is one click away
 *  in the content library. */
function VizEmptyState({ accent }: { accent: string }) {
  return (
    <div style={{
      position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column',
      alignItems: 'center', justifyContent: 'center', gap: 10, padding: 24,
      textAlign: 'center', background: '#06070a',
    }}>
      <Icon name="audio-lines" size={28} style={{ opacity: 0.5 }} />
      <div style={{ fontSize: 15, fontWeight: 600, color: 'rgba(255,255,255,0.85)' }}>
        No visualizers installed
      </div>
      <div style={{ fontSize: 12, color: 'var(--text-muted)', maxWidth: 420, lineHeight: 1.5 }}>
        Every visualizer has been removed. Open the Library and install
        one — or use Restore defaults to bring the originals back.
      </div>
      <div style={{
        marginTop: 4, fontSize: 11, letterSpacing: '.06em', color: accent,
        fontFamily: '"JetBrains Mono", ui-monospace, monospace',
      }}>OPEN THE LIBRARY</div>
    </div>
  );
}

/** How many entries of the merged catalog VizOverlay's quick-select strip
 *  offers before "+ More". Matches the width of the old hardcoded five. */

const overlayBtn: React.CSSProperties = {
  background: 'rgba(0,0,0,0.4)', backdropFilter: 'blur(20px)',
  border: '1px solid var(--control-border, rgba(255,255,255,0.08))',
  color: 'rgba(255,255,255,0.85)', padding: '7px 12px', borderRadius: 'var(--control-radius, 8px)',
  cursor: 'pointer', fontSize: 11, fontWeight: 500,
  display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
};

export function VizOverlay({
  track, mode, accent, accent2, playback, onConfigure, onToggleImmersive, immersive = false,
  videoEnabled = false, videoAvailable = false, onToggleVideo, catalogRemoved,
}: {
  /** null while nothing is playing. */
  track: Track | null;
  mode: VizMode;
  accent: string;
  accent2: string;
  playback?: Playback | null;
  onConfigure?: () => void;
  onToggleImmersive?: () => void;
  immersive?: boolean;
  /** Whether the video embed is currently active. Drives the 📺 button highlight. */
  videoEnabled?: boolean;
  /** Whether the saved URL parses to a valid YouTube ID. Disables the 📺 button when false. */
  videoAvailable?: boolean;
  /** Called when the user clicks 📺 to flip video on/off. */
  onToggleVideo?: () => void;
  /** The catalog removal list — see state/removedContent.ts. */
  catalogRemoved: string[];
}) {
  // Phone card (src/phone/tileBox.tsx): stack the now-playing bar instead of
  // squeezing title and transport side by side. Null on the desktop.
  const box = useTileBox();
  const narrow = !!box && box.w < NARROW_W;
  const [playing] = usePlayToggle(playback); // as the button beside it says
  // The merged catalog (not just BUILTIN_VIZ_STYLES) so an installed
  // `bundle:` style's label still shows in the "● Label" badge.
  const { styles: vizStyles, loaded: vizStylesLoaded } = useVizStyles(catalogRemoved);
  // The quick-select strip is gone (0.9.8 — "it crowds up space"): one
  // compact button carries the ACTIVE style's name and opens the gallery,
  // where all switching now happens. The V-key cycle and StreamDeck actions
  // go through setVizMode in App and are untouched by this overlay.
  // Same tri-state reasoning as HiFiVizSurface's dispatch gate above:
  // `vizStyles` holds builtins only until the installed-bundle list
  // resolves, so an active `bundle:` style's label would otherwise flash
  // absent for a tick before popping in. Gate the lookup on
  // `vizStylesLoaded` for bundle modes so that's a deliberate "not known
  // yet" rather than an accidental side effect of the merge — builtin
  // styles never depend on the async list, so their label is unaffected.
  const styleEntry = (!isBundleMode(mode) || vizStylesLoaded)
    ? vizStyles.find((s) => s.id === mode)
    : undefined;
  return (
    <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
      <div style={{ padding: 18, display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', pointerEvents: 'auto' }}>
        <button
          onClick={onConfigure}
          title="Change visualizer (V cycles styles)"
          style={{
            display: 'flex', alignItems: 'center', gap: 7,
            padding: '7px 13px', fontSize: 11, fontWeight: 600,
            background: 'rgba(0,0,0,0.4)', backdropFilter: 'blur(20px)',
            color: 'rgba(255,255,255,0.75)',
            border: '1px solid var(--control-border, rgba(255,255,255,0.06))', borderRadius: 'var(--control-radius, 10px)',
            cursor: 'pointer',
          }}
        >
          <Icon name="audio-lines" size={14} style={{ color: accent }} />
          {styleEntry?.label ?? 'Visualizer'}
        </button>
        <div style={{ display: 'flex', gap: 6 }}>
          <button
            onClick={videoAvailable ? onToggleVideo : undefined}
            disabled={!videoAvailable}
            aria-label="Play video instead of visualizer"
            aria-pressed={videoEnabled}
            title={
              videoAvailable
                ? (videoEnabled ? 'Switch back to visualizer' : 'Play video instead of visualizer')
                : 'Add a bookmark in Settings → System → Streaming bookmarks first'
            }
            style={{
              ...overlayBtn,
              background: videoEnabled ? `${accent}33` : overlayBtn.background,
              borderColor: videoEnabled ? `${accent}99` : (overlayBtn.borderColor as string | undefined),
              color: videoEnabled ? accent : (videoAvailable ? overlayBtn.color : 'var(--text-disabled)'),
              cursor: videoAvailable ? 'pointer' : 'not-allowed',
            }}
          ><Icon name="tv" size={14} /></button>
          <button onClick={onToggleImmersive} aria-label={immersive ? 'Show overlay' : 'Immersive mode'} style={overlayBtn} title={immersive ? 'Show overlay (Esc)' : 'Immersive mode'}><Icon name="maximize" size={14} /></button>
        </div>
      </div>
      <div style={{
        padding: narrow ? 14 : 22, display: 'flex', pointerEvents: 'auto',
        ...(narrow
          ? { flexDirection: 'column', alignItems: 'stretch', gap: 12 }
          : { alignItems: 'flex-end', justifyContent: 'space-between', gap: 20 }),
      }}>
        {track ? <div style={{ display: 'flex', gap: 14, alignItems: 'center', minWidth: 0 }}>
          <CoverArt cover={track.cover} style={{ width: narrow ? 56 : 78, height: narrow ? 56 : 78, borderRadius: 10, flexShrink: 0, boxShadow: '0 12px 40px rgba(0,0,0,0.55)' }}>
            <div style={{ position: 'absolute', inset: 0, background: 'radial-gradient(circle at 30% 30%, rgba(255,255,255,0.3), transparent 60%)' }} />
          </CoverArt>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 11, color: accent, textTransform: 'uppercase', letterSpacing: '.1em', fontWeight: 700, marginBottom: 4, transition: 'color var(--dur-track)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{playing ? '● Now playing' : 'Paused'}</div>
            <TrackText song={`${track.title}|${track.artist}`}>
            <div style={{ fontSize: narrow ? 18 : 22, fontWeight: 700, color: '#fff', letterSpacing: '-0.01em', fontFamily: 'var(--font-display, inherit)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{track.title}</div>
            <div style={{ fontSize: 13, color: 'rgba(255,255,255,0.65)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{[track.artist, track.album].filter(Boolean).join(' — ')}</div>
            </TrackText>
          </div>
        </div> : (
          <div style={{ minWidth: 0, fontSize: 13, lineHeight: 1.5, color: 'rgba(255,255,255,0.65)' }}>
            <div style={{ fontWeight: 600, color: 'rgba(255,255,255,0.85)' }}>Nothing playing yet</div>
            Start a song in any app and it shows up here.
          </div>
        )}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, alignItems: narrow ? 'stretch' : 'flex-end' }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: narrow ? 'center' : undefined }}>
            <button title="Previous" aria-label="Previous track" onClick={() => mediaControls.previous()} style={overlayBtn}><Icon name="skip-back" size={13} solid /></button>
            <PlayButton
              playback={playback} size={16}
              style={{ ...overlayBtn, width: 44, height: 44, background: '#fff', color: '#000', borderRadius: 999 }}
            />
            <button title="Next" aria-label="Next track" onClick={() => mediaControls.next()} style={overlayBtn}><Icon name="skip-forward" size={13} solid /></button>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: narrow ? 0 : 280 }}>
            <PlaybackProgress playback={playback ?? null} accent={accent} accent2={accent2} variant="inline" />
          </div>
        </div>
      </div>
    </div>
  );
}

/** TEMP: live audio-pipeline HUD for validating that visualizers are actually
 *  reading real WASAPI loopback data. Reads spectrumRef directly each rAF
 *  (no React state churn). Remove once reactivity is verified. */
function AudioDebugHud({ spectrumRef, paused }: {
  spectrumRef?: MutableRefObject<SpectrumState>;
  paused?: boolean;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!spectrumRef) return;
    let raf = 0;
    let frameCount = 0;
    let lastFrameStamp = 0;
    let framesPerSec = 0;
    let lastBandsHash = -1;
    const tick = () => {
      const s = spectrumRef.current;
      const bands = s.bands;
      let bassSum = 0, midSum = 0, trebSum = 0;
      const N = bands.length;
      const lowN = Math.max(1, Math.floor(N * 0.125));
      const midEnd = Math.max(lowN + 1, Math.floor(N * 0.5));
      let bassCount = 0, midCount = 0, trebCount = 0;
      let max = 0;
      let nonZero = 0;
      // Hash to detect frames actually changing (catches "stuck at zero" vs "no frames").
      let hash = 0;
      for (let i = 0; i < N; i++) {
        const v = bands[i] ?? 0;
        hash = (hash * 31 + Math.floor(v * 1000)) | 0;
        if (v > 0.001) nonZero++;
        if (v > max) max = v;
        if (i < lowN) { bassSum += v; bassCount++; }
        else if (i < midEnd) { midSum += v; midCount++; }
        else { trebSum += v; trebCount++; }
      }
      // Track frames-per-second of *changing* spectrum data.
      if (hash !== lastBandsHash) {
        frameCount++;
        lastBandsHash = hash;
      }
      const now = performance.now();
      if (now - lastFrameStamp >= 1000) {
        framesPerSec = frameCount * 1000 / (now - lastFrameStamp);
        frameCount = 0;
        lastFrameStamp = now;
      }
      const bass = bassSum / Math.max(1, bassCount);
      const mid = midSum / Math.max(1, midCount);
      const treb = trebSum / Math.max(1, trebCount);
      const liveColor = s.live ? '#4ade80' : '#f87171';
      const fpsColor = framesPerSec > 5 ? '#4ade80' : framesPerSec > 0 ? '#fbbf24' : '#f87171';
      const levelColor = s.level > 0.02 ? '#4ade80' : '#fbbf24';
      const el = ref.current;
      if (el) {
        el.innerHTML = [
          `<div style="color:${liveColor}">live: ${s.live ? 'TRUE' : 'FALSE'}</div>`,
          `<div style="color:${fpsColor}">fps:  ${framesPerSec.toFixed(1)}</div>`,
          `<div style="color:${levelColor}">lvl:  ${s.level.toFixed(3)}</div>`,
          `<div>max:  ${max.toFixed(3)}</div>`,
          `<div>nz:   ${nonZero}/${N}</div>`,
          `<div>bass: ${bass.toFixed(3)}</div>`,
          `<div>mid:  ${mid.toFixed(3)}</div>`,
          `<div>treb: ${treb.toFixed(3)}</div>`,
          `<div style="color:${paused ? '#f87171' : '#4ade80'}">paused: ${paused ? 'YES' : 'no'}</div>`,
        ].join('');
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [spectrumRef, paused]);
  return (
    <div ref={ref} style={{
      position: 'absolute', top: 12, left: 12, zIndex: 5,
      padding: '8px 10px', borderRadius: 6,
      background: 'rgba(0,0,0,0.7)', backdropFilter: 'blur(8px)',
      border: '1px solid rgba(255,255,255,0.12)',
      color: 'rgba(255,255,255,0.85)',
      fontFamily: '"JetBrains Mono", ui-monospace, monospace',
      fontSize: 11, lineHeight: 1.45,
      pointerEvents: 'none',
      whiteSpace: 'pre',
    }} />
  );
}

/** Says so when the visualizer has nothing to listen to. Without live audio it
 *  plays an idle animation, which is right for silence but reads as "broken"
 *  when the capture itself failed. Waits 5 s so a device switch doesn't flash
 *  it; once dismissed it stays away until capture recovers and fails again. */
function NoAudioChip({ accent, onOpenSettings }: { accent: string; onOpenSettings: () => void }) {
  const failed = useAudioSourceStatus()?.capturing === false;
  const [shown, setShown] = useState(false);
  useEffect(() => {
    setShown(false);
    if (!failed) return;
    const id = window.setTimeout(() => setShown(true), 5000);
    return () => window.clearTimeout(id);
  }, [failed]);
  if (!shown) return null;
  const btn: React.CSSProperties = { background: 'transparent', border: 'none', padding: 0, cursor: 'pointer', fontSize: 11 };
  return (
    <div role="status" style={{
      position: 'absolute', top: 60, left: 18, zIndex: 4,
      display: 'flex', alignItems: 'center', gap: 10, padding: '7px 12px',
      background: 'rgba(0,0,0,0.8)', border: '1px solid rgba(255,255,255,0.12)',
      borderRadius: 'var(--control-radius, 10px)', fontSize: 11, color: 'rgba(255,255,255,0.85)',
    }}>
      <span>Not hearing your audio</span>
      <button onClick={onOpenSettings} style={{ ...btn, color: accent, fontWeight: 600 }}>See why</button>
      <button onClick={() => setShown(false)} aria-label="Dismiss" title="Dismiss" style={{ ...btn, color: 'var(--text-muted)' }}><Icon name="x" size={14} /></button>
    </div>
  );
}

export function VizHero({
  mode, accent, accent2, track, spectrumRef, playback,
  showArtBg = false, sensitivity = 1, smoothing = 0, autoGain = false, lyricsOverlayEnabled = true,
  videoEnabled = false, videoCurrentUrl = null, videoBookmarks = [],
  videoAvailable = false, onToggleVideo, onNavigate, onExit, overlaysOpen = false,
  paused = false, onConfigure, audioDebug = false, catalogRemoved, onOpenLibrary, onOpenAudioSettings,
  notice = null, onNoticeAnswer,
}: {
  mode: VizMode;
  accent: string;
  accent2: string;
  /** null while nothing is playing. */
  track: Track | null;
  spectrumRef?: MutableRefObject<SpectrumState>;
  playback?: Playback | null;
  /** When true, wash the heavily blurred album art over the viz. */
  showArtBg?: boolean;
  sensitivity?: number;
  smoothing?: number;
  autoGain?: boolean;
  lyricsOverlayEnabled?: boolean;
  /** When true AND `videoAvailable`, replace the viz with the streaming browser. */
  videoEnabled?: boolean;
  /** URL currently loaded in the child webview, or null for the launchpad. */
  videoCurrentUrl?: string | null;
  /** Editable bookmark list shown on the launchpad. */
  videoBookmarks?: Bookmark[];
  /** True when there's at least one bookmark — the 📺 toggle is enabled. */
  videoAvailable?: boolean;
  /** Click handler for the overlay 📺 button. */
  onToggleVideo?: () => void;
  /** Sets `videoCurrentUrl` (called from launchpad cards or Home button). */
  onNavigate?: (url: string | null) => void;
  /** Sets `videoEnabled = false` (called from chrome ✕ and error states). */
  onExit?: () => void;
  /** True when any modal overlay is open (gallery / edit / switcher / onboarding) —
   *  forwarded to BrowserPlayer.suppress to hide the native webview. */
  overlaysOpen?: boolean;
  paused?: boolean;
  /** Called when the user clicks "⚙ Configure" or "+ More" — opens the viz gallery. */
  onConfigure?: () => void;
  /** When true, overlay the live audio-pipeline HUD (live/fps/level/bands)
   *  on the viz. Useful for diagnosing why a viz isn't reacting. */
  audioDebug?: boolean;
  /** The catalog removal list — see state/removedContent.ts. */
  catalogRemoved: string[];
  /** Opens the content library, optionally deep-linked to a rail id. Threaded
   *  through to the mounted surface (see VizProps.onOpenLibrary). */
  onOpenLibrary?: (rail?: string) => void;
  /** Opens Settings on the audio source. Omit to never show the "Not hearing
   *  your audio" chip (the phone, which can't fix the PC's capture). */
  onOpenAudioSettings?: () => void;
  /** A question about flashing to ask over the picture. 'flashing' also keeps
   *  it still until answered. */
  notice?: 'flashing' | 'motion' | null;
  onNoticeAnswer?: (reduce: boolean) => void;
}) {
  const [immersive, setImmersive] = useState(false);
  useEffect(() => {
    // Esc exits immersive mode without closing edit mode etc. — only handle when immersive is on.
    if (!immersive) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); setImmersive(false); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [immersive]);
  // Video takes over the tile only when explicitly enabled AND we have a
  // parseable URL. Both conditions are checked here (not just at render-time)
  // so the album-art backdrop and audio-debug HUD also know to step aside.
  const showVideo = videoEnabled && videoAvailable;
  return (
    <div style={{
      position: 'relative', overflow: 'hidden',
      width: '100%', height: '100%',
      borderRadius: 'var(--tile-radius, 14px)',
      background: '#06070a',
      border: '1px solid var(--hairline, rgba(255,255,255,0.05))',
      boxShadow: 'var(--tile-shadow, 0 8px 24px -8px rgba(0,0,0,0.4))',
    }}>
      <div style={{ position: 'absolute', inset: 0, zIndex: 1 }}>
        {showVideo ? (
          <BrowserPlayer
            enabled={videoEnabled}
            currentUrl={videoCurrentUrl}
            bookmarks={videoBookmarks}
            onNavigate={onNavigate ?? (() => {})}
            onExit={onExit ?? (() => {})}
            suppress={overlaysOpen}
          />
        ) : (
          <HiFiVizSurface mode={mode} accent={accent} accent2={accent2} spectrumRef={spectrumRef} sensitivity={sensitivity} smoothing={smoothing} autoGain={autoGain} paused={paused || notice === 'flashing'} followSound track={track} playback={playback} catalogRemoved={catalogRemoved} onOpenLibrary={onOpenLibrary} />
        )}
      </div>
      {showArtBg && takesArtBackdrop(mode) && !showVideo && track && <ArtBackdrop cover={track.cover} />}
      {!showVideo && (
        <div style={{
          position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 2,
          background: 'linear-gradient(180deg, rgba(0,0,0,0.5) 0%, transparent 18%, transparent 75%, rgba(0,0,0,0.55) 100%)',
        }} />
      )}
      {!showVideo && <LyricsOverlay accent={accent} playback={playback} enabled={lyricsOverlayEnabled} track={track} />}
      {!showVideo && onOpenAudioSettings && <NoAudioChip accent={accent} onOpenSettings={onOpenAudioSettings} />}
      {!showVideo && notice && onNoticeAnswer && <FlashNotice kind={notice} accent={accent} onAnswer={onNoticeAnswer} />}
      {!showVideo && audioDebug && <AudioDebugHud spectrumRef={spectrumRef} paused={paused} />}
      {/* VizOverlay (mode buttons + track info + immersive/📺 toggles) hides
       *  entirely when video mode is active. Otherwise its top button row
       *  draws over the BrowserPlayer's chrome bar at the same y-band, and
       *  its bottom track-info row gets covered by the native webview anyway —
       *  rendering it just produces visual overlap. The BrowserPlayer's chrome
       *  bar (🏠 Home + ✕ Exit) provides the controls the user needs while
       *  watching. */}
      {!immersive && !showVideo && (
        <div style={{ position: 'absolute', inset: 0, zIndex: 3, pointerEvents: 'none' }}>
          <VizOverlay
            track={track} mode={mode}
            accent={accent} accent2={accent2} playback={playback}
            onConfigure={onConfigure}
            onToggleImmersive={() => setImmersive(true)}
            immersive={immersive}
            videoEnabled={videoEnabled}
            videoAvailable={videoAvailable}
            onToggleVideo={onToggleVideo}
            catalogRemoved={catalogRemoved}
          />
        </div>
      )}
      {immersive && (
        <button
          onClick={() => setImmersive(false)}
          title="Show controls (Esc)"
          aria-label="Show controls"
          style={{
            position: 'absolute', top: 12, right: 12, zIndex: 4,
            width: 32, height: 32, borderRadius: 6,
            background: 'rgba(0,0,0,0.4)', backdropFilter: 'blur(20px)',
            border: '1px solid rgba(255,255,255,0.08)',
            color: 'rgba(255,255,255,0.7)', cursor: 'pointer', fontSize: 13,
          }}
        ><Icon name="x" size={14} /></button>
      )}
    </div>
  );
}

/** Returns the active synced-line index, recomputed on a 200ms interval against
 *  interpolated playback position. Only setState when the index actually changes. */
function useCurrentLyricIndex(lines: import('../state/lyrics').LrcLine[], playback: Playback | null | undefined, offsetSecs: number): number {
  const [idx, setIdx] = useState(-1);
  useEffect(() => {
    if (!playback || lines.length === 0) { setIdx(-1); return; }
    const tick = () => {
      const elapsed = playback.playing ? (performance.now() - playback.syncedAt) / 1000 : 0;
      const pos = playback.positionAtSync + elapsed + offsetSecs;
      const next = currentLineIndex(lines, pos);
      setIdx((prev) => (prev === next ? prev : next));
    };
    tick();
    const id = setInterval(tick, 200);
    return () => clearInterval(id);
  }, [playback, lines, offsetSecs]);
  return idx;
}

export function LyricsOverlay({
  accent, playback, enabled, track,
}: {
  accent: string;
  playback?: Playback | null;
  enabled: boolean;
  /** The currently-playing track — the lyrics must belong to IT (0.9.7). */
  track?: Track | null;
}) {
  const lyrics = useLyrics(enabled);
  const { offsetSecs } = useLyricTiming(trackKeyOf(track), enabled && lyrics.syncedLines.length > 0);
  const idx = useCurrentLyricIndex(lyrics.syncedLines, playback, offsetSecs);
  const line = idx >= 0 ? lyrics.syncedLines[idx]?.text ?? '' : '';

  // Hide unless we have synced lyrics, the user enabled the overlay, and a
  // track is actively playing.
  if (!enabled) return null;
  if (lyrics.syncedLines.length === 0) return null;
  if (!playback?.playing) return null;
  if (!line) return null;
  // The loaded lyrics must also belong to the CURRENT track (0.9.7): the
  // store keeps the last song's lines when a new session (a Netflix video
  // via GSMTC, say) has no lyrics match — without this key check those
  // stale lines scrolled over the visualizer against the video's position.
  const currentKey = trackKeyOf(track);
  if (!currentKey || lyrics.trackKey !== currentKey) return null;

  return (
    <div
      key={idx}
      style={{
        position: 'absolute', top: 32, left: 0, right: 0,
        textAlign: 'center', pointerEvents: 'none',
        zIndex: 2,
        animation: 'lyrics-line-in var(--dur-slow) var(--ease-out)',
      }}
    >
      <div style={{
        display: 'inline-block',
        padding: '6px 18px',
        fontSize: 28, fontWeight: 600,
        color: '#fff',
        textShadow: `0 0 24px ${accent}cc, 0 2px 8px rgba(0,0,0,0.85)`,
        letterSpacing: '-0.01em',
        maxWidth: '80%',
      }}>{line}</div>
    </div>
  );
}
