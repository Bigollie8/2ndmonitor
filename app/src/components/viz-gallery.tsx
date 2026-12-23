import React, { lazy, Suspense, useEffect, useState, useSyncExternalStore, type MutableRefObject } from 'react';
import type { SpectrumState } from '../state/tauri';
import type { VizMode } from '../types';
import { HiFiVizSurface } from './viz';
import { useVizStyles } from './useVizStyles';
import { bundleIdOf, type VizStyleEntry } from '../state/contentRegistry';
import { cfgUrl } from '../state/marketplaceConfig';
import { nextInGrid } from '../state/gridNav';
import { subscribeVisualRest, visualsResting } from '../state/visualRest';
import { ModalPanel } from './ModalPanel';
import { FlashingBadge, FlashNotice } from './FlashNotice';
import { PreviewImage } from './PreviewImage';
import { posterFor } from './vizPosters';
import { Icon } from './Icon';

const SandboxVizSurface = lazy(() =>
  import('./viz-sandbox-surface').then((m) => ({ default: m.SandboxVizSurface })),
);

/** Frame-rate ceiling for a preview, the same as the marketplace's cards
 *  (LivePreview.tsx). Several can be alive at once here, on top of the
 *  performance mode's own cap, which still applies when it is lower. */
const PREVIEW_MAX_FPS = 30;

/** Section order and voice for the grouped gallery (0.9.11). Every
 *  VizCategory appears here; a style with an unknown category files under
 *  'scene' at merge time (see contentRegistry.officialBundleCategory). */
const VIZ_GALLERY_SECTIONS: { key: string; title: string; blurb: string }[] = [
  { key: 'engine', title: 'Engines', blurb: 'whole ecosystems — presets and shaders inside' },
  { key: 'spectrum', title: 'Spectrum', blurb: 'the frequencies, drawn directly' },
  { key: 'wave', title: 'Waveform', blurb: 'the signal itself, scopes and ribbons' },
  { key: 'meter', title: 'Instruments', blurb: 'honest numbers — dB, BPM, pitch, stereo field' },
  { key: 'scene', title: 'Scenes', blurb: 'painterly worlds that move with the music' },
  { key: 'ambient', title: 'Ambient', blurb: 'calm, slow, background-friendly' },
];

