/**
 * CLI tool to pre-seed or refresh the offline SQLite map tile cache
 * (`~/.config/renault-mmi/tile-cache/tiles.db`) on a PC or on the Raspberry Pi 5
 * over home Wi-Fi.
 *
 * Examples:
 *   pnpm --filter @renault-mmi/services map:prefetch -- --help
 *   pnpm --filter @renault-mmi/services map:prefetch -- --lat 44.6471 --lon 10.9252 --radius-km 10
 *   pnpm --filter @renault-mmi/services map:prefetch -- --lat 44.6471 --lon 10.9252 --radius-km 15 --detail-radius-km 4 --db ~/.config/renault-mmi/trips.db
 */

import { existsSync } from "node:fs";
import {
  planWebMercatorRoute,
  tilesForRadius,
  type TileCoord,
} from "@shared/map-tiles.js";
import { defaultTileCacheDir, defaultTripDbPath } from "../../shared/paths.js";
import { DEFAULT_TILE_UPSTREAM_URL, resolveConfig } from "../config.js";
import { TripStore } from "../store/store.js";
import { TileCache } from "./tile-cache.js";
import {
  DEFAULT_HOME_DETAIL_RADIUS_KM,
  DEFAULT_HOME_RADIUS_KM,
  DEFAULT_PREFETCH_DELAY_MS,
  HOME_DETAIL_PREWARM_ZOOMS,
  HOME_PREWARM_ZOOMS,
  PREFETCH_VIEWPORT,
  type RecentTripRouteRow,
  type TilePrefetchStore,
} from "./tile-prefetcher.js";

const OSM_MIN_DELAY_MS = 500;
const MAX_CONSECUTIVE_OFFLINE = 3;

interface CliArgs {
  help: boolean;
  lat: number;
  lon: number;
  radiusKm: number;
  detailRadiusKm: number;
  zooms: number[];
  cacheDir: string;
  upstreamUrl: string | null;
  dbPath: string | null;
  delayMs: number;
  requestedDelayMs: number;
  maxBytes: number;
  ttlMs: number;
}

interface PlannedCliTile extends TileCoord {
  pinned: boolean;
}

function isDefaultOsmUrl(url: string): boolean {
  if (url === DEFAULT_TILE_UPSTREAM_URL) return true;
  try {
    const host = new URL(url.replace(/\{[szxy]\}/g, "0")).hostname.toLowerCase();
    return host === "tile.openstreetmap.org" || host.endsWith(".tile.openstreetmap.org");
  } catch {
    return url.toLowerCase().includes("tile.openstreetmap.org");
  }
}

function printHelp(): void {
  console.log(`Usage: pnpm --filter @renault-mmi/services map:prefetch -- [options]

Pre-seeds the offline SQLite map tile cache (${defaultTileCacheDir()}/tiles.db)
with recent trip routes (including multi-leg stages) and a pinned home area.

Options:
  -h, --help                Show this help text and exit
  --lat <deg>               Home center latitude (default: 44.6471)
  --lon <deg>               Home center longitude (default: 10.9252)
  --radius-km <km>          Home area radius for base zooms (default: ${DEFAULT_HOME_RADIUS_KM}, 0 to skip)
  --detail-radius-km <km>   Inner home radius for detail zoom 14 (default: ${DEFAULT_HOME_DETAIL_RADIUS_KM}, 0 to skip)
  --zooms <z1,z2,...>       Comma-separated base zoom levels (default: ${HOME_PREWARM_ZOOMS.join(",")})
  --cache-dir <path>        Tile cache directory (default: ${defaultTileCacheDir()})
  --db <path>               Trip SQLite database path (default: ${defaultTripDbPath()})
  --url <template>          Upstream XYZ URL template (default: TRIP_MAP_TILE_URL or OSM)
  --delay-ms <ms>           Delay between upstream fetches (min ${OSM_MIN_DELAY_MS} ms on default OSM)
`);
}

