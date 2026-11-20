import { cn } from "@/lib/utils";

interface DialPadProps {
  onDigit: (digit: string) => void;
  /** `pill`: compact DTMF grid inside the call pill; `full`: the phone app's keypad. */
  size: "pill" | "full";
}

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "*", "0", "#"] as const;

/** 3×4 telephone keypad with touch-sized keys. */
export function DialPad({ onDigit, size }: DialPadProps) {
  return (
    <div className={cn("grid grid-cols-3", size === "pill" ? "gap-2" : "gap-3")}>
      {KEYS.map((key) => (
        <button
          key={key}
          type="button"
          onClick={() => onDigit(key)}
          className={cn(
            "flex select-none items-center justify-center rounded-xl border border-warm-500/20 bg-warm-900/70 font-mono font-semibold text-warm-50 transition-colors active:bg-warm-600 active:text-warm-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500",
            size === "pill" ? "h-14 w-20 text-2xl" : "h-20 w-full min-w-24 text-4xl",
          )}
        >
          {key}
        </button>
      ))}
    </div>
  );
}
