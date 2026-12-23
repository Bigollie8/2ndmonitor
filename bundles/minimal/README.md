# Minimal Dots

Three orbs floating over still black water, one each for bass, mid and treble.
Still the quietest piece in the catalogue: nothing on stage but the three of
them, their reflections and the rings they leave in the water.

| orb | material | what drives it |
|---|---|---|
| left, BASS | liquid metal | bins 0-2 of 16: size, a slow wobble and a sag. A kick makes it dip and spring back |
| middle, MID | glass with a light inside | bins 6-8: size and the brightness of the core. A snare flares it |
| right, TREBLE | lit pearl | bins 13-15: size and glow. The top of the spectrum ripples its surface |

- Kick, snare and hat each drop one ring into the water under their own orb.
- Overall level lifts all three slightly and brings up the light on the wall.
- In silence they settle to their smallest size and breathe slowly.

Colours come from the album theme: bass is the accent, mid the second accent,
treble a pale tint of the accent.

WebGL2: one full-screen shader that ray-traces the orbs and the water
analytically (no meshes, no ray-marching), with bloom and tone mapping from the
viz kit. On portrait tiles the row becomes a diagonal running into the
distance. Labels hide on tiles under 180 px tall. Without WebGL2 a painted
Canvas 2D version of the same scene is drawn. No permissions, network or
settings.

In a row the three captions share a dark strip along the bottom that the water
fades out above, so no reflection runs behind them. On portrait tiles each one
stands beside its orb.
