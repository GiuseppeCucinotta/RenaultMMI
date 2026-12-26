import { TrendingDown, TrendingUp } from "lucide-react";

import type { TrendTone } from "@/lib/trip-view";
import { cn } from "@/lib/utils";
import type { TrendDirection } from "@/types/trip";

export interface TrendArrowProps {
  direction: TrendDirection;
  tone?: TrendTone;
  className?: string;
}

const TONE_CLASS: Record<TrendTone, string> = {
  positive: "text-emerald-400",
  negative: "text-amber-400",
  neutral: "text-warm-300/80",
};

/**
 * Semantic trend glyph. `neutral` direction renders nothing — an arrow is a claim
 * about a real change against a comparable preceding period.
 */
export function TrendArrow({ direction, tone = "neutral", className }: TrendArrowProps) {
  if (direction === "neutral") return null;
  const Icon = direction === "up" ? TrendingUp : TrendingDown;
  return (
    <Icon
      aria-hidden="true"
      data-trend-direction={direction}
      strokeWidth={2}
      className={cn("h-4 w-4 shrink-0", TONE_CLASS[tone], className)}
    />
  );
}
