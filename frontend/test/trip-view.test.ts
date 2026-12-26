import assert from "node:assert/strict";
import { test } from "node:test";

import {
  arrowDirection,
  bucketConsumption,
  buildRouteHeatmap,
  buildRouteProfileSeries,
  buildTripChartModel,
  estimateLiveTank,
  formatDateTime,
  formatDay,
  formatDelta,
  formatDeltaPercent,
  formatDistanceKm,
  formatDuration,
  formatLiters,
  formatMoney,
  formatRange,
  formatScaleBar,
  formatSeconds,
  isCurrencyUnit,
  isTripDataLoading,
  movingRatioPct,
  niceScaleBarMeters,
  pointIndexAtRatio,
  projectRoute,
  splitMetricDisplay,
  stepFuelLiters,
  stepFuelPrice,
  trendTone,
} from "@/lib/trip-view";
import type { TripCoordinate, TripMetric, TripSeries } from "@/types/trip";

/**
 * The renderer's own decisions.
 *
 * Everything the two trip apps *compute* lives in the service, so what is left
 * here is presentation: how a delta is worded, how long a drive reads, and where
 * a stored coordinate lands inside the map box. Those are exactly the things a
 * component would get subtly wrong and no service test would catch.
 */

function metric(overrides: Partial<TripMetric> = {}): TripMetric {
  return {
    value: 10,
    unit: "l",
    formatted: "10 l",
    trend: { delta: 2, direction: "up", comparable: true, previousValue: 8 },
    ...overrides,
  };
}

test("trip data stays hidden until service readiness settles, while mock mode is ready", () => {
  assert.equal(isTripDataLoading("loading", false), true);
  assert.equal(isTripDataLoading("service", true), true);
  assert.equal(isTripDataLoading("service", false), false);
  assert.equal(isTripDataLoading("mock", false), false);
});

/* --------------------------------- deltas --------------------------------- */

test("a positive delta is signed and carries the metric's unit", () => {
  assert.equal(formatDelta(metric()), "+2.00 l");
});

test("a negative delta is signed without a double negative", () => {
  const negative = metric({
    trend: { delta: -1.5, direction: "down", comparable: true, previousValue: 11.5 },
  });
  assert.equal(formatDelta(negative), "-1.50 l");
});

test("a distance delta keeps one decimal, matching the card's own precision", () => {
  const distance = metric({
    unit: "km",
    trend: { delta: 154, direction: "up", comparable: true, previousValue: 180 },
  });
  assert.equal(formatDelta(distance), "+154.0 km");
});

test("a non-comparable trend has no delta to word", () => {
  const incomparable = metric({
    trend: { delta: null, direction: "neutral", comparable: false, previousValue: null },
  });
  assert.equal(formatDelta(incomparable), null);
});

test("money is formatted as currency, not as a bare number", () => {
  const spent = metric({
    unit: "EUR",
    trend: { delta: 2, direction: "up", comparable: true, previousValue: 13.54 },
  });
  const formatted = formatDelta(spent);
  assert.ok(formatted);
  assert.match(formatted, /^\+/);
  // ICU decides the symbol placement per locale; assert on the number only.
  assert.match(formatted, /2[.,]00/);
});

test("currency units are distinguished from metric units", () => {
  assert.equal(isCurrencyUnit("EUR"), true);
  assert.equal(isCurrencyUnit("USD"), true);
  assert.equal(isCurrencyUnit("km"), false);
  assert.equal(isCurrencyUnit("l_per_100km"), false);
  assert.equal(isCurrencyUnit("eur"), false);
});

test("only a comparable, non-neutral trend draws an arrow", () => {
  assert.equal(arrowDirection({ delta: 2, direction: "up", comparable: true, previousValue: 1 }), "up");
  assert.equal(
    arrowDirection({ delta: -2, direction: "down", comparable: true, previousValue: 1 }),
    "down",
  );
  assert.equal(
    arrowDirection({ delta: null, direction: "neutral", comparable: false, previousValue: null }),
    "none",
    "no comparison period means no arrow to draw",
  );
  assert.equal(
    arrowDirection({ delta: 0, direction: "neutral", comparable: true, previousValue: 3 }),
    "none",
    "an unchanged period is not a direction",
  );
});

/* ---------------------------------- dates --------------------------------- */

test("a day renders day-first, as the design reference does", () => {
  const timestamp = new Date(2024, 8, 5, 14, 30).getTime();
  assert.equal(formatDay(timestamp), "05/09/2024");
});

test("a range joins two days with a hyphen", () => {
  const from = new Date(2024, 0, 1, 0, 0).getTime();
  const to = new Date(2024, 8, 30, 23, 59).getTime();
  assert.equal(formatRange(from, to), "01/01/2024 - 30/09/2024");
});

test("a list timestamp shows the day and the clock", () => {
  const timestamp = new Date(2024, 8, 5, 9, 5).getTime();
  assert.equal(formatDateTime(timestamp), "05/09 09:05");
});

