/**
 * Shared HTTP/SSE wire contract for the Trip Computer and Trip History domain.
 *
 * Imported by both `services/trip-service` and `frontend/` — MUST stay strictly
 * free of Node-only imports (`node:*`) so the renderer bundle stays clean.
 */

import type { EcoGrade, TripEcoSseState } from "./eco-types.js";

/* -------------------------------------------------------------------------- */
/* Preferences                                                                */
/* -------------------------------------------------------------------------- */

export type ConsumptionUnit = "l_per_100km" | "km_per_l";

export interface TripPreferences {
  consumptionUnit: ConsumptionUnit;
  currency: string;
  homeGeofenceLat: number | null;
  homeGeofenceLon: number | null;
  homeGeofenceRadiusM: number;
  /** Ignition-off dwell that closes a driving stage. */
  stageDwellMinutes: number;
  /** Maximum layover that still counts as one multi-stage road trip. */
  layoverHours: number;
}

export const DEFAULT_TRIP_PREFERENCES: TripPreferences = {
  consumptionUnit: "l_per_100km",
  currency: "EUR",
  homeGeofenceLat: null,
  homeGeofenceLon: null,
  homeGeofenceRadiusM: 200,
  stageDwellMinutes: 15,
  layoverHours: 18,
};

/* -------------------------------------------------------------------------- */
/* Calculated metrics & Trip Computer                                         */
/* -------------------------------------------------------------------------- */

/** Average consumption expressed both ways; the renderer picks by preference. */
export interface Consumption {
  lPer100km: number | null;
  kmPerL: number | null;
}

export type TrendDirection = "up" | "down" | "neutral";

/**
 * Comparison of a period against the immediately preceding period of equal
 * length. `comparable` is false when the previous period has no data at all, so
 * the UI can show `--` instead of inventing a `+0` that looks like a real
 * "unchanged".
 */
export interface TripTrend {
  delta: number | null;
  direction: TrendDirection;
  comparable: boolean;
  previousValue: number | null;
}

/** One Trip Computer card: value plus its comparison. */
export interface TripMetric {
  value: number | null;
  /** Canonical unit id: `km`, `l`, `l_per_100km`, `km_per_l`, or ISO currency code. */
  unit: string;
  /** Backend-formatted display string, or "--" when there is no data. */
  formatted: string;
  trend: TripTrend;
}

export interface TripSummaryCards {
  distance: TripMetric;
  liters: TripMetric;
  spent: TripMetric;
  avgConsumption: TripMetric;
}

export interface LatestFuelPriceSummary {
  pricePerLiter: number;
  currency: string;
  timestamp: number;
}

/** Additional backend-computed aggregates for the selected Trip Computer window. */
export interface SummaryInsights {
  tripCount: number;
  avgTripDistanceKm: number | null;
  avgSpeedKmh: number | null;
  movingSeconds: number;
  idleSeconds: number;
  costPerKm: number | null;
  costPerKmFormatted: string;
  latestFuelPrice: LatestFuelPriceSummary | null;
  pendingRefuels: number;
}

export interface TripPeriod {
  preset: string;
  from: number;
  to: number;
  /** Equally long window immediately before, for the trend. */
  previousFrom: number;
  previousTo: number;
}

export interface TripSummary {
  period: TripPeriod;
  cards: TripSummaryCards;
  hasData: boolean;
  insights?: SummaryInsights;
}

/** One aggregated bucket of the consumption/distance graph. */
export interface TripSeriesBucket {
  start: number;
  end: number;
  distanceKm: number;
  liters: number;
  cost: number | null;
}

export type BucketGranularity = "hour" | "day" | "week";

export interface TripSeries {
  from: number;
  to: number;
  granularity: BucketGranularity;
  buckets: TripSeriesBucket[];
  /** True when every bucket is empty — the renderer draws an empty state. */
  empty: boolean;
}

export interface TripPeriodDescriptor {
  preset: string;
  /** Human label resolved by the service, so the renderer never guesses. */
  label: string;
  from: number;
  to: number;
}

/* -------------------------------------------------------------------------- */
/* Trips & trajectories                                                       */
/* -------------------------------------------------------------------------- */

export type TripStatus = "active" | "completed";

export interface TripStage {
  id: number;
  tripId: number;
  stageNumber: number;
  startTime: number;
  endTime: number | null;
  startLat: number | null;
  startLon: number | null;
  endLat: number | null;
  endLon: number | null;
  distanceKm: number;
  fuelLiters: number;
  avgConsumptionLPer100km: number | null;
  idleSeconds: number;
  movingSeconds: number;
  maxSpeedKmh: number | null;
  avgSpeedKmh: number | null;
  startOdometerKm: number | null;
  endOdometerKm: number | null;
  status: TripStatus;
  /** Decimated point count, for "does this stage have a trajectory". */
  pointCount: number;
}

export interface TripRecord {
  id: number;
  title: string | null;
  startTime: number;
  endTime: number | null;
  totalDistanceKm: number;
  totalFuelLiters: number;
  fuelCost: number | null;
  isRoadTrip: boolean;
  status: TripStatus;
  startOdometerKm: number | null;
  endOdometerKm: number | null;
}

