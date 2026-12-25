import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  arcPath,
  DIESEL_KW_PER_LPH,
  EMPTY_SPORT_PEAKS,
  formatSportValue,
  fullLoadTorqueNm,
  GAUGE_END_DEG,
  GAUGE_START_DEG,
  GAUGE_SWEEP_DEG,
  gaugeAngle,
  gaugeTicks,
  IDLE_FUEL_BASELINE_LPH,
  KW_TORQUE_DIVISOR,
  nextSportPeaks,
  polarPoint,
  SPORT_GAUGES,
  sportOutput,
  stableRoundedValue,
  stepSmoothedValue,
  tickLabelEmphasis,
  TORQUE_CURVE_NM,
} from "@/lib/car/sport";
import { NO_READING } from "@/lib/car/vehicle";

describe("car sport: 1.5 dCi 86 CV torque curve", () => {
  test("curve points are strictly ordered by rpm and start/end cleanly at 0 Nm", () => {
    assert.equal(TORQUE_CURVE_NM[0].rpm, 0);
    assert.equal(TORQUE_CURVE_NM[0].torqueNm, 0);
    assert.equal(TORQUE_CURVE_NM[TORQUE_CURVE_NM.length - 1].torqueNm, 0);

    for (let i = 1; i < TORQUE_CURVE_NM.length; i++) {
      assert.ok(
        TORQUE_CURVE_NM[i].rpm > TORQUE_CURVE_NM[i - 1].rpm,
        `expected rpm to increase at index ${i}`,
      );
    }
  });

  test("delivers 200 Nm peak across the 1750–1900 rpm turbo plateau and ~63 kW at 3750 rpm", () => {
    assert.equal(fullLoadTorqueNm(1750), 200);
    assert.equal(fullLoadTorqueNm(1900), 200);
    assert.ok(fullLoadTorqueNm(2200) >= 195 && fullLoadTorqueNm(2200) <= 200);
    assert.ok(fullLoadTorqueNm(2500) >= 190 && fullLoadTorqueNm(2500) <= 200);

    // 3750 rpm full load must match rated 63.0 kW (~86 CV) and be the global power peak
    const atRated = sportOutput({ rpm: 3750, engineLoadPct: 100 });
    assert.equal(atRated.available, true);
    assert.ok(atRated.torqueNm !== null && Math.abs(atRated.torqueNm - 160.4) < 0.05);
    assert.ok(atRated.powerKw !== null && Math.abs(atRated.powerKw - 63.0) < 0.05);

    // Sample the full operating range to verify 200 Nm max torque and 3750 rpm max power
    let maxTorque = 0;
    let maxPower = 0;
    let maxPowerRpm = 0;
    for (let rpm = 0; rpm <= 6200; rpm += 50) {
      const t = fullLoadTorqueNm(rpm);
      const p = (t * rpm) / KW_TORQUE_DIVISOR;
      if (t > maxTorque) maxTorque = t;
      if (p > maxPower) {
        maxPower = p;
        maxPowerRpm = rpm;
      }
    }
    assert.equal(maxTorque, 200);
    assert.equal(maxPowerRpm, 3750);
    assert.ok(Math.abs(maxPower - 63.0) < 0.05);
  });

  test("interpolates linearly between curve knots and clamps at 0 rpm and high rpm", () => {
    assert.equal(fullLoadTorqueNm(0), 0);
    assert.equal(fullLoadTorqueNm(-400), 0);
    assert.equal(fullLoadTorqueNm(Number.NaN), 0);

    // Midpoint between 1000 rpm (115 Nm) and 1250 rpm (145 Nm) → 130 Nm
    assert.equal(fullLoadTorqueNm(1125), 130);

    // Past redline (4600 rpm) torque tapers off down to 0 at 6000 rpm and stays 0 beyond
    assert.ok(fullLoadTorqueNm(4600) < fullLoadTorqueNm(4000));
    assert.ok(fullLoadTorqueNm(5250) < fullLoadTorqueNm(4600));
    assert.equal(fullLoadTorqueNm(6000), 0);
    assert.equal(fullLoadTorqueNm(7500), 0);
  });
});

