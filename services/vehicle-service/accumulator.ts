/**
 * Pure stateful converter mapping binary `VehiclePayloadV2` frames into the
 * UI-ready {@link VehicleState} plus bus-level cumulative counters.
 *
 * Vehicle-specific filtering handled here:
 *  - Every signal whose `VALID_*` bit is 0 stays `null` (or parked default for
 *    booleans/rpm/speed/steering).
 *  - `seatbelt` is inverted from `0x651` `seatbeltUnfastened`.
 *  - `0x354` `ABS_VEHICLE_SPEED` cranking sentinel (`0xFFFF`) holds the last
 *    valid speed, decaying to `0` if the engine is known off or no valid speed
 *    arrives for `speedStaleMs` (default 2000 ms).
 *  - `0x551` `FUEL_CONSUMPTION_CNT` (8-bit wrapping, 80 mm³/tick) is integrated
 *    into `fuelBurnedLiters` and evaluated over a bounded sliding window
 *    (`fuelWindowMs = 1500` ms, minimum `250` ms) to eliminate 60 Hz pulse
 *    spikes.
 */

import {
  ABS_SPEED_INVALID_RAW,
  CAN_FUEL_TICK_LITERS,
  CLIMATE_BIT_AC,
  CLIMATE_BIT_FAN,
  CLIMATE_BIT_REAR_DEFROSTER,
  DOOR_BIT_FL,
  DOOR_BIT_FR,
  DOOR_BIT_RL,
  DOOR_BIT_RR,
  DOOR_BIT_TAILGATE,
  LIGHT_BIT_FOG_FRONT,
  LIGHT_BIT_FOG_REAR,
  LIGHT_BIT_HIGH_BEAM,
  LIGHT_BIT_INDICATOR_L,
  LIGHT_BIT_INDICATOR_R,
  LIGHT_BIT_LOW_BEAM,
  LIGHT_BIT_POSITION,
  VALID_ABS_FRONT,
  VALID_ABS_REAR,
  VALID_ABS_SPEED_BRAKE,
  VALID_BATTERY,
  VALID_BRAKES,
  VALID_CLIMATE,
  VALID_DASH_DIMMER,
  VALID_ENGINE,
  VALID_ENGINE_TEMP_FUEL,
  VALID_GEARBOX,
  VALID_LIGHTS_DOORS,
  VALID_SAFETY,
  VALID_STEERING,
  decodeBatteryVolts,
  decodeThrottlePct,
  type VehiclePayloadV2,
  type VehicleState,
  type WheelSpeeds,
} from "../shared/vehicle-types.js";

export const DEFAULT_FUEL_WINDOW_MS = 1500;
export const DEFAULT_MIN_FUEL_WINDOW_MS = 250;
export const DEFAULT_SPEED_STALE_MS = 2000;

/** Hard upper bound on sliding-window entries to stay O(1) memory under bursts. */
const MAX_FUEL_WINDOW_ENTRIES = 1000;

export interface VehicleCanAccumulatorOptions {
  /** Sliding window duration in ms for instantaneous fuel flow. Default: `1500`. */
  fuelWindowMs?: number;
  /** Minimum elapsed ms in the sliding window before reporting `fuelRateLph`. Default: `250`. */
  minFuelWindowMs?: number;
  /** Decay held ABS speed to 0 after this many ms without a valid speed. Default: `2000`. */
  speedStaleMs?: number;
}

export interface VehicleAccumulatedSnapshot {
  validMask: number;
  frameSeq: number;
  lastPacketAt: number | null;
  vehicle: VehicleState;
  odometerKm: number | null;
  distancePulses: number | null;
  fuelCounterRaw: number | null;
  fuelBurnedLiters: number;
}

interface FuelWindowPoint {
  t: number;
  liters: number;
}

