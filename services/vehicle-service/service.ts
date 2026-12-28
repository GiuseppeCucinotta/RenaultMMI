/**
 * The vehicle telemetry service (`:4600`).
 *
 * Owns loopback UDP `127.0.0.1:4000`, decodes binary `VehiclePayloadV2` frames
 * from `can-decoder`, maintains filtered vehicle state and cumulative counters
 * via {@link VehicleCanAccumulator}, and fans out throttled SSE state frames to
 * the renderer and `trip-service`.
 */

import {
  BaseMediaService,
  requireMethod,
  sendJson,
  type RouteTable,
  type ServiceSettings,
} from "../shared/service-http.js";
import {
  GpsdLocationSource,
  type GpsdLocationSample,
  type GpsdStatus,
} from "../shared/gpsd.js";
import { createLogger, type Logger } from "../shared/logger.js";
import type {
  VehicleGpsState,
  VehiclePayloadV2,
  VehicleServiceState,
} from "../shared/vehicle-types.js";
import { VehicleCanAccumulator } from "./accumulator.js";
import type { VehicleConfig } from "./config.js";
import { VehicleUdpReceiver } from "./udp.js";

export interface VehicleRawPacketInfo {
  lastPacketHex: string | null;
  size: number;
  lastPacketAt: number | null;
  frameSeq: number;
}

export interface VehicleServiceOptions {
  logger?: Logger;
  /** Injectable epoch-ms clock for deterministic tests. Default: `Date.now`. */
  now?: () => number;
  /** Optional `gpsd` client for central GNSS fan-out over SSE. */
  gps?: GpsdLocationSource | null;
  settings?: Partial<ServiceSettings>;
  installProcessHandlers?: boolean;
}

export class VehicleService extends BaseMediaService<VehicleServiceState> {
  private readonly config: VehicleConfig;
  private readonly now: () => number;
  private readonly accumulator: VehicleCanAccumulator;
  private readonly udp: VehicleUdpReceiver;
  private readonly gps: GpsdLocationSource | null;

  private lastPacketAt: number | null = null;
  private lastRawPacket: Buffer | null = null;
  private lastBroadcastAt: number | null = null;
  private broadcastTimer: NodeJS.Timeout | null = null;
  private pendingBroadcast = false;
  private disconnectTimer: NodeJS.Timeout | null = null;
  private latestGps: VehicleGpsState | null = null;
  private unsubGpsSample: (() => void) | null = null;
  private unsubGpsStatus: (() => void) | null = null;

  constructor(config: VehicleConfig, options: VehicleServiceOptions = {}) {
    const logger = options.logger ?? createLogger("vehicle");
    super({
      name: "vehicle",
      port: config.port,
      host: config.host,
      logger,
      ...(options.settings ? { settings: options.settings } : {}),
      installProcessHandlers: options.installProcessHandlers,
    });

    this.config = config;
    this.now = options.now ?? Date.now;
    this.accumulator = new VehicleCanAccumulator({
      fuelWindowMs: config.fuelWindowMs,
      speedStaleMs: config.speedStaleMs,
    });
    this.udp = new VehicleUdpReceiver({
      port: config.udpPort,
      host: config.host,
      logger,
      onPacket: (payload, raw) => this.handlePacket(payload, raw),
    });

    if (options.gps !== undefined) {
      this.gps = options.gps;
    } else if (config.gpsdHost) {
      this.gps = new GpsdLocationSource({
        host: config.gpsdHost,
        port: config.gpsdPort,
        sampleIntervalMs: config.gpsdSampleIntervalMs,
        logger,
      });
    } else {
      this.gps = null;
    }

    if (this.gps) {
      this.latestGps = {
        connected: false,
        devicePresent: false,
        fixMode: 0,
        lat: null,
        lon: null,
        speedKmh: null,
        headingDeg: null,
        timestamp: null,
        receivedAt: null,
      };
    }
  }

  /** Bound UDP port, or `null` when the receiver is stopped. */
  getUdpPort(): number | null {
    return this.udp.getPort();
  }

  /** Resolves with the bound UDP port once listening (useful for ephemeral `udpPort: 0` in tests). */
  whenUdpReady(): Promise<number> {
    return this.udp.whenReady();
  }

  /* ------------------------------ lifecycle ------------------------------ */

  protected onStart(): void {
    this.udp.start();
    if (this.gps) {
      this.unsubGpsSample = this.gps.onSample((sample) => this.handleGpsSample(sample));
      this.unsubGpsStatus = this.gps.onStatusChange((status) => this.handleGpsStatus(status));
      this.gps.start();
    }
  }

  protected onStop(): void {
    this.clearTimers();
    this.udp.stop();
    this.unsubGpsSample?.();
    this.unsubGpsSample = null;
    this.unsubGpsStatus?.();
    this.unsubGpsStatus = null;
    this.gps?.stop();
  }

  protected onSuspend(): void {
    this.clearTimers();
    this.udp.stop();
    this.gps?.stop();
  }

  protected onResume(): void {
    this.udp.start();
    this.gps?.start();
  }

  /** A connected car keeps the service awake so telemetry never drops mid-drive. */
  protected isBusy(): boolean {
    return this.isConnected();
  }

  protected healthDetails(): Record<string, unknown> {
    const snap = this.accumulator.snapshot();
    return {
      connected: this.isConnected(),
      udpPort: this.udp.getPort() ?? this.config.udpPort,
      lastPacketAt: this.lastPacketAt,
      frameSeq: snap.frameSeq,
      gpsConnected: this.gps?.isConnected ?? false,
    };
  }

