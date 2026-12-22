# Aircraft HUD

A fictional head-up display, flown by the music. Glowing symbology floats on a pane of glass; behind it a volumetric cloud deck rolls past under a dusk sky, and a 3D lead aircraft flies ahead for the target box to track. Drawn with WebGL2. Every line and letter is an anti-aliased stroke, including a stroke font built in code, so it stays sharp from a small tile to 4K.

The instrumentation is entirely invented. It is a visualizer, not a flight instrument, and the aircraft is not a real type.

## What reacts to what

| you hear | you see |
|---|---|
| bass | altitude: `8000 + bass x 4000`. The ALT tape scrolls, the clouds sink away as you climb. AUX shows `bass x 100` |
| treble | airspeed: `280 + treble x 200`. The KTS tape scrolls, clouds and ice crystals stream faster |
| mids | pitch: the ladder and the horizon outside rise and fall together |
| bass against treble | bank: bass-heavy passages lean one way, bright ones the other |
| kick | the lock box snaps shut around the lead aircraft and its burners surge (AB column) |
| snare | the ladder brightens and lightning glows inside the clouds |
| hats | the mode lamps step (NAV, VIS, ARM) and the compass pointer twitches |
| level | the G column, the brightness of the display and the glow on the horizon |
| spectrum | the 32 SPEC.LOCK bars, linear and unsmoothed, with peak-hold ticks; also the round scope in wide tiles |
| waveform | the trace under the flight marker |
| silence | level cruise: clouds, stars and lead aircraft keep moving, the instruments rest |

The song title appears as the waypoint (WPT) with the time left as ETE.

## Accuracy

ALT, KTS, AUX and the spectrum bars show the true value of the current frame; ALT and KTS are rounded down to a whole number, as in version 1. The scrolling scales behind the numbers follow within a fraction of a second. `bass`, `mid` and `treble` are derived from `viz.bins(32)` with the same boundaries as before, so the read-outs match version 1.

## Notes

- Colours come from the album cover: symbology in `accent`, lock and peaks in `accent2`, sky and clouds in darkened shades of both.
- Lightning is held to fewer than three flashes a second, however fast the snare, and only glows inside part of the cloud deck.
- Reduced motion limits the bank to 8 degrees, halves the speed, and removes the lightning, the burner kick and the closing brackets.
- Lowers its own resolution and cloud detail if the graphics card falls behind.
- Without WebGL2 the same instruments are drawn with Canvas 2D over a painted sky.
- The `KIT:` blocks in `main.js` come from `docs/viz-kit/kit.js`.

No permissions, no network, no settings.
