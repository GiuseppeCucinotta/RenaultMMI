/**
 * Tests for the persistent SQLite map tile cache, background offline-first
 * prefetcher, hardened upstream fetcher, and `/api/map/*` HTTP routes in
 * `trip-service`.
 */

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createSilentLogger } from "../shared/logger.js";
import type { TripConfig } from "../trip-service/config.js";
import {
  ACCESS_TOUCH_INTERVAL_MS,
  MAX_TILE_BYTES,
  TileCache,
  defaultTileFetcher,
  validateTileCoords,
  type TileFetchOptions,
  type TileFetcher,
  type UpstreamTileResponse,
} from "../trip-service/map/tile-cache.js";
import {
  BLOCKED_BACKOFF_MS,
  RATE_LIMIT_BACKOFF_MS,
  TilePrefetcher,
  type RecentTripRouteRow,
} from "../trip-service/map/tile-prefetcher.js";
import {
  ManualLocationSource,
  ManualTelemetrySource,
  StaticSettingsProvider,
} from "../trip-service/ports.js";
import { TripService } from "../trip-service/service.js";
import { TripStore } from "../trip-service/store/store.js";
import { DEFAULT_PREFERENCES } from "../trip-service/types.js";
import { apiGet, apiPost } from "./support.js";

/** Minimal valid PNG signature + header bytes for tests. */
const FAKE_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

/** Minimal valid JPEG magic header bytes. */
const FAKE_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);

/** Minimal valid WebP (`RIFF....WEBP`) magic header bytes. */
const FAKE_WEBP = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
]);

function makeFakePng(sizeBytes: number, fill = 0x42): Buffer {
  const buf = Buffer.alloc(Math.max(FAKE_PNG.byteLength, sizeBytes), fill);
  FAKE_PNG.copy(buf, 0);
  return buf;
}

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

test("TileCache fetches once with User-Agent, caches in SQLite, serves stale offline, and opens offline circuit breaker", async () => {
  await withTempDir(async (cacheDir) => {
    let clock = 1_750_000_000_000;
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
      offlineCooldownMs: 30_000,
      fetcher,
      now: () => clock,
      logger: createSilentLogger(),
    });

    try {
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
      assert.match(cache.activeNamespace, /^custom-/);

      // SQLite DB file exists on disk (not loose PNG folders)
      const dbStat = await fs.stat(path.join(cacheDir, "tiles.db"));
      assert.ok(dbStat.isFile());

      // 2. Subsequent read within TTL -> local SQLite hit (0 upstream calls)
      const hit = await cache.getTile(12, 2172, 1473);
      assert.ok(hit);
      assert.equal(hit.cacheStatus, "hit");
      assert.equal(hit.contentType, "image/png");
      assert.deepEqual(hit.data, FAKE_PNG);
      assert.equal(requestedUrls.length, 1);

      // 3. Advance past TTL while OFFLINE -> serves stale immediately & triggers background probe that trips 30s cooldown
      clock += 60_000;
      online = false;
      const stale = await cache.getTile(12, 2172, 1473);
      assert.ok(stale);
      assert.equal(stale.cacheStatus, "stale");
      assert.deepEqual(stale.data, FAKE_PNG);
      await cache.waitForIdle();
      assert.equal(requestedUrls.length, 2);

      // 4. Within 30s offline cooldown -> stale read skips background refresh & cold miss returns null with 0 upstream calls
      const stale2 = await cache.getTile(12, 2172, 1473);
      assert.ok(stale2);
      assert.equal(stale2.cacheStatus, "stale");
      const missing = await cache.getTile(12, 2173, 1473);
      assert.equal(missing, null);
      await cache.waitForIdle();
      assert.equal(requestedUrls.length, 2);

      // 5. After 30s cooldown passes and network returns -> cold miss fetches again
      clock += 31_000;
      online = true;
      const recovered = await cache.getTile(12, 2173, 1473);
      assert.ok(recovered);
      assert.equal(recovered.cacheStatus, "miss");
      assert.equal(requestedUrls.length, 3);
    } finally {
      cache.close();
    }
  });
});

