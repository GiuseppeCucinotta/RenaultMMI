/**
 * CAN UDP telemetry adapter unit tests.
 *
 * Covers binary `VehiclePayloadV2` decoding, Renault Grand Modus Phase 2 signal
 * rules (`0x354` ABS speed + `0xFFFF` cranking filter & stale decay, `0x551`
 * 8-bit wrapping sliding-window fuel counter, `0x5C5` odometer + tank level,
 * `0x60D` engine running) as well as real loopback UDP ingestion.
 */

import assert from "node:assert/strict";
import dgram from "node:dgram";
import { test } from "node:test";

import { createSilentLogger } from "../shared/logger.js";
import {
  VALID_ABS_SPEED_BRAKE,
  VALID_BRAKES,
  VALID_ENGINE,
  VALID_ENGINE_TEMP_FUEL,
  VALID_LIGHTS_DOORS,
  decodeVehiclePayloadV2,
  encodeVehiclePayloadV2,
  type VehiclePayloadV2,
} from "../shared/vehicle-types.js";
import {
  ABS_SPEED_INVALID_RAW,
  CAN_FUEL_TICK_LITERS,
  CanSampleAccumulator,
  CanUdpTelemetrySource,
  DEFAULT_TANK_LITERS,
  FUEL_LEVEL_RAW_FULL,
  decodeAbsSpeedKmh,
  estimateTankLiters,
  fuelCounterDeltaLiters,
  parseCanUdpPacket,
} from "../trip-service/telemetry/can-udp.js";
import type { VehicleSample } from "../trip-service/types.js";

const DRIVE_MASK =
  VALID_ABS_SPEED_BRAKE | VALID_ENGINE | VALID_ENGINE_TEMP_FUEL | VALID_BRAKES | VALID_LIGHTS_DOORS;

function makeFrame(fields: Partial<VehiclePayloadV2> = {}): VehiclePayloadV2 {
  const decoded = decodeVehiclePayloadV2(encodeVehiclePayloadV2(fields));
  assert.ok(decoded, "encodeVehiclePayloadV2 must round-trip cleanly");
  return decoded;
}

/* ------------------------ fuelCounterDeltaLiters --------------------------- */

test("fuelCounterDeltaLiters returns 0 on the first sample", () => {
  assert.equal(fuelCounterDeltaLiters(null, 42), 0);
  assert.equal(fuelCounterDeltaLiters(null, 0), 0);
  assert.equal(fuelCounterDeltaLiters(null, 255), 0);
});

test("fuelCounterDeltaLiters computes normal increments at 80 mm³ per tick", () => {
  const delta = fuelCounterDeltaLiters(10, 20);
  assert.ok(Math.abs(delta - 10 * CAN_FUEL_TICK_LITERS) < 1e-12);
  assert.ok(Math.abs(delta - 0.0008) < 1e-12);
  assert.equal(fuelCounterDeltaLiters(55, 55), 0);
});

test("fuelCounterDeltaLiters handles 8-bit unsigned wraparound cleanly", () => {
  // 250 → 4 spans 10 ticks: 251, 252, 253, 254, 255, 0, 1, 2, 3, 4.
  const wrapTen = fuelCounterDeltaLiters(250, 4);
  assert.ok(Math.abs(wrapTen - 0.0008) < 1e-12, `expected 0.0008 L, got ${wrapTen}`);

  // 255 → 0 is a single tick (0.00008 L).
  const wrapOne = fuelCounterDeltaLiters(255, 0);
  assert.ok(Math.abs(wrapOne - CAN_FUEL_TICK_LITERS) < 1e-12);
});

test("fuelCounterDeltaLiters matches ~0.64 L/h idle consumption from VEHICLE_CAN.md", () => {
  // 20 ticks over 9 seconds = 0.0016 L / (9 / 3600 h) = 0.64 L/h exact.
  const deltaLiters = fuelCounterDeltaLiters(100, 120);
  const dtHours = 9 / 3600;
  const rateLph = deltaLiters / dtHours;
  assert.ok(Math.abs(rateLph - 0.64) < 1e-9, `expected 0.64 L/h, got ${rateLph}`);

  // 134 ticks over a 60 s maneuver ≈ 10.72 mL (VEHICLE_CAN.md reports 10.7 mL).
  const sixtySecLiters = fuelCounterDeltaLiters(0, 134);
  assert.ok(Math.abs(sixtySecLiters - 0.01072) < 1e-12);
});

