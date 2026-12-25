/**
 * Made-up cars for the debug panel (pure): a few states worth a tap, and a drive that changes with
 * time. Nothing here reaches the car — it only gives the Car app something to show before a real
 * feed exists.
 */
import { PARKED_VEHICLE, type VehicleState } from "./vehicle";

export const VEHICLE_PRESET_IDS = ["parked", "driving", "allOpen"] as const;
export type VehiclePresetId = (typeof VEHICLE_PRESET_IDS)[number];

const DRIVING: VehicleState = {
  ...PARKED_VEHICLE,
  lights: { ...PARKED_VEHICLE.lights, position: true, low_beam: true },
  parkingBrake: false,
  seatbelt: true,
  speedKmh: 50,
  rpm: 2200,
  engineLoadPct: 35,
  coolantTempC: 90,
  intakeTempC: 28,
  batteryVolts: 14.1,
};

export const VEHICLE_PRESETS: Record<VehiclePresetId, VehicleState> = {
  parked: PARKED_VEHICLE,
  driving: DRIVING,
  allOpen: {
    ...PARKED_VEHICLE,
    open: { bonnet: true, door_fl: true, door_fr: true, door_rl: true, door_rr: true, tailgate: true },
  },
};

const wave = (seconds: number, period: number) => Math.sin((seconds / period) * 2 * Math.PI);

/**
 * The car a while into a drive: the readings of the `driving` preset, swaying as a foot on the
 * throttle would make them. Doors, lamps and flags are kept from `state`. The same moment always
 * gives the same car.
 */
export function driveAt(state: VehicleState, seconds: number): VehicleState {
  const throttle = (wave(seconds, 11) + wave(seconds, 4.3) * 0.5) / 1.5;      // -1 … 1
  return {
    ...state,
    speedKmh: Math.round(62 + 26 * wave(seconds, 23)),
    rpm: Math.round((2300 + 900 * throttle) / 10) * 10,
    engineLoadPct: Math.round(42 + 30 * throttle),
    coolantTempC: Math.round(89 + 2 * wave(seconds, 37)),
    intakeTempC: Math.round(29 + 3 * wave(seconds, 53)),
    batteryVolts: Math.round((14.1 + 0.15 * wave(seconds, 7)) * 10) / 10,
  };
}
