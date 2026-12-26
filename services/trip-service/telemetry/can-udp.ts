/**
 * CAN UDP telemetry adapter for the Renault Grand Modus Phase 2 (`x77Ph2`).
 *
 * Translates binary `VehiclePayloadV2` datagrams (produced by `can-decoder`,
 * defined in `services/shared/vehicle-types.ts`) arriving over loopback UDP
 * into the trip engine's {@link VehicleSample} contract behind
 * {@link TelemetrySource}.
 *
 * Key vehicle-specific details handled here so `TripEngine` never has to know
 * about CAN framing:
 *  - `0x354` `ABS_VEHICLE_SPEED` briefly emits `0xFFFF` (`655.35 km/h`) during
 *    engine cranking / ABS initialisation — filtered out by holding the last
 *    valid speed, decaying to `0` when the engine is off or no valid speed
 *    arrives for `speedStaleMs` (default 2000 ms).
 *  - `0x551` `FUEL_CONSUMPTION_CNT` is an 8-bit wrapping counter where each
 *    tick represents `80 mm³` (`0.00008 L`) of injected fuel — evaluated over a
 *    bounded sliding window (`fuelWindowMs = 1500` ms) to avoid 60 Hz pulse
 *    spikes.
 *  - `0x5C5` `ODOMETER_KM` is the 24-bit cumulative vehicle odometer (km) and
 *    `FUEL_LEVEL_RAW` is the raw tank level (`29..30` observed at ~half tank +
 *    reserve on the ~50 L tank).
 *  - `0x60D` `ENGINE_RUNNING` drives {@link VehicleSample.ignition}.
 */

import dgram from "node:dgram";

import { createLogger, errorMessage, type Logger } from "../../shared/logger.js";
import {
  ABS_SPEED_INVALID_RAW,
  CAN_FUEL_TICK_LITERS,
  DEFAULT_CAN_UDP_PORT,
  DEFAULT_TANK_LITERS,
  FUEL_LEVEL_RAW_FULL,
  VALID_ABS_SPEED_BRAKE,
  VALID_BRAKES,
  VALID_ENGINE,
  VALID_ENGINE_TEMP_FUEL,
  VALID_LIGHTS_DOORS,
  decodeVehiclePayloadV2,
  type VehiclePayloadV2,
} from "../../shared/vehicle-types.js";
import type { SampleListener, TelemetrySource } from "../ports.js";
import type { VehicleSample } from "../types.js";

export {
  ABS_SPEED_INVALID_RAW,
  CAN_FUEL_TICK_LITERS,
  DEFAULT_CAN_UDP_PORT,
  DEFAULT_TANK_LITERS,
  FUEL_LEVEL_RAW_FULL,
};

export const DEFAULT_FUEL_WINDOW_MS = 1500;
export const DEFAULT_MIN_FUEL_WINDOW_MS = 250;
export const DEFAULT_SPEED_STALE_MS = 2000;
export const DEFAULT_UDP_EMIT_INTERVAL_MS = 1000;

const MAX_FUEL_WINDOW_ENTRIES = 1000;

/* -------------------------------------------------------------------------- */
/* Pure CAN signal decoders                                                   */
/* -------------------------------------------------------------------------- */

function isValidByte(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= 0xff;
}

/**
 * Computes incremental litres burned between two `0x551` `FUEL_CONSUMPTION_CNT`
 * samples using 8-bit unsigned wrapping arithmetic:
 * `((currentRaw - prevRaw) & 0xff) * CAN_FUEL_TICK_LITERS`.
 *
 * Returns `0` on the very first sample (`prevRaw === null`) or if either input
 * is non-finite / outside `0..255`.
 */
export function fuelCounterDeltaLiters(
  prevRaw: number | null,
  currentRaw: number,
): number {
  if (prevRaw === null || !isValidByte(prevRaw) || !isValidByte(currentRaw)) {
    return 0;
  }
  const deltaTicks = (Math.trunc(currentRaw) - Math.trunc(prevRaw)) & 0xff;
  return deltaTicks * CAN_FUEL_TICK_LITERS;
}

/**
 * Decodes `0x354` `ABS_VEHICLE_SPEED` (`raw × 0.01 km/h`).
 *
 * Returns `null` for the `0xFFFF` cranking/ABS-init sentinel or any value
 * outside `0..0xFFFE`.
 */
export function decodeAbsSpeedKmh(rawSpeed: number): number | null {
  if (
    !Number.isFinite(rawSpeed) ||
    rawSpeed === ABS_SPEED_INVALID_RAW ||
    rawSpeed < 0 ||
    rawSpeed > 0xfffe
  ) {
    return null;
  }
  return rawSpeed / 100;
}

