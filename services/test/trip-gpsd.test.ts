/**
 * Tests for `GpsdLocationSource` (pure TPV parsing, TCP streaming/reconnect,
 * and end-to-end integration with `TripService` + Home Geofence).
 */

import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { test } from "node:test";

import { createSilentLogger } from "../shared/logger.js";
import type { CurrentTripSummaryResponse } from "../shared/trip-types.js";
import type { VehicleServiceState } from "../shared/vehicle-types.js";
import {
  DEFAULT_TILE_UPSTREAM_URL,
  resolveConfig,
  type TripConfig,
} from "../trip-service/config.js";
import { ManualTelemetrySource, StaticSettingsProvider } from "../trip-service/ports.js";
import { TripService } from "../trip-service/service.js";
import { TripStore } from "../trip-service/store/store.js";
import {
  GpsdLocationSource,
  MAX_GPSD_LINE_BYTES,
  parseGpsdLine,
  tpvToLocationSample,
  type GpsdStatus,
} from "../trip-service/telemetry/gpsd-client.js";
import { VehicleServiceTelemetrySource } from "../trip-service/telemetry/vehicle-client.js";
import { TripEngine } from "../trip-service/trip/engine.js";
import { DEFAULT_PREFERENCES, type LocationSample } from "../trip-service/types.js";
import { VehicleService } from "../vehicle-service/service.js";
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

/* ------------------- gpsd hardening & glitch filtering --------------------- */

test("tpvToLocationSample filters Null Island, status=0, epx/epy spikes, and epoch <= 0 timestamps", () => {
  const now = 1_750_000_000_000;

  // Null Island (0, 0) rejected
  assert.equal(
    tpvToLocationSample({ class: "TPV", mode: 3, lat: 0, lon: 0 }, now),
    null,
  );
  // Explicit status === 0 (invalid fix) rejected; status === 1 accepted
  assert.equal(
    tpvToLocationSample({ class: "TPV", mode: 3, status: 0, lat: MODENA.lat, lon: MODENA.lon }, now),
    null,
  );
  const validStatus = tpvToLocationSample(
    { class: "TPV", mode: 3, status: 1, lat: MODENA.lat, lon: MODENA.lon },
    now,
  );
  assert.ok(validStatus);

  // Horizontal error spikes > 100 m rejected; <= 100 m accepted
  assert.equal(
    tpvToLocationSample(
      { class: "TPV", mode: 3, lat: MODENA.lat, lon: MODENA.lon, epx: 500, epy: 8 },
      now,
    ),
    null,
  );
  assert.equal(
    tpvToLocationSample(
      { class: "TPV", mode: 3, lat: MODENA.lat, lon: MODENA.lon, epx: 12, epy: 150 },
      now,
    ),
    null,
  );
  assert.ok(
    tpvToLocationSample(
      { class: "TPV", mode: 3, lat: MODENA.lat, lon: MODENA.lon, epx: 25, epy: 40 },
      now,
    ),
  );

  // Numeric epoch <= 0 and epoch-0 ISO string fall back to nowMs
  const zeroNum = tpvToLocationSample(
    { class: "TPV", mode: 3, time: 0, lat: MODENA.lat, lon: MODENA.lon },
    now,
  );
  assert.equal(zeroNum?.timestamp, now);

  const negNum = tpvToLocationSample(
    { class: "TPV", mode: 3, time: -42, lat: MODENA.lat, lon: MODENA.lon },
    now,
  );
  assert.equal(negNum?.timestamp, now);

  const zeroIso = tpvToLocationSample(
    { class: "TPV", mode: 3, time: "1970-01-01T00:00:00.000Z", lat: MODENA.lat, lon: MODENA.lon },
    now,
  );
  assert.equal(zeroIso?.timestamp, now);
});

