# Split Mirror

An infinity mirror. Eighty bevelled glass blades grow up and down from a seam
of light. Behind them the same blades repeat into the distance between frames
of light, each copy showing the music 90 ms earlier than the one in front, so
every beat visibly travels away from you.

## What reacts to what

| you hear | you see |
|---|---|
| spectrum (80 bands, bass at the left) | length of the front blades, equal up and down |
| the last 0.8 s of the spectrum | the nine echo rows, and pools of light sliding along floor and ceiling |
| bass | the seam gets thicker and brighter; the mirrors move up to 15% further apart |
| mids | brightness of the light frames, the blade bodies and the reflections in the walls |
| treble | bevels and tips of the blades, sparkle of the diodes, dust |
| kick | a pulse of light that leaves the front row and runs down the corridor |
| snare | a flare along the seam and a glint on the metal surround |
| hats | glints on the tips of the treble blades |
| overall level | how far down the corridor you can see |
| waveform | a slight bend in the front seam |

In silence a slow swell walks along short blades, and its echoes follow it.

## Notes

- WebGL2 (`hidpi`), with a Canvas 2D fallback that shares the same audio state
  and history. No permissions, no network, no settings.
- The camera is a "window": the front opening always fills the tile exactly and
  only the depth behind it moves, so nothing is cropped at any shape. Tall or
  narrow tiles pair the bands into 40 wider blades; very small ones drop the
  reflections, the dust and some rows.
- Colours: `accent` for the front blades and seam, moving to `accent2` with
  depth; the light frames are `accent2`. Dim covers are lifted so they glow.
- Reduced motion: half-speed drift, slower and fainter kick pulses, softened
  snare and hat flashes.
