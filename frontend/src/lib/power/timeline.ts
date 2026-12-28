/**
 * Pure choreography timings and telemetry formatting for the Welcome & Goodbye sequences.
 */

import { DEFAULT_TANK_LITERS, FUEL_LEVEL_RAW_FULL } from "@/lib/car/vehicle";
import type { EcoGrade } from "@/types/eco";
import type { ConsumptionUnit } from "@/types/trip";

export type PowerLocale = "en" | "it";

export interface WelcomeTimeline {
  /** Initial pure-black beat before the Renault logo begins emerging. */
  readonly logoDelayMs: number;
  /** Duration of the Renault diamond fade-in on black. */
  readonly logoFadeMs: number;
  /** Delay before the Grand Modus front emerges & approaches around the logo. */
  readonly carApproachDelayMs: number;
  /** Duration of the Grand Modus approach (`scale` + `opacity`). */
  readonly carApproachDurationMs: number;
  /** Delay before greeting & bottom info appear (after the Modus has emerged). */
  readonly textDelayMs: number;
  /** Duration of the text fade-in. */
  readonly textDurationMs: number;
  /** Delay before the headlights ignite smoothly (and hold until engine start or tap). */
  readonly lightsOnDelayMs: number;
  /** Duration of the headlights-on crossfade & subtle glow. */
  readonly lightsOnDurationMs: number;
  /** Exit dissolve duration into the MMI when engine starts or screen is tapped. */
  readonly exitDurationMs: number;
}

export const WELCOME_TIMELINE: WelcomeTimeline = {
  logoDelayMs: 700,
  logoFadeMs: 1400,
  carApproachDelayMs: 3000,
  carApproachDurationMs: 2300,
  textDelayMs: 5100,
  textDurationMs: 1100,
  lightsOnDelayMs: 6000,
  lightsOnDurationMs: 1500,
  exitDurationMs: 650,
};

export const WELCOME_TIMELINE_REDUCED: WelcomeTimeline = {
  logoDelayMs: 100,
  logoFadeMs: 300,
  carApproachDelayMs: 450,
  carApproachDurationMs: 400,
  textDelayMs: 800,
  textDurationMs: 300,
  lightsOnDelayMs: 950,
  lightsOnDurationMs: 350,
  exitDurationMs: 240,
};

export function getWelcomeTimeline(reducedMotion: boolean): WelcomeTimeline {
  return reducedMotion ? WELCOME_TIMELINE_REDUCED : WELCOME_TIMELINE;
}

/**
 * Exact measured anchor of the central Renault diamond inside `modus-front-off.jpg` &
 * `modus-front-on.jpg` (2000×500): badge center at (998, 239) px, height 98 px.
 */
export const MODUS_BADGE_ANCHOR = {
  centerXPercent: 49.9,
  centerYPercent: 47.8,
  heightPercent: 19.6,
} as const;

export function formatWelcomeOdometer(odometerKm: number | null, locale: PowerLocale): string {
  if (odometerKm === null || !Number.isFinite(odometerKm) || odometerKm < 0) {
    return "-- km";
  }
  const rounded = Math.round(odometerKm);
  const tag = locale === "it" ? "it-IT" : "en-US";
  return `${rounded.toLocaleString(tag)} km`;
}

export interface WelcomeFuelReading {
  readonly percent: number | null;
  readonly liters: number | null;
  readonly formatted: string;
}

export function formatWelcomeFuel(
  fuelLevelRaw: number | null,
  tankCapacityLiters: number = DEFAULT_TANK_LITERS,
  rawFull: number = FUEL_LEVEL_RAW_FULL,
): WelcomeFuelReading {
  if (
    fuelLevelRaw === null ||
    !Number.isFinite(fuelLevelRaw) ||
    fuelLevelRaw < 0 ||
    !Number.isFinite(rawFull) ||
    rawFull <= 0
  ) {
    return { percent: null, liters: null, formatted: "--" };
  }
  const ratio = Math.min(1, fuelLevelRaw / rawFull);
  const percent = Math.round(ratio * 100);
  const capacity =
    Number.isFinite(tankCapacityLiters) && tankCapacityLiters > 0
      ? tankCapacityLiters
      : DEFAULT_TANK_LITERS;
  const liters = Math.round(ratio * capacity);
  return {
    percent,
    liters,
    formatted: `${percent}% · ${liters} L`,
  };
}

