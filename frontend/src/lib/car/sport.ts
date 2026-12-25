/**
 * Live power & torque estimation and 270° dial geometry for the Car → Telemetry Sport Displays
 * page (pure).
 *
 * Calibrated to the Renault Grand Modus 1.5 dCi 86 CV (K9K):
 *   - Rated power: 63 kW (86 CV) @ 3750 rpm
 *   - Peak torque: 200 Nm @ 1900 rpm (turbo plateau ~1750–2500 rpm)
 *   - Redline: ~4600 rpm, tapering off past 5200 rpm
 *
 * Signal priority (CAN-first):
 *   1. Real CAN fuel flow (`fuelRateLph` from `0x551`) converted via diesel brake thermal efficiency
 *      and bounded by the 1.5 dCi full-load envelope (+8% headroom).
 *   2. OBD-II calculated engine load (`engineLoadPct`, 0–100%) scaling the full-load torque curve.
 *   3. CAN accelerator pedal (`pedals.throttlePct` from `0x181`) while the engine is running.
 */
import { NO_READING, type VehicleState } from "./vehicle";

/** SI conversion factor: P(kW) = T(Nm) × rpm / 9549. */
export const KW_TORQUE_DIVISOR = 9549;

/** Baseline parasitic/idle diesel fuel flow in L/h (verified ~0.64 L/h at idle on the K9K). */
export const IDLE_FUEL_BASELINE_LPH = 0.6;

/**
 * Net diesel fuel-flow to brake-power factor in kW per L/h
 * (~36% brake thermal efficiency × 9.8 kWh/L diesel LHV → ~18.5 L/h at 63 kW full load).
 */
export const DIESEL_KW_PER_LPH = 3.52;

/** Slight headroom (+8%) above nominal rated curve so cold-air/remap spikes can enter the red zone. */
const FUEL_ENVELOPE_HEADROOM = 1.08;

export interface TorqueCurvePoint {
  readonly rpm: number;
  readonly torqueNm: number;
}

/**
 * Full-load (100% engine load) torque envelope for the 1.5 dCi K9K 86 CV.
 *
 * Points are sorted strictly by `rpm`:
 *   - 200 Nm peak across 1750–1900 rpm with a broad turbo plateau to 2500 rpm
 *   - 160.4 Nm at 3750 rpm → (160.4 × 3750) / 9549 ≈ 63.0 kW (global power peak)
 *   - Tapers smoothly through the ~4600 rpm redline down to 0 Nm at 6000 rpm
 */
export const TORQUE_CURVE_NM: readonly TorqueCurvePoint[] = [
  { rpm: 0, torqueNm: 0 },
  { rpm: 750, torqueNm: 85 },
  { rpm: 1000, torqueNm: 115 },
  { rpm: 1250, torqueNm: 145 },
  { rpm: 1500, torqueNm: 178 },
  { rpm: 1750, torqueNm: 200 },
  { rpm: 1900, torqueNm: 200 },
  { rpm: 2200, torqueNm: 198 },
  { rpm: 2500, torqueNm: 193 },
  { rpm: 3000, torqueNm: 180 },
  { rpm: 3500, torqueNm: 168 },
  { rpm: 3750, torqueNm: 160.4 },
  { rpm: 4000, torqueNm: 148 },
  { rpm: 4300, torqueNm: 130 },
  { rpm: 4600, torqueNm: 105 },
  { rpm: 5000, torqueNm: 65 },
  { rpm: 5500, torqueNm: 20 },
  { rpm: 6000, torqueNm: 0 },
] as const;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** Piecewise-linear full-load torque (Nm) at the given engine speed. */
export function fullLoadTorqueNm(rpm: number): number {
  if (!Number.isFinite(rpm) || rpm <= 0) return 0;
  const last = TORQUE_CURVE_NM[TORQUE_CURVE_NM.length - 1];
  if (rpm >= last.rpm) return last.torqueNm;

  for (let i = 1; i < TORQUE_CURVE_NM.length; i++) {
    const prev = TORQUE_CURVE_NM[i - 1];
    const next = TORQUE_CURVE_NM[i];
    if (rpm <= next.rpm) {
      const span = next.rpm - prev.rpm;
      if (span <= 0) return next.torqueNm;
      const t = (rpm - prev.rpm) / span;
      return prev.torqueNm + t * (next.torqueNm - prev.torqueNm);
    }
  }
  return 0;
}

/** Telemetry signal driving Sport Displays (`null` when no suitable source is available). */
export type SportSource = "fuel" | "load" | "throttle" | null;

