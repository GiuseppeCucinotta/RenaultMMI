/**
 * `vehicle-service` unit and end-to-end integration tests.
 *
 * Covers `VehicleCanAccumulator` (all 13 CAN `VALID_*` bitmasks, seatbelt
 * inversion, `0xFFFF` cranking filter + stale speed decay, 60 Hz sliding-window
 * fuel flow regression) and live HTTP/SSE + loopback UDP behaviour of
 * `VehicleService`.
 */

import assert from "node:assert/strict";
import dgram from "node:dgram";
import http from "node:http";
import { test } from "node:test";

import { createSilentLogger } from "../shared/logger.js";
import {
  ABS_SPEED_INVALID_RAW,
  CAN_FUEL_TICK_LITERS,
  CLIMATE_BIT_AC,
  CLIMATE_BIT_FAN,
  CLIMATE_BIT_REAR_DEFROSTER,
  DOOR_BIT_FL,
  DOOR_BIT_FR,
  DOOR_BIT_RL,
  DOOR_BIT_RR,
  DOOR_BIT_TAILGATE,
  LIGHT_BIT_FOG_FRONT,
  LIGHT_BIT_FOG_REAR,
  LIGHT_BIT_HIGH_BEAM,
  LIGHT_BIT_INDICATOR_L,
  LIGHT_BIT_INDICATOR_R,
  LIGHT_BIT_LOW_BEAM,
  LIGHT_BIT_POSITION,
  VALID_ABS_FRONT,
  VALID_ABS_REAR,
  VALID_ABS_SPEED_BRAKE,
  VALID_BATTERY,
  VALID_BRAKES,
  VALID_CLIMATE,
  VALID_DASH_DIMMER,
  VALID_ENGINE,
  VALID_ENGINE_TEMP_FUEL,
  VALID_GEARBOX,
  VALID_LIGHTS_DOORS,
  VALID_SAFETY,
  VALID_STEERING,
  VEHICLE_PAYLOAD_V2_SIZE,
  decodeVehiclePayloadV2,
  encodeVehiclePayloadV2,
  type VehiclePayloadV2,
  type VehicleServiceState,
} from "../shared/vehicle-types.js";
import { VehicleCanAccumulator } from "../vehicle-service/accumulator.js";
import type { VehicleConfig } from "../vehicle-service/config.js";
import { VehicleService, type VehicleRawPacketInfo } from "../vehicle-service/service.js";
import { apiGet, sleep, waitFor } from "./support.js";

const ALL_VALID_MASK =
  VALID_STEERING |
  VALID_ENGINE |
  VALID_GEARBOX |
  VALID_ABS_FRONT |
  VALID_ABS_REAR |
  VALID_ABS_SPEED_BRAKE |
  VALID_CLIMATE |
  VALID_ENGINE_TEMP_FUEL |
  VALID_BRAKES |
  VALID_LIGHTS_DOORS |
  VALID_BATTERY |
  VALID_DASH_DIMMER |
  VALID_SAFETY;

function makePayload(fields: Partial<VehiclePayloadV2> = {}): VehiclePayloadV2 {
  const decoded = decodeVehiclePayloadV2(encodeVehiclePayloadV2(fields));
  assert.ok(decoded, "encodeVehiclePayloadV2 must round-trip cleanly");
  return decoded;
}

function sendUdp(port: number, payload: Uint8Array | string): Promise<void> {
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

function openSse(url: string): { frames: VehicleServiceState[]; close: () => void } {
  const frames: VehicleServiceState[] = [];
  let resRef: http.IncomingMessage | null = null;
  const req = http.get(url, (res) => {
    resRef = res;
    res.setEncoding("utf8");
    let buf = "";
    res.on("data", (chunk: string) => {
      buf += chunk;
      const blocks = buf.split(/\r?\n\r?\n/);
      buf = blocks.pop() ?? "";
      for (const block of blocks) {
        const dataLines = block
          .split(/\r?\n/)
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).replace(/^ /, ""));
        if (dataLines.length > 0) {
          frames.push(JSON.parse(dataLines.join("\n")) as VehicleServiceState);
        }
      }
    });
  });
  req.on("error", () => undefined);
  return {
    frames,
    close: () => {
      resRef?.destroy();
      req.destroy();
    },
  };
}