test("GpsdLocationSource survives backward wall-clock jump, isolates listener throws, and tracks status", async () => {
  const server = await startFakeGpsdServer();
  const samples: LocationSample[] = [];
  const statuses: GpsdStatus[] = [];
  let wallClock = 1_750_000_100_000;
  let gnssClock = 1_750_000_100_000;

  const client = new GpsdLocationSource({
    host: "127.0.0.1",
    port: server.port,
    sampleIntervalMs: 500,
    reconnectBaseMs: 30,
    now: () => wallClock,
    logger: createSilentLogger(),
  });

  // First listener throws — must NOT block the second listener or chunk parsing.
  client.onSample(() => {
    throw new Error("boom");
  });
  client.onSample((sample) => samples.push(sample));
  client.onStatusChange((st) => statuses.push(st));
  client.start();

  try {
    await waitFor(() => client.isConnected, "gpsd connected", 2000);
    assert.ok(statuses.some((s) => s.connected));

    server.broadcastLine(JSON.stringify({ class: "DEVICES", devices: [{ path: "/dev/ttyACM0" }] }));
    await waitFor(() => client.status().devicePresent, "device present", 2000);

    server.broadcastLine(
      JSON.stringify({
        class: "TPV",
        mode: 3,
        time: new Date(gnssClock).toISOString(),
        lat: MODENA.lat,
        lon: MODENA.lon,
      }),
    );
    await waitFor(() => samples.length === 1, "first sample", 2000);
    assert.equal(client.status().fixMode, 3);

    // Simulate NTP/chrony stepping the Pi OS clock BACKWARDS by 60 seconds while
    // GNSS UTC continues advancing by 1 second -> rate limiter must NOT freeze.
    wallClock -= 60_000;
    gnssClock += 1_000;
    server.broadcastLine(
      JSON.stringify({
        class: "TPV",
        mode: 3,
        time: new Date(gnssClock).toISOString(),
        lat: MODENA.lat + 0.001,
        lon: MODENA.lon + 0.001,
      }),
    );
    await waitFor(() => samples.length === 2, "sample after backward clock step", 2000);

    // Transition to no-fix (mode: 1) emits status change
    server.broadcastLine(JSON.stringify({ class: "TPV", mode: 1 }));
    await waitFor(() => client.status().fixMode === 1, "fix lost status", 2000);
  } finally {
    client.stop();
    await server.close();
  }
});

test("GpsdLocationSource tears down and reconnects when an unterminated line exceeds 64 KiB", async () => {
  const server = await startFakeGpsdServer();
  const samples: LocationSample[] = [];
  const client = new GpsdLocationSource({
    host: "127.0.0.1",
    port: server.port,
    sampleIntervalMs: 0,
    reconnectBaseMs: 30,
    reconnectMaxMs: 60,
    logger: createSilentLogger(),
  });
  client.onSample((s) => samples.push(s));
  client.start();

  try {
    await waitFor(() => client.isConnected, "initial connect", 2000);
    const connsBefore = server.connectionCount();

    // Flood >64 KiB with no newline delimiter
    server.broadcastRaw("x".repeat(MAX_GPSD_LINE_BYTES + 1024));

    // Client must tear down the abusive socket and reconnect cleanly
    await waitFor(
      () => server.connectionCount() > connsBefore && client.isConnected,
      "reconnect after oversized line buffer",
      2000,
    );

    // Subsequent valid TPV on the fresh connection is parsed normally
    server.broadcastLine(
      JSON.stringify({
        class: "TPV",
        mode: 3,
        time: "2026-06-15T12:00:00.000Z",
        lat: MODENA.lat,
        lon: MODENA.lon,
      }),
    );
    await waitFor(() => samples.length === 1, "sample after buffer-cap reconnect", 2000);
    assert.equal(samples[0].lat, MODENA.lat);
  } finally {
    client.stop();
    await server.close();
  }
});

/* ----------------------- Pi 5 clock skew regression ------------------------ */

