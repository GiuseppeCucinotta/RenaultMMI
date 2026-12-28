import { ChevronRight, Leaf, Route } from "lucide-react";

import { SectionLabel } from "@/components/ui/telemetry-primitives";
import { useDragToScroll } from "@/hooks/useDragToScroll";
import { useI18n, type TranslationKey } from "@/i18n";
import {
  ecoToneForGrade,
  ecoToneForScore,
  formatCutoffKm,
  formatEcoDelta,
  formatEcoScore,
} from "@/lib/eco-view";
import {
  formatConsumptionValue,
  formatDateTime,
  formatDistanceKm,
} from "@/lib/trip-view";
import { cn } from "@/lib/utils";
import type {
  EcoOverviewReport,
  EcoPeriodPreset,
  EcoPillarId,
  EcoTripReport,
} from "@/types/eco";
import type { ConsumptionUnit } from "@/types/trip";
import { EcoScoreArc } from "./EcoScoreArc";

export interface EcoTripPanelProps {
  overview: EcoOverviewReport | null;
  preset: EcoPeriodPreset;
  onSelectPreset: (preset: EcoPeriodPreset) => void;
  selectedTripId: number | null;
  onSelectTrip: (tripId: number) => void;
  tripReport: EcoTripReport | null;
  loadingTrip: boolean;
  consumptionUnit: ConsumptionUnit;
  onOpenCoach: () => void;
  onOpenHistory?: () => void;
}

const PRESETS: readonly { id: EcoPeriodPreset; labelKey: TranslationKey }[] = [
  { id: "7d", labelKey: "trip.computer.preset.7d" },
  { id: "30d", labelKey: "trip.computer.preset.30d" },
  { id: "90d", labelKey: "trip.computer.preset.90d" },
  { id: "all", labelKey: "trip.computer.preset.all" },
];

const PILLARS: readonly EcoPillarId[] = [
  "acceleration",
  "anticipation",
  "shifting",
  "smoothness",
];

/**
 * Full-trip & period EcoTrainer² view ("Viaggio"):
 *  - Left: Period presets + period EcoScore summary + touch-scrollable trip list
 *  - Right: Selected trip EcoScore arc, 4 pillar bars, road mix, and multi-leg session breakdown
 */
