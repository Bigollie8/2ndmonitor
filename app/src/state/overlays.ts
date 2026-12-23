/** Every full-screen surface that can cover the canvas, topmost first (this is
 *  their paint order: z-index, then DOM order). Esc closes the first one open.
 *
 *  The list used to be hand-written at each consumer (Esc, video suppression,
 *  undo guard, automation) and drifted every time a panel was added. App builds
 *  a `Record<OverlayKind, …>` from it, so adding a kind here without wiring it
 *  up is a compile error. Edit mode is not in it: it is a canvas state that
 *  panels open on top of. */
export const OVERLAY_ORDER = [
  'closeChoice', 'palette', 'report', 'publish', 'settings', 'onboarding', 'gallery', 'switcher', 'shortcuts', 'notifications',
  'admin', 'profile', 'market', 'library', 'community',
] as const;

export type OverlayKind = typeof OVERLAY_ORDER[number];

/** The overlay painted on top right now, or null when none is open. */
export function topOverlay(open: Record<OverlayKind, boolean>): OverlayKind | null {
  return OVERLAY_ORDER.find((kind) => open[kind]) ?? null;
}
