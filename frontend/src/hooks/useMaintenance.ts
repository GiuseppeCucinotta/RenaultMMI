import { useCallback, useEffect, useRef, useState } from "react";

import { TRIP_HEALTH_POLL_MS } from "@/constants/trip";
import { mockMaintenance, MOCK_MAINTENANCE_KEY } from "@/data/maintenance.mock";
import type { MaintenanceChange, MaintenanceList } from "@/lib/car/maintenance";
import { changeMaintenance, checkTripHealth, fetchMaintenance, getTripEndpoint, setOdometer, subscribeTrip } from "@/services/trip";
import type { TripMode } from "@/types/trip";

export interface MaintenanceFeed {
  mode: TripMode;
  /** The list with every item's state, or `null` until the first answer. */
  list: MaintenanceList | null;
  /** Why the last change was refused, in the service's words; cleared by the next one that goes through. */
  error: string | null;
  /** Makes one change; `false` when it was refused (see `error`). */
  change: (change: MaintenanceChange) => Promise<boolean>;
  /** Tells whoever keeps the list what the odometer reads. */
  setOdometerKm: (km: number) => Promise<boolean>;
}

/** A day can turn while the screen is up: the list is asked for again this often. */
const REFRESH_MS = 10 * 60_000;

/**
 * The car's maintenance list, from the trip service — or, when nothing answers there (a plain
 * browser), from the mock kept in `localStorage`. The service works every state out; this only
 * carries the list and the changes, and asks again when the service says something moved.
 */
export function useMaintenance(): MaintenanceFeed {
  const [mode, setMode] = useState<TripMode>("loading");
  const [list, setList] = useState<MaintenanceList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const endpoint = useRef<string | null>(null);
  const modeRef = useRef<TripMode>("loading");
  const generation = useRef(0);

  // The answer to the latest question is the one that counts, whatever order they come back in.
  const run = useCallback(async (ask: (baseUrl: string | null, mode: TripMode) => Promise<MaintenanceList> | MaintenanceList, report: boolean) => {
    const asked = ++generation.current;
    try {
      const next = await ask(endpoint.current, modeRef.current);
      if (asked === generation.current) setList(next);
      if (report) setError(null);
      return true;
    } catch (cause) {
      if (report) setError(cause instanceof Error ? cause.message : String(cause));
      return false;
    }
  }, []);

  const load = useCallback(
    () => run((baseUrl, current) => (current === "service" && baseUrl ? fetchMaintenance(baseUrl) : mockMaintenance.load()), false),
    [run],
  );

  // Which side answers: probed at once, then again every few seconds, like the other trip hooks.
  useEffect(() => {
    let cancelled = false;
    const probe = async () => {
      const baseUrl = endpoint.current ?? (await getTripEndpoint());
      const next: TripMode = (await checkTripHealth(baseUrl)) ? "service" : "mock";
      if (cancelled) return;
      endpoint.current = baseUrl;
      if (next !== modeRef.current) {
        modeRef.current = next;
        setMode(next);
        void load();
      }
    };
    void probe();
    const timer = window.setInterval(() => void probe(), TRIP_HEALTH_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [load]);

  // Service: the state stream says when the list or the odometer moved. Mock: another tab wrote it.
  useEffect(() => {
    if (mode === "loading") return;
    const timer = window.setInterval(() => void load(), REFRESH_MS);
    let unsubscribe: () => void;
    if (mode === "service" && endpoint.current) {
      let revision: number | null = null;
      unsubscribe = subscribeTrip(endpoint.current, (state) => {
        const next = state.maintenance?.revision ?? null;
        if (revision !== null && next !== revision) void load();
        revision = next;
      });
    } else {
      const onStorage = (event: StorageEvent) => {
        if (event.key === MOCK_MAINTENANCE_KEY) void load();
      };
      window.addEventListener("storage", onStorage);
      unsubscribe = () => window.removeEventListener("storage", onStorage);
    }
    return () => {
      window.clearInterval(timer);
      unsubscribe();
    };
  }, [mode, load]);

  const change = useCallback(
    (what: MaintenanceChange) =>
      run((baseUrl, current) => (current === "service" && baseUrl ? changeMaintenance(baseUrl, what) : mockMaintenance.change(what)), true),
    [run],
  );
  const setOdometerKm = useCallback(
    (km: number) =>
      run((baseUrl, current) => (current === "service" && baseUrl ? setOdometer(baseUrl, km) : mockMaintenance.setOdometer(km)), true),
    [run],
  );

  return { mode, list, error, change, setOdometerKm };
}
