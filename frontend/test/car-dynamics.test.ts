import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { en } from "@/i18n/locales/en";
import { it } from "@/i18n/locales/it";
import {
  analyzeWheelSpeeds,
  estimateGear,
  formatSteeringAngle,
  GEAR_RATIO_TOLERANCE,
  JR5_KMH_PER_1000_RPM,
  steeringRoadAngleDeg,
  WHEEL_SLIP_THRESHOLD_KMH,
} from "@/lib/car/dynamics";
import { STEERING_RATIO } from "@/lib/car/vehicle";

const RELEASED_PEDALS = { throttlePct: 0, brake: false, clutch: false };

describe("car dynamics: JR5 5-speed gear estimation", () => {
  test("returns R whenever reverseGear is active, regardless of speed, rpm, or clutch", () => {
    assert.equal(
      estimateGear({ rpm: 0, speedKmh: 0, reverseGear: true, pedals: RELEASED_PEDALS }),
      "R",
    );
    assert.equal(
      estimateGear({
        rpm: 1400,
        speedKmh: 12,
        reverseGear: true,
        pedals: { throttlePct: 10, brake: false, clutch: true },
      }),
      "R",
    );
  });

  test("returns N when stopped, declutched, below idle rpm, or given non-finite readings", () => {
    assert.equal(
      estimateGear({ rpm: 820, speedKmh: 0, reverseGear: false, pedals: RELEASED_PEDALS }),
      "N",
    );
    assert.equal(
      estimateGear({ rpm: 1200, speedKmh: 2.9, reverseGear: false, pedals: RELEASED_PEDALS }),
      "N",
    );
    assert.equal(
      estimateGear({
        rpm: 2000,
        speedKmh: 47.6,
        reverseGear: false,
        pedals: { throttlePct: 0, brake: false, clutch: true },
      }),
      "N",
    );
    assert.equal(
      estimateGear({ rpm: 590, speedKmh: 15, reverseGear: false, pedals: RELEASED_PEDALS }),
      "N",
    );
    assert.equal(
      estimateGear({ rpm: Number.NaN, speedKmh: 50, reverseGear: false, pedals: RELEASED_PEDALS }),
      "N",
    );
    assert.equal(
      estimateGear({ rpm: 2000, speedKmh: Number.POSITIVE_INFINITY, reverseGear: false, pedals: RELEASED_PEDALS }),
      "N",
    );
  });

  test("identifies all five Grand Modus 1.5 dCi JR5 forward gears accurately", () => {
    // Nominal ratios at 2000 rpm
    for (const [gear, kmhPer1000] of Object.entries(JR5_KMH_PER_1000_RPM)) {
      const speedKmh = kmhPer1000 * 2;
      assert.equal(
        estimateGear({ rpm: 2000, speedKmh, reverseGear: false, pedals: RELEASED_PEDALS }),
        gear,
        `expected gear ${gear} at ${speedKmh} km/h & 2000 rpm`,
      );
    }

    // Realistic driving scenarios
    assert.equal(
      estimateGear({ rpm: 1800, speedKmh: 15, reverseGear: false, pedals: RELEASED_PEDALS }),
      "1",
    );
    assert.equal(
      estimateGear({ rpm: 2200, speedKmh: 34, reverseGear: false, pedals: RELEASED_PEDALS }),
      "2",
    );
    assert.equal(
      estimateGear({ rpm: 2100, speedKmh: 50, reverseGear: false, pedals: RELEASED_PEDALS }),
      "3",
    );
    assert.equal(
      estimateGear({ rpm: 2500, speedKmh: 82, reverseGear: false, pedals: RELEASED_PEDALS }),
      "4",
    );
    assert.equal(
      estimateGear({ rpm: 3050, speedKmh: 130, reverseGear: false, pedals: RELEASED_PEDALS }),
      "5",
    );
  });

  test("tolerates minor tyre/slip variance within ±22% and falls back to N outside all ratios", () => {
    // 10% off 5th gear nominal still maps to 5th
    assert.equal(
      estimateGear({
        rpm: 2000,
        speedKmh: JR5_KMH_PER_1000_RPM["5"] * 2 * 1.1,
        reverseGear: false,
        pedals: RELEASED_PEDALS,
      }),
      "5",
    );

    // Way below 1st gear (e.g. heavy clutch slip: 5 km/h @ 3000 rpm → 1.67 km/h/1000rpm)
    assert.equal(
      estimateGear({ rpm: 3000, speedKmh: 5, reverseGear: false, pedals: RELEASED_PEDALS }),
      "N",
    );

    // Way above 5th gear (e.g. coasting in neutral at 80 km/h @ 850 rpm → 94.1 km/h/1000rpm)
    assert.equal(
      estimateGear({ rpm: 850, speedKmh: 80, reverseGear: false, pedals: RELEASED_PEDALS }),
      "N",
    );

    // Just outside ±22% above 5th gear
    assert.equal(
      estimateGear({
        rpm: 2000,
        speedKmh: JR5_KMH_PER_1000_RPM["5"] * 2 * (1 + GEAR_RATIO_TOLERANCE + 0.02),
        reverseGear: false,
        pedals: RELEASED_PEDALS,
      }),
      "N",
    );
  });
});

