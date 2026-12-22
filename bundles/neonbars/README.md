# Neon Bars

A physical spectrum of 56 glass tubes, mounted to dark metal rails above a polished floor. Light fills each tube from the bottom, with cool glass visible above it, held peak rings, engraved frequency marks, and reflected light falling into the foreground. Album colors run from accent2 at the electrodes to accent at the tops.

Version 2.0 replaces the original DOM bars with instanced WebGL2 geometry: revolved glass, gas columns, electrode sockets and mounting collars. A textured wall receives the spectrum's light, while a five-tap virtual reflection includes the gas, sockets and rail, spreading and fading into a slightly rough polished floor. HDR bloom, filmic tone mapping, restrained grain and vignette complete the scene. Everything is generated locally; no imports, models, network, permissions, album-art requests or settings are needed.

- Spectrum: the original `viz.bins(56)` ordering, bass on the left; 25 ms attack and 230 ms release. The 0.04 host noise floor fades out only at the bottom of the range. Peaks hold 600 ms, then fall in seconds rather than frames.
- Bass: floor illumination and bloom. Mids: the wall wash. Treble: plasma drift. Kicks: a limited gas/electrode surge. Snares: a 200 ms center-out gas chase timed independently of hit strength. Hats: two sparse tube flickers. Overall level: gentle exposure breathing.
- Silence: pilot gas, slow breathing and visible empty glass. Dark or nearly grey themes are lifted to maintain readable light without substituting another hue.
- Reduce motion: fixed camera and grain, no plasma travel, no onset flashes or chase, and gentler spectrum attack.
- Layout: tube length and camera fit adapt to strips, normal tiles and tall views. All 56 bins stay present.

The renderer uses reusable audio arrays and instanced meshes. It starts with four-sample antialiasing and caps internal resolution at 1200 lines; a GPU timing governor reduces both for slower machines. Context restoration rebuilds resources; missing WebGL2 or failed initialization selects a Canvas 2D fallback with matching audio envelopes, glass outlines, peak marks, glow and reflections. Zero-size surfaces and absent track/playback data are supported.

The manifest uses HiDPI canvas rendering and retains the flashing warning for listeners who avoid strong audio-driven brightness changes. There are no persisted settings to migrate.