export function VizGallery({
  accent, accent2, spectrumRef, currentMode, onPick, onClose, onGetMore,
  sensitivity = 1, smoothing = 0, autoGain = false, catalogRemoved, held = false, onNoticeAnswer,
}: {
  accent: string; accent2: string;
  spectrumRef?: MutableRefObject<SpectrumState>;
  currentMode: VizMode;
  onPick: (mode: VizMode) => void;
  onClose: () => void;
  /** Opens the marketplace on visualizers. */
  onGetMore: () => void;
  sensitivity?: number;
  autoGain?: boolean;
  smoothing?: number;
  /** The flashing notice is unanswered: ask it here, and play nothing yet. */
  held?: boolean;
  onNoticeAnswer: (reduce: boolean) => void;
  /** The catalog removal list — see state/removedContent.ts. */
  catalogRemoved: string[];
}) {
  const { styles: vizStyles } = useVizStyles(catalogRemoved);
  const [size, setSize] = useState<'compact' | 'regular' | 'large'>('regular');
  const cols = size === 'compact' ? 4 : size === 'regular' ? 3 : 2;
  const [focused, setFocused] = useState<VizMode | null>(null);

  // Stagger surface mounts in batches across rAF ticks so opening the gallery
  // doesn't try to allocate 27 canvases + state buffers in a single commit.
  // Bundle entries render a static card (no canvas), so they don't count
  // against the mount budget the way builtin live previews do.
  const MOUNT_BATCH = 4;
  const [mountedCount, setMountedCount] = useState(MOUNT_BATCH);
  useEffect(() => {
    if (mountedCount >= vizStyles.length) return;
    const raf = requestAnimationFrame(() => {
      setMountedCount((n) => Math.min(vizStyles.length, n + MOUNT_BATCH));
    });
    return () => cancelAnimationFrame(raf);
  }, [mountedCount, vizStyles.length]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // Stop the App-level handler from also firing (e.g. closing edit
        // mode underneath us).
        e.stopPropagation();
        if (focused) setFocused(null);
        else onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [focused, onClose]);

  // Arrow keys move from card to card; the one in focus plays its preview.
  const onArrow = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (focused || !e.key.startsWith('Arrow') || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const cards = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-gallery-card]')];
    const from = cards.findIndex((c) => c.contains(document.activeElement));
    const to = from === -1
      ? Math.max(0, cards.findIndex((c) => c.dataset.galleryCard === 'active'))
      : nextInGrid(cards.map((c) => c.getBoundingClientRect()), from, e.key);
    e.preventDefault();
    e.stopPropagation(); // the dashboard underneath moves tiles with these
    const card = to === null ? undefined : cards[to];
    card?.querySelector<HTMLElement>('[data-gallery-main]')?.focus({ preventScroll: true });
    card?.scrollIntoView({ block: 'nearest' });
  };

  // "Pause visuals" for a game covers previews as well: there is no sound to
  // show then either. Cards fall back to their still picture.
  const resting = useSyncExternalStore(subscribeVisualRest, visualsResting);

  const focusedStyle = focused ? vizStyles.find((s) => s.id === focused) : null;

  return (
    <ModalPanel page label="Visualizer gallery" onClick={onClose} onKeyDown={onArrow} style={{
      position: 'absolute', inset: 0, zIndex: 90,
      background: 'var(--surface-overlay, rgba(6,7,10,0.92))', backdropFilter: 'blur(20px)',
      overflowY: 'auto',
    }}>
      <div onClick={(e) => e.stopPropagation()} style={{
        minHeight: '100%', position: 'relative', padding: '32px 48px 80px',
      }}>
        <div style={{
          position: 'sticky', top: 0, zIndex: 5,
          padding: '20px 0', marginBottom: 20,
          background: 'var(--surface-chrome, rgba(6,7,10,0.85))', backdropFilter: 'blur(20px)',
          borderBottom: '1px solid rgba(255,255,255,0.05)',
          display: 'flex', alignItems: 'center', gap: 24,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div style={{
              width: 32, height: 32, borderRadius: 8,
              background: `linear-gradient(135deg, ${accent}, ${accent2})`,
              boxShadow: `0 0 20px ${accent}66`,
            }} />
            <h1 style={{ fontSize: 22, margin: 0, fontWeight: 700, letterSpacing: '-0.02em' }}>Visualizer Gallery</h1>
          </div>
          <span style={{ fontSize: 12, color: 'var(--text-muted)', fontFamily: '"JetBrains Mono", ui-monospace, monospace' }}>
            {vizStyles.length} styles · hover to preview · click a card to apply
          </span>
          <div style={{ flex: 1 }} />
          {(['compact', 'regular', 'large'] as const).map((s) => (
            <button key={s} onClick={() => setSize(s)} style={{
              padding: '5px 10px', fontSize: 11,
              background: size === s ? `${accent}20` : 'transparent',
              color: size === s ? accent : 'rgba(255,255,255,0.55)',
              border: size === s ? `1px solid ${accent}55` : '1px solid rgba(255,255,255,0.08)',
              borderRadius: 5, cursor: 'pointer', fontWeight: 500,
            }}>{s === 'compact' ? '4 col' : s === 'regular' ? '3 col' : '2 col'}</button>
          ))}
          <button onClick={onGetMore} style={{
            padding: '6px 12px', fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap',
            background: `${accent}22`, color: accent, border: `1px solid ${accent}44`,
            borderRadius: 6, cursor: 'pointer',
          }}>Get more →</button>
          <button onClick={onClose} style={{
            padding: '6px 12px', fontSize: 12, color: 'var(--text-muted)',
            background: 'transparent', border: '1px solid rgba(255,255,255,0.1)',
            borderRadius: 6, cursor: 'pointer',
          }}>Esc</button>
        </div>

        {held && (
          <div style={{ position: 'relative', height: 200, marginBottom: 28, borderRadius: 12, overflow: 'hidden' }}>
            <FlashNotice kind="flashing" accent={accent} onAnswer={onNoticeAnswer} />
          </div>
        )}

        {/* Grouped by category (0.9.11) — the flat 40-card wall was the
            "organize the existing ones better" report. Order runs from the
            engines and readable instruments down to the painterly scenes;
            `index` keeps the original flat position so the mount-stagger
            budget behaves exactly as before. */}
        {VIZ_GALLERY_SECTIONS.map(({ key, title, blurb }) => {
          const members = vizStyles
            .map((s, i) => ({ s, i }))
            .filter(({ s }) => (s.category ?? 'scene') === key);
          if (!members.length) return null;
          return (
            <div key={key} style={{ marginBottom: 34 }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, margin: '0 0 14px 2px' }}>
                <h2 style={{
                  fontSize: 13, margin: 0, fontWeight: 700, letterSpacing: '0.08em',
                  textTransform: 'uppercase', color: 'rgba(255,255,255,0.85)',
                  fontFamily: 'var(--font-display, inherit)',
                }}>{title}</h2>
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{blurb}</span>
                <span style={{
                  fontSize: 11, color: 'var(--text-muted)',
                  fontFamily: '"JetBrains Mono", ui-monospace, monospace',
                }}>{members.length}</span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: `repeat(${cols}, 1fr)`, gap: 20 }}>
                {members.map(({ s, i }) => (
                  <GalleryCard
                    key={s.id}
                    style={s}
                    index={i + 1}
                    accent={accent}
                    accent2={accent2}
                    spectrumRef={spectrumRef}
                    active={s.id === currentMode}
                    sensitivity={sensitivity}
                    autoGain={autoGain}
                    smoothing={smoothing}
                    resting={resting}
                    surfaceMounted={!held && (i < mountedCount || s.id === currentMode)}
                    onPick={() => { onPick(s.id); onClose(); }}
                    onFocus={() => setFocused(s.id)}
                    catalogRemoved={catalogRemoved}
                  />
                ))}
              </div>
            </div>
          );
        })}
      </div>

      {focusedStyle && (
        <ModalPanel page label={`${focusedStyle.label} preview`} onClick={() => setFocused(null)} style={{
          position: 'fixed', inset: 0, zIndex: 100,
          background: 'rgba(0,0,0,0.85)', backdropFilter: 'blur(12px)',
          display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
          padding: 48, gap: 20,
        }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 16, width: '90%', maxWidth: 1600 }}>
            <h2 style={{ fontSize: 28, margin: 0, fontWeight: 700 }}>{focusedStyle.label}</h2>
            <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>{focusedStyle.desc}</span>
            <div style={{ flex: 1 }} />
            <button onClick={(e) => { e.stopPropagation(); onPick(focusedStyle.id); onClose(); }} style={{
              padding: '8px 14px', fontSize: 12, color: '#000', fontWeight: 700,
              background: accent, border: 'none', borderRadius: 6, cursor: 'pointer',
            }}>Apply</button>
            <button onClick={(e) => { e.stopPropagation(); setFocused(null); }} style={{
              padding: '8px 14px', fontSize: 12, color: 'rgba(255,255,255,0.6)',
              background: 'transparent', border: '1px solid rgba(255,255,255,0.1)',
              borderRadius: 6, cursor: 'pointer',
            }}>Esc</button>
          </div>
          <div onClick={(e) => e.stopPropagation()} style={{
            width: '90%', maxWidth: 1600, aspectRatio: '16/9',
            borderRadius: 14, overflow: 'hidden', position: 'relative',
            background: '#06070a',
            border: `1px solid ${accent}33`,
            boxShadow: `0 30px 80px -20px ${accent}66`,
          }}>
            {held ? (
              <BundleCard style={focusedStyle} accent={accent} accent2={accent2} />
            ) : focusedStyle.source === 'bundle' ? (
              // One sandbox for one fullscreen preview — the concurrency
              // argument that keeps grid cards static does not apply here.
              <Suspense fallback={<BundleCard style={focusedStyle} accent={accent} accent2={accent2} />}>
                <SandboxVizSurface
                  bundleId={bundleIdOf(focusedStyle.id)}
                  accent={accent} accent2={accent2}
                  spectrumRef={spectrumRef} sensitivity={sensitivity} smoothing={smoothing} autoGain={autoGain}
                  paused={resting} maxFps={PREVIEW_MAX_FPS} />
              </Suspense>
            ) : (
              <HiFiVizSurface mode={focusedStyle.id} accent={accent} accent2={accent2}
                spectrumRef={spectrumRef} sensitivity={sensitivity} smoothing={smoothing}
                paused={resting} maxFps={PREVIEW_MAX_FPS} catalogRemoved={catalogRemoved} />
            )}
          </div>
        </ModalPanel>
      )}
    </ModalPanel>
  );
}

