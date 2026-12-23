# Note bars — Resonant keys

A three-octave piano in a dark listening room. Bevelled ivory keys and tapered
ebony keys physically depress beneath 36 luminous note columns. The columns
stand against an engraved lacquer fallboard, with white C markers and C3/C4/C5
labels on the front rail. Soft bar reflections in black lacquer, clear-coat
streaks on the keys, a dim floor reflection, floating dust, HDR bloom, filmic
tone mapping and fine grain give the instrument depth without overwhelming the
readings. All geometry and the engraving atlas are generated locally.

## Reading the instrument

This retains the same chroma-fold approximation as Chroma wheel and the original
Note bars. It is **not pitch detection or a calibrated piano transcription**:
the source is a logarithmic magnitude spectrum, not a constant-Q transform.
Dense percussion can produce misleading pitch-class energy.

The meter calculation is unchanged: `viz.bins(48)`, the mean of bins `p`,
`p+12`, `p+24`, and `p+36`, followed by smoothing `min(1, dt * 7)`.
The three displayed octaves share that fold. Each height is
`clamp(chroma[pc] * 1.6 * (1 - abs(octave - 1) / 3), 0, 1)`.
The engraved 25/50/75/100 scale is linear. Black-key columns are narrower and
dimmer; every C stays white. Decorative lighting never changes these values.

## Musical response

- Note values control the columns and hinged key travel; key mechanics use a
  separate 25 ms attack / 180 ms release envelope.
- Bass lights the lower case; mids strengthen the columns and rear felt.
- Treble illuminates 96 soft motes, hats catch ebony edges, and snares shed
  fourteen sparks from each of the eight strongest note tips. These tips are
  chosen at the onset; sparks follow rising tips for an 80 ms emission window,
  then follow gravity independently of the meter.
  The waveform adds a subtle tip-light texture.
- Kicks send a broad soft light pulse across the key fronts and front rail,
  with an eased camera push peaking at 1.5 percent. Overall level controls
  the soft key light, leaving ivory dimmer when the music is quiet.
- Silence leaves a lit keyboard, quiet dust and a travelling glissando light
  that brushes the lacquer and dips nearby keys by at most 0.3 degrees.
  Meter values are never fabricated to animate the idle state.

All accent lighting follows the album palette, with a minimum lightness for
very dark or grey artwork. The camera and fallboard adapt to wide, normal and
tall tiles. Reduced motion disables camera drift, dust travel, spark emission,
kick pulses and hat/snare highlights.

## Runtime

WebGL2 first, with instanced keys and columns, four-level bloom and adaptive
resolution. Analytic lacquer lighting considers only five nearby notes per
lit pixel, with the unlit upper board skipped. Internal height is capped at
1080 pixels. Context restoration
rebuilds GPU resources. If WebGL2 is unavailable or setup fails, a layered
Canvas 2D keyboard uses the same readings and time-based key envelopes.
Zero-sized surfaces and missing track/playback data are supported.

No settings keys, external assets, network, album-art access or permissions.
Version 2.0.1 retains high-DPI rendering. The flashing tag accounts for the
stronger percussion lighting; reduced motion suppresses these transients.
