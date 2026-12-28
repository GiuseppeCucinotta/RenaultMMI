/**
 * Stateful EcoTrainer² ingestion tracker and read-model builder.
 *
 * Consumes ~4 Hz {@link EcoTelemetrySample} frames, tracks the currently open
 * driving stage in lockstep with `TripEngine`, persists additive counters to
 * {@link EcoStore}, and builds the HTTP payloads for `/api/eco/*` plus the
 * lightweight eco summaries used by `GoodbyeScreen` and `TripHistory`.
 */

import type {
  EcoGrade,
  EcoInstantState,
  EcoLiveResponse,
  EcoLiveSnapshot,
  EcoOverviewReport,
  EcoSessionReport,
  EcoStageCounters,
  EcoStageSummary,
  EcoTimelinePoint,
  EcoTrendPoint,
  EcoTripListEntry,
  EcoTripReport,
  TripEcoSseState,
} from "../../shared/eco-types.js";
import type { TripQueryService } from "../query.js";
import type { TripStore } from "../store/store.js";
import { previousWindow, type PeriodPreset } from "../trip/buckets.js";
import {
  analyzeEcoImpacts,
  computeEcoStats,
  createEcoStepState,
  emptyEcoCounters,
  evaluateEco,
  generateEcoTips,
  hasEnoughEcoData,
  stepEcoCounters,
  sumEcoCounters,
  type EcoStepState,
  type EcoTelemetrySample,
} from "./model.js";
import type { EcoStore, StoredEcoStage } from "./store.js";

const FLUSH_INTERVAL_MS = 3_000;
const TIMELINE_BUCKET_SECONDS = 20;
const MAX_TIMELINE_POINTS = 40;

interface TimelineAccumulator {
  bucketIndex: number;
  startOffsetSeconds: number;
  sampleCount: number;
  speedSum: number;
  cutoffCount: number;
  brakeCount: number;
  scoreSum: number;
  throttleSum: number;
  throttleCount: number;
  rpmSum: number;
  rpmCount: number;
  consumptionSum: number;
  consumptionCount: number;
  peakAccelMps2: number;
  harshEvent: boolean;
  dominantState: EcoInstantState;
}

interface ActiveEcoSession {
  stageId: number | null;
  tripId: number | null;
  startedAt: number;
  counters: EcoStageCounters;
  stepState: EcoStepState;
  timeline: EcoTimelinePoint[];
  bucket: TimelineAccumulator | null;
  lastFlushAt: number;
}

export interface EcoTrackerOptions {
  ecoStore: EcoStore;
  tripStore: TripStore;
  query: TripQueryService;
  now?: () => number;
  onChange?: () => void;
}

export class EcoTracker {
  private readonly ecoStore: EcoStore;
  private readonly tripStore: TripStore;
  private readonly query: TripQueryService;
  private readonly now: () => number;
  private readonly onChange: (() => void) | undefined;

  private active: ActiveEcoSession | null = null;
  private liveSnapshot: EcoLiveSnapshot | null = null;
  private revision = 0;
  private lastBroadcastScore: number | null = null;
  private lastBroadcastState: EcoInstantState = "off";
  private lastBroadcastCutoff = false;
  private lastBroadcastAt = 0;

  constructor(options: EcoTrackerOptions) {
    this.ecoStore = options.ecoStore;
    this.tripStore = options.tripStore;
    this.query = options.query;
    this.now = options.now ?? Date.now;
    this.onChange = options.onChange;
  }

  /* ------------------------------ ingestion ------------------------------- */

