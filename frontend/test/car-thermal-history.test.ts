import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { getMessage } from "@/i18n";
import {
  appendHistory,
  batteryStatus,
  buildSparklinePaths,
  coolantProgress,
  coolantStatus,
  HISTORY_CAPACITY,
  intakeStatus,
  sampleFromVehicle,
  sparklineY,
  type TelemetrySample,
} from "@/lib/car/telemetry-history";
import { PARKED_VEHICLE, type VehicleState } from "@/lib/car/vehicle";

const withVehicle = (patch: Partial<VehicleState>): VehicleState => ({
  ...PARKED_VEHICLE,
  ...patch,
});

const makeSample = (rpm: number): TelemetrySample => ({
  rpm,
  engineLoadPct: rpm > 0 ? 35 : null,
  coolantTempC: 88,
  intakeTempC: 32,
});

describe("telemetry history ring buffer", () => {
  test("sampleFromVehicle extracts charted telemetry fields", () => {
    assert.deepEqual(sampleFromVehicle(PARKED_VEHICLE), {
      rpm: 0,
      engineLoadPct: null,
      coolantTempC: null,
      intakeTempC: null,
    });

    const driving = withVehicle({
      rpm: 2450,
      engineLoadPct: 48,
      coolantTempC: 91,
      intakeTempC: 37,
    });
    assert.deepEqual(sampleFromVehicle(driving), {
      rpm: 2450,
      engineLoadPct: 48,
      coolantTempC: 91,
      intakeTempC: 37,
    });
  });

  test("appendHistory grows up to HISTORY_CAPACITY (60) and drops oldest thereafter without mutation", () => {
    assert.equal(HISTORY_CAPACITY, 60);
    let buffer: TelemetrySample[] = [];
    for (let i = 1; i <= 75; i += 1) {
      const prev = buffer;
      const prevLength = prev.length;
      buffer = appendHistory(buffer, makeSample(i * 100));
      assert.equal(prev.length, prevLength, "input array must not be mutated");
      assert.equal(buffer.length, Math.min(i, HISTORY_CAPACITY));
    }

    assert.equal(buffer.length, 60);
    assert.equal(buffer[0].rpm, 1600);
    assert.equal(buffer[59].rpm, 7500);
  });

  test("appendHistory handles custom capacity edge cases (0, 1, oversized input)", () => {
    const initial = [makeSample(100), makeSample(200), makeSample(300)];
    assert.deepEqual(appendHistory(initial, makeSample(400), 0), []);
    assert.deepEqual(appendHistory(initial, makeSample(400), 1), [makeSample(400)]);
    assert.deepEqual(
      appendHistory(initial, makeSample(400), 2).map((s) => s.rpm),
      [300, 400],
    );
  });
});

describe("sparkline SVG path generation", () => {
  test("returns empty paths for empty, all-null, or degenerate inputs", () => {
    const opts = { width: 200, height: 100, min: 0, max: 100 };
    assert.deepEqual(buildSparklinePaths([], opts), { stroke: "", fill: "" });
    assert.deepEqual(buildSparklinePaths([null, null, Number.NaN], opts), { stroke: "", fill: "" });
    assert.deepEqual(buildSparklinePaths([50, 60], { ...opts, width: 0 }), { stroke: "", fill: "" });
    assert.deepEqual(buildSparklinePaths([50, 60], { ...opts, height: 0 }), { stroke: "", fill: "" });
    assert.deepEqual(buildSparklinePaths([50, 60], { ...opts, min: 100, max: 100 }), {
      stroke: "",
      fill: "",
    });
  });

  test("single point aligns to the right edge with a dot stroke and no fill", () => {
    const paths = buildSparklinePaths([50], {
      width: 200,
      height: 100,
      min: 0,
      max: 100,
      capacity: 60,
    });
    assert.equal(paths.stroke, "M 200 50 L 200 50");
    assert.equal(paths.fill, "");
  });

  test("partial history aligns to the right edge of the 60-second window", () => {
    const paths = buildSparklinePaths([0, 100], {
      width: 590,
      height: 100,
      min: 0,
      max: 100,
      capacity: 60,
    });
    // 60 slots => stepX = 590 / 59 = 10. Two samples occupy slots 58 (x=580) and 59 (x=590).
    assert.equal(paths.stroke, "M 580 100 L 590 0");
    assert.equal(paths.fill, "M 580 100 L 580 100 L 590 0 L 590 100 Z");
  });

  test("full 60-sample series spans x = 0 to x = width", () => {
    const values = Array.from({ length: 60 }, (_, idx) => (idx / 59) * 100);
    const paths = buildSparklinePaths(values, {
      width: 590,
      height: 100,
      min: 0,
      max: 100,
      capacity: 60,
    });
    assert.ok(paths.stroke.startsWith("M 0 100 L 10 "));
    assert.ok(paths.stroke.endsWith(" L 590 0"));
    assert.ok(paths.fill.startsWith("M 0 100 L 0 100 "));
    assert.ok(paths.fill.endsWith(" L 590 0 L 590 100 Z"));
  });

  test("null gaps break the polyline with a new M command and split fill polygons", () => {
    const paths = buildSparklinePaths([20, 40, null, 60, 80], {
      width: 400,
      height: 100,
      min: 0,
      max: 100,
      capacity: 5,
    });
    // Slots: 0->x=0 (y=80), 1->x=100 (y=60), 2->null, 3->x=300 (y=40), 4->x=400 (y=20)
    assert.equal(paths.stroke, "M 0 80 L 100 60 M 300 40 L 400 20");
    assert.equal(
      paths.fill,
      "M 0 100 L 0 80 L 100 60 L 100 100 Z M 300 100 L 300 40 L 400 20 L 400 100 Z",
    );
  });

  test("isolated single point between nulls emits a stroke dot without creating a degenerate fill", () => {
    const paths = buildSparklinePaths([null, 50, null], {
      width: 200,
      height: 100,
      min: 0,
      max: 100,
      capacity: 3,
    });
    assert.equal(paths.stroke, "M 100 50 L 100 50");
    assert.equal(paths.fill, "");
  });

  test("values outside [min, max] are clamped to chart bounds", () => {
    const paths = buildSparklinePaths([-50, 200], {
      width: 100,
      height: 100,
      min: 0,
      max: 100,
      capacity: 2,
    });
    assert.equal(paths.stroke, "M 0 100 L 100 0");
    assert.equal(sparklineY(90, 75, 40, 115), 25);
    assert.equal(sparklineY(0, 75, 40, 115), 75);
    assert.equal(sparklineY(150, 75, 40, 115), 0);
  });
});

