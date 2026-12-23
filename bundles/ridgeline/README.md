# Ridgeline

The last few seconds of the spectrum as an engraved plate that is still being
drawn. The top line is the music right now. Twelve times a second a copy of it
is left on the paper and slides smoothly down the page, so the plate reads top
to bottom as history, with seconds marked down the side.

The plot is mirrored: low notes in the middle, high notes at both edges (the
axis along the bottom gives the frequencies). It shows peaks rather than raw
levels: each band is measured against its neighbours, so a loud mix still draws
ridges and not a plateau.

## What reacts to what

| you hear | you see |
|---|---|
| spectrum | the shape of the top line, then of every line it leaves behind |
| waveform | a fine live tremor on the top line that settles as it ages |
| bass | the middle ridges rise, the top line gets heavier |
| mids | longer, brighter pen strokes on the slopes |
| treble | the outer shoulders rise and brighten |
| kick | the ridges punch up, a band of light runs down the page, and that line keeps the accent ink all the way down, with a dot in the left margin |
| snare | the top line flashes, and that line is printed in the second accent, with a ring in the right margin |
| hats | specks of ink jump off the crest |
| level | how much light the wet ink throws on the paper |
| silence | slow swells pass under evenly spaced lines |

The strongest low note and the strongest high note are ringed and labelled. The
caption names the song, with a hairline showing the position in it.

## Notes

- Lines are printed on a fixed 12 Hz cadence, not per frame, so the scroll
  speed is the same in every performance mode.
- Every line is the edge of an opaque sheet of paper that hides and shades the
  lines behind it. That occlusion is the whole look.
- Drawn with WebGL2: one instanced strip per line, heights in a small float
  texture. Without WebGL2 a Canvas 2D version draws the same page with plain
  strokes.
- Colours come from the album. Reduced motion softens the kick and the flash
  and drops the specks. Text and ticks disappear on very small tiles.
- Flat on purpose: it is a chart, not a landscape.
