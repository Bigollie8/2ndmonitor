# Spectrogram

A luminous frequency archive: smooth ribbons of sound move past a fine laboratory
grid, with a live spectrum profile at the right edge. A restrained relief finish,
highlight bloom and fine grain give the display depth without obscuring the data.

The original instrument's scale is preserved: **64 logarithmic bands from 30 Hz
to 16 kHz**, low frequencies at the bottom, new sound at the right, and history
moving left at **120 CSS pixels per second**, regardless of display scale or frame
rate. Colour intensity remains `min(1, magnitude * 1.4)`. Frequency labels use the
host's logarithmic bin centres; the colour legend is normalized heat, not dB SPL.

## Reading the display

- The main map records the spectrum without an added envelope. Samples between
  frames are interpolated onto a fixed wall-clock grid; smooth interpolation on
  screen removes bin stair-steps without creating new frequency information.
- The filled live profile uses the map's 1.4 intensity scale, a quick attack and
  gentle release. Its band-tinted fill follows bass, mids and treble; a separate
  brighter peak trace falls slowly.
- K, S and H lanes record kick, snare and hi-hat onsets in time with the map.
  Each label lights on its own hit; kicks briefly widen and brighten the now edge.
- L, M and H lamps follow bass, mids and treble. The upper hairline records overall
  level, and the miniature trace above the live profile shows the waveform.
- Frequency rules and second markers remain visible in silence. Unwritten history
  displays the same resting tone as the host's silent floor without recording
  invented notes or activity.

Colours follow the album's two theme accents. An OKLab ramp maintains useful
lightness with dark or grey palettes, and a final gamut/quantization correction
keeps its luminance monotonic. The brightest values approach white.

## Rendering and accessibility

WebGL2 draws the map from a 4096-column ring buffer, with a separate finishing
pass. The history survives resizing and is kept on the CPU for context recovery.
The scene's internal height is capped at 1440 pixels; labels remain sharp at high
DPI. Relief samples explicit CSS-pixel neighbours, so display scaling does not
flatten it; upper-left lighting and narrow shoulder reflections share a strict
plus/minus 12% linear-luminance budget. Reduced motion disables the idle pulse
and softens onset lights with slower envelopes and one-quarter amplitude while
preserving instrument timing. There is no camera travel or shaking.

The Canvas 2D fallback uses the same history, colour scale, labels and onset lanes
with a cached scrolling image. Very small tiles show just the map. The primary
renderer adds the relief finish, bloom, peak hold, waveform and band lamps.

No permissions, runtime assets, network access, album-art access or settings.
Version 2.0.1 refines the relief, live instruments, startup tone and legibility.
