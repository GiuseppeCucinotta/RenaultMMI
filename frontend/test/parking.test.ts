import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  DEFAULT_PARKING_SETTINGS,
  PARKING_SOUND_IDS,
  parkingSettingsFromValues,
  parkingSoundResetPatch,
} from "@shared/parking-audio";
import { normalizeVehicle } from "@/lib/car/vehicle";
import {
  AUTO_DISMISS_SPEED_KMH,
  closeParkingManually,
  expireParkingHold,
  INITIAL_PARKING_LIFECYCLE,
  openParkingManually,
  reduceParkingVehicle,
  REVERSE_HOLD_MS,
} from "@/lib/parking/lifecycle";
import {
  distanceToSensorBand,
  PDC_CONTINUOUS_CM,
  PDC_MAX_RANGE_CM,
  resolveBeepCadence,
  summarizeParkingSensors,
} from "@/lib/parking/sensors";
import {
  getParkingSoundPack,
  listParkingSoundPacks,
  playEngagementChime,
  registerParkingSoundPack,
  transposeFrequencyHz,
  volumePctToGain,
  type ParkingSoundPack,
} from "@/lib/parking/sound-engine";
import {
  buildCameraGuidelines,
  buildTopDownGuidelines,
  pointsToSvgPath,
  steeringToRoadWheelRad,
} from "@/lib/parking/trajectory";

describe("parking settings contract", () => {
  test("normalizes defaults and clamps out-of-range pitch and volume", () => {
    assert.deepEqual(parkingSettingsFromValues(undefined), DEFAULT_PARKING_SETTINGS);

    const parsed = parkingSettingsFromValues({
      parkingAutoOpen: false,
      parkingAudioDucking: false,
      parkingAudioDuckingPct: 120,
      parkingGuidelinesDefault: false,
      parkingSoundEnabled: true,
      parkingSoundType: "guitar",
      parkingSoundPitch: 99,
      parkingSoundVolume: 2,
    });
    assert.equal(parsed.autoOpen, false);
    assert.equal(parsed.audioDucking, false);
    assert.equal(parsed.audioDuckingPct, 100);
    assert.equal(parsed.guidelinesDefault, false);
    assert.equal(parsed.soundType, "guitar");
    assert.equal(parsed.soundPitchSemitones, 6);
    assert.equal(parsed.soundVolumePct, 10);

    const invalidSound = parkingSettingsFromValues({ parkingSoundType: "kazoo" });
    assert.equal(invalidSound.soundType, DEFAULT_PARKING_SETTINGS.soundType);

    const reset = parkingSoundResetPatch();
    assert.equal(reset.parkingSoundType, "oem_beep");
    assert.equal(reset.parkingSoundPitch, 0);
  });
});

describe("parking sensors classification & beep cadence", () => {
  test("maps distances to far / mid / near / null bands", () => {
    assert.equal(distanceToSensorBand(null), null);
    assert.equal(distanceToSensorBand(PDC_MAX_RANGE_CM + 1), null);
    assert.equal(distanceToSensorBand(150), "far");
    assert.equal(distanceToSensorBand(100), "far");
    assert.equal(distanceToSensorBand(95), "mid");
    assert.equal(distanceToSensorBand(46), "mid");
    assert.equal(distanceToSensorBand(45), "near");
    assert.equal(distanceToSensorBand(20), "near");
  });

  test("summarizes rear tuple into bands, closest distance, and side", () => {
    const clear = summarizeParkingSensors(null);
    assert.equal(clear.hasObstacle, false);
    assert.equal(clear.closestCm, null);
    assert.equal(clear.closestBand, null);

    const summary = summarizeParkingSensors({ rear: [40, 88, 130, null] });
    assert.equal(summary.hasObstacle, true);
    assert.equal(summary.closestCm, 40);
    assert.equal(summary.closestBand, "near");
    assert.equal(summary.closestSide, "left");
    assert.deepEqual(summary.bands, {
      sensor_rear_1: "near",
      sensor_rear_2: "mid",
      sensor_rear_3: "far",
      sensor_rear_4: null,
    });
  });

  test("cadence speeds up smoothly and switches to continuous at <= 35 cm", () => {
    const silent = resolveBeepCadence(null);
    assert.equal(silent.active, false);

    const far = resolveBeepCadence(140);
    const mid = resolveBeepCadence(75);
    const nearDiscrete = resolveBeepCadence(40);
    const critical = resolveBeepCadence(PDC_CONTINUOUS_CM);

    assert.equal(far.active, true);
    assert.equal(far.continuous, false);
    assert.ok(far.intervalMs > mid.intervalMs);
    assert.ok(mid.intervalMs > nearDiscrete.intervalMs);
    assert.equal(critical.active, true);
    assert.equal(critical.continuous, true);
    assert.equal(critical.urgency, 1);
  });

  test("normalizeVehicle preserves valid rear sensor tuples and drops invalid ones", () => {
    const valid = normalizeVehicle({ parkingSensors: { rear: [30, 80, null, 140] } });
    assert.deepEqual(valid.parkingSensors, { rear: [30, 80, null, 140] });

    const invalid = normalizeVehicle({ parkingSensors: { rear: [30, 80] } });
    assert.equal(invalid.parkingSensors, null);
  });
});