describe("car sport: instantaneous output and peak-hold tracking", () => {
  test("exports calibrated 1.5 dCi fuel-flow constants", () => {
    assert.equal(IDLE_FUEL_BASELINE_LPH, 0.6);
    assert.equal(DIESEL_KW_PER_LPH, 3.52);
  });

  test("returns unavailable with null readings when fuel, load, and running throttle are absent", () => {
    assert.deepEqual(sportOutput({ rpm: 2200, engineLoadPct: null }), {
      available: false,
      source: null,
      powerKw: null,
      torqueNm: null,
    });
    assert.deepEqual(sportOutput({ rpm: 2200, engineLoadPct: Number.NaN }), {
      available: false,
      source: null,
      powerKw: null,
      torqueNm: null,
    });
    assert.deepEqual(
      sportOutput({
        rpm: 0,
        engineLoadPct: null,
        fuelRateLph: null,
        engineRunning: false,
        pedals: { throttlePct: 35, brake: false, clutch: false },
      }),
      {
        available: false,
        source: null,
        powerKw: null,
        torqueNm: null,
      },
    );
  });

  test("Priority 1 (CAN fuel flow): computes idle ~0 kW, full load ~63 kW @ 3750 rpm, fuel cut 0 kW, and enforces physical cap", () => {
    // Idle (~0.6 L/h @ 850 rpm) → ~0 kW (rounds to 0)
    const idle = sportOutput({ rpm: 850, engineLoadPct: 50, fuelRateLph: 0.6 });
    assert.equal(idle.available, true);
    assert.equal(idle.source, "fuel");
    assert.ok(idle.powerKw !== null && idle.powerKw >= 0 && idle.powerKw < 0.5);
    assert.equal(formatSportValue(idle.powerKw), "0");

    // Full load (~18.5 L/h @ 3750 rpm) → ~62–63 kW, beating engineLoadPct priority
    const fullLoad = sportOutput({
      rpm: 3750,
      engineLoadPct: 20,
      fuelRateLph: 18.5,
      engineRunning: true,
      pedals: { throttlePct: 10, brake: false, clutch: false },
    });
    assert.equal(fullLoad.available, true);
    assert.equal(fullLoad.source, "fuel");
    assert.ok(fullLoad.powerKw !== null && fullLoad.powerKw > 60 && fullLoad.powerKw <= 64);
    assert.ok(fullLoad.torqueNm !== null && fullLoad.torqueNm > 150 && fullLoad.torqueNm <= 165);

    // Overrun fuel cut (0 L/h while spinning) → exact 0 kW / 0 Nm
    const fuelCut = sportOutput({ rpm: 2600, engineLoadPct: null, fuelRateLph: 0 });
    assert.deepEqual(fuelCut, { available: true, source: "fuel", powerKw: 0, torqueNm: 0 });

    // Engine stopped (0 rpm) with fuel reading → exact 0 kW / 0 Nm
    const stopped = sportOutput({ rpm: 0, engineLoadPct: null, fuelRateLph: 0.6 });
    assert.deepEqual(stopped, { available: true, source: "fuel", powerKw: 0, torqueNm: 0 });

    // Extreme spike capped at +8% above the 1.5 dCi physical envelope (nudging into red zone)
    const capped = sportOutput({ rpm: 3750, engineLoadPct: null, fuelRateLph: 35 });
    const maxTorque = fullLoadTorqueNm(3750);
    const maxPower = (maxTorque * 3750) / KW_TORQUE_DIVISOR;
    assert.equal(capped.source, "fuel");
    assert.ok(capped.powerKw !== null && Math.abs(capped.powerKw - maxPower * 1.08) < 1e-6);
    assert.ok(capped.torqueNm !== null && Math.abs(capped.torqueNm - maxTorque * 1.08) < 1e-6);
  });

  test("Priority 2 (OBD load fallback): scales torque and power linearly with engine load and clamps load to [0, 100]", () => {
    const half = sportOutput({
      rpm: 1900,
      engineLoadPct: 50,
      fuelRateLph: null,
      engineRunning: true,
      pedals: { throttlePct: 90, brake: false, clutch: false },
    });
    assert.equal(half.available, true);
    assert.equal(half.source, "load");
    assert.equal(half.torqueNm, 100);
    assert.ok(half.powerKw !== null && Math.abs(half.powerKw - (100 * 1900) / KW_TORQUE_DIVISOR) < 1e-9);

    const under = sportOutput({ rpm: 1900, engineLoadPct: -25 });
    assert.deepEqual(under, { available: true, source: "load", powerKw: 0, torqueNm: 0 });

    const over = sportOutput({ rpm: 1900, engineLoadPct: 140 });
    const full = sportOutput({ rpm: 1900, engineLoadPct: 100 });
    assert.deepEqual(over, full);
  });

  test("Priority 3 (CAN throttle fallback): estimates output from throttlePct when engineRunning is true", () => {
    const cruise = sportOutput({
      rpm: 1900,
      engineLoadPct: null,
      fuelRateLph: null,
      engineRunning: true,
      pedals: { throttlePct: 50, brake: false, clutch: false },
    });
    assert.equal(cruise.available, true);
    assert.equal(cruise.source, "throttle");
    assert.equal(cruise.torqueNm, 100);
    assert.ok(cruise.powerKw !== null && Math.abs(cruise.powerKw - (100 * 1900) / KW_TORQUE_DIVISOR) < 1e-9);

    const clampedHigh = sportOutput({
      rpm: 1900,
      engineLoadPct: null,
      engineRunning: true,
      pedals: { throttlePct: 130, brake: false, clutch: false },
    });
    assert.equal(clampedHigh.source, "throttle");
    assert.equal(clampedHigh.torqueNm, 200);
  });

  test("reports 0 kW and 0 Nm when engine is stopped (0 rpm) with a valid load reading", () => {
    assert.deepEqual(sportOutput({ rpm: 0, engineLoadPct: 25 }), {
      available: true,
      source: "load",
      powerKw: 0,
      torqueNm: 0,
    });
    assert.deepEqual(sportOutput({ rpm: -100, engineLoadPct: 25 }), {
      available: true,
      source: "load",
      powerKw: 0,
      torqueNm: 0,
    });
  });

  test("peak-hold retains highest values, preserves reference when unchanged, and ignores unavailable readings", () => {
    const idle = nextSportPeaks(EMPTY_SPORT_PEAKS, {
      available: false,
      source: null,
      powerKw: null,
      torqueNm: null,
    });
    assert.equal(idle, EMPTY_SPORT_PEAKS);

    const first = nextSportPeaks(EMPTY_SPORT_PEAKS, {
      available: true,
      source: "fuel",
      powerKw: 24.4,
      torqueNm: 150,
    });
    assert.deepEqual(first, { powerKw: 24.4, torqueNm: 150 });

    const lower = nextSportPeaks(first, {
      available: true,
      source: "load",
      powerKw: 12,
      torqueNm: 80,
    });
    assert.equal(lower, first);

    const higherTorqueOnly = nextSportPeaks(first, {
      available: true,
      source: "throttle",
      powerKw: 20,
      torqueNm: 195,
    });
    assert.deepEqual(higherTorqueOnly, { powerKw: 24.4, torqueNm: 195 });

    const droppedSignal = nextSportPeaks(higherTorqueOnly, {
      available: false,
      source: null,
      powerKw: null,
      torqueNm: null,
    });
    assert.equal(droppedSignal, higherTorqueOnly);
  });

  test("formats values as rounded integers and falls back to `--` when absent", () => {
    assert.equal(formatSportValue(null), NO_READING);
    assert.equal(formatSportValue(Number.NaN), NO_READING);
    assert.equal(formatSportValue(0), "0");
    assert.equal(formatSportValue(62.99), "63");
    assert.equal(formatSportValue(199.4), "199");
  });

  test("stableRoundedValue prevents ±1 flicker near half-integer boundaries", () => {
    assert.equal(stableRoundedValue(null, 34.4), 34);
    assert.equal(stableRoundedValue(34, 34.7), 34, "holds 34 inside the 0.5 + 0.35 deadband");
    assert.equal(stableRoundedValue(34, 34.9), 35, "steps cleanly once past 34.85");
    assert.equal(stableRoundedValue(35, 34.3), 35, "holds 35 until below 34.15");
    assert.equal(stableRoundedValue(35, 34.1), 34);
    assert.equal(stableRoundedValue(34, null), null);
  });
});

