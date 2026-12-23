import { Fragment, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { TileType, BuiltinTileType, Layout, TileInstance, OrientationLayout, Orientation, Rect } from './state/layout';
import {
  DEFAULT_LANDSCAPE_LAYOUT,
  DEFAULT_PORTRAIT_LAYOUT,
  DEFAULT_BUNDLE_TILE_RECT,
  CHROME_TOP_PX,
  migrateLegacyProfileToOrientations,
  useCanvas,
  arrangeTiles,
  useOrientation,
  newId,
  ALL_TILE_TYPES,
  migrateLayoutHiddenToTiles,
  findInstance,
  findEmptyRect,
  occupiedRects,
  paintOrder,
  rectsOverlap,
  addInstance,
  removeInstance,
  updateInstance,
  remapRetiredTileType,
  repairPileTiles,
  reclampProfilesBelowChrome,
  moveRectFrac,
  nudgeStep,
  renderRectFrac,
  enlargedRectFrac,
} from './state/layout';
import { seedStarterProfiles, withStarterExtras, seedPhoneProfiles, PROFILE_DEFAULT_COLORS } from './state/starterProfiles';
import { shouldPinTopBar } from './state/topBar';
import { topOverlay, type OverlayKind } from './state/overlays';
import { canPlace, usePlacement, watchPlacement, windowPlacement } from './state/windowPlacement';
import { showWindow } from './state/windowBoot';
import { workerHealth, type WorkerDown } from './state/workerHealth';
import { redactLocation } from './state/streamer';
import { isPlaceholderLocation, PLACEHOLDER_LOCATION } from './state/weatherLocation';
import { CityPrompt } from './components/CityPrompt';
import { isBundleTile, bundleIdOf } from './tiles/tileRegistry';
import { useTileCatalog } from './tiles/useTileCatalog';
import type { Track, Profile, AccentTheme, VizMode, Density, Todo, WeatherLocation } from './types';
import {
  DEFAULT_POMODORO_STATE,
  DEFAULT_POMODORO_SETTINGS,
  cleanPomodoro,
  type PomodoroState,
  type PomodoroSettings,
} from './state/pomodoro';
import { DEFAULT_PET_STATE, type PetState } from './state/pet';
import { IDLE_ACCENTS, ACCENT_PALETTES } from './data';
import { DEFAULT_AUTOMATION, parseAutomation, type ProfileAutomation } from './state/profileAutomation';
import { useProfileAutomation } from './state/useProfileAutomation';
import { ProfileAutomationPanel } from './components/ProfileAutomationPanel';
import { restoreLayout } from './state/layoutHistory';
import { useLayoutHistory } from './state/useLayoutHistory';
import { flushTweaks, useTweaks } from './state/useTweaks';
import { tileData } from './state/tileData';
import { planImport, storedProblem, type ImportPlan } from './state/settingsImport';
import { createBackup, createBackupQuietly } from './state/settingsBackups';
import { mergeSetupTiles } from './state/profileIO';
import { ImportDialog, UndoNotice } from './components/SettingsDialogs';
import { BackupsDialog, SettingsRecovery } from './components/SettingsBackups';
import type { AudioSource } from './state/audioSource';
import { describeAudioSource, effectiveSensitivity, migrateAudioSource, migrateSensitivity } from './state/audioSource';
import { resolveHour12, type ClockFormatSetting } from './state/dateTime';
import {
  resolveTempUnit, type TempUnit, type TempUnitSetting,
  resolveWindUnit, type WindUnit, type WindUnitSetting,
} from './state/units';
import { useAudioSource } from './state/useAudioSource';
import { ErrorBoundary } from './components/ErrorBoundary';
import { isPhone } from './phone/env';
import { PhoneLinkBanner } from './phone/PhoneLinkBanner';
import { reportUnsaved, useSaveOnReconnect } from './phone/phoneSaves';
import { PhoneDashboard } from './phone/PhoneDashboard';
import { addTile as addPhoneTile, fromInstances as phoneTilesFrom, setTileConfig as setPhoneTileConfig, type PhoneTile } from './phone/phoneLayout';
import { UpdateToast } from './components/UpdateToast';
import { WhatsNewCard } from './components/WhatsNewCard';
import { CloseChoiceDialog } from './components/CloseChoiceDialog';
import { StreamerContext } from './components/Redacted';
import { AlertLayer } from './components/AlertLayer';
import { useReminders } from './state/useReminders';
import { NoticeToast, UndoToast, type UndoOffer } from './components/UndoToast';
import { profilesUsing, reinsertProfile, reinsertTiles, stripTileType } from './state/undoRemoval';
import { withoutRemoval } from './state/removedContent';
import { useSysmon, useNowPlaying, useSpectrumRef, useDiscordRpcConnected, isTauri } from './state/tauri';
import { presenceActivity, migratePresence } from './state/richPresence';
import { setLyricsPolicy } from './state/lyrics';
import { applySurfaces, computeSurfaces, glassTintAlpha, DEFAULT_GLASS_STRENGTH } from './state/theme';
import { applySurfaceTheme, resolveSurfaceTheme } from './state/appTheme';
import { setWindowHidden } from './state/framePace';
import { applyMotionSetting, exitMs, resolveMotionSetting, useReducedMotion } from './state/motion';
import { calmFps, calmSensitivity, calmSmoothing, nextVizStyle, setVizCalm, setVizHeld } from './state/calmViz';
import { isNudgeKey } from './state/nudgeKeys';
import { neighboursOf } from './state/snapping';
import { VizHero, setVizDprCap, setVizHoldWhenQuiet, setVizMaxFps, getVizMaxFps, easeViz } from './components/viz';
import { VIZ_BUDGETS, hiddenByEnlarged, setVizBudget } from './state/vizBudget';
import { EASE, type GameMode, type PowerView } from './state/powerMode';
import { usePower } from './state/usePower';
import { useSpectrumDemand } from './state/spectrumDemand';
import * as perfDebug from './perf/debug';
import { takeVizFps } from './state/vizFrames';
import { PerfDebugHUD } from './perf/PerfDebugHUD';
import { IS_MAC, shortcutLabel } from './state/platform';
import { useCapabilities, whyMissing } from './state/capabilities';
import { SHORTCUTS, matchesShortcut } from './state/shortcuts';
import { setBrowserPlayerZoom } from './state/browserWebview';
import { F11DiagnosticCard } from './components/F11DiagnosticCard';
import { useVizStyles } from './components/useVizStyles';
import {
  remapRetiredVizMode,
  resolveVizSurface,
  resolvedVizModeLabel,
  bundleIdOf as vizBundleIdOf,
  isBundleMode as isVizBundleMode,
} from './state/contentRegistry';
import { TILE_META } from './state/tileMeta';
import { markSeedSettled } from './state/seedStatus';
import { catalogKey, type CatalogItem, type CatalogKind } from './state/catalog';
import { usePlanFor } from './state/useItem';
import { applyLayout, uniqueLayoutName } from './state/layoutInstall';
import type { PublishedLayout } from './state/layoutPublish';
import { placementOf, type LibrarySection } from './state/libraryRows';
import { useContentUpdateCount } from './state/useContentUpdateCount';
import { defaultBookmarks, type Bookmark } from './components/browser-player';
import {
  SpotifyTile, MusicPlayerTile, MusicQueueTile, MusicLyricsTile, NotesTile,
  SysMonTile, HFTile,
} from './components/tiles';
import { EditModeOverlay } from './components/edit';
import { EmptyCanvas } from './components/EmptyCanvas';
import { LibraryView } from './library/LibraryView';
import { ProfileSwitcher } from './components/profile';
import { Onboarding } from './components/onboarding';
import { ENLARGE_MS, TileFrame } from './components/TileFrame';
import { panelExitMs, PendingScrim, Presence } from './components/Presence';
import { useTileMotion } from './components/useTileMotion';
import { useLinger } from './state/useLinger';
import { SettingsWindow } from './components/settings';
import { TileSkeleton } from './components/tileStates';
import { parseStreamDeckConfig } from './state/actions';
import { ModalPanel } from './components/ModalPanel';
import { discordVoice } from './state/tauri';
import { stepId, type GlobalHotkeys } from './state/globalHotkeys';
import { useGlobalHotkeys } from './state/useGlobalHotkeys';
import { useHubActions } from './state/useHubActions';
import { useTrayState } from './state/useTrayState';
import { HubFlash, type Flash } from './components/HubFlash';
import { requestUpdateCheck } from './state/updateCheckRequest';
import { CommandPalette } from './components/CommandPalette';
import type { PaletteItem } from './state/palette';
import { NOT_ON_MAC, SETTINGS_ROWS } from './state/settingsRows';
import { SETTINGS_KEYWORDS } from './state/settingsSearch';
import { bootInfo, pausedInSafeMode } from './state/recovery';
import { countTypes, setReportContext } from './state/problemReport';
import { PausedTile, RecoveryLayer } from './components/RecoveryLayer';
import { BrandMark, Icon } from './components/Icon';
import { TidyPreview, type TidyMode } from './components/TidyPreview';
import { placeNewTile } from './state/tidy';
import { appliedUiScale, effectiveUiScale, noteUiScale, unzoomedWindow } from './state/uiScale';

// Standalone tiles are lazy-loaded per-tile so the initial bundle only pays
// for what's actually visible in the active profile/orientation. Kept EAGER:
// './components/tiles' (Spotify/Notes/Sysmon — entangled with boot), VizHero,
// TileFrame, EditModeOverlay, ContentLibrary, ProfileSwitcher, Onboarding,
// SettingsWindow (see imports above/below).
/** Tiles that show a place, and so have nothing true to show without a city.
 *  The forecast tile is not here: its clock works anyway, so it asks itself. */
const NEEDS_CITY: ReadonlySet<TileType> = new Set<TileType>([
  'weatherRadar', 'sun', 'aurora', 'airQuality', 'iss', 'pollen', 'lightning', 'aircraft',
]);

const VizGallery = lazy(() => import('./components/viz-gallery').then((m) => ({ default: m.VizGallery })));
const ClaudeCodeTile = lazy(() => import('./components/claude-tile').then((m) => ({ default: m.ClaudeCodeTile })));
const DiscordTile = lazy(() => import('./components/discord-tile').then((m) => ({ default: m.DiscordTile })));
const NowAndForecastTile = lazy(() => import('./components/forecast-tile').then((m) => ({ default: m.NowAndForecastTile })));
const AudioMixerTile = lazy(() => import('./components/audio-mixer-tile').then((m) => ({ default: m.AudioMixerTile })));
const StreamDeckTile = lazy(() => import('./components/StreamDeckTile').then((m) => ({ default: m.StreamDeckTile })));
const RadarTile = lazy(() => import('./components/RadarTile').then((m) => ({ default: m.RadarTile })));
const PomodoroTile = lazy(() => import('./components/PomodoroTile').then((m) => ({ default: m.PomodoroTile })));
const SunTile = lazy(() => import('./components/SunTile').then((m) => ({ default: m.SunTile })));
const AuroraTile = lazy(() => import('./components/AuroraTile').then((m) => ({ default: m.AuroraTile })));
const AirQualityTile = lazy(() => import('./components/AirQualityTile').then((m) => ({ default: m.AirQualityTile })));
const StocksTile = lazy(() => import('./components/StocksTile').then((m) => ({ default: m.StocksTile })));
const GoldTile = lazy(() => import('./components/GoldTile').then((m) => ({ default: m.GoldTile })));
const LawsOfPowerTile = lazy(() => import('./components/LawsOfPowerTile').then((m) => ({ default: m.LawsOfPowerTile })));
const PetTile = lazy(() => import('./components/PetTile').then((m) => ({ default: m.PetTile })));
const NewsTile = lazy(() => import('./components/NewsTile').then((m) => ({ default: m.NewsTile })));
const TidesTile = lazy(() => import('./components/TidesTile').then((m) => ({ default: m.TidesTile })));
const StreamChatTile = lazy(() => import('./components/StreamChatTile').then((m) => ({ default: m.StreamChatTile })));
const HomeAssistantTile = lazy(() => import('./components/HomeAssistantTile').then((m) => ({ default: m.HomeAssistantTile })));
const ScratchpadTile = lazy(() => import('./components/ScratchpadTile').then((m) => ({ default: m.ScratchpadTile })));
const OnThisDayTile = lazy(() => import('./components/OnThisDayTile').then((m) => ({ default: m.OnThisDayTile })));
const IssTile = lazy(() => import('./components/IssTile').then((m) => ({ default: m.IssTile })));
const PollenTile = lazy(() => import('./components/PollenTile').then((m) => ({ default: m.PollenTile })));
const SolarFlareTile = lazy(() => import('./components/SolarFlareTile').then((m) => ({ default: m.SolarFlareTile })));
const LightningTile = lazy(() => import('./components/LightningTile').then((m) => ({ default: m.LightningTile })));
const AircraftTile = lazy(() => import('./components/AircraftTile').then((m) => ({ default: m.AircraftTile })));
const ActiveWindowTile = lazy(() => import('./components/ActiveWindowTile').then((m) => ({ default: m.ActiveWindowTile })));
const DockerTile = lazy(() => import('./components/DockerTile').then((m) => ({ default: m.DockerTile })));
const EnergyTile = lazy(() => import('./components/EnergyTile').then((m) => ({ default: m.EnergyTile })));
const DateTimeTile = lazy(() => import('./components/DateTimeTile').then((m) => ({ default: m.DateTimeTile })));
const DeclarativeTile = lazy(() => import('./components/DeclarativeTile').then((m) => ({ default: m.DeclarativeTile })));
const MissingTileCard = lazy(() => import('./components/MissingTileCard').then((m) => ({ default: m.MissingTileCard })));
const MarketView = lazy(() => import('./market/MarketView').then((m) => ({ default: m.MarketView })));
const PublishLayout = lazy(() => import('./library/PublishLayout').then((m) => ({ default: m.PublishLayout })));
const ProfileView = lazy(() => import('./profile/ProfileView').then((m) => ({ default: m.ProfileView })));
const CommunityView = lazy(() => import('./community/CommunityView').then((m) => ({ default: m.CommunityView })));
const AdminPanel = lazy(() => import('./admin/AdminPanel').then((m) => ({ default: m.AdminPanel })));
const NotificationsPanel = lazy(() => import('./community/NotificationsPanel').then((m) => ({ default: m.NotificationsPanel })));

interface VizColorOverride {
  enabled: boolean;
  accent: string;
  accent2: string;
}

interface TweakState extends Record<string, unknown> {
  vizMode: VizMode;
  accentTheme: AccentTheme;
  density: Density;
  vizArtBg: boolean;
  /** What the visualizer listens to — the whole system mix, or a strict
   *  include list of up to MAX_AUDIO_APPS apps. See state/audioSource.ts. */
  vizAudioSource: AudioSource;
  /** Per-source input gain, keyed by `sourceKey(vizAudioSource)`. Replaces
   *  the old single `vizSensitivity` scalar (migrated in migrateTweaks
   *  below) so switching sources doesn't clobber a tuned gain. */
  vizSensitivityBySource: Record<string, number>;
  vizSmoothing: number;
  /** Adaptive gain (0.8.6): boost quiet sources so reactivity doesn't depend
   *  on app volume. Boost-only, so loud playback is unchanged. */
  vizAutoGain: boolean;
  vizColorOverride: VizColorOverride;
  lyricsOverlayEnabled: boolean;
  /** When true AND there's at least one bookmark, the viz tile renders the
   *  streaming-browser launchpad / child webview instead of the audio
   *  visualizer. The viz surface and album-art backdrop are skipped (and
   *  `paused` flips on) to save GPU when a child webview is active. */
  videoEnabled: boolean;
  /** User-editable launchpad cards. Persisted via Tweaks. */
  videoBookmarks: Bookmark[];
  /** URL currently loaded in the Tauri child webview, or null when the
   *  launchpad grid is showing. */
  videoCurrentUrl: string | null;
  perfMode: 'uncapped' | 'high' | 'balanced' | 'battery' | 'custom';
  /** The three knobs behind the perfMode presets, exposed individually when
   *  perfMode === 'custom' (0.9.1). Ignored under any named preset — choosing
   *  a preset overrides them without erasing the saved values, so flipping
   *  back to Custom restores the user's tuning. fps 0 = uncapped; dpr is a
   *  cap, clamped to the real devicePixelRatio at apply time. */
  perfCustomFps: number;
  perfCustomDpr: number;
  perfCustomAudioHz: number;
  /** Stepping back while a game is fullscreen or on battery — see
   *  state/powerMode.ts. Never changes perfMode itself. */
  gameMode: GameMode;
  gameModeIgnore: string;
  savePower: boolean;
  /** When true, mounts the perf-debug HUD and starts long-task / GPU spike
   *  instrumentation. Off by default; flip from Settings when investigating
   *  GPU spikes. */
  /** System-wide EQ via Equalizer APO (0.9.2). Bands are dB gains for the
   *  10 ISO octave bands 31.5 Hz–16 kHz; applied by Rust's eq_apply. */
  eqEnabled: boolean;
  eqBands: number[];
  /** Interface scale (0.9.5): webview zoom factor, 0.75–1.5, default 1.
   *  Browser-zoom semantics — every CSS px scales uniformly, so all layout
   *  math (chrome bars, renderRectFrac, pointer fractions) stays consistent
   *  by construction. Scaling DOWN is the lower-resolution-monitor request:
   *  more content fits, chrome included. */
  uiScale: number;
  /** Interface animation: follow the system, always, or reduced. A string
   *  because it round-trips saved JSON; see state/motion.ts. */
  motion: string;
  /** Calmer visualizers (state/calmViz.ts). */
  vizReduceFlashing: boolean;
  /** The flashing notice has been shown: on setup's first step, or answered on
   *  the visualizer tile by anyone who never saw setup. */
  flashNoticeSeen: boolean;
  /** Calmer visuals have been offered because reduced motion is on. */
  calmOfferSeen: boolean;
  perfDebug: boolean;
  /** When true, the small live/fps/levels readout overlays the viz. Off by
   *  default — only useful for diagnosing why a viz isn't reacting. */
  audioDebug: boolean;
  /** When true, the window close button hides to the system tray instead of
   *  quitting the app. Quit is then only available from the tray menu. */
  closeToTray: boolean;
  /** Start in the tray when Windows or macOS starts the app at sign-in. Read
   *  by Rust before this page exists (src-tauri/src/main_window.rs). */
  startInTray: boolean;
  /** True once the user has said what closing the window should do — see
   *  CloseChoiceDialog. */
  closeChoiceMade: boolean;
  /** Discord Rich Presence (0.9.13): publish 2ndMonitor + now-playing on
   *  the user's Discord profile over the existing RPC session. */
  discordRichPresence: boolean;
  /** The user has answered the Discord tile's one-time question, or had
   *  already turned Rich Presence off. See state/richPresence.ts. */
  discordPresenceAsked: boolean;
  /** Also name what browsers and video players are playing. */
  discordPresenceAllSources: boolean;
  /** Send track titles to LRCLIB for lyrics, and whether to do that for
   *  browsers and other apps too. See src-tauri/src/lyrics.rs. */
  lyricsOnline: boolean;
  lyricsAllSources: boolean;
  /** Liquid glass: translucent surfaces + Windows acrylic behind the
   *  transparent window. Off by default — glass off must render
   *  pixel-identical to pre-0.6.6 (see state/theme.ts). */
  glassEnabled: boolean;
  /** 0–100. 0 = clear glass (acrylic cleared), 100 = most opaque frosted. */
  glassStrength: number;
  /** Application-wide surface theme (0.9.7) — see state/appTheme.ts. Typed
   *  as string because the value round-trips through persisted JSON; every
   *  read goes through resolveSurfaceTheme, so corrupt saves degrade to
   *  'default', never crash. */
  surfaceTheme: string;
  todos: Todo[];
  /** Hub-wide alerts for due todos and for Pomodoro phases. */
  alertTodos: boolean;
  alertPomodoro: boolean;
  weatherLocation: WeatherLocation;
  pomodoro: { state: PomodoroState; settings: PomodoroSettings };
  /** Virtual pet meters + timestamps — see state/pet.ts. Persisted JSON is
   *  re-hydrated by the tile on every read, so a partial/corrupt object
   *  degrades to a fresh pet rather than crashing. */
  pet: PetState;
  // Profile system: layout + tile visibility live INSIDE the active profile.
  profiles: Profile[];
  activeProfileId: string;
  profileAutomation: ProfileAutomation;
  onboardingDone: boolean;
  /** The catalog removal list — see state/removedContent.ts. Keys of the form
   *  `${kind}:${id}`. A bundle's key stays here after its folder is deleted,
   *  which is the tombstone that stops a later seed sync from reinstalling
   *  it. Travels with settings export/import like any other tweak. */
  catalogRemoved: string[];
  /** One-time pile repair (0.6.7): true once repairPileTiles has run over
   *  every profile/orientation during tweaks hydration. The repair is
   *  idempotent by nature; the flag exists so it can never re-fire against
   *  future false positives. */
  pileRepaired: boolean;
  /** Auto-hide top bar (0.6.7): the top chrome slides up out of view until
   *  the mouse hits the top edge. Pinned open while any bar-anchored overlay
   *  is up — see state/topBar.ts. Off by default. */
  autoHideTopBar: boolean;
  /** Streamer mode (0.7.1 §2): hides maps, location text and the private text
   *  listed in state/streamer.ts, so a screenshare can't reveal them. Pure
   *  presentation — data, settings, and polling are untouched. Off by default. */
  streamerMode: boolean;
  /** Platform-wide clock format (0.7.2 §3). 'system' follows the OS locale —
   *  today's behavior, so existing installs see no change. */
  clockFormat: ClockFormatSetting;
  /** Platform-wide temperature unit (0.7.2 §3). 'system' resolves by locale
   *  (en-US → °F, most others → °C) — see state/units.ts. */
  tempUnit: TempUnitSetting;
  /** Platform-wide wind-speed unit (0.8.1). 'system' resolves by locale
   *  (US/UK → mph, most others → km/h) — see state/units.ts. */
  windUnit: WindUnitSetting;
  /** Edit-mode helper toggles (0.8.5). Persisted because they were local
   *  state before and reset to on every time edit mode reopened, so anyone who
   *  preferred the grid off had to turn it off on every single visit. */
  editSnap: boolean;
  editGuides: boolean;
  editGrid: boolean;
  /** The edit-mode shortcut hint has been dismissed. */
  editHintSeen: boolean;
  /** Shortcuts that work while another program has the focus. Read through
   *  parseGlobalHotkeys (state/globalHotkeys.ts). */
  globalHotkeys: GlobalHotkeys;
}

/** How long the viz surface will wait for boot seeding before giving up and
 *  resolving against whatever is installed so far. Only reached if `seed_sync`
 *  never settles at all — the normal success and failure paths both latch
 *  immediately. Generous enough that a slow disk unzipping ~30 seed bundles
 *  finishes first, short enough that a hung invoke is a blink, not a session. */
const SEED_SETTLE_WATCHDOG_MS = 8_000;

/** In px before interface scale. Windows this short were not possible before
 *  0.9.24, so nobody's existing window changes. */
const SHORT_CANVAS_PX = 540;

const TWEAK_DEFAULTS: TweakState = {
  // Bars is a bundle now, not a built-in — this names the seed zip that
  // `seed_sync` installs on first run, so an out-of-the-box install still
  // opens on the classic spectrum analyzer rather than the MilkDrop engine.
  // It is a *preference*, not a guarantee: if the bundle isn't there (seeding
  // hasn't finished, or the user removed it) HiFiVizSurface resolves against
  // the live catalog instead. Nothing downstream may assume this id exists.
  vizMode: 'bundle:bars',
  accentTheme: 'auto',
  density: 'compact',
  vizArtBg: false,
  vizAudioSource: { mode: 'mix' },
  vizSensitivityBySource: {},
  vizSmoothing: 0.0,
  vizAutoGain: true,
  vizColorOverride: { enabled: false, accent: '#a78bfa', accent2: '#ec4899' },
  lyricsOverlayEnabled: true,
  videoEnabled: false,
  videoBookmarks: defaultBookmarks(),
  videoCurrentUrl: null,
  perfMode: 'balanced',
  // Custom-mode knobs seed from the Balanced preset; missing on old saves
  // (they merge in from these defaults — the migrateTweaks pattern's "new
  // field" case needs no explicit migration step).
  perfCustomFps: 60,
  perfCustomDpr: 1.0,
  perfCustomAudioHz: 30,
  gameMode: 'ease',
  gameModeIgnore: '',
  savePower: true,
  eqEnabled: false,
  eqBands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  uiScale: 1,
  motion: 'system',
  vizReduceFlashing: false,
  flashNoticeSeen: false,
  calmOfferSeen: false,
  perfDebug: false,
  audioDebug: false,
  closeToTray: true,
  startInTray: false,
  closeChoiceMade: false,
  discordRichPresence: false,
  discordPresenceAsked: false,
  discordPresenceAllSources: false,
  lyricsOnline: true,
  lyricsAllSources: false,
  glassEnabled: false,
  glassStrength: DEFAULT_GLASS_STRENGTH,
  surfaceTheme: 'default',
  todos: [],
  alertTodos: true,
  alertPomodoro: true,
  weatherLocation: PLACEHOLDER_LOCATION,
  pomodoro: {
    state: { ...DEFAULT_POMODORO_STATE },
    settings: { ...DEFAULT_POMODORO_SETTINGS },
  },
  pet: { ...DEFAULT_PET_STATE },
  profiles: [],
  activeProfileId: '',
  profileAutomation: DEFAULT_AUTOMATION,
  onboardingDone: false,
  catalogRemoved: [],
  pileRepaired: false,
  autoHideTopBar: false,
  streamerMode: false,
  clockFormat: 'system',
  tempUnit: 'system',
  windUnit: 'system',
  // All three default true — the pre-0.8.5 behaviour.
  editSnap: true,
  editGuides: true,
  editGrid: true,
  editHintSeen: false,
  globalHotkeys: {},
};


/** Migration: legacy shape (top-level `layout`/`hidden`, no `profiles`) → new
 *  profile-shaped state. Idempotent: returns input unchanged if already migrated. */
function migrateTweaks(loaded: Record<string, unknown>): Record<string, unknown> {
  // Old `quality` perfMode was renamed to `uncapped`. Same behavior; just clearer label.
  if (loaded.perfMode === 'quality') {
    loaded.perfMode = 'uncapped';
  }
  // All 27 formerly-built-in viz styles were retired from the binary and now
  // live in the shop as `bundle:` ids. A saved selection naming one of them is
  // rewritten here so it keeps working the moment its seed zip installs; until
  // then HiFiVizSurface renders whatever else is in the catalog.
  //
  // `remapRetiredVizMode` returns null only when handed an empty style table,
  // which the compile-time one never is — keep the saved value in that case
  // rather than substituting a constant, which is exactly the hardcoded-'bars'
  // trap this wave removed.
  if (typeof loaded.vizMode === 'string') {
    loaded.vizMode = remapRetiredVizMode(loaded.vizMode) ?? loaded.vizMode;
  }
  // Audio-source sensitivity (added 2026-08): the old single `vizSensitivity`
  // scalar becomes the 'mix' entry of the new per-source map, so upgrading
  // doesn't reset anyone's tuned gain. Runs once — a saved
  // `vizSensitivityBySource` (even `{}`) means this already happened.
  if (loaded.vizSensitivityBySource === undefined && loaded.vizSensitivity !== undefined) {
    loaded.vizSensitivityBySource = migrateSensitivity(loaded.vizSensitivity);
    delete loaded.vizSensitivity;
  }
  // Audio multiselect (0.6.6): the 0.6.4 single-app source becomes a strict
  // include list. `only:x` → `apps:[x]`; `except:x` → `mix` (no equivalent —
  // the changelog notes the downgrade). Saved `only:` sensitivity keys are
  // respelled `apps:` inside migrateSensitivity. Both migrations are
  // idempotent, so re-running on already-migrated state is a no-op.
  if (loaded.vizAudioSource !== undefined) {
    loaded.vizAudioSource = migrateAudioSource(loaded.vizAudioSource);
  }
  if (loaded.vizSensitivityBySource !== undefined) {
    loaded.vizSensitivityBySource = migrateSensitivity(loaded.vizSensitivityBySource);
  }
  migratePresence(loaded);
  if (loaded.pomodoro !== undefined) loaded.pomodoro = cleanPomodoro(loaded.pomodoro);
  const profilesField = loaded.profiles;
  // True first launch: nothing was loaded from disk at all (no profiles, no
  // legacy layout, no todos). Used below to seed demo todos.
  const isFirstLaunch = !loaded.profiles && !loaded.todos && !loaded.layout;

  let result: Record<string, unknown>;
  if (Array.isArray(profilesField) && profilesField.length > 0) {
    result = loaded;
  } else {
    const legacyLayout = (loaded.layout as Layout | undefined) ?? {};
    const legacyHidden = (loaded.hidden as Partial<Record<TileType, boolean>> | undefined) ?? {};
    const next: Record<string, unknown> = { ...loaded };
    delete next.layout;
    delete next.hidden;

    // Curated starter sets, not the full catalog — seeding with empty
    // layout/hidden used to place every tile type (28 overlapping tiles).
    // A user with real legacy layout data keeps it as their Work profile;
    // Gaming/Chill are always fresh starters either way.
    const starters = isPhone
      ? seedPhoneProfiles({ w: window.innerWidth, h: window.innerHeight })
      : seedStarterProfiles();
    const hasLegacyLayout = Object.keys(legacyLayout).length > 0 || Object.keys(legacyHidden).length > 0;
    const seeded: Profile[] = hasLegacyLayout
      ? [
          migrateLegacyProfileToOrientations({
            id: newId(), name: 'Work', color: PROFILE_DEFAULT_COLORS[0]!,
            layout: legacyLayout, hidden: legacyHidden,
          }),
          starters[1]!,
          starters[2]!,
        ]
      : starters;
    next.profiles = seeded;
    next.activeProfileId = seeded[0]!.id;

    // Seed two demo todos on absolute-first launch (only when nothing was loaded)
    // so the Notes tile isn't empty when a friend opens the app.
    if (isFirstLaunch) {
      next.todos = [
        { id: newId(), text: 'Try the expand button on the visualizer for immersive mode', done: false, createdAt: Date.now() - 2000 },
        { id: newId(), text: 'Press V to cycle visualizer styles', done: false, createdAt: Date.now() - 1000 },
      ];
    }
    result = next;
  }

  // Orientation migration: profiles loaded from disk in legacy shape (no `landscape`/
  // `portrait`) get fraction-converted to the orientation-aware shape. Idempotent —
  // already-migrated profiles pass through unchanged. Runs BEFORE mixer migration
  // so the latter can read `p.landscape.layout`.
  if (!result.orientation_migration_v1) {
    const profiles = result.profiles as Array<Record<string, unknown>> | undefined;
    if (profiles) {
      result.profiles = profiles.map((p) =>
        migrateLegacyProfileToOrientations(p as Parameters<typeof migrateLegacyProfileToOrientations>[0])
      );
    }
    result.orientation_migration_v1 = true;
  }

  // Mixer tile (added 2026-05): hide it on profiles that already have a saved
  // layout — those rail positions were anchored before the new tile existed,
  // so auto-inserting would visually overlap them. Fresh installs and brand-new
  // profiles get the mixer visible by default. Idempotent via flag.
  if (!result.mixer_migration_v1) {
    const profiles = result.profiles as Array<Record<string, unknown>> | undefined;
    if (profiles) {
      result.profiles = profiles.map((p) => {
        const landscape = p.landscape as { layout?: Layout; hidden?: Partial<Record<TileType, boolean>> } | undefined;
        const hasCustomLandscape = Object.keys(landscape?.layout ?? {}).length > 0;
        if (!hasCustomLandscape) return p;
        return {
          ...p,
          landscape: { ...landscape, hidden: { ...landscape?.hidden, mixer: true } },
        };
      });
    }
    result.mixer_migration_v1 = true;
  }

  // Tile-array migration: each orientation's {layout, hidden} becomes {tiles}.
  // Idempotent via the v1 flag. Defensive fallback: if migration produces an
  // empty array but the source had data, use full defaults.
  if (!result.tile_array_migration_v1) {
    const profiles = result.profiles as Array<Record<string, unknown>> | undefined;
    if (profiles) {
      result.profiles = profiles.map((p) => {
        const profile = p as Record<string, unknown>;
        const migrateOrientation = (
          slotRaw: unknown,
          defaults: Record<TileType, Rect>,
        ): { tiles: TileInstance[] } => {
          const slot = slotRaw as { layout?: Layout; hidden?: Partial<Record<TileType, boolean>>; tiles?: TileInstance[] } | undefined;
          if (slot?.tiles) return { tiles: slot.tiles };
          const layout = slot?.layout ?? {};
          const hidden = slot?.hidden ?? {};
          let tiles = migrateLayoutHiddenToTiles(layout, hidden, defaults);
          const hadData = Object.keys(layout).length > 0 || Object.keys(hidden).length > 0;
          if (tiles.length === 0 && hadData) {
            tiles = ALL_TILE_TYPES.map((type) => ({
              instanceId: newId(), type, rect: defaults[type],
            }));
          }
          return { tiles };
        };
        return {
          ...profile,
          landscape: migrateOrientation(profile.landscape, DEFAULT_LANDSCAPE_LAYOUT),
          portrait: migrateOrientation(profile.portrait, DEFAULT_PORTRAIT_LAYOUT),
        };
      });
    }
    result.tile_array_migration_v1 = true;
  }

  // Three built-ins retired in favor of published bundles (quote, word of the
  // day, daily challenge). A saved tile instance naming one is rewritten to
  // its bundle id on every load, so an existing placement keeps working the
  // moment the bundle is installed — and falls back to MissingTileCard via
  // renderTile's default case until it is. Mirrors the vizMode remap above.
  {
    const profiles = result.profiles as Array<Record<string, unknown>> | undefined;
    if (profiles) {
      result.profiles = profiles.map((p) => {
        const profile = p as Record<string, unknown>;
        const remapOrientation = (slotRaw: unknown): unknown => {
          const slot = slotRaw as { tiles?: TileInstance[] } | undefined;
          if (!slot?.tiles) return slotRaw;
          return {
            ...slot,
            tiles: slot.tiles.map((inst) => ({
              ...inst,
              type: remapRetiredTileType(inst.type) as TileType,
            })),
          };
        };
        return {
          ...profile,
          landscape: remapOrientation(profile.landscape),
          portrait: remapOrientation(profile.portrait),
        };
      });
    }
  }

  // Pile repair (0.6.7 §1): profiles that existed before the 0.6.1 seeding
  // fix carry junk tiles the old every-type-at-defaults bug materialized —
  // stacked at their exact default rects, overlapping each other (portrait
  // was hit worst). Remove every tile matching that pile signature, once,
  // for every profile and orientation. Must run AFTER the tile-array
  // migration (it needs `tiles`) and AFTER the retired-type remap (so
  // retired junk is compared against the shared bundle default rect).
  // Starter/arranged layouts are untouched by construction — see
  // repairPileTiles' threshold and signature rules in state/layout.ts.
  if (!result.pileRepaired) {
    const profiles = result.profiles as Array<Record<string, unknown>> | undefined;
    if (profiles) {
      result.profiles = profiles.map((p) => {
        const profile = p as Record<string, unknown>;
        const repairOrientation = (
          slotRaw: unknown,
          defaults: Record<BuiltinTileType, Rect>,
          bundleDefault: Rect,
        ): unknown => {
          const slot = slotRaw as { tiles?: TileInstance[] } | undefined;
          if (!slot?.tiles) return slotRaw;
          return { ...slot, tiles: repairPileTiles(slot.tiles, defaults, bundleDefault) };
        };
        return {
          ...profile,
          landscape: repairOrientation(profile.landscape, DEFAULT_LANDSCAPE_LAYOUT, DEFAULT_BUNDLE_TILE_RECT.landscape),
          portrait: repairOrientation(profile.portrait, DEFAULT_PORTRAIT_LAYOUT, DEFAULT_BUNDLE_TILE_RECT.portrait),
        };
      });
    }
    result.pileRepaired = true;
  }

  return result;
}

export default function App() {
  const [t, setTweak, replaceTweaks, tweaksHydrated, tweaksStorage] = useTweaks<TweakState>(TWEAK_DEFAULTS, { migrate: migrateTweaks, validate: storedProblem, sidecar: tileData, onUnsaved: reportUnsaved });
  useSaveOnReconnect(tweaksStorage);
  const saveProfiles = useCallback((profiles: Profile[]) => setTweak('profiles', profiles), [setTweak]);
  const layoutHistory = useLayoutHistory(t.profiles, saveProfiles, tweaksHydrated);
  const setProfiles = layoutHistory.setProfiles;
  const endLayoutGroup = layoutHistory.endGroup;
  // Gain for whatever vizAudioSource currently points at — falls back to
  // DEFAULT_SENSITIVITY the first time a given source is picked.
  const savedSensitivity = effectiveSensitivity(t.vizSensitivityBySource, t.vizAudioSource);
  const vizSensitivity = t.vizReduceFlashing ? calmSensitivity(savedSensitivity) : savedSensitivity;
  const vizSmoothing = t.vizReduceFlashing ? calmSmoothing(t.vizSmoothing) : t.vizSmoothing;
  useEffect(() => {
    // Wait for the disk hydrate before deciding storage is truly empty —
    // seeding off the pre-hydrate defaults would race an existing profile
    // list loading from the Tauri file.
    if (!tweaksHydrated) return;
    if (t.profiles.length > 0 && t.activeProfileId) return;
    // A newly paired phone gets phone-sized starters and skips the desktop
    // welcome flow (its profile cards describe monitor layouts).
    const seeded = isPhone
      ? seedPhoneProfiles({ w: window.innerWidth, h: window.innerHeight })
      : seedStarterProfiles();
    setProfiles(seeded);
    setTweak('activeProfileId', seeded[0]!.id);
    if (isPhone) { setTweak('onboardingDone', true); setTweak('density', 'compact'); }
  }, [tweaksHydrated, t.profiles.length, t.activeProfileId, setTweak]);

  // First-ever launch: auto-open onboarding once the profile system is ready
  // and the hydrate settled without onboardingDone. This used to run once on
  // mount with [] deps — on a fresh install profiles are seeded AFTER mount,
  // so the check always saw an empty list and onboarding never appeared.
  // The ref limits the auto-trigger to once per session so a later profiles
  // change can't re-open it after the user dismissed it with Esc; "Replay
  // onboarding" in Settings opens it directly and doesn't go through here.
  const onboardingAutoShownRef = useRef(false);
  useEffect(() => {
    if (onboardingAutoShownRef.current || !tweaksHydrated) return;
    if (!isPhone && !t.onboardingDone && t.profiles.length > 0 && t.activeProfileId) {
      onboardingAutoShownRef.current = true;
      setShowOnboarding(true);
    }
  }, [tweaksHydrated, t.onboardingDone, t.profiles.length, t.activeProfileId]);
  const [editMode, setEditMode] = useState(false);

  const [showSwitcher, setShowSwitcher] = useState(false);
  const [showPublish, setShowPublish] = useState(false);
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [showGallery, setShowGallery] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [importPlan, setImportPlan] = useState<ImportPlan | null>(null);
  const [showBackups, setShowBackups] = useState(false);
  const [showReport, setShowReport] = useState(false);
  /** Everything as it was before the last import or restore, while its Undo is on offer. */
  const [settingsUndo, setSettingsUndo] = useState<{ label: string; before: TweakState; at: number } | null>(null);
  // Which category Settings opens on; undefined = its default.
  const [settingsPane, setSettingsPane] = useState<string | undefined>(undefined);
  useEffect(() => { if (!showSettings) setSettingsPane(undefined); }, [showSettings]);
  // Settings reads its category once, so asking again while it is open remounts it.
  const [settingsVisit, setSettingsVisit] = useState(0);
  const [settingsRow, setSettingsRow] = useState<string | undefined>(undefined);
  useEffect(() => { if (!showSettings) setSettingsRow(undefined); }, [showSettings]);
  const openSettingsAt = (pane?: string, row?: string) => {
    setSettingsPane(pane); setSettingsRow(row); setSettingsVisit((n) => n + 1); setShowSettings(true);
  };
  const [showPalette, setShowPalette] = useState(false);
  // A style being tried on in the palette. Never saved.
  const [vizPreview, setVizPreview] = useState<VizMode | null>(null);
  const [showContentLibrary, setShowContentLibrary] = useState(false);
  // Text a Settings search handed over to the library. Cleared on close.
  const [librarySearch, setLibrarySearch] = useState('');
  useEffect(() => { if (!showContentLibrary) setLibrarySearch(''); }, [showContentLibrary]);
  // Market v2's full-bleed store. Deliberately one boolean beside the Content
  // Library's — the store is a sibling surface, not a mode of that modal.
  const [showMarket, setShowMarket] = useState(false);
  // The profile popout — sign-in, registration, handle, creator profile.
  // Lived in Settings until 0.9.0; becoming a creator is not a preference.
  const [showProfile, setShowProfile] = useState(false);
  // The community home: creator directory, forum, shoutbox.
  const [showCommunity, setShowCommunity] = useState(false);
  // The staff panel.  only decides whether the BUTTON exists — the
  // server refuses every action on its own (server/src/roles.rs), so a
  // modified client that forces the panel open gets a wall of 403s.
  const [showAdmin, setShowAdmin] = useState(false);
  const [isStaff, setIsStaff] = useState(false);
  const [showNotifications, setShowNotifications] = useState(false);
  const [unread, setUnread] = useState(0);
  // Set when the community sends us to someone's creator page.
  const [marketCreator, setMarketCreator] = useState<string | null>(null);

  // The unread count. Polled slowly — a badge is ambient, and every mounted
  // copy is load on a self-hosted box. Silent on failure: a missing badge is
  // better than an error over a number.
  useEffect(() => {
    let cancelled = false;
    const tick = () => {
      if (cancelled || document.hidden) return;
      void import('./state/social')
        .then((m) => m.fetchNotifications())
        .then((r) => { if (!cancelled) setUnread(r.unread); })
        .catch(() => {});
    };
    tick();
    const timer = setInterval(tick, 60_000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [showNotifications]);

  useEffect(() => {
    let cancelled = false;
    void import('./state/staff')
      .then((m) => m.fetchStaffRole())
      .then((caps) => { if (!cancelled) setIsStaff(!!caps); })
      .catch(() => { if (!cancelled) setIsStaff(false); });
    return () => { cancelled = true; };
  }, []);
  // Set when the Store was opened from something of one kind — the MilkDrop
  // picker, the visualizer gallery, a filtered Library — so it opens filtered
  // to that kind. Reset on close so the next plain open starts at Discover.
  const [marketKind, setMarketKind] = useState<CatalogKind | null>(null);
  // What the Library was being searched for, handed over with the kind.
  const [marketQuery, setMarketQuery] = useState('');
  useEffect(() => { if (!showMarket) setMarketQuery(''); }, [showMarket]);
  const openMarket = (kind: CatalogKind | null = null, query = '') => { setMarketKind(kind); setMarketQuery(query); setShowMarket(true); };
  // Which section the next Library opens on. Cleared when it closes, so a
  // plain open starts at Installed.
  const [librarySection, setLibrarySection] = useState<LibrarySection | undefined>();
  useEffect(() => { if (!showContentLibrary) setLibrarySection(undefined); }, [showContentLibrary]);
  // Opened to add a tile, so it starts on tiles rather than everything.
  const [libraryForTiles, setLibraryForTiles] = useState(false);
  useEffect(() => { if (!showContentLibrary) setLibraryForTiles(false); }, [showContentLibrary]);
  const openTileLibrary = () => { setLibraryForTiles(true); setShowContentLibrary(true); };
  const contentUpdates = useContentUpdateCount({
    enabled: tweaksHydrated && !isPhone, removed: t.catalogRemoved,
    recountKey: showMarket || showContentLibrary,
  });
  const [showShortcuts, setShowShortcuts] = useState(false);
  // One undo on offer at a time (Hide in the Library, a deleted profile,
  // restored bookmarks). Its closure must read live state, not the state from
  // when the offer was made.
  const [undoOffer, setUndoOffer] = useState<UndoOffer | null>(null);
  // Both undo notices sit in the same spot, so the newer one replaces the other.
  const offerUndo = (offer: UndoOffer) => { setSettingsUndo(null); setUndoOffer(offer); };
  const offerSettingsUndo = (undo: NonNullable<typeof settingsUndo>) => { setUndoOffer(null); setSettingsUndo(undo); };
  const liveTweaksRef = useRef(t);
  liveTweaksRef.current = t;
  // Auto-hide top bar (0.6.7 §3). `topBarRevealed` is true while the pointer
  // is holding the bar open — set on reveal-strip or bar pointerenter,
  // cleared on bar pointerleave.
  const [topBarRevealed, setTopBarRevealed] = useState(false);
  // Mirror of TopChrome's LOCAL ⋯-menu open state, reported up via
  // onMenuOpenChange. The pin decision (state/topBar.ts) composes App-level
  // overlay flags with this bar-local one; App owns the composed decision.
  const [topBarMenuOpen, setTopBarMenuOpen] = useState(false);
  const [selectedInstanceId, setSelectedInstanceId] = useState<string>('');
  // The tile opened large over the others. A way of looking, never saved.
  const [enlargedId, setEnlargedId] = useState<string | null>(null);
  // While it travels, the native video view (which cannot be scaled) is hidden.
  const [enlargeMoving, setEnlargeMoving] = useState(false);
  const enlarge = (id: string | null) => { setEnlargedId(id); setEnlargeMoving(true); };
  useEffect(() => {
    if (!enlargeMoving) return;
    const timer = setTimeout(() => setEnlargeMoving(false), exitMs(ENLARGE_MS) + 40);
    return () => clearTimeout(timer);
  }, [enlargeMoving, enlargedId]);
  const enlargedRef = useRef(enlargedId);
  enlargedRef.current = enlargedId;
  // Transient "theme synced" toast: holds the track title being announced, or
  // null when hidden. Set by the effect below when accent is track-linked and
  // the title changes; auto-cleared after 2s.
  const [themeToast, setThemeToast] = useState<string | null>(null);
  const { styles: vizStyles, loaded: vizStylesLoaded } = useVizStyles(t.catalogRemoved);
  const { entries: tileCatalog, loaded: tileCatalogLoaded } = useTileCatalog(t.catalogRemoved);
  const spectrumRef = useSpectrumRef();
  useSpectrumDemand(false); // the root only listens; whatever draws it asks for it
  const power = usePower(t);
  const { track: livePlaying, playback: livePlayback, sourceAppId: liveSourceAppId } = useNowPlaying();
  // null until something actually plays in this run — every consumer shows its
  // own empty state rather than a made-up song.
  const track: Track | null = livePlaying;

  // ?? auto: a persisted accentTheme the map doesn't know (corrupt save, or
  // a downgrade from a version that had more palettes) must not crash boot.
  const palette = ACCENT_PALETTES[t.accentTheme] ?? ACCENT_PALETTES.auto;
  const accent = palette.accent ?? track?.accent ?? IDLE_ACCENTS.accent;
  const accent2 = palette.accent2 ?? track?.accent2 ?? IDLE_ACCENTS.accent2;
  const accentLinked = t.accentTheme === 'auto';

  // ── Discord Rich Presence (0.9.13) ─────────────────────────────────────
  // Publishes over the existing RPC session; every failure is silent by
  // design (Discord closed / not connected is normal, not an error). The
  // 1.5s debounce keeps rapid track skips from spamming SET_ACTIVITY, and
  // the key comparison means steady playback posts nothing. The key is what
  // Discord is known to be showing: null until a publish has succeeded, and
  // again whenever the connection drops, so reconnecting publishes afresh.
  const richPresenceKeyRef = useRef<string | null>(null);
  const discordRpcConnected = useDiscordRpcConnected();
  useEffect(() => {
    // The PC's Discord status belongs to the desktop, not to a phone viewing it.
    if (isPhone) return;
    if (!discordRpcConnected) { richPresenceKeyRef.current = null; return; }
    const activity = presenceActivity({
      enabled: t.discordRichPresence,
      allSources: t.discordPresenceAllSources,
      playing: livePlayback?.playing === true,
      title: track?.title ?? '',
      artist: track?.artist ?? '',
      sourceAppId: liveSourceAppId,
    });
    const key = JSON.stringify(activity);
    if (key === richPresenceKeyRef.current) return;
    let cancelled = false;
    const id = setTimeout(() => {
      void (async () => {
        try {
          const { invoke } = await import('@tauri-apps/api/core');
          richPresenceKeyRef.current = null;
          await invoke('discord_rpc_set_activity', activity === null ? {} : {
            ...activity,
            startMs: activity.state !== null
              ? Date.now() - Math.round((livePlayback?.positionAtSync ?? 0) * 1000)
              : null,
          });
          if (!cancelled) richPresenceKeyRef.current = key;
        } catch { /* RPC not connected — silent, retried on the next change */ }
      })();
    }, 1500);
    return () => { cancelled = true; clearTimeout(id); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [discordRpcConnected, t.discordRichPresence, t.discordPresenceAllSources, track?.title, track?.artist, livePlayback?.playing, liveSourceAppId]);
  // Lyrics lookups are the PC's to switch; a phone only adds demand.
  useEffect(() => {
    if (isPhone || !tweaksHydrated) return;
    setLyricsPolicy(t.lyricsOnline, t.lyricsAllSources).catch((err) => console.warn('lyrics policy failed', err));
  }, [tweaksHydrated, t.lyricsOnline, t.lyricsAllSources]);
  const vizAccent  = t.vizColorOverride.enabled ? t.vizColorOverride.accent  : accent;
  const vizAccent2 = t.vizColorOverride.enabled ? t.vizColorOverride.accent2 : accent2;

  useEffect(() => {
    document.documentElement.style.setProperty('--accent', accent);
    document.documentElement.style.setProperty('--accent2', accent2);
  }, [accent, accent2]);

  // Theme-sync toast: when the accent follows the track ("auto" theme) and the
  // track title changes, announce it for 2 seconds. Skips the initial mount
  // and the first song after silence (prev === null). Timer is cleared on re-fire
  // and unmount via the effect cleanup.
  const prevToastTitleRef = useRef<string | null>(null);
  useEffect(() => {
    const prev = prevToastTitleRef.current;
    const title = track?.title ?? null;
    prevToastTitleRef.current = title;
    if (!accentLinked || prev === null || title === null || prev === title) return;
    setThemeToast(title);
    const id = setTimeout(() => setThemeToast(null), 2000);
    return () => clearTimeout(id);
  }, [accentLinked, track?.title]);

  // Perf-debug instrumentation: enable/disable the long-task observer +
  // ResizeObserver-wrap + window-resize counter as the user toggles. When off,
  // every record* call short-circuits, so the data feeds below cost ~nothing.
  useEffect(() => {
    if (t.perfDebug) perfDebug.enable();
    else perfDebug.disable();
  }, [t.perfDebug]);
  useDisplayRateSampler(t.perfDebug);

  // The close-to-tray question, asked once. 'closing' holds up the X button;
  // 'returned' explains a window that already hid itself.
  const [closeChoice, setCloseChoice] = useState<'closing' | 'returned' | null>(null);
  const cancelCloseChoice = useCallback(() => setCloseChoice(null), []);
  const closeWindow = async () => {
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      await getCurrentWindow().close();
    } catch { /* browser dev */ }
  };
  const answerCloseChoice = async (keep: boolean) => {
    const closing = closeChoice === 'closing';
    setCloseChoice(null);
    setTweak('closeToTray', keep);
    setTweak('closeChoiceMade', true);
    if (!closing) return;
    if (!keep) {
      // Quitting is an ordinary close with the tray flag off. Save first: the
      // process is gone before the debounced write would run.
      await flushTweaks();
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('set_close_to_tray', { enabled: false });
      } catch { /* browser dev */ }
    }
    await closeWindow();
  };

  // Mirror the close-to-tray tweak into the Rust runtime flag that the
  // window's CloseRequested handler reads. Browser dev has no Tauri backend.
  // Like the other pushes below it waits for the saved settings, or every launch
  // would first send the defaults.
  useEffect(() => {
    if (isPhone || !tweaksHydrated) return;
    (async () => {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('set_close_to_tray', { enabled: t.closeToTray });
      } catch { /* browser dev — no tauri */ }
    })();
  }, [tweaksHydrated, t.closeToTray]);

  // Liquid glass: stamp the surface tokens on :root immediately (cheap — this
  // is what makes the strength slider feel live) and mirror the acrylic state
  // to the OS, debounced so a slider drag doesn't spam DWM once per
  // pointermove. Runs on mount too, so a persisted glass-on state is applied
  // right after tweaks hydrate (there is a brief opaque first paint before
  // hydration flips glassEnabled — acceptable, it matches today's boot frame).
  // Live glass settings, readable from callbacks (the F11 handler) without
  // making them depend on the tweak values.
  // Off in safe mode, and wherever the window cannot be made transparent, even
  // if a saved or imported setting has it on: the see-through surfaces would
  // sit on the web view's blank backing instead of the desktop.
  const caps = useCapabilities();
  const glassOn = t.glassEnabled && caps !== null && !caps.glass && !bootInfo().safeMode;
  const glassRef = useRef({ enabled: glassOn, strength: t.glassStrength });
  glassRef.current = { enabled: glassOn, strength: t.glassStrength };

  /** Push the current glass state to the OS. Shared by the settings effect
   *  below and the F11 handler, which must re-apply because Windows drops the
   *  DWM backdrop across a fullscreen transition. */
  const applyGlassNow = useCallback(async () => {
    if (isPhone) return;
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('set_glass', {
        enabled: glassRef.current.enabled,
        tintAlpha: glassTintAlpha(glassRef.current.strength),
      });
    } catch { /* browser dev — no tauri */ }
  }, []);

  useEffect(() => {
    // Order matters: glass first (stamps or REMOVES the four surface vars),
    // then the theme — which fills the surface vars only when glass isn't
    // holding them, and always contributes --hairline/--font-display. One
    // effect for both, so the two writers can never interleave stale.
    const glassSurfaces = computeSurfaces(glassOn, t.glassStrength);
    applySurfaces(glassSurfaces);
    applySurfaceTheme(resolveSurfaceTheme(t.surfaceTheme), glassSurfaces !== null);
    if (!tweaksHydrated) return;
    const timer = setTimeout(() => { void applyGlassNow(); }, 150);
    return () => clearTimeout(timer);
  }, [tweaksHydrated, glassOn, t.glassStrength, t.surfaceTheme, applyGlassNow]);

  // Layout effect: decided before the first paint, so nothing animates once at launch.
  useLayoutEffect(() => { applyMotionSetting(resolveMotionSetting(t.motion)); }, [t.motion]);

  // The first setup step carries the flashing notice, so opening it is seeing it.
  useEffect(() => { if (showOnboarding) setTweak('flashNoticeSeen', true); }, [showOnboarding, setTweak]);
  const reducedMotion = useReducedMotion();
  const vizNotice = !tweaksHydrated || showOnboarding ? null
    : !t.flashNoticeSeen ? 'flashing'
    : reducedMotion && !t.calmOfferSeen && !t.vizReduceFlashing ? 'motion' : null;
  useEffect(() => setVizHeld(vizNotice === 'flashing'), [vizNotice]);
  const answerVizNotice = (reduce: boolean) => {
    if (reduce) setTweak('vizReduceFlashing', true);
    setTweak('flashNoticeSeen', true);
    if (reducedMotion) setTweak('calmOfferSeen', true);
  };

  // Re-assert acrylic when the window regains focus (0.8.3). Users reported
  // glass dropping out after clicking away to another app and back.
  //
  // HONEST LIMIT: Windows composites acrylic differently for an INACTIVE
  // window, and that part is DWM's behaviour, not a state we control — this
  // cannot force a blurred backdrop behind a window that does not have focus.
  // What it does fix is the case where the composition attribute was reset
  // while we were away and never restored, which is the same class of bug F11
  // had. Cheap, correct either way, and it makes the remaining behaviour
  // clearly Windows' rather than ours.
  useEffect(() => {
    const onFocus = () => { if (glassRef.current.enabled) void applyGlassNow(); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [applyGlassNow]);

  /** While the window fills a display the top bar's drag regions are
   *  suppressed, so it can't be dragged off the monitor by its header (0.9.8).
   *  `report` is the diagnostic for the times it could not be made to fill it.
   *  All of the window handling lives in state/windowPlacement.ts. */
  const { filling: isFullscreen, report: f11Report } = usePlacement();
  const toggleFullscreen = useCallback(async () => {
    if (!canPlace) return;
    // A rejection here is a permission denial and must be visible, not
    // swallowed: the silent catch is how broken F11 shipped the first time.
    try { await windowPlacement.toggle(); } catch (err) { console.warn('F11 fullscreen failed:', err); }
  }, []);
  useEffect(() => watchPlacement(), []);
  useEffect(() => {
    if (!canPlace) return;
    let cancelled = false;
    let un: (() => void) | undefined;
    void import('@tauri-apps/api/event')
      .then(({ listen }) => listen<WorkerDown>('worker:down', (e) => workerHealth.down(e.payload)))
      .then((off) => { if (cancelled) off(); else un = off; })
      .catch((err) => console.warn('worker status unavailable:', err));
    return () => { cancelled = true; un?.(); };
  }, []);
  // A decoration change can reset the acrylic even though the window stays
  // composited, so assert it again either way.
  useEffect(() => {
    if (!glassRef.current.enabled) return;
    const id = setTimeout(() => { void applyGlassNow(); }, 500);
    return () => clearTimeout(id);
  }, [isFullscreen, applyGlassNow]);

  // First showing of the window: the saved layout is in, or could not be read
  // and there is a recovery dialog to see.
  const [recovered, setRecovered] = useState(false);
  const bootDrawn = tweaksHydrated || tweaksStorage.problem !== null;
  useEffect(() => {
    if (!bootDrawn) return;
    showWindow().then((ready) => {
      if (!ready) return;
      setWindowHidden(!ready.visible);
      if (ready.recovered) setRecovered(true);
      for (const name of ready.workers_stopped) workerHealth.down({ name, restarting: false });
    }).catch((err) => console.warn('app_ready failed:', err));
  }, [bootDrawn]);

  // Interface scale: webview zoom, applied at boot and on change. Clamped
  // defensively — a corrupted tweak must not zoom the UI into unusability
  // with the Settings control itself unreachable.
  //
  // DEBOUNCED 150ms (0.9.6, "buggy and choppy"): every setZoom relays out
  // the entire page, and the slider used to fire one per drag notch — a
  // relayout storm. Now the percentage readout tracks the drag live but the
  // zoom itself applies once, when the value settles. Also propagated to
  // the browser-player CHILD webview (0.9.6, "scaling for the media hub
  // doesnt apply") — children never inherit the main webview's zoom.
  // The zoom in force. State as well as uiScale's own note, to redraw on.
  const [appliedScale, setAppliedScale] = useState(1);
  const scaleWindow = useCanvas();
  const scaleSetRef = useRef(false);
  useEffect(() => {
    const id = window.setTimeout(() => {
      void (async () => {
        try {
          const factor = effectiveUiScale(t.uiScale, unzoomedWindow());
          // The window size is a dependency (the limit depends on it) and our
          // own zoom changes it, so ignore the rounding that comes back.
          if (scaleSetRef.current && Math.abs(factor - appliedUiScale()) < 0.01) return;
          const { getCurrentWebview } = await import('@tauri-apps/api/webview');
          const webview = getCurrentWebview();
          // Same tick as the zoom, so Settings and the page relayout together.
          scaleSetRef.current = true;
          noteUiScale(factor);
          await webview.setZoom(factor);
          setBrowserPlayerZoom(factor);
          setAppliedScale(factor);
        } catch { /* browser dev — no tauri */ }
      })();
    }, 150);
    return () => window.clearTimeout(id);
  }, [t.uiScale, scaleWindow.w, scaleWindow.h]);

  // Push the EQ state to Equalizer APO whenever it changes (and once at
  // boot, so a persisted curve survives restarts). Debounced: a slider drag
  // emits many tweak updates, and E-APO re-parses its config on every file
  // write. Waits for the hydrate so the defaults are never pushed over a saved
  // curve. A failure (config.txt unreadable, say) is shown in the EQ section.
  const [eqError, setEqError] = useState<string | null>(null);
  useEffect(() => {
    // PC-wide state the desktop owns: a phone's own settings must not
    // overwrite it (same for the audio source, weather location, seeding).
    if (isPhone || !isTauri || !tweaksHydrated) return;
    let cancelled = false;
    const id = window.setTimeout(() => {
      void (async () => {
        try {
          const { invoke } = await import('@tauri-apps/api/core');
          await invoke('eq_apply', { gains: t.eqBands, enabled: t.eqEnabled });
          if (!cancelled) setEqError(null);
        } catch (err) {
          if (!cancelled) setEqError(String(err));
        }
      })();
    }, 150);
    return () => { cancelled = true; window.clearTimeout(id); };
  }, [tweaksHydrated, t.eqEnabled, t.eqBands]);

  // Push the chosen audio source to Rust whenever it changes. The tweak
  // store stays the single source of truth; Rust is a follower here — the
  // real outcome (fell back to mix, unsupported, etc.) comes back on the
  // `audio:source` event, not from this call, so failures are swallowed.
  //
  // On macOS the first push is what makes the system ask for audio access, so
  // on a new install it waits for the setup step that explains it (or for
  // setup to be over).
  const [audioExplained, setAudioExplained] = useState(false);
  const holdAudio = IS_MAC && !t.onboardingDone && !audioExplained;
  useEffect(() => {
    if (isPhone || !tweaksHydrated || holdAudio) return;
    (async () => {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('audio_set_source', { source: t.vizAudioSource });
      } catch { /* browser dev — no tauri, or capture not running yet */ }
    })();
  }, [tweaksHydrated, holdAudio, t.vizAudioSource]);

  // Boot seeding (Critical 1 of the whole-branch review — see spec §5).
  // `seed_sync` installs every seed bundle shipped in resources that isn't
  // already installed and isn't tombstoned, so the base catalog is actually
  // present on a fresh/offline install instead of showing 15 "Install"
  // buttons for content the spec calls pre-installed. It runs exactly once
  // per process, guarded by `ranRef`, and only after `tweaksHydrated`: the
  // hook starts from TWEAK_DEFAULTS (catalogRemoved: []) and hydrates from
  // disk asynchronously, so firing before hydration would hand seed_sync an
  // empty removal list and resurrect content the user deliberately removed —
  // the exact bug the tombstone list exists to prevent.
  //
  // Never blocks the window (fire-and-forget inside an effect, after first
  // paint) and never throws (caught and logged) — a seed failure must not
  // stop the app from booting. The catalog and V-cycle pick up whatever
  // seed_sync installs on their own: `useTileCatalog`/`useVizStyles` already
  // listen for the Rust-side `tiles:changed`/`visualizers:changed` watcher
  // events (tiles.rs/visualizers.rs poll every 2s), which fire the moment
  // seed_sync writes a folder — no extra refresh call needed here.
  //
  // `markSeedSettled()` in the `finally` is what lets the viz surface stop
  // guessing. Until it fires, `useVizStyles` reports `loaded: false` and
  // HiFiVizSurface holds at `pending` (a blank frame) instead of concluding
  // that a bundle the seeder is about to write is missing — see
  // state/seedStatus.ts for why that window exists on every launch, not just
  // a fresh install. It must fire on the failure path too: a seed sync that
  // errored is still an answer, and leaving the latch unset would blank the
  // surface for the rest of the process.
  const seedSyncRanRef = useRef(false);
  useEffect(() => {
    if (!tweaksHydrated || seedSyncRanRef.current) return;
    seedSyncRanRef.current = true;
    // Watchdog. The `finally` below covers every way the invoke can settle,
    // but not one that never settles at all — and the cost of that is a
    // permanently blank visualizer, which is the exact failure this whole
    // wave exists to prevent. Falling back to a possibly-incomplete catalog
    // after a few seconds is strictly better than showing nothing forever.
    // Idempotent with the `finally` (markSeedSettled latches once).
    const watchdog = setTimeout(markSeedSettled, SEED_SETTLE_WATCHDOG_MS);
    void (async () => {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        if (!isPhone) await invoke('seed_sync', { removed: t.catalogRemoved });
      } catch (err) {
        console.warn('seed_sync failed at startup:', err);
      } finally {
        clearTimeout(watchdog);
        markSeedSettled();
      }
    })();
  }, [tweaksHydrated, t.catalogRemoved]);

  // Feed perf-mode + viz-mode into the debug context so spike snapshots include
  // them; cheap unconditional call, the module ignores when not enabled.
  //
  // Records the RESOLVED mode, not `t.vizMode`. Before the styles were
  // retired the dispatch always rendered exactly the requested mode, so the
  // two were the same string by construction. They are not any more: in the
  // fallback case a snapshot would read `viz:bundle:bars` while MilkDrop is
  // the thing actually burning the GPU, which is precisely backwards for a
  // tool whose entire job is attributing a spike to a surface. Same resolver
  // the surface itself uses, so the two can never disagree.
  const resolvedVizMode = resolvedVizModeLabel(
    resolveVizSurface(t.vizMode, vizStyles, vizStylesLoaded), t.vizMode,
  );
  useEffect(() => {
    perfDebug.recordContext(t.perfMode, resolvedVizMode);
  }, [t.perfMode, resolvedVizMode]);

  // wry never flips document.visibilityState when the parent window is
  // hidden to the tray (SetIsVisible(false) isn't called on a Win32 hide), so
  // the Rust side tells us explicitly. Without this, the rAF viz loop keeps
  // drawing at the FPS cap while minimized to the tray — this is the single
  // app-wide subscription every `useAnimateGate` (hero surface AND every
  // sandboxed catalog-card preview, via `SandboxVizSurface`) reads through
  // `framePace.ts`'s `isWindowHidden()`.
  useEffect(() => {
    // The event describes the PC's window. The phone goes by its own page
    // visibility, so closing the PC to the tray must not pause its tiles.
    if (isPhone) return;
    // `cancelled` is load-bearing, not boilerplate: `listen()` is async, and
    // under StrictMode the first effect's promise resolves AFTER its cleanup
    // has already run — so without this the first listener is never released
    // and every visibility event is handled twice for the life of the app.
    let cancelled = false;
    let un: (() => void) | undefined;
    let closed = false;
    (async () => {
      try {
        const { listen } = await import('@tauri-apps/api/event');
        const offClosed = await listen('hub://closed-to-tray', () => { closed = true; });
        if (cancelled) { offClosed(); return; }
        un = offClosed;
        const offVisible = await listen<boolean>('hub://window-visibility', (e) => {
          setWindowHidden(!e.payload);
          // Alt+F4 and the taskbar close without passing our own X button, so
          // Rust hides the window unasked. Explain it once it is back. Not
          // after a start in the tray or a minimize: nobody closed anything.
          const live = liveTweaksRef.current;
          if (e.payload && closed && live.closeToTray && !live.closeChoiceMade) setCloseChoice('returned');
          if (e.payload) closed = false;
        });
        const off = () => { offClosed(); offVisible(); };
        if (cancelled) { off(); return; }
        un = off;
      } catch { /* browser dev — no tauri */ }
    })();
    return () => { cancelled = true; un?.(); };
  }, []);
  // (0.9.5 leak audit: a second, guardless copy of this exact effect lived
  // here — a paste from before the StrictMode fix. It doubled the listener
  // and the per-event work for the life of the process. Removed.)

  useEffect(() => {
    let audioHz = 30;
    setVizHoldWhenQuiet(t.perfMode !== 'uncapped');
    switch (t.perfMode) {
      case 'uncapped':
        setVizDprCap(Infinity); // getVizDpr clamps to the display's own ratio
        setVizMaxFps(0);
        setVizBudget(VIZ_BUDGETS.uncapped);
        audioHz = 60;
        break;
      case 'high':
        setVizDprCap(1.5);
        setVizMaxFps(120);
        setVizBudget(VIZ_BUDGETS.high);
        audioHz = 60;
        break;
      case 'balanced':
        setVizDprCap(1.0);
        setVizMaxFps(60);
        setVizBudget(VIZ_BUDGETS.balanced);
        audioHz = 30;
        break;
      case 'battery':
        setVizDprCap(1.0);
        setVizMaxFps(30);
        setVizBudget(VIZ_BUDGETS.battery);
        audioHz = 15;
        break;
      case 'custom':
        // The same three knobs the presets set, taken from the user's sliders
        // (0.9.1). DPR is a CAP — getVizDpr clamps it to the real ratio, so a
        // saved 2.0 on a 1.0-DPR monitor doesn't render at double resolution
        // for nothing.
        setVizDprCap(Math.max(0.5, t.perfCustomDpr));
        setVizMaxFps(Math.max(0, Math.round(t.perfCustomFps)));
        setVizBudget(VIZ_BUDGETS.custom);
        audioHz = Math.max(5, Math.min(60, Math.round(t.perfCustomAudioHz)));
        break;
    }
    if (t.vizReduceFlashing) setVizMaxFps(calmFps(getVizMaxFps()));
    setVizCalm(t.vizReduceFlashing);
    if (power.level !== 'full') {
      easeViz();
      audioHz = Math.min(audioHz, EASE.audioHz);
    }
    // Push the audio FFT rate to Rust. Halving it on Balanced/Battery is the
    // biggest single CPU win when audio is actively playing.
    void import('@tauri-apps/api/core').then(({ invoke }) => {
      invoke('set_audio_emit_hz', { hz: audioHz }).catch(() => {});
    });
    // Nudge canvases to re-read their bounding rect with the new DPR.
    // ResizeObserver fires on subtree size changes; window resize is the cheap
    // trigger that all our viz already listen to.
    window.dispatchEvent(new Event('resize'));
  }, [t.perfMode, t.perfCustomFps, t.perfCustomDpr, t.perfCustomAudioHz, t.vizReduceFlashing, power.level]);

  useEffect(() => {
    // Whenever the saved location changes (including initial load from disk),
    // tell Rust so the next emit is for the right city. The weather poller is
    // PC-wide, so a phone shows the PC's location rather than moving it.
    // Rust fetches nothing until the first push, so hold it until the saved
    // city has loaded and never send the placeholder.
    if (isPhone || !tweaksHydrated || isPlaceholderLocation(t.weatherLocation)) return;
    void import('./state/weatherLocation').then(({ pushLocationToRust }) =>
      pushLocationToRust(t.weatherLocation),
    );
  }, [t.weatherLocation, tweaksHydrated]);

  // Phone companion (desktop side): run the commands paired phones relay
  // through this webview. See src/phone/relay.ts.
  useEffect(() => {
    if (!isTauri || isPhone) return;
    let un: (() => void) | undefined;
    let cancelled = false;
    void import('./phone/relay').then(({ startPhoneRelay }) => startPhoneRelay()).then((f) => {
      if (cancelled) f(); else un = f;
    }).catch((e) => console.warn('phone relay failed to start:', e));
    return () => { cancelled = true; un?.(); };
  }, []);

  // Open state and Esc action for every panel in state/overlays.ts. Read by the
  // key listener through a ref, so a panel missing from its deps cannot leave
  // it acting on old state (Esc ignored four panels that way).
  const openPanel = topOverlay({
    closeChoice: closeChoice !== null, palette: showPalette, report: showReport, publish: showPublish, settings: showSettings, onboarding: showOnboarding, gallery: showGallery,
    switcher: showSwitcher, shortcuts: showShortcuts, notifications: showNotifications,
    admin: showAdmin, profile: showProfile, market: showMarket,
    library: showContentLibrary, community: showCommunity,
  });
  const openPanelRef = useRef(openPanel);
  openPanelRef.current = openPanel;
  /** Ends the current nudge run. A ref: every nudge re-binds the listener. */
  const nudgeIdleRef = useRef<ReturnType<typeof setTimeout>>();
  const closePanel: Record<OverlayKind, () => void> = {
    closeChoice: cancelCloseChoice,
    palette: () => setShowPalette(false),
    report: () => setShowReport(false),
    // Owns its own Esc, which waits while an upload is running (market/Dialog).
    publish: () => {},
    settings: () => setShowSettings(false),
    onboarding: () => {
      // Esc counts as "skip setup" — without marking done, the fresh-install
      // auto-trigger would re-open onboarding on every launch.
      setTweak('onboardingDone', true);
      setShowOnboarding(false);
    },
    gallery: () => setShowGallery(false),
    switcher: () => setShowSwitcher(false),
    shortcuts: () => setShowShortcuts(false),
    notifications: () => setShowNotifications(false),
    admin: () => setShowAdmin(false),
    profile: () => setShowProfile(false),
    // The store owns its own Esc (it pops one browse level at a time and
    // closes only at the root — see MarketView's capture-phase handler).
    market: () => {},
    library: () => setShowContentLibrary(false),
    community: () => setShowCommunity(false),
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const cmd = e.metaKey || e.ctrlKey;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName ?? '';
      const editing = tag === 'INPUT' || tag === 'TEXTAREA' || target?.isContentEditable === true;
      // Arrow keys nudge the selected tile while editing (0.8.4). Placed
      // before every other binding so a held arrow can't fall through to a
      // profile/overlay shortcut, and gated on `editing` so typing in a tile's
      // own input still moves the caret. Controls that use the arrows
      // themselves keep them, and an open panel keeps its scrolling.
      const usesArrows = editing || !!target?.closest?.('select, [role="slider"], [role="listbox"]');
      if (editMode && selectedInstanceId && !usesArrows && !cmd
          && isNudgeKey(e, openPanelRef.current !== null || document.querySelector('[data-modal-panel]') !== null)) {
        e.preventDefault();
        // One snap cell by default; Shift gives a fine step for the last
        // pixel or two. Both go through moveRectFrac, so a nudged tile obeys
        // exactly the same bounds (and top inset) as a dragged one.
        const { canvas: nudgeCanvas, topInsetPx: nudgeInset } = nudgeCtxRef.current;
        const stepX = nudgeStep('x', nudgeCanvas, e.shiftKey);
        const stepY = nudgeStep('y', nudgeCanvas, e.shiftKey);
        const dx = e.key === 'ArrowLeft' ? -stepX : e.key === 'ArrowRight' ? stepX : 0;
        const dy = e.key === 'ArrowUp' ? -stepY : e.key === 'ArrowDown' ? stepY : 0;
        // Read the live layout through the refs rather than the closure: this
        // listener is only re-bound on a handful of deps, so a captured
        // `activeOrientation` would go stale and a nudge would write back a
        // rect from an earlier edit, clobbering anything moved since.
        const tiles = activeOrientationRef.current.tiles;
        const inst = tiles.find((x) => x.instanceId === selectedInstanceId);
        if (inst) {
          clearTimeout(nudgeIdleRef.current);
          // From the rect as painted (what a drag starts from), not the raw
          // saved one, which can sit under the chrome on a smaller monitor.
          const shown = renderRectFrac(inst.rect, nudgeCanvas, nudgeInset);
          const moved = moveRectFrac(
            { ...shown, x: shown.x + dx, y: shown.y + dy },
            nudgeCanvas,
            nudgeInset,
          );
          tileMotion.hold(selectedInstanceId);
          updateActiveOrientationRef.current({
            tiles: updateInstance(tiles, selectedInstanceId, { rect: moved }),
          }, `nudge:${selectedInstanceId}`);
        }
        return;
      }
      const redo = matchesShortcut(e, 'redo');
      if (editMode && !editing && (redo || matchesShortcut(e, 'undo'))) {
        e.preventDefault();
        layoutActionsRef.current(redo ? 'redo' : 'undo');
        return;
      }
      const panelOpen = openPanelRef.current !== null || document.querySelector('[data-modal-panel]') !== null;
      if (matchesShortcut(e, 'palette')) {
        e.preventDefault();
        if (openPanelRef.current === 'palette') setShowPalette(false);
        else if (!panelOpen && !isPhone) setShowPalette(true);
      }
      else if (matchesShortcut(e, 'edit')) { e.preventDefault(); setEditMode((m) => !m); }
      else if (matchesShortcut(e, 'settings')) { e.preventDefault(); setShowSettings((s) => !s); }
      else if (matchesShortcut(e, 'profile')) {
        e.preventDefault();
        // Behind a panel the change would go unseen.
        if (panelOpen) return;
        const idx = parseInt(e.key, 10) - 1;
        const p = t.profiles[idx];
        if (p) selectProfileManually(p.id);
      }
      else if (matchesShortcut(e, 'fullscreen')) {
        // Covers this monitor, taskbar included, and stays that way across
        // restarts until pressed again. A no-op in browser dev.
        e.preventDefault();
        void toggleFullscreen();
      }
      else if (e.key === 'Escape') {
        if (openPanelRef.current) closePanel[openPanelRef.current]();
        else if (editMode) setEditMode(false);
        // Not when the tile used this Esc itself (the visualizer's bare view).
        else if (enlargedRef.current && !e.defaultPrevented) enlarge(null);
      }
      else if (!editing && matchesShortcut(e, 'help')) {
        // Toggle the shortcut cheat sheet. Opens only when no other modal is
        // up (it would z-fight and confuse the Esc cascade); "?" again closes.
        if (openPanelRef.current === 'shortcuts') {
          e.preventDefault();
          setShowShortcuts(false);
        } else if (!openPanelRef.current) {
          e.preventDefault();
          setShowShortcuts(true);
        }
      }
      else if (!editing && !panelOpen && matchesShortcut(e, 'viz')) {
        // Guard on vizStylesLoaded — same root cause as the Critical fixed in
        // Task 9. Before visualizers_list resolves, a `bundle:` t.vizMode has
        // no match in `ids`, so indexOf is -1 and (−1+1)%len lands on index 0
        // — silently persisting the catalog's first style over the user's
        // actual selection. Make cycling a no-op until the catalog is known
        // rather than guessing.
        if (!vizStylesLoaded) return;
        // Every style removed: (i+1) % 0 is NaN, and the old `?? 'bars'`
        // fallback could reactivate a style the user tombstoned on purpose —
        // and now names one that isn't compiled in at all. Nothing to cycle
        // to, so leave vizMode exactly where it is.
        if (vizStyles.length === 0) return;
        setTweak('vizMode', nextVizStyle(vizStyles, t.vizMode, t.vizReduceFlashing));
      }
    };
    // A run of nudges is one undo step; it ends 600ms after the arrow is let go
    // (timed from keyup, since the OS repeat delay alone can exceed that), or
    // when another tile is selected or edited (see LayoutHistory.record).
    const onKeyUp = (e: KeyboardEvent) => {
      if (!e.key.startsWith('Arrow')) return;
      clearTimeout(nudgeIdleRef.current);
      nudgeIdleRef.current = setTimeout(endLayoutGroup, 600);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', endLayoutGroup);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', endLayoutGroup);
    };
  }, [editMode, t.vizMode, t.vizReduceFlashing, t.profiles, setTweak, vizStyles, vizStylesLoaded,
    // Arrow-key nudge (0.8.4). Everything else it needs (live tiles, canvas,
    // top inset) is read through refs, because those are declared further down
    // the component body than this listener is bound.
    selectedInstanceId]);

  const orientation = useOrientation();
  const canvas = useCanvas();

  const overlaysOpen = editMode || showSwitcher || showOnboarding;

  /** Every full-screen surface that can cover the canvas.
   *
   *  The video tile runs in a native Tauri CHILD WEBVIEW, which paints above
   *  all HTML regardless of z-index — Settings is `position:fixed; z-index:2000`
   *  and still loses to it. So the webview has to be suppressed whenever any
   *  of these opens, and a panel that forgets to say so renders *underneath*
   *  the video.
   *
   *  Derived once rather than hand-enumerated at each call site: that list has
   *  already been wrong three times. Add new overlays to state/overlays.ts and
   *  every consumer stays correct. Distinct from `overlaysOpen` above, which
   *  is only the top-bar pin predicate.
   *
   *  Held through a panel's closing fade, or the video would cover the end of it. */
  const anyOverlayOpen = useLinger(openPanel !== null, panelExitMs()) || editMode;
  /** The panels that also stop the visualizer. The palette hides the native
   *  video view like the rest, but a style being tried on has to move. */
  const canvasCovered = useLinger(openPanel !== null && openPanel !== 'palette', panelExitMs()) || editMode;
  const automationSettings = useMemo(() => parseAutomation(t.profileAutomation), [t.profileAutomation]);
  const automation = useProfileAutomation({
    settings: automationSettings, profileIds: t.profiles.map(p => p.id), activeProfileId: t.activeProfileId,
    blocked: !tweaksHydrated || anyOverlayOpen,
    select: id => setTweak('activeProfileId', id), setScale: scale => setTweak('uiScale', scale),
  });
  const selectProfileManually = (id: string) => { automation.pause(); setTweak('activeProfileId', id); };
  // Reaching the hub from outside its window: global shortcuts and the tray.
  const hotkeys = useGlobalHotkeys(t.globalHotkeys, tweaksHydrated);
  const [flash, setFlash] = useState<Flash | null>(null);
  const showFlash = (text: string, color?: string) => setFlash({ text, color, at: performance.now() });
  /** When the visualizer may move again: null = it may now, Infinity = when asked. */
  const [visualsPausedUntil, setVisualsPausedUntil] = useState<number | null>(null);
  useEffect(() => {
    if (visualsPausedUntil === null || visualsPausedUntil === Infinity) return;
    const timer = setTimeout(() => setVisualsPausedUntil(null), Math.max(0, visualsPausedUntil - Date.now()));
    return () => clearTimeout(timer);
  }, [visualsPausedUntil]);
  const pauseVisuals = (minutes: number | null) => {
    setVisualsPausedUntil(minutes === null ? Infinity : Date.now() + minutes * 60_000);
    showFlash('Visuals paused');
  };
  const resumeVisuals = () => { setVisualsPausedUntil(null); showFlash('Visuals resumed'); };
  const toggleDiscordMute = async () => {
    try {
      const voice = await discordVoice.getVoiceSettings();
      if (!voice) return;
      await discordVoice.setMute(!voice.mute);
      showFlash(voice.mute ? 'Discord unmuted' : 'Discord muted');
    } catch { showFlash('Could not reach Discord'); }
  };
  const goToProfile = (id: string | null) => {
    const profile = t.profiles.find((p) => p.id === id);
    if (!profile) return;
    selectProfileManually(profile.id);
    showFlash(profile.name, profile.color);
  };
  useHubActions((id, arg) => {
    if (!tweaksHydrated) return;
    switch (id) {
      case 'profile': goToProfile(arg); return;
      case 'profileNext': goToProfile(stepId(t.profiles.map((p) => p.id), t.activeProfileId, 1)); return;
      case 'profilePrev': goToProfile(stepId(t.profiles.map((p) => p.id), t.activeProfileId, -1)); return;
      case 'vizNext': {
        if (!vizStylesLoaded) return;
        const next = vizStyles.find((s) => s.id === nextVizStyle(vizStyles, t.vizMode, t.vizReduceFlashing));
        if (!next) return;
        setTweak('vizMode', next.id);
        showFlash(next.label);
        return;
      }
      case 'streamer':
        setTweak('streamerMode', !t.streamerMode);
        showFlash(t.streamerMode ? 'Streamer mode off' : 'Streamer mode on');
        return;
      case 'discordMute': void toggleDiscordMute(); return;
      case 'pauseVisuals': pauseVisuals(arg === null ? null : Number(arg)); return;
      case 'resumeVisuals': resumeVisuals(); return;
      case 'settings': openSettingsAt(); return;
      case 'updates': requestUpdateCheck(); openSettingsAt('system'); return;
    }
  });
  useTrayState({
    ready: tweaksHydrated, profiles: t.profiles, activeProfileId: t.activeProfileId,
    visualsPaused: visualsPausedUntil !== null,
    track: track && livePlayback?.playing ? [track.title, track.artist].filter(Boolean).join(' — ') : null,
  });
  useReminders({
    enabled: tweaksHydrated,
    todos: t.todos, setTodos: (next) => setTweak('todos', next),
    pomodoro: t.pomodoro, setPomodoroState: (state) => setTweak('pomodoro', { ...t.pomodoro, state }),
    todoAlerts: t.alertTodos, pomodoroAlerts: t.alertPomodoro,
  });
  // Pin/hide decision for the auto-hiding top bar. Pinned ⇒ never hidden.
  // Hiding does NOT reflow tiles: the bar overlays the same reserved space
  // when revealed (like the Windows taskbar) — CHROME_TOP_PX stays as-is.
  const topBarPinned = shouldPinTopBar({
    editMode, showSettings,
    showContentLibrary: showContentLibrary || showMarket || showProfile || showCommunity || showAdmin || showNotifications,
    showSwitcher, showOnboarding,
    showShortcuts, menuOpen: topBarMenuOpen,
  });
  // The larger of the wanted and the applied scale: while the two differ, a
  // window that is tall enough must not lose its bar for a moment.
  const zoom = Math.max(appliedScale, effectiveUiScale(t.uiScale, unzoomedWindow()));
  // A display this short (a bar display, 480 px tall) has no room for a
  // permanent bar, so it hides there whatever the setting says.
  const autoHideTopBar = t.autoHideTopBar || (!isPhone && canvas.h * zoom < SHORT_CANVAS_PX);
  const topBarHidden = autoHideTopBar && !topBarPinned && !topBarRevealed;
  // 0.7.2 §2: when auto-hide is on, the top-chrome band is free for tiles —
  // clamps/placement use 0 inset. When it's off, the bar is always painted so
  // the reserved band stays CHROME_TOP_PX (unchanged pre-0.7.2 behavior).
  const topInsetPx = autoHideTopBar ? 0 : CHROME_TOP_PX;
  /** Live canvas + top inset for the arrow-key nudge handler, which is bound
   *  earlier in the component body than either value is declared (0.8.4). */
  const nudgeCtxRef = useRef({ canvas, topInsetPx });
  nudgeCtxRef.current = { canvas, topInsetPx };
  // Stands in until the saved profiles load (or starters are seeded). Empty on
  // purpose: whatever it holds is mounted for a moment on every launch.
  const fallbackProfile = useMemo<Profile>(() => ({
    id: '_fallback', name: 'Default', color: '#a78bfa',
    landscape: { tiles: [] },
    portrait: { tiles: [] },
  }), []);
  const activeProfile: Profile = t.profiles.find((p) => p.id === t.activeProfileId) ?? t.profiles[0] ?? fallbackProfile;
  const activeOrientation = activeProfile[orientation];
  const layoutActionsRef = useRef<(direction: 'undo' | 'redo') => void>(() => {});
  layoutActionsRef.current = direction => {
    if (openPanel) return;
    layoutHistory.move(activeProfile.id, orientation, direction);
  };
  const [checkpointNotice, setCheckpointNotice] = useState('');
  // The arrangement being previewed in edit mode, if any.
  const [tidyMode, setTidyMode] = useState<TidyMode | null>(null);
  useEffect(() => { if (!editMode) setTidyMode(null); }, [editMode]);
  useEffect(() => setTidyMode(null), [activeProfile.id, orientation]);
  useEffect(() => setCheckpointNotice(''), [activeProfile.id, orientation]);
  const historyAvailable = layoutHistory.available(activeProfile.id, orientation);

  const tileMotion = useTileMotion({
    tiles: activeOrientation.tiles,
    rectOf: (tile) => renderRectFrac(tile.rect, canvas, topInsetPx),
    canvas,
    scope: `${activeProfile.id}:${orientation}:${canvas.w}x${canvas.h}:${topInsetPx}`,
    accent,
    off: isPhone || !tweaksHydrated,
    snaps: (tile) => tile.type === 'viz' && t.videoEnabled,
  });

  const enlarged = editMode || enlargedId === null ? undefined : activeOrientation.tiles.find((x) => x.instanceId === enlargedId);
  // Edit mode, another profile, or the tile removed: it does not come back later.
  useEffect(() => { if (enlargedId !== null && !enlarged) setEnlargedId(null); }, [enlargedId, enlarged]);

  const visibleTileCount = activeOrientation.tiles.length;
  // What a problem report says about the dashboard.
  useEffect(() => {
    setReportContext({
      perfMode: t.perfMode, vizMode: t.vizMode, glass: t.glassEnabled, uiScale: t.uiScale,
      window: `${window.innerWidth}x${window.innerHeight}`, tiles: countTypes(activeOrientation.tiles),
    });
  }, [t.perfMode, t.vizMode, t.glassEnabled, t.uiScale, activeOrientation.tiles, canvas]);
  useEffect(() => {
    if (selectedInstanceId && activeOrientation.tiles.some((t) => t.instanceId === selectedInstanceId)) return;
    setSelectedInstanceId(activeOrientation.tiles[0]?.instanceId ?? '');
  }, [activeOrientation.tiles, selectedInstanceId]);
  // `group`: consecutive edits with the same one share an undo step.
  const updateActiveProfile = (patch: Partial<Profile>, group?: string) => {
    setProfiles(t.profiles.map((p) =>
      p.id === activeProfile.id ? { ...p, ...patch } : p
    ), group);
  };
  // Phone companion: this profile's phone list (derived from portrait until
  // the phone first edits it).
  const phoneTiles: PhoneTile[] = activeProfile.phone?.tiles ?? phoneTilesFrom(activeProfile.portrait.tiles);
  const setPhoneTiles = (next: PhoneTile[]) => updateActiveProfile({ phone: { tiles: next } });
  const updateActiveOrientation = (patch: Partial<OrientationLayout>, group?: string) => {
    updateActiveProfile({
      [orientation]: { ...activeOrientation, ...patch },
    } as Partial<Profile>, group);
  };
  // Settings → Import, after the user has read what it will change. Rejects,
  // with nothing changed, when the current settings could not be copied first.
  const applyImport = async (plan: ImportPlan) => {
    if (plan.kind === 'error') return;
    await createBackup('import');
    const before = { ...t, ...tileData.saved(t) };
    let label = 'Settings imported.';
    if (plan.kind === 'settings') replaceTweaks(plan.values);
    else if (plan.kind === 'profile') {
      const created: Profile = { id: newId(), ...plan.profile };
      setProfiles([...t.profiles, created]);
      selectProfileManually(created.id);
      label = 'Profile added.';
    } else {
      const slot = plan.setup.orientation;
      const { tiles, dropped } = mergeSetupTiles(activeProfile[slot].tiles, plan.setup.tiles);
      updateActiveProfile({ [slot]: { tiles } });
      const added = plan.setup.tiles.length - dropped;
      label = `Added ${added} tile${added === 1 ? '' : 's'}${dropped ? `, ${dropped} did not fit` : ''}.`;
    }
    setImportPlan(null);
    offerSettingsUndo({ label, before, at: Date.now() });
  };
  // Settings → Backups. Both reject, with nothing changed, when the current
  // settings could not be copied first.
  const restoreAll = async (values: Record<string, unknown>) => {
    await createBackup('restore');
    const before = { ...t, ...tileData.saved(t) };
    tweaksStorage.restore(values);
    setShowBackups(false);
    offerSettingsUndo({ label: 'Backup restored.', before, at: Date.now() });
  };
  const restoreProfile = async (profile: Profile, savedTileData: unknown) => {
    await createBackup('restore');
    const before = { ...t, ...tileData.saved(t) };
    tileData.takeProfile(profile, savedTileData);
    setProfiles(t.profiles.some((p) => p.id === profile.id)
      ? t.profiles.map((p) => (p.id === profile.id ? profile : p))
      : [...t.profiles, profile]);
    setShowBackups(false);
    offerSettingsUndo({ label: `Profile “${profile.name}” restored.`, before, at: Date.now() });
  };
  const removeTileByType = (type: TileType) => {
    const inst = findInstance(activeOrientation.tiles, type);
    if (!inst) return;
    updateActiveOrientation({ tiles: removeInstance(activeOrientation.tiles, inst.instanceId) });
  };

  // Viewport fitting belongs to renderRectFrac. Keep preferred geometry intact
  // when moving to a smaller screen; returning restores the saved arrangement.
  /** Point out a tile that was just added, and offer a way out if it had to
   *  land on top of others. */
  const showNewTile = (instanceId: string, fits: boolean) => {
    setSelectedInstanceId(instanceId);
    setSpotlightId(instanceId);
    if (fits) return;
    offerUndo({
      message: 'There was no free space, so the new tile is on top of others',
      label: 'Make room',
      undo: () => {
        if (openPanelRef.current) closePanel[openPanelRef.current]();
        setShowMarket(false);
        setEditMode(true);
        setTidyMode('tidy');
      },
    });
  };
  const addTileByType = (type: TileType) => {
    if (findInstance(activeOrientation.tiles, type)) return;
    const defaults = orientation === 'portrait' ? DEFAULT_PORTRAIT_LAYOUT : DEFAULT_LANDSCAPE_LAYOUT;
    // A bundle tile (`bundle:<id>`) has no compile-time entry in the default
    // layout maps — fall back to the shared bundle default rect.
    const preferred = isBundleTile(type) ? DEFAULT_BUNDLE_TILE_RECT[orientation] : defaults[type];
    // Same empty-slot placement as addTileInstance (0.9.8) — this path used
    // the raw default rect and could bury the new tile inside an existing
    // one. occupiedRects excludes the viz backdrop on purpose.
    const { rect, fits } = placeNewTile(occupiedRects(activeOrientation.tiles), preferred, canvas, topInsetPx);
    const instanceId = newId();
    updateActiveOrientation({
      tiles: addInstance(activeOrientation.tiles, { instanceId, type, rect }),
    });
    showNewTile(instanceId, fits);
  };
  // Places a new instance of `type` on the active orientation, in the first
  // empty snap-aligned slot near its default rect — the same placement logic
  // the old TileLibrary.onAdd used (see App.tsx at 24f6166^: it called
  // findEmptyRect itself before invoking this same onAdd shape). Unlike
  // addTileByType above, this allows a second instance of a multi-instance
  // type rather than no-op'ing — it backs ContentLibrary's "+ Add" button,
  // the catalog's restored counterpart to placing a tile outside edit mode.
  // A tile that can only exist once is never doubled: its id comes back instead.
  const addTileInstance = (type: TileType): string => {
    const placed = isPhone ? phoneTiles : activeOrientation.tiles;
    if (!placementOf(type, placed.map((p) => p.type), tileCatalog).canAdd) return placed.find((p) => p.type === type)!.instanceId;
    const instanceId = newId();
    if (isPhone) { setPhoneTiles(addPhoneTile(phoneTiles, { instanceId, type })); return instanceId; }
    const defaults = orientation === 'portrait' ? DEFAULT_PORTRAIT_LAYOUT : DEFAULT_LANDSCAPE_LAYOUT;
    const preferred = isBundleTile(type) ? DEFAULT_BUNDLE_TILE_RECT[orientation] : defaults[type];
    const { rect, fits } = placeNewTile(occupiedRects(activeOrientation.tiles), preferred, canvas, topInsetPx);
    updateActiveOrientation({
      tiles: addInstance(activeOrientation.tiles, { instanceId, type, rect }),
    });
    showNewTile(instanceId, fits);
    return instanceId;
  };
  // "Use now" / "Add to dashboard" from the Store and the Library. The decision
  // is usePlanFor's (state/useItem.ts); this is only the doing.
  const placedTiles = isPhone ? phoneTiles : activeOrientation.tiles;
  const planUse = (item: CatalogItem) => usePlanFor(item, {
    vizMode: t.vizMode, vizStyles, tileCatalog, placed: placedTiles.map((p) => p.type),
  });
  const [spotlightId, setSpotlightId] = useState<string | null>(null);
  useEffect(() => {
    // It starts counting once nothing covers the tile.
    if (spotlightId === null || openPanel !== null) return;
    const timer = setTimeout(() => setSpotlightId(null), 2500);
    return () => clearTimeout(timer);
  }, [spotlightId, openPanel]);
  // A shared layout always becomes a new profile, never a change to one. Only
  // the arrangement is taken: colours and the visualizer are shared by every
  // profile, so applying the author's would restyle dashboards they never saw.
  // Called after its tiles have installed, so it reads the profiles as they are
  // then: the ones from the click would undo any change made meanwhile.
  const profilesRef = useRef(t.profiles);
  profilesRef.current = t.profiles;
  const addLayoutProfile = (name: string, layout: PublishedLayout) => {
    const applied = applyLayout(layout, newId);
    const accentHex = applied.theme?.accent ?? '';
    const created: Profile = {
      id: newId(),
      name: uniqueLayoutName(name, profilesRef.current.map((p) => p.name)),
      color: /^#[0-9a-f]{6}$/i.test(accentHex) ? accentHex : '#a78bfa',
      landscape: { tiles: applied.landscape },
      portrait: { tiles: applied.portrait },
    };
    setProfiles([...profilesRef.current, created]);
    selectProfileManually(created.id);
  };
  const performUse = (item: CatalogItem): boolean => {
    const plan = planUse(item);
    if (!plan) return false;
    const type: TileType = plan.kind === 'tile' ? plan.type : 'viz';
    if (plan.kind === 'viz') setTweak('vizMode', plan.mode);
    if (plan.kind === 'preset') {
      // MilkDrop restores this key when it mounts; the event covers it already
      // being on screen.
      try { localStorage.setItem('milkdrop.preset', `m:${item.id}`); } catch { /* storage off */ }
      setTweak('vizMode', 'milkdrop');
      window.dispatchEvent(new Event('market-presets:use'));
    }
    // Choosing a visualizer shows nothing on a layout without a visualizer
    // tile, so one is added.
    const existing = placedTiles.find((p) => p.type === type)?.instanceId;
    const add = plan.kind === 'tile' ? plan.add : existing === undefined;
    setSpotlightId(add ? addTileInstance(type) : existing ?? null);
    return true;
  };
  // Called by ContentLibrary after a visualizer is actually removed
  // (uninstall done, tombstone written), with its catalog key
  // (`visualizer:<id>`). vizMode is the visualizer's equivalent of a placed
  // tile instance — it names the style currently rendering — and it is
  // persisted, so leaving it pointed at the style just removed would keep it
  // selected (including after a restart) even though the catalog, the V-cycle
  // and the quick-select strip now exclude it. Resets to the first surviving
  // style in the merged catalog.
  //
  // If nothing survives — the user removed the last visualizer — vizMode is
  // left exactly where it is rather than being rewritten to a hardcoded id.
  // That used to be `?? 'bars'`, which silently reactivated a style the user
  // had tombstoned on purpose (and, once Bars stopped being compiled in,
  // pointed at nothing at all). The surface renders its empty state for this
  // case, and restoring anything from the content library makes the stale
  // selection resolve again on the next render.
  const onVisualizerRemoved = (key: string) => {
    const currentId = isVizBundleMode(t.vizMode) ? vizBundleIdOf(t.vizMode) : t.vizMode;
    if (currentId == null || catalogKey('visualizer', currentId) !== key) return;
    const survivor = vizStyles.find((s) => {
      const id = isVizBundleMode(s.id) ? vizBundleIdOf(s.id) : s.id;
      return id != null && catalogKey('visualizer', id) !== key;
    });
    if (survivor) setTweak('vizMode', survivor.id);
  };
  // Reset = empty canvas, not the full catalog. Placing every tile type gave
  // 28 overlapping tiles (only the core eight have a designed layout); starting
  // from nothing and adding via the edit-mode picker is the intended flow.
  const resetLayout = () => {
    createBackupQuietly('reset');
    updateActiveOrientation({ tiles: [] });
  };

  // Streamer mode (0.7.1 §2): every location-aware tile gets this instead of
  // the raw saved location. lat/lon are byte-identical (fetches and usePoll
  // deps unaffected) — only the human-readable label is masked.
  // Memoised (0.7.3 P2): this object is passed to all four map tiles plus
  // Sun/Tides/Aurora, so rebuilding it every render would defeat their memos.
  const displayLocation: WeatherLocation = useMemo(
    () => (t.streamerMode
      ? { ...t.weatherLocation, label: redactLocation(t.weatherLocation.label, t.streamerMode) }
      : t.weatherLocation),
    [t.streamerMode, t.weatherLocation],
  );

  // Platform-wide formats (0.7.2 §3), resolved once per setting change and
  // threaded to tiles as plain props — tiles never read tweaks directly.
  const hour12 = useMemo(() => resolveHour12(t.clockFormat), [t.clockFormat]);
  const tempUnit: TempUnit = useMemo(() => resolveTempUnit(t.tempUnit), [t.tempUnit]);
  const windUnit: WindUnit = useMemo(() => resolveWindUnit(t.windUnit), [t.windUnit]);

  // ── Stable callback identities (0.7.3 P2) ─────────────────────────────────
  // renderTile handed every tile a fresh arrow closure each render, which
  // would defeat React.memo entirely. These refs let the handlers below stay
  // referentially stable while still reading live state.
  const activeOrientationRef = useRef(activeOrientation);
  activeOrientationRef.current = activeOrientation;
  const updateActiveOrientationRef = useRef(updateActiveOrientation);
  updateActiveOrientationRef.current = updateActiveOrientation;
  // The phone shows its own tile list, so that is where its settings go.
  const phoneTilesRef = useRef(phoneTiles);
  phoneTilesRef.current = phoneTiles;
  const setPhoneTilesRef = useRef(setPhoneTiles);
  setPhoneTilesRef.current = setPhoneTiles;

  /** One stable setter per instance id — the closure captures only the id, and
   *  reads the live tile list through a ref at call time. */
  const configSettersRef = useRef(new Map<string, (next: Record<string, unknown>) => void>());
  const configSetterFor = useCallback((instanceId: string) => {
    const map = configSettersRef.current;
    let fn = map.get(instanceId);
    if (!fn) {
      fn = (next: Record<string, unknown>) => {
        if (isPhone) {
          setPhoneTilesRef.current(setPhoneTileConfig(phoneTilesRef.current, instanceId, next));
          return;
        }
        updateActiveOrientationRef.current({
          tiles: updateInstance(activeOrientationRef.current.tiles, instanceId, { config: next }),
        });
      };
      map.set(instanceId, fn);
    }
    return fn;
  }, []);

  // setTweak is already useCallback-stable inside useTweaks, so these are too.
  const setAudioSource = useCallback((s: AudioSource) => setTweak('vizAudioSource', s), [setTweak]);
  const setEq = useCallback((enabled: boolean, bands: number[]) => {
    setTweak('eqEnabled', enabled);
    setTweak('eqBands', bands);
  }, [setTweak]);
  const setVizModeStable = useCallback((m: VizMode) => setTweak('vizMode', m), [setTweak]);

  const needsCity = isPlaceholderLocation(t.weatherLocation);
  const pickCity = useCallback((loc: WeatherLocation) => setTweak('weatherLocation', loc), [setTweak]);

  // What Ctrl+K lists. Built only while it is open.
  /** Adds the tile, or finds the one that is there, and points it out. */
  const showTile = (type: TileType) => {
    const id = addTileInstance(type);
    setSelectedInstanceId(id);
    setSpotlightId(id);
  };
  const paletteItems = (): PaletteItem[] => {
    const action = (id: string, label: string, run: () => void, hint?: string, keywords?: string): PaletteItem =>
      ({ id: `action:${id}`, group: 'Actions', label, run, hint, keywords });
    return [
      action('edit', editMode ? 'Finish editing' : 'Edit layout', () => setEditMode((m) => !m), shortcutLabel('mod+E'), 'move resize arrange tiles'),
      action('fullscreen', isFullscreen ? 'Leave fullscreen' : 'Fullscreen', () => void toggleFullscreen(), IS_MAC ? '⌃⌘F' : 'F11', 'full screen'),
      visualsPausedUntil === null
        ? action('pause', 'Pause visuals', () => pauseVisuals(null), undefined, 'stop freeze visualizer')
        : action('pause', 'Resume visuals', resumeVisuals, undefined, 'start visualizer'),
      action('streamer', t.streamerMode ? 'Turn streamer mode off' : 'Turn streamer mode on', () => setTweak('streamerMode', !t.streamerMode), undefined, 'privacy hide location'),
      ...(historyAvailable.undo ? [action('undo', 'Undo layout change', () => layoutHistory.move(activeProfile.id, orientation, 'undo'))] : []),
      ...(historyAvailable.redo ? [action('redo', 'Redo layout change', () => layoutHistory.move(activeProfile.id, orientation, 'redo'))] : []),
      action('market', 'Marketplace', () => openMarket(), undefined, 'store shop download get more'),
      action('library', 'Library', () => setShowContentLibrary(true), undefined, 'installed manage update add tile'),
      action('gallery', 'Visualizer gallery', () => setShowGallery(true), undefined, 'styles browse'),
      action('profiles', 'Manage profiles', () => setShowSwitcher(true), undefined, 'switch create delete automation'),
      action('community', 'Community', () => setShowCommunity(true), undefined, 'forum creators'),
      action('notifications', 'Notifications', () => setShowNotifications(true)),
      action('account', 'Your marketplace profile', () => setShowProfile(true), undefined, 'account sign in'),
      action('settings', 'Settings', () => openSettingsAt(), shortcutLabel('mod+,'), 'preferences options'),
      action('shortcuts', 'Keyboard shortcuts', () => setShowShortcuts(true), '?', 'keys help'),
      ...t.profiles.map((p, i): PaletteItem => ({
        id: `profile:${p.id}`, group: 'Profiles', label: p.name, keywords: 'profile switch',
        hint: p.id === t.activeProfileId ? 'Current' : i < 9 ? shortcutLabel(`mod+${i + 1}`) : undefined,
        run: () => selectProfileManually(p.id),
      })),
      ...vizStyles.map((s): PaletteItem => ({
        id: `viz:${s.id}`, group: 'Visualizers', label: s.label, vizMode: s.id, keywords: 'visualizer visualiser style',
        hint: s.id === t.vizMode ? 'Current' : undefined,
        run: () => setTweak('vizMode', s.id),
      })),
      ...tileCatalog.map((e): PaletteItem => ({
        id: `tile:${e.type}`, group: 'Tiles', label: e.meta.label, keywords: `${e.meta.description} add tile widget`,
        hint: !e.meta.multiInstance && findInstance(activeOrientation.tiles, e.type) ? 'Show' : 'Add',
        run: () => showTile(e.type),
      })),
      ...activeOrientation.tiles.map((inst): PaletteItem => ({
        id: `large:${inst.instanceId}`, group: 'Tiles', hint: 'Open large', keywords: 'enlarge expand zoom big full',
        label: inst.name ?? tileCatalog.find((e) => e.type === inst.type)?.meta.label ?? inst.type,
        run: () => { setEditMode(false); enlarge(inst.instanceId); },
      })),
      ...SETTINGS_ROWS.filter(([id]) => !IS_MAC || !NOT_ON_MAC.has(id)).map(([id, pane, label]): PaletteItem => ({
        id: `setting:${id}`, group: 'Settings', label, hint: pane.charAt(0).toUpperCase() + pane.slice(1).replace('-', ' '),
        keywords: `${pane} setting ${(SETTINGS_KEYWORDS[id] ?? []).join(' ')}`,
        run: () => openSettingsAt(pane, id),
      })),
    ];
  };

  // `tileEditing` is the phone's: it edits one tile at a time (PhoneDashboard),
  // not every tile while the page is in edit mode.
  const pageEditMode = editMode;
  const renderTile = (instance: TileInstance, tileEditing?: boolean) => {
    const editMode = tileEditing ?? pageEditMode;
    // Hydration first: the saved city must not flash as missing at launch.
    if (needsCity && tweaksHydrated && NEEDS_CITY.has(instance.type) && !isBundleTile(instance.type)) {
      return (
        <HFTile title={TILE_META[instance.type].label} density={t.density} style={{ height: '100%' }}>
          <CityPrompt accent={accent} streamer={t.streamerMode} onPick={pickCity} />
        </HFTile>
      );
    }
    if (bootInfo().safeMode && pausedInSafeMode(instance.type)) {
      const title = instance.name ?? (isBundleTile(instance.type) ? bundleIdOf(instance.type) ?? instance.type : TILE_META[instance.type].label);
      return <PausedTile title={title} density={t.density} accent={accent} />;
    }
    switch (instance.type) {
      case 'discord':
        return (
          <DiscordTile
            density={t.density} accent={accent}
            askPresence={!isPhone && !t.discordPresenceAsked && !t.discordRichPresence}
            onAnswerPresence={(share) => { setTweak('discordRichPresence', share); setTweak('discordPresenceAsked', true); }}
          />
        );
      case 'spotify':
        return <SpotifyTile density={t.density} accent={accent} accent2={accent2} track={track} playback={livePlayback} sourceAppId={liveSourceAppId} spectrumRef={spectrumRef} />;
      case 'musicPlayer':
        return <MusicPlayerTile density={t.density} accent={accent} accent2={accent2} track={track} playback={livePlayback} sourceAppId={liveSourceAppId} spectrumRef={spectrumRef} />;
      case 'musicQueue':
        return <MusicQueueTile density={t.density} accent={accent} playback={livePlayback} sourceAppId={liveSourceAppId} />;
      case 'musicLyrics':
        return <MusicLyricsTile density={t.density} accent={accent} liveTrack={livePlaying} playback={livePlayback} sourceAppId={liveSourceAppId} />;
      case 'claude':
        return <ClaudeCodeTile density={t.density} accent={accent} />;
      case 'mixer':
        return (
          <AudioMixerTile
            density={t.density} accent={accent} accent2={accent2} spectrumRef={spectrumRef}
            audioSource={t.vizAudioSource}
            onSetAudioSource={setAudioSource}
            eqEnabled={t.eqEnabled}
            eqBands={t.eqBands}
            eqError={eqError}
            onSetEq={setEq}
          />
        );
      case 'notes':
        return <NotesTile density={t.density} accent={accent} todos={t.todos} setTodos={(next) => setTweak('todos', next)} />;
      case 'sysmon':
        return <SysMonTile density={t.density} accent={accent} accent2={accent2} tempUnit={tempUnit} />;
      case 'clock':
        return <NowAndForecastTile density={t.density} accent={accent} accent2={accent2} streamer={t.streamerMode} hour12={hour12} tempUnit={tempUnit} windUnit={windUnit} needsCity={needsCity && tweaksHydrated} onPickCity={isPhone ? undefined : pickCity} location={displayLocation} sceneMoving={!isPhone && !anyOverlayOpen && t.perfMode !== 'battery' && power.level === 'full' && !t.vizReduceFlashing} />;
      case 'viz':
        return (
          <VizHero
            mode={vizPreview ?? t.vizMode}
            accent={vizAccent}
            accent2={vizAccent2}
            track={track}
            spectrumRef={spectrumRef}
            playback={livePlayback}
            showArtBg={t.vizArtBg}
            sensitivity={vizSensitivity}
            autoGain={t.vizAutoGain}
            smoothing={vizSmoothing}
            lyricsOverlayEnabled={t.lyricsOverlayEnabled}
            videoEnabled={t.videoEnabled}
            videoBookmarks={t.videoBookmarks}
            videoCurrentUrl={t.videoCurrentUrl}
            videoAvailable={t.videoBookmarks.length > 0}
            onToggleVideo={() => setTweak('videoEnabled', !t.videoEnabled)}
            onNavigate={(url) => setTweak('videoCurrentUrl', url)}
            onExit={() => setTweak('videoEnabled', false)}
            overlaysOpen={anyOverlayOpen || enlargeMoving || (enlarged !== undefined && enlarged.type !== 'viz')}
            // Anything that covers the canvas pauses the visualizer — those
            // panels are opaque, so drawing behind them is pure waste. Before
            // 0.7.3 only the gallery counted, and opening Settings left the
            // visualizer rendering at full FPS behind it. The Market joins the
            // set for the same reason, and more so: it is full-bleed, so it
            // covers the canvas completely rather than partially.
            // editMode (0.9.12): drag/resize gestures only exist in edit
            // mode, and a live (potentially 4K WebGL) draw loop competing
            // with pointer handling was the reported jank — freeze the viz
            // for the whole editing session.
            // A tile opened large covers most of the canvas and dims the rest,
            // so it counts as a cover too, unless it is this visualizer.
            // Silence is not a reason to pause here: the visualizer follows
            // the audio itself (VizProps.followSound), so sound from an app
            // without a media session still moves it.
            paused={editMode || (t.videoEnabled && t.videoBookmarks.length > 0) || canvasCovered || visualsPausedUntil !== null
              || hiddenByEnlarged(instance.instanceId, isPhone ? undefined : enlarged?.instanceId, vizPreview !== null)}
            onConfigure={() => setShowGallery(true)}
            notice={vizNotice}
            onNoticeAnswer={answerVizNotice}
            audioDebug={t.audioDebug}
            catalogRemoved={t.catalogRemoved}
            onOpenAudioSettings={isPhone ? undefined : () => setShowSettings(true)}
            onOpenLibrary={(rail) => {
              if (rail === 'preset:all') openMarket('preset');
              else setShowContentLibrary(true);
            }}
          />
        );
      case 'streamDeck':
        return (
          <StreamDeckTile
            config={parseStreamDeckConfig(instance.config)}
            setConfig={(next) => configSetterFor(instance.instanceId)(next as unknown as Record<string, unknown>)}
            editing={editMode}
            density={t.density}
            accent={accent}
            vizMode={t.vizMode}
            setVizMode={setVizModeStable}
            profiles={t.profiles}
            setActiveProfileId={selectProfileManually}
            catalogRemoved={t.catalogRemoved}
          />
        );
      case 'weatherRadar':
        return (
          <RadarTile
            density={t.density}
            accent={accent}
            location={displayLocation}
            config={instance.config as Record<string, unknown> | undefined}
            setConfig={configSetterFor(instance.instanceId)}
            redacted={t.streamerMode}
            hour12={hour12}
          />
        );
      case 'pomodoro':
        return (
          <PomodoroTile
            density={t.density}
            accent={accent}
            editing={editMode}
            state={t.pomodoro.state}
            setState={(next) => setTweak('pomodoro', { ...t.pomodoro, state: next })}
            settings={t.pomodoro.settings}
            setSettings={(next) => setTweak('pomodoro', { ...t.pomodoro, settings: next })}
          />
        );
      case 'sun':
        return (
          <SunTile
            density={t.density}
            accent={accent}
            location={displayLocation}
            hour12={hour12}
          />
        );
      case 'aurora':
        return (
          <AuroraTile
            density={t.density}
            accent={accent}
            location={displayLocation}
            hour12={hour12}
          />
        );
      case 'airQuality':
        return (
          <AirQualityTile
            density={t.density}
            accent={accent}
            location={displayLocation}
          />
        );
      case 'stocks':
        return (
          <StocksTile
            instanceId={instance.instanceId}
            density={t.density}
            accent={accent}
            editing={editMode}
            config={instance.config as Record<string, unknown> | undefined}
            setConfig={configSetterFor(instance.instanceId)}
          />
        );
      case 'gold':
        return <GoldTile density={t.density} accent={accent} />;
      case 'lawsOfPower':
        return (
          <LawsOfPowerTile
            instanceId={instance.instanceId}
            density={t.density}
            accent={accent}
            editing={editMode}
            config={instance.config as Record<string, unknown> | undefined}
            setConfig={configSetterFor(instance.instanceId)}
          />
        );
      case 'pet':
        return (
          <PetTile
            density={t.density}
            accent={accent}
            editing={editMode}
            state={t.pet}
            setState={(next) => setTweak('pet', next)}
          />
        );
      case 'news':
        return (
          <NewsTile
            instanceId={instance.instanceId}
            density={t.density}
            accent={accent}
            editing={editMode}
            config={instance.config as Record<string, unknown> | undefined}
            setConfig={configSetterFor(instance.instanceId)}
          />
        );
      case 'tides':
        return (
          <TidesTile
            density={t.density}
            accent={accent}
            editing={editMode}
            location={displayLocation}
            config={instance.config as Record<string, unknown> | undefined}
            setConfig={configSetterFor(instance.instanceId)}
            streamer={t.streamerMode}
            hour12={hour12}
          />
        );
      case 'streamChat':
        return (
          <StreamChatTile
            instanceId={instance.instanceId}
            density={t.density}
            accent={accent}
            editing={editMode}
            config={instance.config as Record<string, unknown> | undefined}
            setConfig={configSetterFor(instance.instanceId)}
          />
        );
      case 'homeAssistant':
        return (
          <HomeAssistantTile
            density={t.density}
            accent={accent}
            editing={editMode}
          />
        );
      case 'scratchpad':
        return (
          <ScratchpadTile
            instanceId={instance.instanceId}
            density={t.density}
            accent={accent}
          />
        );
      case 'onThisDay':
        return <OnThisDayTile density={t.density} accent={accent} />;
      case 'iss':
        return (
          <IssTile
            density={t.density}
            accent={accent}
            location={displayLocation}
            config={instance.config as Record<string, unknown> | undefined}
            setConfig={configSetterFor(instance.instanceId)}
            redacted={t.streamerMode}
          />
        );
      case 'pollen':
        return <PollenTile density={t.density} accent={accent} editing={editMode} location={displayLocation} />;
      case 'solarFlare':
        return <SolarFlareTile density={t.density} accent={accent} />;
      case 'lightning':
        return (
          <LightningTile
            density={t.density}
            accent={accent}
            location={displayLocation}
            config={instance.config as Record<string, unknown> | undefined}
            setConfig={configSetterFor(instance.instanceId)}
            redacted={t.streamerMode}
          />
        );
      case 'aircraft':
        return (
          <AircraftTile
            density={t.density}
            accent={accent}
            location={displayLocation}
            config={instance.config as Record<string, unknown> | undefined}
            setConfig={configSetterFor(instance.instanceId)}
            redacted={t.streamerMode}
          />
        );
      case 'activeWindow':
        return <ActiveWindowTile density={t.density} accent={accent} />;
      case 'docker':
        return <DockerTile density={t.density} accent={accent} />;
      case 'energy':
        return (
          <EnergyTile
            density={t.density}
            accent={accent}
            accent2={accent2}
            editing={editMode}
            config={instance.config as Record<string, unknown> | undefined}
            setConfig={configSetterFor(instance.instanceId)}
          />
        );
      case 'dateTime':
        return (
          <DateTimeTile
            density={t.density}
            accent={accent}
            config={instance.config as Record<string, unknown> | undefined}
            setConfig={configSetterFor(instance.instanceId)}
            hour12={hour12}
          />
        );
      default: {
        // Every BuiltinTileType is handled by a case above, so reaching here
        // means instance.type is a `bundle:<id>` tile. Four states:
        //  1. (not bundle — unreachable, handled by the cases above)
        //  2. catalog hasn't loaded yet — render nothing rather than guess.
        //  3. present in the loaded catalog — render its view.json payload.
        //  4. absent from a loaded catalog — offer to install it, without
        //     touching the layout (the slot is the user's to keep or remove).
        if (!isBundleTile(instance.type)) return null;
        if (!tileCatalogLoaded) return null;
        const entry = tileCatalog.find((e) => e.type === instance.type);
        if (!entry) {
          return (
            <MissingTileCard
              bundleId={bundleIdOf(instance.type) ?? instance.type}
              density={t.density}
              accent={accent}
              onOpenLibrary={() => setShowContentLibrary(true)}
            />
          );
        }
        return (
          <DeclarativeTile
            bundleId={entry.bundleId ?? bundleIdOf(instance.type) ?? instance.type}
            instanceId={instance.instanceId}
            density={t.density}
            accent={accent}
            editing={editMode}
          />
        );
      }
    }
  };

  return (
    <StreamerContext.Provider value={t.streamerMode}>
    <div style={{ width: '100vw', height: '100vh', background: 'transparent', overflow: 'hidden' }}>
      {/* ^ was '#000' — always covered by the opaque canvas below when glass
          is off, so 'transparent' is pixel-identical; with glass on it must
          not block the desktop. The canvas div is the ONE layer that carries
          --surface-canvas (stacking it twice would double-darken the glass). */}
      <div data-canvas-root style={{
        width: '100%', height: '100%',
        background: 'var(--surface-canvas, #06070a)', position: 'relative', overflow: 'hidden',
      }}>
        {/* Goes inert while a dialog is open (see ModalPanel). display:contents
            so the bars and tiles still lay out against the canvas root. */}
        <div data-modal-background style={{ display: 'contents' }}>
        {isPhone && (
          <PhoneDashboard
            accent={accent}
            profiles={t.profiles}
            activeProfileId={activeProfile.id}
            onSelectProfile={selectProfileManually}
            onManageProfiles={() => setShowSwitcher(true)}
            tiles={phoneTiles}
            setTiles={setPhoneTiles}
            renderTile={(pt, tileEditing) => (
              <ErrorBoundary inline surface={pt.name ?? pt.type}>
                <Suspense fallback={<TileSkeleton rows={3} />}>
                  {renderTile({ instanceId: pt.instanceId, type: pt.type, config: pt.config, name: pt.name, rect: { x: 0, y: 0, w: 1, h: 1 } }, tileEditing)}
                </Suspense>
              </ErrorBoundary>
            )}
            catalog={tileCatalog}
            newId={newId}
            editMode={editMode}
            setEditMode={setEditMode}
            menu={[
              { label: 'Settings', onClick: () => setShowSettings(true) },
              { label: 'Switch PC…', onClick: () => window.ReactNativeWebView?.postMessage(JSON.stringify({ type: 'hubs' })) },
              { label: 'Notifications', onClick: () => setShowNotifications(true) },
              { label: 'Community', onClick: () => setShowCommunity(true) },
              { label: 'Your profile', onClick: () => setShowProfile(true) },
            ]}
          />
        )}
        {!isPhone && <TopChrome
          accent={accent} editMode={editMode} setEditMode={setEditMode}
          streamerMode={t.streamerMode}
          setStreamerMode={(b) => setTweak('streamerMode', b)}
          hidden={topBarHidden}
          dragLocked={isFullscreen}
          onBarEnter={() => setTopBarRevealed(true)}
          onBarLeave={() => setTopBarRevealed(false)}
          // Only wired when the feature is on: when it's off topBarHidden is
          // already unconditionally false (see the topBarHidden computation
          // above), so topBarMenuOpen is dead state — skipping the setter
          // here means TopChrome's report-up effect becomes a true no-op and
          // toggling the ⋯ menu no longer re-renders App at all.
          onMenuOpenChange={autoHideTopBar ? setTopBarMenuOpen : undefined}
          profiles={t.profiles}
          activeProfileId={t.activeProfileId}
          setActiveProfileId={selectProfileManually}
          onSwitcher={() => setShowSwitcher(true)}
          onOnboarding={() => setShowOnboarding(true)}
          onSettings={() => setShowSettings(true)}
          onProfile={() => setShowProfile(true)}
          onMarket={() => openMarket()}
          compact={canvas.w < 1100}
          onCommunity={() => setShowCommunity(true)}
          onAdmin={isStaff ? () => setShowAdmin(true) : undefined}
          onNotifications={() => setShowNotifications(true)}
          unread={unread}
          contentUpdates={contentUpdates}
          onContentUpdates={() => { setLibrarySection('updates'); setShowContentLibrary(true); }}
          onShortcuts={() => setShowShortcuts(true)}
          onPalette={() => setShowPalette(true)}
          closeTitle={t.closeToTray ? 'Close to tray' : 'Quit'}
          onCloseWindow={() => {
            if (t.closeToTray && !t.closeChoiceMade) setCloseChoice('closing');
            else void closeWindow();
          }}
        />}
        {!isPhone && topBarHidden && (
          // 4px reveal strip (0.6.7 §3): invisible, sits at the very top edge
          // ONLY while the bar is hidden. Hovering it reveals the bar; it
          // unmounts whenever the bar is visible so it can never block the
          // bar's own top edge.
          <div
            onPointerEnter={() => setTopBarRevealed(true)}
            style={{
              position: 'fixed', top: 0, left: 0, right: 0, height: 4,
              zIndex: 40, background: 'transparent', pointerEvents: 'auto',
            }}
          />
        )}
        {accentLinked && !showOnboarding && themeToast !== null && (
          <ThemeToast accent={accent} title={themeToast} />
        )}
        {!isPhone && paintOrder(tileMotion.shown).map((instance) => {
          // Backdrop-blur suppression (0.9.13): blurring an ANIMATING
          // backdrop costs ~10x blurring a static one (measured — see
          // TileFrame). Tiles overlapping a viz rect drop their glass blur;
          // everything else keeps the exact look. Glass mode is exempt on
          // purpose: translucency is its whole point and the user opted in.
          const overViz = !glassOn
            && instance.type !== 'viz'
            && activeOrientation.tiles.some((v) => v.type === 'viz' && rectsOverlap(v.rect, instance.rect));
          return (
            <TileFrame
              key={instance.instanceId}
              id={instance.instanceId}
              rect={instance === enlarged ? enlargedRectFrac(canvas, topInsetPx) : renderRectFrac(instance.rect, canvas, topInsetPx)}
              enlarged={instance === enlarged}
              onToggleEnlarged={() => enlarge(instance === enlarged ? null : instance.instanceId)}
              suppressBackdropBlur={overViz || instance === enlarged}
              editing={editMode}
              snap={t.editSnap}
              neighbours={() => neighboursOf(instance.instanceId, activeOrientation.tiles, canvas, topInsetPx)}
              topInsetPx={topInsetPx}
              selected={selectedInstanceId === instance.instanceId}
              highlight={spotlightId === instance.instanceId}
              onSelect={() => setSelectedInstanceId(instance.instanceId)}
              onChange={(r) => {
                tileMotion.hold(instance.instanceId); // it is under the pointer already
                updateActiveOrientation({
                  tiles: updateInstance(activeOrientation.tiles, instance.instanceId, { rect: r }),
                });
              }}
              accent={accent}
            >
              {/* Per-tile boundary (0.9.14): one tile's throw renders as
                  one broken tile with a Try-again, never a blank canvas. */}
              <ErrorBoundary inline surface={instance.name ?? instance.type}>
                <Suspense fallback={<TileSkeleton rows={3} />}>
                  {renderTile(instance)}
                </Suspense>
              </ErrorBoundary>
            </TileFrame>
          );
        })}
        {enlarged && !isPhone && (
          <div className="tile-scrim" onClick={() => enlarge(null)} style={{ position: 'absolute', inset: 0, zIndex: 8, background: 'rgba(4,5,8,0.7)' }} />
        )}
        {/* Gated on hydration so it can't flash before the saved layout loads. */}
        {!isPhone && tweaksHydrated && t.profiles.length > 0 && activeOrientation.tiles.length === 0 && (
          <EmptyCanvas
            accent={accent}
            color={activeProfile.color}
            orientation={orientation}
            otherHasTiles={activeProfile[orientation === 'landscape' ? 'portrait' : 'landscape'].tiles.length > 0}
            canUndo={historyAvailable.undo}
            onAddTile={openTileLibrary}
            onUseTiles={(tiles) => updateActiveOrientation({ tiles })}
            onCopyOther={() => updateActiveOrientation({
              tiles: arrangeTiles(
                activeProfile[orientation === 'landscape' ? 'portrait' : 'landscape'].tiles.map((tile) => {
                  const copy = { ...structuredClone(tile), instanceId: newId() };
                  tileData.copy(tile.instanceId, copy.instanceId);
                  return copy;
                }),
                canvas, orientation, topInsetPx,
              ),
            })}
            onUndo={() => layoutActionsRef.current('undo')}
          />
        )}
        {!isPhone && <BottomStatus
          accent={accent}
          onSwitcher={() => setShowSwitcher(true)}
          profileName={activeProfile.name}
          tileCount={visibleTileCount}
          audioSource={t.vizAudioSource}
          streamer={t.streamerMode}
          spectrumRef={spectrumRef}
          power={power}
        />}
        </div>
        {tweaksStorage.error && <div role="alert" style={{ position: 'fixed', bottom: 40, left: 20, right: 20, zIndex: 3000, padding: 12, background: '#451a1a', borderRadius: 8 }}>
        {tweaksStorage.error} <button onClick={tweaksStorage.retry}>Retry</button>
      </div>}
      {/* Always mounted, so edit mode toggled under an open dialog is inert too. */}
      <div data-modal-background style={{ display: 'contents' }}>
      {editMode && !isPhone && (
          <EditModeOverlay
            historyControls={<span className="feature-controls" style={{ display: 'contents' }}>
              <button disabled={!activeOrientation.tiles.length} aria-pressed={tidyMode !== null} title="Even out the gaps and edges. Shows a preview first" onClick={() => setTidyMode(tidyMode ? null : 'tidy')}>Tidy</button>
              <button disabled={!historyAvailable.undo} onClick={() => layoutActionsRef.current('undo')} title={`Undo (${shortcutLabel('mod+Z')})`}>Undo</button>
              <button disabled={!historyAvailable.redo} onClick={() => layoutActionsRef.current('redo')} title={`Redo (${shortcutLabel('mod+Shift+Z')})`}>Redo</button>
              <button onClick={() => { updateActiveProfile({ layoutCheckpoints: { ...activeProfile.layoutCheckpoints, [orientation]: structuredClone(activeOrientation) } }); setCheckpointNotice('Checkpoint saved'); }} title="Keep this arrangement for recovery after a restart">Save checkpoint</button>
              <button disabled={!activeProfile.layoutCheckpoints?.[orientation]} onClick={() => {
                const saved = activeProfile.layoutCheckpoints?.[orientation];
                if (saved) { updateActiveOrientation(restoreLayout(saved, activeOrientation)); setCheckpointNotice('Checkpoint restored'); }
              }}>Restore checkpoint</button>
              {checkpointNotice && <span role="status" style={{ fontSize: 11 }}>{checkpointNotice}</span>}
            </span>}
            accent={accent}
            accent2={accent2}
            onExit={() => setEditMode(false)}
            onRemove={(instanceId) => updateActiveOrientation({
              tiles: removeInstance(activeOrientation.tiles, instanceId),
            })}
            onOpenLibrary={openTileLibrary}
            tiles={activeOrientation.tiles}
            setTiles={(next) => updateActiveOrientation({ tiles: next })}
            selectedInstanceId={selectedInstanceId}
            setSelectedInstanceId={setSelectedInstanceId}
            snap={t.editSnap}
            setSnap={(v) => setTweak('editSnap', v)}
            showGuides={t.editGuides}
            setShowGuides={(v) => setTweak('editGuides', v)}
            showGrid={t.editGrid}
            setShowGrid={(v) => setTweak('editGrid', v)}
            onDismissHint={t.editHintSeen ? undefined : () => setTweak('editHintSeen', true)}
            profileName={activeProfile.name}
            catalogRemoved={t.catalogRemoved}
            topInsetPx={topInsetPx}
          />
        )}
      {editMode && !isPhone && tidyMode && (
        <TidyPreview
          accent={accent} tiles={activeOrientation.tiles} canvas={canvas} orientation={orientation} topInsetPx={topInsetPx}
          mode={tidyMode} setMode={setTidyMode} onCancel={() => setTidyMode(null)}
          labelFor={(tile) => tile.name ?? tileCatalog.find((e) => e.type === tile.type)?.meta.label ?? tile.type}
          onApply={(tiles) => {
            updateActiveOrientation({ tiles });
            setTidyMode(null);
          }}
        />
      )}
      </div>
        <Presence>
        {showSwitcher && (
          <ErrorBoundary surface="Profiles" onClose={() => setShowSwitcher(false)}>
          <ProfileSwitcher
            availableTiles={tileCatalogLoaded ? tileCatalog.map(entry => entry.type) : null}
            automationPanel={<ProfileAutomationPanel value={automationSettings} set={value => setTweak('profileAutomation', value)} profiles={t.profiles} activeProfileId={t.activeProfileId} uiScale={t.uiScale} paused={automation.paused} resume={automation.resume} status={automation.status} />}
            accent={accent}
            profiles={t.profiles}
            activeProfileId={t.activeProfileId}
            setActiveProfileId={selectProfileManually}
            setProfiles={(next) => setProfiles(next)}
            onDeleted={(profile, index, wasActive) => offerUndo({
              message: `Deleted the profile “${profile.name}”`,
              undo: () => {
                setProfiles(reinsertProfile(liveTweaksRef.current.profiles, profile, index));
                if (wasActive) selectProfileManually(profile.id);
              },
            })}
            orientation={orientation}
            onPublish={() => { setShowSwitcher(false); setShowPublish(true); }}
            onClose={() => setShowSwitcher(false)}
          />
          </ErrorBoundary>
        )}
        </Presence>
        <Presence>
        {showPublish && (
          <ErrorBoundary surface="Publish layout" onClose={() => setShowPublish(false)}>
          <Suspense fallback={<PendingScrim />}>
            <PublishLayout
              accent={accent}
              layoutName={activeProfile.name}
              source={{
                landscape: activeProfile.landscape.tiles, portrait: activeProfile.portrait.tiles,
                accent, accent2, density: t.density, glass: t.glassEnabled, vizMode: t.vizMode,
              }}
              onClose={() => setShowPublish(false)}
            />
          </Suspense>
          </ErrorBoundary>
        )}
        </Presence>
        <Presence>
        {showOnboarding && (
          <ErrorBoundary surface="Setup" onClose={() => { setTweak('onboardingDone', true); setShowOnboarding(false); }}>
          <Onboarding
            uiScale={t.onboardingDone ? t.uiScale : null}
            spectrumRef={spectrumRef}
            audioSourceLabel={describeAudioSource(t.vizAudioSource, exe => exe, null)}
            reduceFlashing={t.vizReduceFlashing}
            onReduceFlashing={(on) => setTweak('vizReduceFlashing', on)}
            onAllowAudio={holdAudio ? () => setAudioExplained(true) : undefined}
            accent={accent}
            profiles={t.profiles}
            onFinish={(result) => {
              // Apply user choices to tweaks. If result is undefined (Skip setup),
              // we still mark onboardingDone but don't apply anything.
              if (result?.profileId) {
                setTweak('activeProfileId', result.profileId);
              }
              // Location chosen in onboarding (0.9.6): the existing
              // t.weatherLocation effect pushes it to Rust, so every
              // location-aware tile updates from this one write.
              if (result?.uiScale) setTweak('uiScale', result.uiScale);
              if (result?.weatherLocation) {
                setTweak('weatherLocation', result.weatherLocation);
              }
              if (result?.hiddenForActive) {
                const targetId = result.profileId ?? t.activeProfileId;
                const hiddenMap = result.hiddenForActive!;
                setProfiles(t.profiles.map((p) => {
                  if (p.id !== targetId) return p;
                  const hideTypes = (Object.keys(hiddenMap) as TileType[]).filter((type) => hiddenMap[type]);
                  let landTiles = p.landscape.tiles;
                  let portTiles = p.portrait.tiles;
                  for (const type of hideTypes) {
                    const li = findInstance(landTiles, type);
                    if (li) landTiles = removeInstance(landTiles, li.instanceId);
                    const pi = findInstance(portTiles, type);
                    if (pi) portTiles = removeInstance(portTiles, pi.instanceId);
                  }
                  return { ...p, landscape: { tiles: landTiles }, portrait: { tiles: portTiles } };
                }));
              }
              if (result?.integrations?.length) {
                const targetId = result.profileId ?? t.activeProfileId;
                setProfiles(t.profiles.map(profile => {
                  if (profile.id !== targetId) return profile;
                  const add = (orient: Orientation) => {
                    // An untouched starter re-flows to give them a slot; a
                    // layout the user arranged only gets free space filled.
                    const reflowed = withStarterExtras(profile[orient].tiles, orient, result.integrations ?? []);
                    if (reflowed) return { tiles: reflowed };
                    let tiles = profile[orient].tiles;
                    const size = orient === 'portrait' ? { w: 1440, h: 2560 } : { w: 2560, h: 1440 };
                    const defaults = orient === 'portrait' ? DEFAULT_PORTRAIT_LAYOUT : DEFAULT_LANDSCAPE_LAYOUT;
                    for (const type of result.integrations ?? []) {
                      if (tiles.some(tile => tile.type === type)) continue;
                      const rect = findEmptyRect(occupiedRects(tiles), defaults[type], size, topInsetPx);
                      tiles = addInstance(tiles, { instanceId: newId(), type, rect });
                    }
                    return { tiles };
                  };
                  return { ...profile, landscape: add('landscape'), portrait: add('portrait') };
                }));
              }
              setTweak('onboardingDone', true);
              setShowOnboarding(false);
            }}
          />
          </ErrorBoundary>
        )}
        </Presence>
        <Presence>
        {showGallery && (
          <ErrorBoundary surface="Visualizer gallery" onClose={() => setShowGallery(false)}>
          <Suspense fallback={<PendingScrim />}>
            <VizGallery
              accent={vizAccent}
              accent2={vizAccent2}
              spectrumRef={spectrumRef}
              currentMode={t.vizMode}
              sensitivity={vizSensitivity}
            autoGain={t.vizAutoGain}
              smoothing={vizSmoothing}
              held={vizNotice === 'flashing'}
              onNoticeAnswer={answerVizNotice}
              onPick={(m) => setTweak('vizMode', m)}
              onClose={() => setShowGallery(false)}
              onGetMore={() => { setShowGallery(false); openMarket('visualizer'); }}
              catalogRemoved={t.catalogRemoved}
            />
          </Suspense>
          </ErrorBoundary>
        )}
        </Presence>
        <Presence>
        {showContentLibrary && (
          <ErrorBoundary surface="Library" onClose={() => setShowContentLibrary(false)}>
          <LibraryView
            accent={accent}
            catalogRemoved={t.catalogRemoved}
            setCatalogRemoved={(next) => setTweak('catalogRemoved', next)}
            placedIn={(type) => profilesUsing(t.profiles, type)}
            onRemoveTileInstances={(type) => {
              const { profiles, removed } = stripTileType(liveTweaksRef.current.profiles, type);
              if (removed.length) setProfiles(profiles);
              // A bundle's folder is deleted too, so putting the tiles back
              // would leave empty frames — only built-ins can be undone here.
              if (isBundleTile(type)) return;
              offerUndo({
                message: `${TILE_META[type].label} hidden${removed.length ? ' and removed from your profiles' : ''}`,
                undo: () => {
                  setTweak('catalogRemoved', withoutRemoval(liveTweaksRef.current.catalogRemoved, catalogKey('tile', type)));
                  if (removed.length) setProfiles(reinsertTiles(liveTweaksRef.current.profiles, removed));
                },
              });
            }}
            placedTypes={placedTiles.map((p) => p.type)}
            tileCatalog={tileCatalog}
            onAddTileInstance={(type) => {
              const id = addTileInstance(type);
              setSelectedInstanceId(id);
              setSpotlightId(id); // also when it was there already
            }}
            onShowTile={(type) => { setShowContentLibrary(false); showTile(type); }}
            initialKind={libraryForTiles ? 'tile' : 'all'}
            onUse={(item) => {
              if (!performUse(item)) return false;
              setShowContentLibrary(false);
              return true;
            }}
            onVisualizerRemoved={onVisualizerRemoved}
            initialSection={librarySection}
            onClose={() => setShowContentLibrary(false)}
            initialQuery={librarySearch}
            onGetMore={(kind, query) => { setShowContentLibrary(false); openMarket(kind, query); }}
          />
          </ErrorBoundary>
        )}
        </Presence>
        <Presence>
        {showMarket && (
          // Guarded (0.8.5): these overlays are lazy behind `fallback={null}`,
          // so before this a throw inside one unmounted the whole React tree
          // and the app simply went black with no message.
          <ErrorBoundary surface="Marketplace" onClose={() => { setShowMarket(false); setMarketKind(null); }}>
          <Suspense fallback={<PendingScrim />}>
            <MarketView
              accent={accent}
              accent2={vizAccent2}
              spectrumRef={spectrumRef}
              catalogRemoved={t.catalogRemoved}
              setCatalogRemoved={(next) => setTweak('catalogRemoved', next)}
              initialFacets={marketKind ? { tags: [], kind: marketKind } : undefined}
              initialQuery={marketQuery}
              onClose={() => { setShowMarket(false); setMarketKind(null); }}
              onOpenLibrary={(section) => { setShowMarket(false); setMarketKind(null); setLibrarySection(section); setShowContentLibrary(true); }}
              profileNames={t.profiles.map((p) => p.name)}
              onAddLayout={(name, layout) => { addLayoutProfile(name, layout); setShowMarket(false); setMarketKind(null); }}
              useLabelFor={(item) => planUse(item)?.label ?? null}
              onUse={(item) => { if (performUse(item)) { setShowMarket(false); setMarketKind(null); } }}
              onOpenProfile={() => { setShowMarket(false); setMarketKind(null); setShowProfile(true); }}
              onOpenCommunity={() => { setShowMarket(false); setMarketKind(null); setShowCommunity(true); }}
              initialCreator={marketCreator}
              onCreatorConsumed={() => setMarketCreator(null)}
            />
          </Suspense>
          </ErrorBoundary>
        )}
        </Presence>
        <Presence>
        {showNotifications && (
          <ErrorBoundary surface="Notifications" onClose={() => setShowNotifications(false)}>
          <Suspense fallback={<PendingScrim />}>
            <NotificationsPanel
              accent={accent}
              onClose={() => setShowNotifications(false)}
              onOpenCreator={(handle) => {
                setShowNotifications(false);
                setMarketCreator(handle);
                setShowMarket(true);
              }}
            />
          </Suspense>
          </ErrorBoundary>
        )}
        </Presence>
        <Presence>
        {showAdmin && (
          <ErrorBoundary surface="Staff panel" onClose={() => setShowAdmin(false)}>
          <Suspense fallback={<PendingScrim />}>
            <AdminPanel
              accent={accent}
              onClose={() => setShowAdmin(false)}
              onOpenCreator={(handle) => {
                setShowAdmin(false);
                setMarketCreator(handle);
                setShowMarket(true);
              }}
            />
          </Suspense>
          </ErrorBoundary>
        )}
        </Presence>
        <Presence>
        {showCommunity && (
          <ErrorBoundary surface="Community" onClose={() => setShowCommunity(false)}>
          <Suspense fallback={<PendingScrim />}>
            <CommunityView
              accent={accent}
              onClose={() => setShowCommunity(false)}
              onOpenCreator={(handle) => {
                // Close first, then open the store on their page: the same
                // one-modal-at-a-time rule every other cross-link follows.
                setShowCommunity(false);
                setMarketCreator(handle);
                setShowMarket(true);
              }}
            />
          </Suspense>
          </ErrorBoundary>
        )}
        </Presence>
        <Presence>
        {showProfile && (
          <ErrorBoundary surface="Your profile" onClose={() => setShowProfile(false)}>
          <Suspense fallback={<PendingScrim />}>
            <ProfileView
              accent={accent}
              catalogRemoved={t.catalogRemoved}
              onClose={() => setShowProfile(false)}
            />
          </Suspense>
          </ErrorBoundary>
        )}
        </Presence>
      </div>

      {isPhone && <PhoneLinkBanner />}
      <Presence>
      {showSettings && (
        <ErrorBoundary surface="Settings" onClose={() => setShowSettings(false)}>
        <SettingsWindow
          key={settingsVisit}
          values={t}
          // TweakState is a strict superset of SettingsValues (same keys, same
          // types), but TS can't prove the per-key correspondence across two
          // generic signatures — hence the unknown bridge. Callers stay typed.
          set={(key, value) => {
            // 0.7.2 §2: switching auto-hide OFF re-claims the top band — a
            // one-time re-clamp of every profile/orientation so no tile stays
            // under the persistent bar. (The latched 0.6.7 pile repair is a
            // different migration and is untouched.)
            if (key === 'autoHideTopBar' && value === false) {
              // The live canvas (from useCanvas()) is only a real measurement
              // for the CURRENT orientation. The other orientation has no
              // live window to read — a rotated monitor is the closest real
              // scenario, so its canvas is estimated as the current one with
              // width/height swapped.
              const rotatedCanvas = { w: canvas.h, h: canvas.w };
              const canvasByOrientation: Record<Orientation, { w: number; h: number }> = orientation === 'landscape'
                ? { landscape: canvas, portrait: rotatedCanvas }
                : { landscape: rotatedCanvas, portrait: canvas };
              const reclamped = reclampProfilesBelowChrome(t.profiles, canvasByOrientation);
              if (reclamped !== t.profiles) setProfiles(reclamped);
            }
            setTweak(key, value as unknown as TweakState[typeof key]);
            if (key === 'closeToTray') setTweak('closeChoiceMade', true);
          }}
          accent={accent}
          accent2={accent2}
          accentLinked={accentLinked}
          trackTitle={track?.title ?? null}
          onOpenContentLibrary={() => { setShowSettings(false); setShowContentLibrary(true); }}
          onOpenMarket={() => { setShowSettings(false); setShowMarket(true); }}
          onOpenProfile={() => { setShowSettings(false); setShowProfile(true); }}
          onOpenCommunity={() => { setShowSettings(false); setShowCommunity(true); }}
          onReplayOnboarding={() => { setShowSettings(false); setShowOnboarding(true); }}
          // Close Settings and drop into edit mode so the empty canvas lands
          // with the "+ Add tile" picker one click away.
          onResetLayout={() => { resetLayout(); setShowSettings(false); setEditMode(true); }}
          onRestoreBookmarks={() => {
            const previous = t.videoBookmarks;
            const defaults = defaultBookmarks();
            setTweak('videoBookmarks', defaults);
            offerUndo({
              message: 'Bookmarks replaced with the defaults',
              // Keep anything added since; drop only what the restore put in.
              undo: () => setTweak('videoBookmarks', [
                ...previous,
                ...liveTweaksRef.current.videoBookmarks.filter((b) => ![...previous, ...defaults].some((x) => x.id === b.id)),
              ]),
            });
          }}
          onExportSettings={async () => {
            try {
              const { invoke } = await import('@tauri-apps/api/core');
              await invoke('tweaks_export', { json: JSON.stringify({ ...t, ...tileData.exported(t) }) });
            } catch (err) {
              console.warn('settings export/import failed:', err);
            }
          }}
          onImportSettings={async () => {
            try {
              const { invoke } = await import('@tauri-apps/api/core');
              const text = await invoke<string | null>('tweaks_import');
              if (text) setImportPlan(planImport(JSON.parse(text), t, migrateTweaks));
            } catch (err) {
              console.warn('settings export/import failed:', err);
            }
          }}
          onOpenBackups={() => setShowBackups(true)}
          onClose={() => setShowSettings(false)}
          initialPane={settingsPane}
          initialRow={settingsRow}
          hotkeys={{ ...hotkeys, set: (next) => setTweak('globalHotkeys', next) }}
          onSearchLibrary={(query) => { setShowSettings(false); setLibrarySearch(query); setShowContentLibrary(true); }}
          onSetUpTile={(type) => { setShowSettings(false); addTileByType(type); }}
          fullscreen={isFullscreen}
          onToggleFullscreen={() => void toggleFullscreen()}
        />
        </ErrorBoundary>
      )}
      </Presence>

      {tweaksStorage.problem && (
        <ModalPanel role="alertdialog" label="Settings could not be loaded">
        <SettingsRecovery
          problem={tweaksStorage.problem} accent={accent} current={TWEAK_DEFAULTS} migrate={migrateTweaks}
          onRetry={tweaksStorage.retry} onRestore={tweaksStorage.restore}
        />
        </ModalPanel>
      )}
      <Presence>
      {showBackups && (
        <ErrorBoundary surface="Backups" onClose={() => setShowBackups(false)}>
        <BackupsDialog
          accent={accent} current={t} migrate={migrateTweaks}
          onRestoreAll={restoreAll} onRestoreProfile={restoreProfile} onClose={() => setShowBackups(false)}
        />
        </ErrorBoundary>
      )}
      </Presence>
      <Presence>
      {importPlan && (
        <ImportDialog plan={importPlan} accent={accent} onApply={() => applyImport(importPlan)} onClose={() => setImportPlan(null)} />
      )}
      </Presence>
      <Presence>
      {settingsUndo && (
        <UndoNotice
          key={settingsUndo.at} label={settingsUndo.label} accent={accent}
          onUndo={() => { tweaksStorage.restore(settingsUndo.before); setSettingsUndo(null); }}
          onClose={() => setSettingsUndo(null)}
        />
      )}
      </Presence>

      <Presence>
      {showShortcuts && (
        <ShortcutsOverlay accent={accent} onClose={() => setShowShortcuts(false)} />
      )}
      </Presence>

      {t.perfDebug && <PerfDebugHUD />}
      {f11Report && <F11DiagnosticCard report={f11Report} onDismiss={windowPlacement.dismissReport} />}
      {recovered && <NoticeToast message="The dashboard stopped responding and was brought back." onDone={() => setRecovered(false)} />}

      {closeChoice && (
        <CloseChoiceDialog
          accent={accent}
          returned={closeChoice === 'returned'}
          onKeep={() => void answerCloseChoice(true)}
          onQuit={() => void answerCloseChoice(false)}
          onCancel={cancelCloseChoice}
        />
      )}
      {!isPhone && <RecoveryLayer accent={accent} reporting={showReport} setReporting={setShowReport} onOpenBackups={() => setShowBackups(true)} />}
      <Presence>{showPalette && (
        <ErrorBoundary surface="Command palette" onClose={() => setShowPalette(false)}>
          <CommandPalette
            items={paletteItems()} accent={accent}
            onPreviewViz={(mode) => setVizPreview(mode as VizMode | null)}
            onClose={() => setShowPalette(false)}
          />
        </ErrorBoundary>
      )}</Presence>
      {flash && <HubFlash key={flash.at} flash={flash} accent={accent} onDone={() => setFlash(null)} />}
      <Presence>{undoOffer && <UndoToast accent={accent} offer={undoOffer} onDone={() => setUndoOffer(null)} />}</Presence>
      <AlertLayer accent={accent} streamer={t.streamerMode} />
      <UpdateToast accent={accent} />
      {!isPhone && tweaksHydrated && (
        <WhatsNewCard
          accent={accent}
          existingUser={t.onboardingDone}
          onOpen={(target) => {
            if (target === 'marketplace') { openMarket(); return; }
            setSettingsPane(target.settings);
            setShowSettings(true);
          }}
        />
      )}
    </div>
    </StreamerContext.Provider>
  );
}

