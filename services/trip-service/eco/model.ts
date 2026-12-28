/**
 * Pure EcoTrainer² scoring, cut-off detection, consumption-impact attribution
 * and coaching advisor.
 *
 * Strictly free of Node-only imports (`node:*`) so both `trip-service` and the
 * frontend browser mock run the exact same scoring and coaching rules.
 */

import type {
  EcoGrade,
  EcoImpactFactor,
  EcoImpactFactorId,
  EcoImpactSeverity,
  EcoInstantState,
  EcoLiveSnapshot,
  EcoScoreBreakdown,
  EcoStageCounters,
  EcoStats,
  EcoTip,
  EcoTipId,
} from "../../shared/eco-types.js";

/* -------------------------------------------------------------------------- */
/* Sample input & incremental stepper state                                   */
/* -------------------------------------------------------------------------- */

/**
 * High-rate (~4 Hz) telemetry frame consumed by `EcoTracker`.
 *
 * Optional fields degrade gracefully (`null` = sensor unavailable on this source),
 * so both a live Grand Modus CAN bus and the dev simulator feed the exact same path.
 */
export interface EcoTelemetrySample {
  timestamp: number;
  engineRunning: boolean;
  speedKmh: number | null;
  rpm: number | null;
  throttlePct: number | null;
  brake: boolean;
  clutch: boolean;
  fuelRateLph: number | null;
  coolantTempC: number | null;
  airConditioning: boolean;
  rearDefroster: boolean;
}

/** Transient per-session edge-detection state (not persisted). */
export interface EcoStepState {
  lastTimestamp: number | null;
  lastSpeedKmh: number | null;
  smoothedAccelMps2: number;
  inHarshAccel: boolean;
  inBrakeEvent: boolean;
  inHarshBrake: boolean;
  wasStopped: boolean;
  hasMovedSinceStop: boolean;
}

export function createEcoStepState(): EcoStepState {
  return {
    lastTimestamp: null,
    lastSpeedKmh: null,
    smoothedAccelMps2: 0,
    inHarshAccel: false,
    inBrakeEvent: false,
    inHarshBrake: false,
    wasStopped: true,
    hasMovedSinceStop: false,
  };
}

/* -------------------------------------------------------------------------- */
/* Calibrated Grand Modus thresholds                                          */
/* -------------------------------------------------------------------------- */

/** Minimum driving required before an EcoScore is considered meaningful. */
export const ECO_MIN_DISTANCE_KM = 0.15;
export const ECO_MIN_MOVING_SECONDS = 20;

const MOVING_SPEED_KMH = 2.0;
const CUTOFF_MIN_SPEED_KMH = 18.0;
const CUTOFF_MAX_THROTTLE_PCT = 2.5;
const CUTOFF_MIN_RPM = 1150;
const CUTOFF_MAX_FUEL_LPH = 0.35;

const SMOOTH_ACCEL_MPS2 = 1.15;
const HARSH_ACCEL_MPS2 = 2.1;
const HARSH_THROTTLE_PCT = 70;
const HARSH_BRAKE_MPS2 = -2.5;

const RPM_OPTIMAL_MIN = 1400;
const RPM_OPTIMAL_MAX = 2700;
const RPM_HIGH_THRESHOLD = 3300;
const RPM_COLD_HIGH_THRESHOLD = 2600;
const COLD_COOLANT_C = 65;

const URBAN_MAX_KMH = 50;
const EXTRA_URBAN_MAX_KMH = 95;
const HIGH_SPEED_KMH = 115;
const CRUISE_MIN_KMH = 35;

/* -------------------------------------------------------------------------- */
/* Counter helpers (additive monoid)                                          */
/* -------------------------------------------------------------------------- */

export function emptyEcoCounters(): EcoStageCounters {
  return {
    movingSeconds: 0,
    idleSeconds: 0,
    distanceKm: 0,
    fuelLiters: 0,
    cutoffSeconds: 0,
    cutoffDistanceKm: 0,
    urbanSeconds: 0,
    extraUrbanSeconds: 0,
    highwaySeconds: 0,
    highSpeedSeconds: 0,
    coldEngineSeconds: 0,
    acSeconds: 0,
    defrosterSeconds: 0,
    accelSamples: 0,
    harshAccelCount: 0,
    accelPenaltyIntegral: 0,
    brakeSeconds: 0,
    brakeEvents: 0,
    harshBrakeCount: 0,
    rpmMovingSeconds: 0,
    rpmOptimalSeconds: 0,
    rpmHighSeconds: 0,
    rpmColdHighSeconds: 0,
    cruiseSeconds: 0,
    speedJitterIntegral: 0,
    stopGoCount: 0,
  };
}

