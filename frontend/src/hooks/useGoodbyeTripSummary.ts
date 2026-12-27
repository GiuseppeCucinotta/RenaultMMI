import { useEffect, useState } from "react";

import { MOCK_TRIP_DETAILS, MOCK_TRIPS } from "@/data/trip.mock";
import type { GoodbyeTripInput } from "@/lib/power/timeline";
import {
  checkTripHealth,
  fetchTripDetail,
  fetchTrips,
  fetchTripStatus,
  getTripEndpoint,
} from "@/services/trip";
import type { TripDetail, TripIngestStatus } from "@/types/trip";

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
  };
}

function mockFallbackInput(): GoodbyeTripInput | null {
  const latest = MOCK_TRIPS[0];
  if (!latest) return null;
  const detail = MOCK_TRIP_DETAILS[latest.id];
  if (detail) return detailToInput(detail);
  return {
    distanceKm: latest.totalDistanceKm,
    liters: latest.totalFuelLiters,
    avgSpeedKmh: null,
    avgConsumptionLPer100km: latest.avgConsumptionLPer100km,
    avgConsumptionKmPerL: latest.avgConsumptionKmPerL,
  };
}

/**
 * Snapshots the current (or most recent) trip summary whenever the system enters
 * the Goodbye ("See you later") screen. Falls back cleanly to mock data when the
 * trip service is unreachable in plain browser dev mode.
 */
export function useGoodbyeTripSummary(active: boolean, sequenceId: number): GoodbyeTripInput | null {
  const [summary, setSummary] = useState<GoodbyeTripInput | null>(null);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;

    void (async () => {
      try {
        const baseUrl = await getTripEndpoint();
        if (cancelled) return;
        const healthy = await checkTripHealth(baseUrl);
        if (cancelled) return;

        if (!healthy) {
          setSummary(mockFallbackInput());
          return;
        }

        const status = (await fetchTripStatus(baseUrl)) as LiveStageStatus;
        if (cancelled) return;

        // Priority 1: currently open/active trip stage (live totals or full detail).
        if (status.live && status.live.distanceKm > 0) {
          const { distanceKm, liters, movingSeconds } = status.live;
          const avgSpeedKmh = movingSeconds > 0 ? distanceKm / (movingSeconds / 3600) : null;
          setSummary({
            distanceKm,
            liters,
            avgSpeedKmh,
            avgConsumptionLPer100km: distanceKm > 0 ? (liters / distanceKm) * 100 : null,
            avgConsumptionKmPerL: liters > 0 ? distanceKm / liters : null,
          });
          return;
        }

        if (status.activeTripId !== null) {
          const detail = await fetchTripDetail(baseUrl, status.activeTripId);
          if (!cancelled) setSummary(detailToInput(detail));
          return;
        }

        // Priority 2: most recent recorded trip if the stage already closed.
        const list = await fetchTrips(baseUrl, { limit: 1, offset: 0 });
        if (cancelled) return;
        const latest = list.trips[0];
        if (!latest) {
          setSummary(null);
          return;
        }
        const detail = await fetchTripDetail(baseUrl, latest.id);
        if (!cancelled) setSummary(detailToInput(detail));
      } catch {
        if (!cancelled) setSummary(mockFallbackInput());
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [active, sequenceId]);

  return summary;
}
