import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";

import { epsilonFor } from "@/hooks/useSmoothedValues";
import {
  getSportPeaks,
  getVehicle,
  resetSportPeaks,
  setVehicle,
  shallowEqual,
} from "@/hooks/useVehicle";
import {
  analyzeWheelSpeeds,
  classifyWheel,
  WHEEL_DIFF_DELTA_KMH,
  WHEEL_SLIP_DELTA_KMH,
} from "@/lib/car/dynamics";
import { EMPTY_SPORT_PEAKS } from "@/lib/car/sport";
import {
  FUEL_LEVEL_RAW_FULL,
  PARKED_VEHICLE,
  VEHICLE_LIGHT_IDS,
  vehicleIssues,
  vehicleProblemSummary,
  type VehicleState,
} from "@/lib/car/vehicle";
import {
  clamp,
  formatReading,
  isFiniteReading,
  NO_READING,
  stepSmoothedValue,
} from "@/lib/math";
import {
  arcPath,
  buildSparklinePaths,
  latestSparklinePoint,
  polarPoint,
} from "@/lib/svg-geometry";
import {
  FUEL_LEVEL_RAW_FULL as SHARED_FUEL_LEVEL_RAW_FULL,
  VEHICLE_LIGHT_IDS as SHARED_VEHICLE_LIGHT_IDS,
} from "../../services/shared/vehicle-types";

const withVehicle = (patch: Partial<VehicleState>): VehicleState => ({
  ...PARKED_VEHICLE,
  ...patch,
});

describe("lib/math", () => {
  test("clamp constrains values inclusively to [min, max]", () => {
    assert.equal(clamp(-5, 0, 10), 0);
    assert.equal(clamp(0, 0, 10), 0);
    assert.equal(clamp(4.5, 0, 10), 4.5);
    assert.equal(clamp(10, 0, 10), 10);
    assert.equal(clamp(42, 0, 10), 10);
  });

  test("isFiniteReading accepts finite numbers and rejects null, undefined, NaN, and infinities", () => {
    assert.equal(isFiniteReading(0), true);
    assert.equal(isFiniteReading(-12.5), true);
    assert.equal(isFiniteReading(null), false);
    assert.equal(isFiniteReading(undefined), false);
    assert.equal(isFiniteReading(Number.NaN), false);
    assert.equal(isFiniteReading(Number.POSITIVE_INFINITY), false);
    assert.equal(isFiniteReading(Number.NEGATIVE_INFINITY), false);
  });

  test("formatReading formats finite readings to fixed decimals and falls back to NO_READING", () => {
    assert.equal(NO_READING, "--");
    assert.equal(formatReading(null), "--");
    assert.equal(formatReading(undefined), "--");
    assert.equal(formatReading(Number.NaN), "--");
    assert.equal(formatReading(Number.POSITIVE_INFINITY, 1, "N/A"), "N/A");
    assert.equal(formatReading(0), "0");
    assert.equal(formatReading(2249.6), "2250");
    assert.equal(formatReading(14, 1), "14.0");
    assert.equal(formatReading(12.36, 1), "12.4");
  });

  test("stepSmoothedValue converges smoothly and handles degenerate inputs", () => {
    assert.deepEqual(stepSmoothedValue(10, Number.NaN, 16), { value: 0, settled: true });
    assert.deepEqual(stepSmoothedValue(Number.NaN, 50, 16), { value: 50, settled: true });
    assert.deepEqual(stepSmoothedValue(0, 50, 16, 0), { value: 50, settled: true });
    assert.deepEqual(stepSmoothedValue(49.96, 50, 16, 155, 0.05), { value: 50, settled: true });

    const step = stepSmoothedValue(0, 100, 16, 155, 0.05);
    assert.equal(step.settled, false);
    assert.ok(step.value > 5 && step.value < 20);
  });
});

describe("lib/svg-geometry", () => {
  test("polarPoint places 0° at 12 o'clock and sweeps clockwise", () => {
    const top = polarPoint(50, 50, 20, 0);
    assert.ok(Math.abs(top.x - 50) < 1e-9);
    assert.ok(Math.abs(top.y - 30) < 1e-9);

    const east = polarPoint(50, 50, 20, 90);
    assert.ok(Math.abs(east.x - 70) < 1e-9);
    assert.ok(Math.abs(east.y - 50) < 1e-9);

    const south = polarPoint(50, 50, 20, 180);
    assert.ok(Math.abs(south.x - 50) < 1e-9);
    assert.ok(Math.abs(south.y - 70) < 1e-9);
  });

  test("arcPath handles zero span, invalid radius, short/large arcs, and direction", () => {
    assert.equal(arcPath(100, 100, 50, 0, 0), "");
    assert.equal(arcPath(100, 100, 0, 0, 90), "");
    assert.equal(arcPath(100, 100, 50, Number.NaN, 90), "");

    assert.match(arcPath(100, 100, 50, 0, 90), /^M 100 50 A 50 50 0 0 1 150 100$/);
    assert.match(arcPath(100, 100, 50, -135, 135), /^M [\d.]+ [\d.]+ A 50 50 0 1 1 [\d.]+ [\d.]+$/);
    assert.match(arcPath(100, 100, 50, 90, 0), /^M 150 100 A 50 50 0 0 0 100 50$/);
  });

  test("buildSparklinePaths supports stretched full-width series and gap breaks", () => {
    const paths = buildSparklinePaths([10, 20, null, 30, 40], {
      width: 100,
      height: 50,
      min: 0,
      max: 50,
      align: "stretch",
    });
    // Two separate runs separated by the null gap
    assert.equal(paths.stroke.split("M ").length - 1, 2);
    assert.ok(paths.stroke.startsWith("M 0 40 L 25 30"));
    assert.ok(paths.fill.includes("Z"));

    const tip = latestSparklinePoint([10, 20, null, 30, 40], {
      width: 100,
      height: 50,
      min: 0,
      max: 50,
      align: "stretch",
    });
    assert.deepEqual(tip, { x: 100, y: 10 });
  });
});