export interface GoodbyeTripInput {
  readonly distanceKm: number | null;
  readonly liters: number | null;
  readonly avgSpeedKmh: number | null;
  readonly avgConsumptionLPer100km: number | null;
  readonly avgConsumptionKmPerL: number | null;
  readonly ecoScore?: number | null;
  readonly ecoGrade?: EcoGrade | null;
}

export interface GoodbyeTripMetrics {
  readonly distance: string;
  readonly avgConsumption: string;
  readonly avgSpeed: string;
  readonly fuelLiters: string;
  readonly ecoScore: string | null;
  readonly ecoGrade: EcoGrade | null;
  readonly hasAnyMetric: boolean;
}

function formatNumber(value: number, decimals: number, locale: PowerLocale): string {
  const tag = locale === "it" ? "it-IT" : "en-US";
  return value.toLocaleString(tag, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function formatGoodbyeMetrics(
  input: GoodbyeTripInput | null,
  consumptionUnit: ConsumptionUnit,
  locale: PowerLocale,
  litersUnitLabel: string,
): GoodbyeTripMetrics {
  if (!input) {
    return {
      distance: "--",
      avgConsumption: "--",
      avgSpeed: "--",
      fuelLiters: "--",
      ecoScore: null,
      ecoGrade: null,
      hasAnyMetric: false,
    };
  }

  let hasAnyMetric = false;

  let distance = "--";
  if (input.distanceKm !== null && Number.isFinite(input.distanceKm) && input.distanceKm > 0) {
    hasAnyMetric = true;
    const decimals = input.distanceKm >= 100 ? 0 : 1;
    distance = `${formatNumber(input.distanceKm, decimals, locale)} km`;
  }

  let avgConsumption = "--";
  if (consumptionUnit === "km_per_l") {
    const val =
      input.avgConsumptionKmPerL ??
      (input.distanceKm && input.liters && input.liters > 0
        ? input.distanceKm / input.liters
        : null);
    if (val !== null && Number.isFinite(val) && val > 0) {
      hasAnyMetric = true;
      avgConsumption = `${formatNumber(val, 1, locale)} km/L`;
    }
  } else {
    const val =
      input.avgConsumptionLPer100km ??
      (input.distanceKm && input.liters && input.distanceKm > 0
        ? (input.liters / input.distanceKm) * 100
        : null);
    if (val !== null && Number.isFinite(val) && val > 0) {
      hasAnyMetric = true;
      avgConsumption = `${formatNumber(val, 1, locale)} l/100km`;
    }
  }

  let avgSpeed = "--";
  if (input.avgSpeedKmh !== null && Number.isFinite(input.avgSpeedKmh) && input.avgSpeedKmh > 0) {
    hasAnyMetric = true;
    avgSpeed = `${Math.round(input.avgSpeedKmh)} km/h`;
  }

  let fuelLiters = "--";
  if (input.liters !== null && Number.isFinite(input.liters) && input.liters > 0) {
    hasAnyMetric = true;
    const decimals = input.liters >= 1 ? 1 : 2;
    fuelLiters = `${formatNumber(input.liters, decimals, locale)} ${litersUnitLabel}`;
  }

  let ecoScore: string | null = null;
  let ecoGrade: EcoGrade | null = null;
  if (
    typeof input.ecoScore === "number" &&
    Number.isFinite(input.ecoScore) &&
    input.ecoScore >= 0 &&
    input.ecoScore <= 100
  ) {
    hasAnyMetric = true;
    ecoScore = `${Math.round(input.ecoScore)}/100`;
    ecoGrade = input.ecoGrade ?? null;
  }

  return {
    distance,
    avgConsumption,
    avgSpeed,
    fuelLiters,
    ecoScore,
    ecoGrade,
    hasAnyMetric,
  };
}
