/**
 * Shared HTTP/SSE wire contract for the EcoTrainer² eco-driving domain.
 *
 * Imported by both `services/trip-service` and `frontend/` — MUST stay strictly
 * free of Node-only imports (`node:*`) so the browser/renderer bundle stays clean.
 */

import type { TripStatus } from "./trip-types.js";

/* -------------------------------------------------------------------------- */
/* Core vocabulary                                                            */
/* -------------------------------------------------------------------------- */

export type EcoGrade = "excellent" | "good" | "fair" | "poor" | "insufficient";

export type EcoInstantState =
  | "cutoff"
  | "eco"
  | "moderate"
  | "heavy"
  | "braking"
  | "idle"
  | "off";

export type EcoPillarId = "acceleration" | "anticipation" | "shifting" | "smoothness";

export interface EcoScoreBreakdown {
  /** Composite 0..100 score, or `null` when insufficient distance/time was driven. */
  overall: number | null;
  /** Accelerator smoothness and longitudinal acceleration discipline (0..100). */
  acceleration: number | null;
  /** Braking smoothness and coasting / fuel cut-off utilization (0..100). */
  anticipation: number | null;
  /** RPM discipline and cold-engine restraint (0..100), or `null` without RPM data. */
  shifting: number | null;
  /** Cruise speed steadiness and idle time restraint (0..100). */
  smoothness: number | null;
}

export type EcoImpactFactorId =
  | "urban_stop_go"
  | "high_speed"
  | "harsh_acceleration"
  | "harsh_braking"
  | "high_rpm"
  | "excessive_idle"
  | "cold_engine"
  | "climate_load";

export type EcoImpactSeverity = "low" | "medium" | "high";

export type EcoImpactDetailUnit = "pct" | "km" | "min" | "count";

export interface EcoImpactFactor {
  id: EcoImpactFactorId;
  /** Normalized relative contribution (0..100) among active consumption drivers. */
  sharePct: number;
  severity: EcoImpactSeverity;
  /** Estimated extra consumption percentage attributable to this factor. */
  estimatedExtraPct: number;
  /** Quantitative evidence measured during the drive/trip. */
  detailValue: number;
  detailUnit: EcoImpactDetailUnit;
}

export type EcoTipId =
  | "use_cutoff"
  | "ease_acceleration"
  | "anticipate_braking"
  | "shift_earlier"
  | "warm_up_gently"
  | "reduce_highway_speed"
  | "limit_idle"
  | "optimize_climate"
  | "smooth_cruise"
  | "keep_it_up";

export type EcoTipPriority = "high" | "medium" | "low";

export interface EcoTip {
  id: EcoTipId;
  pillar: EcoPillarId | "context";
  priority: EcoTipPriority;
  /** Estimated fuel saving percentage if improved (0 for praise tip). */
  potentialSavingPct: number;
  /** Optional measured metric value for localized interpolation in the renderer. */
  metricValue?: number;
}

/* -------------------------------------------------------------------------- */
/* Additive physical counters (persisted per driving stage)                   */
/* -------------------------------------------------------------------------- */

/**
 * Strictly additive accumulators stored per `stage_id`.
 *
 * Summing counters across any set of stages (one multi-leg trip, a merged trip,
 * or a time window) yields the mathematically exact inputs to `evaluateEco`,
 * `analyzeEcoImpacts` and `generateEcoTips` with zero lossy averaging.
 */