  /** Ingests one high-rate (~4 Hz) telemetry sample. */
  ingestSample(
    sample: EcoTelemetrySample,
    stageContext?: { stageId: number | null; tripId: number | null },
  ): void {
    if (sample.engineRunning) {
      if (!this.active) {
        this.active = {
          stageId: stageContext?.stageId ?? null,
          tripId: stageContext?.tripId ?? null,
          startedAt: sample.timestamp,
          counters: emptyEcoCounters(),
          stepState: createEcoStepState(),
          timeline: [],
          bucket: null,
          lastFlushAt: sample.timestamp,
        };
      } else if (stageContext) {
        if (stageContext.stageId && this.active.stageId === null) {
          this.active.stageId = stageContext.stageId;
        }
        if (stageContext.tripId && this.active.tripId === null) {
          this.active.tripId = stageContext.tripId;
        }
      }

      const step = stepEcoCounters(this.active.counters, this.active.stepState, sample);
      this.liveSnapshot = step.live;
      this.recordTimelineSample(
        this.active,
        sample,
        step.inCutoff,
        step.instantState,
        step.accelMps2,
        step.live.instantLPer100km,
      );

      if (
        this.active.stageId !== null &&
        sample.timestamp - this.active.lastFlushAt >= FLUSH_INTERVAL_MS
      ) {
        this.flushActive(sample.timestamp);
      }
      this.maybeNotifyLive(sample.timestamp, step.instantState, step.inCutoff);
    } else {
      // Engine off: update live snapshot (state = "off") and flush any open session.
      const stepState = this.active?.stepState ?? createEcoStepState();
      const scratch = emptyEcoCounters();
      const step = stepEcoCounters(scratch, stepState, sample);
      this.liveSnapshot = step.live;
      if (this.active?.stageId !== null && this.active !== null) {
        this.flushActive(sample.timestamp);
      }
      this.maybeNotifyLive(sample.timestamp, "off", false);
    }
  }

  /* ----------------------- stage lifecycle hooks ------------------------- */

  /** Called by `TripEngine` when the active stage receives a persisted DB id. */
  onStagePersisted(stageId: number, tripId: number, timestamp: number): void {
    if (!this.active) {
      this.active = {
        stageId,
        tripId,
        startedAt: timestamp,
        counters: emptyEcoCounters(),
        stepState: createEcoStepState(),
        timeline: [],
        bucket: null,
        lastFlushAt: timestamp,
      };
    } else {
      this.active.stageId = stageId;
      this.active.tripId = tripId;
    }
    this.flushActive(timestamp);
    this.bumpRevision();
  }

  /** Called by `TripEngine` on periodic stage flushes. */
  onStageFlushed(stageId: number, tripId: number, timestamp: number): void {
    if (!this.active) return;
    if (this.active.stageId === null) {
      this.active.stageId = stageId;
      this.active.tripId = tripId;
    }
    if (this.active.stageId === stageId) {
      this.flushActive(timestamp);
    }
  }

  /** Called by `TripEngine` when a driving stage completes and closes. */
  onStageClosed(stageId: number, timestamp: number): void {
    if (this.active && (this.active.stageId === stageId || this.active.stageId === null)) {
      this.active.stageId = stageId;
      this.finalizeTimelineBucket(this.active);
      this.flushActive(timestamp);
      this.active = null;
      this.bumpRevision();
    }
  }

  /** Called by `TripEngine` when a stage that never moved is discarded. */
  onStageDiscarded(stageId: number): void {
    if (this.active && (this.active.stageId === stageId || stageId === 0)) {
      this.active = null;
      this.bumpRevision();
    }
  }

  /** Flushes in-RAM eco metrics to SQLite before shutdown. */
  flushBeforeShutdown(): void {
    if (this.active && this.active.stageId !== null) {
      this.finalizeTimelineBucket(this.active);
      this.flushActive(this.now());
    }
  }

  /** Bumps SSE eco revision after external trip mutations (merge/split/delete/seed). */
  notifyMutation(): void {
    this.bumpRevision();
  }

  /* ------------------------------ SSE state ------------------------------ */

  sseState(): TripEcoSseState {
    const evaluated = this.active ? evaluateEco(this.active.counters) : null;
    return {
      revision: this.revision,
      liveScore: evaluated?.scores.overall ?? null,
      instantState: this.liveSnapshot?.instantState ?? "off",
      inCutoff: this.liveSnapshot?.inCutoff ?? false,
    };
  }

  /* ------------------------------ summaries ------------------------------ */

