import { useEffect, useRef, useState } from "react";

import { TRIP_HEALTH_POLL_MS } from "@/constants/trip";
import { checkTripHealth, getTripEndpoint, subscribeTrip } from "@/services/trip";
import type { TripMode, TripState } from "@/types/trip";

export interface TripServiceConnection {
  mode: TripMode;
  baseUrl: string | null;
  serviceState: TripState | null;
}

/**
 * Shared connection lifecycle for `trip-service` (`:4500`): resolves the endpoint once,
 * probes `/api/health` on `TRIP_HEALTH_POLL_MS`, transitions cleanly between `"service"`
 * and `"mock"`, and keeps one SSE `/api/events` subscription open while connected.
 */
export function useTripServiceConnection(): TripServiceConnection {
  const [mode, setMode] = useState<TripMode>("loading");
  const [baseUrl, setBaseUrl] = useState<string | null>(null);
  const [serviceState, setServiceState] = useState<TripState | null>(null);
  const modeRef = useRef<TripMode>("loading");

  useEffect(() => {
    let cancelled = false;
    let pollTimer: number | undefined;

    const transition = (next: TripMode, resolvedUrl: string | null) => {
      if (modeRef.current === next && resolvedUrl === baseUrl) return;
      modeRef.current = next;
      setBaseUrl(resolvedUrl);
      if (next !== "service") setServiceState(null);
      setMode(next);
    };

    const probe = async (url: string) => {
      const healthy = await checkTripHealth(url);
      if (cancelled) return;
      if (healthy && modeRef.current !== "service") {
        transition("service", url);
      } else if (!healthy && modeRef.current !== "mock") {
        transition("mock", url);
      }
    };

    void (async () => {
      let resolved: string;
      try {
        resolved = await getTripEndpoint();
      } catch {
        if (!cancelled) transition("mock", null);
        return;
      }
      if (cancelled) return;
      setBaseUrl(resolved);
      await probe(resolved);
      if (cancelled) return;
      pollTimer = window.setInterval(() => void probe(resolved), TRIP_HEALTH_POLL_MS);
    })();

    return () => {
      cancelled = true;
      if (pollTimer !== undefined) window.clearInterval(pollTimer);
    };
    // Intentionally run once on mount; `modeRef` guards state transitions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (mode !== "service" || !baseUrl) return;
    return subscribeTrip(baseUrl, (frame) => {
      setServiceState(frame);
    });
  }, [mode, baseUrl]);

  return { mode, baseUrl, serviceState };
}
