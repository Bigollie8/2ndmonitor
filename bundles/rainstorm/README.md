# rainstorm

You are standing low on a flooded plain under a storm. Heavy clouds roll overhead, rain falls in three depths, and rings spread in the water that mirrors it all: a line of power poles, a bare tree, and a farmhouse with a light still on. On a hard kick a forked bolt comes down, lights the clouds from inside and flashes in the water. It is real 3D in WebGL2: ray-marched clouds, modelled scenery, a mirrored water surface, bloom and film tone mapping.

## What reacts to what

| you hear | you see |
|---|---|
| overall level | how hard it rains, from a light fall to a downpour, and how bright the horizon is |
| treble | the fine far drizzle and the mist lying on the water |
| mids | the wind: how far the rain slants, how fast the low cloud moves, how much the tree sways |
| bass | slow sheet lightning deep inside the clouds |
| kick | a pulse of light inside the clouds, mirrored in the water, and brighter, steeper rings; only a hard kick (above 0.75) brings a forked bolt down to the ground, with a fading thunder glow |
| snare | a gust front that sweeps across, thickening and bending the rain |
| hats | livelier splashes and glints on the nearest rain |
| silence | light rain, slow clouds, and a faint flicker far away now and then |

Every near drop lands exactly where its ring and splash appear. Colours come from the album cover: horizon and rain from `theme.accent2`, lightning, rings and the lit windows from `theme.accent`.

## Notes

- Bolts are at least 0.7 s apart. Softer kicks never strike the ground, they only light the clouds. The channel re-strikes quickly, so the bundle carries the `flashing` tag. With reduced motion on there is no re-strike flicker, gust or camera sway: each strike is one soft glow, at most every 2.6 s.
- Needs WebGL2 for the full picture. Without it, a simpler Canvas 2D version of the same storm is drawn.
- Runs for hours without a visible seam: every clock wraps on a whole number of its own cycles.
- Lowers its own resolution, cloud steps and drop counts if the graphics card falls behind.

No permissions, no network.
