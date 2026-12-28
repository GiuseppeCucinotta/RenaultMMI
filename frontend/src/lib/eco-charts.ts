/**
 * Pure geometry and CAN cross-correlation helpers for `EcoChartsPanel`.
 */

import type { EcoTimelinePoint } from "@/types/eco";

export interface ChartCoord {
  readonly x: number;
  readonly y: number;
}

export interface CanCorrelationSummary {
  /** Mean consumption (L/100km) during heavy/moderate throttle (>= 40%). */
  readonly loadConsumptionL100: number | null;
  /** Mean consumption (L/100km) during gentle cruising (throttle > 0 and < 40%, not cut-off). */
  readonly cruiseConsumptionL100: number | null;
  /** Mean consumption (L/100km) during active cut-off buckets (>= 35% cut-off). */
  readonly cutoffConsumptionL100: number | null;
  /** Multiplier of load consumption over gentle cruise (e.g. 2.2x). */
  readonly loadMultiplier: number | null;
  /** Share of timeline buckets where fuel cut-off was active (>= 25%). */
  readonly cutoffBucketsPct: number;
  readonly peakThrottlePct: number | null;
  readonly peakConsumptionL100: number | null;
  readonly peakRpm: number | null;
  readonly harshBucketCount: number;
}

/** Formats session elapsed seconds as `MM:SS` or `H:MM:SS`. */
export function formatOffsetTime(offsetSeconds: number): string {
  const total = Math.max(0, Math.round(offsetSeconds));
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

/** Builds a clean SVG polyline path (`M x y L ...`) skipping null gaps. */
export function buildLinePath(points: readonly (ChartCoord | null)[]): string {
  const parts: string[] = [];
  let penDown = false;
  for (const pt of points) {
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) {
      penDown = false;
      continue;
    }
    parts.push(`${penDown ? "L" : "M"} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`);
    penDown = true;
  }
  return parts.join(" ");
}

/** Builds a closed SVG area path grounded to `baselineY` across contiguous segments. */
export function buildAreaPath(
  points: readonly (ChartCoord | null)[],
  baselineY: number,
): string {
  const segments: ChartCoord[][] = [];
  let current: ChartCoord[] = [];
  for (const pt of points) {
    if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
      current.push(pt);
    } else if (current.length > 0) {
      segments.push(current);
      current = [];
    }
  }
  if (current.length > 0) segments.push(current);

  const parts: string[] = [];
  for (const seg of segments) {
    if (seg.length < 2) continue;
    parts.push(`M ${seg[0].x.toFixed(1)} ${baselineY.toFixed(1)}`);
    for (const pt of seg) {
      parts.push(`L ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`);
    }
    parts.push(`L ${seg[seg.length - 1].x.toFixed(1)} ${baselineY.toFixed(1)} Z`);
  }
  return parts.join(" ");
}

/** Maps a pointer X position inside `[padLeft, width - padRight]` to the nearest data index. */
export function indexFromPointerX(
  clientX: number,
  rectLeft: number,
  rectWidth: number,
  count: number,
  padLeftRatio = 0,
  padRightRatio = 0,
): number {
  if (count <= 1 || rectWidth <= 0) return 0;
  const usableLeft = rectLeft + rectWidth * padLeftRatio;
  const usableWidth = Math.max(1, rectWidth * (1 - padLeftRatio - padRightRatio));
  const ratio = Math.min(1, Math.max(0, (clientX - usableLeft) / usableWidth));
  return Math.round(ratio * (count - 1));
}

/**
 * Reconstructs cross-channel CAN correlations from a session/trip timeline:
 * compares real fuel consumption under heavy throttle vs gentle cruise vs cut-off.
 */
export function summarizeCanCorrelation(
  points: readonly EcoTimelinePoint[],
): CanCorrelationSummary {
  if (points.length === 0) {
    return {
      loadConsumptionL100: null,
      cruiseConsumptionL100: null,
      cutoffConsumptionL100: null,
      loadMultiplier: null,
      cutoffBucketsPct: 0,
      peakThrottlePct: null,
      peakConsumptionL100: null,
      peakRpm: null,
      harshBucketCount: 0,
    };
  }

  let loadSum = 0;
  let loadCount = 0;
  let cruiseSum = 0;
  let cruiseCount = 0;
  let cutoffConsSum = 0;
  let cutoffConsCount = 0;
  let cutoffBuckets = 0;
  let peakThrottle: number | null = null;
  let peakCons: number | null = null;
  let peakRpm: number | null = null;
  let harshCount = 0;

  for (const pt of points) {
    const cons =
      typeof pt.instantLPer100km === "number" && Number.isFinite(pt.instantLPer100km)
        ? pt.instantLPer100km
        : null;
    const throttle =
      typeof pt.throttlePct === "number" && Number.isFinite(pt.throttlePct)
        ? pt.throttlePct
        : null;
    const rpm = typeof pt.rpm === "number" && Number.isFinite(pt.rpm) ? pt.rpm : null;

    if (pt.cutoffPct >= 25) cutoffBuckets += 1;
    if (pt.harshEvent) harshCount += 1;
    if (throttle !== null) {
      peakThrottle = peakThrottle === null ? throttle : Math.max(peakThrottle, throttle);
    }
    if (cons !== null) {
      peakCons = peakCons === null ? cons : Math.max(peakCons, cons);
    }
    if (rpm !== null) {
      peakRpm = peakRpm === null ? rpm : Math.max(peakRpm, rpm);
    }

    if (cons !== null) {
      if (pt.cutoffPct >= 35) {
        cutoffConsSum += cons;
        cutoffConsCount += 1;
      } else if (throttle !== null && throttle >= 40) {
        loadSum += cons;
        loadCount += 1;
      } else if (throttle !== null && throttle > 0 && throttle < 40 && pt.speedKmh >= 20) {
        cruiseSum += cons;
        cruiseCount += 1;
      }
    }
  }

  const loadConsumptionL100 = loadCount > 0 ? round1(loadSum / loadCount) : null;
  const cruiseConsumptionL100 = cruiseCount > 0 ? round1(cruiseSum / cruiseCount) : null;
  const cutoffConsumptionL100 = cutoffConsCount > 0 ? round1(cutoffConsSum / cutoffConsCount) : null;
  const loadMultiplier =
    loadConsumptionL100 !== null &&
    cruiseConsumptionL100 !== null &&
    cruiseConsumptionL100 > 0.5
      ? round1(loadConsumptionL100 / cruiseConsumptionL100)
      : null;

  return {
    loadConsumptionL100,
    cruiseConsumptionL100,
    cutoffConsumptionL100,
    loadMultiplier,
    cutoffBucketsPct: Math.round((cutoffBuckets / points.length) * 100),
    peakThrottlePct: peakThrottle !== null ? Math.round(peakThrottle) : null,
    peakConsumptionL100: peakCons !== null ? round1(peakCons) : null,
    peakRpm: peakRpm !== null ? Math.round(peakRpm) : null,
    harshBucketCount: harshCount,
  };
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}
