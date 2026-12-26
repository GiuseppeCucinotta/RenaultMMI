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

import { createLogger, errorMessage, type Logger } from "../../shared/logger.js";
import {
  DEFAULT_TANK_LITERS,
  FUEL_LEVEL_RAW_FULL,
  VALID_ABS_SPEED_BRAKE,
  VALID_ENGINE,
  type VehicleServiceState,
} from "../../shared/vehicle-types.js";
import type { SampleListener, TelemetrySource } from "../ports.js";
import type { VehicleSample } from "../types.js";
import { estimateTankLiters } from "./can-udp.js";

export const DEFAULT_SAMPLE_INTERVAL_MS = 1000;
export const DEFAULT_RECONNECT_BASE_MS = 500;
export const DEFAULT_RECONNECT_MAX_MS = 10_000;

export interface VehicleServiceTelemetryOptions {
  /** Base URL of `vehicle-service`, e.g. `"http://127.0.0.1:4600"`. */
  baseUrl: string;
  /** Minimum interval in ms between emitted `VehicleSample`s. Default: `1000`. */
  sampleIntervalMs?: number;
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
 * {@link TelemetrySource} backed by `vehicle-service`'s SSE `/api/events`
 * stream.
 */
export class VehicleServiceTelemetrySource implements TelemetrySource {
  readonly name = "vehicle-service";

  private readonly eventsUrl: URL;
  private readonly sampleIntervalMs: number;
  private readonly tankCapacityLiters: number;
  private readonly fuelLevelRawFull: number;
  private readonly reconnectBaseMs: number;
  private readonly reconnectMaxMs: number;
  private readonly now: () => number;
  private readonly logger: Logger;
  private readonly listeners = new Set<SampleListener<VehicleSample>>();

  private running = false;
  private req: http.ClientRequest | null = null;
  private res: http.IncomingMessage | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private retryCount = 0;
  private lastEmitAt: number | null = null;
  private lastEmittedSampleTs: number | null = null;

  constructor(options: VehicleServiceTelemetryOptions) {
    const base = options.baseUrl.replace(/\/+$/, "");
    this.eventsUrl = new URL(`${base}/api/events`);
    this.sampleIntervalMs = options.sampleIntervalMs ?? DEFAULT_SAMPLE_INTERVAL_MS;
    this.tankCapacityLiters = options.tankCapacityLiters ?? DEFAULT_TANK_LITERS;
    this.fuelLevelRawFull = options.fuelLevelRawFull ?? FUEL_LEVEL_RAW_FULL;
    this.reconnectBaseMs = options.reconnectBaseMs ?? DEFAULT_RECONNECT_BASE_MS;
    this.reconnectMaxMs = options.reconnectMaxMs ?? DEFAULT_RECONNECT_MAX_MS;
    this.now = options.now ?? Date.now;
    this.logger = options.logger ?? createLogger("trip-vehicle-client");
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
    this.retryCount = 0;
  }

  onSample(listener: SampleListener<VehicleSample>): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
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
    if (
      this.lastEmitAt !== null &&
      this.sampleIntervalMs > 0 &&
      nowMs - this.lastEmitAt < this.sampleIntervalMs
    ) {
      return;
    }

    this.lastEmitAt = nowMs;
    this.lastEmittedSampleTs = sample.timestamp;
    for (const listener of this.listeners) {
      listener(sample);
    }
  }

  private teardownConnection(): void {
    const res = this.res;
    const req = this.req;
    this.res = null;
    this.req = null;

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