describe("car sport: 270° gauge geometry", () => {
  test("dial constants and specs match the 1.5 dCi 86 CV ratings", () => {
    assert.equal(GAUGE_START_DEG, -135);
    assert.equal(GAUGE_END_DEG, 135);
    assert.equal(GAUGE_SWEEP_DEG, 270);
    assert.deepEqual(
      { max: SPORT_GAUGES.power.max, rated: SPORT_GAUGES.power.rated, step: SPORT_GAUGES.power.step },
      { max: 70, rated: 63, step: 10 },
    );
    assert.deepEqual(
      { max: SPORT_GAUGES.torque.max, rated: SPORT_GAUGES.torque.rated, step: SPORT_GAUGES.torque.step },
      { max: 220, rated: 200, step: 40 },
    );
  });

  test("gaugeAngle maps [0, max] onto [-135°, +135°] and clamps out-of-range inputs", () => {
    assert.equal(gaugeAngle(0, 70), -135);
    assert.equal(gaugeAngle(35, 70), 0);
    assert.equal(gaugeAngle(70, 70), 135);

    assert.equal(gaugeAngle(-10, 70), -135);
    assert.equal(gaugeAngle(100, 70), 135);
    assert.equal(gaugeAngle(Number.NaN, 70), -135);
    assert.equal(gaugeAngle(25, 0), -135);
  });

  test("polarPoint places 0° at 12 o'clock and sweeps clockwise", () => {
    const top = polarPoint(100, 100, 50, 0);
    assert.ok(Math.abs(top.x - 100) < 1e-9);
    assert.ok(Math.abs(top.y - 50) < 1e-9);

    const right = polarPoint(100, 100, 50, 90);
    assert.ok(Math.abs(right.x - 150) < 1e-9);
    assert.ok(Math.abs(right.y - 100) < 1e-9);

    const left = polarPoint(100, 100, 50, -90);
    assert.ok(Math.abs(left.x - 50) < 1e-9);
    assert.ok(Math.abs(left.y - 100) < 1e-9);

    const start = polarPoint(100, 100, 50, -135);
    const end = polarPoint(100, 100, 50, 135);
    assert.ok(start.x < 100 && start.y > 100, "-135° is bottom-left");
    assert.ok(end.x > 100 && end.y > 100, "+135° is bottom-right");
    assert.ok(Math.abs(start.y - end.y) < 1e-9, "symmetric endpoints share y");
  });

  test("arcPath sets largeArcFlag and sweepFlag properly and returns empty string for zero span", () => {
    assert.equal(arcPath(160, 160, 135, -135, -135), "");
    assert.equal(arcPath(160, 160, 0, -135, 135), "");

    const shortArc = arcPath(160, 160, 100, -135, -45); // 90° clockwise
    assert.match(shortArc, /^M [\d.]+ [\d.]+ A 100 100 0 0 1 [\d.]+ [\d.]+$/);

    const fullSweep = arcPath(160, 160, 100, -135, 135); // 270° clockwise (> 180°)
    assert.match(fullSweep, /^M [\d.]+ [\d.]+ A 100 100 0 1 1 [\d.]+ [\d.]+$/);

    const counterClockwise = arcPath(160, 160, 100, 45, -45); // 90° CCW
    assert.match(counterClockwise, /^M [\d.]+ [\d.]+ A 100 100 0 0 0 [\d.]+ [\d.]+$/);
  });

  test("gaugeTicks produces the expected major labels and overRated flags for both dials", () => {
    const powerTicks = gaugeTicks(SPORT_GAUGES.power);
    assert.deepEqual(
      powerTicks.filter((t) => t.major).map((t) => t.value),
      [0, 10, 20, 30, 40, 50, 60, 70],
    );
    assert.deepEqual(
      powerTicks.filter((t) => t.overRated).map((t) => t.value),
      [65, 70],
    );

    const torqueTicks = gaugeTicks(SPORT_GAUGES.torque);
    assert.deepEqual(
      torqueTicks.filter((t) => t.major).map((t) => t.value),
      [0, 40, 80, 120, 160, 200],
    );
    assert.deepEqual(
      torqueTicks.filter((t) => t.overRated).map((t) => t.value),
      [220],
    );
  });
});

