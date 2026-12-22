# Pixel LED

A retro LED matrix as a real object: a bevelled black case on a polished desk,
with every light a glassy dome in its own moulded well. Lit pixels colour
their neighbours, the case, the wall behind and the desk, which mirrors them.

It still reads as it always did: bass on the left, `floor(value * rows)` lit
cells per column, a colour change at 65% and 85% of the height. The grid is
32 x 20 in a 16:9 tile, 16 rows by about 52 columns in a wide strip, and
20 x 24 in a tall tile.

| You hear | You see |
|---|---|
| spectrum | the bars, with a short afterglow and a falling peak pixel per column |
| kick | the bottom rows flare, the desk brightens, a faint wave climbs the unlit cells |
| snare | two scan lines run from the centre to the edges |
| hat | stray pixels blink near the top |
| bass | light on the wall and desk |
| mids | brightness of the middle colour zone |
| treble | shimmer in the right third |
| a new song | its title scrolls across the panel once, and again now and then in silence |
| silence | two slow ribbons of light drift through the grid |

Colours come from the theme: accent, accent2, then a warm warning colour for
the top zone and the peaks (near-white when the theme is already red).

With reduced motion there are no scan lines, waves or stray pixels, the camera
barely moves, and titles are shown a line at a time instead of scrolling.
WebGL2, with a flat Canvas 2D version when it is not available. No
permissions, no network, no settings.
