import { useMemo, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ChevronRight, Fuel, Gauge, Route } from "lucide-react";

import { SectionRail, type SectionRailItem } from "@/components/ui/section-rail";
import { useSettingsContext } from "@/context/settings";
import { useTripComputer } from "@/hooks/useTripComputer";
import { useVehicleSelector } from "@/hooks/useVehicle";
import { useI18n } from "@/i18n";
import {
  estimateLiveTank,
  formatRange,
  isTripDataLoading,
} from "@/lib/trip-view";
import type { TripCardKey, TripChartMode } from "@/types/trip";
import { TripLoadingPanel } from "../TripLoadingPanel";
import { ConsumptionChart } from "./ConsumptionChart";
import { MetricCard } from "./MetricCard";
import { PeriodSelector } from "./PeriodSelector";
import { RefuelsPanel } from "./RefuelsPanel";

export interface TripComputerViewProps {
  /** Injectable for tests; production uses the hook's own default. */
  initialPreset?: string;
  /** Cross-app jump straight to Trip History. */
  onOpenHistory?: () => void;
}

type TripComputerSection = "overview" | "refuels";

const CARD_TO_CHART_MODE: Record<TripCardKey, TripChartMode> = {
  avgConsumption: "consumption",
  distance: "distance",
  spent: "cost",
  liters: "liters",
};

const SECTION_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

/**
 * The Trip Computer app.
 *
 * Uses the Instrument-Cluster rail + stage pattern shared with CarView and SettingsView:
 *  - Left rail: Overview & Refuels (with pending count badge) + cross-link to Trip History.
 *  - Overview: localized period bar, 2×2 interactive KPI tiles linked to the chart,
 *    backend-computed insights + live tank/range from `vehicle-service` (`useVehicleSelector`),
 *    and the memoized interactive chart with Bucket Inspector.
 *  - Refuels: pending refuel price confirmation via touch `Stepper`, manual entry, and price history.
 */
