# Vectorscope

A calibrated stereo goniometer under dark instrument glass. Samples gather into a luminous phosphor cloud, framed by an engraved dial, mid/side axes, full-scale diamond, and -6/-12/-18 dB rings. A ten-second width ribbon and phase-warning track sit beside large correlation and width readings. The layout stacks vertically in portrait tiles and simplifies in small tiles.

## Audio and accuracy

- Left/right waveform samples determine every point: `(byte - 128) / 127`, mid `(L + R) / 2`, side `(L - R) / 2`. The calibrated viewport is 64% of the dial diameter; its scale is `viewport * 0.34`, with the original 2.1 horizontal and 1.5 vertical factors. Version 2.0.1 mirrors only the displayed X coordinate: `x = cx - side * scale * 2.1`. Positive left-only samples now lie upper-left under L, and right-only samples upper-right under R. This corrects the legacy reversed dial orientation without changing any measurement or magnitude.
- Correlation remains `dot(L,R) / sqrt(dot(L,L) * dot(R,R))`, or 1 for a near-zero denominator. Width remains `min(1, mean(abs(side)) * 3)`. Both retain the original `min(1, dt * 6)` smoothing. Readings and needles refresh every frame.
- Mono input correctly forms a vertical trace at correlation 1.00 and reports “mono source.” When stereo channels are absent, the mono waveform supplies both channels. Missing all waveforms reports “waiting for audio.”
- Negative correlation colours the ribbon itself soft red. Its labelled square-root width scale shows 0–100% without clipping; the numeric WIDTH meter remains linear and unchanged. Fill strength is the same along the whole ribbon, so shade never suggests a change in the signal. Balance compares channel energy.
- Level and kick drive beam brightness (fast attack, 200 ms release), bass the local halo, treble beam focus, mids history fill, snare the engraved rings and ticks, and hats local phosphor sparkle. These decorative responses never move the measured samples. Reduced motion suppresses the halo modulation and every transient accent immediately.

## Rendering

WebGL2 uses 1,024 overlapping Gaussian sample sprites, visible velocity-weighted connecting lines, and two accumulated phosphor lifetimes (95 ms and a faint 1.25 s outline ghost). Decay and injection are time-correct. A smooth density curve preserves the accent before hot peaks approach white. A separate glass composite adds local bloom, a directional bevel, a thin curved reflection, vignette, and grain. Static dial engraving is cached and uploaded only after resize or a theme change; only the cropped live panel uploads each frame, and the ribbon redraws at 30 Hz. All assets are generated locally; nothing is loaded at runtime.

The Canvas fallback keeps the same measurements, history, dial and sample mapping with time-correct phosphor persistence. GPU targets are recreated after context restoration. Theme colours come from the album palette with luminance lifted for dark palettes. Reduced motion removes transient brightness accents and the resting dot's breath while keeping the instrument truthful. No large-area flashing, album-art access, settings or permissions are used.

Wide tiles put history in the middle and meters in a right column. Other shapes use sequential rows with minimum spacing, omitting subtitle and balance/status when space is limited. The dB ring key sits below the measured cloud; each ring is half the amplitude of the one outside it (1/2, 1/4 and 1/8 of full scale).

Version 2.0.2; stereo input and HiDPI enabled.
