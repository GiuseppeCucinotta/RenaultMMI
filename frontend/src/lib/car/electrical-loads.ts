/**
 * On-demand electrical & auxiliary load estimation (EcoMeter) for the Renault Grand Modus 1.5 dCi.
 *
 * Pure derivation from `VehicleState` (`climate`, `lights`, `pedals.brake`, `reverseGear`,
 * `batteryVolts`, `fuelRateLph`) — zero timers, zero background work. Estimates alternator
 * electrical load, belt-driven A/C mechanical load, extra fuel consumption in L/h, and share of
 * live CAN total engine fuel flow.
 */
import type { VehicleState } from "./vehicle";

/** Full-scale top of the EcoMeter bar, in extra L/h. */
export const ECOMETER_MAX_LPH = 1.0;

/** Fallback system voltage (engine running) when live `batteryVolts` is missing or implausible. */
export const NOMINAL_VOLTAGE = 13.8;

/** Minimum plausible battery voltage accepted for current (A) calculation. */
const MIN_VALID_VOLTAGE = 6;

/** Minimum live engine fuel flow (L/h) required to compute a meaningful accessory share %. */
const MIN_SHARE_FUEL_LPH = 0.05;

/**
 * Accessories reported on the CAN bus (`grand_modus.dbc` → `VehicleState`), ordered from heaviest
 * to lightest load.
 */
export const ELECTRICAL_CONSUMER_IDS = [
  "airConditioning",
  "rearDefroster",
  "fanActive",
  "high_beam",
  "low_beam",
  "fog_front",
  "brakeLights",
  "reverseGear",
  "position",
  "indicator_l",
  "indicator_r",
  "fog_rear",
] as const;

export type ElectricalConsumerId = (typeof ELECTRICAL_CONSUMER_IDS)[number];

export type LoadSeverity = "idle" | "low" | "medium" | "high";

export interface ElectricalConsumerSpec {
  id: ElectricalConsumerId;
  /** Alternator electrical draw in watts. */
  electricalWatts: number;
  /** Direct engine belt load in watts (A/C compressor). */
  mechanicalWatts: number;
  /** Combined equivalent load (`electricalWatts + mechanicalWatts`). */
  totalWatts: number;
  /** Estimated extra fuel consumption in L/h on the 1.5 dCi. */
  fuelLph: number;
}

export type ActiveConsumer = ElectricalConsumerSpec;

export interface ElectricalLoadSummary {
  /** Active consumers sorted by `fuelLph` descending, then `totalWatts` descending. */
  active: ActiveConsumer[];
  /** Sum of electrical loads drawn from the alternator (W). */
  electricalWatts: number;
  /** Sum of direct belt-driven mechanical loads (W). */
  mechanicalWatts: number;
  /** Combined electrical + mechanical load (W). */
  totalWatts: number;
  /** Voltage used to compute `amps` (live `batteryVolts` when > 6 V, else `NOMINAL_VOLTAGE`). */
  voltage: number;
  /** Estimated alternator current draw (`electricalWatts / voltage`). */
  amps: number;
  /** Sum of extra fuel consumption across all active consumers (L/h). */
  extraFuelLph: number;
  /** Normalized EcoMeter fill in `0 … 1` (`clamp(extraFuelLph / ECOMETER_MAX_LPH, 0, 1)`). */
  ecoRatio: number;
  severity: LoadSeverity;
  /** Instantaneous total engine fuel flow in L/h from CAN (`0x551`), or `null` when unavailable. */
  totalEngineFuelLph: number | null;
  /** Share of current engine fuel burn caused by active accessories (`0 … 100`), or `null` when unavailable/cut. */
  shareOfTotalPct: number | null;
}

const spec = (
  id: ElectricalConsumerId,
  electricalWatts: number,
  mechanicalWatts: number,
  fuelLph: number,
): ElectricalConsumerSpec => ({
  id,
  electricalWatts,
  mechanicalWatts,
  totalWatts: electricalWatts + mechanicalWatts,
  fuelLph,
});

