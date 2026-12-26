/**
 * Pure chassis, steering, gearbox, and ABS wheel-speed calculations for Car → Telemetry Page 5
 * ("Dynamics & chassis").
 *
 * Calibrated for the Renault Grand Modus 1.5 dCi 86 CV (K9K 768) paired with the 5-speed JR5
 * gearbox and 185/60 R15 tyres (~1.894 m rolling circumference).
 */
import { STEERING_RATIO, type VehicleState, type WheelSpeeds } from "@/lib/car/vehicle";

// ---------------------------------------------------------------- gear estimation (JR5 5-speed)

export type ForwardGear = "1" | "2" | "3" | "4" | "5";
export type GearDisplay = "R" | "N" | ForwardGear;

const FORWARD_GEARS: readonly ForwardGear[] = ["1", "2", "3", "4", "5"];

/**
 * Vehicle speed in km/h per 1000 engine RPM for each forward gear on the Grand Modus 1.5 dCi 86 CV
 * (5-speed JR5 gearbox, 185/60 R15 tyres ≈ 1.894 m circumference).
 */
export const JR5_KMH_PER_1000_RPM: Readonly<Record<ForwardGear, number>> = {
  "1": 8.4,
  "2": 15.6,
  "3": 23.8,
  "4": 32.8,
  "5": 42.5,
};

/** Maximum relative deviation from nominal JR5 ratio before falling back to Neutral. */
export const GEAR_RATIO_TOLERANCE = 0.22;
/** Minimum road speed (km/h) required to infer a forward gear from the speed/RPM ratio. */
export const MIN_GEAR_SPEED_KMH = 3;
/** Minimum engine speed (rpm) required to infer a forward gear. */
export const MIN_GEAR_RPM = 600;

/**
 * Estimates the engaged gear from reverse-lamp state, clutch switch, speed, and engine RPM.
 * Returns `"R"` when reverse is engaged, `"N"` while stationary / declutched / below idle / outside
 * ratio tolerance, or `"1"`–`"5"` for the nearest matching JR5 forward ratio.
 */
export function estimateGear(
  vehicle: Pick<VehicleState, "rpm" | "speedKmh" | "reverseGear" | "pedals">,
): GearDisplay {
  if (vehicle.reverseGear) return "R";

  const { speedKmh, rpm, pedals } = vehicle;
  if (
    pedals.clutch ||
    !Number.isFinite(speedKmh) ||
    !Number.isFinite(rpm) ||
    speedKmh < MIN_GEAR_SPEED_KMH ||
    rpm < MIN_GEAR_RPM
  ) {
    return "N";
  }

  const ratio = (speedKmh / rpm) * 1000;
  let bestGear: ForwardGear | null = null;
  let bestError = Number.POSITIVE_INFINITY;

  for (const gear of FORWARD_GEARS) {
    const nominal = JR5_KMH_PER_1000_RPM[gear];
    const relError = Math.abs(ratio - nominal) / nominal;
    if (relError < bestError) {
      bestError = relError;
      bestGear = gear;
    }
  }

  if (bestGear === null || bestError > GEAR_RATIO_TOLERANCE) {
    return "N";
  }
  return bestGear;
}

// ---------------------------------------------------------------- steering

/**
 * Converts steering-wheel angle (`0x0C2`, degrees, negative = left, positive = right) into the
 * approximate front road-wheel angle in degrees, rounded cleanly to 0.1°.
 */
export function steeringRoadAngleDeg(steeringAngleDeg: number): number {
  if (!Number.isFinite(steeringAngleDeg) || steeringAngleDeg === 0) return 0;
  const rounded = Math.round((steeringAngleDeg / STEERING_RATIO) * 10) / 10;
  return rounded === 0 ? 0 : rounded;
}

/**
 * Formats a signed angle in degrees (`0°`, `-45°`, `+45°`). Optional `decimals` supports finer
 * readouts such as road-wheel angles (`-2.8°`).
 */
export function formatSteeringAngle(deg: number, decimals = 0): string {
  if (!Number.isFinite(deg)) return "0°";
  const precision = Math.max(0, Math.trunc(decimals));
  const factor = 10 ** precision;
  const rounded = Math.round(deg * factor) / factor;
  if (rounded === 0) return "0°";
  const sign = rounded > 0 ? "+" : "-";
  const magnitude = precision > 0 ? Math.abs(rounded).toFixed(precision) : String(Math.abs(rounded));
  return `${sign}${magnitude}°`;
}

// ---------------------------------------------------------------- ABS wheel differential

