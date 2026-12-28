/**
 * Browser-dev fallback data for EcoTrainer².
 *
 * Uses the exact same pure scoring, impact and advisor model from
 * `services/trip-service/eco/model.ts` so browser previews and unit tests
 * behave identically to the real backend — and stay aligned with `MOCK_TRIPS`.
 */

import {
  analyzeEcoImpacts,
  computeEcoStats,
  emptyEcoCounters,
  evaluateEco,
  generateEcoTips,
  sumEcoCounters,
} from "../../../services/trip-service/eco/model";
import { MOCK_TRIPS, MOCK_TRIP_DETAILS } from "@/data/trip.mock";
import type {
  EcoOverviewReport,
  EcoSessionReport,
  EcoStageCounters,
  EcoStageSummary,
  EcoTimelinePoint,
  EcoTripListEntry,
  EcoTripReport,
} from "@/types/eco";

function makeCounters(patch: Partial<EcoStageCounters>): EcoStageCounters {
  return { ...emptyEcoCounters(), ...patch };
}

/** Realistic Grand Modus driving profiles mapped onto `MOCK_TRIPS` IDs. */
const STAGE_PROFILES: Record<number, EcoStageCounters[]> = {
  // #41 Modena -> Bologna A/R (2 legs: smooth ring-road + busier urban return)
  41: [
    makeCounters({
      movingSeconds: 3780,
      idleSeconds: 320,
      distanceKm: 92.4,
      fuelLiters: 4.98,
      cutoffSeconds: 470,
      cutoffDistanceKm: 11.4,
      urbanSeconds: 820,
      extraUrbanSeconds: 1840,
      highwaySeconds: 1120,
      highSpeedSeconds: 210,
      coldEngineSeconds: 360,
      acSeconds: 1400,
      defrosterSeconds: 0,
      accelSamples: 310,
      harshAccelCount: 2,
      accelPenaltyIntegral: 18,
      brakeSeconds: 340,
      brakeEvents: 29,
      harshBrakeCount: 1,
      rpmMovingSeconds: 3700,
      rpmOptimalSeconds: 3120,
      rpmHighSeconds: 110,
      rpmColdHighSeconds: 12,
      cruiseSeconds: 2500,
      speedJitterIntegral: 690,
      stopGoCount: 9,
    }),
    makeCounters({
      movingSeconds: 4120,
      idleSeconds: 510,
      distanceKm: 92.1,
      fuelLiters: 5.44,
      cutoffSeconds: 410,
      cutoffDistanceKm: 8.9,
      urbanSeconds: 1480,
      extraUrbanSeconds: 1620,
      highwaySeconds: 1020,
      highSpeedSeconds: 260,
      coldEngineSeconds: 280,
      acSeconds: 1800,
      defrosterSeconds: 0,
      accelSamples: 360,
      harshAccelCount: 4,
      accelPenaltyIntegral: 34,
      brakeSeconds: 490,
      brakeEvents: 41,
      harshBrakeCount: 2,
      rpmMovingSeconds: 4050,
      rpmOptimalSeconds: 3180,
      rpmHighSeconds: 230,
      rpmColdHighSeconds: 18,
      cruiseSeconds: 2240,
      speedJitterIntegral: 820,
      stopGoCount: 16,
    }),
  ],
  // #40 Smooth extra-urban drive (high EcoScore!)
  40: [
    makeCounters({
      movingSeconds: 4100,
      idleSeconds: 260,
      distanceKm: 74.2,
      fuelLiters: 4.38,
      cutoffSeconds: 590,
      cutoffDistanceKm: 10.6,
      urbanSeconds: 780,
      extraUrbanSeconds: 2680,
      highwaySeconds: 640,
      highSpeedSeconds: 40,
      coldEngineSeconds: 240,
      acSeconds: 420,
      defrosterSeconds: 0,
      accelSamples: 220,
      harshAccelCount: 1,
      accelPenaltyIntegral: 10,
      brakeSeconds: 310,
      brakeEvents: 24,
      harshBrakeCount: 0,
      rpmMovingSeconds: 4050,
      rpmOptimalSeconds: 3620,
      rpmHighSeconds: 45,
      rpmColdHighSeconds: 0,
      cruiseSeconds: 3100,
      speedJitterIntegral: 680,
      stopGoCount: 6,
    }),
  ],
  // #39 Passo dell'Abetone (3 legs: mountain climb + spirited revs + descent cut-off)
  39: [
    makeCounters({
      movingSeconds: 4600,
      idleSeconds: 420,
      distanceKm: 82.0,
      fuelLiters: 5.85,
      cutoffSeconds: 280,
      cutoffDistanceKm: 4.1,
      urbanSeconds: 1120,
      extraUrbanSeconds: 2680,
      highwaySeconds: 800,
      highSpeedSeconds: 320,
      coldEngineSeconds: 480,
      acSeconds: 2100,
      defrosterSeconds: 0,
      accelSamples: 440,
      harshAccelCount: 7,
      accelPenaltyIntegral: 68,
      brakeSeconds: 620,
      brakeEvents: 52,
      harshBrakeCount: 4,
      rpmMovingSeconds: 4550,
      rpmOptimalSeconds: 2980,
      rpmHighSeconds: 690,
      rpmColdHighSeconds: 45,
      cruiseSeconds: 1900,
      speedJitterIntegral: 1120,
      stopGoCount: 14,
    }),
    makeCounters({
      movingSeconds: 4300,
      idleSeconds: 340,
      distanceKm: 78.4,
      fuelLiters: 4.92,
      cutoffSeconds: 640,
      cutoffDistanceKm: 11.2,
      urbanSeconds: 980,
      extraUrbanSeconds: 2740,
      highwaySeconds: 580,
      highSpeedSeconds: 110,
      coldEngineSeconds: 210,
      acSeconds: 1650,
      defrosterSeconds: 0,
      accelSamples: 320,
      harshAccelCount: 3,
      accelPenaltyIntegral: 26,
      brakeSeconds: 540,
      brakeEvents: 38,
      harshBrakeCount: 2,
      rpmMovingSeconds: 4200,
      rpmOptimalSeconds: 3320,
      rpmHighSeconds: 210,
      rpmColdHighSeconds: 0,
      cruiseSeconds: 2100,
      speedJitterIntegral: 760,
      stopGoCount: 11,
    }),
    makeCounters({
      movingSeconds: 4520,
      idleSeconds: 380,
      distanceKm: 78.3,
      fuelLiters: 4.15,
      cutoffSeconds: 820,
      cutoffDistanceKm: 13.8,
      urbanSeconds: 1050,
      extraUrbanSeconds: 2620,
      highwaySeconds: 850,
      highSpeedSeconds: 140,
      coldEngineSeconds: 180,
      acSeconds: 1200,
      defrosterSeconds: 0,
      accelSamples: 290,
      harshAccelCount: 2,
      accelPenaltyIntegral: 19,
      brakeSeconds: 410,
      brakeEvents: 31,
      harshBrakeCount: 1,
      rpmMovingSeconds: 4460,
      rpmOptimalSeconds: 3740,
      rpmHighSeconds: 120,
      rpmColdHighSeconds: 0,
      cruiseSeconds: 2450,
      speedJitterIntegral: 690,
      stopGoCount: 10,
    }),
  ],
  // #38 Short urban commute (heavy stop-and-go + cold engine)
  38: [
    makeCounters({
      movingSeconds: 1180,
      idleSeconds: 340,
      distanceKm: 16.4,
      fuelLiters: 1.18,
      cutoffSeconds: 85,
      cutoffDistanceKm: 0.9,
      urbanSeconds: 960,
      extraUrbanSeconds: 220,
      highwaySeconds: 0,
      highSpeedSeconds: 0,
      coldEngineSeconds: 520,
      acSeconds: 780,
      defrosterSeconds: 340,
      accelSamples: 190,
      harshAccelCount: 3,
      accelPenaltyIntegral: 21,
      brakeSeconds: 270,
      brakeEvents: 28,
      harshBrakeCount: 2,
      rpmMovingSeconds: 1140,
      rpmOptimalSeconds: 760,
      rpmHighSeconds: 140,
      rpmColdHighSeconds: 42,
      cruiseSeconds: 340,
      speedJitterIntegral: 290,
      stopGoCount: 19,
    }),
  ],
};

