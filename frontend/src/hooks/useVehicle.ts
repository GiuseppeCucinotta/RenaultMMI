import { useSyncExternalStore } from "react";

import { PARKED_VEHICLE, type VehicleState } from "@/lib/car/vehicle";

// One car for the whole renderer: the state outlives the screen that shows it.
let current: VehicleState = PARKED_VEHICLE;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The state right now, outside React. */
export function getVehicle(): VehicleState {
  return current;
}

/**
 * Replace the car's state. This is the one way in: today only the debug panel calls it (directly in
 * its own window, through `lib/car/debug-link` in the main one); the adapter that decodes the real
 * car will call the same function.
 */
export function setVehicle(next: VehicleState): void {
  if (next === current) return;
  current = next;
  listeners.forEach((listener) => listener());
}

/** The car's state, live. A parked car until something reports otherwise. */
export function useVehicle(): VehicleState {
  return useSyncExternalStore(subscribe, getVehicle);
}
