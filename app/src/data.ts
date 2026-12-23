import type { Density, AccentTheme } from './types';

/** The theme-linked accent pair while nothing is playing. A palette only —
 *  the app must never present a sample song as the user's own music. */
export const IDLE_ACCENTS = { accent: '#fb923c', accent2: '#ec4899' } as const;

export interface DensitySpec {
  /** Space between a tile's edge and its content. */
  pad: number;
  headerPad: number;
  fontTitle: number;
  /** Scale of everything inside the body. Tiles set their own sizes for
   *  compact, so 1 there leaves the default look alone. */
  zoom: number;
}

export function getDensity(d: Density): DensitySpec {
  if (d === 'compact')  return { pad: 10, headerPad: 8,  fontTitle: 10, zoom: 1 };
  if (d === 'spacious') return { pad: 16, headerPad: 12, fontTitle: 12, zoom: 1.18 };
  return                       { pad: 13, headerPad: 10, fontTitle: 11, zoom: 1.09 };
}

export interface PaletteSpec {
  label: string;
  accent?: string;
  accent2?: string;
}

export const ACCENT_PALETTES: Record<AccentTheme, PaletteSpec> = {
  auto:   { label: 'Theme-linked' },
  mint:   { label: 'Mint',   accent: '#7cf5d4', accent2: '#a78bfa' },
  coral:  { label: 'Coral',  accent: '#fb7185', accent2: '#facc15' },
  indigo: { label: 'Indigo', accent: '#818cf8', accent2: '#06b6d4' },
  amber:  { label: 'Amber',  accent: '#fbbf24', accent2: '#fb7185' },
  // Sage + amber from the Ficus Editorial mock (0.9.7) — pairs with the
  // Editorial surface theme but works on any surface.
  ficus:  { label: 'Ficus',  accent: '#9db98a', accent2: '#d9a05b' },
  // Glass Cyan + Iris Violet — the Glasswing brand pair (0.9.13). 'auto'
  // stays the default: the design system's own rule is that accent is an
  // input that follows what's playing.
  glasswing: { label: 'Glasswing', accent: '#5FD2E0', accent2: '#8C9CF2' },
};
