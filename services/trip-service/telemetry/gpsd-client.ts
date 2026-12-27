/**
 * TCP JSON client adapter connecting `trip-service` to `gpsd` (default
 * `127.0.0.1:2947`) with zero external dependencies.
 *
 * Uses Node's built-in `node:net` socket to issue
 * `?WATCH={"enable":true,"json":true}\n` and stream NDJSON `TPV` reports into
 * `LocationSample`s for `TripEngine`, with exponential reconnect backoff,
 * quiet unavailability logging, and clean teardown on `stop()`.
 */

import net from "node:net";

import { createLogger, errorMessage, type Logger } from "@shared/logger.js";
import type { LocationSource, SampleListener } from "../ports.js";
import type { LocationSample } from "../types.js";

export const DEFAULT_GPSD_HOST = "127.0.0.1";
export const DEFAULT_GPSD_PORT = 2947;
export const DEFAULT_GPSD_SAMPLE_INTERVAL_MS = 500;
export const DEFAULT_GPSD_RECONNECT_BASE_MS = 500;
export const DEFAULT_GPSD_RECONNECT_MAX_MS = 10_000;

const WATCH_COMMAND = '?WATCH={"enable":true,"json":true}\n';
const MPS_TO_KMH = 3.6;

export interface GpsdLocationOptions {
  /** Hostname or IP where `gpsd` listens. Default: `"127.0.0.1"`. */
  host?: string;
  /** TCP port where `gpsd` listens. Default: `2947`. */
  port?: number;
  /**
   * Minimum interval in ms between emitted `LocationSample`s (`0` = emit every
   * fix). Default: `500` (~2 Hz, well inside the 1–5 Hz target).
   */
  sampleIntervalMs?: number;
  /** Initial reconnect delay in ms after disconnect or error. Default: `500`. */
  reconnectBaseMs?: number;
  /** Maximum reconnect delay in ms. Default: `10_000`. */
  reconnectMaxMs?: number;
  /** Injectable wall clock for deterministic tests. Default: `Date.now`. */
  now?: () => number;
  logger?: Logger;
}

function parseGpsdTimestamp(raw: unknown, fallbackMs: number): number {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    // gpsd older protocols occasionally emit epoch seconds as float.
    return raw > 1e11 ? Math.round(raw) : Math.round(raw * 1000);
  }
  if (typeof raw === "string" && raw.length > 0) {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallbackMs;
}

function normalizeHeading(raw: unknown): number | null {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  const wrapped = ((raw % 360) + 360) % 360;
  return wrapped === 360 ? 0 : wrapped;
}

/**
 * Pure translation from one parsed `gpsd` JSON report to a `TripEngine`
 * {@link LocationSample}. Returns `null` for non-`TPV` frames, missing/invalid
 * fixes (`mode < 2`), or out-of-range coordinates.
 */
export function tpvToLocationSample(
  raw: unknown,
  nowMs: number,
): LocationSample | null {
  if (typeof raw !== "object" || raw === null) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.class !== "TPV") return null;

  const mode = typeof obj.mode === "number" && Number.isFinite(obj.mode) ? obj.mode : 0;
  if (mode < 2) return null;

  const lat = obj.lat;
  const lon = obj.lon;
  if (
    typeof lat !== "number" ||
    typeof lon !== "number" ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < -90 ||
    lat > 90 ||
    lon < -180 ||
    lon > 180
  ) {
    return null;
  }

  const speedKmh =
    typeof obj.speed === "number" && Number.isFinite(obj.speed) && obj.speed >= 0
      ? obj.speed * MPS_TO_KMH
      : null;

  return {
    timestamp: parseGpsdTimestamp(obj.time, nowMs),
    lat,
    lon,
    speedKmh,
    headingDeg: normalizeHeading(obj.track),
    fixQuality: Math.trunc(mode),
  };
}

