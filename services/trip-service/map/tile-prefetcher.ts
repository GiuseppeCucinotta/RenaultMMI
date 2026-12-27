/**
 * Background map tile prefetcher for a mostly-offline Raspberry Pi 5.
 *
 * Whenever the Pi connects to any network (home Wi-Fi, phone hotspot, etc.),
 * this worker gently fills missing map tiles in `TileCache`:
 *  1. **Recorded trips first:** computes the exact XYZ tiles `RouteMap` needs
 *     (via the shared `@shared/map-tiles.js` Web Mercator planner) for recent
 *     trips — both the full trip view and individual road-trip stages.
 *  2. **Home neighbourhood pre-warm:** when a Home Geofence is configured,
 *     pre-warms zoom 10–14 within `homeRadiusKm` (default 15 km) plus zoom 15
 *     within `homeDetailRadiusKm` (default 4 km).
 *
 * Offline-friendly by design:
 *  - Skips cached tiles at 0 ms delay.
 *  - Polite pacing (`delayMs`, default 350 ms ≈ ~3 req/s) between upstream hits.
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
import type { TripStore } from "../store/store.js";
import type { TripPreferences } from "../types.js";
import type { TileCache } from "./tile-cache.js";

/** Matches `TRIP_MAP_VIEWPORT` in `frontend/src/constants/trip.ts`. */
export const PREFETCH_VIEWPORT: MapViewportBox = { width: 760, height: 300, padding: 24 };
export const HOME_PREWARM_ZOOMS = [10, 11, 12, 13] as const;
export const HOME_DETAIL_PREWARM_ZOOMS = [14] as const;
export const DEFAULT_HOME_DETAIL_RADIUS_KM = 4;
export const DEFAULT_PREFETCH_DELAY_MS = 500;
export const DEFAULT_INITIAL_DELAY_MS = 5000;
export const DEFAULT_MAX_TRIPS = 50;
export const DEFAULT_MAX_CONSECUTIVE_FAILURES = 2;

export interface TilePrefetcherStatus {
  enabled: boolean;
  running: boolean;
  offline: boolean;
  lastSyncAt: number | null;
  lastFetchedTiles: number;
  lastCachedTiles: number;
  lastPlannedTiles: number;
}

