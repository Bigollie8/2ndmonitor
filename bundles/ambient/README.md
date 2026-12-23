# Ambient

Four drops of glowing, molten glass float over dark, still water in a misty room. They drift, touch, neck together and pull apart, each lit from inside in one of the album's colours, with the water mirroring them and a line of far-off lights blurred in the haze. It is the calmest piece in the gallery: nothing moves fast and nothing flashes. It is drawn in real 3D with WebGL2: every ray bends into the glass, passes through folds of dye, and bends again on the way out.

## What reacts to what

| you hear | you see |
|---|---|
| bass | the drops swell as if breathing, and merge more readily |
| mids | the colours go from milky to rich |
| treble | fine shimmer in the folds of dye, glints on the bubbles in the glass, brighter dust |
| the spectrum | each drop glows for its own quarter of the range, lows in the largest and highs in the smallest; each distant light follows its own slice |
| kick | a soft wave of light leaves the core of each drop and travels out to its skin |
| snare | a ring spreads across the water under one of the drops |
| hats | specks of dust twinkle |
| overall level | exposure, the glow in the mist, and how fast everything drifts |
| silence | the drops keep drifting, slower and dimmer |

Colours come from the album cover (`theme.accent`, `accent2` and the palette). Near-duplicate colours are turned apart, and a grey cover gives warm-white and cool-white glass. With reduced motion on, the drift is halved and the kick, snare and hat effects are off.

## Notes

- Needs WebGL2 for the full picture. Without it, the same four drops are drawn with Canvas 2D as glowing spheres over a mirror.
- Lowers its own internal resolution and detail if the graphics card falls behind.
- The marked `KIT:` blocks in `main.js` are pasted from `docs/viz-kit/kit.js`.

No permissions, no network, no settings.