describe("thermal & electrical health classifiers", () => {
  test("coolantStatus classifies unknown, cold, optimal, and hot at exact boundaries", () => {
    assert.equal(coolantStatus(null), "unknown");
    assert.equal(coolantStatus(Number.NaN), "unknown");
    assert.equal(coolantStatus(40), "cold");
    assert.equal(coolantStatus(74.9), "cold");
    assert.equal(coolantStatus(75), "optimal");
    assert.equal(coolantStatus(90), "optimal");
    assert.equal(coolantStatus(98), "optimal");
    assert.equal(coolantStatus(98.1), "hot");
    assert.equal(coolantStatus(112), "hot");
  });

  test("coolantProgress normalizes 40..120 °C into 0..1 with clamping", () => {
    assert.equal(coolantProgress(null), 0);
    assert.equal(coolantProgress(20), 0);
    assert.equal(coolantProgress(40), 0);
    assert.equal(coolantProgress(80), 0.5);
    assert.equal(coolantProgress(90), 0.625);
    assert.equal(coolantProgress(120), 1);
    assert.equal(coolantProgress(135), 1);
  });

  test("intakeStatus classifies unknown, normal, and warm (heat soak > 50 °C)", () => {
    assert.equal(intakeStatus(null), "unknown");
    assert.equal(intakeStatus(Number.POSITIVE_INFINITY), "unknown");
    assert.equal(intakeStatus(25), "normal");
    assert.equal(intakeStatus(50), "normal");
    assert.equal(intakeStatus(50.1), "warm");
    assert.equal(intakeStatus(65), "warm");
  });

  test("batteryStatus classifies engine-off (rpm = 0) and engine-running (rpm > 0) thresholds", () => {
    assert.equal(batteryStatus(null, 0), "unknown");
    assert.equal(batteryStatus(null, 2000), "unknown");
    assert.equal(batteryStatus(Number.NaN, 850), "unknown");

    // Engine off
    assert.equal(batteryStatus(11.8, 0), "low");
    assert.equal(batteryStatus(12.09, 0), "low");
    assert.equal(batteryStatus(12.1, 0), "ok");
    assert.equal(batteryStatus(12.6, 0), "ok");
    assert.equal(batteryStatus(12.9, 0), "ok");
    assert.equal(batteryStatus(12.91, 0), "high");
    assert.equal(batteryStatus(13.2, 0), "high");

    // Engine running
    assert.equal(batteryStatus(12.6, 800), "alternatorLow");
    assert.equal(batteryStatus(13.19, 800), "alternatorLow");
    assert.equal(batteryStatus(13.2, 800), "charging");
    assert.equal(batteryStatus(14.3, 2500), "charging");
    assert.equal(batteryStatus(14.8, 3000), "charging");
    assert.equal(batteryStatus(14.81, 3000), "overvoltage");
    assert.equal(batteryStatus(15.4, 3000), "overvoltage");
  });

  test("all thermal status translation keys exist in en and it", () => {
    const keys = [
      "car.telemetry.thermal.window",
      "car.telemetry.thermal.coolant.unknown",
      "car.telemetry.thermal.coolant.cold",
      "car.telemetry.thermal.coolant.optimal",
      "car.telemetry.thermal.coolant.hot",
      "car.telemetry.thermal.intake.unknown",
      "car.telemetry.thermal.intake.normal",
      "car.telemetry.thermal.intake.warm",
      "car.telemetry.thermal.battery.unknown",
      "car.telemetry.thermal.battery.low",
      "car.telemetry.thermal.battery.ok",
      "car.telemetry.thermal.battery.high",
      "car.telemetry.thermal.battery.charging",
      "car.telemetry.thermal.battery.alternatorLow",
      "car.telemetry.thermal.battery.overvoltage",
    ] as const;

    for (const locale of ["en", "it"] as const) {
      for (const key of keys) {
        const msg = getMessage(locale, key);
        assert.ok(typeof msg === "string" && msg.length > 0 && msg !== key, `missing ${locale} translation for ${key}`);
      }
    }
  });
});
