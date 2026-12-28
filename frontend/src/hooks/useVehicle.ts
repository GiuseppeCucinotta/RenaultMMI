import { useCallback, useRef, useSyncExternalStore } from "react";

import { EMPTY_SPORT_PEAKS, nextSportPeaks, sportOutput, type SportPeaks } from "@/lib/car/sport";
import { PARKED_VEHICLE, type VehicleState } from "@/lib/car/vehicle";

// One car for the whole renderer: the state outlives the screen that shows it.
let current: VehicleState = PARKED_VEHICLE;
const listeners = new Set<() => void>();

// Persistent session peak-hold store: survives Pager page switches and view changes.
let sportPeaks: SportPeaks = EMPTY_SPORT_PEAKS;
const peakListeners = new Set<() => void>();

// Live vehicle-service metadata (cumulative odometer & link liveness) kept alongside
// the vehicle snapshot rather than inside the power lifecycle store.
export interface VehicleTelemetryMeta {
  readonly connected: boolean;
  readonly odometerKm: number | null;
}

let telemetryMeta: VehicleTelemetryMeta = { connected: false, odometerKm: null };
const metaListeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function subscribePeaks(listener: () => void): () => void {
  peakListeners.add(listener);
  return () => {
    peakListeners.delete(listener);
  };
}

function subscribeMeta(listener: () => void): () => void {
  metaListeners.add(listener);
  return () => {
    metaListeners.delete(listener);
  };
}

/** Shallow equality for primitives, arrays, and plain records. */
export function shallowEqual<T>(a: T, b: T): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) {
    return false;
  }

  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!Object.is(a[i], b[i])) return false;
    }
    return true;
  }

  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA);
  const keysB = Object.keys(objB);
  if (keysA.length !== keysB.length) return false;

  for (let i = 0; i < keysA.length; i += 1) {
    const key = keysA[i];
    if (!Object.prototype.hasOwnProperty.call(objB, key) || !Object.is(objA[key], objB[key])) {
      return false;
    }
  }
  return true;
}

/** The state right now, outside React. */
export function getVehicle(): VehicleState {
  return current;
}

/**
 * Replace the car's state. This is the one way in: today the debug panel and the live
 * vehicle-service feed both call it; session sport peaks update automatically in lockstep.
 */
export function setVehicle(next: VehicleState): void {
  if (next === current) return;
  current = next;

  const nextPeaks = nextSportPeaks(sportPeaks, sportOutput(next));
  const peaksChanged = nextPeaks !== sportPeaks;
  if (peaksChanged) {
    sportPeaks = nextPeaks;
  }

  listeners.forEach((listener) => listener());
  if (peaksChanged) {
    peakListeners.forEach((listener) => listener());
  }
}

/** The car's state, live. A parked car until something reports otherwise. */
export function useVehicle(): VehicleState {
  return useSyncExternalStore(subscribe, getVehicle, getVehicle);
}

/**
 * Subscribes to a derived slice of `VehicleState` with snapshot caching so components reading
 * slow-changing fields (doors, lights, issues) skip re-renders during fast telemetry ticks.
 */
export function useVehicleSelector<T>(
  selector: (state: VehicleState) => T,
  isEqual: (a: T, b: T) => boolean = shallowEqual,
): T {
  const selectorRef = useRef(selector);
  selectorRef.current = selector;

  const isEqualRef = useRef(isEqual);
  isEqualRef.current = isEqual;

  const cacheRef = useRef<{
    hasValue: boolean;
    state: VehicleState;
    selector: (state: VehicleState) => T;
    value: T;
  }>({
    hasValue: false,
    state: current,
    selector,
    value: undefined as T,
  });

  const getSnapshot = useCallback((): T => {
    const nextState = current;
    const activeSelector = selectorRef.current;
    const cache = cacheRef.current;

    if (cache.hasValue && cache.state === nextState && cache.selector === activeSelector) {
      return cache.value;
    }

    const nextValue = activeSelector(nextState);
    if (cache.hasValue && isEqualRef.current(cache.value, nextValue)) {
      cache.state = nextState;
      cache.selector = activeSelector;
      return cache.value;
    }

    cache.hasValue = true;
    cache.state = nextState;
    cache.selector = activeSelector;
    cache.value = nextValue;
    return nextValue;
  }, []);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Current session Sport Displays peaks, outside React. */
export function getSportPeaks(): SportPeaks {
  return sportPeaks;
}

/** Clears recorded session Sport Displays peaks back to empty (`null` / `null`). */
export function resetSportPeaks(): void {
  if (sportPeaks === EMPTY_SPORT_PEAKS) return;
  sportPeaks = EMPTY_SPORT_PEAKS;
  peakListeners.forEach((listener) => listener());
}

/** Live session Sport Displays peaks; only re-renders when a new high is reached or reset. */
export function useSportPeaks(): SportPeaks {
  return useSyncExternalStore(subscribePeaks, getSportPeaks, getSportPeaks);
}

/** Updates live vehicle-service metadata (`connected`, `odometerKm`). */
export function setVehicleTelemetryMeta(next: {
  connected?: boolean;
  odometerKm?: number | null;
}): void {
  const connected = next.connected ?? telemetryMeta.connected;
  const rawOdo = next.odometerKm === undefined ? telemetryMeta.odometerKm : next.odometerKm;
  const odometerKm =
    typeof rawOdo === "number" && Number.isFinite(rawOdo) && rawOdo >= 0 ? rawOdo : null;
  if (connected === telemetryMeta.connected && odometerKm === telemetryMeta.odometerKm) return;
  telemetryMeta = { connected, odometerKm };
  metaListeners.forEach((listener) => listener());
}

/** Convenience setter kept for live odometer updates. */
export function setVehicleOdometerKm(odometerKm: number | null): void {
  setVehicleTelemetryMeta({ odometerKm });
}

export function getVehicleTelemetryMeta(): VehicleTelemetryMeta {
  return telemetryMeta;
}

export function useVehicleTelemetryMeta(): VehicleTelemetryMeta {
  return useSyncExternalStore(subscribeMeta, getVehicleTelemetryMeta, getVehicleTelemetryMeta);
}

export function useVehicleOdometerKm(): number | null {
  return useVehicleTelemetryMeta().odometerKm;
}