export function normalizeEcoCounters(raw: Partial<EcoStageCounters> | null | undefined): EcoStageCounters {
  const base = emptyEcoCounters();
  if (!raw || typeof raw !== "object") return base;
  for (const key of Object.keys(base) as (keyof EcoStageCounters)[]) {
    const val = raw[key];
    if (typeof val === "number" && Number.isFinite(val) && val >= 0) {
      base[key] = val;
    }
  }
  return base;
}

export function addEcoCounters(
  a: Readonly<EcoStageCounters>,
  b: Readonly<EcoStageCounters>,
): EcoStageCounters {
  return {
    movingSeconds: a.movingSeconds + b.movingSeconds,
    idleSeconds: a.idleSeconds + b.idleSeconds,
    distanceKm: a.distanceKm + b.distanceKm,
    fuelLiters: a.fuelLiters + b.fuelLiters,
    cutoffSeconds: a.cutoffSeconds + b.cutoffSeconds,
    cutoffDistanceKm: a.cutoffDistanceKm + b.cutoffDistanceKm,
    urbanSeconds: a.urbanSeconds + b.urbanSeconds,
    extraUrbanSeconds: a.extraUrbanSeconds + b.extraUrbanSeconds,
    highwaySeconds: a.highwaySeconds + b.highwaySeconds,
    highSpeedSeconds: a.highSpeedSeconds + b.highSpeedSeconds,
    coldEngineSeconds: a.coldEngineSeconds + b.coldEngineSeconds,
    acSeconds: a.acSeconds + b.acSeconds,
    defrosterSeconds: a.defrosterSeconds + b.defrosterSeconds,
    accelSamples: a.accelSamples + b.accelSamples,
    harshAccelCount: a.harshAccelCount + b.harshAccelCount,
    accelPenaltyIntegral: a.accelPenaltyIntegral + b.accelPenaltyIntegral,
    brakeSeconds: a.brakeSeconds + b.brakeSeconds,
    brakeEvents: a.brakeEvents + b.brakeEvents,
    harshBrakeCount: a.harshBrakeCount + b.harshBrakeCount,
    rpmMovingSeconds: a.rpmMovingSeconds + b.rpmMovingSeconds,
    rpmOptimalSeconds: a.rpmOptimalSeconds + b.rpmOptimalSeconds,
    rpmHighSeconds: a.rpmHighSeconds + b.rpmHighSeconds,
    rpmColdHighSeconds: a.rpmColdHighSeconds + b.rpmColdHighSeconds,
    cruiseSeconds: a.cruiseSeconds + b.cruiseSeconds,
    speedJitterIntegral: a.speedJitterIntegral + b.speedJitterIntegral,
    stopGoCount: a.stopGoCount + b.stopGoCount,
  };
}

export function sumEcoCounters(list: readonly Readonly<EcoStageCounters>[]): EcoStageCounters {
  return list.reduce<EcoStageCounters>((acc, item) => addEcoCounters(acc, item), emptyEcoCounters());
}

/* -------------------------------------------------------------------------- */
/* Real-time detection & incremental counter integration                      */
/* -------------------------------------------------------------------------- */

/**
 * Genuine in-gear fuel cut-off (overrun): engine running, rolling above threshold,
 * clutch engaged (not pressed), throttle released, engine turning above idle,
 * and fuel flow at/near zero when the injector counter is present.
 */
export function isFuelCutoff(sample: EcoTelemetrySample): boolean {
  if (!sample.engineRunning) return false;
  if (sample.speedKmh === null || sample.speedKmh < CUTOFF_MIN_SPEED_KMH) return false;
  if (sample.clutch) return false;
  if (sample.throttlePct !== null && sample.throttlePct > CUTOFF_MAX_THROTTLE_PCT) return false;
  if (sample.rpm !== null && sample.rpm < CUTOFF_MIN_RPM) return false;
  if (sample.fuelRateLph !== null && sample.fuelRateLph > CUTOFF_MAX_FUEL_LPH) return false;
  // Need at least one positive signal confirming closed throttle / zero flow.
  return sample.throttlePct !== null || sample.fuelRateLph !== null;
}

