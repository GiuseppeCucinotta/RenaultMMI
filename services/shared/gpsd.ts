/**
 * Shared TCP JSON client adapter for `gpsd` (default `127.0.0.1:2947`) with
 * zero external dependencies.
 *
 * Used by both `vehicle-service` (central GNSS fan-out over SSE) and
 * `trip-service` (direct fallback when `TRIP_GPSD_HOST` is explicitly set).
 *
 * Hardened for Raspberry Pi 5 automotive operation:
 *  - Monotonic rate limiting (immune to backward NTP/`chrony` wall-clock steps).
 *  - 64 KiB NDJSON line buffer cap to prevent unbounded memory growth.
 *  - Socket read idle timeout (`60 s` default) so half-open TCP links recover fast.
 *  - Fix-quality and glitch filtering (`status === 0`, Null Island `(0, 0)`,
 *    epoch `<= 0` timestamps, horizontal error spikes `epx`/`epy > 100 m`).
 *  - Listener exception isolation so a failing subscriber never aborts chunk parsing.
 */

import net from "node:net";
import { performance } from "node:perf_hooks";

import { createLogger, errorMessage, type Logger } from "./logger.js";

export const DEFAULT_GPSD_HOST = "127.0.0.1";
export const DEFAULT_GPSD_PORT = 2947;
export const DEFAULT_GPSD_SAMPLE_INTERVAL_MS = 500;
export const DEFAULT_GPSD_RECONNECT_BASE_MS = 500;
export const DEFAULT_GPSD_RECONNECT_MAX_MS = 10_000;
export const DEFAULT_GPSD_READ_TIMEOUT_MS = 60_000;
export const MAX_GPSD_LINE_BYTES = 65_536;
export const MAX_GPSD_HORIZONTAL_ERROR_M = 100;

const WATCH_COMMAND = '?WATCH={"enable":true,"json":true}\n';
const MPS_TO_KMH = 3.6;

/** `0` = unknown, `1` = no fix, `2` = 2D fix, `3` = 3D fix. */
export type GpsdFixMode = 0 | 1 | 2 | 3;

/** Structurally identical to `trip-service`'s `LocationSample`. */
export interface GpsdLocationSample {
  timestamp: number;
  lat: number;
  lon: number;
  speedKmh: number | null;
  headingDeg: number | null;
  fixQuality: number | null;
}

export type GpsdSampleListener = (sample: GpsdLocationSample) => void;

export interface GpsdStatus {
  connected: boolean;
  devicePresent: boolean;
  fixMode: GpsdFixMode;
  lastSample: GpsdLocationSample | null;
  lastFixAt: number | null;
}

export type GpsdStatusListener = (status: GpsdStatus) => void;

export interface GpsdLocationOptions {
  /** Hostname or IP where `gpsd` listens. Default: `"127.0.0.1"`. */
  host?: string;
  /** TCP port where `gpsd` listens. Default: `2947`. */
  port?: number;
  /**
   * Minimum interval in ms between emitted samples (`0` = emit every fix).
   * Default: `500` (~2 Hz, well inside the 1–5 Hz target).
   */
  sampleIntervalMs?: number;
  /** Initial reconnect delay in ms after disconnect or error. Default: `500`. */
  reconnectBaseMs?: number;
  /** Maximum reconnect delay in ms. Default: `10_000`. */
  reconnectMaxMs?: number;
  /** Socket read idle timeout in ms (`0` disables). Default: `60_000`. */
  readTimeoutMs?: number;
  /** Maximum buffered NDJSON line length in bytes before reconnect. Default: `65_536`. */
  maxLineBytes?: number;
  /** Injectable wall clock for deterministic tests. Default: `Date.now`. */
  now?: () => number;
  /**
   * Injectable monotonic clock for rate limiting. Defaults to `performance.now()`
   * in production, or `options.now` when a test supplies a custom `now` clock.
   */
  monotonicNow?: () => number;
  logger?: Logger;
}

function parseGpsdTimestamp(raw: unknown, fallbackMs: number): number {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    if (raw <= 0) return fallbackMs;
    // gpsd older protocols occasionally emit epoch seconds as float.
    return raw > 1e11 ? Math.round(raw) : Math.round(raw * 1000);
  }
  if (typeof raw === "string" && raw.length > 0) {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return fallbackMs;
}

function normalizeHeading(raw: unknown): number | null {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  const wrapped = ((raw % 360) + 360) % 360;
  return wrapped === 360 ? 0 : wrapped;
}

