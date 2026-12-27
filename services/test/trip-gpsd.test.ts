/**
 * Tests for `GpsdLocationSource` (pure TPV parsing, TCP streaming/reconnect,
 * and end-to-end integration with `TripService` + Home Geofence).
 */

import assert from "node:assert/strict";
import net from "node:net";
import { test } from "node:test";

import { createSilentLogger } from "../shared/logger.js";
import type { TripConfig } from "../trip-service/config.js";
import { ManualTelemetrySource, StaticSettingsProvider } from "../trip-service/ports.js";
import { TripService } from "../trip-service/service.js";
import { TripStore } from "../trip-service/store/store.js";
import {
  GpsdLocationSource,
  parseGpsdLine,
  tpvToLocationSample,
} from "../trip-service/telemetry/gpsd-client.js";
import { DEFAULT_PREFERENCES, type LocationSample } from "../trip-service/types.js";
import { apiGet, sleep, waitFor } from "./support.js";

const MODENA = { lat: 44.6471, lon: 10.9252 };
const BOLOGNA = { lat: 44.4949, lon: 11.3426 };
const MINUTE = 60_000;
const HOUR = 3_600_000;

function testConfig(overrides: Partial<TripConfig> = {}): TripConfig {
  return {
    port: 0,
    dbPath: ":memory:",
    simulate: false,
    devMode: false,
    defaultFuelPrice: 1.85,
    currency: "EUR",
    movementEpsilonKmh: 2,
    maxOdometerJumpKm: 500,
    refuelDeltaLiters: 2,
    flushIntervalMs: 1000,
    ...overrides,
  };
}

interface FakeGpsdServer {
  port: number;
  receivedCommands: string[];
  connectionCount: () => number;
  broadcastLine: (line: string) => void;
  broadcastRaw: (chunk: string) => void;
  dropClients: () => void;
  close: () => Promise<void>;
}

