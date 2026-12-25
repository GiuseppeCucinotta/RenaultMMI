import { useEffect, useSyncExternalStore } from "react";

import { getVehicle } from "@/hooks/useVehicle";
import {
  appendHistory,
  HISTORY_CAPACITY,
  SAMPLE_INTERVAL_MS,
  sampleFromVehicle,
  type TelemetrySample,
} from "@/lib/car/telemetry-history";

// Module-level 60-sample buffer decoupled from React state so recording never re-renders the shell.
let history: readonly TelemetrySample[] = [];
const listeners = new Set<() => void>();
let recorderCount = 0;
let timerId: number | null = null;

function recordSample(): void {
  history = appendHistory(history, sampleFromVehicle(getVehicle()), HISTORY_CAPACITY);
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The buffered 60-second telemetry history right now, outside React. */
export function getTelemetryHistory(): readonly TelemetrySample[] {
  return history;
}

/**
 * Starts a 1 Hz sampler while mounted, appending `getVehicle()` snapshots to the 60-sample ring
 * buffer (plus one immediate sample on start). Reference-counted and unsubscribed from the store so
 * callers such as `TelemetryPanel` (and sibling pages) experience zero re-renders.
 */
export function useTelemetryRecorder(): void {
  useEffect(() => {
    recorderCount += 1;
    if (recorderCount === 1) {
      recordSample();
      timerId = window.setInterval(recordSample, SAMPLE_INTERVAL_MS);
    }
    return () => {
      recorderCount = Math.max(0, recorderCount - 1);
      if (recorderCount === 0 && timerId !== null) {
        window.clearInterval(timerId);
        timerId = null;
      }
    };
  }, []);
}

/**
 * Live 60-second telemetry history via `useSyncExternalStore`. Only components calling this hook
 * re-render at 1 Hz when new samples arrive; safe to use standalone without a recorder mounted.
 */
export function useTelemetryHistory(): readonly TelemetrySample[] {
  return useSyncExternalStore(subscribe, getTelemetryHistory);
}
