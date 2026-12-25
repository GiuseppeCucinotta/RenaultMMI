/**
 * CAN UDP telemetry adapter unit tests.
 *
 * Covers the Renault Grand Modus Phase 2 signal decoding rules from
 * `VEHICLE_CAN.md` (`0x354` ABS speed + `0xFFFF` cranking filter, `0x551`
 * 8-bit wrapping fuel counter, `0x5C5` odometer + tank level, `0x60D` engine
 * running) as well as real loopback UDP ingestion.
 */

import assert from "node:assert/strict";
import dgram from "node:dgram";
import { test } from "node:test";

import { createSilentLogger } from "../shared/logger.js";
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

test("parseCanUdpPacket decodes valid JSON frames and rejects malformed payloads", () => {
  const full = parseCanUdpPacket(
    Buffer.from(
      JSON.stringify({
        odometerKm: 193_259,
        absSpeedRaw: 883,
        fuelCounterRaw: 42,
        fuelLevelRaw: 29,
        engineRunning: true,
        rpm: 850,
        distancePulses: 1234,
      }),
    ),
  );
  assert.deepEqual(full, {
    odometerKm: 193_259,
    absSpeedRaw: 883,
    fuelCounterRaw: 42,
    fuelLevelRaw: 29,
    engineRunning: true,
    rpm: 850,
    distancePulses: 1234,
  });

  const minimal = parseCanUdpPacket(
    Buffer.from(
      JSON.stringify({
        odometerKm: 193_259,
        absSpeedRaw: 0,
        fuelCounterRaw: 0,
        engineRunning: false,
      }),
    ),
  );
  assert.deepEqual(minimal, {
    odometerKm: 193_259,
    absSpeedRaw: 0,
    fuelCounterRaw: 0,
    fuelLevelRaw: null,
    engineRunning: false,
    rpm: null,
    distancePulses: null,
  });

  // Malformed payloads return null cleanly.
  assert.equal(parseCanUdpPacket(Buffer.alloc(0)), null);
  assert.equal(parseCanUdpPacket(Buffer.from("{not-json")), null);
  assert.equal(parseCanUdpPacket(Buffer.from("[]")), null);
  assert.equal(parseCanUdpPacket(Buffer.from("{}")), null);
  assert.equal(
    parseCanUdpPacket(
      Buffer.from(
        JSON.stringify({
          odometerKm: 193_259,
          absSpeedRaw: 0,
          fuelCounterRaw: 0,
          engineRunning: "yes",
        }),
      ),
    ),
    null,
  );
  assert.equal(
    parseCanUdpPacket(
      Buffer.from(
        JSON.stringify({
          odometerKm: 193_259,
          absSpeedRaw: 0,
          fuelCounterRaw: 999,
          engineRunning: true,
        }),
      ),
    ),
    null,
  );
});

/* -------------------------- CanSampleAccumulator --------------------------- */

test("CanSampleAccumulator filters 0xFFFF cranking spikes without corrupting speed", () => {
  const acc = new CanSampleAccumulator();

  // Cranking spike before any valid speed → defaults to 0, never 655.35.
  const s1 = acc.push(
    {
      odometerKm: 193_259,
      absSpeedRaw: ABS_SPEED_INVALID_RAW,
      fuelCounterRaw: 10,
      fuelLevelRaw: 28,
      engineRunning: true,
      rpm: 300,
    },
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
    {
      odometerKm: 193_259,
      absSpeedRaw: 883,
      fuelCounterRaw: 12,
      fuelLevelRaw: 28,
      engineRunning: true,
      rpm: 1_400,
    },
    2_000,
  );
  assert.ok(s2 !== null);
  assert.equal(s2.speedKmh, 8.83);

  // Brief ABS 0xFFFF spike mid-drive → holds last valid speed (8.83 km/h).
  const s3 = acc.push(
    {
      odometerKm: 193_259,
      absSpeedRaw: ABS_SPEED_INVALID_RAW,
      fuelCounterRaw: 14,
      fuelLevelRaw: 28,
      engineRunning: true,
      rpm: 1_450,
    },
    3_000,
  );
  assert.ok(s3 !== null);
  assert.equal(s3.speedKmh, 8.83);
});