test("TileCache true LRU eviction protects pinned home tiles and refreshes last_accessed_at hourly", async () => {
  await withTempDir(async (cacheDir) => {
    let clock = 1_750_000_000_000;
    const payload = makeFakePng(1024);
    const cache = new TileCache({
      cacheDir,
      upstreamUrl: "https://tiles.example.test/{z}/{x}/{y}.png",
      maxBytes: 3200, // fits 3 tiles (3072 B), 4th tile (4096 B) triggers deterministic eviction to <= 2880 B (2 tiles)
      ttlMs: 100 * 3_600_000,
      fetcher: async () => ({
        ok: true,
        status: 200,
        contentType: "image/png",
        body: payload,
      }),
      now: () => clock,
      logger: createSilentLogger(),
    });

    try {
      // Tile 1: pinned home tile (oldest!)
      await cache.warmTile({ z: 10, x: 1, y: 1 }, { pinned: true });
      clock += 10_000;
      // Tile 2: unpinned road-trip tile A
      await cache.warmTile({ z: 10, x: 2, y: 1 });
      clock += 10_000;
      // Tile 3: unpinned road-trip tile B (newer than A)
      await cache.warmTile({ z: 10, x: 3, y: 1 });

      // Advance > 1 hour and read tile 2 -> bumps tile 2's last_accessed_at above tile 3!
      clock += ACCESS_TOUCH_INTERVAL_MS + 1_000;
      const hitA = await cache.getTile(10, 2, 1);
      assert.ok(hitA);
      assert.equal(hitA.cacheStatus, "hit");

      // Tile 4 triggers deterministic eviction down to <= 2880 B (keeps 2 tiles):
      // Unpinned tile 3 (oldest accessed) and tile 2 should be evicted before pinned tile 1!
      clock += 10_000;
      await cache.warmTile({ z: 10, x: 4, y: 1 });

      const stats = await cache.stats();
      assert.equal(stats.tileCount, 2);
      assert.equal(stats.totalBytes, 2048);
      // Pinned home tile 1 MUST survive even though it was the oldest tile in the DB!
      assert.equal(await cache.hasFreshTile(10, 1, 1), true);
      // Newest tile 4 survives; unpinned tiles 3 (oldest LRU) and 2 were evicted before tile 1.
      assert.equal(await cache.hasFreshTile(10, 4, 1), true);
      assert.equal(await cache.hasFreshTile(10, 3, 1), false);
    } finally {
      cache.close();
    }
  });
});

test("TileCache evicts oldest-accessed unpinned tile when LRU touch keeps an older tile hot", async () => {
  await withTempDir(async (cacheDir) => {
    let clock = 1_750_000_000_000;
    const payload = makeFakePng(1024);
    const cache = new TileCache({
      cacheDir,
      upstreamUrl: "https://tiles.example.test/{z}/{x}/{y}.png",
      maxBytes: 2500, // fits 2 tiles (2048 B), 3rd triggers eviction to <= 2250 B (2 tiles)
      ttlMs: 100 * 3_600_000,
      fetcher: async () => ({
        ok: true,
        status: 200,
        contentType: "image/png",
        body: payload,
      }),
      now: () => clock,
      logger: createSilentLogger(),
    });

    try {
      await cache.warmTile({ z: 10, x: 1, y: 1 });
      clock += 10_000;
      await cache.warmTile({ z: 10, x: 2, y: 1 });

      // Advance > 1 hour and access tile 1 so tile 2 becomes least-recently-used.
      clock += ACCESS_TOUCH_INTERVAL_MS + 5_000;
      assert.equal((await cache.getTile(10, 1, 1))?.cacheStatus, "hit");

      clock += 1_000;
      await cache.warmTile({ z: 10, x: 3, y: 1 });

      assert.equal(await cache.hasFreshTile(10, 1, 1), true);
      assert.equal(await cache.hasFreshTile(10, 2, 1), false);
      assert.equal(await cache.hasFreshTile(10, 3, 1), true);
    } finally {
      cache.close();
    }
  });
});

/* ------------------------- Security & MIME hardening ----------------------- */

