import { createMeterGate } from '../state/meterPace';
import { isAppHidden } from '../state/framePace';
import { useSpectrumDemand } from '../state/spectrumDemand';
import { startFrameLoop } from '../state/frameLoop';
import { playbackPosition } from '../state/playbackProgress';
import { playerLayout } from '../state/playerLayout';
import { PlaybackProgress } from './playback-progress';
import { ArtBackdrop } from './art-backdrop';
import { getVizMaxFps } from './viz';
import React, { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react';
import { getDensity } from '../data';
import { Redacted, useStreamerHides } from './Redacted';
import type { Density, Track } from '../types';
import type { Todo } from '../types';
import { setDue, todoUrgency, fmtWhen, fmtDue, sortTodos, reorderTodos, addTodo as appendTodo, restoreTodos } from '../state/todos';
import { type Playback, type SpectrumState, mediaControls, useNowPlayingBlocked, useSpotify, useSysmon, type SpotifyTrack } from '../state/tauri';
import { useLyrics, currentLineIndex, lyricsViewState, retryLyrics, trackKeyOf } from '../state/lyrics';
import { countIn, useLyricTiming } from '../state/lyricsTiming';
import { LyricTimingControl } from './LyricTimingControl';
import { checkSpotifyClientId } from '../state/spotifyId';
import { mediaSourceFor, type MediaSourceInfo, type MediaSourceKind } from '../state/mediaSource';
import { tempsToChips, tempsTooltip, tempDisplayFor, stripReadings, formatWatts, type TempDisplay } from '../state/temps';
import type { TempUnit } from '../state/units';
import { prefersReducedMotion } from '../state/motion';
import { useCapabilities, whyMissing } from '../state/capabilities';
import { IS_MAC } from '../state/platform';
import { Slider } from './Slider';
import { PlayButton } from './PlayButton';
import { CoverArt, TrackText } from './CoverArt';
import { busiestMetric, countTo, loadColor, sysmonLayout, type SysmonMetric } from '../state/sysmonView';
import { LARGE_W, useTileBox } from '../phone/tileBox';
import { TileEmpty, TileError, TileSkeleton } from './tileStates';
import { StaleBody, StaleChip, type TileSource } from './Freshness';
import { Icon } from './Icon';
import { TileCreditLine } from './DataCredit';
import type { TileCredit } from '../state/dataSources';

export function HFTile({
  title, badge, headRight, children, density = 'regular', noHead, style, onClick, source, onSettings, bodyPadding = 'normal', credit,
}: {
  title?: React.ReactNode;
  badge?: React.ReactNode;
  headRight?: React.ReactNode;
  children?: React.ReactNode;
  /** Accepted for call-site compatibility; the resting card no longer uses
   *  it — its accent ring/glow was removed in 0.9.8 (glow = state cues only). */
  accent?: string;
  density?: Density;
  noHead?: boolean;
  style?: React.CSSProperties;
  onClick?: () => void;
  /** The poll behind this tile; its header then says when the data is old. */
  source?: TileSource;
  /** Whose data this is, on a line at the foot of the tile. */
  credit?: TileCredit;
  /** Reopens the tile's setup. Adds a gear to the header, shown on hover. */
  onSettings?: () => void;
  /** 'none' for maps, pictures and tiles with full-width bars. Those pad their
   *  own text with var(--tile-pad). */
  bodyPadding?: 'normal' | 'none';
}) {
  const D = getDensity(density);
  const [hovered, setHovered] = useState(false);
  const bodyStyle: React.CSSProperties = { flex: 1, minHeight: 0, position: 'relative' };
  const body = bodyPadding === 'none' ? children : (
    <div style={{ position: 'absolute', inset: 0, padding: 'var(--tile-pad)' }}>
      <div style={{
        position: 'relative', width: '100%', height: '100%',
        ...(D.zoom === 1 ? null : { zoom: D.zoom }),
        '--tile-state-pad': '0px',
      } as React.CSSProperties}>{children}</div>
    </div>
  );
  return (
    <div
      onClick={onClick}
      onMouseEnter={onSettings && (() => setHovered(true))}
      onMouseLeave={onSettings && (() => setHovered(false))}
      style={{
      '--tile-pad': `${D.pad}px`,
      '--tile-zoom': D.zoom,
      background: 'var(--surface-tile, rgba(22,24,30,0.78))',
      backdropFilter: 'var(--tile-blur, blur(20px) saturate(140%))',
      WebkitBackdropFilter: 'var(--tile-blur, blur(20px) saturate(140%))',
      border: '1px solid var(--hairline, rgba(255,255,255,0.06))',
      borderRadius: 'var(--tile-radius, 14px)',
      overflow: 'hidden',
      position: 'relative',
      display: 'flex',
      flexDirection: 'column',
      // Neutral elevation only (0.9.8): the old accent-tinted ring + 30px
      // accent glow lit every RESTING card up — glow now belongs solely to
      // state cues (selection, needs-attention, live meters).
      boxShadow: 'var(--tile-shadow, 0 8px 24px -8px rgba(0,0,0,0.4))',
      ...style,
    } as React.CSSProperties}>
      {!noHead && (
        <div data-tile-header style={{
          display: 'flex', alignItems: 'center', gap: 8,
          padding: `${D.headerPad}px ${D.pad}px`,
          fontSize: D.fontTitle, color: 'rgba(255,255,255,0.55)',
          letterSpacing: '0.08em', textTransform: 'uppercase', fontWeight: 600,
          flexShrink: 0,
        }}>
          <span style={{ flex: 1 }}>{title}</span>
          {badge}
          {source && <StaleChip source={source} />}
          {headRight}
          {onSettings && (
            <button
              data-no-drag
              onClick={(e) => { e.stopPropagation(); onSettings(); }}
              onFocus={() => setHovered(true)}
              onBlur={() => setHovered(false)}
              title="Tile setup"
              aria-label="Tile setup"
              style={{
                background: 'none', border: 'none', padding: 0, cursor: 'pointer',
                color: 'rgba(255,255,255,0.7)', fontSize: 12, lineHeight: 1,
                opacity: hovered ? 1 : 0, transition: 'opacity var(--dur-fast)',
              }}
            ><Icon name="settings" size={13} /></button>
          )}
        </div>
      )}
      {source
        ? <StaleBody source={source} style={bodyStyle}>{body}</StaleBody>
        : <div style={bodyStyle}>{body}</div>}
      {credit && <TileCreditLine credit={credit} />}
    </div>
  );
}

export function Sparkline({ data, color, height = 28, width = '100%' }: { data: number[]; color: string; height?: number | string; width?: number | string }) {
  if (data.length < 2) return null;
  const pts = data.map((v, i) => `${(i / (data.length - 1)) * 100},${100 - v * 100}`).join(' ');
  return (
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" style={{ width, height, display: 'block' }}>
      <polyline points={pts} fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" />
      <polyline points={`0,100 ${pts} 100,100`} fill={color} opacity="0.12" />
    </svg>
  );
}

const iconBtn = (): React.CSSProperties => ({
  background: 'var(--control-bg, rgba(255,255,255,0.06))', border: '1px solid var(--control-border, rgba(255,255,255,0.08))',
  color: 'rgba(255,255,255,0.85)', width: 28, height: 28, borderRadius: 'var(--control-radius-round, 999px)',
  display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer',
  fontSize: 11, padding: 0,
});

// ── Spotify ──────────────────────────────────────────────────────────────────
/** Estimate "now" position from the last GSMTC sync, ticking 1Hz when playing. */
function useLivePosition(playback: Playback | null): number {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    if (!playback?.playing) return;
    const id = setInterval(() => setNow(performance.now()), 250);
    return () => clearInterval(id);
  }, [playback?.playing, playback?.syncedAt]);
  return playbackPosition(playback, now);
}

type SpotifyTab = 'now' | 'lyrics' | 'upnext';

export function SpotifyTile({ density, accent, accent2, track, playback, sourceAppId, spectrumRef }: {
  density: Density;
  accent: string;
  accent2: string;
  track: Track | null;
  playback?: Playback | null;
  /** GSMTC SourceAppUserModelId — drives the platform pill and gates the
   *  Spotify-only Up Next + volume controls. */
  sourceAppId?: string;
  spectrumRef?: MutableRefObject<SpectrumState>;
}) {
  const [tab, setTab] = useState<SpotifyTab>('now');
  const source = mediaSourceFor(sourceAppId);
  return (
    <HFTile
      title="Now playing"
      density={density}
      badge={<SourceBadge source={source} playback={playback} />}
      bodyPadding="none"
      style={{ height: '100%' }}
    >
      <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
        <SpotifyTabBar tab={tab} setTab={setTab} accent={accent} />
        <div style={{ flex: 1, minHeight: 0, position: 'relative', display: 'flex', flexDirection: 'column' }}>
          {tab === 'now' && (
            <SpotifyNowView
              accent={accent} accent2={accent2} track={track}
              playback={playback} sourceKind={source.kind} spectrumRef={spectrumRef} withLyrics
            />
          )}
          {tab === 'lyrics' && <SpotifyLyricsView accent={accent} track={track} playback={playback} />}
          {tab === 'upnext' && <UpNextRouter accent={accent} source={source} />}
        </div>
        {/* The Now tab already contains the full-size controls between the
            progress bar and the volume row — footer only on the other two,
            so no tab ever shows a duplicate cluster. */}
        {tab !== 'now' && <MediaTransportRow playback={playback} compact />}
      </div>
    </HFTile>
  );
}

