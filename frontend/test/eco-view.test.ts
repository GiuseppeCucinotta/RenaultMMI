import assert from "node:assert/strict";
import { test } from "node:test";

import {
  mockEcoOverview,
  mockEcoScoreForTrip,
  mockEcoSession,
  mockEcoTripReport,
} from "@/data/eco.mock";
import { MOCK_TRIPS } from "@/data/trip.mock";
import {
  buildAreaPath,
  buildLinePath,
  formatOffsetTime,
  indexFromPointerX,
  summarizeCanCorrelation,
} from "@/lib/eco-charts";
import {
  ecoToneForGrade,
  ecoToneForScore,
  formatCutoffKm,
  formatEcoDelta,
  formatEcoScore,
  formatImpactMetric,
} from "@/lib/eco-view";
import { formatGoodbyeMetrics } from "@/lib/power/timeline";

test("eco presentation helpers format scores, deltas, cut-off distance and tones", () => {
  assert.equal(formatEcoScore(87.6), "88");
  assert.equal(formatEcoScore(null), "--");
  assert.equal(formatEcoDelta(4), "+4");
  assert.equal(formatEcoDelta(-3), "-3");
  assert.equal(formatEcoDelta(0), "0");
  assert.equal(formatEcoDelta(null), "--");
  assert.equal(formatCutoffKm(11.42), "11,4 km");
  assert.equal(formatCutoffKm(0), "0,0 km");

  assert.equal(
    formatImpactMetric(42, "pct", { events: "eventi", min: "min" }),
    "42%",
  );
  assert.equal(
    formatImpactMetric(5, "count", { events: "eventi", min: "min" }),
    "5 eventi",
  );
  assert.equal(
    formatImpactMetric(12, "min", { events: "eventi", min: "min" }),
    "12 min",
  );

  assert.equal(ecoToneForGrade("excellent").text, "text-emerald-400");
  assert.equal(ecoToneForGrade("poor").text, "text-red-400");
  assert.equal(ecoToneForScore(90).text, "text-emerald-400");
  assert.equal(ecoToneForScore(74).text, "text-teal-300");
  assert.equal(ecoToneForScore(58).text, "text-warm-400");
  assert.equal(ecoToneForScore(32).text, "text-red-400");
});

test("mock EcoTrainer² data aligns with MOCK_TRIPS and produces valid scores, impacts & tips", () => {
  const session = mockEcoSession();
  assert.equal(session.hasData, true);
  assert.ok(session.scores.overall !== null && session.scores.overall >= 0 && session.scores.overall <= 100);
  assert.ok(session.timeline.length >= 10);

  const overview = mockEcoOverview("30d");
  assert.equal(overview.hasData, true);
  assert.ok(overview.recentTrips.length > 0);

  for (const trip of MOCK_TRIPS.slice(0, 4)) {
    const report = mockEcoTripReport(trip.id);
    assert.ok(report !== null);
    assert.equal(report.tripId, trip.id);
    assert.equal(report.stages.length, trip.legs);
    assert.ok(report.scores.overall !== null);

    const summary = mockEcoScoreForTrip(trip.id);
    assert.equal(summary.ecoScore, report.scores.overall);
    assert.ok(report.timeline.length >= 10);
  }
});

test("CAN chart helpers compute line/area paths, scrub indices, and cross-correlations", () => {
  assert.equal(formatOffsetTime(0), "00:00");
  assert.equal(formatOffsetTime(125), "02:05");
  assert.equal(formatOffsetTime(3665), "1:01:05");

  assert.equal(
    buildLinePath([{ x: 0, y: 10 }, null, { x: 20, y: 30 }, { x: 40, y: 20 }]),
    "M 0.0 10.0 M 20.0 30.0 L 40.0 20.0",
  );
  assert.equal(
    buildAreaPath([{ x: 0, y: 10 }, { x: 20, y: 30 }], 100),
    "M 0.0 100.0 L 0.0 10.0 L 20.0 30.0 L 20.0 100.0 Z",
  );

  assert.equal(indexFromPointerX(100, 100, 200, 11), 0);
  assert.equal(indexFromPointerX(200, 100, 200, 11), 5);
  assert.equal(indexFromPointerX(300, 100, 200, 11), 10);

  const session = mockEcoSession();
  const corr = summarizeCanCorrelation(session.timeline);
  assert.ok(corr.loadConsumptionL100 !== null && corr.cruiseConsumptionL100 !== null);
  assert.ok(corr.loadConsumptionL100! > corr.cruiseConsumptionL100!);
  assert.ok(corr.cutoffConsumptionL100 !== null && corr.cutoffConsumptionL100! < 1);
  assert.ok(corr.loadMultiplier !== null && corr.loadMultiplier! > 1.5);
  assert.ok(corr.cutoffBucketsPct > 0);
  assert.ok(corr.peakThrottlePct !== null && corr.peakThrottlePct! >= 60);
});

test("formatGoodbyeMetrics includes EcoScore when provided and omits it when absent", () => {
  const withEco = formatGoodbyeMetrics(
    {
      distanceKm: 24.5,
      liters: 1.4,
      avgSpeedKmh: 52,
      avgConsumptionLPer100km: 5.7,
      avgConsumptionKmPerL: 17.5,
      ecoScore: 86.4,
      ecoGrade: "excellent",
    },
    "l_per_100km",
    "it",
    "litri",
  );
  assert.equal(withEco.hasAnyMetric, true);
  assert.equal(withEco.ecoScore, "86/100");
  assert.equal(withEco.ecoGrade, "excellent");

  const withoutEco = formatGoodbyeMetrics(
    {
      distanceKm: 24.5,
      liters: 1.4,
      avgSpeedKmh: 52,
      avgConsumptionLPer100km: 5.7,
      avgConsumptionKmPerL: 17.5,
    },
    "l_per_100km",
    "it",
    "litri",
  );
  assert.equal(withoutEco.ecoScore, null);
  assert.equal(withoutEco.ecoGrade, null);
});
