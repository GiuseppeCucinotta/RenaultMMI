/**
 * The trip domain's vocabulary.
 *
 * Wire types live in `services/shared/trip-types.ts` (browser-safe, shared with
 * `frontend/src/types/trip.ts`) and are re-exported here under the service's
 * internal aliases so nothing in the service has to duplicate them.
 */

import {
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
  type TripIngestStatus,
  type TripMetric,
  type TripPreferences,
  type TripRecord,
  type TripSeries,
  type TripSeriesBucket,
  type TripStage,
  type TripState,
  type TripStats,
  type TripStatus,
  type TripSummaryCards,
  type TripTrend,
} from "../shared/trip-types.js";

export {
  DEFAULT_TRIP_PREFERENCES as DEFAULT_PREFERENCES,
  type BucketGranularity,
  type Consumption,
  type ConsumptionUnit,
  type FuelEventRecord,
  type FuelEventSource,
  type FuelPriceRecord,
  type LatestFuelPriceSummary,
  type SummaryInsights,
  type TrendDirection,
  type TripBounds as TripBoundingBox,
  type TripCoordinate as StoredCoordinate,
  type TripCoordinates as CoordinatePayload,
  type TripIngestStatus,
  type TripMetric as Metric,
  type TripPreferences,
  type TripRecord,
  type TripSeries as Series,
  type TripSeriesBucket as SeriesBucket,
  type TripStage as StageRecord,
  type TripState,
  type TripStats,
  type TripStatus,
  type TripSummaryCards as SummaryCardSet,
  type TripTrend as Trend,
};

/* -------------------------------------------------------------------------- */
/* Input samples (service-only)                                               */
/* -------------------------------------------------------------------------- */

/**
 * One instant of vehicle telemetry.
 *
 * Every field except `timestamp` and `ignition` may be `null` when the source
 * cannot measure it. The engine degrades per-field instead of per-sample: a
 * vehicle with no fuel sensor still gets distance, speed and time.
 */
export interface VehicleSample {
  timestamp: number;
  odometerKm: number | null;
  speedKmh: number | null;
  /** Tank contents in litres; level *decreases* measure fuel burned. */
  fuelLevelLiters: number | null;
  /** Instantaneous flow in litres/hour; preferred over the level when present. */
  fuelFlowLph: number | null;
  ignition: boolean;
  engineRpm: number | null;
}

/** One GPS fix. Arrives through the same port shape as vehicle samples. */
export interface LocationSample {
  timestamp: number;
  lat: number;
  lon: number;
  speedKmh: number | null;
  headingDeg: number | null;
  fixQuality: number | null;
}

/** Aggregates of one driving stage, as persisted in `trip_stages`. */
export interface StageAggregates {
  distanceKm: number;
  fuelLiters: number;
  avgConsumptionLPer100km: number | null;
  idleSeconds: number;
  movingSeconds: number;
  maxSpeedKmh: number | null;
  avgSpeedKmh: number | null;
  startOdometerKm: number | null;
  endOdometerKm: number | null;
}

/** Store-level trip detail before `TripQueryService` attaches `stats` and `hasRoute`. */
export interface TripDetail extends TripRecord {
  stages: TripStage[];
  legs: number;
  avgConsumptionLPer100km: number | null;
  avgConsumptionKmPerL: number | null;
}
