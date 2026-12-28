/**
 * Background map tile prefetcher for a mostly-offline Raspberry Pi 5.
 *
 * Whenever the Pi connects to any network (home Wi-Fi, phone hotspot, etc.),
 * this worker gently fills missing map tiles in `TileCache`:
 *  1. **Recorded trips first:** computes the exact XYZ tiles `RouteMap` needs
 *     (via the shared `@shared/map-tiles.js` Web Mercator planner) for recent
 *     trips — both the full trip view and individual road-trip stages.
 *  2. **Home neighbourhood pre-warm:** when a Home Geofence is configured,
 *     pre-warms zoom 10–13 within `homeRadiusKm` (default 10 km) plus zoom 14
 *     within `homeDetailRadiusKm` (default 4 km) and marks those tiles
 *     `pinned: true` so road trips never evict home coverage.
 *
 * Offline-friendly and OSM-polite by design:
 *  - Skips cached tiles at 0 ms delay.
 *  - Always paces upstream attempts (`delayMs`, default 500 ms ≈ ≤ 2 req/s)
 *    regardless of whether the request succeeded or returned an error.
 *  - Immediately aborts the sweep and backs off on HTTP `429` (30 min, or
 *    upstream `Retry-After`) and HTTP `403` (6 h).
 *  - Fail-fast on network errors: stops the sweep after `maxConsecutiveFailures`
 *    (default 2) so an offline car spends zero CPU/battery retrying, then tries
 *    again automatically on the next periodic sweep or `scheduleSync()` call.
 */

import { createLogger, errorMessage, type Logger } from "@shared/logger.js";
import {
  planWebMercatorRoute,
  tilesForRadius,
  type MapViewportBox,
  type TileCoord,
} from "@shared/map-tiles.js";
import type { TripQueryService } from "../query.js";
import type { TripPreferences } from "../types.js";
import type { TileCache } from "./tile-cache.js";

/** Matches the actual `RouteMap` container box on the 1920×480 stage. */
export const PREFETCH_VIEWPORT: MapViewportBox = { width: 880, height: 245, padding: 18 };
export const HOME_PREWARM_ZOOMS = [10, 11, 12, 13] as const;
export const HOME_DETAIL_PREWARM_ZOOMS = [14] as const;
export const DEFAULT_HOME_RADIUS_KM = 10;
export const DEFAULT_HOME_DETAIL_RADIUS_KM = 4;
export const DEFAULT_PREFETCH_DELAY_MS = 500;
export const DEFAULT_INITIAL_DELAY_MS = 5000;
export const DEFAULT_MAX_TRIPS = 50;
export const DEFAULT_MAX_CONSECUTIVE_FAILURES = 2;
export const RATE_LIMIT_BACKOFF_MS = 30 * 60_000;
export const BLOCKED_BACKOFF_MS = 6 * 60 * 60_000;

export interface RecentTripRouteRow {
  tripId: number;
  stages: Array<{ id: number; startTime: number; endTime: number | null }>;
  coordinates: Array<{ timestamp: number; lat: number; lon: number; speedKmh: number | null }>;
}

/** Narrow structural store surface so prefetching never triggers `costLedger()`. */
export interface TilePrefetchStore {
  listRecentTripRoutes?(limit: number): RecentTripRouteRow[];
  listTrips?(options: { limit: number; offset: number }): { trips: Array<{ id: number }> };
  listStages?(tripId: number): Array<{ id: number; startTime: number; endTime: number | null }>;
  listCoordinates?(
    tripId: number,
  ): Array<{ timestamp: number; lat: number; lon: number; speedKmh: number | null }>;
}

export interface TilePrefetcherStatus {
  enabled: boolean;
  running: boolean;
  offline: boolean;
  backoffUntil: number | null;
  backoffReason: "rate_limited" | "blocked" | null;
  lastSyncAt: number | null;
  lastFetchedTiles: number;
  lastCachedTiles: number;
  lastPlannedTiles: number;
}

