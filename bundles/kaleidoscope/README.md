# Kaleidoscope

You are looking down a mirrored tube at real 3D cut glass. Diamonds, brilliants, prisms, step-cut stones, drops, stars, rings, beads and slivers tumble over a light, and three mirrors repeat them into a twelve-fold jewelled rosette with more rosettes all around it, right to the edges of the tile. The reflections are worked out at several depths, so near beads slide over the stones and a blurred far chamber turns behind them. Drawn with WebGL2.

## What reacts to what

| you hear | you see |
|---|---|
| the spectrum, in twelve notes | each note has its own stones: they swell and light up with it (even notes in the accent colour, odd notes in the second accent) |
| kick | a jolt turns the tube a few degrees and it springs back, while a band of light runs outward through the rings |
| bass | the whole pattern breathes, the star at the hub swells, the backlight warms |
| mids | how fast the stones tumble, so how fast the pattern re-forms |
| snare | the loose beads and slivers are thrown outward and settle |
| hats | glints flash on a changing handful of stones |
| treble | rainbow fringes at the edges of the glass, sparkle on the beads |
| overall level | brightness and turning speed; the mirror joints glow with the spectrum from the centre out |
| silence | the glass keeps tumbling slowly while a soft light wanders from note to note |

Colours come from the album cover (`theme.accent`, `accent2` and the palette), with neighbouring shades derived from them. With reduced motion on, everything turns at about half speed, the jolt and the scatter are removed and the kick's light is softened.

## Notes

- Without WebGL2 it draws a flat faceted version with Canvas 2D: one wedge of diamonds, repeated twelve times.
- Lowers its own resolution and anti-aliasing if the graphics card falls behind.
- The marked `KIT:` blocks in `main.js` are pasted from `docs/viz-kit/kit.js`.

No permissions, no network, no settings.