function makeConfig(overrides: Partial<VehicleConfig> = {}): VehicleConfig {
  return {
    port: 0,
    udpPort: 0,
    host: "127.0.0.1",
    broadcastIntervalMs: 80,
    connectionTimeoutMs: 3000,
    fuelWindowMs: 1500,
    speedStaleMs: 2000,
    ...overrides,
  };
}

/* ------------------------ VehicleCanAccumulator ---------------------------- */

test("VehicleCanAccumulator keeps parked defaults when validMask bits are unset", () => {
  const acc = new VehicleCanAccumulator();
  const initial = acc.snapshot();
  assert.equal(initial.validMask, 0);
  assert.equal(initial.lastPacketAt, null);
  assert.equal(initial.odometerKm, null);
  assert.equal(initial.distancePulses, null);
  assert.equal(initial.fuelCounterRaw, null);
  assert.equal(initial.fuelBurnedLiters, 0);
  assert.equal(initial.vehicle.parkingBrake, true);
  assert.equal(initial.vehicle.seatbelt, false);
  assert.equal(initial.vehicle.speedKmh, 0);
  assert.equal(initial.vehicle.rpm, 0);
  assert.equal(initial.vehicle.steeringAngleDeg, 0);
  assert.equal(initial.vehicle.wheelSpeedsKmh, null);
  assert.equal(initial.vehicle.fuelRateLph, null);
  assert.equal(initial.vehicle.coolantTempC, null);
  assert.equal(initial.vehicle.outsideTempC, null);
  assert.equal(initial.vehicle.batteryVolts, null);
  assert.equal(initial.vehicle.dashDimmer, null);

  // Even with non-zero field values, validMask = 0 leaves everything at parked defaults / null.
  const snap = acc.push(
    makePayload({
      validMask: 0,
      steeringAngleDecideg: -450,
      engineRpmRaw: 24_000,
      throttlePedalRaw: 0xc8,
      clutchPedal: true,
      reverseGear: true,
      wheelSpeedFlRaw: 2000,
      wheelSpeedFrRaw: 2000,
      wheelSpeedRlRaw: 2000,
      wheelSpeedRrRaw: 2000,
      absVehicleSpeedRaw: 5000,
      distancePulses: 999,
      brakePedal: true,
      climateFlags: CLIMATE_BIT_AC | CLIMATE_BIT_FAN,
      coolantTempC: 90,
      fuelConsumptionCnt: 77,
      odometerKm: 193_259,
      fuelLevelRaw: 28,
      parkingBrake: false,
      lightsFlags: LIGHT_BIT_LOW_BEAM,
      doorsFlags: DOOR_BIT_FL,
      outsideTempC: 22,
      engineRunning: true,
      batteryVoltageRaw: 0xef,
      dashDimmerLevel: 120,
      seatbeltUnfastened: false,
      frameSeq: 7,
    }),
    1_000,
  );
  assert.ok(snap);
  assert.equal(snap.frameSeq, 7);
  assert.equal(snap.odometerKm, null);
  assert.equal(snap.distancePulses, null);
  assert.equal(snap.fuelCounterRaw, null);
  assert.equal(snap.vehicle.steeringAngleDeg, 0);
  assert.equal(snap.vehicle.rpm, 0);
  assert.equal(snap.vehicle.pedals.throttlePct, 0);
  assert.equal(snap.vehicle.pedals.clutch, false);
  assert.equal(snap.vehicle.pedals.brake, false);
  assert.equal(snap.vehicle.reverseGear, false);
  assert.equal(snap.vehicle.wheelSpeedsKmh, null);
  assert.equal(snap.vehicle.speedKmh, 0);
  assert.equal(snap.vehicle.climate.airConditioning, false);
  assert.equal(snap.vehicle.coolantTempC, null);
  assert.equal(snap.vehicle.fuelRateLph, null);
  assert.equal(snap.vehicle.fuelLevelRaw, null);
  assert.equal(snap.vehicle.parkingBrake, true);
  assert.equal(snap.vehicle.lights.low_beam, false);
  assert.equal(snap.vehicle.open.door_fl, false);
  assert.equal(snap.vehicle.outsideTempC, null);
  assert.equal(snap.vehicle.engineRunning, false);
  assert.equal(snap.vehicle.batteryVolts, null);
  assert.equal(snap.vehicle.dashDimmer, null);
  assert.equal(snap.vehicle.seatbelt, false);
});

