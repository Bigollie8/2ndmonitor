import { DataHealthPanel } from './DataHealthPanel';
import { UpdateCheckRow } from './UpdateCheckRow';
import React, { createContext, useCallback, useContext, useEffect, useId, useState } from 'react';
import type { ReactNode } from 'react';
import type { VizMode, AccentTheme, Density, WeatherLocation } from '../types';
import type { AudioSource } from '../state/audioSource';
import type { ClockFormatSetting } from '../state/dateTime';
import type { TempUnitSetting, WindUnitSetting } from '../state/units';
import type { GameMode } from '../state/powerMode';
import { describeCaptureProblem, effectiveSensitivity, isAudioAccessProblem, sourceKey } from '../state/audioSource';
import { AudioSourcePicker } from './AudioSourcePicker';
import { useAudioSource } from '../state/useAudioSource';
import type { AudioSourceState, SourceOption } from '../state/useAudioSource';
import { isPlaceholderLocation, type GeocodeResult } from '../state/weatherLocation';
import { redactLocation, REDACTED_TEXT } from '../state/streamer';
import { ACCENT_PALETTES } from '../data';
import { SURFACE_THEMES, resolveSurfaceTheme, type SurfaceThemeId } from '../state/appTheme';
import { resolveMotionSetting, type MotionSetting } from '../state/motion';
import { useVizStyles } from './useVizStyles';
import { FLASH_WARNING, REDUCE_FLASHING_HINT } from './FlashNotice';
import { type Bookmark } from './browser-player';
import { isTauri, useDiscord, useSpotify } from '../state/tauri';
import { forgetSongDelays } from '../state/lyricsTiming';
import { DataSourcesList } from './DataCredit';
import { useSecret } from '../state/secrets';
import { getStoredUrl } from '../state/homeAssistant';
import { searchSettings } from '../state/settingsSearch';
import { IS_MAC, shortcutLabel } from '../state/platform';
import { useCapabilities, whyMissing } from '../state/capabilities';
import {
  DEFAULT_URL, DEFAULT_PUBKEYS, cfgUrl, cfgPubkeys, isDefaultServer, saveServer,
} from '../state/marketplaceConfig';
import { PresetCloudSync } from './PresetCloudSync';
import { PhonePanel } from './PhonePanel';
import { NetworkServicesList } from './NetworkServicesList';
import { LicenceNotices } from './LicenceNotices';
import { isPhone } from '../phone/env';
import { ModalPanel } from './ModalPanel';
import { DisplayPicker } from './DisplayPicker';
import { GlobalHotkeysEditor, type GlobalHotkeySettings } from './GlobalHotkeysEditor';
import { openProblemReport } from '../state/problemReport';
import { useCanvas } from '../state/layout';
import { UI_SCALE_MIN, holdSettingsScale, maxUiScale, unzoomedWindow } from '../state/uiScale';
import { Icon } from './Icon';
import type { IconName } from './iconPaths';

const MONO = '"JetBrains Mono", ui-monospace, monospace';
const HAIRLINE = '1px solid var(--hairline, rgba(255,255,255,0.05))';

// Shared by MarketplaceServerEditor and MarketplaceAccountEditor — both are
// label-above-input stacked fields inside the Marketplace pane.
const fieldInputStyle: React.CSSProperties = {
  width: '100%', fontSize: 11.5, padding: '6px 9px', marginTop: 3,
  background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.08)',
  borderRadius: 6, color: '#fff', boxSizing: 'border-box',
};
const fieldLabelStyle: React.CSSProperties = {
  fontSize: 11, color: 'var(--text-muted)',
};

export type PerfMode = 'uncapped' | 'high' | 'balanced' | 'battery' | 'custom';

export interface VizColorOverride {
  enabled: boolean;
  accent: string;
  accent2: string;
}

/** The slice of tweak state the Settings window reads/writes. Kept narrow on
 *  purpose — App's full TweakState (profiles, todos, pomodoro, …) stays out. */
export interface SettingsValues {
  vizMode: VizMode;
  vizArtBg: boolean;
  /** Calmer visualizers. See state/calmViz.ts. */
  vizReduceFlashing: boolean;
  /** What the visualizer listens to — the whole system mix, or one app
   *  included/excluded. See state/audioSource.ts. */
  vizAudioSource: AudioSource;
  vizSensitivityBySource: Record<string, number>;
  vizSmoothing: number;
  /** Adaptive gain for the visualizer (0.8.6). */
  vizAutoGain: boolean;
  vizColorOverride: VizColorOverride;
  lyricsOverlayEnabled: boolean;
  accentTheme: AccentTheme;
  density: Density;
  weatherLocation: WeatherLocation;
  perfMode: PerfMode;
  perfCustomFps: number;
  perfCustomDpr: number;
  perfCustomAudioHz: number;
  gameMode: GameMode;
  gameModeIgnore: string;
  savePower: boolean;
  perfDebug: boolean;
  audioDebug: boolean;
  videoEnabled: boolean;
  videoBookmarks: Bookmark[];
  closeToTray: boolean;
  startInTray: boolean;
  /** Hub-wide alerts — see state/alerts.ts. */
  alertTodos: boolean;
  alertPomodoro: boolean;
  /** Discord Rich Presence toggle (0.9.13). */
  discordRichPresence: boolean;
  discordPresenceAsked: boolean;
  discordPresenceAllSources: boolean;
  lyricsOnline: boolean;
  lyricsAllSources: boolean;
  /** Liquid glass — translucent surfaces + acrylic. See state/theme.ts. */
  glassEnabled: boolean;
  /** 0–100; 0 = clear glass, 100 = most opaque frosted. */
  glassStrength: number;
  /** Application-wide surface theme (0.9.7) — see state/appTheme.ts. String
   *  because it round-trips persisted JSON; resolved on read. */
  surfaceTheme: string;
  uiScale: number;
  /** Interface animation. See state/motion.ts. */
  motion: string;
  /** Auto-hide top bar — slides away until the mouse hits the top edge. */
  autoHideTopBar: boolean;
  /** Streamer mode — hides location and private text; see state/streamer.ts. */
  streamerMode: boolean;
  /** Platform-wide clock format — every clock in the app (0.7.2 §3). */
  clockFormat: ClockFormatSetting;
  /** Platform-wide temperature unit — weather tiles + temps strip (0.7.2 §3). */
  tempUnit: TempUnitSetting;
  /** Platform-wide wind-speed unit — forecast tile (0.8.1). */
  windUnit: WindUnitSetting;
  /** The catalog removal list — see state/removedContent.ts. Needed here
   *  because the Visualizer pane's style dropdown is a picker. */
  catalogRemoved: string[];
}

export type SettingsSetter = <K extends keyof SettingsValues>(key: K, value: SettingsValues[K]) => void;

/** Launch-at-startup state backed by the tauri-plugin-autostart registry
 *  entry (Windows) / login item (macOS). The plugin is the source of truth
 *  — no Tweaks persistence — so the toggle always reflects what the OS will
 *  actually do at next login. `enabled === null` means "still loading"
 *  (control should be disabled). */
export function useAutostart(): [boolean | null, (next: boolean) => void] {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  useEffect(() => {
    if (!isTauri) { setEnabled(false); return; }
    let cancelled = false;
    void import('@tauri-apps/plugin-autostart')
      .then(({ isEnabled }) => isEnabled())
      .then((v) => { if (!cancelled) setEnabled(v); })
      .catch(() => { if (!cancelled) setEnabled(false); });
    return () => { cancelled = true; };
  }, []);
  const toggle = useCallback((next: boolean) => {
    setEnabled(next);
    void (async () => {
      try {
        const { enable, disable } = await import('@tauri-apps/plugin-autostart');
        if (next) await enable(); else await disable();
      } catch (err) {
        console.warn('autostart toggle failed', err);
        setEnabled(!next);
      }
    })();
  }, []);
  return [enabled, toggle];
}

// ---------------------------------------------------------------------------
// Row + pane model. Every setting is ONE row: label + hint left, control
// right (or below when `stacked`). Search ranks rows across all panes — see
// state/settingsSearch.ts, which also needs keywords for every new row.
// ---------------------------------------------------------------------------

interface RowDef {
  id: string;
  label: string;
  hint?: string;
  /** Full-width control rendered below the label instead of to its right. */
  stacked?: boolean;
  control: ReactNode;
}

interface PaneDef {
  id: string;
  icon: IconName;
  title: string;
  rows: RowDef[];
}

