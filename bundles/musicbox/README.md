# musicbox

A brass music-box movement, seen up close, that plays the song you are listening to. A drum turns under a steel comb with 64 teeth, one for each slice of the spectrum. When a slice jumps, a pin rises out of the drum right under its tooth, plucks it, and rides down the front of the drum. What you see on the brass is a record of the last five seconds of music, bass on the left and treble on the right.

The whole mechanism is real 3D geometry built in code: comb, drum, meshing gears, winding key, air-brake governor, screws, bedplate and table, with shadows, studio reflections and a shallow depth of field.

## What reacts to what

| you hear | you see |
|---|---|
| the spectrum | heat runs up each tooth from its tip as its slice gets louder; a sudden jump writes a pin and sets the tooth ringing. A long note is plucked again and again |
| bass | the long teeth on the left swing slowly and wide, and light pools on the bedplate below them |
| treble | the short teeth on the right quiver quickly |
| kick | the bass teeth are thrown and flare, the light lifts, a puff of dust leaves the bedplate |
| snare | a streak of light runs across the comb and the newest pins flare |
| hat | the last eight teeth tick and pins glint all over the drum |
| overall level | the governor fan spins faster and the lamps get stronger |
| waveform | the string of soft lights in the background takes its shape, eased so it sways |
| silence | the drum keeps turning and the box plays a slow, sparse lullaby of its own |

The drum always turns at the same speed (once in 13 seconds), so distances on it are true to time. Focus drifts gently toward the busiest part of the comb.

Glow, pins and room lights use the album colours (`theme`); the brass and steel are metals tinted by them. A grey album turns the brass to nickel silver. With reduced motion on, teeth lean and settle instead of ringing, the lamps only swell slowly, the snare streak, the dust and the camera drift are gone, the governor barely turns, and every glow fades in and out over about a second. The drum and its record keep going.

## Notes

- Needs WebGL2 for the full picture. Without it, the same comb and drum are drawn flat with Canvas 2D from the same state.
- The camera turns with the tile's shape: front-on in a wide strip, three-quarter at 16:9, diagonal in a tall tile. Tiles under about 420 px wide use 32 teeth.
- Lowers its own internal resolution and anti-aliasing if the graphics card falls behind.
- The marked `KIT:` blocks in `main.js` come from `docs/viz-kit/kit.js`; the additions in the post block are marked "musicbox".

No permissions, no network.