function parseArgs(argv: readonly string[]): CliArgs {
  const cfg = resolveConfig();
  const help = argv.includes("--help") || argv.includes("-h");
  const map = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      map.set(key, next);
      i += 1;
    } else {
      map.set(key, "1");
    }
  }

  const num = (key: string, fallback: number): number => {
    const raw = map.get(key);
    if (raw === undefined) return fallback;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : fallback;
  };

  const zoomsRaw = map.get("zooms");
  const zooms = zoomsRaw
    ? zoomsRaw
        .split(",")
        .map((part) => Number(part.trim()))
        .filter((z) => Number.isInteger(z) && z >= 0 && z <= 18)
    : [...HOME_PREWARM_ZOOMS];

  const defaultDb = cfg.dbPath || defaultTripDbPath();
  const cacheDir = map.get("cache-dir") ?? cfg.tileCacheDir ?? defaultTileCacheDir();
  const upstreamUrl = map.get("url") ?? cfg.tileUpstreamUrl ?? null;
  const requestedDelayMs = num("delay-ms", DEFAULT_PREFETCH_DELAY_MS);
  const minDelay = upstreamUrl && isDefaultOsmUrl(upstreamUrl) ? OSM_MIN_DELAY_MS : 50;

  return {
    help,
    lat: num("lat", 44.6471),
    lon: num("lon", 10.9252),
    radiusKm: num("radius-km", DEFAULT_HOME_RADIUS_KM),
    detailRadiusKm: num("detail-radius-km", DEFAULT_HOME_DETAIL_RADIUS_KM),
    zooms,
    cacheDir,
    upstreamUrl,
    dbPath: map.get("db") ?? (existsSync(defaultDb) ? defaultDb : null),
    delayMs: Math.max(minDelay, requestedDelayMs),
    requestedDelayMs,
    maxBytes: cfg.tileCacheMaxBytes ?? 512 * 1024 * 1024,
    ttlMs: cfg.tileCacheTtlMs ?? 90 * 86_400_000,
  };
}

function dedupe(coords: readonly PlannedCliTile[]): PlannedCliTile[] {
  const byKey = new Map<string, PlannedCliTile>();
  const out: PlannedCliTile[] = [];
  for (const c of coords) {
    const key = `${c.z}/${c.x}/${c.y}`;
    const existing = byKey.get(key);
    if (existing) {
      if (c.pinned) existing.pinned = true;
      continue;
    }
    const copy: PlannedCliTile = { z: c.z, x: c.x, y: c.y, pinned: c.pinned };
    byKey.set(key, copy);
    out.push(copy);
  }
  return out;
}