function countersForMockTrip(tripId: number): EcoStageCounters[] {
  const existing = STAGE_PROFILES[tripId];
  if (existing) return existing;

  const trip = MOCK_TRIPS.find((t) => t.id === tripId);
  const km = trip?.totalDistanceKm ?? 34;
  const liters = trip?.totalFuelLiters ?? 2.2;
  const legs = Math.max(1, trip?.legs ?? 1);
  const perLegKm = km / legs;
  const perLegLiters = liters / legs;
  const seed = (tripId * 37) % 10;

  return Array.from({ length: legs }, (_, idx) =>
    makeCounters({
      movingSeconds: Math.round((perLegKm / (48 + seed * 3)) * 3600),
      idleSeconds: Math.round(140 + seed * 22),
      distanceKm: perLegKm,
      fuelLiters: perLegLiters,
      cutoffSeconds: Math.round(140 + ((seed + idx) % 6) * 45),
      cutoffDistanceKm: perLegKm * (0.07 + ((seed + idx) % 5) * 0.015),
      urbanSeconds: Math.round((perLegKm / 55) * 3600 * (0.35 + (seed % 3) * 0.12)),
      extraUrbanSeconds: Math.round((perLegKm / 55) * 3600 * 0.42),
      highwaySeconds: Math.round((perLegKm / 55) * 3600 * 0.23),
      highSpeedSeconds: seed >= 6 ? Math.round((perLegKm / 55) * 3600 * 0.15) : 0,
      coldEngineSeconds: 240,
      acSeconds: seed % 2 === 0 ? 900 : 200,
      defrosterSeconds: 0,
      accelSamples: Math.round(perLegKm * 3.5),
      harshAccelCount: Math.max(0, Math.round((seed % 4) + (idx === 0 ? 1 : 0))),
      accelPenaltyIntegral: perLegKm * (0.25 + (seed % 4) * 0.14),
      brakeSeconds: Math.round(perLegKm * 4.2),
      brakeEvents: Math.round(perLegKm * 0.45),
      harshBrakeCount: seed % 3,
      rpmMovingSeconds: Math.round((perLegKm / 50) * 3600),
      rpmOptimalSeconds: Math.round((perLegKm / 50) * 3600 * (0.76 + (seed % 4) * 0.04)),
      rpmHighSeconds: Math.round((perLegKm / 50) * 3600 * (0.04 + (seed % 3) * 0.02)),
      rpmColdHighSeconds: seed >= 7 ? 20 : 0,
      cruiseSeconds: Math.round((perLegKm / 50) * 3600 * 0.55),
      speedJitterIntegral: perLegKm * 8,
      stopGoCount: Math.round(4 + seed * 1.4),
    }),
  );
}