test("TripEngine retains and aligns GPS fixes when Pi OS clock runs 10 s ahead of GNSS UTC", () => {
  const store = new TripStore(":memory:");
  const prefs = new StaticSettingsProvider(DEFAULT_PREFERENCES);
  let mutatedCount = 0;
  const engine = new TripEngine({
    writer: store,
    preferences: prefs,
    movementEpsilonKmh: 2,
    maxOdometerJumpKm: 500,
    refuelDeltaLiters: 2,
    flushIntervalMs: 5000,
    onTripMutated: () => {
      mutatedCount += 1;
    },
  });

  const baseGnss = 1_750_000_000_000;
  const piSkewMs = 10_000; // Pi OS clock is 10 seconds AHEAD of GNSS UTC
  let odo = 40_000;
  let lat = MODENA.lat;
  let lon = MODENA.lon;

  for (let i = 0; i < 30; i += 1) {
    const gnssTs = baseGnss + i * 1_000;
    const piTs = gnssTs + piSkewMs;

    engine.ingestSample({
      timestamp: piTs,
      odometerKm: odo,
      speedKmh: 90, // ~25 m/s -> every fix passes 20 m decimator
      fuelLevelLiters: 40 - i * 0.002,
      fuelFlowLph: 5.5,
      ignition: true,
      engineRpm: 2500,
    });
    engine.ingestLocation({
      timestamp: gnssTs, // 10 seconds behind stage.lastTimestamp!
      lat,
      lon,
      speedKmh: 90,
      headingDeg: 45,
      fixQuality: 3,
    });

    odo += 90 / 3600;
    lat += 0.00025;
    lon += 0.00025;
  }

  // No trip mutation should have fired while merely ingesting live samples
  assert.equal(mutatedCount, 0);

  const stageEndTs = baseGnss + 30_000 + piSkewMs;
  engine.closeOpenStage(stageEndTs);
  assert.ok(mutatedCount >= 1, "onTripMutated fires when stage/trip closes");

  const trips = store.listTrips({ limit: 10, offset: 0 }).trips;
  assert.equal(trips.length, 1);
  const stages = store.listStages(trips[0].id);
  assert.equal(stages.length, 1);
  const coords = store.listCoordinates(trips[0].id);

  assert.ok(
    coords.length >= 25,
    `expected nearly all 30 fixes to be retained despite +10 s clock skew, got ${coords.length}`,
  );
  // Every aligned coordinate must fall cleanly inside [stage.startTime, stage.endTime]
  // so RouteMap and TilePrefetcher stage-range filtering includes them.
  for (let i = 0; i < coords.length; i += 1) {
    assert.ok(
      coords[i].timestamp >= stages[0].startTime &&
        coords[i].timestamp <= (stages[0].endTime ?? Number.POSITIVE_INFINITY),
      `coord ${i} timestamp ${coords[i].timestamp} outside stage [${stages[0].startTime}, ${stages[0].endTime}]`,
    );
    if (i > 0) {
      assert.ok(coords[i].timestamp >= coords[i - 1].timestamp, "coordinates must be monotonic");
    }
  }

  // Verify lightweight TripStore.listRecentTripRoutes() contract
  const routes = store.listRecentTripRoutes(5);
  assert.equal(routes.length, 1);
  assert.equal(routes[0].tripId, trips[0].id);
  assert.equal(routes[0].stages.length, 1);
  assert.equal(routes[0].coordinates.length, coords.length);

  engine.dispose();
  store.close();
});

/* ------------------- GET /api/trips/current-summary ------------------------ */

