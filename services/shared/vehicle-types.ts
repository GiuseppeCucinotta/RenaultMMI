/**
 * Shared vehicle telemetry contract and binary UDP `VehiclePayloadV2` codec.
 *
 * Imported by both `services/` (`vehicle-service`, `trip-service`) and `frontend/`
 * (`src/lib/car/vehicle.ts`) — MUST stay strictly free of Node-only imports (`node:*`)
 * so the browser/renderer bundle stays clean.
 */

export const VEHICLE_OPENING_IDS = [
  "bonnet",
  "door_fl",
  "door_fr",
  "door_rl",
  "door_rr",
  "tailgate",
] as const;
export type VehicleOpeningId = (typeof VEHICLE_OPENING_IDS)[number];

/** The lamps the car reports on the bus. `brake` follows `pedals.brake`; `reverse` follows `reverseGear`. */
export const VEHICLE_LIGHT_IDS = [
  "position",
  "low_beam",
  "high_beam",
  "fog_front",
  "fog_rear",
  "indicator_l",
  "indicator_r",
] as const;
export type VehicleLightId = (typeof VEHICLE_LIGHT_IDS)[number];

/** Climate accessories reported on the bus (`BO_ 884 CLIMATE` in grand_modus.dbc). */
export const VEHICLE_CLIMATE_IDS = ["airConditioning", "rearDefroster", "fanActive"] as const;
export type VehicleClimateId = (typeof VEHICLE_CLIMATE_IDS)[number];

export interface VehiclePedals {
  /** Accelerator pedal position, 0 … 100 % (`0x181` `THROTTLE_PEDAL`). */
  throttlePct: number;
  /** Brake pedal pressed (`0x354` `BRAKE_PEDAL`). */
  brake: boolean;
  /** Clutch pedal pressed (`0x181` `CLUTCH_PEDAL`). */
  clutch: boolean;
}

export interface WheelSpeeds {
  fl: number;
  fr: number;
  rl: number;
  rr: number;
}

export type ParkingSensorTuple = readonly [
  number | null,
  number | null,
  number | null,
  number | null,
];

/**
 * Ultrasonic parking-distance readings in centimetres (left-outer → right-outer).
 * `null` for a channel means clear / out of range.
 */
export interface ParkingSensorsState {
  rear: ParkingSensorTuple;
  /** Ready for future front parking sensors. */
  front?: ParkingSensorTuple;
}

export interface VehicleState {
  /** The bonnet, the four doors and the tailgate: true = open. */
  open: Record<VehicleOpeningId, boolean>;
  lights: Record<VehicleLightId, boolean>;
  climate: Record<VehicleClimateId, boolean>;
  parkingBrake: boolean;
  reverseGear: boolean;
  /** The driver's belt is fastened. */
  seatbelt: boolean;
  /** Engine running status (`0x60D` `ENGINE_RUNNING`). */
  engineRunning: boolean;
  /** Vehicle speed in km/h (`0x354` `ABS_VEHICLE_SPEED`, 0.01 km/h). */
  speedKmh: number;
  rpm: number;
  /** Steering wheel angle in degrees (`0x0C2` `STEERING_ANGLE`, negative = left, positive = right). */
  steeringAngleDeg: number;
  /** Live driver pedal inputs (`0x181` & `0x354`). */
  pedals: VehiclePedals;
  /** Individual ABS wheel speeds in km/h (`0x284` / `0x285`), `null` while unavailable/cranking. */
  wheelSpeedsKmh: WheelSpeeds | null;
  /** Instantaneous fuel flow in L/h derived from `0x551` `FUEL_CONSUMPTION_CNT` (80 mm³/tick). */
  fuelRateLph: number | null;
  /** Raw tank level (`0x5C5` `FUEL_LEVEL_RAW`, 0 … 255). */
  fuelLevelRaw: number | null;
  /** Ambient exterior temperature in °C (`0x60D` `OUTSIDE_TEMP`). */
  outsideTempC: number | null;
  /** Dashboard illumination dimmer (`0x645` `DASH_DIMMER_LEVEL`, 0 … 255). */
  dashDimmer: number | null;
  /** Calculated engine load, 0 … 100 (OBD-II). */
  engineLoadPct: number | null;
  /** Coolant temperature in °C (`0x551` `COOLANT_TEMP`). */
  coolantTempC: number | null;
  /** Intake air temperature in °C (OBD-II). */
  intakeTempC: number | null;
  /** Battery/alternator voltage in V (`0x625` `BATTERY_VOLTAGE_RAW` / OBD). */
  batteryVolts: number | null;
  /** Optional ultrasonic PDC distances in cm (`null` when no PDC hardware/sim is active). */
  parkingSensors?: ParkingSensorsState | null;
}