const MOCK_SESSION_TIMELINE: EcoTimelinePoint[] = [
  { offsetSeconds: 0, score: 54, speedKmh: 18, cutoffPct: 0, state: "idle", throttlePct: 28, rpm: 1850, instantLPer100km: 8.6, brakePct: 12, peakAccelMps2: 1.4, harshEvent: false },
  { offsetSeconds: 40, score: 58, speedKmh: 34, cutoffPct: 0, state: "moderate", throttlePct: 44, rpm: 2450, instantLPer100km: 9.8, brakePct: 8, peakAccelMps2: 1.8, harshEvent: false },
  { offsetSeconds: 80, score: 78, speedKmh: 52, cutoffPct: 10, state: "eco", throttlePct: 24, rpm: 2050, instantLPer100km: 5.4, brakePct: 0, peakAccelMps2: 0.7, harshEvent: false },
  { offsetSeconds: 120, score: 94, speedKmh: 60, cutoffPct: 68, state: "cutoff", throttlePct: 0, rpm: 1820, instantLPer100km: 0.2, brakePct: 5, peakAccelMps2: 0.0, harshEvent: false },
  { offsetSeconds: 160, score: 86, speedKmh: 72, cutoffPct: 12, state: "eco", throttlePct: 22, rpm: 2150, instantLPer100km: 4.9, brakePct: 0, peakAccelMps2: 0.5, harshEvent: false },
  { offsetSeconds: 200, score: 89, speedKmh: 78, cutoffPct: 18, state: "eco", throttlePct: 20, rpm: 2220, instantLPer100km: 4.6, brakePct: 0, peakAccelMps2: 0.4, harshEvent: false },
  { offsetSeconds: 240, score: 38, speedKmh: 70, cutoffPct: 0, state: "heavy", throttlePct: 76, rpm: 3580, instantLPer100km: 13.4, brakePct: 0, peakAccelMps2: 2.5, harshEvent: true },
  { offsetSeconds: 280, score: 74, speedKmh: 88, cutoffPct: 0, state: "moderate", throttlePct: 38, rpm: 2620, instantLPer100km: 6.8, brakePct: 0, peakAccelMps2: 1.0, harshEvent: false },
  { offsetSeconds: 320, score: 83, speedKmh: 84, cutoffPct: 12, state: "eco", throttlePct: 21, rpm: 2300, instantLPer100km: 5.0, brakePct: 0, peakAccelMps2: 0.3, harshEvent: false },
  { offsetSeconds: 360, score: 96, speedKmh: 66, cutoffPct: 78, state: "cutoff", throttlePct: 0, rpm: 1940, instantLPer100km: 0.0, brakePct: 10, peakAccelMps2: 0.0, harshEvent: false },
  { offsetSeconds: 400, score: 56, speedKmh: 40, cutoffPct: 10, state: "braking", throttlePct: 6, rpm: 1520, instantLPer100km: 3.1, brakePct: 48, peakAccelMps2: 0.1, harshEvent: true },
  { offsetSeconds: 440, score: 66, speedKmh: 48, cutoffPct: 0, state: "moderate", throttlePct: 48, rpm: 2560, instantLPer100km: 8.4, brakePct: 0, peakAccelMps2: 1.6, harshEvent: false },
  { offsetSeconds: 480, score: 84, speedKmh: 68, cutoffPct: 14, state: "eco", throttlePct: 23, rpm: 2120, instantLPer100km: 4.8, brakePct: 0, peakAccelMps2: 0.5, harshEvent: false },
  { offsetSeconds: 520, score: 91, speedKmh: 82, cutoffPct: 22, state: "eco", throttlePct: 18, rpm: 2260, instantLPer100km: 4.3, brakePct: 0, peakAccelMps2: 0.3, harshEvent: false },
  { offsetSeconds: 560, score: 98, speedKmh: 62, cutoffPct: 84, state: "cutoff", throttlePct: 0, rpm: 1780, instantLPer100km: 0.0, brakePct: 6, peakAccelMps2: 0.0, harshEvent: false },
  { offsetSeconds: 600, score: 85, speedKmh: 58, cutoffPct: 14, state: "eco", throttlePct: 22, rpm: 1980, instantLPer100km: 4.7, brakePct: 0, peakAccelMps2: 0.5, harshEvent: false },
  { offsetSeconds: 640, score: 48, speedKmh: 64, cutoffPct: 0, state: "heavy", throttlePct: 68, rpm: 3250, instantLPer100km: 11.2, brakePct: 0, peakAccelMps2: 2.2, harshEvent: true },
  { offsetSeconds: 680, score: 88, speedKmh: 54, cutoffPct: 28, state: "eco", throttlePct: 17, rpm: 1880, instantLPer100km: 4.1, brakePct: 4, peakAccelMps2: 0.3, harshEvent: false },
  { offsetSeconds: 720, score: 95, speedKmh: 38, cutoffPct: 72, state: "cutoff", throttlePct: 0, rpm: 1560, instantLPer100km: 0.1, brakePct: 14, peakAccelMps2: 0.0, harshEvent: false },
  { offsetSeconds: 760, score: 82, speedKmh: 24, cutoffPct: 15, state: "eco", throttlePct: 14, rpm: 1420, instantLPer100km: 4.4, brakePct: 20, peakAccelMps2: 0.4, harshEvent: false },
];

