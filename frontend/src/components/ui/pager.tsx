import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { animate, motion, useMotionValue, useReducedMotion, type AnimationPlaybackControls } from "framer-motion";

import {
  canStepPage,
  decideSwipeStep,
  dragAxisLock,
  effectiveDragOffset,
  jumpDirection,
  normalizePageIndex,
  PAGER_MOTION,
  stepPage,
  type DragAxis,
  type PagerDirection,
} from "@/lib/pager";
import { cn } from "@/lib/utils";

export interface PagerPage {
  /** Stable identifier for the page. */
  id: string;
  /** Accessible label for the page indicator dot. */
  label: string;
  /** Content rendered inside the page viewport. */
  content: ReactNode;
}

export interface PagerProps {
  /** Ordered list of pages to show. */
  pages: readonly PagerPage[];
  /** Controlled 0-based active page index. Omit to let `Pager` manage its own state. */
  page?: number;
  /** Initial 0-based page index when uncontrolled (default `0`). */
  defaultPage?: number;
  /** Called whenever the active page changes via swipe, dot tap or arrow key. */
  onPageChange?: (index: number) => void;
  /** Wrap cyclically past the first and last page (default `true`). */
  loop?: boolean;
  /** Accessible label describing the paginated region and its dot controls. */
  ariaLabel: string;
  /** Optional class on the outer container. */
  className?: string;
  /** Optional class on the clipped slide viewport. */
  viewportClassName?: string;
}

interface NeighborSlide {
  index: number;
  side: PagerDirection;
}

interface ActiveDrag {
  pointerId: number;
  startX: number;
  startY: number;
  startTime: number;
  axis: DragAxis | null;
}

const INTERACTIVE_CONTROL = "input, textarea, select, [role='slider']";

/**
 * Reusable touch-first horizontal pager.
 *
 * Supports finger swipe and pressed-button drag (Pointer Events), cyclic wrap-around (including
 * two-page carousels without double-mounting), clickable dot indicators, keyboard Left/Right
 * arrows and `prefers-reduced-motion`. Does not attach any `wheel` listener.
 */