export function classifyInstantState(
  sample: EcoTelemetrySample,
  accelMps2: number,
  inCutoff: boolean,
): EcoInstantState {
  if (!sample.engineRunning) return "off";
  const speed = sample.speedKmh ?? 0;
  if (speed <= MOVING_SPEED_KMH) return "idle";
  if (inCutoff) return "cutoff";
  if (sample.brake || accelMps2 < -1.4) return "braking";
  const highThrottle = sample.throttlePct !== null && sample.throttlePct >= HARSH_THROTTLE_PCT;
  const highRpm = sample.rpm !== null && sample.rpm > RPM_HIGH_THRESHOLD;
  if (accelMps2 >= HARSH_ACCEL_MPS2 || highThrottle || highRpm) return "heavy";
  if (
    accelMps2 >= SMOOTH_ACCEL_MPS2 ||
    (sample.throttlePct !== null && sample.throttlePct >= 45) ||
    speed > HIGH_SPEED_KMH
  ) {
    return "moderate";
  }
  return "eco";
}

export interface StepResult {
  inCutoff: boolean;
  accelMps2: number;
  instantState: EcoInstantState;
  live: EcoLiveSnapshot;
}

/**
 * Mutates `counters` and `state` in place for one incoming telemetry sample.
 * Returns the derived live snapshot for UI feedback.
 */
