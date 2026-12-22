# polyhedra

A dark-glass crystal sits inside a slow ring of several hundred small faceted solids: tetrahedra, cubes, octahedra, dodecahedra and icosahedra. The crystal is an icosahedron whose twenty faces each rise into a spike for their own slice of the spectrum, so it reshapes itself to the music. It is drawn in real 3D with WebGL2: lit, reflective facets, glowing edges, depth fog, bloom and a camera that fits itself to the tile.

## What reacts to what

| you hear | you see |
|---|---|
| the spectrum | each face of the crystal spikes for its own band; each orbiting solid swells and lights its edges for its own band, bass on the inner ring and treble on the outer |
| bass | the crystal breathes and its inner light swells |
| kick | the crystal punches outward and settles, flashes, and a shockwave travels out through the ring |
| mids | how fast the ring orbits and undulates |
| snare | the solids' edges flare and they tumble faster |
| treble and hats | the dust brightens and twinkles |
| overall level | the halo behind the crystal, and how far the camera leans in |
| silence | the crystal ripples slowly on its own and the ring keeps drifting |

Colours come from the album cover (`theme.accent`, `accent2` and the palette). With reduced motion on, the punch, the spin jolt and the fast shockwave are removed and flashes are slowed.

## Notes

- Needs WebGL2 for the full picture. Without it, the same crystal is drawn with Canvas 2D as shaded facets with a ring of diamonds.
- Lowers its own internal resolution, anti-aliasing and particle counts if the graphics card falls behind.
- This bundle is the worked example for `docs/viz-kit/`: the marked `KIT:` blocks in `main.js` are pasted from `docs/viz-kit/kit.js`.

No permissions, no network.