  /** Lightweight summary for `GoodbyeScreen` (`/api/trips/current-summary`). */
  summaryForCurrentTrip(tripId: number | null): {
    ecoScore: number | null;
    ecoGrade: EcoGrade | null;
    cutoffDistanceKm: number | null;
  } {
    if (this.active && hasEnoughEcoData(this.active.counters)) {
      const { scores, grade } = evaluateEco(this.active.counters);
      return {
        ecoScore: scores.overall,
        ecoGrade: grade,
        cutoffDistanceKm: Math.round(this.active.counters.cutoffDistanceKm * 100) / 100,
      };
    }

    if (tripId !== null && tripId > 0) {
      const stages = this.ecoStore.listStagesForTrip(tripId);
      if (stages.length > 0) {
        const merged = sumEcoCounters(stages.map((s) => s.counters));
        if (hasEnoughEcoData(merged)) {
          const { scores, grade } = evaluateEco(merged);
          return {
            ecoScore: scores.overall,
            ecoGrade: grade,
            cutoffDistanceKm: Math.round(merged.cutoffDistanceKm * 100) / 100,
          };
        }
      }
    }

    return { ecoScore: null, ecoGrade: null, cutoffDistanceKm: null };
  }

  /** Batch eco scores for `TripQueryService.listTrips` / `tripDetail`. */
  tripScoreMap(tripIds: readonly number[]): Map<number, { ecoScore: number | null; ecoGrade: EcoGrade }> {
    const result = new Map<number, { ecoScore: number | null; ecoGrade: EcoGrade }>();
    const byTrip = this.ecoStore.stagesByTripIds(tripIds);
    for (const tripId of tripIds) {
      const stored = byTrip.get(tripId) ?? [];
      const countersList = stored.map((s) => s.counters);
      // Overlay live RAM counters if this trip owns the currently active stage.
      if (
        this.active &&
        this.active.tripId === tripId &&
        (this.active.stageId === null || !stored.some((s) => s.stageId === this.active?.stageId))
      ) {
        countersList.push(this.active.counters);
      } else if (this.active && this.active.tripId === tripId && this.active.stageId !== null) {
        const idx = stored.findIndex((s) => s.stageId === this.active?.stageId);
        if (idx >= 0) countersList[idx] = this.active.counters;
      }

      if (countersList.length === 0) continue;
      const merged = sumEcoCounters(countersList);
      const { scores, grade } = evaluateEco(merged);
      result.set(tripId, { ecoScore: scores.overall, ecoGrade: grade });
    }
    return result;
  }

  /* ---------------------------- HTTP reports ----------------------------- */

  buildLiveResponse(): EcoLiveResponse {
    if (this.active) {
      const { scores, grade } = evaluateEco(this.active.counters);
      return {
        stageId: this.active.stageId,
        tripId: this.active.tripId,
        isLive: true,
        scores,
        grade,
        cutoffDistanceKm: Math.round(this.active.counters.cutoffDistanceKm * 100) / 100,
        live: this.liveSnapshot,
      };
    }

    const latest = this.ecoStore.getLatestStage();
    if (latest) {
      const { scores, grade } = evaluateEco(latest.counters);
      return {
        stageId: latest.stageId,
        tripId: latest.tripId,
        isLive: false,
        scores,
        grade,
        cutoffDistanceKm: Math.round(latest.counters.cutoffDistanceKm * 100) / 100,
        live: this.liveSnapshot,
      };
    }

    return {
      stageId: null,
      tripId: null,
      isLive: false,
      scores: {
        overall: null,
        acceleration: null,
        anticipation: null,
        shifting: null,
        smoothness: null,
      },
      grade: "insufficient",
      cutoffDistanceKm: 0,
      live: this.liveSnapshot,
    };
  }

  buildSessionReport(): EcoSessionReport {
    if (this.active && (this.active.counters.movingSeconds > 0 || this.active.counters.idleSeconds > 0)) {
      const { scores, grade } = evaluateEco(this.active.counters);
      const stats = computeEcoStats(this.active.counters);
      const impacts = analyzeEcoImpacts(this.active.counters);
      const tips = generateEcoTips(this.active.counters, scores, impacts);
      const timeline = this.currentTimelineSnapshot(this.active);
      return {
        stageId: this.active.stageId,
        tripId: this.active.tripId,
        isLive: true,
        hasData: hasEnoughEcoData(this.active.counters),
        startedAt: this.active.startedAt,
        endedAt: null,
        scores,
        grade,
        stats,
        live: this.liveSnapshot,
        impacts,
        tips,
        timeline,
      };
    }

    const latest = this.ecoStore.getLatestStage();
    if (latest) {
      const { scores, grade } = evaluateEco(latest.counters);
      const stats = computeEcoStats(latest.counters, {
        distanceKm: latest.distanceKm,
        fuelLiters: latest.fuelLiters,
      });
      const impacts = analyzeEcoImpacts(latest.counters);
      const tips = generateEcoTips(latest.counters, scores, impacts);
      return {
        stageId: latest.stageId,
        tripId: latest.tripId,
        isLive: latest.status === "active",
        hasData: hasEnoughEcoData(latest.counters),
        startedAt: latest.startTime,
        endedAt: latest.endTime,
        scores,
        grade,
        stats,
        live: this.liveSnapshot,
        impacts,
        tips,
        timeline: latest.timeline,
      };
    }

    const empty = emptyEcoCounters();
    return {
      stageId: null,
      tripId: null,
      isLive: false,
      hasData: false,
      startedAt: null,
      endedAt: null,
      scores: {
        overall: null,
        acceleration: null,
        anticipation: null,
        shifting: null,
        smoothness: null,
      },
      grade: "insufficient",
      stats: computeEcoStats(empty),
      live: this.liveSnapshot,
      impacts: [],
      tips: [],
      timeline: [],
    };
  }

