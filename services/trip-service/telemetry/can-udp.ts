/**
 * CAN UDP telemetry adapter for the Renault Grand Modus Phase 2 (`x77Ph2`).
 *
 * Translates decoded CAN signals (documented in `VEHICLE_CAN.md` and defined in
 * `can-decoder/grand_modus.dbc`) arriving over loopback UDP into the trip
 * engine's {@link VehicleSample} contract behind {@link TelemetrySource}.
 *
 * Key vehicle-specific details handled here so `TripEngine` never has to know
 * about CAN framing:
 *  - `0x354` `ABS_VEHICLE_SPEED` briefly emits `0xFFFF` (`655.35 km/h`) during
 *    engine cranking / ABS initialisation — filtered out by holding the last
 *    valid speed (`0` before any valid speed).
 *  - `0x551` `FUEL_CONSUMPTION_CNT` is an 8-bit wrapping counter where each
 *    tick represents `80 mm³` (`0.00008 L`) of injected fuel.
 *  - `0x5C5` `ODOMETER_KM` is the 24-bit cumulative vehicle odometer (km) and
 *    `FUEL_LEVEL_RAW` is the raw tank level (`29..30` observed at ~half tank +
 *    reserve on the ~50 L tank).
 *  - `0x60D` `ENGINE_RUNNING` drives {@link VehicleSample.ignition}.
 */

import dgram from "node:dgram";

import { createLogger, errorMessage, type Logger } from "../../shared/logger.js";
import type { SampleListener, TelemetrySource } from "../ports.js";
import type { VehicleSample } from "../types.js";

/* -------------------------------------------------------------------------- */
/* Constants (aligned with VEHICLE_CAN.md)                                    */
/* -------------------------------------------------------------------------- */

/** Litres per tick of `0x551` `FUEL_CONSUMPTION_CNT` (`80 mm³` = `0.00008 L`). */
export const CAN_FUEL_TICK_LITERS = 0.00008;

/** Sentinel value on `0x354` `ABS_VEHICLE_SPEED` during cranking / ABS init. */
export const ABS_SPEED_INVALID_RAW = 0xffff;

/** Nominal fuel tank capacity of the Renault Grand Modus, in litres. */
export const DEFAULT_TANK_LITERS = 50;

/**
 * Default calibration for `0x5C5` `FUEL_LEVEL_RAW` corresponding to a full
 * tank (`29..30` observed around half tank + reserve on the ~50 L tank).
 */
export const FUEL_LEVEL_RAW_FULL = 56;

/** Default loopback UDP port matching `can-decoder/`'s UDP sender. */
export const DEFAULT_CAN_UDP_PORT = 4000;

/* -------------------------------------------------------------------------- */
/* Pure CAN signal decoders                                                   */
/* -------------------------------------------------------------------------- */

function isValidByte(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= 0xff;
}