async function startFakeGpsdServer(): Promise<FakeGpsdServer> {
  const sockets = new Set<net.Socket>();
  const receivedCommands: string[] = [];
  let totalConnections = 0;

  const server = net.createServer((socket) => {
    totalConnections += 1;
    sockets.add(socket);
    socket.setEncoding("utf8");
    let buf = "";
    socket.on("data", (chunk: string) => {
      buf += chunk;
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? "";
      for (const line of lines) {
        if (line.trim()) receivedCommands.push(line.trim());
      }
    });
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => sockets.delete(socket));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("failed to bind fake gpsd port");
  }

  return {
    port: address.port,
    receivedCommands,
    connectionCount: () => totalConnections,
    broadcastLine: (line) => {
      for (const s of sockets) s.write(`${line}\n`);
    },
    broadcastRaw: (chunk) => {
      for (const s of sockets) s.write(chunk);
    },
    dropClients: () => {
      for (const s of sockets) s.destroy();
      sockets.clear();
    },
    close: async () => {
      for (const s of sockets) s.destroy();
      sockets.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/* ----------------------------- pure TPV parser ----------------------------- */

test("tpvToLocationSample converts valid 2D/3D TPV objects and rejects non-fixes", () => {
  const now = 1_750_000_000_000;

  const sample = tpvToLocationSample(
    {
      class: "TPV",
      mode: 3,
      time: "2026-06-15T10:00:00.000Z",
      lat: 44.6471,
      lon: 10.9252,
      speed: 25, // m/s -> 90 km/h
      track: 375, // wraps to 15 deg
    },
    now,
  );
  assert.ok(sample);
  assert.equal(sample.timestamp, Date.parse("2026-06-15T10:00:00.000Z"));
  assert.equal(sample.lat, 44.6471);
  assert.equal(sample.lon, 10.9252);
  assert.equal(sample.speedKmh, 90);
  assert.equal(sample.headingDeg, 15);
  assert.equal(sample.fixQuality, 3);

  // mode < 2 (no fix) must be ignored
  assert.equal(
    tpvToLocationSample({ class: "TPV", mode: 1, lat: 44.64, lon: 10.92 }, now),
    null,
  );
  // non-TPV frames ignored
  assert.equal(tpvToLocationSample({ class: "SKY", satellites: [] }, now), null);
  assert.equal(tpvToLocationSample({ class: "VERSION", release: "3.25" }, now), null);
  // out-of-range coordinates rejected
  assert.equal(
    tpvToLocationSample({ class: "TPV", mode: 3, lat: 95, lon: 10.92 }, now),
    null,
  );
  assert.equal(
    tpvToLocationSample({ class: "TPV", mode: 3, lat: 44.64, lon: 185 }, now),
    null,
  );
  // malformed NDJSON line ignored
  assert.equal(parseGpsdLine("{not valid json", now), null);
});

/* -------------------------- TCP streaming & reconnect ---------------------- */

test("GpsdLocationSource sends ?WATCH, parses fragmented chunks, rate-limits, and reconnects", async () => {
  const server = await startFakeGpsdServer();
  const samples: LocationSample[] = [];
  let fakeNow = 1_750_000_000_000;

  const client = new GpsdLocationSource({
    host: "127.0.0.1",
    port: server.port,
    sampleIntervalMs: 500,
    reconnectBaseMs: 40,
    reconnectMaxMs: 120,
    now: () => fakeNow,
    logger: createSilentLogger(),
  });

  client.onSample((sample) => samples.push(sample));
  client.start();

  try {
    await waitFor(() => client.isConnected && server.receivedCommands.length > 0, "gpsd watch", 2000);
    assert.match(server.receivedCommands[0], /^\?WATCH=\{.*"enable":true.*"json":true/);

    // Non-TPV greeting + fragmented TPV across two chunks
    server.broadcastLine(JSON.stringify({ class: "VERSION", release: "3.25" }));
    const tpv1 = JSON.stringify({
      class: "TPV",
      mode: 3,
      time: new Date(fakeNow).toISOString(),
      lat: MODENA.lat,
      lon: MODENA.lon,
      speed: 10,
      track: 90,
    });
    server.broadcastRaw(tpv1.slice(0, 22));
    server.broadcastRaw(`${tpv1.slice(22)}\n`);

    await waitFor(() => samples.length === 1, "first sample", 2000);
    assert.equal(samples[0].speedKmh, 36);

    // Rate-limited (only 100 ms later < 500 ms interval) -> dropped
    fakeNow += 100;
    server.broadcastLine(
      JSON.stringify({
        class: "TPV",
        mode: 3,
        time: new Date(fakeNow).toISOString(),
        lat: MODENA.lat + 0.001,
        lon: MODENA.lon,
        speed: 12,
      }),
    );
    await sleep(40);
    assert.equal(samples.length, 1, "rate-limited fix must be dropped");

    // After interval passes -> accepted
    fakeNow += 500;
    server.broadcastLine(
      JSON.stringify({
        class: "TPV",
        mode: 3,
        time: new Date(fakeNow).toISOString(),
        lat: MODENA.lat + 0.002,
        lon: MODENA.lon,
        speed: 15,
      }),
    );
    await waitFor(() => samples.length === 2, "second sample", 2000);
    assert.equal(samples[1].speedKmh, 54);

    // Drop connection -> client reconnects automatically and resumes receiving
    const beforeDrop = server.connectionCount();
    server.dropClients();
    await waitFor(
      () => server.connectionCount() > beforeDrop && client.isConnected,
      "gpsd reconnect",
      2000,
    );

    fakeNow += 1000;
    server.broadcastLine(
      JSON.stringify({
        class: "TPV",
        mode: 2,
        time: new Date(fakeNow).toISOString(),
        lat: BOLOGNA.lat,
        lon: BOLOGNA.lon,
        speed: 20,
      }),
    );
    await waitFor(() => samples.length === 3, "third sample", 2000);
    assert.equal(samples[2].lat, BOLOGNA.lat);
    assert.equal(samples[2].fixQuality, 2);

    // Idempotent stop
    client.stop();
    client.stop();
    assert.equal(client.isConnected, false);
  } finally {
    client.stop();
    await server.close();
  }
});

/* ---------------- end-to-end TripService + gpsd + Home Geofence ------------ */

test("TripService with GpsdLocationSource records route, triggers Home Geofence, and reports real GPS status", async () => {
  const server = await startFakeGpsdServer();
  const store = new TripStore(":memory:");
  const telemetry = new ManualTelemetrySource();
  let clock = 1_750_000_000_000;

  const gpsd = new GpsdLocationSource({
    host: "127.0.0.1",
    port: server.port,
    sampleIntervalMs: 0,
    reconnectBaseMs: 40,
    now: () => clock,
    logger: createSilentLogger(),
  });
  const preferences = new StaticSettingsProvider({
    ...DEFAULT_PREFERENCES,
    homeGeofenceLat: MODENA.lat,
    homeGeofenceLon: MODENA.lon,
    homeGeofenceRadiusM: 300,
    stageDwellMinutes: 15,
    layoverHours: 18,
  });

  const service = new TripService(testConfig(), {
    store,
    preferences,
    telemetry,
    location: gpsd,
    tileCache: null,
    tilePrefetcher: null,
    installProcessHandlers: false,
    logger: createSilentLogger(),
  });

  await service.start();
  const baseUrl = `http://127.0.0.1:${service.port}`;

  const sendFix = async (
    lat: number,
    lon: number,
    speedKmh: number,
    expectedSamples: number,
  ) => {
    server.broadcastLine(
      JSON.stringify({
        class: "TPV",
        mode: 3,
        time: new Date(clock).toISOString(),
        lat,
        lon,
        speed: speedKmh / 3.6,
        track: 90,
      }),
    );
    await waitFor(() => gpsd.lastFixAt === clock, "gpsd lastFixAt", 2000);
    await waitFor(
      async () => {
        const st = await apiGet<{ locationSamples: number }>(`${baseUrl}/api/status`);
        return st.body.locationSamples >= expectedSamples;
      },
      `locationSamples >= ${expectedSamples}`,
      2000,
    );
  };

  try {
    await waitFor(() => gpsd.isConnected, "gpsd connected", 2000);

    let odo = 50_000;
    let fuel = 40;
    let fixCount = 0;

    // 1. Depart Modena -> drive toward Bologna
    await sendFix(MODENA.lat, MODENA.lon, 0, ++fixCount);
    clock += 1000;
    for (let i = 0; i < 6; i += 1) {
      telemetry.emit({
        timestamp: clock,
        odometerKm: odo,
        speedKmh: 72,
        fuelLevelLiters: fuel,
        fuelFlowLph: 5.0,
        ignition: true,
        engineRpm: 2200,
      });
      await sendFix(
        MODENA.lat - i * 0.01,
        MODENA.lon + i * 0.03,
        72,
        ++fixCount,
      );
      clock += 10_000;
      odo += 0.2;
      fuel -= 0.014;
    }

    // 2. Arrive away from home (Bologna) and park for 3 hours -> road trip leg 1 ends, trip stays open
    await sendFix(BOLOGNA.lat, BOLOGNA.lon, 0, ++fixCount);
    clock += 1000;
    telemetry.emit({
      timestamp: clock,
      odometerKm: odo,
      speedKmh: 0,
      fuelLevelLiters: fuel,
      fuelFlowLph: 0,
      ignition: false,
      engineRpm: 0,
    });
    clock += 20 * MINUTE;
    telemetry.emit({
      timestamp: clock,
      odometerKm: odo,
      speedKmh: 0,
      fuelLevelLiters: fuel,
      fuelFlowLph: 0,
      ignition: false,
      engineRpm: 0,
    });
    clock += 3 * HOUR;

    // 3. Drive back from Bologna to Modena (leg 2 of same road trip)
    for (let i = 0; i < 6; i += 1) {
      const frac = i / 5;
      telemetry.emit({
        timestamp: clock,
        odometerKm: odo,
        speedKmh: 72,
        fuelLevelLiters: fuel,
        fuelFlowLph: 5.0,
        ignition: true,
        engineRpm: 2200,
      });
      await sendFix(
        BOLOGNA.lat + (MODENA.lat - BOLOGNA.lat) * frac,
        BOLOGNA.lon + (MODENA.lon - BOLOGNA.lon) * frac,
        72,
        ++fixCount,
      );
      clock += 10_000;
      odo += 0.2;
      fuel -= 0.014;
    }

    // 4. Park AT HOME (inside Modena geofence) for 2 hours
    telemetry.emit({
      timestamp: clock,
      odometerKm: odo,
      speedKmh: 0,
      fuelLevelLiters: fuel,
      fuelFlowLph: 0,
      ignition: false,
      engineRpm: 0,
    });
    clock += 20 * MINUTE;
    telemetry.emit({
      timestamp: clock,
      odometerKm: odo,
      speedKmh: 0,
      fuelLevelLiters: fuel,
      fuelFlowLph: 0,
      ignition: false,
      engineRpm: 0,
    });
    clock += 2 * HOUR;

    // 5. Next drive from home -> Home Geofence closes trip #1 and starts trip #2
    await sendFix(MODENA.lat, MODENA.lon, 0, ++fixCount);
    clock += 1000;
    for (let i = 0; i < 4; i += 1) {
      telemetry.emit({
        timestamp: clock,
        odometerKm: odo,
        speedKmh: 50,
        fuelLevelLiters: fuel,
        fuelFlowLph: 4.5,
        ignition: true,
        engineRpm: 1800,
      });
      await sendFix(MODENA.lat + i * 0.002, MODENA.lon + i * 0.002, 50, ++fixCount);
      clock += 10_000;
      odo += 0.14;
      fuel -= 0.01;
    }

    // Close final stage so both trips are finalized
    telemetry.emit({
      timestamp: clock,
      odometerKm: odo,
      speedKmh: 0,
      fuelLevelLiters: fuel,
      fuelFlowLph: 0,
      ignition: false,
      engineRpm: 0,
    });
    clock += 20 * MINUTE;
    telemetry.emit({
      timestamp: clock,
      odometerKm: odo,
      speedKmh: 0,
      fuelLevelLiters: fuel,
      fuelFlowLph: 0,
      ignition: false,
      engineRpm: 0,
    });

    const tripsRes = await apiGet<{
      trips: Array<{ id: number; isRoadTrip: boolean; legs: number; hasRoute: boolean }>;
      total: number;
    }>(`${baseUrl}/api/trips`);
    const tripsBody = tripsRes.body;
    assert.equal(tripsBody.total, 2, "home geofence split the return homecoming into two trips");
    // Listed newest-first: trips[1] is the 2-leg road trip, trips[0] is the new trip after home
    assert.equal(tripsBody.trips[1].isRoadTrip, true);
    assert.equal(tripsBody.trips[1].legs, 2);
    assert.equal(tripsBody.trips[1].hasRoute, true);
    assert.equal(tripsBody.trips[0].legs, 1);
    assert.equal(tripsBody.trips[0].hasRoute, true);

    const statusRes = await apiGet<{
      locationAttached: boolean;
      gpsConnected: boolean;
      locationSamples: number;
      lastLocationAt: number | null;
    }>(`${baseUrl}/api/status`);
    const statusBody = statusRes.body;
    assert.equal(statusBody.locationAttached, true);
    assert.equal(statusBody.gpsConnected, true);
    assert.ok(statusBody.locationSamples >= fixCount);
    assert.ok(typeof statusBody.lastLocationAt === "number");
  } finally {
    await service.stop();
    store.close();
    await server.close();
  }
});

test("/api/status reports locationAttached=false when no location source is attached", async () => {
  const store = new TripStore(":memory:");
  const service = new TripService(testConfig(), {
    store,
    preferences: new StaticSettingsProvider(DEFAULT_PREFERENCES),
    telemetry: null,
    location: null,
    tileCache: null,
    tilePrefetcher: null,
    installProcessHandlers: false,
    logger: createSilentLogger(),
  });
  await service.start();
  try {
    const res = await apiGet<{ locationAttached: boolean; gpsConnected: boolean }>(
      `http://127.0.0.1:${service.port}/api/status`,
    );
    assert.equal(res.body.locationAttached, false);
    assert.equal(res.body.gpsConnected, false);
  } finally {
    await service.stop();
    store.close();
  }
});