describe("car dynamics: classifyWheel", () => {
  test("exports calibrated delta constants", () => {
    assert.equal(WHEEL_SLIP_DELTA_KMH, 1.2);
    assert.equal(WHEEL_DIFF_DELTA_KMH, 0.4);
  });

  test("returns unavailable tone when ABS wheel speeds are missing", () => {
    const analysis = analyzeWheelSpeeds(null);
    assert.deepEqual(classifyWheel(analysis, "fl"), {
      speed: null,
      delta: 0,
      tone: "unavailable",
      showDelta: false,
    });
  });

  test("classifies normal, faster, and slower wheels during cornering without slip", () => {
    // Avg = 50.0; fl = -0.35 (normal), fr = +0.50 (faster), rl = -0.60 (slower), rr = +0.45 (faster)
    const analysis = analyzeWheelSpeeds({ fl: 49.65, fr: 50.5, rl: 49.4, rr: 50.45 });
    assert.equal(analysis.slipDetected, false);

    const fl = classifyWheel(analysis, "fl");
    assert.equal(fl.tone, "normal");
    assert.equal(fl.showDelta, false);

    const fr = classifyWheel(analysis, "fr");
    assert.equal(fr.tone, "faster");
    assert.equal(fr.showDelta, true);
    assert.ok(Math.abs(fr.delta - 0.5) < 1e-9);

    const rl = classifyWheel(analysis, "rl");
    assert.equal(rl.tone, "slower");
    assert.equal(rl.showDelta, true);
    assert.ok(Math.abs(rl.delta + 0.6) < 1e-9);

    const rr = classifyWheel(analysis, "rr");
    assert.equal(rr.tone, "faster");
    assert.equal(rr.showDelta, true);

    // Exact ±0.4 km/h boundary (IEEE-754 exact: 0.8 - 0.4 === 0.4)
    const boundary = analyzeWheelSpeeds({ fl: 0.0, fr: 0.8, rl: 0.4, rr: 0.4 });
    assert.equal(classifyWheel(boundary, "fl").tone, "slower");
    assert.equal(classifyWheel(boundary, "fr").tone, "faster");
    assert.equal(classifyWheel(boundary, "rl").tone, "normal");
  });

  test("flags only wheels exceeding WHEEL_SLIP_DELTA_KMH as slip when slipDetected is true", () => {
    // Avg = 42.0; fl = +6.0 (slip), fr/rl/rr = -2.0 (slip too, |delta| >= 1.2)
    const heavySpin = analyzeWheelSpeeds({ fl: 48, fr: 40, rl: 40, rr: 40 });
    assert.equal(heavySpin.slipDetected, true);
    assert.equal(classifyWheel(heavySpin, "fl").tone, "slip");
    assert.equal(classifyWheel(heavySpin, "fl").showDelta, true);

    // One wheel spinning +2.4 and another -0.8, others -0.8 => spread 3.2 (slipDetected = true)
    // Only fl (|delta| = 2.4 >= 1.2) is "slip"; fr/rl/rr (delta = -0.8) are "slower", not "slip"
    const singleWheelSpin = analyzeWheelSpeeds({ fl: 43.2, fr: 40.0, rl: 40.0, rr: 40.0 });
    assert.equal(singleWheelSpin.slipDetected, true);
    assert.equal(classifyWheel(singleWheelSpin, "fl").tone, "slip");
    assert.equal(classifyWheel(singleWheelSpin, "fr").tone, "slower");
    assert.equal(classifyWheel(singleWheelSpin, "rl").tone, "slower");
    assert.equal(classifyWheel(singleWheelSpin, "rr").tone, "slower");
  });
});

