import { defaultTileCacheDir, defaultTripDbPath } from "../shared/paths.js";

/**
 * Process configuration, resolved once at boot.
 *
 * Every threshold the trip engine uses lives here rather than in the engine, so
 * the machine that owns the vehicle can be retuned through the environment
 * without a code change. Runtime *user* preferences (consumption unit, currency,
 * geofence, dwell, layover) come from the Settings service instead — these are
 * only the fallbacks used before, or without, a settings service.
 */
export interface TripConfig {
  port: number;
  /** SQLite file path, or `:memory:` for ephemeral (tests). */
  dbPath: string;
  /** Dev-only simulator: enabled by `TRIP_DEV_SIMULATE=1`. */
  simulate: boolean;
  devMode: boolean;
  /**
   * Price per litre the development seed uses to confirm the refuels it
   * generates. Real prices always arrive from the user through
   * `POST /api/fuel/events`; this exists only so a simulated history has a
   * populated cost column instead of a screen full of `--`.
   */
  defaultFuelPrice: number;
  currency: string;
  /** A speed at or below this is "not moving" — an idling car is not a stage. */
  movementEpsilonKmh: number;
  /** Odometer jump above this between samples is treated as a counter reset. */
  maxOdometerJumpKm: number;
  /** A fuel-level rise of at least this much is a refuel, not measurement noise. */
  refuelDeltaLiters: number;
  /** How often the open stage's live totals are flushed to SQLite. */
  flushIntervalMs: number;
  /** Optional base URL of `vehicle-service` (`VEHICLE_BASE_URL`) for live CAN telemetry. */
  vehicleBaseUrl?: string;
  /** Optional `gpsd` host (`TRIP_GPSD_HOST`) for live GNSS fixes. */
  gpsdHost?: string;
  /** `gpsd` TCP port (`TRIP_GPSD_PORT`, default 2947). */
  gpsdPort?: number;
  /** Minimum ms between accepted `gpsd` fixes (`TRIP_GPSD_SAMPLE_INTERVAL_MS`, default 500). */
  gpsdSampleIntervalMs?: number;
  /** Directory for persistent OSM map tile cache (`TRIP_TILE_CACHE_DIR`). */
  tileCacheDir?: string;
  /**
   * Upstream XYZ tile URL template (`TRIP_MAP_TILE_URL`).
   * `null` disables upstream fetches (strictly local cache only).
   */
  tileUpstreamUrl?: string | null;
  /** Maximum tile cache size in bytes (`TRIP_TILE_CACHE_MAX_MB`, default 512 MB). */
  tileCacheMaxBytes?: number;
  /** Tile freshness TTL in ms (`TRIP_TILE_CACHE_TTL_DAYS`, default 90 days; stale tiles still serve offline). */
  tileCacheTtlMs?: number;
  /** Enable background tile prefetching when online (`TRIP_TILE_PREFETCH`). */
  tilePrefetchEnabled?: boolean;
  /** Interval between background prefetch sweeps (`TRIP_TILE_PREFETCH_INTERVAL_MS`, default 15 min). */
  tilePrefetchIntervalMs?: number;
  /** Radius in km around Home Geofence to pre-warm at zoom 10–14 (`TRIP_TILE_PREFETCH_HOME_RADIUS_KM`, default 10). */
  tilePrefetchHomeRadiusKm?: number;
}

export const DEFAULT_TILE_UPSTREAM_URL =
  "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
export const DEFAULT_TILE_CACHE_MAX_MB = 512;
export const DEFAULT_TILE_CACHE_TTL_DAYS = 90;
export const DEFAULT_TILE_PREFETCH_INTERVAL_MS = 15 * 60_000;
export const DEFAULT_TILE_PREFETCH_HOME_RADIUS_KM = 10;

