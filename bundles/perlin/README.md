# Perlin flow

A living engraving of luminous currents. Thousands of hair-fine tracers comb
through a true gradient-noise curl field, leaving mint, violet, or album-coloured
strands that gather into silky rivers and whirlpools. Sparse bright heads drift
above the drawing. A raking relief highlight, soft bloom, subtle grain, and dark
channels give the flat composition depth without turning it into a 3D scene.

## Music

| Sound | Response |
| --- | --- |
| Bass | Faster current and larger tracer heads |
| Kick | Separated, alternating whirlpools with a strong 300 ms turn, locally brighter strands and a 400 ms light decay |
| Mids | The scale and slow evolution of the underlying current |
| Snare | A bright combed gust whose strength holds until it crosses the tile |
| Treble | Fine turbulence and brighter foreground heads |
| Hats | A small shimmer on the heads |
| Level / bass | Fast 50 ms exposure and deposit response, independent of slower trail persistence |
| Spectrum | Five groups weight slowly drifting streams of the album palette |

Attack and release envelopes keep the drawing fluid. Silence retains a quiet,
moving print. Reduced motion caps speed, weakens vortices, slows the field,
and removes travelling gusts and hat flares. There are no screen-wide flashes.
Successive kicks alternate between distant locations along the long axis, so
neighbouring eddies reinforce instead of cancelling. Fresh eddies clear old
trails locally as newly curved strands appear. Loud passages retain dark
channels through local-average subtraction and restrained trail persistence.

## Rendering

- WebGL2 transform feedback simulates 32,000 tracers. Between 12,000 and 32,000
  fine, anti-aliased segments are drawn according to tile size and GPU load.
- Two-octave analytic gradient-noise curl, six transient vortices, midpoint
  advection, and time-based trail decay. Feature sizes use the shorter tile axis.
- Floating-point trail targets where supported, with an 8-bit fallback that
  clears residual trail values. A quarter-resolution glow pass and a relief /
  tone-mapping pass preserve detail and colour in loud sections.
- Up to 480 bright heads provide an immediate cue to direction and speed.
- Colours come from the theme and palette; dark colours are lifted for legibility.
- Internal resolution is capped at 1440 lines and a GPU-time governor reduces
  resolution and drawn tracer count when needed. Context restoration rebuilds
  GPU objects; resizing clears the accumulation and fades new trails in.
- The Canvas 2D fallback uses 500 connected tracers in a gradient-noise curl field,
  fixed 1/120-second integration steps, time-correct movement, and stepped fading.

No permissions, network, external assets, album-art request, or settings.
