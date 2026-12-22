# Valves

An original, procedurally modelled valve amplifier in a midnight studio. Four power valves and four smaller preamp valves reveal hairpin heaters, ribbed anodes, mica supports, lead wires and getter rings through smoothly lathed glass. A machined chassis carries laminated transformers, filter cans, knurled controls, twin needle meters and a tuning eye.

Chrome reflects sharp studio lights against dark metal. An emissive-only half-resolution pass mirrors both rows of valves about the polished deck. Eight local lights illuminate nearby parts with distance and surface-normal falloff. Layered plasma, glass reflections, soft illuminated dust, HDR bloom, tone mapping, vignette and grain complete the scene. Geometry and lettering textures are built locally at startup; there are no external assets or imports.

## Music response

- Eight resampled spectrum bands control eight independent plasma heights. Removing part of the common spectral floor keeps peaks distinct during loud passages.
- Bass energizes the power valves; mids heat the preamps. Lower sustained emission reserves brightness for transients.
- Kicks flare the power-valve plasma, spread light onto nearby metal and swell the bloom halo once.
- Snares select one preamp at a time for a short, clearly localized pop.
- Treble glints travel up the glass; each hat chooses one valve for a brief travelling glint and brightens the pilot jewel.
- Level slowly warms the heaters and closes the tuning eye. The two spring-driven needles respond differently to bass and mids, with a shared kick impulse.
- The waveform gives the heaters a tiny sideways quiver.

Silence leaves hot-centred ember filaments with a slow ten-second breathing cycle, slightly offset between valves. Pausing lets the amplifier cool. Album colours determine the heaters, plasma and light; dark colours are lifted while retaining their hue. The meters are expressive scene details, not calibrated instruments. There are no settings keys.

## Rendering and accessibility

WebGL2 uses four-sample antialiasing, a four-level bloom chain and a half-resolution reflection target. Internal rendering is capped at 1440 lines and governed by GPU time. Wide tiles show the full fascia with margin; portrait tiles move closer and look down the valve row, allowing a transformer to crop at the edge.

Reduced motion freezes camera and dust travel, removes waveform quiver, travelling glints and snare pops, and smooths and greatly reduces kick lighting. The slow ember breathing remains. No camera shake or large-area strobing.

The Canvas fallback is a layered front elevation sharing the same time-based envelopes, individual spectral heights, snare responses, standby breathing and independent needles. Zero size, null metadata, resizing and WebGL context restoration are handled.
