import { useCallback, useEffect, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Check, ChevronRight, X } from "lucide-react";

import { VirtualKeyboard } from "@/components/ui/virtual-keyboard";
import { mockEcoScoreForTrip } from "@/data/eco.mock";
import { useDragToScroll } from "@/hooks/useDragToScroll";
import { useTripHistory } from "@/hooks/useTripHistory";
import { useI18n, type TranslationKey } from "@/i18n";
import { isTripDataLoading } from "@/lib/trip-view";
import { cn } from "@/lib/utils";
import type { RouteMapMode, TripFilterType, TripPeriodFilter } from "@/types/trip";
import { TripLoadingPanel } from "../TripLoadingPanel";
import { RouteMap } from "./RouteMap";
import { TripDetailPanel } from "./TripDetailPanel";
import { TripListItemCard } from "./TripListItemCard";
import { TripProfileStrip } from "./TripProfileStrip";

export interface TripHistoryViewProps {
  /** Cross-app jump straight back to Trip Computer. */
  onOpenComputer?: () => void;
  /** Cross-app jump to EcoTrainer² focused on a specific trip. */
  onOpenEco?: (tripId: number) => void;
}

const PERIOD_FILTERS: readonly { id: TripPeriodFilter; labelKey: TranslationKey }[] = [
  { id: "all", labelKey: "trip.computer.preset.all" },
  { id: "7d", labelKey: "trip.computer.preset.7d" },
  { id: "30d", labelKey: "trip.computer.preset.30d" },
  { id: "90d", labelKey: "trip.computer.preset.90d" },
];

const TYPE_FILTERS: readonly { id: TripFilterType; labelKey: TranslationKey }[] = [
  { id: "all", labelKey: "trip.history.filter.all" },
  { id: "road-trip", labelKey: "trip.history.filter.roadTrip" },
];

const TRIP_PANE_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

/**
 * The Trip History app.
 *
 * Compact filter header + touch-scrollable trip list on the left + interactive
 * RouteMap (Route / Speed / Consumption heatmaps), synchronized touch-scrubbable
 * profile strip, and safe TripDetailPanel (rename, two-tap merge/split/delete) on the right.
 */