describe("car vehicle: shared contract & vehicleProblemSummary", () => {
  test("re-exports shared constants directly from services/shared/vehicle-types", () => {
    assert.equal(VEHICLE_LIGHT_IDS, SHARED_VEHICLE_LIGHT_IDS);
    assert.equal(FUEL_LEVEL_RAW_FULL, SHARED_FUEL_LEVEL_RAW_FULL);
  });

  test("vehicleProblemSummary combines active issues and overdue maintenance counts", () => {
    assert.deepEqual(vehicleProblemSummary([], 0), {
      count: 0,
      hasProblems: false,
      key: "car.status.ok",
    });

    assert.deepEqual(vehicleProblemSummary([], 1), {
      count: 1,
      hasProblems: true,
      key: "car.status.problem",
    });

    const oneIssue = vehicleIssues(
      withVehicle({ speedKmh: 20, open: { ...PARKED_VEHICLE.open, door_fl: true } }),
    );
    assert.deepEqual(vehicleProblemSummary(oneIssue, 0), {
      count: 1,
      hasProblems: true,
      key: "car.status.problem",
    });

    assert.deepEqual(vehicleProblemSummary(oneIssue, 2), {
      count: 3,
      hasProblems: true,
      key: "car.status.problems",
    });

    // Negative or non-finite overdue values clamp cleanly to 0
    assert.deepEqual(vehicleProblemSummary([], -3), {
      count: 0,
      hasProblems: false,
      key: "car.status.ok",
    });
    assert.deepEqual(vehicleProblemSummary([], Number.NaN), {
      count: 0,
      hasProblems: false,
      key: "car.status.ok",
    });
  });
});

describe("hooks/useSmoothedValues: epsilonFor", () => {
  test("resolves scalar, per-channel tuple, and default fallbacks cleanly", () => {
    assert.equal(epsilonFor(undefined, 0), 0.05);
    assert.equal(epsilonFor(0.2, 3), 0.2);
    assert.equal(epsilonFor([0.04, 0.5, 1], 0), 0.04);
    assert.equal(epsilonFor([0.04, 0.5, 1], 2), 1);
    assert.equal(epsilonFor([0.04], 4), 0.05);
    assert.equal(epsilonFor([Number.NaN], 0), 0.05);
  });
});

describe("hooks/useVehicle: shallowEqual & persistent sport peaks", () => {
  afterEach(() => {
    setVehicle(PARKED_VEHICLE);
    resetSportPeaks();
  });

  test("shallowEqual compares primitives, arrays, and plain objects accurately", () => {
    assert.equal(shallowEqual(1, 1), true);
    assert.equal(shallowEqual(Number.NaN, Number.NaN), true);
    assert.equal(shallowEqual(1, 2), false);
    assert.equal(shallowEqual(null, null), true);
    assert.equal(shallowEqual(null, {}), false);
    assert.equal(shallowEqual(undefined, null), false);

    assert.equal(shallowEqual([1, 2, 3], [1, 2, 3]), true);
    assert.equal(shallowEqual([1, 2], [1, 2, 3]), false);
    assert.equal(shallowEqual([1, 2], [1, 3]), false);
    assert.equal(shallowEqual([1], { 0: 1 }), false);

    assert.equal(shallowEqual({ a: 1, b: "x" }, { a: 1, b: "x" }), true);
    assert.equal(shallowEqual({ a: 1, b: "x" }, { a: 1, b: "y" }), false);
    assert.equal(shallowEqual({ a: 1 }, { a: 1, b: undefined }), false);
    const shared = { nested: true };
    assert.equal(shallowEqual({ ref: shared }, { ref: shared }), true);
    assert.equal(shallowEqual({ ref: { nested: true } }, { ref: { nested: true } }), false);
  });

  test("setVehicle updates persistent session sport peaks and resetSportPeaks clears them", () => {
    resetSportPeaks();
    assert.equal(getSportPeaks(), EMPTY_SPORT_PEAKS);

    // Parked car (no fuel/load/running throttle) leaves peaks empty
    setVehicle(withVehicle({ rpm: 0 }));
    assert.equal(getSportPeaks(), EMPTY_SPORT_PEAKS);

    // Moderate load establishes first session peaks
    const moderate = withVehicle({ rpm: 1900, engineLoadPct: 50 });
    setVehicle(moderate);
    assert.equal(getVehicle(), moderate);
    const firstPeaks = getSportPeaks();
    assert.equal(firstPeaks.torqueNm, 100);
    assert.ok(firstPeaks.powerKw !== null && firstPeaks.powerKw > 19 && firstPeaks.powerKw < 20);

    // Lower reading keeps the exact peaks object reference
    setVehicle(withVehicle({ rpm: 1200, engineLoadPct: 20 }));
    assert.equal(getSportPeaks(), firstPeaks);

    // Higher RPM / full load raises both power and torque peaks
    setVehicle(withVehicle({ rpm: 3750, engineLoadPct: 100 }));
    const highPowerPeaks = getSportPeaks();
    assert.notEqual(highPowerPeaks, firstPeaks);
    assert.ok(highPowerPeaks.powerKw !== null && Math.abs(highPowerPeaks.powerKw - 63.0) < 0.1);
    assert.ok(highPowerPeaks.torqueNm !== null && Math.abs(highPowerPeaks.torqueNm - 160.4) < 0.1);

    // Signal loss preserves recorded peaks
    setVehicle(PARKED_VEHICLE);
    assert.equal(getSportPeaks(), highPowerPeaks);

    // Explicit reset restores EMPTY_SPORT_PEAKS
    resetSportPeaks();
    assert.equal(getSportPeaks(), EMPTY_SPORT_PEAKS);
  });
});