export interface TripListItem extends TripRecord {
  /** Number of stages; more than one means an expandable road trip. */
  legs: number;
  avgConsumptionLPer100km: number | null;
  avgConsumptionKmPerL: number | null;
  /** True when the trip has a stored trajectory to draw. */
  hasRoute: boolean;
  /** Overall EcoTrainer² score for the trip (0..100), if eco telemetry was captured. */
  ecoScore?: number | null;
  /** EcoTrainer² grade matching `ecoScore`. */
  ecoGrade?: EcoGrade | null;
}

export interface TripStats {
  idleSeconds: number;
  movingSeconds: number;
  avgSpeedKmh: number | null;
  maxSpeedKmh: number | null;
  avgConsumptionLPer100km: number | null;
  avgConsumptionKmPerL: number | null;
}

export interface TripDetail extends TripListItem {
  stages: TripStage[];
  stats: TripStats;
}

export interface TripListBody {
  trips: TripListItem[];
  total: number;
}

export interface TripBounds {
  minLat: number;
  minLon: number;
  maxLat: number;
  maxLon: number;
}

/**
 * One stored trajectory point. Decimated before insertion, so this is what the
 * map draws without further processing; `speedKmh` and `consumption` travel
 * along for the route's heat overlay.
 */
export interface TripCoordinate {
  timestamp: number;
  lat: number;
  lon: number;
  speedKmh: number | null;
  consumptionLPer100km: number | null;
}

export interface TripCoordinates {
  tripId: number;
  points: TripCoordinate[];
  bounds: TripBounds | null;
}

/* -------------------------------------------------------------------------- */
/* Fuel                                                                       */
/* -------------------------------------------------------------------------- */

export type FuelEventSource = "detected" | "manual";

export interface FuelEventRecord {
  id: number;
  tripId: number | null;
  stageId: number | null;
  timestamp: number;
  litersAdded: number;
  levelBeforeL: number | null;
  levelAfterL: number | null;
  source: FuelEventSource;
  confirmed: boolean;
}

export interface FuelPriceRecord {
  id: number;
  timestamp: number;
  pricePerLiter: number;
  currency: string;
}

/* -------------------------------------------------------------------------- */
/* Service state (SSE payload)                                                */
/* -------------------------------------------------------------------------- */

export interface TripIngestStatus {
  /** Epoch ms of the most recent accepted sample, or null before the first. */
  lastSampleAt: number | null;
  /** Epoch ms of the most recent accepted GPS fix, or null before the first. */
  lastLocationAt?: number | null;
  /** True when a development simulator is driving the engine. */
  simulation: boolean;
  /** False when no location source is attached. */
  locationAttached: boolean;
  /** True when the live GPS adapter (`gpsd`) is currently connected, or when simulating. */
  gpsConnected?: boolean;
  vehicleSamples: number;
  locationSamples: number;
  /** Trip/stage currently open, if the vehicle is in one. */
  activeTripId: number | null;
  activeStageId: number | null;
  /** Pending refuels waiting for a price. */
  pendingRefuels: number;
}

export interface TripLiveTotals {
  tripId: number;
  stageId: number;
  startTime: number;
  distanceKm: number;
  liters: number;
  movingSeconds: number;
}

/** `/api/status` response shape. */
export interface TripStatusReport extends TripIngestStatus {
  tripCount: number;
  preferences: TripPreferences;
  live?: TripLiveTotals | null;
}

/** `GET /api/trips/current-summary` response shape. */
export interface CurrentTripSummaryResponse {
  summary: {
    tripId: number | null;
    distanceKm: number;
    liters: number;
    avgSpeedKmh: number | null;
    avgConsumptionLPer100km: number | null;
    avgConsumptionKmPerL: number | null;
    isLive: boolean;
    ecoScore?: number | null;
    ecoGrade?: EcoGrade | null;
    cutoffDistanceKm?: number | null;
  } | null;
}

/**
 * The SSE/`/api/state` frame. Deliberately small and stable: trip lists and
 * trajectories are fetched on demand rather than pushed on every sample.
 */
export interface TripState {
  status: TripIngestStatus;
  preferences: TripPreferences;
  /** Counts, so an open app notices a new trip without refetching the list. */
  tripCount: number;
  /**
   * Moves on every explicit data mutation (refuel price confirmed, manual refuel,
   * trip renamed/deleted/merged/split) so open views stay fresh over SSE.
   */
  dataRevision?: number;
  /**
   * Maintenance at a glance. The list itself is `GET /api/maintenance`; a screen showing it fetches
   * it again when `revision` moves (any change to an item, or a new odometer reading).
   */
  maintenance: { revision: number; overdue: number; soon: number; odometerKm: number | null };
  /**
   * EcoTrainer² at a glance: live score / cut-off indicator plus a revision counter
   * that bumps when eco session or trip data changes.
   */
  eco?: TripEcoSseState;
}
