import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { TRIP_HISTORY_PAGE_SIZE } from "@/constants/trip";
import {
  MOCK_TRIP_COORDINATES,
  MOCK_TRIP_DETAILS,
  MOCK_TRIP_PREFERENCES,
  MOCK_TRIPS,
  mockWindowFor,
} from "@/data/trip.mock";
import { useTripServiceConnection } from "@/hooks/useTripServiceConnection";
import {
  deleteTrip,
  fetchTripCoordinates,
  fetchTripDetail,
  fetchTrips,
  mergeTrips,
  splitTrip,
  updateTripTitle,
} from "@/services/trip";
import type {
  ConsumptionUnit,
  TripCoordinates,
  TripDetail,
  TripFilterType,
  TripListItem,
  TripMode,
  TripPeriodFilter,
} from "@/types/trip";

export interface UseTripHistoryResult {
  mode: TripMode;
  isService: boolean;
  /** Resolved `trip-service` base URL when in `service` mode, or `null` in mock/loading mode. */
  serviceBaseUrl: string | null;
  isInitialLoading: boolean;
  trips: TripListItem[];
  total: number;
  hasMore: boolean;
  loadingMore: boolean;
  loadMore: () => Promise<void>;
  filterType: TripFilterType;
  setFilterType: (filter: TripFilterType) => void;
  periodPreset: TripPeriodFilter;
  setPeriodPreset: (preset: TripPeriodFilter) => void;
  selectedTripId: number | null;
  selectTrip: (tripId: number | null) => void;
  detail: TripDetail | null;
  coordinates: TripCoordinates | null;
  loadingDetail: boolean;
  consumptionUnit: ConsumptionUnit;
  currency: string;
  error: string | null;
  merge: (firstId: number, secondId: number) => Promise<void>;
  split: (tripId: number, stageId: number) => Promise<void>;
  renameTrip: (tripId: number, title: string | null) => Promise<boolean>;
  removeTrip: (tripId: number) => Promise<boolean>;
  refresh: () => Promise<void>;
}

/**
 * Trip History data: filtered & paginated trip list, on-demand detail + GPS trajectory,
 * and safe mutations (merge, split, rename, delete) over `useTripServiceConnection`.
 */
