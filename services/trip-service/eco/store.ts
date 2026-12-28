/**
 * SQLite persistence for EcoTrainer² (`eco_stage_metrics`).
 *
 * Shares the `TripStore` database handle (`ON DELETE CASCADE` on `trip_stages`),
 * so trip merges, splits and deletes stay automatically consistent.
 */

import type { DatabaseSync } from "node:sqlite";

import type {
  EcoStageCounters,
  EcoTimelinePoint,
} from "../../shared/eco-types.js";
import type { TripStatus } from "../../shared/trip-types.js";
import { normalizeEcoCounters } from "./model.js";

export interface StoredEcoStage {
  stageId: number;
  tripId: number;
  stageNumber: number;
  startTime: number;
  endTime: number | null;
  distanceKm: number;
  fuelLiters: number;
  status: TripStatus;
  counters: EcoStageCounters;
  timeline: EcoTimelinePoint[];
  overallScore: number | null;
  updatedAt: number;
}

export interface StoredEcoTripRow {
  tripId: number;
  title: string | null;
  startTime: number;
  endTime: number | null;
  status: TripStatus;
  totalDistanceKm: number;
  totalFuelLiters: number;
  legs: number;
  stages: StoredEcoStage[];
}

interface EcoJoinRow {
  stage_id: number;
  trip_id: number;
  stage_number: number;
  start_time: number;
  end_time: number | null;
  distance_km: number;
  fuel_liters: number;
  stage_status: string;
  counters_json: string;
  timeline_json: string;
  overall_score: number | null;
  updated_at: number;
}

interface TripRow {
  id: number;
  title: string | null;
  start_time: number;
  end_time: number | null;
  status: string;
  total_distance_km: number;
  total_fuel_liters: number;
}

function parseCounters(json: string): EcoStageCounters {
  try {
    return normalizeEcoCounters(JSON.parse(json) as Partial<EcoStageCounters>);
  } catch {
    return normalizeEcoCounters(null);
  }
}

function parseTimeline(json: string): EcoTimelinePoint[] {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? (parsed as EcoTimelinePoint[]) : [];
  } catch {
    return [];
  }
}

function toStoredStage(row: EcoJoinRow): StoredEcoStage {
  return {
    stageId: Number(row.stage_id),
    tripId: Number(row.trip_id),
    stageNumber: Number(row.stage_number),
    startTime: Number(row.start_time),
    endTime: row.end_time === null ? null : Number(row.end_time),
    distanceKm: Number(row.distance_km),
    fuelLiters: Number(row.fuel_liters),
    status: row.stage_status === "active" ? "active" : "completed",
    counters: parseCounters(row.counters_json),
    timeline: parseTimeline(row.timeline_json),
    overallScore: row.overall_score === null ? null : Number(row.overall_score),
    updatedAt: Number(row.updated_at),
  };
}

export class EcoStore {
  constructor(private readonly db: DatabaseSync) {}

  upsertStage(
    stageId: number,
    counters: Readonly<EcoStageCounters>,
    timeline: readonly EcoTimelinePoint[],
    overallScore: number | null,
    updatedAt: number,
  ): void {
    this.db
      .prepare(
        `
        INSERT INTO eco_stage_metrics (stage_id, counters_json, timeline_json, overall_score, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(stage_id) DO UPDATE SET
          counters_json = excluded.counters_json,
          timeline_json = excluded.timeline_json,
          overall_score = excluded.overall_score,
          updated_at = excluded.updated_at
        `,
      )
      .run(
        stageId,
        JSON.stringify(counters),
        JSON.stringify(timeline),
        overallScore,
        updatedAt,
      );
  }

  getStage(stageId: number): StoredEcoStage | null {
    const row = this.db
      .prepare(
        `
        SELECT
          e.stage_id, s.trip_id, s.stage_number, s.start_time, s.end_time,
          s.distance_km, s.fuel_liters, s.status AS stage_status,
          e.counters_json, e.timeline_json, e.overall_score, e.updated_at
        FROM eco_stage_metrics e
        JOIN trip_stages s ON s.id = e.stage_id
        WHERE e.stage_id = ?
        `,
      )
      .get(stageId) as EcoJoinRow | undefined;
    return row ? toStoredStage(row) : null;
  }

  getLatestStage(): StoredEcoStage | null {
    const row = this.db
      .prepare(
        `
        SELECT
          e.stage_id, s.trip_id, s.stage_number, s.start_time, s.end_time,
          s.distance_km, s.fuel_liters, s.status AS stage_status,
          e.counters_json, e.timeline_json, e.overall_score, e.updated_at
        FROM eco_stage_metrics e
        JOIN trip_stages s ON s.id = e.stage_id
        ORDER BY s.start_time DESC, e.stage_id DESC
        LIMIT 1
        `,
      )
      .get() as EcoJoinRow | undefined;
    return row ? toStoredStage(row) : null;
  }

