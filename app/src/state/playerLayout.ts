export interface PlayerLayout {
  /** mini: title and buttons over the artwork. row: artwork beside the title.
   *  stacked: artwork on top. wide: two columns. */
  kind: 'mini' | 'row' | 'stacked' | 'wide';
  volume: boolean;
  /** The little spectrum along the bottom. */
  meter: boolean;
}

/** Shape of the now-playing view for the box its body gets, in CSS px. */
export function playerLayout(w: number, h: number): PlayerLayout {
  if (w <= 0 || h <= 0) return { kind: 'stacked', volume: true, meter: true };
  if (h < 76 || (w < 240 && h < 200)) return { kind: 'mini', volume: false, meter: false };
  if (h < 260 && w >= 240) return { kind: 'row', volume: h >= 150, meter: h >= 190 };
  if (w >= 500 && w > h * 1.2) return { kind: 'wide', volume: true, meter: h >= 330 };
  // 145px of text, bar and buttons, 110 for the artwork, the rest is spare.
  return { kind: 'stacked', volume: h >= 293, meter: h >= 330 };
}