describe("car dynamics: steering angle helpers", () => {
  test("steeringRoadAngleDeg divides by STEERING_RATIO cleanly and avoids -0", () => {
    assert.equal(Object.is(steeringRoadAngleDeg(0), 0), true);
    assert.equal(Object.is(steeringRoadAngleDeg(-0), 0), true);
    assert.equal(Object.is(steeringRoadAngleDeg(-0.2), 0), true);
    assert.equal(steeringRoadAngleDeg(Number.NaN), 0);
    assert.equal(steeringRoadAngleDeg(STEERING_RATIO * 10), 10);
    assert.equal(steeringRoadAngleDeg(-STEERING_RATIO * 12), -12);
    assert.equal(steeringRoadAngleDeg(-45), -2.8);
    assert.equal(steeringRoadAngleDeg(45), 2.8);
  });

  test("formatSteeringAngle formats signed degrees cleanly", () => {
    assert.equal(formatSteeringAngle(0), "0°");
    assert.equal(formatSteeringAngle(-0), "0°");
    assert.equal(formatSteeringAngle(-0.4), "0°");
    assert.equal(formatSteeringAngle(0.4), "0°");
    assert.equal(formatSteeringAngle(Number.NaN), "0°");
    assert.equal(formatSteeringAngle(-45), "-45°");
    assert.equal(formatSteeringAngle(45), "+45°");
    assert.equal(formatSteeringAngle(12.4), "+12°");
    assert.equal(formatSteeringAngle(-12.6), "-13°");

    // Fractional precision for road-wheel angle captions
    assert.equal(formatSteeringAngle(0, 1), "0°");
    assert.equal(formatSteeringAngle(-2.8125, 1), "-2.8°");
    assert.equal(formatSteeringAngle(10, 1), "+10.0°");
  });
});

describe("car dynamics: ABS 4-wheel speed analysis", () => {
  test("returns unavailable snapshot when wheel speeds are null or non-finite", () => {
    assert.deepEqual(analyzeWheelSpeeds(null), {
      available: false,
      min: 0,
      max: 0,
      avg: 0,
      maxDeltaKmh: 0,
      slipDetected: false,
      speeds: null,
      deltas: null,
    });

    assert.equal(
      analyzeWheelSpeeds({ fl: 50, fr: Number.NaN, rl: 50, rr: 50 }).available,
      false,
    );
  });

  test("reports zero delta and zero per-wheel deviations when driving straight", () => {
    const straight = analyzeWheelSpeeds({ fl: 64.5, fr: 64.5, rl: 64.5, rr: 64.5 });
    assert.equal(straight.available, true);
    assert.equal(straight.min, 64.5);
    assert.equal(straight.max, 64.5);
    assert.equal(straight.avg, 64.5);
    assert.equal(straight.maxDeltaKmh, 0);
    assert.equal(straight.slipDetected, false);
    assert.deepEqual(straight.deltas, { fl: 0, fr: 0, rl: 0, rr: 0 });
  });

  test("computes cornering differential and per-wheel deltas from average without flagging slip", () => {
    // Left-hand bend: right (outer) wheels turn faster than left (inner) wheels
    const turn = analyzeWheelSpeeds({ fl: 49.0, fr: 51.0, rl: 49.2, rr: 50.8 });
    assert.equal(turn.available, true);
    assert.equal(turn.min, 49.0);
    assert.equal(turn.max, 51.0);
    assert.equal(turn.avg, 50.0);
    assert.ok(Math.abs(turn.maxDeltaKmh - 2.0) < 1e-9);
    assert.equal(turn.slipDetected, false);
    assert.ok(turn.deltas.fr > 0 && turn.deltas.rr > 0);
    assert.ok(turn.deltas.fl < 0 && turn.deltas.rl < 0);
    assert.ok(Math.abs(turn.deltas.fr - 1.0) < 1e-9);
    assert.ok(Math.abs(turn.deltas.fl + 1.0) < 1e-9);
  });

  test("flags slipDetected when maxDeltaKmh reaches or exceeds the 3.0 km/h threshold", () => {
    assert.equal(WHEEL_SLIP_THRESHOLD_KMH, 3.0);

    const below = analyzeWheelSpeeds({ fl: 42.9, fr: 40.0, rl: 40.0, rr: 40.0 });
    assert.equal(below.available, true);
    assert.equal(below.slipDetected, false);

    const atThreshold = analyzeWheelSpeeds({ fl: 43.0, fr: 40.0, rl: 40.0, rr: 40.0 });
    assert.equal(atThreshold.available, true);
    assert.equal(atThreshold.maxDeltaKmh, 3.0);
    assert.equal(atThreshold.slipDetected, true);

    const heavySpin = analyzeWheelSpeeds({ fl: 56.5, fr: 48.0, rl: 48.0, rr: 48.0 });
    assert.equal(heavySpin.available, true);
    assert.ok(Math.abs(heavySpin.maxDeltaKmh - 8.5) < 1e-9);
    assert.equal(heavySpin.slipDetected, true);
  });
});

describe("car dynamics: EN & IT translations", () => {
  test("both locales define all car.telemetry.dynamics.* keys and the page label", () => {
    for (const [name, locale] of [
      ["en", en],
      ["it", it],
    ] as const) {
      assert.ok(locale.car.telemetry.page.dynamics.length > 0, `${name}: page.dynamics`);

      const dyn = locale.car.telemetry.dynamics;
      const requiredStrings = [
        dyn.steering,
        dyn.roadAngle,
        dyn.gear,
        dyn.pedals,
        dyn.throttle,
        dyn.brake,
        dyn.clutch,
        dyn.wheels,
        dyn.slip,
        dyn.wheel.fl,
        dyn.wheel.fr,
        dyn.wheel.rl,
        dyn.wheel.rr,
      ];
      for (const value of requiredStrings) {
        assert.equal(typeof value, "string", `${name}: expected string translation`);
        assert.ok(value.trim().length > 0, `${name}: empty dynamics translation`);
      }
      assert.match(dyn.slip, /\{delta\}/, `${name}: slip string must interpolate {delta}`);
    }
  });
});
