import { useEffect, useRef, useState } from "react";

import { useDragToScroll } from "@/hooks/useDragToScroll";
import type { PlannedCategory } from "@/lib/settings-layout";
import { cn } from "@/lib/utils";
import type { FieldValue } from "@/types/settings";
import { FieldRenderer } from "./fields";

export interface SettingsPanelProps {
  category: PlannedCategory;
  onFieldChange: (fieldId: string, value: FieldValue) => void;
  /** Resolved "no settings yet" message. */
  emptyLabel: string;
}

const SCROLL_OVERFLOW_EPSILON_PX = 2;

const SCROLL_CLASSES =
  "flex min-h-0 flex-1 flex-col overflow-y-auto touch-pan-y cursor-grab active:cursor-grabbing " +
  "[scrollbar-width:none] [&::-webkit-scrollbar]:hidden pl-8 pr-2";

const BOTTOM_FADE_MASK =
  "[mask-image:linear-gradient(to_bottom,#000_calc(100%-3.5rem),transparent)] " +
  "[-webkit-mask-image:linear-gradient(to_bottom,#000_calc(100%-3.5rem),transparent)]";

/**
 * Center column: the settings themselves.
 *
 * Purely a renderer for the planner's output — it iterates groups and fields and
 * never inspects a `kind`, an id or a label. It deliberately prints **no
 * heading**: the only title on screen is the section header in the left column,
 * so switching category does not swap a title in and out.
 *
 * Scrollbars stay hidden (touch-first panel) and overflowing items below the
 * fold soften through a progressive bottom blur + alpha mask that disappears as
 * soon as the user reaches the end (or when the category fits without scrolling).
 */
export function SettingsPanel({ category, onFieldChange, emptyLabel }: SettingsPanelProps) {
  const scrollRef = useDragToScroll<HTMLDivElement>();
  const contentRef = useRef<HTMLDivElement>(null);
  const [{ hasOverflow, canScrollDown }, setScrollState] = useState({
    hasOverflow: false,
    canScrollDown: false,
  });

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || category.empty) {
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
  }, [scrollRef, category]);

  if (category.empty) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 items-center">
        <p className="text-base text-warm-100/40">{emptyLabel}</p>
      </div>
    );
  }

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1">
      <div
        ref={scrollRef}
        className={cn(SCROLL_CLASSES, canScrollDown && BOTTOM_FADE_MASK)}
      >
        <div
          ref={contentRef}
          className={cn("flex flex-col gap-4", hasOverflow && "pb-10")}
        >
          {category.groups.map((group) => (
            <div key={group.id} className="flex flex-col">
              {group.label ? (
                <p className="mb-1 text-xs uppercase tracking-[0.2em] text-warm-100/40">
                  {group.label}
                </p>
              ) : null}
              {group.fields.map((planned) => (
                <FieldRenderer
                  key={planned.field.id}
                  planned={planned}
                  onChange={(value) => onFieldChange(planned.field.id, value)}
                />
              ))}
            </div>
          ))}
        </div>
      </div>

      {/* Progressive blur at the bottom edge whenever more settings lie below the fold. */}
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
