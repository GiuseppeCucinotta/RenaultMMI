import { useEffect, useRef, type ReactNode } from "react";
import { Minus, Plus, X } from "lucide-react";

import { cn } from "@/lib/utils";

const HOLD_DELAY_MS = 350;
const HOLD_EVERY_MS = 70;

const ROUND =
  "flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-warm-500/25 text-warm-200 " +
  "transition-colors active:bg-warm-500/20 hover:border-warm-500/50 " +
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80";

/**
 * A button that steps once on a tap and keeps stepping while it is held — how numeric values
 * (dates, odometers, fuel prices, litres) are dialled on a touch screen without a keyboard.
 */
export function HoldButton({
  label,
  onStep,
  children,
  className,
}: {
  label: string;
  onStep: () => void;
  children: ReactNode;
  className?: string;
}) {
  const step = useRef(onStep);
  step.current = onStep;
  const timers = useRef<{ delay?: number; repeat?: number }>({});
  const stop = () => {
    window.clearTimeout(timers.current.delay);
    window.clearInterval(timers.current.repeat);
    timers.current = {};
  };
  useEffect(() => stop, []);

  return (
    <button
      type="button"
      aria-label={label}
      className={cn(ROUND, "touch-none select-none", className)}
      onPointerDown={(event) => {
        if (event.pointerType === "mouse" && event.button !== 0) return;
        stop();
        step.current();
        timers.current.delay = window.setTimeout(() => {
          timers.current.repeat = window.setInterval(() => step.current(), HOLD_EVERY_MS);
        }, HOLD_DELAY_MS);
      }}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onClick={(event) => {
        if (event.detail === 0) step.current();
      }}
    >
      {children}
    </button>
  );
}

export interface StepperLabels {
  less: string;
  more: string;
}

/** `−  value  +` touch-first numeric dial. */
export function Stepper({
  value,
  width,
  labels,
  onStep,
  valueClassName,
}: {
  value: string;
  /** The value's box, wide enough for the longest thing it shows, so the buttons never move. */
  width: string;
  labels: StepperLabels;
  onStep: (steps: 1 | -1) => void;
  valueClassName?: string;
}) {
  return (
    <div className="flex items-center gap-1">
      <HoldButton label={labels.less} onStep={() => onStep(-1)}>
        <Minus className="h-5 w-5" strokeWidth={2} />
      </HoldButton>
      <span
        className={cn(
          "text-center text-2xl tabular-nums whitespace-nowrap text-warm-50",
          width,
          valueClassName,
        )}
      >
        {value}
      </span>
      <HoldButton label={labels.more} onStep={() => onStep(1)}>
        <Plus className="h-5 w-5" strokeWidth={2} />
      </HoldButton>
    </div>
  );
}

/**
 * One line of an editor: its steppers and a way to clear it — or, while it is off, a dash and a
 * way to switch it on.
 */
export function Field({
  on,
  labels,
  onSet,
  onClear,
  children,
}: {
  on: boolean;
  labels: { set: string; clear: string };
  onSet: () => void;
  onClear: () => void;
  children: ReactNode;
}) {
  if (!on) {
    return (
      <div className="flex h-14 items-center gap-3">
        <button type="button" aria-label={labels.set} onClick={onSet} className={ROUND}>
          <Plus className="h-5 w-5" strokeWidth={2} />
        </button>
        <span className="text-2xl text-warm-100/30">—</span>
      </div>
    );
  }
  return (
    <div className="flex h-14 items-center gap-2">
      {children}
      <button
        type="button"
        aria-label={labels.clear}
        onClick={onClear}
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-warm-100/40 transition-colors hover:text-warm-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80"
      >
        <X className="h-4 w-4" strokeWidth={2} />
      </button>
    </div>
  );
}