describe("Ackermann steering trajectory geometry", () => {
  test("straight steering produces symmetric tracks and null turning radius", () => {
    const guide = buildCameraGuidelines(0, { width: 1200, height: 480 });
    assert.equal(guide.turningRadiusM, null);
    assert.equal(guide.roadWheelDeg, 0);
    assert.equal(guide.crossbars.length, 3);

    const farLeft = guide.leftTrack[guide.leftTrack.length - 1];
    const farRight = guide.rightTrack[guide.rightTrack.length - 1];
    assert.ok(Math.abs((farLeft.x + farRight.x) / 2 - 600) < 0.5);
  });

  test("left and right steering curve symmetrically in opposite directions", () => {
    const right = buildCameraGuidelines(320, { width: 1200, height: 480 });
    const left = buildCameraGuidelines(-320, { width: 1200, height: 480 });

    assert.ok(right.turningRadiusM !== null && right.turningRadiusM > 0);
    assert.ok(left.turningRadiusM !== null && left.turningRadiusM < 0);

    const rightEnd = right.centerLine[right.centerLine.length - 1];
    const leftEnd = left.centerLine[left.centerLine.length - 1];
    assert.ok(rightEnd.x > 600);
    assert.ok(leftEnd.x < 600);
    assert.ok(Math.abs((rightEnd.x - 600) + (leftEnd.x - 600)) < 1);
  });

  test("clamps road-wheel steer angle at full lock", () => {
    const lock = steeringToRoadWheelRad(900);
    const full = steeringToRoadWheelRad(720);
    assert.equal(lock, full);
  });

  test("top-down guidelines extend downward in reverse and upward when forward", () => {
    const rev = buildTopDownGuidelines(180, {
      reverse: true,
      bumperCenter: { x: 200, y: 300 },
      pxPerMeter: 50,
    });
    const fwd = buildTopDownGuidelines(180, {
      reverse: false,
      bumperCenter: { x: 200, y: 120 },
      pxPerMeter: 50,
    });
    assert.ok(rev.centerLine[rev.centerLine.length - 1].y > 300);
    assert.ok(fwd.centerLine[fwd.centerLine.length - 1].y < 120);
    assert.ok(pointsToSvgPath(rev.leftTrack).startsWith("M"));
  });
});