  buildTripReport(tripId: number): EcoTripReport | null {
    const trip = this.tripStore.getTrip(tripId);
    if (!trip) return null;

    const tripStages = this.tripStore.listStages(tripId);
    const storedEco = this.ecoStore.listStagesForTrip(tripId);
    const ecoByStage = new Map<number, StoredEcoStage>(storedEco.map((s) => [s.stageId, s]));

    const stageSummaries: EcoStageSummary[] = [];
    const countersList: EcoStageCounters[] = [];
    const combinedTimeline: EcoTimelinePoint[] = [];
    let timelineOffsetBase = 0;

    for (const stage of tripStages) {
      const liveMatch = this.active && this.active.stageId === stage.id ? this.active : null;
      const stored = ecoByStage.get(stage.id);
      const counters = liveMatch?.counters ?? stored?.counters ?? null;
      const stageTimeline = liveMatch
        ? this.currentTimelineSnapshot(liveMatch)
        : (stored?.timeline ?? []);

      if (stageTimeline.length > 0) {
        for (const pt of stageTimeline) {
          combinedTimeline.push({
            ...pt,
            offsetSeconds: timelineOffsetBase + pt.offsetSeconds,
          });
        }
        const lastOffset = stageTimeline[stageTimeline.length - 1].offsetSeconds;
        timelineOffsetBase += Math.max(TIMELINE_BUCKET_SECONDS, lastOffset + TIMELINE_BUCKET_SECONDS);
      }

      if (counters) countersList.push(counters);
      const evaluated = counters
        ? evaluateEco(counters)
        : {
            scores: {
              overall: null,
              acceleration: null,
              anticipation: null,
              shifting: null,
              smoothness: null,
            },
            grade: "insufficient" as EcoGrade,
          };
      const stats = counters ? computeEcoStats(counters, { distanceKm: stage.distanceKm, fuelLiters: stage.fuelLiters }) : null;

      stageSummaries.push({
        stageId: stage.id,
        stageNumber: stage.stageNumber,
        startTime: stage.startTime,
        endTime: stage.endTime,
        distanceKm: Math.round(stage.distanceKm * 100) / 100,
        fuelLiters: Math.round(stage.fuelLiters * 100) / 100,
        avgConsumptionLPer100km:
          stage.distanceKm > 0 && stage.fuelLiters > 0
            ? Math.round((stage.fuelLiters / stage.distanceKm) * 1000) / 10
            : null,
        cutoffDistanceKm: stats?.cutoffDistanceKm ?? 0,
        cutoffPct: stats?.cutoffPct ?? 0,
        scores: evaluated.scores,
        grade: evaluated.grade,
      });
    }

    const merged = sumEcoCounters(countersList);
    const hasData = hasEnoughEcoData(merged);
    const { scores, grade } = evaluateEco(merged);
    const stats = computeEcoStats(merged, {
      distanceKm: trip.totalDistanceKm,
      fuelLiters: trip.totalFuelLiters,
    });
    const impacts = analyzeEcoImpacts(merged);
    const tips = generateEcoTips(merged, scores, impacts);

    return {
      tripId: trip.id,
      title: trip.title,
      startTime: trip.startTime,
      endTime: trip.endTime,
      status: trip.status,
      legs: tripStages.length,
      hasData,
      scores,
      grade,
      stats,
      impacts,
      tips,
      stages: stageSummaries,
      timeline: compactTimeline(combinedTimeline, MAX_TIMELINE_POINTS),
    };
  }

