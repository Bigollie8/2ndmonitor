# Vinyl

A hi-fi turntable on a walnut shelf in a dim listening room. The record turns at
33 1/3, its grooves catch the lamp, and the last seconds of music stay etched in
the disc as light. The album cover is the label on the record and the sleeve on
the stand beside it. No permissions, no network, no settings.

## What reacts to what

| You hear | You see |
|---|---|
| waveform | sound cut into the record at the stylus as a glowing groove; it turns with the disc and winds outward, one ring per turn |
| bass | the light under the platter swells and washes over the deck |
| kick | that light punches, and a ring of it runs out across the plinth |
| mids | the highlight on the grooves widens and takes on the album's colours |
| treble | glints on the groove ridges |
| snare | the stylus lamp flashes and the headshell gives a tiny jolt |
| hi-hats | the strobe lamp picks out the dots on the platter's rim |
| spectrum | light rising between the wall slats (bass left, treble right), the meter in the display, and which grooves shine |
| overall level | the warmth of the lamp over the deck |

**Playback.** The arm follows the song's position, from the edge of the record to
the label. On pause it lifts, swings out and parks while the platter coasts to a
stop; on play it swings back in. With no playback information the record plays on
with the arm resting mid-side. In silence the record keeps turning in calm light.

**Tile shapes.** The camera is solved for each shape: sleeve beside the deck on
wide and 16:9 tiles, behind it on square and tall ones.

**Reduced motion.** Half-speed platter, no headshell jolt, no travelling rings,
softer flashes and a nearly still camera.

## How it is made

WebGL2, one file, no assets. Every model is built in code: lathed platter, feet,
counterweight and tower, a swept J-shaped arm tube, bevelled plinth and stand. The
grooves are shaded, not modelled (anisotropic highlights filtered by pixel size).
The lamp casts real soft shadows, and the record and shelf mirror what stands on
them. A timer lowers resolution and drops the mirrors on slow graphics cards.

The etched groove is a ring buffer of 16 turns x 512 slots, written at the
platter's own angle, so it is the same at any frame rate.

Without WebGL2 a top-down Canvas 2D deck is drawn from the same state.