describe("Park Assist auto-open / hold / dismiss lifecycle", () => {
  test("opens on reverse rising edge, holds after exit, and closes on hold expiry or speed", () => {
    let state = INITIAL_PARKING_LIFECYCLE;

    // Reverse engaged -> auto opens
    state = reduceParkingVehicle(state, { reverseGear: true, speedKmh: 0, autoOpen: true, nowMs: 1_000 });
    assert.equal(state.open, true);
    assert.equal(state.reason, "reverse");

    // Reverse disengaged -> holds open for REVERSE_HOLD_MS
    state = reduceParkingVehicle(state, { reverseGear: false, speedKmh: 3, autoOpen: true, nowMs: 2_000 });
    assert.equal(state.open, true);
    assert.equal(state.holdUntilMs, 2_000 + REVERSE_HOLD_MS);

    // Before expiry -> stays open
    state = expireParkingHold(state, 2_000 + REVERSE_HOLD_MS - 1);
    assert.equal(state.open, true);

    // At expiry -> closes
    state = expireParkingHold(state, 2_000 + REVERSE_HOLD_MS);
    assert.equal(state.open, false);

    // Re-enter reverse, exit, then accelerate past AUTO_DISMISS_SPEED_KMH -> closes immediately
    state = reduceParkingVehicle(state, { reverseGear: true, speedKmh: 0, autoOpen: true, nowMs: 10_000 });
    assert.equal(state.open, true);
    state = reduceParkingVehicle(state, {
      reverseGear: false,
      speedKmh: AUTO_DISMISS_SPEED_KMH,
      autoOpen: true,
      nowMs: 10_500,
    });
    assert.equal(state.open, false);
  });

  test("manual dismiss while in reverse does not re-open until reverse is re-engaged", () => {
    let state = reduceParkingVehicle(INITIAL_PARKING_LIFECYCLE, {
      reverseGear: true,
      speedKmh: 0,
      autoOpen: true,
      nowMs: 1_000,
    });
    assert.equal(state.open, true);

    state = closeParkingManually(state);
    assert.equal(state.open, false);

    // Still in reverse -> stays closed
    state = reduceParkingVehicle(state, { reverseGear: true, speedKmh: 2, autoOpen: true, nowMs: 2_000 });
    assert.equal(state.open, false);

    // Disengage reverse, then engage again -> opens cleanly
    state = reduceParkingVehicle(state, { reverseGear: false, speedKmh: 0, autoOpen: true, nowMs: 3_000 });
    state = reduceParkingVehicle(state, { reverseGear: true, speedKmh: 0, autoOpen: true, nowMs: 4_000 });
    assert.equal(state.open, true);
  });

  test("manual open stays open when not in reverse", () => {
    let state = openParkingManually(INITIAL_PARKING_LIFECYCLE);
    assert.equal(state.open, true);
    assert.equal(state.reason, "manual");

    state = reduceParkingVehicle(state, { reverseGear: false, speedKmh: 0, autoOpen: true, nowMs: 5_000 });
    assert.equal(state.open, true);
  });
});

describe("extensible parking sound engine registry", () => {
  test("ships all 5 built-in sound packs and supports semitone pitch transposition", () => {
    const packs = listParkingSoundPacks();
    for (const id of PARKING_SOUND_IDS) {
      assert.ok(packs.includes(id), `expected sound pack "${id}" to be registered`);
      assert.equal(getParkingSoundPack(id).id, id);
    }

    const base = 440;
    assert.equal(transposeFrequencyHz(base, 0), 440);
    assert.ok(transposeFrequencyHz(base, 6) > base);
    assert.ok(transposeFrequencyHz(base, -6) < base);
    assert.ok(volumePctToGain(100) > volumePctToGain(50));
    assert.ok(volumePctToGain(50) > volumePctToGain(10));
  });

  test("allows registering a custom sound pack override cleanly", () => {
    const original = getParkingSoundPack("arcade");
    const custom: ParkingSoundPack = {
      id: "arcade",
      baseFrequencyHz: 500,
      triggerPulse: () => undefined,
    };
    registerParkingSoundPack(custom);
    assert.equal(getParkingSoundPack("arcade").baseFrequencyHz, 500);
    // Restore original so other tests stay isolated
    registerParkingSoundPack(original);
  });

  test("playEngagementChime degrades cleanly when Web Audio is unavailable", () => {
    const stop = playEngagementChime({
      soundType: "guitar",
      pitchSemitones: 2,
      volumePct: 75,
    });
    assert.equal(typeof stop, "function");
    stop();
  });
});