/** Standalone detachments of the music tile's three tabs (0.9.1) — the
 *  "drag the player / queue / lyrics out into their own widgets" request.
 *  Each wraps the EXACT view component the tab renders, so behaviour cannot
 *  drift between the tabbed and detached forms. Data comes from the same
 *  sources the combined tile uses: playback/track/spectrumRef arrive as
 *  props from App, lyrics is a shared module store, and the Spotify queue is
 *  a single Rust-side poll pushing `spotify:state` — so detaching adds no
 *  second capture, fetch loop, or lyrics subscription. */
export function MusicPlayerTile({ density, accent, accent2, track, playback, sourceAppId, spectrumRef }: {
  density: Density;
  accent: string;
  accent2: string;
  track: Track | null;
  playback?: Playback | null;
  sourceAppId?: string;
  spectrumRef?: MutableRefObject<SpectrumState>;
}) {
  const source = mediaSourceFor(sourceAppId);
  return (
    <HFTile
      title="Player"
      density={density}
      badge={<SourceBadge source={source} playback={playback} />}
      bodyPadding="none"
      style={{ height: '100%' }}
    >
      <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
        <SpotifyNowView
          accent={accent} accent2={accent2} track={track}
          playback={playback} sourceKind={source.kind} spectrumRef={spectrumRef}
        />
      </div>
    </HFTile>
  );
}

export function MusicLyricsTile({ density, accent, liveTrack, playback, sourceAppId }: {
  density: Density;
  accent: string;
  liveTrack: Track | null;
  playback?: Playback | null;
  sourceAppId?: string;
}) {
  const source = mediaSourceFor(sourceAppId);
  return (
    <HFTile
      title="Lyrics"
      density={density}
      badge={<SourceBadge source={source} playback={playback} />}
      bodyPadding="none"
      style={{ height: '100%' }}
    >
      <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
        <SpotifyLyricsView accent={accent} track={liveTrack} playback={playback} />
        <MediaTransportRow playback={playback} compact />
      </div>
    </HFTile>
  );
}

export function MusicQueueTile({ density, accent, playback, sourceAppId }: {
  density: Density;
  accent: string;
  playback?: Playback | null;
  sourceAppId?: string;
}) {
  const source = mediaSourceFor(sourceAppId);
  return (
    <HFTile
      title="Up next"
      density={density}
      badge={<SourceBadge source={source} playback={playback} />}
      bodyPadding="none"
      style={{ height: '100%' }}
    >
      <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
        <UpNextRouter accent={accent} source={source} />
        <MediaTransportRow playback={playback} compact />
      </div>
    </HFTile>
  );
}

function SourceBadge({ source, playback }: { source: MediaSourceInfo; playback?: Playback | null }) {
  const playing = !!playback?.playing;
  const tone = playing ? source.color : 'rgba(255,255,255,0.55)';
  return (
    <span style={{
      fontSize: 11, fontWeight: 700, color: tone,
      padding: '2px 7px', borderRadius: 4,
      background: tone + '18',
      border: `1px solid ${tone}55`,
      letterSpacing: '.05em',
      display: 'inline-flex', alignItems: 'center', gap: 5,
    }} title={playing ? 'Playing' : (playback ? 'Paused' : 'No session')}>
      <span aria-hidden style={{ fontSize: 11, lineHeight: 1 }}>{source.glyph}</span>
      <span>{source.label.toUpperCase()}</span>
      {!playing && playback && (
        <span style={{ opacity: 0.65 }}>· paused</span>
      )}
    </span>
  );
}

/** "Up next" tab content routes by source: Spotify gets the Web API queue
 *  view; everything else gets a small explainer so the tab doesn't visually
 *  shimmer when the user switches platforms. */
function UpNextRouter({ accent, source }: { accent: string; source: MediaSourceInfo }) {
  // With nothing playing there is no source to go by, and this is the only
  // place to connect Spotify from.
  if (source.hasQueueIntegration || source.kind === 'none') {
    return <SpotifyUpNextView accent={accent} />;
  }
  return (
    <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 18, textAlign: 'center', color: 'rgba(255,255,255,0.55)', fontSize: 11, lineHeight: 1.55 }}>
      <div>
        <div style={{ fontSize: 13, fontWeight: 600, color: '#fff', marginBottom: 6 }}>
          Up Next isn't available for {source.label}
        </div>
        <div>
          Only Spotify exposes a public queue API. Switch to Spotify to see
          your queue here — Now and Lyrics work for any platform.
        </div>
      </div>
    </div>
  );
}

function SpotifyTabBar({ tab, setTab, accent }: { tab: SpotifyTab; setTab: (t: SpotifyTab) => void; accent: string }) {
  const tabs: { id: SpotifyTab; label: string }[] = [
    { id: 'now',    label: 'Now' },
    { id: 'lyrics', label: 'Lyrics' },
    { id: 'upnext', label: 'Up next' },
  ];
  return (
    <div style={{
      display: 'flex', borderBottom: '1px solid var(--hairline, rgba(255,255,255,0.06))',
      flexShrink: 0,
    }}>
      {tabs.map((t) => {
        const active = tab === t.id;
        return (
          <button key={t.id} onClick={() => setTab(t.id)} style={{
            flex: 1, padding: '6px 0',
            background: active ? `${accent}10` : 'transparent',
            border: 'none', borderBottom: active ? `2px solid ${accent}` : '2px solid transparent',
            color: active ? accent : 'rgba(255,255,255,0.55)',
            fontSize: 11, fontWeight: 600, letterSpacing: '.06em',
            textTransform: 'uppercase',
            fontFamily: '"JetBrains Mono", ui-monospace, monospace',
            cursor: 'pointer',
            transition: 'background var(--dur-fast), border-color var(--dur-fast), color var(--dur-fast)',
            outlineOffset: -2, // the tabs touch the tile edge, which clips
          }}>{t.label}</button>
        );
      })}
    </div>
  );
}

/** The previous / play-pause / next cluster, shared by every surface that
 *  can steer playback (0.9.2): the Now tab renders it full size; the Lyrics
 *  and Up-next tabs (and the detached lyrics/queue tiles) get the compact
 *  footer variant — "music controller should always be visible on tabs".
 *  GSMTC-backed, so it works for every media source the tile supports, not
 *  just Spotify. */
function MediaTransportRow({ playback, compact, bare, playOnly }: {
  playback?: Playback | null;
  compact?: boolean;
  /** Inline in the sideways player: full-size play button, no row padding. */
  bare?: boolean;
  /** Just play/pause, for a player too small for more. */
  playOnly?: boolean;
}) {
  const side = compact || bare ? 26 : 32;
  const main = compact ? 32 : bare ? 40 : 44;
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!error) return;
    const id = setTimeout(() => setError(null), 8000);
    return () => clearTimeout(id);
  }, [error]);
  // 'no session' is just nothing playing, which the tile already says.
  const report = (e: string | null) => setError(e === 'no session' ? null : e);
  const press = (action: () => Promise<string | null>) => void action().then(report);
  return (
    <div style={{
      flexWrap: 'wrap', display: 'flex', alignItems: 'center', gap: bare ? 6 : 12, justifyContent: 'center',
      padding: bare ? 0 : compact ? '6px 0' : '4px 0 8px', flexShrink: 0,
      ...(compact ? { borderTop: '1px solid var(--hairline, rgba(255,255,255,0.06))' } : {}),
    }}>
      {!playOnly && <button title="Previous" aria-label="Previous track" onClick={() => press(mediaControls.previous)} style={{ ...iconBtn(), width: side, height: side }}><Icon name="skip-back" size={13} solid /></button>}
      <PlayButton
        playback={playback} size={compact ? 13 : 16} onResult={report}
        style={{ ...iconBtn(), width: main, height: main, background: '#fff', color: '#000', borderRadius: 'var(--control-radius-round, 999px)' }}
      />
      {!playOnly && <button title="Next" aria-label="Next track" onClick={() => press(mediaControls.next)} style={{ ...iconBtn(), width: side, height: side }}><Icon name="skip-forward" size={13} solid /></button>}
      {error && <div role="alert" style={{ flexBasis: '100%', textAlign: 'center', fontSize: 11, lineHeight: 1.4, color: '#fca5a5', padding: '0 8px' }}>{error}</div>}
    </div>
  );
}

