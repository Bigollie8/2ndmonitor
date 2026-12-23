// ─────────────────────────────────────────────────────────────────────────────
// Colours taken from the album cover.
//
// The accents colour the whole dashboard, so they are not raw cover colours:
// lightness is kept in a band that reads on dark tiles and under the black text
// of accent buttons, and chroma is capped. They are always `#rrggbb`, because
// the UI appends alpha digits to them.
// ─────────────────────────────────────────────────────────────────────────────

export interface TrackColors {
  accent: string;
  accent2: string;
  /** Main, contrasting, supporting, highlight and near-black background. */
  palette?: string[];
}
export type ArtPalette = Required<TrackColors>;

/** Lightness (0-1), chroma, hue in degrees. */
type Oklch = [number, number, number];
type Oklab = [number, number, number];

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGamma = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

function rgbToOklab(r8: number, g8: number, b8: number): Oklab {
  const r = toLinear(r8 / 255), g = toLinear(g8 / 255), b = toLinear(b8 / 255);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** Linear RGB, possibly outside 0-1 when the colour is not displayable. */
function oklabToLinear([L, a, b]: Oklab): [number, number, number] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

export function oklabToHex(lab: Oklab): string {
  return `#${oklabToLinear(lab).map((c) => (
    Math.round(toGamma(Math.max(0, Math.min(1, c))) * 255).toString(16).padStart(2, '0')
  )).join('')}`;
}

export function hexToOklab(hex: string): Oklab | null {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return null;
  const v = parseInt(hex.slice(1), 16);
  return rgbToOklab(v >> 16, (v >> 8) & 255, v & 255);
}

function toOklch([L, a, b]: Oklab): Oklch {
  return [L, Math.hypot(a, b), ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360];
}

export function hexToOklch(hex: string): Oklch | null {
  const lab = hexToOklab(hex);
  return lab && toOklch(lab);
}

/** Gives up chroma, never hue or lightness, until the colour is displayable. */
function oklchToHex([L, C, h]: Oklch): string {
  const rad = (h * Math.PI) / 180;
  const at = (c: number): Oklab => [L, c * Math.cos(rad), c * Math.sin(rad)];
  let c = C;
  while (c > 0.005 && oklabToLinear(at(c)).some((x) => x < -0.001 || x > 1.001)) c -= 0.005;
  return oklabToHex(at(Math.max(0, c)));
}

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
const hueGap = (a: number, b: number) => {
  const d = Math.abs(a - b) % 360;
  return Math.min(d, 360 - d);
};
const asAccent = ([L, C, h]: Oklch) => oklchToHex([clamp(L, 0.75, 0.85), clamp(C, 0.07, 0.17), h]);

const SILVER = { accent: '#c5cbd6', accent2: '#a3afc4' };
const HUE_BINS = 24;
/** Two cover colours closer than this look like shades of one. */
const MIN_HUE_GAP = 40;

/** The five colours for a pair of accents that did not come from a cover. */
export function paletteFromAccents(accent: string, accent2: string, support?: string): string[] {
  const [, C, h] = hexToOklch(accent) ?? [0, 0, 0];
  const [, C2, h2] = hexToOklch(accent2) ?? [0, C, h];
  return [
    accent, accent2,
    support ?? oklchToHex([0.6, C2 * 0.8, h2]),
    oklchToHex([0.93, Math.min(C, 0.05), h]),
    oklchToHex([0.17, Math.min(C, 0.04), h]),
  ];
}

/** Colours for RGBA pixels of a (shrunken) cover, or null when it is empty. */
export function paletteFromPixels(data: Uint8ClampedArray): ArtPalette | null {
  // Per hue slice: chroma-weighted sums, so a vivid colour outweighs a muddy one.
  const bins = Array.from({ length: HUE_BINS }, () => ({ w: 0, L: 0, C: 0, a: 0, b: 0 }));
  let seen = 0;
  let colored = 0;
  for (let i = 0; i + 3 < data.length; i += 4) {
    if (data[i + 3]! < 128) continue;
    seen++;
    const [L, a, b] = rgbToOklab(data[i]!, data[i + 1]!, data[i + 2]!);
    const C = Math.hypot(a, b);
    if (C < 0.04 || L < 0.15 || L > 0.97) continue;
    colored++;
    const hue = ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
    const bin = bins[Math.floor((hue / 360) * HUE_BINS) % HUE_BINS]!;
    bin.w += C; bin.L += L * C; bin.C += C * C; bin.a += a; bin.b += b;
  }
  if (seen === 0) return null;
  if (colored < seen * 0.02) {
    return { ...SILVER, palette: paletteFromAccents(SILVER.accent, SILVER.accent2) };
  }
  // A colour on the edge of two slices counts once: look at each slice with its
  // neighbours.
  const candidates = bins.map((_, i) => {
    const near = [bins[(i + HUE_BINS - 1) % HUE_BINS]!, bins[i]!, bins[(i + 1) % HUE_BINS]!];
    const sum = (k: 'w' | 'L' | 'C' | 'a' | 'b') => near[0]![k] + near[1]![k] + near[2]![k];
    const w = sum('w');
    const color: Oklch = w > 0
      ? [sum('L') / w, sum('C') / w, ((Math.atan2(sum('b'), sum('a')) * 180) / Math.PI + 360) % 360]
      : [0, 0, 0];
    return { w, color };
  }).sort((x, y) => y.w - x.w);
  const main = candidates[0]!;
  const apart = (from: Oklch[]) => candidates.find((c) => (
    c.w > main.w * 0.04 && from.every((f) => hueGap(f[2], c.color[2]) >= MIN_HUE_GAP)
  ))?.color;
  const second: Oklch = apart([main.color])
    ?? [main.color[0], main.color[1], (main.color[2] + MIN_HUE_GAP) % 360];
  const third = apart([main.color, second]);
  const accent = asAccent(main.color);
  const accent2 = asAccent(second);
  return {
    accent, accent2,
    palette: paletteFromAccents(accent, accent2, third && oklchToHex([0.65, clamp(third[1], 0.07, 0.17), third[2]])),
  };
}

/** Which colours one now-playing tick shows. While a new cover is on its way
 *  the previous colours stay, so a skip does not flash an unrelated pair. */
export function trackColors(
  art: ArtPalette | null, artComing: boolean, prev: TrackColors, fallback: TrackColors,
): TrackColors {
  return art ?? (artComing ? prev : fallback);
}

const SAMPLE = 48;

/** Read a cover's colours. Never rejects; null when the image cannot be read.
 *  Goes through an Image because the app's CSP does not allow fetching `data:`. */
export function loadArtPalette(url: string): Promise<ArtPalette | null> {
  return new Promise((resolve) => {
    const image = new Image();
    image.onerror = () => resolve(null);
    image.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = SAMPLE;
        const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
        ctx.drawImage(image, 0, 0, SAMPLE, SAMPLE);
        resolve(paletteFromPixels(ctx.getImageData(0, 0, SAMPLE, SAMPLE).data));
      } catch {
        resolve(null);
      }
    };
    image.src = url;
  });
}