/* -------------------------------- durations ------------------------------- */

test("a duration reads as hours and minutes, or minutes alone", () => {
  assert.equal(formatSeconds(2 * 3600 + 5 * 60), "2h 05m");
  assert.equal(formatSeconds(45 * 60), "45m");
  assert.equal(formatSeconds(0), "0m");
});

test("an open trip reports its label instead of a growing duration", () => {
  assert.equal(formatDuration(1000, null, "In progress"), "In progress");
  assert.equal(formatDuration(1000, 61_000, "In progress"), "1m");
});

/* --------------------------------- numbers -------------------------------- */

test("distance and litres use the precision the reference shows", () => {
  assert.equal(formatDistanceKm(7.04), "7.0 km");
  assert.equal(formatDistanceKm(339.2), "339 km");
  assert.equal(formatLiters(14.3), "14.30 l");
});

test("money falls back gracefully for an unknown currency code", () => {
  const formatted = formatMoney(15.54, "EUR");
  assert.match(formatted, /15[.,]54/);
  // An invalid ISO code must not throw into render.
  assert.ok(formatMoney(3, "NOPE").length > 0);
});

/* ----------------------------------- map ---------------------------------- */

/** A short north-eastward breadcrumb, in metres of real displacement. */
function route(count: number, stepMeters = 40): TripCoordinate[] {
  return Array.from({ length: count }, (_, index) => ({
    timestamp: index * 1000,
    lat: 44.6471 + (index * stepMeters) / 111_320,
    lon: 10.9252 + (index * stepMeters) / (111_320 * Math.cos((44.6471 * Math.PI) / 180)),
    speedKmh: 50,
    consumptionLPer100km: 6,
  }));
}

const VIEWPORT = { width: 400, height: 300, padding: 10 };

test("a projected route stays inside the viewport", () => {
  const projected = projectRoute(route(20), VIEWPORT);
  assert.ok(projected);
  for (const point of projected.points) {
    assert.ok(point.x >= 10 && point.x <= 390, `x out of bounds: ${point.x}`);
    assert.ok(point.y >= 10 && point.y <= 290, `y out of bounds: ${point.y}`);
  }
});

test("north is up: the northernmost point has the smallest y", () => {
  const projected = projectRoute(route(10), VIEWPORT);
  assert.ok(projected);
  assert.ok(projected.end.y < projected.start.y, "the route heads north-east");
  assert.ok(projected.end.x > projected.start.x, "and east");
});

test("the route keeps its aspect ratio instead of stretching to the box", () => {
  // A perfectly north-south route must render as a vertical line.
  const straightNorth = route(12).map((point) => ({ ...point, lon: 10.9252 }));
  const projected = projectRoute(straightNorth, VIEWPORT);
  assert.ok(projected);
  const xs = projected.points.map((point) => point.x);
  assert.equal(Math.max(...xs) - Math.min(...xs), 0, "a north-south route must not lean");
});

test("an empty route has nothing to draw", () => {
  assert.equal(projectRoute([], VIEWPORT), null);
});

test("a single point projects to a finite coordinate rather than dividing by zero", () => {
  const projected = projectRoute(route(1), VIEWPORT);
  assert.ok(projected);
  assert.ok(Number.isFinite(projected.start.x));
  assert.ok(Number.isFinite(projected.start.y));
  // A degenerate route falls back to the metre span guard; nothing may be NaN.
  assert.ok(Number.isFinite(projected.metersPerUnit));
});

test("the scale bar rounds up so it never overstates the distance", () => {
  // 2.5 m per unit over 120 units is 300 m, so the next round value is 500 m.
  assert.equal(niceScaleBarMeters(2.5), 500);
  assert.equal(niceScaleBarMeters(0.5), 100);
  assert.equal(formatScaleBar(500), "500 m");
  assert.equal(formatScaleBar(2000), "2 km");
});

/* ----------------------- redesign presentation helpers -------------------- */

test("splitMetricDisplay separates hero values and units cleanly", () => {
  assert.deepEqual(splitMetricDisplay("27.43 km/l"), { value: "27.43", unit: "km/l" });
  assert.deepEqual(splitMetricDisplay("68,94 €"), { value: "68,94", unit: "€" });
  assert.deepEqual(splitMetricDisplay("€15.54"), { value: "15.54", unit: "€" });
  assert.deepEqual(splitMetricDisplay("--"), { value: "--", unit: "" });
});