export interface TilePrefetcherOptions {
  cache: TileCache;
  store: TripStore;
  query: TripQueryService;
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

function dedupeTiles(tiles: readonly TileCoord[]): TileCoord[] {
  const seen = new Set<string>();
  const out: TileCoord[] = [];
  for (const tile of tiles) {
    const key = `${tile.z}/${tile.x}/${tile.y}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tile);
  }
  return out;
}

export class TilePrefetcher {
  private readonly cache: TileCache;
  private readonly store: TripStore;
  private readonly query: TripQueryService;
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
    this.query = options.query;
    this.preferences = options.preferences;
    this.enabled = options.enabled && options.cache.hasUpstream;
    this.intervalMs = options.intervalMs ?? 15 * 60_000;
    this.initialDelayMs = options.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS;
    this.delayMs = options.delayMs ?? DEFAULT_PREFETCH_DELAY_MS;
    this.homeRadiusKm = options.homeRadiusKm ?? 15;
    this.homeDetailRadiusKm = options.homeDetailRadiusKm ?? DEFAULT_HOME_DETAIL_RADIUS_KM;
    this.maxTrips = options.maxTrips ?? DEFAULT_MAX_TRIPS;
    this.maxConsecutiveFailures =
      options.maxConsecutiveFailures ?? DEFAULT_MAX_CONSECUTIVE_FAILURES;
    this.now = options.now ?? Date.now;
    this.sleepFn = options.sleep ?? defaultSleep;
    this.logger = options.logger ?? createLogger("trip-prefetch");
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
    const planned: TileCoord[] = [];

    // 1. Priority: actual recorded trips (full view + individual road-trip legs).
    const { trips } = this.query.listTrips({ limit: this.maxTrips, offset: 0 });
    for (const trip of trips) {
      if (!trip.hasRoute) continue;
      const coords = this.query.tripCoordinates(trip.id);
      if (coords.points.length === 0) continue;

      const fullPlan = planWebMercatorRoute(coords.points, PREFETCH_VIEWPORT);
      if (fullPlan) {
        for (const tile of fullPlan.tiles) {
          planned.push({ z: tile.z, x: tile.x, y: tile.y });
        }
      }

      if (trip.legs > 1) {
        const stages = this.store.listStages(trip.id);
        for (const stage of stages) {
          const end = stage.endTime ?? Number.POSITIVE_INFINITY;
          const stagePoints = coords.points.filter(
            (pt) => pt.timestamp >= stage.startTime && pt.timestamp <= end,
          );
          if (stagePoints.length === 0) continue;
          const stagePlan = planWebMercatorRoute(coords.points, PREFETCH_VIEWPORT, {
            fitPoints: stagePoints,
          });
          if (stagePlan) {
            for (const tile of stagePlan.tiles) {
              planned.push({ z: tile.z, x: tile.x, y: tile.y });
            }
          }
        }
      }
    }

    // 2. Secondary: modest home neighbourhood pre-warm for daily offline driving.
    const prefs = this.preferences();
    if (
      prefs.homeGeofenceLat !== null &&
      prefs.homeGeofenceLon !== null &&
      this.homeRadiusKm > 0
    ) {
      planned.push(
        ...tilesForRadius(
          prefs.homeGeofenceLat,
          prefs.homeGeofenceLon,
          this.homeRadiusKm,
          HOME_PREWARM_ZOOMS,
        ),
      );
      if (this.homeDetailRadiusKm > 0) {
        planned.push(
          ...tilesForRadius(
            prefs.homeGeofenceLat,
            prefs.homeGeofenceLon,
            Math.min(this.homeRadiusKm, this.homeDetailRadiusKm),
            HOME_DETAIL_PREWARM_ZOOMS,
          ),
        );
      }
    }

    return dedupeTiles(planned);
  }

  /** Runs one prefetch sweep (coalesced if one is already running). */
  runOnce(): Promise<TilePrefetcherStatus> {
    if (!this.cache.hasUpstream) return Promise.resolve(this.status());
    if (this.currentSweep) return this.currentSweep;

    const controller = new AbortController();
    this.abortController = controller;
    this.running = true;

    const sweep = this.executeSweep(controller.signal)
      .catch((error) => {
        this.logger.warn(`tile prefetch sweep failed: ${errorMessage(error)}`);
      })
      .finally(() => {
        this.running = false;
        if (this.abortController === controller) this.abortController = null;
        this.currentSweep = null;
      })
      .then(() => this.status());

    this.currentSweep = sweep;
    return sweep;
  }

  status(): TilePrefetcherStatus {
    return {
      enabled: this.enabled,
      running: this.running,
      offline: this.offline,
      lastSyncAt: this.lastSyncAt,
      lastFetchedTiles: this.lastFetchedTiles,
      lastCachedTiles: this.lastCachedTiles,
      lastPlannedTiles: this.lastPlannedTiles,
    };
  }

  /* ------------------------------- internals ----------------------------- */

  private async executeSweep(signal: AbortSignal): Promise<void> {
    const tiles = this.planTiles();
    this.lastPlannedTiles = tiles.length;
    let fetched = 0;
    let cached = 0;
    let consecutiveFailures = 0;
    let abortedOffline = false;

    for (const tile of tiles) {
      if (signal.aborted) break;

      const outcome = await this.cache.warmTile(tile);
      if (outcome === "cached") {
        cached += 1;
        continue;
      }

      if (outcome === "fetched") {
        fetched += 1;
        consecutiveFailures = 0;
        this.offline = false;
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
    }

    if (!abortedOffline && !signal.aborted) {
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
