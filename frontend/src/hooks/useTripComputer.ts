import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { TRIP_HEALTH_POLL_MS } from "@/constants/trip";
import {
  MOCK_TRIP_PERIODS,
  MOCK_TRIP_SERIES,
  MOCK_TRIP_SUMMARY,
  mockWindowFor,
} from "@/data/trip.mock";
import {
  checkTripHealth,
  fetchTripPeriods,
  fetchTripSeries,
  fetchTripSummary,
  getTripEndpoint,
  subscribeTrip,
} from "@/services/trip";
import type {
  TripMode,
  TripPeriodDescriptor,
  TripSeries,
  TripState,
  TripSummary,
  TripWindowQuery,
} from "@/types/trip";

function emptyMetric(unit: string) {
  return {
    value: null,
    unit,
    formatted: "--",
    trend: { delta: null, direction: "neutral" as const, comparable: false, previousValue: null },
  };
}

function emptySummary(preset: string): TripSummary {
  return {
    period: { preset, from: 0, to: 0, previousFrom: 0, previousTo: 0 },
    cards: {
      distance: emptyMetric("km"),
      liters: emptyMetric("l"),
      spent: emptyMetric("EUR"),
      avgConsumption: emptyMetric("l_per_100km"),
    },
    hasData: false,
  };
}

function emptySeries(): TripSeries {
  return { from: 0, to: 0, granularity: "day", buckets: [], empty: true };
}

export interface UseTripComputerResult {
  mode: TripMode;
  isService: boolean;
  isInitialLoading: boolean;
  hasLoadedData: boolean;
  periods: TripPeriodDescriptor[];
  /** The selected preset; `null` while the first summary is loading. */
  preset: string;
  selectPreset: (preset: string) => void;
  summary: TripSummary;
  series: TripSeries;
  /** Set when the service rejected a request, for a quiet inline message. */
  error: string | null;
}

/**
 * Trip Computer data.
 *
 * Loads on mount and reloads whenever the period changes — the service resolves
 * the window, so the renderer never asks "what does 30d mean". Falls back to
 * plausible mock data when no service is reachable, which is what keeps a plain
 * browser usable (the same rule as `useCd`/`useSettings`).
 */