test("VehicleCanAccumulator decodes all 13 CAN message bitmasks and inverts seatbelt", () => {
  const acc = new VehicleCanAccumulator();
  const snap = acc.push(
    makePayload({
      validMask: ALL_VALID_MASK,
      steeringAngleDecideg: -125, // -12.5 deg
      engineRpmRaw: 20_000, // 2500 rpm
      throttlePedalRaw: 0x6c, // halfway between 0x10 and 0xC8 → 50%
      clutchPedal: true,
      reverseGear: true,
      wheelSpeedFlRaw: 10_000, // 50.0 km/h
      wheelSpeedFrRaw: 10_100, // 50.5 km/h
      wheelSpeedRlRaw: 9_950, // 49.75 km/h
      wheelSpeedRrRaw: 10_005, // 50.025 km/h
      absVehicleSpeedRaw: 5_012, // 50.12 km/h
      distancePulses: 4321,
      brakePedal: true,
      climateFlags: CLIMATE_BIT_AC | CLIMATE_BIT_REAR_DEFROSTER | CLIMATE_BIT_FAN,
      coolantTempC: 88,
      fuelConsumptionCnt: 42,
      odometerKm: 193_259,
      fuelLevelRaw: 29,
      parkingBrake: false,
      lightsFlags:
        LIGHT_BIT_POSITION |
        LIGHT_BIT_LOW_BEAM |
        LIGHT_BIT_HIGH_BEAM |
        LIGHT_BIT_FOG_FRONT |
        LIGHT_BIT_FOG_REAR |
        LIGHT_BIT_INDICATOR_L |
        LIGHT_BIT_INDICATOR_R,
      doorsFlags: DOOR_BIT_FL | DOOR_BIT_FR | DOOR_BIT_RL | DOOR_BIT_RR | DOOR_BIT_TAILGATE,
      outsideTempC: 19,
      engineRunning: true,
      batteryVoltageRaw: 0xef, // ~14.0 V
      dashDimmerLevel: 180,
      seatbeltUnfastened: false, // fastened!
      frameSeq: 99,
    }),
    10_000,
  );

  assert.ok(snap);
  assert.equal(snap.validMask, ALL_VALID_MASK);
  assert.equal(snap.frameSeq, 99);
  assert.equal(snap.odometerKm, 193_259);
  assert.equal(snap.distancePulses, 4321);
  assert.equal(snap.fuelCounterRaw, 42);

  const v = snap.vehicle;
  assert.equal(v.steeringAngleDeg, -12.5);
  assert.equal(v.rpm, 2500);
  assert.equal(v.pedals.throttlePct, 50);
  assert.equal(v.pedals.clutch, true);
  assert.equal(v.pedals.brake, true);
  assert.equal(v.reverseGear, true);
  assert.deepEqual(v.wheelSpeedsKmh, { fl: 50, fr: 50.5, rl: 49.75, rr: 50.025 });
  assert.equal(v.speedKmh, 50.12);
  assert.deepEqual(v.climate, { airConditioning: true, rearDefroster: true, fanActive: true });
  assert.equal(v.coolantTempC, 88);
  assert.equal(v.fuelLevelRaw, 29);
  assert.equal(v.parkingBrake, false);
  assert.deepEqual(v.lights, {
    position: true,
    low_beam: true,
    high_beam: true,
    fog_front: true,
    fog_rear: true,
    indicator_l: true,
    indicator_r: true,
  });
  assert.deepEqual(v.open, {
    bonnet: false,
    door_fl: true,
    door_fr: true,
    door_rl: true,
    door_rr: true,
    tailgate: true,
  });
  assert.equal(v.outsideTempC, 19);
  assert.equal(v.engineRunning, true);
  assert.equal(v.batteryVolts, 14.0);
  assert.equal(v.dashDimmer, 180);
  assert.equal(v.seatbelt, true, "seatbeltUnfastened=false must decode to seatbelt=true");

  // Seatbelt unfastened flips to seatbelt=false; any 0xFFFF wheel sets wheelSpeedsKmh=null.
  const next = acc.push(
    makePayload({
      validMask: VALID_SAFETY | VALID_ABS_FRONT | VALID_ABS_REAR,
      seatbeltUnfastened: true,
      wheelSpeedFlRaw: 1000,
      wheelSpeedFrRaw: ABS_SPEED_INVALID_RAW,
      wheelSpeedRlRaw: 1000,
      wheelSpeedRrRaw: 1000,
    }),
    11_000,
  );
  assert.ok(next);
  assert.equal(next.vehicle.seatbelt, false);
  assert.equal(next.vehicle.wheelSpeedsKmh, null);

  // Only front ABS valid (no rear) → wheelSpeedsKmh is null.
  const frontOnly = acc.push(
    makePayload({
      validMask: VALID_ABS_FRONT,
      wheelSpeedFlRaw: 1000,
      wheelSpeedFrRaw: 1000,
    }),
    12_000,
  );
  assert.ok(frontOnly);
  assert.equal(frontOnly.vehicle.wheelSpeedsKmh, null);
});

