import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { setDisplayPower } from "../electron/backlight.ts";
import { PowerManager } from "../electron/power-manager.ts";
import { PARKED_VEHICLE, type VehicleState } from "../src/lib/car/vehicle.ts";
import {
  createInitialPowerState,
  deriveVehiclePowerEvents,
  parsePowerEvent,
  parsePowerLifecycleState,
  reducePowerLifecycle,
  type PowerLifecycleState,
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

function withReverse(reverseGear: boolean): VehicleState {
  return {
    ...PARKED_VEHICLE,
    reverseGear,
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

test("engine_start from standby wakes directly into running without leaving standby+ignition", () => {
  const standby = createInitialPowerState("standby");
  const started = reducePowerLifecycle(standby, { type: "engine_start" });
  assert.deepEqual(started, {
    phase: "running",
    ignition: "ignition",
    sequenceId: standby.sequenceId,
  });
});

test("ignition: ignition is idempotent once at ignition (does not skip Welcome), while accessory -> ignition enters running", () => {
  const standby = createInitialPowerState("standby");
  const wokeToIgnition = reducePowerLifecycle(standby, { type: "ignition", value: "ignition" });
  assert.equal(wokeToIgnition.phase, "welcome");
  assert.equal(wokeToIgnition.ignition, "ignition");
  assert.equal(wokeToIgnition.sequenceId, 1);

  // Duplicate `ignition: "ignition"` while already at ignition must be idempotent.
  const duplicate = reducePowerLifecycle(wokeToIgnition, { type: "ignition", value: "ignition" });
  assert.equal(duplicate, wokeToIgnition);
  assert.equal(duplicate.phase, "welcome");

  // Turning key from accessory -> ignition while Welcome is holding DOES enter running.
  const wokeToAccessory = reducePowerLifecycle(standby, { type: "ignition", value: "accessory" });
  const turnedToIgnition = reducePowerLifecycle(wokeToAccessory, {
    type: "ignition",
    value: "ignition",
  });
  assert.equal(turnedToIgnition.phase, "running");
  assert.equal(turnedToIgnition.ignition, "ignition");

  // Duplicate `ignition: "ignition"` while already running is also idempotent.
  assert.equal(
    reducePowerLifecycle(turnedToIgnition, { type: "ignition", value: "ignition" }),
    turnedToIgnition,
  );
});

test("reverse_engaged immediately dismisses Welcome so Park Assist is visible", () => {
  const welcome = createInitialPowerState("welcome");
  const dismissed = reducePowerLifecycle(welcome, { type: "reverse_engaged" });
  assert.equal(dismissed.phase, "running");
  assert.equal(dismissed.ignition, "accessory");

  const running = createInitialPowerState("running");
  assert.equal(reducePowerLifecycle(running, { type: "reverse_engaged" }), running);
});

test("deriveVehiclePowerEvents emits engine_start, driver_door_open, and reverse_engaged only on rising edges", () => {
  const closed = withDriverDoor(false);
  const open = withDriverDoor(true);

  assert.deepEqual(deriveVehiclePowerEvents(closed, open, "goodbye"), [
    { type: "driver_door_open" },
  ]);
  assert.deepEqual(deriveVehiclePowerEvents(open, open, "goodbye"), []);
  assert.deepEqual(deriveVehiclePowerEvents(closed, open, "running"), []);

  const engineOff = withEngine(false);
  const engineOn = withEngine(true);

  assert.deepEqual(deriveVehiclePowerEvents(engineOff, engineOn, "standby"), [
    { type: "engine_start" },
  ]);
  assert.deepEqual(deriveVehiclePowerEvents(engineOn, engineOn, "standby"), []);
  assert.deepEqual(deriveVehiclePowerEvents(engineOff, engineOn, "welcome"), [
    { type: "engine_start" },
  ]);
  assert.deepEqual(deriveVehiclePowerEvents(engineOn, engineOn, "welcome"), []);
  assert.deepEqual(deriveVehiclePowerEvents(engineOff, engineOn, "goodbye"), [
    { type: "engine_start" },
  ]);
  assert.deepEqual(deriveVehiclePowerEvents(engineOff, engineOn, "running"), []);

  const revOff = withReverse(false);
  const revOn = withReverse(true);
  assert.deepEqual(deriveVehiclePowerEvents(revOff, revOn, "welcome"), [
    { type: "reverse_engaged" },
  ]);
  assert.deepEqual(deriveVehiclePowerEvents(revOn, revOn, "welcome"), []);
  assert.deepEqual(deriveVehiclePowerEvents(revOff, revOn, "running"), []);
});

test("parsePowerEvent and parsePowerLifecycleState validate untrusted IPC payloads strictly", () => {
  assert.deepEqual(parsePowerEvent({ type: "ignition", value: "accessory" }), {
    type: "ignition",
    value: "accessory",
  });
  assert.deepEqual(parsePowerEvent({ type: "engine_start" }), { type: "engine_start" });
  assert.deepEqual(parsePowerEvent({ type: "reverse_engaged" }), { type: "reverse_engaged" });
  assert.deepEqual(parsePowerEvent({ type: "wake" }), { type: "wake" });
  assert.equal(parsePowerEvent({ type: "ignition", value: "invalid" }), null);
  assert.equal(parsePowerEvent({ type: "unknown" }), null);
  assert.equal(parsePowerEvent(null), null);

  assert.deepEqual(
    parsePowerLifecycleState({ phase: "welcome", ignition: "accessory", sequenceId: 2 }),
    { phase: "welcome", ignition: "accessory", sequenceId: 2 },
  );
  assert.equal(
    parsePowerLifecycleState({ phase: "bogus", ignition: "off", sequenceId: 0 }),
    null,
  );
  assert.equal(
    parsePowerLifecycleState({ phase: "running", ignition: "ignition", sequenceId: -1 }),
    null,
  );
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

test("formatWelcomeFuel computes percentage and liters directly from raw CAN ratio and rejects negative values", () => {
  assert.deepEqual(formatWelcomeFuel(28, 50, 56), {
    percent: 50,
    liters: 25,
    formatted: "50% · 25 L",
  });
  // Direct raw ratio avoids double-rounding: 5/56*50 = 4.464 -> 4 L (whereas 9% of 50 would round to 5 L).
  assert.deepEqual(formatWelcomeFuel(5, 50, 56), {
    percent: 9,
    liters: 4,
    formatted: "9% · 4 L",
  });
  assert.deepEqual(formatWelcomeFuel(0, 50, 56), {
    percent: 0,
    liters: 0,
    formatted: "0% · 0 L",
  });
  assert.deepEqual(formatWelcomeFuel(-1, 50, 56), {
    percent: null,
    liters: null,
    formatted: "--",
  });
  assert.deepEqual(formatWelcomeFuel(-50, 50, 56), {
    percent: null,
    liters: null,
    formatted: "--",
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

  const smallFuel = formatGoodbyeMetrics({ ...input, liters: 0.45 }, "l_per_100km", "en", "liters");
  assert.equal(smallFuel.fuelLiters, "0.45 liters");

  const kmPerL = formatGoodbyeMetrics(input, "km_per_l", "en", "liters");
  assert.equal(kmPerL.avgConsumption, "33.3 km/L");

  const empty = formatGoodbyeMetrics(null, "l_per_100km", "it", "litri");
  assert.equal(empty.hasAnyMetric, false);
  assert.equal(empty.distance, "--");
  assert.equal(empty.avgConsumption, "--");
  assert.equal(empty.avgSpeed, "--");
  assert.equal(empty.fuelLiters, "--");
});

/* ------------------------------ PowerManager -------------------------------- */

test("PowerManager drives transitions, emits state, runs hooks, and isolates hook errors", async () => {
  const log: string[] = [];
  const errors: string[] = [];
  const emitted: PowerLifecycleState[] = [];

  const manager = new PowerManager({
    bootMode: "running",
    onEnterGoodbye: async () => {
      log.push("enterGoodbye");
    },
    onEnterStandby: async () => {
      log.push("enterStandby");
      throw new Error("simulated backlight error");
    },
    onExitStandby: async () => {
      log.push("exitStandby");
    },
    onHookError: (hookName) => {
      errors.push(hookName);
    },
  });

  const unsub = manager.onStateChanged((state) => emitted.push(state));

  try {
    await manager.dispatch({ type: "ignition", value: "accessory" });
    assert.equal(manager.getState().phase, "goodbye");

    // Failing `onEnterStandby` hook must not reject dispatch or block subsequent wake.
    await manager.dispatch({ type: "driver_door_open" });
    assert.equal(manager.getState().phase, "standby");
    assert.deepEqual(errors, ["onEnterStandby"]);

    // Duplicate standby is a no-op: no extra emission or hook call.
    const countBeforeNoop = emitted.length;
    await manager.dispatch({ type: "standby" });
    assert.equal(emitted.length, countBeforeNoop);

    // Waking from standby via vehicle engine start fires onExitStandby and enters running.
    await manager.observeVehicle(withEngine(false), withEngine(true));
    assert.equal(manager.getState().phase, "running");
    assert.equal(manager.getState().ignition, "ignition");

    assert.deepEqual(log, ["enterGoodbye", "enterStandby", "exitStandby"]);
    assert.deepEqual(
      emitted.map((s) => s.phase),
      ["goodbye", "standby", "running"],
    );
  } finally {
    unsub();
    manager.dispose();
  }
});

test("PowerManager goodbyeTimeoutMs auto-enters standby and cancels when leaving goodbye", async () => {
  const log: string[] = [];
  let standbyResolve: (() => void) | null = null;
  const standbyReached = new Promise<void>((resolve) => {
    standbyResolve = resolve;
  });

  const manager = new PowerManager({
    bootMode: "running",
    goodbyeTimeoutMs: 40,
    onEnterStandby: () => {
      log.push("standby");
      standbyResolve?.();
    },
  });

  try {
    // Enter goodbye, then cancel by tapping before timeout fires.
    await manager.dispatch({ type: "goodbye" });
    await manager.dispatch({ type: "user_tap" });
    assert.equal(manager.getState().phase, "running");
    await new Promise((resolve) => setTimeout(resolve, 65));
    assert.equal(manager.getState().phase, "running");
    assert.deepEqual(log, []);

    // Enter goodbye again and let the auto-standby timer expire.
    await manager.dispatch({ type: "goodbye" });
    await standbyReached;
    assert.equal(manager.getState().phase, "standby");
    assert.equal(manager.getState().ignition, "off");
    assert.deepEqual(log, ["standby"]);
  } finally {
    manager.dispose();
  }
});

test("PowerManager deepStandbyTimeoutMs fires only while remaining in standby and clears on dispose", async () => {
  let deepFired = 0;
  let deepResolve: (() => void) | null = null;
  const deepPromise = new Promise<void>((resolve) => {
    deepResolve = resolve;
  });

  const manager = new PowerManager({
    bootMode: "running",
    deepStandbyTimeoutMs: 35,
    onDeepStandbyTimeout: () => {
      deepFired += 1;
      deepResolve?.();
    },
  });

  try {
    await manager.dispatch({ type: "standby" });
    // Wake before timeout -> deep standby must NOT fire.
    await manager.dispatch({ type: "wake" });
    await new Promise((resolve) => setTimeout(resolve, 55));
    assert.equal(deepFired, 0);

    // Reverse gear while in welcome dismisses Welcome via observeVehicle.
    await manager.observeVehicle(withReverse(false), withReverse(true));
    assert.equal(manager.getState().phase, "running");

    // Re-enter standby and allow deepStandbyTimeoutMs to fire.
    await manager.dispatch({ type: "standby" });
    await deepPromise;
    assert.equal(deepFired, 1);
  } finally {
    manager.dispose();
  }
});

/* ------------------------------ setDisplayPower ----------------------------- */

test("setDisplayPower toggles bl_power when present and falls back to brightness=0 restore when absent", async () => {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "backlight-power-test-"));
  try {
    // Case 1: sysfs device exposing `bl_power`.
    const blRoot = path.join(tmpRoot, "with-bl-power");
    const blDev = path.join(blRoot, "10-0045");
    await mkdir(blDev, { recursive: true });
    await writeFile(path.join(blDev, "bl_power"), "0\n", "utf8");
    await writeFile(path.join(blDev, "max_brightness"), "255\n", "utf8");
    await writeFile(path.join(blDev, "brightness"), "200\n", "utf8");

    assert.deepEqual(await setDisplayPower(false, blRoot), { hardware: true, on: false });
    assert.equal((await readFile(path.join(blDev, "bl_power"), "utf8")).trim(), "1");
    assert.equal((await readFile(path.join(blDev, "brightness"), "utf8")).trim(), "200");

    assert.deepEqual(await setDisplayPower(true, blRoot), { hardware: true, on: true });
    assert.equal((await readFile(path.join(blDev, "bl_power"), "utf8")).trim(), "0");

    // Case 2: sysfs device without `bl_power` -> falls back to brightness=0 and restores last value.
    const fallbackRoot = path.join(tmpRoot, "without-bl-power");
    const fallbackDev = path.join(fallbackRoot, "rpi_backlight");
    await mkdir(fallbackDev, { recursive: true });
    await writeFile(path.join(fallbackDev, "max_brightness"), "255\n", "utf8");
    await writeFile(path.join(fallbackDev, "brightness"), "180\n", "utf8");

    assert.deepEqual(await setDisplayPower(false, fallbackRoot), { hardware: true, on: false });
    assert.equal((await readFile(path.join(fallbackDev, "brightness"), "utf8")).trim(), "0");

    // Repeated blanking must not overwrite the saved brightness with 0.
    assert.deepEqual(await setDisplayPower(false, fallbackRoot), { hardware: true, on: false });
    assert.equal((await readFile(path.join(fallbackDev, "brightness"), "utf8")).trim(), "0");

    // Turning display back on restores the original raw brightness (180).
    assert.deepEqual(await setDisplayPower(true, fallbackRoot), { hardware: true, on: true });
    assert.equal((await readFile(path.join(fallbackDev, "brightness"), "utf8")).trim(), "180");

    // Case 3: missing sysfs root degrades cleanly.
    assert.deepEqual(await setDisplayPower(false, path.join(tmpRoot, "missing")), {
      hardware: false,
      on: false,
    });
  } finally {
    await rm(tmpRoot, { recursive: true, force: true });
  }
});
