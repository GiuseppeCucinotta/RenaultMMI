import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DEFAULT_MAX_RADIUS_TILES,
  DEFAULT_SINGLE_POINT_ZOOM,
  buildTileUrl,
  planWebMercatorRoute,
  tilesForRadius,
  type MapViewportBox,
} from "@shared/map-tiles";
import { buildRouteHeatmap } from "@/lib/trip-view";
import type { TripCoordinate, TripStage } from "@/types/trip";

const VIEWPORT: MapViewportBox = { width: 880, height: 245, padding: 18 };

function sampleRoute(count: number, startLat = 44.6471, startLon = 10.9252): TripCoordinate[] {
  return Array.from({ length: count }, (_, i) => ({
    timestamp: 1_750_000_000_000 + i * 10_000,
    lat: startLat + i * 0.0025,
    lon: startLon + i * 0.0032,
    speedKmh: 40 + (i % 5) * 15,
    consumptionLPer100km: 5.5 + (i % 4) * 0.6,
  }));
}

test("planWebMercatorRoute fits points inside viewport, rounds zoom, preserves north-up, and covers viewport with tiles", () => {
  const coords = sampleRoute(18);
  const plan = planWebMercatorRoute(coords, VIEWPORT);
  assert.ok(plan);

  // Tile zoom uses Math.round(exactZoom) rather than Math.ceil(exactZoom).
  assert.equal(plan.zoom, Math.round(plan.exactZoom));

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

test("planWebMercatorRoute rounds down when exactZoom fractional part is < 0.5 to avoid 4x tile explosions", () => {
  // Choose a route span whose exactZoom lands slightly above an integer (~12.28).
  const route = [
    { lat: 44.60, lon: 10.90 },
    { lat: 44.642, lon: 10.95 },
  ];
  const plan = planWebMercatorRoute(route, { width: 880, height: 245, padding: 18 });
  assert.ok(plan);
  const frac = plan.exactZoom - Math.floor(plan.exactZoom);
  assert.ok(frac > 0 && frac < 0.5, `expected fractional zoom in (0, 0.5), got ${plan.exactZoom}`);
  assert.equal(plan.zoom, Math.floor(plan.exactZoom));
});

test("planWebMercatorRoute filters NaN/non-finite coordinates and returns null when fewer than 2 valid points remain", () => {
  assert.equal(planWebMercatorRoute([], VIEWPORT), null);
  assert.equal(planWebMercatorRoute(sampleRoute(1), VIEWPORT), null);
  assert.equal(
    planWebMercatorRoute(
      [
        { lat: 44.6471, lon: 10.9252 },
        { lat: Number.NaN, lon: 10.93 },
        { lat: 44.65, lon: Number.POSITIVE_INFINITY },
      ],
      VIEWPORT,
    ),
    null,
  );

  // Mixed valid + invalid coordinates: invalid entries are dropped cleanly without polluting bounds.
  const cleaned = planWebMercatorRoute(
    [
      { lat: Number.NaN, lon: Number.NaN },
      { lat: 44.6471, lon: 10.9252 },
      { lat: Number.NEGATIVE_INFINITY, lon: 10.93 },
      { lat: 44.6521, lon: 10.9322 },
    ],
    VIEWPORT,
  );
  assert.ok(cleaned);
  assert.equal(cleaned.projected.points.length, 2);
  assert.ok(Number.isFinite(cleaned.projected.start.x));
  assert.ok(Number.isFinite(cleaned.projected.start.y));
  assert.ok(Number.isFinite(cleaned.projected.end.x));
  assert.ok(Number.isFinite(cleaned.projected.end.y));
  assert.ok(Number.isFinite(cleaned.centerLat));
  assert.ok(Number.isFinite(cleaned.centerLon));
  assert.ok(cleaned.tiles.length > 0);

  // Two identical valid coordinates still project cleanly at defaultZoom without NaN.
  const stationary = planWebMercatorRoute(
    [
      { lat: 44.6471, lon: 10.9252 },
      { lat: 44.6471, lon: 10.9252 },
    ],
    VIEWPORT,
  );
  assert.ok(stationary);
  assert.equal(stationary.zoom, DEFAULT_SINGLE_POINT_ZOOM);
  assert.ok(Number.isFinite(stationary.projected.metersPerUnit));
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

test("tilesForRadius enforces maxTiles safety cap and buildTileUrl expands {s} deterministically", () => {
  const tiles = tilesForRadius(44.6471, 10.9252, 10, [10, 11, 12]);
  assert.ok(tiles.length > 0);
  const keys = new Set(tiles.map((t) => `${t.z}/${t.x}/${t.y}`));
  assert.equal(keys.size, tiles.length);

  // Huge radius at high zoom must be bounded by default maxTiles cap without OOM
  const cappedDefault = tilesForRadius(44.6471, 10.9252, 5000, [14]);
  assert.equal(cappedDefault.length, DEFAULT_MAX_RADIUS_TILES);

  // Explicit small cap is respected
  const cappedSmall = tilesForRadius(44.6471, 10.9252, 5000, [12, 13, 14], 25);
  assert.equal(cappedSmall.length, 25);

  // {s} deterministic subdomain selection based on (x + y) % 3
  assert.equal(
    buildTileUrl("https://{s}.tiles.example.test/{z}/{x}/{y}.png", { z: 14, x: 3, y: 0 }),
    "https://a.tiles.example.test/14/3/0.png",
  );
  assert.equal(
    buildTileUrl("https://{s}.tiles.example.test/{z}/{x}/{y}.png", { z: 14, x: 3, y: 1 }),
    "https://b.tiles.example.test/14/3/1.png",
  );
  assert.equal(
    buildTileUrl("https://{s}.tiles.example.test/{z}/{x}/{y}.png", { z: 14, x: 3, y: 2 }),
    "https://c.tiles.example.test/14/3/2.png",
  );

  // Templates without {s} still substitute {z}/{x}/{y} cleanly
  const url = buildTileUrl("http://127.0.0.1:4500/api/map/tiles/{z}/{x}/{y}", {
    z: 14,
    x: 8689,
    y: 5893,
  });
  assert.equal(url, "http://127.0.0.1:4500/api/map/tiles/14/8689/5893");
});