  listStagesForTrip(tripId: number): StoredEcoStage[] {
    const rows = this.db
      .prepare(
        `
        SELECT
          e.stage_id, s.trip_id, s.stage_number, s.start_time, s.end_time,
          s.distance_km, s.fuel_liters, s.status AS stage_status,
          e.counters_json, e.timeline_json, e.overall_score, e.updated_at
        FROM eco_stage_metrics e
        JOIN trip_stages s ON s.id = e.stage_id
        WHERE s.trip_id = ?
        ORDER BY s.stage_number ASC, s.id ASC
        `,
      )
      .all(tripId) as unknown as EcoJoinRow[];
    return rows.map(toStoredStage);
  }

  listStagesInWindow(from: number, to: number): StoredEcoStage[] {
    const rows = this.db
      .prepare(
        `
        SELECT
          e.stage_id, s.trip_id, s.stage_number, s.start_time, s.end_time,
          s.distance_km, s.fuel_liters, s.status AS stage_status,
          e.counters_json, e.timeline_json, e.overall_score, e.updated_at
        FROM eco_stage_metrics e
        JOIN trip_stages s ON s.id = e.stage_id
        WHERE s.start_time >= ? AND s.start_time < ?
        ORDER BY s.start_time ASC, s.id ASC
        `,
      )
      .all(from, to) as unknown as EcoJoinRow[];
    return rows.map(toStoredStage);
  }

  /**
   * Lists trips (newest first) within an optional time window along with any
   * persisted eco stage rows belonging to each trip.
   */
  listTripsWithEco(options: { limit: number; from?: number; to?: number }): StoredEcoTripRow[] {
    const where: string[] = [];
    const params: (number | string)[] = [];
    if (options.from !== undefined) {
      where.push("start_time >= ?");
      params.push(options.from);
    }
    if (options.to !== undefined) {
      where.push("start_time < ?");
      params.push(options.to);
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    params.push(options.limit);

    const trips = this.db
      .prepare(
        `
        SELECT id, title, start_time, end_time, status, total_distance_km, total_fuel_liters
        FROM trips
        ${whereSql}
        ORDER BY start_time DESC, id DESC
        LIMIT ?
        `,
      )
      .all(...params) as unknown as TripRow[];

    if (trips.length === 0) return [];

    const ids = trips.map((t) => Number(t.id));
    const placeholders = ids.map(() => "?").join(", ");

    const stageCounts = this.db
      .prepare(
        `SELECT trip_id, COUNT(*) AS legs FROM trip_stages WHERE trip_id IN (${placeholders}) GROUP BY trip_id`,
      )
      .all(...ids) as unknown as { trip_id: number; legs: number }[];
    const legsMap = new Map<number, number>();
    for (const row of stageCounts) legsMap.set(Number(row.trip_id), Number(row.legs));

    const ecoRows = this.db
      .prepare(
        `
        SELECT
          e.stage_id, s.trip_id, s.stage_number, s.start_time, s.end_time,
          s.distance_km, s.fuel_liters, s.status AS stage_status,
          e.counters_json, e.timeline_json, e.overall_score, e.updated_at
        FROM eco_stage_metrics e
        JOIN trip_stages s ON s.id = e.stage_id
        WHERE s.trip_id IN (${placeholders})
        ORDER BY s.stage_number ASC, s.id ASC
        `,
      )
      .all(...ids) as unknown as EcoJoinRow[];

    const stagesByTrip = new Map<number, StoredEcoStage[]>();
    for (const row of ecoRows) {
      const stage = toStoredStage(row);
      const list = stagesByTrip.get(stage.tripId);
      if (list) list.push(stage);
      else stagesByTrip.set(stage.tripId, [stage]);
    }

    return trips.map((t) => {
      const tripId = Number(t.id);
      return {
        tripId,
        title: t.title,
        startTime: Number(t.start_time),
        endTime: t.end_time === null ? null : Number(t.end_time),
        status: t.status === "active" ? "active" : "completed",
        totalDistanceKm: Number(t.total_distance_km),
        totalFuelLiters: Number(t.total_fuel_liters),
        legs: legsMap.get(tripId) ?? 0,
        stages: stagesByTrip.get(tripId) ?? [],
      };
    });
  }

  /** Batch-loads eco stages for a given set of trip IDs (avoids N+1 queries in TripHistory). */
  stagesByTripIds(tripIds: readonly number[]): Map<number, StoredEcoStage[]> {
    const result = new Map<number, StoredEcoStage[]>();
    if (tripIds.length === 0) return result;
    const placeholders = tripIds.map(() => "?").join(", ");
    const rows = this.db
      .prepare(
        `
        SELECT
          e.stage_id, s.trip_id, s.stage_number, s.start_time, s.end_time,
          s.distance_km, s.fuel_liters, s.status AS stage_status,
          e.counters_json, e.timeline_json, e.overall_score, e.updated_at
        FROM eco_stage_metrics e
        JOIN trip_stages s ON s.id = e.stage_id
        WHERE s.trip_id IN (${placeholders})
        ORDER BY s.stage_number ASC, s.id ASC
        `,
      )
      .all(...tripIds) as unknown as EcoJoinRow[];

    for (const row of rows) {
      const stage = toStoredStage(row);
      const list = result.get(stage.tripId);
      if (list) list.push(stage);
      else result.set(stage.tripId, [stage]);
    }
    return result;
  }
}