export interface TilePrefetcherOptions {
  cache: TileCache;
  store: TilePrefetchStore;
  /** Optional legacy parameter kept for caller compatibility; routes are read directly from `store`. */
  query?: TripQueryService;
  preferences: () => TripPreferences;
  enabled: boolean;
  intervalMs?: number;
  initialDelayMs?: number;
  delayMs?: number;
  homeRadiusKm?: number;
  homeDetailRadiusKm?: number;
  maxTrips?: number;
  maxConsecutiveFailures?: number;
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  logger?: Logger;
}

export interface RunOnceOptions {
  force?: boolean;
  signal?: AbortSignal;
}

interface PlannedTile extends TileCoord {
  pinned: boolean;
}

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    timer.unref();
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function dedupePlannedTiles(tiles: readonly PlannedTile[]): PlannedTile[] {
  const byKey = new Map<string, PlannedTile>();
  const out: PlannedTile[] = [];
  for (const tile of tiles) {
    const key = `${tile.z}/${tile.x}/${tile.y}`;
    const existing = byKey.get(key);
    if (existing) {
      if (tile.pinned) existing.pinned = true;
      continue;
    }
    const copy: PlannedTile = { z: tile.z, x: tile.x, y: tile.y, pinned: tile.pinned };
    byKey.set(key, copy);
    out.push(copy);
  }
  return out;
}

export class TilePrefetcher {
  private readonly cache: TileCache;
  private readonly store: TilePrefetchStore;
  private readonly preferences: () => TripPreferences;
  private readonly enabled: boolean;
  private readonly intervalMs: number;
  private readonly initialDelayMs: number;
  private readonly delayMs: number;
  private readonly homeRadiusKm: number;
  private readonly homeDetailRadiusKm: number;
  private readonly maxTrips: number;
  private readonly maxConsecutiveFailures: number;
  private readonly now: () => number;
  private readonly sleepFn: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly logger: Logger;

  private started = false;
  private running = false;
  private offline = false;
  private backoffUntil = 0;
  private backoffReason: "rate_limited" | "blocked" | null = null;
  private lastSyncAt: number | null = null;
  private lastFetchedTiles = 0;
  private lastCachedTiles = 0;
  private lastPlannedTiles = 0;

  private initialTimer: NodeJS.Timeout | null = null;
  private intervalTimer: NodeJS.Timeout | null = null;
  private scheduleTimer: NodeJS.Timeout | null = null;
  private abortController: AbortController | null = null;
  private currentSweep: Promise<TilePrefetcherStatus> | null = null;

  constructor(options: TilePrefetcherOptions) {
    this.cache = options.cache;
    this.store = options.store;
    this.preferences = options.preferences;
    this.enabled = options.enabled && options.cache.hasUpstream;
    this.intervalMs = options.intervalMs ?? 15 * 60_000;
    this.initialDelayMs = options.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS;
    this.delayMs = options.delayMs ?? DEFAULT_PREFETCH_DELAY_MS;
    this.homeRadiusKm = options.homeRadiusKm ?? DEFAULT_HOME_RADIUS_KM;
    this.homeDetailRadiusKm = options.homeDetailRadiusKm ?? DEFAULT_HOME_DETAIL_RADIUS_KM;
    this.maxTrips = options.maxTrips ?? DEFAULT_MAX_TRIPS;
    this.maxConsecutiveFailures =
      options.maxConsecutiveFailures ?? DEFAULT_MAX_CONSECUTIVE_FAILURES;
    this.now = options.now ?? Date.now;
    this.sleepFn = options.sleep ?? defaultSleep;
    this.logger = options.logger ?? createLogger("trip-prefetch");
  }

  get isRunning(): boolean {
    return this.running;
  }

  start(): void {
    if (!this.enabled || this.started) return;
    this.started = true;

    this.initialTimer = setTimeout(() => {
      this.initialTimer = null;
      void this.runOnce();
    }, this.initialDelayMs);
    this.initialTimer.unref();

    if (this.intervalMs > 0) {
      this.intervalTimer = setInterval(() => {
        void this.runOnce();
      }, this.intervalMs);
      this.intervalTimer.unref();
    }
  }

  stop(): void {
    this.started = false;
    if (this.initialTimer) {
      clearTimeout(this.initialTimer);
      this.initialTimer = null;
    }
    if (this.intervalTimer) {
      clearInterval(this.intervalTimer);
      this.intervalTimer = null;
    }
    if (this.scheduleTimer) {
      clearTimeout(this.scheduleTimer);
      this.scheduleTimer = null;
    }
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
  }

