import { useSyncExternalStore } from "react";

import {
  broadcastPowerState,
  getWindowPowerApi,
  onPowerStateSync,
  requestPowerStateSync,
} from "@/lib/power/debug-link";
import {
  createInitialPowerState,
  reducePowerLifecycle,
  type BootMode,
  type PowerEvent,
  type PowerLifecycleState,
} from "@/lib/power/lifecycle";

// Backward-compatible re-exports while Wave 2 migrates callers to `@/hooks/useVehicle`.
export { setVehicleOdometerKm, useVehicleOdometerKm } from "@/hooks/useVehicle";

function resolveBootMode(): BootMode {
  if (typeof window !== "undefined") {
    const params = new URLSearchParams(window.location.search);
    const param = params.get("boot");
    if (param === "welcome" || param === "standby" || param === "running") {
      return param;
    }
  }
  if (import.meta.env?.VITE_BOOT_WELCOME === "1") return "welcome";
  if (import.meta.env?.PROD) return "welcome";
  return "running";
}

function isSamePowerState(a: PowerLifecycleState, b: PowerLifecycleState): boolean {
  return a.phase === b.phase && a.ignition === b.ignition && a.sequenceId === b.sequenceId;
}

let powerState: PowerLifecycleState = createInitialPowerState(resolveBootMode());
const powerListeners = new Set<() => void>();
let bridgeCleanup: (() => void) | null = null;

function notifyPowerListeners(): void {
  powerListeners.forEach((listener) => listener());
}

function applyAuthoritativeState(next: PowerLifecycleState): void {
  if (isSamePowerState(powerState, next)) return;
  powerState = next;
  notifyPowerListeners();
}

function attachBridge(): void {
  if (bridgeCleanup || typeof window === "undefined") return;

  const powerApi = getWindowPowerApi();
  if (powerApi) {
    let active = true;
    let receivedPush = false;
    const unsubscribe = powerApi.onStateChanged((next) => {
      receivedPush = true;
      if (active) applyAuthoritativeState(next);
    });
    void powerApi
      .getState()
      .then((initial) => {
        if (active && !receivedPush) {
          applyAuthoritativeState(initial);
        }
      })
      .catch(() => {});

    bridgeCleanup = () => {
      active = false;
      unsubscribe();
    };
    return;
  }

  const isDebugRoute = window.location.hash.startsWith("#/debug");
  const unsubscribe = onPowerStateSync({
    onState: applyAuthoritativeState,
    onRequest: isDebugRoute ? undefined : () => powerState,
  });

  if (isDebugRoute) {
    requestPowerStateSync();
  } else {
    broadcastPowerState(powerState);
  }

  bridgeCleanup = unsubscribe;
}

function detachBridge(): void {
  if (!bridgeCleanup) return;
  const cleanup = bridgeCleanup;
  bridgeCleanup = null;
  cleanup();
}

function subscribePower(listener: () => void): () => void {
  if (powerListeners.size === 0) {
    attachBridge();
  }
  powerListeners.add(listener);
  return () => {
    powerListeners.delete(listener);
    if (powerListeners.size === 0) {
      detachBridge();
    }
  };
}

export function getPowerState(): PowerLifecycleState {
  return powerState;
}

export function dispatchPowerEvent(event: PowerEvent): void {
  const powerApi = getWindowPowerApi();
  if (powerApi) {
    void powerApi
      .dispatch(event)
      .then((next) => applyAuthoritativeState(next))
      .catch(() => {});
    return;
  }

  const next = reducePowerLifecycle(powerState, event);
  if (next === powerState) return;
  powerState = next;
  notifyPowerListeners();
  broadcastPowerState(next);
}

export function usePowerLifecycle(): PowerLifecycleState {
  return useSyncExternalStore(subscribePower, getPowerState, getPowerState);
}