function readTripRoutes(store: TilePrefetchStore, limit: number): RecentTripRouteRow[] {
  if (typeof store.listRecentTripRoutes === "function") {
    return store.listRecentTripRoutes(limit);
  }
  if (
    typeof store.listTrips !== "function" ||
    typeof store.listStages !== "function" ||
    typeof store.listCoordinates !== "function"
  ) {
    return [];
  }
  const { trips } = store.listTrips({ limit, offset: 0 });
  const rows: RecentTripRouteRow[] = [];
  for (const trip of trips) {
    const coordinates = store.listCoordinates(trip.id);
    if (coordinates.length === 0) continue;
    rows.push({
      tripId: trip.id,
      stages: store.listStages(trip.id),
      coordinates,
    });
  }
  return rows;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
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
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }
  if (!args.cacheDir) {
    console.error("Missing --cache-dir (and TRIP_TILE_CACHE_DIR could not be resolved)");
    process.exit(1);
  }
  if (!args.upstreamUrl) {
    console.error("Upstream tile URL is disabled; pass --url or set TRIP_MAP_TILE_URL");
    process.exit(1);
  }

  if (isDefaultOsmUrl(args.upstreamUrl)) {
    console.warn(
      "[map:prefetch] WARNING: prefetching against public tile.openstreetmap.org — keep radii modest to respect the OSM Tile Usage Policy (heavy bulk downloading may be rate-limited/blocked; use a custom provider or PMTiles for large regions).",
    );
    if (args.requestedDelayMs < OSM_MIN_DELAY_MS) {
      console.warn(
        `[map:prefetch] clamping --delay-ms from ${args.requestedDelayMs} ms to ${OSM_MIN_DELAY_MS} ms for default OSM politeness`,
      );
    }
  }

  const planned: PlannedCliTile[] = [];

  if (args.dbPath && existsSync(args.dbPath)) {
    const store = new TripStore(args.dbPath);
    try {
      const routes = readTripRoutes(store, 500);
      for (const route of routes) {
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
      console.log(`[map:prefetch] planned ${planned.length} trip tiles from ${args.dbPath}`);
    } finally {
      store.close();
    }
  }

  if (args.radiusKm > 0) {
    for (const tile of tilesForRadius(args.lat, args.lon, args.radiusKm, args.zooms)) {
      planned.push({ ...tile, pinned: true });
    }
  }
  if (args.detailRadiusKm > 0) {
    for (const tile of tilesForRadius(
      args.lat,
      args.lon,
      args.detailRadiusKm,
      HOME_DETAIL_PREWARM_ZOOMS,
    )) {
      planned.push({ ...tile, pinned: true });
    }
  }

  const unique = dedupe(planned);
  const cache = new TileCache({
    cacheDir: args.cacheDir,
    upstreamUrl: args.upstreamUrl,
    maxBytes: args.maxBytes,
    ttlMs: args.ttlMs,
  });

  const controller = new AbortController();
  const onSignal = (): void => {
    console.warn("\n[map:prefetch] interrupted, finishing cleanly...");
    controller.abort();
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  try {
    console.log(
      `[map:prefetch] syncing ${unique.length} tiles into ${cache.dbPath} (center ${args.lat.toFixed(4)}, ${args.lon.toFixed(4)}, r=${args.radiusKm}km, zooms=${args.zooms.join(",")}, delay=${args.delayMs}ms)`,
    );

    let cached = 0;
    let fetched = 0;
    let failed = 0;
    let consecutiveOffline = 0;

    for (let i = 0; i < unique.length; i += 1) {
      if (controller.signal.aborted) break;

      const tile = unique[i];
      const outcome = await cache.warmTile(tile, {
        pinned: tile.pinned,
        signal: controller.signal,
      });

      if (controller.signal.aborted) break;

      if (outcome === "cached") {
        cached += 1;
      } else if (outcome === "fetched") {
        fetched += 1;
        consecutiveOffline = 0;
        await sleep(args.delayMs, controller.signal);
      } else if (outcome === "rate_limited") {
        failed += 1;
        console.warn("[map:prefetch] HTTP 429 rate-limited by upstream; stopping immediately.");
        break;
      } else if (outcome === "blocked") {
        failed += 1;
        console.warn("[map:prefetch] HTTP 403 blocked by upstream; stopping immediately.");
        break;
      } else if (outcome === "offline") {
        failed += 1;
        consecutiveOffline += 1;
        if (consecutiveOffline >= MAX_CONSECUTIVE_OFFLINE) {
          console.warn(
            `[map:prefetch] ${MAX_CONSECUTIVE_OFFLINE} consecutive offline failures; stopping.`,
          );
          break;
        }
        await sleep(args.delayMs, controller.signal);
      } else {
        failed += 1;
        await sleep(args.delayMs, controller.signal);
      }

      if ((i + 1) % 50 === 0 || i + 1 === unique.length) {
        console.log(
          `[map:prefetch] ${i + 1}/${unique.length} — fetched: ${fetched}, cached: ${cached}, failed: ${failed}`,
        );
      }
    }

    const stats = await cache.stats();
    const sizeMb = (stats.totalBytes / (1024 * 1024)).toFixed(1);
    console.log(`[map:prefetch] done: ${stats.tileCount} tiles in SQLite (${sizeMb} MB)`);
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    cache.close();
  }
}

main().catch((error: unknown) => {
  console.error("[map:prefetch] fatal:", error);
  process.exit(1);
});