  buildOverviewReport(options: { preset?: PeriodPreset; from?: number; to?: number } = {}): EcoOverviewReport {
    const preset: PeriodPreset = options.preset ?? "30d";
    const window = this.query.resolvePeriod({ preset, from: options.from, to: options.to });
    const prevWindow = previousWindow(window);

    const currentStages = this.ecoStore.listStagesInWindow(window.from, window.to);
    const prevStages = this.ecoStore.listStagesInWindow(prevWindow.from, prevWindow.to);

    const mergedCurrent = sumEcoCounters(currentStages.map((s) => s.counters));
    const mergedPrev = sumEcoCounters(prevStages.map((s) => s.counters));

    const currentDistance = currentStages.reduce((sum, s) => sum + s.distanceKm, 0);
    const currentFuel = currentStages.reduce((sum, s) => sum + s.fuelLiters, 0);

    const { scores, grade } = evaluateEco(mergedCurrent);
    const prevEval = evaluateEco(mergedPrev);
    const previousOverall = prevEval.scores.overall;
    const scoreDelta =
      scores.overall !== null && previousOverall !== null
        ? scores.overall - previousOverall
        : null;

    const stats = computeEcoStats(mergedCurrent, {
      distanceKm: currentDistance > 0 ? currentDistance : undefined,
      fuelLiters: currentFuel > 0 ? currentFuel : undefined,
    });
    const impacts = analyzeEcoImpacts(mergedCurrent);
    const tips = generateEcoTips(mergedCurrent, scores, impacts);

    const trips = this.ecoStore.listTripsWithEco({
      limit: 30,
      ...(preset !== "all" ? { from: window.from, to: window.to } : {}),
    });

    const tripMeta = trips.map((trip) => {
      const counters = sumEcoCounters(trip.stages.map((s) => s.counters));
      const evalTrip = evaluateEco(counters);
      const tripStats = computeEcoStats(counters, {
        distanceKm: trip.totalDistanceKm,
        fuelLiters: trip.totalFuelLiters,
      });
      const avgL100 =
        trip.totalDistanceKm > 0 && trip.totalFuelLiters > 0
          ? Math.round((trip.totalFuelLiters / trip.totalDistanceKm) * 1000) / 10
          : tripStats.avgConsumptionLPer100km;
      return {
        trip,
        counters,
        evalTrip,
        tripStats,
        avgL100,
      };
    });

    const recentTrips: EcoTripListEntry[] = tripMeta.map(({ trip, counters, evalTrip, avgL100 }) => ({
      tripId: trip.tripId,
      title: trip.title,
      startTime: trip.startTime,
      endTime: trip.endTime,
      status: trip.status,
      legs: trip.legs,
      distanceKm: Math.round(trip.totalDistanceKm * 100) / 100,
      avgConsumptionLPer100km: avgL100,
      cutoffDistanceKm: Math.round(counters.cutoffDistanceKm * 100) / 100,
      overall: evalTrip.scores.overall,
      grade: evalTrip.grade,
    }));

    // Trend: oldest → newest scored trips (up to 16 points for cross-referenced charts)
    const trend: EcoTrendPoint[] = tripMeta
      .filter((entry) => entry.evalTrip.scores.overall !== null)
      .slice(0, 16)
      .reverse()
      .map(({ trip, counters, evalTrip, tripStats, avgL100 }) => ({
        tripId: trip.tripId,
        timestamp: trip.startTime,
        label: trip.title ?? shortDateLabel(trip.startTime),
        overall: evalTrip.scores.overall!,
        grade: evalTrip.grade,
        distanceKm: Math.round(trip.totalDistanceKm * 100) / 100,
        cutoffDistanceKm: Math.round(counters.cutoffDistanceKm * 100) / 100,
        cutoffPct: tripStats.cutoffPct,
        avgConsumptionLPer100km: avgL100,
        acceleration: evalTrip.scores.acceleration,
        anticipation: evalTrip.scores.anticipation,
        shifting: evalTrip.scores.shifting,
        smoothness: evalTrip.scores.smoothness,
        harshAccelCount: Math.round(counters.harshAccelCount),
        harshBrakeCount: Math.round(counters.harshBrakeCount),
      }));

    return {
      preset,
      from: window.from,
      to: window.to,
      hasData: hasEnoughEcoData(mergedCurrent),
      tripCount: recentTrips.length,
      scores,
      grade,
      previousOverall,
      scoreDelta,
      stats,
      impacts,
      tips,
      trend,
      recentTrips,
    };
  }