function positiveNumber(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** A non-negative number from the environment, or `null` when unset/invalid. */
function optionalNumber(raw: string | undefined): number | null {
  if (raw == null || raw.trim() === "") return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

export function resolveConfig(env: NodeJS.ProcessEnv = process.env): TripConfig {
  const simulate = env.TRIP_DEV_SIMULATE === "1";
  const vehicleBaseUrl = env.VEHICLE_BASE_URL?.trim() || undefined;
  const gpsdHost = env.TRIP_GPSD_HOST?.trim() || undefined;
  const gpsdPort = positiveNumber(env.TRIP_GPSD_PORT, 2947);
  const gpsdSampleIntervalMs = optionalNumber(env.TRIP_GPSD_SAMPLE_INTERVAL_MS) ?? 500;

  const rawTileUrl = env.TRIP_MAP_TILE_URL;
  const tileUpstreamUrl =
    rawTileUrl === undefined
      ? DEFAULT_TILE_UPSTREAM_URL
      : rawTileUrl.trim().length > 0
        ? rawTileUrl.trim()
        : null;

  const tileCacheMaxMb = positiveNumber(env.TRIP_TILE_CACHE_MAX_MB, DEFAULT_TILE_CACHE_MAX_MB);
  const tileCacheTtlDays = positiveNumber(env.TRIP_TILE_CACHE_TTL_DAYS, DEFAULT_TILE_CACHE_TTL_DAYS);
  const rawPrefetch = env.TRIP_TILE_PREFETCH;
  // Comply with OpenStreetMap Tile Usage Policy: never auto-prefetch against
  // public `tile.openstreetmap.org` unless explicitly opted in via `TRIP_TILE_PREFETCH=1`.
  const isDefaultPublicOsm = tileUpstreamUrl === DEFAULT_TILE_UPSTREAM_URL;
  const tilePrefetchEnabled =
    rawPrefetch === undefined
      ? tileUpstreamUrl !== null && !isDefaultPublicOsm
      : rawPrefetch !== "0" && rawPrefetch !== "false";

  return {
    port: Number(env.TRIP_PORT ?? 4500),
    dbPath: env.TRIP_DB_PATH?.trim() || defaultTripDbPath(env),
    simulate,
    // Independent of `simulate` on purpose: the simulation endpoints should be
    // mounted whenever a developer asks for them, even if no drive is running
    // yet, and a test needs to drive ingestion without a wall-clock timer.
    devMode: simulate || env.TRIP_DEV === "1",
    defaultFuelPrice: optionalNumber(env.TRIP_DEFAULT_FUEL_PRICE) ?? 1.85,
    currency: env.TRIP_CURRENCY?.trim() || "EUR",
    movementEpsilonKmh: positiveNumber(env.TRIP_MOVEMENT_EPSILON_KMH, 2),
    maxOdometerJumpKm: positiveNumber(env.TRIP_MAX_ODOMETER_JUMP_KM, 500),
    refuelDeltaLiters: positiveNumber(env.TRIP_REFUEL_DELTA_L, 2),
    flushIntervalMs: positiveNumber(env.TRIP_FLUSH_INTERVAL_MS, 5000),
    ...(vehicleBaseUrl ? { vehicleBaseUrl } : {}),
    ...(gpsdHost ? { gpsdHost } : {}),
    gpsdPort,
    gpsdSampleIntervalMs,
    tileCacheDir: env.TRIP_TILE_CACHE_DIR?.trim() || defaultTileCacheDir(env),
    tileUpstreamUrl,
    tileCacheMaxBytes: Math.round(tileCacheMaxMb * 1024 * 1024),
    tileCacheTtlMs: Math.round(tileCacheTtlDays * 86_400_000),
    tilePrefetchEnabled,
    tilePrefetchIntervalMs: positiveNumber(
      env.TRIP_TILE_PREFETCH_INTERVAL_MS,
      DEFAULT_TILE_PREFETCH_INTERVAL_MS,
    ),
    tilePrefetchHomeRadiusKm:
      optionalNumber(env.TRIP_TILE_PREFETCH_HOME_RADIUS_KM) ?? DEFAULT_TILE_PREFETCH_HOME_RADIUS_KM,
  };
}