export function SettingsWindow({
  values: v, set, accent, accent2, accentLinked, trackTitle,
  onOpenContentLibrary, onOpenMarket, onOpenProfile, onOpenCommunity, onReplayOnboarding, onResetLayout, onRestoreBookmarks, onExportSettings, onImportSettings, onOpenBackups, onClose, initialPane = 'visualizer', initialRow,
  onSearchLibrary, onSetUpTile, fullscreen, onToggleFullscreen, hotkeys,
}: {
  values: SettingsValues;
  set: SettingsSetter;
  accent: string;
  accent2: string;
  accentLinked: boolean;
  /** null while nothing is playing. */
  trackTitle: string | null;
  /** Closes Settings and opens the content library (App owns both). */
  onOpenContentLibrary?: () => void;
  /** Closes Settings and opens the full-bleed market (App owns both). */
  onOpenMarket?: () => void;
  /** Closes Settings and opens the profile popout (App owns both). */
  onOpenProfile?: () => void;
  /** Closes Settings and opens the community home (App owns both). */
  onOpenCommunity?: () => void;
  onReplayOnboarding: () => void;
  onResetLayout: () => void;
  /** Swaps the bookmark list for the defaults (App offers an undo). */
  onRestoreBookmarks: () => void;
  onExportSettings?: () => void;
  onImportSettings?: () => void;
  onOpenBackups?: () => void;
  onClose: () => void;
  /** The category to open on. */
  initialPane?: string;
  /** The row to scroll to and mark on opening. */
  initialRow?: string;
  /** Closes Settings and searches the library for this text. */
  onSearchLibrary: (query: string) => void;
  /** Closes Settings and makes sure this tile is on screen. */
  onSetUpTile: (type: 'spotify' | 'discord' | 'homeAssistant') => void;
  fullscreen: boolean;
  onToggleFullscreen: () => void;
  hotkeys: GlobalHotkeySettings;
}) {
  const [activePane, setActivePane] = useState(initialPane);
  const [query, setQuery] = useState('');
  useEffect(() => {
    if (initialRow) document.getElementById(`setting-${initialRow}-label`)?.scrollIntoView({ block: 'center' });
  }, [initialRow]);
  // Re-read when the window changes size; the slider offers what fits.
  useCanvas();
  const scaleLimit = Math.floor(maxUiScale(unzoomedWindow()) * 20 + 0.1) / 20;
  // The panel's size while the scale slider is held. The page behind it is
  // being zoomed, and the slider must not move away from the pointer.
  const [heldSize, setHeldSize] = useState<{ w: number; h: number } | null>(null);
  const holdPanel = (e: React.PointerEvent<HTMLElement>) => {
    const panel = e.currentTarget.closest<HTMLElement>('[data-modal-panel]');
    if (panel) setHeldSize({ w: panel.offsetWidth, h: panel.offsetHeight });
  };
  useEffect(() => {
    if (!heldSize) return;
    const release = () => setHeldSize(null);
    holdSettingsScale(true);
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    return () => {
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
      holdSettingsScale(false);
    };
  }, [heldSize]);
  const { styles: vizStyles } = useVizStyles(v.catalogRemoved);
  const { options: sourceOptions, status: audioSourceStatus } = useAudioSource();
  const caps = useCapabilities();
  const allPanes: PaneDef[] = [
    { id: 'data-status', icon: 'activity', title: 'Data status', rows: [
      { id: 'data-health', label: 'Live data status', hint: 'Connection errors, last successful checks, stale data and retry controls', stacked: true, control: <DataHealthPanel /> },
    ] },
    {
      id: 'visualizer', icon: 'audio-lines', title: 'Visualizer',
      rows: [
        {
          id: 'viz-style', label: 'Style',
          hint: 'Rendering style for the audio visualizer — press V to cycle',
          control: (
            <SettingsSelect<VizMode>
              value={v.vizMode}
              options={vizStyles.map((s) => ({
                value: s.id,
                label: s.label,
                group: s.source === 'bundle' ? 'Installed' : undefined,
              }))}
              onChange={(m) => set('vizMode', m)}
            />
          ),
        },
        {
          id: 'viz-reduce-flashing', label: 'Reduce flashing',
          hint: `${FLASH_WARNING} ${REDUCE_FLASHING_HINT}`,
          control: <Toggle checked={v.vizReduceFlashing} onChange={(c) => set('vizReduceFlashing', c)} accent={accent} />,
        },
        {
          id: 'viz-artbg', label: 'Album-art backdrop',
          hint: 'Tint the visualizer with a soft blur of the current album art. Scenes that already take their colours from the cover are left as they are',
          control: <Toggle checked={v.vizArtBg} onChange={(c) => set('vizArtBg', c)} accent={accent} />,
        },
        {
          id: 'viz-cloud-backup', label: 'Preset cloud backup',
          hint: 'Back up the presets in your presets folder to your marketplace account, or restore them on another machine. Restoring never overwrites a local file',
          control: <PresetCloudSync accent={accent} />,
        },
        {
          id: 'viz-audio-source', label: 'Audio source',
          hint: 'Which apps the visualizer reacts to — up to 4, or the whole mix',
          control: (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 }}>
              {/* Not gated on `supported`: an explicit pick is exactly what
                  re-arms per-app capture on the Rust side, so disabling the
                  picker on a sticky `supported: false` would remove the only
                  way to ask again. */}
              <AudioSourcePicker
                value={v.vizAudioSource}
                options={sourceOptions}
                onChange={(s) => set('vizAudioSource', s)}
                accent={accent}
              />
              <AudioSourceStatusLine status={audioSourceStatus} options={sourceOptions} />
            </div>
          ),
        },
        {
          id: 'viz-sensitivity', label: 'Sensitivity',
          hint: 'Input gain for the selected source — remembered per source',
          control: (
            <SliderControl
              value={effectiveSensitivity(v.vizSensitivityBySource, v.vizAudioSource)} min={0.3} max={2.5} step={0.05}
              format={(x) => `${x.toFixed(2)}×`} accent={accent}
              onChange={(x) => set('vizSensitivityBySource', { ...v.vizSensitivityBySource, [sourceKey(v.vizAudioSource)]: x })}
            />
          ),
        },
        {
          id: 'viz-auto-gain', label: 'Adaptive gain',
          hint: 'Boost quiet playback so reactivity doesn’t depend on app volume — loud playback is unchanged',
          control: <Toggle checked={v.vizAutoGain} onChange={(c) => set('vizAutoGain', c)} accent={accent} />,
        },
        // MilkDrop presets do their own smoothing, so this would do nothing there.
        ...(v.vizMode === 'milkdrop' ? [] : [{
          id: 'viz-smoothing', label: 'Smoothing',
          hint: 'Temporal smoothing — higher is calmer, slower to react',
          control: (
            <SliderControl
              value={v.vizSmoothing} min={0} max={0.95} step={0.05}
              format={(x) => x.toFixed(2)} accent={accent}
              onChange={(x) => set('vizSmoothing', x)}
            />
          ),
        }]),
        {
          id: 'viz-color-override', label: 'Color override',
          hint: 'Fixed accent / accent2 for the visualizer only, ignoring the theme',
          control: (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {v.vizColorOverride.enabled && (
                <>
                  <input
                    type="color" value={v.vizColorOverride.accent}
                    onChange={(e) => set('vizColorOverride', { ...v.vizColorOverride, accent: e.target.value })}
                    style={colorInputStyle} title="Viz accent"
                  />
                  <input
                    type="color" value={v.vizColorOverride.accent2}
                    onChange={(e) => set('vizColorOverride', { ...v.vizColorOverride, accent2: e.target.value })}
                    style={colorInputStyle} title="Viz accent2"
                  />
                </>
              )}
              <Toggle
                checked={v.vizColorOverride.enabled}
                onChange={(c) => set('vizColorOverride', { ...v.vizColorOverride, enabled: c })}
                accent={accent}
              />
            </div>
          ),
        },
        {
          id: 'viz-lyrics', label: 'Lyrics overlay',
          hint: 'Show synced lyrics over the visualizer. Settings → Privacy decides which songs are looked up',
          control: <Toggle checked={v.lyricsOverlayEnabled} onChange={(c) => set('lyricsOverlayEnabled', c)} accent={accent} />,
        },
      ],
    },
    {
      id: 'appearance', icon: 'palette', title: 'Appearance',
      rows: [
        {
          id: 'appearance-surface', label: 'Surface',
          hint: SURFACE_THEMES[resolveSurfaceTheme(v.surfaceTheme)].hint,
          control: (
            <SettingsSelect<SurfaceThemeId>
              value={resolveSurfaceTheme(v.surfaceTheme)}
              options={(Object.keys(SURFACE_THEMES) as SurfaceThemeId[]).map((k) => ({ value: k, label: SURFACE_THEMES[k].label }))}
              onChange={(x) => set('surfaceTheme', x)}
            />
          ),
        },
        {
          id: 'appearance-accent', label: 'Accent theme',
          hint: !accentLinked ? 'Manual palette' : trackTitle ? `Theme-linked — colors come from "${trackTitle}"` : 'Theme-linked — follows the current song',
          control: (
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <div style={{ display: 'flex', gap: 4 }}>
                <div style={{ width: 18, height: 18, borderRadius: 4, background: accent, border: '1px solid rgba(255,255,255,0.15)' }} />
                <div style={{ width: 18, height: 18, borderRadius: 4, background: accent2, border: '1px solid rgba(255,255,255,0.15)' }} />
              </div>
              <SettingsSelect<AccentTheme>
                value={v.accentTheme}
                options={(Object.keys(ACCENT_PALETTES) as AccentTheme[]).map((k) => ({ value: k, label: ACCENT_PALETTES[k].label }))}
                onChange={(x) => set('accentTheme', x)}
              />
            </div>
          ),
        },
        {
          id: 'appearance-density', label: 'Tile density',
          hint: 'Space and text size inside tiles. Maps, the mixer and the player only change their margins.',
          control: (
            <Segmented<Density>
              value={v.density}
              options={['compact', 'regular', 'spacious']}
              onChange={(x) => set('density', x)}
              accent={accent}
            />
          ),
        },
        {
          id: 'appearance-clock-format', label: 'Time format',
          hint: 'Every clock in the app — System follows your OS locale',
          control: (
            <Segmented<ClockFormatSetting>
              value={v.clockFormat}
              options={['system', '12h', '24h']}
              labels={{ system: 'System' }}
              onChange={(x) => set('clockFormat', x)}
              accent={accent}
            />
          ),
        },
        {
          id: 'appearance-ui-scale', label: 'Interface scale',
          hint: `Resizes the whole interface: down to fit more, up to read it from further away. This window has room for up to ${Math.round(scaleLimit * 100)}%.`,
          control: (
            <SliderControl
              value={Math.min(v.uiScale, scaleLimit)} min={UI_SCALE_MIN} max={scaleLimit} step={0.05}
              onHold={holdPanel}
              format={(x) => `${Math.round(x * 100)}%`}
              accent={accent}
              onChange={(x) => set('uiScale', x)}
            />
          ),
        },
        {
          id: 'appearance-motion', label: 'Motion',
          hint: 'Animations across the app. Reduced keeps short fades and stops everything that slides, grows or loops. System follows your computer’s own animation setting',
          control: (
            <Segmented<MotionSetting>
              value={resolveMotionSetting(v.motion)}
              options={['system', 'full', 'reduced']}
              labels={{ system: 'System', full: 'Full', reduced: 'Reduced' }}
              onChange={(x) => set('motion', x)}
              accent={accent}
            />
          ),
        },
        ...(whyMissing(caps, 'glass') ? [] : [{
          id: 'appearance-glass', label: 'Liquid glass',
          hint: 'See the desktop through the app (Windows acrylic). Adds GPU cost on top of the visualizer and can stutter while dragging the window.',
          control: <Toggle checked={v.glassEnabled} onChange={(c) => set('glassEnabled', c)} accent={accent} />,
        },
        {
          id: 'appearance-glass-strength', label: 'Glass strength',
          hint: '0 = clear glass, 100 = opaque frosted',
          control: (
            <SliderControl
              value={v.glassStrength} min={0} max={100} step={1}
              format={(x) => `${Math.round(x)}`}
              accent={accent}
              onChange={(x) => set('glassStrength', x)}
            />
          ),
        }]),
        {
          id: 'appearance-autohide-topbar', label: 'Auto-hide top bar',
          hint: 'Slides away until you move the mouse to the top edge',
          control: <Toggle checked={v.autoHideTopBar} onChange={(c) => set('autoHideTopBar', c)} accent={accent} />,
        },
        {
          id: 'appearance-fullscreen', label: 'Fullscreen',
          hint: IS_MAC
            ? 'Fill this display, now and after a restart. ⌃⌘F or the green button does the same'
            : 'Fill this monitor, taskbar included, now and after a restart. F11 does the same from anywhere',
          control: <Toggle checked={fullscreen} onChange={onToggleFullscreen} accent={accent} />,
        },
        {
          id: 'appearance-display', label: 'Monitor',
          hint: 'Click the monitor the hub should live on. In fullscreen it goes back there whenever that monitor is plugged in',
          control: <DisplayPicker accent={accent} fallback={<span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Only one monitor connected</span>} />,
        },
        {
          id: 'appearance-streamer', label: 'Streamer mode',
          hint: 'For screen shares. Hides maps and your location, Discord message previews, window titles, todos, scratchpads and Claude Code project names and messages. Everything else stays visible, including Discord names and servers',
          control: <Toggle checked={v.streamerMode} onChange={(c) => set('streamerMode', c)} accent={accent} />,
        },
      ],
    },
    {
      id: 'tiles', icon: 'layout-grid', title: 'Tiles',
      rows: [
        {
          id: 'content-library', label: 'Library',
          hint: 'Everything you have: add tiles to this profile, update, hide or restore them.',
          control: <SettingsButton label="Open the library →" onClick={() => onOpenContentLibrary?.()} accent={accent} />,
        },
      ],
    },
    {
      id: 'marketplace', icon: 'store', title: 'Marketplace',
      rows: [
        {
          id: 'market', label: 'Marketplace',
          hint: 'Find new tiles, visualizers and presets. What you already have is in the Library.',
          control: <SettingsButton label="Open the marketplace →" onClick={() => onOpenMarket?.()} accent={accent} />,
        },
        {
          id: 'marketplace-community', label: 'Community',
          hint: 'Creators, the forum and the shoutbox.',
          control: <SettingsButton label="Open community →" onClick={() => onOpenCommunity?.()} accent={accent} />,
        },
        {
          id: 'marketplace-profile', label: 'Profile & account',
          hint: 'Sign in, create an account, and manage how you appear on the marketplace. Moved to its own window in 0.9.0 — becoming a creator is not a preference.',
          control: <SettingsButton label="Open profile →" onClick={() => onOpenProfile?.()} accent={accent} />,
        },
        {
          id: 'marketplace-server', label: 'Server & signing key', stacked: true,
          hint: 'The app ships pointed at the official marketplace. To use your own server, enter its URL and the signing public key it prints on startup — the app verifies the index signature and every bundle’s checksum before installing.',
          control: <MarketplaceServerEditor accent={accent} />,
        },
      ],
    },
    {
      id: 'accounts', icon: 'key-round', title: 'Accounts',
      rows: [
        {
          id: 'account-spotify', label: 'Spotify',
          hint: 'Shows your queue and lets you pick songs. Connect it in the Now playing tile, under Up next',
          control: <SpotifyAccount onOpen={() => onSetUpTile('spotify')} accent={accent} />,
        },
        {
          id: 'account-discord', label: 'Discord',
          hint: 'Voice channel and server list. Connect it in the Discord tile',
          control: <DiscordAccount onOpen={() => onSetUpTile('discord')} accent={accent} />,
        },
        {
          id: 'account-homeassistant', label: 'Home Assistant',
          hint: 'Lights, switches and scenes. Connect it in the Smart home tile',
          control: <HomeAssistantAccount onOpen={() => onSetUpTile('homeAssistant')} accent={accent} />,
        },
      ],
    },
    {
      id: 'weather', icon: 'cloud-sun', title: 'Weather & location',
      rows: [
        {
          id: 'weather-location', label: 'Location', stacked: true,
          hint: 'Used by weather, radar, sun, air quality, pollen and other location-aware tiles',
          control: (
            <SettingsWeatherSearch
              current={v.weatherLocation}
              onPick={(loc) => set('weatherLocation', loc)}
              accent={accent}
              streamer={v.streamerMode}
            />
          ),
        },
        {
          id: 'weather-temp-unit', label: 'Temperature',
          hint: 'Weather tiles and the temps strip — System resolves by locale',
          control: (
            <Segmented<TempUnitSetting>
              value={v.tempUnit}
              options={['system', 'f', 'c']}
              labels={{ system: 'System', f: '°F', c: '°C' }}
              onChange={(x) => set('tempUnit', x)}
              accent={accent}
            />
          ),
        },
        {
          id: 'weather-wind-unit', label: 'Wind speed',
          hint: 'Forecast tile — System resolves by locale',
          control: (
            <Segmented<WindUnitSetting>
              value={v.windUnit}
              options={['system', 'mph', 'kph']}
              labels={{ system: 'System', mph: 'mph', kph: 'km/h' }}
              onChange={(x) => set('windUnit', x)}
              accent={accent}
            />
          ),
        },
      ],
    },
    {
      id: 'performance', icon: 'gauge', title: 'Performance',
      rows: [
        {
          id: 'performance-mode', label: 'Performance mode',
          hint: PERF_MODE_HINTS[v.perfMode],
          control: (
            <Segmented<PerfMode>
              value={v.perfMode}
              options={['battery', 'balanced', 'high', 'uncapped', 'custom']}
              onChange={(x) => set('perfMode', x)}
              accent={accent}
            />
          ),
        },
        // The three knobs behind every preset, individually tunable (0.9.1).
        // Rendered only in Custom mode; the saved values survive preset
        // switches, so Custom always comes back to the user's last tuning.
        ...(v.perfMode === 'custom' ? [
          {
            id: 'performance-custom-fps', label: 'Frame-rate cap',
            hint: 'Top speed for visualizer drawing — 0 removes the cap entirely',
            control: (
              <SliderControl
                value={v.perfCustomFps} min={0} max={165} step={5}
                format={(x) => (x === 0 ? 'uncapped' : `${x} fps`)} accent={accent}
                onChange={(x) => set('perfCustomFps', x)}
              />
            ),
          },
          {
            id: 'performance-custom-dpr', label: 'Render resolution',
            hint: 'Lower is cheaper on the GPU. Above 1× sharpens MilkDrop, Bars and other visualizers that support it, on displays scaled above 100%',
            control: (
              <SliderControl
                value={v.perfCustomDpr} min={0.5} max={2} step={0.25}
                format={(x) => `${x.toFixed(2)}×`} accent={accent}
                onChange={(x) => set('perfCustomDpr', x)}
              />
            ),
          },
          {
            id: 'performance-custom-audiohz', label: 'Audio update rate',
            hint: 'How often the spectrum refreshes per second — the biggest CPU knob while music plays',
            control: (
              <SliderControl
                value={v.perfCustomAudioHz} min={5} max={60} step={5}
                format={(x) => `${x} Hz`} accent={accent}
                onChange={(x) => set('perfCustomAudioHz', x)}
              />
            ),
          },
        ] : []),
        // The detector is Windows-only (src-tauri/src/power.rs).
        ...(IS_MAC ? [] : [
          {
            id: 'performance-game-mode', label: 'While a game is fullscreen',
            hint: GAME_MODE_HINTS[v.gameMode],
            control: (
              <Segmented<GameMode>
                value={v.gameMode}
                options={['off', 'ease', 'pause']}
                labels={{ off: 'Keep going', ease: 'Ease off', pause: 'Pause visuals' }}
                onChange={(x) => set('gameMode', x)}
                accent={accent}
              />
            ),
          },
          ...(v.gameMode !== 'off' ? [{
            id: 'performance-game-ignore', label: 'Apps that are not games',
            hint: 'Separate names with commas, such as photoshop, blender. Web browsers and video players are already left out',
            control: <AppNamesInput value={v.gameModeIgnore} onChange={(x) => set('gameModeIgnore', x)} />,
          }] : []),
          {
            id: 'performance-save-power', label: 'Save power on battery',
            hint: 'Eases off while the PC is unplugged or its battery saver is on. Your performance mode comes back by itself',
            control: <Toggle checked={v.savePower} onChange={(c) => set('savePower', c)} accent={accent} />,
          },
        ]),
      ],
    },
    {
      id: 'system', icon: 'monitor', title: 'System',
      rows: [
        {
          id: 'system-version', label: 'Version',
          hint: 'The build you are running right now',
          control: (
            <span style={{
              fontSize: 11.5, fontFamily: MONO, color: 'rgba(255,255,255,0.75)',
              userSelect: 'text',
            }}>{__APP_VERSION__}</span>
          ),
        },
        {
          id: 'system-updates', label: 'App updates',
          hint: 'Check GitHub for a newer version — nothing downloads or installs unless you choose to',
          control: <UpdateCheckRow accent={accent} />,
        },
        {
          id: 'system-autostart', label: 'Launch at startup',
          hint: IS_MAC
            ? 'Start the hub automatically when you sign in'
            : 'Start the hub automatically when you sign in to Windows',
          control: <AutostartSwitch accent={accent} />,
        },
        {
          id: 'system-start-in-tray', label: 'Start hidden at sign-in',
          hint: 'When launched at startup, wait in the system tray instead of opening the window',
          control: <Toggle checked={v.startInTray} onChange={(c) => set('startInTray', c)} accent={accent} />,
        },
        {
          id: 'system-tray', label: 'Close to tray',
          hint: 'The window close button hides to the system tray instead of quitting — quit from the tray menu',
          ...(IS_MAC ? {
            label: 'Keep running when the window is closed',
            hint: 'The red close button hides the window instead of quitting. Click the Dock or menu bar icon to bring it back; quit from either menu',
          } : {}),
          control: <Toggle checked={v.closeToTray} onChange={(c) => set('closeToTray', c)} accent={accent} />,
        },
        {
          id: 'system-alert-todos', label: 'Todo reminders',
          hint: 'When a todo is due, a card appears over the hub on any profile, with or without the Todos tile',
          control: <Toggle checked={v.alertTodos} onChange={(c) => set('alertTodos', c)} accent={accent} />,
        },
        {
          id: 'system-alert-pomodoro', label: 'Pomodoro alerts',
          hint: 'A card when a focus or break ends. The timer runs either way; the chime is the bell in the Pomodoro tile',
          control: <Toggle checked={v.alertPomodoro} onChange={(c) => set('alertPomodoro', c)} accent={accent} />,
        },
        {
          id: 'system-rich-presence', label: 'Discord Rich Presence',
          hint: 'Show 2ndMonitor, and the song playing in your music app, on your Discord profile where other people can see it. Needs the Discord connection; off = nothing is published',
          control: <Toggle checked={v.discordRichPresence} onChange={(c) => { set('discordRichPresence', c); set('discordPresenceAsked', true); }} accent={accent} />,
        },
        ...(v.discordRichPresence ? [{
          id: 'system-rich-presence-all', label: 'Rich Presence: browsers and other apps',
          hint: 'Also show titles from browsers, video players and apps we don’t recognise. This includes any video you watch in a browser tab',
          control: <Toggle checked={v.discordPresenceAllSources} onChange={(c) => set('discordPresenceAllSources', c)} accent={accent} />,
        }] : []),
        {
          id: 'system-report', label: 'Report a problem',
          hint: 'Puts what happened, facts about this PC and the crash log into one text you can read first. Nothing is sent by itself',
          control: <SettingsButton label="Report…" onClick={openProblemReport} />,
        },
        {
          id: 'system-bookmarks', label: 'Streaming bookmarks', stacked: true,
          hint: 'Launchpad shortcuts for the streaming browser on the visualizer tile',
          control: (
            <BookmarksEditor
              enabled={v.videoEnabled}
              bookmarks={v.videoBookmarks}
              setEnabled={(x) => set('videoEnabled', x)}
              setBookmarks={(next) => set('videoBookmarks', next)}
              onRestoreDefaults={onRestoreBookmarks}
              accent={accent}
            />
          ),
        },
        {
          id: 'system-browser-signout', label: 'Streaming browser sign-ins',
          hint: 'Signs you out of every site opened in the visualizer tile and deletes what those sites stored. Your app settings stay',
          control: <BrowserSignOut />,
        },
        {
          id: 'system-licences', label: 'Open-source licences', stacked: true,
          hint: 'The libraries, fonts and MilkDrop presets this app includes, who made them, and their licences',
          control: <LicenceNotices />,
        },
        {
          id: 'system-data-sources', label: 'Data sources', stacked: true,
          hint: 'Who provides the weather, maps, prices, headlines and lyrics',
          control: <DataSourcesList />,
        },
      ],
    },
    {
      id: 'shortcuts', icon: 'keyboard', title: 'Shortcuts',
      rows: [
        {
          id: 'shortcuts-global', label: 'Global shortcuts', stacked: true,
          hint: 'These work from any program, also while the hub is hidden. Click one, then press the keys you want',
          control: <GlobalHotkeysEditor {...hotkeys} accent={accent} />,
        },
      ],
    },
    {
      id: 'privacy', icon: 'lock', title: 'Privacy',
      rows: [
        {
          id: 'privacy-lyrics', label: 'Look up lyrics online',
          hint: 'Sends the song title, artist, album and length to lrclib.net while lyrics are on screen. Off = nothing is sent',
          control: <Toggle checked={v.lyricsOnline} onChange={(c) => set('lyricsOnline', c)} accent={accent} />,
        },
        ...(v.lyricsOnline ? [{
          id: 'privacy-lyrics-all', label: 'Lyrics: browsers and other apps',
          hint: 'Also look up what browsers, video players and apps we don’t recognise are playing. This sends the title of any video you watch in a browser tab',
          control: <Toggle checked={v.lyricsAllSources} onChange={(c) => set('lyricsAllSources', c)} accent={accent} />,
        }] : []),
        {
          id: 'privacy-lyrics-saved', label: 'Saved lyrics',
          hint: 'Lyrics are kept on this PC so a song needs only one lookup. The files show which songs you have played',
          control: <ClearSavedLyrics />,
        },
        {
          id: 'privacy-services', label: 'Online services', stacked: true,
          hint: 'Everything this app can contact, what it sends, and how to stop it',
          control: <NetworkServicesList />,
        },
      ],
    },
    {
      id: 'advanced', icon: 'wrench', title: 'Advanced',
      rows: [
        {
          id: 'advanced-perfdebug', label: 'Perf debug HUD',
          hint: 'Long-task observer, GPU spike ring buffer, per-viz draw-rate and ResizeObserver counters, plus a 2 h session log you can copy or save as JSON/CSV',
          control: <Toggle checked={v.perfDebug} onChange={(c) => set('perfDebug', c)} accent={accent} />,
        },
        {
          id: 'advanced-audiodebug', label: 'Audio debug HUD',
          hint: 'Small live / fps / levels readout over the visualizer',
          control: <Toggle checked={v.audioDebug} onChange={(c) => set('audioDebug', c)} accent={accent} />,
        },
        {
          id: 'advanced-crash-log', label: 'Crash log', stacked: true,
          hint: 'Crashes and tile errors are logged here. System, Report a problem includes the newest lines',
          control: <CrashLogRow accent={accent} />,
        },
        {
          id: 'advanced-onboarding', label: 'Replay onboarding',
          hint: 'Run the first-launch setup flow again',
          control: <SettingsButton label="Replay" onClick={onReplayOnboarding} />,
        },
        {
          id: 'advanced-reset-layout', label: 'Reset layout',
          hint: 'Clear all tiles for this profile and orientation, then add the ones you want in edit mode',
          control: <SettingsButton label="Reset" onClick={onResetLayout} />,
        },
        {
          id: 'advanced-export', label: 'Export settings',
          hint: 'Save your settings, layouts, to-dos and scratchpad notes to a JSON file. API keys, tokens and what you typed into installed tiles are not included',
          control: <SettingsButton label="Export…" onClick={() => onExportSettings?.()} />,
        },
        {
          id: 'advanced-import', label: 'Import settings',
          hint: 'Load settings from an exported JSON file. Only what the file contains is changed, and you see a summary first',
          control: <SettingsButton label="Import…" onClick={() => onImportSettings?.()} />,
        },
        {
          id: 'advanced-backups', label: 'Backups',
          hint: 'Automatic copies of your profiles, to-dos and preferences. Look inside one, or bring back everything or a single profile',
          control: <SettingsButton label="Open…" onClick={() => onOpenBackups?.()} />,
        },
      ],
    },
    {
      id: 'phone', icon: 'smartphone', title: 'Phone',
      rows: [
        {
          id: 'phone-companion', label: 'Phone companion', stacked: true,
          hint: 'Show your own screen of tiles on your phone. Pair a phone, then lay it out on the phone itself',
          control: <PhonePanel accent={accent} />,
        },
      ],
    },
  ];
  const panes = isPhone ? phonePanes(allPanes) : allPanes;

  const searching = query.trim().length > 0;
  const filtered = searchSettings<RowDef, PaneDef>(panes, query);
  const current = panes.find((p) => p.id === activePane) ?? panes[0]!;

  return (
    <div
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      style={{
        position: 'fixed', inset: 0, zIndex: 2000,
        background: 'rgba(0,0,0,0.55)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }}
    >
      <ModalPanel label="Settings" style={{
        // FIXED height (0.9.6): the box used to fit its content, so clicking
        // between a short category (Advanced) and a tall one (Appearance)
        // visibly grew and shrank the whole dialog. min===max pins it; the
        // content pane scrolls internally, short categories leave calm empty
        // space, and the vh units keep it inside small viewports.
        width: 820, maxWidth: '90%', height: '82vh', maxHeight: 720,
        ...(heldSize && { width: heldSize.w, maxWidth: 'none', height: heldSize.h, maxHeight: 'none', flexShrink: 0 }),
        // Settings follows the interface scale, except while its own slider is
        // held and below 100%: see settingsCounterScale in state/uiScale.ts.
        transform: 'scale(var(--ui-counter-scale, 1))',
        transformOrigin: 'center',
        display: 'flex', flexDirection: 'column',
        background: 'var(--surface-overlay, rgba(20,22,28,0.98))',
        border: '1px solid rgba(255,255,255,0.08)',
        borderRadius: 12,
        boxShadow: '0 24px 60px rgba(0,0,0,0.5)',
        color: '#fff', overflow: 'hidden',
      }}>
        {/* Header */}
        <div style={{
          display: 'flex', alignItems: 'center', gap: 10,
          padding: '12px 16px', borderBottom: '1px solid rgba(255,255,255,0.06)',
          flexShrink: 0,
        }}>
          <div style={{ width: 8, height: 8, borderRadius: 2, background: accent }} />
          <h1 style={{ margin: 0, fontSize: 13, fontWeight: 600 }}>Settings</h1>
          <span style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: MONO }}>{shortcutLabel('mod+,')}</span>
          <div style={{ flex: 1 }} />
          <input
            type="text" value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search settings…"
            aria-label="Search settings"
            autoFocus
            spellCheck={false}
            style={{
              width: 200, fontSize: 11.5, padding: '5px 9px',
              background: 'var(--control-bg, rgba(0,0,0,0.3))',
              border: '1px solid var(--control-border, rgba(255,255,255,0.08))',
              borderRadius: 'var(--control-radius, 6px)', color: '#fff',
            }}
          />
          <button
            onClick={onClose} title="Close (Esc)" aria-label="Close settings"
            style={{
              width: 24, height: 24, borderRadius: 6, border: 'none',
              background: 'transparent', color: 'var(--text-muted)',
              fontSize: 14, lineHeight: 1, cursor: 'pointer',
            }}
          >×</button>
        </div>

        {/* Body: left nav + content pane */}
        <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
          <div style={{
            width: 180, flexShrink: 0, padding: 10,
            borderRight: HAIRLINE, overflowY: 'auto',
            display: 'flex', flexDirection: 'column', gap: 2,
            opacity: searching ? 0.5 : 1,
          }}>
            {panes.map((p) => {
              const active = !searching && p.id === activePane;
              return (
                <button
                  key={p.id}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => { setActivePane(p.id); setQuery(''); }}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 8,
                    padding: '7px 10px', fontSize: 11.5, textAlign: 'left',
                    borderRadius: 'var(--control-radius, 7px)', cursor: 'pointer',
                    background: active ? `${accent}14` : 'transparent',
                    border: active ? `1px solid ${accent}44` : '1px solid transparent',
                    color: active ? accent : 'rgba(255,255,255,0.6)',
                    fontWeight: active ? 600 : 400,
                  }}
                >
                  <Icon name={p.icon} size={14} />
                  {p.title}
                </button>
              );
            })}
          </div>

          <div style={{ flex: 1, minWidth: 0, padding: '20px 24px', overflowY: 'auto' }}>
            {searching ? (
              filtered.length === 0 ? (
                <div style={{ fontSize: 11.5, color: 'var(--text-muted)', padding: '20px 0' }}>
                  <div style={{ marginBottom: 12 }}>No settings match "{query.trim()}"</div>
                  <SettingsButton label={`Search tiles and visualizers for “${query.trim()}” →`} onClick={() => onSearchLibrary(query.trim())} accent={accent} />
                </div>
              ) : (
                filtered.map((g, gi) => (
                  <div key={g.pane.id} style={{ marginTop: gi === 0 ? 0 : 20 }}>
                    <PaneHeading icon={g.pane.icon} title={g.pane.title} />
                    {g.rows.map((row, i) => (
                      <SettingRow key={row.id} row={row} isLast={i === g.rows.length - 1} />
                    ))}
                  </div>
                ))
              )
            ) : (
              <>
                <PaneHeading icon={current.icon} title={current.title} />
                {current.rows.map((row, i) => (
                  <SettingRow key={row.id} row={row} isLast={i === current.rows.length - 1} mark={row.id === initialRow ? accent : undefined} />
                ))}
              </>
            )}
          </div>
        </div>
      </ModalPanel>
    </div>
  );
}