function mockTimelineForTrip(tripId: number): EcoTimelinePoint[] {
  const shift = (tripId * 5) % MOCK_SESSION_TIMELINE.length;
  const speedScale = tripId === 38 ? 0.62 : tripId === 39 ? 1.08 : 1.0;
  const loadBias = tripId === 40 ? -8 : tripId === 38 ? 10 : tripId === 39 ? 6 : 0;

  return MOCK_SESSION_TIMELINE.map((_pt, idx) => {
    const src = MOCK_SESSION_TIMELINE[(idx + shift) % MOCK_SESSION_TIMELINE.length];
    const inCutoff = src.cutoffPct >= 50;
    const throttle = inCutoff
      ? 0
      : Math.min(95, Math.max(4, (src.throttlePct ?? 24) + loadBias));
    const speed = Math.max(12, Math.round(src.speedKmh * speedScale));
    const cons = inCutoff
      ? src.instantLPer100km ?? 0
      : Math.max(2.2, Math.round(((src.instantLPer100km ?? 5.5) + loadBias * 0.14) * 10) / 10);
    const rpm = Math.max(1100, Math.round((src.rpm ?? 2000) + loadBias * 28));
    return {
      ...src,
      offsetSeconds: idx * 45,
      speedKmh: speed,
      throttlePct: throttle,
      instantLPer100km: cons,
      rpm,
      score: Math.min(100, Math.max(20, src.score - Math.round(loadBias * 0.7))),
    };
  });
}

