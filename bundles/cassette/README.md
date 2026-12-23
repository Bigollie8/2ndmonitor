# Cassette

A procedural 3D cassette transport in a brushed-metal deck. Bevelled smoked
plastic, slotted screws, six-tooth reel hubs, oxide tape packs, guide rollers,
a visible tape path and glazed needle meters sit under soft studio lighting.
The paper label carries the track title, duration, album artwork and a luminous
32-column spectrum display. All geometry and textures are generated locally.

The deck rearranges for wide strips, landscape tiles and portrait tiles.
Its nearly level camera fits the projected faceplate corners; portrait meters
expand to almost cassette width. Soft analytic contact shadows, a lit interior,
brushed reflections and rotating tape sheen separate the physical layers.
The ribbon follows tangent paths around guide rollers behind the shell and
reappears through five modelled head apertures.
Album colours tint the paper, edge lighting, metal reflections and display;
neutral materials retain their contrast with very dark or grey palettes.

## Music and transport

- Bass controls tape speed through a smoothed envelope. Both reels turn in the
  same direction, with angular velocity inversely proportional to tape radius.
- Playback position determines pack radii with conserved tape area. Unknown
  position/duration uses equal packs; an explicitly paused transport stops.
- The L needle follows `bands.mid`, R follows `bands.treble`, preserving the
  previous visualizer's mapping and full-scale value of 0.25. These are band
  indicators, **not true stereo channels or calibrated electrical VU readings**.
  Attack and release have 300 ms time constants; the final quarter is marked
  as the overload region.
- The spectrum uses entries 0–31 of `viz.bins(64)`, with attack/release smoothing.
- Kick gives the shell a visible damped settle and pulses its rim and well edge.
  Snare illuminates the pressure pad and the tape at the centre head opening;
  snare and hats also flutter the ribbon, and hats catch metal highlights.
  The waveform modulates the moving oxide pattern. Overall level wakes the
  warm dial backlights and their spill onto the deck from a dim idle state.
- Silence retains a slow transport and gentle camera drift. Reduced motion
  fixes the camera, removes the kick displacement and tape flutter, and slows
  reel rotation. There are no large-area flashes.

## Rendering and compatibility

WebGL2 first, with 2x MSAA, restrained HDR bloom, tone mapping, vignette and grain.
The internal height is capped at 1440 pixels; a GPU-time governor reduces
resolution on slow hardware. Meshes are created once and GPU objects are rebuilt
after context restoration. Label textures update only when metadata, artwork,
theme or context generation changes.

A Canvas 2D fallback keeps the paper label, artwork, changing tape packs and
needle meters with the same top-quarter red zones. Its neutrals follow the theme
and its tape ends attach to the pack tangencies. Both renderers share time-based motion and audio state. Null
track/playback, late artwork, resizing and zero-size surfaces are supported.
The title falls back to `NOW PLAYING`; the headline is bare `SIDE A` if duration
is unknown. Long titles are ellipsized.

Version 2.0.0. `art: true`, `hidpi: true`, canvas surface. No permissions,
network, runtime imports, settings, or external assets.