export interface EcoStageCounters {
  movingSeconds: number;
  idleSeconds: number;
  distanceKm: number;
  fuelLiters: number;
  /** Seconds spent in genuine in-gear fuel cut-off (zero/near-zero fuel flow). */
  cutoffSeconds: number;
  /** Kilometres covered in genuine fuel cut-off ("free kilometres"). */
  cutoffDistanceKm: number;
  /** Seconds moving at urban speeds (< 50 km/h). */
  urbanSeconds: number;
  /** Seconds moving at extra-urban speeds (50 .. 95 km/h). */
  extraUrbanSeconds: number;
  /** Seconds moving at highway speeds (> 95 km/h). */
  highwaySeconds: number;
  /** Seconds moving above aerodynamic-drag threshold (> 115 km/h). */
  highSpeedSeconds: number;
  /** Seconds driving with cold coolant (< 65 °C). */
  coldEngineSeconds: number;
  /** Seconds with A/C compressor active while engine running. */
  acSeconds: number;
  /** Seconds with rear defroster active while engine running. */
  defrosterSeconds: number;
  /** Number of positive-acceleration samples observed. */
  accelSamples: number;
  /** Discrete harsh acceleration events (`a > 2.1 m/s²` or `throttle >= 70%`). */
  harshAccelCount: number;
  /** Integrated excess acceleration above smooth threshold (`m/s² · s`). */
  accelPenaltyIntegral: number;
  /** Seconds with brake pedal pressed while moving. */
  brakeSeconds: number;
  /** Discrete braking events. */
  brakeEvents: number;
  /** Discrete harsh braking events (`a < -2.5 m/s²`). */
  harshBrakeCount: number;
  /** Seconds with valid RPM readings while moving. */
  rpmMovingSeconds: number;
  /** Seconds in optimal RPM band (1400 .. 2700 RPM while moving). */
  rpmOptimalSeconds: number;
  /** Seconds above high RPM threshold (> 3300 RPM while moving). */
  rpmHighSeconds: number;
  /** Seconds above cold-engine RPM limit (> 2600 RPM while coolant < 65 °C). */
  rpmColdHighSeconds: number;
  /** Seconds cruising steadily (> 35 km/h without brake). */
  cruiseSeconds: number;
  /** Integrated speed variation during cruise (`|dv/dt| · dt`, km/h). */
  speedJitterIntegral: number;
  /** Full stop-and-go cycles counted while driving. */
  stopGoCount: number;
}

/* -------------------------------------------------------------------------- */
/* Derived stats, timeline & live snapshot                                    */
/* -------------------------------------------------------------------------- */

export interface EcoStats {
  distanceKm: number;
  fuelLiters: number;
  avgConsumptionLPer100km: number | null;
  avgConsumptionKmPerL: number | null;
  movingSeconds: number;
  idleSeconds: number;
  cutoffSeconds: number;
  cutoffDistanceKm: number;
  /** Share of moving distance covered in fuel cut-off (0..100). */
  cutoffPct: number;
  harshAccelCount: number;
  harshBrakeCount: number;
  rpmOptimalPct: number | null;
  idlePct: number;
  urbanPct: number;
  extraUrbanPct: number;
  highwayPct: number;
  highSpeedPct: number;
  acPct: number;
  coldPct: number;
}

export interface EcoTimelinePoint {
  /** Seconds elapsed since the start of the session. */
  offsetSeconds: number;
  /** Local driving efficiency score (0..100) for this bucket. */
  score: number;
  /** Mean speed in km/h during this bucket. */
  speedKmh: number;
  /** Share of bucket spent in fuel cut-off (0..100). */
  cutoffPct: number;
  state: EcoInstantState;
  /** Mean accelerator pedal position (0..100%), reconstructed from CAN `0x181`. */
  throttlePct?: number | null;
  /** Mean engine speed in RPM, reconstructed from CAN `0x181`. */
  rpm?: number | null;
  /** Mean instantaneous consumption (L/100km), reconstructed from CAN `0x551` + ABS speed. */
  instantLPer100km?: number | null;
  /** Share of bucket with brake pedal pressed (0..100%), from CAN `0x354`. */
  brakePct?: number;
  /** Peak positive longitudinal acceleration in this bucket (m/s²). */
  peakAccelMps2?: number;
  /** True when at least one harsh acceleration or harsh braking event occurred in this bucket. */
  harshEvent?: boolean;
}

export interface EcoLiveSnapshot {
  instantState: EcoInstantState;
  speedKmh: number | null;
  rpm: number | null;
  throttlePct: number | null;
  brake: boolean;
  clutch: boolean;
  inCutoff: boolean;
  fuelRateLph: number | null;
  instantLPer100km: number | null;
  coolantTempC: number | null;
  acActive: boolean;
  defrosterActive: boolean;
  updatedAt: number;
}

