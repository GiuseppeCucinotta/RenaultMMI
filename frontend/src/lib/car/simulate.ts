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
  engineRunning: true,
  speedKmh: 50,
  rpm: 2200,
  steeringAngleDeg: 0,
  pedals: { throttlePct: 32, brake: false, clutch: false },
  wheelSpeedsKmh: { fl: 50, fr: 50, rl: 50, rr: 50 },
  fuelRateLph: 4.4,
  fuelLevelRaw: 29,
  outsideTempC: 14,
  dashDimmer: 79,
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
  const speedKmh = Math.round(62 + 26 * wave(seconds, 23));
  const rpm = Math.round((2300 + 900 * throttle) / 10) * 10;
  const engineLoadPct = Math.round(42 + 30 * throttle);
  const throttlePct = Math.max(0, Math.min(100, Math.round(38 + 34 * throttle)));
  const brake = throttle < -0.72;
  const steeringAngleDeg = Math.round(65 * wave(seconds, 17) * 10) / 10;
  // Subtle inner/outer wheel differential matching the steering angle
  const turnBias = (steeringAngleDeg / 180) * 0.035;
  const left = Math.max(0, Math.round(speedKmh * (1 + turnBias) * 100) / 100);
  const right = Math.max(0, Math.round(speedKmh * (1 - turnBias) * 100) / 100);
  // Plausible 1.5 dCi fuel flow (0.6 L/h idle baseline up to ~13 L/h on acceleration)
  const fuelRateLph = brake
    ? 0.0
    : Math.round((0.62 + (engineLoadPct / 100) * (rpm / 3500) * 13.5) * 100) / 100;

  return {
    ...state,
    engineRunning: true,
    speedKmh,
    rpm,
    steeringAngleDeg,
    pedals: { throttlePct: brake ? 0 : throttlePct, brake, clutch: false },
    wheelSpeedsKmh: { fl: left, fr: right, rl: left, rr: right },
    fuelRateLph,
    fuelLevelRaw: state.fuelLevelRaw ?? 29,
    outsideTempC: Math.round((14 + 0.5 * wave(seconds, 90)) * 10) / 10,
    engineLoadPct,
    coolantTempC: Math.round(89 + 2 * wave(seconds, 37)),
    intakeTempC: Math.round(29 + 3 * wave(seconds, 53)),
    batteryVolts: Math.round((14.1 + 0.15 * wave(seconds, 7)) * 10) / 10,
  };
}