const PERF_MODE_HINTS: Record<PerfMode, string> = {
  uncapped: 'Native DPR · uncapped fps · 60 Hz audio · keeps animating in silence',
  high:     'DPR cap 1.5× · up to 3840×2160 worth of pixels · 120 fps · 60 Hz audio · holds still in silence',
  balanced: 'DPR cap 1× · up to 2560×1440 worth of pixels · 60 fps · 30 Hz audio · holds still in silence',
  battery:  'DPR cap 1× · up to 1920×1080 worth of pixels · 30 fps · 15 Hz audio · holds still in silence',
  custom:   'Tune three knobs yourself, without the pixel limit that Battery, Balanced and High add',
};

const GAME_MODE_HINTS: Record<GameMode, string> = {
  off:   'The dashboard ignores games and keeps your performance mode',
  ease:  'Up to 30 fps · 15 Hz audio, so the game gets more of the PC. Your performance mode comes back when it ends',
  pause: 'The visualizer and sound meters hold still until the game ends. Other tiles keep updating',
};

function AppNamesInput({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  const naming = useRowNaming();
  return (
    <input
      {...naming} type="text" value={value} maxLength={500} spellCheck={false}
      placeholder="none" onChange={(e) => onChange(e.target.value)}
      style={{ ...fieldInputStyle, width: 220, marginTop: 0 }}
    />
  );
}

/** Rows that configure the PC itself (its window, OS integration, global
 *  audio/weather state) — on the phone they would either do nothing or change
 *  the PC behind the desktop's back, so the phone's Settings leaves them out. */
const PC_ONLY_ROWS = new Set([
  'appearance-fullscreen', 'appearance-display', 'system-start-in-tray', 'account-spotify', 'account-discord', 'account-homeassistant',
  'shortcuts-global', 'viz-audio-source', 'appearance-ui-scale', 'appearance-glass', 'appearance-glass-strength',
  'weather-location', 'system-updates', 'system-autostart', 'system-tray', 'system-rich-presence',
  'system-rich-presence-all', 'privacy-lyrics', 'privacy-lyrics-all', 'privacy-lyrics-saved',
  'performance-game-mode', 'performance-game-ignore', 'performance-save-power',
  'system-bookmarks', 'system-browser-signout', 'system-report', 'advanced-crash-log', 'advanced-export', 'advanced-import', 'advanced-backups', 'phone-companion',
]);

export function phonePanes<P extends { rows: { id: string }[] }>(panes: P[]): P[] {
  return panes
    .map((p) => ({ ...p, rows: p.rows.filter((r) => !PC_ONLY_ROWS.has(r.id)) }))
    .filter((p) => p.rows.length > 0);
}

/** One account's state, with the way to the tile that holds its sign-in. */
function AccountControl({ connected, onOpen, accent }: { connected: boolean; onOpen: () => void; accent: string }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
      <span style={{ fontSize: 11, fontFamily: MONO, color: connected ? '#22c55e' : 'var(--text-muted)' }}>
        {connected ? 'Connected' : 'Not connected'}
      </span>
      <SettingsButton label={connected ? 'Show tile' : 'Set up'} onClick={onOpen} accent={accent} />
    </div>
  );
}

