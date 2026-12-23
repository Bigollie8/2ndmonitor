# Particles

Up to 90,000 points of light hold the shape of a slowly turning sculpture, photographed with a shallow-focus lens. The bass blows it apart; springs pull every point home again. Points in focus are pin-sharp, points nearer or further melt into soft six-sided discs, and fast ones leave short streaks.

There are six sculptures: a lotus on rippling water, a torus knot, a sheet of silk, a chain, a ringed world and a braid. Each stays for about 45 seconds, or until the song changes, then its points stream across into the next one. On wide tiles the long forms stretch along the strip and the lotus gains two smaller flowers; on tall tiles the long forms stand upright.

## What reacts to what

| you hear | you see |
|---|---|
| bass hits | points are thrown outward from the centre; most only shudder, a light few fly far and spiral back |
| steady bass | points grow and the form loosens; the tubes of the knot, chain and braid thicken |
| kick | an extra shove, and a thin shell of light travels out through the cloud |
| snare | a ripple runs along the sculpture's surface |
| mids | scattered points swirl on their way home, and the sculpture turns faster |
| treble and hats | single points flash white |
| spectrum | painted along the form from the centre outward, bass in the middle; it raises the silk's folds, the pond's rings and the world's surface |
| overall level | the lotus opens, exposure rises, focus breathes wider |
| silence | the whole sculpture, intact, turning slowly; the lotus half closed |

Colours come from the album cover: the first accent is the key light from the upper left, the second lights the other side. Dark or grey covers are lifted so the points stay luminous. With reduced motion on, the scatter is about a third as strong, there is no travelling shell, no sparkle bursts, and everything turns slowly.

## Notes

- Needs WebGL2. Without it, 460 points on the same springs hold a knot in Canvas 2D.
- The physics runs on the graphics card and the spring is solved exactly, and a long frame is taken as one exact step of its own length, so the cost of a frame does not grow when frames get slower and points fly and return nearly the same way from 15 to 144 frames a second (calculated, not measured on a graphics card: at 30 frames a second, on average within 0.6% of the sculpture's half height of the flight at 60). A pause longer than a quarter of a second counts as a quarter. Its constants are the original's (spring 0.018, drag 0.86 per 1/60 s).
- Fewer points on small tiles; resolution and point count drop if the graphics card falls behind.
- Blocks between `KIT:` markers in `main.js` are pasted from `docs/viz-kit/kit.js`.

No permissions, no network, no settings.
