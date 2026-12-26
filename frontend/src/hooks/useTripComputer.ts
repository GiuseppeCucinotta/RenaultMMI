import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  MOCK_FUEL_EVENTS,
  MOCK_FUEL_PRICES,
  MOCK_TRIP_PERIODS,
  MOCK_TRIP_PREFERENCES,
  mockSeriesFor,
  mockSummaryFor,
} from "@/data/trip.mock";
import { useTripServiceConnection } from "@/hooks/useTripServiceConnection";
import {
  confirmFuelEvent,
  fetchFuelEvents,
  fetchFuelPrices,
  fetchTripPeriods,
  fetchTripSeries,
  fetchTripSummary,
  recordManualFuelEvent,
} from "@/services/trip";
import type {
  ConsumptionUnit,
  FuelEventRecord,
  FuelPriceRecord,
  TripMode,
  TripPeriodDescriptor,
  TripSeries,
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
  preset: string;
  selectPreset: (preset: string) => void;
  summary: TripSummary;
  series: TripSeries;
  fuelEvents: FuelEventRecord[];
  fuelPrices: FuelPriceRecord[];
  pendingRefuels: number;
  activeTripId: number | null;
  consumptionUnit: ConsumptionUnit;
  currency: string;
  confirmRefuel: (eventId: number, pricePerLiter: number) => Promise<boolean>;
  addManualRefuel: (litersAdded: number, pricePerLiter: number) => Promise<boolean>;
  error: string | null;
}

/**
 * Trip Computer data: windowed summary, bucketed series, refuels, and fuel price history.
 *
 * Uses `useTripServiceConnection` so health polling and SSE live in one place, and keeps
 * mock mode fully interactive (preset switching, refuel confirmation, and manual refuels).
 */
