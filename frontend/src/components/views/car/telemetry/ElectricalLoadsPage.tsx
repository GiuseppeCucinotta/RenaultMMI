import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  CloudFog,
  CornerUpLeft,
  CornerUpRight,
  Flame,
  Lightbulb,
  OctagonAlert,
  Snowflake,
  Sun,
  SunDim,
  Undo2,
  Wind,
  type LucideIcon,
} from "lucide-react";

import { useDragToScroll } from "@/hooks/useDragToScroll";
import { useSmoothedValues } from "@/hooks/useSmoothedValues";
import { useI18n, type TranslationKey } from "@/i18n";
import {
  ECOMETER_MAX_LPH,
  evaluateElectricalLoads,
  formatExtraFuel,
  type ElectricalConsumerId,
  type LoadSeverity,
} from "@/lib/car/electrical-loads";
import type { VehicleState } from "@/lib/car/vehicle";
import { clamp } from "@/lib/math";
import { cn } from "@/lib/utils";

import { SectionLabel } from "./primitives";

const CONSUMER_LABEL: Record<ElectricalConsumerId, TranslationKey> = {
  airConditioning: "car.telemetry.electrical.consumer.airConditioning",
  rearDefroster: "car.telemetry.electrical.consumer.rearDefroster",
  fanActive: "car.telemetry.electrical.consumer.fanActive",
  high_beam: "car.telemetry.electrical.consumer.high_beam",
  low_beam: "car.telemetry.electrical.consumer.low_beam",
  fog_front: "car.telemetry.electrical.consumer.fog_front",
  brakeLights: "car.telemetry.electrical.consumer.brakeLights",
  reverseGear: "car.telemetry.electrical.consumer.reverseGear",
  position: "car.telemetry.electrical.consumer.position",
  indicator_l: "car.telemetry.electrical.consumer.indicator_l",
  indicator_r: "car.telemetry.electrical.consumer.indicator_r",
  fog_rear: "car.telemetry.electrical.consumer.fog_rear",
};

const CONSUMER_ICON: Record<ElectricalConsumerId, LucideIcon> = {
  airConditioning: Snowflake,
  rearDefroster: Flame,
  fanActive: Wind,
  high_beam: Sun,
  low_beam: Lightbulb,
  fog_front: CloudFog,
  brakeLights: OctagonAlert,
  reverseGear: Undo2,
  position: SunDim,
  indicator_l: CornerUpLeft,
  indicator_r: CornerUpRight,
  fog_rear: CloudFog,
};

const SEVERITY_VALUE_TONE: Record<LoadSeverity, string> = {
  idle: "text-warm-100/30",
  low: "text-warm-50",
  medium: "text-warm-500",
  high: "text-red-400",
};

const SEVERITY_BAR_FILL: Record<LoadSeverity, string> = {
  idle: "bg-warm-500",
  low: "bg-gradient-to-r from-warm-300 to-warm-500 shadow-[0_0_10px_rgba(218,140,5,0.45)]",
  medium:
    "bg-gradient-to-r from-warm-300 via-warm-500 to-amber-500 shadow-[0_0_12px_rgba(218,140,5,0.55)]",
  high: "bg-gradient-to-r from-warm-400 via-warm-500 to-red-500 shadow-[0_0_14px_rgba(239,68,68,0.55)]",
};

const ECO_SCALE_TICKS = ["0", "0.25", "0.50", "0.75", "1.0 L/h"] as const;
const CARD_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];
const ELECTRICAL_EPSILON = [0.005, 1, 0.1, 0.02] as const;

export interface ElectricalLoadsPageProps {
  vehicle: VehicleState;
}

/**
 * Page 4 of Car → Telemetry: Live EcoMeter and active electrical/auxiliary load breakdown.
 * Derived purely on render from `vehicle` with zero background timers; all continuous meter
 * animations run on the GPU compositor (`scaleX` / CSS keyframes).
 */
