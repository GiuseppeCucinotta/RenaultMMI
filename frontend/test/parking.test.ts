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
  MANUAL_DISMISS_SPEED_KMH,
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
  ParkingBeeper,
  playEngagementChime,
  previewParkingSound,
  registerParkingSoundPack,
  transposeFrequencyHz,
  volumePctToGain,
  type ParkingSoundPack,
} from "@/lib/parking/sound-engine";
import {
  buildCameraGuidelines,
  buildTopDownGuidelines,
  GRAND_MODUS_GEOMETRY,
  pointsToSvgPath,
  sampleGroundArcPoint,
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

  test("rejects null, boolean, and blank strings in clampInt instead of clamping 0 to min", () => {
    const nullValues = parkingSettingsFromValues({
      parkingAudioDuckingPct: null,
      parkingSoundPitch: null,
      parkingSoundVolume: null,
    });
    assert.equal(nullValues.audioDuckingPct, DEFAULT_PARKING_SETTINGS.audioDuckingPct);
    assert.equal(nullValues.soundPitchSemitones, DEFAULT_PARKING_SETTINGS.soundPitchSemitones);
    assert.equal(nullValues.soundVolumePct, DEFAULT_PARKING_SETTINGS.soundVolumePct);

    const badTypes = parkingSettingsFromValues({
      parkingAudioDuckingPct: "",
      parkingSoundPitch: "   ",
      parkingSoundVolume: false,
    });
    assert.equal(badTypes.audioDuckingPct, DEFAULT_PARKING_SETTINGS.audioDuckingPct);
    assert.equal(badTypes.soundPitchSemitones, DEFAULT_PARKING_SETTINGS.soundPitchSemitones);
    assert.equal(badTypes.soundVolumePct, DEFAULT_PARKING_SETTINGS.soundVolumePct);

    const boolTrue = parkingSettingsFromValues({ parkingAudioDuckingPct: true });
    assert.equal(boolTrue.audioDuckingPct, DEFAULT_PARKING_SETTINGS.audioDuckingPct);
  });
});

