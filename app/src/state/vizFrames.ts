// What the footer's fps readout counts: pictures the visualizer really drew,
// not how often the display could have shown one.

const counts = new Map<object, number>();

export function countVizFrame(surface: object): void {
  counts.set(surface, (counts.get(surface) ?? 0) + 1);
}

/** Draws since the last call, scaled to a second. Two visualizer tiles do not
 *  add up: the busiest one is reported. 0 when nothing was drawn. */
export function takeVizFps(elapsedMs: number): number {
  const most = Math.max(0, ...counts.values());
  counts.clear();
  return elapsedMs > 0 ? Math.round((most * 1000) / elapsedMs) : 0;
}
