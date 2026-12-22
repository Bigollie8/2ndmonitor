# Oscilloscope

A dual-trace phosphor instrument behind gently curved glass. The upper trace shows the actual incoming sound waveform; the quieter lower trace preserves Scope's original spectrum-on-two-carriers identity. A dark machined rim, etched graticule, tiny channel labels and a reflected window give the tube depth.

## Sound and light

- **CH1:** 512 samples from the 1024-byte waveform. A zero-phase triangular low-pass copy supplies rising-zero crossings with 28-percent peak hysteresis and a small noise floor. Valid crossings are ranked by 64-point correlation with the previous trace; the lamp lights only when a crossing is confirmed. The displayed samples remain unfiltered. Fixed display gain preserves relative input amplitude; full-scale CH1 plus its kick lift fits inside the glass. Missing waveforms become a calm horizontal trace.
- **CH2:** the original 128-bin spectrum and local band boundaries, with both original carrier frequencies and the original 3.6-radian/second phase clock, scaled into the lower lane. A 512-segment Catmull-Rom curve passes through the original values for a smooth beam. This is a spectral carrier, not another audio input.
- **Bass** gently expands the beam spot and halation; **treble** tightens focus.
- **Level** controls beam brightness and softly illuminates the graticule.
- **Kick** adds a restrained intensity surge and up to a four-percent gain lift.
- **Snare** sends one soft, narrow flyback sweep along the graticule and accents an already-locked trigger lamp; **hats** add sparkling grains only where the beam or its afterglow has lit the phosphor. Both effects are disabled under reduced motion.
- **Silence** retains a breathing horizontal beam and the drifting lower carrier.

Both traces deposit light into a persistent WebGL2 target with independent 40 ms and 350 ms exponential decay. Segment brightness falls with beam speed; maximum blending removes bright overlap seams. A two-pass blur gives the light its soft glass halation. Curvature, inner shadow, rounded rim, vignette, fine phosphor grain and tone mapping finish the screen. Colours derive from the album theme and are lifted to stay legible with dark or nearly grey palettes.

## Behaviour and budget

The screen fits wide strips, 16:9 and tall tiles. Below 160 CSS pixels tall the second channel and detailed labels disappear. There are no invented voltage, frequency or sample-rate readouts. The only duration label is the actual slow phosphor decay constant.

Reduced motion removes onset accents and animated grain and halves carrier speed. No large-area flashes, camera movement or shake are used. HiDPI rendering is enabled; the internal phosphor target is capped at 2560 pixels wide and 1440 high, and a GPU governor lowers it further when needed. All hot-loop arrays are preallocated. Context restoration rebuilds GPU resources, and a Canvas 2D path keeps both channels, glow, theme colours and dt-correct carrier motion if WebGL2 is unavailable.

Version 2.0.1. No permissions, network, external assets, album-art dependency or saved settings. Copy-in kit blocks are marked in main.js.