function GalleryCard({
  style, index, accent, accent2, spectrumRef, active, sensitivity, smoothing,
  autoGain, resting, surfaceMounted, onPick, onFocus, catalogRemoved,
}: {
  style: VizStyleEntry;
  index: number;
  accent: string; accent2: string;
  autoGain?: boolean;
  spectrumRef?: MutableRefObject<SpectrumState>;
  active: boolean;
  sensitivity: number; smoothing: number;
  /** A game has the PC and visuals are paused for it: play nothing. */
  resting: boolean;
  surfaceMounted: boolean;
  onPick: () => void;
  onFocus: () => void;
  /** The catalog removal list — see state/removedContent.ts. */
  catalogRemoved: string[];
}) {
  const [hovered, setHovered] = useState(false);
  const [within, setWithin] = useState(false);
  const [applyFocused, setApplyFocused] = useState(false);
  // Wait a moment before starting a preview, so sweeping the pointer or an
  // arrow key across the gallery does not start and stop one per card.
  const wanted = hovered || within;
  const [previewing, setPreviewing] = useState(false);
  useEffect(() => {
    if (!wanted) { setPreviewing(false); return; }
    const id = window.setTimeout(() => setPreviewing(true), PREVIEW_DELAY_MS);
    return () => window.clearTimeout(id);
  }, [wanted]);
  // Only the active card and the hovered card animate. Previously every card
  // ran at full fps for a 1200ms "warmup" window, which caused a hard freeze
  // when the gallery opened (~27 canvases ticking simultaneously).
  const paused = resting || (!active && !previewing);
  const isBundle = style.source === 'bundle';
  const live = isBundle && !paused && surfaceMounted;
  // The picture stays on top until the live one has something to show.
  const [drawn, setDrawn] = useState(false);
  useEffect(() => { if (!live) setDrawn(false); }, [live]);

  return (
    <div className="ui-card" data-gallery-card={active ? 'active' : ''} style={{
      position: 'relative',
      scrollMarginTop: 110, scrollMarginBottom: 20, // clear of the sticky header
      borderRadius: 12, overflow: 'hidden',
      background: '#06070a',
      // Constant 1px border on EVERY card (0.9.18, "isn't properly
      // bordered"). The active ring used to be a 2px border: selecting a
      // card shrank its content by a pixel per edge (a visible jump), and
      // the rounded `overflow: hidden` clip met the thicker border on a
      // different arc than the border painted on, leaving anti-aliased
      // notches at the corners of the selected card. The 1px border now
      // only changes colour; the accent ring is the overlay at the end of
      // this card, drawn INSIDE the clip on the same arc as the content.
      border: `1px solid ${active ? accent : 'rgba(255,255,255,0.06)'}`,
      cursor: 'pointer',
    }}
    onMouseEnter={(e) => {
      setHovered(true);
      if (!active) e.currentTarget.style.borderColor = `${accent}66`;
    }}
    onMouseLeave={(e) => {
      setHovered(false);
      if (!active) e.currentTarget.style.borderColor = 'rgba(255,255,255,0.06)';
    }}
    onFocus={() => setWithin(true)}
    onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setWithin(false); }}
    onClick={onPick}
    title={active ? undefined : `Apply ${style.label}`}>
      <div style={{ position: 'relative', width: '100%', aspectRatio: '16/9', background: '#06070a' }}>
        {isBundle ? (
          // Bundle entries preview live too, but only while active, hovered or
          // focused. Mounting a sandbox per installed bundle up front is what
          // we were avoiding; one or two at a time is the same budget the
          // builtin cards already run under (see `paused` above). The still
          // picture covers the start, then fades out.
          <>
            {live && (
              <Suspense fallback={null}>
                <SandboxVizSurface
                  bundleId={bundleIdOf(style.id)}
                  accent={accent} accent2={accent2}
                  spectrumRef={spectrumRef} sensitivity={sensitivity} smoothing={smoothing} autoGain={autoGain}
                  paused={paused} maxFps={PREVIEW_MAX_FPS} suppressErrorBanner onDrawn={() => setDrawn(true)} />
              </Suspense>
            )}
            <div style={{
              position: 'absolute', inset: 0, pointerEvents: 'none',
              opacity: live && drawn ? 0 : 1, transition: live && drawn ? 'opacity var(--dur-slow)' : undefined,
            }}>
              <BundlePicture style={style} accent={accent} accent2={accent2} />
            </div>
          </>
        ) : surfaceMounted && (
          <HiFiVizSurface mode={style.id} accent={accent} accent2={accent2}
            spectrumRef={spectrumRef} sensitivity={sensitivity} smoothing={smoothing}
            paused={paused} preview catalogRemoved={catalogRemoved} />
        )}
        <div style={{
          position: 'absolute', top: 12, left: 12,
          padding: '3px 8px', fontSize: 11, fontWeight: 600,
          background: 'rgba(0,0,0,0.5)', backdropFilter: 'blur(8px)',
          color: '#fff', borderRadius: 4,
          fontFamily: '"JetBrains Mono", ui-monospace, monospace',
          letterSpacing: '.05em',
        }}>{String(index).padStart(2, '0')}</div>
        <button data-gallery-main={active ? '' : undefined} onClick={(e) => { e.stopPropagation(); onFocus(); }}
          title="Open fullscreen preview"
          aria-label={`Preview ${style.label} full screen`}
          style={{
            position: 'absolute', top: 12, right: 12,
            width: 26, height: 26, borderRadius: 6,
            background: 'rgba(0,0,0,0.5)', backdropFilter: 'blur(8px)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontSize: 11, color: 'rgba(255,255,255,0.7)',
            border: 'none', cursor: 'pointer',
          }}><Icon name="maximize" size={13} /></button>
        {active && (
          <div style={{
            position: 'absolute', bottom: 12, left: 12,
            padding: '3px 8px', fontSize: 11, fontWeight: 700, letterSpacing: '.05em',
            background: accent, color: '#000', borderRadius: 4,
            fontFamily: '"JetBrains Mono", ui-monospace, monospace',
          }}>● ACTIVE</div>
        )}
        {/* The 0.9.3 report: nobody realised a card click applies — the only
            visible "Apply" lived inside the fullscreen preview. Same action
            as the card click, surfaced as a labelled button. Always rendered
            (the card div itself is not focusable, so this is also the
            keyboard path — Tab reaches it, Enter applies), revealed on hover
            or focus. */}
        {!active && (
          <button
            data-gallery-main=""
            onClick={(e) => { e.stopPropagation(); onPick(); }}
            onFocus={() => setApplyFocused(true)}
            onBlur={() => setApplyFocused(false)}
            aria-label={`Apply ${style.label}`}
            style={{
              position: 'absolute', bottom: 12, right: 12,
              padding: '5px 12px', fontSize: 11, fontWeight: 700,
              background: accent, color: '#000',
              border: 'none', borderRadius: 5, cursor: 'pointer',
              opacity: hovered || applyFocused ? 1 : 0,
              transition: 'opacity var(--dur-fast)',
            }}>Apply</button>
        )}
      </div>
      <div style={{ padding: '14px 16px', display: 'flex', alignItems: 'baseline', gap: 12 }}>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 3, display: 'flex', alignItems: 'center', gap: 8 }}>
            {style.label}{style.flashing && <FlashingBadge />}
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{style.desc}</div>
        </div>
        <span style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: '"JetBrains Mono", ui-monospace, monospace', textTransform: 'uppercase', letterSpacing: '.06em' }}>
          #{style.id}
        </span>
      </div>
      {/* Selected ring. An inset shadow on the card itself would paint UNDER
          the preview canvas, so it lives on a top-most, click-through overlay
          that fills the padding box: same rounded clip as the content
          (radius 11 = 12 minus the 1px border), no layout, no corner seam. */}
      {active && (
        <div aria-hidden style={{
          position: 'absolute', inset: 0, zIndex: 3,
          borderRadius: 11,
          boxShadow: `inset 0 0 0 2px ${accent}`,
          pointerEvents: 'none',
        }} />
      )}
    </div>
  );
}

