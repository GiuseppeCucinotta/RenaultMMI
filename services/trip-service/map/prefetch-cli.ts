/**
 * CLI tool to pre-seed or refresh the offline OpenStreetMap dark tile cache
 * (`~/.config/renault-mmi/tile-cache`) on a PC or on the Raspberry Pi 5 over
 * home Wi-Fi.
 *
 * Examples:
 *   pnpm --filter @renault-mmi/services map:prefetch -- --lat 44.6471 --lon 10.9252 --radius-km 20
 *   pnpm --filter @renault-mmi/services map:prefetch -- --lat 44.6471 --lon 10.9252 --radius-km 15 --detail-radius-km 5 --db ~/.config/renault-mmi/trips.db
 */

import { existsSync } from "node:fs";
import {
  planWebMercatorRoute,
  tilesForRadius,
  type TileCoord,
} from "@shared/map-tiles.js";
import { resolveConfig } from "../config.js";
import { TripQueryService } from "../query.js";
import { TripStore } from "../store/store.js";
import { TileCache } from "./tile-cache.js";
import {
  DEFAULT_PREFETCH_DELAY_MS,
  HOME_DETAIL_PREWARM_ZOOMS,
  HOME_PREWARM_ZOOMS,
  PREFETCH_VIEWPORT,
} from "./tile-prefetcher.js";

interface CliArgs {
  lat: number;
  lon: number;
  radiusKm: number;
  detailRadiusKm: number;
  zooms: number[];
  cacheDir: string;
  upstreamUrl: string | null;
  dbPath: string | null;
  delayMs: number;
}

function parseArgs(argv: readonly string[]): CliArgs {
  const cfg = resolveConfig();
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

  return {
    lat: num("lat", 44.6471),
    lon: num("lon", 10.9252),
    radiusKm: num("radius-km", 20),
    detailRadiusKm: num("detail-radius-km", 5),
    zooms,
    cacheDir: map.get("cache-dir") ?? cfg.tileCacheDir ?? "",
    upstreamUrl: map.get("url") ?? cfg.tileUpstreamUrl ?? null,
    dbPath: map.get("db") ?? (existsSync(cfg.dbPath) ? cfg.dbPath : null),
    delayMs: Math.max(50, num("delay-ms", DEFAULT_PREFETCH_DELAY_MS)),
  };
}

function dedupe(coords: readonly TileCoord[]): TileCoord[] {
  const seen = new Set<string>();
  const out: TileCoord[] = [];
  for (const c of coords) {
    const key = `${c.z}/${c.x}/${c.y}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  return out;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (!args.cacheDir) {
    console.error("Missing --cache-dir (and TRIP_TILE_CACHE_DIR could not be resolved)");
    process.exit(1);
  }
  if (!args.upstreamUrl) {
    console.error("Upstream tile URL is disabled; pass --url or set TRIP_MAP_TILE_URL");
    process.exit(1);
  }

  const planned: TileCoord[] = [];

  if (args.dbPath && existsSync(args.dbPath)) {
    const store = new TripStore(args.dbPath);
    try {
      const query = new TripQueryService(store);
      const { trips } = query.listTrips({ limit: 500, offset: 0 });
      for (const trip of trips) {
        if (!trip.hasRoute) continue;
        const coords = query.tripCoordinates(trip.id);
        const plan = planWebMercatorRoute(coords.points, PREFETCH_VIEWPORT);
        if (plan) {
          for (const tile of plan.tiles) planned.push({ z: tile.z, x: tile.x, y: tile.y });
        }
      }
      console.log(`[map:prefetch] planned ${planned.length} trip tiles from ${args.dbPath}`);
    } finally {
      store.close();
    }
  }

  if (args.radiusKm > 0) {
    planned.push(...tilesForRadius(args.lat, args.lon, args.radiusKm, args.zooms));
  }
  if (args.detailRadiusKm > 0) {
    planned.push(
      ...tilesForRadius(args.lat, args.lon, args.detailRadiusKm, HOME_DETAIL_PREWARM_ZOOMS),
    );
  }

  const unique = dedupe(planned);
  const cache = new TileCache({
    cacheDir: args.cacheDir,
    upstreamUrl: args.upstreamUrl,
  });

  console.log(
    `[map:prefetch] syncing ${unique.length} tiles into ${args.cacheDir} (center ${args.lat.toFixed(4)}, ${args.lon.toFixed(4)}, r=${args.radiusKm}km, zooms=${args.zooms.join(",")})`,
  );

  let cached = 0;
  let fetched = 0;
  let failed = 0;

  for (let i = 0; i < unique.length; i += 1) {
    const outcome = await cache.warmTile(unique[i]);
    if (outcome === "cached") {
      cached += 1;
    } else if (outcome === "fetched") {
      fetched += 1;
      await new Promise((resolve) => setTimeout(resolve, args.delayMs));
    } else {
      failed += 1;
    }

    if ((i + 1) % 50 === 0 || i + 1 === unique.length) {
      console.log(
        `[map:prefetch] ${i + 1}/${unique.length} — fetched: ${fetched}, cached: ${cached}, failed: ${failed}`,
      );
    }
  }

  const stats = await cache.stats();
  const sizeMb = (stats.totalBytes / (1024 * 1024)).toFixed(1);
  console.log(`[map:prefetch] done: ${stats.tileCount} tiles on disk (${sizeMb} MB)`);
}

main().catch((error: unknown) => {
  console.error("[map:prefetch] fatal:", error);
  process.exit(1);
});
