# Shader Lab

A Shadertoy-compatible GLSL host with twelve original scenes, seven of them
ray-traced or ray-marched 3D. Click for the next scene; the left third of the
tile goes back. The choice is remembered.

| # | Scene | What the music does |
|---|---|---|
| 1 | Spectrum Tunnel | Each block is one frequency (bass underfoot, treble overhead). Sound pushes blocks out beside you and rolls away down the tunnel; kicks send a ring of light after it, hats and snares flash the lamps, loudness sets the flying speed |
| 2 | Waveform Ribbon | Satin ribbons follow the waveform; bands light their edges, hats throw sparks |
| 3 | Bass Bloom | Nine glass lamps over water, one band each; bass lifts them, kicks swell them and ripple the pool |
| 4 | Kaleido Pulse | Panes light by band, lines follow bass, mids and treble, kicks spread outward |
| 5 | Plasma Drift | Bass folds the liquid, treble draws contour lines, kicks press a travelling dent |
| 6 | Starburst EQ | 72 bars around a sun: the mirrored spectrum. Bass and kicks feed the sun |
| 7 | Liquid Bars | The spectrum as columns of thick liquid that melt together |
| 8 | Night City | Towers rise and windows light by band; mids light the traffic, snares the masts |
| 9 | Gyroid | Bass thickens the cave walls, treble lights the seams, kicks run ahead |
| 10 | Glass Knot | The tube swells along its length with the spectrum and bends the lights behind it |
| 11 | Cloud Sea | Storm light wakes inside the cloud on kicks; mids brighten the moon |
| 12 | Lattice | Every crystal listens to one band; kicks send a shell of light through the structure |

All colours come from the album theme. In silence every scene keeps drifting,
dimly. With reduced motion everything moves at 40 percent speed and flashes are
softened.

## Writing a shader for it

Append `{ name, src }` to `SHADERS` in `main.js`. `src` implements
`void mainImage(out vec4 fragColor, in vec2 fragCoord)` with the standard
uniforms (`iResolution`, `iTime`, `iTimeDelta`, `iFrame`, `iMouse`, `iDate`,
`iSampleRate`) and `iChannel0`, the classic **512x2 audio texture**: row 0 is the
FFT (64 log-spaced bins, smoothly interpolated), row 1 the raw waveform. It is
drawn exactly as written, with no added effects.

Optional extras, declared for every shader: `iAccent`, `iAccent2`, `iPalette[5]`,
`iBass`, `iMid`, `iTreble`, `iLevel`, `iKick`, `iSnare`, `iHat`, `iReduced`.

Add a `look` (bloom, exposure, vignette, edges) to output linear HDR light and
get the shared finishing pass, and start `src` with `LIB` for the built-ins'
toolbox: a spectrum history of the last 8 seconds, noise, kick times and theme
colours. A shader that does not compile is named on screen and skipped.

Drawing is capped at 1920x1080 pixels of work and scaled up beyond that; a
governor lowers it further on slow graphics cards.

**Licence note:** Shadertoy's site default is CC BY-NC-SA. Every shader bundled
here is original to this project. If you port one, check its licence first.
