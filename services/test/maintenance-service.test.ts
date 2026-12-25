/**
 * Maintenance over HTTP, on a real trip service with an in-memory database and a pinned clock:
 * the list the Car app shows, every change to it, the odometer's two ways in, and the summary the
 * service state carries.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createSilentLogger } from "../shared/logger.js";
import type { MaintenanceList } from "../trip-service/maintenance/model.js";
import { ManualTelemetrySource, StaticSettingsProvider } from "../trip-service/ports.js";
import { TripService } from "../trip-service/service.js";
import { SCHEMA_VERSION } from "../trip-service/store/schema.js";
import { TripStore } from "../trip-service/store/store.js";
import type { TripConfig } from "../trip-service/config.js";
import { DEFAULT_PREFERENCES, type TripState, type VehicleSample } from "../trip-service/types.js";
import { apiGet, apiPost } from "./support.js";

interface Harness {
  baseUrl: string;
  source: ManualTelemetrySource;
  /** Moves the pinned clock to noon of a day. */
  setToday(date: string): void;
}

const CONFIG: TripConfig = {
  port: 0, dbPath: ":memory:", simulate: false, devMode: false, defaultFuelPrice: 1.85, currency: "EUR",
  movementEpsilonKmh: 2, maxOdometerJumpKm: 500, refuelDeltaLiters: 2, flushIntervalMs: 1000,
};

const noon = (date: string) => new Date(`${date}T12:00:00`);

async function withService(run: (harness: Harness) => Promise<void>, dbPath = ":memory:"): Promise<void> {
  const store = new TripStore(dbPath);
  const source = new ManualTelemetrySource();
  let now = noon("2026-12-11");
  const service = new TripService({ ...CONFIG, dbPath }, {
    store,
    preferences: new StaticSettingsProvider(DEFAULT_PREFERENCES),
    telemetry: source,
    location: null,
    installProcessHandlers: false,
    logger: createSilentLogger(),
    now: () => now,
  });
  await service.start();
  try {
    await run({ baseUrl: `http://127.0.0.1:${service.port}`, source, setToday: (date) => { now = noon(date); } });
  } finally {
    await service.stop();
    store.close();
  }
}

const list = async (h: Harness) => (await apiGet<MaintenanceList>(`${h.baseUrl}/api/maintenance`)).body;
const change = (h: Harness, body: unknown) => apiPost<MaintenanceList & { error?: string }>(`${h.baseUrl}/api/maintenance`, body);
const state = async (h: Harness) => (await apiGet<TripState>(`${h.baseUrl}/api/state`)).body.maintenance;

test("a new database has an empty list, no odometer, and every kind to choose from", async () => {
  await withService(async (h) => {
    const body = await list(h);
    assert.deepEqual([body.items, body.odometerKm, body.today], [[], null, "2026-12-11"]);
    assert.equal(body.available.length, 8);
    assert.deepEqual(await state(h), { revision: 0, overdue: 0, soon: 0, odometerKm: null });
  });
});

test("adding a kind gives it a deadline from today and the odometer; adding it twice is refused", async () => {
  await withService(async (h) => {
    assert.equal((await apiPost<MaintenanceList>(`${h.baseUrl}/api/odometer`, { km: 84_000 })).body.odometerKm, 84_000);
    const added = await change(h, { action: "add", kind: "service" });
    assert.equal(added.status, 200);
    const [service] = added.body.items;
    assert.deepEqual(
      [service.kind, service.dueDate, service.dueKm, service.daysLeft, service.kmLeft, service.status],
      ["service", "2027-12-11", 99_000, 365, 15_000, "ok"],
    );
    assert.ok(!added.body.available.includes("service"));
    assert.equal((await change(h, { action: "add", kind: "service" })).status, 409);
    assert.equal((await change(h, { action: "add", kind: "flux_capacitor" })).status, 400);
    assert.equal((await list(h)).items.length, 1);
  });
});

test("an item is edited field by field, and what cannot be stored is a 400 that changes nothing", async () => {
  await withService(async (h) => {
    const { id } = (await change(h, { action: "add", kind: "road_tax" })).body.items[0];
    const edited = await change(h, { action: "update", id, dueDate: "2027-01-31" });
    assert.deepEqual([edited.body.items[0].dueDate, edited.body.items[0].repeatMonths], ["2027-01-31", 12]);
    const cleared = await change(h, { action: "update", id, repeatMonths: null, dueKm: 90_000 });
    assert.deepEqual([cleared.body.items[0].repeatMonths, cleared.body.items[0].dueKm, cleared.body.items[0].dueDate], [null, 90_000, "2027-01-31"]);

    const refused = await change(h, { action: "update", id, dueDate: "31/01/2027" });
    assert.equal(refused.status, 400);
    assert.match(String(refused.body.error), /dueDate/);
    assert.equal((await list(h)).items[0].dueDate, "2027-01-31");

    assert.equal((await change(h, { action: "update", id: 999, dueKm: 1 })).status, 404);
    assert.equal((await change(h, { action: "update", id: "one" })).status, 400);
    assert.equal((await change(h, { action: "polish", id })).status, 400);
    assert.equal((await change(h, { action: "update", id, dueDate: null })).status, 200);
  });
});