export function stepEcoCounters(
  counters: EcoStageCounters,
  state: EcoStepState,
  sample: EcoTelemetrySample,
): StepResult {
  const speed = sample.speedKmh ?? 0;
  const dtRaw =
    state.lastTimestamp !== null ? (sample.timestamp - state.lastTimestamp) / 1000 : 0;
  // Clamp elapsed step so long gaps / clock pauses never inject giant synthetic integrals.
  const dt = dtRaw > 0 && dtRaw <= 3.0 ? dtRaw : 0;

  let accelMps2 = 0;
  if (dt > 0.04 && state.lastSpeedKmh !== null && sample.speedKmh !== null) {
    const rawAccel = ((sample.speedKmh - state.lastSpeedKmh) / 3.6) / dt;
    const clampedAccel = clamp(rawAccel, -10, 8);
    // Exponential smoothing suppresses ABS/CAN quantization spikes while keeping real manoeuvres crisp.
    accelMps2 = state.smoothedAccelMps2 * 0.45 + clampedAccel * 0.55;
    state.smoothedAccelMps2 = accelMps2;
  } else if (dt === 0) {
    accelMps2 = state.smoothedAccelMps2;
  }

  const inCutoff = isFuelCutoff(sample);
  const instantState = classifyInstantState(sample, accelMps2, inCutoff);

  if (dt > 0 && sample.engineRunning) {
    const moving = speed > MOVING_SPEED_KMH;
    const avgSpeedKmh =
      state.lastSpeedKmh !== null ? (state.lastSpeedKmh + speed) / 2 : speed;
    const stepDistanceKm = moving ? Math.max(0, (avgSpeedKmh * dt) / 3600) : 0;

    if (moving) {
      counters.movingSeconds += dt;
      counters.distanceKm += stepDistanceKm;
      if (state.wasStopped && speed > 10) {
        state.hasMovedSinceStop = true;
        state.wasStopped = false;
      }
    } else {
      counters.idleSeconds += dt;
      if (state.hasMovedSinceStop) {
        counters.stopGoCount += 1;
        state.hasMovedSinceStop = false;
      }
      state.wasStopped = true;
    }

    if (sample.fuelRateLph !== null && sample.fuelRateLph >= 0) {
      counters.fuelLiters += (sample.fuelRateLph * dt) / 3600;
    }

    if (sample.airConditioning) counters.acSeconds += dt;
    if (sample.rearDefroster) counters.defrosterSeconds += dt;

    const isCold = sample.coolantTempC !== null && sample.coolantTempC < COLD_COOLANT_C;
    if (moving && isCold) {
      counters.coldEngineSeconds += dt;
    }

    if (moving) {
      // Road environment buckets
      if (speed < URBAN_MAX_KMH) counters.urbanSeconds += dt;
      else if (speed <= EXTRA_URBAN_MAX_KMH) counters.extraUrbanSeconds += dt;
      else counters.highwaySeconds += dt;

      if (speed > HIGH_SPEED_KMH) counters.highSpeedSeconds += dt;

      // Cut-off tracking
      if (inCutoff) {
        counters.cutoffSeconds += dt;
        counters.cutoffDistanceKm += stepDistanceKm;
      }

      // Acceleration discipline
      if (accelMps2 > 0.25) {
        counters.accelSamples += 1;
        const accelExcess = Math.max(0, accelMps2 - SMOOTH_ACCEL_MPS2);
        const throttleExcess =
          sample.throttlePct !== null ? Math.max(0, (sample.throttlePct - 52) / 35) : 0;
        counters.accelPenaltyIntegral += (accelExcess + throttleExcess * 0.7) * dt;
      }

      const harshAccelNow =
        accelMps2 >= HARSH_ACCEL_MPS2 ||
        (sample.throttlePct !== null && sample.throttlePct >= HARSH_THROTTLE_PCT && accelMps2 > 0.8);
      if (harshAccelNow && !state.inHarshAccel) {
        counters.harshAccelCount += 1;
        state.inHarshAccel = true;
      } else if (!harshAccelNow && accelMps2 < SMOOTH_ACCEL_MPS2) {
        state.inHarshAccel = false;
      }

      // Braking & anticipation
      if (sample.brake) {
        counters.brakeSeconds += dt;
        if (!state.inBrakeEvent) {
          counters.brakeEvents += 1;
          state.inBrakeEvent = true;
        }
      } else {
        state.inBrakeEvent = false;
      }

      const harshBrakeNow = accelMps2 <= HARSH_BRAKE_MPS2 && (sample.brake || accelMps2 <= -2.8);
      if (harshBrakeNow && !state.inHarshBrake) {
        counters.harshBrakeCount += 1;
        state.inHarshBrake = true;
      } else if (!harshBrakeNow && accelMps2 > -1.3) {
        state.inHarshBrake = false;
      }

      // RPM & shifting discipline
      if (sample.rpm !== null && sample.rpm > 300) {
        counters.rpmMovingSeconds += dt;
        if (sample.rpm >= RPM_OPTIMAL_MIN && sample.rpm <= RPM_OPTIMAL_MAX) {
          counters.rpmOptimalSeconds += dt;
        }
        if (sample.rpm > RPM_HIGH_THRESHOLD) {
          counters.rpmHighSeconds += dt;
        }
        if (isCold && sample.rpm > RPM_COLD_HIGH_THRESHOLD) {
          counters.rpmColdHighSeconds += dt;
        }
      }

      // Cruise steadiness
      if (speed >= CRUISE_MIN_KMH && !sample.brake && !inCutoff) {
        counters.cruiseSeconds += dt;
        if (state.lastSpeedKmh !== null) {
          counters.speedJitterIntegral += Math.abs(speed - state.lastSpeedKmh);
        }
      }
    }
  }

  state.lastTimestamp = sample.timestamp;
  state.lastSpeedKmh = sample.speedKmh;

  const instantLPer100km =
    sample.fuelRateLph !== null && sample.speedKmh !== null && sample.speedKmh >= 5
      ? roundNum((sample.fuelRateLph / sample.speedKmh) * 100, 1)
      : inCutoff
        ? 0
        : null;

  const live: EcoLiveSnapshot = {
    instantState,
    speedKmh: sample.speedKmh !== null ? roundNum(sample.speedKmh, 1) : null,
    rpm: sample.rpm !== null ? Math.round(sample.rpm) : null,
    throttlePct: sample.throttlePct !== null ? Math.round(sample.throttlePct) : null,
    brake: sample.brake,
    clutch: sample.clutch,
    inCutoff,
    fuelRateLph: sample.fuelRateLph !== null ? roundNum(sample.fuelRateLph, 2) : null,
    instantLPer100km,
    coolantTempC: sample.coolantTempC !== null ? Math.round(sample.coolantTempC) : null,
    acActive: sample.airConditioning,
    defrosterActive: sample.rearDefroster,
    updatedAt: sample.timestamp,
  };

  return { inCutoff, accelMps2, instantState, live };
}

/* -------------------------------------------------------------------------- */
/* Scoring engine                                                             */
/* -------------------------------------------------------------------------- */

export function gradeForScore(score: number | null): EcoGrade {
  if (score === null || !Number.isFinite(score)) return "insufficient";
  if (score >= 85) return "excellent";
  if (score >= 70) return "good";
  if (score >= 50) return "fair";
  return "poor";
}

export function hasEnoughEcoData(counters: Readonly<EcoStageCounters>): boolean {
  return (
    counters.distanceKm >= ECO_MIN_DISTANCE_KM &&
    counters.movingSeconds >= ECO_MIN_MOVING_SECONDS
  );
}

