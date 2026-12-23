# murmuration

Up to 32,000 starlings over a marsh at dusk, moving as one creature that listens. The flock is a real simulation on the graphics card: every bird has its own position, velocity and wing beat, and flies in a folded sheet that turns, doubles back and heals. Below it lie still water, reed beds and bare trees; behind it, drifting cloud and a low sun that throws the flock's shade through the haze.

## What reacts to what

| you hear | you see |
|---|---|
| overall level | how many birds are in the air (about a quarter in silence, all of them when it is loud), and the glow along the horizon |
| bass | the flock pulls together into dense dark knots; when the bass leaves it loosens into a veil |
| kick | a hole is torn in the flock and a dark turning wave ripples out from it |
| snare | the whole shape folds over and rolls |
| mids | the wind: reeds and branches sway, clouds hurry, the flock's ribbons twist |
| treble | the flock's edges fray, and the first stars brighten |
| hats | a scatter of wings catches the sun, and a ring spreads on the water |
| spectrum | the thickness of the flock along its length, bass at one end and treble at the other |
| waveform | the shiver in the water's reflection |
| silence | a smaller, unhurried flock drifts across the sky while the rest sit in the reeds and trees |

The sky, sun and water take their colours from the album cover; their brightness is fixed so the birds always stand out, even with dark or grey covers. On tall tiles the flock stands up into a column. With reduced motion on, everything flies slowly and the kick holes and snare folds are removed.

## Notes

- Needs WebGL2 for the full picture. Without it, a flock of 700 flies the same path in a simpler Canvas 2D scene.
- Lowers its internal resolution, anti-aliasing and number of birds if the graphics card falls behind.
- Blocks between `KIT:` markers in `main.js` are pasted from `docs/viz-kit/kit.js`.

No permissions, no network.