export function TripComputerView({ initialPreset, onOpenHistory }: TripComputerViewProps) {
  const { t } = useI18n();
  const { values: settingsValues } = useSettingsContext();
  const reducedMotion = Boolean(useReducedMotion());
  const [section, setSection] = useState<TripComputerSection>("overview");
  const [chartMode, setChartMode] = useState<TripChartMode>("consumption");

  const {
    mode,
    isInitialLoading,
    hasLoadedData,
    periods,
    preset,
    selectPreset,
    summary,
    series,
    fuelEvents,
    fuelPrices,
    pendingRefuels,
    consumptionUnit,
    currency,
    confirmRefuel,
    addManualRefuel,
    error,
  } = useTripComputer(initialPreset ?? "30d");

  // Selective vehicle subscription: ignores 60 Hz RPM/steering/pedal ticks on Pi 5.
  const liveVehicle = useVehicleSelector((v) => ({
    fuelLevelRaw: v.fuelLevelRaw,
    engineRunning: v.engineRunning,
  }));

  const loading = isTripDataLoading(mode, isInitialLoading);
  const activePeriod = periods.find((period) => period.preset === preset) ?? periods[0];
  const rangeLabel =
    !loading && activePeriod && summary.period.from > 0
      ? formatRange(summary.period.from, summary.period.to)
      : undefined;

  const avgLPer100 = useMemo(() => {
    const card = summary.cards.avgConsumption;
    if (card.value === null || card.value <= 0) return null;
    return card.unit === "km_per_l" ? 100 / card.value : card.value;
  }, [summary.cards.avgConsumption]);

  const rawTankCapacity = settingsValues.vehicle?.tankCapacityLiters;
  const tankCapacityLiters =
    typeof rawTankCapacity === "number" && Number.isFinite(rawTankCapacity) && rawTankCapacity > 0
      ? rawTankCapacity
      : undefined;

  const liveTank = useMemo(
    () => estimateLiveTank(liveVehicle.fuelLevelRaw, avgLPer100, tankCapacityLiters),
    [liveVehicle.fuelLevelRaw, avgLPer100, tankCapacityLiters],
  );

  const railItems: SectionRailItem[] = [
    {
      id: "overview",
      label: t("trip.computer.section.overview"),
      active: section === "overview",
    },
    {
      id: "refuels",
      label: t("trip.computer.section.refuels"),
      active: section === "refuels",
      badge: pendingRefuels,
    },
  ];

  const insights = summary.insights;
  const sectionInitial = reducedMotion ? { opacity: 0 } : { opacity: 0, y: 10 };
  const sectionAnimate = reducedMotion ? { opacity: 1 } : { opacity: 1, y: 0 };
  const sectionExit = reducedMotion ? { opacity: 0 } : { opacity: 0, y: -10 };
  const sectionTransition = {
    duration: reducedMotion ? 0.1 : 0.2,
    ease: SECTION_EASE,
  };

  return (
    <div className="flex h-full w-full items-stretch gap-8" data-testid="trip-computer">
      <SectionRail
        title={t("trip.computer.title")}
        subtitle={rangeLabel}
        items={railItems}
        onSelect={(id) => setSection(id as TripComputerSection)}
        footer={
          onOpenHistory ? (
            <button
              type="button"
              onClick={onOpenHistory}
              className="group -mx-2 flex items-center gap-1.5 rounded-md px-2 py-1.5 text-base tracking-wide text-warm-100/55 transition-colors hover:text-warm-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80"
            >
              <span>{t("trip.computer.openHistory")}</span>
              <ChevronRight
                className="h-4 w-4 transition-transform duration-200 group-hover:translate-x-0.5"
                strokeWidth={2}
              />
            </button>
          ) : undefined
        }
      />

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {loading ? (
          <TripLoadingPanel />
        ) : (
          <AnimatePresence mode="wait" initial={false}>
            {section === "refuels" ? (
              <motion.div
                key="refuels"
                initial={sectionInitial}
                animate={sectionAnimate}
                exit={sectionExit}
                transition={sectionTransition}
                className="flex h-full min-h-0 flex-1 flex-col"
              >
                <RefuelsPanel
                  events={fuelEvents}
                  prices={fuelPrices}
                  currency={currency}
                  onConfirmRefuel={confirmRefuel}
                  onAddManualRefuel={addManualRefuel}
                />
              </motion.div>
            ) : (
              <motion.div
                key="overview"
                initial={sectionInitial}
                animate={sectionAnimate}
                exit={sectionExit}
                transition={sectionTransition}
                className="flex h-full min-h-0 flex-1 flex-col gap-3"
              >
                {/* Top control bar: localized period presets + refuels CTA / error status */}
                <header className="flex min-h-12 shrink-0 items-center justify-between gap-4 border-b border-warm-200/10 pt-1 pb-3">
                  <PeriodSelector
                    periods={periods}
                    activePreset={preset}
                    onSelect={selectPreset}
                  />

                  <div className="flex shrink-0 items-center gap-3">
                    {pendingRefuels > 0 ? (
                      <button
                        type="button"
                        onClick={() => setSection("refuels")}
                        className="inline-flex h-10 shrink-0 items-center gap-2 whitespace-nowrap rounded-full border border-warm-500/40 bg-warm-500/12 px-3.5 text-sm font-medium text-warm-300 transition-colors hover:bg-warm-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80"
                      >
                        <Fuel className="h-4 w-4" strokeWidth={2} />
                        <span>{t("trip.computer.pendingRefuelsCta", { count: pendingRefuels })}</span>
                      </button>
                    ) : null}

                    {error ? (
                      <p className="text-xs text-amber-400/85" role="status">
                        {error}
                        {hasLoadedData ? ` · ${t("trip.computer.staleData")}` : ""}
                      </p>
                    ) : null}
                  </div>
                </header>

                {/* Main content: 2x2 interactive KPIs + insights left, interactive chart right */}
                <div className="flex min-h-0 flex-1 gap-7">
                  <div className="flex w-[470px] shrink-0 flex-col justify-between gap-3">
                    <div className="grid min-h-0 flex-1 grid-cols-2 grid-rows-2 gap-2">
                      <MetricCard
                        metricKey="avgConsumption"
                        label={t("trip.computer.card.avgConsumption")}
                        metric={summary.cards.avgConsumption}
                        active={chartMode === CARD_TO_CHART_MODE.avgConsumption}
                        onSelect={() => setChartMode(CARD_TO_CHART_MODE.avgConsumption)}
                      />
                      <MetricCard
                        metricKey="distance"
                        label={t("trip.computer.card.distance")}
                        metric={summary.cards.distance}
                        active={chartMode === CARD_TO_CHART_MODE.distance}
                        onSelect={() => setChartMode(CARD_TO_CHART_MODE.distance)}
                      />
                      <MetricCard
                        metricKey="spent"
                        label={t("trip.computer.card.spent")}
                        metric={summary.cards.spent}
                        active={chartMode === CARD_TO_CHART_MODE.spent}
                        onSelect={() => setChartMode(CARD_TO_CHART_MODE.spent)}
                      />
                      <MetricCard
                        metricKey="liters"
                        label={t("trip.computer.card.liters")}
                        metric={summary.cards.liters}
                        active={chartMode === CARD_TO_CHART_MODE.liters}
                        onSelect={() => setChartMode(CARD_TO_CHART_MODE.liters)}
                      />
                    </div>

                    {/* Insights strip: backend aggregates + live tank/range when vehicle-service reports fuel */}
                    <div className="flex shrink-0 items-center justify-between gap-4 border-t border-warm-200/10 pt-2.5 text-xs tabular-nums text-warm-100/60">
                      <span className="flex items-center gap-1.5 whitespace-nowrap">
                        <Route className="h-3.5 w-3.5 text-warm-400/80" strokeWidth={1.8} />
                        <span>
                          {t("trip.computer.insights.trips", {
                            count: insights?.tripCount ?? 0,
                          })}
                        </span>
                        {insights?.avgTripDistanceKm !== null && insights?.avgTripDistanceKm !== undefined ? (
                          <span className="text-warm-100/40">
                            · Ø {insights.avgTripDistanceKm.toFixed(1)} km
                          </span>
                        ) : null}
                      </span>

                      <span className="whitespace-nowrap">
                        {insights?.costPerKmFormatted ?? "--"}
                      </span>

                      {liveTank.liters !== null ? (
                        <span
                          data-testid="trip-live-tank"
                          className="flex items-center gap-1.5 whitespace-nowrap text-warm-300"
                        >
                          <Fuel className="h-3.5 w-3.5" strokeWidth={1.8} />
                          <span>
                            {Math.round(liveTank.liters)} l
                            {liveTank.estimatedRangeKm !== null
                              ? ` · ~${liveTank.estimatedRangeKm} km`
                              : ""}
                          </span>
                        </span>
                      ) : insights?.avgSpeedKmh !== null && insights?.avgSpeedKmh !== undefined ? (
                        <span className="flex items-center gap-1.5 whitespace-nowrap">
                          <Gauge className="h-3.5 w-3.5 text-warm-400/80" strokeWidth={1.8} />
                          <span>{insights.avgSpeedKmh.toFixed(0)} km/h</span>
                        </span>
                      ) : null}
                    </div>
                  </div>

                  <ConsumptionChart
                    series={series}
                    chartMode={chartMode}
                    onChartModeChange={setChartMode}
                    consumptionUnit={consumptionUnit}
                    currency={currency}
                    className="min-h-0 min-w-0 flex-1 border-l border-warm-200/10 pl-7"
                  />
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        )}
      </div>
    </div>
  );
}
