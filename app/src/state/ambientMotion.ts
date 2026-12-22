/** Endless animations must move in steps.
 *
 *  A CSS animation that never ends makes the browser produce a new frame on
 *  every display refresh for as long as it runs, and each of those frames
 *  re-composites the whole dashboard. The engine follows the fastest monitor,
 *  so on a machine with a 500 Hz display that is up to 500 frames a second
 *  even when the hub sits on a 60 Hz one. Measured on 22 December 2026 on an
 *  RTX 5070 Ti with the full 17-tile layout, in the same running app:
 *
 *    nothing animating                                   0.4% of the GPU
 *    one 8 px dot with `ease-in-out infinite`           46.4% (and 132% of a CPU core)
 *    the same dot with `steps(4, jump-none) infinite`    1.2%
 *
 *  A stepped animation only changes a few times a second, so only those frames
 *  are drawn. So: every animation that repeats for ever takes its timing from
 *  `ambientSteps`, and ambientMotion.test.ts fails if one does not. Animations
 *  that end (a transition, a one-shot reaction) are not the problem. */
export const AMBIENT_FPS = 20;

/** The timing function for an endless animation. `segmentSeconds` is how long
 *  the animation takes between two neighbouring keyframes, because a timing
 *  function applies to each such stretch on its own. */
export function ambientSteps(segmentSeconds: number, fps = AMBIENT_FPS): string {
  const steps = Math.max(2, Math.round(segmentSeconds * fps));
  return `steps(${steps}, jump-none)`;
}