export function mockEcoSession(): EcoSessionReport {
  const latestTrip = MOCK_TRIPS[0];
  const stageCounters = countersForMockTrip(latestTrip?.id ?? 41)[0];
  const { scores, grade } = evaluateEco(stageCounters);
  const stats = computeEcoStats(stageCounters);
  const impacts = analyzeEcoImpacts(stageCounters);
  const tips = generateEcoTips(stageCounters, scores, impacts);
  const detail = latestTrip ? MOCK_TRIP_DETAILS[latestTrip.id] : undefined;
  const stage = detail?.stages[0];

  return {
    stageId: stage?.id ?? 411,
    tripId: latestTrip?.id ?? 41,
    isLive: false,
    hasData: true,
    startedAt: stage?.startTime ?? Date.now() - 45 * 60_000,
    endedAt: stage?.endTime ?? Date.now() - 12 * 60_000,
    scores,
    grade,
    stats,
    live: null,
    impacts,
    tips,
    timeline: MOCK_SESSION_TIMELINE,
  };
}

export function mockEcoTripReport(tripId: number): EcoTripReport | null {
  const trip = MOCK_TRIPS.find((t) => t.id === tripId);
  if (!trip) return null;
  const detail = MOCK_TRIP_DETAILS[tripId];
  const stageCounters = countersForMockTrip(tripId);
  const merged = sumEcoCounters(stageCounters);
  const { scores, grade } = evaluateEco(merged);
  const stats = computeEcoStats(merged, {
    distanceKm: trip.totalDistanceKm,
    fuelLiters: trip.totalFuelLiters,
  });
  const impacts = analyzeEcoImpacts(merged);
  const tips = generateEcoTips(merged, scores, impacts);

  const stages: EcoStageSummary[] = stageCounters.map((counters, idx) => {
    const st = detail?.stages[idx];
    const evalStage = evaluateEco(counters);
    const stStats = computeEcoStats(counters, {
      distanceKm: st?.distanceKm ?? counters.distanceKm,
      fuelLiters: st?.fuelLiters ?? counters.fuelLiters,
    });
    return {
      stageId: st?.id ?? tripId * 10 + idx + 1,
      stageNumber: idx + 1,
      startTime: st?.startTime ?? trip.startTime + idx * 3_600_000,
      endTime: st?.endTime ?? trip.endTime,
      distanceKm: stStats.distanceKm,
      fuelLiters: stStats.fuelLiters,
      avgConsumptionLPer100km: stStats.avgConsumptionLPer100km,
      cutoffDistanceKm: stStats.cutoffDistanceKm,
      cutoffPct: stStats.cutoffPct,
      scores: evalStage.scores,
      grade: evalStage.grade,
    };
  });

  return {
    tripId: trip.id,
    title: trip.title,
    startTime: trip.startTime,
    endTime: trip.endTime,
    status: trip.status,
    legs: stages.length,
    hasData: true,
    scores,
    grade,
    stats,
    impacts,
    tips,
    stages,
    timeline: mockTimelineForTrip(trip.id),
  };
}

