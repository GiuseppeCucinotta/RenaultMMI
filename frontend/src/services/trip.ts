/**
 * HTTP client for the trip service.
 *
 * Thin `fetch` wrappers only: no aggregation, no unit conversion and no
 * formatting. Every number the UI shows is produced by the service, which is the
 * single-source-of-truth rule the two apps are built on.
 */

import { checkServiceHealth } from "@/services/health";
import { TRIP_DEFAULT_BASE_URL } from "@/constants/trip";
import type { MaintenanceChange, MaintenanceList } from "@/lib/car/maintenance";
import type {
  EcoLiveResponse,
  EcoOverviewReport,
  EcoSessionReport,
  EcoTripReport,
} from "@/types/eco";
import type {
  FuelEventRecord,
  FuelPriceRecord,
  TripCoordinates,
  TripDetail,
  TripIngestStatus,
  TripListBody,
  TripPeriodDescriptor,
  TripSeries,
  TripState,
  TripSummary,
  TripWindowQuery,
} from "@/types/trip";

export async function getTripEndpoint(): Promise<string> {
  try {
    const endpoint = await window.trip?.getEndpoint();
    if (endpoint?.baseUrl) return endpoint.baseUrl;
  } catch {
    // preload bridge unavailable — fall through to the default
  }
  return TRIP_DEFAULT_BASE_URL;
}