/**
 * Optional live GNSS state fanned out by `vehicle-service` when `gpsd` is attached.
 *
 * Carries both the GNSS receiver's UTC `timestamp` and `receivedAt` (local wall-clock
 * epoch ms when `vehicle-service` received the fix) so downstream consumers like
 * `trip-service` can align fixes onto the local timeline without clock-skew drops.
 */
export interface VehicleGpsState {
  connected: boolean;
  devicePresent: boolean;
  /** `0` = unknown, `1` = no fix, `2` = 2D fix, `3` = 3D fix. */
  fixMode: 0 | 1 | 2 | 3;
  lat: number | null;
  lon: number | null;
  speedKmh: number | null;
  headingDeg: number | null;
  /** GNSS UTC epoch ms of the last valid fix, or `null` before first fix. */
  timestamp: number | null;
  /** Local wall-clock epoch ms when `vehicle-service` received the fix, or `null`. */
  receivedAt: number | null;
}

/**
 * Full service state exposed by `vehicle-service` (`GET /api/state` and SSE `/api/events`).
 * Carries both the UI-ready `vehicle` snapshot and the bus-level fields needed by `trip-service`
 * and system consumers.
 */
export interface VehicleServiceState {
  connected: boolean;
  lastPacketAt: number | null;
  frameSeq: number;
  validMask: number;
  vehicle: VehicleState;
  /** 24-bit cumulative odometer (`0x5C5` `ODOMETER_KM`), `null` until received. */
  odometerKm: number | null;
  /** 16-bit rolling distance counter (`0x354` `DISTANCE_PULSES`), `null` until received. */
  distancePulses: number | null;
  /** 8-bit wrapping fuel consumption counter (`0x551`), `null` until received. */
  fuelCounterRaw: number | null;
  /** Cumulative litres integrated from `FUEL_CONSUMPTION_CNT` since service start. */
  fuelBurnedLiters: number;
  /** Live GNSS state when `vehicle-service` has a `gpsd` adapter attached. */
  gps?: VehicleGpsState | null;
}

/* -------------------------------------------------------------------------- */
/* Calibrated Grand Modus Phase 2 (`x77Ph2`) CAN constants                    */
/* -------------------------------------------------------------------------- */

/** Litres per tick of `0x551` `FUEL_CONSUMPTION_CNT` (`80 mm³` = `0.00008 L`). */
export const CAN_FUEL_TICK_LITERS = 0.00008;

/** Sentinel value on `0x354` `ABS_VEHICLE_SPEED` & `0x284`/`0x285` wheels during cranking. */
export const ABS_SPEED_INVALID_RAW = 0xffff;

/** Nominal fuel tank capacity of the Renault Grand Modus, in litres. */
export const DEFAULT_TANK_LITERS = 50;

/**
 * Calibrated raw value of `0x5C5` `FUEL_LEVEL_RAW` at full tank (~50 L; `VEHICLE_CAN.md`
 * observes `29..30` around half tank + reserve).
 */
export const FUEL_LEVEL_RAW_FULL = 56;

/** Default loopback UDP port matching `can-decoder/`'s UDP sender. */
export const DEFAULT_CAN_UDP_PORT = 4000;

/** Default loopback HTTP/SSE port for `vehicle-service`. */
export const DEFAULT_VEHICLE_SERVICE_PORT = 4600;

/**
 * Observed `0x181` `THROTTLE_PEDAL` raw range (`VEHICLE_CAN.md`: `0x10` at rest, `0x58` at 3569 RPM,
 * full travel ~`0xC8`). Clamped cleanly to `0..100%`.
 */
export const THROTTLE_RAW_REST = 0x10;
export const THROTTLE_RAW_FULL = 0xc8;

export function decodeThrottlePct(raw: number): number {
  if (!Number.isFinite(raw) || raw <= THROTTLE_RAW_REST) return 0;
  const pct = ((raw - THROTTLE_RAW_REST) / (THROTTLE_RAW_FULL - THROTTLE_RAW_REST)) * 100;
  return Math.round(Math.min(100, Math.max(0, pct)));
}

/**
 * Calibrated linear conversion for `0x625` `BATTERY_VOLTAGE_RAW`:
 * `VEHICLE_CAN.md` observes `0xB3` (179) ≈ `12.1 V` (ignition ON, engine off) and
 * `0xEC..0xF2` (~239) ≈ `14.0 V` (alternator charging).
 */
