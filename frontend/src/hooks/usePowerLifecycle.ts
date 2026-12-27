import { useSyncExternalStore } from "react";

import {
  createInitialPowerState,
  reducePowerLifecycle,
  type BootMode,
  type PowerEvent,
  type PowerLifecycleState,
} from "@/lib/power/lifecycle";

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

let powerState: PowerLifecycleState = createInitialPowerState(resolveBootMode());
const powerListeners = new Set<() => void>();

let liveOdometerKm: number | null = null;
const odometerListeners = new Set<() => void>();

function subscribePower(listener: () => void): () => void {
  powerListeners.add(listener);
  return () => {
    powerListeners.delete(listener);
  };
}

function subscribeOdometer(listener: () => void): () => void {
  odometerListeners.add(listener);
  return () => {
    odometerListeners.delete(listener);
  };
}

export function getPowerState(): PowerLifecycleState {
  return powerState;
}

export function dispatchPowerEvent(event: PowerEvent): void {
  const next = reducePowerLifecycle(powerState, event);
  if (next === powerState) return;
  powerState = next;
  powerListeners.forEach((listener) => listener());
}

export function usePowerLifecycle(): PowerLifecycleState {
  return useSyncExternalStore(subscribePower, getPowerState, getPowerState);
}

/** Stores the live CAN odometer reading pushed by `vehicle-service` (`0x5C5`). */
export function setVehicleOdometerKm(km: number | null): void {
  const normalized = typeof km === "number" && Number.isFinite(km) && km >= 0 ? km : null;
  if (normalized === liveOdometerKm) return;
  liveOdometerKm = normalized;
  odometerListeners.forEach((listener) => listener());
}

export function getVehicleOdometerKm(): number | null {
  return liveOdometerKm;
}

export function useVehicleOdometerKm(): number | null {
  return useSyncExternalStore(subscribeOdometer, getVehicleOdometerKm, getVehicleOdometerKm);
}
