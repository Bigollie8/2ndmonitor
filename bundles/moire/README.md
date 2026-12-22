# Moire

Two sheets of finely ruled glass slide over each other. Where their rings
coincide, large bands appear that nobody drew. The shader finds those bands
from the difference between the two sets of rings and lights them like folded
silk: a bright flank, a dark flank, a polished shoulder.

## What reacts to what

| music | picture |
|---|---|
| bass | pulls the two centres apart (few broad bands become many) and streams the bands outward |
| kick | a wave runs out from the first centre and bends every band it crosses; the middle brightens |
| snare | a shorter wave from the second centre |
| mids | open the bands a little and bring up a faint straight ruling underneath |
| treble | gives the second sheet twelve small petals |
| hats | glints where lines cross on a bright band |
| spectrum | each band, and each zone of rings, brightens with its own part of the spectrum |
| level | brightness of the bands and speed of the light |

Silence leaves a few broad, dim bands drifting slowly.

## Notes

- Colours come from the album theme.
- The sheets are nudged by a capped number of ring widths per second, so the
  bands glide instead of strobing. Reduced motion slows and softens it all.
- One full-screen WebGL2 pass plus bloom, no history. Lines fade to their
  average before they get fine enough to shimmer.
- Without WebGL2 it draws the same two sheets, plus the ruling, with plain
  Canvas 2D arcs.
- No settings, no permissions.