test("TileCache rejects image/svg+xml, spoofed magic bytes, and oversized payloads, and preserves WebP/JPEG content types", async () => {
  await withTempDir(async (cacheDir) => {
    const responses = new Map<string, UpstreamTileResponse>([
      [
        "https://tiles.example.test/10/0/0.png",
        {
          ok: true,
          status: 200,
          contentType: "image/svg+xml",
          body: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>"),
        },
      ],
      [
        "https://tiles.example.test/10/1/0.png",
        {
          ok: true,
          status: 200,
          contentType: "image/png",
          body: Buffer.from("<html>not a png</html>"),
        },
      ],
      [
        "https://tiles.example.test/10/2/0.png",
        {
          ok: true,
          status: 200,
          contentType: "image/png",
          body: makeFakePng(MAX_TILE_BYTES + 1),
        },
      ],
      [
        "https://tiles.example.test/10/3/0.png",
        {
          ok: true,
          status: 200,
          contentType: "image/webp; charset=binary",
          body: FAKE_WEBP,
        },
      ],
      [
        "https://tiles.example.test/10/4/0.png",
        {
          ok: true,
          status: 200,
          contentType: "image/jpeg",
          body: FAKE_JPEG,
        },
      ],
    ]);

    const cache = new TileCache({
      cacheDir,
      upstreamUrl: "https://tiles.example.test/{z}/{x}/{y}.png",
      fetcher: async (url) => {
        const res = responses.get(url);
        assert.ok(res, `unexpected URL: ${url}`);
        return res;
      },
      logger: createSilentLogger(),
    });

    try {
      // Reject SVG, spoofed PNG, and > 512 KB payload
      assert.equal(await cache.warmTile({ z: 10, x: 0, y: 0 }), "error");
      assert.equal(await cache.getTile(10, 0, 0), null);
      assert.equal(await cache.warmTile({ z: 10, x: 1, y: 0 }), "error");
      assert.equal(await cache.warmTile({ z: 10, x: 2, y: 0 }), "error");

      // Accept valid WebP and JPEG and return actual stored Content-Type on hits
      assert.equal(await cache.warmTile({ z: 10, x: 3, y: 0 }), "fetched");
      const webpHit = await cache.getTile(10, 3, 0);
      assert.ok(webpHit);
      assert.equal(webpHit.cacheStatus, "hit");
      assert.equal(webpHit.contentType, "image/webp");
      assert.deepEqual(webpHit.data, FAKE_WEBP);

      assert.equal(await cache.warmTile({ z: 10, x: 4, y: 0 }), "fetched");
      const jpegHit = await cache.getTile(10, 4, 0);
      assert.ok(jpegHit);
      assert.equal(jpegHit.cacheStatus, "hit");
      assert.equal(jpegHit.contentType, "image/jpeg");
      assert.deepEqual(jpegHit.data, FAKE_JPEG);

      assert.equal((await cache.stats()).tileCount, 2);
    } finally {
      cache.close();
    }
  });
});

