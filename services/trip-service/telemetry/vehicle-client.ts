/**
 * SSE client adapter connecting `trip-service` to `vehicle-service` over
 * loopback HTTP (`GET /api/events`) with zero external dependencies.
 *
 * Uses Node's built-in `http` / `https` streaming client to parse Server-Sent
 * Events frames, translating {@link VehicleServiceState} snapshots into
 * ~1 Hz {@link VehicleSample}s for `TripEngine`, with exponential reconnect
 * backoff and clean abort on `stop()`.
 */

import http from "node:http";
import https from "node:https";

import { createLogger, errorMessage, type Logger } from "@shared/logger.js";
import {
  DEFAULT_TANK_LITERS,
  FUEL_LEVEL_RAW_FULL,
  VALID_ABS_SPEED_BRAKE,
  VALID_ENGINE,
  type VehicleServiceState,
} from "@shared/vehicle-types.js";
import type { EcoTelemetrySample } from "../eco/model.js";
import type { LocationSource, SampleListener, TelemetrySource } from "../ports.js";
import type { LocationSample, VehicleSample } from "../types.js";
import { estimateTankLiters } from "./can-udp.js";

export const DEFAULT_SAMPLE_INTERVAL_MS = 1000;
export const DEFAULT_ECO_SAMPLE_INTERVAL_MS = 250;
export const DEFAULT_RECONNECT_BASE_MS = 500;
export const DEFAULT_RECONNECT_MAX_MS = 10_000;

export interface VehicleLocationSource extends LocationSource {
  readonly isConnected: boolean;
  onStatusChange(listener: (connected: boolean) => void): () => void;
}

export interface VehicleServiceTelemetryOptions {
  /** Base URL of `vehicle-service`, e.g. `"http://127.0.0.1:4600"`. */
  baseUrl: string;
  /** Minimum interval in ms between emitted `VehicleSample`s. Default: `1000`. */
  sampleIntervalMs?: number;
  /** Minimum interval in ms between emitted `EcoTelemetrySample`s. Default: `250`. */
  ecoSampleIntervalMs?: number;
  /** Tank capacity in litres for converting `fuelLevelRaw`. Default: `50`. */
  tankCapacityLiters?: number;
  /** Raw `FUEL_LEVEL_RAW` representing a full tank. Default: `56`. */
  fuelLevelRawFull?: number;
  /** Initial reconnect delay in ms after disconnect or error. Default: `500`. */
  reconnectBaseMs?: number;
  /** Maximum reconnect delay in ms. Default: `10_000`. */
  reconnectMaxMs?: number;
  /** Injectable wall clock for deterministic tests. Default: `Date.now`. */
  now?: () => number;
  logger?: Logger;
}

/**
 * Pure translation from one `vehicle-service` state frame to a `TripEngine`
 * {@link VehicleSample}. Returns `null` while `vehicle-service` is disconnected
 * (no live CAN packets).
 */
export function vehicleStateToSample(
  state: VehicleServiceState,
  timestampMs: number,
  tankCapacityLiters: number = DEFAULT_TANK_LITERS,
  fuelLevelRawFull: number = FUEL_LEVEL_RAW_FULL,
): VehicleSample | null {
  if (!state || !state.connected || !state.vehicle) return null;
  const v = state.vehicle;
  const hasEngine = (state.validMask & VALID_ENGINE) !== 0;
  const hasAbsSpeed = (state.validMask & VALID_ABS_SPEED_BRAKE) !== 0;
  const timestamp =
    typeof state.lastPacketAt === "number" && Number.isFinite(state.lastPacketAt)
      ? state.lastPacketAt
      : timestampMs;

  return {
    timestamp,
    odometerKm:
      typeof state.odometerKm === "number" &&
      Number.isFinite(state.odometerKm) &&
      state.odometerKm >= 0
        ? state.odometerKm
        : null,
    speedKmh: hasAbsSpeed && Number.isFinite(v.speedKmh) ? v.speedKmh : null,
    fuelLevelLiters: estimateTankLiters(
      v.fuelLevelRaw,
      tankCapacityLiters,
      fuelLevelRawFull,
    ),
    fuelFlowLph:
      typeof v.fuelRateLph === "number" && Number.isFinite(v.fuelRateLph)
        ? v.fuelRateLph
        : null,
    ignition: Boolean(v.engineRunning),
    engineRpm: hasEngine && Number.isFinite(v.rpm) ? v.rpm : null,
  };
}

/**
 * Pure translation from one `vehicle-service` state frame to a high-rate
 * {@link EcoTelemetrySample} for `EcoTracker`.
 */