/**
 * Pure scoring function over any additive counter set (stage, trip, or period).
 */
export function evaluateEco(
  counters: Readonly<EcoStageCounters>,
): { scores: EcoScoreBreakdown; grade: EcoGrade } {
  if (!hasEnoughEcoData(counters)) {
    return {
      scores: {
        overall: null,
        acceleration: null,
        anticipation: null,
        shifting: null,
        smoothness: null,
      },
      grade: "insufficient",
    };
  }

  const km = Math.max(0.2, counters.distanceKm);
  const movingS = Math.max(1, counters.movingSeconds);
  const totalS = Math.max(1, counters.movingSeconds + counters.idleSeconds);

  // 1. Acceleration smoothness (0..100)
  const harshAccelPer10Km = (counters.harshAccelCount / km) * 10;
  const penaltyPerKm = counters.accelPenaltyIntegral / km;
  const accelScore = clamp(
    Math.round(100 - harshAccelPer10Km * 5.5 - penaltyPerKm * 9.5),
    0,
    100,
  );

  // 2. Anticipation & cut-off utilization (0..100)
  // Baseline starts at 78 so neutral driving isn't punished, then cut-off distance rewards up to +22
  // while harsh braking and prolonged braking penalize cleanly.
  const cutoffRatio = clamp(counters.cutoffDistanceKm / km, 0, 0.35);
  const cutoffBonus = Math.min(22, (cutoffRatio / 0.14) * 22);
  const harshBrakePer10Km = (counters.harshBrakeCount / km) * 10;
  const brakeTimeRatio = counters.brakeSeconds / movingS;
  const excessBrakePenalty = Math.max(0, brakeTimeRatio - 0.12) * 110;
  const anticipationScore = clamp(
    Math.round(78 + cutoffBonus - harshBrakePer10Km * 8.5 - excessBrakePenalty),
    0,
    100,
  );

  // 3. Shifting / RPM discipline (0..100, null if no RPM readings)
  let shiftingScore: number | null = null;
  if (counters.rpmMovingSeconds >= 10) {
    const optimalRatio = clamp(counters.rpmOptimalSeconds / counters.rpmMovingSeconds, 0, 1);
    const highRatio = clamp(counters.rpmHighSeconds / counters.rpmMovingSeconds, 0, 1);
    const coldHighRatio = clamp(counters.rpmColdHighSeconds / counters.rpmMovingSeconds, 0, 1);
    shiftingScore = clamp(
      Math.round(58 + optimalRatio * 42 - highRatio * 85 - coldHighRatio * 120),
      0,
      100,
    );
  }

  // 4. Smoothness: cruise stability + idle restraint (0..100)
  const idleRatio = counters.idleSeconds / totalS;
  const idlePenalty = Math.max(0, idleRatio - 0.12) * 85;
  const highSpeedRatio = counters.highSpeedSeconds / movingS;
  const highSpeedPenalty = highSpeedRatio * 18;
  const jitterPerMin =
    counters.cruiseSeconds >= 15
      ? (counters.speedJitterIntegral / counters.cruiseSeconds) * 60
      : 0;
  const jitterPenalty = Math.max(0, jitterPerMin - 24) * 0.55;
  const smoothnessScore = clamp(
    Math.round(100 - idlePenalty - jitterPenalty - highSpeedPenalty),
    0,
    100,
  );

  // Weighted composite (redistributes shifting weight cleanly when RPM is absent)
  let weightedSum = accelScore * 0.3 + anticipationScore * 0.3 + smoothnessScore * 0.2;
  let totalWeight = 0.8;
  if (shiftingScore !== null) {
    weightedSum += shiftingScore * 0.2;
    totalWeight += 0.2;
  }
  const overall = clamp(Math.round(weightedSum / totalWeight), 0, 100);

  return {
    scores: {
      overall,
      acceleration: accelScore,
      anticipation: anticipationScore,
      shifting: shiftingScore,
      smoothness: smoothnessScore,
    },
    grade: gradeForScore(overall),
  };
}

/* -------------------------------------------------------------------------- */
/* Derived human-friendly stats                                               */
/* -------------------------------------------------------------------------- */

