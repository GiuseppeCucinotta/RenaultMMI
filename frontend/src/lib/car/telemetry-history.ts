/**
 * Pure telemetry ring buffer, SVG sparkline geometry, and thermal/electrical health classifiers
 * for the Car → Telemetry thermal & history page.
 */
import type { VehicleState } from "@/lib/car/vehicle";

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

export interface SparklineOptions {
  width: number;
  height: number;
  min: number;
  max: number;
  capacity?: number;
}

export interface SparklinePaths {
  stroke: string;
  fill: string;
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

const isFiniteReading = (value: number | null): value is number =>
  typeof value === "number" && Number.isFinite(value);

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

const fmt = (value: number): string => {
  const rounded = Number(value.toFixed(2));
  return Object.is(rounded, -0) ? "0" : String(rounded);
};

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

/** Map a scalar reading onto the sparkline's vertical SVG coordinate (`min` → `height`, `max` → `0`). */
export function sparklineY(value: number, height: number, min: number, max: number): number {
  if (height <= 0 || max <= min) return 0;
  const ratio = (clamp(value, min, max) - min) / (max - min);
  return height - ratio * height;
}

/**
 * Build right-aligned SVG `d` paths for a rolling sparkline window.
 *
 * New samples stream in from the right edge (`x = width`) across `capacity` slots. Missing (`null`
 * or non-finite) samples break the polyline with a fresh `M` command and close separate fill
 * polygons so gaps never drop to zero or bridge across unknown data.
 */
export function buildSparklinePaths(
  values: readonly (number | null)[],
  opts: SparklineOptions,
): SparklinePaths {
  const { width, height, min, max } = opts;
  const capacity = opts.capacity ?? HISTORY_CAPACITY;
  if (values.length === 0 || width <= 0 || height <= 0 || max <= min || capacity <= 0) {
    return { stroke: "", fill: "" };
  }

  const slice = values.length > capacity ? values.slice(values.length - capacity) : values;
  const offset = capacity - slice.length;
  const stepX = capacity > 1 ? width / (capacity - 1) : 0;

  interface Point {
    x: number;
    y: number;
  }

  const runs: Point[][] = [];
  let current: Point[] = [];

  for (let i = 0; i < slice.length; i += 1) {
    const raw = slice[i];
    if (!isFiniteReading(raw)) {
      if (current.length > 0) {
        runs.push(current);
        current = [];
      }
      continue;
    }
    const slot = offset + i;
    const x = capacity > 1 ? slot * stepX : width;
    const y = sparklineY(raw, height, min, max);
    current.push({ x, y });
  }
  if (current.length > 0) {
    runs.push(current);
  }

  if (runs.length === 0) {
    return { stroke: "", fill: "" };
  }

  const strokeParts: string[] = [];
  const fillParts: string[] = [];
  const baseY = fmt(height);

  for (const run of runs) {
    if (run.length === 1) {
      const p = run[0];
      const px = fmt(p.x);
      const py = fmt(p.y);
      strokeParts.push(`M ${px} ${py} L ${px} ${py}`);
      continue;
    }

    const head = run[0];
    const tail = run[run.length - 1];
    const lineSegments = run
      .slice(1)
      .map((p) => `L ${fmt(p.x)} ${fmt(p.y)}`)
      .join(" ");

    strokeParts.push(`M ${fmt(head.x)} ${fmt(head.y)} ${lineSegments}`);
    fillParts.push(
      `M ${fmt(head.x)} ${baseY} L ${fmt(head.x)} ${fmt(head.y)} ${lineSegments} L ${fmt(tail.x)} ${baseY} Z`,
    );
  }

  return {
    stroke: strokeParts.join(" "),
    fill: fillParts.join(" "),
  };
}

export interface SparklinePoint {
  readonly x: number;
  readonly y: number;
}

/**
 * Coordinates of the latest (rightmost) valid sample in a right-aligned sparkline, or `null`
 * when no valid point exists. Used to anchor the live beacon dot and current-value guide line.
 */
export function latestSparklinePoint(
  values: readonly (number | null)[],
  opts: SparklineOptions,
): SparklinePoint | null {
  const { width, height, min, max } = opts;
  const capacity = opts.capacity ?? HISTORY_CAPACITY;
  if (values.length === 0 || width <= 0 || height <= 0 || capacity <= 0) return null;

  const slice = values.length > capacity ? values.slice(values.length - capacity) : values;
  const slots = Math.max(1, capacity - 1);
  const startSlot = capacity - slice.length;

  for (let i = slice.length - 1; i >= 0; i--) {
    const raw = slice[i];
    if (raw === null || !Number.isFinite(raw)) continue;
    const slot = startSlot + i;
    const x = capacity === 1 ? width : (slot / slots) * width;
    const y = sparklineY(raw, height, min, max);
    return { x: Number(x.toFixed(2)), y: Number(y.toFixed(2)) };
  }

  return null;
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
