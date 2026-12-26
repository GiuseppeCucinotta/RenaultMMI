import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

export interface SectionLabelProps {
  children: ReactNode;
  className?: string;
  as?: "span" | "dt" | "h3";
}

/** Standard uppercase telemetry section/column label shared across instrument views. */
export function SectionLabel({ children, className, as = "span" }: SectionLabelProps) {
  const Tag = as;
  return (
    <Tag className={cn("truncate text-xs uppercase tracking-[0.2em] text-warm-100/50", className)}>
      {children}
    </Tag>
  );
}

export interface StatusPillProps {
  label: string;
  toneClassName: string;
  className?: string;
  dotClassName?: string;
}

/** Pill badge with a leading colored status dot (`currentColor` by default). */
export function StatusPill({ label, toneClassName, className, dotClassName }: StatusPillProps) {
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-medium tracking-wide",
        toneClassName,
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn("h-1.5 w-1.5 shrink-0 rounded-full bg-current", dotClassName)}
      />
      <span className="truncate">{label}</span>
    </span>
  );
}