/** Safe NDJSON line parser wrapping {@link tpvToLocationSample}. */
export function parseGpsdLine(line: string, nowMs: number): LocationSample | null {
  const trimmed = line.trim();
  if (trimmed.length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  return tpvToLocationSample(parsed, nowMs);
}

/**
 * {@link LocationSource} backed by a `gpsd` TCP JSON stream.
 */
export class GpsdLocationSource implements LocationSource {
  readonly name = "gpsd";

  private readonly host: string;
  private readonly port: number;
  private readonly sampleIntervalMs: number;
  private readonly reconnectBaseMs: number;
  private readonly reconnectMaxMs: number;
  private readonly now: () => number;
  private readonly logger: Logger;
  private readonly listeners = new Set<SampleListener<LocationSample>>();

  private running = false;
  private connected = false;
  private warnedUnavailable = false;
  private socket: net.Socket | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private retryCount = 0;
  private lastEmitAt: number | null = null;
  private lastEmittedSampleTs: number | null = null;
  private lastFixTimestamp: number | null = null;

  constructor(options: GpsdLocationOptions = {}) {
    this.host = options.host ?? DEFAULT_GPSD_HOST;
    this.port = options.port ?? DEFAULT_GPSD_PORT;
    this.sampleIntervalMs = options.sampleIntervalMs ?? DEFAULT_GPSD_SAMPLE_INTERVAL_MS;
    this.reconnectBaseMs = options.reconnectBaseMs ?? DEFAULT_GPSD_RECONNECT_BASE_MS;
    this.reconnectMaxMs = options.reconnectMaxMs ?? DEFAULT_GPSD_RECONNECT_MAX_MS;
    this.now = options.now ?? Date.now;
    this.logger = options.logger ?? createLogger("trip-gpsd");
  }

  get isConnected(): boolean {
    return this.connected;
  }

  get lastFixAt(): number | null {
    return this.lastFixTimestamp;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.retryCount = 0;
    this.connect();
  }

  stop(): void {
    if (!this.running && !this.socket && !this.reconnectTimer) return;
    this.running = false;
    this.connected = false;
    this.clearReconnectTimer();
    this.teardownSocket();
    this.lastEmitAt = null;
    this.lastEmittedSampleTs = null;
    this.retryCount = 0;
    this.warnedUnavailable = false;
  }

  onSample(listener: SampleListener<LocationSample>): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /* ------------------------------- internals ----------------------------- */

  private connect(): void {
    if (!this.running) return;
    this.teardownSocket();

    const socket = net.createConnection({ host: this.host, port: this.port });
    this.socket = socket;
    socket.setEncoding("utf8");
    socket.setKeepAlive(true, 15_000);

    let buffer = "";

    socket.on("connect", () => {
      if (!this.running || this.socket !== socket) {
        socket.destroy();
        return;
      }
      this.connected = true;
      this.retryCount = 0;
      if (this.warnedUnavailable) {
        this.logger.log(`gpsd reconnected (${this.host}:${this.port})`);
        this.warnedUnavailable = false;
      }
      socket.write(WATCH_COMMAND);
    });

    socket.on("data", (chunk: string) => {
      if (!this.running || this.socket !== socket) return;
      buffer += chunk;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        this.handleLine(line);
      }
    });

    const handleDisconnect = (reason?: string): void => {
      if (!this.running || this.socket !== socket) return;
      const wasConnected = this.connected;
      this.connected = false;
      this.teardownSocket();
      if (wasConnected || !this.warnedUnavailable) {
        this.warnedUnavailable = true;
        this.logger.warn(
          `gpsd unavailable at ${this.host}:${this.port}${reason ? ` (${reason})` : ""}; retrying`,
        );
      }
      this.scheduleReconnect();
    };

    socket.on("error", (err: Error) => {
      handleDisconnect(errorMessage(err));
    });

    socket.on("end", () => {
      handleDisconnect("connection closed");
    });

    socket.on("close", () => {
      handleDisconnect();
    });
  }

  private handleLine(line: string): void {
    const nowMs = this.now();
    const sample = parseGpsdLine(line, nowMs);
    if (!sample) return;

    if (this.lastEmittedSampleTs !== null && sample.timestamp <= this.lastEmittedSampleTs) {
      return;
    }
    if (
      this.lastEmitAt !== null &&
      this.sampleIntervalMs > 0 &&
      nowMs - this.lastEmitAt < this.sampleIntervalMs
    ) {
      return;
    }

    this.lastEmitAt = nowMs;
    this.lastEmittedSampleTs = sample.timestamp;
    this.lastFixTimestamp = sample.timestamp;

    for (const listener of this.listeners) {
      listener(sample);
    }
  }

  private teardownSocket(): void {
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.removeAllListeners();
      socket.destroy();
    }
  }

  private scheduleReconnect(): void {
    if (!this.running || this.reconnectTimer) return;
    const delay = Math.min(
      this.reconnectMaxMs,
      this.reconnectBaseMs * Math.pow(2, this.retryCount),
    );
    this.retryCount += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
    this.reconnectTimer.unref();
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }
}
