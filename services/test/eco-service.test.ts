import assert from "node:assert/strict";
import { test } from "node:test";

import type {
  EcoLiveResponse,
  EcoOverviewReport,
  EcoSessionReport,
  EcoTripReport,
} from "../shared/eco-types.js";
import type { CurrentTripSummaryResponse, TripDetail, TripListBody } from "../shared/trip-types.js";
import { resolveConfig } from "../trip-service/config.js";
import { StaticSettingsProvider } from "../trip-service/ports.js";
import { TripService } from "../trip-service/service.js";
import { TripStore } from "../trip-service/store/store.js";
import { apiGet, apiPost } from "./support.js";

async function withEcoTripService(
  run: (baseUrl: string, service: TripService) => Promise<void>,
): Promise<void> {
  const store = new TripStore(":memory:");
  const config = {
    ...resolveConfig({}),
    port: 0,
    dbPath: ":memory:",
    devMode: true,
    simulate: false,
  };
  const service = new TripService(config, {
    store,
    preferences: new StaticSettingsProvider(),
    tileCache: null,
    tilePrefetcher: null,
    installProcessHandlers: false,
  });
  await service.start();
  try {
    await run(`http://127.0.0.1:${service.port}`, service);
  } finally {
    await service.stop();
    store.close();
  }
}

