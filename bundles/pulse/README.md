# Pulse

An audio telemetry monitor: three luminous sweep traces under subtly textured glass, a measured beat-rate display, an exact level readout, and a compact spectrum. Pulse keeps its original ECG identity while adding depth, hierarchy, and a responsive portrait layout.

- **Rhythm:** rising onsets at 0.30 write a strength-scaled P/QRS complex; snares use the same threshold and add a recovery wave with 0.7 strength. This review-driven change from 0.5 catches quieter audible hits. The real waveform and a fine hat tremor ride the baseline.
- **Low end:** smoothly ramped kick pressure curves and the bass envelope make a slower, rounder lead. Mids enrich its line weight and gradient fill.
- **Envelope:** loudness follows a 45 ms attack and 400 ms release, with a squared display curve that reveals changes in sustained passages. `LVL` remains exactly `round(level * 100)` and shares this lead's colour.
- **Beat rate:** a robust median of the last six accepted kick intervals (0.25-2 seconds), smoothed by 0.25. This estimates detected kick rate, not a guaranteed song tempo. It clears to `--` after three seconds without a kick.
- **Spectrum:** 16 groups show the smoothed frequency distribution, including in portrait. Separate BASS, MIDS and AIR meters appear in roomy layouts; treble and hats also expand the pen light.

A preallocated 2048-sample history advances at exactly 0.28 trace widths per second. A six-percent erase gap stays ahead of the shared pen. Time-based shapes and interpolated envelopes replace pixel-based excitation, so resizing and frame-rate changes do not change the paper speed.

WebGL2 draws anti-aliased capsule segments, a lit bezel, soft glass reflection, nearby phosphor illumination, restrained bloom, tone mapping, vignette, and light grain. Traces cool with age and the lower leads have soft gradient fills. A kick illuminates the grid around the pen and the numeral for 350 ms. Type comes from a padded, mipmapped glyph atlas, with an 11 CSS pixel minimum and measured right alignment. Theme colours are lifted for legibility, including dark and grey palettes. Portrait tiles align the readouts and spectrum above the traces; short tiles retain the rhythm lead, beat rate, exact LVL and level bar. A Canvas 2D fallback uses the same audio state and sweep history.

Silence leaves a slow visible drift in the rhythm lead and gentle breathing in the lower leads, distinct from beat complexes. Reduced motion removes the kick-light spread, numeral pulse, beat indicator blink and pen-light size pulses while preserving the steady instrument sweep. There are no large-area flashes, camera motion, or settings keys.

Version 2.0.0. HiDPI enabled. No permissions, imports, network, or runtime assets.