test("fuelCounterDeltaLiters guards invalid and non-finite inputs", () => {
  assert.equal(fuelCounterDeltaLiters(Number.NaN, 10), 0);
  assert.equal(fuelCounterDeltaLiters(10, Number.NaN), 0);
  assert.equal(fuelCounterDeltaLiters(10, Number.POSITIVE_INFINITY), 0);
  assert.equal(fuelCounterDeltaLiters(-1, 10), 0);
  assert.equal(fuelCounterDeltaLiters(10, 256), 0);
});

/* --------------------------- decodeAbsSpeedKmh ----------------------------- */

test("decodeAbsSpeedKmh filters 0xFFFF cranking sentinel and decodes 0.01 km/h steps", () => {
  assert.equal(decodeAbsSpeedKmh(ABS_SPEED_INVALID_RAW), null);
  assert.equal(decodeAbsSpeedKmh(0xffff), null);
  assert.equal(decodeAbsSpeedKmh(883), 8.83);
  assert.equal(decodeAbsSpeedKmh(0), 0);
  assert.equal(decodeAbsSpeedKmh(12_345), 123.45);
});

test("decodeAbsSpeedKmh rejects out-of-range and non-finite raw values", () => {
  assert.equal(decodeAbsSpeedKmh(-1), null);
  assert.equal(decodeAbsSpeedKmh(0x10000), null);
  assert.equal(decodeAbsSpeedKmh(Number.NaN), null);
  assert.equal(decodeAbsSpeedKmh(Number.POSITIVE_INFINITY), null);
});

/* --------------------------- estimateTankLiters ---------------------------- */

test("estimateTankLiters maps FUEL_LEVEL_RAW into [0, tankCapacityLiters]", () => {
  assert.equal(estimateTankLiters(null), null);
  assert.equal(estimateTankLiters(0), 0);
  assert.equal(estimateTankLiters(FUEL_LEVEL_RAW_FULL), DEFAULT_TANK_LITERS);
  // Clamped above rawFull.
  assert.equal(estimateTankLiters(80), DEFAULT_TANK_LITERS);
  // Observed 29..30 is roughly half tank + reserve on ~50 L tank.
  const observed = estimateTankLiters(28);
  assert.equal(observed, 25);
  // Custom calibration.
  assert.equal(estimateTankLiters(20, 40, 40), 20);
  // Out-of-range raw byte.
  assert.equal(estimateTankLiters(-5), null);
  assert.equal(estimateTankLiters(300), null);
});

/* --------------------------- parseCanUdpPacket ----------------------------- */

test("parseCanUdpPacket decodes binary VehiclePayloadV2 only and rejects JSON or malformed packets", () => {
  const bytes = encodeVehiclePayloadV2({
    validMask: DRIVE_MASK,
    odometerKm: 193_259,
    absVehicleSpeedRaw: 883,
    fuelConsumptionCnt: 42,
    fuelLevelRaw: 29,
    engineRunning: true,
    engineRpmRaw: 6_800, // 850 rpm
    distancePulses: 1234,
    frameSeq: 5,
  });
  const parsed = parseCanUdpPacket(Buffer.from(bytes));
  assert.ok(parsed);
  assert.equal(parsed.validMask, DRIVE_MASK);
  assert.equal(parsed.odometerKm, 193_259);
  assert.equal(parsed.absVehicleSpeedRaw, 883);
  assert.equal(parsed.fuelConsumptionCnt, 42);
  assert.equal(parsed.fuelLevelRaw, 29);
  assert.equal(parsed.engineRunning, true);
  assert.equal(parsed.engineRpmRaw, 6_800);
  assert.equal(parsed.distancePulses, 1234);
  assert.equal(parsed.frameSeq, 5);

  // JSON payloads must be rejected — strictly binary VehiclePayloadV2.
  assert.equal(
    parseCanUdpPacket(
      Buffer.from(
        JSON.stringify({
          odometerKm: 193_259,
          absSpeedRaw: 883,
          fuelCounterRaw: 42,
          engineRunning: true,
        }),
      ),
    ),
    null,
  );
  assert.equal(parseCanUdpPacket(Buffer.alloc(0)), null);
  assert.equal(parseCanUdpPacket(Buffer.from([0x52, 0x4d, 0x02, 0x00])), null);

  // Wrong magic / wrong version on 54-byte buffer returns null.
  const badMagic = Buffer.from(bytes);
  badMagic[0] = 0x00;
  assert.equal(parseCanUdpPacket(badMagic), null);

  const badVersion = Buffer.from(bytes);
  badVersion[2] = 1;
  assert.equal(parseCanUdpPacket(badVersion), null);
});

