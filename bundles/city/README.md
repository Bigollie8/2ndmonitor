# Neon city

A living harbour skyline built from original procedural 3D architecture. Three
layers of towers carry recessed window grids, stepped crowns, pyramidal roofs,
antenna masts and neon signs. A textured moon lights the haze above the city;
its windows and a small passenger ferry reflect in rippling water below.

Each tower listens to one of **24 frequency bins**, with fast attack and slow
release. Windows light from the lower floors upward, and individual rooms retain
varying brightness. A gentle low-bin lift wakes more floors during quiet passages;
occupied rooms warm and brighten with the slow level envelope.

- Local bass, derived from `viz.bins(24)` using `floor(24 * 0.338)`, gently swells
  the moon and water distortion. This preserves the original bass mapping.
- Mids brighten signs and the ferry's cabin lights, and set the neon chase speed.
- Treble adds fine water highlights; hats trigger red aviation beacons, which
  blink slowly in silence.
- Kicks send an HDR light band up the facades and light roof edges with a 300 ms
  decay; snares disturb the water and briefly dim the signs.
- Bass brightens low haze between the three rows. Level lifts occupied windows,
  facade bounce light, the horizon and cloud underglow.

The camera drifts slowly across a deterministic city. Resizing never regenerates
it. The 210 towers and continuous ground extend beyond both edges through 4:1.
The camera and its target track together to keep the quay level. Tall tiles frame
the central cluster. Reduced motion freezes camera, signs, clouds, ferry and water
travel, removes onset effects and beacon blinking,
and softens the window envelopes. The city remains attractive in silence.

WebGL2 uses instanced geometry, a half-resolution mirrored scene softened into a
quarter-resolution reflection target, continuous vertical water streaks, anti-aliased
procedural windows, HDR bloom, filmic tone mapping, vignette and light grain.
Internal height is capped at 1440 pixels, with a GPU-aware quality governor.
A seeded Canvas 2D skyline and broken reflection strips provide the fallback.
Context restoration rebuilds GPU resources; zero-sized tiles are skipped.

Version 2.1.0. No permissions, network, assets, album-art access or settings.
Architecture and atmosphere follow the theme with a raised dark-theme luminance
floor. Occupied rooms use warm neutral light; aviation beacons use warning red.
