import { motion } from "framer-motion";
import { Fuel, Gauge, Leaf, MapPin } from "lucide-react";

import { useI18n } from "@/i18n";
import { ecoToneForGrade } from "@/lib/eco-view";
import { formatGoodbyeMetrics, type GoodbyeTripInput } from "@/lib/power/timeline";
import { cn } from "@/lib/utils";
import type { ConsumptionUnit } from "@/types/trip";

interface GoodbyeScreenProps {
  tripSummary: GoodbyeTripInput | null;
  consumptionUnit: ConsumptionUnit;
  reducedMotion: boolean;
  onReturn: () => void;
}

const EASE_OUT = [0.22, 1, 0.36, 1] as const;

/** Slashed-circle average icon (`∅`) matching the concept design. */
function AverageSymbolIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <circle cx="12" cy="12" r="8" />
      <line x1="18.5" y1="5.5" x2="5.5" y2="18.5" />
    </svg>
  );
}

/**
 * Rendered inside the persistent black power backdrop so fading out to Standby
 * fades only the text/metrics directly into pure black without ever revealing Home.
 */
export function GoodbyeScreen({
  tripSummary,
  consumptionUnit,
  reducedMotion,
  onReturn,
}: GoodbyeScreenProps) {
  const { locale, t } = useI18n();
  const metrics = formatGoodbyeMetrics(
    tripSummary,
    consumptionUnit,
    locale,
    t("power.goodbye.liters"),
  );

  const ecoTone = ecoToneForGrade(metrics.ecoGrade);
  const rows: {
    id: string;
    icon: typeof MapPin | typeof AverageSymbolIcon;
    value: string;
    accentClass?: string;
  }[] = [
    { id: "distance", icon: MapPin, value: metrics.distance },
    { id: "consumption", icon: AverageSymbolIcon, value: metrics.avgConsumption },
    { id: "speed", icon: Gauge, value: metrics.avgSpeed },
    { id: "fuel", icon: Fuel, value: metrics.fuelLiters },
    ...(metrics.ecoScore !== null
      ? [
          {
            id: "eco",
            icon: Leaf,
            value: `${t("power.goodbye.ecoScore")} ${metrics.ecoScore}`,
            accentClass: ecoTone.text,
          },
        ]
      : []),
  ];

  return (
    <motion.div
      role="status"
      aria-label={t("power.goodbye.title")}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: reducedMotion ? 0.25 : 0.75, ease: "easeInOut" } }}
      transition={{ duration: reducedMotion ? 0.2 : 0.55, ease: EASE_OUT }}
      onClick={onReturn}
      className="flex h-full w-full cursor-pointer select-none flex-col items-center justify-between py-10"
    >
      <motion.h1
        initial={{ opacity: 0, y: reducedMotion ? 0 : -8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{
          delay: reducedMotion ? 0 : 0.25,
          duration: reducedMotion ? 0.2 : 0.75,
          ease: EASE_OUT,
        }}
        className={cn(
          "text-[32px] font-normal italic tracking-wide text-white/95",
          !metrics.hasAnyMetric && "my-auto",
        )}
      >
        {t("power.goodbye.title")}
      </motion.h1>

      {metrics.hasAnyMetric ? (
        <div className="flex flex-col items-center">
          <motion.p
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{
              delay: reducedMotion ? 0 : 0.6,
              duration: reducedMotion ? 0.2 : 0.6,
              ease: EASE_OUT,
            }}
            className="mb-4 text-sm italic tracking-wider text-white/65"
          >
            {t("power.goodbye.thisTrip")}
          </motion.p>

          <div className="flex flex-col gap-3 text-2xl italic tracking-wide text-white/95 [font-variant-numeric:tabular-nums]">
            {rows.map((row, index) => {
              const Icon = row.icon;
              return (
                <motion.div
                  key={row.id}
                  initial={{ opacity: 0, y: reducedMotion ? 0 : 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{
                    delay: reducedMotion ? 0 : 0.8 + index * 0.14,
                    duration: reducedMotion ? 0.2 : 0.6,
                    ease: EASE_OUT,
                  }}
                  className="flex items-center gap-4"
                >
                  <span className="flex w-7 shrink-0 items-center justify-center">
                    <Icon className={cn("size-6", row.accentClass ?? "text-white/90")} />
                  </span>
                  <span className={row.accentClass}>{row.value}</span>
                </motion.div>
              );
            })}
          </div>
        </div>
      ) : null}

      <motion.p
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{
          delay: reducedMotion ? 0 : metrics.hasAnyMetric ? 1.65 : 0.85,
          duration: reducedMotion ? 0.2 : 0.65,
          ease: "easeOut",
        }}
        className="text-xs uppercase tracking-[0.18em] text-white/30"
      >
        {t("power.goodbye.tapToReturn")}
      </motion.p>
    </motion.div>
  );
}
