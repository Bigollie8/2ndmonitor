# Waveform

A plasma waveform suspended inside a long glass discharge lamp. Turned metal
electrodes, ribbed ceramic insulators and wall brackets frame the signal. Its
light washes across a textured wall and leaves a soft reflection on the dark
shelf below. The glass has separate inner and outer surfaces, grazing highlights
and faint etched divisions. Smooth shoulders seat into dark collar seals;
the brushed metal reflects the plasma and a procedural studio environment.
Everything is generated in code.

The original low/mid-weighted line remains the hero: 64 spectrum bins, the
1.6-power frequency mapping with a cutoff at bin 44, a 55/45 spectrum/level
blend, and the 0.06 idle baseline. Its clock still advances at three units per
second, independently of loudness. In WebGL, the curve is smoothly bounded to
stay inside the lamp. Neighbouring spectrum bins are interpolated, and the
actual waveform is interpolated, spatially filtered and gently smoothed before
it adds a fine ripple. A coloured sheath surrounds a narrow hot core, with
near-filament gas haze and slow movement through the tube's depth.

| Audio | Response |
| --- | --- |
| Spectrum and level | The amplitude and brightness along the main filament |
| Bass | Filament thickness and the spread of light onto the wall |
| Mids | Two fine branching strands |
| Kick | Exposed electrode rings flare; a swollen bead with a tail travels for 0.4 seconds and lights nearby glass and wall |
| Snare | Two coloured branching strands separate visibly and then rejoin |
| Treble and hats | Fine surface crackle and bright, resolution-scaled sparks in the theme highlight colour |
| Silence | A dim, gently moving thread inside the glass |

Attack/release envelopes make the lamp breathe. All motion uses elapsed time.
Colours follow the theme, including low-contrast or near-black palettes. Tall
tiles turn the lamp vertically; wide strips omit the shelf reflection to keep
the main waveform readable. A soft pool of light fills the shelf below.
Reduced motion slows the waveform, removes sparks, crackle, travelling bead
and strand separation, and suppresses kick flashes.

WebGL2 renders the full 3D scene with HDR bloom, tone mapping, vignette, grain
and a blurred reflection pass. Internal rendering is capped at 1080 lines and
an adaptive quality governor reduces resolution and antialiasing on slower
hardware. Context restoration rebuilds GPU resources. Without WebGL2, the
original two-stroke Canvas waveform remains available, with reusable point
storage and frame-rate-independent motion.

No permissions, network, external assets, album-art access or settings.
