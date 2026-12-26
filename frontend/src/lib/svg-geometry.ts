/**
 * Pure 2D polar/arc SVG geometry helpers (zero React/DOM dependencies).
 */
import { clamp } from "@/lib/math";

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

const fmtCoord = (value: number) => Number(value.toFixed(2));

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
