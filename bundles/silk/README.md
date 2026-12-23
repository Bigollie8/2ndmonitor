# Silk

One continuous ribbon of woven satin traces a looping epicycloid through depth. It rolls to reveal its contrasting reverse, catches broad directional highlights, and narrows into a fading thread. A quiet passage draws delicate lace; a loud passage opens a wider, longer tangle of cloth.

The ribbon is real tessellated geometry: 896 segments along its length and 12 across its width, with a rebuilt parallel-transport frame, curvature-limited width, small folds, filtered warp and weft, and two-sided satin shading. A fixed analytic trail gives it a complete silhouette immediately and bounded memory for long sessions. All movement and audio envelopes use elapsed time.

## Musical response

- Bass and the low spectrum expand the main loop.
- Treble and the upper spectrum enlarge the smaller loops.
- Mids turn the fabric and deepen its folds.
- Kicks swell the ribbon and launch independent highlights that travel head to tail in 0.8 seconds, including when successive beats overlap.
- Snares ripple the edges; the waveform adds fine flutter.
- Hats select small, bounded glints on the lit weave; silence has none.
- Overall level controls travel speed, width, and visible trail length.

The album theme supplies both faces, highlights, and background. Very dark colours are lifted, and nearly identical colours receive a lighter reverse so the fold still reads. Perspective, depth testing, stronger shading of distant layers, slight grazing translucency, and a soft ghost on a far plane give the folds depth. MSAA, derivative-smoothed edges, bloom, filmic tone mapping, vignette, and faint grain complete the image. The camera fits wide strips and tall tiles, with additional room reserved for extreme audio levels. Loud music lengthens the trail from 7.4 to 20 radians; wide tiles receive additional horizontal spread.

## Rendering and accessibility

WebGL2 is preferred. The Canvas 2D fallback draws the same tapered geometry with a two-colour fill and a fine highlight. Silence keeps a calm, complete ribbon moving. Reduced motion slows travel and roll, attenuates flutter and kick light, and removes snare ripples. There are no broad flashes, external assets, permissions, or settings keys.

Internal rendering is capped at 1200 pixels high; a GPU timing governor lowers resolution and MSAA when needed, retaining two samples where supported. Buffers are preallocated, including the bidirectionally smoothed curvature limits. Context restoration rebuilds GPU resources, and initialization failure uses the fallback.