test("GET /api/trips/current-summary handles idle draft stage (tripId=0), live stage, recent closed trip, and stale closed trip", async () => {
  let clock = 1_750_000_000_000;
  const store = new TripStore(":memory:");
  const telemetry = new ManualTelemetrySource();
  const service = new TripService(testConfig(), {
    store,
    preferences: new StaticSettingsProvider(DEFAULT_PREFERENCES),
    telemetry,
    location: null,
    tileCache: null,
    tilePrefetcher: null,
    now: () => new Date(clock),
    installProcessHandlers: false,
    logger: createSilentLogger(),
  });

  await service.start();
  const baseUrl = `http://127.0.0.1:${service.port}`;

  try {
    // 1. Empty state -> summary: null
    const empty = await apiGet<CurrentTripSummaryResponse>(
      `${baseUrl}/api/trips/current-summary`,
    );
    assert.equal(empty.status, 200);
    assert.equal(empty.body.summary, null);

    // 2. Idle draft stage (ignition ON, speed 0, tripId === 0, distanceKm === 0)
    //    MUST return 200 { summary: null } rather than 400!
    telemetry.emit({
      timestamp: clock,
      odometerKm: 80_000,
      speedKmh: 0,
      fuelLevelLiters: 35,
      fuelFlowLph: 0.7,
      ignition: true,
      engineRpm: 800,
    });
    const idleDraft = await apiGet<CurrentTripSummaryResponse>(
      `${baseUrl}/api/trips/current-summary`,
    );
    assert.equal(idleDraft.status, 200);
    assert.equal(idleDraft.body.summary, null);

    // 3. Car starts driving -> Priority 1 live stage summary
    let odo = 80_000;
    for (let i = 1; i <= 60; i += 1) {
      clock += 1_000;
      odo += 60 / 3600;
      telemetry.emit({
        timestamp: clock,
        odometerKm: odo,
        speedKmh: 60,
        fuelLevelLiters: 35 - i * 0.001,
        fuelFlowLph: 4.2,
        ignition: true,
        engineRpm: 2000,
      });
    }

    const live = await apiGet<CurrentTripSummaryResponse>(
      `${baseUrl}/api/trips/current-summary`,
    );
    assert.equal(live.status, 200);
    assert.ok(live.body.summary, "live stage must return summary");
    assert.equal(live.body.summary.isLive, true);
    assert.ok((live.body.summary.tripId ?? 0) > 0);
    assert.ok(live.body.summary.distanceKm > 0.9);
    assert.ok(live.body.summary.liters > 0);
    assert.ok((live.body.summary.avgSpeedKmh ?? 0) > 50);
    assert.ok((live.body.summary.avgConsumptionLPer100km ?? 0) > 0);
    assert.ok((live.body.summary.avgConsumptionKmPerL ?? 0) > 0);

    // 4. Close trip, advance 10 min (< 30 min window) -> Priority 3 recent closed trip
    (service as unknown as { engine: { closeOpenStage(at: number): void } }).engine.closeOpenStage(
      clock,
    );
    clock += 10 * MINUTE;
    const recentClosed = await apiGet<CurrentTripSummaryResponse>(
      `${baseUrl}/api/trips/current-summary`,
    );
    assert.equal(recentClosed.status, 200);
    assert.ok(recentClosed.body.summary, "recently closed trip (<30 min) must be returned");
    assert.equal(recentClosed.body.summary.isLive, false);
    assert.ok(recentClosed.body.summary.distanceKm > 0.9);

    // 5. Advance past 30 min window (total 45 min after end) -> stale trip suppressed
    clock += 35 * MINUTE;
    const staleClosed = await apiGet<CurrentTripSummaryResponse>(
      `${baseUrl}/api/trips/current-summary`,
    );
    assert.equal(staleClosed.status, 200);
    assert.equal(
      staleClosed.body.summary,
      null,
      "trip older than 30 min must not appear in current-summary",
    );
  } finally {
    await service.stop();
    store.close();
  }
});

/* ---------------- VehicleService gpsd fan-out -> TripService --------------- */

