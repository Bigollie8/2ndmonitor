# Colonnade

A slow passage through an invented vaulted hall. Twenty-flute stone columns carry rising spectrum inlays; ribbed vaults, caged lanterns, and soft clerestory beams recede into coloured haze. A polished stone floor reflects the architecture and carries a fine waveform down its centre.

The hall is original procedural geometry: four rows of columns, stepped plinths, flared capitals, moulded pointed arches, crossed vault ribs, ceiling webbing, blind wall arcades and six-sided lantern cages. Staggered masonry joints, window-light pools and floor contact shading ground the architecture. Fourteen repeating bays are placed with GPU instancing. WebGL2 renders a half-resolution planar reflection, then the lit hall, soft crossed-plane light shafts and dust, followed by HDR bloom, filmic tone mapping, vignette and grain. No models, textures, fonts, imports or network assets are loaded.

- Spectrum controls each column's inlay height, with fast attack and slower release. Constant-width light ribbons follow the shaft taper inside dark metal channels. Saturated, luminance-separated band colours stay distinct even with near-grey themes. Bands remain attached to their bays as the hall advances.
- Bass swells the distant coloured haze, widens and brightens the floor channel and gently changes the field of view.
- Mids strengthen window light and shafts; treble brings out suspended dust.
- Kicks launch accent-coloured light sweeps with crisp fronts and short tails along the floor and column bases, picking out the floor inlay. Each snare starts a 0.35-second head-and-tail trace across the nearest vault ribs, alternating direction; hats step through lantern cores.
- Overall level controls walking speed and local lantern light. The waveform offsets the floor channel.

All colours derive from the album theme, with luminance floors for dark palettes. Silence retains low inlays, lantern embers, soft shafts and a very slow walk. Wide tiles expose the side aisles; portrait tiles raise the gaze toward the vault.

Reduced motion removes camera drift and field-of-view breathing, freezes dust drift, stretches vault traces to 1.2 seconds with lower intensity, greatly slows the walk and kick sweeps, and reduces sweep brightness. There is no camera shake or whole-frame flash. No settings or permissions are required.

A Canvas 2D fallback preserves the receding columns, side walls and arches, pointed ribs, alternating accent/accent2 spectrum strips, lanterns, reflections, floor channel and kick sweeps. Shared audio and motion state uses elapsed seconds. Zero-size frames and null track/playback are supported. WebGL context restoration rebuilds GPU resources; failed setup uses an overlay 2D canvas.

The scene caps internal rendering at 1200 lines. The nearest three bays use 160-segment fluted inner columns; distant bays and all reflections use a simpler mesh. A GPU-time governor reduces resolution, MSAA (4/2/0 samples), detailed bay count and dust on slower devices. There are at most 2,400 dust particles, reduced to 700 for small tiles or lower quality. main.js embeds the needed marked viz-kit blocks and is under 80 KB.
