# ASCII terminal

A spectrum instrument behind curved phosphor glass. Music forms luminous columns of ` .:-=+*#%@`, with white peak holds, a fine calibration raster, a waveform trace, and live terminal readouts. A restrained bezel, scanlines, glass reflection, bloom and short phosphor trails give the text depth.

- Spectrum bins control the character columns, with 25 ms attack and 180 ms release. Wide grids interpolate the host's 64 log-spaced bins; peak caps hold for 480 ms before falling.
- Bass strengthens two scales of phosphor glow; mids brighten the character bodies and select a denser ramp above 0.45. Treble adds flickering apostrophes, dots and stars above the high-frequency columns.
- Kicks invert the bottom character row, ring the `*BEL*` indicator and boost bloom by up to 25%, with a short glow concentrated in the lower field. Snares briefly offset three adjacent raster rows by one to three cells. Hats add bright apostrophes above the treble peaks.
- Overall level controls beam brightness and the output meter. The prompt reports the original, unsmoothed level and bass/mid/treble numbers. Narrow screens wrap these readings onto two lines.
- Track titles type onto the screen; playback position and duration appear when available. Latin accents are folded and up to 128 distinct non-ASCII glyphs are added to the atlas on track changes, using available system fonts; Canvas uses the same character mapping. Null metadata is supported.
- The scope uses three rows on tall-enough grids and one on short grids. Calibration lines mark 100, 75, 50, 25 and 0. No audio produces a visible slow dot/dash baseline ripple and an awaiting-audio message; after three seconds the prompt becomes `$ viz --idle`.

Colours derive from the album theme, with luminance floors for dark palettes. Reduced motion removes bell inversions and glow impulses, row offsets, treble and hat sparks, and the rolling scan band; it holds the cursor and baseline steady and slows spectrum transitions. The small bottom-row bell does not flash a large portion of the screen.

WebGL2 renders a runtime glyph atlas and a reusable cell buffer through six passes: text with short persistence, separable bloom at quarter and sixteenth resolution, and curved glass with hue-preserving tone mapping. Targets use RGBA16F when supported and RGBA8 otherwise. Falling afterimages inherit the column colour and never overlap a live glyph cell. Persistence is cleared on resize; decay includes a one-code-value floor correction to prevent permanent 8-bit ghosts. A GPU governor reduces internal resolution when needed, with a maximum internal height of 1440 pixels. Canvas 2D uses the same layout and audio state when WebGL2 is unavailable. Context restoration rebuilds GPU resources.

No settings, permissions, network access or external assets. Version 2.0.1.
