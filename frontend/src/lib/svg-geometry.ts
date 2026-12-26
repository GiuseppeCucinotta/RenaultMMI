/**
 * Pure 2D SVG geometry helpers (zero React/DOM dependencies):
 * polar/arc dial geometry and gap-aware sparkline path generation.
 */
import { clamp, isFiniteReading } from "@/lib/math";

export interface Point2D {
  readonly x: number;
  readonly y: number;
}

/**
 * Converts a compass-style dial angle (`0°` = 12 o'clock, clockwise positive) at `radius`
 * around `(cx, cy)` into SVG Cartesian coordinates.
 */
export function polarPoint(cx: number, cy: number, radius: number, angleDeg: number): Point2D {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + radius * Math.cos(rad),
    y: cy + radius * Math.sin(rad),
  };
}

const fmtCoord = (value: number): string => {
  const rounded = Number(value.toFixed(2));
  return Object.is(rounded, -0) ? "0" : String(rounded);
};

/**
 * Builds an SVG `d` arc command along a circle of `radius` centred at `(cx, cy)` from
 * `startDeg` to `endDeg` (0° = 12 o'clock, clockwise positive). Returns `""` for a zero span.
 */
export function arcPath(
  cx: number,
  cy: number,
  radius: number,
  startDeg: number,
  endDeg: number,
): string {
  const span = endDeg - startDeg;
  if (!Number.isFinite(span) || Math.abs(span) < 1e-4 || radius <= 0) {
    return "";
  }
  const clampedSpan = clamp(span, -359.99, 359.99);
  const start = polarPoint(cx, cy, radius, startDeg);
  const end = polarPoint(cx, cy, radius, startDeg + clampedSpan);
  const largeArcFlag = Math.abs(clampedSpan) > 180 ? 1 : 0;
  const sweepFlag = clampedSpan >= 0 ? 1 : 0;
  const r = fmtCoord(radius);
  return `M ${fmtCoord(start.x)} ${fmtCoord(start.y)} A ${r} ${r} 0 ${largeArcFlag} ${sweepFlag} ${fmtCoord(end.x)} ${fmtCoord(end.y)}`;
}

/* -------------------------------------------------------------------------- */
/* Gap-aware sparkline geometry                                               */
/* -------------------------------------------------------------------------- */

export interface SparklineOptions {
  width: number;
  height: number;
  min: number;
  max: number;
  /** Slot count for rolling windows; ignored when `align === "stretch"`. */
  capacity?: number;
  /**
   * `"right"` (default) right-aligns a rolling window across `capacity` slots.
   * `"stretch"` spans `values` cleanly across `[0, width]` from first to last sample.
   */
  align?: "right" | "stretch";
}

export interface SparklinePaths {
  stroke: string;
  fill: string;
}

export type SparklinePoint = Point2D;

/** Map a scalar reading onto the sparkline's vertical SVG coordinate (`min` → `height`, `max` → `0`). */
export function sparklineY(value: number, height: number, min: number, max: number): number {
  if (height <= 0 || max <= min) return 0;
  const ratio = (clamp(value, min, max) - min) / (max - min);
  return height - ratio * height;
}

function resolveSparklineSlice(values: readonly (number | null)[], opts: SparklineOptions) {
  const align = opts.align ?? "right";
  if (align === "stretch") {
    const count = values.length;
    return { slice: values, capacity: count, offset: 0 };
  }
  const capacity = opts.capacity ?? values.length;
  const slice = values.length > capacity ? values.slice(values.length - capacity) : values;
  return { slice, capacity, offset: capacity - slice.length };
}

/**
 * Build SVG `d` stroke and area-fill paths for a scalar series.
 *
 * Missing (`null` or non-finite) samples break the polyline with a fresh `M` command and close
 * separate fill polygons so gaps never drop to zero or bridge across unknown data.
 */
export function buildSparklinePaths(
  values: readonly (number | null)[],
  opts: SparklineOptions,
): SparklinePaths {
  const { width, height, min, max } = opts;
  const { slice, capacity, offset } = resolveSparklineSlice(values, opts);
  if (slice.length === 0 || width <= 0 || height <= 0 || max <= min || capacity <= 0) {
    return { stroke: "", fill: "" };
  }

  const stepX = capacity > 1 ? width / (capacity - 1) : 0;
  const runs: Point2D[][] = [];
  let current: Point2D[] = [];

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
  const baseY = fmtCoord(height);

  for (const run of runs) {
    if (run.length === 1) {
      const p = run[0];
      const px = fmtCoord(p.x);
      const py = fmtCoord(p.y);
      strokeParts.push(`M ${px} ${py} L ${px} ${py}`);
      continue;
    }

    const head = run[0];
    const tail = run[run.length - 1];
    const lineSegments = run
      .slice(1)
      .map((p) => `L ${fmtCoord(p.x)} ${fmtCoord(p.y)}`)
      .join(" ");

    strokeParts.push(`M ${fmtCoord(head.x)} ${fmtCoord(head.y)} ${lineSegments}`);
    fillParts.push(
      `M ${fmtCoord(head.x)} ${baseY} L ${fmtCoord(head.x)} ${fmtCoord(head.y)} ${lineSegments} L ${fmtCoord(tail.x)} ${baseY} Z`,
    );
  }

  return {
    stroke: strokeParts.join(" "),
    fill: fillParts.join(" "),
  };
}

/**
 * Coordinates of the latest (rightmost) valid sample in a sparkline, or `null`
 * when no valid point exists. Used to anchor live beacon dots and guide lines.
 */
export function latestSparklinePoint(
  values: readonly (number | null)[],
  opts: SparklineOptions,
): SparklinePoint | null {
  const { width, height, min, max } = opts;
  const { slice, capacity, offset } = resolveSparklineSlice(values, opts);
  if (slice.length === 0 || width <= 0 || height <= 0 || capacity <= 0) return null;

  const slots = Math.max(1, capacity - 1);

  for (let i = slice.length - 1; i >= 0; i -= 1) {
    const raw = slice[i];
    if (!isFiniteReading(raw)) continue;
    const slot = offset + i;
    const x = capacity === 1 ? width : (slot / slots) * width;
    const y = sparklineY(raw, height, min, max);
    return { x: Number(x.toFixed(2)), y: Number(y.toFixed(2)) };
  }

  return null;
}
