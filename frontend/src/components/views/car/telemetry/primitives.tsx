import type { ReactNode } from "react";

import { clamp } from "@/lib/math";
import { cn } from "@/lib/utils";

export interface SectionLabelProps {
  children: ReactNode;
  className?: string;
  as?: "span" | "dt" | "h3";
}

/** Standard uppercase telemetry section/column label. */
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

export type PedalTone = "sky" | "red" | "amber";

interface PedalToneStyles {
  readonly dotActive: string;
  readonly borderActive: string;
  readonly fillGradient: string;
  readonly labelActive: string;
  readonly valueActive: string;
}

const PEDAL_TONE_STYLES: Readonly<Record<PedalTone, PedalToneStyles>> = {
  sky: {
    dotActive: "bg-sky-300 shadow-[0_0_8px_rgba(56,189,248,0.85)]",
    borderActive: "border-sky-400/50",
    fillGradient: "from-sky-600/80 via-sky-400/85 to-sky-300",
    labelActive: "text-sky-300",
    valueActive: "text-sky-300",
  },
  red: {
    dotActive: "bg-red-400 shadow-[0_0_9px_rgba(248,113,113,0.9)]",
    borderActive: "border-red-400/60",
    fillGradient: "from-red-600/90 via-red-500/95 to-red-400",
    labelActive: "text-red-400",
    valueActive: "text-red-400",
  },
  amber: {
    dotActive: "bg-warm-400 shadow-[0_0_8px_rgba(244,158,10,0.8)]",
    borderActive: "border-warm-500/45",
    fillGradient: "from-warm-600/85 via-warm-500 to-amber-300",
    labelActive: "text-warm-300",
    valueActive: "text-warm-300",
  },
};

export interface BinaryPedalMeterProps {
  mode: "binary";
  label: string;
  tone: PedalTone;
  active: boolean;
  reducedMotion?: boolean;
}

export interface AnalogPedalMeterProps {
  mode: "analog";
  label: string;
  tone: PedalTone;
  /** Smoothed percentage (`0..100`) driving the visual fill and live readout. */
  valuePct: number;
  /** Optional raw `0..100` value for `aria-valuenow` (defaults to `Math.round(valuePct)`). */
  ariaValueNow?: number;
  reducedMotion?: boolean;
}

export type PedalMeterProps = BinaryPedalMeterProps | AnalogPedalMeterProps;

/**
 * Vertical live pedal meter supporting both binary switches (Clutch, Brake) and analog `0..100%`
 * travel (Throttle). Fill motion is strictly compositor-only (`transform: scaleY(...)` from
 * `origin-bottom`) so Pi 5 renders zero layout/paint work during rapid pedal input.
 */
export function PedalMeter(props: PedalMeterProps) {
  const { label, tone, reducedMotion = false } = props;
  const styles = PEDAL_TONE_STYLES[tone];

  const isBinary = props.mode === "binary";
  const clampedPct = isBinary ? (props.active ? 100 : 0) : clamp(props.valuePct, 0, 100);
  const scaleY = clampedPct / 100;
  const isActive = isBinary ? props.active : clampedPct >= 1;
  const ariaNow = isBinary
    ? props.active
      ? 100
      : 0
    : Math.round(clamp(props.ariaValueNow ?? clampedPct, 0, 100));

  const colorTransition = reducedMotion ? "transition-none" : "transition-colors duration-150";
  const binaryFillTransition = reducedMotion
    ? "transition-none"
    : "transition-[transform,opacity] duration-150 ease-out";

  return (
    <div className="flex min-h-0 min-w-0 flex-col items-center gap-2">
      <div className="flex h-5 items-center justify-center">
        {isBinary ? (
          <span
            className={cn(
              "h-2 w-2 rounded-full",
              colorTransition,
              isActive ? styles.dotActive : "bg-warm-100/15",
            )}
          />
        ) : (
          <span
            className={cn(
              "text-xs font-medium leading-none tabular-nums",
              isActive ? styles.valueActive : "text-warm-100/35",
            )}
          >
            {Math.round(clampedPct)}%
          </span>
        )}
      </div>

      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={ariaNow}
        className={cn(
          "relative min-h-0 w-10 flex-1 overflow-hidden rounded-lg border bg-warm-100/[0.04]",
          colorTransition,
          isActive ? styles.borderActive : "border-warm-200/12",
        )}
      >
        <div className="pointer-events-none absolute inset-x-1.5 top-1/4 h-px bg-warm-100/10" />
        <div className="pointer-events-none absolute inset-x-1.5 top-1/2 h-px bg-warm-100/10" />
        <div className="pointer-events-none absolute inset-x-1.5 top-3/4 h-px bg-warm-100/10" />
        <div
          className={cn(
            "absolute inset-0 origin-bottom bg-gradient-to-t",
            styles.fillGradient,
            isBinary && binaryFillTransition,
            isBinary && (isActive ? "opacity-100" : "opacity-0"),
          )}
          style={{ transform: `scaleY(${scaleY.toFixed(4)})` }}
        />
      </div>

      <span
        className={cn(
          "max-w-full truncate text-[11px] tracking-normal",
          colorTransition,
          isActive ? styles.labelActive : "text-warm-100/55",
        )}
      >
        {label}
      </span>
    </div>
  );
}
