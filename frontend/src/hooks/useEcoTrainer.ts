import { useCallback, useEffect, useRef, useState } from "react";

import {
  mockEcoOverview,
  mockEcoSession,
  mockEcoTripReport,
} from "@/data/eco.mock";
import { useTripServiceConnection } from "@/hooks/useTripServiceConnection";
import { useVehicleSelector, shallowEqual } from "@/hooks/useVehicle";
import {
  fetchEcoOverview,
  fetchEcoSession,
  fetchEcoTrip,
} from "@/services/trip";
import type {
  EcoLiveSnapshot,
  EcoOverviewReport,
  EcoPeriodPreset,
  EcoSessionReport,
  EcoTripReport,
} from "@/types/eco";
import type { ConsumptionUnit, TripMode } from "@/types/trip";
import { classifyInstantState, isFuelCutoff } from "../../../services/trip-service/eco/model";

export interface UseEcoTrainerResult {
  mode: TripMode;
  isInitialLoading: boolean;
  preset: EcoPeriodPreset;
  selectPreset: (preset: EcoPeriodPreset) => void;
  session: EcoSessionReport | null;
  overview: EcoOverviewReport | null;
  selectedTripId: number | null;
  selectTrip: (tripId: number | null) => void;
  tripReport: EcoTripReport | null;
  loadingTrip: boolean;
  consumptionUnit: ConsumptionUnit;
  /** Live driving snapshot (service live snapshot, overlaid with live vehicle bus when driving). */
  liveSnapshot: EcoLiveSnapshot | null;
  error: string | null;
}

/**
 * EcoTrainer² data hook: fetches session, period overview, and selected trip
 * eco reports from `trip-service`, re-syncing automatically over SSE and falling
 * back cleanly to `eco.mock.ts` in browser dev mode.
 */