export interface SportOutput {
  /** False when no power/torque signal is available; UI shows `--` and parks the needles at zero. */
  available: boolean;
  /** Signal source used for this estimate, or `null` when unavailable. */
  source: SportSource;
  powerKw: number | null;
  torqueNm: number | null;
}

export type SportInput = Pick<VehicleState, "rpm" | "engineLoadPct"> &
  Partial<Pick<VehicleState, "fuelRateLph" | "pedals" | "engineRunning">>;

/**
 * Estimated instantaneous power (kW) and torque (Nm) using CAN-first signal priority:
 *   1. Real CAN fuel flow (`fuelRateLph` from `0x551`)
 *   2. OBD-II calculated engine load (`engineLoadPct`)
 *   3. CAN accelerator pedal (`pedals.throttlePct` from `0x181`) while `engineRunning` is true
 */
export function sportOutput(vehicle: SportInput): SportOutput {
  const rpm = Number.isFinite(vehicle.rpm) && vehicle.rpm > 0 ? vehicle.rpm : 0;

  // Priority 1: Real CAN fuel flow (L/h)
  if (
    vehicle.fuelRateLph !== null &&
    vehicle.fuelRateLph !== undefined &&
    Number.isFinite(vehicle.fuelRateLph)
  ) {
    if (rpm <= 0) {
      return { available: true, source: "fuel", powerKw: 0, torqueNm: 0 };
    }
    const baseline = IDLE_FUEL_BASELINE_LPH * (0.7 + 0.3 * clamp(rpm / 1000, 0, 3));
    const netLph = Math.max(0, vehicle.fuelRateLph - baseline);
    const rawPowerKw = netLph * DIESEL_KW_PER_LPH;
    const maxTorque = fullLoadTorqueNm(rpm);
    const maxPower = (maxTorque * rpm) / KW_TORQUE_DIVISOR;
    const powerKw = clamp(rawPowerKw, 0, maxPower * FUEL_ENVELOPE_HEADROOM);
    const torqueNm = clamp((powerKw * KW_TORQUE_DIVISOR) / rpm, 0, maxTorque * FUEL_ENVELOPE_HEADROOM);
    return { available: true, source: "fuel", powerKw, torqueNm };
  }

  // Priority 2: OBD-II calculated engine load (%)
  if (vehicle.engineLoadPct !== null && Number.isFinite(vehicle.engineLoadPct)) {
    const load = clamp(vehicle.engineLoadPct, 0, 100);
    const torqueNm = fullLoadTorqueNm(rpm) * (load / 100);
    const powerKw = (torqueNm * rpm) / KW_TORQUE_DIVISOR;
    return { available: true, source: "load", powerKw, torqueNm };
  }

  // Priority 3: CAN accelerator pedal while engine is running
  if (
    vehicle.engineRunning === true &&
    vehicle.pedals &&
    Number.isFinite(vehicle.pedals.throttlePct)
  ) {
    const throttle = clamp(vehicle.pedals.throttlePct, 0, 100);
    const torqueNm = fullLoadTorqueNm(rpm) * (throttle / 100);
    const powerKw = (torqueNm * rpm) / KW_TORQUE_DIVISOR;
    return { available: true, source: "throttle", powerKw, torqueNm };
  }

  return { available: false, source: null, powerKw: null, torqueNm: null };
}

export interface SportPeaks {
  powerKw: number | null;
  torqueNm: number | null;
}

export const EMPTY_SPORT_PEAKS: SportPeaks = { powerKw: null, torqueNm: null };

/**
 * Updates session peak-hold values when a new available reading exceeds the recorded maximum.
 * Returns the exact `current` reference when nothing changed so state updates can bail out cleanly.
 */
export function nextSportPeaks(current: SportPeaks, output: SportOutput): SportPeaks {
  if (!output.available || output.powerKw === null || output.torqueNm === null) {
    return current;
  }
  const powerKw = current.powerKw === null ? output.powerKw : Math.max(current.powerKw, output.powerKw);
  const torqueNm = current.torqueNm === null ? output.torqueNm : Math.max(current.torqueNm, output.torqueNm);
  if (powerKw === current.powerKw && torqueNm === current.torqueNm) {
    return current;
  }
  return { powerKw, torqueNm };
}

/** Integer readout string for Sport Displays, or `--` when absent. */
export function formatSportValue(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return NO_READING;
  return String(Math.round(value));
}