export const checkTripHealth = checkServiceHealth;

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Trip request failed (${response.status})`);
  return (await response.json()) as T;
}

async function mutateJson<T>(
  url: string,
  method: "POST" | "PATCH" | "DELETE",
  body?: unknown,
): Promise<T> {
  const response = await fetch(url, {
    method,
    ...(body !== undefined
      ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
      : {}),
  });
  if (!response.ok) {
    // Surface the service's own message: it explains *why* a mutation was
    // refused (not adjacent, first stage, active trip, …), which the UI shows verbatim.
    let message = `Trip request failed (${response.status})`;
    try {
      const parsed = (await response.json()) as { error?: string };
      if (parsed?.error) message = parsed.error;
    } catch {
      // nothing to add
    }
    throw new Error(message);
  }
  return (await response.json()) as T;
}

function windowParams(query: TripWindowQuery): string {
  const params = new URLSearchParams();
  if (query.from !== undefined && query.to !== undefined) {
    params.set("from", String(query.from));
    params.set("to", String(query.to));
  } else if (query.preset) {
    params.set("preset", query.preset);
  }
  const serialised = params.toString();
  return serialised ? `?${serialised}` : "";
}

export async function fetchTripState(baseUrl: string): Promise<TripState> {
  return getJson<TripState>(`${baseUrl}/api/state`);
}

export async function fetchTripStatus(baseUrl: string): Promise<TripIngestStatus> {
  return getJson<TripIngestStatus>(`${baseUrl}/api/status`);
}

export async function fetchTripPeriods(baseUrl: string): Promise<TripPeriodDescriptor[]> {
  const body = await getJson<{ periods: TripPeriodDescriptor[] }>(`${baseUrl}/api/periods`);
  return Array.isArray(body.periods) ? body.periods : [];
}

export async function fetchTripSummary(
  baseUrl: string,
  query: TripWindowQuery,
): Promise<TripSummary> {
  return getJson<TripSummary>(`${baseUrl}/api/summary${windowParams(query)}`);
}

export async function fetchTripSeries(
  baseUrl: string,
  query: TripWindowQuery,
): Promise<TripSeries> {
  return getJson<TripSeries>(`${baseUrl}/api/series${windowParams(query)}`);
}

export interface FetchTripsOptions {
  limit?: number;
  offset?: number;
  roadTripOnly?: boolean;
  preset?: string;
  from?: number;
  to?: number;
}

export async function fetchTrips(
  baseUrl: string,
  options: FetchTripsOptions = {},
): Promise<TripListBody> {
  const params = new URLSearchParams();
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  if (options.offset !== undefined) params.set("offset", String(options.offset));
  if (options.roadTripOnly) params.set("roadTripOnly", "1");
  if (options.from !== undefined && options.to !== undefined) {
    params.set("from", String(options.from));
    params.set("to", String(options.to));
  } else if (options.preset && options.preset !== "all") {
    params.set("preset", options.preset);
  }
  const serialised = params.toString();
  return getJson<TripListBody>(`${baseUrl}/api/trips${serialised ? `?${serialised}` : ""}`);
}

export async function fetchTripDetail(baseUrl: string, tripId: number): Promise<TripDetail> {
  return getJson<TripDetail>(`${baseUrl}/api/trips/${tripId}`);
}

export async function fetchTripCoordinates(
  baseUrl: string,
  tripId: number,
): Promise<TripCoordinates> {
  return getJson<TripCoordinates>(`${baseUrl}/api/trips/${tripId}/coordinates`);
}

export async function updateTripTitle(
  baseUrl: string,
  tripId: number,
  title: string | null,
): Promise<TripDetail> {
  return mutateJson<TripDetail>(`${baseUrl}/api/trips/${tripId}`, "PATCH", { title });
}

export async function deleteTrip(
  baseUrl: string,
  tripId: number,
): Promise<{ ok: boolean; id: number }> {
  return mutateJson<{ ok: boolean; id: number }>(`${baseUrl}/api/trips/${tripId}`, "DELETE");
}

export async function mergeTrips(
  baseUrl: string,
  tripIds: [number, number],
): Promise<TripDetail> {
  return mutateJson<TripDetail>(`${baseUrl}/api/trips/merge`, "POST", { tripIds });
}

export async function splitTrip(
  baseUrl: string,
  tripId: number,
  stageId: number,
): Promise<{ trip: TripDetail; trips: TripListBody }> {
  return mutateJson<{ trip: TripDetail; trips: TripListBody }>(
    `${baseUrl}/api/trips/${tripId}/split`,
    "POST",
    { stageId },
  );
}

/* ---------------------------------- fuel ---------------------------------- */

export async function fetchFuelEvents(
  baseUrl: string,
  options: { pendingOnly?: boolean; limit?: number } = {},
): Promise<FuelEventRecord[]> {
  const params = new URLSearchParams();
  if (options.pendingOnly) params.set("pending", "1");
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  const serialised = params.toString();
  const body = await getJson<{ events: FuelEventRecord[] }>(
    `${baseUrl}/api/fuel/events${serialised ? `?${serialised}` : ""}`,
  );
  return Array.isArray(body.events) ? body.events : [];
}

export async function fetchFuelPrices(baseUrl: string): Promise<FuelPriceRecord[]> {
  const body = await getJson<{ prices: FuelPriceRecord[] }>(`${baseUrl}/api/fuel/prices`);
  return Array.isArray(body.prices) ? body.prices : [];
}

export async function confirmFuelEvent(
  baseUrl: string,
  input: { eventId: number; pricePerLiter: number; currency?: string },
): Promise<{ ok: boolean; price: FuelPriceRecord }> {
  return mutateJson<{ ok: boolean; price: FuelPriceRecord }>(
    `${baseUrl}/api/fuel/events`,
    "POST",
    input,
  );
}

export async function recordManualFuelEvent(
  baseUrl: string,
  input: { litersAdded: number; pricePerLiter: number; currency?: string; timestamp?: number },
): Promise<{ ok: boolean; event: FuelEventRecord; price: FuelPriceRecord }> {
  return mutateJson<{ ok: boolean; event: FuelEventRecord; price: FuelPriceRecord }>(
    `${baseUrl}/api/fuel/manual`,
    "POST",
    input,
  );
}

/* ------------------------------ maintenance ------------------------------- */

/** The maintenance list with every item's state, as the service works it out. */
export async function fetchMaintenance(baseUrl: string): Promise<MaintenanceList> {
  return getJson<MaintenanceList>(`${baseUrl}/api/maintenance`);
}

/** One change to the list; answers the list as it now stands. A refusal throws the service's message. */
export async function changeMaintenance(baseUrl: string, change: MaintenanceChange): Promise<MaintenanceList> {
  return mutateJson<MaintenanceList>(`${baseUrl}/api/maintenance`, "POST", change);
}

/** Tells the service the car's odometer reading (nothing on the car reports it yet). */
export async function setOdometer(baseUrl: string, km: number): Promise<MaintenanceList> {
  return mutateJson<MaintenanceList>(`${baseUrl}/api/odometer`, "POST", { km });
}

/* ------------------------------ EcoTrainer² ------------------------------- */

export async function fetchEcoSession(baseUrl: string): Promise<EcoSessionReport> {
  return getJson<EcoSessionReport>(`${baseUrl}/api/eco/session`);
}

export async function fetchEcoLive(baseUrl: string): Promise<EcoLiveResponse> {
  return getJson<EcoLiveResponse>(`${baseUrl}/api/eco/live`);
}

export async function fetchEcoOverview(
  baseUrl: string,
  preset = "30d",
): Promise<EcoOverviewReport> {
  const params = new URLSearchParams({ preset });
  return getJson<EcoOverviewReport>(`${baseUrl}/api/eco/overview?${params.toString()}`);
}

export async function fetchEcoTrip(baseUrl: string, tripId: number): Promise<EcoTripReport> {
  return getJson<EcoTripReport>(`${baseUrl}/api/eco/trips/${tripId}`);
}

/** SSE subscription to the service's small state frame. */
export function subscribeTrip(
  baseUrl: string,
  onState: (state: TripState) => void,
): () => void {
  const source = new EventSource(`${baseUrl}/api/events`);
  source.onmessage = (event) => {
    try {
      onState(JSON.parse(event.data) as TripState);
    } catch {
      // ignore malformed frames
    }
  };
  return () => source.close();
}