export function useEcoTrainer(
  initialTripId: number | null = null,
  initialPreset: EcoPeriodPreset = "30d",
): UseEcoTrainerResult {
  const { mode, baseUrl, serviceState } = useTripServiceConnection();
  const [preset, setPreset] = useState<EcoPeriodPreset>(initialPreset);
  const [isInitialLoading, setIsInitialLoading] = useState(true);
  const [session, setSession] = useState<EcoSessionReport | null>(null);
  const [overview, setOverview] = useState<EcoOverviewReport | null>(null);
  const [selectedTripId, setSelectedTripId] = useState<number | null>(initialTripId);
  const [tripReport, setTripReport] = useState<EcoTripReport | null>(null);
  const [loadingTrip, setLoadingTrip] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const genRef = useRef(0);
  const tripGenRef = useRef(0);

  // Sync if caller navigates to EcoTrainer² targeting a specific trip from TripHistory.
  useEffect(() => {
    if (initialTripId !== null) {
      setSelectedTripId(initialTripId);
    }
  }, [initialTripId]);

  // Selective vehicle bus feed so the live pulse reacts immediately to pedals & cut-off
  // (also works with the Debug Vehicle panel's "Live drive" in browser dev!).
  const busSlice = useVehicleSelector(
    (v) => ({
      engineRunning: v.engineRunning,
      speedKmh: v.speedKmh,
      rpm: v.rpm,
      throttlePct: v.pedals.throttlePct,
      brake: v.pedals.brake,
      clutch: v.pedals.clutch,
      fuelRateLph: v.fuelRateLph,
      coolantTempC: v.coolantTempC,
      acActive: v.climate.airConditioning,
      defrosterActive: v.climate.rearDefroster,
    }),
    shallowEqual,
  );

  const prevSpeedRef = useRef<{ speed: number; at: number } | null>(null);
  const [busLiveSnapshot, setBusLiveSnapshot] = useState<EcoLiveSnapshot | null>(null);

  useEffect(() => {
    if (!busSlice.engineRunning) {
      prevSpeedRef.current = null;
      setBusLiveSnapshot(null);
      return;
    }
    const now = Date.now();
    let accelMps2 = 0;
    const prev = prevSpeedRef.current;
    if (prev && now > prev.at) {
      const dt = (now - prev.at) / 1000;
      if (dt > 0.04 && dt < 3) {
        accelMps2 = (busSlice.speedKmh - prev.speed) / 3.6 / dt;
      }
    }
    prevSpeedRef.current = { speed: busSlice.speedKmh, at: now };

    const sample = {
      timestamp: now,
      engineRunning: busSlice.engineRunning,
      speedKmh: busSlice.speedKmh,
      rpm: busSlice.rpm,
      throttlePct: busSlice.throttlePct,
      brake: busSlice.brake,
      clutch: busSlice.clutch,
      fuelRateLph: busSlice.fuelRateLph,
      coolantTempC: busSlice.coolantTempC,
      airConditioning: busSlice.acActive,
      rearDefroster: busSlice.defrosterActive,
    };
    const inCutoff = isFuelCutoff(sample);
    const instantState = classifyInstantState(sample, accelMps2, inCutoff);
    const instantLPer100km =
      busSlice.fuelRateLph !== null && busSlice.speedKmh >= 5
        ? Math.round((busSlice.fuelRateLph / busSlice.speedKmh) * 1000) / 10
        : inCutoff
          ? 0
          : null;

    setBusLiveSnapshot({
      instantState,
      speedKmh: Math.round(busSlice.speedKmh * 10) / 10,
      rpm: Math.round(busSlice.rpm),
      throttlePct: Math.round(busSlice.throttlePct),
      brake: busSlice.brake,
      clutch: busSlice.clutch,
      inCutoff,
      fuelRateLph:
        busSlice.fuelRateLph !== null ? Math.round(busSlice.fuelRateLph * 100) / 100 : null,
      instantLPer100km,
      coolantTempC:
        busSlice.coolantTempC !== null ? Math.round(busSlice.coolantTempC) : null,
      acActive: busSlice.acActive,
      defrosterActive: busSlice.defrosterActive,
      updatedAt: now,
    });
  }, [busSlice]);

  const sseSignature = serviceState
    ? `${serviceState.tripCount}:${serviceState.dataRevision ?? 0}:${serviceState.eco?.revision ?? 0}`
    : "";

  // Load session + overview together
  useEffect(() => {
    if (mode === "loading") return;

    if (mode === "mock") {
      const nextSession = mockEcoSession();
      const nextOverview = mockEcoOverview(preset);
      setSession(nextSession);
      setOverview(nextOverview);
      setSelectedTripId((curr) => {
        if (curr !== null && nextOverview.recentTrips.some((t) => t.tripId === curr)) {
          return curr;
        }
        return nextOverview.recentTrips[0]?.tripId ?? null;
      });
      setIsInitialLoading(false);
      setError(null);
      return;
    }

    if (!baseUrl) return;
    const gen = ++genRef.current;

    void (async () => {
      try {
        const [nextSession, nextOverview] = await Promise.all([
          fetchEcoSession(baseUrl),
          fetchEcoOverview(baseUrl, preset),
        ]);
        if (gen !== genRef.current) return;
        setSession(nextSession);
        setOverview(nextOverview);
        setSelectedTripId((curr) => {
          if (curr !== null && nextOverview.recentTrips.some((t) => t.tripId === curr)) {
            return curr;
          }
          return nextOverview.recentTrips[0]?.tripId ?? nextSession.tripId ?? null;
        });
        setError(null);
      } catch (err) {
        if (gen !== genRef.current) return;
        setError(err instanceof Error ? err.message : "Failed to load EcoTrainer² data");
      } finally {
        if (gen === genRef.current) {
          setIsInitialLoading(false);
        }
      }
    })();
  }, [mode, baseUrl, preset, sseSignature]);

  // Load selected trip detail report
  useEffect(() => {
    if (mode === "loading") return;
    if (selectedTripId === null) {
      setTripReport(null);
      setLoadingTrip(false);
      return;
    }

    if (mode === "mock") {
      setTripReport(mockEcoTripReport(selectedTripId));
      setLoadingTrip(false);
      return;
    }

    if (!baseUrl) return;
    const gen = ++tripGenRef.current;
    setLoadingTrip(true);

    void (async () => {
      try {
        const report = await fetchEcoTrip(baseUrl, selectedTripId);
        if (gen !== tripGenRef.current) return;
        setTripReport(report);
      } catch {
        if (gen !== tripGenRef.current) return;
        setTripReport(null);
      } finally {
        if (gen === tripGenRef.current) {
          setLoadingTrip(false);
        }
      }
    })();
  }, [mode, baseUrl, selectedTripId, sseSignature]);

  const selectPreset = useCallback((next: EcoPeriodPreset) => {
    setPreset(next);
  }, []);

  const selectTrip = useCallback((tripId: number | null) => {
    setSelectedTripId(tripId);
  }, []);

  const consumptionUnit: ConsumptionUnit =
    serviceState?.preferences.consumptionUnit === "km_per_l" ? "km_per_l" : "l_per_100km";

  const liveSnapshot = session?.live ?? busLiveSnapshot;

  return {
    mode,
    isInitialLoading,
    preset,
    selectPreset,
    session,
    overview,
    selectedTripId,
    selectTrip,
    tripReport,
    loadingTrip,
    consumptionUnit,
    liveSnapshot,
    error,
  };
}
