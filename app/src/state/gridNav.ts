/** Arrow-key movement over cards laid out in rows, including several grids
 *  under one another with short last rows. Returns the index to focus, or null
 *  when the key is not an arrow or there is nothing that way. */
export function nextInGrid(boxes: { left: number; top: number }[], from: number, key: string): number | null {
  const here = boxes[from];
  if (!here) return null;
  if (key === 'ArrowRight') return from + 1 < boxes.length ? from + 1 : null;
  if (key === 'ArrowLeft') return from > 0 ? from - 1 : null;
  if (key !== 'ArrowDown' && key !== 'ArrowUp') return null;
  const sign = key === 'ArrowDown' ? 1 : -1;
  let best: number | null = null;
  let bestRow = Infinity;
  let bestSide = Infinity;
  boxes.forEach((b, i) => {
    // A few pixels are not a row: a hovered card is lifted slightly.
    const row = (b.top - here.top) * sign;
    if (row < 8) return;
    const side = Math.abs(b.left - here.left);
    const sameRow = Math.abs(row - bestRow) < 8;
    if (sameRow ? side < bestSide : row < bestRow) { best = i; bestRow = row; bestSide = side; }
  });
  return best;
}