  /* ------------------------------- internals ----------------------------- */

  private flushActive(timestamp: number): void {
    const session = this.active;
    if (!session || session.stageId === null) return;
    const { scores } = evaluateEco(session.counters);
    const timeline = this.currentTimelineSnapshot(session);
    this.ecoStore.upsertStage(
      session.stageId,
      session.counters,
      timeline,
      scores.overall,
      timestamp,
    );
    session.lastFlushAt = timestamp;
  }

  private bumpRevision(): void {
    this.revision += 1;
    this.onChange?.();
  }

  private maybeNotifyLive(
    timestamp: number,
    instantState: EcoInstantState,
    inCutoff: boolean,
  ): void {
    const liveScore = this.active ? evaluateEco(this.active.counters).scores.overall : null;
    const stateChanged =
      liveScore !== this.lastBroadcastScore ||
      instantState !== this.lastBroadcastState ||
      inCutoff !== this.lastBroadcastCutoff;

    // Throttle SSE broadcasts to avoid spamming on high-rate CAN ticks.
    if (!stateChanged) return;
    if (timestamp - this.lastBroadcastAt < 500 && inCutoff === this.lastBroadcastCutoff) return;

    this.lastBroadcastScore = liveScore;
    this.lastBroadcastState = instantState;
    this.lastBroadcastCutoff = inCutoff;
    this.lastBroadcastAt = timestamp;
    this.revision += 1;
    this.onChange?.();
  }

  private recordTimelineSample(
    session: ActiveEcoSession,
    sample: EcoTelemetrySample,
    inCutoff: boolean,
    state: EcoInstantState,
    accelMps2: number,
    instantLPer100km: number | null,
  ): void {
    const offsetSeconds = Math.max(0, Math.floor((sample.timestamp - session.startedAt) / 1000));
    const bucketIndex = Math.floor(offsetSeconds / TIMELINE_BUCKET_SECONDS);
    const instantPointScore = scoreForInstantState(state);

    if (session.bucket && session.bucket.bucketIndex !== bucketIndex) {
      this.finalizeTimelineBucket(session);
    }

    if (!session.bucket) {
      session.bucket = {
        bucketIndex,
        startOffsetSeconds: bucketIndex * TIMELINE_BUCKET_SECONDS,
        sampleCount: 0,
        speedSum: 0,
        cutoffCount: 0,
        brakeCount: 0,
        scoreSum: 0,
        throttleSum: 0,
        throttleCount: 0,
        rpmSum: 0,
        rpmCount: 0,
        consumptionSum: 0,
        consumptionCount: 0,
        peakAccelMps2: 0,
        harshEvent: false,
        dominantState: state,
      };
    }

    const b = session.bucket;
    b.sampleCount += 1;
    b.speedSum += sample.speedKmh ?? 0;
    if (inCutoff) b.cutoffCount += 1;
    if (sample.brake) b.brakeCount += 1;
    b.scoreSum += instantPointScore;
    if (sample.throttlePct !== null) {
      b.throttleSum += sample.throttlePct;
      b.throttleCount += 1;
    }
    if (sample.rpm !== null && sample.rpm > 0) {
      b.rpmSum += sample.rpm;
      b.rpmCount += 1;
    }
    if (instantLPer100km !== null && Number.isFinite(instantLPer100km)) {
      b.consumptionSum += Math.min(25, Math.max(0, instantLPer100km));
      b.consumptionCount += 1;
    }
    if (accelMps2 > b.peakAccelMps2) {
      b.peakAccelMps2 = accelMps2;
    }
    if (accelMps2 >= 2.1 || accelMps2 <= -2.5 || (sample.throttlePct !== null && sample.throttlePct >= 70)) {
      b.harshEvent = true;
    }
    // Prefer highlighting cut-off or heavy states over neutral cruise inside the same bucket.
    if (state === "cutoff" || (state === "heavy" && b.dominantState !== "cutoff")) {
      b.dominantState = state;
    } else if (b.sampleCount === 1) {
      b.dominantState = state;
    }
  }

