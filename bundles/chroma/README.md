# Chroma wheel

A luminous instrument of twelve beveled glass sectors, set into a dark machined dial. The strongest pitch class is named in the hub, with two runners-up below it. Fine peak arcs retain recent energy while the live waveform traces the inner ring. Twenty seconds of harmonic memory flows away from the wheel in twelve lanes: mirrored on wide tiles, downward on tall tiles.

## What follows the music

- The original chroma fold drives each sector's radius, the strongest note, and the history tape. Naturals and sharps use the two album colours in the tape.
- Bass swells a broad halo behind the dial and lights the backdrop; mids lift the glass cores; treble sharpens their reflections.
- Kick sends a soft light wave from hub to bezel over 280 ms and lifts the inner glass cores. Snare lights the whole bezel and its ticks; hats sparkle at seven changing positions. Overall level lights the circular waveform.
- Quiet music leaves short, delicate segments. After three seconds of silence the hub shows a dash, the tape empties, and a slow reflection moves around the bezel.

## Measurement

The measurement is unchanged from version 1: `viz.bins(48)`, the mean of bins `p`, `p+12`, `p+24`, and `p+36`, the original `dt * 6` smoothing (including its 0.001–0.1 s clamp), and display gain 1.8 clamped to 1. Sector radius is `r0 + (r1-r0) * value`, with `r0 = 0.42 * r1`. C begins at the top and the twelve sectors run clockwise. Peak markers decay at 0.25 of the scale per second. The strongest-note calculation has no extra smoothing or hysteresis.

This fold of a log-spaced spectrum is an **approximation**, not key detection or a constant-Q transform. Percussive material can produce misleading pitch labels. A true frequency-to-pitch analysis should be introduced together with Note bars, so both instruments continue to agree.

## Rendering and accessibility

WebGL2 renders analytic anti-aliased glass, cached text, and a two-channel 256 × 12 history texture, followed by four-level bloom, tone mapping, vignette, and light grain. No external assets or network access. Theme colours are lifted when necessary so muted and near-grey albums remain readable. The internal resolution is capped at 1440 lines and a GPU-time governor lowers it on slower hardware.

The Canvas 2D fallback keeps the same fold, peaks, live scope, and dt-driven history. Zero-size surfaces and missing track/playback data are supported. Context restoration rebuilds GPU resources; a shader setup failure uses the fallback. There are no settings keys and no album-art permission is required.

Reduced motion disables the kick pulse, transient tick effects, moving glass reflection, and animated grain. The slow history scroll and meter readings remain live. Reduced motion also slows the bass envelope. The flashing tag covers the stronger dial-wide percussion lighting.

Version 2.0.1. High-DPI rendering enabled.

History brightness and thickness are relative to each column's average, with the strongest note recorded separately as a bold rounded trail. This display contrast does not alter the absolute petal readings. Wide history spans 78% of the tile height; tall and square layouts reserve space below the complete dial and its labels. Small tiles keep natural-note names at a minimum 8 px and omit sharps and secondary captions first. The text atlas is sized to the physical hub letter and rebuilt when that size changes.