/** Live size of an element, for layouts that depend on the room they get. */
export function useElementSize() {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setSize((prev) =>
      prev.w === el.clientWidth && prev.h === el.clientHeight ? prev : { w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size] as const;
}

/** Mounted only while there is no track, so its listener costs nothing else. */
function NothingPlaying() {
  const missing = whyMissing(useCapabilities(), 'nowPlaying');
  const blocked = useNowPlayingBlocked();
  return (
    <>
      <div style={{ fontSize: 13, fontWeight: 600, color: 'rgba(255,255,255,0.85)' }}>Nothing playing yet</div>
      {missing ?? blocked ?? (IS_MAC
        ? 'Start a song in Music or Spotify and it shows up here.'
        : 'Start a song in any app and it shows up here.')}
    </>
  );
}

const ellipsis: React.CSSProperties = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

function SpotifyNowView({ accent, accent2, track, playback, sourceKind, spectrumRef, withLyrics = false }: {
  accent: string; accent2: string; track: Track | null;
  playback?: Playback | null;
  sourceKind: MediaSourceKind;
  spectrumRef?: MutableRefObject<SpectrumState>;
  /** Show the lyrics beside the player when there is room for both. */
  withLyrics?: boolean;
}) {
  const [bodyRef, body] = useElementSize();
  const layout = playerLayout(body.w, body.h);
  const room = withLyrics && layout.kind === 'wide';
  const lyricsState = lyricsViewState(useLyrics(room), trackKeyOf(track));
  // Kept while the next song's lyrics load, so a skip does not re-lay the tile.
  const hadLyrics = useRef(false);
  const lyricsBeside = room && (lyricsState === 'found' || (lyricsState === 'loading' && hadLyrics.current));
  useEffect(() => { hadLyrics.current = lyricsBeside; }, [lyricsBeside]);
  const fill: React.CSSProperties = { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' };
  if (!track) {
    return (
      <div ref={bodyRef} style={fill}>
        <div style={{
          flex: 1, minHeight: 0, overflow: 'hidden', padding: '8px 18px', textAlign: 'center',
          display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 4,
          fontSize: 11.5, lineHeight: 1.5, color: 'rgba(255,255,255,0.55)',
        }}>
          <NothingPlaying />
        </div>
        <MediaTransportRow playback={playback} compact={body.h > 0 && body.h < 120} />
      </div>
    );
  }
  const song = `${track.title}|${track.artist}`;

  if (layout.kind === 'mini') {
    return (
      <div ref={bodyRef} style={{ ...fill, position: 'relative', isolation: 'isolate' }}>
        <CoverArt cover={track.cover} style={{ position: 'absolute', inset: 0, zIndex: -1, opacity: 0.45 }} />
        <div style={{ position: 'absolute', inset: 0, zIndex: -1, background: 'rgba(8,9,12,0.5)' }} />
        <div style={{ flex: 1, minHeight: 0, display: 'flex', alignItems: 'center', gap: 8, padding: '0 var(--tile-pad)' }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <TrackText song={song}>
              <div title={track.title} style={{ fontSize: 13, fontWeight: 700, color: '#fff', ...ellipsis }}>{track.title}</div>
              <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.8)', ...ellipsis }}>{track.artist}</div>
            </TrackText>
          </div>
          <MediaTransportRow playback={playback} bare playOnly={body.w < 260} />
        </div>
      </div>
    );
  }

  const art = (size: React.CSSProperties) => (
    <CoverArt cover={track.cover} style={{
      aspectRatio: '1 / 1',
      borderRadius: 12,
      boxShadow: '0 14px 44px rgba(0,0,0,0.55), 0 0 0 1px rgba(255,255,255,0.04)',
      ...size,
    }}>
      {!track.cover.startsWith('center') && (
        <div style={{ position: 'absolute', inset: 0, background: 'radial-gradient(circle at 30% 30%, rgba(255,255,255,0.28), transparent 60%)' }} />
      )}
    </CoverArt>
  );
  const info = (
    <div style={{ padding: '0 var(--tile-pad)', flexShrink: 0, textAlign: 'center' }}>
      <TrackText song={song}>
      <div title={track.title} style={{ fontSize: 14, fontWeight: 700, color: '#fff', ...ellipsis }}>{track.title}</div>
      <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.7)', ...ellipsis }}>{track.artist}</div>
      {track.album && (
        <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2, ...ellipsis }}>{track.album}</div>
      )}
      </TrackText>
    </div>
  );
  const progress = (
    <div style={{ padding: '10px var(--tile-pad) 6px', flexShrink: 0 }}>
      <PlaybackProgress playback={playback ?? null} trackKey={trackKeyOf(track)} accent={accent} accent2={accent2} variant="stacked" />
    </div>
  );
  const extras = <>
    {/* Spotify Web API volume — only meaningful when Spotify is the source.
     *  For Apple Music / browser playback / etc. the user adjusts volume
     *  through the system mixer (or the audio mixer tile). */}
    {sourceKind === 'spotify' && layout.volume && <SpotifyVolumeRow accent={accent} accent2={accent2} />}
    {/* Mini reactive visualizer */}
    {spectrumRef && layout.meter && <SpotifyMiniViz accent={accent} accent2={accent2} spectrumRef={spectrumRef} />}
  </>;
  const column = <>
    {/* Big album art */}
    <div style={{
      flex: '1 1 auto',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      padding: '12px 12px 8px', minHeight: 0, overflow: 'hidden',
    }}>
      {art({ height: '100%', maxHeight: Math.min(230, body.w - 24) })}
    </div>
    {info}
    {progress}
    <MediaTransportRow playback={playback} />
    {extras}
  </>;

  return (
    <div ref={bodyRef} style={{ ...fill, position: 'relative', isolation: 'isolate' }}>
      {/* Faint enough that muted text stays readable over a white cover. */}
      <ArtBackdrop cover={track.cover} style={{ zIndex: -1, mixBlendMode: 'normal', opacity: 0.16 }} />
      {layout.kind === 'row' && <>
        <div style={{ flex: 1, minHeight: 0, display: 'flex', alignItems: 'center', gap: 12, padding: '6px var(--tile-pad) 0' }}>
          {body.w >= 320 && (
            <CoverArt cover={track.cover} style={{ width: 64, height: 64, maxHeight: '100%', borderRadius: 8, flexShrink: 0 }} />
          )}
          <div style={{ flex: 1, minWidth: 0 }}>
            <TrackText song={song}>
              <div title={track.title} style={{ fontSize: 14, fontWeight: 700, color: '#fff', ...ellipsis }}>{track.title}</div>
              <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.7)', ...ellipsis }}>{track.artist}</div>
            </TrackText>
          </div>
          <MediaTransportRow playback={playback} bare />
        </div>
        {progress}
        {extras}
      </>}
      {layout.kind === 'stacked' && column}
      {layout.kind === 'wide' && (
        <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
          {lyricsBeside ? <>
            <div style={{ width: '42%', maxWidth: 380, display: 'flex', flexDirection: 'column', minHeight: 0 }}>{column}</div>
            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', borderLeft: '1px solid var(--hairline, rgba(255,255,255,0.06))' }}>
              <SpotifyLyricsView accent={accent} track={track} playback={playback} />
            </div>
          </> : <>
            <div style={{ flex: '0 1 auto', maxWidth: '50%', padding: 'var(--tile-pad)', display: 'flex', alignItems: 'center' }}>
              {art({ width: Math.min(body.h - 32, body.w * 0.5 - 32) })}
            </div>
            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
              {info}
              {progress}
              <MediaTransportRow playback={playback} />
              {extras}
            </div>
          </>}
        </div>
      )}
    </div>
  );
}

