/**
 * Pure parking-distance sensor (PDC) classification and beep-cadence math.
 *
 * Maps ultrasonic distances in centimetres into the 3D Grand Modus sensor bands
 * (`far` / `mid` / `near`), summarizes closest obstacle & side, and resolves the
 * acoustic cadence for the beeper engine.
 */
import type { ParkingSensorsState } from "@shared/vehicle-types";
import { SENSOR_IDS, type SensorBand, type SensorId } from "@/lib/wireframe/manifest";

export const PDC_MAX_RANGE_CM = 150;
export const PDC_MID_MAX_CM = 95;
export const PDC_NEAR_MAX_CM = 45;
export const PDC_CONTINUOUS_CM = 35;

export type ObstacleSide = "left" | "center" | "right";

export interface ParkingSensorsSummary {
  /** Per-sensor band ready for `WireframeCar.setSensorBand`. */
  bands: Record<SensorId, SensorBand | null>;
  /** Raw distance per rear channel (`null` = clear / out of range). */
  distancesCm: Record<SensorId, number | null>;
  /** Closest detected obstacle across active channels, or `null` when clear. */
  closestCm: number | null;
  /** Highest urgency band across active channels, or `null` when clear. */
  closestBand: SensorBand | null;
  /** General side of the closest obstacle (useful for directional highlights). */
  closestSide: ObstacleSide | null;
  /** True when at least one sensor reports an obstacle within detection range. */
  hasObstacle: boolean;
}

export interface BeepCadence {
  /** Whether sound should be emitted at all. */
  active: boolean;
  /** True below {@link PDC_CONTINUOUS_CM} — emits a continuous tone / rapid hold. */
  continuous: boolean;
  /** Interval in ms between discrete pulses (ignored when `continuous` or `!active`). */
  intervalMs: number;
  /** Normalized urgency `0 … 1` (`0` at 150 cm, `1` at ≤ 35 cm). */
  urgency: number;
}

/** Converts one sensor distance in cm into its 3D model band, or `null` when clear. */
export function distanceToSensorBand(cm: number | null | undefined): SensorBand | null {
  if (cm == null || !Number.isFinite(cm) || cm < 0 || cm > PDC_MAX_RANGE_CM) return null;
  if (cm <= PDC_NEAR_MAX_CM) return "near";
  if (cm <= PDC_MID_MAX_CM) return "mid";
  return "far";
}

const SENSOR_LATERAL_POS = [-1.5, -0.5, 0.5, 1.5] as const;

function resolveClosestSide(posSum: number, count: number): ObstacleSide | null {
  if (count === 0) return null;
  const avg = posSum / count;
  if (avg <= -1) return "left";
  if (avg >= 1) return "right";
  return "center";
}

/** Summarizes rear parking sensor readings into bands, closest distance, and side. */
export function summarizeParkingSensors(
  sensors: ParkingSensorsState | null | undefined,
): ParkingSensorsSummary {
  const rear = sensors?.rear ?? [null, null, null, null];
  const bands = {} as Record<SensorId, SensorBand | null>;
  const distancesCm = {} as Record<SensorId, number | null>;

  let closestCm: number | null = null;
  let tiePosSum = 0;
  let tieCount = 0;

  for (let i = 0; i < SENSOR_IDS.length; i += 1) {
    const id = SENSOR_IDS[i];
    const raw = rear[i];
    const valid =
      typeof raw === "number" && Number.isFinite(raw) && raw >= 0 && raw <= PDC_MAX_RANGE_CM
        ? Math.round(raw)
        : null;
    distancesCm[id] = valid;
    bands[id] = distanceToSensorBand(valid);

    if (valid !== null) {
      const lateralPos = SENSOR_LATERAL_POS[i] ?? 0;
      if (closestCm === null || valid < closestCm) {
        closestCm = valid;
        tiePosSum = lateralPos;
        tieCount = 1;
      } else if (valid === closestCm) {
        tiePosSum += lateralPos;
        tieCount += 1;
      }
    }
  }

  return {
    bands,
    distancesCm,
    closestCm,
    closestBand: distanceToSensorBand(closestCm),
    closestSide: resolveClosestSide(tiePosSum, tieCount),
    hasObstacle: closestCm !== null,
  };
}

/**
 * Resolves the acoustic cadence from the closest detected obstacle distance.
 * Interpolates smoothly from `680 ms` at `150 cm` down to `125 ms` at `36 cm`,
 * switching to continuous below `35 cm`.
 */
export function resolveBeepCadence(closestCm: number | null): BeepCadence {
  if (
    closestCm === null ||
    !Number.isFinite(closestCm) ||
    closestCm < 0 ||
    closestCm > PDC_MAX_RANGE_CM
  ) {
    return { active: false, continuous: false, intervalMs: 0, urgency: 0 };
  }
  if (closestCm <= PDC_CONTINUOUS_CM) {
    return { active: true, continuous: true, intervalMs: 110, urgency: 1 };
  }
  const t = 1 - (closestCm - PDC_CONTINUOUS_CM) / (PDC_MAX_RANGE_CM - PDC_CONTINUOUS_CM);
  const urgency = Math.max(0, Math.min(1, t));
  const intervalMs = Math.round(680 - urgency * (680 - 125));
  return {
    active: true,
    continuous: false,
    intervalMs,
    urgency,
  };
}

/** Visual accent colour matching `BAND_COLOR` in `lib/wireframe/state.ts`. */
export function sensorBandColor(band: SensorBand | null): string {
  switch (band) {
    case "near":
      return "#ef4444";
    case "mid":
      return "#f97316";
    case "far":
      return "#f59e0b";
    default:
      return "#22c55e";
  }
}