export const WHEEL_IDS = ["fl", "fr", "rl", "rr"] as const;
export type WheelId = (typeof WHEEL_IDS)[number];

/** Maximum wheel-speed spread (km/h) considered significant slip or differential lockup. */
export const WHEEL_SLIP_THRESHOLD_KMH = 3.0;
/** Spread (km/h) above which the UI surfaces the live differential badge. */
export const WHEEL_DIFF_BADGE_THRESHOLD_KMH = 0.5;
/** Per-wheel deviation from the 4-wheel average (km/h) above which a wheel is flagged as slipping. */
export const WHEEL_SLIP_DELTA_KMH = 1.2;
/** Per-wheel deviation from the 4-wheel average (km/h) above which faster/slower tone & delta show. */
export const WHEEL_DIFF_DELTA_KMH = 0.4;

export type WheelTone = "unavailable" | "normal" | "faster" | "slower" | "slip";

export interface WheelClassification {
  readonly speed: number | null;
  readonly delta: number;
  readonly tone: WheelTone;
  readonly showDelta: boolean;
}

export interface WheelSpeedAnalysisUnavailable {
  available: false;
  min: 0;
  max: 0;
  avg: 0;
  maxDeltaKmh: 0;
  slipDetected: false;
  speeds: null;
  deltas: null;
}

export interface WheelSpeedAnalysisAvailable {
  available: true;
  min: number;
  max: number;
  avg: number;
  maxDeltaKmh: number;
  slipDetected: boolean;
  speeds: WheelSpeeds;
  /** Per-wheel deviation from the 4-wheel mean (`speed - avg`), in km/h. */
  deltas: WheelSpeeds;
}

export type WheelSpeedAnalysis = WheelSpeedAnalysisUnavailable | WheelSpeedAnalysisAvailable;

const UNAVAILABLE_WHEELS: WheelSpeedAnalysisUnavailable = {
  available: false,
  min: 0,
  max: 0,
  avg: 0,
  maxDeltaKmh: 0,
  slipDetected: false,
  speeds: null,
  deltas: null,
};

/**
 * Analyses the four ABS wheel-speed sensors (`0x284` / `0x285`) for cornering differential and
 * wheel slip. Returns an unavailable snapshot when the signal is absent or non-finite.
 */
export function analyzeWheelSpeeds(wheels: WheelSpeeds | null): WheelSpeedAnalysis {
  if (!wheels) return UNAVAILABLE_WHEELS;

  const { fl, fr, rl, rr } = wheels;
  if (
    !Number.isFinite(fl) ||
    !Number.isFinite(fr) ||
    !Number.isFinite(rl) ||
    !Number.isFinite(rr)
  ) {
    return UNAVAILABLE_WHEELS;
  }

  const speeds: WheelSpeeds = {
    fl: Math.max(0, fl),
    fr: Math.max(0, fr),
    rl: Math.max(0, rl),
    rr: Math.max(0, rr),
  };

  const min = Math.min(speeds.fl, speeds.fr, speeds.rl, speeds.rr);
  const max = Math.max(speeds.fl, speeds.fr, speeds.rl, speeds.rr);
  const avg = (speeds.fl + speeds.fr + speeds.rl + speeds.rr) / 4;
  const maxDeltaKmh = max - min;

  return {
    available: true,
    min,
    max,
    avg,
    maxDeltaKmh,
    slipDetected: maxDeltaKmh >= WHEEL_SLIP_THRESHOLD_KMH,
    speeds,
    deltas: {
      fl: speeds.fl - avg,
      fr: speeds.fr - avg,
      rl: speeds.rl - avg,
      rr: speeds.rr - avg,
    },
  };
}

/** Classifies a single wheel's speed, deviation from the 4-wheel mean, and visual tone. */
export function classifyWheel(analysis: WheelSpeedAnalysis, id: WheelId): WheelClassification {
  if (!analysis.available) {
    return { speed: null, delta: 0, tone: "unavailable", showDelta: false };
  }
  const speed = analysis.speeds[id];
  const delta = analysis.deltas[id];
  let tone: WheelTone = "normal";
  if (analysis.slipDetected && Math.abs(delta) >= WHEEL_SLIP_DELTA_KMH) {
    tone = "slip";
  } else if (delta >= WHEEL_DIFF_DELTA_KMH) {
    tone = "faster";
  } else if (delta <= -WHEEL_DIFF_DELTA_KMH) {
    tone = "slower";
  }
  return {
    speed,
    delta,
    tone,
    showDelta: Math.abs(delta) >= WHEEL_DIFF_DELTA_KMH,
  };
}
