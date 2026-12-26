import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

export interface SectionRailItem {
  id: string;
  label: string;
  active: boolean;
  /** Optional numeric badge (e.g. pending refuels count). */
  badge?: number;
}

export interface SectionRailProps {
  /** Accessible nav label and visible heading. */
  title: string;
  /** Optional muted subtitle below the title (e.g. resolved date range). */
  subtitle?: string;
  items: readonly SectionRailItem[];
  onSelect: (id: string) => void;
  /** Optional footer action (e.g. cross-app link). */
  footer?: ReactNode;
  className?: string;
}

/**
 * Reusable left navigation rail matching the plain-text visual grammar of `CarRail`
 * and `CategoryRail`: active item in glowing amber (`warm-500`), recessed inactive lines,
 * optional numeric attention badge, and optional footer slot.
 */
export function SectionRail({
  title,
  subtitle,
  items,
  onSelect,
  footer,
  className,
}: SectionRailProps) {
  return (
    <nav
      aria-label={title}
      className={cn("flex h-full w-[220px] shrink-0 flex-col justify-between gap-6", className)}
    >
      <div className="flex flex-col gap-1.5">
        <h1 className="text-3xl font-normal tracking-wide text-warm-50 whitespace-nowrap">
          {title}
        </h1>
        {subtitle ? (
          <p
            data-testid="trip-period-range"
            className="text-xs tabular-nums tracking-wider text-warm-100/45"
          >
            {subtitle}
          </p>
        ) : null}
      </div>

      <ul className="flex flex-1 flex-col justify-center gap-8">
        {items.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              aria-current={item.active ? "true" : undefined}
              onClick={() => onSelect(item.id)}
              className={cn(
                "-mx-2 flex items-center gap-3 rounded-md px-2 py-1 text-left text-2xl tracking-wide whitespace-nowrap transition-colors duration-200",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80 focus-visible:ring-offset-2 focus-visible:ring-offset-black/60",
                item.active
                  ? "font-medium text-warm-500 drop-shadow-[0_0_10px_rgba(218,140,5,0.45)]"
                  : "text-warm-100/60 hover:text-warm-100",
              )}
            >
              <span>{item.label}</span>
              {item.badge !== undefined && item.badge > 0 ? (
                <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full border border-warm-400/50 bg-warm-500/20 px-1.5 text-xs font-medium tabular-nums text-warm-300">
                  {item.badge}
                </span>
              ) : null}
            </button>
          </li>
        ))}
      </ul>

      {footer ? <div className="shrink-0">{footer}</div> : null}
    </nav>
  );
}