export function decodeBatteryVolts(raw: number): number | null {
  if (!Number.isFinite(raw) || raw <= 0 || raw > 0xff) return null;
  const volts = 12.1 + ((raw - 0xb3) * (14.0 - 12.1)) / (0xef - 0xb3);
  return Math.round(Math.min(18, Math.max(6, volts)) * 10) / 10;
}

/* -------------------------------------------------------------------------- */
/* Binary wire contract: `VehiclePayloadV2` (54 bytes, packed little-endian)  */
/* Must match `can-decoder/include/can_decoder.h` byte-for-byte.              */
/* -------------------------------------------------------------------------- */

export const VEHICLE_PAYLOAD_MAGIC_0 = 0x52; // 'R'
export const VEHICLE_PAYLOAD_MAGIC_1 = 0x4d; // 'M'
export const VEHICLE_PAYLOAD_VERSION = 2;
export const VEHICLE_PAYLOAD_V2_SIZE = 54;

export const VALID_STEERING = 1 << 0; // 0x0C2
export const VALID_ENGINE = 1 << 1; // 0x181
export const VALID_GEARBOX = 1 << 2; // 0x215
export const VALID_ABS_FRONT = 1 << 3; // 0x284
export const VALID_ABS_REAR = 1 << 4; // 0x285
export const VALID_ABS_SPEED_BRAKE = 1 << 5; // 0x354
export const VALID_CLIMATE = 1 << 6; // 0x374
export const VALID_ENGINE_TEMP_FUEL = 1 << 7; // 0x551
export const VALID_BRAKES = 1 << 8; // 0x5C5
export const VALID_LIGHTS_DOORS = 1 << 9; // 0x60D
export const VALID_BATTERY = 1 << 10; // 0x625
export const VALID_DASH_DIMMER = 1 << 11; // 0x645
export const VALID_SAFETY = 1 << 12; // 0x651

export const CLIMATE_BIT_AC = 1 << 0;
export const CLIMATE_BIT_REAR_DEFROSTER = 1 << 1;
export const CLIMATE_BIT_FAN = 1 << 2;

export const LIGHT_BIT_POSITION = 1 << 0;
export const LIGHT_BIT_LOW_BEAM = 1 << 1;
export const LIGHT_BIT_HIGH_BEAM = 1 << 2;
export const LIGHT_BIT_FOG_FRONT = 1 << 3;
export const LIGHT_BIT_FOG_REAR = 1 << 4;
export const LIGHT_BIT_INDICATOR_L = 1 << 5;
export const LIGHT_BIT_INDICATOR_R = 1 << 6;

export const DOOR_BIT_FL = 1 << 0;
export const DOOR_BIT_FR = 1 << 1;
export const DOOR_BIT_RL = 1 << 2;
export const DOOR_BIT_RR = 1 << 3;
export const DOOR_BIT_TAILGATE = 1 << 4;

/** Decoded representation of a single 54-byte `VehiclePayloadV2` UDP datagram. */
export interface VehiclePayloadV2 {
  validMask: number;
  steeringAngleDecideg: number;
  steeringVelocity: number;
  engineRpmRaw: number;
  throttlePedalRaw: number;
  clutchPedal: boolean;
  reverseGear: boolean;
  wheelSpeedFlRaw: number;
  wheelSpeedFrRaw: number;
  wheelSpeedRlRaw: number;
  wheelSpeedRrRaw: number;
  absVehicleSpeedRaw: number;
  distancePulses: number;
  brakePedal: boolean;
  climateFlags: number;
  coolantTempC: number;
  fuelConsumptionCnt: number;
  odometerKm: number;
  fuelLevelRaw: number;
  parkingBrake: boolean;
  lightsFlags: number;
  doorsFlags: number;
  outsideTempC: number;
  engineRunning: boolean;
  batteryVoltageRaw: number;
  dashDimmerLevel: number;
  seatbeltUnfastened: boolean;
  frameSeq: number;
}

/**
 * Parses a 54-byte little-endian `VehiclePayloadV2` UDP packet produced by `can-decoder`.
 * Returns `null` if the buffer length, magic bytes (`"RM"`), or version (`2`) do not match.
 */