test("VehicleCanAccumulator filters 0xFFFF cranking speed and decays stale speed to 0", () => {
  const acc = new VehicleCanAccumulator({ speedStaleMs: 2000 });
  const mask = VALID_ABS_SPEED_BRAKE | VALID_LIGHTS_DOORS;

  // Cranking before any valid speed → 0, never 655.35.
  const s1 = acc.push(
    makePayload({ validMask: mask, absVehicleSpeedRaw: ABS_SPEED_INVALID_RAW, engineRunning: true }),
    1_000,
  );
  assert.equal(s1?.vehicle.speedKmh, 0);

  // Valid speed arrives.
  const s2 = acc.push(
    makePayload({ validMask: mask, absVehicleSpeedRaw: 4_520, engineRunning: true }),
    2_000,
  );
  assert.equal(s2?.vehicle.speedKmh, 45.2);

  // Brief 0xFFFF spike within 2000 ms while engine runs → holds last valid speed.
  const s3 = acc.push(
    makePayload({ validMask: mask, absVehicleSpeedRaw: ABS_SPEED_INVALID_RAW, engineRunning: true }),
    3_500,
  );
  assert.equal(s3?.vehicle.speedKmh, 45.2);

  // At 2000 ms since last valid speed (2000 + 2000 = 4000) → decays to 0.
  const s4 = acc.push(
    makePayload({ validMask: mask, absVehicleSpeedRaw: ABS_SPEED_INVALID_RAW, engineRunning: true }),
    4_000,
  );
  assert.equal(s4?.vehicle.speedKmh, 0);

  // Valid speed again, then engine stops + 0xFFFF → decays to 0 immediately.
  const s5 = acc.push(
    makePayload({ validMask: mask, absVehicleSpeedRaw: 3_000, engineRunning: true }),
    5_000,
  );
  assert.equal(s5?.vehicle.speedKmh, 30);

  const s6 = acc.push(
    makePayload({ validMask: mask, absVehicleSpeedRaw: ABS_SPEED_INVALID_RAW, engineRunning: false }),
    5_200,
  );
  assert.equal(s6?.vehicle.speedKmh, 0);

  // Engine restarts while still 0xFFFF → must NOT resurrect old 30 km/h!
  const s7 = acc.push(
    makePayload({ validMask: mask, absVehicleSpeedRaw: ABS_SPEED_INVALID_RAW, engineRunning: true }),
    5_500,
  );
  assert.equal(s7?.vehicle.speedKmh, 0);
});