  protected getState(): VehicleServiceState {
    const snap = this.accumulator.snapshot();
    return {
      connected: this.isConnected(),
      lastPacketAt: snap.lastPacketAt,
      frameSeq: snap.frameSeq,
      validMask: snap.validMask,
      vehicle: snap.vehicle,
      odometerKm: snap.odometerKm,
      distancePulses: snap.distancePulses,
      fuelCounterRaw: snap.fuelCounterRaw,
      fuelBurnedLiters: snap.fuelBurnedLiters,
      ...(this.gps ? { gps: this.latestGps } : {}),
    };
  }

  protected createRoutes(): RouteTable {
    return {
      raw: (ctx) => {
        requireMethod(ctx, "GET");
        sendJson(ctx.res, 200, this.getRawInfo());
      },
    };
  }

  /* ------------------------------- internals ----------------------------- */

  private isConnected(): boolean {
    if (this.lastPacketAt === null) return false;
    return this.now() - this.lastPacketAt < this.config.connectionTimeoutMs;
  }

  private getRawInfo(): VehicleRawPacketInfo {
    const snap = this.accumulator.snapshot();
    return {
      lastPacketHex: this.lastRawPacket
        ? Array.from(this.lastRawPacket, (b) => b.toString(16).padStart(2, "0")).join(" ")
        : null,
      size: this.lastRawPacket ? this.lastRawPacket.length : 0,
      lastPacketAt: this.lastPacketAt,
      frameSeq: snap.frameSeq,
    };
  }

  private handlePacket(payload: VehiclePayloadV2, raw: Buffer): void {
    const nowMs = this.now();
    const updated = this.accumulator.push(payload, nowMs);
    if (!updated) return;

    this.lastPacketAt = nowMs;
    this.lastRawPacket = raw;
    this.armDisconnectTimer();
    this.scheduleBroadcast();
  }

  private handleGpsSample(sample: GpsdLocationSample): void {
    const nowMs = this.now();
    const status = this.gps?.status();
    this.latestGps = {
      connected: status?.connected ?? true,
      devicePresent: status?.devicePresent ?? true,
      fixMode: status?.fixMode ?? (sample.fixQuality === 3 ? 3 : 2),
      lat: sample.lat,
      lon: sample.lon,
      speedKmh: sample.speedKmh,
      headingDeg: sample.headingDeg,
      timestamp: sample.timestamp,
      receivedAt: nowMs,
    };
    this.scheduleBroadcast();
  }

  private handleGpsStatus(status: GpsdStatus): void {
    const prev = this.latestGps;
    const hasValidFix = status.connected && status.fixMode >= 2;
    const sample = hasValidFix ? status.lastSample : null;
    const isNewSample = sample !== null && sample.timestamp !== prev?.timestamp;
    const next: VehicleGpsState = {
      connected: status.connected,
      devicePresent: status.devicePresent,
      fixMode: status.fixMode,
      lat: sample ? sample.lat : null,
      lon: sample ? sample.lon : null,
      speedKmh: sample ? sample.speedKmh : null,
      headingDeg: sample ? sample.headingDeg : null,
      timestamp: sample ? sample.timestamp : null,
      receivedAt: sample ? (isNewSample ? this.now() : (prev?.receivedAt ?? this.now())) : null,
    };
    const changed =
      !prev ||
      prev.connected !== next.connected ||
      prev.devicePresent !== next.devicePresent ||
      prev.fixMode !== next.fixMode ||
      prev.lat !== next.lat ||
      prev.lon !== next.lon ||
      prev.timestamp !== next.timestamp;
    this.latestGps = next;
    if (changed) {
      this.scheduleBroadcast();
    }
  }

  private armDisconnectTimer(): void {
    if (this.disconnectTimer) clearTimeout(this.disconnectTimer);
    this.disconnectTimer = setTimeout(() => {
      this.disconnectTimer = null;
      if (!this.isConnected()) {
        this.flushBroadcast();
      }
    }, this.config.connectionTimeoutMs);
    this.disconnectTimer.unref();
  }

  private scheduleBroadcast(): void {
    const interval = this.config.broadcastIntervalMs;
    if (interval <= 0) {
      this.flushBroadcast();
      return;
    }

    const nowMs = this.now();
    if (this.lastBroadcastAt === null || nowMs - this.lastBroadcastAt >= interval) {
      this.flushBroadcast();
      return;
    }

    this.pendingBroadcast = true;
    if (this.broadcastTimer) return;

    const waitMs = Math.max(1, interval - (nowMs - this.lastBroadcastAt));
    this.broadcastTimer = setTimeout(() => {
      this.broadcastTimer = null;
      if (this.pendingBroadcast) {
        this.flushBroadcast();
      }
    }, waitMs);
    this.broadcastTimer.unref();
  }

  private flushBroadcast(): void {
    this.pendingBroadcast = false;
    if (this.broadcastTimer) {
      clearTimeout(this.broadcastTimer);
      this.broadcastTimer = null;
    }
    this.lastBroadcastAt = this.now();
    this.broadcast();
  }

  private clearTimers(): void {
    this.pendingBroadcast = false;
    if (this.broadcastTimer) {
      clearTimeout(this.broadcastTimer);
      this.broadcastTimer = null;
    }
    if (this.disconnectTimer) {
      clearTimeout(this.disconnectTimer);
      this.disconnectTimer = null;
    }
  }
}