  private finalizeTimelineBucket(session: ActiveEcoSession): void {
    const b = session.bucket;
    if (!b || b.sampleCount === 0) return;
    session.bucket = null;

    session.timeline.push(bucketToTimelinePoint(b));
    if (session.timeline.length > MAX_TIMELINE_POINTS) {
      session.timeline = compactTimeline(session.timeline, MAX_TIMELINE_POINTS);
    }
  }

  private currentTimelineSnapshot(session: ActiveEcoSession): EcoTimelinePoint[] {
    const base = [...session.timeline];
    const b = session.bucket;
    if (b && b.sampleCount > 0) {
      base.push(bucketToTimelinePoint(b));
    }
    return base;
  }
}

function bucketToTimelinePoint(b: TimelineAccumulator): EcoTimelinePoint {
  return {
    offsetSeconds: b.startOffsetSeconds,
    score: Math.round(b.scoreSum / b.sampleCount),
    speedKmh: Math.round(b.speedSum / b.sampleCount),
    cutoffPct: Math.round((b.cutoffCount / b.sampleCount) * 100),
    state: b.dominantState,
    throttlePct: b.throttleCount > 0 ? Math.round(b.throttleSum / b.throttleCount) : null,
    rpm: b.rpmCount > 0 ? Math.round(b.rpmSum / b.rpmCount) : null,
    instantLPer100km:
      b.consumptionCount > 0
        ? Math.round((b.consumptionSum / b.consumptionCount) * 10) / 10
        : null,
    brakePct: Math.round((b.brakeCount / b.sampleCount) * 100),
    peakAccelMps2: Math.round(b.peakAccelMps2 * 10) / 10,
    harshEvent: b.harshEvent,
  };
}

function avgOpt(a: number | null | undefined, b: number | null | undefined, digits = 0): number | null {
  const validA = typeof a === "number" && Number.isFinite(a);
  const validB = typeof b === "number" && Number.isFinite(b);
  if (!validA && !validB) return null;
  const val = validA && validB ? (a + b) / 2 : validA ? a : (b as number);
  const f = 10 ** digits;
  return Math.round(val * f) / f;
}

function compactTimeline(points: readonly EcoTimelinePoint[], maxPoints: number): EcoTimelinePoint[] {
  let current = [...points];
  while (current.length > maxPoints) {
    const compacted: EcoTimelinePoint[] = [];
    for (let i = 0; i < current.length; i += 2) {
      const a = current[i];
      const next = current[i + 1];
      if (!next) {
        compacted.push(a);
      } else {
        compacted.push({
          offsetSeconds: a.offsetSeconds,
          score: Math.round((a.score + next.score) / 2),
          speedKmh: Math.round((a.speedKmh + next.speedKmh) / 2),
          cutoffPct: Math.round((a.cutoffPct + next.cutoffPct) / 2),
          state: a.cutoffPct >= 30 || next.cutoffPct >= 30 ? "cutoff" : next.state,
          throttlePct: avgOpt(a.throttlePct, next.throttlePct, 0),
          rpm: avgOpt(a.rpm, next.rpm, 0),
          instantLPer100km: avgOpt(a.instantLPer100km, next.instantLPer100km, 1),
          brakePct: Math.round(((a.brakePct ?? 0) + (next.brakePct ?? 0)) / 2),
          peakAccelMps2: Math.max(a.peakAccelMps2 ?? 0, next.peakAccelMps2 ?? 0),
          harshEvent: Boolean(a.harshEvent || next.harshEvent),
        });
      }
    }
    current = compacted;
  }
  return current;
}

function scoreForInstantState(state: EcoInstantState): number {
  switch (state) {
    case "cutoff":
      return 100;
    case "eco":
      return 88;
    case "moderate":
      return 66;
    case "braking":
      return 55;
    case "heavy":
      return 32;
    case "idle":
      return 50;
    case "off":
      return 0;
  }
}

function shortDateLabel(timestamp: number): string {
  const date = new Date(timestamp);
  const dd = String(date.getDate()).padStart(2, "0");
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  return `${dd}/${mm}`;
}