/** Per-accessory load catalogue for the Grand Modus 1.5 dCi. */
export const ELECTRICAL_CONSUMERS: Readonly<Record<ElectricalConsumerId, ElectricalConsumerSpec>> = {
  airConditioning: spec("airConditioning", 300, 1100, 0.45),
  rearDefroster: spec("rearDefroster", 240, 0, 0.13),
  fanActive: spec("fanActive", 120, 0, 0.06),
  high_beam: spec("high_beam", 110, 0, 0.06),
  low_beam: spec("low_beam", 110, 0, 0.06),
  fog_front: spec("fog_front", 110, 0, 0.06),
  brakeLights: spec("brakeLights", 63, 0, 0.03),
  reverseGear: spec("reverseGear", 42, 0, 0.02),
  position: spec("position", 25, 0, 0.01),
  indicator_l: spec("indicator_l", 25, 0, 0.01),
  indicator_r: spec("indicator_r", 25, 0, 0.01),
  fog_rear: spec("fog_rear", 21, 0, 0.01),
};

function isConsumerActive(vehicle: VehicleState, id: ElectricalConsumerId): boolean {
  switch (id) {
    case "airConditioning":
      return vehicle.climate.airConditioning;
    case "rearDefroster":
      return vehicle.climate.rearDefroster;
    case "fanActive":
      return vehicle.climate.fanActive;
    case "brakeLights":
      return vehicle.pedals.brake;
    case "reverseGear":
      return vehicle.reverseGear;
    case "high_beam":
    case "low_beam":
    case "fog_front":
    case "position":
    case "indicator_l":
    case "indicator_r":
    case "fog_rear":
      return vehicle.lights[id];
  }
}

/** Normalized EcoMeter fill (`0 … 1`) for an extra fuel draw in L/h. */
export function ecoRatioFor(extraFuelLph: number): number {
  if (!Number.isFinite(extraFuelLph) || extraFuelLph <= 0) return 0;
  return Math.min(1, extraFuelLph / ECOMETER_MAX_LPH);
}

/** Severity band for an extra fuel draw in L/h. */
export function loadSeverityFor(extraFuelLph: number): LoadSeverity {
  if (!Number.isFinite(extraFuelLph) || extraFuelLph <= 0) return "idle";
  if (extraFuelLph <= 0.25) return "low";
  if (extraFuelLph <= 0.6) return "medium";
  return "high";
}

/** Formats extra fuel draw as `+0.00` (without unit). */
export function formatExtraFuel(extraFuelLph: number): string {
  const safe = Number.isFinite(extraFuelLph) && extraFuelLph > 0 ? extraFuelLph : 0;
  return `+${safe.toFixed(2)}`;
}

/** Evaluates active accessories, electrical/mechanical watts, alternator amps, and EcoMeter state. */
export function evaluateElectricalLoads(vehicle: VehicleState): ElectricalLoadSummary {
  const active: ActiveConsumer[] = [];
  let electricalWatts = 0;
  let mechanicalWatts = 0;
  let rawFuelLph = 0;

  for (const id of ELECTRICAL_CONSUMER_IDS) {
    if (!isConsumerActive(vehicle, id)) continue;
    const consumer = ELECTRICAL_CONSUMERS[id];
    active.push(consumer);
    electricalWatts += consumer.electricalWatts;
    mechanicalWatts += consumer.mechanicalWatts;
    rawFuelLph += consumer.fuelLph;
  }

  active.sort((a, b) => b.fuelLph - a.fuelLph || b.totalWatts - a.totalWatts);

  const totalWatts = electricalWatts + mechanicalWatts;
  const voltage =
    vehicle.batteryVolts !== null &&
    Number.isFinite(vehicle.batteryVolts) &&
    vehicle.batteryVolts > MIN_VALID_VOLTAGE
      ? vehicle.batteryVolts
      : NOMINAL_VOLTAGE;
  const amps = electricalWatts / voltage;
  const extraFuelLph = Math.round(rawFuelLph * 100) / 100;
  const totalEngineFuelLph =
    vehicle.fuelRateLph !== null && Number.isFinite(vehicle.fuelRateLph) && vehicle.fuelRateLph >= 0
      ? vehicle.fuelRateLph
      : null;
  const shareOfTotalPct =
    totalEngineFuelLph !== null && totalEngineFuelLph > MIN_SHARE_FUEL_LPH && extraFuelLph > 0
      ? Math.min(100, Math.round((extraFuelLph / totalEngineFuelLph) * 100))
      : totalEngineFuelLph !== null && extraFuelLph === 0
        ? 0
        : null;

  return {
    active,
    electricalWatts,
    mechanicalWatts,
    totalWatts,
    voltage,
    amps,
    extraFuelLph,
    ecoRatio: ecoRatioFor(extraFuelLph),
    severity: loadSeverityFor(extraFuelLph),
    totalEngineFuelLph,
    shareOfTotalPct,
  };
}
