import { useEffect, useRef, useState, type ReactNode } from "react";

import { useDragToScroll } from "@/hooks/useDragToScroll";
import { cn } from "@/lib/utils";

export interface ScrollBlurAreaProps {
  children: ReactNode;
  /** Optional classes merged onto the outer relative wrapper. */
  className?: string;
  /** Optional classes merged onto the scrolling viewport element. */
  scrollClassName?: string;
  /** Optional classes merged onto the inner content stack. */
  contentClassName?: string;
  /**
   * Notified on mount, scroll, resize and `syncKey` changes with the scrolling
   * viewport element (used e.g. for scroll-threshold 3D artwork switching).
   */
  onScrollMetricsChange?: (element: HTMLDivElement) => void;
  /** Re-syncs overflow and scroll metrics whenever this value changes. */
  syncKey?: unknown;
}

const SCROLL_OVERFLOW_EPSILON_PX = 2;

const SCROLL_CLASSES =
  "flex min-h-0 flex-1 flex-col overflow-y-auto touch-pan-y cursor-grab active:cursor-grabbing " +
  "[scrollbar-width:none] [&::-webkit-scrollbar]:hidden pl-8 pr-2";

const BOTTOM_FADE_MASK =
  "[mask-image:linear-gradient(to_bottom,#000_calc(100%-3.5rem),transparent)] " +
  "[-webkit-mask-image:linear-gradient(to_bottom,#000_calc(100%-3.5rem),transparent)]";

/**
 * Reusable touch-first vertical scroll container for Settings panels and subpages.
 *
 * Hides native scrollbars, wires drag-to-scroll, and applies a dynamic 3-layer
 * progressive bottom `backdrop-blur` + alpha mask whenever content extends below
 * the fold — fading cleanly away once the user reaches the end.
 */
export function ScrollBlurArea({
  children,
  className,
  scrollClassName,
  contentClassName,
  onScrollMetricsChange,
  syncKey,
}: ScrollBlurAreaProps) {
  const scrollRef = useDragToScroll<HTMLDivElement>();
  const contentRef = useRef<HTMLDivElement>(null);
  const metricsCallbackRef = useRef(onScrollMetricsChange);
  metricsCallbackRef.current = onScrollMetricsChange;

  const [{ hasOverflow, canScrollDown }, setScrollState] = useState({
    hasOverflow: false,
    canScrollDown: false,
  });

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) {
      setScrollState({ hasOverflow: false, canScrollDown: false });
      return;
    }

    const sync = () => {
      const nextHasOverflow = el.scrollHeight - el.clientHeight > SCROLL_OVERFLOW_EPSILON_PX;
      const nextCanScrollDown =
        el.scrollHeight - el.scrollTop - el.clientHeight > SCROLL_OVERFLOW_EPSILON_PX;
      setScrollState((prev) =>
        prev.hasOverflow === nextHasOverflow && prev.canScrollDown === nextCanScrollDown
          ? prev
          : { hasOverflow: nextHasOverflow, canScrollDown: nextCanScrollDown },
      );
      metricsCallbackRef.current?.(el);
    };

    sync();
    el.addEventListener("scroll", sync, { passive: true });
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    if (contentRef.current) observer.observe(contentRef.current);

    return () => {
      el.removeEventListener("scroll", sync);
      observer.disconnect();
    };
  }, [scrollRef, syncKey]);

  return (
    <div className={cn("relative flex min-h-0 min-w-0 flex-1", className)}>
      <div
        ref={scrollRef}
        className={cn(SCROLL_CLASSES, scrollClassName, canScrollDown && BOTTOM_FADE_MASK)}
      >
        <div
          ref={contentRef}
          className={cn("flex flex-col gap-4", contentClassName, hasOverflow && "pb-10")}
        >
          {children}
        </div>
      </div>

      {/* Progressive blur at the bottom edge whenever more items lie below the fold. */}
      <div
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute inset-x-0 bottom-0 h-16 transition-opacity duration-200",
          canScrollDown ? "opacity-100" : "opacity-0",
        )}
      >
        <div className="absolute inset-0 backdrop-blur-[1.5px] [mask-image:linear-gradient(to_bottom,transparent_0%,black_40%)] [-webkit-mask-image:linear-gradient(to_bottom,transparent_0%,black_40%)]" />
        <div className="absolute inset-0 backdrop-blur-[4px] [mask-image:linear-gradient(to_bottom,transparent_30%,black_75%)] [-webkit-mask-image:linear-gradient(to_bottom,transparent_30%,black_75%)]" />
        <div className="absolute inset-0 backdrop-blur-[8px] [mask-image:linear-gradient(to_bottom,transparent_55%,black_100%)] [-webkit-mask-image:linear-gradient(to_bottom,transparent_55%,black_100%)]" />
      </div>
    </div>
  );
}
