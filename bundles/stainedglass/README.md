# Stained glass — Lumen chamber

A fixed leaded window becomes a luminous triptych in a dark stone chamber. Its pointed arches frame 26 true Voronoi panes, jewel borders and eight-petalled crown tracery. Rippled glass, rounded lead edges, recessed windows, fluted stone columns, worn floor flags and slowly drifting dust give the light somewhere to live. Portrait tiles show a single lancet; wide strips spread the three windows across the room.

The window never changes. Only the light does.

| Sound | Response |
|---|---|
| Eight spectrum bands | Floor-subtracted energy is compared with each band's slow average, so rising notes light different panes even inside a loud mix. Treble panes release faster. |
| Kick | Every kick lands softly in the central shafts and floor pool; one brighter local front at a time travels across the windows and their projected light. |
| Bass | Coloured shafts grow denser and the floor light strengthens. |
| Mids | Cloud shadows move faster and deepen behind the glass. |
| Snare | A restrained highlight catches the rounded lead edges. |
| Treble and hats | Glass bubbles and drifting dust catch tiny glints. |
| Overall level | Coloured bounce light fills the stone interior. |
| Silence | A dim jewel window, faint shafts and slow dust remain alive. |

All glass colours follow the album theme, including all five palette entries. Very dark colours are lifted and near-grey palettes receive a subtle warm/cool separation. No album image, network, permissions or settings are needed.

WebGL2 renders an analytic 3D room with a cached pane-distance atlas, a separate half-resolution volumetric pass, soft bloom, tone mapping, vignette and fine grain. A GPU governor reduces resolution and shaft samples when needed; internal height is capped at 1080 pixels. Resources rebuild after context restoration. The Canvas 2D fallback uses exact clipped polygon panes with gradients, arch framing and translucent light wedges.

The rose's petals and gaps are separate leaded pieces shared by the direct glass and its projected light. Thick saturated edges surround brighter rippled pane centres. Floor light uses a thirty-two-tap disk penumbra that softens with distance, with a subdued broken reflection. Wide layouts change window spacing without changing glass proportions; dust scales with output resolution.

Reduced motion slows the viewpoint and clouds, lengthens band smoothing, suppresses transient glints and replaces the kick front with a faint slow swell. No large-area rapid flashes are used.

The marked `KIT:` blocks are copied from `docs/viz-kit/kit.js`. Everything else is generated inside this single bundle, with no runtime assets or imports.
