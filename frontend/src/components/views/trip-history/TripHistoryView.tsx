import { useCallback } from "react";

import { useI18n } from "@/i18n";
import { useTripHistory } from "@/hooks/useTripHistory";
import { isTripDataLoading } from "@/lib/trip-view";
import { useDragToScroll } from "@/hooks/useDragToScroll";
import { TripLoadingPanel } from "../TripLoadingPanel";
import { RouteMap } from "./RouteMap";
import { TripDetailPanel } from "./TripDetailPanel";
import { TripListItemCard } from "./TripListItemCard";

/**
 * The Trip History app.
 *
 * Layout follows the design reference: a scrollable reverse-chronological list on
 * the left, the map filling the right. Selecting a trip loads its detail and
 * trajectory; before that the map shows the reference's "Select a trip to show
 * map" state rather than an empty box.
 *
 * The merge and split actions are the only writes this view performs, and each is
 * a single service call — the service decides whether the edit is legal and says
 * why when it is not.
 */
export function TripHistoryView() {
  const { t } = useI18n();
  const {
    mode,
    isInitialLoading,
    trips,
    selectedTripId,
    selectTrip,
    detail,
    coordinates,
    loadingDetail,
    error,
    merge,
    split,
  } = useTripHistory();
  const loading = isTripDataLoading(mode, isInitialLoading);
  const visibleDetail =
    !loadingDetail && selectedTripId !== null && detail?.id === selectedTripId ? detail : null;
  const visibleCoordinates =
    !loadingDetail && selectedTripId !== null && coordinates?.tripId === selectedTripId
      ? coordinates
      : null;
  const listRef = useDragToScroll<HTMLDivElement>();

  const handleSplit = useCallback(
    (stageId: number) => {
      if (selectedTripId === null) return;
      void split(selectedTripId, stageId);
    },
    [selectedTripId, split],
  );

  return (
    <div className="flex h-full min-h-0 w-full flex-col gap-4 overflow-hidden" data-testid="trip-history">
      <header className="flex items-baseline gap-4">
        <h1 className="text-3xl tracking-wide text-warm-100">{t("trip.history.title")}</h1>
        {error ? (
          <p role="status" className="text-xs text-warm-100/50">
            {error}
          </p>
        ) : null}
      </header>

      <div className="flex min-h-0 flex-1 gap-6 overflow-hidden">
        <div
          ref={listRef}
          data-testid="trip-list"
          className="flex min-h-0 w-[46%] min-w-0 shrink-0 cursor-grab touch-pan-y flex-col gap-3 overflow-y-auto pr-2 active:cursor-grabbing [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {loading ? (
            <TripLoadingPanel compact />
          ) : trips.length === 0 ? (
            <p className="mt-8 text-base text-warm-100/40">{t("trip.history.empty")}</p>
          ) : (
            trips.map((trip, index) => {
              // Only an *adjacent* pair can be merged, and the list is newest
              // first, so the merge target is the next row.
              const next = trips[index + 1];
              return (
                <TripListItemCard
                  key={trip.id}
                  trip={trip}
                  selected={trip.id === selectedTripId}
                  onSelect={selectTrip}
                  {...(next ? { onMergeWithNext: () => void merge(trip.id, next.id) } : {})}
                />
              );
            })
          )}
        </div>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-hidden">
          <RouteMap
            coordinates={visibleCoordinates}
            loading={loadingDetail}
            className="min-h-0 flex-1"
          />
          {visibleDetail ? (
            <TripDetailPanel
              detail={visibleDetail}
              onSplitAt={handleSplit}
              className="min-h-0 overflow-y-auto"
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}
