/**
 * Persistent on-disk XYZ map tile proxy and cache for `trip-service`.
 *
 * Built for a mostly-offline Raspberry Pi 5 head unit:
 *  - **Offline-forever reads:** cached tiles are served immediately while fresh,
 *    and *stale* tiles are still served whenever the upstream server cannot be
 *    reached (tunnels, garage, no hotspot).
 *  - **Polite upstream fetches:** sends a proper `User-Agent`, deduplicates
 *    concurrent requests for the same tile, enforces a short timeout, and caps
 *    per-tile payload size.
 *  - **Safe disk layout:** coordinates are strictly validated integers so path
 *    traversal is impossible; writes are atomic (`.tmp` + `rename`); LRU-by-mtime
 *    eviction runs asynchronously only when total bytes exceed `maxBytes`.
 */

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import { createLogger, errorMessage, type Logger } from "@shared/logger.js";
import { buildTileUrl, type TileCoord } from "@shared/map-tiles.js";
import { DEFAULT_TILE_UPSTREAM_URL } from "../config.js";

export const MAX_TILE_ZOOM = 18;
export const MAX_TILE_BYTES = 512 * 1024;
export const DEFAULT_UPSTREAM_TIMEOUT_MS = 4000;
export const DEFAULT_USER_AGENT = "RenaultMMI/1.0 (in-car infotainment tile cache)";

export type TileCacheStatus = "hit" | "miss" | "stale";

export interface CachedTileResult {
  data: Buffer;
  contentType: string;
  cacheStatus: TileCacheStatus;
}

export type WarmTileOutcome = "cached" | "fetched" | "offline" | "error";

export interface TileCacheStats {
  cacheDir: string;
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
}

export type TileFetcher = (
  url: string,
  options: { userAgent: string; timeoutMs: number },
) => Promise<UpstreamTileResponse>;