function SpotifyUpNextView({ accent }: { accent: string }) {
  const { state, connect, cancelConnect, disconnect, getStoredClientId, play, queueAdd, search, skipToQueued } = useSpotify();
  const [draftId, setDraftId] = useState('');
  const [showHelp, setShowHelp] = useState(false);

  useEffect(() => {
    getStoredClientId().then((id) => { if (id) setDraftId(id); });
  }, []);

  if (!state.connected) {
    const idCheck = checkSpotifyClientId(draftId);
    const canSubmit = idCheck.ok && !state.connecting;
    const submit = () => {
      if (canSubmit) connect(draftId.trim()).catch((err) => console.error('spotify connect failed', err));
    };
    return (
      <div style={{ flex: 1, padding: 14, display: 'flex', flexDirection: 'column', gap: 10, overflow: 'auto' }}>
        <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.85)', lineHeight: 1.5 }}>
          Connect Spotify to see your queue, search for songs and set the volume. Playback only changes when you press something here.
        </div>
        <input
          value={draftId}
          onChange={(e) => setDraftId(e.target.value)}
          placeholder="Spotify Client ID"
          spellCheck={false}
          style={{
            background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.08)',
            borderRadius: 6, color: '#fff', padding: '7px 10px', fontSize: 12,
            fontFamily: '"JetBrains Mono", ui-monospace, monospace',
          }}
          onKeyDown={(e) => { if (e.key === 'Enter') submit(); }}
        />
        {draftId.trim() !== '' && idCheck.problem && (
          <span style={{ fontSize: 11, color: '#fca5a5', lineHeight: 1.45 }}>{idCheck.problem}</span>
        )}
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            onClick={submit}
            disabled={!canSubmit}
            style={{
              flex: 1, padding: '8px 12px', fontSize: 12, fontWeight: 700,
              background: canSubmit ? accent : 'rgba(255,255,255,0.06)',
              color: canSubmit ? '#000' : 'var(--text-disabled)',
              border: 'none', borderRadius: 6,
              cursor: canSubmit ? 'pointer' : 'not-allowed',
            }}
          >{state.connecting ? 'Authorizing…' : 'Connect Spotify'}</button>
          {state.connecting && (
            <button
              onClick={() => void cancelConnect()}
              style={{
                padding: '8px 12px', fontSize: 11, fontWeight: 600,
                background: 'rgba(239,68,68,0.1)', color: '#fca5a5',
                border: '1px solid rgba(239,68,68,0.3)', borderRadius: 6, cursor: 'pointer',
              }}
            >Cancel</button>
          )}
        </div>
        {state.connecting && (
          <div style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.4 }}>
            Waiting for the browser. Finish authorizing there, or Cancel to try a different ID.
          </div>
        )}
        {state.error && (
          <div style={{ fontSize: 11, color: '#fca5a5', padding: 8, borderRadius: 6, background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.25)' }}>
            {state.error}
          </div>
        )}
        <button onClick={() => setShowHelp((v) => !v)} style={{
          fontSize: 11, color: 'rgba(255,255,255,0.55)', background: 'transparent',
          border: 'none', padding: '4px 0', textAlign: 'left', cursor: 'pointer',
        }}>{showHelp ? 'Hide setup help' : 'How do I get a Client ID?'}</button>
        {showHelp && (
          <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.7)', lineHeight: 1.5, padding: 10, borderRadius: 6, background: 'rgba(255,255,255,0.02)', border: '1px solid rgba(255,255,255,0.06)' }}>
            <ol style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 4 }}>
              <li>Go to <span style={{ color: accent, fontFamily: '"JetBrains Mono", ui-monospace, monospace' }}>developer.spotify.com/dashboard</span></li>
              <li>Create an app. Add <span style={{ color: accent, fontFamily: '"JetBrains Mono", ui-monospace, monospace' }}>http://127.0.0.1:14202/callback</span> as a Redirect URI. Spotify deprecated <code>localhost</code> — must be the literal IP.</li>
              <li>Copy the Client ID, paste it above.</li>
              <li>Click Connect — the browser opens, click Authorize.</li>
            </ol>
          </div>
        )}
      </div>
    );
  }

  // Offline or told to slow down: what is shown may be out of date.
  const staleNote = state.error && !state.needs_reauth ? (
    <div role="status" style={{ margin: '6px 12px 0', fontSize: 11, lineHeight: 1.45, color: 'var(--text-muted)' }}>
      {state.error}
    </div>
  ) : null;

  const reauthBanner = state.needs_reauth ? (
    <div style={{
      margin: '6px 10px 0',
      padding: '6px 10px',
      borderRadius: 6,
      background: 'rgba(245, 158, 11, 0.10)',
      border: '1px solid rgba(245, 158, 11, 0.35)',
      color: '#fbbf24',
      fontSize: 11,
      lineHeight: 1.45,
    }}>
      {state.error ?? 'Reconnect to enable playback control (volume).'}
      <button
        onClick={() => disconnect()}
        style={{
          marginLeft: 8,
          background: 'transparent',
          border: '1px solid rgba(245, 158, 11, 0.55)',
          color: '#fbbf24',
          fontSize: 11,
          padding: '2px 8px',
          borderRadius: 4,
          cursor: 'pointer',
          fontFamily: '"JetBrains Mono", ui-monospace, monospace',
        }}
      >sign out</button>
    </div>
  ) : null;

  if (state.premium_required) {
    return (
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
        <SpotifyConnectionHeader onDisconnect={() => disconnect()} />
        {reauthBanner}{staleNote}
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 18, textAlign: 'center', color: 'rgba(255,255,255,0.55)', fontSize: 11, lineHeight: 1.55 }}>
          <div>
            <div style={{ fontSize: 13, fontWeight: 600, color: '#fff', marginBottom: 6 }}>Premium required</div>
            <div>Spotify Web API requires Premium to read the queue. Free accounts don't expose it.</div>
          </div>
        </div>
      </div>
    );
  }

  if (state.queue.length === 0) {
    return (
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
        <SpotifyConnectionHeader onDisconnect={() => disconnect()} />
        {reauthBanner}{staleNote}
        {/* An empty queue is exactly when you want to pick a song (0.9.4). */}
        <SpotifyPickASong accent={accent} play={play} queueAdd={queueAdd} search={search} />
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)', fontSize: 11 }}>
          Nothing queued — search above to start something.
        </div>
      </div>
    );
  }

  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      <SpotifyConnectionHeader onDisconnect={() => disconnect()} />
      {reauthBanner}{staleNote}
      <SpotifyPickASong accent={accent} play={play} queueAdd={queueAdd} search={search} />
      <div style={{ flex: 1, overflowY: 'auto', padding: '4px 8px 10px' }}>
        {state.queue.map((q, i) => (
          // skipToQueued, NOT play (0.9.12): play() replaces the whole
          // context with one track, which collapsed the queue to the tapped
          // song. Skip-to preserves everything after it. Search rows keep
          // play() — starting a fresh track is what they mean.
          <UpNextRow key={(q.id || q.title) + ':' + i} track={q} accent={accent}
            onPlay={q.id ? () => skipToQueued(`spotify:track:${q.id}`, i) : undefined} />
        ))}
      </div>
    </div>
  );
}

/** Pick a song (0.9.4): search-and-play, plus the shared inline error strip
 *  for every playback action (tapping queue rows routes errors here too via
 *  the play/queueAdd wrappers). Spotify-only by construction — this view
 *  only renders for the Spotify source. Playing/queueing needs Premium; the
 *  server-classified reason (Premium, no active device, reconnect) surfaces
 *  right here instead of being swallowed. */
function SpotifyPickASong({ accent, play, queueAdd, search }: {
  accent: string;
  play: (uri: string) => Promise<void>;
  queueAdd: (uri: string) => Promise<void>;
  search: (q: string) => Promise<SpotifyTrack[]>;
}) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SpotifyTrack[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const seqRef = useRef(0);

  // Debounced live search; stale responses are dropped by sequence number.
  useEffect(() => {
    const q = query.trim();
    if (!q) { setResults(null); setSearching(false); return; }
    setSearching(true);
    const seq = ++seqRef.current;
    const id = window.setTimeout(() => {
      search(q).then((tracks) => {
        if (seqRef.current !== seq) return;
        setResults(tracks);
        setSearching(false);
      }).catch((e) => {
        if (seqRef.current !== seq) return;
        setActionError(String(e));
        setSearching(false);
      });
    }, 350);
    return () => window.clearTimeout(id);
  }, [query, search]);

  const doPlay = (track: SpotifyTrack) => {
    setActionError(null);
    play(`spotify:track:${track.id}`).catch((e) => setActionError(String(e)));
  };
  const doQueue = (track: SpotifyTrack) => {
    setActionError(null);
    queueAdd(`spotify:track:${track.id}`)
      .then(() => setActionError(null))
      .catch((e) => setActionError(String(e)));
  };

  return (
    <div style={{ flexShrink: 0, padding: '6px 8px 0' }}>
      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Escape') setQuery(''); }}
        placeholder="Search a song to play…"
        spellCheck={false}
        style={{
          width: '100%', padding: '6px 10px', fontSize: 11, borderRadius: 6,
          background: 'rgba(0,0,0,0.3)', color: '#fff',
          border: '1px solid rgba(255,255,255,0.08)', fontFamily: 'inherit',
        }}
      />
      {actionError && (
        <div style={{
          marginTop: 6, fontSize: 11, lineHeight: 1.45, color: '#fca5a5',
          padding: '6px 8px', borderRadius: 5, background: 'rgba(239,68,68,0.08)',
          border: '1px solid rgba(239,68,68,0.25)',
        }}>{actionError}</div>
      )}
      {query.trim() && (
        <div style={{ maxHeight: 180, overflowY: 'auto', marginTop: 4, borderBottom: '1px solid rgba(255,255,255,0.06)', paddingBottom: 4 }}>
          {searching && (
            <div style={{ fontSize: 11, color: 'var(--text-muted)', padding: '6px 6px' }}>Searching…</div>
          )}
          {!searching && results && results.length === 0 && (
            <div style={{ fontSize: 11, color: 'var(--text-muted)', padding: '6px 6px' }}>No matches.</div>
          )}
          {!searching && results?.map((t, i) => (
            <UpNextRow key={(t.id || t.title) + ':' + i} track={t} accent={accent}
              onPlay={t.id ? () => doPlay(t) : undefined}
              onQueue={t.id ? () => doQueue(t) : undefined} />
          ))}
        </div>
      )}
    </div>
  );
}

function SpotifyConnectionHeader({ onDisconnect }: { onDisconnect: () => void }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '4px 10px 0' }}>
      <button onClick={onDisconnect} style={{
        fontSize: 11, color: 'var(--text-muted)',
        background: 'transparent', border: 'none', cursor: 'pointer',
        fontFamily: '"JetBrains Mono", ui-monospace, monospace',
      }}>sign out</button>
    </div>
  );
}

/** One track row. With `onPlay` (0.9.4) the row is tappable — tap starts
 *  that exact track; hover shows the play glyph where the duration was.
 *  `onQueue` adds a small + button (search results only — queue rows are
 *  already in the queue). Rows without callbacks render as before. */