function TopChrome({ accent, editMode, setEditMode, streamerMode, setStreamerMode, profiles, activeProfileId, setActiveProfileId, onSwitcher, onOnboarding, onSettings, onShortcuts, onPalette, onProfile, onMarket, compact, onCommunity, onAdmin, onNotifications, unread, contentUpdates, onContentUpdates, hidden, dragLocked, onBarEnter, onBarLeave, onMenuOpenChange, closeTitle, onCloseWindow }: {
  accent: string;
  editMode: boolean;
  setEditMode: (b: boolean) => void;
  /** Streamer mode (0.7.1 §2): a menu item, plus a button on the bar while on. */
  streamerMode: boolean;
  setStreamerMode: (b: boolean) => void;
  profiles: Profile[];
  activeProfileId: string;
  setActiveProfileId: (id: string) => void;
  onSwitcher: () => void;
  onOnboarding: () => void;
  onSettings: () => void;
  onShortcuts: () => void;
  onPalette: () => void;
  /** Your marketplace identity. In the top bar rather than behind Settings:
   *  it is a place you go, not a preference you configure. */
  onProfile: () => void;
  /** The store. Named in full at every width: it is the one people go looking
   *  for, and the less used places share the menu to make room. */
  onMarket: () => void;
  compact: boolean;
  /** The community home — same reasoning. */
  onCommunity: () => void;
  /** The staff panel. Undefined for everyone who is not staff, so the
   *  button simply does not exist rather than appearing and refusing. */
  onAdmin?: () => void;
  onNotifications: () => void;
  /** Unread count for the bell's badge. */
  unread: number;
  /** Installed marketplace items with a newer version. Zero hides the button. */
  contentUpdates: number;
  onContentUpdates: () => void;
  /** Auto-hide (0.6.7 §3): when true the bar translates up out of view.
   *  App owns the decision — see topBarHidden in App(). */
  hidden: boolean;
  /** F11 fullscreen (0.9.8): suppress the bar's drag regions so the
   *  borderless-maximized window can't be dragged off the monitor. */
  dragLocked: boolean;
  /** Pointer entered/left the bar — App sets/clears topBarRevealed. */
  onBarEnter: () => void;
  onBarLeave: () => void;
  /** Reports the bar-LOCAL ⋯-menu state up so App's pin logic
   *  (state/topBar.ts) can hold the bar open while the menu is up. Optional:
   *  App omits it entirely when the auto-hide feature is off, since the
   *  pin decision is irrelevant then — see the call site in App(). */
  onMenuOpenChange?: (open: boolean) => void;
  /** What the X will do, for its tooltip. */
  closeTitle: string;
  onCloseWindow: () => void;
}) {
  const visibleProfiles = profiles.slice(0, 4);
  const overflow = Math.max(0, profiles.length - visibleProfiles.length);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  // Anchored ⋯ menu: outside pointerdown or Esc closes. The Esc handler lives
  // on document (bubbles before App's window-level cascade) and stops
  // propagation so closing the menu doesn't also pop an overlay.
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  // Surface menuOpen to App (see the onMenuOpenChange prop doc). Effect, not
  // call-site wrapping: the menu closes from three places (toggle button,
  // outside pointerdown, Esc) and this catches all of them. The `?.` makes
  // this a true no-op when App omits the prop (auto-hide off) — no App
  // re-render on every menu toggle in the common (feature-off) case.
  useEffect(() => {
    onMenuOpenChange?.(menuOpen);
  }, [menuOpen, onMenuOpenChange]);

  /** For items that open a dialog: they unmount with the menu, so hand focus
   *  to the menu button first and the dialog can give it back there. */
  const closeMenuForDialog = () => {
    setMenuOpen(false);
    menuRef.current?.querySelector('button')?.focus();
  };

  const ghostButton: React.CSSProperties = {
    minHeight: 28, padding: '5px 10px', fontSize: 11, borderRadius: 'var(--control-radius, 6px)',
    background: 'transparent', color: 'rgba(255,255,255,0.7)',
    border: '1px solid var(--control-border, rgba(255,255,255,0.1))',
    cursor: 'pointer', fontWeight: 600,
  };
  const menuItem: React.CSSProperties = {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
    width: '100%', padding: '7px 10px', fontSize: 11.5, borderRadius: 5,
    background: 'transparent', color: 'rgba(255,255,255,0.75)',
    border: 'none', cursor: 'pointer', textAlign: 'left', fontWeight: 500,
  };

  return (
    <div
      onPointerEnter={onBarEnter} onPointerLeave={onBarLeave}
      // Focus-driven reveal (0.6.7 §3 fix-up): tabbing into any control
      // inside the hidden bar reveals it, and tabbing back out hides it
      // again. `Capture` variants fire for focus moving between children
      // too, so `onBlurCapture` checks `relatedTarget` against the bar's own
      // subtree (via currentTarget, which is *this* div in a capture
      // handler) to tell "focus moved to another control in the bar" apart
      // from "focus left the bar" — the former must not hide it mid-tab.
      // `relatedTarget === null` (blur to nowhere, e.g. window losing focus)
      // is treated as focus-left. Because focus can never land on an
      // invisible control, no aria-hidden/inert juggling is needed — the
      // bar is guaranteed visible before anything inside it can be focused.
      // Keyboard focus only: a closing dialog hands focus back to the button
      // that opened it, and for a mouse user that must not pin the bar open.
      onFocusCapture={(e) => { if (e.target.matches(':focus-visible')) onBarEnter(); }}
      onBlurCapture={(e) => {
        const next = e.relatedTarget as Node | null;
        if (next === null || !e.currentTarget.contains(next)) onBarLeave();
      }}
      // Integrated titlebar (0.9.6, Windows): the native title bar is gone —
      // this bar is the window's drag surface. The attribute only applies to
      // the exact element under the pointer, so every button stays clickable;
      // empty stretches (this root + the flex filler) drag the window, and
      // wry gives drag regions double-click-to-maximize for free.
      {...(IS_MAC || dragLocked ? {} : { 'data-tauri-drag-region': true })}
      style={{
        position: 'absolute', top: 0, left: 0, right: 0, height: 56,
        background: 'var(--surface-chrome, rgba(8,9,12,0.85))', backdropFilter: 'blur(10px)',
        borderBottom: '1px solid var(--hairline, rgba(255,255,255,0.05))',
        display: 'flex', alignItems: 'center', padding: '0 18px', gap: compact ? 8 : 16, zIndex: 10,
        transform: hidden ? 'translateY(-100%)' : 'translateY(0)',
        transition: 'transform var(--dur-fast) var(--ease-standard)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <BrandMark size={18} />
        <span style={{ fontSize: 12, fontWeight: 700, letterSpacing: '-0.01em' }}>Hub</span>
      </div>
      <div style={{ width: 1, height: 18, background: 'rgba(255,255,255,0.08)' }} />
      <div style={{ display: 'flex', gap: 4 }}>
        {visibleProfiles.map((p) => {
          const active = p.id === activeProfileId;
          return (
            <button key={p.id} onClick={() => setActiveProfileId(p.id)} style={{
              padding: '5px 12px', fontSize: 11, borderRadius: 'var(--control-radius, 6px)',
              background: active ? `${p.color}22` : 'transparent',
              color: active ? p.color : 'var(--text-muted)',
              border: active ? `1px solid ${p.color}66` : '1px solid transparent',
              cursor: 'pointer', fontWeight: active ? 600 : 400,
            }}>{p.name}</button>
          );
        })}
        <button onClick={onSwitcher} title="Open profile switcher" style={{
          padding: '5px 8px', fontSize: 11, borderRadius: 'var(--control-radius, 6px)',
          background: 'transparent', color: 'var(--text-muted)',
          border: '1px solid transparent', cursor: 'pointer',
        }}>{overflow > 0 ? `+${overflow} More` : <><Icon name="chevrons-up-down" size={12} /> More</>}</button>
      </div>
      <div style={{ flex: 1 }} {...(IS_MAC || dragLocked ? {} : { 'data-tauri-drag-region': true })} />
      <button onClick={() => setEditMode(!editMode)} style={{
        ...ghostButton,
        display: 'flex', alignItems: 'center', gap: 7,
        background: editMode ? accent : 'transparent',
        color: editMode ? '#000' : 'rgba(255,255,255,0.7)',
        border: editMode ? '1px solid transparent' : '1px solid rgba(255,255,255,0.1)',
      }}>
        <Icon name="pencil" size={13} />
        <span>Edit</span>
        <span style={{
          fontSize: 11, fontFamily: '"JetBrains Mono", ui-monospace, monospace',
          color: editMode ? 'rgba(0,0,0,0.55)' : 'var(--text-muted)',
          fontWeight: 500, letterSpacing: '.03em',
        }}>{shortcutLabel('mod+E')}</span>
      </button>
      {/* Switched on from the menu; while on it stays in sight, one click from off. */}
      {streamerMode && (
        <button
          onClick={() => setStreamerMode(false)}
          title="Streamer mode is on: location, messages, window titles and notes are hidden. Click to turn it off"
          style={{ ...ghostButton, background: accent, color: '#000', border: '1px solid transparent', whiteSpace: 'nowrap' }}
        ><Icon name="eye-off" size={13} /> Streamer</button>
      )}
      {contentUpdates > 0 && (
        <button
          onClick={onContentUpdates}
          title={`${contentUpdates} installed ${contentUpdates === 1 ? 'item has an update' : 'items have updates'}. Open the Library`}
          style={{ ...ghostButton, padding: '5px 9px', color: accent, border: `1px solid ${accent}55` }}
        ><Icon name="arrow-up" size={13} /> {contentUpdates}</button>
      )}
      <button
        onClick={onNotifications}
        title="Notifications"
        aria-label={unread > 0 ? `Notifications, ${unread} unread` : 'Notifications'}
        style={{ ...ghostButton, padding: '5px 9px', position: 'relative' }}
      >
        <Icon name="bell" size={15} />
        {unread > 0 && (
          <span style={{
            position: 'absolute', top: -5, right: -5, minWidth: 16, height: 16,
            borderRadius: 999, background: accent, color: '#06070a',
            fontSize: 11, fontWeight: 800, lineHeight: '16px', textAlign: 'center',
            padding: '0 3px',
          }}>{unread > 99 ? '99+' : unread}</span>
        )}
      </button>

      <button
        onClick={onMarket}
        title="Marketplace — new tiles, visualizers and presets"
        style={{ ...ghostButton, whiteSpace: 'nowrap' }}
      ><Icon name="store" size={15} /> Marketplace</button>
      <button onClick={onSettings} title={`Settings (${shortcutLabel('mod+,')})`} aria-label="Settings" style={{ ...ghostButton, padding: '5px 9px' }}><Icon name="settings" size={15} /></button>
      <div ref={menuRef} style={{ position: 'relative' }}>
        <button
          onClick={() => setMenuOpen((o) => !o)}
          title="Community, your profile, streamer mode and help"
          aria-label="Menu"
          aria-expanded={menuOpen}
          style={{
            ...ghostButton, padding: '5px 9px', whiteSpace: 'nowrap',
            background: menuOpen ? 'rgba(255,255,255,0.08)' : 'transparent',
          }}
        ><Icon name="ellipsis" size={15} />{compact ? '' : ' Menu'}</button>
        <Presence>
        {menuOpen && (
          <div style={{
            position: 'absolute', top: 'calc(100% + 6px)', right: 0, minWidth: 230,
            background: 'var(--surface-overlay, rgba(20,22,28,0.96))', border: '1px solid rgba(255,255,255,0.08)',
            borderRadius: 8, padding: 4, zIndex: 30,
            boxShadow: '0 12px 40px rgba(0,0,0,0.5)',
            transformOrigin: 'top right', animation: 'menu-in var(--dur-fast) var(--ease-out)',
          }}>
            <button
              onClick={() => { closeMenuForDialog(); onPalette(); }}
              style={menuItem}
              onMouseEnter={(e) => { e.currentTarget.style.background = 'rgba(255,255,255,0.06)'; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
            >
              <span>Find anything</span>
              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{shortcutLabel('mod+K')}</span>
            </button>
            <button
              onClick={() => { closeMenuForDialog(); onCommunity(); }}
              style={menuItem}
              onMouseEnter={(e) => { e.currentTarget.style.background = 'rgba(255,255,255,0.06)'; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
            >
              <span>Community</span>
              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>creators, forum</span>
            </button>
            <button
              onClick={() => { closeMenuForDialog(); onProfile(); }}
              style={menuItem}
              onMouseEnter={(e) => { e.currentTarget.style.background = 'rgba(255,255,255,0.06)'; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
            >
              <span>Your profile</span>
              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>marketplace account</span>
            </button>
            {onAdmin && (
            <button
              onClick={() => { closeMenuForDialog(); onAdmin(); }}
              style={menuItem}
              onMouseEnter={(e) => { e.currentTarget.style.background = 'rgba(255,255,255,0.06)'; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
            >
              <span>Staff</span>
              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>users and reports</span>
            </button>
            )}
            <button
              role="switch" aria-checked={streamerMode}
              onClick={() => setStreamerMode(!streamerMode)}
              style={menuItem}
              onMouseEnter={(e) => { e.currentTarget.style.background = 'rgba(255,255,255,0.06)'; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
            >
              <span>Streamer mode</span>
              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{streamerMode ? 'On' : 'Off'}</span>
            </button>
            <div style={{ height: 1, margin: '4px 6px', background: 'rgba(255,255,255,0.08)' }} />
            <button
              onClick={() => { closeMenuForDialog(); onOnboarding(); }}
              style={menuItem}
              onMouseEnter={(e) => { e.currentTarget.style.background = 'rgba(255,255,255,0.06)'; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
            >
              <span>Replay setup</span>
              <Icon name="rotate-ccw" size={12} style={{ color: 'var(--text-muted)' }} />
            </button>
            <button
              onClick={() => { closeMenuForDialog(); onShortcuts(); }}
              style={menuItem}
              onMouseEnter={(e) => { e.currentTarget.style.background = 'rgba(255,255,255,0.06)'; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
            >
              <span>Keyboard shortcuts</span>
              <span style={{
                fontSize: 11, fontFamily: '"JetBrains Mono", ui-monospace, monospace',
                color: 'var(--text-muted)',
                background: 'rgba(255,255,255,0.06)', borderRadius: 4, padding: '1px 6px',
              }}>?</span>
            </button>
          </div>
        )}
        </Presence>
      </div>
      {!IS_MAC && <WindowControls closeTitle={closeTitle} onClose={onCloseWindow} />}
    </div>
  );
}

/** Native-window controls inside the app's own titlebar (0.9.6, Windows).
 *  The native title bar is gone — these are the minimize / maximize-restore
 *  / close the OS used to draw, styled like the rest of the bar. Close goes
 *  through the normal close-request path, so close-to-tray keeps working.
 *  The maximize glyph tracks real window state via onResized. */
function WindowControls({ closeTitle, onClose }: { closeTitle: string; onClose: () => void }) {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    let cancelled = false;
    let un: (() => void) | undefined;
    (async () => {
      try {
        const { getCurrentWindow } = await import('@tauri-apps/api/window');
        const win = getCurrentWindow();
        const update = async () => {
          try {
            const m = await win.isMaximized();
            if (!cancelled) setMaximized(m);
          } catch { /* ignore */ }
        };
        void update();
        const off = await win.onResized(() => { void update(); });
        if (cancelled) { off(); return; }
        un = off;
      } catch { /* browser dev — no tauri */ }
    })();
    return () => { cancelled = true; un?.(); };
  }, []);

  const act = (fn: 'minimize' | 'toggleMaximize') => async () => {
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      await getCurrentWindow()[fn]();
    } catch { /* browser dev */ }
  };
  const base: React.CSSProperties = {
    width: 34, height: 30, borderRadius: 6,
    background: 'transparent', border: 'none', cursor: 'pointer',
    color: 'rgba(255,255,255,0.55)', fontSize: 12, lineHeight: 1,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
  };
  const hover = (bg: string, fg: string) => ({
    onMouseEnter: (e: React.MouseEvent<HTMLButtonElement>) => {
      e.currentTarget.style.background = bg;
      e.currentTarget.style.color = fg;
    },
    onMouseLeave: (e: React.MouseEvent<HTMLButtonElement>) => {
      e.currentTarget.style.background = 'transparent';
      e.currentTarget.style.color = 'rgba(255,255,255,0.55)';
    },
  });
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 2, marginLeft: 6 }}>
      <div style={{ width: 1, height: 18, background: 'rgba(255,255,255,0.08)', marginRight: 6 }} />
      <button title="Minimize" aria-label="Minimize" onClick={act('minimize')} style={base} {...hover('rgba(255,255,255,0.08)', '#fff')}><Icon name="minus" size={14} /></button>
      <button
        title={maximized ? 'Restore' : 'Maximize'}
        aria-label={maximized ? 'Restore' : 'Maximize'}
        onClick={act('toggleMaximize')}
        style={{ ...base, fontSize: 11 }}
        {...hover('rgba(255,255,255,0.08)', '#fff')}
      ><Icon name={maximized ? 'copy' : 'square'} size={12} /></button>
      <button
        title={closeTitle}
        aria-label="Close window"
        onClick={onClose}
        style={base}
        {...hover('rgba(239,68,68,0.85)', '#fff')}
      ><Icon name="x" size={15} /></button>
    </div>
  );
}

/** Transient "theme synced" pill just under the top bar. Fades in on mount
 *  (opacity transition kicked off one frame after mount) and fades back out
 *  shortly before the parent unmounts it at the 2s mark. Re-keyed re-renders
 *  restart the cycle via the [title] dep. */
function ThemeToast({ accent, title }: { accent: string; title: string }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    setVisible(false);
    const raf = requestAnimationFrame(() => setVisible(true));
    const hide = setTimeout(() => setVisible(false), 1700);
    return () => { cancelAnimationFrame(raf); clearTimeout(hide); };
  }, [title]);
  return (
    <div style={{
      position: 'absolute', top: 64, left: '50%', transform: 'translateX(-50%)',
      zIndex: 11, pointerEvents: 'none',
      fontSize: 11, color: accent, padding: '4px 10px',
      background: 'var(--surface-chrome, rgba(8,9,12,0.85))', backdropFilter: 'blur(8px)',
      borderRadius: 5, border: `1px solid ${accent}44`,
      boxShadow: `0 4px 18px rgba(0,0,0,0.4), 0 0 12px ${accent}22`,
      letterSpacing: '.05em', whiteSpace: 'nowrap',
      opacity: visible ? 1 : 0, transition: 'opacity var(--dur-base) var(--ease-standard)',
    }}>
      <Icon name="palette" size={12} /> Theme synced to “{title}”
    </div>
  );
}

/** Centered keyboard-shortcut cheat sheet. Opened by "?" or the ⋯ menu;
 *  closed by Esc (front of App's cascade), "?" again, or backdrop click. */
function ShortcutsOverlay({ accent, onClose }: { accent: string; onClose: () => void }) {
  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed', inset: 0, zIndex: 70,
        background: 'rgba(0,0,0,0.55)', backdropFilter: 'blur(4px)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }}
    >
      <ModalPanel label="Keyboard shortcuts"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 420, maxWidth: 'calc(100vw - 48px)', maxHeight: 'calc(100vh - 48px)', overflowY: 'auto',
          background: 'var(--surface-overlay, rgba(20,22,28,0.96))', border: '1px solid rgba(255,255,255,0.08)',
          borderRadius: 12, padding: '18px 20px 10px',
          boxShadow: '0 24px 80px rgba(0,0,0,0.6)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
          <span style={{ fontSize: 13, fontWeight: 700, letterSpacing: '-0.01em', color: 'rgba(255,255,255,0.9)' }}>
            Keyboard shortcuts
          </span>
          <span style={{
            fontSize: 11, fontFamily: '"JetBrains Mono", ui-monospace, monospace',
            color: accent, background: `${accent}15`, border: `1px solid ${accent}44`,
            borderRadius: 4, padding: '1px 7px',
          }}>?</span>
        </div>
        {(['Everywhere', 'Editing'] as const).map((group) => (
          <Fragment key={group}>
          <div style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '.08em', color: 'var(--text-muted)', padding: '10px 0 4px' }}>{group}</div>
          {SHORTCUTS.filter((s) => s.group === group).map(({ id, combos, desc }, i) => (
          <div key={id} style={{
            display: 'flex', alignItems: 'center', gap: 14, padding: '7px 0',
            borderTop: i === 0 ? 'none' : '1px solid rgba(255,255,255,0.05)',
          }}>
            <span style={{
              minWidth: 128, textAlign: 'center',
              fontSize: 11, fontFamily: '"JetBrains Mono", ui-monospace, monospace',
              color: 'rgba(255,255,255,0.85)',
              background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.08)',
              borderRadius: 5, padding: '3px 8px',
            }}>{id === 'fullscreen' && IS_MAC ? '⌃⌘F' /* the app menu's own shortcut */ : shortcutLabel(combos[0])}</span>
            <span style={{ fontSize: 12, color: 'rgba(255,255,255,0.65)' }}>{desc}</span>
          </div>
          ))}
          </Fragment>
        ))}
      </ModalPanel>
    </div>
  );
}

/** Feeds the page's frame rate into perf-debug for spike snapshots. Only while
 *  the HUD is on: this loop keeps the renderer busy on every vsync. */
function useDisplayRateSampler(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    let raf = 0;
    let frames = 0;
    let last = performance.now();
    const tick = (now: number) => {
      frames++;
      if (now - last >= 1000) {
        perfDebug.recordFps(Math.round((frames * 1000) / (now - last)));
        frames = 0;
        last = now;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [enabled]);
}

/** Pictures the visualizer drew in the last second; 0 while it holds still. */
function useVizFps(): number {
  const [fps, setFps] = useState(0);
  useEffect(() => {
    let last = performance.now();
    const id = window.setInterval(() => {
      const now = performance.now();
      setFps(takeVizFps(now - last));
      last = now;
    }, 1000);
    return () => window.clearInterval(id);
  }, []);
  return fps;
}

/** Says why the dashboard is drawing less than its performance mode allows. */
function PowerChip({ power, accent }: { power: PowerView & { toggleGame: () => void }; accent: string }) {
  const { chip } = power;
  if (!chip) return null;
  const look: React.CSSProperties = {
    color: accent, padding: '1px 7px', borderRadius: 4, background: `${accent}15`, border: `1px solid ${accent}44`,
    maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
  };
  if (chip.kind === 'battery') {
    return <span title="Drawing less to save power. Change this in Settings, Performance" style={look}>saving power</span>;
  }
  const on = chip.kind === 'game';
  return (
    <button
      type="button" onClick={power.toggleGame} aria-pressed={on}
      title={on ? 'Drawing less while this is fullscreen. Click for full speed' : 'Click to draw less while this is fullscreen'}
      style={{ ...look, fontFamily: 'inherit', fontSize: 'inherit', cursor: 'pointer', ...(on ? {} : { color: 'var(--text-muted)', background: 'transparent' }) }}
    >{on ? 'game mode' : 'game mode off'}{chip.app ? `: ${chip.app}` : ''}</button>
  );
}

function BottomStatus({
  accent, onSwitcher, profileName, tileCount, audioSource, streamer, spectrumRef, power,
}: {
  accent: string;
  onSwitcher: () => void;
  profileName: string;
  tileCount: number;
  audioSource: AudioSource;
  /** Streamer-mode indicator chip (0.7.1 §2). */
  streamer: boolean;
  spectrumRef: { current: { live: boolean } };
  power: PowerView & { toggleGame: () => void };
}) {
  // The 1Hz sysmon subscription and draw counter live HERE, not in App:
  // this bar is the only chrome that displays them, and keeping them out of
  // the root means the ~36 tile subtrees no longer reconcile every second.
  const sysmon = useSysmon();
  const fps = useVizFps();
  // `audioSource` (the tweak) is the requested source and updates the moment
  // the user picks one — no round trip needed. `status.live_exes` is the
  // only thing that has to come from Rust: which of the requested app(s), if
  // any, actually have a live capture right now (an app might be requested
  // but not yet playing anything).
  const { status: audioSourceStatus, options: audioSourceOptions, refresh: refreshAudioSourceOptions } = useAudioSource();
  // `options` is fetched once on mount, and this bar never unmounts — left
  // alone, the friendly-name list would be frozen at whatever was playing
  // at launch (usually nothing) for the rest of the session, so the status
  // text falls back to the raw exe forever. Re-fetch whenever the app the
  // capture is actually bound to changes: that's the one moment a new name
  // might have become resolvable, and it only fires on real transitions
  // (a fresh app attaching, or a reattach after one quits/relaunches) —
  // not a polling loop.
  const liveExesKey = audioSourceStatus ? audioSourceStatus.live_exes.join('+') : '';
  useEffect(() => {
    if (liveExesKey) refreshAudioSourceOptions();
  }, [liveExesKey, refreshAudioSourceOptions]);
  // "Spotify + Discord", "Spotify (not running)", "all system audio" — the
  // literal truth, no "(waiting)" states: there is no fallback to wait out.
  const audioSourceText = describeAudioSource(
    audioSource,
    (exe) => audioSourceOptions.find((o) => o.exe === exe)?.name ?? exe,
    audioSourceStatus ? audioSourceStatus.live_exes : null,
  );
  const app = sysmon.latest.app;
  // GPU spike feed for perf-debug snapshots rides along with the only
  // remaining chrome-level sysmon subscriber.
  useEffect(() => {
    perfDebug.recordGpuSample(app?.gpu);
    if (app) perfDebug.recordAppResources(app.cpu, app.ram_mb);
  }, [app]);
  const cpuText = app ? `${app.cpu.toFixed(1)}%` : '—';
  const ramText = app ? (app.ram_mb >= 1024 ? `${(app.ram_mb / 1024).toFixed(2)} GB` : `${Math.round(app.ram_mb)} MB`) : '—';
  const noAppGpu = whyMissing(useCapabilities(), 'appGpu');
  const gpuText = app && app.gpu != null ? `${app.gpu.toFixed(0)}%` : '—';
  // What the visualizer really drew. Nothing at all is the normal resting state
  // (silence, a panel open, no visualizer tile), not a failure to keep up.
  const cap = getVizMaxFps();
  const fpsText = fps === 0 ? 'viz idle' : cap > 0 ? `${fps} fps · cap ${cap}` : `${fps} fps`;
  // Color based on whether the cap is being met or we're falling behind.
  const target = cap > 0 ? cap : 60;
  // In silence a low rate is intended, so it is not coloured as falling behind.
  const fpsColor = fps === 0 || !spectrumRef.current.live ? 'inherit' : fps >= target * 0.92 ? '#22c55e' : fps >= target * 0.5 ? '#facc15' : '#fb7185';
  return (
    <div style={{
      position: 'absolute', bottom: 0, left: 0, right: 0, height: 32,
      background: 'var(--surface-chrome, rgba(8,9,12,0.85))', backdropFilter: 'blur(10px)',
      borderTop: '1px solid var(--hairline, rgba(255,255,255,0.05))',
      display: 'flex', alignItems: 'center', padding: '0 18px', gap: 18, zIndex: 10,
      fontSize: 11, color: 'var(--text-muted)', fontFamily: '"JetBrains Mono", ui-monospace, monospace',
    }}>
      <span style={{ color: accent }}>● {tileCount} tile{tileCount === 1 ? '' : 's'}</span>
      {streamer && (
        <span style={{
          color: accent, padding: '1px 7px', borderRadius: 4,
          background: `${accent}15`, border: `1px solid ${accent}44`,
        }}>streamer</span>
      )}
      <PowerChip power={power} accent={accent} />
      <span title="App CPU usage">CPU {cpuText}</span>
      <span title="App resident memory">RAM {ramText}</span>
      {!noAppGpu && <span title="App GPU usage (via NVML, NVIDIA only)">GPU {gpuText}</span>}
      <span title="Visualizer frame rate" style={{ color: fpsColor }}>{fpsText}</span>
      <span title="What the visualizer is listening to">Audio: {audioSourceText}</span>
      <div style={{ flex: 1 }} />
      <button onClick={onSwitcher} style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', fontFamily: 'inherit', fontSize: 'inherit', cursor: 'pointer', padding: 0 }}>{profileName}</button>
      <span style={{ color: 'var(--text-muted)' }}>·</span>
      <span style={{ whiteSpace: 'nowrap' }}>{shortcutLabel('mod+K')} find anything · {shortcutLabel('mod+E')} edit</span>
    </div>
  );
}
