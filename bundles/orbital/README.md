# Orbital

A floating solar orrery: four independently tilted, bevelled metal rings
surround a textured living sun. Engraved scales, tapered spectrum fins,
bearing spheres and four luminous comets make the instrument tangible.
Far-shell stars and a textured dust annulus give it depth without crowding
the tile. Hard bevels, dark outer walls and major/minor engravings make the
rings read as machined metal. Small irregular ice bodies carry continuous,
tapering comet tails and soft snare-driven glows.

The original identity is preserved: four alternating rotating rings, 32
frequency markers on each, the 64-bin `(i * (r + 1)) % 64` mapping, the
original speed ratios, and one comet per ring. Fin lengths retain the
`4 + v * 28 * (1 + r * 0.2)` relationship, scaled into world units.

- Bass swells and illuminates the sun; kicks add a restrained pulse and a
  travelling front of light in the dust and metal. Overlapping fronts let
  a pulse reach the outer ring even when the next kick arrives.
- Spectrum bins extend the fins and light their tips. Mids gently precess
  the ring planes. Treble lengthens comet tails; snares brighten the heads.
- Hats glint in the engraved scales and stars. Overall level brings the
  camera slightly closer and strengthens the faint background glow.
- Silence keeps the machine slowly turning, with small fins, short tails
  and a simmering sun. All colours derive from the current album theme,
  with luminance floors for dark palettes.

WebGL2 renders procedural geometry with metallic lighting, HDR bloom,
tone mapping, vignette and fine grain. The camera fits wide, landscape
and portrait tiles using the projected maximum fin envelope. Rendering
resolution is capped at 1440 lines and a
GPU governor reduces samples, resolution and particles under load.
Comet trails are analytic, so their population and shape do not depend
on the display refresh rate. Audio uses attack/release envelopes.

Reduce Motion fixes the camera, slows rotation, and softens kick and
snare accents. A deterministic Canvas 2D fallback projects the same four
rings, spectrum fins, shaded sun and short comet trails. Context loss,
restoration, zero-size surfaces and absent track/playback are supported.

Version 2.1.0. HiDPI canvas; no permissions, network, external assets,
album-art request, or settings. No flashing tag: illumination is smoothed,
and transient highlights occupy small local features rather than flashing
the whole image.