function SpotifyAccount(props: { onOpen: () => void; accent: string }) {
  const { state } = useSpotify(false);
  return <AccountControl connected={state.connected && !state.needs_reauth} {...props} />;
}

function DiscordAccount(props: { onOpen: () => void; accent: string }) {
  const { state } = useDiscord();
  return <AccountControl connected={state.connected} {...props} />;
}

function HomeAssistantAccount(props: { onOpen: () => void; accent: string }) {
  const { value: token } = useSecret('ha_token', { legacyLocalStorageKey: '2mh.ha.token' });
  return <AccountControl connected={!!token && !!getStoredUrl()} {...props} />;
}

function PaneHeading({ icon, title }: { icon: IconName; title: string }) {
  return (
    <h2 style={{
      display: 'flex', alignItems: 'center', gap: 6, margin: '0 0 4px',
      fontSize: 11, fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase',
      color: 'var(--text-muted)',
    }}>
      <Icon name={icon} size={13} />
      {title}
    </h2>
  );
}

/** Ids of the row's visible label and hint, so the control inside can point
 *  assistive tech at them without every call site repeating the text. */
const RowIdsContext = createContext<{ labelId: string; hintId?: string } | null>(null);

/** Naming props for a control inside a SettingRow. */
function useRowNaming(): React.AriaAttributes {
  const ids = useContext(RowIdsContext);
  return { 'aria-labelledby': ids?.labelId, 'aria-describedby': ids?.hintId };
}

