// The "What's new" card shown once after an update. Add an entry per release
// with at most three highlights people would want to try — hand-picked, not
// the changelog. A release with nothing to show needs no entry.

export interface Highlight {
  title: string;
  text: string;
  /** Where "Try it" goes. */
  open?: { settings: string } | 'marketplace';
}

export const WHATS_NEW: { version: string; highlights: Highlight[] }[] = [
  {
    version: '0.9.24',
    highlights: [
      { title: 'Your hub on your phone', text: 'Pair a phone and give it its own screen of tiles and controls.', open: { settings: 'phone' } },
      { title: 'The marketplace, one click away', text: 'Browse new tiles, visualizers and presets from the top bar.', open: 'marketplace' },
      { title: 'Search settings in plain words', text: 'Try “fullscreen”, “24 hour” or “spotify”.', open: { settings: 'visualizer' } },
    ],
  },
];