test("time passing and kilometres driven make an item soon, then late, and the state says how many", async () => {
  await withService(async (h) => {
    await apiPost(`${h.baseUrl}/api/odometer`, { km: 84_000 });
    await change(h, { action: "add", kind: "service" });        // due 2027-12-11 or at 99 000 km
    await change(h, { action: "add", kind: "insurance" });      // due 2027-12-11
    const { id } = (await list(h)).items.find((entry) => entry.kind === "insurance")!;
    await change(h, { action: "update", id, dueDate: "2027-01-05" });
    assert.deepEqual((await list(h)).summary, { overdue: 0, soon: 1 });

    h.setToday("2027-01-06");
    assert.deepEqual((await list(h)).items.map((entry) => [entry.kind, entry.status, entry.daysLeft]), [
      ["insurance", "overdue", -1], ["service", "ok", 339],
    ]);
    await apiPost(`${h.baseUrl}/api/odometer`, { km: 99_400 });
    const late = await state(h);
    assert.deepEqual([late.overdue, late.soon, late.odometerKm], [2, 0, 99_400]);
  });
});

test("done: a service starts again from today's reading, a deadline keeps its day", async () => {
  await withService(async (h) => {
    await apiPost(`${h.baseUrl}/api/odometer`, { km: 84_000 });
    await change(h, { action: "add", kind: "service" });
    await change(h, { action: "add", kind: "road_tax" });
    const ids = Object.fromEntries((await list(h)).items.map((entry) => [entry.kind, entry.id]));
    await change(h, { action: "update", id: ids.road_tax, dueDate: "2027-01-31" });

    h.setToday("2027-02-10");
    await apiPost(`${h.baseUrl}/api/odometer`, { km: 86_500 });
    const afterTax = (await change(h, { action: "done", id: ids.road_tax })).body;
    const tax = afterTax.items.find((entry) => entry.kind === "road_tax")!;
    assert.deepEqual([tax.dueDate, tax.lastDoneDate, tax.status], ["2028-01-31", "2027-02-10", "ok"]);

    const service = (await change(h, { action: "done", id: ids.service })).body.items.find((entry) => entry.kind === "service")!;
    assert.deepEqual([service.dueDate, service.dueKm, service.lastDoneKm], ["2028-02-10", 101_500, 86_500]);
  });
});

test("removing an item puts its kind back among those to choose from", async () => {
  await withService(async (h) => {
    const { id } = (await change(h, { action: "add", kind: "battery" })).body.items[0];
    const after = await change(h, { action: "remove", id });
    assert.deepEqual([after.status, after.body.items], [200, []]);
    assert.ok(after.body.available.includes("battery"));
    assert.equal((await change(h, { action: "remove", id })).status, 404);
  });
});

test("the odometer: set by hand, replaced by the car's own reading, refused when absurd", async () => {
  await withService(async (h) => {
    const url = `${h.baseUrl}/api/odometer`;
    assert.equal((await apiGet<{ km: number | null }>(url)).body.km, null);
    assert.equal((await apiPost(url, { km: -3 })).status, 400);
    assert.equal((await apiPost(url, { km: "far" })).status, 400);
    assert.equal((await apiPost(url, {})).status, 400);
    await apiPost(url, { km: 84_000 });
    const before = (await state(h)).revision;

    const sample = (odometerKm: number | null): VehicleSample => ({
      timestamp: Date.now(), odometerKm, speedKmh: 40, fuelLevelLiters: null, fuelFlowLph: null, ignition: true, engineRpm: 2000,
    });
    h.source.emit(sample(84_250.4));
    assert.equal((await apiGet<{ km: number }>(url)).body.km, 84_250.4);
    h.source.emit(sample(84_250.9));                              // under a kilometre on: not written again
    h.source.emit(sample(null));
    assert.equal((await apiGet<{ km: number }>(url)).body.km, 84_250.4);
    assert.equal((await state(h)).revision, before + 1);
  });
});

test("every change moves the revision an open screen watches", async () => {
  await withService(async (h) => {
    const start = (await state(h)).revision;
    const { id } = (await change(h, { action: "add", kind: "coolant" })).body.items[0];
    await change(h, { action: "update", id, dueKm: 120_000 });
    await change(h, { action: "update", id, dueKm: -1 });           // refused: nothing changed
    await change(h, { action: "done", id });
    await change(h, { action: "remove", id });
    assert.equal((await state(h)).revision, start + 4);
  });
});

test("the wrong method or a deeper path is refused", async () => {
  await withService(async (h) => {
    assert.equal((await fetch(`${h.baseUrl}/api/maintenance`, { method: "DELETE" })).status, 405);
    assert.equal((await fetch(`${h.baseUrl}/api/odometer`, { method: "PUT" })).status, 405);
    assert.equal((await fetch(`${h.baseUrl}/api/maintenance/3`)).status, 404);
  });
});

test("items and the odometer are still there after a restart; an older database is migrated in place", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "mmi-maintenance-"));
  const dbPath = path.join(dir, "trips.db");
  try {
    await withService(async (h) => {
      await apiPost(`${h.baseUrl}/api/odometer`, { km: 84_000 });
      await change(h, { action: "add", kind: "timing_belt" });
    }, dbPath);
    await withService(async (h) => {
      const body = await list(h);
      assert.deepEqual([body.odometerKm, body.items.map((entry) => [entry.kind, entry.dueKm])], [84_000, [["timing_belt", 204_000]]]);
    }, dbPath);

    // a database from before maintenance existed: back at version 1, without the two tables
    const old = new TripStore(dbPath);
    old.database.exec("DROP TABLE maintenance_items; DROP TABLE vehicle_odometer; PRAGMA user_version = 1;");
    old.close();
    await withService(async (h) => {
      assert.deepEqual((await list(h)).items, []);
      assert.equal((await change(h, { action: "add", kind: "service" })).status, 200);
    }, dbPath);
    assert.ok(SCHEMA_VERSION >= 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