function SettingRow({ row, isLast, mark }: { row: RowDef; isLast: boolean; mark?: string }) {
  const labelId = `setting-${row.id}-label`;
  const hintId = row.hint ? `setting-${row.id}-hint` : undefined;
  return (
    <div style={{
      display: 'flex',
      flexDirection: row.stacked ? 'column' : 'row',
      alignItems: row.stacked ? 'stretch' : 'center',
      justifyContent: 'space-between',
      gap: row.stacked ? 10 : 16,
      padding: '12px 0',
      borderBottom: isLast ? 'none' : HAIRLINE,
      // The row the palette led to.
      ...(mark && { paddingLeft: 12, boxShadow: `inset 3px 0 ${mark}` }),
    }}>
      <div style={{ minWidth: 0 }}>
        <div id={labelId} style={{ fontSize: 12.5, fontWeight: 600, color: '#fff' }}>{row.label}</div>
        {row.hint && (
          <div id={hintId} style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2, lineHeight: 1.45 }}>
            {row.hint}
          </div>
        )}
      </div>
      <div style={row.stacked ? undefined : { flexShrink: 0, maxWidth: '58%' }}>
        <RowIdsContext.Provider value={{ labelId, hintId }}>{row.control}</RowIdsContext.Provider>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Dark-themed controls (the old dev-panel primitives were styled for a light
// background; these follow the modal's glass aesthetic instead).
// ---------------------------------------------------------------------------

function Toggle({ checked, onChange, accent, disabled, label }: {
  checked: boolean;
  onChange: (next: boolean) => void;
  accent: string;
  disabled?: boolean;
  /** Only when the row's own label doesn't name this switch. */
  label?: string;
}) {
  const naming = useRowNaming();
  return (
    <button
      role="switch" aria-checked={checked} aria-label={label} {...(label ? {} : naming)} disabled={disabled}
      onClick={() => onChange(!checked)}
      style={{
        width: 34, height: 20, borderRadius: 'var(--control-radius-round, 10px)', position: 'relative',
        cursor: disabled ? 'not-allowed' : 'pointer', padding: 0,
        background: checked ? accent : 'var(--control-bg, rgba(255,255,255,0.12))',
        border: '1px solid var(--control-border, rgba(255,255,255,0.1))',
        transition: 'background var(--dur-fast)', opacity: disabled ? 0.5 : 1,
        flexShrink: 0,
      }}
    >
      <span style={{
        position: 'absolute', top: 2, left: checked ? 16 : 2,
        width: 14, height: 14, borderRadius: 'var(--control-radius-round, 50%)',
        background: checked ? '#0b0c10' : '#fff',
        transition: 'left var(--dur-fast) var(--ease-standard)',
      }} />
    </button>
  );
}

function SettingsSelect<T extends string>({ value, options, onChange }: {
  value: T;
  /** `group` is optional — used by the viz style dropdown to set installed
   *  bundles apart from built-ins under an "Installed" optgroup. Options
   *  without a group render flat, at top, in array order. `disabled` greys
   *  out an option without removing it — kept generic for whichever caller
   *  needs it; the audio-source picker deliberately does not use it (see
   *  the comment at its call site). */
  options: { value: T; label: string; group?: string; disabled?: boolean }[];
  onChange: (v: T) => void;
}) {
  const ungrouped = options.filter((o) => !o.group);
  const groups = new Map<string, { value: T; label: string; disabled?: boolean }[]>();
  for (const o of options) {
    if (!o.group) continue;
    const list = groups.get(o.group) ?? [];
    list.push(o);
    groups.set(o.group, list);
  }
  const optionStyle = { background: '#14161c', color: '#fff' };
  const naming = useRowNaming();
  return (
    <select
      {...naming}
      value={value}
      onChange={(e) => onChange(e.target.value as T)}
      style={{
        appearance: 'none', WebkitAppearance: 'none',
        fontSize: 11.5, padding: '5px 24px 5px 9px',
        background: 'var(--control-bg, rgba(0,0,0,0.3))',
        backgroundImage: 'url("data:image/svg+xml;utf8,<svg xmlns=\'http://www.w3.org/2000/svg\' width=\'10\' height=\'6\' viewBox=\'0 0 10 6\'><path fill=\'rgba(255,255,255,.5)\' d=\'M0 0h10L5 6z\'/></svg>")',
        backgroundRepeat: 'no-repeat', backgroundPosition: 'right 8px center',
        border: '1px solid var(--control-border, rgba(255,255,255,0.1))', borderRadius: 'var(--control-radius, 6px)',
        color: '#fff', cursor: 'pointer', maxWidth: 220,
      }}
    >
      {ungrouped.map((o) => (
        <option key={o.value} value={o.value} disabled={o.disabled} style={optionStyle}>
          {o.label}
        </option>
      ))}
      {[...groups.entries()].map(([label, opts]) => (
        <optgroup key={label} label={label} style={optionStyle}>
          {opts.map((o) => (
            <option key={o.value} value={o.value} disabled={o.disabled} style={optionStyle}>
              {o.label}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}

// ---------------------------------------------------------------------------
// Audio-source status line — the muted note under the source picker
// explaining why the active source doesn't match what was asked for. Reads
// straight off the `audio:source` payload (via useAudioSource); no
// re-derivation of "is it really live" happens here.
// ---------------------------------------------------------------------------

function AudioSourceStatusLine({ status, options }: {
  status: AudioSourceState | null;
  options: SourceOption[];
}) {
  if (!status) return null;
  const problem = describeCaptureProblem(status, IS_MAC);
  if (problem) {
    // Asking for the same source again is what re-arms and rebuilds the
    // capture. The outcome arrives as the next `audio:source` event.
    const retry = async () => {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('audio_set_source', { source: status.requested });
      } catch (err) { console.error('audio_set_source retry failed', err); }
    };
    const openPrivacy = async () => {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('audio_open_privacy_settings');
      } catch (err) { console.error('audio_open_privacy_settings failed', err); }
    };
    return (
      <div role="status" style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8, maxWidth: 340, fontSize: 11, color: '#facc15', textAlign: 'right' }}>
        <span>{problem}</span>
        {!isPhone && [
          ...(isAudioAccessProblem(status, IS_MAC) ? [{ label: 'Open System Settings', run: openPrivacy }] : []),
          { label: 'Retry', run: retry },
        ].map(({ label, run }) => (
          <button
            key={label}
            onClick={() => void run()}
            style={{
              flexShrink: 0, padding: '2px 8px', fontSize: 11, cursor: 'pointer',
              background: 'rgba(255,255,255,0.06)', color: 'rgba(255,255,255,0.8)',
              border: '1px solid var(--control-border, rgba(255,255,255,0.1))', borderRadius: 4,
            }}
          >{label}</button>
        ))}
      </div>
    );
  }
  if (status.requested.mode === 'apps') {
    const missing = status.requested.exes.filter((exe) => !status.live_exes.includes(exe));
    if (missing.length > 0) {
      const names = missing.map((exe) => options.find((o) => o.exe === exe)?.name ?? exe).join(', ');
      return (
        <div style={{ fontSize: 11, color: 'var(--text-muted)', textAlign: 'right' }}>
          {names} {missing.length === 1 ? "isn't" : "aren't"} playing — contributing silence until it starts
        </div>
      );
    }
  }
  return null;
}

export function Segmented<T extends string>({ value, options, onChange, accent, labels }: {
  value: T;
  options: T[];
  onChange: (v: T) => void;
  accent: string;
  /** Optional per-option display text (e.g. 'f' → '°F'). Defaults to the raw value. */
  labels?: Partial<Record<T, string>>;
}) {
  const naming = useRowNaming();
  // Radio-group keys: arrows move AND select, wrapping at the ends; only the
  // selected option is a tab stop.
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1
      : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = (options.indexOf(value) + step + options.length) % options.length;
    onChange(options[next]!);
    (e.currentTarget.children[next] as HTMLElement).focus();
  };
  return (
    <div role="radiogroup" {...naming} onKeyDown={onKeyDown} style={{
      display: 'flex', padding: 2, borderRadius: 'var(--control-radius, 7px)',
      background: 'var(--control-bg, rgba(0,0,0,0.3))', border: '1px solid var(--control-border, rgba(255,255,255,0.06))',
      userSelect: 'none',
    }}>
      {options.map((o) => {
        const active = o === value;
        return (
          <button
            key={o} type="button" onClick={() => onChange(o)}
            role="radio" aria-checked={active} tabIndex={active ? 0 : -1}
            style={{
              padding: '4px 10px', fontSize: 11, borderRadius: 'var(--control-radius, 5px)',
              background: active ? `${accent}22` : 'transparent',
              border: active ? `1px solid ${accent}44` : '1px solid transparent',
              color: active ? accent : 'rgba(255,255,255,0.55)',
              fontWeight: active ? 600 : 400, cursor: 'pointer', lineHeight: 1.3,
            }}
          >{labels?.[o] ?? o}</button>
        );
      })}
    </div>
  );
}

function SliderControl({ value, min, max, step, format, accent, onChange, onHold }: {
  value: number;
  min: number;
  max: number;
  step: number;
  format: (v: number) => string;
  accent: string;
  onChange: (v: number) => void;
  /** The thumb was grabbed with a pointer. */
  onHold?: (e: React.PointerEvent<HTMLElement>) => void;
}) {
  const naming = useRowNaming();
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
      <span style={{ fontSize: 11, fontFamily: MONO, color: 'var(--text-muted)', minWidth: 40, textAlign: 'right' }}>
        {format(value)}
      </span>
      <input
        type="range" min={min} max={max} step={step} value={value}
        {...naming} aria-valuetext={format(value)}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        onPointerDown={onHold}
        style={{ width: 150, accentColor: accent }}
      />
    </div>
  );
}

/** Crash log locator (0.9.14): resolves the file path once, shows it in
 *  selectable mono, and copies it to the clipboard — the retrievable-log
 *  half of making "random crashes" reportable. */
function CrashLogRow({ accent }: { accent: string }) {
  const [path, setPath] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!isTauri) { setPath('(desktop app only)'); return; }
    let cancelled = false;
    void import('@tauri-apps/api/core')
      .then(({ invoke }) => invoke<string>('crash_log_path'))
      .then((p) => { if (!cancelled) setPath(p); })
      .catch((e) => { if (!cancelled) setPath(`unavailable: ${String(e)}`); });
    return () => { cancelled = true; };
  }, []);
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
      <code style={{
        flex: 1, minWidth: 0, fontSize: 11, fontFamily: MONO, color: 'rgba(255,255,255,0.7)',
        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', userSelect: 'text',
      }} title={path ?? ''}>{path ?? '…'}</code>
      <SettingsButton
        label={copied ? 'Copied' : 'Copy path'}
        accent={copied ? accent : undefined}
        onClick={() => {
          if (!path) return;
          void navigator.clipboard?.writeText(path).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          });
        }}
      />
    </div>
  );
}

