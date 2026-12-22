# pinscreen

The album cover as a wall of thousands of sliding steel pins. Every pin is real 3D geometry with a domed cap in its own colour from the cover. Bright parts of the cover stand out, dark parts sink in, and the music presses into the wall from behind. Each pin is a small damped spring, so it overshoots and settles. A raking light from the upper left throws real shadows across the relief, and coloured light leaks out between the pins where the wall moves.

## What reacts to what

| you hear | you see |
|---|---|
| overall level | how deeply the cover is sculpted |
| kick | a ring of raised, lit pins leaves the centre of the cover and crosses the wall |
| bass | the whole cover breathes forward as one low dome |
| spectrum | ridges on both sides of the cover: bass next to it, treble at the far ends. New sound appears on the centre line and rolls away from it |
| mids | slow diagonal pressure drifting across the cover |
| snare | a straight edge sweeps the wall, from alternating sides |
| hats | scattered single pins tick outward |
| treble | sharper highlights, and a shimmer in the outermost pins |
| waveform | a ridge across the cover that follows the wave |
| silence | slow dunes drift through the wall and the light wanders |
| a new cover | a front crosses the wall: pins sink, change colour and rise as the new picture |

On tall tiles the spectrum runs up and down from the cover instead of left and right. With no cover, the wall shows a picture drawn from the theme colours. Light between the pins uses `theme.accent` and `accent2`. With reduced motion on, the camera stays still, rings and sweeps are slower and lower, and the hat ticks are gone.

## Notes

- Needs WebGL2 with float render targets for the full picture. Without them the same wall is drawn flat with Canvas 2D.
- Lowers its internal resolution, anti-aliasing and pin count if the graphics card falls behind.
- The marked `KIT:` blocks in `main.js` are pasted from `docs/viz-kit/kit.js`.

No permissions, no network.