/**
 * Maps `0x5C5` `FUEL_LEVEL_RAW` into `[0, tankCapacityLiters]`.
 *
 * Returns `null` when `rawLevel` is missing or out of range, or when the
 * calibration parameters are invalid.
 */
export function estimateTankLiters(
  rawLevel: number | null,
  tankCapacityLiters: number = DEFAULT_TANK_LITERS,
  rawFull: number = FUEL_LEVEL_RAW_FULL,
): number | null {
  if (
    rawLevel === null ||
    !isValidByte(rawLevel) ||
    !Number.isFinite(tankCapacityLiters) ||
    tankCapacityLiters <= 0 ||
    !Number.isFinite(rawFull) ||
    rawFull <= 0
  ) {
    return null;
  }
  const estimated = (rawLevel / rawFull) * tankCapacityLiters;
  return Math.min(tankCapacityLiters, Math.max(0, estimated));
}

/* -------------------------------------------------------------------------- */
/* Binary UDP packet parser                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Decodes a 54-byte binary `VehiclePayloadV2` UDP datagram produced by
 * `can-decoder`. Non-conforming datagrams (wrong length, bad magic, wrong
 * version) return `null` without throwing.
 */
export function parseCanUdpPacket(buf: Buffer | Uint8Array): VehiclePayloadV2 | null {
  if (!buf || buf.byteLength === 0) return null;
  return decodeVehiclePayloadV2(buf);
}

/* -------------------------------------------------------------------------- */
/* Stateful CAN → VehicleSample accumulator                                   */
/* -------------------------------------------------------------------------- */

export interface CanAccumulatorOptions {
  /** Tank capacity used when converting `FUEL_LEVEL_RAW` to litres. Default: `50`. */
  tankCapacityLiters?: number;
  /** `FUEL_LEVEL_RAW` reading representing a full tank. Default: `56`. */
  fuelLevelRawFull?: number;
  /** Sliding window duration in ms for instantaneous fuel flow. Default: `1500`. */
  fuelWindowMs?: number;
  /** Minimum elapsed ms in the sliding window before reporting `fuelFlowLph`. Default: `250`. */
  minFuelWindowMs?: number;
  /** Decay held ABS speed to 0 after this many ms without a valid speed. Default: `2000`. */
  speedStaleMs?: number;
  /** Minimum interval in ms between emitted samples (`0` = emit every frame). Default: `0`. */
  minEmitIntervalMs?: number;
}

interface FuelWindowPoint {
  t: number;
  liters: number;
}

/**
 * Pure stateful converter turning a timestamped stream of binary-decoded
 * {@link VehiclePayloadV2} frames into {@link VehicleSample}s for `TripEngine`.
 *
 * Maintains only what the bus itself leaves implicit:
 *  - The last valid ABS speed (with stale decay) so `0xFFFF` cranking spikes
 *    never pollute speed.
 *  - The previous `FUEL_CONSUMPTION_CNT` byte and a bounded sliding window so
 *    8-bit wraparound yields accurate incremental litres and smooth
 *    instantaneous flow (`fuelFlowLph`) even at 60 Hz.
 */
export class CanSampleAccumulator {
  private readonly tankCapacityLiters: number;
  private readonly fuelLevelRawFull: number;
  private readonly fuelWindowMs: number;
  private readonly minFuelWindowMs: number;
  private readonly speedStaleMs: number;
  private readonly minEmitIntervalMs: number;

  private lastTimestampMs: number | null = null;
  private lastEmitMs: number | null = null;
  private lastValidSpeedKmh: number | null = null;
  private lastValidSpeedAt: number | null = null;
  private prevFuelCounterRaw: number | null = null;
  private burnedLiters = 0;
  private fuelWindow: FuelWindowPoint[] = [];

  constructor(options: CanAccumulatorOptions = {}) {
    this.tankCapacityLiters = options.tankCapacityLiters ?? DEFAULT_TANK_LITERS;
    this.fuelLevelRawFull = options.fuelLevelRawFull ?? FUEL_LEVEL_RAW_FULL;
    this.fuelWindowMs = options.fuelWindowMs ?? DEFAULT_FUEL_WINDOW_MS;
    this.minFuelWindowMs = options.minFuelWindowMs ?? DEFAULT_MIN_FUEL_WINDOW_MS;
    this.speedStaleMs = options.speedStaleMs ?? DEFAULT_SPEED_STALE_MS;
    this.minEmitIntervalMs = options.minEmitIntervalMs ?? 0;
  }

  /** Cumulative litres integrated from `FUEL_CONSUMPTION_CNT` since creation/reset. */
  get totalFuelLiters(): number {
    return this.burnedLiters;
  }

  /** Clears all stateful tracking (e.g., on source stop/restart). */
  reset(): void {
    this.lastTimestampMs = null;
    this.lastEmitMs = null;
    this.lastValidSpeedKmh = null;
    this.lastValidSpeedAt = null;
    this.prevFuelCounterRaw = null;
    this.burnedLiters = 0;
    this.fuelWindow = [];
  }