function isValidUint16(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= 0xffff;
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
/* UDP packet representation & parser                                         */
/* -------------------------------------------------------------------------- */

/** Decoded CAN signals delivered by the C daemon / UDP bridge. */
export interface CanVehicleFrame {
  /** `0x5C5` `ODOMETER_KM` (24-bit cumulative km). */
  odometerKm: number | null;
  /** `0x354` `ABS_VEHICLE_SPEED` raw (`0..0xFFFF`; `0xFFFF` = invalid). */
  absSpeedRaw: number | null;
  /** `0x551` `FUEL_CONSUMPTION_CNT` raw (`0..255` wrapping counter). */
  fuelCounterRaw: number | null;
  /** `0x5C5` `FUEL_LEVEL_RAW` (`0..255`). */
  fuelLevelRaw?: number | null;
  /** `0x60D` `ENGINE_RUNNING` flag. */
  engineRunning: boolean;
  /** `0x181` `ENGINE_RPM`. */
  rpm?: number | null;
  /** `0x354` `DISTANCE_PULSES` (`0..65535` rolling distance counter). */
  distancePulses?: number | null;
}

function parseRequiredNumberOrNull(
  obj: Record<string, unknown>,
  key: string,
  validate: (n: number) => boolean,
): { ok: true; value: number | null } | { ok: false } {
  if (!(key in obj)) return { ok: false };
  const raw = obj[key];
  if (raw === null) return { ok: true, value: null };
  if (typeof raw !== "number" || !validate(raw)) return { ok: false };
  return { ok: true, value: raw };
}

function parseOptionalNumberOrNull(
  obj: Record<string, unknown>,
  key: string,
  validate: (n: number) => boolean,
): { ok: true; value: number | null } | { ok: false } {
  if (!(key in obj) || obj[key] === undefined || obj[key] === null) {
    return { ok: true, value: null };
  }
  const raw = obj[key];
  if (typeof raw !== "number" || !validate(raw)) return { ok: false };
  return { ok: true, value: raw };
}

/**
 * Parses a UTF-8 JSON UDP datagram into a validated {@link CanVehicleFrame}.
 *
 * Expected shape:
 * `{ odometerKm, absSpeedRaw, fuelCounterRaw, fuelLevelRaw?, engineRunning, rpm?, distancePulses? }`
 *
 * Any malformed UTF-8, invalid JSON, missing required field, wrong type, or
 * out-of-range value returns `null` without throwing.
 */
export function parseCanUdpPacket(buf: Buffer): CanVehicleFrame | null {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(buf.toString("utf8"));
  } catch {
    return null;
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }

  const obj = parsed as Record<string, unknown>;
  if (typeof obj.engineRunning !== "boolean") return null;

  const odometer = parseRequiredNumberOrNull(
    obj,
    "odometerKm",
    (n) => Number.isFinite(n) && n >= 0,
  );
  if (!odometer.ok) return null;

  const absSpeed = parseRequiredNumberOrNull(obj, "absSpeedRaw", isValidUint16);
  if (!absSpeed.ok) return null;

  const fuelCounter = parseRequiredNumberOrNull(obj, "fuelCounterRaw", isValidByte);
  if (!fuelCounter.ok) return null;

  const fuelLevel = parseOptionalNumberOrNull(obj, "fuelLevelRaw", isValidByte);
  if (!fuelLevel.ok) return null;

  const rpm = parseOptionalNumberOrNull(
    obj,
    "rpm",
    (n) => Number.isFinite(n) && n >= 0,
  );
  if (!rpm.ok) return null;

  const distancePulses = parseOptionalNumberOrNull(
    obj,
    "distancePulses",
    isValidUint16,
  );
  if (!distancePulses.ok) return null;

  return {
    odometerKm: odometer.value,
    absSpeedRaw: absSpeed.value,
    fuelCounterRaw: fuelCounter.value,
    fuelLevelRaw: fuelLevel.value,
    engineRunning: obj.engineRunning,
    rpm: rpm.value,
    distancePulses: distancePulses.value,
  };
}

/* -------------------------------------------------------------------------- */
/* Stateful CAN → VehicleSample accumulator                                   */
/* -------------------------------------------------------------------------- */

export interface CanAccumulatorOptions {
  /** Tank capacity used when converting `FUEL_LEVEL_RAW` to litres. Default: `50`. */
  tankCapacityLiters?: number;
  /** `FUEL_LEVEL_RAW` reading representing a full tank. Default: `56`. */
  fuelLevelRawFull?: number;
}

/**
 * Pure stateful converter turning a timestamped stream of {@link CanVehicleFrame}s
 * into {@link VehicleSample}s for `TripEngine`.
 *
 * Maintains only what the bus itself leaves implicit:
 *  - The last valid ABS speed so `0xFFFF` cranking spikes never pollute speed.
 *  - The previous `FUEL_CONSUMPTION_CNT` byte and timestamp so 8-bit wraparound
 *    yields accurate incremental litres and instantaneous flow (`fuelFlowLph`).
 */