test("VehicleCanAccumulator 60 Hz sliding-window fuel counter eliminates 17.3 L/h spikes", () => {
  const acc = new VehicleCanAccumulator({ fuelWindowMs: 1500 });
  const mask = VALID_ENGINE_TEMP_FUEL | VALID_LIGHTS_DOORS;
  const startRaw = 253; // forces an 8-bit wraparound across 255 → 0 mid-stream

  let maxRate = 0;
  const steadyRates: number[] = [];

  // 180 frames at 16.6 ms (~3 s) with 1 tick every 27 frames ≈ 0.64 L/h.
  for (let i = 0; i < 180; i += 1) {
    const t = Math.round(i * 16.6 * 10) / 10;
    const ticks = Math.floor(i / 27);
    const snap = acc.push(
      makePayload({
        validMask: mask,
        fuelConsumptionCnt: (startRaw + ticks) & 0xff,
        engineRunning: true,
        frameSeq: i + 1,
      }),
      t,
    );
    assert.ok(snap);
    const rate = snap.vehicle.fuelRateLph;
    if (rate !== null) {
      if (rate > maxRate) maxRate = rate;
      if (t >= 1500) steadyRates.push(rate);
    }
  }

  // Exact cumulative fuel: floor(179 / 27) = 6 ticks = 0.00048 L.
  assert.ok(
    Math.abs(acc.snapshot().fuelBurnedLiters - 6 * CAN_FUEL_TICK_LITERS) < 1e-12,
    `expected 6 ticks burned, got ${acc.snapshot().fuelBurnedLiters}`,
  );
  assert.ok(maxRate < 1.0, `expected smooth rate with no 17 L/h spikes, got max ${maxRate}`);
  assert.ok(steadyRates.length > 50);
  const avgSteady = steadyRates.reduce((a, b) => a + b, 0) / steadyRates.length;
  assert.ok(
    Math.abs(avgSteady - 0.64) < 0.08,
    `expected steady average ~0.64 L/h, got ${avgSteady.toFixed(3)}`,
  );

  // Engine off drops fuelRateLph immediately to 0.
  const off = acc.push(
    makePayload({
      validMask: mask,
      fuelConsumptionCnt: (startRaw + 6) & 0xff,
      engineRunning: false,
    }),
    3_200,
  );
  assert.equal(off?.vehicle.fuelRateLph, 0);

  // Backwards timestamp is rejected cleanly.
  assert.equal(
    acc.push(makePayload({ validMask: mask, fuelConsumptionCnt: 10, engineRunning: true }), 2_000),
    null,
  );
});

/* ------------------------ VehicleService end-to-end ------------------------ */

