# Ferrofluid

A black magnetic liquid study: a mirror pool rises into a hexagonal crown of
glossy spikes inside a machined metal dish. Colour comes from reflected studio
lights, derived from the current theme. Quiet passages form low ripples and
rounded bumps; the drop raises a sharp, sculptural crown.

The WebGL2 renderer uses a continuous displaced disc (131,328 triangles), a
procedural lathed dish with turned grooves and a knurled edge, analytic studio
reflections with a finite overhead light ring, a ground shadow, four-sample
antialiasing with sample-level highlight compression, restrained bloom,
filmic tone mapping, vignette and grain. Nothing is downloaded or imported.
The camera fits wide strips, standard frames and portrait tiles. Internal
resolution is capped at 1440 lines and an adaptive GPU governor reduces it
when needed.

Audio mapping:

- Spectrum: spike heights from bass at the centre to treble near the rim.
- Level: smooth magnetic instability threshold, from a flat pool to a crown.
- Bass: broad central mound and taller inner spikes.
- Mid: the speed of the drifting studio reflections.
- Treble: short fine spikes near the rim and capillary ripple normals.
- Kick: a short height impulse and three buffered outward ring waves that
  lift successive spike rings and push the meniscus against the dish.
- Snare: a small twist of the lattice that eases back into place.
- Hat: a local sparkle in the reflected light ring.
- Waveform: subtle bends in the light ring reflection.

Attack/release envelopes and motion use elapsed seconds. Explicit playback
pause settles the liquid; silence retains slow swells. Reduced motion freezes
the camera orbit, removes lattice twisting, slows the studio and idle movement,
and attenuates kick waves and hat highlights. No area strobe is used.

Studio lighting follows the camera with a small independent drift so idle
reflections remain visible throughout the orbit. Narrow strips and a thin
ring bend across the black surface; the valleys remain dark. Quiet bumps
join smoothly before sharpening past the magnetic instability threshold.

A Canvas 2D fallback draws a layered, shaded crown and dish with the same audio
state. The bundle handles missing track/playback, empty sizes, resizing, and
WebGL context restoration. No permissions, album art, or persistent settings
are required.

Original procedural work. Shared rendering helpers are copied from the
project's viz-kit, with their block markers preserved.