test("VehicleService attaches GpsdLocationSource, fans out state.gps over SSE, and TripService ingests it", async () => {
  const gpsServer = await startFakeGpsdServer();
  let vehicleClock = 1_750_000_050_000; // 50 s ahead of GNSS UTC to test local receivedAt alignment
  const gnssStart = 1_750_000_000_000;

  const gpsd = new GpsdLocationSource({
    host: "127.0.0.1",
    port: gpsServer.port,
    sampleIntervalMs: 0,
    reconnectBaseMs: 30,
    logger: createSilentLogger(),
  });

  const vehicleService = new VehicleService(
    {
      port: 0,
      udpPort: 0,
      host: "127.0.0.1",
      broadcastIntervalMs: 10,
      connectionTimeoutMs: 3000,
      fuelWindowMs: 1500,
      speedStaleMs: 2000,
    },
    {
      gps: gpsd,
      now: () => vehicleClock,
      logger: createSilentLogger(),
      installProcessHandlers: false,
    },
  );
  await vehicleService.start();

  const vehicleBaseUrl = `http://127.0.0.1:${vehicleService.port}`;
  const store = new TripStore(":memory:");
  const vehicleClient = new VehicleServiceTelemetrySource({
    baseUrl: vehicleBaseUrl,
    sampleIntervalMs: 10,
    logger: createSilentLogger(),
  });
  const tripService = new TripService(testConfig(), {
    store,
    preferences: new StaticSettingsProvider(DEFAULT_PREFERENCES),
    telemetry: vehicleClient,
    location: vehicleClient.asLocationSource(),
    tileCache: null,
    tilePrefetcher: null,
    installProcessHandlers: false,
    logger: createSilentLogger(),
  });
  await tripService.start();
  const tripBaseUrl = `http://127.0.0.1:${tripService.port}`;

  // Subscribe to vehicle-service SSE to confirm gps broadcasts
  const sseFrames: VehicleServiceState[] = [];
  const sseRef: { res: http.IncomingMessage | null } = { res: null };
  const sseReq = http.get(`${vehicleBaseUrl}/api/events`, (res) => {
    sseRef.res = res;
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
          sseFrames.push(JSON.parse(dataLines.join("\n")) as VehicleServiceState);
        }
      }
    });
  });
  sseReq.on("error", () => undefined);

  try {
    await waitFor(() => gpsd.isConnected, "vehicle-service gpsd connected", 2000);
    await waitFor(
      async () =>
        (await apiGet<{ gpsConnected: boolean }>(`${vehicleBaseUrl}/api/health`)).body
          .gpsConnected === true,
      "vehicle-service health reports gpsConnected=true",
      2000,
    );
    await waitFor(
      async () =>
        (await apiGet<{ gpsConnected: boolean }>(`${tripBaseUrl}/api/status`)).body
          .gpsConnected === true,
      "trip-service learns gpsConnected=true from vehicle-service SSE",
      2000,
    );

    // Emit a GNSS fix on gpsd
    gpsServer.broadcastLine(
      JSON.stringify({
        class: "TPV",
        mode: 3,
        time: new Date(gnssStart).toISOString(),
        lat: MODENA.lat,
        lon: MODENA.lon,
        speed: 15,
        track: 180,
      }),
    );

    await waitFor(
      () => sseFrames.some((f) => f.gps?.lat === MODENA.lat && f.gps?.receivedAt === vehicleClock),
      "vehicle-service SSE fans out gps with local receivedAt",
      2000,
    );

    // TripService receives the location fix via vehicle-service SSE without its own gpsd socket!
    await waitFor(
      async () =>
        (await apiGet<{ locationSamples: number; lastLocationAt: number | null }>(
          `${tripBaseUrl}/api/status`,
        )).body.locationSamples >= 1,
      "trip-service ingests location fix from vehicle-service SSE",
      2000,
    );

    const tripStatus = await apiGet<{ lastLocationAt: number | null }>(
      `${tripBaseUrl}/api/status`,
    );
    assert.equal(
      tripStatus.body.lastLocationAt,
      vehicleClock,
      "trip-service location sample uses vehicle-service's local receivedAt timestamp",
    );

    // Confirm only ONE TCP connection to gpsd was ever opened (shared via vehicle-service)
    assert.equal(gpsServer.connectionCount(), 1);
  } finally {
    sseRef.res?.destroy();
    sseReq.destroy();
    await tripService.stop();
    await vehicleService.stop();
    store.close();
    await gpsServer.close();
  }
});

/* ------------ handleMap strict tile validation, HEAD & headers ------------- */

