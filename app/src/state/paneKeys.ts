/** How far an arrow key moves through the list beside an open item; 0 means the
 *  key is not ours.
 *
 *  The open item keeps its own arrow keys: the picture gallery uses left and
 *  right, and up and down scroll the page. `handled` covers anything else that
 *  already acted on the key (`defaultPrevented`). */
export function paneArrowStep(
  key: string,
  { handled, insidePane, columns }: { handled: boolean; insidePane: boolean; columns: number },
): number {
  if (handled || insidePane) return 0;
  switch (key) {
    case 'ArrowRight': return 1;
    case 'ArrowLeft': return -1;
    case 'ArrowDown': return columns;
    case 'ArrowUp': return columns === 0 ? 0 : -columns;
    default: return 0;
  }
}
