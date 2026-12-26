/**
 * Pure telemetry ring buffer, SVG sparkline geometry, and thermal/electrical health classifiers
 * for the Car → Telemetry thermal & history page.
 */
import type { VehicleState } from "@/lib/car/vehicle";
import { clamp, isFiniteReading } from "@/lib/math";
import {
  buildSparklinePaths as buildSharedSparklinePaths,
  latestSparklinePoint as latestSharedSparklinePoint,
  sparklineY,
  type SparklineOptions,
  type SparklinePaths,
  type SparklinePoint,
} from "@/lib/svg-geometry";

export { sparklineY, type SparklineOptions, type SparklinePaths, type SparklinePoint };

/** Fixed 60-second rolling window sampled at 1 Hz. */
export const HISTORY_CAPACITY = 60;

/** Sampling cadence for the telemetry history buffer (1 Hz). */
export const SAMPLE_INTERVAL_MS = 1000;

/** Range represented by the coolant thermal progress bar (°C). */
export const COOLANT_PROGRESS_MIN_C = 40;
export const COOLANT_PROGRESS_MAX_C = 120;

export interface TelemetrySample {
  rpm: number;
  engineLoadPct: number | null;
  fuelRateLph: number | null;
  coolantTempC: number | null;
  intakeTempC: number | null;
  outsideTempC: number | null;
}

export type CoolantStatus = "unknown" | "cold" | "optimal" | "hot";
export type OutsideStatus = "unknown" | "freezing" | "normal" | "hot";
export type IntakeStatus = "unknown" | "normal" | "warm";
export type BatteryStatus =
  | "unknown"
  | "low"
  | "ok"
  | "high"
  | "charging"
  | "alternatorLow"
  | "overvoltage";

/** Snapshot the charted telemetry fields from the live vehicle state. */
export function sampleFromVehicle(vehicle: VehicleState): TelemetrySample {
  return {
    rpm: vehicle.rpm,
    engineLoadPct: vehicle.engineLoadPct,
    fuelRateLph: vehicle.fuelRateLph,
    coolantTempC: vehicle.coolantTempC,
    intakeTempC: vehicle.intakeTempC,
    outsideTempC: vehicle.outsideTempC,
  };
}

/**
 * Pure circular-buffer append: returns a new array containing the most recent `capacity` samples
 * without mutating the input.
 */
export function appendHistory(
  samples: readonly TelemetrySample[],
  next: TelemetrySample,
  capacity: number = HISTORY_CAPACITY,
): TelemetrySample[] {
  if (capacity <= 0) return [];
  const start = Math.max(0, samples.length - (capacity - 1));
  return [...samples.slice(start), next];
}

/**
 * Build right-aligned SVG `d` paths for a rolling 60 s sparkline window.
 * Delegates to the shared `lib/svg-geometry` builder with `HISTORY_CAPACITY` default.
 */
export function buildSparklinePaths(
  values: readonly (number | null)[],
  opts: SparklineOptions,
): SparklinePaths {
  return buildSharedSparklinePaths(values, {
    ...opts,
    capacity: opts.capacity ?? HISTORY_CAPACITY,
    align: opts.align ?? "right",
  });
}

/**
 * Coordinates of the latest (rightmost) valid sample in a rolling 60 s sparkline.
 * Delegates to the shared `lib/svg-geometry` helper with `HISTORY_CAPACITY` default.
 */
export function latestSparklinePoint(
  values: readonly (number | null)[],
  opts: SparklineOptions,
): SparklinePoint | null {
  return latestSharedSparklinePoint(values, {
    ...opts,
    capacity: opts.capacity ?? HISTORY_CAPACITY,
    align: opts.align ?? "right",
  });
}

/** Classify engine coolant temperature (°C): `< 75` cold, `75..98` optimal, `> 98` hot. */
export function coolantStatus(tempC: number | null): CoolantStatus {
  if (!isFiniteReading(tempC)) return "unknown";
  if (tempC < 75) return "cold";
  if (tempC <= 98) return "optimal";
  return "hot";
}

/** Normalized `0..1` position of coolant temperature across `40..120 °C`. */
export function coolantProgress(tempC: number | null): number {
  if (!isFiniteReading(tempC)) return 0;
  return clamp(
    (tempC - COOLANT_PROGRESS_MIN_C) / (COOLANT_PROGRESS_MAX_C - COOLANT_PROGRESS_MIN_C),
    0,
    1,
  );
}

/** Classify exterior ambient temperature (°C): `<= 3` freezing (ice risk), `<= 32` normal, `> 32` hot. */
export function outsideStatus(tempC: number | null): OutsideStatus {
  if (!isFiniteReading(tempC)) return "unknown";
  if (tempC <= 3) return "freezing";
  if (tempC <= 32) return "normal";
  return "hot";
}

/** Classify intake air temperature (°C): `> 50` indicates heat soak (`warm`). */
export function intakeStatus(tempC: number | null): IntakeStatus {
  if (!isFiniteReading(tempC)) return "unknown";
  return tempC > 50 ? "warm" : "normal";
}

/**
 * Classify 12 V battery / alternator health from voltage, engine speed, and optional CAN
 * `ENGINE_RUNNING` flag (authoritative when supplied; otherwise inferred from `rpm > 0`).
 *
 * - Engine off: `< 12.1` low, `<= 12.9` ok, `> 12.9` high.
 * - Engine running: `< 13.2` alternatorLow, `<= 14.8` charging, `> 14.8` overvoltage.
 */
export function batteryStatus(
  volts: number | null,
  rpm: number,
  engineRunning?: boolean,
): BatteryStatus {
  if (!isFiniteReading(volts)) return "unknown";
  const running = engineRunning !== undefined ? engineRunning : rpm > 0;
  if (running) {
    if (volts < 13.2) return "alternatorLow";
    if (volts <= 14.8) return "charging";
    return "overvoltage";
  }
  if (volts < 12.1) return "low";
  if (volts <= 12.9) return "ok";
  return "high";
}