export function ElectricalLoadsPage({ vehicle }: ElectricalLoadsPageProps) {
  const { t } = useI18n();
  const reducedMotion = Boolean(useReducedMotion());
  const scrollRef = useDragToScroll<HTMLDivElement>();

  const summary = evaluateElectricalLoads(vehicle);
  const [smoothFuelLph, smoothWatts, smoothAmps, smoothTotalFuel] = useSmoothedValues(
    [summary.extraFuelLph, summary.electricalWatts, summary.amps, summary.totalEngineFuelLph ?? 0],
    { tauMs: 130, epsilon: ELECTRICAL_EPSILON, maxFps: 30, instant: reducedMotion },
  );
  const smoothRatio = clamp(smoothFuelLph / ECOMETER_MAX_LPH, 0, 1);
  const hasLoad = summary.active.length > 0;
  const showFlow = hasLoad && !reducedMotion && smoothRatio > 0.015;
  const hasTotalFuel = summary.totalEngineFuelLph !== null;
  const sharePct = summary.extraFuelLph > 0 ? summary.shareOfTotalPct : null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Top section — EcoMeter hero */}
      <section className="shrink-0 border-b border-warm-200/10 pb-3.5">
        <div className="flex items-end justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-1">
            <SectionLabel>{t("car.telemetry.electrical.extraFuel")}</SectionLabel>
            <div className="flex min-w-0 items-baseline gap-2 whitespace-nowrap">
              <span
                className={cn(
                  "text-5xl font-light leading-none tabular-nums tracking-tight transition-colors duration-200",
                  SEVERITY_VALUE_TONE[summary.severity],
                )}
              >
                {formatExtraFuel(smoothFuelLph)}
              </span>
              <span className="text-lg text-warm-100/50">L/h</span>
              {sharePct !== null && (
                <span className="ml-1 self-center truncate rounded-full border border-warm-200/15 bg-warm-100/[0.06] px-2 py-0.5 text-xs font-medium tracking-normal text-warm-200/80 tabular-nums">
                  {t("car.telemetry.electrical.shareOfTotal", { pct: sharePct })}
                </span>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-end gap-4">
            {hasTotalFuel && (
              <>
                <div className="flex shrink-0 flex-col items-end gap-1 text-right">
                  <SectionLabel>{t("car.telemetry.electrical.totalFuel")}</SectionLabel>
                  <div className="flex items-baseline gap-1.5 whitespace-nowrap text-2xl font-light leading-none tabular-nums tracking-tight">
                    <span
                      className={cn(
                        "transition-colors duration-200",
                        smoothTotalFuel > 0.005 ? "text-warm-50" : "text-warm-100/35",
                      )}
                    >
                      {Math.max(0, smoothTotalFuel).toFixed(2)}
                    </span>
                    <span className="text-base text-warm-100/45">L/h</span>
                  </div>
                </div>
                <span aria-hidden="true" className="h-9 w-px shrink-0 bg-warm-200/10" />
              </>
            )}

            <div className="flex shrink-0 flex-col items-end gap-1 text-right">
              <SectionLabel>{t("car.telemetry.electrical.electricalLoad")}</SectionLabel>
              <div className="flex items-baseline gap-1.5 whitespace-nowrap text-2xl font-light leading-none tabular-nums tracking-tight">
                <span
                  className={cn(
                    "transition-colors duration-200",
                    hasLoad ? "text-warm-50" : "text-warm-100/30",
                  )}
                >
                  {Math.round(smoothWatts)}
                </span>
                <span className="text-base text-warm-100/45">W</span>
                <span className="px-0.5 text-base text-warm-100/30">·</span>
                <span
                  className={cn(
                    "transition-colors duration-200",
                    hasLoad ? "text-warm-50" : "text-warm-100/30",
                  )}
                >
                  {smoothAmps.toFixed(1)}
                </span>
                <span className="text-base text-warm-100/45">A</span>
              </div>
            </div>
          </div>
        </div>

        {/* EcoMeter bar with pure-CSS compositor sheen and breathing tip glow */}
        <div className="mt-3.5">
          <div className="relative">
            <div
              role="meter"
              aria-label={t("car.telemetry.electrical.ecoScale")}
              aria-valuemin={0}
              aria-valuemax={ECOMETER_MAX_LPH}
              aria-valuenow={summary.extraFuelLph}
              className="h-2.5 w-full overflow-hidden rounded-full bg-warm-100/10"
            >
              <div
                className={cn(
                  "relative h-full w-full origin-left overflow-hidden rounded-full transition-colors duration-300",
                  SEVERITY_BAR_FILL[summary.severity],
                )}
                style={{ transform: `scaleX(${smoothRatio.toFixed(4)})` }}
              >
                {showFlow && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 left-0 w-1/2 animate-eco-sheen bg-gradient-to-r from-transparent via-warm-50/40 to-transparent"
                  />
                )}
              </div>
            </div>

            {showFlow && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0"
                style={{ transform: `translateX(${((smoothRatio - 1) * 100).toFixed(2)}%)` }}
              >
                <span
                  className={cn(
                    "absolute left-full top-1/2 h-3.5 w-3.5 animate-eco-tip-pulse rounded-full",
                    summary.severity === "high"
                      ? "bg-red-200 shadow-[0_0_10px_#fecaca,0_0_18px_rgba(239,68,68,0.85)]"
                      : "bg-warm-50 shadow-[0_0_10px_#fff7ea,0_0_16px_rgba(244,158,10,0.85)]",
                  )}
                />
              </div>
            )}
          </div>

          <div
            aria-hidden="true"
            className="mt-1.5 flex items-center justify-between text-xs tabular-nums text-warm-100/40"
          >
            {ECO_SCALE_TICKS.map((tick) => (
              <span key={tick}>{tick}</span>
            ))}
          </div>
        </div>
      </section>

      {/* Bottom section — Active consumers */}
      <section className="min-h-0 flex-1 pt-3">
        <AnimatePresence mode="wait" initial={false}>
          {summary.active.length === 0 ? (
            <motion.div
              key="empty"
              initial={reducedMotion ? { opacity: 1 } : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
              transition={{ duration: reducedMotion ? 0.1 : 0.2, ease: CARD_EASE }}
              className="flex h-full flex-col justify-center gap-1.5"
            >
              <h2 className="text-2xl tracking-wide text-warm-50/90">
                {t("car.telemetry.electrical.noneTitle")}
              </h2>
              <p className="text-base text-warm-100/50">
                {t("car.telemetry.electrical.noneBody")}
              </p>
            </motion.div>
          ) : (
            <motion.div
              key="list"
              ref={scrollRef}
              initial={reducedMotion ? { opacity: 1 } : { opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: reducedMotion ? 0.1 : 0.18 }}
              className="h-full overflow-y-auto touch-pan-y [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            >
              <ul className="grid grid-cols-2 gap-x-5 gap-y-2 pb-1">
                <AnimatePresence mode="popLayout" initial={false}>
                  {summary.active.map((consumer) => {
                    const Icon = CONSUMER_ICON[consumer.id];
                    const barRatio = clamp(consumer.fuelLph / ECOMETER_MAX_LPH, 0.03, 1);
                    return (
                      <motion.li
                        key={consumer.id}
                        layout={!reducedMotion}
                        initial={
                          reducedMotion ? { opacity: 1 } : { opacity: 0, y: 8, scale: 0.96 }
                        }
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.94 }}
                        transition={{
                          duration: reducedMotion ? 0.1 : 0.22,
                          ease: CARD_EASE,
                          layout: { type: "spring", stiffness: 360, damping: 32 },
                        }}
                        className="flex min-w-0 flex-col gap-1.5 rounded-md bg-warm-100/[0.04] px-2.5 py-2"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <Icon className="h-4 w-4 shrink-0 text-warm-400" strokeWidth={1.8} />
                          <span className="min-w-0 truncate text-sm tracking-wide text-warm-50">
                            {t(CONSUMER_LABEL[consumer.id])}
                          </span>
                          <span className="ml-auto flex shrink-0 items-baseline gap-2 whitespace-nowrap tabular-nums">
                            <span className="text-xs text-warm-100/50">
                              {consumer.totalWatts} W
                            </span>
                            <span className="text-sm font-medium text-warm-400">
                              {formatExtraFuel(consumer.fuelLph)} L/h
                            </span>
                          </span>
                        </div>
                        <div className="h-1 w-full overflow-hidden rounded-full bg-warm-100/10">
                          <motion.div
                            className="h-full w-full origin-left rounded-full bg-warm-500"
                            initial={reducedMotion ? false : { scaleX: 0 }}
                            animate={{ scaleX: barRatio }}
                            transition={{ duration: reducedMotion ? 0 : 0.28, ease: CARD_EASE }}
                          />
                        </div>
                      </motion.li>
                    );
                  })}
                </AnimatePresence>
              </ul>
            </motion.div>
          )}
        </AnimatePresence>
      </section>
    </div>
  );
}