function hasExcessiveError(raw: unknown): boolean {
  return (
    typeof raw === "number" &&
    Number.isFinite(raw) &&
    raw > MAX_GPSD_HORIZONTAL_ERROR_M
  );
}

/**
 * Pure translation from one parsed `gpsd` JSON report to a
 * {@link GpsdLocationSample}. Returns `null` for non-`TPV` frames,
 * missing/invalid fixes (`mode < 2` or `status === 0`), Null Island `(0, 0)`,
 * out-of-range coordinates, or horizontal error spikes (`epx`/`epy > 100 m`).
 */
export function tpvToLocationSample(
  raw: unknown,
  nowMs: number,
): GpsdLocationSample | null {
  if (typeof raw !== "object" || raw === null) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.class !== "TPV") return null;

  const mode = typeof obj.mode === "number" && Number.isFinite(obj.mode) ? obj.mode : 0;
  if (mode < 2) return null;

  // In gpsd TPV, numeric status === 0 explicitly indicates STATUS_UNK / invalid fix.
  if (typeof obj.status === "number" && obj.status === 0) return null;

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

  // Reject Null Island cold-boot glitch.
  if (lat === 0 && lon === 0) return null;

  // Reject severe horizontal dilution / multipath spikes (>100 m).
  if (hasExcessiveError(obj.epx) || hasExcessiveError(obj.epy)) return null;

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
export function parseGpsdLine(line: string, nowMs: number): GpsdLocationSample | null {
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
 * Streaming TCP client backed by `gpsd`'s JSON protocol.
 */
export class GpsdLocationSource {
  readonly name = "gpsd";

  private readonly host: string;
  private readonly port: number;
  private readonly sampleIntervalMs: number;
  private readonly reconnectBaseMs: number;
  private readonly reconnectMaxMs: number;
  private readonly readTimeoutMs: number;
  private readonly maxLineBytes: number;
  private readonly now: () => number;
  private readonly rateClock: () => number;
  private readonly logger: Logger;
  private readonly listeners = new Set<GpsdSampleListener>();
  private readonly statusListeners = new Set<GpsdStatusListener>();

  private running = false;
  private connected = false;
  private devicePresent = false;
  private fixMode: GpsdFixMode = 0;
  private lastSampleValue: GpsdLocationSample | null = null;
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
    this.readTimeoutMs = options.readTimeoutMs ?? DEFAULT_GPSD_READ_TIMEOUT_MS;
    this.maxLineBytes = options.maxLineBytes ?? MAX_GPSD_LINE_BYTES;
    this.now = options.now ?? Date.now;
    this.rateClock =
      options.monotonicNow ?? (options.now ? options.now : () => performance.now());
    this.logger = options.logger ?? createLogger("trip-gpsd");
  }

  get isConnected(): boolean {
    return this.connected;
  }

  get lastFixAt(): number | null {
    return this.lastFixTimestamp;
  }

  status(): GpsdStatus {
    return {
      connected: this.connected,
      devicePresent: this.devicePresent,
      fixMode: this.fixMode,
      lastSample: this.lastSampleValue,
      lastFixAt: this.lastFixTimestamp,
    };
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.retryCount = 0;
    this.connect();
  }

  stop(): void {
    if (!this.running && !this.socket && !this.reconnectTimer) return;
    const hadStatus = this.connected || this.devicePresent || this.fixMode !== 0;
    this.running = false;
    this.connected = false;
    this.devicePresent = false;
    this.fixMode = 0;
    this.lastSampleValue = null;
    this.clearReconnectTimer();
    this.teardownSocket();
    this.lastEmitAt = null;
    this.lastEmittedSampleTs = null;
    this.retryCount = 0;
    this.warnedUnavailable = false;
    if (hadStatus) {
      this.emitStatusChange();
    }
  }

  onSample(listener: GpsdSampleListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  onStatusChange(listener: GpsdStatusListener): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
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

    const handleDisconnect = (reason?: string): void => {
      if (!this.running || this.socket !== socket) return;
      const wasConnected = this.connected;
      const hadStatus = this.connected || this.devicePresent || this.fixMode !== 0;
      this.connected = false;
      this.devicePresent = false;
      this.fixMode = 0;
      this.teardownSocket();
      if (wasConnected || !this.warnedUnavailable) {
        this.warnedUnavailable = true;
        this.logger.warn(
          `gpsd unavailable at ${this.host}:${this.port}${reason ? ` (${reason})` : ""}; retrying`,
        );
      }
      if (hadStatus) {
        this.emitStatusChange();
      }
      this.scheduleReconnect();
    };

    if (this.readTimeoutMs > 0) {
      socket.setTimeout(this.readTimeoutMs);
      socket.on("timeout", () => {
        handleDisconnect(`read timeout after ${this.readTimeoutMs} ms`);
      });
    }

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
      this.emitStatusChange();
    });

    socket.on("data", (chunk: string) => {
      if (!this.running || this.socket !== socket) return;

      if (
        !chunk.includes("\n") &&
        Buffer.byteLength(buffer, "utf8") + Buffer.byteLength(chunk, "utf8") >
          this.maxLineBytes
      ) {
        buffer = "";
        handleDisconnect(`line buffer exceeded ${this.maxLineBytes} bytes`);
        return;
      }

      buffer += chunk;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";

      if (Buffer.byteLength(buffer, "utf8") > this.maxLineBytes) {
        buffer = "";
        handleDisconnect(`line buffer exceeded ${this.maxLineBytes} bytes`);
        return;
      }

      for (const line of lines) {
        if (Buffer.byteLength(line, "utf8") > this.maxLineBytes) {
          buffer = "";
          handleDisconnect(`line exceeded ${this.maxLineBytes} bytes`);
          return;
        }
        this.handleLine(line);
        if (!this.running || this.socket !== socket) return;
      }
    });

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
    const trimmed = line.trim();
    if (trimmed.length === 0) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (typeof parsed !== "object" || parsed === null) return;
    const obj = parsed as Record<string, unknown>;

    if (obj.class === "DEVICES") {
      if (Array.isArray(obj.devices)) {
        const nextPresent = obj.devices.length > 0;
        const nextMode: GpsdFixMode = nextPresent ? this.fixMode : 0;
        if (nextPresent !== this.devicePresent || nextMode !== this.fixMode) {
          this.devicePresent = nextPresent;
          this.fixMode = nextMode;
          this.emitStatusChange();
        }
      }
      return;
    }

    if (obj.class === "DEVICE") {
      const nextPresent =
        "activated" in obj
          ? Boolean(obj.activated)
          : typeof obj.path === "string" && obj.path.length > 0;
      const nextMode: GpsdFixMode = nextPresent ? this.fixMode : 0;
      if (nextPresent !== this.devicePresent || nextMode !== this.fixMode) {
        this.devicePresent = nextPresent;
        this.fixMode = nextMode;
        this.emitStatusChange();
      }
      return;
    }

    if (obj.class !== "TPV") return;

    const nowMs = this.now();
    const sample = tpvToLocationSample(obj, nowMs);
    const rawMode =
      typeof obj.mode === "number" && Number.isFinite(obj.mode) ? Math.trunc(obj.mode) : 0;

    const prevPresent = this.devicePresent;
    const prevMode = this.fixMode;
    this.devicePresent = true;
    if (sample !== null) {
      this.fixMode = sample.fixQuality === 3 ? 3 : 2;
    } else if (rawMode === 0 || rawMode === 1) {
      this.fixMode = rawMode;
    } else if (typeof obj.status === "number" && obj.status === 0) {
      this.fixMode = 1;
    }
    const statusChanged = this.devicePresent !== prevPresent || this.fixMode !== prevMode;

    if (!sample) {
      if (statusChanged) this.emitStatusChange();
      return;
    }

    const rateNow = this.rateClock();
    if (this.lastEmittedSampleTs !== null && sample.timestamp <= this.lastEmittedSampleTs) {
      if (statusChanged) this.emitStatusChange();
      return;
    }
    if (this.lastEmitAt !== null && this.sampleIntervalMs > 0) {
      const elapsed = rateNow - this.lastEmitAt;
      if (elapsed >= 0 && elapsed < this.sampleIntervalMs) {
        if (statusChanged) this.emitStatusChange();
        return;
      }
    }

    this.lastEmitAt = rateNow;
    this.lastEmittedSampleTs = sample.timestamp;
    this.lastFixTimestamp = sample.timestamp;
    this.lastSampleValue = sample;

    for (const listener of this.listeners) {
      try {
        listener(sample);
      } catch (err) {
        this.logger.warn(`gpsd sample listener failed: ${errorMessage(err)}`);
      }
    }

    if (statusChanged) {
      this.emitStatusChange();
    }
  }

  private emitStatusChange(): void {
    const snapshot = this.status();
    for (const listener of this.statusListeners) {
      try {
        listener(snapshot);
      } catch (err) {
        this.logger.warn(`gpsd status listener failed: ${errorMessage(err)}`);
      }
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