/* -------------------------- CanSampleAccumulator --------------------------- */

test("CanSampleAccumulator filters 0xFFFF cranking spikes and decays stale speed to 0", () => {
  const acc = new CanSampleAccumulator({ speedStaleMs: 2000 });

  // Cranking spike before any valid speed → defaults to 0, never 655.35.
  const s1 = acc.push(
    makeFrame({
      validMask: DRIVE_MASK,
      odometerKm: 193_259,
      absVehicleSpeedRaw: ABS_SPEED_INVALID_RAW,
      fuelConsumptionCnt: 10,
      fuelLevelRaw: 28,
      engineRunning: true,
      engineRpmRaw: 2_400, // 300 rpm
    }),
    1_000,
  );
  assert.ok(s1 !== null);
  assert.equal(s1.speedKmh, 0);
  assert.equal(s1.ignition, true);
  assert.equal(s1.odometerKm, 193_259);
  assert.equal(s1.fuelLevelLiters, 25);
  assert.equal(s1.fuelFlowLph, null);
  assert.equal(s1.engineRpm, 300);

  // Real vehicle speed arrives.
  const s2 = acc.push(
    makeFrame({
      validMask: DRIVE_MASK,
      odometerKm: 193_259,
      absVehicleSpeedRaw: 883,
      fuelConsumptionCnt: 12,
      fuelLevelRaw: 28,
      engineRunning: true,
      engineRpmRaw: 11_200, // 1400 rpm
    }),
    2_000,
  );
  assert.ok(s2 !== null);
  assert.equal(s2.speedKmh, 8.83);
  assert.equal(s2.engineRpm, 1_400);

  // Brief ABS 0xFFFF spike mid-drive (dt = 1000 ms < 2000 ms) → holds last valid speed.
  const s3 = acc.push(
    makeFrame({
      validMask: DRIVE_MASK,
      odometerKm: 193_259,
      absVehicleSpeedRaw: ABS_SPEED_INVALID_RAW,
      fuelConsumptionCnt: 14,
      fuelLevelRaw: 28,
      engineRunning: true,
      engineRpmRaw: 11_600,
    }),
    3_000,
  );
  assert.ok(s3 !== null);
  assert.equal(s3.speedKmh, 8.83);

  // Stale timeout reached (dt = 2000 ms >= 2000 ms) → decays to 0.
  const s4 = acc.push(
    makeFrame({
      validMask: DRIVE_MASK,
      odometerKm: 193_259,
      absVehicleSpeedRaw: ABS_SPEED_INVALID_RAW,
      fuelConsumptionCnt: 14,
      fuelLevelRaw: 28,
      engineRunning: true,
      engineRpmRaw: 11_600,
    }),
    4_000,
  );
  assert.ok(s4 !== null);
  assert.equal(s4.speedKmh, 0);

  // Valid speed again, then engine off + 0xFFFF → decays to 0 immediately.
  const s5 = acc.push(
    makeFrame({
      validMask: DRIVE_MASK,
      odometerKm: 193_259,
      absVehicleSpeedRaw: 2_500,
      fuelConsumptionCnt: 15,
      fuelLevelRaw: 28,
      engineRunning: true,
      engineRpmRaw: 10_000,
    }),
    5_000,
  );
  assert.equal(s5?.speedKmh, 25);

  const s6 = acc.push(
    makeFrame({
      validMask: DRIVE_MASK,
      odometerKm: 193_259,
      absVehicleSpeedRaw: ABS_SPEED_INVALID_RAW,
      fuelConsumptionCnt: 15,
      fuelLevelRaw: 28,
      engineRunning: false,
      engineRpmRaw: 0,
    }),
    5_500,
  );
  assert.equal(s6?.speedKmh, 0);
});