export function useTripComputer(initialPreset = "30d"): UseTripComputerResult {
  const [mode, setMode] = useState<TripMode>("loading");
  const [isInitialLoading, setIsInitialLoading] = useState(true);
  const [hasLoadedData, setHasLoadedData] = useState(false);
  const [preset, setPreset] = useState(initialPreset);
  const [summary, setSummary] = useState<TripSummary>(() => emptySummary(initialPreset));
  const [series, setSeries] = useState<TripSeries>(emptySeries);
  const [periods, setPeriods] = useState<TripPeriodDescriptor[]>([]);
  const [error, setError] = useState<string | null>(null);
  const endpointRef = useRef<string | null>(null);
  const modeRef = useRef<TripMode>("loading");
  const presetRef = useRef(initialPreset);
  const periodsRef = useRef<TripPeriodDescriptor[]>([]);
  const queryRequestGenerationRef = useRef(0);

  const setModeSafe = useCallback((next: TripMode) => {
    modeRef.current = next;
    setMode(next);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let pollTimer: number | undefined;

    const check = async (baseUrl: string) => {
      const healthy = await checkTripHealth(baseUrl);
      if (cancelled) return;
      if (healthy && modeRef.current !== "service") {
        queryRequestGenerationRef.current += 1;
        setIsInitialLoading(true);
        setHasLoadedData(false);
        setPeriods([]);
        periodsRef.current = [];
        setSummary(emptySummary(presetRef.current));
        setSeries(emptySeries());
        setError(null);
        setModeSafe("service");
      } else if (!healthy && modeRef.current !== "mock") {
        queryRequestGenerationRef.current += 1;
        setIsInitialLoading(true);
        setHasLoadedData(false);
        setPeriods([]);
        periodsRef.current = [];
        setSummary(emptySummary(presetRef.current));
        setSeries(emptySeries());
        setError(null);
        setModeSafe("mock");
      }
    };

    (async () => {
      let baseUrl: string;
      try {
        baseUrl = await getTripEndpoint();
      } catch {
        if (!cancelled) {
          queryRequestGenerationRef.current += 1;
          setIsInitialLoading(true);
          setHasLoadedData(false);
          setPeriods([]);
          periodsRef.current = [];
          setSummary(emptySummary(presetRef.current));
          setSeries(emptySeries());
          setError(null);
          setModeSafe("mock");
        }
        return;
      }
      endpointRef.current = baseUrl;
      await check(baseUrl);
      if (cancelled) return;
      pollTimer = window.setInterval(() => void check(baseUrl), TRIP_HEALTH_POLL_MS);
    })();

    return () => {
      cancelled = true;
      if (pollTimer) window.clearInterval(pollTimer);
    };
  }, [setModeSafe]);

  // Fetch the selected window. Both requests go together so the cards and the
  // graph can never describe two different periods.
  useEffect(() => {
    const baseUrl = endpointRef.current;
    if (mode === "loading") return;
    if (mode === "mock" || !baseUrl) {
      const window = mockWindowFor(preset);
      setPeriods(MOCK_TRIP_PERIODS);
      periodsRef.current = [];
      setSummary({ ...MOCK_TRIP_SUMMARY, period: { ...MOCK_TRIP_SUMMARY.period, ...window, preset } });
      setSeries({ ...MOCK_TRIP_SERIES, from: window.from, to: window.to });
      setHasLoadedData(true);
      setIsInitialLoading(false);
      setError(null);
      return;
    }

    let cancelled = false;
    const requestGeneration = queryRequestGenerationRef.current;
    const query: TripWindowQuery = { preset };
    const periodRequest =
      periodsRef.current.length > 0
        ? Promise.resolve(periodsRef.current)
        : fetchTripPeriods(baseUrl);
    void (async () => {
      try {
        const [nextSummary, nextSeries, nextPeriods] = await Promise.all([
          fetchTripSummary(baseUrl, query),
          fetchTripSeries(baseUrl, query),
          periodRequest,
        ]);
        if (cancelled || requestGeneration !== queryRequestGenerationRef.current) return;
        if (nextPeriods.length > 0) {
          periodsRef.current = nextPeriods;
          setPeriods(nextPeriods);
        }
        setSummary(nextSummary);
        setSeries(nextSeries);
        setHasLoadedData(true);
        setError(null);
      } catch (caught) {
        if (cancelled || requestGeneration !== queryRequestGenerationRef.current) return;
        setError(caught instanceof Error ? caught.message : "Trip service unavailable");
      } finally {
        if (!cancelled && requestGeneration === queryRequestGenerationRef.current) {
          setIsInitialLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [mode, preset]);

  // A new trip appearing is the one thing worth refetching on a live stream.
  useEffect(() => {
    const baseUrl = endpointRef.current;
    if (mode !== "service" || !baseUrl) return;
    let cancelled = false;
    let refreshGeneration = 0;
    let trips = -1;
    const unsubscribe = subscribeTrip(baseUrl, (state: TripState) => {
      if (trips === -1) {
        trips = state.tripCount;
        return;
      }
      if (state.tripCount !== trips) {
        trips = state.tripCount;
        const currentRefresh = ++refreshGeneration;
        const queryGeneration = queryRequestGenerationRef.current;
        void (async () => {
          try {
            const [nextSummary, nextSeries] = await Promise.all([
              fetchTripSummary(baseUrl, { preset }),
              fetchTripSeries(baseUrl, { preset }),
            ]);
            if (
              cancelled ||
              currentRefresh !== refreshGeneration ||
              queryGeneration !== queryRequestGenerationRef.current
            ) {
              return;
            }
            setSummary(nextSummary);
            setSeries(nextSeries);
          } catch {
            // The health poll will switch to mock if the service really went away.
          }
        })();
      }
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [mode, preset]);

  const selectPreset = useCallback(
    (next: string) => {
      if (next === presetRef.current) return;
      presetRef.current = next;
      queryRequestGenerationRef.current += 1;
      setIsInitialLoading(true);
      setHasLoadedData(false);
      setSummary(emptySummary(next));
      setSeries(emptySeries());
      setError(null);
      setPreset(next);
    },
    [],
  );

  return useMemo(
    () => ({
      mode,
      isService: mode === "service",
      isInitialLoading,
      hasLoadedData,
      periods,
      preset,
      selectPreset,
      summary,
      series,
      error,
    }),
    [
      mode,
      isInitialLoading,
      hasLoadedData,
      periods,
      preset,
      selectPreset,
      summary,
      series,
      error,
    ],
  );
}