export function vehicleStateToEcoSample(
  state: VehicleServiceState,
  timestampMs: number,
): EcoTelemetrySample | null {
  if (!state || !state.connected || !state.vehicle) return null;
  const v = state.vehicle;
  const hasEngine = (state.validMask & VALID_ENGINE) !== 0;
  const hasAbsSpeed = (state.validMask & VALID_ABS_SPEED_BRAKE) !== 0;
  const timestamp =
    typeof state.lastPacketAt === "number" && Number.isFinite(state.lastPacketAt)
      ? state.lastPacketAt
      : timestampMs;

  return {
    timestamp,
    engineRunning: Boolean(v.engineRunning),
    speedKmh: hasAbsSpeed && Number.isFinite(v.speedKmh) ? v.speedKmh : null,
    rpm: hasEngine && Number.isFinite(v.rpm) ? v.rpm : null,
    throttlePct:
      hasEngine && typeof v.pedals?.throttlePct === "number" && Number.isFinite(v.pedals.throttlePct)
        ? v.pedals.throttlePct
        : null,
    brake: Boolean(v.pedals?.brake),
    clutch: Boolean(v.pedals?.clutch),
    fuelRateLph:
      typeof v.fuelRateLph === "number" && Number.isFinite(v.fuelRateLph) ? v.fuelRateLph : null,
    coolantTempC:
      typeof v.coolantTempC === "number" && Number.isFinite(v.coolantTempC) ? v.coolantTempC : null,
    airConditioning: Boolean(v.climate?.airConditioning),
    rearDefroster: Boolean(v.climate?.rearDefroster),
  };
}

/**
 * Pure translation from `vehicle-service`'s optional `state.gps` snapshot to a
 * `TripEngine` {@link LocationSample}. Prefers `receivedAt` (local aligned
 * epoch ms) over raw GNSS UTC `timestamp` so fixes stay aligned to the local
 * vehicle timeline even when Pi OS clock and GNSS UTC differ.
 */
export function vehicleStateToLocationSample(
  state: VehicleServiceState,
  nowMs: number,
): LocationSample | null {
  const gps = state?.gps;
  if (!gps || !gps.connected || gps.fixMode < 2) return null;
  if (
    typeof gps.lat !== "number" ||
    typeof gps.lon !== "number" ||
    !Number.isFinite(gps.lat) ||
    !Number.isFinite(gps.lon) ||
    gps.lat < -90 ||
    gps.lat > 90 ||
    gps.lon < -180 ||
    gps.lon > 180 ||
    (gps.lat === 0 && gps.lon === 0)
  ) {
    return null;
  }

  const timestamp =
    typeof gps.receivedAt === "number" && Number.isFinite(gps.receivedAt) && gps.receivedAt > 0
      ? gps.receivedAt
      : typeof gps.timestamp === "number" && Number.isFinite(gps.timestamp) && gps.timestamp > 0
        ? gps.timestamp
        : nowMs;

  return {
    timestamp,
    lat: gps.lat,
    lon: gps.lon,
    speedKmh:
      typeof gps.speedKmh === "number" && Number.isFinite(gps.speedKmh) && gps.speedKmh >= 0
        ? gps.speedKmh
        : null,
    headingDeg:
      typeof gps.headingDeg === "number" && Number.isFinite(gps.headingDeg)
        ? gps.headingDeg
        : null,
    fixQuality: gps.fixMode,
  };
}

/**
 * {@link TelemetrySource} backed by `vehicle-service`'s SSE `/api/events`
 * stream. Also fans out optional `state.gps` fixes via {@link onLocation} /
 * {@link asLocationSource} so `trip-service` can share `vehicle-service`'s
 * single `gpsd` TCP connection.
 */
export class VehicleServiceTelemetrySource implements TelemetrySource {
  readonly name = "vehicle-service";

  private readonly eventsUrl: URL;
  private readonly sampleIntervalMs: number;
  private readonly ecoSampleIntervalMs: number;
  private readonly tankCapacityLiters: number;
  private readonly fuelLevelRawFull: number;
  private readonly reconnectBaseMs: number;
  private readonly reconnectMaxMs: number;
  private readonly now: () => number;
  private readonly logger: Logger;
  private readonly listeners = new Set<SampleListener<VehicleSample>>();
  private readonly ecoListeners = new Set<SampleListener<EcoTelemetrySample>>();
  private readonly locationListeners = new Set<SampleListener<LocationSample>>();
  private readonly gpsStatusListeners = new Set<(connected: boolean) => void>();

  private running = false;
  private req: http.ClientRequest | null = null;
  private res: http.IncomingMessage | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private retryCount = 0;
  private lastEmitAt: number | null = null;
  private lastEmittedSampleTs: number | null = null;
  private lastEcoEmitAt: number | null = null;
  private lastEmittedEcoTs: number | null = null;
  private gpsConnectedState = false;
  private lastLocationGpsTs: number | null = null;
  private lastLocationTs: number | null = null;