test("CanSampleAccumulator tracks fuel flow across samples including 8-bit wraparound", () => {
  const acc = new CanSampleAccumulator();

  const t0 = 1_700_000_000_000;
  const first = acc.push(
    makeFrame({
      validMask: DRIVE_MASK,
      odometerKm: 193_259,
      absVehicleSpeedRaw: 0,
      fuelConsumptionCnt: 250,
      fuelLevelRaw: 30,
      engineRunning: true,
      engineRpmRaw: 6_720, // 840 rpm
    }),
    t0,
  );
  assert.ok(first !== null);
  assert.equal(first.fuelFlowLph, null);
  assert.equal(first.ignition, true);

  // 9 seconds later, counter wraps 250 → 14 (20 ticks = 0.0016 L → 0.64 L/h).
  const second = acc.push(
    makeFrame({
      validMask: DRIVE_MASK,
      odometerKm: 193_259,
      absVehicleSpeedRaw: 0,
      fuelConsumptionCnt: 14,
      fuelLevelRaw: 30,
      engineRunning: true,
      engineRpmRaw: 6_640, // 830 rpm
    }),
    t0 + 9_000,
  );
  assert.ok(second !== null);
  assert.ok(
    second.fuelFlowLph !== null && Math.abs(second.fuelFlowLph - 0.64) < 1e-9,
    `expected ~0.64 L/h, got ${second.fuelFlowLph}`,
  );
  assert.ok(Math.abs(acc.totalFuelLiters - 0.0016) < 1e-12);

  // Engine off sets ignition to false and reports 0 L/h.
  const third = acc.push(
    makeFrame({
      validMask: DRIVE_MASK,
      odometerKm: 193_259,
      absVehicleSpeedRaw: 0,
      fuelConsumptionCnt: 14,
      fuelLevelRaw: 30,
      engineRunning: false,
      engineRpmRaw: 0,
    }),
    t0 + 10_000,
  );
  assert.ok(third !== null);
  assert.equal(third.ignition, false);
  assert.equal(third.fuelFlowLph, 0);
  assert.equal(third.engineRpm, 0);

  // Out-of-order (backwards) timestamp is rejected without corrupting state.
  const stale = acc.push(
    makeFrame({
      validMask: DRIVE_MASK,
      odometerKm: 193_259,
      absVehicleSpeedRaw: 500,
      fuelConsumptionCnt: 20,
      engineRunning: true,
    }),
    t0 + 5_000,
  );
  assert.equal(stale, null);
});

test("CanSampleAccumulator 60 Hz fuel regression produces smooth ~0.64 L/h and supports minEmitIntervalMs", () => {
  const acc = new CanSampleAccumulator({ fuelWindowMs: 1500 });
  const throttled = new CanSampleAccumulator({ fuelWindowMs: 1500, minEmitIntervalMs: 1000 });

  let maxRate = 0;
  const steadyRates: number[] = [];
  const emittedThrottled: VehicleSample[] = [];

  for (let i = 0; i < 180; i += 1) {
    const t = Math.round(i * 16.6 * 10) / 10;
    const frame = makeFrame({
      validMask: DRIVE_MASK,
      odometerKm: 193_259,
      absVehicleSpeedRaw: 0,
      fuelConsumptionCnt: (253 + Math.floor(i / 27)) & 0xff,
      fuelLevelRaw: 28,
      engineRunning: true,
      engineRpmRaw: 6_400,
    });

    const sample = acc.push(frame, t);
    assert.ok(sample);
    if (sample.fuelFlowLph !== null) {
      if (sample.fuelFlowLph > maxRate) maxRate = sample.fuelFlowLph;
      if (t >= 1500) steadyRates.push(sample.fuelFlowLph);
    }

    const th = throttled.push(frame, t);
    if (th) emittedThrottled.push(th);
  }

  assert.ok(maxRate < 1.0, `expected no 17 L/h pulse spike, got max ${maxRate}`);
  const avg = steadyRates.reduce((a, b) => a + b, 0) / steadyRates.length;
  assert.ok(Math.abs(avg - 0.64) < 0.08, `expected ~0.64 L/h average, got ${avg}`);

  // 180 frames spanning ~2.97 s at minEmitIntervalMs=1000 emits 3 samples while integrating all 6 ticks.
  assert.equal(emittedThrottled.length, 3);
  assert.ok(Math.abs(throttled.totalFuelLiters - 6 * CAN_FUEL_TICK_LITERS) < 1e-12);
});

