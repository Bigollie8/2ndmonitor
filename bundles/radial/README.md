# Radial — light crown

A dimensional crown of 96 bevelled frosted-glass spectrum blades surrounds a
breathing light on an engraved dial. The camera fits the complete dial and core
in perspective, lowering for wide strips and rising for portrait tiles.
Alternating album colors, cast shadows, a soft corona and light shafts give the
original mirrored spectrum ring depth.

## What follows the music

- **Spectrum:** each blade's length and height, with fast attack and gentle
  release. The original 96-spoke, mirrored 64-bin index and minimum value remain.
- **Bass:** the central light's size, elevation and corona. **Waveform RMS:**
  smooth, low-frequency surface displacement with matching normals.
- **Mids:** glass transmission and the soft light shafts through the crown.
- **Treble:** luminous upper edges and suspended dust.
- **Kick:** a local light pulse and an expanding ring across the dial.
- **Snare:** alternating blade edges. **Hat:** selected tips and dust sparkle.
- **Level:** slow ring rotation. Silence leaves a complete, gently moving
  lantern crown, with the light nestled near its collar.

## Rendering and accessibility

WebGL2 uses instanced bevelled geometry, lathed metal parts, a displaced sphere,
distance-based glass illumination, Fresnel rims, frosted variation and analytical
polar shadows centered on each blade. Shadows lengthen with blade height and
soften toward the rim; light spills through the gaps. The dark-theme engravings
have a separate lightness lift. Sharp mirrored reflections are omitted.

A depth-tested additive corona and 400 drifting dust motes make the central
light visible in air. A half-resolution, 12-tap radial shaft pass samples the
actual scene toward the projected light. The governor reduces this to 8 taps
at quarter resolution and 140 motes. HDR bloom, filmic tone mapping, vignette
and fine grain finish the scene. Internal height is capped at 1440 pixels.
Geometry, spectrum buffers and particle seeds are allocated once. Camera fitting
is cached by aspect ratio. Context restoration rebuilds GPU resources.

The Canvas 2D fallback preserves the same spectrum mapping, audio envelopes
and elapsed-time motion. Reduced motion slows rotation, stops camera orbit,
smooths blade movement, suppresses snare/hat glints and strongly attenuates kick
pulses and shafts. No large-area strobing, external assets, network access,
permissions, album-image request or persistent settings are needed.

Version 2.0.1. Canvas surface with HiDPI support.