export interface TileCacheOptions {
  cacheDir: string;
  /** Upstream XYZ template (`{z}`, `{x}`, `{y}`), or `null` for cache-only mode. */
  upstreamUrl: string | null;
  maxBytes?: number;
  ttlMs?: number;
  upstreamTimeoutMs?: number;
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

/** Default Node `fetch`-based upstream fetcher with timeout and User-Agent. */
export const defaultTileFetcher: TileFetcher = async (url, { userAgent, timeoutMs }) => {
  const response = await fetch(url, {
    headers: {
      "User-Agent": userAgent,
      Accept: "image/png,image/webp,image/*;q=0.8",
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  const contentType = response.headers.get("content-type") ?? "image/png";
  const body = response.ok ? new Uint8Array(await response.arrayBuffer()) : new Uint8Array(0);
  return {
    ok: response.ok,
    status: response.status,
    contentType,
    body,
  };
};

interface CachedFileInfo {
  filePath: string;
  size: number;
  mtimeMs: number;
}

export class TileCache {
  private readonly cacheDir: string;
  private readonly namespace: string;
  private readonly upstreamUrl: string | null;
  private readonly maxBytes: number;
  private readonly ttlMs: number;
  private readonly upstreamTimeoutMs: number;
  private readonly userAgent: string;
  private readonly fetcher: TileFetcher;
  private readonly now: () => number;
  private readonly logger: Logger;

  private readonly inFlight = new Map<string, Promise<CachedTileResult | null>>();
  private writeCounter = 0;
  private evicting = false;

  constructor(options: TileCacheOptions) {
    this.cacheDir = options.cacheDir;
    this.upstreamUrl = options.upstreamUrl;
    this.namespace =
      !options.upstreamUrl || options.upstreamUrl === DEFAULT_TILE_UPSTREAM_URL
        ? "osm"
        : `custom-${crypto.createHash("sha256").update(options.upstreamUrl).digest("hex").slice(0, 8)}`;
    this.maxBytes = options.maxBytes ?? 512 * 1024 * 1024;
    this.ttlMs = options.ttlMs ?? 90 * 86_400_000;
    this.upstreamTimeoutMs = options.upstreamTimeoutMs ?? DEFAULT_UPSTREAM_TIMEOUT_MS;
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
    this.fetcher = options.fetcher ?? defaultTileFetcher;
    this.now = options.now ?? Date.now;
    this.logger = options.logger ?? createLogger("trip-tiles");
  }

  get hasUpstream(): boolean {
    return this.upstreamUrl !== null && this.upstreamUrl.length > 0;
  }

  /** Disk path for validated integer coordinates `(z, x, y)` scoped to the active provider. */
  tilePath(z: number, x: number, y: number): string {
    return path.join(this.cacheDir, this.namespace, String(z), String(x), `${y}.png`);
  }

  /** True when `(z, x, y)` is present on disk and younger than `ttlMs`. */
  async hasFreshTile(z: number, x: number, y: number): Promise<boolean> {
    if (!validateTileCoords(z, x, y)) return false;
    try {
      const stat = await fs.stat(this.tilePath(z, x, y));
      if (!stat.isFile() || stat.size === 0) return false;
      return this.now() - stat.mtimeMs <= this.ttlMs;
    } catch {
      return false;
    }
  }

  /**
   * Reads a tile from local cache or fetches it upstream.
   *
   * Returns `null` only when the tile is missing locally AND cannot be fetched
   * upstream (offline, upstream disabled, or non-200 response).
   */
  async getTile(z: number, x: number, y: number): Promise<CachedTileResult | null> {
    if (!validateTileCoords(z, x, y)) return null;

    const filePath = this.tilePath(z, x, y);
    const local = await this.readLocal(filePath);
    if (local && local.fresh) {
      return {
        data: local.data,
        contentType: "image/png",
        cacheStatus: "hit",
      };
    }

    if (!this.hasUpstream) {
      return local
        ? { data: local.data, contentType: "image/png", cacheStatus: "stale" }
        : null;
    }

    const key = `${z}/${x}/${y}`;
    const existing = this.inFlight.get(key);
    if (existing) return existing;

    const promise = this.fetchAndStore({ z, x, y }, filePath, local?.data ?? null).finally(() => {
      this.inFlight.delete(key);
    });
    this.inFlight.set(key, promise);
    return promise;
  }

  /**
   * Ensures a single tile is cached without returning its bytes to the caller.
   * Used by {@link TilePrefetcher} and `map:prefetch` to distinguish local
   * hits (`"cached"`), fresh downloads (`"fetched"`), and offline network
   * failures (`"offline"`).
   */
  async warmTile(coord: TileCoord): Promise<WarmTileOutcome> {
    if (!validateTileCoords(coord.z, coord.x, coord.y)) return "error";
    if (await this.hasFreshTile(coord.z, coord.x, coord.y)) return "cached";
    if (!this.hasUpstream) return "offline";

    const url = buildTileUrl(this.upstreamUrl as string, coord);
    try {
      const res = await this.fetcher(url, {
        userAgent: this.userAgent,
        timeoutMs: this.upstreamTimeoutMs,
      });
      if (!res.ok) return res.status >= 500 ? "offline" : "error";
      if (!this.isValidImageResponse(res)) return "error";

      const buffer = Buffer.from(res.body);
      await this.writeLocalAtomic(this.tilePath(coord.z, coord.x, coord.y), buffer);
      this.maybeScheduleEviction();
      return "fetched";
    } catch {
      return "offline";
    }
  }

  /** Scans the cache directory to report live count and byte footprint. */
  async stats(): Promise<TileCacheStats> {
    const files = await this.collectCachedFiles();
    const totalBytes = files.reduce((sum, entry) => sum + entry.size, 0);
    return {
      cacheDir: this.cacheDir,
      upstreamConfigured: this.hasUpstream,
      tileCount: files.length,
      totalBytes,
      maxBytes: this.maxBytes,
      ttlMs: this.ttlMs,
    };
  }

  /** Evicts least-recently-modified tiles until total size is within `maxBytes`. */
  async evictIfNeeded(): Promise<number> {
    if (this.evicting || this.maxBytes <= 0) return 0;
    this.evicting = true;
    try {
      const files = await this.collectCachedFiles();
      let total = files.reduce((sum, entry) => sum + entry.size, 0);
      if (total <= this.maxBytes) return 0;

      // Oldest mtime first.
      files.sort((a, b) => a.mtimeMs - b.mtimeMs);
      const target = Math.floor(this.maxBytes * 0.9);
      let removed = 0;

      for (const entry of files) {
        if (total <= target) break;
        try {
          await fs.unlink(entry.filePath);
          total -= entry.size;
          removed += 1;
        } catch {
          // already removed concurrently
        }
      }
      return removed;
    } finally {
      this.evicting = false;
    }
  }

  /* ------------------------------- internals ----------------------------- */

  private async fetchAndStore(
    coord: TileCoord,
    filePath: string,
    staleFallback: Buffer | null,
  ): Promise<CachedTileResult | null> {
    const url = buildTileUrl(this.upstreamUrl as string, coord);
    try {
      const res = await this.fetcher(url, {
        userAgent: this.userAgent,
        timeoutMs: this.upstreamTimeoutMs,
      });
      if (!res.ok || !this.isValidImageResponse(res)) {
        return staleFallback
          ? { data: staleFallback, contentType: "image/png", cacheStatus: "stale" }
          : null;
      }

      const data = Buffer.from(res.body);
      try {
        await this.writeLocalAtomic(filePath, data);
        this.maybeScheduleEviction();
      } catch (writeErr) {
        this.logger.warn(`tile cache write failed (${coord.z}/${coord.x}/${coord.y}): ${errorMessage(writeErr)}`);
      }

      return {
        data,
        contentType: res.contentType.split(";")[0]?.trim() || "image/png",
        cacheStatus: "miss",
      };
    } catch {
      // Offline / DNS / timeout: always serve stale cached tile if we have one.
      return staleFallback
        ? { data: staleFallback, contentType: "image/png", cacheStatus: "stale" }
        : null;
    }
  }

  private isValidImageResponse(res: UpstreamTileResponse): boolean {
    if (res.body.byteLength === 0 || res.body.byteLength > MAX_TILE_BYTES) return false;
    const type = res.contentType.toLowerCase();
    return type.startsWith("image/");
  }

  private async readLocal(
    filePath: string,
  ): Promise<{ data: Buffer; fresh: boolean } | null> {
    try {
      const [stat, data] = await Promise.all([fs.stat(filePath), fs.readFile(filePath)]);
      if (!stat.isFile() || data.byteLength === 0) return null;
      const age = this.now() - stat.mtimeMs;
      return { data, fresh: age <= this.ttlMs };
    } catch {
      return null;
    }
  }

  private async writeLocalAtomic(filePath: string, data: Buffer): Promise<void> {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmp, data);
    await fs.rename(tmp, filePath);
  }

  private maybeScheduleEviction(): void {
    this.writeCounter += 1;
    // Check directory footprint periodically instead of scanning on every single tile write.
    if (this.writeCounter % 50 === 0) {
      void this.evictIfNeeded();
    }
  }

  private async collectCachedFiles(): Promise<CachedFileInfo[]> {
    const out: CachedFileInfo[] = [];
    const walk = async (dir: string, depth: number): Promise<void> => {
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory() && depth < 4) {
          await walk(full, depth + 1);
        } else if (entry.isFile() && entry.name.endsWith(".png")) {
          try {
            const stat = await fs.stat(full);
            out.push({ filePath: full, size: stat.size, mtimeMs: stat.mtimeMs });
          } catch {
            // ignore concurrent delete
          }
        }
      }
    };
    await walk(this.cacheDir, 0);
    return out;
  }
}
