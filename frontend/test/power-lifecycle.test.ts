import test from "node:test";
import assert from "node:assert/strict";

import { PARKED_VEHICLE, type VehicleState } from "../src/lib/car/vehicle.ts";
import {
  createInitialPowerState,
  deriveVehiclePowerEvents,
  parsePowerEvent,
  reducePowerLifecycle,
} from "../src/lib/power/lifecycle.ts";
import {
  formatGoodbyeMetrics,
  formatWelcomeFuel,
  formatWelcomeOdometer,
  getWelcomeTimeline,
  WELCOME_TIMELINE,
  WELCOME_TIMELINE_REDUCED,
} from "../src/lib/power/timeline.ts";

function withDriverDoor(open: boolean): VehicleState {
  return {
    ...PARKED_VEHICLE,
    open: { ...PARKED_VEHICLE.open, door_fl: open },
  };
}

function withEngine(running: boolean): VehicleState {
  return {
    ...PARKED_VEHICLE,
    engineRunning: running,
  };
}

/* ------------------------------- state machine ------------------------------ */

test("waking from standby into accessory plays Welcome and holds until engine starts or tap", () => {
  const standby = createInitialPowerState("standby");
  assert.equal(standby.phase, "standby");
  assert.equal(standby.ignition, "off");

  const waking = reducePowerLifecycle(standby, { type: "ignition", value: "accessory" });
  assert.equal(waking.phase, "welcome");
  assert.equal(waking.ignition, "accessory");
  assert.equal(waking.sequenceId, 1);

  // Engine start transitions Welcome -> running.
  const started = reducePowerLifecycle(waking, { type: "engine_start" });
  assert.equal(started.phase, "running");
  assert.equal(started.ignition, "ignition");
  assert.equal(started.sequenceId, 1);

  // Turning key to Ignition while Welcome is holding also enters running.
  const byIgnition = reducePowerLifecycle(waking, { type: "ignition", value: "ignition" });
  assert.equal(byIgnition.phase, "running");
  assert.equal(byIgnition.ignition, "ignition");

  // Tapping the display skips/dismisses Welcome into running.
  const byTap = reducePowerLifecycle(waking, { type: "user_tap" });
  assert.equal(byTap.phase, "running");
  assert.equal(byTap.ignition, "accessory");
});

test("ignition -> accessory while running shows Goodbye; driver door open enters Standby", () => {
  const running = createInitialPowerState("running");
  const goodbye = reducePowerLifecycle(running, { type: "ignition", value: "accessory" });
  assert.equal(goodbye.phase, "goodbye");
  assert.equal(goodbye.ignition, "accessory");
  assert.equal(goodbye.sequenceId, 1);

  const standby = reducePowerLifecycle(goodbye, { type: "driver_door_open" });
  assert.equal(standby.phase, "standby");
  assert.equal(standby.ignition, "off");
});

test("Goodbye stays dismissible by tap (return to MMI) or engine restart, and shuts off on key off", () => {
  const running = createInitialPowerState("running");
  const goodbye = reducePowerLifecycle(running, { type: "goodbye" });
  assert.equal(goodbye.phase, "goodbye");

  const returned = reducePowerLifecycle(goodbye, { type: "user_tap" });
  assert.equal(returned.phase, "running");
  assert.equal(returned.ignition, "accessory");

  const restarted = reducePowerLifecycle(goodbye, { type: "engine_start" });
  assert.equal(restarted.phase, "running");
  assert.equal(restarted.ignition, "ignition");

  const off = reducePowerLifecycle(goodbye, { type: "ignition", value: "off" });
  assert.equal(off.phase, "standby");
  assert.equal(off.ignition, "off");
});

test("driver_door_open only triggers standby from Goodbye, not while driving or running", () => {
  const running = createInitialPowerState("running");
  assert.equal(reducePowerLifecycle(running, { type: "driver_door_open" }), running);

  const welcome = createInitialPowerState("welcome");
  assert.equal(reducePowerLifecycle(welcome, { type: "driver_door_open" }), welcome);
});

test("repeated wake or goodbye events increment sequenceId so overlays remount cleanly", () => {
  const s0 = createInitialPowerState("running");
  const s1 = reducePowerLifecycle(s0, { type: "wake" });
  const s2 = reducePowerLifecycle(s1, { type: "wake" });
  assert.equal(s2.phase, "welcome");
  assert.equal(s2.sequenceId, s1.sequenceId + 1);
});

