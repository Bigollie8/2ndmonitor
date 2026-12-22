# Fountain

Twelve illuminated water jets perform over a dark reflecting pool. Every jet follows its own frequency band: stronger notes launch the water faster and higher, while droplets already in flight finish their ballistic arcs. The nozzles sit on a shallow arc, surrounded by expanding ripples, low mist, and softly distorted reflections.

The WebGL2 renderer uses 24,000 seeded GPU droplets, a four-second launch-energy history shared by the spray and flowing stream cores, procedural lathed metal nozzles, and a layered HDR bloom and tone-mapping pass. Wide translucent spray sprites surround the fine streaks; independent launch and spread seeds let falling water form an umbrella. A stone lip contains the softened, rippled reflections. All colours follow the album theme, with luminance lifting for dark and near-grey covers.

- Spectrum: twelve launch speeds, with quadratic energy-to-height response.
- Bass: the pool ripples and underwater illumination.
- Mids: stream thickness and mist density.
- Treble: glints on individual droplets. Hats: angled side spritz from the four rightmost nozzles.
- Kick: a brief, low crown of spray at every nozzle and brighter surface ripples.
- Snare: an overlapping mist puff and splash crowns at three landing spots.
- Level and waveform: the shimmer along the basin's near edge.
- Silence: visible low bubbling jets, underwater lights breathing out of phase, drifting mist, and slow ripples.

The camera fits wide strips, landscape tiles, and portrait tiles. Reduced motion fixes the camera, slows water travel, shortens streaks, and removes onset-driven bursts. The render resolution is capped at 1920 pixels wide and 1440 high and adapts further when the GPU falls behind. Sprites scale with output resolution and retain a minimum render-pixel radius. Small tiles use fewer droplets. Top quality uses four-sample antialiasing; each animation phase wraps independently for long sessions.

A Canvas 2D fallback uses a fixed 900-droplet pool, analytic gravity, splash rebounds, cached soft glow columns, and gradient reflections. Its columns follow the water already in flight. Context restoration rebuilds GPU resources. No settings, permissions, external assets, or network access.