function UpNextRow({ track, accent, onPlay, onQueue }: {
  track: SpotifyTrack; accent: string;
  onPlay?: () => void; onQueue?: () => void;
}) {
  const [hover, setHover] = useState(false);
  const mins = Math.floor(track.duration_ms / 60000);
  const secs = Math.floor((track.duration_ms % 60000) / 1000);
  return (
    <div
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onClick={onPlay}
      title={onPlay ? `Play "${track.title}" now` : undefined}
      style={{
        display: 'flex', gap: 10, alignItems: 'center', padding: '5px 6px', borderRadius: 5,
        cursor: onPlay ? 'pointer' : 'default',
        background: hover && onPlay ? 'rgba(255,255,255,0.05)' : 'transparent',
      }}
    >
      {track.art_url ? (
        <img src={track.art_url} alt="" style={{ width: 32, height: 32, borderRadius: 4, flexShrink: 0, background: 'rgba(255,255,255,0.05)' }} />
      ) : (
        <div style={{ width: 32, height: 32, borderRadius: 4, background: `linear-gradient(135deg, ${accent}66, ${accent}22)`, flexShrink: 0 }} />
      )}
      <div style={{ minWidth: 0, flex: 1 }}>
        <div style={{ fontSize: 11.5, fontWeight: 600, color: '#fff', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{track.title}</div>
        <div style={{ fontSize: 11, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{track.artist}</div>
      </div>
      {onQueue && hover && (
        <button
          onClick={(e) => { e.stopPropagation(); onQueue(); }}
          title="Add to queue"
          aria-label={`Add ${track.title} to queue`}
          style={{
            flexShrink: 0, width: 20, height: 20, borderRadius: 4, cursor: 'pointer',
            background: `${accent}22`, color: accent, border: `1px solid ${accent}44`,
            fontSize: 12, lineHeight: 1, padding: 0,
          }}
        >+</button>
      )}
      <span style={{ fontSize: 11, color: hover && onPlay ? accent : 'var(--text-muted)', fontFamily: '"JetBrains Mono", ui-monospace, monospace', flexShrink: 0 }}>
        {hover && onPlay ? <Icon name="play" size={11} solid /> : `${mins}:${String(secs).padStart(2, '0')}`}
      </span>
    </div>
  );
}

/** A new song's lyrics ease in over the skeleton (keyframes in styles.css). */
const LYRICS_FADE = 'lyrics-in var(--dur-base) var(--ease-out)';

function SpotifyLyricsView({ accent, track, playback }: { accent: string; track: Track | null; playback?: Playback | null }) {
  const lyrics = useLyrics();
  const key = trackKeyOf(track);
  const view = lyricsViewState(lyrics, key);
  const pos = useLivePosition(playback ?? null);
  const timing = useLyricTiming(key, view === 'found' && lyrics.syncedLines.length > 0);
  const idx = currentLineIndex(lyrics.syncedLines, pos + timing.offsetSecs);
  const dots = countIn(lyrics.syncedLines[0]?.tsMs, pos + timing.offsetSecs);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const activeRef = useRef<HTMLDivElement | null>(null);
  // Opened large, the tile is a page of lyrics to read from across the room.
  const box = useTileBox();
  const large = box && box.w >= LARGE_W ? Math.round(Math.min(46, box.w / 26, box.h / 12)) : null;

  // Auto-scroll the active line to ~1/3 from the top of the viewport.
  useEffect(() => {
    const c = containerRef.current;
    const a = activeRef.current;
    if (!c || !a) return;
    const target = a.offsetTop - c.clientHeight / 3;
    c.scrollTo({ top: Math.max(0, target), behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  }, [idx, key, large]);

  if (view !== 'found') {
    return (
      <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
        {view === 'loading' && <TileSkeleton rows={6} />}
        {view === 'idle' && <TileEmpty icon="mic-vocal" line="Play a song to see its lyrics." />}
        {view === 'skipped' && (
          <TileEmpty icon="mic-vocal" line={lyrics.skipped === 'off'
            ? 'Looking up lyrics is turned off. You can turn it on in Settings → Privacy.'
            : 'Lyrics are only looked up for music apps, so titles from browsers and other apps stay on this PC. You can change that in Settings → Privacy.'} />
        )}
        {view === 'none' && <TileEmpty icon="mic-vocal" line="No lyrics found for this track." />}
        {view === 'unavailable' && (
          <TileError line="The lyrics service isn't answering. Trying again shortly." onRetry={retryLyrics} />
        )}
      </div>
    );
  }

  if (lyrics.instrumental) {
    return (
      <div key={key} style={{ animation: LYRICS_FADE, flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'rgba(255,255,255,0.55)', fontSize: 14 }}>
        <Icon name="music" size={13} /> Instrumental
      </div>
    );
  }

  // Synced view
  if (lyrics.syncedLines.length > 0) {
    return (
      <>
      <div ref={containerRef} key={key} style={{
        flex: 1, minHeight: 0, overflowY: 'auto', padding: '14px var(--tile-pad)', animation: LYRICS_FADE, position: 'relative',
        fontFamily: '"JetBrains Mono", ui-monospace, monospace',
        fontSize: 12, lineHeight: 1.7,
        ...(large && { fontSize: large, lineHeight: 1.4, fontFamily: 'inherit', textAlign: 'center' as const, padding: '6% 8% 30%' }),
        scrollBehavior: 'smooth',
      }}>
        {/* Over the padding, so the lines do not move when it goes. */}
        {dots > 0 && <div aria-hidden style={{ position: 'absolute', top: 0, left: 16, color: accent, fontSize: 11, lineHeight: '14px', letterSpacing: 4 }}>{'●'.repeat(dots)}</div>}
        {lyrics.syncedLines.map((line, i) => {
          const active = i === idx;
          return (
            <div
              key={i}
              ref={active ? activeRef : undefined}
              style={{
                color: active ? '#fff' : (i < idx ? 'var(--text-muted)' : 'rgba(255,255,255,0.65)'),
                fontWeight: active ? 700 : 400,
                background: active ? `linear-gradient(90deg, ${accent}22, transparent)` : 'transparent',
                borderLeft: active ? `2px solid ${accent}` : '2px solid transparent',
                padding: '2px 0 2px 8px',
                margin: '1px -8px',
                ...(large && { background: 'transparent', borderLeft: 'none', padding: '0.25em 0', margin: 0, fontWeight: 700, opacity: active ? 1 : 0.55 }),
                transition: 'color var(--dur-fast), background var(--dur-fast)',
              }}
            >
              {line.text || ' ' /* non-breaking space for empty pause lines */}
            </div>
          );
        })}
      </div>
      <LyricTimingControl timing={timing} accent={accent} />
      </>
    );
  }

  // Plain-text fallback
  return (
    <div key={key} style={{
      flex: 1, overflowY: 'auto', padding: '14px var(--tile-pad)', animation: LYRICS_FADE,
      fontFamily: '"JetBrains Mono", ui-monospace, monospace',
      fontSize: 12, lineHeight: 1.7, color: 'rgba(255,255,255,0.7)',
      ...(large && { fontSize: large * 0.7, lineHeight: 1.5, fontFamily: 'inherit', textAlign: 'center' as const, padding: '4% 8%' }),
    }}>
      {lyrics.plainLines.map((line, i) => (
        <div key={i}>{line || ' '}</div>
      ))}
    </div>
  );
}

function SpotifyVolumeRow({ accent, accent2 }: { accent: string; accent2: string }) {
  const { state, setVolume } = useSpotify();

  // Resolve disabled reason in priority order. First match wins.
  let disabled = false;
  let hint: string | null = null;
  let value = 0;
  if (!state.connected) {
    disabled = true;
    hint = 'Connect Spotify (Up next tab)';
  } else if (state.needs_reauth) {
    disabled = true;
    hint = 'Reconnect Spotify for playback control';
  } else if (state.premium_required) {
    disabled = true;
    hint = 'Spotify Premium required';
  } else if (state.volume_percent === null) {
    disabled = true;
    hint = 'Open Spotify on a device';
  } else if (!state.volume_supported) {
    disabled = true;
    hint = "This device doesn't support remote volume";
    value = state.volume_percent / 100;
  } else {
    value = state.volume_percent / 100;
  }

  const onCommit = (v: number) => {
    if (disabled) return;
    setVolume(v * 100).catch((err) => console.error('spotify setVolume failed', err));
  };

  const percentLabel = state.volume_percent !== null
    ? `${state.volume_percent}%`
    : '—';
  const subLine = hint ?? state.device_name ?? '';

  return (
    <div
      title={hint ?? undefined}
      style={{
        padding: '2px var(--tile-pad) 8px',
        flexShrink: 0,
        display: 'flex',
        alignItems: 'center',
        gap: 10,
      }}
    >
      <span style={{
        fontSize: 13,
        color: disabled ? 'var(--text-disabled)' : 'rgba(255,255,255,0.7)',
        flexShrink: 0,
      }} ><Icon name="volume-2" size={15} /></span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{
          display: 'flex', justifyContent: 'space-between',
          fontSize: 11, letterSpacing: '.06em', textTransform: 'uppercase',
          color: 'var(--text-muted)',
          marginBottom: 2, gap: 8,
          fontFamily: '"JetBrains Mono", ui-monospace, monospace',
        }}>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {subLine}
          </span>
          <span style={{ flexShrink: 0, color: 'rgba(255,255,255,0.7)' }}>{percentLabel}</span>
        </div>
        <Slider
          label="Spotify volume"
          value={value}
          disabled={disabled}
          dimmed={false}
          accent={accent}
          accent2={accent2}
          onCommit={onCommit}
          throttleMs={250}
        />
      </div>
    </div>
  );
}

function SpotifyMiniViz({ accent, accent2, spectrumRef }: {
  accent: string;
  accent2: string;
  spectrumRef: MutableRefObject<SpectrumState>;
}) {
  const COUNT = 36;
  const refs = useRef<(HTMLDivElement | null)[]>([]);
  useSpectrumDemand();
  useEffect(() => {
    // Once we've painted the idle floor there's nothing to animate until real
    // audio arrives — skip the 36 DOM writes per frame instead of rewriting
    // the same scaleY(0.08) at 60fps.
    let settled = false;
    const shouldPaint = createMeterGate();
    // Returns false to stop the loop; returning audio wakes it.
    const tick = (): boolean => {
      if (isAppHidden()) return false;
      const sample = spectrumRef.current;
      if (!shouldPaint(performance.now(), sample.live, sample.frameId, getVizMaxFps())) return sample.live || !settled;
      const bands = spectrumRef.current.bands;
      const live = spectrumRef.current.live;
      const level = spectrumRef.current.level;
      if (!live || bands.length === 0) {
        if (!settled) {
          for (let i = 0; i < COUNT; i++) {
            const el = refs.current[i];
            if (el) el.style.transform = 'scaleY(0.08)';
          }
          settled = true;
        }
        return live;
      }
      settled = false;
      for (let i = 0; i < COUNT; i++) {
        // Map across the energetic lower-mid range (same trick as the
        // viz hero waveform — the highest bands are usually silent).
        const t_norm = i / (COUNT - 1);
        const biased = Math.pow(t_norm, 1.4);
        const maxBand = Math.floor(bands.length * 0.7);
        const idx = Math.min(maxBand - 1, Math.floor(biased * maxBand));
        const h = Math.max(0.05, Math.min(1, (bands[idx] ?? 0) * 0.65 + level * 0.35 + 0.05));
        const el = refs.current[i];
        if (el) el.style.transform = `scaleY(${h})`;
      }
      return true;
    };
    return startFrameLoop(tick).stop;
  }, [spectrumRef]);
  return (
    <div style={{
      display: 'flex', alignItems: 'flex-end', gap: 2,
      height: 36, padding: '4px 12px 8px',
      borderTop: '1px solid rgba(255,255,255,0.05)',
      flexShrink: 0,
    }}>
      {Array.from({ length: COUNT }).map((_, i) => (
        <div key={i} ref={(el) => { refs.current[i] = el; }} style={{
          flex: 1, height: '100%', transformOrigin: 'bottom',
          background: `linear-gradient(180deg, ${accent} 0%, ${accent2} 100%)`,
          borderRadius: '1px 1px 0 0',
          opacity: 0.85,
          filter: `drop-shadow(0 0 4px ${accent}55)`,
          transform: 'scaleY(0.05)',
          transition: 'background var(--dur-slow), opacity var(--dur-slow)',
        }} />
      ))}
    </div>
  );
}

// ── Notes ────────────────────────────────────────────────────────────────────
export function NotesTile({
  density, accent, todos, setTodos,
}: {
  density: Density;
  accent: string;
  todos: Todo[];
  setTodos: (next: Todo[]) => void;
}) {
  const hideText = useStreamerHides('notes');
  const [draft, setDraft] = useState('');
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  /** Row whose due-time editor is open (0.9.8). */
  const [dueEditId, setDueEditId] = useState<string | null>(null);
  // A 30s clock drives urgency colors and the written-at fineprint. The
  // reminder itself is state/useReminders.ts, which runs without this tile.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  // First-entered on top (0.9.13 — supersedes 0.9.8's newest-on-top reading
  // of the same thread), manual drag order once dragged, done sunk.
  const sorted = sortTodos(todos);
  const undoneCount = todos.filter((t) => !t.done).length;
  /** Drag-to-reorder (0.9.13): id being dragged + id currently hovered. */
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  /** What the last delete or clear took away, while its Undo row is up. */
  const [undo, setUndo] = useState<{ removed: Todo[]; at: number } | null>(null);
  const [listFull, setListFull] = useState(false);
  useEffect(() => {
    if (!undo) return;
    const id = setTimeout(() => setUndo(null), 6_000);
    return () => clearTimeout(id);
  }, [undo]);

  const addTodo = () => {
    const text = draft.trim();
    if (!text) return;
    const id = (typeof crypto !== 'undefined' && crypto.randomUUID)
      ? crypto.randomUUID() : `t_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const next = appendTodo(todos, { id, text, done: false, createdAt: Date.now() });
    // Every slot is an open todo: keep the draft and say so, drop nothing.
    setListFull(!next);
    if (!next) return;
    setTodos(next);
    setDraft('');
  };

  const toggleTodo = (id: string) => {
    setListFull(false);
    setTodos(todos.map((t) => (t.id === id ? { ...t, done: !t.done } : t)));
  };

  const removeTodos = (gone: (t: Todo) => boolean) => {
    setUndo({ removed: todos.filter(gone), at: Date.now() });
    setListFull(false);
    setTodos(todos.filter((t) => !gone(t)));
  };

  return (
    <HFTile
      title="Todos"
      density={density}
      headRight={
        <span style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: '"JetBrains Mono", ui-monospace, monospace' }}>
          {undoneCount < todos.length && (
            <button
              onClick={() => removeTodos((t) => t.done)}
              title="Remove every completed todo"
              style={{
                background: 'transparent', border: 'none', cursor: 'pointer', padding: 0, marginRight: 8,
                color: 'inherit', font: 'inherit', textDecoration: 'underline',
              }}
            >clear completed</button>
          )}
          {undoneCount} / {todos.length}
        </span>
      }
      style={{ height: '100%' }}
    >
      <div style={{
        position: 'absolute', inset: 0, fontSize: 11,
        color: 'rgba(255,255,255,0.85)', lineHeight: 1.5,
        fontFamily: '"JetBrains Mono", ui-monospace, monospace',
        display: 'flex', flexDirection: 'column', gap: 2,
      }}>
        {todos.length === 0 && (
          <div style={{ color: 'var(--text-muted)' }}>No todos yet — type below to add.</div>
        )}
        <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 2 }}>
          {sorted.map((todo) => (
            <div
              key={todo.id}
              data-todo-id={todo.id}
              onMouseEnter={() => setHoveredId(todo.id)}
              onMouseLeave={() => setHoveredId(null)}
              onPointerMove={() => { if (dragId && dragId !== todo.id && !todo.done) setOverId(todo.id); }}
              style={{
                display: 'flex', alignItems: 'center', gap: 6,
                padding: '2px 4px', borderRadius: 3,
                background: dragId === todo.id ? 'rgba(255,255,255,0.09)'
                  : overId === todo.id && dragId ? 'rgba(255,255,255,0.06)'
                  : hoveredId === todo.id ? 'rgba(255,255,255,0.04)' : 'transparent',
                borderTop: overId === todo.id && dragId ? `1px solid ${accent}` : '1px solid transparent',
                opacity: dragId === todo.id ? 0.6 : 1,
              }}
            >
              {!todo.done && (
                <span
                  title="Drag to reorder"
                  onPointerDown={(e) => {
                    e.preventDefault();
                    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
                    setDragId(todo.id);
                    setOverId(null);
                    const onUp = () => {
                      // Read the latest hover target from state via the
                      // functional set below — pointer capture keeps move
                      // events flowing to the handle, so onPointerMove on
                      // rows won't fire; track by elementFromPoint instead.
                      window.removeEventListener('pointerup', onUp);
                    };
                    window.addEventListener('pointerup', onUp);
                  }}
                  onPointerMove={(e) => {
                    if (dragId !== todo.id) return;
                    const el = document.elementFromPoint(e.clientX, e.clientY);
                    const row = el?.closest?.('[data-todo-id]') as HTMLElement | null;
                    const id = row?.dataset.todoId ?? null;
                    if (id && id !== todo.id) setOverId(id);
                  }}
                  onPointerUp={() => {
                    if (dragId === todo.id && overId && overId !== todo.id) {
                      setTodos(reorderTodos(todos, todo.id, overId));
                    }
                    setDragId(null);
                    setOverId(null);
                  }}
                  style={{
                    cursor: 'grab', color: 'var(--text-muted)', fontSize: 11,
                    flexShrink: 0, touchAction: 'none', userSelect: 'none',
                    width: 10, textAlign: 'center',
                  }}
                >⠿</span>
              )}
              <button
                onClick={() => toggleTodo(todo.id)}
                style={{
                  width: 13, height: 13, padding: 0, flexShrink: 0,
                  border: `1px solid ${todo.done ? accent : 'rgba(255,255,255,0.4)'}`,
                  background: todo.done ? accent : 'transparent',
                  borderRadius: 3, cursor: 'pointer',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  fontSize: 11, color: '#000', fontWeight: 700, lineHeight: 1,
                }}
                aria-label={todo.done ? 'Mark not done' : 'Mark done'}
              >
                {todo.done && <Icon name="check" size={9} />}
              </button>
              <span
                title={hideText ? undefined : todo.text}
                style={{
                  flex: 1, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis',
                  textDecoration: todo.done ? 'line-through' : 'none',
                  color: todo.done ? 'var(--text-muted)' : 'rgba(255,255,255,0.85)',
                }}
              >{hideText ? <Redacted /> : todo.text}</span>
              {(() => {
                const urgency = todoUrgency(todo, now);
                if (todo.dueAt == null || todo.done) return null;
                return (
                  <span style={{
                    fontSize: 11, flexShrink: 0, lineHeight: 1,
                    color: urgency === 'overdue' ? '#f87171' : urgency === 'upcoming' ? '#fbbf24' : 'var(--text-muted)',
                    fontWeight: urgency === 'none' ? 400 : 700,
                  }}>{fmtDue(todo.dueAt, now)}</span>
                );
              })()}
              {/* the written-at fineprint — deliberately faint */}
              <span style={{
                fontSize: 11, color: 'var(--text-muted)', flexShrink: 0, lineHeight: 1,
              }}>{fmtWhen(todo.createdAt, now)}</span>
              {hoveredId === todo.id && (
                <>
                  <button
                    onClick={() => setDueEditId(dueEditId === todo.id ? null : todo.id)}
                    title={todo.dueAt != null ? 'Change or clear reminder' : 'Set a reminder'}
                    style={{
                      background: 'transparent', border: 'none', cursor: 'pointer',
                      color: todo.dueAt != null ? accent : 'var(--text-muted)',
                      fontSize: 11, padding: '0 2px', lineHeight: 1,
                    }}
                    aria-label="Set reminder"
                  ><Icon name="alarm-clock" size={12} /></button>
                  <button
                    onClick={() => removeTodos((t) => t.id === todo.id)}
                    style={{
                      background: 'transparent', border: 'none', cursor: 'pointer',
                      color: 'var(--text-muted)', fontSize: 12, padding: '0 2px', lineHeight: 1,
                    }}
                    aria-label="Delete todo"
                  >×</button>
                </>
              )}
            </div>
          ))}
          {dueEditId != null && (() => {
            const target = todos.find((t) => t.id === dueEditId);
            if (!target) return null;
            const toLocal = (ms: number) => {
              const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000);
              return d.toISOString().slice(0, 16);
            };
            return (
              <div style={{
                display: 'flex', alignItems: 'center', gap: 6, padding: '4px 6px',
                background: 'rgba(255,255,255,0.04)', borderRadius: 4, flexShrink: 0,
              }}>
                <input
                  type="datetime-local"
                  value={target.dueAt != null ? toLocal(target.dueAt) : ''}
                  onChange={(e) => {
                    const ms = e.target.value ? new Date(e.target.value).getTime() : NaN;
                    if (isFinite(ms)) setTodos(setDue(todos, dueEditId, ms));
                  }}
                  style={{
                    flex: 1, fontSize: 11, padding: '2px 4px', borderRadius: 3,
                    background: 'rgba(255,255,255,0.06)', color: '#fff',
                    border: '1px solid rgba(255,255,255,0.12)', fontFamily: 'inherit',
                    colorScheme: 'dark',
                  }}
                />
                {target.dueAt != null && (
                  <button
                    onClick={() => { setTodos(setDue(todos, dueEditId, null)); setDueEditId(null); }}
                    style={{
                      background: 'transparent', border: 'none', cursor: 'pointer',
                      color: 'rgba(255,255,255,0.55)', fontSize: 11, lineHeight: 1,
                    }}
                  >clear</button>
                )}
                <button
                  onClick={() => setDueEditId(null)}
                  style={{
                    background: 'transparent', border: 'none', cursor: 'pointer',
                    color: accent, fontSize: 11, fontWeight: 600, lineHeight: 1,
                  }}
                >done</button>
              </div>
            );
          })()}
        </div>
        {undo && (
          <div role="status" style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 4px 0', flexShrink: 0, color: 'rgba(255,255,255,0.6)' }}>
            <span style={{ flex: 1, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>
              {undo.removed.length === 1 ? (hideText ? 'Deleted 1 todo' : `Deleted “${undo.removed[0]!.text}”`) : `Cleared ${undo.removed.length} completed`}
            </span>
            <button
              onClick={() => { setTodos(restoreTodos(todos, undo.removed)); setUndo(null); }}
              style={{
                background: 'transparent', border: 'none', cursor: 'pointer', padding: 0,
                color: accent, font: 'inherit', fontWeight: 700,
              }}
            >Undo</button>
          </div>
        )}
        {listFull && (
          <div role="alert" style={{ padding: '4px 4px 0', flexShrink: 0, color: '#fbbf24' }}>
            List is full: complete or clear some first
          </div>
        )}
        <div className="focus-row" style={{
          display: 'flex', alignItems: 'center', gap: 6, paddingTop: 6,
          borderTop: '1px solid rgba(255,255,255,0.06)', marginTop: 4, flexShrink: 0,
        }}>
          <span style={{ color: accent, width: 13, textAlign: 'center', flexShrink: 0 }}>+</span>
          <input
            type="text"
            value={hideText ? '' : draft}
            readOnly={hideText}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (hideText) return;
              if (e.key === 'Enter') { e.preventDefault(); addTodo(); }
              else if (e.key === 'Escape') { e.preventDefault(); setDraft(''); }
            }}
            placeholder={hideText ? 'Turn off streamer mode to add a todo' : 'Add a todo…'}
            style={{
              flex: 1, background: 'transparent', border: 'none', outline: 'none',
              color: '#fff', fontFamily: 'inherit', fontSize: 11,
            }}
          />
        </div>
      </div>
    </HFTile>
  );
}

// ── Sysmon ───────────────────────────────────────────────────────────────────
const MONO = '"JetBrains Mono", ui-monospace, monospace';

/** A reading that counts to its next value when it jumps, over about 300 ms.
 *  Written to the element directly, so the tile renders once per sample. */
function LiveNumber({ text }: { text: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const shown = useRef(text);
  useLayoutEffect(() => {
    const from = shown.current;
    shown.current = text;
    if (!ref.current) return;
    const animate = !isAppHidden() && !prefersReducedMotion();
    return countTo(ref.current, from, text, animate);
  }, [text]);
  return <span ref={ref}>{text}</span>;
}

interface Metric {
  id: SysmonMetric;
  name: string;
  value: string;
  sub: string;
  data: number[];
  color: string;
  /** 0..1, or null for the network, which has no ceiling to be near. */
  load: number | null;
  /** (0.9.2) Big and beside the value: at the bottom it was easy to miss.
   *  Absent reading → nothing, never "0°". */
  temp: TempDisplay | null;
}

/** The metric's name, and the way to and from its large view. */
function MetricName({ m, focused, onFocus }: { m: Metric; focused?: boolean; onFocus: (id: SysmonMetric) => void }) {
  return (
    <button
      onClick={(e) => { e.stopPropagation(); onFocus(m.id); }}
      aria-pressed={!!focused}
      title={focused ? 'Show everything' : `Show only ${m.name}`}
      style={{
        background: 'none', border: 'none', padding: 0, cursor: 'pointer', flexShrink: 0,
        fontSize: 11, color: 'var(--text-muted)', letterSpacing: '.08em', fontFamily: MONO,
      }}
    >{m.name}{focused ? ' ×' : ''}</button>
  );
}

const eased = 'color var(--dur-slow), stroke var(--dur-slow)';

function MetricCell({ m, variant, tight, onFocus }: {
  m: Metric;
  /** row: a slice of a short, wide tile. card: a small box. panel: a large
   *  box with a scale on its chart. */
  variant: 'row' | 'card' | 'panel';
  /** Short of room: smaller numbers in a row, no scale on a panel's chart. */
  tight: boolean;
  onFocus: (id: SysmonMetric) => void;
}) {
  const warn = m.load === null ? null : loadColor(m.load);
  const row = variant === 'row';
  return (
    <div
      // In edit mode a click only selects the tile.
      onClick={(e) => { if (!e.currentTarget.closest('[data-tile-editing]')) onFocus(m.id); }}
      style={{
        flex: 1, minWidth: 0, minHeight: 0, overflow: 'hidden', cursor: 'pointer',
        display: 'flex', flexDirection: 'column', gap: row ? 6 : 4,
        ...(row
          ? null
          : { padding: variant === 'panel' ? '10px 12px' : 10, borderRadius: 10, background: 'rgba(255,255,255,0.03)' }),
      }}
    >
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: row ? 'flex-start' : 'space-between', gap: row ? 6 : 8, minHeight: row ? undefined : 18, whiteSpace: 'nowrap' }}>
        <MetricName m={m} onFocus={onFocus} />
        {row && <span style={{ fontSize: tight ? 14 : 18, fontWeight: 700, color: warn ?? '#fff', transition: eased, fontFamily: MONO, lineHeight: 1 }}><LiveNumber text={m.value} /></span>}
        {!row && m.temp && <span style={{ fontSize: 13, fontWeight: 700, color: m.temp.color, transition: eased, fontFamily: MONO }}>{m.temp.text}</span>}
      </div>
      {row
        ? m.temp && <div style={{ fontSize: 15, fontWeight: 700, color: m.temp.color, transition: eased, fontFamily: MONO, lineHeight: 1 }}>{m.temp.text}</div>
        : <div style={{ fontSize: variant === 'panel' ? 28 : 22, fontWeight: 700, color: warn ?? '#fff', transition: eased, fontFamily: MONO, lineHeight: 1.05, flexShrink: 0, ...ellipsis }}><LiveNumber text={m.value} /></div>}
      <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
        <MetricChart m={m} color={warn ?? m.color} scale={variant === 'panel' && !tight} />
      </div>
      <div style={{ fontSize: 11, color: 'var(--text-muted)', flexShrink: 0, ...ellipsis }}>{m.sub}</div>
    </div>
  );
}

function MetricChart({ m, color, scale }: { m: Metric; color: string; scale: boolean }) {
  const mark: React.CSSProperties = { position: 'absolute', fontSize: 11, lineHeight: 1, color: 'var(--text-muted)', fontFamily: MONO };
  return (
    <div style={{ position: 'absolute', inset: 0 }}>
      {scale && [0, 50, 100].map((y) => (
        <div key={y} style={{ position: 'absolute', left: 0, right: 0, top: `${y}%`, height: 1, background: 'rgba(255,255,255,0.06)' }} />
      ))}
      <Sparkline data={m.data} color={color} height="100%" />
      {scale && m.load !== null && <span style={{ ...mark, right: 0, top: 3 }}>100%</span>}
      {scale && <span style={{ ...mark, left: 0, bottom: 3 }}>1 min ago</span>}
    </div>
  );
}

/** One metric with the whole tile to itself. */
function MetricFocus({ m, w, h, pinned, onFocus }: {
  m: Metric; w: number; h: number; pinned: boolean; onFocus: (id: SysmonMetric) => void;
}) {
  const color = (m.load === null ? null : loadColor(m.load)) ?? m.color;
  const size = Math.max(40, Math.min(h, w * 0.48, 180));
  const r = size / 2 - 5;
  const length = 2 * Math.PI * r;
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12, width: '100%', height: '100%' }}>
      {m.load !== null && (
        <div style={{ position: 'relative', width: size, height: size, flexShrink: 0 }}>
          <svg width={size} height={size} aria-hidden style={{ display: 'block', transform: 'rotate(-90deg)' }}>
            <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth={7} />
            <circle
              cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={7} strokeLinecap="round"
              strokeDasharray={`${Math.max(0.01, Math.min(1, m.load)) * length} ${length}`} style={{ transition: eased }}
            />
          </svg>
          <div style={{
            position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontSize: size * 0.25, fontWeight: 700, color: '#fff', fontFamily: MONO, letterSpacing: '-0.04em',
          }}><LiveNumber text={m.value} /></div>
        </div>
      )}
      <div style={{ flex: 1, minWidth: 0, height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'flex-start', gap: 5 }}>
        <MetricName m={m} focused={pinned} onFocus={onFocus} />
        {m.load === null && <div style={{ fontSize: 24, fontWeight: 700, color: '#fff', fontFamily: MONO, lineHeight: 1, maxWidth: '100%', ...ellipsis }}>{m.value}</div>}
        {m.temp && <div style={{ fontSize: 17, fontWeight: 700, color: m.temp.color, transition: eased, fontFamily: MONO, lineHeight: 1 }}>{m.temp.text}</div>}
        <div title={m.sub} style={{ fontSize: 11, color: 'var(--text-muted)', maxWidth: '100%', ...ellipsis }}>{m.sub}</div>
        {w >= 260 && h >= 80 && (
          <div style={{ flex: 1, alignSelf: 'stretch', minHeight: 0, position: 'relative' }}>
            <MetricChart m={m} color={color} scale={h >= 150} />
          </div>
        )}
      </div>
    </div>
  );
}

/** The four busiest processes; Rust sends them busiest first. */
function TopProcesses({ top, accent }: { top: { name: string; cpu: number }[]; accent: string }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
      <div style={{ fontSize: 11, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>Top processes</div>
      {top.length === 0 && <div style={{ fontSize: 11, fontFamily: MONO, color: 'var(--text-muted)' }}>—</div>}
      {top.slice(0, 4).map((p, i) => (
        <div key={i} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 11, fontFamily: MONO, color: i === 0 ? accent : 'rgba(255,255,255,0.7)' }}>
          <span style={ellipsis}>{p.name}</span><span>{p.cpu.toFixed(1)}%</span>
        </div>
      ))}
    </div>
  );
}

function SysMonTileImpl({ density, accent, accent2, tempUnit }: { density: Density; accent: string; accent2: string; tempUnit: TempUnit }) {
  // Subscribes itself so the 1Hz sample stream re-renders only this tile,
  // not the App root that used to own the subscription.
  const { latest, cpu, ram, gpu, net } = useSysmon();
  const [bodyRef, { w, h }] = useElementSize();
  /** The metric the user chose to look at alone. */
  const [chosen, setChosen] = useState<SysmonMetric | null>(null);
  const busiest = useRef<SysmonMetric>('cpu');
  busiest.current = busiestMetric(latest, busiest.current);

  const noGpu = whyMissing(useCapabilities(), 'gpu');
  const metrics: Metric[] = [
    { id: 'cpu', name: 'CPU', value: latest.cpu_pct_text, sub: latest.cpu_sub, data: cpu, color: accent, load: latest.cpu, temp: tempDisplayFor(latest.temps, 'CPU', tempUnit) },
    { id: 'ram', name: 'RAM', value: latest.ram_text, sub: latest.ram_sub, data: ram, color: accent2, load: latest.ram, temp: null },
    ...(noGpu ? [] : [{ id: 'gpu' as const, name: 'GPU', value: latest.gpu_pct_text, sub: latest.gpu_sub, data: gpu, color: '#facc15', load: latest.gpu, temp: tempDisplayFor(latest.temps, 'GPU', tempUnit) }]),
    { id: 'net', name: 'NET', value: latest.net_text, sub: latest.net_sub, data: net, color: '#22c55e', load: null, temp: null },
  ];
  const onFocus = (id: SysmonMetric) => setChosen((now) => (now === id ? null : id));
  const layout = chosen ? 'focus' : sysmonLayout(w, h);
  // The parts without a cell of their own (board, drives), where there is room.
  const tempChips = tempsToChips(stripReadings(latest.temps), tempUnit);
  const showChips = tempChips.length > 0 && layout !== 'focus' && h >= (layout === 'grid' ? 290 : 90);
  const watts = formatWatts(latest.power_watts);
  const cells = (variant: 'row' | 'card' | 'panel') => metrics.map((m) => <MetricCell key={m.id} m={m} variant={variant} tight={variant === 'row' ? w < 420 : h < 330} onFocus={onFocus} />);
  const pairs: React.CSSProperties = {
    flex: 1, minWidth: 0, minHeight: 0, display: 'grid', gap: 8,
    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gridTemplateRows: 'repeat(2, minmax(0, 1fr))',
  };

  return (
    <HFTile
      title="System · live" density={density}
      headRight={watts ? (
        <span
          title="Total draw: CPU package + GPU board power (LibreHardwareMonitor; GPU-only when NVML is the sole source)"
          style={{ fontSize: 11, fontWeight: 700, color: 'rgba(255,255,255,0.88)', fontFamily: MONO, whiteSpace: 'nowrap' }}
        ><Icon name="zap" size={12} /> {watts}</span>
      ) : undefined}
      style={{ height: '100%' }}
    >
      <div ref={bodyRef} style={{ display: 'flex', flexDirection: 'column', gap: 8, height: '100%', minHeight: 0 }}>
        {layout === 'focus' && (
          <MetricFocus m={metrics.find((m) => m.id === (chosen ?? busiest.current))!} w={w} h={h} pinned={!!chosen} onFocus={onFocus} />
        )}
        {layout === 'row' && (
          <div style={{ display: 'flex', flex: 1, minHeight: 0, gap: 12 }}>
            {cells('row')}
            {w >= 560 && <div style={{ flex: 1.1, minWidth: 0, display: 'flex', flexDirection: 'column', justifyContent: 'center' }}><TopProcesses top={latest.top} accent={accent} /></div>}
          </div>
        )}
        {layout === 'grid' && <>
          <div style={{ ...pairs, maxHeight: 340 }}>{cells('card')}</div>
          {h >= 380 && latest.top.length > 0 && <TopProcesses top={latest.top} accent={accent} />}
        </>}
        {layout === 'panels' && (
          <div style={{ flex: 1, minHeight: 0, display: 'flex', gap: 14 }}>
            <div style={pairs}>{cells('panel')}</div>
            {w >= 620 && <div style={{ width: 190, flexShrink: 0, paddingTop: 10 }}><TopProcesses top={latest.top} accent={accent} /></div>}
          </div>
        )}
        {showChips && (
          <div title={tempsTooltip(tempChips)} style={{ flexShrink: 0, fontSize: 11, fontFamily: MONO, ...ellipsis }}>
            {tempChips.map((c, i) => (
              <span key={c.label} style={{ color: c.color }}>
                {i > 0 && <span style={{ color: 'var(--text-muted)', margin: '0 6px' }}>·</span>}
                {c.text}
              </span>
            ))}
          </div>
        )}
      </div>
    </HFTile>
  );
}

/** Memoised (0.7.3 P2): App re-renders on any tweak change, and this tile's
 *  props are primitives or stable identities, so it can bail out. */
export const SysMonTile = React.memo(SysMonTileImpl);