export function useTripComputer(initialPreset = "30d"): UseTripComputerResult {
  const { mode, baseUrl, serviceState } = useTripServiceConnection();
  const [isInitialLoading, setIsInitialLoading] = useState(true);
  const [hasLoadedData, setHasLoadedData] = useState(false);
  const [preset, setPreset] = useState(initialPreset);
  const [summary, setSummary] = useState<TripSummary>(() => emptySummary(initialPreset));
  const [series, setSeries] = useState<TripSeries>(emptySeries);
  const [periods, setPeriods] = useState<TripPeriodDescriptor[]>([]);
  const [fuelEvents, setFuelEvents] = useState<FuelEventRecord[]>([]);
  const [fuelPrices, setFuelPrices] = useState<FuelPriceRecord[]>([]);
  const [error, setError] = useState<string | null>(null);

  // Interactive mock state so confirming or adding refuels works cleanly in browser dev.
  const [mockEvents, setMockEvents] = useState<FuelEventRecord[]>(MOCK_FUEL_EVENTS);
  const [mockPrices, setMockPrices] = useState<FuelPriceRecord[]>(MOCK_FUEL_PRICES);

  const presetRef = useRef(initialPreset);
  const periodsRef = useRef<TripPeriodDescriptor[]>([]);
  const requestGenRef = useRef(0);

  const sseSignature = serviceState
    ? `${serviceState.tripCount}:${serviceState.status.pendingRefuels}:${serviceState.dataRevision ?? 0}:${serviceState.preferences.consumptionUnit}:${serviceState.preferences.currency}`
    : "";

  // Reset cached periods when switching between service and mock.
  useEffect(() => {
    requestGenRef.current += 1;
    periodsRef.current = [];
    setPeriods([]);
    setIsInitialLoading(true);
    setHasLoadedData(false);
    setError(null);
  }, [mode]);

  // Load summary + series + fuel lists together so cards, graph, and refuels never disagree.
  useEffect(() => {
    if (mode === "loading") return;

    if (mode === "mock" || !baseUrl) {
      const latestPrice =
        mockPrices.length > 0 ? mockPrices[mockPrices.length - 1].pricePerLiter : 1.819;
      const pending = mockEvents.filter((event) => !event.confirmed).length;
      setPeriods(MOCK_TRIP_PERIODS);
      setSummary(mockSummaryFor(preset, latestPrice, pending));
      setSeries(mockSeriesFor(preset, latestPrice));
      setFuelEvents(mockEvents);
      setFuelPrices(mockPrices);
      setHasLoadedData(true);
      setIsInitialLoading(false);
      setError(null);
      return;
    }

    let cancelled = false;
    const gen = ++requestGenRef.current;
    const query: TripWindowQuery = { preset };
    const periodRequest =
      periodsRef.current.length > 0
        ? Promise.resolve(periodsRef.current)
        : fetchTripPeriods(baseUrl);

    void (async () => {
      try {
        const [nextSummary, nextSeries, nextPeriods, nextEvents, nextPrices] = await Promise.all([
          fetchTripSummary(baseUrl, query),
          fetchTripSeries(baseUrl, query),
          periodRequest,
          fetchFuelEvents(baseUrl, { limit: 100 }),
          fetchFuelPrices(baseUrl),
        ]);
        if (cancelled || gen !== requestGenRef.current) return;
        if (nextPeriods.length > 0) {
          periodsRef.current = nextPeriods;
          setPeriods(nextPeriods);
        }
        setSummary(nextSummary);
        setSeries(nextSeries);
        setFuelEvents(nextEvents);
        setFuelPrices(nextPrices);
        setHasLoadedData(true);
        setError(null);
      } catch (caught) {
        if (cancelled || gen !== requestGenRef.current) return;
        setError(caught instanceof Error ? caught.message : "Trip service unavailable");
      } finally {
        if (!cancelled && gen === requestGenRef.current) {
          setIsInitialLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [mode, baseUrl, preset, sseSignature, mockEvents, mockPrices]);

  const selectPreset = useCallback((next: string) => {
    if (next === presetRef.current) return;
    presetRef.current = next;
    setError(null);
    setPreset(next);
  }, []);

  const currency = serviceState?.preferences.currency ?? MOCK_TRIP_PREFERENCES.currency;
  const consumptionUnit =
    serviceState?.preferences.consumptionUnit ??
    (summary.cards.avgConsumption.unit === "km_per_l" ? "km_per_l" : "l_per_100km");

  const confirmRefuel = useCallback(
    async (eventId: number, pricePerLiter: number): Promise<boolean> => {
      if (mode !== "service" || !baseUrl) {
        const target = mockEvents.find((item) => item.id === eventId);
        if (!target) return false;
        setMockEvents((prev) =>
          prev.map((item) => (item.id === eventId ? { ...item, confirmed: true } : item)),
        );
        setMockPrices((prev) => [
          ...prev,
          { id: Date.now(), timestamp: target.timestamp, pricePerLiter, currency },
        ]);
        setError(null);
        return true;
      }

      try {
        await confirmFuelEvent(baseUrl, { eventId, pricePerLiter, currency });
        // Immediate local refresh alongside SSE broadcast so UI never lags.
        const [nextSummary, nextSeries, nextEvents, nextPrices] = await Promise.all([
          fetchTripSummary(baseUrl, { preset: presetRef.current }),
          fetchTripSeries(baseUrl, { preset: presetRef.current }),
          fetchFuelEvents(baseUrl, { limit: 100 }),
          fetchFuelPrices(baseUrl),
        ]);
        setSummary(nextSummary);
        setSeries(nextSeries);
        setFuelEvents(nextEvents);
        setFuelPrices(nextPrices);
        setError(null);
        return true;
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : "Refuel confirmation failed");
        return false;
      }
    },
    [mode, baseUrl, currency, mockEvents],
  );

  const addManualRefuel = useCallback(
    async (litersAdded: number, pricePerLiter: number): Promise<boolean> => {
      const now = Date.now();
      if (mode !== "service" || !baseUrl) {
        setMockEvents((prev) => [
          {
            id: now,
            tripId: null,
            stageId: null,
            timestamp: now,
            litersAdded,
            levelBeforeL: null,
            levelAfterL: null,
            source: "manual",
            confirmed: true,
          },
          ...prev,
        ]);
        setMockPrices((prev) => [...prev, { id: now + 1, timestamp: now, pricePerLiter, currency }]);
        setError(null);
        return true;
      }

      try {
        await recordManualFuelEvent(baseUrl, {
          litersAdded,
          pricePerLiter,
          currency,
          timestamp: now,
        });
        const [nextSummary, nextSeries, nextEvents, nextPrices] = await Promise.all([
          fetchTripSummary(baseUrl, { preset: presetRef.current }),
          fetchTripSeries(baseUrl, { preset: presetRef.current }),
          fetchFuelEvents(baseUrl, { limit: 100 }),
          fetchFuelPrices(baseUrl),
        ]);
        setSummary(nextSummary);
        setSeries(nextSeries);
        setFuelEvents(nextEvents);
        setFuelPrices(nextPrices);
        setError(null);
        return true;
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : "Manual refuel failed");
        return false;
      }
    },
    [mode, baseUrl, currency],
  );

  const pendingRefuels = useMemo(
    () =>
      serviceState?.status.pendingRefuels ??
      summary.insights?.pendingRefuels ??
      fuelEvents.filter((event) => !event.confirmed).length,
    [serviceState, summary.insights, fuelEvents],
  );

  const activeTripId = serviceState?.status.activeTripId ?? null;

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
      fuelEvents,
      fuelPrices,
      pendingRefuels,
      activeTripId,
      consumptionUnit,
      currency,
      confirmRefuel,
      addManualRefuel,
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
      fuelEvents,
      fuelPrices,
      pendingRefuels,
      activeTripId,
      consumptionUnit,
      currency,
      confirmRefuel,
      addManualRefuel,
      error,
    ],
  );
}
