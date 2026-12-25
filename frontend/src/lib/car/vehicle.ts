/**
 * What the car reports about itself, and what the Car app makes of it (pure).
 *
 * Mirrors the verified vehicle CAN bus (`can-decoder/grand_modus.dbc` & `VEHICLE_CAN.md`) keyed by
 * the 3D model's own ids so nothing has to be translated twice, plus OBD-II readings (`engineLoadPct`,
 * `intakeTempC`) which remain `null` until something reports them.
 */
import { LIGHT_IDS, OPENING_IDS, type LightId, type OpeningId, type PartId } from "@/lib/wireframe/manifest";

/** The lamps the car reports on the bus. `brake` follows `pedals.brake`; `reverse` follows `reverseGear`. */
export const VEHICLE_LIGHT_IDS = [
  "position", "low_beam", "high_beam", "fog_front", "fog_rear", "indicator_l", "indicator_r",
] as const satisfies readonly LightId[];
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

export interface VehicleState {
  /** The bonnet, the four doors and the tailgate: true = open. */
  open: Record<OpeningId, boolean>;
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
}

/** A parked, locked car: everything shut and off, handbrake on, nothing measured. */
export const PARKED_VEHICLE: VehicleState = {
  open: { bonnet: false, door_fl: false, door_fr: false, door_rl: false, door_rr: false, tailgate: false },
  lights: {
    position: false, low_beam: false, high_beam: false, fog_front: false, fog_rear: false,
    indicator_l: false, indicator_r: false,
  },
  climate: { airConditioning: false, rearDefroster: false, fanActive: false },
  parkingBrake: true,
  reverseGear: false,
  seatbelt: false,
  engineRunning: false,
  speedKmh: 0,
  rpm: 0,
  steeringAngleDeg: 0,
  pedals: { throttlePct: 0, brake: false, clutch: false },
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

/** Approximate Grand Modus steering rack ratio (steering wheel degrees per road-wheel degree). */
export const STEERING_RATIO = 16;

/**
 * Calibrated raw value of `0x5C5` `FUEL_LEVEL_RAW` at full tank (~50 L; `VEHICLE_CAN.md`
 * observes `29..30` around half tank + reserve).
 */
export const FUEL_LEVEL_RAW_FULL = 56;

/** Converts `FUEL_LEVEL_RAW` (`0x5C5`) into a `0..100` integer percentage, or `null` when absent. */
export function fuelLevelPercent(fuelLevelRaw: number | null, rawFull = FUEL_LEVEL_RAW_FULL): number | null {
  if (fuelLevelRaw === null || !Number.isFinite(fuelLevelRaw) || rawFull <= 0) return null;
  return Math.round(clamp((fuelLevelRaw / rawFull) * 100, 0, 100));
}

/**
 * Converts CAN steering-wheel angle (`0x0C2`, negative = left, positive = right) into front-wheel
 * steer radians for the 3D model (`WireframeCar.setSteer`: positive = left).
 */
export function steeringWheelToRoadRad(steeringAngleDeg: number): number {
  if (!Number.isFinite(steeringAngleDeg) || steeringAngleDeg === 0) return 0;
  return ((-steeringAngleDeg / STEERING_RATIO) * Math.PI) / 180;
}

const flag = (value: unknown, fallback: boolean) => (typeof value === "boolean" ? value : fallback);
const amount = (value: unknown, fallback: number) => (typeof value === "number" && Number.isFinite(value) ? value : fallback);
const reading = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

function normalizeWheelSpeeds(input: unknown): WheelSpeeds | null {
  if (!input || typeof input !== "object") return null;
  const raw = input as Record<string, unknown>;
  const fl = reading(raw.fl);
  const fr = reading(raw.fr);
  const rl = reading(raw.rl);
  const rr = reading(raw.rr);
  if (fl === null || fr === null || rl === null || rr === null) return null;
  return {
    fl: Math.max(0, fl),
    fr: Math.max(0, fr),
    rl: Math.max(0, rl),
    rr: Math.max(0, rr),
  };
}

/**
 * A vehicle state out of anything that crossed a process boundary: every field that is missing or of
 * the wrong type falls back to the parked car, and fields nobody knows are dropped.
 */
export function normalizeVehicle(input: unknown): VehicleState {
  const raw = record(input);
  const open = record(raw.open);
  const lights = record(raw.lights);
  const climate = record(raw.climate);
  const pedals = record(raw.pedals);
  const parked = PARKED_VEHICLE;
  const fuelRate = reading(raw.fuelRateLph);
  const fuelLevel = reading(raw.fuelLevelRaw);
  const dimmer = reading(raw.dashDimmer);
  return {
    open: Object.fromEntries(OPENING_IDS.map((id) => [id, flag(open[id], false)])) as Record<OpeningId, boolean>,
    lights: Object.fromEntries(VEHICLE_LIGHT_IDS.map((id) => [id, flag(lights[id], false)])) as Record<VehicleLightId, boolean>,
    climate: Object.fromEntries(VEHICLE_CLIMATE_IDS.map((id) => [id, flag(climate[id], false)])) as Record<VehicleClimateId, boolean>,
    parkingBrake: flag(raw.parkingBrake, parked.parkingBrake),
    reverseGear: flag(raw.reverseGear, parked.reverseGear),
    seatbelt: flag(raw.seatbelt, parked.seatbelt),
    engineRunning: flag(raw.engineRunning, parked.engineRunning),
    speedKmh: Math.max(0, amount(raw.speedKmh, parked.speedKmh)),
    rpm: Math.max(0, amount(raw.rpm, parked.rpm)),
    steeringAngleDeg: clamp(amount(raw.steeringAngleDeg, parked.steeringAngleDeg), -720, 720),
    pedals: {
      throttlePct: clamp(amount(pedals.throttlePct, parked.pedals.throttlePct), 0, 100),
      brake: flag(pedals.brake, parked.pedals.brake),
      clutch: flag(pedals.clutch, parked.pedals.clutch),
    },
    wheelSpeedsKmh: normalizeWheelSpeeds(raw.wheelSpeedsKmh),
    fuelRateLph: fuelRate === null ? null : Math.max(0, fuelRate),
    fuelLevelRaw: fuelLevel === null ? null : clamp(fuelLevel, 0, 255),
    outsideTempC: reading(raw.outsideTempC),
    dashDimmer: dimmer === null ? null : clamp(dimmer, 0, 255),
    engineLoadPct: reading(raw.engineLoadPct),
    coolantTempC: reading(raw.coolantTempC),
    intakeTempC: reading(raw.intakeTempC),
    batteryVolts: reading(raw.batteryVolts),
  };
}

// ---------------------------------------------------------------- the model

/** What the model has to show for a vehicle state. */
export interface VehicleScene {
  open: Record<OpeningId, boolean>;
  /** Every lamp of the model, 0 (off) … 1 (lit). */
  lights: Record<LightId, number>;
  /** Front-wheel steer angle in radians, positive to the left (`WireframeCar.setSteer`). */
  steerRadians: number;
}

export function vehicleScene(state: VehicleState): VehicleScene {
  const lights = Object.fromEntries(LIGHT_IDS.map((id) => [id, 0])) as Record<LightId, number>;
  for (const id of VEHICLE_LIGHT_IDS) lights[id] = state.lights[id] ? 1 : 0;
  lights.reverse = state.reverseGear ? 1 : 0;
  lights.brake = state.pedals.brake ? 1 : 0;
  return {
    open: { ...state.open },
    lights,
    steerRadians: steeringWheelToRoadRad(state.steeringAngleDeg),
  };
}

/** Everything that is open (bonnet, doors, tailgate), in the model's order. */
export function openOpenings(state: VehicleState): OpeningId[] {
  return OPENING_IDS.filter((id) => state.open[id]);
}

// ---------------------------------------------------------------- what is wrong

/** Something about the car that wants attention, and the parts of the model that show where. */
export interface VehicleIssue {
  id: string;
  parts: readonly PartId[];
}

/**
 * What is wrong with the car as it stands: something left open **while it moves**. A door open on a
 * parked car is a state, not a fault — the model shows it and nothing is counted. The belt and the
 * handbrake are the instrument cluster's business and never count here (the owner found a count
 * nobody explains confusing). The Car app says how many problems there are and shows them on the
 * model — it never lists them; overdue maintenance is counted next to these (`lib/car/maintenance`).
 */
export function vehicleIssues(state: VehicleState): VehicleIssue[] {
  if (state.speedKmh <= 0) return [];
  return openOpenings(state).map((id) => ({ id: `open:${id}`, parts: [id] }));
}

/** The parts of the model to show as a problem, each once. */
export function issueParts(issues: readonly VehicleIssue[]): PartId[] {
  return [...new Set(issues.flatMap((issue) => issue.parts))];
}

// ---------------------------------------------------------------- live readings

export const READOUT_IDS = ["rpm", "speed", "engineLoad", "coolantTemp", "intakeTemp", "battery"] as const;
export type ReadoutId = (typeof READOUT_IDS)[number];

export interface Readout {
  id: ReadoutId;
  /** Ready to print; `--` when the car reports nothing for it. */
  value: string;
  unit: string;
}

/** What `--` stands for: a reading nobody has reported. Never a zero. */
export const NO_READING = "--";

const print = (value: number | null, decimals = 0) => (value === null ? NO_READING : value.toFixed(decimals));

/** The live readings of the Telemetry section, in the order they are shown. */
export function vehicleReadouts(state: VehicleState): Readout[] {
  return [
    { id: "rpm", value: print(state.rpm), unit: "rpm" },
    { id: "speed", value: print(state.speedKmh), unit: "km/h" },
    { id: "engineLoad", value: print(state.engineLoadPct), unit: "%" },
    { id: "coolantTemp", value: print(state.coolantTempC), unit: "°C" },
    { id: "intakeTemp", value: print(state.intakeTempC), unit: "°C" },
    { id: "battery", value: print(state.batteryVolts, 1), unit: "V" },
  ];
}