describe("car sport: needle smoothing and BMW F10 6WB label focus", () => {
  test("stepSmoothedValue approaches target smoothly and snaps cleanly within epsilon", () => {
    const first = stepSmoothedValue(0, 100, 16, 155, 0.05);
    assert.equal(first.settled, false);
    assert.ok(first.value > 5 && first.value < 20);

    // Repeating frames converges cleanly onto target and signals settled
    let cur = 0;
    let settled = false;
    for (let i = 0; i < 120; i++) {
      const next = stepSmoothedValue(cur, 100, 16, 155, 0.05);
      assert.ok(next.value >= cur && next.value <= 100);
      cur = next.value;
      if (next.settled) {
        settled = true;
        break;
      }
    }
    assert.equal(settled, true);
    assert.equal(cur, 100);

    // Already within epsilon snaps at once
    assert.deepEqual(stepSmoothedValue(99.97, 100, 16, 155, 0.05), { value: 100, settled: true });
  });

  test("tickLabelEmphasis magnifies and lights the tick under the needle while dimming passed numbers", () => {
    // Needle right at 30 on a step-10 dial
    const exact = tickLabelEmphasis(30, 30, 10, true);
    assert.equal(exact.focus, 1);
    assert.ok(exact.scale > 1.5);
    assert.equal(exact.opacity, 1);
    assert.equal(exact.passed, false);

    // Approaching 30 (needle at 26): partial magnification and brightness
    const near = tickLabelEmphasis(30, 26, 10, true);
    assert.ok(near.focus > 0.3 && near.focus < 1);
    assert.ok(near.scale > 1.15 && near.scale < exact.scale);

    // Already passed number outside lens (10 when needle is at 30) dims below unreached number (50)
    const passed = tickLabelEmphasis(10, 30, 10, true);
    const upcoming = tickLabelEmphasis(50, 30, 10, true);
    assert.equal(passed.focus, 0);
    assert.equal(passed.scale, 1);
    assert.equal(passed.passed, true);
    assert.equal(upcoming.passed, false);
    assert.ok(passed.opacity < upcoming.opacity, "passed numbers dim slightly compared to upcoming numbers");

    // Unavailable signal keeps all ticks quietly muted at scale 1
    const offline = tickLabelEmphasis(30, 30, 10, false);
    assert.deepEqual(offline, { focus: 0, scale: 1, opacity: 0.28, passed: false });
  });
});
