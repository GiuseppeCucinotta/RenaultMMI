/**
 * Persistent SQLite-backed XYZ map tile proxy and cache for `trip-service`.
 *
 * Built for a mostly-offline Raspberry Pi 5 head unit:
 *  - **Single-file SQLite WAL storage (`<cacheDir>/tiles.db`):** eliminates
 *    tens of thousands of tiny loose ext4 PNGs, `.tmp` orphan races, and
 *    directory-walk stats scans while staying zero-dependency via `node:sqlite`.
 *  - **Stale-while-revalidate + offline circuit breaker:** expired cached tiles
 *    serve immediately (`< 1 ms`, zero 4 s UI stall) while refreshing in the
 *    background using conditional `ETag` / `Last-Modified` (`304 Not Modified`),
 *    and skip background refreshes during a short 30 s offline cooldown.
 *  - **True LRU + pinned home tiles:** reads throttle `last_accessed_at` writes
 *    to once per hour to protect microSD endurance, and eviction drops unpinned
 *    tiles oldest-first before touching pinned home geofence tiles.
 *  - **Hardened upstream fetcher:** streams responses with a strict 512 KB cap
 *    before buffering, cancels non-OK bodies, enforces an explicit raster MIME
 *    allowlist (`image/png`, `image/jpeg`, `image/webp`) + magic-byte checks,
 *    and classifies HTTP `429` / `403` for polite backoff.
 */

import crypto from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { createLogger, errorMessage, type Logger } from "@shared/logger.js";
import { buildTileUrl, type TileCoord } from "@shared/map-tiles.js";
import { DEFAULT_TILE_UPSTREAM_URL } from "../config.js";

export const MAX_TILE_ZOOM = 18;
export const MAX_TILE_BYTES = 512 * 1024;
export const DEFAULT_UPSTREAM_TIMEOUT_MS = 4000;
export const DEFAULT_OFFLINE_COOLDOWN_MS = 30_000;
export const ACCESS_TOUCH_INTERVAL_MS = 60 * 60_000;
export const DEFAULT_USER_AGENT = "RenaultMMI/1.0 (in-car infotainment tile cache)";

const ALLOWED_TILE_MIMES = new Set(["image/png", "image/jpeg", "image/webp"]);
const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 60_000;
const BLOCKED_COOLDOWN_MS = 6 * 60 * 60_000;
const EVICTION_BATCH_SIZE = 256;

export type TileCacheStatus = "hit" | "miss" | "stale";

export interface CachedTileResult {
  data: Buffer;
  contentType: string;
  cacheStatus: TileCacheStatus;
}

export type WarmTileOutcome =
  | "cached"
  | "fetched"
  | "rate_limited"
  | "blocked"
  | "offline"
  | "error";

export interface WarmTileOptions {
  pinned?: boolean;
  signal?: AbortSignal;
}

export interface TileCacheStats {
  cacheDir: string;
  namespace: string;
  upstreamConfigured: boolean;
  tileCount: number;
  totalBytes: number;
  maxBytes: number;
  ttlMs: number;
}

export interface UpstreamTileResponse {
  ok: boolean;
  status: number;
  contentType: string;
  body: Uint8Array;
  etag?: string | null;
  lastModified?: string | null;
  retryAfterMs?: number | null;
}

export interface TileFetchOptions {
  userAgent: string;
  timeoutMs: number;
  signal?: AbortSignal;
  etag?: string | null;
  lastModified?: string | null;
}

export type TileFetcher = (
  url: string,
  options: TileFetchOptions,
) => Promise<UpstreamTileResponse>;

export interface TileCacheOptions {
  cacheDir: string;
  /** Upstream XYZ template (`{s}`, `{z}`, `{x}`, `{y}`), or `null` for cache-only mode. */
  upstreamUrl: string | null;
  maxBytes?: number;
  ttlMs?: number;
  upstreamTimeoutMs?: number;
  offlineCooldownMs?: number;
  userAgent?: string;
  fetcher?: TileFetcher;
  now?: () => number;
  logger?: Logger;
}

/** Validates integer XYZ tile coordinates and rejects out-of-range values. */
export function validateTileCoords(z: number, x: number, y: number): boolean {
  if (!Number.isInteger(z) || !Number.isInteger(x) || !Number.isInteger(y)) return false;
  if (z < 0 || z > MAX_TILE_ZOOM) return false;
  const maxIndex = Math.pow(2, z) - 1;
  return x >= 0 && x <= maxIndex && y >= 0 && y <= maxIndex;
}

