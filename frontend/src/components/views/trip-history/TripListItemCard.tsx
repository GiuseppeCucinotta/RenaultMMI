import { Route } from "lucide-react";

import { StatusPill } from "@/components/ui/telemetry-primitives";
import { useI18n } from "@/i18n";
import {
  formatConsumptionValue,
  formatDateTime,
  formatDistanceKm,
  formatDuration,
  formatMoney,
} from "@/lib/trip-view";
import { cn } from "@/lib/utils";
import type { ConsumptionUnit, TripListItem } from "@/types/trip";

export interface TripListItemCardProps {
  trip: TripListItem;
  selected: boolean;
  consumptionUnit: ConsumptionUnit;
  currency: string;
  onSelect: (tripId: number) => void;
  className?: string;
}

/**
 * Clean Instrument-Cluster history row: left glowing amber bar when selected,
 * title or timestamp, headline distance + consumption in user's unit + duration + cost.
 * Destructive/structural actions (merge, delete) live safely in the detail header.
 */
export function TripListItemCard({
  trip,
  selected,
  consumptionUnit,
  currency,
  onSelect,
  className,
}: TripListItemCardProps) {
  const { t } = useI18n();
  const timestamp = formatDateTime(trip.startTime);

  return (
    <button
      type="button"
      data-testid={`trip-item-${trip.id}`}
      data-selected={selected ? "true" : "false"}
      aria-pressed={selected}
      onClick={() => onSelect(trip.id)}
      className={cn(
        "group relative flex w-full shrink-0 flex-col gap-1.5 rounded-xl border-b border-warm-200/8 px-4 py-3 text-left transition-colors duration-150",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-warm-500/80",
        selected ? "bg-warm-500/[0.09]" : "hover:bg-warm-100/[0.03]",
        className,
      )}
    >
      {/* Glowing left indicator bar */}
      <span
        aria-hidden="true"
        className={cn(
          "absolute inset-y-2.5 left-0 w-[3px] rounded-full transition-opacity duration-150",
          selected
            ? "bg-warm-500 opacity-100 shadow-[0_0_8px_rgba(218,140,5,0.65)]"
            : "bg-warm-100/20 opacity-0 group-hover:opacity-50",
        )}
      />

      {/* Top metadata line */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              "truncate text-sm tracking-wide",
              trip.title ? "font-medium text-warm-100" : "tabular-nums text-warm-100/55",
            )}
          >
            {trip.title ?? timestamp}
          </span>
          {trip.title ? (
            <span className="shrink-0 text-xs tabular-nums text-warm-100/40">{timestamp}</span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {trip.status === "active" ? (
            <StatusPill
              label={t("trip.history.active")}
              toneClassName="border-warm-500/45 bg-warm-500/15 text-warm-300"
              dotClassName="animate-pulse"
            />
          ) : null}
          {trip.isRoadTrip ? (
            <StatusPill
              label={t("trip.history.legs", { count: trip.legs })}
              toneClassName="border-warm-200/20 bg-warm-100/[0.06] text-warm-200/80"
            />
          ) : null}
          <Route
            aria-hidden="true"
            strokeWidth={1.8}
            className={cn(
              "h-3.5 w-3.5",
              trip.hasRoute ? "text-warm-400/70" : "text-warm-100/18",
            )}
          />
        </div>
      </div>

      {/* Main telemetry line */}
      <div className="flex items-baseline justify-between gap-3">
        <div className="flex items-baseline gap-3 tabular-nums">
          <span className="text-2xl font-light leading-none text-warm-50">
            {formatDistanceKm(trip.totalDistanceKm)}
          </span>
          <span className="text-sm text-warm-400">
            {formatConsumptionValue(trip.avgConsumptionLPer100km, consumptionUnit)}
          </span>
        </div>

        <div className="flex items-baseline gap-2.5 text-xs tabular-nums text-warm-100/55">
          <span>{formatDuration(trip.startTime, trip.endTime, t("trip.history.active"))}</span>
          {trip.fuelCost !== null ? (
            <>
              <span className="text-warm-100/25">·</span>
              <span className="text-warm-200/80">{formatMoney(trip.fuelCost, currency)}</span>
            </>
          ) : null}
        </div>
      </div>
    </button>
  );
}
