/**
 * Pure numeric, formatting, and exponential smoothing utilities (zero React/DOM dependencies).
 */

/** What `--` stands for: a reading nobody has reported. Never a zero. */
export const NO_READING = "--";

/** Constrains `value` to the inclusive range `[min, max]`. */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Type guard for a usable, finite telemetry reading (`null`, `undefined`, `NaN`, `±Infinity` are rejected). */
export function isFiniteReading(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Formats a numeric reading to fixed `decimals`, or returns `fallback` (`--`) when absent/non-finite. */
export function formatReading(
  value: number | null | undefined,
  decimals = 0,
  fallback = NO_READING,
): string {
  return isFiniteReading(value) ? value.toFixed(decimals) : fallback;
}

export interface SmoothStepResult {
  readonly value: number;
  /** True once the smoothed value has snapped onto `target` so the animation loop can stop. */
  readonly settled: boolean;
}

/**
 * Time-independent exponential smoothing step (`1 - e^(-dt/tau)`).
 * Bridges discrete 4–10 Hz telemetry ticks into fluid 60 fps needle/readout motion and snaps
 * cleanly onto `target` within `epsilon` so idle gauges draw zero CPU.
 */
export function stepSmoothedValue(
  current: number,
  target: number,
  dtMs: number,
  tauMs = 155,
  epsilon = 0.05,
): SmoothStepResult {
  if (!Number.isFinite(target)) return { value: 0, settled: true };
  if (!Number.isFinite(current) || tauMs <= 0) return { value: target, settled: true };
  if (Math.abs(target - current) <= epsilon) return { value: target, settled: true };
  const dt = Math.max(0, Math.min(100, dtMs));
  const alpha = 1 - Math.exp(-dt / tauMs);
  const next = current + (target - current) * alpha;
  if (Math.abs(target - next) <= epsilon) return { value: target, settled: true };
  return { value: next, settled: false };
}
