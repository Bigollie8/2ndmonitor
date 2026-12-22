export type Density = 'compact' | 'regular' | 'spacious';
/** Styles compiled into the binary. The fifteen DOM/canvas styles that used to
 *  be listed here are now marketplace bundles (`bundle:bars` and friends) —
 *  deliberately dropped from the union rather than kept "just in case", so any
 *  code still naming one is a compile error instead of a runtime blank frame. */
export type BuiltinVizMode = 'milkdrop' | 'scripted';

/** A selected style: a built-in, or an installed marketplace bundle. Bundle
 *  ids are namespaced so they can never collide with a built-in. */
export type VizMode = BuiltinVizMode | `bundle:${string}`;
export interface Profile {
  layoutCheckpoints?: Partial<Record<'landscape' | 'portrait', import('./state/layout').OrientationLayout>>;
  /** Stable id (UUID). Used for activeProfileId references. */
  id: string;
  /** User-editable display name, e.g. "Work". */
  name: string;
  /** Hex color used as accent in the switcher card and top-chrome button. */
  color: string;
  /** Landscape-orientation layout + visibility (active when viewport is wider than tall). */
  landscape: import('./state/layout').OrientationLayout;
  /** Portrait-orientation layout + visibility (active when viewport is taller than wide). */
  portrait: import('./state/layout').OrientationLayout;
  /** The phone companion's layout for this profile (src/phone/phoneLayout.ts).
   *  Only a phone's own settings carry it; absent → derived from `portrait`. */
  phone?: import('./phone/phoneLayout').PhoneLayout;
}
export type AccentTheme = 'auto' | 'mint' | 'coral' | 'indigo' | 'amber' | 'ficus' | 'glasswing';

export interface Track {
  title: string;
  artist: string;
  album: string;
  cover: string;
  accent: string;
  accent2: string;
  /** Five colours from the cover (state/artPalette.ts), when it has one. */
  palette?: string[];
}

export interface Tweaks {
  vizMode: VizMode;
  accentTheme: AccentTheme;
  density: Density;
}

export interface AppMetrics {
  cpu: number;     // % CPU used by THIS app's process tree (can exceed 100 on multicore)
  ram_mb: number;  // resident memory in MB across the app's process tree
  /** GPU usage % for this app via NVML per-process sampling. null on AMD/Intel. */
  gpu: number | null;
}

export interface SysmonSample {
  cpu: number;
  ram: number;
  gpu: number;
  net: number;
  cpu_pct_text: string;
  ram_text: string;
  gpu_pct_text: string;
  net_text: string;
  cpu_sub: string;
  ram_sub: string;
  gpu_sub: string;
  net_sub: string;
  top: { name: string; cpu: number }[];
  app: AppMetrics | null;
  /** Per-part temperatures (CPU/GPU/Board/drives). null when no sensor source. */
  temps: { label: string; celsius: number }[] | null;
  /** Total draw in watts (CPU package + GPU board power; GPU-only when NVML
   *  is the only source). null when no power sensor exists — render nothing,
   *  never a fake 0 W. */
  power_watts: number | null;
}

export interface SysmonHistory {
  cpu: number[];
  ram: number[];
  gpu: number[];
  net: number[];
  latest: SysmonSample;
}

export interface Todo {
  id: string;
  text: string;
  done: boolean;
  createdAt: number;
  /** Optional due time (epoch ms) — 0.9.8 reminders. Absent on todos saved
   *  by older versions; every consumer treats undefined as "no due time". */
  dueAt?: number;
  /** Set once the due reminder was seen, so it never re-fires for the same
   *  deadline. Cleared when dueAt changes. */
  remindedAt?: number;
  /** Manual position (0.9.13 drag-to-reorder). Absent on todos that were
   *  never dragged — they sort by createdAt ascending (first-entered on
   *  top). A drag stamps order onto every active todo. */
  order?: number;
}

export interface WeatherLocation { label: string; lat: number; lon: number }