test("/api/map/tiles rejects non-digit coordinates (0x0e, 1e1, +14), supports HEAD, and sets stale Cache-Control", async () => {
  const store = new TripStore(":memory:");
  let cacheStatus: "hit" | "stale" = "hit";
  const fakeTile = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  let closed = false;
  const fakeCache = {
    hasUpstream: false,
    getTile: async () => ({
      data: fakeTile,
      contentType: "image/png",
      cacheStatus,
    }),
    stats: async () => ({
      cacheDir: ":memory:",
      upstreamConfigured: false,
      tileCount: 1,
      totalBytes: fakeTile.byteLength,
      maxBytes: 1024,
      ttlMs: 1000,
    }),
    close: () => {
      closed = true;
    },
  };

  const service = new TripService(testConfig(), {
    store,
    preferences: new StaticSettingsProvider(DEFAULT_PREFERENCES),
    telemetry: null,
    location: null,
    tileCache: fakeCache as unknown as import("../trip-service/map/tile-cache.js").TileCache,
    tilePrefetcher: null,
    installProcessHandlers: false,
    logger: createSilentLogger(),
  });
  await service.start();
  const baseUrl = `http://127.0.0.1:${service.port}`;

  try {
    // Reject hex, scientific notation, and leading '+' even though Number() parses them
    for (const badPath of ["0x0e/8689/5893", "1e1/1/1", "+14/8689/5893", "14/0x10/5893"]) {
      const res = await fetch(`${baseUrl}/api/map/tiles/${badPath}`);
      assert.equal(res.status, 400, `expected 400 for ${badPath}`);
    }

    // Fresh tile: public max-age + Access-Control-Expose-Headers
    const headRes = await fetch(`${baseUrl}/api/map/tiles/14/8689/5893.png`, { method: "HEAD" });
    assert.equal(headRes.status, 200);
    assert.equal(headRes.headers.get("x-tile-cache"), "hit");
    assert.equal(headRes.headers.get("access-control-expose-headers"), "X-Tile-Cache");
    assert.equal(headRes.headers.get("cache-control"), "public, max-age=604800");
    assert.equal((await headRes.arrayBuffer()).byteLength, 0);

    // Stale tile: Cache-Control must be no-cache
    cacheStatus = "stale";
    const staleRes = await fetch(`${baseUrl}/api/map/tiles/14/8689/5893`);
    assert.equal(staleRes.status, 200);
    assert.equal(staleRes.headers.get("x-tile-cache"), "stale");
    assert.equal(staleRes.headers.get("cache-control"), "no-cache");
  } finally {
    await service.stop();
    store.close();
  }
  assert.equal(closed, true, "TripService.onStop() must invoke tileCache.close()");
});

/* ---------------- config OSM policy & canonical path defaults -------------- */

test("resolveConfig enforces OSM prefetch policy, 5 s flush interval, and RENAULT_MMI_DATA_DIR", () => {
  const defaultCfg = resolveConfig({ RENAULT_MMI_DATA_DIR: "/tmp/mmi-test-data" });
  assert.equal(defaultCfg.dbPath, "/tmp/mmi-test-data/trips.db");
  assert.equal(defaultCfg.tileCacheDir, "/tmp/mmi-test-data/tile-cache");
  assert.equal(defaultCfg.flushIntervalMs, 5000);
  assert.equal(defaultCfg.tileUpstreamUrl, DEFAULT_TILE_UPSTREAM_URL);
  assert.equal(
    defaultCfg.tilePrefetchEnabled,
    false,
    "auto-prefetch must default off for public tile.openstreetmap.org",
  );

  const optInCfg = resolveConfig({ TRIP_TILE_PREFETCH: "1" });
  assert.equal(optInCfg.tilePrefetchEnabled, true);

  const customUrlCfg = resolveConfig({
    TRIP_MAP_TILE_URL: "https://tiles.example.test/{z}/{x}/{y}.png",
  });
  assert.equal(customUrlCfg.tilePrefetchEnabled, true);
});
