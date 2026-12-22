# Loudness console

The meter bridge of a mastering desk: a machined metal chassis with dark glass
set into it, standing on a polished desk. For people who want the data, drawn
well. Everything that looks like a measurement is one.

## What you are looking at

- **Channel meters, L and R.** A wide RMS column and a thin PEAK column, both on
  a 60 dB scale that is linear in decibels. The faint lines mark whole decibels
  (every 2 or 3 on small tiles); the fill itself is continuous. The dim
  afterglow above the RMS level shows where it has just been.
- **Peak hold.** The white line, with its value beside it when there is room.
- **Clip lamps** above each channel light for two seconds when a peak reaches
  -0.1 dBFS.
- **Level, 5s.** RMS history (the bright trace) and peaks (the thin trace), on
  the same scale as the meters beside it. The hatched gap between them is the
  crest. The faint shape behind is the current spectrum.
- **Event lane.** Kicks, snares and hats, marked as they are detected.
- **Correlation.** The needle, and a fading memory of where it has been. Red
  means the channels are fighting each other and will cancel in mono.
- **LO, MID, HI.** Relative band levels, not decibels.
- **Numbers.** PEAK, RMS, CREST and CORR, refreshed 15 times a second so they
  can be read, and at once when a peak jumps. The meters move every frame, so
  they can be a moment ahead of the numbers. Digital silence reads -∞.

Small tiles drop the desk, band lamps, correlation track and spectrum first. The
meters and the four numbers always stay.

## Notes

Needs both channels, so it requires 0.8.4 or newer.

Labelled RMS, not LUFS, deliberately: these are plain RMS windows with no
K-weighting and no gating, so calling them LUFS would be wrong.

Crest factor (peak minus RMS) is the dynamics readout: a heavily compressed
master sits near 6 dB, an untouched mix nearer 15.

A genuinely mono source tracks both meters together and reads 1.00 correlation.

Colours follow the album cover. The warning colour is a soft red, or white when
the cover itself is red. Drawn with WebGL2; without it, a plainer Canvas 2D
version shows the same meters, history, correlation and numbers.
