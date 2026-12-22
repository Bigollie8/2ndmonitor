# Liquid

The inside of a lava lamp. Seven blobs of molten wax rise out of a glowing pool, stretch, touch, fuse into one another and pinch apart again in tinted liquid, lit from below. It is drawn in real 3D with WebGL2: one ray-marched wax surface that genuinely merges, with light soaking through it, marbled veins inside, wet highlights, bubbles, drifting glitter and out-of-focus wax far behind.

## What reacts to what

| you hear | you see |
|---|---|
| bass | the blobs swell and reach further for each other, so they fuse |
| kick | a band of heat climbs through the liquid, blobs jump upward and glow, the lamp flares |
| snare | every blob wobbles like jelly and settles |
| mids | ripples run over the wax; the light pattern on the back wall strengthens |
| treble | more bubbles rise; highlights and glitter sparkle |
| hats | a glint on the bubbles and the wet wax |
| spectrum | the pool swells under what stands out: bass in the middle, treble toward the edges |
| overall level | lamp brightness, how clear the liquid is, how fast the lamp turns over |
| silence | a slow lava lamp at night, one lap about every 48 seconds |

The raw waveform is not used.

Large blobs take the album's accent colour, small ones the second accent, and the two blend where they fuse. With reduced motion on, the snare wobble, the upward kick and the camera sway are removed and the kick becomes a soft glow.

## Notes

- Needs WebGL2 for the full picture. Without it, the same simulation is drawn in Canvas 2D as flat blobs with necks between them.
- Renders at up to 1080 lines and lowers its own resolution and detail if the graphics card falls behind.
- The marked `KIT:` blocks in `main.js` are pasted from `docs/viz-kit/kit.js`.

No settings, no permissions, no network.