/* ------------------------- CanUdpTelemetrySource --------------------------- */

function sendUdp(port: number, payload: string | Uint8Array): Promise<void> {
  return new Promise((resolve, reject) => {
    const client = dgram.createSocket("udp4");
    const buf = typeof payload === "string" ? Buffer.from(payload, "utf8") : Buffer.from(payload);
    client.send(buf, port, "127.0.0.1", (err) => {
      client.close();
      if (err) reject(err);
      else resolve();
    });
  });
}

function waitForCount<T>(items: T[], count: number, timeoutMs = 1_500): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const poll = (): void => {
      if (items.length >= count) {
        resolve();
        return;
      }
      if (Date.now() >= deadline) {
        reject(new Error(`timed out waiting for ${count} samples (got ${items.length})`));
        return;
      }
      setTimeout(poll, 10);
    };
    poll();
  });
}

test("CanUdpTelemetrySource receives binary UDP frames, ignores JSON/malformed packets, and stops cleanly", async () => {
  let clock = 1_700_000_000_000;
  const source = new CanUdpTelemetrySource({
    port: 0,
    now: () => clock,
    logger: createSilentLogger(),
  });

  const received: VehicleSample[] = [];
  const unsubscribe = source.onSample((sample) => {
    received.push(sample);
  });

  assert.equal(source.getPort(), null);
  source.start();

  const port = await source.whenReady();
  assert.ok(port > 0, `expected ephemeral port > 0, got ${port}`);
  assert.equal(source.getPort(), port);

  // 1. Send a valid initial binary frame.
  await sendUdp(
    port,
    encodeVehiclePayloadV2({
      validMask: DRIVE_MASK,
      odometerKm: 193_259,
      absVehicleSpeedRaw: 883,
      fuelConsumptionCnt: 250,
      fuelLevelRaw: 28,
      engineRunning: true,
      engineRpmRaw: 12_000, // 1500 rpm
      distancePulses: 400,
    }),
  );
  await waitForCount(received, 1);

  // 2. Send JSON and malformed binary packets — must be silently ignored.
  await sendUdp(
    port,
    JSON.stringify({
      odometerKm: 193_259,
      absSpeedRaw: 883,
      fuelCounterRaw: 250,
      engineRunning: true,
    }),
  );
  await sendUdp(port, "not valid json");
  await sendUdp(port, new Uint8Array([0x00, 0xff, 0x13, 0x37]));

  // 3. Advance clock by 1000 ms (< speedStaleMs=2000, >= default minEmitIntervalMs=1000) with 0xFFFF spike + wrap.
  clock += 1_000;
  await sendUdp(
    port,
    encodeVehiclePayloadV2({
      validMask: DRIVE_MASK,
      odometerKm: 193_260,
      absVehicleSpeedRaw: ABS_SPEED_INVALID_RAW,
      fuelConsumptionCnt: 4, // 250 → 4 = 10 ticks = 0.0008 L over 1 s = 2.88 L/h
      fuelLevelRaw: 28,
      engineRunning: true,
      engineRpmRaw: 12_800, // 1600 rpm
    }),
  );
  await waitForCount(received, 2);

  assert.equal(received.length, 2);
  assert.deepEqual(received[0], {
    timestamp: 1_700_000_000_000,
    odometerKm: 193_259,
    speedKmh: 8.83,
    fuelLevelLiters: 25,
    fuelFlowLph: null,
    ignition: true,
    engineRpm: 1_500,
  });

  assert.equal(received[1].timestamp, 1_700_000_001_000);
  assert.equal(received[1].odometerKm, 193_260);
  assert.equal(received[1].speedKmh, 8.83, "0xFFFF spike held last valid speed within 2s window");
  assert.equal(received[1].fuelLevelLiters, 25);
  assert.ok(
    received[1].fuelFlowLph !== null && Math.abs(received[1].fuelFlowLph - 2.88) < 1e-9,
    `expected 2.88 L/h, got ${received[1].fuelFlowLph}`,
  );
  assert.equal(received[1].ignition, true);
  assert.equal(received[1].engineRpm, 1_600);

  // Stop is idempotent and clears port state.
  unsubscribe();
  source.stop();
  assert.equal(source.getPort(), null);
  assert.doesNotThrow(() => source.stop());
});