/**
 * Hysteresis-stabilized integer rounding for distraction-free driving readouts: once displaying
 * `current`, the reading only steps to a new integer once `next` moves past `0.5 + deadband` from
 * `current`, preventing rapid `34 ↔ 35` flicker when hovering near a `.5` boundary.
 */
export function stableRoundedValue(
  current: number | null,
  next: number | null,
  deadband = 0.35,
): number | null {
  if (next === null || !Number.isFinite(next)) return null;
  if (current === null || !Number.isFinite(current)) return Math.round(next);
  if (Math.abs(next - current) < 0.5 + deadband) return current;
  return Math.round(next);
}

// ---------------------------------------------------------------- gauge geometry

/** Start angle (degrees, 0° = 12 o'clock, positive clockwise) of the 270° dial sweep. */
export const GAUGE_START_DEG = -135;
/** End angle (degrees, 0° = 12 o'clock, positive clockwise) of the 270° dial sweep. */
export const GAUGE_END_DEG = 135;
/** Total angular sweep of each dial in degrees. */
export const GAUGE_SWEEP_DEG = GAUGE_END_DEG - GAUGE_START_DEG;

export interface GaugeSpec {
  readonly max: number;
  readonly rated: number;
  readonly step: number;
  readonly minorPerStep: number;
  readonly unit: string;
}

export const SPORT_GAUGES = {
  power: { max: 70, rated: 63, step: 10, minorPerStep: 2, unit: "kW" },
  torque: { max: 220, rated: 200, step: 40, minorPerStep: 2, unit: "Nm" },
} as const satisfies Record<"power" | "torque", GaugeSpec>;

/** Maps a gauge reading onto the [-135°, +135°] sweep, clamped to [0, max]. */
export function gaugeAngle(value: number, max: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0) {
    return GAUGE_START_DEG;
  }
  const ratio = clamp(value / max, 0, 1);
  return GAUGE_START_DEG + ratio * GAUGE_SWEEP_DEG;
}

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

export interface GaugeTick {
  readonly value: number;
  readonly angleDeg: number;
  readonly major: boolean;
  readonly overRated: boolean;
}

/** Generates major and minor ticks along the dial for a `GaugeSpec`. */
export function gaugeTicks(spec: Pick<GaugeSpec, "max" | "rated" | "step" | "minorPerStep">): GaugeTick[] {
  const minorStep = spec.step / spec.minorPerStep;
  const count = Math.floor(spec.max / minorStep + 1e-6);
  const ticks: GaugeTick[] = [];
  for (let i = 0; i <= count; i++) {
    const value = i * minorStep;
    const major = i % spec.minorPerStep === 0;
    ticks.push({
      value,
      angleDeg: gaugeAngle(value, spec.max),
      major,
      overRated: value > spec.rated,
    });
  }
  return ticks;
}

// ---------------------------------------------------------------- smoothing & BMW F10 6WB focus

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

export interface TickLabelEmphasis {
  /** Proximity spotlight in `[0, 1]`: `1` right under the needle, `0` outside the lens radius. */
  readonly focus: number;
  /** Font scale multiplier (`1.0` at rest up to `~1.52` right under the needle). */
  readonly scale: number;
  /** Final label opacity: passed ticks dim slightly, upcoming ticks stay legible, focused ticks glow at `1`. */
  readonly opacity: number;
  /** True when the needle has already swept past this tick. */
  readonly passed: boolean;
}

/**
 * BMW F10 (6WB Black Panel) dynamic scale lens: as the needle approaches a major scale number,
 * that number strongly magnifies and illuminates, while numbers behind the needle dim noticeably
 * and distant upcoming numbers stay understated so focus stays locked on the live reading.
 */
export function tickLabelEmphasis(
  tickValue: number,
  needleValue: number,
  step: number,
  available: boolean,
): TickLabelEmphasis {
  if (!available || !Number.isFinite(needleValue) || step <= 0) {
    return { focus: 0, scale: 1, opacity: 0.28, passed: false };
  }

  const radius = step * 1.05;
  const dist = Math.abs(tickValue - needleValue);
  const raw = dist >= radius ? 0 : 0.5 * (1 + Math.cos((Math.PI * dist) / radius));
  const focus = raw * raw;
  const passed = tickValue < needleValue - 1e-6;
  const baseOpacity = passed ? 0.16 : 0.36;

  return {
    focus,
    scale: 1 + focus * 0.72,
    opacity: baseOpacity + focus * (1 - baseOpacity),
    passed,
  };
}
