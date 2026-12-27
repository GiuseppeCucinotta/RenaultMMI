import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildTileUrl,
  planWebMercatorRoute,
  tilesForRadius,
  type MapViewportBox,
} from "@shared/map-tiles";
import { buildRouteHeatmap } from "@/lib/trip-view";
import type { TripCoordinate, TripStage } from "@/types/trip";

const VIEWPORT: MapViewportBox = { width: 760, height: 300, padding: 24 };

function sampleRoute(count: number, startLat = 44.6471, startLon = 10.9252): TripCoordinate[] {
  return Array.from({ length: count }, (_, i) => ({
    timestamp: 1_750_000_000_000 + i * 10_000,
    lat: startLat + i * 0.0025,
    lon: startLon + i * 0.0032,
    speedKmh: 40 + (i % 5) * 15,
    consumptionLPer100km: 5.5 + (i % 4) * 0.6,
  }));
}

test("planWebMercatorRoute fits points inside viewport, preserves north-up, and covers the viewport with tiles", () => {
  const coords = sampleRoute(18);
  const plan = planWebMercatorRoute(coords, VIEWPORT);
  assert.ok(plan);

  // Every route point sits inside the padded viewport.
  for (const pt of plan.projected.points) {
    assert.ok(
      pt.x >= VIEWPORT.padding - 0.5 && pt.x <= VIEWPORT.width - VIEWPORT.padding + 0.5,
      `x out of bounds: ${pt.x}`,
    );
    assert.ok(
      pt.y >= VIEWPORT.padding - 0.5 && pt.y <= VIEWPORT.height - VIEWPORT.padding + 0.5,
      `y out of bounds: ${pt.y}`,
    );
  }

  // North is up and east is right.
  assert.ok(plan.projected.end.y < plan.projected.start.y);
  assert.ok(plan.projected.end.x > plan.projected.start.x);
  assert.ok(plan.projected.metersPerUnit > 0 && Number.isFinite(plan.projected.metersPerUnit));

  // Tiles cover the full viewport edge-to-edge without gaps.
  assert.ok(plan.tiles.length > 0);
  const minLeft = Math.min(...plan.tiles.map((t) => t.left));
  const maxRight = Math.max(...plan.tiles.map((t) => t.left + t.size));
  const minTop = Math.min(...plan.tiles.map((t) => t.top));
  const maxBottom = Math.max(...plan.tiles.map((t) => t.top + t.size));
  assert.ok(minLeft <= 0, `left gap: ${minLeft}`);
  assert.ok(maxRight >= VIEWPORT.width, `right gap: ${maxRight}`);
  assert.ok(minTop <= 0, `top gap: ${minTop}`);
  assert.ok(maxBottom >= VIEWPORT.height, `bottom gap: ${maxBottom}`);

  // All tile coordinates are valid for the chosen integer zoom.
  const maxIdx = Math.pow(2, plan.zoom) - 1;
  for (const tile of plan.tiles) {
    assert.equal(tile.z, plan.zoom);
    assert.ok(tile.x >= 0 && tile.x <= maxIdx);
    assert.ok(tile.y >= 0 && tile.y <= maxIdx);
  }
});

test("planWebMercatorRoute handles empty and single-point routes without NaN", () => {
  assert.equal(planWebMercatorRoute([], VIEWPORT), null);

  const single = planWebMercatorRoute(sampleRoute(1), VIEWPORT);
  assert.ok(single);
  assert.ok(Number.isFinite(single.projected.start.x));
  assert.ok(Number.isFinite(single.projected.start.y));
  assert.ok(Number.isFinite(single.projected.metersPerUnit));
  assert.ok(single.tiles.length > 0);
});

test("fitPoints auto-fits to a selected stage while remaining compatible with buildRouteHeatmap", () => {
  const leg1 = sampleRoute(10, 44.6471, 10.9252);
  const leg2 = sampleRoute(10, 44.75, 11.15).map((pt, idx) => ({
    ...pt,
    timestamp: leg1[leg1.length - 1].timestamp + 3_600_000 + idx * 10_000,
  }));
  const all = [...leg1, ...leg2];
  const stages: TripStage[] = [
    {
      id: 1,
      tripId: 1,
      stageNumber: 1,
      startTime: leg1[0].timestamp,
      endTime: leg1[leg1.length - 1].timestamp,
      startLat: leg1[0].lat,
      startLon: leg1[0].lon,
      endLat: leg1[leg1.length - 1].lat,
      endLon: leg1[leg1.length - 1].lon,
      distanceKm: 5,
      fuelLiters: 0.3,
      avgConsumptionLPer100km: 6,
      idleSeconds: 0,
      movingSeconds: 100,
      maxSpeedKmh: 90,
      avgSpeedKmh: 50,
      startOdometerKm: 1000,
      endOdometerKm: 1005,
      status: "completed",
      pointCount: leg1.length,
    },
    {
      id: 2,
      tripId: 1,
      stageNumber: 2,
      startTime: leg2[0].timestamp,
      endTime: leg2[leg2.length - 1].timestamp,
      startLat: leg2[0].lat,
      startLon: leg2[0].lon,
      endLat: leg2[leg2.length - 1].lat,
      endLon: leg2[leg2.length - 1].lon,
      distanceKm: 5,
      fuelLiters: 0.3,
      avgConsumptionLPer100km: 6,
      idleSeconds: 0,
      movingSeconds: 100,
      maxSpeedKmh: 90,
      avgSpeedKmh: 50,
      startOdometerKm: 1005,
      endOdometerKm: 1010,
      status: "completed",
      pointCount: leg2.length,
    },
  ];

  const fullPlan = planWebMercatorRoute(all, VIEWPORT);
  const leg1Plan = planWebMercatorRoute(all, VIEWPORT, { fitPoints: leg1 });
  assert.ok(fullPlan && leg1Plan);
  assert.ok(
    leg1Plan.exactZoom > fullPlan.exactZoom,
    "fitting to a single stage zooms in closer than the full road trip",
  );
  assert.equal(leg1Plan.projected.points.length, all.length);

  const heatmap = buildRouteHeatmap(leg1Plan.projected, all, "speed", stages, 1);
  assert.equal(heatmap.hasSpeedData, true);
  assert.equal(heatmap.segments.length, all.length - 1);
  assert.equal(heatmap.stageMarkers.length, 1);
});

test("tilesForRadius generates deduplicated valid tiles and buildTileUrl substitutes tokens", () => {
  const tiles = tilesForRadius(44.6471, 10.9252, 10, [10, 11, 12]);
  assert.ok(tiles.length > 0);
  const keys = new Set(tiles.map((t) => `${t.z}/${t.x}/${t.y}`));
  assert.equal(keys.size, tiles.length);

  const url = buildTileUrl("http://127.0.0.1:4500/api/map/tiles/{z}/{x}/{y}", {
    z: 14,
    x: 8689,
    y: 5893,
  });
  assert.equal(url, "http://127.0.0.1:4500/api/map/tiles/14/8689/5893");
});
