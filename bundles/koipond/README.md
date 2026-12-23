# koipond

You are standing over a garden pond at dusk. Seven modelled koi, each with its own pattern, scales and see-through fins, swim beneath the surface; lily pads, water lilies, duckweed and loose petals float on it; a bed of stones lies below in moving light. The water is a small real-time wave simulation, so every ring spreads, bounces softly off the pads and bends the view of everything under it. Drawn in 3D with WebGL2. Still the calmest scene here.

## What reacts to what

| you hear | you see |
|---|---|
| kick | one koi flicks its tail, darts, and rings the surface; the first big hit after a quiet stretch brings three at once |
| snare | another koi rises to kiss the surface with a small double ring, and the nearest lily pad rocks |
| hats | single raindrops |
| bass | a slow swell across the whole surface, and the depth of the water breathes |
| mids | the net of light on the stones drifts faster; the lilies open a little |
| treble | sparkle on the surface, and brighter light on the stones |
| overall level | how fast the koi swim, how strong the sunlight is |
| the spectrum | each koi glows slightly for its own slice of it |
| silence | the koi cruise, the light drifts, the pond stays alive |

Colours come from the album cover: the koi patches, the lilies and the tint of the water, stones and leaves. Very red covers get extra pond green in the water so it still reads as water. With reduced motion on, flicks and rings are weaker and the bass swell is off.

## Notes

- Needs WebGL2 for the full picture. Without it, the same fish, pads and rings are drawn flat with Canvas 2D.
- Lowers its own resolution and anti-aliasing if the graphics card falls behind.
- The koi look ahead as they swim: they curve away from the edge of the tile and around each other, and a kick sends off one with open water in front of it. When the tile changes shape the whole pond is rearranged to fit at once.
- The stone bed is generated once at start-up; nothing is loaded.

No permissions, no network.
