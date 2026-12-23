# Starfield

A flight through open space. Thirty thousand stars stream past at every distance, clouds of gas drift by, and far ahead a bright star shines through the hollow it has burned in them. The music is the throttle.

It is drawn in real 3D with WebGL2: the gas is a true volume you pass through, lit from the star ahead, with shafts of light where the clouds let it through. The lens opens up and the stars stretch into lines as you speed up.

## What reacts to what

| you hear | you see |
|---|---|
| bass | speed: stars go from points to long streaks and the view widens, then coasts back |
| kick | a shell of light bursts from the star ahead and races toward you, lighting torn threads of gas and flaring each star as it passes; also a small shove forward |
| snare | the brightest stars flare and their spikes lengthen |
| hats | how fast the distant stars twinkle |
| mids | how much the ship banks and weaves, and how fast the gas churns |
| treble | stars near the point of travel shift lighter; edges of the lens split into colour |
| the spectrum | lights the gas by depth: bass in the near clouds, treble in the far ones |
| overall level | the star ahead swells, the gas glows, and fainter stars appear |
| silence | a slow drift past still, twinkling stars |

Colours come from the album cover (`theme.accent`, `accent2` and the palette). With reduced motion on, speed stays near idle, no streak is longer than six pixels, the ship does not bank, and the kick shell is faint.

## Notes

- A kick is a line of light, not a flash: it adds at most about a quarter to the average brightness of the tile, and kicks that come faster than two a second each add less.
- Needs WebGL2 for the full picture. Without it, a simpler flight is drawn with Canvas 2D.
- Lowers its own resolution, star count and gas detail if the graphics card falls behind.
- The marked `KIT:` blocks in `main.js` are pasted from `docs/viz-kit/kit.js`.

No permissions, no network, no settings.