describe("parking sensors classification & beep cadence", () => {
  test("maps distances to far / mid / near / null bands", () => {
    assert.equal(distanceToSensorBand(null), null);
    assert.equal(distanceToSensorBand(-10), null);
    assert.equal(distanceToSensorBand(PDC_MAX_RANGE_CM + 1), null);
    assert.equal(distanceToSensorBand(150), "far");
    assert.equal(distanceToSensorBand(100), "far");
    assert.equal(distanceToSensorBand(95), "mid");
    assert.equal(distanceToSensorBand(46), "mid");
    assert.equal(distanceToSensorBand(45), "near");
    assert.equal(distanceToSensorBand(20), "near");
  });

  test("summarizes rear tuple into bands, closest distance, and unbiased symmetric side", () => {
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

    const symmetricTie = summarizeParkingSensors({ rear: [40, null, null, 40] });
    assert.equal(symmetricTie.closestCm, 40);
    assert.equal(symmetricTie.closestSide, "center");

    const allEqual = summarizeParkingSensors({ rear: [50, 50, 50, 50] });
    assert.equal(allEqual.closestSide, "center");

    const rightOnly = summarizeParkingSensors({ rear: [null, null, null, 40] });
    assert.equal(rightOnly.closestSide, "right");
  });

  test("cadence speeds up smoothly, switches to continuous at <= 35 cm, and rejects negative distances", () => {
    const silent = resolveBeepCadence(null);
    assert.equal(silent.active, false);

    const negative = resolveBeepCadence(-5);
    assert.deepEqual(negative, { active: false, continuous: false, intervalMs: 0, urgency: 0 });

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
  test("matches Grand Modus spec.py overhang dimensions", () => {
    assert.equal(GRAND_MODUS_GEOMETRY.rearOverhangM, 0.657);
    assert.equal(GRAND_MODUS_GEOMETRY.frontOverhangM, 0.802);
  });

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

  test("rotates bumper corners rigidly about the rear-axle ICC in both reverse and forward", () => {
    const roadRad = steeringToRoadWheelRad(320); // steering right -> ICC at (+R, 0)
    const halfW = GRAND_MODUS_GEOMETRY.bodyWidthM * 0.5;
    const rearZ = -GRAND_MODUS_GEOMETRY.rearOverhangM;
    const frontZ = GRAND_MODUS_GEOMETRY.wheelbaseM + GRAND_MODUS_GEOMETRY.frontOverhangM;

    // At s = 0, points start exactly on the bumper
    const revStart = sampleGroundArcPoint(0, -halfW, roadRad, { reverse: true, bumperZFromRearAxleM: rearZ });
    assert.ok(Math.abs(revStart.x - -halfW) < 1e-9);
    assert.ok(Math.abs(revStart.z) < 1e-9);

    // Rigid-body width between left & right bumper corners is preserved after travel s = 1.8 m
    const revL = sampleGroundArcPoint(1.8, -halfW, roadRad, { reverse: true, bumperZFromRearAxleM: rearZ });
    const revR = sampleGroundArcPoint(1.8, halfW, roadRad, { reverse: true, bumperZFromRearAxleM: rearZ });
    const revWidth = Math.hypot(revR.x - revL.x, revR.z - revL.z);
    assert.ok(Math.abs(revWidth - GRAND_MODUS_GEOMETRY.bodyWidthM) < 1e-6);

    const fwdL = sampleGroundArcPoint(1.8, -halfW, roadRad, { reverse: false, bumperZFromRearAxleM: frontZ });
    const fwdR = sampleGroundArcPoint(1.8, halfW, roadRad, { reverse: false, bumperZFromRearAxleM: frontZ });
    const fwdWidth = Math.hypot(fwdR.x - fwdL.x, fwdR.z - fwdL.z);
    assert.ok(Math.abs(fwdWidth - GRAND_MODUS_GEOMETRY.bodyWidthM) < 1e-6);

    // Turning RIGHT swings rear bumper right in reverse AND front bumper right in forward,
    // with the long front bumper (wheelbase + front overhang) swinging further laterally than the rear bumper.
    const revCenter = sampleGroundArcPoint(1.5, 0, roadRad, { reverse: true, bumperZFromRearAxleM: rearZ });
    const fwdCenter = sampleGroundArcPoint(1.5, 0, roadRad, { reverse: false, bumperZFromRearAxleM: frontZ });
    const axleCenter = sampleGroundArcPoint(1.5, 0, roadRad, { reverse: true, bumperZFromRearAxleM: 0 });
    assert.ok(revCenter.x > axleCenter.x, "rear overhang increases rear bumper lateral swing");
    assert.ok(fwdCenter.x > revCenter.x, "front bumper swings further right than rear bumper");
    assert.ok(revCenter.z > 0);
    assert.ok(fwdCenter.z > 0);

    // Exact mirror symmetry between left and right turns
    const fwdCenterLeft = sampleGroundArcPoint(1.5, 0, -roadRad, { reverse: false, bumperZFromRearAxleM: frontZ });
    assert.ok(Math.abs(fwdCenter.x + fwdCenterLeft.x) < 1e-9);
    assert.ok(Math.abs(fwdCenter.z - fwdCenterLeft.z) < 1e-9);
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
    assert.ok(rev.centerLine[rev.centerLine.length - 1].x > 200);
    assert.ok(fwd.centerLine[fwd.centerLine.length - 1].y < 120);
    assert.ok(fwd.centerLine[fwd.centerLine.length - 1].x > 200);
    assert.ok(pointsToSvgPath(rev.leftTrack).startsWith("M"));
  });
});

describe("Park Assist auto-open / hold / dismiss lifecycle", () => {
  test("returns exact state reference when telemetry causes no lifecycle transition", () => {
    const idle1 = reduceParkingVehicle(INITIAL_PARKING_LIFECYCLE, {
      reverseGear: false,
      speedKmh: 45,
      autoOpen: true,
      nowMs: 1_000,
    });
    assert.strictEqual(idle1, INITIAL_PARKING_LIFECYCLE);

    const idle2 = reduceParkingVehicle(idle1, {
      reverseGear: false,
      speedKmh: 72,
      autoOpen: true,
      nowMs: 2_000,
    });
    assert.strictEqual(idle2, idle1);

    const openRev = reduceParkingVehicle(idle2, {
      reverseGear: true,
      speedKmh: 0,
      autoOpen: true,
      nowMs: 3_000,
    });
    const stillRev = reduceParkingVehicle(openRev, {
      reverseGear: true,
      speedKmh: 5,
      autoOpen: true,
      nowMs: 3_500,
    });
    assert.strictEqual(stillRev, openRev);
  });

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

  test("manual open stays open at low speed, upgrades on reverse, and dismisses at cruising speed", () => {
    let state = openParkingManually(INITIAL_PARKING_LIFECYCLE);
    assert.equal(state.open, true);
    assert.equal(state.reason, "manual");

    state = reduceParkingVehicle(state, { reverseGear: false, speedKmh: 0, autoOpen: true, nowMs: 5_000 });
    assert.equal(state.open, true);

    state = reduceParkingVehicle(state, { reverseGear: false, speedKmh: 12, autoOpen: true, nowMs: 5_500 });
    assert.equal(state.open, true);

    const dismissed = reduceParkingVehicle(state, {
      reverseGear: false,
      speedKmh: MANUAL_DISMISS_SPEED_KMH,
      autoOpen: true,
      nowMs: 6_000,
    });
    assert.equal(dismissed.open, false);

    // Engaging reverse while manually open upgrades to reverse lifecycle
    const upgraded = reduceParkingVehicle(state, {
      reverseGear: true,
      speedKmh: 0,
      autoOpen: true,
      nowMs: 7_000,
    });
    assert.equal(upgraded.open, true);
    assert.equal(upgraded.reason, "reverse");
  });
});

interface FakeAudioParam {
  value: number;
  setValueAtTime: (v: number, t: number) => FakeAudioParam;
  linearRampToValueAtTime: (v: number, t: number) => FakeAudioParam;
  exponentialRampToValueAtTime: (v: number, t: number) => FakeAudioParam;
  cancelScheduledValues: (t: number) => FakeAudioParam;
  cancelAndHoldAtTime: (t: number) => FakeAudioParam;
}

function createFakeAudioParam(initial = 0): FakeAudioParam {
  const param: FakeAudioParam = {
    value: initial,
    setValueAtTime(v) {
      param.value = v;
      return param;
    },
    linearRampToValueAtTime(v) {
      param.value = v;
      return param;
    },
    exponentialRampToValueAtTime(v) {
      param.value = v;
      return param;
    },
    cancelScheduledValues() {
      return param;
    },
    cancelAndHoldAtTime() {
      return param;
    },
  };
  return param;
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  static initialState: AudioContextState = "running";
  static allowResume = true;

  state: AudioContextState;
  currentTime = 0;
  sampleRate = 48_000;
  destination = { connect() { return this; }, disconnect() {} };
  createBufferCalls = 0;
  compressorCreated = false;
  oscillatorStarts = 0;
  bufferSourceStarts = 0;
  disconnectedNodes = 0;
  endedCallbacks: (() => void)[] = [];

  constructor() {
    this.state = FakeAudioContext.initialState;
    FakeAudioContext.instances.push(this);
  }

  createGain() {
    const node = {
      gain: createFakeAudioParam(1),
      connect(dest: unknown) {
        return dest;
      },
      disconnect: () => {
        this.disconnectedNodes += 1;
      },
    };
    return node;
  }

  createDynamicsCompressor() {
    this.compressorCreated = true;
    return {
      threshold: createFakeAudioParam(-24),
      knee: createFakeAudioParam(30),
      ratio: createFakeAudioParam(12),
      attack: createFakeAudioParam(0.003),
      release: createFakeAudioParam(0.25),
      connect(dest: unknown) {
        return dest;
      },
      disconnect: () => {
        this.disconnectedNodes += 1;
      },
    };
  }

  createOscillator() {
    const node = {
      type: "sine" as OscillatorType,
      frequency: createFakeAudioParam(440),
      onended: null as (() => void) | null,
      connect(dest: unknown) {
        return dest;
      },
      disconnect: () => {
        this.disconnectedNodes += 1;
      },
      start: () => {
        this.oscillatorStarts += 1;
      },
      stop: () => {
        if (node.onended) this.endedCallbacks.push(node.onended);
      },
    };
    return node;
  }

  createBiquadFilter() {
    return {
      type: "lowpass" as BiquadFilterType,
      frequency: createFakeAudioParam(350),
      connect(dest: unknown) {
        return dest;
      },
      disconnect: () => {
        this.disconnectedNodes += 1;
      },
    };
  }

  createBuffer(_channels: number, length: number, sampleRate: number) {
    this.createBufferCalls += 1;
    const data = new Float32Array(length);
    return {
      length,
      sampleRate,
      getChannelData: () => data,
    };
  }

  createBufferSource() {
    const node = {
      buffer: null as unknown,
      onended: null as (() => void) | null,
      connect(dest: unknown) {
        return dest;
      },
      disconnect: () => {
        this.disconnectedNodes += 1;
      },
      start: () => {
        this.bufferSourceStarts += 1;
      },
      stop: () => {
        if (node.onended) this.endedCallbacks.push(node.onended);
      },
    };
    return node;
  }

  async resume(): Promise<void> {
    if (FakeAudioContext.allowResume) {
      this.state = "running";
    }
  }

  async suspend(): Promise<void> {
    this.state = "suspended";
  }

  async close(): Promise<void> {
    this.state = "closed";
  }
}

describe("extensible parking sound engine registry", () => {
  test("ships all 5 built-in sound packs, supports pitch transposition, and maps 0% volume to 0 gain", () => {
    const packs = listParkingSoundPacks();
    for (const id of PARKING_SOUND_IDS) {
      assert.ok(packs.includes(id), `expected sound pack "${id}" to be registered`);
      assert.equal(getParkingSoundPack(id).id, id);
    }

    const base = 440;
    assert.equal(transposeFrequencyHz(base, 0), 440);
    assert.ok(transposeFrequencyHz(base, 6) > base);
    assert.ok(transposeFrequencyHz(base, -6) < base);
    assert.equal(volumePctToGain(0), 0);
    assert.equal(volumePctToGain(-15), 0);
    assert.equal(volumePctToGain(Number.NaN), 0);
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

  test("shares one lazy AudioContext + DynamicsCompressorNode, caches Karplus-Strong buffers, and disconnects nodes onended", () => {
    const prevAudioContext = (globalThis as { AudioContext?: unknown }).AudioContext;
    FakeAudioContext.instances = [];
    FakeAudioContext.initialState = "running";
    FakeAudioContext.allowResume = true;
    (globalThis as { AudioContext?: unknown }).AudioContext = FakeAudioContext;

    try {
      const stop1 = previewParkingSound({ soundType: "guitar", pitchSemitones: 0, volumePct: 70, distanceCm: 85, pulses: 1 });
      const stop2 = playEngagementChime({ soundType: "guitar", pitchSemitones: 0, volumePct: 70 });

      assert.equal(FakeAudioContext.instances.length, 1);
      const ctx = FakeAudioContext.instances[0];
      assert.equal(ctx.compressorCreated, true);

      // Direct pack trigger twice at same urgency should reuse the cached Karplus-Strong buffer
      const guitar = getParkingSoundPack("guitar");
      const fakeMaster = ctx.createGain() as unknown as GainNode;
      const beforeBuffers = ctx.createBufferCalls;
      guitar.triggerPulse(ctx as unknown as AudioContext, fakeMaster, {
        frequencyHz: 330,
        urgency: 0.5,
        durationS: 0.1,
        gain: 0.2,
      });
      guitar.triggerPulse(ctx as unknown as AudioContext, fakeMaster, {
        frequencyHz: 330,
        urgency: 0.5,
        durationS: 0.1,
        gain: 0.2,
      });
      assert.equal(ctx.createBufferCalls - beforeBuffers, 1);

      // All 5 packs should wire onended cleanup to disconnect nodes
      const beforeDisconnects = ctx.disconnectedNodes;
      for (const cb of ctx.endedCallbacks) cb();
      assert.ok(ctx.disconnectedNodes > beforeDisconnects);

      stop1();
      stop2();
    } finally {
      for (const instance of FakeAudioContext.instances) void instance.close();
      (globalThis as { AudioContext?: unknown }).AudioContext = prevAudioContext;
    }
  });

  test("ParkingBeeper retries continuous tone when AudioContext was suspended and shortens lag on fast approach", async () => {
    const prevAudioContext = (globalThis as { AudioContext?: unknown }).AudioContext;
    FakeAudioContext.instances = [];
    FakeAudioContext.initialState = "suspended";
    FakeAudioContext.allowResume = false;
    (globalThis as { AudioContext?: unknown }).AudioContext = FakeAudioContext;

    const beeper = new ParkingBeeper();
    try {
      // 1. Suspended context must NOT permanently latch continuousKey
      beeper.update({
        active: true,
        closestCm: 25,
        soundType: "oem_beep",
        pitchSemitones: 0,
        volumePct: 70,
      });
      await Promise.resolve();
      const ctx = FakeAudioContext.instances[0];
      assert.ok(ctx, "expected shared AudioContext to be created");
      assert.equal(ctx.oscillatorStarts, 0);

      // Once context is allowed to resume, the next update starts the continuous tone cleanly
      FakeAudioContext.allowResume = true;
      beeper.update({
        active: true,
        closestCm: 25,
        soundType: "oem_beep",
        pitchSemitones: 0,
        volumePct: 70,
      });
      await Promise.resolve();
      assert.ok(ctx.oscillatorStarts >= 2, "expected oem_beep continuous oscillators to start after resume");

      // 2. Fast-approach rescheduling: far (150 cm -> 680 ms) then jump to near (40 cm -> 149 ms)
      beeper.update({
        active: false,
        closestCm: null,
        soundType: "oem_beep",
        pitchSemitones: 0,
        volumePct: 70,
      });
      const startsBeforeApproach = ctx.oscillatorStarts;
      beeper.update({
        active: true,
        closestCm: 150,
        soundType: "oem_beep",
        pitchSemitones: 0,
        volumePct: 70,
      });
      const afterFirstPulse = ctx.oscillatorStarts;
      assert.ok(afterFirstPulse > startsBeforeApproach);

      // Wait ~165 ms (past the 40 cm interval of 149 ms, well before the 680 ms interval)
      await new Promise((resolve) => setTimeout(resolve, 165));
      beeper.update({
        active: true,
        closestCm: 40,
        soundType: "oem_beep",
        pitchSemitones: 0,
        volumePct: 70,
      });
      assert.ok(
        ctx.oscillatorStarts > afterFirstPulse,
        "expected fast approach to fire immediately instead of waiting out the 680 ms timer",
      );
    } finally {
      beeper.dispose();
      for (const instance of FakeAudioContext.instances) void instance.close();
      (globalThis as { AudioContext?: unknown }).AudioContext = prevAudioContext;
    }
  });
});