export class CanSampleAccumulator {
  private readonly tankCapacityLiters: number;
  private readonly fuelLevelRawFull: number;

  private lastTimestampMs: number | null = null;
  private lastValidSpeedKmh: number | null = null;
  private prevFuelCounterRaw: number | null = null;
  private prevFuelTimestampMs: number | null = null;
  private burnedLiters = 0;

  constructor(options: CanAccumulatorOptions = {}) {
    this.tankCapacityLiters = options.tankCapacityLiters ?? DEFAULT_TANK_LITERS;
    this.fuelLevelRawFull = options.fuelLevelRawFull ?? FUEL_LEVEL_RAW_FULL;
  }

  /** Cumulative litres integrated from `FUEL_CONSUMPTION_CNT` since creation/reset. */
  get totalFuelLiters(): number {
    return this.burnedLiters;
  }

  /** Clears all stateful tracking (e.g., on source stop/restart). */
  reset(): void {
    this.lastTimestampMs = null;
    this.lastValidSpeedKmh = null;
    this.prevFuelCounterRaw = null;
    this.prevFuelTimestampMs = null;
    this.burnedLiters = 0;
  }

  /**
   * Consumes one decoded CAN frame at `timestampMs` (epoch ms) and returns the
   * resulting {@link VehicleSample}, or `null` if the timestamp is invalid or
   * moves backwards.
   */
  push(frame: CanVehicleFrame, timestampMs: number): VehicleSample | null {
    if (!Number.isFinite(timestampMs)) return null;
    if (this.lastTimestampMs !== null && timestampMs < this.lastTimestampMs) {
      return null;
    }
    this.lastTimestampMs = timestampMs;

    // Filter `0xFFFF` ABS cranking spikes by holding the last valid speed (or 0).
    if (frame.absSpeedRaw !== null) {
      const decodedSpeed = decodeAbsSpeedKmh(frame.absSpeedRaw);
      if (decodedSpeed !== null) {
        this.lastValidSpeedKmh = decodedSpeed;
      }
    }
    const speedKmh = this.lastValidSpeedKmh ?? 0;

    // Track 8-bit wrapping fuel counter → incremental burn + instantaneous L/h.
    let fuelFlowLph: number | null = null;
    if (frame.fuelCounterRaw !== null && isValidByte(frame.fuelCounterRaw)) {
      const currentRaw = Math.trunc(frame.fuelCounterRaw);
      if (this.prevFuelCounterRaw !== null && this.prevFuelTimestampMs !== null) {
        const dtMs = timestampMs - this.prevFuelTimestampMs;
        const deltaLiters = fuelCounterDeltaLiters(this.prevFuelCounterRaw, currentRaw);
        this.burnedLiters += deltaLiters;
        if (dtMs > 0) {
          const dtHours = dtMs / 3_600_000;
          fuelFlowLph = deltaLiters / dtHours;
        }
      }
      this.prevFuelCounterRaw = currentRaw;
      this.prevFuelTimestampMs = timestampMs;
    }

    const odometerKm =
      frame.odometerKm !== null && Number.isFinite(frame.odometerKm) && frame.odometerKm >= 0
        ? frame.odometerKm
        : null;

    const fuelLevelLiters = estimateTankLiters(
      frame.fuelLevelRaw ?? null,
      this.tankCapacityLiters,
      this.fuelLevelRawFull,
    );

    const engineRpm =
      frame.rpm !== undefined &&
      frame.rpm !== null &&
      Number.isFinite(frame.rpm) &&
      frame.rpm >= 0
        ? frame.rpm
        : null;

    return {
      timestamp: timestampMs,
      odometerKm,
      speedKmh,
      fuelLevelLiters,
      fuelFlowLph,
      ignition: frame.engineRunning,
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
 * {@link TelemetrySource} reading CAN vehicle frames from a loopback UDPv4
 * socket (`127.0.0.1:<port>`).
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

    const sock = dgram.createSocket("udp4");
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