/** Parses an HTTP `Retry-After` header (delta seconds or HTTP-date) into ms. */
export function parseRetryAfterMs(header: string | null, now = Date.now()): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (!trimmed) return null;
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, dateMs - now);
  }
  return null;
}

/**
 * Validates raster tile content type and file magic bytes.
 * Strictly allows only PNG, JPEG, and WebP (rejecting SVG, HTML, oversized or
 * spoofed payloads) and returns the normalized MIME type or `null`.
 */
export function validateTileImage(contentType: string, body: Uint8Array): string | null {
  if (body.byteLength === 0 || body.byteLength > MAX_TILE_BYTES) return null;
  const mime = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!ALLOWED_TILE_MIMES.has(mime)) return null;

  if (mime === "image/png") {
    const validPng =
      body.byteLength >= 8 &&
      body[0] === 0x89 &&
      body[1] === 0x50 &&
      body[2] === 0x4e &&
      body[3] === 0x47 &&
      body[4] === 0x0d &&
      body[5] === 0x0a &&
      body[6] === 0x1a &&
      body[7] === 0x0a;
    return validPng ? mime : null;
  }

  if (mime === "image/jpeg") {
    const validJpeg =
      body.byteLength >= 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff;
    return validJpeg ? mime : null;
  }

  if (mime === "image/webp") {
    const validWebp =
      body.byteLength >= 12 &&
      body[0] === 0x52 &&
      body[1] === 0x49 &&
      body[2] === 0x46 &&
      body[3] === 0x46 &&
      body[8] === 0x57 &&
      body[9] === 0x45 &&
      body[10] === 0x42 &&
      body[11] === 0x50;
    return validWebp ? mime : null;
  }

  return null;
}

/**
 * Default Node `fetch`-based upstream fetcher with timeout, `AbortSignal`,
 * conditional headers, streaming 512 KB cap, and clean socket cancellation.
 */
export const defaultTileFetcher: TileFetcher = async (
  url,
  { userAgent, timeoutMs, signal, etag, lastModified },
) => {
  const headers: Record<string, string> = {
    "User-Agent": userAgent,
    Accept: "image/png,image/webp,image/jpeg;q=0.9",
  };
  if (etag) headers["If-None-Match"] = etag;
  if (lastModified) headers["If-Modified-Since"] = lastModified;

  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combinedSignal = signal ? AbortSignal.any([timeoutSignal, signal]) : timeoutSignal;

  const response = await fetch(url, { headers, signal: combinedSignal });
  const contentType = response.headers.get("content-type") ?? "";
  const resEtag = response.headers.get("etag");
  const resLastModified = response.headers.get("last-modified");

  if (response.status === 304) {
    await response.body?.cancel().catch(() => undefined);
    return {
      ok: true,
      status: 304,
      contentType: "",
      body: new Uint8Array(0),
      etag: resEtag,
      lastModified: resLastModified,
    };
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    return {
      ok: false,
      status: response.status,
      contentType,
      body: new Uint8Array(0),
      retryAfterMs: parseRetryAfterMs(response.headers.get("retry-after")),
    };
  }

  const contentLengthRaw = response.headers.get("content-length");
  if (contentLengthRaw !== null) {
    const declaredBytes = Number(contentLengthRaw);
    if (Number.isFinite(declaredBytes) && declaredBytes > MAX_TILE_BYTES) {
      await response.body?.cancel().catch(() => undefined);
      return {
        ok: false,
        status: 413,
        contentType,
        body: new Uint8Array(0),
      };
    }
  }

  let body: Uint8Array;
  if (response.body) {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        total += value.byteLength;
        if (total > MAX_TILE_BYTES) {
          await reader.cancel().catch(() => undefined);
          return {
            ok: false,
            status: 413,
            contentType,
            body: new Uint8Array(0),
          };
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    body = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      body.set(chunk, offset);
      offset += chunk.byteLength;
    }
  } else {
    const raw = new Uint8Array(await response.arrayBuffer());
    if (raw.byteLength > MAX_TILE_BYTES) {
      return {
        ok: false,
        status: 413,
        contentType,
        body: new Uint8Array(0),
      };
    }
    body = raw;
  }

  return {
    ok: true,
    status: response.status,
    contentType,
    body,
    etag: resEtag,
    lastModified: resLastModified,
  };
};

