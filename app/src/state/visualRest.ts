import { wakeFrameLoops } from './frameLoop';

/** "Pause visuals" while a game has the PC: the dashboard's own visualizer
 *  holds its picture and nothing asks for the audio spectrum, so the meters
 *  settle too. Unlike a hidden window the dashboard is still being looked at:
 *  data tiles keep updating, and a changed size or colour is still drawn. */
let resting = false;
const listeners = new Set<() => void>();

export function visualsResting(): boolean { return resting; }

export function setVisualsResting(next: boolean): void {
  if (resting === next) return;
  resting = next;
  for (const listener of listeners) listener();
  wakeFrameLoops();
}

export function subscribeVisualRest(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
