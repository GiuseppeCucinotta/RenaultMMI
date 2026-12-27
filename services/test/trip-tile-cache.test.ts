/**
 * Tests for the persistent OSM dark tile cache, background offline-first
 * prefetcher, and `/api/map/*` HTTP routes in `trip-service`.
 */

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createSilentLogger } from "../shared/logger.js";
import type { TripConfig } from "../trip-service/config.js";
import {
  TileCache,
  validateTileCoords,
  type TileFetcher,
} from "../trip-service/map/tile-cache.js";
import { TilePrefetcher } from "../trip-service/map/tile-prefetcher.js";
import {
  ManualLocationSource,
  ManualTelemetrySource,
  StaticSettingsProvider,
} from "../trip-service/ports.js";
import { TripQueryService } from "../trip-service/query.js";
import { TripService } from "../trip-service/service.js";
import { TripStore } from "../trip-service/store/store.js";
import { DEFAULT_PREFERENCES } from "../trip-service/types.js";
import { apiGet, apiPost } from "./support.js";

/** Minimal valid PNG signature + header bytes for tests. */
const FAKE_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

async function withTempDir<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "renault-mmi-tiles-"));
  try {
    return await run(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

function testConfig(overrides: Partial<TripConfig> = {}): TripConfig {
  return {
    port: 0,
    dbPath: ":memory:",
    simulate: false,
    devMode: false,
    defaultFuelPrice: 1.85,
    currency: "EUR",
    movementEpsilonKmh: 2,
    maxOdometerJumpKm: 500,
    refuelDeltaLiters: 2,
    flushIntervalMs: 1000,
    ...overrides,
  };
}

/* ----------------------------- coord validation ---------------------------- */

test("validateTileCoords accepts valid XYZ coordinates and rejects out-of-range or malformed ones", () => {
  assert.equal(validateTileCoords(0, 0, 0), true);
  assert.equal(validateTileCoords(14, 8689, 5893), true);
  assert.equal(validateTileCoords(18, 262143, 262143), true);

  assert.equal(validateTileCoords(-1, 0, 0), false);
  assert.equal(validateTileCoords(19, 0, 0), false);
  assert.equal(validateTileCoords(0, 1, 0), false);
  assert.equal(validateTileCoords(2, 4, 1), false);
  assert.equal(validateTileCoords(2, -1, 1), false);
  assert.equal(validateTileCoords(2.5, 1, 1), false);
  assert.equal(validateTileCoords(Number.NaN, 0, 0), false);
});

/* ------------------------------ TileCache core ----------------------------- */

test("TileCache fetches upstream once with User-Agent, caches atomically, and serves stale while offline", async () => {
  await withTempDir(async (cacheDir) => {
    let clock = Date.now();
    let online = true;
    const requestedUrls: string[] = [];
    const userAgents: string[] = [];

    const fetcher: TileFetcher = async (url, opts) => {
      requestedUrls.push(url);
      userAgents.push(opts.userAgent);
      if (!online) throw new Error("ENETUNREACH");
      return {
        ok: true,
        status: 200,
        contentType: "image/png",
        body: FAKE_PNG,
      };
    };

    const cache = new TileCache({
      cacheDir,
      upstreamUrl: "https://tiles.example.test/{z}/{x}/{y}.png",
      ttlMs: 10_000,
      fetcher,
      now: () => clock,
      logger: createSilentLogger(),
    });

    // 1. Concurrent miss -> deduplicated into a single upstream fetch
    const [first, second] = await Promise.all([
      cache.getTile(12, 2172, 1473),
      cache.getTile(12, 2172, 1473),
    ]);
    assert.ok(first);
    assert.ok(second);
    assert.equal(first.cacheStatus, "miss");
    assert.equal(requestedUrls.length, 1);
    assert.equal(requestedUrls[0], "https://tiles.example.test/12/2172/1473.png");
    assert.match(userAgents[0], /RenaultMMI/);

    // 2. Subsequent read within TTL -> local disk hit (0 upstream calls)
    const hit = await cache.getTile(12, 2172, 1473);
    assert.ok(hit);
    assert.equal(hit.cacheStatus, "hit");
    assert.deepEqual(hit.data, FAKE_PNG);
    assert.equal(requestedUrls.length, 1);

    // 3. Advance past TTL while OFFLINE -> still serves stale tile!
    clock += 60_000;
    online = false;
    const stale = await cache.getTile(12, 2172, 1473);
    assert.ok(stale);
    assert.equal(stale.cacheStatus, "stale");
    assert.deepEqual(stale.data, FAKE_PNG);

    // 4. Offline on an uncached tile -> null
    const missing = await cache.getTile(12, 2173, 1473);
    assert.equal(missing, null);
  });
});

test("TileCache evicts oldest tiles when cache exceeds maxBytes", async () => {
  await withTempDir(async (cacheDir) => {
    const payload = Buffer.alloc(1024, 0x42);
    const fetcher: TileFetcher = async () => ({
      ok: true,
      status: 200,
      contentType: "image/png",
      body: payload,
    });

    const cache = new TileCache({
      cacheDir,
      upstreamUrl: "https://tiles.example.test/{z}/{x}/{y}.png",
      maxBytes: 2500, // fits ~2 tiles, 3rd triggers eviction down to <= 2250 B
      fetcher,
      logger: createSilentLogger(),
    });

    await cache.warmTile({ z: 10, x: 1, y: 1 });
    await cache.warmTile({ z: 10, x: 2, y: 1 });
    await cache.warmTile({ z: 10, x: 3, y: 1 });

    // Force distinct mtimes so tile 1 is strictly oldest
    const nowSec = Date.now() / 1000;
    await fs.utimes(cache.tilePath(10, 1, 1), nowSec - 300, nowSec - 300);
    await fs.utimes(cache.tilePath(10, 2, 1), nowSec - 100, nowSec - 100);
    await fs.utimes(cache.tilePath(10, 3, 1), nowSec, nowSec);

    const removed = await cache.evictIfNeeded();
    assert.equal(removed, 1);
    const stats = await cache.stats();
    assert.equal(stats.tileCount, 2);
    assert.equal(stats.totalBytes, 2048);
  });
});

/* ------------------------------ TilePrefetcher ----------------------------- */

test("TilePrefetcher syncs trip tiles, fails fast offline, and resumes when online", async () => {
  await withTempDir(async (cacheDir) => {
    const store = new TripStore(":memory:");
    const query = new TripQueryService(store);

    // Seed one trip with coordinates in Modena
    const tripId = store.openTrip(1_750_000_000_000, 10_000);
    const stageId = store.openStage(tripId, 1_750_000_000_000, 10_000);
    store.appendCoordinates(stageId, [
      { timestamp: 1_750_000_000_000, lat: 44.6471, lon: 10.9252, speedKmh: 40, consumptionLPer100km: 6 },
      { timestamp: 1_750_000_060_000, lat: 44.6520, lon: 10.9320, speedKmh: 55, consumptionLPer100km: 5.5 },
    ]);
    store.finishStage(stageId, {
      startTime: 1_750_000_000_000,
      endTime: 1_750_000_060_000,
      startLat: 44.6471,
      startLon: 10.9252,
      endLat: 44.6520,
      endLon: 10.9320,
      distanceKm: 1.2,
      fuelLiters: 0.08,
      avgConsumptionLPer100km: 6.6,
      idleSeconds: 0,
      movingSeconds: 60,
      maxSpeedKmh: 55,
      avgSpeedKmh: 48,
      startOdometerKm: 10_000,
      endOdometerKm: 10_001.2,
      status: "completed",
    });
    store.finishTrip(tripId, 1_750_000_060_000, 10_001.2);

    let online = false;
    let fetchCalls = 0;
    const cache = new TileCache({
      cacheDir,
      upstreamUrl: "https://tiles.example.test/{z}/{x}/{y}.png",
      fetcher: async () => {
        fetchCalls += 1;
        if (!online) throw new Error("offline");
        return { ok: true, status: 200, contentType: "image/png", body: FAKE_PNG };
      },
      logger: createSilentLogger(),
    });

    const prefetcher = new TilePrefetcher({
      cache,
      store,
      query,
      preferences: () => ({ ...DEFAULT_PREFERENCES, homeGeofenceLat: null, homeGeofenceLon: null }),
      enabled: true,
      delayMs: 0,
      homeRadiusKm: 0,
      maxConsecutiveFailures: 2,
      sleep: async () => {},
      logger: createSilentLogger(),
    });

    try {
      const planned = prefetcher.planTiles();
      assert.ok(planned.length >= 2, `expected planned trip tiles, got ${planned.length}`);

      // 1. Offline sweep -> fails fast after 2 attempts
      const offlineStatus = await prefetcher.runOnce();
      assert.equal(offlineStatus.offline, true);
      assert.equal(offlineStatus.lastFetchedTiles, 0);
      assert.equal(fetchCalls, 2);

      // 2. Network returns -> fetches all planned tiles
      online = true;
      fetchCalls = 0;
      const onlineStatus = await prefetcher.runOnce();
      assert.equal(onlineStatus.offline, false);
      assert.equal(onlineStatus.lastFetchedTiles, planned.length);
      assert.equal(fetchCalls, planned.length);

      // 3. Second sweep -> 100% cache hit, 0 network fetches
      fetchCalls = 0;
      const cachedStatus = await prefetcher.runOnce();
      assert.equal(cachedStatus.lastFetchedTiles, 0);
      assert.equal(cachedStatus.lastCachedTiles, planned.length);
      assert.equal(fetchCalls, 0);
    } finally {
      prefetcher.stop();
      store.close();
    }
  });
});

/* ------------------------------ HTTP routes -------------------------------- */

test("TripService exposes /api/map/tiles/:z/:x/:y, /api/map/status, and /api/map/prefetch", async () => {
  await withTempDir(async (cacheDir) => {
    const store = new TripStore(":memory:");
    const query = new TripQueryService(store);
    let online = true;

    const cache = new TileCache({
      cacheDir,
      upstreamUrl: "https://tiles.example.test/{z}/{x}/{y}.png",
      fetcher: async () => {
        if (!online) throw new Error("offline");
        return { ok: true, status: 200, contentType: "image/png", body: FAKE_PNG };
      },
      logger: createSilentLogger(),
    });
    const prefetcher = new TilePrefetcher({
      cache,
      store,
      query,
      preferences: () => ({ ...DEFAULT_PREFERENCES, homeGeofenceLat: null, homeGeofenceLon: null }),
      enabled: true,
      delayMs: 0,
      homeRadiusKm: 0,
      sleep: async () => {},
      logger: createSilentLogger(),
    });

    const service = new TripService(testConfig(), {
      store,
      preferences: new StaticSettingsProvider(DEFAULT_PREFERENCES),
      telemetry: new ManualTelemetrySource(),
      location: new ManualLocationSource(),
      tileCache: cache,
      tilePrefetcher: prefetcher,
      installProcessHandlers: false,
      logger: createSilentLogger(),
    });

    await service.start();
    const baseUrl = `http://127.0.0.1:${service.port}`;

    try {
      // Valid tile miss -> 200 PNG
      const res1 = await fetch(`${baseUrl}/api/map/tiles/14/8689/5893`);
      assert.equal(res1.status, 200);
      assert.equal(res1.headers.get("content-type"), "image/png");
      assert.equal(res1.headers.get("x-tile-cache"), "miss");
      const bytes1 = Buffer.from(await res1.arrayBuffer());
      assert.deepEqual(bytes1, FAKE_PNG);

      // Same tile with .png suffix -> disk hit even when offline
      online = false;
      const res2 = await fetch(`${baseUrl}/api/map/tiles/14/8689/5893.png`);
      assert.equal(res2.status, 200);
      assert.equal(res2.headers.get("x-tile-cache"), "hit");

      // Uncached tile while offline -> 502
      const res3 = await fetch(`${baseUrl}/api/map/tiles/14/8690/5893`);
      assert.equal(res3.status, 502);

      // Invalid coords -> 400
      const res4 = await fetch(`${baseUrl}/api/map/tiles/99/0/0`);
      assert.equal(res4.status, 400);

      // Status endpoint
      const status = await apiGet<{
        cache: { tileCount: number };
        prefetch: { enabled: boolean };
      }>(`${baseUrl}/api/map/status`);
      assert.equal(status.status, 200);
      assert.equal(status.body.cache.tileCount, 1);
      assert.equal(status.body.prefetch.enabled, true);

      // Manual prefetch trigger
      const pref = await apiPost(`${baseUrl}/api/map/prefetch?wait=1`, {});
      assert.equal(pref.status, 200);
    } finally {
      await service.stop();
      store.close();
    }
  });
});
