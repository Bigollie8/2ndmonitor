const ARROWS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'];

/** Whether a key press is free to nudge the selected tile: an arrow that no
 *  focused control has already used (those call preventDefault), and with no
 *  dialog open over the canvas. */
export function isNudgeKey(e: { key: string; defaultPrevented: boolean }, dialogOpen: boolean): boolean {
  return ARROWS.includes(e.key) && !e.defaultPrevented && !dialogOpen;
}