/** Returns a fresh parked, locked vehicle snapshot (all readings `null`, handbrake on). */
export function createParkedVehicleState(): VehicleState {
  return {
    open: {
      bonnet: false,
      door_fl: false,
      door_fr: false,
      door_rl: false,
      door_rr: false,
      tailgate: false,
    },
    lights: {
      position: false,
      low_beam: false,
      high_beam: false,
      fog_front: false,
      fog_rear: false,
      indicator_l: false,
      indicator_r: false,
    },
    climate: {
      airConditioning: false,
      rearDefroster: false,
      fanActive: false,
    },
    parkingBrake: true,
    reverseGear: false,
    seatbelt: false,
    engineRunning: false,
    speedKmh: 0,
    rpm: 0,
    steeringAngleDeg: 0,
    pedals: {
      throttlePct: 0,
      brake: false,
      clutch: false,
    },
    wheelSpeedsKmh: null,
    fuelRateLph: null,
    fuelLevelRaw: null,
    outsideTempC: null,
    dashDimmer: null,
    engineLoadPct: null,
    coolantTempC: null,
    intakeTempC: null,
    batteryVolts: null,
  };
}

function decodeWheelSpeeds(payload: VehiclePayloadV2): WheelSpeeds | null {
  const { validMask } = payload;
  if ((validMask & VALID_ABS_FRONT) === 0 || (validMask & VALID_ABS_REAR) === 0) {
    return null;
  }
  const { wheelSpeedFlRaw, wheelSpeedFrRaw, wheelSpeedRlRaw, wheelSpeedRrRaw } = payload;
  if (
    wheelSpeedFlRaw === ABS_SPEED_INVALID_RAW ||
    wheelSpeedFrRaw === ABS_SPEED_INVALID_RAW ||
    wheelSpeedRlRaw === ABS_SPEED_INVALID_RAW ||
    wheelSpeedRrRaw === ABS_SPEED_INVALID_RAW
  ) {
    return null;
  }
  return {
    fl: (wheelSpeedFlRaw * 5) / 1000,
    fr: (wheelSpeedFrRaw * 5) / 1000,
    rl: (wheelSpeedRlRaw * 5) / 1000,
    rr: (wheelSpeedRrRaw * 5) / 1000,
  };
}

export class VehicleCanAccumulator {
  private readonly fuelWindowMs: number;
  private readonly minFuelWindowMs: number;
  private readonly speedStaleMs: number;

  private lastTimestampMs: number | null = null;
  private lastValidSpeedKmh: number | null = null;
  private lastValidSpeedAt: number | null = null;
  private prevFuelCounterRaw: number | null = null;
  private fuelBurnedLiters = 0;
  private fuelWindow: FuelWindowPoint[] = [];

  private current: VehicleAccumulatedSnapshot;

  constructor(options: VehicleCanAccumulatorOptions = {}) {
    this.fuelWindowMs = options.fuelWindowMs ?? DEFAULT_FUEL_WINDOW_MS;
    this.minFuelWindowMs = options.minFuelWindowMs ?? DEFAULT_MIN_FUEL_WINDOW_MS;
    this.speedStaleMs = options.speedStaleMs ?? DEFAULT_SPEED_STALE_MS;
    this.current = this.emptySnapshot();
  }

  /** Latest accumulated state (parked defaults before the first valid packet). */
  snapshot(): VehicleAccumulatedSnapshot {
    return this.current;
  }

  /** Resets all stateful tracking back to parked defaults. */
  reset(): void {
    this.lastTimestampMs = null;
    this.lastValidSpeedKmh = null;
    this.lastValidSpeedAt = null;
    this.prevFuelCounterRaw = null;
    this.fuelBurnedLiters = 0;
    this.fuelWindow = [];
    this.current = this.emptySnapshot();
  }

