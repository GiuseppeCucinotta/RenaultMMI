/**
 * Renderer trip types: re-exports the shared browser-safe wire contract from
 * `services/shared/trip-types.ts` and adds renderer-only view-state unions.
 */

export {
  DEFAULT_TRIP_PREFERENCES,
  type BucketGranularity,
  type Consumption,
  type ConsumptionUnit,
  type FuelEventRecord,
  type FuelEventSource,
  type FuelPriceRecord,
  type LatestFuelPriceSummary,
  type SummaryInsights,
  type TrendDirection,
  type TripBounds,
  type TripCoordinate,
  type TripCoordinates,
  type TripDetail,
  type TripListBody,
  type TripListItem,
  type TripMetric,
  type TripPeriod,
  type TripPeriodDescriptor,
  type TripPreferences,
  type TripRecord,
  type TripSeries,
  type TripSeriesBucket,
  type TripStage,
  type TripState,
  type TripStats,
  type TripStatus,
  type TripStatusReport as TripIngestStatus,
  type TripSummary,
  type TripSummaryCards,
  type TripTrend,
} from "../../../services/shared/trip-types";

export type TripMode = "service" | "mock" | "loading";

/** A window is either a named preset or an explicit `[from, to)` range. */
export interface TripWindowQuery {
  preset?: string;
  from?: number;
  to?: number;
}

export type TripCardKey = "spent" | "avgConsumption" | "liters" | "distance";
export type TripChartMode = "consumption" | "distance" | "cost" | "liters";
export type RouteMapMode = "route" | "speed" | "consumption";
export type TripFilterType = "all" | "road-trip";
export type TripPeriodFilter = "all" | "7d" | "30d" | "90d";
