# Terrain

A living topographic valley at dusk. The music builds real mountains, traced with luminous elevation contours and fine survey lines. A low sun hangs over distant ridges; haze gathers over the winding, reflective valley floor. Quiet passages leave low dunes, while sustained music rolls tall ranges toward the viewer.

## Musical response

- **Spectrum history:** 128 rows of smoothed 64-bin audio shape the valley walls. Bass sits toward the outer slopes, treble toward the centre. Each new row is born after 0.75 units of travel, 94.5 units ahead. Mesh vertices, history and rock texture share world coordinates so each mountain retains its shape as it approaches. Neighbouring bins and successive slices are smoothed and slope-limited.
- **Bass:** slowly swells the sun and its halo, alongside the spectrum-driven mountain heights.
- **Mids:** send a gentle glow up the elevation contours, brighten wet-floor reflections and deepen low haze, with extra sensitivity for quiet melodies.
- **Treble:** lights fine ripples on the valley floor; hats briefly light isolated glints on high crests. Audio never animates existing rock geometry.
- **Kick:** launches a thin expanding survey-light ring across the ground. It is rate-limited and never flashes the entire scene.
- **Snare:** adds a soft, slowly smoothed glow behind the horizon, rate-limited to one new event per 450 ms.
- **Level:** changes the speed of the geological drift. Silence retains gently moving dunes, stars, haze, and a steady sun.

Colours follow the album theme. Very dark palettes are lifted enough to retain visible contours, while neutral palettes remain neutral. The camera adjusts its field of view and valley width for wide, standard, and portrait tiles.

## Rendering and accessibility

WebGL2 draws a 256 × 128 uniformly spaced indexed heightfield with smooth normals, domain-warped broad ridges, distance-faded per-pixel rock relief, strata, gully shading, sun-facing rim light and reflective low ground. Every fifth elevation contour is heavier; derivative-limited minor lines and slope-masked survey lines avoid steep-face clutter. Distance haze, a gradient sun, layered sky, HDR bloom, tone mapping, vignette, and subtle grain complete the scene. A small float history texture uses explicit interpolation and does not require float texture filtering. Audio buffers and geometry are allocated once. The graphics governor reduces internal resolution on slower devices; internal height is capped at 1440 pixels.

Reduced motion slows geological drift, camera movement, and history advance, removes kick rings and hat glints, and reduces the snare glow. There are no full-screen flashes. No settings, external assets, permissions, network calls, or album-art access are required.

When WebGL2 is unavailable, Canvas 2D draws 64 opaque layered ridges with a sunset glow. Its noise and history use the same world coordinates and travel clock as WebGL2. Context restoration rebuilds GPU resources from retained history.

Version 2.0.0 replaced the original 14-line projection; 2.0.1 fixes terrain coherence and adds geological materials; 2.0.2 keeps the picture sharp in long sessions (distance travelled stays in doubles and only wrapped phases reach the shaders) and recovers after a graphics reset. Copy-in rendering utilities are marked with `KIT:` blocks from `docs/viz-kit/kit.js`.