test("deriveVehiclePowerEvents emits engine_start and driver_door_open only on rising edges", () => {
  const closed = withDriverDoor(false);
  const open = withDriverDoor(true);

  assert.deepEqual(deriveVehiclePowerEvents(closed, open, "goodbye"), [
    { type: "driver_door_open" },
  ]);
  assert.deepEqual(deriveVehiclePowerEvents(open, open, "goodbye"), []);
  assert.deepEqual(deriveVehiclePowerEvents(closed, open, "running"), []);

  const engineOff = withEngine(false);
  const engineOn = withEngine(true);

  assert.deepEqual(deriveVehiclePowerEvents(engineOff, engineOn, "welcome"), [
    { type: "engine_start" },
  ]);
  assert.deepEqual(deriveVehiclePowerEvents(engineOn, engineOn, "welcome"), []);
  assert.deepEqual(deriveVehiclePowerEvents(engineOff, engineOn, "goodbye"), [
    { type: "engine_start" },
  ]);
  assert.deepEqual(deriveVehiclePowerEvents(engineOff, engineOn, "running"), []);
});

test("parsePowerEvent validates untrusted IPC payloads strictly", () => {
  assert.deepEqual(parsePowerEvent({ type: "ignition", value: "accessory" }), {
    type: "ignition",
    value: "accessory",
  });
  assert.deepEqual(parsePowerEvent({ type: "engine_start" }), { type: "engine_start" });
  assert.deepEqual(parsePowerEvent({ type: "wake" }), { type: "wake" });
  assert.equal(parsePowerEvent({ type: "ignition", value: "invalid" }), null);
  assert.equal(parsePowerEvent({ type: "unknown" }), null);
  assert.equal(parsePowerEvent(null), null);
});

/* --------------------------- timeline & formatting -------------------------- */

test("Welcome timeline follows strict sequence: black -> logo -> car -> text -> headlights", () => {
  assert.equal(getWelcomeTimeline(false), WELCOME_TIMELINE);
  assert.equal(getWelcomeTimeline(true), WELCOME_TIMELINE_REDUCED);

  assert.ok(WELCOME_TIMELINE.logoDelayMs > 0, "starts from pure black");
  assert.ok(
    WELCOME_TIMELINE.carApproachDelayMs > WELCOME_TIMELINE.logoDelayMs + WELCOME_TIMELINE.logoFadeMs,
    "logo holds briefly on black before car emerges",
  );
  assert.ok(
    WELCOME_TIMELINE.textDelayMs > WELCOME_TIMELINE.carApproachDelayMs,
    "text appears after the Modus has emerged",
  );
  assert.ok(
    WELCOME_TIMELINE.lightsOnDelayMs > WELCOME_TIMELINE.textDelayMs,
    "headlights ignite after text starts appearing",
  );
});

test("formatWelcomeOdometer formats rounded km per locale and degrades to -- km", () => {
  assert.equal(formatWelcomeOdometer(190453.4, "en"), "190,453 km");
  assert.equal(formatWelcomeOdometer(null, "en"), "-- km");
  assert.equal(formatWelcomeOdometer(-10, "it"), "-- km");
});

test("formatWelcomeFuel computes percentage and liters from raw CAN tank level", () => {
  assert.deepEqual(formatWelcomeFuel(28, 50, 56), {
    percent: 50,
    liters: 25,
    formatted: "50% · 25 L",
  });
  assert.deepEqual(formatWelcomeFuel(null, 50, 56), {
    percent: null,
    liters: null,
    formatted: "--",
  });
});

test("formatGoodbyeMetrics formats all four rows in both l/100km and km/L", () => {
  const input = {
    distanceKm: 200,
    liters: 6,
    avgSpeedKmh: 85.4,
    avgConsumptionLPer100km: 3.0,
    avgConsumptionKmPerL: 33.33,
  };

  const metricEn = formatGoodbyeMetrics(input, "l_per_100km", "en", "liters");
  assert.equal(metricEn.distance, "200 km");
  assert.equal(metricEn.avgConsumption, "3.0 l/100km");
  assert.equal(metricEn.avgSpeed, "85 km/h");
  assert.equal(metricEn.fuelLiters, "6.0 liters");
  assert.equal(metricEn.hasAnyMetric, true);

  const kmPerL = formatGoodbyeMetrics(input, "km_per_l", "en", "liters");
  assert.equal(kmPerL.avgConsumption, "33.3 km/L");

  const empty = formatGoodbyeMetrics(null, "l_per_100km", "it", "litri");
  assert.equal(empty.hasAnyMetric, false);
  assert.equal(empty.distance, "--");
  assert.equal(empty.avgConsumption, "--");
  assert.equal(empty.avgSpeed, "--");
  assert.equal(empty.fuelLiters, "--");
});