  constructor(options: VehicleServiceTelemetryOptions) {
    const base = options.baseUrl.replace(/\/+$/, "");
    this.eventsUrl = new URL(`${base}/api/events`);
    this.sampleIntervalMs = options.sampleIntervalMs ?? DEFAULT_SAMPLE_INTERVAL_MS;
    this.ecoSampleIntervalMs = options.ecoSampleIntervalMs ?? DEFAULT_ECO_SAMPLE_INTERVAL_MS;
    this.tankCapacityLiters = options.tankCapacityLiters ?? DEFAULT_TANK_LITERS;
    this.fuelLevelRawFull = options.fuelLevelRawFull ?? FUEL_LEVEL_RAW_FULL;
    this.reconnectBaseMs = options.reconnectBaseMs ?? DEFAULT_RECONNECT_BASE_MS;
    this.reconnectMaxMs = options.reconnectMaxMs ?? DEFAULT_RECONNECT_MAX_MS;
    this.now = options.now ?? Date.now;
    this.logger = options.logger ?? createLogger("trip-vehicle-client");
  }

  get isGpsConnected(): boolean {
    return this.gpsConnectedState;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.retryCount = 0;
    this.connect();
  }

  stop(): void {
    if (!this.running && !this.req && !this.res && !this.reconnectTimer) return;
    this.running = false;
    this.clearReconnectTimer();
    this.teardownConnection();
    this.lastEmitAt = null;
    this.lastEmittedSampleTs = null;
    this.lastEcoEmitAt = null;
    this.lastEmittedEcoTs = null;
    this.lastLocationGpsTs = null;
    this.lastLocationTs = null;
    this.retryCount = 0;
  }

  onSample(listener: SampleListener<VehicleSample>): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  onEcoSample(listener: SampleListener<EcoTelemetrySample>): () => void {
    this.ecoListeners.add(listener);
    return () => {
      this.ecoListeners.delete(listener);
    };
  }

  onLocation(listener: SampleListener<LocationSample>): () => void {
    this.locationListeners.add(listener);
    return () => {
      this.locationListeners.delete(listener);
    };
  }

  onGpsStatusChange(listener: (connected: boolean) => void): () => void {
    this.gpsStatusListeners.add(listener);
    return () => {
      this.gpsStatusListeners.delete(listener);
    };
  }

  /**
   * Returns a {@link LocationSource} view over the same SSE stream so
   * `TripService` can ingest GNSS fixes fanned out by `vehicle-service`
   * without opening a second TCP connection to `gpsd`.
   */
  asLocationSource(): VehicleLocationSource {
    const parent = this;
    const adapterListeners = new Set<SampleListener<LocationSample>>();
    let active = false;
    let unsubscribeParent: (() => void) | null = null;

    return {
      name: "vehicle-service-gps",
      get isConnected(): boolean {
        return parent.isGpsConnected;
      },
      start(): void {
        if (active) return;
        active = true;
        unsubscribeParent = parent.onLocation((sample) => {
          if (!active) return;
          for (const listener of adapterListeners) {
            listener(sample);
          }
        });
        parent.start();
      },
      stop(): void {
        if (!active) return;
        active = false;
        unsubscribeParent?.();
        unsubscribeParent = null;
      },
      onSample(listener: SampleListener<LocationSample>): () => void {
        adapterListeners.add(listener);
        return () => {
          adapterListeners.delete(listener);
        };
      },
      onStatusChange(listener: (connected: boolean) => void): () => void {
        return parent.onGpsStatusChange(listener);
      },
    };
  }

  /* ------------------------------- internals ----------------------------- */

  private connect(): void {
    if (!this.running) return;
    this.teardownConnection();

    const transport = this.eventsUrl.protocol === "https:" ? https : http;
    const req = transport.get(
      this.eventsUrl,
      {
        headers: {
          Accept: "text/event-stream",
          "Cache-Control": "no-cache",
        },
      },
      (res) => {
        if (!this.running || this.req !== req) {
          res.resume();
          return;
        }

        if (res.statusCode !== 200) {
          this.logger.warn(
            `vehicle-service SSE returned status ${res.statusCode ?? "unknown"}; retrying`,
          );
          res.resume();
          this.teardownConnection();
          this.scheduleReconnect();
          return;
        }

        this.retryCount = 0;
        this.res = res;
        res.setEncoding("utf8");

        let buffer = "";
        res.on("data", (chunk: string) => {
          if (!this.running || this.req !== req) return;
          buffer += chunk;
          const blocks = buffer.split(/\r?\n\r?\n/);
          buffer = blocks.pop() ?? "";
          for (const block of blocks) {
            this.processSseBlock(block);
          }
        });

        const handleDisconnect = (): void => {
          if (!this.running || this.req !== req) return;
          this.teardownConnection();
          this.scheduleReconnect();
        };

        res.on("end", handleDisconnect);
        res.on("close", handleDisconnect);
        res.on("error", (err: Error) => {
          if (!this.running || this.req !== req) return;
          this.logger.warn(`vehicle-service SSE stream error: ${errorMessage(err)}`);
          handleDisconnect();
        });
      },
    );

    this.req = req;
    req.on("error", (err: Error) => {
      if (!this.running || this.req !== req) return;
      this.logger.warn(`vehicle-service unavailable (${errorMessage(err)}); retrying`);
      this.teardownConnection();
      this.scheduleReconnect();
    });
  }