export function decodeVehiclePayloadV2(bytes: Uint8Array): VehiclePayloadV2 | null {
  if (!bytes || bytes.byteLength !== VEHICLE_PAYLOAD_V2_SIZE) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (
    view.getUint8(0) !== VEHICLE_PAYLOAD_MAGIC_0 ||
    view.getUint8(1) !== VEHICLE_PAYLOAD_MAGIC_1 ||
    view.getUint8(2) !== VEHICLE_PAYLOAD_VERSION
  ) {
    return null;
  }

  return {
    validMask: view.getUint16(4, true),
    steeringAngleDecideg: view.getInt16(6, true),
    steeringVelocity: view.getInt16(8, true),
    engineRpmRaw: view.getUint16(10, true),
    throttlePedalRaw: view.getUint8(12),
    clutchPedal: view.getUint8(13) !== 0,
    reverseGear: view.getUint8(14) !== 0,
    wheelSpeedFlRaw: view.getUint16(15, true),
    wheelSpeedFrRaw: view.getUint16(17, true),
    wheelSpeedRlRaw: view.getUint16(19, true),
    wheelSpeedRrRaw: view.getUint16(21, true),
    absVehicleSpeedRaw: view.getUint16(23, true),
    distancePulses: view.getUint16(25, true),
    brakePedal: view.getUint8(27) !== 0,
    climateFlags: view.getUint8(28),
    coolantTempC: view.getInt16(29, true),
    fuelConsumptionCnt: view.getUint8(31),
    odometerKm: view.getUint32(32, true),
    fuelLevelRaw: view.getUint8(36),
    parkingBrake: view.getUint8(37) !== 0,
    lightsFlags: view.getUint8(38),
    doorsFlags: view.getUint8(39),
    outsideTempC: view.getInt16(40, true),
    engineRunning: view.getUint8(42) !== 0,
    batteryVoltageRaw: view.getUint8(43),
    dashDimmerLevel: view.getUint8(44),
    seatbeltUnfastened: view.getUint8(45) !== 0,
    frameSeq: view.getUint32(46, true),
  };
}

/**
 * Encodes a partial {@link VehiclePayloadV2} into a 54-byte little-endian `Uint8Array`.
 * Used by tests and dev tools to inject packets identical to `can-decoder`.
 */
export function encodeVehiclePayloadV2(fields: Partial<VehiclePayloadV2> = {}): Uint8Array {
  const bytes = new Uint8Array(VEHICLE_PAYLOAD_V2_SIZE);
  const view = new DataView(bytes.buffer);

  view.setUint8(0, VEHICLE_PAYLOAD_MAGIC_0);
  view.setUint8(1, VEHICLE_PAYLOAD_MAGIC_1);
  view.setUint8(2, VEHICLE_PAYLOAD_VERSION);
  view.setUint8(3, 0);
  view.setUint16(4, (fields.validMask ?? 0) & 0xffff, true);
  view.setInt16(6, fields.steeringAngleDecideg ?? 0, true);
  view.setInt16(8, fields.steeringVelocity ?? 0, true);
  view.setUint16(10, (fields.engineRpmRaw ?? 0) & 0xffff, true);
  view.setUint8(12, (fields.throttlePedalRaw ?? 0) & 0xff);
  view.setUint8(13, fields.clutchPedal ? 1 : 0);
  view.setUint8(14, fields.reverseGear ? 1 : 0);
  view.setUint16(15, (fields.wheelSpeedFlRaw ?? 0) & 0xffff, true);
  view.setUint16(17, (fields.wheelSpeedFrRaw ?? 0) & 0xffff, true);
  view.setUint16(19, (fields.wheelSpeedRlRaw ?? 0) & 0xffff, true);
  view.setUint16(21, (fields.wheelSpeedRrRaw ?? 0) & 0xffff, true);
  view.setUint16(23, (fields.absVehicleSpeedRaw ?? 0) & 0xffff, true);
  view.setUint16(25, (fields.distancePulses ?? 0) & 0xffff, true);
  view.setUint8(27, fields.brakePedal ? 1 : 0);
  view.setUint8(28, (fields.climateFlags ?? 0) & 0xff);
  view.setInt16(29, fields.coolantTempC ?? 0, true);
  view.setUint8(31, (fields.fuelConsumptionCnt ?? 0) & 0xff);
  view.setUint32(32, (fields.odometerKm ?? 0) >>> 0, true);
  view.setUint8(36, (fields.fuelLevelRaw ?? 0) & 0xff);
  view.setUint8(37, fields.parkingBrake ? 1 : 0);
  view.setUint8(38, (fields.lightsFlags ?? 0) & 0xff);
  view.setUint8(39, (fields.doorsFlags ?? 0) & 0xff);
  view.setInt16(40, fields.outsideTempC ?? 0, true);
  view.setUint8(42, fields.engineRunning ? 1 : 0);
  view.setUint8(43, (fields.batteryVoltageRaw ?? 0) & 0xff);
  view.setUint8(44, (fields.dashDimmerLevel ?? 0) & 0xff);
  view.setUint8(45, fields.seatbeltUnfastened ? 1 : 0);
  view.setUint32(46, (fields.frameSeq ?? 0) >>> 0, true);
  view.setUint32(50, 0, true);

  return bytes;
}
