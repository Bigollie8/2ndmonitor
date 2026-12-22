# Beatgrid

A kinetic wall of bevelled metal tiles. Each tile is a real rounded slab with a
horizontal hinge, recessed socket, dark satin front, and a fluted glass lamp on
the reverse. Its coloured light spills onto neighbouring sockets and bevels.
A nearly frontal camera centres the projected wall and reveals the
flips and the extruded frame. HDR bloom, filmic tone mapping, restrained grain,
and a vignette finish the scene.

## Musical structure

With a playing track and a valid host-provided `f.sync` beat grid:

- Beats trigger seven deterministic pattern families: scatter, columns, rows,
  diamonds, interleaved checks, diagonal stripes, and spectrum columns.
- Tiles anticipate a known beat by 160 ms, including a directional delay of up
  to 90 ms, and flip on a damped spring. They return to metal as their light fades.
  Every beat
  fires once, including when its anticipation and boundary fall on separate frames.
- Bar lines light the physical rails and sweep a narrow reflection across the wall.
- Sections change the pattern family and roll a new palette across the tiles;
  mastered section loudness controls their exposure.
- The bottom ruler counts the actual beats within the current bar, with a moving
  phase marker. It does not assume four beats per bar.
- The status remains `● synced · 120 bpm` (using the actual section tempo).

Without a usable grid, the label is `○ live`. A kick above 0.5 triggers a pattern
once per onset; a snare above 0.6 lights the rails. Live choreography begins with
structured columns, changes family every four kicks, and fills more of the wall
on hard kicks. There is one live pulse pip, not an invented bar count.
Because a live kick cannot be anticipated, its pattern crosses the wall in at most
36 ms instead of 90 ms.
In both modes, sustained spectrum columns light and open tiles in quiet passages
and whenever no beats arrive. In loud passages with beats, only the beat pattern
opens tiles: the spectrum steps back to a dim socket glow that dips on each beat,
and each pattern stays dimly open until the next one replaces it. Each column reads the peak in its frequency range so a narrow melody
survives portrait layouts. Attack/release envelopes and hysteresis keep this calm.
Bass colours the socket glow and reflected backdrop, mids articulate the
faces, and treble and hats brighten bevels. Overall level and section loudness
control emission, so quiet
music and drops look different. Silence leaves a calm, slowly rippling metal wall.

## Rendering and resilience

- WebGL2, instanced geometry, at most 240 tiles. No imported models, assets,
  network, permissions, or settings. All colours derive from the theme; dark
  colours receive extra low-level emission to remain visible. A cosine palette
  blend avoids a hard wrap seam; peak lamps retain their hue and optical detail.
- The grid and camera adapt to wide strips, 16:9, portrait, and small tiles.
- The Canvas 2D fallback shares the same beat engine, spring motion, and clock.
- Reduced motion replaces flips with a small tilt and slow light fades, holds
  the camera, disables the blade sweep, and limits frame illumination.
- Seeking, changing tracks, or resuming synchronisation silently relocates the
  beat cursor instead of replaying skipped events. Only jumps above one second
  count as seeks, and existing light decays instead of snapping dark. Smaller
  backward corrections preserve fired-event cursors to prevent duplicate hits.
  Empty sync arrays, null
  track/playback, zero sizes, and restored WebGL contexts are handled. Recovery
  reacquires extensions and discards stale GPU timer queries before rebuilding.
- Adaptive render resolution and MSAA protect slower GPUs; internal height is
  capped at 1440 pixels. Frame-rate-independent envelopes and spring substeps
  remain stable at 15–144 fps.

Version 2.0.2. `sync: true`, `hidpi: true`, `tags: ["flashing"]`. The artwork flag
is deliberately absent because this instrument uses the theme rather than the
cover bitmap. The marked KIT blocks are copied from `docs/viz-kit/kit.js`.
