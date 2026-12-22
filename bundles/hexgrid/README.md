# Hex grid

A honeycomb of deep glass chambers filled with luminous liquid. Frequency still runs outward from the bass at the centre to the treble at the edge, with alternating album colours. A gently tilting perspective camera reveals the inner walls, polished lips, liquid menisci and flowing caustics. The spectrum raises the liquid itself, so the music changes the depth of the scene as well as its light.

## Music

| Input | Response |
| --- | --- |
| Spectrum | Liquid height and emission by hexagonal ring, with fast attack, soft release and slightly different response times between cells |
| Bass | Extra fill near the centre, convex liquid domes above the rim on heavy bass, and a small camera breath |
| Kick | Up to three expanding light rings, travelling at nine rings per second |
| Mids | Liquid ripples and a subtle blend of the two theme colours |
| Snare | Light bleeding through the chamber walls |
| Treble | Localised glints along the outer chamber rims |
| Hats | Bubbles of light with soft halos in selected cells |
| Overall level | A gentle exposure lift |
| Silence | Drifting embers lighting the lower walls, gentle camera drift, and a faint ring every seven seconds at three rings per second |

The full renderer uses WebGL2 with analytic intersections against six prism walls and a convex liquid surface. Two bounded Newton refinements locate the curved surface; there is no ray marching or downloaded geometry. Saturated bodies surround hot luminous cores, with thin menisci and a moving specular reflection from a slow key light. Each well has its own rotated ripple pattern, which fades out at small sizes. Adjacent wells cast their own coloured light through the walls and onto the polished rims. Screen-space coverage smooths both the lip and the liquid boundary. HDR bloom, filmic tone mapping, a restrained vignette and fine grain finish the image. Dark colours are lifted while preserving their hue; grey palettes remain grey.

The endless lattice fills wide dashboard strips, landscape screens and portrait tiles. Cell spacing is based on the shorter side, with a minimum cell radius of 10 CSS pixels. Visible rings span the spectrum so treble remains visible in a wide strip.

Reduced motion fixes the camera, removes travelling kick rings and hat bubbles, and slows the spectrum and material movement. The manifest marks the normal mode as flashing. Rendering resolution adapts to GPU load and is capped at 1440 internal lines. Context restoration rebuilds GPU resources. A Canvas 2D fallback draws layered wells and inset light surfaces using the same time-based envelopes.

Version 2.0.1. No settings, permissions, network requests or external assets. The marked KIT blocks are copied from `docs/viz-kit/kit.js`.