function SettingsButton({ label, onClick, accent }: { label: string; onClick: () => void; accent?: string }) {
  return (
    <button
      type="button" onClick={onClick}
      style={{
        padding: '5px 14px', fontSize: 11.5, fontWeight: 600,
        borderRadius: 'var(--control-radius, 6px)', cursor: 'pointer',
        background: accent ? `${accent}22` : 'var(--control-bg, rgba(255,255,255,0.08))',
        border: accent ? `1px solid ${accent}44` : '1px solid var(--control-border, rgba(255,255,255,0.12))',
        color: accent ?? 'rgba(255,255,255,0.85)',
      }}
    >{label}</button>
  );
}

function BrowserSignOut() {
  const [label, setLabel] = useState('Sign out of all sites');
  const signOut = async () => {
    if (!isTauri) return;
    setLabel('Signing out…');
    try {
      await (await import('@tauri-apps/api/core')).invoke('browser_tile_sign_out');
      setLabel('Signed out');
    } catch (err) {
      console.warn('browser_tile_sign_out failed', err);
      setLabel('Failed. Try again');
    }
  };
  return <SettingsButton label={label} onClick={() => void signOut()} />;
}

function ClearSavedLyrics() {
  const [label, setLabel] = useState('Delete');
  const clear = async () => {
    try {
      if (isTauri) await (await import('@tauri-apps/api/core')).invoke('lyrics_clear_saved');
      forgetSongDelays();
      setLabel('Deleted');
    } catch (err) {
      console.warn('lyrics_clear_saved failed', err);
      setLabel('Failed. Try again');
    }
  };
  return <SettingsButton label={label} onClick={() => void clear()} />;
}