  private processSseBlock(block: string): void {
    const dataLines: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("data:")) {
        const value = line.slice(5);
        dataLines.push(value.startsWith(" ") ? value.slice(1) : value);
      }
    }
    if (dataLines.length === 0) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(dataLines.join("\n"));
    } catch {
      return;
    }

    if (typeof parsed !== "object" || parsed === null) return;
    this.handleState(parsed as VehicleServiceState);
  }

  private handleState(state: VehicleServiceState): void {
    const nowMs = this.now();
    this.handleGpsState(state, nowMs);
    this.handleEcoState(state, nowMs);

    const sample = vehicleStateToSample(
      state,
      nowMs,
      this.tankCapacityLiters,
      this.fuelLevelRawFull,
    );
    if (!sample) return;

    if (this.lastEmittedSampleTs !== null && sample.timestamp <= this.lastEmittedSampleTs) {
      return;
    }
    if (this.lastEmitAt !== null && this.sampleIntervalMs > 0) {
      const elapsed = nowMs - this.lastEmitAt;
      if (elapsed >= 0 && elapsed < this.sampleIntervalMs) {
        return;
      }
    }

    this.lastEmitAt = nowMs;
    this.lastEmittedSampleTs = sample.timestamp;
    for (const listener of this.listeners) {
      try {
        listener(sample);
      } catch (err) {
        this.logger.warn(`vehicle sample listener failed: ${errorMessage(err)}`);
      }
    }
  }

  private handleEcoState(state: VehicleServiceState, nowMs: number): void {
    if (this.ecoListeners.size === 0) return;
    const sample = vehicleStateToEcoSample(state, nowMs);
    if (!sample) return;

    if (this.lastEmittedEcoTs !== null && sample.timestamp <= this.lastEmittedEcoTs) {
      return;
    }
    if (this.lastEcoEmitAt !== null && this.ecoSampleIntervalMs > 0) {
      const elapsed = nowMs - this.lastEcoEmitAt;
      if (elapsed >= 0 && elapsed < this.ecoSampleIntervalMs) {
        return;
      }
    }

    this.lastEcoEmitAt = nowMs;
    this.lastEmittedEcoTs = sample.timestamp;
    for (const listener of this.ecoListeners) {
      try {
        listener(sample);
      } catch (err) {
        this.logger.warn(`vehicle eco sample listener failed: ${errorMessage(err)}`);
      }
    }
  }

  private handleGpsState(state: VehicleServiceState, nowMs: number): void {
    const nextConnected = Boolean(state?.gps?.connected);
    if (nextConnected !== this.gpsConnectedState) {
      this.gpsConnectedState = nextConnected;
      this.emitGpsStatus(nextConnected);
    }

    const loc = vehicleStateToLocationSample(state, nowMs);
    if (!loc) return;

    const gpsTs = state.gps?.timestamp ?? null;
    if (gpsTs !== null && this.lastLocationGpsTs !== null && gpsTs <= this.lastLocationGpsTs) {
      return;
    }
    if (gpsTs === null && this.lastLocationTs !== null && loc.timestamp <= this.lastLocationTs) {
      return;
    }
    if (this.lastLocationTs !== null && loc.timestamp < this.lastLocationTs) {
      return;
    }

    this.lastLocationGpsTs = gpsTs;
    this.lastLocationTs = loc.timestamp;
    for (const listener of this.locationListeners) {
      try {
        listener(loc);
      } catch (err) {
        this.logger.warn(`vehicle location listener failed: ${errorMessage(err)}`);
      }
    }
  }

  private emitGpsStatus(connected: boolean): void {
    for (const listener of this.gpsStatusListeners) {
      try {
        listener(connected);
      } catch (err) {
        this.logger.warn(`vehicle gps status listener failed: ${errorMessage(err)}`);
      }
    }
  }

  private teardownConnection(): void {
    const res = this.res;
    const req = this.req;
    this.res = null;
    this.req = null;

    if (this.gpsConnectedState) {
      this.gpsConnectedState = false;
      this.emitGpsStatus(false);
    }

    if (res) {
      res.removeAllListeners();
      res.destroy();
    }
    if (req) {
      req.removeAllListeners("response");
      req.destroy();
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