/* -------------------------------------------------------------------------- */
/* HTTP payloads                                                              */
/* -------------------------------------------------------------------------- */

/** `GET /api/eco/session` — current live drive or most recent completed session. */
export interface EcoSessionReport {
  stageId: number | null;
  tripId: number | null;
  isLive: boolean;
  hasData: boolean;
  startedAt: number | null;
  endedAt: number | null;
  scores: EcoScoreBreakdown;
  grade: EcoGrade;
  stats: EcoStats;
  live: EcoLiveSnapshot | null;
  impacts: EcoImpactFactor[];
  tips: EcoTip[];
  timeline: EcoTimelinePoint[];
}

/** `GET /api/eco/live` — lightweight live status for widgets / quick checks. */
export interface EcoLiveResponse {
  stageId: number | null;
  tripId: number | null;
  isLive: boolean;
  scores: EcoScoreBreakdown;
  grade: EcoGrade;
  cutoffDistanceKm: number;
  live: EcoLiveSnapshot | null;
}

/** Per-stage (single session) entry inside a multi-leg trip report. */
export interface EcoStageSummary {
  stageId: number;
  stageNumber: number;
  startTime: number;
  endTime: number | null;
  distanceKm: number;
  fuelLiters: number;
  avgConsumptionLPer100km: number | null;
  cutoffDistanceKm: number;
  cutoffPct: number;
  scores: EcoScoreBreakdown;
  grade: EcoGrade;
}

/** `GET /api/eco/trips/:id` — full EcoTrainer² report for an entire trip. */
export interface EcoTripReport {
  tripId: number;
  title: string | null;
  startTime: number;
  endTime: number | null;
  status: TripStatus;
  legs: number;
  hasData: boolean;
  scores: EcoScoreBreakdown;
  grade: EcoGrade;
  stats: EcoStats;
  impacts: EcoImpactFactor[];
  tips: EcoTip[];
  stages: EcoStageSummary[];
  /** Combined CAN-reconstructed timeline across the trip's stages (downsampled to <= 40 buckets). */
  timeline: EcoTimelinePoint[];
}

export interface EcoTrendPoint {
  tripId: number;
  timestamp: number;
  label: string;
  overall: number;
  grade: EcoGrade;
  distanceKm: number;
  cutoffDistanceKm: number;
  /** Share of trip distance covered in cut-off (0..100%). */
  cutoffPct: number;
  /** Average fuel consumption in L/100km for cross-referencing against EcoScore. */
  avgConsumptionLPer100km: number | null;
  /** Individual pillar scores for multi-habit trend comparison. */
  acceleration: number | null;
  anticipation: number | null;
  shifting: number | null;
  smoothness: number | null;
  harshAccelCount: number;
  harshBrakeCount: number;
}

export interface EcoTripListEntry {
  tripId: number;
  title: string | null;
  startTime: number;
  endTime: number | null;
  status: TripStatus;
  legs: number;
  distanceKm: number;
  avgConsumptionLPer100km: number | null;
  cutoffDistanceKm: number;
  overall: number | null;
  grade: EcoGrade;
}

/** `GET /api/eco/overview` — period aggregate, trend and scored recent trips. */
export interface EcoOverviewReport {
  preset: string;
  from: number;
  to: number;
  hasData: boolean;
  tripCount: number;
  scores: EcoScoreBreakdown;
  grade: EcoGrade;
  previousOverall: number | null;
  scoreDelta: number | null;
  stats: EcoStats;
  impacts: EcoImpactFactor[];
  tips: EcoTip[];
  trend: EcoTrendPoint[];
  recentTrips: EcoTripListEntry[];
}

/** Compact eco slice pushed inside `TripState` SSE frames. */
export interface TripEcoSseState {
  revision: number;
  liveScore: number | null;
  instantState: EcoInstantState;
  inCutoff: boolean;
}
