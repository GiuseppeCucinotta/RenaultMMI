import assert from "node:assert/strict";
import { test } from "node:test";

import {
  addEcoCounters,
  analyzeEcoImpacts,
  classifyInstantState,
  computeEcoStats,
  createEcoStepState,
  emptyEcoCounters,
  evaluateEco,
  generateEcoTips,
  isFuelCutoff,
  stepEcoCounters,
  sumEcoCounters,
  type EcoTelemetrySample,
} from "../trip-service/eco/model.js";

function sample(overrides: Partial<EcoTelemetrySample> = {}): EcoTelemetrySample {
  return {
    timestamp: 1_000,
    engineRunning: true,
    speedKmh: 60,
    rpm: 2000,
    throttlePct: 22,
    brake: false,
    clutch: false,
    fuelRateLph: 3.4,
    coolantTempC: 88,
    airConditioning: false,
    rearDefroster: false,
    ...overrides,
  };
}

test("isFuelCutoff detects genuine in-gear coasting and rejects false positives", () => {
  assert.equal(
    isFuelCutoff(sample({ speedKmh: 55, throttlePct: 0, clutch: false, rpm: 1850, fuelRateLph: 0 })),
    true,
  );
  // Clutch depressed -> coasting in neutral/disengaged, not cut-off
  assert.equal(
    isFuelCutoff(sample({ speedKmh: 55, throttlePct: 0, clutch: true, rpm: 900, fuelRateLph: 0.7 })),
    false,
  );
  // Speed too low -> idle fuel injection resumes
  assert.equal(
    isFuelCutoff(sample({ speedKmh: 12, throttlePct: 0, clutch: false, rpm: 1300, fuelRateLph: 0 })),
    false,
  );
  // Throttle open
  assert.equal(
    isFuelCutoff(sample({ speedKmh: 55, throttlePct: 12, clutch: false, rpm: 1850, fuelRateLph: 0.2 })),
    false,
  );
  // Fuel still flowing
  assert.equal(
    isFuelCutoff(sample({ speedKmh: 55, throttlePct: 0, clutch: false, rpm: 1850, fuelRateLph: 1.4 })),
    false,
  );
  // Engine off
  assert.equal(
    isFuelCutoff(sample({ engineRunning: false, speedKmh: 55, throttlePct: 0, fuelRateLph: 0 })),
    false,
  );
});

test("evaluateEco returns insufficient before minimum driving threshold", () => {
  const counters = emptyEcoCounters();
  counters.distanceKm = 0.08;
  counters.movingSeconds = 12;
  const result = evaluateEco(counters);
  assert.equal(result.grade, "insufficient");
  assert.equal(result.scores.overall, null);
  assert.deepEqual(analyzeEcoImpacts(counters), []);
});

