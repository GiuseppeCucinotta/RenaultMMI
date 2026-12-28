import { useEffect, useState } from "react";

import { mockEcoScoreForTrip } from "@/data/eco.mock";
import { MOCK_TRIP_DETAILS, MOCK_TRIPS } from "@/data/trip.mock";
import type { GoodbyeTripInput } from "@/lib/power/timeline";
import { getTripEndpoint } from "@/services/trip";
import type { EcoGrade } from "@/types/eco";
import type { TripDetail, TripIngestStatus, TripListBody } from "@/types/trip";

interface CurrentTripSummaryBody {
  summary: {
    tripId: number | null;
    distanceKm: number;
    liters: number;
    avgSpeedKmh: number | null;
    avgConsumptionLPer100km: number | null;
    avgConsumptionKmPerL: number | null;
    isLive: boolean;
    ecoScore?: number | null;
    ecoGrade?: EcoGrade | null;
    cutoffDistanceKm?: number | null;
  } | null;
}

interface LiveStageStatus extends TripIngestStatus {
  live?: {
    tripId: number;
    stageId: number;
    startTime: number;
    distanceKm: number;
    liters: number;
    movingSeconds: number;
  } | null;
}

function detailToInput(detail: TripDetail): GoodbyeTripInput {
  return {
    distanceKm: detail.totalDistanceKm,
    liters: detail.totalFuelLiters,
    avgSpeedKmh: detail.stats.avgSpeedKmh,
    avgConsumptionLPer100km: detail.stats.avgConsumptionLPer100km ?? detail.avgConsumptionLPer100km,
    avgConsumptionKmPerL: detail.stats.avgConsumptionKmPerL ?? detail.avgConsumptionKmPerL,
    ecoScore: detail.ecoScore ?? null,
    ecoGrade: detail.ecoGrade ?? null,
  };
}

function mockFallbackInput(): GoodbyeTripInput | null {
  const latest = MOCK_TRIPS[0];
  if (!latest) return null;
  const detail = MOCK_TRIP_DETAILS[latest.id];
  const eco = mockEcoScoreForTrip(latest.id);
  if (detail) {
    return {
      ...detailToInput(detail),
      ecoScore: eco.ecoScore,
      ecoGrade: eco.ecoGrade,
    };
  }
  return {
    distanceKm: latest.totalDistanceKm,
    liters: latest.totalFuelLiters,
    avgSpeedKmh: null,
    avgConsumptionLPer100km: latest.avgConsumptionLPer100km,
    avgConsumptionKmPerL: latest.avgConsumptionKmPerL,
    ecoScore: eco.ecoScore,
    ecoGrade: eco.ecoGrade,
  };
}

/** Only allow static mock data in plain browser dev without an Electron trip bridge. */
function canUseMockFallback(): boolean {
  return typeof window !== "undefined" && !window.trip && Boolean(import.meta.env?.DEV);
}

async function fetchJson<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`Trip request failed (${response.status})`);
  }
  return (await response.json()) as T;
}

async function fetchFallbackSummary(
  baseUrl: string,
  signal: AbortSignal,
): Promise<GoodbyeTripInput | null> {
  const status = await fetchJson<LiveStageStatus>(`${baseUrl}/api/status`, signal);
  if (signal.aborted) return null;

  // Priority 1: currently open/active trip stage with live distance.
  if (status.live && status.live.distanceKm > 0) {
    const { distanceKm, liters, movingSeconds } = status.live;
    const avgSpeedKmh = movingSeconds > 0 ? distanceKm / (movingSeconds / 3600) : null;
    return {
      distanceKm,
      liters,
      avgSpeedKmh,
      avgConsumptionLPer100km: distanceKm > 0 ? (liters / distanceKm) * 100 : null,
      avgConsumptionKmPerL: liters > 0 ? distanceKm / liters : null,
    };
  }

  // Guard strictly against `null`, `0`, or invalid ids so we never request `/api/trips/0`.
  if (
    typeof status.activeTripId === "number" &&
    Number.isInteger(status.activeTripId) &&
    status.activeTripId > 0
  ) {
    const detail = await fetchJson<TripDetail>(
      `${baseUrl}/api/trips/${status.activeTripId}`,
      signal,
    );
    return detailToInput(detail);
  }

  // Priority 2: most recent recorded trip if the stage already closed.
  const list = await fetchJson<TripListBody>(`${baseUrl}/api/trips?limit=1&offset=0`, signal);
  if (signal.aborted) return null;
  const latest = list.trips[0];
  if (!latest || !Number.isInteger(latest.id) || latest.id <= 0) {
    return null;
  }
  const detail = await fetchJson<TripDetail>(`${baseUrl}/api/trips/${latest.id}`, signal);
  return detailToInput(detail);
}

/**
 * Snapshots the current (or most recent) trip summary whenever the system enters
 * the Goodbye ("See you later") screen. Resets immediately when leaving Goodbye or
 * starting a new sequence, aborts in-flight requests on cleanup, prefers
 * `GET /api/trips/current-summary`, and only falls back to mock data in plain
 * browser dev mode (never in production or Electron).
 */
export function useGoodbyeTripSummary(active: boolean, sequenceId: number): GoodbyeTripInput | null {
  const [snapshot, setSnapshot] = useState<{
    sequenceId: number;
    data: GoodbyeTripInput | null;
  }>({ sequenceId: -1, data: null });

  useEffect(() => {
    if (!active) {
      setSnapshot({ sequenceId: -1, data: null });
      return;
    }

    setSnapshot({ sequenceId, data: null });
    const controller = new AbortController();
    const { signal } = controller;

    void (async () => {
      try {
        const baseUrl = await getTripEndpoint();
        if (signal.aborted) return;

        // Primary path: authoritative server-computed current trip summary.
        const response = await fetch(`${baseUrl}/api/trips/current-summary`, { signal });
        if (signal.aborted) return;

        if (response.ok) {
          const body = (await response.json()) as CurrentTripSummaryBody;
          if (signal.aborted) return;
          const summary = body?.summary;
          setSnapshot({
            sequenceId,
            data: summary
              ? {
                  distanceKm: summary.distanceKm,
                  liters: summary.liters,
                  avgSpeedKmh: summary.avgSpeedKmh,
                  avgConsumptionLPer100km: summary.avgConsumptionLPer100km,
                  avgConsumptionKmPerL: summary.avgConsumptionKmPerL,
                  ecoScore: summary.ecoScore ?? null,
                  ecoGrade: summary.ecoGrade ?? null,
                }
              : null,
          });
          return;
        }

        // Backward-compatible fallback for older trip-service instances without `/current-summary`.
        if (response.status === 404) {
          const fallback = await fetchFallbackSummary(baseUrl, signal);
          if (!signal.aborted) {
            setSnapshot({ sequenceId, data: fallback });
          }
          return;
        }

        if (!signal.aborted) {
          setSnapshot({
            sequenceId,
            data: canUseMockFallback() ? mockFallbackInput() : null,
          });
        }
      } catch {
        if (!signal.aborted) {
          setSnapshot({
            sequenceId,
            data: canUseMockFallback() ? mockFallbackInput() : null,
          });
        }
      }
    })();

    return () => {
      controller.abort();
    };
  }, [active, sequenceId]);

  return active && snapshot.sequenceId === sequenceId ? snapshot.data : null;
}