const PREVIEW_DELAY_MS = 150;

/** What a bundle looks like while it is not running: the picture shipped with
 *  the app, else the one its author published, else the text card. */
function BundlePicture({ style, accent, accent2 }: { style: VizStyleEntry; accent: string; accent2: string }) {
  const id = bundleIdOf(style.id);
  const poster = id && posterFor(id);
  const card = <BundleCard style={style} accent={accent} accent2={accent2} />;
  if (poster) {
    return <img src={poster} alt="" decoding="async" style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />;
  }
  if (!id || !style.version) return card;
  return <PreviewImage id={id} version={style.version} kind="visualizer" url={cfgUrl()} fallback={card} />;
}

/** Static stand-in for a bundle entry's preview surface — label, author,
 *  version and an "installed" chip, in the same footprint an
 *  `HiFiVizSurface` occupies for a builtin card. No canvas, no sandbox. */
function BundleCard({ style, accent, accent2 }: { style: VizStyleEntry; accent: string; accent2: string }) {
  return (
    <div style={{
      position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column',
      alignItems: 'center', justifyContent: 'center', gap: 8, padding: 16,
      textAlign: 'center',
      background: `linear-gradient(135deg, ${accent}22, transparent 55%), linear-gradient(315deg, ${accent2}22, transparent 55%), #06070a`,
    }}>
      <div style={{ fontSize: 16, fontWeight: 700, letterSpacing: '-0.01em' }}>{style.label}</div>
      {style.author && (
        <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>by {style.author}</div>
      )}
      {style.version && (
        <div style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: '"JetBrains Mono", ui-monospace, monospace' }}>
          v{style.version}
        </div>
      )}
      <span style={{
        marginTop: 4, padding: '3px 9px', fontSize: 11, fontWeight: 700,
        letterSpacing: '.06em', textTransform: 'uppercase', borderRadius: 999,
        background: `${accent}22`, color: accent, border: `1px solid ${accent}55`,
      }}>Installed</span>
    </div>
  );
}