export function Pager({
  pages,
  page,
  defaultPage = 0,
  onPageChange,
  loop = true,
  ariaLabel,
  className,
  viewportClassName,
}: PagerProps) {
  const count = pages.length;
  const isControlled = page !== undefined;
  const [internalIndex, setInternalIndex] = useState(() => normalizePageIndex(defaultPage, count, loop));
  const activeIndex = normalizePageIndex(isControlled ? page : internalIndex, count, loop);

  const [neighbor, setNeighbor] = useState<NeighborSlide | null>(null);
  const [commitTick, setCommitTick] = useState(0);
  const reducedMotion = Boolean(useReducedMotion());

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const x = useMotionValue(0);

  const activeIndexRef = useRef(activeIndex);
  activeIndexRef.current = activeIndex;
  const neighborRef = useRef<NeighborSlide | null>(neighbor);
  neighborRef.current = neighbor;
  const onPageChangeRef = useRef(onPageChange);
  onPageChangeRef.current = onPageChange;

  const dragRef = useRef<ActiveDrag | null>(null);
  const animRef = useRef<AnimationPlaybackControls | null>(null);
  const animGenRef = useRef(0);
  const settlingTargetRef = useRef<number | null>(null);

  // Keep the track centred synchronously when a slide commits or the page index changes.
  useLayoutEffect(() => {
    x.jump(0);
  }, [commitTick, activeIndex, x]);

  // Stop any running animation on unmount.
  useEffect(() => {
    return () => {
      animGenRef.current += 1;
      animRef.current?.stop();
      animRef.current = null;
    };
  }, []);

  const updateNeighbor = useCallback((next: NeighborSlide | null) => {
    const prev = neighborRef.current;
    if (prev?.index === next?.index && prev?.side === next?.side) return;
    neighborRef.current = next;
    setNeighbor(next);
  }, []);

  const commitPage = useCallback(
    (nextIndex: number) => {
      const normalized = normalizePageIndex(nextIndex, count, loop);
      settlingTargetRef.current = null;
      updateNeighbor(null);
      if (!isControlled) setInternalIndex(normalized);
      setCommitTick((tick) => tick + 1);
      if (normalized !== activeIndexRef.current) {
        activeIndexRef.current = normalized;
        onPageChangeRef.current?.(normalized);
      }
    },
    [count, isControlled, loop, updateNeighbor],
  );

  const stopAnimation = useCallback(() => {
    animGenRef.current += 1;
    animRef.current?.stop();
    animRef.current = null;
  }, []);

  const interruptSettle = useCallback(() => {
    if (!animRef.current) return;
    const pendingTarget = settlingTargetRef.current;
    stopAnimation();
    if (pendingTarget !== null) {
      commitPage(pendingTarget);
    } else {
      updateNeighbor(null);
      x.jump(0);
    }
  }, [commitPage, stopAnimation, updateNeighbor, x]);

  const animateSettle = useCallback(
    (targetX: number, commitTarget: number | null, duration: number) => {
      stopAnimation();
      if (reducedMotion) {
        if (commitTarget !== null) commitPage(commitTarget);
        else {
          updateNeighbor(null);
          x.jump(0);
        }
        return;
      }

      const gen = animGenRef.current;
      settlingTargetRef.current = commitTarget;
      const controls = animate(x, targetX, { duration, ease: PAGER_MOTION.ease });
      animRef.current = controls;
      void controls.then(() => {
        if (animGenRef.current !== gen) return;
        animRef.current = null;
        if (commitTarget !== null) {
          commitPage(commitTarget);
        } else {
          settlingTargetRef.current = null;
          updateNeighbor(null);
          x.jump(0);
        }
      });
    },
    [commitPage, reducedMotion, stopAnimation, updateNeighbor, x],
  );

  const goTo = useCallback(
    (targetIndex: number, direction: PagerDirection) => {
      if (count <= 1) return;
      const next = normalizePageIndex(targetIndex, count, loop);
      if (next === activeIndexRef.current) return;

      if (reducedMotion) {
        stopAnimation();
        commitPage(next);
        return;
      }

      const width = viewportRef.current?.clientWidth || 1;
      stopAnimation();
      updateNeighbor({ index: next, side: direction });
      x.jump(0);
      animateSettle(-direction * width, next, PAGER_MOTION.duration);
    },
    [animateSettle, commitPage, count, loop, reducedMotion, stopAnimation, updateNeighbor, x],
  );

  const swallowTrailingClick = useCallback(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const swallow = (click: Event) => {
      click.stopPropagation();
      click.preventDefault();
    };
    viewport.addEventListener("click", swallow, { capture: true, once: true });
    window.setTimeout(() => viewport.removeEventListener("click", swallow, { capture: true }), 0);
  }, []);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (count <= 1) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest(INTERACTIVE_CONTROL)) return;

    interruptSettle();
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startTime: performance.now(),
      axis: null,
    };
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;

    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;

    if (drag.axis === null) {
      const locked = dragAxisLock(dx, dy);
      if (locked === null) return;
      if (locked === "vertical") {
        dragRef.current = null;
        return;
      }
      drag.axis = "horizontal";
      event.currentTarget.setPointerCapture(event.pointerId);
    }

    const current = activeIndexRef.current;
    const offset = effectiveDragOffset(dx, current, count, loop);
    x.set(offset);

    if (offset === 0) {
      updateNeighbor(null);
      return;
    }

    const side: PagerDirection = offset < 0 ? 1 : -1;
    if (canStepPage(current, side, count, loop)) {
      updateNeighbor({ index: stepPage(current, side, count, loop), side });
    } else {
      updateNeighbor(null);
    }
  };

  const finishDrag = (event: PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const drag = dragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    dragRef.current = null;

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (drag.axis !== "horizontal") return;

    swallowTrailingClick();

    const current = activeIndexRef.current;
    const dx = event.clientX - drag.startX;
    const dtMs = performance.now() - drag.startTime;
    const width = viewportRef.current?.clientWidth || 1;
    const step = cancelled ? 0 : decideSwipeStep({ dx, dtMs, width, current, count, loop });

    if (step !== 0) {
      const next = stepPage(current, step, count, loop);
      updateNeighbor({ index: next, side: step });
      animateSettle(-step * width, next, PAGER_MOTION.duration);
    } else {
      animateSettle(0, null, PAGER_MOTION.snapBackDuration);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (count <= 1) return;
    if (event.target instanceof Element && event.target.closest(INTERACTIVE_CONTROL)) return;
    const current = activeIndexRef.current;

    if (event.key === "ArrowRight" && canStepPage(current, 1, count, loop)) {
      event.preventDefault();
      goTo(stepPage(current, 1, count, loop), 1);
    } else if (event.key === "ArrowLeft" && canStepPage(current, -1, count, loop)) {
      event.preventDefault();
      goTo(stepPage(current, -1, count, loop), -1);
    }
  };

  if (count === 0) return null;

  const currentPage = pages[activeIndex];
  const neighborPage = neighbor && neighbor.index !== activeIndex ? pages[neighbor.index] : null;

  return (
    <div
      role="region"
      aria-roledescription="carousel"
      aria-label={ariaLabel}
      tabIndex={count > 1 ? 0 : undefined}
      onKeyDown={onKeyDown}
      className={cn(
        "flex h-full min-h-0 flex-col focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80 rounded-md",
        className,
      )}
    >
      <div
        ref={viewportRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(event) => finishDrag(event, false)}
        onPointerCancel={(event) => finishDrag(event, true)}
        className={cn(
          "relative min-h-0 flex-1 overflow-hidden select-none",
          count > 1 && "touch-pan-y cursor-grab active:cursor-grabbing",
          viewportClassName,
        )}
      >
        <motion.div style={{ x }} className="relative h-full w-full">
          <div key={`${activeIndex}:${currentPage.id}`} className="absolute inset-0">
            {currentPage.content}
          </div>
          {neighbor && neighborPage && (
            <div
              key={`${neighbor.index}:${neighborPage.id}`}
              aria-hidden="true"
              className="absolute inset-0"
              style={{ transform: neighbor.side === 1 ? "translateX(100%)" : "translateX(-100%)" }}
            >
              {neighborPage.content}
            </div>
          )}
        </motion.div>
      </div>

      {count > 1 && (
        <div role="tablist" aria-label={ariaLabel} className="flex shrink-0 items-center justify-center gap-1 pt-2">
          {pages.map((entry, index) => {
            const active = index === activeIndex;
            return (
              <button
                key={entry.id}
                type="button"
                role="tab"
                aria-selected={active}
                aria-label={entry.label}
                onClick={() => goTo(index, jumpDirection(activeIndex, index))}
                className="group flex h-9 items-center justify-center rounded-full px-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80"
              >
                <span
                  className={cn(
                    "block h-2 rounded-full transition-all duration-200",
                    active
                      ? "w-7 bg-warm-500 shadow-[0_0_10px_rgba(218,140,5,0.55)]"
                      : "w-2 bg-warm-100/25 group-hover:bg-warm-100/50",
                  )}
                />
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
