# Circular Pulse

A spectrum made physical: a loudspeaker lying in a dark studio, its cone
inlaid with 96 ribs of light. Bass moves the cone on a damped spring and
throws 2,400 tiny metallic beads into the air. They fall, bounce and settle
back onto the moving surface. A dark machined rim with shaded vent cavities,
eight recessed screws, rubber surround, brushed dust cap and fine cone
texture keep it readable in silence.

All geometry and materials are generated in the bundle. Nothing is imported
or fetched. No permissions, album art or settings are needed.

## The music

- **Spectrum:** `viz.bins(96)` drives the length, width and brightness of each
  channel. Every eighth rib uses `accent2`; the others use `accent`.
- **Bass:** the central light expands with the original `60 + 80 * bassSm`
  radius law; `bassSm` retains the original dt-correct `0.7^(dt*60)` envelope.
- **Kick:** cone excursion, ballistic bead launches and a faint pressure ring
  in the pool of light beneath the speaker.
- **Snare:** a narrow ring of light runs out across the cone, shifts beads
  resting on it outward, and brightens the continuous waveform ribbon above
  the rim. Its soft screen-space edges remain legible on large displays.
- **Hats and treble:** small hops at the surround and bead highlights.
- **Mids:** the central light's colour balance and the slow gathering of beads.
- **Level and waveform:** quiet music lifts the central disc, cap, resting
  beads and ground halo; waveform displacement shapes the rim trace.

Attack/release envelopes, substepped spring and gravity integration use
seconds, independent of display frame rate. Beads peak about 0.2 seconds
after a typical kick and settle before the next beat at 120 bpm.
Silence retains a gentle light
chase and slow camera orbit. Reduced motion disables launches and pressure
ripples, slows orbiting, reduces excursion, and softens spectrum response.
The manifest includes `flashing` because vigorous spectra can change large
illuminated areas quickly.

## Rendering

WebGL2 with real lathed meshes, metallic/rough lighting, anti-aliased ribs,
lit sphere sprites with soft contact shadows, a grounded halo, gentle far-edge
haze, HDR bloom, tone mapping, vignette and light grain. Each spectrum channel
has a coloured body and a hotter tip. Camera elevation adapts to wide,
landscape and portrait tiles;
framing reserves space for bead flight and keeps the whole rim visible.
Internal rendering caps at 1,200 lines and an adaptive GPU budget can lower
resolution and MSAA. GPU resources rebuild after context restoration.

The Canvas 2D fallback draws the original circular spectrum inside a shaded
speaker rim. It preserves the 96-bin `2 + 6v` stroke width, `0.3 + 0.7v`
opacity, every-eighth-spoke colour and exact bass envelope. It also handles
zero-sized tiles and missing track/playback metadata.

Version 2.0.0 replaces the former DOM/SVG surface with a HiDPI canvas.