export function EcoTripPanel({
  overview,
  preset,
  onSelectPreset,
  selectedTripId,
  onSelectTrip,
  tripReport,
  loadingTrip,
  consumptionUnit,
  onOpenCoach,
  onOpenHistory,
}: EcoTripPanelProps) {
  const { t } = useI18n();
  const listRef = useDragToScroll<HTMLDivElement>();
  const legsRef = useDragToScroll<HTMLDivElement>();

  const periodTone = ecoToneForGrade(overview?.grade);

  return (
    <div className="flex h-full min-h-0 flex-1 gap-6" data-testid="eco-trip-panel">
      {/* Left: Period filter + aggregate + touch-scrollable trips list */}
      <div className="flex w-[390px] min-h-0 shrink-0 flex-col gap-3">
        {/* Period pills */}
        <div
          role="group"
          aria-label={t("trip.computer.periodLabel")}
          className="flex shrink-0 items-center gap-1 rounded-full border border-warm-200/12 bg-warm-100/[0.03] p-1"
        >
          {PRESETS.map((entry) => {
            const active = preset === entry.id;
            return (
              <button
                key={entry.id}
                type="button"
                aria-pressed={active}
                onClick={() => onSelectPreset(entry.id)}
                className={cn(
                  "flex h-9 flex-1 items-center justify-center rounded-full px-3 text-sm tracking-wide transition-colors",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/80",
                  active
                    ? "bg-emerald-500/20 font-medium text-emerald-300"
                    : "text-warm-100/55 hover:text-warm-100",
                )}
              >
                {t(entry.labelKey)}
              </button>
            );
          })}
        </div>

        {/* Period aggregate header */}
        <div className="flex shrink-0 items-center justify-between rounded-2xl border border-warm-200/10 bg-warm-100/[0.025] px-4 py-3">
          <div className="flex flex-col">
            <SectionLabel className="text-[10px]">{t("eco.trip.periodAvg")}</SectionLabel>
            <div className="mt-0.5 flex items-baseline gap-2 tabular-nums">
              <span className={cn("text-3xl font-light", periodTone.text)}>
                {formatEcoScore(overview?.scores.overall)}
              </span>
              <span className="text-xs text-warm-100/40">/100</span>
              {overview?.scoreDelta !== null && overview?.scoreDelta !== undefined ? (
                <span
                  className={cn(
                    "text-xs font-medium",
                    overview.scoreDelta > 0
                      ? "text-emerald-400"
                      : overview.scoreDelta < 0
                        ? "text-red-400"
                        : "text-warm-100/45",
                  )}
                >
                  {formatEcoDelta(overview.scoreDelta)}
                </span>
              ) : null}
            </div>
          </div>

          <div className="flex flex-col items-end text-right text-xs tabular-nums text-warm-100/60">
            <span className="flex items-center gap-1 text-emerald-300">
              <Leaf className="h-3.5 w-3.5" strokeWidth={2} />
              {formatCutoffKm(overview?.stats.cutoffDistanceKm ?? 0)}
            </span>
            <span className="mt-0.5 text-warm-100/45">
              {t("trip.computer.insights.trips", { count: overview?.tripCount ?? 0 })}
            </span>
          </div>
        </div>

        {/* Recent trips list */}
        <div
          ref={listRef}
          data-testid="eco-trip-list"
          className={cn(
            "flex min-h-0 flex-1 cursor-grab touch-pan-y flex-col gap-1.5 overflow-y-auto pr-1 active:cursor-grabbing",
            "[scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
            "[mask-image:linear-gradient(to_bottom,#000_calc(100%-1.5rem),transparent)] pb-4",
          )}
        >
          {!overview || overview.recentTrips.length === 0 ? (
            <div className="flex flex-1 items-center justify-center text-sm text-warm-100/45">
              {t("eco.trip.noTrips")}
            </div>
          ) : (
            overview.recentTrips.map((trip) => {
              const selected = trip.tripId === selectedTripId;
              const tone = ecoToneForGrade(trip.grade);
              return (
                <button
                  key={trip.tripId}
                  type="button"
                  onClick={() => onSelectTrip(trip.tripId)}
                  className={cn(
                    "flex shrink-0 items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-colors",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/80",
                    selected
                      ? "border-emerald-400/40 bg-emerald-500/12"
                      : "border-warm-200/8 bg-warm-100/[0.02] hover:bg-warm-100/[0.05]",
                  )}
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-warm-50">
                      {trip.title ?? formatDateTime(trip.startTime)}
                    </p>
                    <p className="mt-0.5 flex items-center gap-2 text-xs tabular-nums text-warm-100/50">
                      <span>{formatDistanceKm(trip.distanceKm)}</span>
                      {trip.legs > 1 ? (
                        <span className="text-warm-300/80">
                          · {t("trip.history.legs", { count: trip.legs })}
                        </span>
                      ) : null}
                      {trip.cutoffDistanceKm > 0 ? (
                        <span className="text-emerald-300/75">
                          · {formatCutoffKm(trip.cutoffDistanceKm)}
                        </span>
                      ) : null}
                    </p>
                  </div>

                  <span
                    className={cn(
                      "inline-flex h-8 min-w-11 shrink-0 items-center justify-center rounded-full border px-2.5 text-sm font-medium tabular-nums",
                      tone.pill,
                    )}
                  >
                    {formatEcoScore(trip.overall)}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Right: Selected Trip Eco Dashboard */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col justify-between gap-3 border-l border-warm-200/10 pl-6">
        {loadingTrip && !tripReport ? (
          <div className="flex flex-1 items-center justify-center text-sm text-warm-100/50">
            {t("trip.history.loading")}
          </div>
        ) : !tripReport ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center text-warm-100/45">
            <Route className="h-8 w-8 opacity-40" />
            <p className="text-sm">{t("eco.trip.selectTrip")}</p>
          </div>
        ) : (
          <>
            {/* Trip header */}
            <header className="flex shrink-0 items-center justify-between gap-4 border-b border-warm-200/10 pb-2.5">
              <div className="min-w-0">
                <h2 className="truncate text-xl font-normal tracking-wide text-warm-50">
                  {tripReport.title ?? formatDateTime(tripReport.startTime)}
                </h2>
                <p className="text-xs tabular-nums text-warm-100/50">
                  {formatDistanceKm(tripReport.stats.distanceKm)} ·{" "}
                  {formatConsumptionValue(
                    tripReport.stats.avgConsumptionLPer100km,
                    consumptionUnit,
                  )}{" "}
                  · {t("eco.cutoff.label")} {formatCutoffKm(tripReport.stats.cutoffDistanceKm)} (
                  {tripReport.stats.cutoffPct}%)
                </p>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={onOpenCoach}
                  className="inline-flex h-9 items-center gap-1 rounded-full border border-emerald-400/35 bg-emerald-500/12 px-3.5 text-xs font-medium text-emerald-300 transition-colors hover:bg-emerald-500/20"
                >
                  <span>{t("eco.trip.analyzeTrip")}</span>
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
                {onOpenHistory ? (
                  <button
                    type="button"
                    onClick={onOpenHistory}
                    className="inline-flex h-9 items-center gap-1 rounded-full border border-warm-200/15 px-3 text-xs text-warm-100/65 transition-colors hover:border-warm-200/30 hover:text-warm-100"
                  >
                    <span>{t("trip.computer.openHistory")}</span>
                  </button>
                ) : null}
              </div>
            </header>

            {/* Middle: Gauge + 4 pillars + Road environment mix */}
            <div className="flex min-h-0 flex-1 items-center gap-6">
              <EcoScoreArc
                score={tripReport.scores.overall}
                grade={tripReport.grade}
                size="md"
                className="shrink-0"
              />

              <div className="flex min-w-0 flex-1 flex-col gap-3">
                {/* 4 pillar bars */}
                <div className="grid grid-cols-2 gap-x-5 gap-y-2.5">
                  {PILLARS.map((pillarId) => {
                    const value = tripReport.scores[pillarId];
                    const tone = ecoToneForScore(value);
                    const ratio = value !== null ? Math.min(1, Math.max(0, value / 100)) : 0;
                    return (
                      <div key={pillarId} className="flex flex-col gap-1">
                        <div className="flex items-baseline justify-between gap-2 text-xs">
                          <span className="truncate text-warm-100/70">
                            {t(`eco.pillar.${pillarId}` as TranslationKey)}
                          </span>
                          <span className={cn("font-medium tabular-nums", tone.text)}>
                            {formatEcoScore(value)}
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-warm-100/10">
                          <div
                            className={cn(
                              "h-full origin-left rounded-full transition-transform duration-500",
                              tone.bar,
                            )}
                            style={{ transform: `scaleX(${ratio.toFixed(4)})` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Road mix bar (Urban / Extra-urban / Highway) */}
                <div className="flex flex-col gap-1.5 border-t border-warm-200/10 pt-2.5">
                  <div className="flex items-center justify-between text-[11px] tabular-nums text-warm-100/55">
                    <span>
                      {t("eco.road.urban")} {tripReport.stats.urbanPct}%
                    </span>
                    <span>
                      {t("eco.road.extraUrban")} {tripReport.stats.extraUrbanPct}%
                    </span>
                    <span>
                      {t("eco.road.highway")} {tripReport.stats.highwayPct}%
                    </span>
                  </div>
                  <div className="flex h-2 w-full overflow-hidden rounded-full bg-warm-100/10">
                    <div
                      className="h-full bg-warm-500/80"
                      style={{ width: `${tripReport.stats.urbanPct}%` }}
                    />
                    <div
                      className="h-full bg-emerald-400/80"
                      style={{ width: `${tripReport.stats.extraUrbanPct}%` }}
                    />
                    <div
                      className="h-full bg-sky-400/80"
                      style={{ width: `${tripReport.stats.highwayPct}%` }}
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Bottom: Per-session (stage) breakdown for multi-leg trips */}
            {tripReport.stages.length > 1 ? (
              <div className="flex shrink-0 flex-col gap-1.5 border-t border-warm-200/10 pt-2.5">
                <SectionLabel className="text-[10px]">
                  {t("eco.trip.stagesTitle", { count: tripReport.stages.length })}
                </SectionLabel>
                <div
                  ref={legsRef}
                  className="flex cursor-grab touch-pan-x gap-2 overflow-x-auto pb-0.5 active:cursor-grabbing [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                >
                  {tripReport.stages.map((stage) => {
                    const stTone = ecoToneForGrade(stage.grade);
                    return (
                      <div
                        key={stage.stageId}
                        className="flex shrink-0 items-center gap-3 rounded-xl border border-warm-200/10 bg-warm-100/[0.03] px-3 py-1.5 text-xs tabular-nums"
                      >
                        <span className="text-warm-100/45">#{stage.stageNumber}</span>
                        <span className="text-warm-100/80">
                          {formatDistanceKm(stage.distanceKm)}
                        </span>
                        <span className="text-emerald-300/75">
                          {formatCutoffKm(stage.cutoffDistanceKm)}
                        </span>
                        <span
                          className={cn(
                            "rounded-full border px-2 py-0.5 font-medium",
                            stTone.pill,
                          )}
                        >
                          {formatEcoScore(stage.scores.overall)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