  /**
   * Consumes one decoded `VehiclePayloadV2` frame at `timestampMs` (epoch ms).
   * Returns `null` if the timestamp is invalid or moves backwards.
   */
  push(payload: VehiclePayloadV2, timestampMs: number): VehicleAccumulatedSnapshot | null {
    if (!Number.isFinite(timestampMs)) return null;
    if (this.lastTimestampMs !== null && timestampMs < this.lastTimestampMs) {
      return null;
    }
    this.lastTimestampMs = timestampMs;

    const mask = payload.validMask;
    const has = (bit: number): boolean => (mask & bit) !== 0;

    const hasLightsDoors = has(VALID_LIGHTS_DOORS);
    const engineRunning = hasLightsDoors ? payload.engineRunning : false;
    const engineKnownOff = hasLightsDoors && !payload.engineRunning;

    // 0x0C2 Steering
    const steeringAngleDeg = has(VALID_STEERING) ? payload.steeringAngleDecideg / 10 : 0;

    // 0x181 Engine & pedals
    const hasEngine = has(VALID_ENGINE);
    const rpm = hasEngine ? Math.round(payload.engineRpmRaw * 0.125) : 0;
    const throttlePct = hasEngine ? decodeThrottlePct(payload.throttlePedalRaw) : 0;
    const clutch = hasEngine ? payload.clutchPedal : false;

    // 0x215 Gearbox
    const reverseGear = has(VALID_GEARBOX) ? payload.reverseGear : false;

    // 0x284 + 0x285 Individual wheel speeds
    const wheelSpeedsKmh = decodeWheelSpeeds(payload);

    // 0x354 ABS speed, distance pulses & brake pedal
    const hasAbsSpeedBrake = has(VALID_ABS_SPEED_BRAKE);
    const brake = hasAbsSpeedBrake ? payload.brakePedal : false;
    const distancePulses = hasAbsSpeedBrake ? payload.distancePulses : null;

    let gotValidSpeed = false;
    if (
      hasAbsSpeedBrake &&
      payload.absVehicleSpeedRaw !== ABS_SPEED_INVALID_RAW &&
      payload.absVehicleSpeedRaw >= 0 &&
      payload.absVehicleSpeedRaw <= 0xfffe
    ) {
      this.lastValidSpeedKmh = payload.absVehicleSpeedRaw / 100;
      this.lastValidSpeedAt = timestampMs;
      gotValidSpeed = true;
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

    // 0x374 Climate
    const hasClimate = has(VALID_CLIMATE);
    const climate = {
      airConditioning: hasClimate && (payload.climateFlags & CLIMATE_BIT_AC) !== 0,
      rearDefroster: hasClimate && (payload.climateFlags & CLIMATE_BIT_REAR_DEFROSTER) !== 0,
      fanActive: hasClimate && (payload.climateFlags & CLIMATE_BIT_FAN) !== 0,
    };

    // 0x551 Coolant temp + sliding-window fuel counter
    const hasTempFuel = has(VALID_ENGINE_TEMP_FUEL);
    const coolantTempC = hasTempFuel ? payload.coolantTempC : null;
    const fuelCounterRaw = hasTempFuel ? payload.fuelConsumptionCnt & 0xff : null;
    let fuelRateLph: number | null = null;

    if (fuelCounterRaw !== null) {
      if (this.prevFuelCounterRaw !== null) {
        const deltaTicks = (fuelCounterRaw - this.prevFuelCounterRaw) & 0xff;
        this.fuelBurnedLiters += deltaTicks * CAN_FUEL_TICK_LITERS;
      }
      this.prevFuelCounterRaw = fuelCounterRaw;

      if (engineKnownOff) {
        this.fuelWindow = [{ t: timestampMs, liters: this.fuelBurnedLiters }];
        fuelRateLph = 0;
      } else {
        const lastPoint = this.fuelWindow[this.fuelWindow.length - 1];
        if (lastPoint && lastPoint.t === timestampMs) {
          lastPoint.liters = this.fuelBurnedLiters;
        } else {
          this.fuelWindow.push({ t: timestampMs, liters: this.fuelBurnedLiters });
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
          fuelRateLph = (latest.liters - oldest.liters) / (dtMs / 3_600_000);
        }
      }
    }

    // 0x5C5 Odometer, fuel level & parking brake
    const hasBrakes = has(VALID_BRAKES);
    const odometerKm = hasBrakes ? payload.odometerKm : null;
    const fuelLevelRaw = hasBrakes ? payload.fuelLevelRaw : null;
    const parkingBrake = hasBrakes ? payload.parkingBrake : true;

    // 0x60D Lights, doors, outside temp & engine running
    const lights = {
      position: hasLightsDoors && (payload.lightsFlags & LIGHT_BIT_POSITION) !== 0,
      low_beam: hasLightsDoors && (payload.lightsFlags & LIGHT_BIT_LOW_BEAM) !== 0,
      high_beam: hasLightsDoors && (payload.lightsFlags & LIGHT_BIT_HIGH_BEAM) !== 0,
      fog_front: hasLightsDoors && (payload.lightsFlags & LIGHT_BIT_FOG_FRONT) !== 0,
      fog_rear: hasLightsDoors && (payload.lightsFlags & LIGHT_BIT_FOG_REAR) !== 0,
      indicator_l: hasLightsDoors && (payload.lightsFlags & LIGHT_BIT_INDICATOR_L) !== 0,
      indicator_r: hasLightsDoors && (payload.lightsFlags & LIGHT_BIT_INDICATOR_R) !== 0,
    };
    const open = {
      bonnet: false,
      door_fl: hasLightsDoors && (payload.doorsFlags & DOOR_BIT_FL) !== 0,
      door_fr: hasLightsDoors && (payload.doorsFlags & DOOR_BIT_FR) !== 0,
      door_rl: hasLightsDoors && (payload.doorsFlags & DOOR_BIT_RL) !== 0,
      door_rr: hasLightsDoors && (payload.doorsFlags & DOOR_BIT_RR) !== 0,
      tailgate: hasLightsDoors && (payload.doorsFlags & DOOR_BIT_TAILGATE) !== 0,
    };
    const outsideTempC = hasLightsDoors ? payload.outsideTempC : null;

    // 0x625 Battery voltage
    const batteryVolts = has(VALID_BATTERY) ? decodeBatteryVolts(payload.batteryVoltageRaw) : null;

    // 0x645 Dashboard dimmer
    const dashDimmer = has(VALID_DASH_DIMMER) ? payload.dashDimmerLevel : null;

    // 0x651 Safety (inverted: seatbeltUnfastened → seatbelt fastened)
    const seatbelt = has(VALID_SAFETY) ? !payload.seatbeltUnfastened : false;

    const vehicle: VehicleState = {
      open,
      lights,
      climate,
      parkingBrake,
      reverseGear,
      seatbelt,
      engineRunning,
      speedKmh,
      rpm,
      steeringAngleDeg,
      pedals: {
        throttlePct,
        brake,
        clutch,
      },
      wheelSpeedsKmh,
      fuelRateLph,
      fuelLevelRaw,
      outsideTempC,
      dashDimmer,
      engineLoadPct: null,
      coolantTempC,
      intakeTempC: null,
      batteryVolts,
    };

    this.current = {
      validMask: mask,
      frameSeq: payload.frameSeq,
      lastPacketAt: timestampMs,
      vehicle,
      odometerKm,
      distancePulses,
      fuelCounterRaw,
      fuelBurnedLiters: this.fuelBurnedLiters,
    };
    return this.current;
  }

  private emptySnapshot(): VehicleAccumulatedSnapshot {
    return {
      validMask: 0,
      frameSeq: 0,
      lastPacketAt: null,
      vehicle: createParkedVehicleState(),
      odometerKm: null,
      distancePulses: null,
      fuelCounterRaw: null,
      fuelBurnedLiters: 0,
    };
  }
}