export function mockEcoOverview(preset = "30d"): EcoOverviewReport {
  const now = Date.now();
  const days = preset === "7d" ? 7 : preset === "90d" ? 90 : preset === "all" ? 365 : 30;
  const from = now - days * 86_400_000;

  const filteredTrips =
    preset === "all" ? MOCK_TRIPS : MOCK_TRIPS.filter((t) => t.startTime >= from);
  const usedTrips = filteredTrips.length > 0 ? filteredTrips : MOCK_TRIPS.slice(0, 2);

  const allCounters = usedTrips.flatMap((t) => countersForMockTrip(t.id));
  const merged = sumEcoCounters(allCounters);
  const { scores, grade } = evaluateEco(merged);
  const stats = computeEcoStats(merged);
  const impacts = analyzeEcoImpacts(merged);
  const tips = generateEcoTips(merged, scores, impacts);

  const tripMeta = usedTrips.map((trip) => {
    const tripCounters = sumEcoCounters(countersForMockTrip(trip.id));
    const evaluated = evaluateEco(tripCounters);
    const tripStats = computeEcoStats(tripCounters, {
      distanceKm: trip.totalDistanceKm,
      fuelLiters: trip.totalFuelLiters,
    });
    return { trip, tripCounters, evaluated, tripStats };
  });

  const recentTrips: EcoTripListEntry[] = tripMeta.map(({ trip, tripCounters, evaluated }) => ({
    tripId: trip.id,
    title: trip.title,
    startTime: trip.startTime,
    endTime: trip.endTime,
    status: trip.status,
    legs: trip.legs,
    distanceKm: trip.totalDistanceKm,
    avgConsumptionLPer100km: trip.avgConsumptionLPer100km,
    cutoffDistanceKm: Math.round(tripCounters.cutoffDistanceKm * 100) / 100,
    overall: evaluated.scores.overall,
    grade: evaluated.grade,
  }));

  const previousOverall =
    scores.overall !== null ? Math.max(40, scores.overall - (preset === "7d" ? 4 : 3)) : null;

  const trend = tripMeta
    .filter((entry) => entry.evaluated.scores.overall !== null)
    .slice(0, 12)
    .reverse()
    .map(({ trip, tripCounters, evaluated, tripStats }) => {
      const d = new Date(trip.startTime);
      const label = `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
      return {
        tripId: trip.id,
        timestamp: trip.startTime,
        label: trip.title ?? label,
        overall: evaluated.scores.overall!,
        grade: evaluated.grade,
        distanceKm: trip.totalDistanceKm,
        cutoffDistanceKm: Math.round(tripCounters.cutoffDistanceKm * 100) / 100,
        cutoffPct: tripStats.cutoffPct,
        avgConsumptionLPer100km: trip.avgConsumptionLPer100km ?? tripStats.avgConsumptionLPer100km,
        acceleration: evaluated.scores.acceleration,
        anticipation: evaluated.scores.anticipation,
        shifting: evaluated.scores.shifting,
        smoothness: evaluated.scores.smoothness,
        harshAccelCount: Math.round(tripCounters.harshAccelCount),
        harshBrakeCount: Math.round(tripCounters.harshBrakeCount),
      };
    });

  return {
    preset,
    from,
    to: now,
    hasData: true,
    tripCount: recentTrips.length,
    scores,
    grade,
    previousOverall,
    scoreDelta:
      scores.overall !== null && previousOverall !== null
        ? scores.overall - previousOverall
        : null,
    stats,
    impacts,
    tips,
    trend,
    recentTrips,
  };
}

/** Lookup helper so `MOCK_TRIPS` and `GoodbyeScreen` mock stay consistent with EcoTrainer². */
export function mockEcoScoreForTrip(tripId: number): {
  ecoScore: number | null;
  ecoGrade: EcoTripReport["grade"];
  cutoffDistanceKm: number;
} {
  const merged = sumEcoCounters(countersForMockTrip(tripId));
  const { scores, grade } = evaluateEco(merged);
  return {
    ecoScore: scores.overall,
    ecoGrade: grade,
    cutoffDistanceKm: Math.round(merged.cutoffDistanceKm * 100) / 100,
  };
}