function AutostartSwitch({ accent }: { accent: string }) {
  const [enabled, toggle] = useAutostart();
  return <Toggle checked={enabled === true} disabled={enabled === null} onChange={toggle} accent={accent} />;
}

// ---------------------------------------------------------------------------
// Marketplace account — sign in to rate bundles. The session token is never
// visible here: useMarketplaceAuth (state/marketplaceAuth.ts) only ever hands
// this component a state tag ('checking' | 'signed-out' | 'signing-in' |
// 'signed-in' | 'error'), a masked email, or the server's own failure message
// — the actual token stays Rust-side in the DPAPI secret store end to end.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Marketplace server config — URL + pinned signing pubkey. Lifted from the
// old MarketplaceTab.tsx unchanged in validation behavior: URL must start
// with https:// (the Rust client refuses anything else), pubkey must be 64
// hex characters. Reads/writes the same `marketplace.url` / `marketplace.pubkey`
// localStorage keys, via the shared state/marketplaceConfig module (the same
// module ContentLibrary imports), so a user override survives the move and
// there is exactly one place the pinned key lives.
// ---------------------------------------------------------------------------

function MarketplaceServerEditor({ accent }: { accent: string }) {
  const fieldId = useId();
  const [url, setUrl] = useState(cfgUrl);
  const [pubkey, setPubkey] = useState(() => cfgPubkeys()[0]);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  const save = () => {
    // The Rust client refuses anything but https, so reject it here too.
    if (!url.trim().startsWith('https://')) {
      setError('Server URL must start with https://');
      setSaved(false);
      return;
    }
    if (!/^[0-9a-f]{64}$/i.test(pubkey.trim())) {
      setError('Signing public key must be 64 hex characters');
      setSaved(false);
      return;
    }
    saveServer(url, pubkey);
    setError('');
    setSaved(true);
  };

  const reset = () => {
    saveServer(DEFAULT_URL, DEFAULT_PUBKEYS[0]);
    setUrl(DEFAULT_URL);
    setPubkey(DEFAULT_PUBKEYS[0]);
    setError('');
    setSaved(true);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, maxWidth: 460 }}>
      <div>
        <label htmlFor={`${fieldId}-url`} style={fieldLabelStyle}>Server URL</label>
        <input
          id={`${fieldId}-url`}
          value={url}
          onChange={(e) => { setUrl(e.target.value); setSaved(false); }}
          placeholder="https://market.example.com"
          spellCheck={false}
          style={fieldInputStyle}
        />
      </div>
      <div>
        <label htmlFor={`${fieldId}-key`} style={fieldLabelStyle}>Signing public key (hex)</label>
        <input
          id={`${fieldId}-key`}
          value={pubkey}
          onChange={(e) => { setPubkey(e.target.value); setSaved(false); }}
          placeholder="64 hex chars"
          spellCheck={false}
          style={{ ...fieldInputStyle, fontFamily: MONO }}
        />
      </div>
      {error && <div style={{ color: '#fb7185', fontSize: 11 }}>{error}</div>}
      {saved && !error && <div style={{ color: accent, fontSize: 11 }}>Saved — reopen the library to reload.</div>}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <SettingsButton label="Save" onClick={save} accent={accent} />
        {!isDefaultServer() && <SettingsButton label="Use official server" onClick={reset} />}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Weather location search.