export function computeEcoStats(
  counters: Readonly<EcoStageCounters>,
  overrideTotals?: { distanceKm?: number; fuelLiters?: number },
): EcoStats {
  const distanceKm =
    overrideTotals?.distanceKm !== undefined && overrideTotals.distanceKm > 0
      ? overrideTotals.distanceKm
      : counters.distanceKm;
  const fuelLiters =
    overrideTotals?.fuelLiters !== undefined && overrideTotals.fuelLiters > 0
      ? overrideTotals.fuelLiters
      : counters.fuelLiters;

  const movingS = counters.movingSeconds;
  const totalS = movingS + counters.idleSeconds;
  const avgL100 =
    distanceKm > 0 && fuelLiters > 0 ? roundNum((fuelLiters / distanceKm) * 100, 1) : null;
  const avgKmL = avgL100 !== null && avgL100 > 0 ? roundNum(100 / avgL100, 1) : null;

  const pct = (part: number, whole: number): number =>
    whole > 0 ? clamp(Math.round((part / whole) * 100), 0, 100) : 0;

  return {
    distanceKm: roundNum(distanceKm, 2),
    fuelLiters: roundNum(fuelLiters, 2),
    avgConsumptionLPer100km: avgL100,
    avgConsumptionKmPerL: avgKmL,
    movingSeconds: Math.round(movingS),
    idleSeconds: Math.round(counters.idleSeconds),
    cutoffSeconds: Math.round(counters.cutoffSeconds),
    cutoffDistanceKm: roundNum(counters.cutoffDistanceKm, 2),
    cutoffPct: distanceKm > 0 ? pct(counters.cutoffDistanceKm, distanceKm) : 0,
    harshAccelCount: Math.round(counters.harshAccelCount),
    harshBrakeCount: Math.round(counters.harshBrakeCount),
    rpmOptimalPct:
      counters.rpmMovingSeconds >= 10
        ? pct(counters.rpmOptimalSeconds, counters.rpmMovingSeconds)
        : null,
    idlePct: pct(counters.idleSeconds, totalS),
    urbanPct: pct(counters.urbanSeconds, movingS),
    extraUrbanPct: pct(counters.extraUrbanSeconds, movingS),
    highwayPct: pct(counters.highwaySeconds, movingS),
    highSpeedPct: pct(counters.highSpeedSeconds, movingS),
    acPct: pct(counters.acSeconds, totalS),
    coldPct: pct(counters.coldEngineSeconds, movingS),
  };
}

/* -------------------------------------------------------------------------- */
/* Consumption impact attribution                                             */
/* -------------------------------------------------------------------------- */

interface RawImpact {
  id: EcoImpactFactorId;
  extraPct: number;
  detailValue: number;
  detailUnit: EcoImpactFactor["detailUnit"];
}

function severityForExtra(extraPct: number): EcoImpactSeverity {
  if (extraPct >= 6) return "high";
  if (extraPct >= 2.5) return "medium";
  return "low";
}

/**
 * Estimates which driving & contextual factors impacted fuel consumption most.
 * Separates external context (urban stop&go, cold engine, A/C) from driving style
 * so the driver understands *why* consumption rose.
 */