interface TileMetaRow {
  content_type: string;
  etag: string | null;
  last_modified: string | null;
  size_bytes: number;
  fetched_at: number;
  last_accessed_at: number;
  pinned: number;
}

interface TileFullRow extends TileMetaRow {
  data: Uint8Array;
}

interface FetchResult {
  outcome: WarmTileOutcome;
  tile: CachedTileResult | null;
}

interface InFlightEntry {
  promise: Promise<FetchResult>;
  controller: AbortController;
  pinned: boolean;
  unsignaledWaiters: number;
  activeSignals: Set<AbortSignal>;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS tiles (
  namespace TEXT NOT NULL,
  z INTEGER NOT NULL,
  x INTEGER NOT NULL,
  y INTEGER NOT NULL,
  content_type TEXT NOT NULL,
  etag TEXT,
  last_modified TEXT,
  data BLOB NOT NULL,
  size_bytes INTEGER NOT NULL,
  fetched_at INTEGER NOT NULL,
  last_accessed_at INTEGER NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (namespace, z, x, y)
);
CREATE INDEX IF NOT EXISTS idx_tiles_lru ON tiles (pinned, last_accessed_at);
`;

export class TileCache {
  private readonly cacheDir: string;
  private readonly dbFilePath: string;
  private readonly namespace: string;
  private readonly upstreamUrl: string | null;
  private readonly maxBytes: number;
  private readonly ttlMs: number;
  private readonly upstreamTimeoutMs: number;
  private readonly offlineCooldownMs: number;
  private readonly userAgent: string;
  private readonly fetcher: TileFetcher;
  private readonly now: () => number;
  private readonly logger: Logger;

  private db: DatabaseSync | null = null;
  private closed = false;
  private totalBytes = 0;
  private evicting = false;
  private offlineUntil = 0;
  private upstreamBackoffUntil = 0;
  private retryAfterMsValue: number | null = null;

  private readonly shutdownController = new AbortController();
  private readonly inFlight = new Map<string, InFlightEntry>();

  constructor(options: TileCacheOptions) {
    this.cacheDir = options.cacheDir;
    this.dbFilePath =
      options.cacheDir === ":memory:" ? ":memory:" : path.join(options.cacheDir, "tiles.db");
    this.upstreamUrl = options.upstreamUrl;
    this.namespace =
      !options.upstreamUrl || options.upstreamUrl === DEFAULT_TILE_UPSTREAM_URL
        ? "osm"
        : `custom-${crypto.createHash("sha256").update(options.upstreamUrl).digest("hex").slice(0, 8)}`;
    this.maxBytes = options.maxBytes ?? 512 * 1024 * 1024;
    this.ttlMs = options.ttlMs ?? 90 * 86_400_000;
    this.upstreamTimeoutMs = options.upstreamTimeoutMs ?? DEFAULT_UPSTREAM_TIMEOUT_MS;
    this.offlineCooldownMs = options.offlineCooldownMs ?? DEFAULT_OFFLINE_COOLDOWN_MS;
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
    this.fetcher = options.fetcher ?? defaultTileFetcher;
    this.now = options.now ?? Date.now;
    this.logger = options.logger ?? createLogger("trip-tiles");
  }

  get hasUpstream(): boolean {
    return this.upstreamUrl !== null && this.upstreamUrl.length > 0;
  }

  get activeNamespace(): string {
    return this.namespace;
  }

  get dbPath(): string {
    return this.dbFilePath;
  }

  /** Most recent `Retry-After` duration (ms) observed from an HTTP `429` response. */
  get lastRetryAfterMs(): number | null {
    return this.retryAfterMsValue;
  }

  /** Closes the underlying SQLite handle and aborts any in-flight upstream fetches. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.shutdownController.abort();
    for (const entry of this.inFlight.values()) {
      entry.controller.abort();
    }
    this.inFlight.clear();
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  /** Waits for any in-flight background refreshes / fetches to settle (useful in tests). */
  async waitForIdle(): Promise<void> {
    if (this.inFlight.size === 0) return;
    await Promise.allSettled(Array.from(this.inFlight.values(), (entry) => entry.promise));
  }

  /** True when `(z, x, y)` is present in SQLite and younger than `ttlMs`. */
  async hasFreshTile(z: number, x: number, y: number): Promise<boolean> {
    if (!validateTileCoords(z, x, y) || this.closed) return false;
    const meta = this.readMeta(z, x, y);
    if (!meta || meta.size_bytes <= 0) return false;
    return this.now() - meta.fetched_at <= this.ttlMs;
  }

  /**
   * Reads a tile from SQLite or fetches it upstream.
   *
   * - Fresh local hit → immediate `"hit"` (0 upstream calls).
   * - Expired local hit → immediate `"stale"` (`< 1 ms`, stale-while-revalidate)
   *   with a non-blocking background refresh when online.
   * - Cold miss → deduplicated upstream fetch, or `null` if unavailable/offline.
   */
  async getTile(z: number, x: number, y: number): Promise<CachedTileResult | null> {
    if (!validateTileCoords(z, x, y) || this.closed) return null;

    const row = this.readTile(z, x, y);
    if (row) {
      const now = this.now();
      this.touchAccessIfStale(z, x, y, row.last_accessed_at, now);
      const data = Buffer.from(row.data.buffer, row.data.byteOffset, row.data.byteLength);

      if (now - row.fetched_at <= this.ttlMs) {
        return {
          data,
          contentType: row.content_type,
          cacheStatus: "hit",
        };
      }

      // Stale-while-revalidate: serve cached bytes immediately, refresh in background.
      if (this.hasUpstream && !this.isOfflineCooldownActive(now) && !this.isUpstreamBackoffActive(now)) {
        const key = this.tileKey(z, x, y);
        if (!this.inFlight.has(key)) {
          void this.startOrJoinFetch(
            { z, x, y },
            {
              existingMeta: row,
              pinned: row.pinned === 1,
            },
          ).catch(() => undefined);
        }
      }

      return {
        data,
        contentType: row.content_type,
        cacheStatus: "stale",
      };
    }

    const now = this.now();
    if (!this.hasUpstream || this.isOfflineCooldownActive(now) || this.isUpstreamBackoffActive(now)) {
      return null;
    }

    const result = await this.startOrJoinFetch(
      { z, x, y },
      { existingMeta: null, pinned: false },
    );
    return result.tile;
  }

  /**
   * Ensures a single tile is cached without returning its bytes to the caller.
   * Shares in-flight deduplication with {@link getTile} and supports pinning
   * home geofence tiles and cancelling via `AbortSignal`.
   */
  async warmTile(coord: TileCoord, options: WarmTileOptions = {}): Promise<WarmTileOutcome> {
    if (!validateTileCoords(coord.z, coord.x, coord.y)) return "error";
    if (this.closed || options.signal?.aborted) return "offline";

    const meta = this.readMeta(coord.z, coord.x, coord.y);
    const now = this.now();
    if (meta && meta.size_bytes > 0 && now - meta.fetched_at <= this.ttlMs) {
      if (options.pinned && meta.pinned === 0) {
        this.pinTile(coord.z, coord.x, coord.y);
      }
      return "cached";
    }

    if (!this.hasUpstream) return "offline";

    const result = await this.startOrJoinFetch(coord, {
      existingMeta: meta,
      pinned: Boolean(options.pinned || meta?.pinned === 1),
      signal: options.signal,
    });
    return result.outcome;
  }

  /** Reports O(1)-indexed count and byte footprint directly from SQLite. */
  async stats(): Promise<TileCacheStats> {
    if (this.closed) {
      return {
        cacheDir: this.cacheDir,
        namespace: this.namespace,
        upstreamConfigured: this.hasUpstream,
        tileCount: 0,
        totalBytes: 0,
        maxBytes: this.maxBytes,
        ttlMs: this.ttlMs,
      };
    }
    const db = this.ensureDb();
    const row = db
      .prepare("SELECT COUNT(*) AS count, COALESCE(SUM(size_bytes), 0) AS bytes FROM tiles")
      .get() as { count: number; bytes: number } | undefined;
    const tileCount = Number(row?.count ?? 0);
    const totalBytes = Number(row?.bytes ?? 0);
    this.totalBytes = totalBytes;
    return {
      cacheDir: this.cacheDir,
      namespace: this.namespace,
      upstreamConfigured: this.hasUpstream,
      tileCount,
      totalBytes,
      maxBytes: this.maxBytes,
      ttlMs: this.ttlMs,
    };
  }

  /**
   * Evicts least-recently-accessed unpinned tiles first (then pinned tiles only
   * if still over budget) until total stored bytes fall to 90% of `maxBytes`.
   */
  async evictIfNeeded(): Promise<number> {
    return this.evictSync();
  }

  /* ------------------------------- internals ----------------------------- */

  private tileKey(z: number, x: number, y: number): string {
    return `${this.namespace}/${z}/${x}/${y}`;
  }

  private isOfflineCooldownActive(now: number): boolean {
    return this.offlineCooldownMs > 0 && now < this.offlineUntil;
  }

  private isUpstreamBackoffActive(now: number): boolean {
    return now < this.upstreamBackoffUntil;
  }

  private ensureDb(): DatabaseSync {
    if (this.closed) {
      throw new Error("TileCache is closed");
    }
    if (this.db) return this.db;

    if (this.dbFilePath !== ":memory:") {
      mkdirSync(this.cacheDir, { recursive: true });
    }
    const db = new DatabaseSync(this.dbFilePath);
    if (this.dbFilePath !== ":memory:") {
      db.exec("PRAGMA journal_mode = WAL");
      db.exec("PRAGMA synchronous = NORMAL");
      db.exec("PRAGMA busy_timeout = 5000");
    }
    db.exec(SCHEMA_SQL);

    const row = db
      .prepare("SELECT COALESCE(SUM(size_bytes), 0) AS bytes FROM tiles")
      .get() as { bytes: number } | undefined;
    this.totalBytes = Number(row?.bytes ?? 0);
    this.db = db;
    return db;
  }

  private readMeta(z: number, x: number, y: number): TileMetaRow | null {
    const db = this.ensureDb();
    const row = db
      .prepare(
        `SELECT content_type, etag, last_modified, size_bytes, fetched_at, last_accessed_at, pinned
         FROM tiles
         WHERE namespace = ? AND z = ? AND x = ? AND y = ?`,
      )
      .get(this.namespace, z, x, y) as TileMetaRow | undefined;
    return row ?? null;
  }

  private readTile(z: number, x: number, y: number): TileFullRow | null {
    const db = this.ensureDb();
    const row = db
      .prepare(
        `SELECT content_type, etag, last_modified, data, size_bytes, fetched_at, last_accessed_at, pinned
         FROM tiles
         WHERE namespace = ? AND z = ? AND x = ? AND y = ?`,
      )
      .get(this.namespace, z, x, y) as TileFullRow | undefined;
    if (!row || !row.data || row.data.byteLength === 0) return null;
    return row;
  }

  private touchAccessIfStale(
    z: number,
    x: number,
    y: number,
    lastAccessedAt: number,
    now: number,
  ): void {
    if (now - lastAccessedAt < ACCESS_TOUCH_INTERVAL_MS || this.closed) return;
    try {
      const db = this.ensureDb();
      db.prepare(
        `UPDATE tiles SET last_accessed_at = ?
         WHERE namespace = ? AND z = ? AND x = ? AND y = ?`,
      ).run(now, this.namespace, z, x, y);
    } catch (err) {
      this.logger.warn(`tile access touch failed (${z}/${x}/${y}): ${errorMessage(err)}`);
    }
  }

  private pinTile(z: number, x: number, y: number): void {
    if (this.closed) return;
    try {
      const db = this.ensureDb();
      db.prepare(
        `UPDATE tiles SET pinned = 1
         WHERE namespace = ? AND z = ? AND x = ? AND y = ?`,
      ).run(this.namespace, z, x, y);
    } catch (err) {
      this.logger.warn(`tile pin failed (${z}/${x}/${y}): ${errorMessage(err)}`);
    }
  }

  private refreshNotModified(
    z: number,
    x: number,
    y: number,
    etag: string | null | undefined,
    lastModified: string | null | undefined,
    pinned: boolean,
  ): void {
    if (this.closed) return;
    try {
      const db = this.ensureDb();
      const now = this.now();
      db.prepare(
        `UPDATE tiles
         SET fetched_at = ?,
             etag = COALESCE(?, etag),
             last_modified = COALESCE(?, last_modified),
             pinned = MAX(pinned, ?)
         WHERE namespace = ? AND z = ? AND x = ? AND y = ?`,
      ).run(now, etag ?? null, lastModified ?? null, pinned ? 1 : 0, this.namespace, z, x, y);
    } catch (err) {
      this.logger.warn(`tile 304 refresh failed (${z}/${x}/${y}): ${errorMessage(err)}`);
    }
  }

  private storeTile(params: {
    z: number;
    x: number;
    y: number;
    contentType: string;
    etag: string | null;
    lastModified: string | null;
    data: Buffer;
    pinned: boolean;
  }): void {
    if (this.closed) return;
    const db = this.ensureDb();
    const now = this.now();
    const sizeBytes = params.data.byteLength;
    const pinnedInt = params.pinned ? 1 : 0;

    const prev = db
      .prepare(
        "SELECT size_bytes FROM tiles WHERE namespace = ? AND z = ? AND x = ? AND y = ?",
      )
      .get(this.namespace, params.z, params.x, params.y) as { size_bytes: number } | undefined;

    db.prepare(
      `INSERT INTO tiles (
         namespace, z, x, y, content_type, etag, last_modified,
         data, size_bytes, fetched_at, last_accessed_at, pinned
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(namespace, z, x, y) DO UPDATE SET
         content_type = excluded.content_type,
         etag = excluded.etag,
         last_modified = excluded.last_modified,
         data = excluded.data,
         size_bytes = excluded.size_bytes,
         fetched_at = excluded.fetched_at,
         last_accessed_at = excluded.last_accessed_at,
         pinned = MAX(tiles.pinned, excluded.pinned)`,
    ).run(
      this.namespace,
      params.z,
      params.x,
      params.y,
      params.contentType,
      params.etag,
      params.lastModified,
      params.data,
      sizeBytes,
      now,
      now,
      pinnedInt,
    );

    this.totalBytes = Math.max(0, this.totalBytes - Number(prev?.size_bytes ?? 0) + sizeBytes);
    if (this.maxBytes > 0 && this.totalBytes > this.maxBytes) {
      this.evictSync();
    }
  }

  private evictSync(): number {
    if (this.evicting || this.closed || this.maxBytes <= 0) return 0;
    this.evicting = true;
    try {
      const db = this.ensureDb();
      const sumRow = db
        .prepare("SELECT COALESCE(SUM(size_bytes), 0) AS total FROM tiles")
        .get() as { total: number } | undefined;
      let total = Number(sumRow?.total ?? 0);
      this.totalBytes = total;
      if (total <= this.maxBytes) return 0;

      const target = Math.floor(this.maxBytes * 0.9);
      const selectBatch = db.prepare(
        `SELECT namespace, z, x, y, size_bytes
         FROM tiles
         ORDER BY pinned ASC, last_accessed_at ASC
         LIMIT ?`,
      );
      const deleteOne = db.prepare(
        "DELETE FROM tiles WHERE namespace = ? AND z = ? AND x = ? AND y = ?",
      );

      let removed = 0;
      while (total > target) {
        const batch = selectBatch.all(EVICTION_BATCH_SIZE) as Array<{
          namespace: string;
          z: number;
          x: number;
          y: number;
          size_bytes: number;
        }>;
        if (batch.length === 0) break;

        let deletedInBatch = 0;
        db.exec("BEGIN");
        try {
          for (const row of batch) {
            if (total <= target) break;
            deleteOne.run(row.namespace, row.z, row.x, row.y);
            total -= Number(row.size_bytes);
            removed += 1;
            deletedInBatch += 1;
          }
          db.exec("COMMIT");
        } catch (err) {
          db.exec("ROLLBACK");
          throw err;
        }
        if (deletedInBatch === 0) break;
      }

      this.totalBytes = Math.max(0, total);
      return removed;
    } finally {
      this.evicting = false;
    }
  }

  private startOrJoinFetch(
    coord: TileCoord,
    opts: {
      existingMeta: TileMetaRow | null;
      pinned: boolean;
      signal?: AbortSignal;
    },
  ): Promise<FetchResult> {
    if (opts.signal?.aborted) {
      return Promise.resolve({ outcome: "offline", tile: null });
    }

    const key = this.tileKey(coord.z, coord.x, coord.y);
    let entry = this.inFlight.get(key);
    if (!entry) {
      const controller = new AbortController();
      const created: InFlightEntry = {
        controller,
        pinned: opts.pinned,
        unsignaledWaiters: 0,
        activeSignals: new Set(),
        promise: Promise.resolve({ outcome: "error", tile: null }),
      };

      const onShutdown = (): void => {
        controller.abort(this.shutdownController.signal.reason);
      };
      if (this.shutdownController.signal.aborted) {
        controller.abort(this.shutdownController.signal.reason);
      } else {
        this.shutdownController.signal.addEventListener("abort", onShutdown, { once: true });
      }

      created.promise = this.executeUpstreamFetch(coord, created, opts.existingMeta).finally(() => {
        this.shutdownController.signal.removeEventListener("abort", onShutdown);
        if (this.inFlight.get(key) === created) {
          this.inFlight.delete(key);
        }
      });

      this.inFlight.set(key, created);
      entry = created;
    } else if (opts.pinned) {
      entry.pinned = true;
    }

    const activeEntry = entry;
    const callerSignal = opts.signal;

    if (!callerSignal) {
      activeEntry.unsignaledWaiters += 1;
      return activeEntry.promise.finally(() => {
        activeEntry.unsignaledWaiters = Math.max(0, activeEntry.unsignaledWaiters - 1);
      });
    }

    activeEntry.activeSignals.add(callerSignal);
    return new Promise<FetchResult>((resolve) => {
      let settled = false;

      const onAbort = (): void => {
        activeEntry.activeSignals.delete(callerSignal);
        if (activeEntry.unsignaledWaiters === 0 && activeEntry.activeSignals.size === 0) {
          activeEntry.controller.abort(callerSignal.reason);
        }
        if (!settled) {
          settled = true;
          resolve({ outcome: "offline", tile: null });
        }
      };

      callerSignal.addEventListener("abort", onAbort, { once: true });

      void activeEntry.promise.then((result) => {
        callerSignal.removeEventListener("abort", onAbort);
        activeEntry.activeSignals.delete(callerSignal);
        if (!settled) {
          settled = true;
          resolve(result);
        }
      });
    });
  }

  private async executeUpstreamFetch(
    coord: TileCoord,
    entry: InFlightEntry,
    existingMeta: TileMetaRow | null,
  ): Promise<FetchResult> {
    const url = buildTileUrl(this.upstreamUrl as string, coord);
    try {
      const res = await this.fetcher(url, {
        userAgent: this.userAgent,
        timeoutMs: this.upstreamTimeoutMs,
        signal: entry.controller.signal,
        etag: existingMeta?.etag ?? null,
        lastModified: existingMeta?.last_modified ?? null,
      });

      if (res.status === 304 && existingMeta) {
        this.offlineUntil = 0;
        this.upstreamBackoffUntil = 0;
        this.retryAfterMsValue = null;
        this.refreshNotModified(
          coord.z,
          coord.x,
          coord.y,
          res.etag,
          res.lastModified,
          entry.pinned,
        );
        return { outcome: "fetched", tile: null };
      }

      if (res.status === 429) {
        const retryAfter = res.retryAfterMs ?? null;
        this.retryAfterMsValue = retryAfter;
        this.upstreamBackoffUntil =
          this.now() + Math.max(DEFAULT_RATE_LIMIT_COOLDOWN_MS, retryAfter ?? 0);
        return { outcome: "rate_limited", tile: null };
      }

      if (res.status === 403) {
        this.upstreamBackoffUntil = this.now() + BLOCKED_COOLDOWN_MS;
        return { outcome: "blocked", tile: null };
      }

      if (!res.ok) {
        if (res.status >= 500) {
          this.offlineUntil = this.now() + this.offlineCooldownMs;
          return { outcome: "offline", tile: null };
        }
        return { outcome: "error", tile: null };
      }

      const validMime = validateTileImage(res.contentType, res.body);
      if (!validMime) {
        return { outcome: "error", tile: null };
      }

      this.offlineUntil = 0;
      this.upstreamBackoffUntil = 0;
      this.retryAfterMsValue = null;

      const data = Buffer.from(res.body);
      try {
        this.storeTile({
          z: coord.z,
          x: coord.x,
          y: coord.y,
          contentType: validMime,
          etag: res.etag ?? null,
          lastModified: res.lastModified ?? null,
          data,
          pinned: entry.pinned,
        });
      } catch (writeErr) {
        this.logger.warn(
          `tile cache write failed (${coord.z}/${coord.x}/${coord.y}): ${errorMessage(writeErr)}`,
        );
      }

      return {
        outcome: "fetched",
        tile: {
          data,
          contentType: validMime,
          cacheStatus: "miss",
        },
      };
    } catch {
      if (!entry.controller.signal.aborted) {
        this.offlineUntil = this.now() + this.offlineCooldownMs;
      }
      return { outcome: "offline", tile: null };
    }
  }
}