  /**
   * Consumes one decoded `VehiclePayloadV2` frame at `timestampMs` (epoch ms)
   * and returns the resulting {@link VehicleSample}, or `null` if the
   * timestamp is invalid / moves backwards, or is throttled by
   * `minEmitIntervalMs`.
   */
  push(frame: VehiclePayloadV2, timestampMs: number): VehicleSample | null {
    if (!Number.isFinite(timestampMs)) return null;
    if (this.lastTimestampMs !== null && timestampMs < this.lastTimestampMs) {
      return null;
    }
    this.lastTimestampMs = timestampMs;

    const mask = frame.validMask;
    const has = (bit: number): boolean => (mask & bit) !== 0;

    const hasLightsDoors = has(VALID_LIGHTS_DOORS);
    const ignition = hasLightsDoors ? frame.engineRunning : false;
    const engineKnownOff = hasLightsDoors && !frame.engineRunning;

    // Filter `0xFFFF` ABS cranking spikes by holding the last valid speed,
    // decaying to 0 if the engine is known off or the speed is stale.
    let gotValidSpeed = false;
    if (has(VALID_ABS_SPEED_BRAKE)) {
      const decodedSpeed = decodeAbsSpeedKmh(frame.absVehicleSpeedRaw);
      if (decodedSpeed !== null) {
        this.lastValidSpeedKmh = decodedSpeed;
        this.lastValidSpeedAt = timestampMs;
        gotValidSpeed = true;
      }
    }
    if (!gotValidSpeed) {
      if (
        engineKnownOff ||
        this.lastValidSpeedAt === null ||
        timestampMs - this.lastValidSpeedAt >= this.speedStaleMs
      ) {
        this.lastValidSpeedKmh = null;
        this.lastValidSpeedAt = null;
      }
    }
    const speedKmh = this.lastValidSpeedKmh ?? 0;

    // Track 8-bit wrapping fuel counter → incremental burn + sliding-window L/h.
    let fuelFlowLph: number | null = null;
    if (has(VALID_ENGINE_TEMP_FUEL) && isValidByte(frame.fuelConsumptionCnt)) {
      const currentRaw = Math.trunc(frame.fuelConsumptionCnt);
      if (this.prevFuelCounterRaw !== null) {
        this.burnedLiters += fuelCounterDeltaLiters(this.prevFuelCounterRaw, currentRaw);
      }
      this.prevFuelCounterRaw = currentRaw;

      if (engineKnownOff) {
        this.fuelWindow = [{ t: timestampMs, liters: this.burnedLiters }];
        fuelFlowLph = 0;
      } else {
        const lastPoint = this.fuelWindow[this.fuelWindow.length - 1];
        if (lastPoint && lastPoint.t === timestampMs) {
          lastPoint.liters = this.burnedLiters;
        } else {
          this.fuelWindow.push({ t: timestampMs, liters: this.burnedLiters });
        }

        const cutoff = timestampMs - this.fuelWindowMs;
        while (this.fuelWindow.length > 2 && this.fuelWindow[1].t <= cutoff) {
          this.fuelWindow.shift();
        }
        if (this.fuelWindow.length > MAX_FUEL_WINDOW_ENTRIES) {
          this.fuelWindow.splice(0, this.fuelWindow.length - MAX_FUEL_WINDOW_ENTRIES);
        }

        const oldest = this.fuelWindow[0];
        const latest = this.fuelWindow[this.fuelWindow.length - 1];
        const dtMs = latest.t - oldest.t;
        if (dtMs >= this.minFuelWindowMs) {
          fuelFlowLph = (latest.liters - oldest.liters) / (dtMs / 3_600_000);
        }
      }
    }

    if (
      this.minEmitIntervalMs > 0 &&
      this.lastEmitMs !== null &&
      timestampMs - this.lastEmitMs < this.minEmitIntervalMs
    ) {
      return null;
    }
    this.lastEmitMs = timestampMs;

    const hasBrakes = has(VALID_BRAKES);
    const odometerKm =
      hasBrakes && Number.isFinite(frame.odometerKm) && frame.odometerKm >= 0
        ? frame.odometerKm
        : null;

    const fuelLevelLiters = hasBrakes
      ? estimateTankLiters(frame.fuelLevelRaw, this.tankCapacityLiters, this.fuelLevelRawFull)
      : null;

    const engineRpm =
      has(VALID_ENGINE) && Number.isFinite(frame.engineRpmRaw) && frame.engineRpmRaw >= 0
        ? Math.round(frame.engineRpmRaw * 0.125)
        : null;

    return {
      timestamp: timestampMs,
      odometerKm,
      speedKmh,
      fuelLevelLiters,
      fuelFlowLph,
      ignition,
      engineRpm,
    };
  }
}