test("smooth eco drive with cut-off scores significantly higher than aggressive cold urban drive", () => {
  // Smooth drive: 200 seconds cruising gently around 60..64 km/h with smooth coasting in cut-off
  const smoothCounters = emptyEcoCounters();
  const smoothState = createEcoStepState();
  let t = 10_000;
  let smoothSpeed = 62;
  for (let i = 0; i < 400; i += 1) {
    t += 500;
    const phase = i % 20;
    const inCoast = phase >= 14 && phase < 18; // 20% gentle coasting in cut-off
    if (inCoast) smoothSpeed = Math.max(58, smoothSpeed - 0.5);
    else if (smoothSpeed < 62) smoothSpeed = Math.min(62, smoothSpeed + 0.4);
    stepEcoCounters(
      smoothCounters,
      smoothState,
      sample({
        timestamp: t,
        speedKmh: smoothSpeed,
        rpm: inCoast ? 1750 : 2100,
        throttlePct: inCoast ? 0 : 18,
        fuelRateLph: inCoast ? 0 : 3.2,
        coolantTempC: 88,
      }),
    );
  }
  const smoothEval = evaluateEco(smoothCounters);
  assert.ok(smoothEval.scores.overall !== null && smoothEval.scores.overall >= 88);
  assert.equal(smoothEval.grade, "excellent");
  assert.ok(smoothCounters.cutoffDistanceKm > 0.3);

  // Aggressive cold drive: harsh throttle, harsh braking, high RPM while cold, A/C on
  const harshCounters = emptyEcoCounters();
  const harshState = createEcoStepState();
  t = 10_000;
  for (let i = 0; i < 400; i += 1) {
    t += 500;
    const phase = i % 20;
    const speed = phase < 6 ? 15 + phase * 8 : phase < 12 ? 63 : Math.max(8, 63 - (phase - 11) * 10);
    const accelerating = phase > 0 && phase < 6;
    const braking = phase >= 12 && phase < 18;
    stepEcoCounters(
      harshCounters,
      harshState,
      sample({
        timestamp: t,
        speedKmh: speed,
        rpm: accelerating ? 3800 : 2900,
        throttlePct: accelerating ? 82 : braking ? 0 : 35,
        brake: braking,
        fuelRateLph: accelerating ? 11.5 : 4.2,
        coolantTempC: 42,
        airConditioning: true,
      }),
    );
  }
  const harshEval = evaluateEco(harshCounters);
  assert.ok(harshEval.scores.overall !== null && harshEval.scores.overall < 60);
  assert.ok(harshEval.scores.overall < smoothEval.scores.overall!);
  assert.ok(harshCounters.harshAccelCount > 0);
  assert.ok(harshCounters.harshBrakeCount > 0);

  const impacts = analyzeEcoImpacts(harshCounters);
  assert.ok(impacts.length > 0);
  const tips = generateEcoTips(harshCounters, harshEval.scores, impacts);
  assert.ok(tips.length > 0 && tips.length <= 4);
  // Cold high RPM should trigger the gentle warm-up tip
  assert.ok(tips.some((tip) => tip.id === "warm_up_gently"));
});

test("additive counters preserve exact scores across merged legs", () => {
  const legA = emptyEcoCounters();
  legA.movingSeconds = 600;
  legA.idleSeconds = 40;
  legA.distanceKm = 9.5;
  legA.fuelLiters = 0.56;
  legA.cutoffSeconds = 65;
  legA.cutoffDistanceKm = 1.1;
  legA.rpmMovingSeconds = 600;
  legA.rpmOptimalSeconds = 510;
  legA.harshAccelCount = 1;

  const legB = emptyEcoCounters();
  legB.movingSeconds = 900;
  legB.idleSeconds = 90;
  legB.distanceKm = 14.2;
  legB.fuelLiters = 0.88;
  legB.cutoffSeconds = 95;
  legB.cutoffDistanceKm = 1.7;
  legB.rpmMovingSeconds = 900;
  legB.rpmOptimalSeconds = 720;
  legB.harshBrakeCount = 2;

  const summed = sumEcoCounters([legA, legB]);
  const added = addEcoCounters(legA, legB);
  assert.deepEqual(summed, added);

  const evalSum = evaluateEco(summed);
  const stats = computeEcoStats(summed);
  assert.equal(stats.distanceKm, 23.7);
  assert.equal(stats.cutoffDistanceKm, 2.8);
  assert.ok(evalSum.scores.overall !== null);
});

test("evaluateEco degrades cleanly when RPM sensor is absent", () => {
  const counters = emptyEcoCounters();
  counters.movingSeconds = 300;
  counters.distanceKm = 5.0;
  counters.cutoffDistanceKm = 0.6;
  counters.cutoffSeconds = 40;
  const { scores } = evaluateEco(counters);
  assert.equal(scores.shifting, null);
  assert.ok(scores.overall !== null && scores.overall >= 80);
});

test("classifyInstantState distinguishes cutoff, eco, heavy, braking, idle, and off", () => {
  assert.equal(classifyInstantState(sample({ engineRunning: false }), 0, false), "off");
  assert.equal(classifyInstantState(sample({ speedKmh: 0 }), 0, false), "idle");
  assert.equal(classifyInstantState(sample({ throttlePct: 0, fuelRateLph: 0 }), -0.4, true), "cutoff");
  assert.equal(classifyInstantState(sample({ brake: true }), -2.1, false), "braking");
  assert.equal(classifyInstantState(sample({ throttlePct: 80 }), 2.4, false), "heavy");
  assert.equal(classifyInstantState(sample({ throttlePct: 18 }), 0.2, false), "eco");
});
