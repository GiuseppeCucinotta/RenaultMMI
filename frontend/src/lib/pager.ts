/**
 * Pure navigation, swipe-decision and wrap-around logic for the reusable horizontal Pager.
 *
 * Kept free of React and DOM APIs so every edge case (cyclic loop on 2 pages, axis lock,
 * flick velocity vs. distance threshold, edge resistance) is covered by unit tests.
 */

/** `+1` advances to the next page; `-1` steps back to the previous page. */
export type PagerDirection = 1 | -1;

export type DragAxis = "horizontal" | "vertical";

export const PAGER_SWIPE = {
  /** Pointer travel before committing to horizontal swipe vs. vertical scroll. */
  deadzonePx: 8,
  /** Fraction of viewport width required to commit a slow drag. */
  distanceRatio: 0.22,
  /** Floor on commit distance so narrow containers do not trigger accidentally. */
  minDistancePx: 48,
  /** Speed (px/ms) above which a shorter flick still turns the page. */
  velocityPxPerMs: 0.45,
  /** Minimum horizontal travel for a fast flick to count (filters jittery taps). */
  minFlickPx: 20,
  /** Rubber-band damping when `loop` is false and the pointer pulls past an edge. */
  edgeResistance: 0.28,
} as const;

export const PAGER_MOTION = {
  duration: 0.24,
  snapBackDuration: 0.2,
  ease: [0.22, 1, 0.36, 1] as [number, number, number, number],
} as const;

export interface SwipeDecisionInput {
  /** Horizontal pointer displacement (`currentX - startX`). Negative drags left → next page. */
  dx: number;
  /** Elapsed drag time in milliseconds. */
  dtMs: number;
  /** Viewport width in pixels. */
  width: number;
  /** Current 0-based page index. */
  current: number;
  /** Total number of pages. */
  count: number;
  /** Whether swiping past the ends wraps cyclically. */
  loop: boolean;
}

/** Bring any page index into `[0, count - 1]`, wrapping when `loop` is true and clamping otherwise. */
export function normalizePageIndex(index: number, count: number, loop: boolean): number {
  if (count <= 0) return 0;
  const whole = Math.trunc(index);
  if (loop) return ((whole % count) + count) % count;
  return Math.max(0, Math.min(count - 1, whole));
}

/** Whether stepping by `delta` from `current` leads to a different page. */
export function canStepPage(current: number, delta: PagerDirection, count: number, loop: boolean): boolean {
  if (count <= 1) return false;
  if (loop) return true;
  const safe = normalizePageIndex(current, count, false);
  return delta === 1 ? safe < count - 1 : safe > 0;
}

/** Next page index after stepping by `delta` (`+1` forward, `-1` back). */
export function stepPage(current: number, delta: PagerDirection, count: number, loop: boolean): number {
  if (count <= 1) return 0;
  const safe = normalizePageIndex(current, count, loop);
  if (!canStepPage(safe, delta, count, loop)) return safe;
  return normalizePageIndex(safe + delta, count, loop);
}

/**
 * Lock a pointer gesture once it leaves the deadzone so horizontal swipes and native vertical
 * scrolling inside a page do not fight each other.
 */
export function dragAxisLock(dx: number, dy: number, deadzone: number = PAGER_SWIPE.deadzonePx): DragAxis | null {
  if (Math.hypot(dx, dy) < deadzone) return null;
  return Math.abs(dx) > Math.abs(dy) ? "horizontal" : "vertical";
}

/**
 * Visual track offset during a live drag: 1:1 follow whenever a neighbour exists in that
 * direction, damped rubber-band past the edges when `loop` is false, and locked to `0` on a
 * single page.
 */
export function effectiveDragOffset(dx: number, current: number, count: number, loop: boolean): number {
  if (count <= 1 || dx === 0) return 0;
  const intendedStep: PagerDirection = dx < 0 ? 1 : -1;
  if (canStepPage(current, intendedStep, count, loop)) return dx;
  return dx * PAGER_SWIPE.edgeResistance;
}

/**
 * Decide whether releasing a horizontal drag turns the page (`+1` next, `-1` previous) or snaps
 * back (`0`). Dragging left (`dx < 0`) moves forward (`+1`); dragging right (`dx > 0`) moves back.
 */
export function decideSwipeStep({ dx, dtMs, width, current, count, loop }: SwipeDecisionInput): PagerDirection | 0 {
  if (count <= 1 || dx === 0) return 0;
  const delta: PagerDirection = dx < 0 ? 1 : -1;
  if (!canStepPage(current, delta, count, loop)) return 0;

  const distance = Math.abs(dx);
  const threshold = Math.max(PAGER_SWIPE.minDistancePx, Math.max(0, width) * PAGER_SWIPE.distanceRatio);
  if (distance >= threshold) return delta;

  const velocity = dtMs > 0 ? distance / dtMs : 0;
  if (distance >= PAGER_SWIPE.minFlickPx && velocity >= PAGER_SWIPE.velocityPxPerMs) return delta;

  return 0;
}

/** Slide direction when jumping directly from one page to another (e.g. tapping a dot). */
export function jumpDirection(from: number, to: number): PagerDirection {
  return to >= from ? 1 : -1;
}