test("defaultTileFetcher aborts oversized Content-Length and chunked streams (> 512 KB) without buffering", async () => {
  const server = http.createServer((req, res) => {
    if (req.url === "/huge-header") {
      res.writeHead(200, {
        "Content-Type": "image/png",
        "Content-Length": String(MAX_TILE_BYTES + 1024),
      });
      res.end(makeFakePng(MAX_TILE_BYTES + 1024));
      return;
    }
    if (req.url === "/huge-chunked") {
      res.writeHead(200, { "Content-Type": "image/png" });
      const chunk = makeFakePng(64 * 1024);
      // 10 * 64 KB = 640 KB > 512 KB, sent chunked (no Content-Length)
      for (let i = 0; i < 10; i += 1) {
        res.write(chunk);
      }
      res.end();
      return;
    }
    if (req.url === "/rate-limited") {
      res.writeHead(429, { "Content-Type": "text/plain", "Retry-After": "120" });
      res.end("slow down");
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const headerReject = await defaultTileFetcher(`${baseUrl}/huge-header`, {
      userAgent: "TestAgent",
      timeoutMs: 2000,
    });
    assert.equal(headerReject.ok, false);
    assert.equal(headerReject.status, 413);
    assert.equal(headerReject.body.byteLength, 0);

    const streamReject = await defaultTileFetcher(`${baseUrl}/huge-chunked`, {
      userAgent: "TestAgent",
      timeoutMs: 2000,
    });
    assert.equal(streamReject.ok, false);
    assert.equal(streamReject.status, 413);
    assert.equal(streamReject.body.byteLength, 0);

    const rateLimited = await defaultTileFetcher(`${baseUrl}/rate-limited`, {
      userAgent: "TestAgent",
      timeoutMs: 2000,
    });
    assert.equal(rateLimited.ok, false);
    assert.equal(rateLimited.status, 429);
    assert.equal(rateLimited.retryAfterMs, 120_000);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

/* ------------------- Stale-While-Revalidate & 304 Refresh ------------------ */

test("TileCache serves stale tiles non-blocking and refreshes via 304 Not Modified in background", async () => {
  await withTempDir(async (cacheDir) => {
    let clock = 1_750_000_000_000;
    const receivedOpts: TileFetchOptions[] = [];
    let releaseDeferred: ((res: UpstreamTileResponse) => void) | null = null;
    let callCount = 0;

    const fetcher: TileFetcher = async (_url, opts) => {
      callCount += 1;
      receivedOpts.push(opts);
      if (callCount === 1) {
        return {
          ok: true,
          status: 200,
          contentType: "image/png",
          body: FAKE_PNG,
          etag: '"tile-v1"',
          lastModified: "Mon, 01 Jan 2026 00:00:00 GMT",
        };
      }
      return new Promise<UpstreamTileResponse>((resolve) => {
        releaseDeferred = resolve;
      });
    };

    const cache = new TileCache({
      cacheDir,
      upstreamUrl: "https://tiles.example.test/{z}/{x}/{y}.png",
      ttlMs: 10_000,
      fetcher,
      now: () => clock,
      logger: createSilentLogger(),
    });

    try {
      // Seed initial tile with ETag + Last-Modified
      const initial = await cache.getTile(12, 100, 200);
      assert.ok(initial);
      assert.equal(initial.cacheStatus, "miss");

      // Advance past TTL -> getTile MUST return stale immediately BEFORE fetcher resolves!
      clock += 20_000;
      const stale = await cache.getTile(12, 100, 200);
      assert.ok(stale);
      assert.equal(stale.cacheStatus, "stale");
      assert.deepEqual(stale.data, FAKE_PNG);
      assert.ok(releaseDeferred !== null, "background SWR fetch should be in flight");
      assert.equal(receivedOpts[1]?.etag, '"tile-v1"');
      assert.equal(receivedOpts[1]?.lastModified, "Mon, 01 Jan 2026 00:00:00 GMT");

      // Complete background refresh with 304 Not Modified
      const resolveFetch = releaseDeferred as (res: UpstreamTileResponse) => void;
      resolveFetch({
        ok: true,
        status: 304,
        contentType: "",
        body: new Uint8Array(0),
        etag: '"tile-v1"',
      });
      await cache.waitForIdle();

      // Next read is now a fresh cache hit with 0 additional fetches and original bytes intact!
      const freshAgain = await cache.getTile(12, 100, 200);
      assert.ok(freshAgain);
      assert.equal(freshAgain.cacheStatus, "hit");
      assert.deepEqual(freshAgain.data, FAKE_PNG);
      assert.equal(callCount, 2);
    } finally {
      cache.close();
    }
  });
});

/* ---------------- Concurrent getTile + warmTile & AbortSignal -------------- */

test("TileCache deduplicates concurrent getTile + warmTile and cancels warmTile on AbortSignal", async () => {
  await withTempDir(async (cacheDir) => {
    let fetchCalls = 0;
    let releaseFirst: (() => void) | null = null;
    let observedAbort = false;

    const cache = new TileCache({
      cacheDir,
      upstreamUrl: "https://tiles.example.test/{z}/{x}/{y}.png",
      fetcher: async (url, opts) => {
        fetchCalls += 1;
        if (url.endsWith("/12/50/60.png")) {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
          return { ok: true, status: 200, contentType: "image/png", body: FAKE_PNG };
        }
        return new Promise<UpstreamTileResponse>((_resolve, reject) => {
          opts.signal?.addEventListener(
            "abort",
            () => {
              observedAbort = true;
              reject(new Error("aborted"));
            },
            { once: true },
          );
        });
      },
      logger: createSilentLogger(),
    });

    try {
      // 1. Concurrent getTile + warmTile share a single upstream request
      const tilePromise = cache.getTile(12, 50, 60);
      const warmPromise = cache.warmTile({ z: 12, x: 50, y: 60 }, { pinned: true });
      await new Promise((r) => setImmediate(r));
      assert.equal(fetchCalls, 1);
      assert.ok(releaseFirst !== null);
      (releaseFirst as () => void)();

      const [tileRes, warmRes] = await Promise.all([tilePromise, warmPromise]);
      assert.ok(tileRes);
      assert.equal(tileRes.cacheStatus, "miss");
      assert.equal(warmRes, "fetched");
      assert.equal(fetchCalls, 1);

      // 2. AbortSignal cancels an in-flight warmTile immediately
      const controller = new AbortController();
      const abortingWarm = cache.warmTile({ z: 12, x: 51, y: 60 }, { signal: controller.signal });
      await new Promise((r) => setImmediate(r));
      controller.abort();
      const outcome = await abortingWarm;
      assert.equal(outcome, "offline");
      assert.equal(observedAbort, true);
    } finally {
      cache.close();
    }
  });
});

/* ------------------------------ TilePrefetcher ----------------------------- */

test("TilePrefetcher syncs trip tiles, pins home tiles, fails fast offline, paces errors, and resumes online", async () => {
  await withTempDir(async (cacheDir) => {
    const store = new TripStore(":memory:");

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

    let mode: "offline" | "error" | "online" = "offline";
    let fetchCalls = 0;
    const sleepCalls: number[] = [];

    const cache = new TileCache({
      cacheDir,
      upstreamUrl: "https://tiles.example.test/{z}/{x}/{y}.png",
      fetcher: async () => {
        fetchCalls += 1;
        if (mode === "offline") throw new Error("offline");
        if (mode === "error") {
          return { ok: false, status: 404, contentType: "text/plain", body: new Uint8Array(0) };
        }
        return { ok: true, status: 200, contentType: "image/png", body: FAKE_PNG };
      },
      logger: createSilentLogger(),
    });

    const prefetcher = new TilePrefetcher({
      cache,
      store,
      preferences: () => ({ ...DEFAULT_PREFERENCES, homeGeofenceLat: null, homeGeofenceLon: null }),
      enabled: true,
      delayMs: 250,
      homeRadiusKm: 0,
      maxConsecutiveFailures: 2,
      sleep: async (ms) => {
        sleepCalls.push(ms);
      },
      logger: createSilentLogger(),
    });

    try {
      const planned = prefetcher.planTiles();
      assert.ok(planned.length >= 2, `expected planned trip tiles, got ${planned.length}`);

      // 1. Offline sweep -> fails fast after 2 attempts AND sleeps between attempt 1 and 2
      const offlineStatus = await prefetcher.runOnce();
      assert.equal(offlineStatus.offline, true);
      assert.equal(offlineStatus.lastFetchedTiles, 0);
      assert.equal(fetchCalls, 2);
      assert.equal(sleepCalls.length, 1);
      assert.equal(sleepCalls[0], 250);

      // 2. 404 error responses -> still paced with delayMs (never tight-looping at 0 ms)
      mode = "error";
      fetchCalls = 0;
      sleepCalls.length = 0;
      await prefetcher.runOnce();
      assert.equal(fetchCalls, planned.length);
      assert.equal(sleepCalls.length, planned.length);

      // 3. Network returns -> fetches all planned tiles
      mode = "online";
      fetchCalls = 0;
      sleepCalls.length = 0;
      const onlineStatus = await prefetcher.runOnce();
      assert.equal(onlineStatus.offline, false);
      assert.equal(onlineStatus.lastFetchedTiles, planned.length);
      assert.equal(fetchCalls, planned.length);

      // 4. Second sweep -> 100% cache hit, 0 network fetches, 0 sleeps
      fetchCalls = 0;
      sleepCalls.length = 0;
      const cachedStatus = await prefetcher.runOnce();
      assert.equal(cachedStatus.lastFetchedTiles, 0);
      assert.equal(cachedStatus.lastCachedTiles, planned.length);
      assert.equal(fetchCalls, 0);
      assert.equal(sleepCalls.length, 0);
    } finally {
      prefetcher.stop();
      cache.close();
      store.close();
    }
  });
});

test("TilePrefetcher immediately stops and backs off on HTTP 429 and 403 (zero hammering)", async () => {
  const sampleRoutes: RecentTripRouteRow[] = [
    {
      tripId: 1,
      stages: [{ id: 1, startTime: 1000, endTime: 2000 }],
      coordinates: [
        { timestamp: 1000, lat: 44.6471, lon: 10.9252, speedKmh: 40 },
        { timestamp: 2000, lat: 44.6720, lon: 10.9620, speedKmh: 50 },
      ],
    },
  ];

  // Case A: HTTP 429 with Retry-After -> stops after 1 call & backs off
  await withTempDir(async (cacheDir) => {
    let clock = 1_750_000_000_000;
    let statusCode = 429;
    let fetchCalls = 0;

    const cache = new TileCache({
      cacheDir,
      upstreamUrl: "https://tiles.example.test/{z}/{x}/{y}.png",
      fetcher: async () => {
        fetchCalls += 1;
        if (statusCode === 429) {
          return {
            ok: false,
            status: 429,
            contentType: "text/plain",
            body: new Uint8Array(0),
            retryAfterMs: 45 * 60_000, // longer than default 30 min
          };
        }
        return { ok: true, status: 200, contentType: "image/png", body: FAKE_PNG };
      },
      now: () => clock,
      logger: createSilentLogger(),
    });

    const prefetcher = new TilePrefetcher({
      cache,
      store: { listRecentTripRoutes: () => sampleRoutes },
      preferences: () => ({ ...DEFAULT_PREFERENCES, homeGeofenceLat: null, homeGeofenceLon: null }),
      enabled: true,
      delayMs: 0,
      homeRadiusKm: 0,
      now: () => clock,
      sleep: async () => {},
      logger: createSilentLogger(),
    });

    try {
      const s1 = await prefetcher.runOnce();
      assert.equal(fetchCalls, 1, "must abort immediately after first HTTP 429");
      assert.equal(s1.backoffReason, "rate_limited");
      assert.ok(s1.backoffUntil !== null && s1.backoffUntil >= clock + 45 * 60_000);

      // Next runOnce during backoff makes 0 fetches!
      statusCode = 200;
      await prefetcher.runOnce();
      assert.equal(fetchCalls, 1, "must not hit upstream while backed off");

      // Advance past backoff window -> resumes normally
      clock += Math.max(RATE_LIMIT_BACKOFF_MS, 45 * 60_000) + 1_000;
      const s2 = await prefetcher.runOnce();
      assert.equal(s2.backoffUntil, null);
      assert.ok(s2.lastFetchedTiles > 0);
    } finally {
      prefetcher.stop();
      cache.close();
    }
  });

  // Case B: HTTP 403 -> stops after 1 call & backs off 6 hours
  await withTempDir(async (cacheDir) => {
    let clock = 1_750_000_000_000;
    let fetchCalls = 0;

    const cache = new TileCache({
      cacheDir,
      upstreamUrl: "https://tiles.example.test/{z}/{x}/{y}.png",
      fetcher: async () => {
        fetchCalls += 1;
        return { ok: false, status: 403, contentType: "text/plain", body: new Uint8Array(0) };
      },
      now: () => clock,
      logger: createSilentLogger(),
    });

    const prefetcher = new TilePrefetcher({
      cache,
      store: { listRecentTripRoutes: () => sampleRoutes },
      preferences: () => ({ ...DEFAULT_PREFERENCES, homeGeofenceLat: null, homeGeofenceLon: null }),
      enabled: true,
      delayMs: 0,
      homeRadiusKm: 0,
      now: () => clock,
      sleep: async () => {},
      logger: createSilentLogger(),
    });

    try {
      const s1 = await prefetcher.runOnce();
      assert.equal(fetchCalls, 1, "must abort immediately after first HTTP 403");
      assert.equal(s1.backoffReason, "blocked");
      assert.equal(s1.backoffUntil, clock + BLOCKED_BACKOFF_MS);

      await prefetcher.runOnce();
      assert.equal(fetchCalls, 1);
    } finally {
      prefetcher.stop();
      cache.close();
    }
  });
});

test("TilePrefetcher respects enabled=false unless forced, and stop() aborts an in-flight sweep cleanly", async () => {
  await withTempDir(async (cacheDir) => {
    const sampleRoutes: RecentTripRouteRow[] = [
      {
        tripId: 1,
        stages: [{ id: 1, startTime: 1000, endTime: 2000 }],
        coordinates: [
          { timestamp: 1000, lat: 44.6471, lon: 10.9252, speedKmh: 40 },
          { timestamp: 2000, lat: 44.6720, lon: 10.9620, speedKmh: 50 },
        ],
      },
    ];

    let fetchCalls = 0;
    let abortedInFlight = false;

    const cache = new TileCache({
      cacheDir,
      upstreamUrl: "https://tiles.example.test/{z}/{x}/{y}.png",
      fetcher: async (_url, opts) => {
        fetchCalls += 1;
        return new Promise<UpstreamTileResponse>((_resolve, reject) => {
          opts.signal?.addEventListener(
            "abort",
            () => {
              abortedInFlight = true;
              reject(new Error("aborted"));
            },
            { once: true },
          );
        });
      },
      logger: createSilentLogger(),
    });

    const prefetcher = new TilePrefetcher({
      cache,
      store: { listRecentTripRoutes: () => sampleRoutes },
      preferences: () => ({ ...DEFAULT_PREFERENCES, homeGeofenceLat: null, homeGeofenceLon: null }),
      enabled: false,
      delayMs: 0,
      homeRadiusKm: 0,
      sleep: async () => {},
      logger: createSilentLogger(),
    });

    try {
      // Disabled prefetcher does nothing on regular runOnce()
      await prefetcher.runOnce();
      assert.equal(fetchCalls, 0);
      assert.equal(prefetcher.isRunning, false);

      // Forced runOnce() starts and stop() cancels the in-flight fetch mid-sweep
      const sweepPromise = prefetcher.runOnce({ force: true });
      await new Promise((r) => setImmediate(r));
      assert.equal(prefetcher.isRunning, true);
      assert.equal(fetchCalls, 1);

      prefetcher.stop();
      const finalStatus = await sweepPromise;
      assert.equal(abortedInFlight, true);
      assert.equal(prefetcher.isRunning, false);
      assert.equal(finalStatus.running, false);
      assert.equal(fetchCalls, 1, "stopped sweep must not fetch remaining tiles");
    } finally {
      prefetcher.stop();
      cache.close();
    }
  });
});

/* ------------------------------ HTTP routes -------------------------------- */

test("TripService exposes /api/map/tiles/:z/:x/:y, /api/map/status, and /api/map/prefetch", async () => {
  await withTempDir(async (cacheDir) => {
    const store = new TripStore(":memory:");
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

      // Same tile with .png suffix -> SQLite hit even when offline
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
        cache: { tileCount: number; namespace: string };
        prefetch: { enabled: boolean };
      }>(`${baseUrl}/api/map/status`);
      assert.equal(status.status, 200);
      assert.equal(status.body.cache.tileCount, 1);
      assert.equal(status.body.cache.namespace, cache.activeNamespace);
      assert.equal(status.body.prefetch.enabled, true);

      // Manual prefetch trigger
      const pref = await apiPost(`${baseUrl}/api/map/prefetch?wait=1`, {});
      assert.equal(pref.status, 200);
    } finally {
      await service.stop();
      cache.close();
      store.close();
    }
  });
});