test("EcoTrainer² routes serve session, overview, trip reports, and enrich current-summary & trip lists", async () => {
  await withEcoTripService(async (baseUrl) => {
    // Empty initial state
    const emptySession = await apiGet<EcoSessionReport>(`${baseUrl}/api/eco/session`);
    assert.equal(emptySession.status, 200);
    assert.equal(emptySession.body.hasData, false);
    assert.equal(emptySession.body.scores.overall, null);

    // Seed two realistic trips via dev simulation (which drives both TripEngine and EcoTracker)
    const now = Date.now();
    const seed1 = await apiPost(`${baseUrl}/api/dev/simulation`, {
      action: "seed",
      scenario: "urban",
      startedAt: now - 3 * 3_600_000,
    });
    assert.equal(seed1.status, 200);

    const seed2 = await apiPost(`${baseUrl}/api/dev/simulation`, {
      action: "seed",
      scenario: "highway",
      startedAt: now - 2 * 3_600_000,
    });
    assert.equal(seed2.status, 200);

    // Session report now has data from the latest completed stage with CAN channels
    const session = await apiGet<EcoSessionReport>(`${baseUrl}/api/eco/session`);
    assert.equal(session.status, 200);
    assert.equal(session.body.hasData, true);
    assert.ok(session.body.scores.overall !== null);
    assert.ok(session.body.stats.cutoffDistanceKm > 0);
    assert.ok(session.body.timeline.length > 0);
    assert.ok(session.body.timeline.some((pt) => typeof pt.throttlePct === "number"));
    assert.ok(session.body.timeline.some((pt) => typeof pt.rpm === "number"));
    assert.ok(session.body.timeline.some((pt) => typeof pt.instantLPer100km === "number"));

    // Lightweight live endpoint
    const live = await apiGet<EcoLiveResponse>(`${baseUrl}/api/eco/live`);
    assert.equal(live.status, 200);
    assert.ok(live.body.scores.overall !== null);

    // Overview endpoint includes enriched trend points (pillars + consumption + cut-off %)
    const overview = await apiGet<EcoOverviewReport>(`${baseUrl}/api/eco/overview?preset=30d`);
    assert.equal(overview.status, 200);
    assert.equal(overview.body.hasData, true);
    assert.ok(overview.body.recentTrips.length >= 2);
    assert.ok(overview.body.trend.length >= 2);
    assert.ok(typeof overview.body.trend[0].cutoffPct === "number");
    assert.ok(overview.body.trend[0].acceleration !== null);

    // Trip list & detail are enriched with ecoScore / ecoGrade
    const trips = await apiGet<TripListBody>(`${baseUrl}/api/trips?limit=10`);
    assert.equal(trips.status, 200);
    assert.ok(trips.body.trips.length >= 2);
    const firstTrip = trips.body.trips[0];
    assert.ok(typeof firstTrip.ecoScore === "number");
    assert.ok(firstTrip.ecoGrade && firstTrip.ecoGrade !== "insufficient");

    const detail = await apiGet<TripDetail>(`${baseUrl}/api/trips/${firstTrip.id}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.ecoScore, firstTrip.ecoScore);

    // Per-trip EcoTrainer² report includes combined CAN timeline
    const tripEco = await apiGet<EcoTripReport>(`${baseUrl}/api/eco/trips/${firstTrip.id}`);
    assert.equal(tripEco.status, 200);
    assert.equal(tripEco.body.tripId, firstTrip.id);
    assert.equal(tripEco.body.scores.overall, firstTrip.ecoScore);
    assert.ok(tripEco.body.stages.length >= 1);
    assert.ok(tripEco.body.timeline.length > 0);

    // Current-summary (used by GoodbyeScreen) includes ecoScore when trip ended recently
    const recentSeed = await apiPost(`${baseUrl}/api/dev/simulation`, {
      action: "seed",
      scenario: "urban",
      startedAt: Date.now() - 25 * 60_000,
    });
    assert.equal(recentSeed.status, 200);
    const currentSummary = await apiGet<CurrentTripSummaryResponse>(
      `${baseUrl}/api/trips/current-summary`,
    );
    assert.equal(currentSummary.status, 200);
    assert.ok(currentSummary.body.summary !== null);
    assert.ok(typeof currentSummary.body.summary?.ecoScore === "number");
    assert.ok(currentSummary.body.summary?.ecoGrade !== null);
  });
});

test("merging and splitting trips automatically preserves and re-aggregates eco scores", async () => {
  await withEcoTripService(async (baseUrl) => {
    const base = Date.now() - 10 * 3_600_000;
    await apiPost(`${baseUrl}/api/dev/simulation`, {
      action: "seed",
      scenario: "urban",
      startedAt: base,
    });
    await apiPost(`${baseUrl}/api/dev/simulation`, {
      action: "seed",
      scenario: "urban",
      startedAt: base + 2 * 3_600_000,
    });

    const list = await apiGet<TripListBody>(`${baseUrl}/api/trips?limit=10`);
    assert.equal(list.body.trips.length, 2);
    const [later, earlier] = list.body.trips;

    // Merge adjacent trips
    const merged = await apiPost<TripDetail>(`${baseUrl}/api/trips/merge`, {
      tripIds: [earlier.id, later.id],
    });
    assert.equal(merged.status, 200);
    assert.equal(merged.body.stages.length, 2);

    const mergedEco = await apiGet<EcoTripReport>(`${baseUrl}/api/eco/trips/${merged.body.id}`);
    assert.equal(mergedEco.status, 200);
    assert.equal(mergedEco.body.legs, 2);
    assert.equal(mergedEco.body.stages.length, 2);
    assert.ok(mergedEco.body.scores.overall !== null);

    // Split back at stage 2
    const secondStageId = merged.body.stages[1].id;
    const split = await apiPost<{ trip: TripDetail; trips: TripListBody }>(
      `${baseUrl}/api/trips/${merged.body.id}/split`,
      { stageId: secondStageId },
    );
    assert.equal(split.status, 200);
    assert.equal(split.body.trips.trips.length, 2);

    for (const t of split.body.trips.trips) {
      const eco = await apiGet<EcoTripReport>(`${baseUrl}/api/eco/trips/${t.id}`);
      assert.equal(eco.status, 200);
      assert.equal(eco.body.stages.length, 1);
      assert.ok(eco.body.scores.overall !== null);
    }
  });
});

test("eco routes validate bad ids and unknown sub-resources", async () => {
  await withEcoTripService(async (baseUrl) => {
    const badId = await apiGet(`${baseUrl}/api/eco/trips/abc`);
    assert.equal(badId.status, 400);

    const missing = await apiGet(`${baseUrl}/api/eco/trips/9999`);
    assert.equal(missing.status, 404);

    const badPreset = await apiGet(`${baseUrl}/api/eco/overview?preset=bogus`);
    assert.equal(badPreset.status, 400);

    const unknown = await apiGet(`${baseUrl}/api/eco/nope`);
    assert.equal(unknown.status, 404);
  });
});
