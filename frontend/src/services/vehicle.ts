/**
 * HTTP/SSE client for the local vehicle telemetry service (`services/vehicle-service`).
 */

import { checkServiceHealth } from "@/services/health";
import type { VehicleServiceState } from "../../../services/shared/vehicle-types";

export type { VehicleServiceState };

const DEFAULT_BASE_URL = "http://127.0.0.1:4600";

export const VEHICLE_DEFAULT_BASE_URL: string =
  (import.meta.env?.VITE_VEHICLE_BASE_URL as string | undefined) || DEFAULT_BASE_URL;

export async function getVehicleEndpoint(): Promise<string> {
  try {
    const endpoint = await (
      window as Window & { vehicle?: { getEndpoint: () => Promise<{ baseUrl: string }> } }
    ).vehicle?.getEndpoint();
    if (endpoint?.baseUrl) return endpoint.baseUrl;
  } catch {
    // preload bridge unavailable — fall through to the default
  }
  return VEHICLE_DEFAULT_BASE_URL;
}

export const checkVehicleHealth = checkServiceHealth;

export async function fetchVehicleState(baseUrl: string): Promise<VehicleServiceState> {
  const response = await fetch(`${baseUrl}/api/state`);
  if (!response.ok) throw new Error(`Vehicle request failed (${response.status})`);
  return (await response.json()) as VehicleServiceState;
}

/** SSE subscription to the vehicle service's state frames. */
export function subscribeVehicle(
  baseUrl: string,
  onState: (state: VehicleServiceState) => void,
): () => void {
  const source = new EventSource(`${baseUrl}/api/events`);
  source.onmessage = (event) => {
    try {
      onState(JSON.parse(event.data) as VehicleServiceState);
    } catch {
      // ignore malformed frames
    }
  };
  return () => source.close();
}