test("CanSampleAccumulator tracks fuel flow across samples including 8-bit wraparound", () => {
  const acc = new CanSampleAccumulator();

  const t0 = 1_700_000_000_000;
  const first = acc.push(
    {
      odometerKm: 193_259,
      absSpeedRaw: 0,
      fuelCounterRaw: 250,
      fuelLevelRaw: 30,
      engineRunning: true,
      rpm: 840,
    },
    t0,
  );
  assert.ok(first !== null);
  assert.equal(first.fuelFlowLph, null);
  assert.equal(first.ignition, true);

  // 9 seconds later, counter wraps 250 → 14 (20 ticks = 0.0016 L → 0.64 L/h).
  const second = acc.push(
    {
      odometerKm: 193_259,
      absSpeedRaw: 0,
      fuelCounterRaw: 14,
      fuelLevelRaw: 30,
      engineRunning: true,
      rpm: 830,
    },
    t0 + 9_000,
  );
  assert.ok(second !== null);
  assert.ok(
    second.fuelFlowLph !== null && Math.abs(second.fuelFlowLph - 0.64) < 1e-9,
    `expected ~0.64 L/h, got ${second.fuelFlowLph}`,
  );
  assert.ok(Math.abs(acc.totalFuelLiters - 0.0016) < 1e-12);

  // Engine off sets ignition to false and zero delta reports 0 L/h.
  const third = acc.push(
    {
      odometerKm: 193_259,
      absSpeedRaw: 0,
      fuelCounterRaw: 14,
      fuelLevelRaw: 30,
      engineRunning: false,
      rpm: 0,
    },
    t0 + 10_000,
  );
  assert.ok(third !== null);
  assert.equal(third.ignition, false);
  assert.equal(third.fuelFlowLph, 0);
  assert.equal(third.engineRpm, 0);

  // Out-of-order (backwards) timestamp is rejected without corrupting state.
  const stale = acc.push(
    {
      odometerKm: 193_259,
      absSpeedRaw: 500,
      fuelCounterRaw: 20,
      engineRunning: true,
    },
    t0 + 5_000,
  );
  assert.equal(stale, null);
});

/* ------------------------- CanUdpTelemetrySource --------------------------- */

function sendUdp(port: number, payload: string | Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    const client = dgram.createSocket("udp4");
    const buf = typeof payload === "string" ? Buffer.from(payload, "utf8") : payload;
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

test("CanUdpTelemetrySource receives loopback UDP frames, ignores malformed packets, and stops cleanly", async () => {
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

  // 1. Send a valid initial frame with a valid speed and fuel counter.
  await sendUdp(
    port,
    JSON.stringify({
      odometerKm: 193_259,
      absSpeedRaw: 883,
      fuelCounterRaw: 250,
      fuelLevelRaw: 28,
      engineRunning: true,
      rpm: 1_500,
      distancePulses: 400,
    }),
  );
  await waitForCount(received, 1);

  // 2. Send malformed packets — must be silently ignored.
  await sendUdp(port, "not valid json");
  await sendUdp(port, JSON.stringify({ engineRunning: "nope" }));
  await sendUdp(port, Buffer.from([0x00, 0xff, 0x13, 0x37]));

  // 3. Advance clock by 9 s and send a second valid frame with a 0xFFFF spike + wrap.
  clock += 9_000;
  await sendUdp(
    port,
    JSON.stringify({
      odometerKm: 193_260,
      absSpeedRaw: ABS_SPEED_INVALID_RAW,
      fuelCounterRaw: 14,
      fuelLevelRaw: 28,
      engineRunning: true,
      rpm: 1_600,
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

  assert.equal(received[1].timestamp, 1_700_000_009_000);
  assert.equal(received[1].odometerKm, 193_260);
  assert.equal(received[1].speedKmh, 8.83, "0xFFFF spike held last valid speed");
  assert.equal(received[1].fuelLevelLiters, 25);
  assert.ok(
    received[1].fuelFlowLph !== null && Math.abs(received[1].fuelFlowLph - 0.64) < 1e-9,
  );
  assert.equal(received[1].ignition, true);
  assert.equal(received[1].engineRpm, 1_600);

  // Stop is idempotent and clears port state.
  unsubscribe();
  source.stop();
  assert.equal(source.getPort(), null);
  assert.doesNotThrow(() => source.stop());
});
