# lasers

A concert hall full of haze, seen from the back of the crowd. Two banks of six lasers stand low at the left and right of the stage. Each beam is a shaft of light with smoke curling through it, passes in front of the truss or over your head, and lands as a moving dot on the walls and roof. It is drawn in real 3D with WebGL2: a box truss, hung speakers, scanner heads, a booth with a performer, and a crowd of several hundred figures, all lit only by the rig.

## What reacts to what

| you hear | you see |
|---|---|
| the spectrum | twelve bands, one a beam: the low six on the left bank, the high six on the right. A loud band makes its beam brighter and thicker and splits it into three. The booth front shows the same twelve bands |
| mids | how fast both fans sweep |
| kick | both fans are thrown inward across each other and swing back, the landing spots flare and the crowd jumps |
| snare | a rippling sheet of light opens over the crowd; its edge follows the waveform |
| hats | eight scanners on the truss fire at new angles |
| bass | fog on the stage, wash lights, the light strip along the stage and the speaker cones |
| treble | sparkle inside the beams and in the landing spots |
| overall level | hands go up in the crowd, and the view moves a little closer. In quiet passages some people hold up phones instead |
| silence | dim fans sweep slowly through drifting smoke over a waiting crowd |

Every sixteen kicks the rig moves on to another way of phasing and tilting its fans.

The left bank takes `theme.accent` and the right `theme.accent2`, pushed to laser strength; a near-grey cover gives white lasers with a slight tint. With reduced motion on, kicks no longer throw the fans or move the crowd, the camera holds still, and scanners and sheet fade instead of flashing.

## Notes

- Tagged `flashing`: the beams and landing spots brighten on every kick.
- Without WebGL2, a simpler version of the same rig is drawn with Canvas 2D.
- Lowers its internal resolution, anti-aliasing and crowd size if the graphics card falls behind.
- The marked `KIT:` blocks in `main.js` are pasted from `docs/viz-kit/kit.js`.

No permissions, no network.
