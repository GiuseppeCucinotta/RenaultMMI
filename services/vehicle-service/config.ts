import {
  DEFAULT_GPSD_PORT,
  DEFAULT_GPSD_SAMPLE_INTERVAL_MS,
} from "../shared/gpsd.js";
import {
  DEFAULT_CAN_UDP_PORT,
  DEFAULT_VEHICLE_SERVICE_PORT,
} from "../shared/vehicle-types.js";

/**
 * Process configuration for `vehicle-service`, resolved once at boot.
 */
export interface VehicleConfig {
  /** Loopback HTTP/SSE port (`VEHICLE_PORT`). Default: `4600`. */
  port: number;
  /** Loopback UDP port receiving binary `VehiclePayloadV2` datagrams (`VEHICLE_UDP_PORT`). Default: `4000`. */
  udpPort: number;
  /** Bind address for both HTTP and UDP (`VEHICLE_HOST`). Default: `"127.0.0.1"`. */
  host: string;
  /** Minimum interval in ms between SSE state broadcasts (`VEHICLE_BROADCAST_INTERVAL_MS`). Default: `80`. */
  broadcastIntervalMs: number;
  /** Mark `connected = false` after this many ms without a valid packet (`VEHICLE_CONNECTION_TIMEOUT_MS`). Default: `3000`. */
  connectionTimeoutMs: number;
  /** Sliding window duration in ms for instantaneous fuel flow (`VEHICLE_FUEL_WINDOW_MS`). Default: `1500`. */
  fuelWindowMs: number;
  /** Decay held ABS speed to 0 after this many ms without a valid speed (`VEHICLE_SPEED_STALE_MS`). Default: `2000`. */
  speedStaleMs: number;
  /** Optional `gpsd` host (`VEHICLE_GPSD_HOST`) for live GNSS fan-out over SSE. */
  gpsdHost?: string;
  /** `gpsd` TCP port (`VEHICLE_GPSD_PORT`). Default: `2947`. */
  gpsdPort?: number;
  /** Minimum interval in ms between accepted `gpsd` fixes (`VEHICLE_GPSD_SAMPLE_INTERVAL_MS`). Default: `500`. */
  gpsdSampleIntervalMs?: number;
}

function portNumber(raw: string | undefined, fallback: number): number {
  if (raw == null || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535 ? parsed : fallback;
}

function positiveNumber(raw: string | undefined, fallback: number): number {
  if (raw == null || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function nonNegativeNumber(raw: string | undefined, fallback: number): number {
  if (raw == null || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

export function resolveConfig(env: NodeJS.ProcessEnv = process.env): VehicleConfig {
  const gpsdHost = env.VEHICLE_GPSD_HOST?.trim() || undefined;
  return {
    port: portNumber(env.VEHICLE_PORT, DEFAULT_VEHICLE_SERVICE_PORT),
    udpPort: portNumber(env.VEHICLE_UDP_PORT, DEFAULT_CAN_UDP_PORT),
    host: env.VEHICLE_HOST?.trim() || "127.0.0.1",
    broadcastIntervalMs: nonNegativeNumber(env.VEHICLE_BROADCAST_INTERVAL_MS, 80),
    connectionTimeoutMs: positiveNumber(env.VEHICLE_CONNECTION_TIMEOUT_MS, 3000),
    fuelWindowMs: positiveNumber(env.VEHICLE_FUEL_WINDOW_MS, 1500),
    speedStaleMs: positiveNumber(env.VEHICLE_SPEED_STALE_MS, 2000),
    ...(gpsdHost ? { gpsdHost } : {}),
    gpsdPort: portNumber(env.VEHICLE_GPSD_PORT, DEFAULT_GPSD_PORT),
    gpsdSampleIntervalMs: nonNegativeNumber(
      env.VEHICLE_GPSD_SAMPLE_INTERVAL_MS,
      DEFAULT_GPSD_SAMPLE_INTERVAL_MS,
    ),
  };
}
