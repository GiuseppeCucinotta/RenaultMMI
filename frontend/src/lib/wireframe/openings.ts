/** Door and tailgate animation state (pure). */

export interface OpeningState {
  /** 0 = shut, 1 = fully open (linear time, eased only when turned into an angle). */
  progress: number;
  target: 0 | 1;
}

export const OPENING_DURATION_MS = 900;

export function easeInOutCubic(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

/** Advance towards the target; re-targeting mid-way reverses from the current progress, no jump. */
export function stepOpening(s: OpeningState, dtMs: number, durationMs = OPENING_DURATION_MS): OpeningState {
  const delta = dtMs / durationMs;
  const progress = s.target === 1 ? Math.min(1, s.progress + delta) : Math.max(0, s.progress - delta);
  return { progress, target: s.target };
}

export function openingAngle(openAngle: number, progress: number): number {
  return openAngle * easeInOutCubic(progress);
}
