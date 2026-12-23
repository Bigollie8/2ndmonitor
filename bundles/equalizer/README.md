# Equalizer

The control surface of a studio graphic equaliser that plays itself: a brushed
metal desk with twenty channels, bass on the left to treble on the right. Each
channel has a ladder of 24 domed LEDs and a motorised fader beside it. The LEDs
climb and fall with the music, and the fader cap rides the band's peak: a hit
throws it up, it hangs for a moment, then glides home. Everything is real
geometry, lit by an overhead softbox and by the LEDs themselves.

## What moves to what

| you hear | you see |
|---|---|
| each of 20 bands | its LED ladder (instant attack, slow release) |
| the band's recent peak | the peak LED, and the fader cap beside it |
| the band's average over a second or so | its trim knob and ring (16:9 and tall tiles) |
| bass | the BASS knob, and stronger light at the bass end of the metal |
| mids | how far the LED light spreads across the metal |
| treble | the TREBLE knob |
| overall level | the master fader, the power LED, the exposure |
| kick | the lit LEDs over-drive for about a tenth of a second |
| snare | the peak LEDs and the lines on the fader caps flash white |
| hi-hat | the unlit top LEDs of the treble channels shimmer |

In silence every LED glows faintly, the caps park and the power LED breathes.
After five seconds the faders run a slow self-test wave, repeated every twelve.
With reduced motion the camera stays still, the wave is skipped and the kick
and snare flashes are softened.

The number of lit LEDs, the peak hold and the peak fall are exactly those of
version 1. The scale beside the first channel is 0 to 100 percent of the band's
0..1 magnitude, not calibrated dB. The frequencies printed under the channels
are the centres of the bands each one shows.

The layout follows the tile: the master section sits on the right on wide
strips, trim knobs appear at 16:9, and tall tiles get both. LED colours run
from the theme's accent (bottom) to accent2 (top). WebGL2, with a Canvas 2D
version for machines without it. No settings, no permissions.

Note: this is a *visual* equalizer (a display). It does not modify the audio.
The app only reads the system's sound to draw with; the faders and knobs show
what is playing and change nothing you hear.