// ---------------------------------------------------------------------------

function SettingsWeatherSearch({ current, onPick, accent, streamer }: {
  current: WeatherLocation;
  onPick: (loc: WeatherLocation) => void;
  accent: string;
  /** While on: label masked, input read-only (0.7.1 §2). */
  streamer: boolean;
}) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<GeocodeResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) { setResults([]); setErr(null); return; }
    setLoading(true); setErr(null);
    const id = setTimeout(async () => {
      try {
        const { geocode } = await import('../state/weatherLocation');
        const data = await geocode(q);
        setResults(data);
      } catch (e: any) {
        setErr(String(e?.message ?? e));
      } finally {
        setLoading(false);
      }
    }, 350);
    return () => clearTimeout(id);
  }, [query]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.55)', display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <span>Current</span>
        <span style={{ fontFamily: MONO, fontSize: 11, color: accent }}>{isPlaceholderLocation(current) ? 'Not set' : redactLocation(current.label, streamer)}</span>
      </div>
      <input
        type="text" value={streamer ? REDACTED_TEXT : query}
        readOnly={streamer}
        onChange={(e) => { if (!streamer) setQuery(e.target.value); }}
        placeholder="Search a city…"
        spellCheck={false}
        style={{
          fontSize: 11.5, padding: '6px 9px',
          background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.08)',
          borderRadius: 6, color: '#fff',
        }}
      />
      {streamer && (
        <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
          Turn off streamer mode to edit your location.
        </div>
      )}
      {loading && <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Searching…</div>}
      {err && <div style={{ fontSize: 11, color: '#fb7185' }}>{err}</div>}
      {!streamer && results.length > 0 && (
        <div style={{
          display: 'flex', flexDirection: 'column', gap: 2,
          background: 'rgba(0,0,0,0.25)', border: HAIRLINE, borderRadius: 6, padding: 4,
        }}>
          {results.map((r, i) => (
            <button
              key={i}
              onClick={() => {
                onPick({ label: r.label, lat: r.lat, lon: r.lon });
                setQuery('');
                setResults([]);
              }}
              style={{
                textAlign: 'left', padding: '4px 8px', borderRadius: 4,
                background: 'transparent', border: 'none', cursor: 'pointer',
                fontSize: 11.5, color: 'rgba(255,255,255,0.85)',
              }}
            >
              <div style={{ fontWeight: 500 }}>{r.label}</div>
              <div style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: MONO }}>
                {r.lat.toFixed(3)}, {r.lon.toFixed(3)}
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Streaming-bookmarks editor: launchpad enable toggle, add/remove,
// restore defaults, auto-disable when the list empties.
// ---------------------------------------------------------------------------

const BOOKMARK_PALETTE = ['#fb7185', '#60a5fa', '#a78bfa', '#facc15', '#7cf5d4', '#fb923c', '#22c55e', '#ec4899'];

function BookmarksEditor({ enabled, bookmarks, setEnabled, setBookmarks, onRestoreDefaults, accent }: {
  enabled: boolean;
  bookmarks: Bookmark[];
  setEnabled: (v: boolean) => void;
  setBookmarks: (next: Bookmark[]) => void;
  onRestoreDefaults: () => void;
  accent: string;
}) {
  const [draftName, setDraftName] = useState('');
  const [draftUrl, setDraftUrl] = useState('');
  const [draftLetters, setDraftLetters] = useState('');

  // If bookmarks list goes empty while enabled, auto-disable so the launchpad
  // doesn't show its empty-state placeholder by surprise.
  useEffect(() => {
    if (enabled && bookmarks.length === 0) setEnabled(false);
  }, [enabled, bookmarks.length, setEnabled]);

  const add = () => {
    const name = draftName.trim();
    const url = draftUrl.trim();
    if (!name || !url) return;
    if (!/^https?:\/\//i.test(url)) return;
    const letters = (draftLetters.trim() || name.slice(0, 2)).toUpperCase().slice(0, 3);
    const id = (typeof crypto !== 'undefined' && crypto.randomUUID)
      ? crypto.randomUUID() : `bm_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const color = BOOKMARK_PALETTE[bookmarks.length % BOOKMARK_PALETTE.length]!;
    setBookmarks([...bookmarks, { id, name, url, letters, color }]);
    setDraftName(''); setDraftUrl(''); setDraftLetters('');
  };
  const remove = (id: string) => setBookmarks(bookmarks.filter((b) => b.id !== id));

  const canEnable = bookmarks.length > 0;
  const canAdd = !!draftName.trim() && !!draftUrl.trim() && /^https?:\/\//i.test(draftUrl.trim());

  const inputStyle: React.CSSProperties = {
    fontSize: 11, padding: '6px 9px',
    background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.08)',
    borderRadius: 6, color: '#fff', fontFamily: MONO,
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div
        style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
          color: canEnable ? 'rgba(255,255,255,0.75)' : 'var(--text-disabled)',
        }}
        title={canEnable ? '' : 'Add at least one bookmark'}
      >
        <span style={{ fontSize: 11.5, fontWeight: 500 }}>Show streaming launchpad</span>
        <Toggle
          label="Show streaming launchpad"
          checked={enabled && canEnable}
          disabled={!canEnable}
          onChange={setEnabled}
          accent={accent}
        />
      </div>

      {/* Bookmark list */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
        {bookmarks.map((b) => (
          <div key={b.id} style={{
            display: 'flex', alignItems: 'center', gap: 8,
            padding: '4px 6px', fontSize: 11,
            background: 'rgba(0,0,0,0.25)',
            border: HAIRLINE,
            borderRadius: 6,
          }}>
            <span style={{
              width: 22, height: 22, borderRadius: 4,
              background: b.color, color: '#fff', fontWeight: 700, fontSize: 11,
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              flexShrink: 0,
            }}>{b.letters}</span>
            <span style={{ flex: 1, color: 'rgba(255,255,255,0.8)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {b.name}
            </span>
            <button
              onClick={() => remove(b.id)}
              title={`Remove ${b.name}`}
              aria-label={`Remove ${b.name}`}
              style={{
                background: 'transparent', border: 'none', cursor: 'pointer',
                color: 'var(--text-muted)', fontSize: 13, padding: '0 4px', lineHeight: 1,
              }}
            >×</button>
          </div>
        ))}
      </div>

      {/* Add form */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <input
          type="text" value={draftName} placeholder="Name (e.g. YouTube)"
          onChange={(e) => setDraftName(e.target.value)}
          maxLength={32}
          style={inputStyle}
        />
        <input
          type="text" value={draftUrl} placeholder="https://..."
          onChange={(e) => setDraftUrl(e.target.value)}
          spellCheck={false} maxLength={512}
          style={inputStyle}
        />
        <div style={{ display: 'flex', gap: 4 }}>
          <input
            type="text" value={draftLetters} placeholder="Letters"
            onChange={(e) => setDraftLetters(e.target.value)}
            maxLength={3}
            style={{ ...inputStyle, width: 64, flex: 'none' }}
          />
          <button
            onClick={add}
            disabled={!canAdd}
            style={{
              flex: 1, fontSize: 11, fontWeight: 600, padding: '5px 10px',
              borderRadius: 6, border: `1px solid ${accent}44`, cursor: canAdd ? 'pointer' : 'not-allowed',
              background: `${accent}22`, color: accent,
              opacity: canAdd ? 1 : 0.4,
            }}
          >Add bookmark</button>
        </div>
      </div>
      <button
        onClick={onRestoreDefaults}
        style={{
          fontSize: 11, color: 'var(--text-muted)', background: 'transparent',
          border: 'none', padding: 0, textAlign: 'left', cursor: 'pointer',
        }}
      >Restore default bookmarks</button>
    </div>
  );
}

const colorInputStyle: React.CSSProperties = {
  width: 28, height: 22, padding: 0,
  border: '1px solid rgba(255,255,255,0.15)', borderRadius: 4,
  cursor: 'pointer', background: 'transparent',
};