export function useTripHistory(): UseTripHistoryResult {
  const { mode, baseUrl, serviceState } = useTripServiceConnection();
  const [isInitialLoading, setIsInitialLoading] = useState(true);
  const [trips, setTrips] = useState<TripListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [filterType, setFilterType] = useState<TripFilterType>("all");
  const [periodPreset, setPeriodPreset] = useState<TripPeriodFilter>("all");
  const [selectedTripId, setSelectedTripId] = useState<number | null>(null);
  const [detail, setDetail] = useState<TripDetail | null>(null);
  const [coordinates, setCoordinates] = useState<TripCoordinates | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Interactive mock store for browser-dev editing (rename/delete/filter).
  const [mockTrips, setMockTrips] = useState<TripListItem[]>(MOCK_TRIPS);
  const [mockDetails, setMockDetails] = useState<Record<number, TripDetail>>(MOCK_TRIP_DETAILS);

  const listGenRef = useRef(0);
  const detailGenRef = useRef(0);

  const sseSignature = serviceState
    ? `${serviceState.tripCount}:${serviceState.dataRevision ?? 0}:${serviceState.preferences.consumptionUnit}:${serviceState.preferences.currency}`
    : "";

  const filterMockTrips = useCallback(
    (source: readonly TripListItem[]) => {
      const roadTripOnly = filterType === "road-trip";
      const cutoff = periodPreset !== "all" ? mockWindowFor(periodPreset).from : null;
      return source.filter((trip) => {
        if (roadTripOnly && !trip.isRoadTrip) return false;
        if (cutoff !== null && trip.startTime < cutoff) return false;
        return true;
      });
    },
    [filterType, periodPreset],
  );

  const loadList = useCallback(async () => {
    const gen = ++listGenRef.current;
    if (mode === "loading") return;

    if (mode !== "service" || !baseUrl) {
      const filtered = filterMockTrips(mockTrips);
      setTrips(filtered);
      setTotal(filtered.length);
      setSelectedTripId((current) => {
        if (current !== null && filtered.some((trip) => trip.id === current)) return current;
        return filtered[0]?.id ?? null;
      });
      setIsInitialLoading(false);
      setError(null);
      return;
    }

    try {
      const body = await fetchTrips(baseUrl, {
        limit: TRIP_HISTORY_PAGE_SIZE,
        offset: 0,
        roadTripOnly: filterType === "road-trip",
        preset: periodPreset,
      });
      if (gen !== listGenRef.current) return;
      setTrips(body.trips);
      setTotal(body.total);
      setError(null);
      setSelectedTripId((current) => {
        if (current !== null && body.trips.some((trip) => trip.id === current)) return current;
        return body.trips[0]?.id ?? null;
      });
      setIsInitialLoading(false);
    } catch (caught) {
      if (gen !== listGenRef.current) return;
      setError(caught instanceof Error ? caught.message : "Trip service unavailable");
      setIsInitialLoading(false);
    }
  }, [mode, baseUrl, filterType, periodPreset, filterMockTrips, mockTrips]);

  useEffect(() => {
    if (mode === "loading") return;
    void loadList();
  }, [mode, loadList, sseSignature]);

  // Detail + trajectory fetched on demand for the selected trip only.
  useEffect(() => {
    const gen = ++detailGenRef.current;
    if (selectedTripId === null) {
      setDetail(null);
      setCoordinates(null);
      setLoadingDetail(false);
      return;
    }

    if (mode !== "service" || !baseUrl) {
      setDetail(mockDetails[selectedTripId] ?? null);
      setCoordinates(MOCK_TRIP_COORDINATES[selectedTripId] ?? null);
      setLoadingDetail(false);
      return;
    }

    let cancelled = false;
    setLoadingDetail(true);
    void (async () => {
      try {
        const [nextDetail, nextCoordinates] = await Promise.all([
          fetchTripDetail(baseUrl, selectedTripId),
          fetchTripCoordinates(baseUrl, selectedTripId),
        ]);
        if (cancelled || gen !== detailGenRef.current) return;
        setDetail(nextDetail);
        setCoordinates(nextCoordinates);
      } catch (caught) {
        if (cancelled || gen !== detailGenRef.current) return;
        setError(caught instanceof Error ? caught.message : "Trip unavailable");
        setDetail(null);
        setCoordinates(null);
      } finally {
        if (!cancelled && gen === detailGenRef.current) setLoadingDetail(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [mode, baseUrl, selectedTripId, sseSignature, mockDetails]);

  const loadMore = useCallback(async () => {
    if (mode !== "service" || !baseUrl || loadingMore || trips.length >= total) return;
    setLoadingMore(true);
    try {
      const body = await fetchTrips(baseUrl, {
        limit: TRIP_HISTORY_PAGE_SIZE,
        offset: trips.length,
        roadTripOnly: filterType === "road-trip",
        preset: periodPreset,
      });
      setTrips((prev) => {
        const seen = new Set(prev.map((item) => item.id));
        const appended = body.trips.filter((item) => !seen.has(item.id));
        return [...prev, ...appended];
      });
      setTotal(body.total);
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Failed to load more trips");
    } finally {
      setLoadingMore(false);
    }
  }, [mode, baseUrl, loadingMore, trips.length, total, filterType, periodPreset]);

  const selectTrip = useCallback((tripId: number | null) => {
    setSelectedTripId((current) => {
      if (current === tripId) return current;
      setDetail(null);
      setCoordinates(null);
      return tripId;
    });
  }, []);

  const merge = useCallback(
    async (firstId: number, secondId: number) => {
      if (mode !== "service" || !baseUrl) return;
      try {
        const merged = await mergeTrips(baseUrl, [firstId, secondId]);
        await loadList();
        setSelectedTripId(merged.id);
        setError(null);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : "Merge failed");
      }
    },
    [mode, baseUrl, loadList],
  );

  const split = useCallback(
    async (tripId: number, stageId: number) => {
      if (mode !== "service" || !baseUrl) return;
      try {
        await splitTrip(baseUrl, tripId, stageId);
        await loadList();
        setSelectedTripId(tripId);
        setError(null);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : "Split failed");
      }
    },
    [mode, baseUrl, loadList],
  );

  const renameTrip = useCallback(
    async (tripId: number, title: string | null): Promise<boolean> => {
      const normalized = title ? title.trim() || null : null;
      if (mode !== "service" || !baseUrl) {
        setMockTrips((prev) =>
          prev.map((item) => (item.id === tripId ? { ...item, title: normalized } : item)),
        );
        setMockDetails((prev) => {
          const existing = prev[tripId];
          if (!existing) return prev;
          return { ...prev, [tripId]: { ...existing, title: normalized } };
        });
        setError(null);
        return true;
      }

      try {
        const updated = await updateTripTitle(baseUrl, tripId, normalized);
        setTrips((prev) =>
          prev.map((item) => (item.id === tripId ? { ...item, title: updated.title } : item)),
        );
        setDetail((prev) => (prev && prev.id === tripId ? updated : prev));
        setError(null);
        return true;
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : "Rename failed");
        return false;
      }
    },
    [mode, baseUrl],
  );

  const removeTrip = useCallback(
    async (tripId: number): Promise<boolean> => {
      if (mode !== "service" || !baseUrl) {
        setMockTrips((prev) => prev.filter((item) => item.id !== tripId));
        setMockDetails((prev) => {
          const next = { ...prev };
          delete next[tripId];
          return next;
        });
        setError(null);
        return true;
      }

      try {
        await deleteTrip(baseUrl, tripId);
        await loadList();
        setError(null);
        return true;
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : "Delete failed");
        return false;
      }
    },
    [mode, baseUrl, loadList],
  );

  const consumptionUnit =
    serviceState?.preferences.consumptionUnit ?? MOCK_TRIP_PREFERENCES.consumptionUnit;
  const currency = serviceState?.preferences.currency ?? MOCK_TRIP_PREFERENCES.currency;

  return useMemo(
    () => ({
      mode,
      isService: mode === "service",
      serviceBaseUrl: mode === "service" ? baseUrl : null,
      isInitialLoading,
      trips,
      total,
      hasMore: trips.length < total,
      loadingMore,
      loadMore,
      filterType,
      setFilterType,
      periodPreset,
      setPeriodPreset,
      selectedTripId,
      selectTrip,
      detail,
      coordinates,
      loadingDetail,
      consumptionUnit,
      currency,
      error,
      merge,
      split,
      renameTrip,
      removeTrip,
      refresh: loadList,
    }),
    [
      mode,
      baseUrl,
      isInitialLoading,
      trips,
      total,
      loadingMore,
      loadMore,
      filterType,
      periodPreset,
      selectedTripId,
      selectTrip,
      detail,
      coordinates,
      loadingDetail,
      consumptionUnit,
      currency,
      error,
      merge,
      split,
      renameTrip,
      removeTrip,
      loadList,
    ],
  );
}