test("trendTone respects metric polarity including l/100km vs km/l inversion", () => {
  const down = { delta: -0.5, direction: "down" as const, comparable: true, previousValue: 6.5 };
  const up = { delta: 0.5, direction: "up" as const, comparable: true, previousValue: 6.5 };

  assert.equal(trendTone("avgConsumption", metric({ unit: "l_per_100km", trend: down })), "positive");
  assert.equal(trendTone("avgConsumption", metric({ unit: "l_per_100km", trend: up })), "negative");
  assert.equal(trendTone("avgConsumption", metric({ unit: "km_per_l", trend: up })), "positive");
  assert.equal(trendTone("avgConsumption", metric({ unit: "km_per_l", trend: down })), "negative");
  assert.equal(trendTone("spent", metric({ unit: "EUR", trend: down })), "positive");
  assert.equal(trendTone("spent", metric({ unit: "EUR", trend: up })), "negative");
  assert.equal(trendTone("distance", metric({ unit: "km", trend: up })), "neutral");
});

test("formatDeltaPercent formats percentage change and omits zero/non-comparable deltas", () => {
  assert.equal(
    formatDeltaPercent(
      metric({ trend: { delta: 2, direction: "up", comparable: true, previousValue: 10 } }),
    ),
    "+20%",
  );
  assert.equal(
    formatDeltaPercent(
      metric({ trend: { delta: -1, direction: "down", comparable: true, previousValue: 10 } }),
    ),
    "-10%",
  );
  assert.equal(
    formatDeltaPercent(
      metric({ trend: { delta: 1, direction: "up", comparable: false, previousValue: 10 } }),
    ),
    null,
  );
});

test("estimateLiveTank derives litres and range from calibrated 50 L Grand Modus tank", () => {
  assert.deepEqual(estimateLiveTank(null, 6), {
    percent: null,
    liters: null,
    estimatedRangeKm: null,
  });
  const half = estimateLiveTank(28, 5, 50);
  assert.equal(half.percent, 50);
  assert.equal(half.liters, 25);
  assert.equal(half.estimatedRangeKm, 500);
});

test("buildTripChartModel builds bars, smooth consumption curve, average line, and axis ticks", () => {
  const series: TripSeries = {
    from: 0,
    to: 3 * 86_400_000,
    granularity: "day",
    empty: false,
    buckets: [
      { start: 0, end: 86_400_000, distanceKm: 50, liters: 3, cost: 5.4 },
      { start: 86_400_000, end: 2 * 86_400_000, distanceKm: 0, liters: 0, cost: 0 },
      { start: 2 * 86_400_000, end: 3 * 86_400_000, distanceKm: 100, liters: 5, cost: 9.0 },
    ],
  };

  assert.equal(bucketConsumption(series.buckets[0], "l_per_100km"), 6);
  assert.equal(bucketConsumption(series.buckets[1], "l_per_100km"), null);

  const model = buildTripChartModel(series, "consumption", "l_per_100km", {
    width: 600,
    height: 200,
    padLeft: 10,
    padRight: 40,
    padTop: 10,
    padBottom: 20,
  });
  assert.ok(model);
  assert.equal(model.bars.length, 3);
  assert.equal(model.lineDots.length, 2);
  assert.ok(model.linePath.startsWith("M "));
  assert.ok(model.areaPath.endsWith("Z"));
  assert.equal(model.averageValue, 5.5);
  assert.equal(model.yTicks.length, 3);
  assert.ok(model.xTicks.length >= 2);
});

test("buildRouteHeatmap & buildRouteProfileSeries colorize speed/consumption and map scrub ratios", () => {
  const coords: TripCoordinate[] = [
    { timestamp: 1000, lat: 44.64, lon: 10.92, speedKmh: 30, consumptionLPer100km: 8 },
    { timestamp: 2000, lat: 44.65, lon: 10.93, speedKmh: 70, consumptionLPer100km: 5 },
    { timestamp: 3000, lat: 44.66, lon: 10.94, speedKmh: 110, consumptionLPer100km: 6.5 },
  ];
  const projected = projectRoute(coords, VIEWPORT);
  assert.ok(projected);

  const speedHeat = buildRouteHeatmap(projected, coords, "speed");
  assert.equal(speedHeat.hasSpeedData, true);
  assert.equal(speedHeat.segments.length, 2);
  assert.equal(speedHeat.minValue, 30);
  assert.equal(speedHeat.maxValue, 110);
  assert.notEqual(speedHeat.segments[0].color, speedHeat.segments[1].color);

  const profile = buildRouteProfileSeries(coords, "speed");
  assert.equal(profile.hasData, true);
  assert.deepEqual(profile.values, [30, 70, 110]);
  assert.equal(pointIndexAtRatio(3, 0), 0);
  assert.equal(pointIndexAtRatio(3, 0.5), 1);
  assert.equal(pointIndexAtRatio(3, 1), 2);
});

test("movingRatioPct and fuel steppers clamp safely", () => {
  assert.equal(movingRatioPct(0, 0), null);
  assert.equal(movingRatioPct(900, 100), 90);
  assert.equal(stepFuelPrice(1.8, 1), 1.81);
  assert.equal(stepFuelPrice(0.1, -1), 0.1);
  assert.equal(stepFuelLiters(35, 1), 36);
  assert.equal(stepFuelLiters(1, -1), 1);
});
