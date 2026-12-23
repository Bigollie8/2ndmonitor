# Frequency Grid

The music, punched into a paper tape. A strip of paper runs off one roller and
onto another; a head of sixteen punches stamps a column of holes into it sixteen
times a second. A lamp behind the tape shines through the holes, so the last few
seconds of the song hang in the air as beams and lie on the desk as a projected
copy of the pattern.

## How to read it

- **Rows** are pitch: sixteen slices of the spectrum, low notes at the bottom.
  The top 30% use the second theme colour.
- **Hole size and brightness** are loudness. A blank dimple means silence there.
- **Left to right** is time: the newest column has just left the punch head,
  older ones move right. Printed ticks along the margins mark every half second,
  with a longer one every second. How many seconds fit depends on the tile's shape
  (about five on a 3:1 strip).

## What reacts to what

| sound | effect |
|---|---|
| spectrum (16 bands) | the holes; how far each punch reaches and how bright its cap is |
| bass | lamp glow soaking through the paper, flutter of the tape |
| mids | length and strength of the light beams |
| treble | sparkle of dust in the beams, glint on the tape's top edge |
| kick | the punch head bounces and a ripple runs down the tape |
| snare | the lamp flares |
| kick, snare, hat | paper chads fly out at the matching rows |
| level | exposure, bloom and haze |
| waveform | the pen trace along the top rail |

A hole always means sound was heard: the tape starts blank and silence leaves it
blank. In silence it keeps running, slows to a quarter of its speed after three
seconds, and a slow pool of lamp light wanders behind the paper, showing the
wire lines pressed into the sheet.

Fast snares make the lamp flare repeatedly across the whole picture, so the
manifest carries the `flashing` tag. Reduced motion: no camera drift or lamp
sway, a gentler ripple, flutter, bounce and flare, and few chads.

## Notes

WebGL2, with a flat Canvas 2D version of the same tape when WebGL2 is not
available. The scroll is timed in seconds, so it runs at the same speed at any
frame rate. All colours come from the theme. No permissions, no network, no
settings. The WebGL building blocks are copied from `docs/viz-kit/kit.js`.