test("VehicleService receives binary UDP, serves /api/state, /api/raw, throttled SSE, and tracks connection timeout", async () => {
  const service = new VehicleService(
    makeConfig({
      broadcastIntervalMs: 40,
      connectionTimeoutMs: 180,
    }),
    {
      logger: createSilentLogger(),
      installProcessHandlers: false,
    },
  );

  await service.start();
  const udpPort = await service.whenUdpReady();
  const baseUrl = `http://127.0.0.1:${service.port}`;
  const sse = openSse(`${baseUrl}/api/events`);

  try {
    // Initial state is disconnected + parked defaults.
    await waitFor(() => sse.frames.length >= 1, "initial SSE frame");
    assert.equal(sse.frames[0].connected, false);
    assert.equal(sse.frames[0].lastPacketAt, null);

    const rawBefore = await apiGet<VehicleRawPacketInfo>(`${baseUrl}/api/raw`);
    assert.equal(rawBefore.status, 200);
    assert.deepEqual(rawBefore.body, {
      lastPacketHex: null,
      size: 0,
      lastPacketAt: null,
      frameSeq: 0,
    });

    // Non-binary / JSON UDP packets must be ignored.
    await sendUdp(udpPort, JSON.stringify({ engineRunning: true, absSpeedRaw: 5000 }));
    await sendUdp(udpPort, new Uint8Array([0x52, 0x4d, 0x01, 0x00])); // wrong version & length
    await sleep(40);
    const stateAfterJunk = await apiGet<VehicleServiceState>(`${baseUrl}/api/state`);
    assert.equal(stateAfterJunk.body.connected, false);

    // Send a burst of 10 valid binary packets rapidly — throttled with trailing flush.
    const countBeforeBurst = sse.frames.length;
    for (let seq = 1; seq <= 10; seq += 1) {
      const pkt = encodeVehiclePayloadV2({
        validMask: VALID_ABS_SPEED_BRAKE | VALID_ENGINE | VALID_BRAKES | VALID_LIGHTS_DOORS | VALID_SAFETY,
        absVehicleSpeedRaw: 5_000 + seq * 100,
        engineRpmRaw: 16_000, // 2000 rpm
        odometerKm: 193_300 + seq,
        fuelLevelRaw: 28,
        parkingBrake: false,
        engineRunning: true,
        seatbeltUnfastened: false,
        frameSeq: seq,
      });
      assert.equal(pkt.byteLength, VEHICLE_PAYLOAD_V2_SIZE);
      await sendUdp(udpPort, pkt);
    }

    await waitFor(
      () => sse.frames.some((f) => f.frameSeq === 10),
      "trailing SSE frame with seq=10",
    );

    const burstFrames = sse.frames.slice(countBeforeBurst);
    assert.ok(
      burstFrames.length < 10,
      `expected throttled SSE burst (<10 frames), got ${burstFrames.length}`,
    );

    const latest = burstFrames[burstFrames.length - 1];
    assert.equal(latest.connected, true);
    assert.equal(latest.frameSeq, 10);
    assert.equal(latest.odometerKm, 193_310);
    assert.equal(latest.vehicle.speedKmh, 60);
    assert.equal(latest.vehicle.rpm, 2000);
    assert.equal(latest.vehicle.seatbelt, true);
    assert.equal(latest.vehicle.parkingBrake, false);

    // GET /api/raw exposes the last binary packet as hex.
    const rawAfter = await apiGet<VehicleRawPacketInfo>(`${baseUrl}/api/raw`);
    assert.equal(rawAfter.status, 200);
    assert.equal(rawAfter.body.size, VEHICLE_PAYLOAD_V2_SIZE);
    assert.equal(rawAfter.body.frameSeq, 10);
    assert.ok(rawAfter.body.lastPacketHex?.startsWith("52 4d 02 00"));

    // After connectionTimeoutMs with no packets, connected flips to false and broadcasts.
    await waitFor(
      () => sse.frames[sse.frames.length - 1]?.connected === false,
      "disconnect SSE broadcast",
    );
    const healthAfterTimeout = await apiGet<{ connected: boolean }>(`${baseUrl}/api/health`);
    assert.equal(healthAfterTimeout.body.connected, false);
  } finally {
    sse.close();
    await service.stop();
  }
});

test("VehicleService stays awake while connected and auto-suspends once disconnected", async () => {
  let clock = 1_700_000_000_000;
  const service = new VehicleService(
    makeConfig({
      connectionTimeoutMs: 500,
    }),
    {
      logger: createSilentLogger(),
      now: () => clock,
      settings: { autoSuspend: true, idleTimeoutMs: 80 },
      installProcessHandlers: false,
    },
  );

  await service.start();
  const udpPort = await service.whenUdpReady();
  const baseUrl = `http://127.0.0.1:${service.port}`;

  try {
    // Receive a valid packet → connected = true → isBusy() = true.
    await sendUdp(
      udpPort,
      encodeVehiclePayloadV2({
        validMask: VALID_LIGHTS_DOORS,
        engineRunning: true,
        frameSeq: 1,
      }),
    );
    await waitFor(
      async () => (await apiGet<VehicleServiceState>(`${baseUrl}/api/state`)).body.connected,
      "connected state",
    );

    // Wait past idleTimeoutMs while still connected (clock hasn't moved past connectionTimeoutMs).
    await sleep(160);
    const healthBusy = await apiGet<{ suspended: boolean; connected: boolean }>(
      `${baseUrl}/api/health`,
    );
    assert.equal(healthBusy.body.connected, true);
    assert.equal(healthBusy.body.suspended, false, "must not auto-suspend while connected");

    // Advance injected clock past connectionTimeoutMs → connected becomes false → auto-suspend fires.
    clock += 1_000;
    await waitFor(
      async () => (await apiGet<{ suspended: boolean }>(`${baseUrl}/api/health`)).body.suspended,
      "auto-suspend after disconnect",
    );
  } finally {
    await service.stop();
  }
});
