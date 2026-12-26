import { motion, useReducedMotion } from "framer-motion";

import { useI18n, type TranslationKey } from "@/i18n";
import { cn } from "@/lib/utils";
import type { TripPeriodDescriptor } from "@/types/trip";

export interface PeriodSelectorProps {
  periods: TripPeriodDescriptor[];
  activePreset: string;
  onSelect: (preset: string) => void;
  className?: string;
}

const PRESET_LABEL_KEY: Record<string, TranslationKey> = {
  today: "trip.computer.preset.today",
  "7d": "trip.computer.preset.7d",
  "30d": "trip.computer.preset.30d",
  "90d": "trip.computer.preset.90d",
  year: "trip.computer.preset.year",
  all: "trip.computer.preset.all",
};

/**
 * Localized period tab bar with an animated amber indicator.
 * Resolves presets strictly from the service descriptor list while localizing known ids.
 */
export function PeriodSelector({
  periods,
  activePreset,
  onSelect,
  className,
}: PeriodSelectorProps) {
  const { t } = useI18n();
  const reducedMotion = Boolean(useReducedMotion());

  return (
    <div
      role="group"
      aria-label={t("trip.computer.periodLabel")}
      className={cn("flex shrink-0 items-center gap-1.5", className)}
    >
      {periods.map((period) => {
        const active = period.preset === activePreset;
        const labelKey = PRESET_LABEL_KEY[period.preset];
        const label = labelKey ? t(labelKey) : period.label;

        return (
          <button
            key={period.preset}
            type="button"
            aria-pressed={active}
            onClick={() => onSelect(period.preset)}
            className={cn(
              "relative flex h-11 shrink-0 items-center justify-center whitespace-nowrap rounded-full px-4 text-base tracking-wide transition-colors",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80",
              active ? "font-medium text-warm-50" : "text-warm-100/50 hover:text-warm-100",
            )}
          >
            {active ? (
              <motion.span
                layoutId={reducedMotion ? undefined : "trip-period-pill"}
                transition={
                  reducedMotion
                    ? { duration: 0 }
                    : { type: "spring", stiffness: 420, damping: 34 }
                }
                className="absolute inset-0 rounded-full border border-warm-500/45 bg-warm-500/15"
              />
            ) : null}
            <span className="relative z-10 whitespace-nowrap">{label}</span>
          </button>
        );
      })}
    </div>
  );
}
