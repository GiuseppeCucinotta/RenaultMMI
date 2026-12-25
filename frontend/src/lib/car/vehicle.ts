/**
 * What the car reports about itself, and what the Car app makes of it (pure).
 *
 * The first block of fields is what the CAN decoder publishes (`VehiclePayloadState`), keyed by the
 * model's own ids so nothing has to be translated twice; the readings after it are what an OBD
 * adapter will add, and are `null` until something reports them. Nothing feeds this from the car
 * yet: the state lives in `useVehicle` and only the debug panel writes to it.
 */
import { LIGHT_IDS, OPENING_IDS, type LightId, type OpeningId, type PartId } from "@/lib/wireframe/manifest";

/** The lamps the car reports on the bus. `brake` is not among them; `reverse` follows the gear. */
export const VEHICLE_LIGHT_IDS = [
  "position", "low_beam", "high_beam", "fog_front", "fog_rear", "indicator_l", "indicator_r",
] as const satisfies readonly LightId[];
export type VehicleLightId = (typeof VEHICLE_LIGHT_IDS)[number];

/** Climate accessories reported on the bus (`BO_ 884 CLIMATE` in grand_modus.dbc). */
export const VEHICLE_CLIMATE_IDS = ["airConditioning", "rearDefroster", "fanActive"] as const;
export type VehicleClimateId = (typeof VEHICLE_CLIMATE_IDS)[number];

export interface VehicleState {
  /** The bonnet, the four doors and the tailgate: true = open. */
  open: Record<OpeningId, boolean>;
  lights: Record<VehicleLightId, boolean>;
  climate: Record<VehicleClimateId, boolean>;
  parkingBrake: boolean;
  reverseGear: boolean;
  /** The driver's belt is fastened. */
  seatbelt: boolean;
  speedKmh: number;
  rpm: number;
  /** Calculated engine load, 0 … 100. */
  engineLoadPct: number | null;
  coolantTempC: number | null;
  intakeTempC: number | null;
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
  speedKmh: 0,
  rpm: 0,
  engineLoadPct: null,
  coolantTempC: null,
  intakeTempC: null,
  batteryVolts: null,
};

const flag = (value: unknown, fallback: boolean) => (typeof value === "boolean" ? value : fallback);
const amount = (value: unknown, fallback: number) => (typeof value === "number" && Number.isFinite(value) ? value : fallback);
const reading = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);
const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

/**
 * A vehicle state out of anything that crossed a process boundary: every field that is missing or of
 * the wrong type falls back to the parked car, and fields nobody knows are dropped.
 */
export function normalizeVehicle(input: unknown): VehicleState {
  const raw = record(input);
  const open = record(raw.open);
  const lights = record(raw.lights);
  const climate = record(raw.climate);
  const parked = PARKED_VEHICLE;
  return {
    open: Object.fromEntries(OPENING_IDS.map((id) => [id, flag(open[id], false)])) as Record<OpeningId, boolean>,
    lights: Object.fromEntries(VEHICLE_LIGHT_IDS.map((id) => [id, flag(lights[id], false)])) as Record<VehicleLightId, boolean>,
    climate: Object.fromEntries(VEHICLE_CLIMATE_IDS.map((id) => [id, flag(climate[id], false)])) as Record<VehicleClimateId, boolean>,
    parkingBrake: flag(raw.parkingBrake, parked.parkingBrake),
    reverseGear: flag(raw.reverseGear, parked.reverseGear),
    seatbelt: flag(raw.seatbelt, parked.seatbelt),
    speedKmh: Math.max(0, amount(raw.speedKmh, parked.speedKmh)),
    rpm: Math.max(0, amount(raw.rpm, parked.rpm)),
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
}

export function vehicleScene(state: VehicleState): VehicleScene {
  const lights = Object.fromEntries(LIGHT_IDS.map((id) => [id, 0])) as Record<LightId, number>;
  for (const id of VEHICLE_LIGHT_IDS) lights[id] = state.lights[id] ? 1 : 0;
  lights.reverse = state.reverseGear ? 1 : 0;
  return { open: { ...state.open }, lights };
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