/* -------------------------------------------------------------------------- */
/* Loopback UDP TelemetrySource                                               */
/* -------------------------------------------------------------------------- */

export interface CanUdpTelemetryOptions extends CanAccumulatorOptions {
  /** Local UDP port to bind (`0` lets the OS pick an ephemeral port). Default: `4000`. */
  port?: number;
  /** Local bind interface. Default: `"127.0.0.1"`. */
  host?: string;
  /** Injectable wall clock for deterministic tests. Default: `Date.now`. */
  now?: () => number;
  /** Logger for socket errors. Defaults to `createLogger("trip-can-udp")`. */
  logger?: Logger;
}

/**
 * {@link TelemetrySource} reading binary `VehiclePayloadV2` frames from a
 * loopback UDPv4 socket (`127.0.0.1:<port>`).
 *
 * The socket is `unref()`'d so it never keeps the Node event loop alive on
 * shutdown, and `stop()` is safe to call repeatedly.
 */
export class CanUdpTelemetrySource implements TelemetrySource {
  readonly name = "can-udp";

  private readonly port: number;
  private readonly host: string;
  private readonly now: () => number;
  private readonly logger: Logger;
  private readonly accumulator: CanSampleAccumulator;
  private readonly listeners = new Set<SampleListener<VehicleSample>>();

  private socket: dgram.Socket | null = null;
  private boundPort: number | null = null;

  constructor(options: CanUdpTelemetryOptions = {}) {
    this.port = options.port ?? DEFAULT_CAN_UDP_PORT;
    this.host = options.host ?? "127.0.0.1";
    this.now = options.now ?? Date.now;
    this.logger = options.logger ?? createLogger("trip-can-udp");
    this.accumulator = new CanSampleAccumulator({
      tankCapacityLiters: options.tankCapacityLiters,
      fuelLevelRawFull: options.fuelLevelRawFull,
      fuelWindowMs: options.fuelWindowMs,
      minFuelWindowMs: options.minFuelWindowMs,
      speedStaleMs: options.speedStaleMs,
      minEmitIntervalMs: options.minEmitIntervalMs ?? DEFAULT_UDP_EMIT_INTERVAL_MS,
    });
  }

  /** Returns the bound UDP port, or `null` when not listening. */
  getPort(): number | null {
    if (!this.socket) return null;
    if (this.boundPort !== null) return this.boundPort;
    try {
      const address = this.socket.address();
      return typeof address.port === "number" ? address.port : null;
    } catch {
      return null;
    }
  }

  /**
   * Resolves with the bound port once the underlying UDP socket is listening.
   * Useful in tests binding an ephemeral port (`port: 0`).
   */
  whenReady(): Promise<number> {
    if (this.boundPort !== null) return Promise.resolve(this.boundPort);
    const sock = this.socket;
    if (!sock) {
      return Promise.reject(new Error("CanUdpTelemetrySource has not been started"));
    }
    return new Promise<number>((resolve, reject) => {
      const cleanup = (): void => {
        sock.off("listening", onListening);
        sock.off("error", onError);
        sock.off("close", onClose);
      };
      const onListening = (): void => {
        cleanup();
        resolve(this.boundPort ?? sock.address().port);
      };
      const onError = (err: Error): void => {
        cleanup();
        reject(err);
      };
      const onClose = (): void => {
        cleanup();
        reject(new Error("CanUdpTelemetrySource stopped before listening"));
      };
      sock.once("listening", onListening);
      sock.once("error", onError);
      sock.once("close", onClose);
    });
  }

  start(): void {
    if (this.socket) return;

    const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
    this.socket = sock;
    this.boundPort = null;

    sock.on("listening", () => {
      if (this.socket !== sock) return;
      this.boundPort = sock.address().port;
    });

    sock.on("message", (msg: Buffer) => {
      if (this.socket !== sock) return;
      const frame = parseCanUdpPacket(msg);
      if (!frame) return;
      const sample = this.accumulator.push(frame, this.now());
      if (!sample) return;
      for (const listener of this.listeners) {
        listener(sample);
      }
    });

    sock.on("error", (err: Error) => {
      this.logger.warn("CAN UDP socket error:", errorMessage(err));
    });

    sock.bind(this.port, this.host);
    sock.unref();
  }

  stop(): void {
    const sock = this.socket;
    this.socket = null;
    this.boundPort = null;
    this.accumulator.reset();
    if (!sock) return;
    sock.removeAllListeners("message");
    sock.removeAllListeners("listening");
    try {
      sock.close();
    } catch {
      // Already closed — `stop()` must be idempotent.
    }
  }

  onSample(listener: SampleListener<VehicleSample>): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
