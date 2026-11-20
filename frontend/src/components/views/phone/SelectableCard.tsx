import { cn } from "@/lib/utils";
import type { KeyboardEvent, ReactNode } from "react";

interface SelectableCardProps {
  children: ReactNode;
  /** Activated by a tap (or Enter/Space from a keyboard). */
  onSelect?: () => void;
  disabled?: boolean;
  className?: string;
  /** Applied when the card holds focus. */
  selectedClassName?: string;
  ariaLabel?: string;
}

/**
 * The one interactive surface of the Phone view.
 *
 * A card is a real `<button>`: a tap activates it, and Enter/Space do the same
 * from a keyboard, so no div-with-click-handlers is needed.
 */
export function SelectableCard({
  children,
  onSelect,
  disabled = false,
  className,
  selectedClassName,
  ariaLabel,
}: SelectableCardProps) {
  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    onSelect?.();
  };

  return (
    <button
      type="button"
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={onSelect}
      onKeyDown={handleKeyDown}
      className={cn(
        "group/card relative w-full rounded-2xl border border-amber-500/20 bg-amber-950/40 text-left",
        "transition-all duration-200 outline-none",
        "focus-visible:border-amber-500/70 focus-visible:bg-amber-900/30",
        "focus:border-amber-500/70 focus:bg-amber-900/30",
        "disabled:cursor-not-allowed disabled:opacity-50",
        selectedClassName,
        className,
      )}
    >
      {children}
    </button>
  );
}