  /**
   * Coalesces bursts of trip mutations/completions into a single gentle
   * background sync. Safe to call while disabled or stopped.
   */
  scheduleSync(debounceMs = 2000): void {
    if (!this.enabled || !this.started) return;
    if (this.scheduleTimer) clearTimeout(this.scheduleTimer);
    this.scheduleTimer = setTimeout(() => {
      this.scheduleTimer = null;
      void this.runOnce();
    }, debounceMs);
    this.scheduleTimer.unref();
  }

  /** Computes the ordered list of tiles needed for recent trips + home area. */
  planTiles(): TileCoord[] {
    return this.planTileEntries().map(({ z, x, y }) => ({ z, x, y }));
  }

  /** Runs one prefetch sweep (coalesced if one is already running). */
  runOnce(options: RunOnceOptions = {}): Promise<TilePrefetcherStatus> {
    if (!this.cache.hasUpstream) return Promise.resolve(this.status());
    if (!this.enabled && !options.force) return Promise.resolve(this.status());
    if (this.backoffUntil > this.now()) return Promise.resolve(this.status());
    if (this.currentSweep) return this.currentSweep;

    const controller = new AbortController();
    this.abortController = controller;
    this.running = true;

    const callerSignal = options.signal;
    const onCallerAbort = (): void => controller.abort(callerSignal?.reason);
    if (callerSignal) {
      if (callerSignal.aborted) {
        controller.abort(callerSignal.reason);
      } else {
        callerSignal.addEventListener("abort", onCallerAbort, { once: true });
      }
    }

    const sweep = this.executeSweep(controller.signal)
      .catch((error) => {
        this.logger.warn(`tile prefetch sweep failed: ${errorMessage(error)}`);
      })
      .finally(() => {
        callerSignal?.removeEventListener("abort", onCallerAbort);
        this.running = false;
        if (this.abortController === controller) this.abortController = null;
        this.currentSweep = null;
      })
      .then(() => this.status());

    this.currentSweep = sweep;
    return sweep;
  }

  status(): TilePrefetcherStatus {
    const inBackoff = this.backoffUntil > this.now();
    return {
      enabled: this.enabled,
      running: this.running,
      offline: this.offline,
      backoffUntil: inBackoff ? this.backoffUntil : null,
      backoffReason: inBackoff ? this.backoffReason : null,
      lastSyncAt: this.lastSyncAt,
      lastFetchedTiles: this.lastFetchedTiles,
      lastCachedTiles: this.lastCachedTiles,
      lastPlannedTiles: this.lastPlannedTiles,
    };
  }

  /* ------------------------------- internals ----------------------------- */

  private loadRecentTripRoutes(): RecentTripRouteRow[] {
    if (typeof this.store.listRecentTripRoutes === "function") {
      return this.store.listRecentTripRoutes(this.maxTrips);
    }
    if (
      typeof this.store.listTrips !== "function" ||
      typeof this.store.listStages !== "function" ||
      typeof this.store.listCoordinates !== "function"
    ) {
      return [];
    }
    const { trips } = this.store.listTrips({ limit: this.maxTrips, offset: 0 });
    const rows: RecentTripRouteRow[] = [];
    for (const trip of trips) {
      const coordinates = this.store.listCoordinates(trip.id);
      if (coordinates.length === 0) continue;
      rows.push({
        tripId: trip.id,
        stages: this.store.listStages(trip.id),
        coordinates,
      });
    }
    return rows;
  }