export function analyzeEcoImpacts(counters: Readonly<EcoStageCounters>): EcoImpactFactor[] {
  if (!hasEnoughEcoData(counters)) return [];

  const km = Math.max(0.2, counters.distanceKm);
  const movingS = Math.max(1, counters.movingSeconds);
  const totalS = Math.max(1, counters.movingSeconds + counters.idleSeconds);

  const candidates: RawImpact[] = [];

  // Urban stop-and-go
  const urbanRatio = counters.urbanSeconds / movingS;
  if (urbanRatio >= 0.2) {
    const stopBoost = Math.min(4, (counters.stopGoCount / km) * 1.4);
    candidates.push({
      id: "urban_stop_go",
      extraPct: urbanRatio * 14 + stopBoost,
      detailValue: Math.round(urbanRatio * 100),
      detailUnit: "pct",
    });
  }

  // High-speed aerodynamic drag (> 115 km/h)
  const highSpeedRatio = counters.highSpeedSeconds / movingS;
  if (highSpeedRatio >= 0.08) {
    candidates.push({
      id: "high_speed",
      extraPct: highSpeedRatio * 18,
      detailValue: Math.round(highSpeedRatio * 100),
      detailUnit: "pct",
    });
  }

  // Harsh acceleration
  const harshAccelPer10Km = (counters.harshAccelCount / km) * 10;
  const accelPenaltyPerKm = counters.accelPenaltyIntegral / km;
  if (counters.harshAccelCount > 0 || accelPenaltyPerKm > 0.6) {
    const extra = harshAccelPer10Km * 1.3 + accelPenaltyPerKm * 1.8;
    if (extra >= 1.2) {
      candidates.push({
        id: "harsh_acceleration",
        extraPct: extra,
        detailValue: Math.round(counters.harshAccelCount),
        detailUnit: "count",
      });
    }
  }

  // Harsh braking / wasted kinetic energy
  const harshBrakePer10Km = (counters.harshBrakeCount / km) * 10;
  const brakeRatio = counters.brakeSeconds / movingS;
  if (counters.harshBrakeCount > 0 || brakeRatio > 0.16) {
    const extra = harshBrakePer10Km * 1.4 + Math.max(0, brakeRatio - 0.12) * 20;
    if (extra >= 1.2) {
      candidates.push({
        id: "harsh_braking",
        extraPct: extra,
        detailValue: Math.round(counters.harshBrakeCount),
        detailUnit: "count",
      });
    }
  }

  // High RPM / late shifting
  if (counters.rpmMovingSeconds >= 10) {
    const highRpmRatio =
      (counters.rpmHighSeconds + counters.rpmColdHighSeconds * 1.5) / counters.rpmMovingSeconds;
    if (highRpmRatio >= 0.05) {
      candidates.push({
        id: "high_rpm",
        extraPct: highRpmRatio * 22,
        detailValue: Math.round((counters.rpmHighSeconds / counters.rpmMovingSeconds) * 100),
        detailUnit: "pct",
      });
    }
  }

  // Prolonged idling
  const idleRatio = counters.idleSeconds / totalS;
  if (idleRatio >= 0.12 && counters.idleSeconds >= 30) {
    candidates.push({
      id: "excessive_idle",
      extraPct: idleRatio * 12,
      detailValue: Math.max(1, Math.round(counters.idleSeconds / 60)),
      detailUnit: "min",
    });
  }

  // Cold engine warm-up
  const coldRatio = counters.coldEngineSeconds / movingS;
  if (coldRatio >= 0.15) {
    candidates.push({
      id: "cold_engine",
      extraPct: coldRatio * 11,
      detailValue: Math.round(coldRatio * 100),
      detailUnit: "pct",
    });
  }

  // Climate accessories (A/C + rear defroster)
  const acRatio = counters.acSeconds / totalS;
  const defRatio = counters.defrosterSeconds / totalS;
  const climateExtra = acRatio * 7.5 + defRatio * 3.0;
  if (climateExtra >= 1.0) {
    const activeMin = Math.max(1, Math.round((counters.acSeconds + counters.defrosterSeconds) / 60));
    candidates.push({
      id: "climate_load",
      extraPct: climateExtra,
      detailValue: activeMin,
      detailUnit: "min",
    });
  }

  if (candidates.length === 0) return [];

  candidates.sort((a, b) => b.extraPct - a.extraPct);
  const top = candidates.slice(0, 6);
  const totalExtra = top.reduce((sum, item) => sum + item.extraPct, 0);

  return top.map((item) => ({
    id: item.id,
    sharePct: totalExtra > 0 ? Math.max(1, Math.round((item.extraPct / totalExtra) * 100)) : 0,
    severity: severityForExtra(item.extraPct),
    estimatedExtraPct: roundNum(item.extraPct, 1),
    detailValue: item.detailValue,
    detailUnit: item.detailUnit,
  }));
}

/* -------------------------------------------------------------------------- */
/* Coaching advisor                                                           */
/* -------------------------------------------------------------------------- */

/**
 * Generates up to 4 concrete, non-redundant tips ranked by potential fuel saving.
 */
