// Which visualizer styles are mounted while one replaces another. At most two:
// each may hold a WebGL context.

export interface VizStage {
  current: string;
  /** Mounted above `current`, unseen until it has drawn. */
  incoming: string | null;
  /** `incoming` has drawn and is fading in. */
  fading: boolean;
}

export const steadyStage = (current: string): VizStage => ({ current, incoming: null, fading: false });

/** The stage once `target` is wanted. Returns the same object when nothing changes. */
export function stageFor(stage: VizStage, target: string, fade: boolean): VizStage {
  if (target === (stage.incoming ?? stage.current)) return stage;
  if (target === stage.current || !fade) return steadyStage(target);
  return { current: stage.fading && stage.incoming ? stage.incoming : stage.current, incoming: target, fading: false };
}

export function stagePainted(stage: VizStage, style: string): VizStage {
  return stage.incoming === style && !stage.fading ? { ...stage, fading: true } : stage;
}

export function stageFaded(stage: VizStage): VizStage {
  return stage.fading && stage.incoming ? steadyStage(stage.incoming) : stage;
}