export function TripHistoryView({ onOpenComputer, onOpenEco }: TripHistoryViewProps) {
  const { t } = useI18n();
  const reducedMotion = Boolean(useReducedMotion());
  const {
    mode,
    serviceBaseUrl,
    isInitialLoading,
    trips,
    total,
    hasMore,
    loadingMore,
    loadMore,
    filterType,
    setFilterType,
    periodPreset,
    setPeriodPreset,
    selectedTripId,
    selectTrip,
    detail,
    coordinates,
    loadingDetail,
    consumptionUnit,
    currency,
    error,
    merge,
    split,
    renameTrip,
    removeTrip,
  } = useTripHistory();

  const [mapMode, setMapMode] = useState<RouteMapMode>("route");
  const [scrubIndex, setScrubIndex] = useState<number | null>(null);
  const [activeStageId, setActiveStageId] = useState<number | null>(null);
  const [renameDraft, setRenameDraft] = useState<string | null>(null);

  const loading = isTripDataLoading(mode, isInitialLoading);
  const visibleDetail =
    !loadingDetail && selectedTripId !== null && detail?.id === selectedTripId ? detail : null;
  const visibleCoordinates =
    !loadingDetail && selectedTripId !== null && coordinates?.tripId === selectedTripId
      ? coordinates
      : null;

  const listRef = useDragToScroll<HTMLDivElement>();

  // Clear scrub cursor, stage highlight, and rename editor when switching trips.
  useEffect(() => {
    setScrubIndex(null);
    setActiveStageId(null);
    setRenameDraft(null);
  }, [selectedTripId]);

  const selectedIndex =
    selectedTripId !== null ? trips.findIndex((trip) => trip.id === selectedTripId) : -1;
  const adjacentNext = selectedIndex >= 0 ? trips[selectedIndex + 1] : undefined;

  const handleSplit = useCallback(
    (stageId: number) => {
      if (selectedTripId === null) return;
      void split(selectedTripId, stageId);
    },
    [selectedTripId, split],
  );

  const handleMerge = useCallback(() => {
    if (selectedTripId === null || !adjacentNext) return;
    void merge(selectedTripId, adjacentNext.id);
  }, [selectedTripId, adjacentNext, merge]);

  const handleSaveRename = useCallback(async () => {
    if (selectedTripId === null || renameDraft === null) return;
    const ok = await renameTrip(selectedTripId, renameDraft);
    if (ok) setRenameDraft(null);
  }, [selectedTripId, renameDraft, renameTrip]);

  const handleDelete = useCallback(() => {
    if (selectedTripId === null) return;
    void removeTrip(selectedTripId);
  }, [selectedTripId, removeTrip]);

  const paneInitial = reducedMotion ? { opacity: 0 } : { opacity: 0, x: 14 };
  const paneAnimate = reducedMotion ? { opacity: 1 } : { opacity: 1, x: 0 };
  const paneExit = reducedMotion ? { opacity: 0 } : { opacity: 0, x: -10 };
  const paneTransition = {
    duration: reducedMotion ? 0.1 : 0.19,
    ease: TRIP_PANE_EASE,
  };

  return (
    <div
      className="relative flex h-full min-h-0 w-full flex-col gap-3 overflow-hidden"
      data-testid="trip-history"
    >
      {/* Top header: Title + count + quick filters + cross-link */}
      <header className="flex min-h-12 shrink-0 items-center justify-between gap-4 border-b border-warm-200/10 pt-1 pb-3">
        <div className="flex min-w-0 items-baseline gap-3">
          <h1 className="whitespace-nowrap text-3xl font-normal tracking-wide text-warm-50">
            {t("trip.history.title")}
          </h1>
          {!loading ? (
            <span className="whitespace-nowrap text-sm tabular-nums text-warm-100/45">
              {t("trip.computer.insights.trips", { count: total })}
            </span>
          ) : null}
          {error ? (
            <p role="status" className="truncate text-xs text-amber-400/85">
              {error}
            </p>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-3">
          {/* Type filter */}
          <div
            role="group"
            aria-label={t("trip.history.filterLabel")}
            className="flex shrink-0 items-center gap-1 rounded-full border border-warm-200/12 bg-warm-100/[0.03] p-1"
          >
            {TYPE_FILTERS.map((entry) => {
              const active = filterType === entry.id;
              return (
                <button
                  key={entry.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setFilterType(entry.id)}
                  className={cn(
                    "flex h-10 shrink-0 items-center justify-center rounded-full px-3.5 text-sm tracking-wide transition-colors whitespace-nowrap",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80",
                    active
                      ? "bg-warm-500/20 font-medium text-warm-300"
                      : "text-warm-100/50 hover:text-warm-100",
                  )}
                >
                  {t(entry.labelKey)}
                </button>
              );
            })}
          </div>

          {/* Period filter */}
          <div
            role="group"
            aria-label={t("trip.computer.periodLabel")}
            className="flex shrink-0 items-center gap-1 rounded-full border border-warm-200/12 bg-warm-100/[0.03] p-1"
          >
            {PERIOD_FILTERS.map((entry) => {
              const active = periodPreset === entry.id;
              return (
                <button
                  key={entry.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setPeriodPreset(entry.id)}
                  className={cn(
                    "flex h-10 shrink-0 items-center justify-center rounded-full px-3.5 text-sm tracking-wide transition-colors whitespace-nowrap",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80",
                    active
                      ? "bg-warm-500/20 font-medium text-warm-300"
                      : "text-warm-100/50 hover:text-warm-100",
                  )}
                >
                  {t(entry.labelKey)}
                </button>
              );
            })}
          </div>

          {onOpenComputer ? (
            <button
              type="button"
              onClick={onOpenComputer}
              className="group flex h-10 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-3 text-sm tracking-wide text-warm-100/55 transition-colors hover:text-warm-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80"
            >
              <span>{t("trip.history.openComputer")}</span>
              <ChevronRight
                className="h-4 w-4 transition-transform duration-200 group-hover:translate-x-0.5"
                strokeWidth={2}
              />
            </button>
          ) : null}
        </div>
      </header>

      {/* Main split content */}
      <div className="flex min-h-0 flex-1 gap-5 overflow-hidden">
        {/* Left trip list */}
        <div
          ref={listRef}
          data-testid="trip-list"
          className={cn(
            "flex min-h-0 w-[410px] min-w-0 shrink-0 cursor-grab touch-pan-y flex-col overflow-y-auto pr-2 active:cursor-grabbing",
            "[scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
            "[mask-image:linear-gradient(to_bottom,#000_calc(100%-2.25rem),transparent)] pb-6",
          )}
        >
          {loading ? (
            <TripLoadingPanel compact />
          ) : trips.length === 0 ? (
            <div className="flex flex-1 flex-col justify-center gap-1.5 px-2">
              <p className="text-xl text-warm-100/60">{t("trip.history.empty")}</p>
              {filterType !== "all" || periodPreset !== "all" ? (
                <button
                  type="button"
                  onClick={() => {
                    setFilterType("all");
                    setPeriodPreset("all");
                  }}
                  className="self-start text-sm text-warm-400 hover:text-warm-300"
                >
                  {t("trip.history.resetFilters")}
                </button>
              ) : null}
            </div>
          ) : (
            <>
              {trips.map((trip) => (
                <TripListItemCard
                  key={trip.id}
                  trip={trip}
                  selected={trip.id === selectedTripId}
                  consumptionUnit={consumptionUnit}
                  currency={currency}
                  onSelect={selectTrip}
                />
              ))}

              {hasMore ? (
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => void loadMore()}
                  className="mt-2 self-center rounded-full border border-warm-200/15 px-4 py-1.5 text-xs text-warm-200/75 transition-colors hover:border-warm-500/45 hover:text-warm-50 disabled:opacity-40"
                >
                  {loadingMore
                    ? t("trip.history.loading")
                    : t("trip.history.loadMore", { count: total - trips.length })}
                </button>
              ) : null}
            </>
          )}
        </div>

        {/* Selected trip stage: RouteMap + Profile Strip + Trip Detail Panel */}
        <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={selectedTripId ?? "none"}
              initial={paneInitial}
              animate={paneAnimate}
              exit={paneExit}
              transition={paneTransition}
              className="flex min-h-0 min-w-0 flex-1 gap-5 overflow-hidden"
            >
              {/* Center: RouteMap + synchronized Speed/Consumption Profile Strip */}
              <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-hidden">
                <RouteMap
                  coordinates={visibleCoordinates}
                  stages={visibleDetail?.stages ?? []}
                  activeStageId={activeStageId}
                  mapMode={mapMode}
                  onMapModeChange={setMapMode}
                  scrubIndex={scrubIndex}
                  consumptionUnit={consumptionUnit}
                  serviceBaseUrl={serviceBaseUrl}
                  loading={loadingDetail}
                  className="min-h-0 flex-1"
                />

                {visibleCoordinates && visibleCoordinates.points.length >= 2 ? (
                  <TripProfileStrip
                    points={visibleCoordinates.points}
                    mapMode={mapMode}
                    scrubIndex={scrubIndex}
                    onScrubChange={setScrubIndex}
                  />
                ) : null}
              </div>

              {/* Right: Trip Detail & Safe Actions */}
              {visibleDetail ? (
                <TripDetailPanel
                  detail={visibleDetail}
                  consumptionUnit={consumptionUnit}
                  currency={currency}
                  activeStageId={activeStageId}
                  onSelectStage={setActiveStageId}
                  onSplitAt={handleSplit}
                  {...(adjacentNext ? { onMergeWithNext: handleMerge } : {})}
                  onRename={() => setRenameDraft(visibleDetail.title ?? "")}
                  onDelete={handleDelete}
                  ecoScore={
                    visibleDetail.ecoScore ??
                    (mode === "mock" ? mockEcoScoreForTrip(visibleDetail.id).ecoScore : null)
                  }
                  ecoGrade={
                    visibleDetail.ecoGrade ??
                    (mode === "mock" ? mockEcoScoreForTrip(visibleDetail.id).ecoGrade : null)
                  }
                  onOpenEco={onOpenEco}
                  className="w-[355px] shrink-0"
                />
              ) : null}
            </motion.div>
          </AnimatePresence>
        </div>
      </div>

      {/* Touch-first inline Rename overlay using shared VirtualKeyboard */}
      {renameDraft !== null ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={t("trip.history.rename")}
          className="absolute inset-0 z-30 flex flex-col justify-between gap-3 rounded-xl bg-black/92 p-4 backdrop-blur-md"
        >
          <div className="flex items-center gap-3">
            <input
              type="text"
              value={renameDraft}
              maxLength={60}
              onChange={(event) => setRenameDraft(event.target.value)}
              placeholder={t("trip.history.renamePlaceholder")}
              className="h-12 min-w-0 flex-1 rounded-xl border border-warm-500/40 bg-warm-950/80 px-4 text-xl text-warm-50 placeholder:text-warm-100/35 focus:border-warm-400 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => void handleSaveRename()}
              className="flex h-12 items-center gap-2 rounded-xl bg-warm-500 px-5 text-base font-medium text-warm-950 hover:bg-warm-400"
            >
              <Check className="h-5 w-5" strokeWidth={2.2} />
              <span>{t("trip.computer.refuels.save")}</span>
            </button>
            <button
              type="button"
              aria-label={t("phone.app.close")}
              onClick={() => setRenameDraft(null)}
              className="flex h-12 w-12 items-center justify-center rounded-xl border border-warm-200/15 text-warm-100/70 hover:text-warm-50"
            >
              <X className="h-5 w-5" strokeWidth={2} />
            </button>
          </div>

          <VirtualKeyboard
            value={renameDraft}
            onChange={(next) => setRenameDraft(next.slice(0, 60))}
            onClose={() => setRenameDraft(null)}
          />
        </div>
      ) : null}
    </div>
  );
}