export function generateEcoTips(
  counters: Readonly<EcoStageCounters>,
  scores: Readonly<EcoScoreBreakdown>,
  impacts: readonly EcoImpactFactor[],
): EcoTip[] {
  if (scores.overall === null || !hasEnoughEcoData(counters)) return [];

  const km = Math.max(0.2, counters.distanceKm);
  const cutoffPct = Math.round((counters.cutoffDistanceKm / km) * 100);
  const tips: EcoTip[] = [];
  const used = new Set<EcoTipId>();

  const pushTip = (tip: EcoTip): void => {
    if (used.has(tip.id)) return;
    used.add(tip.id);
    tips.push(tip);
  };

  // Cut-off opportunity
  if (cutoffPct < 6 && (scores.anticipation ?? 100) < 88) {
    pushTip({
      id: "use_cutoff",
      pillar: "anticipation",
      priority: cutoffPct < 3 ? "high" : "medium",
      potentialSavingPct: clamp(Math.round(6 - cutoffPct * 0.6), 2, 7),
      metricValue: cutoffPct,
    });
  }

  // Harsh braking / anticipation
  if (counters.harshBrakeCount >= 2 || (scores.anticipation ?? 100) < 72) {
    pushTip({
      id: "anticipate_braking",
      pillar: "anticipation",
      priority: (scores.anticipation ?? 100) < 62 ? "high" : "medium",
      potentialSavingPct: clamp(Math.round((90 - (scores.anticipation ?? 75)) * 0.25), 2, 8),
      metricValue: Math.round(counters.harshBrakeCount),
    });
  }

  // Acceleration smoothness
  if ((scores.acceleration ?? 100) < 78 || counters.harshAccelCount >= 2) {
    pushTip({
      id: "ease_acceleration",
      pillar: "acceleration",
      priority: (scores.acceleration ?? 100) < 65 ? "high" : "medium",
      potentialSavingPct: clamp(Math.round((92 - (scores.acceleration ?? 75)) * 0.28), 3, 10),
      metricValue: Math.round(counters.harshAccelCount),
    });
  }

  // Cold engine high RPM
  if (counters.rpmColdHighSeconds >= 10) {
    pushTip({
      id: "warm_up_gently",
      pillar: "shifting",
      priority: "high",
      potentialSavingPct: 4,
      metricValue: Math.round(counters.rpmColdHighSeconds),
    });
  } else if (scores.shifting !== null && scores.shifting < 78) {
    pushTip({
      id: "shift_earlier",
      pillar: "shifting",
      priority: scores.shifting < 65 ? "high" : "medium",
      potentialSavingPct: clamp(Math.round((90 - scores.shifting) * 0.22), 2, 7),
      metricValue:
        counters.rpmMovingSeconds > 0
          ? Math.round((counters.rpmOptimalSeconds / counters.rpmMovingSeconds) * 100)
          : undefined,
    });
  }

  // High speed drag
  const highSpeedImpact = impacts.find((f) => f.id === "high_speed");
  if (highSpeedImpact && highSpeedImpact.estimatedExtraPct >= 2.5) {
    pushTip({
      id: "reduce_highway_speed",
      pillar: "context",
      priority: highSpeedImpact.severity === "high" ? "high" : "medium",
      potentialSavingPct: clamp(Math.round(highSpeedImpact.estimatedExtraPct * 0.65), 3, 12),
      metricValue: highSpeedImpact.detailValue,
    });
  }

  // Prolonged idle
  const idleImpact = impacts.find((f) => f.id === "excessive_idle");
  if (idleImpact && idleImpact.estimatedExtraPct >= 2) {
    pushTip({
      id: "limit_idle",
      pillar: "smoothness",
      priority: idleImpact.severity === "high" ? "high" : "low",
      potentialSavingPct: clamp(Math.round(idleImpact.estimatedExtraPct * 0.55), 2, 6),
      metricValue: idleImpact.detailValue,
    });
  }

  // Climate load
  const climateImpact = impacts.find((f) => f.id === "climate_load");
  if (climateImpact && climateImpact.estimatedExtraPct >= 2.2) {
    pushTip({
      id: "optimize_climate",
      pillar: "context",
      priority: "low",
      potentialSavingPct: clamp(Math.round(climateImpact.estimatedExtraPct * 0.5), 2, 5),
      metricValue: climateImpact.detailValue,
    });
  }

  // Cruise steadiness
  if ((scores.smoothness ?? 100) < 75 && !used.has("limit_idle")) {
    pushTip({
      id: "smooth_cruise",
      pillar: "smoothness",
      priority: "medium",
      potentialSavingPct: 4,
    });
  }

  // Praise when driving is genuinely great
  if (tips.length === 0 || (scores.overall >= 88 && tips.every((t) => t.priority === "low"))) {
    pushTip({
      id: "keep_it_up",
      pillar: "anticipation",
      priority: "low",
      potentialSavingPct: 0,
      metricValue: scores.overall,
    });
  }

  const priorityRank: Record<EcoTip["priority"], number> = { high: 3, medium: 2, low: 1 };
  tips.sort(
    (a, b) =>
      priorityRank[b.priority] - priorityRank[a.priority] ||
      b.potentialSavingPct - a.potentialSavingPct,
  );

  return tips.slice(0, 4);
}

/* -------------------------------------------------------------------------- */
/* Utilities                                                                  */
/* -------------------------------------------------------------------------- */

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function roundNum(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}