  private planTileEntries(): PlannedTile[] {
    const planned: PlannedTile[] = [];

    // 1. Priority: actual recorded trips (full view + individual road-trip legs).
    const recentRoutes = this.loadRecentTripRoutes();
    for (const route of recentRoutes) {
      if (route.coordinates.length < 2) continue;

      const fullPlan = planWebMercatorRoute(route.coordinates, PREFETCH_VIEWPORT);
      if (fullPlan) {
        for (const tile of fullPlan.tiles) {
          planned.push({ z: tile.z, x: tile.x, y: tile.y, pinned: false });
        }
      }

      if (route.stages.length > 1) {
        for (const stage of route.stages) {
          const end = stage.endTime ?? Number.POSITIVE_INFINITY;
          const stagePoints = route.coordinates.filter(
            (pt) => pt.timestamp >= stage.startTime && pt.timestamp <= end,
          );
          if (stagePoints.length === 0) continue;
          const stagePlan = planWebMercatorRoute(route.coordinates, PREFETCH_VIEWPORT, {
            fitPoints: stagePoints,
          });
          if (stagePlan) {
            for (const tile of stagePlan.tiles) {
              planned.push({ z: tile.z, x: tile.x, y: tile.y, pinned: false });
            }
          }
        }
      }
    }

    // 2. Secondary: modest home neighbourhood pre-warm (pinned so road trips never evict home).
    const prefs = this.preferences();
    if (
      prefs.homeGeofenceLat !== null &&
      prefs.homeGeofenceLon !== null &&
      this.homeRadiusKm > 0
    ) {
      for (const tile of tilesForRadius(
        prefs.homeGeofenceLat,
        prefs.homeGeofenceLon,
        this.homeRadiusKm,
        HOME_PREWARM_ZOOMS,
      )) {
        planned.push({ ...tile, pinned: true });
      }
      if (this.homeDetailRadiusKm > 0) {
        for (const tile of tilesForRadius(
          prefs.homeGeofenceLat,
          prefs.homeGeofenceLon,
          Math.min(this.homeRadiusKm, this.homeDetailRadiusKm),
          HOME_DETAIL_PREWARM_ZOOMS,
        )) {
          planned.push({ ...tile, pinned: true });
        }
      }
    }

    return dedupePlannedTiles(planned);
  }

  private async executeSweep(signal: AbortSignal): Promise<void> {
    const tiles = this.planTileEntries();
    this.lastPlannedTiles = tiles.length;
    let fetched = 0;
    let cached = 0;
    let consecutiveFailures = 0;
    let abortedOffline = false;
    let backedOff = false;

    for (const tile of tiles) {
      if (signal.aborted) break;

      const outcome = await this.cache.warmTile(tile, { pinned: tile.pinned, signal });
      if (signal.aborted) break;

      if (outcome === "cached") {
        cached += 1;
        continue;
      }

      if (outcome === "rate_limited") {
        const cooldownMs = Math.max(RATE_LIMIT_BACKOFF_MS, this.cache.lastRetryAfterMs ?? 0);
        this.backoffUntil = this.now() + cooldownMs;
        this.backoffReason = "rate_limited";
        backedOff = true;
        this.logger.warn(
          `upstream map tile server rate-limited (HTTP 429); aborting prefetch sweep for ${Math.round(cooldownMs / 60_000)} min`,
        );
        break;
      }

      if (outcome === "blocked") {
        this.backoffUntil = this.now() + BLOCKED_BACKOFF_MS;
        this.backoffReason = "blocked";
        backedOff = true;
        this.logger.warn(
          `upstream map tile server blocked access (HTTP 403); aborting prefetch sweep for ${Math.round(BLOCKED_BACKOFF_MS / 3_600_000)} h`,
        );
        break;
      }

      if (outcome === "fetched") {
        fetched += 1;
        consecutiveFailures = 0;
        this.offline = false;
        this.backoffUntil = 0;
        this.backoffReason = null;
        if (this.delayMs > 0 && !signal.aborted) {
          await this.sleepFn(this.delayMs, signal);
        }
        continue;
      }

      if (outcome === "offline") {
        consecutiveFailures += 1;
        if (consecutiveFailures >= this.maxConsecutiveFailures) {
          abortedOffline = true;
          this.offline = true;
          break;
        }
      }

      // Always pace after any network attempt ("offline" retry or "error") to avoid 0 ms loops.
      if (this.delayMs > 0 && !signal.aborted) {
        await this.sleepFn(this.delayMs, signal);
      }
    }

    if (!abortedOffline && !backedOff && !signal.aborted) {
      this.offline = false;
    }
    this.lastFetchedTiles = fetched;
    this.lastCachedTiles = cached;
    this.lastSyncAt = this.now();

    if (fetched > 0) {
      this.logger.log(
        `map tile sync complete: +${fetched} fetched, ${cached} already cached (${tiles.length} planned)`,
      );
    }
  }
}
