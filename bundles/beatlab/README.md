# Beat lab

A tempo laboratory. Behind instrument glass runs the raw curve a beat detector
works from; beside it a clockwork keeps the time it measured: a machined
pendulum, an escapement that drops once per beat, a wheel train that runs on
behind the chart, and the BPM in three glowing number tubes. All of it is 3D
geometry built in code. Without WebGL2 a flat version of the same readings is
drawn instead.

## What reacts to what

| You hear | You see |
|---|---|
| anything starting | the onset curve; past the threshold it changes colour and drops a pin, with the gap to the previous pin in milliseconds |
| the tempo | the number tubes, the swing of the pendulum, one step of every wheel per beat, a lamp at each end of the swing |
| kick | the numerals surge, the heart of the bob lights, lane K |
| snare | the jewels in the wheels flash, the pins glint, lane S |
| hats | lane H |
| bass | the glow along the chart floor and under the pendulum |
| mids / level | the fill under the curve / light in the room, line weight, bloom |
| tone | the brightness track and the spectrum strip under it |

In silence the last tempo is held and dimmed (HOLD), and the pendulum settles to
a slow sway. Before any tempo has been measured the tubes rest at their starting
value of 120, barely lit, under a WAITING sign. Reduced motion shortens the
swing and softens the pulses.

## The measurements

These are version 1's, unchanged: the same frames give the same numbers.

- **Onset strength** is spectral flux computed in the bundle: one
  positive-difference pass over 48 bins against the previous frame, divided by
  6, threshold 0.40, re-armed at 0.24. The line is the reading taken every
  1/30 s. The faint fill behind it shows the peak between two readings, so a
  crossing that fell between them can still be seen.
- **BPM** is a running average of the gaps between crossings: gaps from 0.25 to
  2 s count, and each moves the average a quarter of the way. An off-beat hit
  that crosses the line raises it, so it can read above the tempo you would tap.
  The small histogram shows the last 32 gaps as tempo.
- **Brightness** is the spectral centroid with a display gain of 2.4 (marked
  X2.4), so bright music sits at the top of the track.
- **Spectrum** is the 48 bins the detector works from, low notes at the bottom.
- **K, S, H** are the host's own detectors, shown for comparison.
