import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { getMessage, type TranslationKey } from "@/i18n";
import {
  ECOMETER_MAX_LPH,
  ELECTRICAL_CONSUMER_IDS,
  ELECTRICAL_CONSUMERS,
  NOMINAL_VOLTAGE,
  ecoRatioFor,
  evaluateElectricalLoads,
  formatExtraFuel,
  loadSeverityFor,
  type ElectricalConsumerId,
} from "@/lib/car/electrical-loads";
import { PARKED_VEHICLE, type VehicleState } from "@/lib/car/vehicle";

const withVehicle = (change: Partial<VehicleState>): VehicleState => ({
  ...PARKED_VEHICLE,
  ...change,
});

const withConsumer = (id: ElectricalConsumerId, base: VehicleState = PARKED_VEHICLE): VehicleState => {
  if (id === "airConditioning" || id === "rearDefroster" || id === "fanActive") {
    return { ...base, climate: { ...base.climate, [id]: true } };
  }
  if (id === "brakeLights") {
    return { ...base, pedals: { ...base.pedals, brake: true } };
  }
  if (id === "reverseGear") {
    return { ...base, reverseGear: true };
  }
  return { ...base, lights: { ...base.lights, [id]: true } };
};

const withConsumers = (ids: readonly ElectricalConsumerId[], base: VehicleState = PARKED_VEHICLE): VehicleState =>
  ids.reduce((acc, id) => withConsumer(id, acc), base);

describe("electrical loads: parked / all-off car", () => {
  test("reports zero watts, zero amps, zero fuel draw, and idle severity", () => {
    const summary = evaluateElectricalLoads(PARKED_VEHICLE);
    assert.deepEqual(summary.active, []);
    assert.equal(summary.electricalWatts, 0);
    assert.equal(summary.mechanicalWatts, 0);
    assert.equal(summary.totalWatts, 0);
    assert.equal(summary.voltage, NOMINAL_VOLTAGE);
    assert.equal(summary.amps, 0);
    assert.equal(summary.extraFuelLph, 0);
    assert.equal(summary.ecoRatio, 0);
    assert.equal(summary.severity, "idle");
    assert.equal(summary.totalEngineFuelLph, null);
    assert.equal(summary.shareOfTotalPct, null);
    assert.equal(formatExtraFuel(summary.extraFuelLph), "+0.00");
  });
});

describe("electrical loads: individual accessories", () => {
  const EXPECTED: Record<ElectricalConsumerId, { electrical: number; mechanical: number; fuel: number }> = {
    airConditioning: { electrical: 300, mechanical: 1100, fuel: 0.45 },
    rearDefroster: { electrical: 240, mechanical: 0, fuel: 0.13 },
    fanActive: { electrical: 120, mechanical: 0, fuel: 0.06 },
    high_beam: { electrical: 110, mechanical: 0, fuel: 0.06 },
    low_beam: { electrical: 110, mechanical: 0, fuel: 0.06 },
    fog_front: { electrical: 110, mechanical: 0, fuel: 0.06 },
    brakeLights: { electrical: 63, mechanical: 0, fuel: 0.03 },
    reverseGear: { electrical: 42, mechanical: 0, fuel: 0.02 },
    position: { electrical: 25, mechanical: 0, fuel: 0.01 },
    indicator_l: { electrical: 25, mechanical: 0, fuel: 0.01 },
    indicator_r: { electrical: 25, mechanical: 0, fuel: 0.01 },
    fog_rear: { electrical: 21, mechanical: 0, fuel: 0.01 },
  };

  test("each climate, lighting, and reverse accessory produces its exact watts and fuel draw", () => {
    for (const id of ELECTRICAL_CONSUMER_IDS) {
      const expected = EXPECTED[id];
      const summary = evaluateElectricalLoads(withConsumer(id));
      assert.equal(summary.active.length, 1, id);
      assert.equal(summary.active[0].id, id);
      assert.equal(summary.electricalWatts, expected.electrical, `${id} electricalWatts`);
      assert.equal(summary.mechanicalWatts, expected.mechanical, `${id} mechanicalWatts`);
      assert.equal(summary.totalWatts, expected.electrical + expected.mechanical, `${id} totalWatts`);
      assert.equal(summary.extraFuelLph, expected.fuel, `${id} extraFuelLph`);
      assert.ok(Math.abs(summary.amps - expected.electrical / NOMINAL_VOLTAGE) < 1e-9, `${id} amps`);
    }
  });

  test("A/C mechanical belt load counts toward totalWatts but not alternator amps", () => {
    const summary = evaluateElectricalLoads(withConsumer("airConditioning", withVehicle({ batteryVolts: 14.0 })));
    assert.equal(summary.electricalWatts, 300);
    assert.equal(summary.mechanicalWatts, 1100);
    assert.equal(summary.totalWatts, 1400);
    assert.ok(Math.abs(summary.amps - 300 / 14.0) < 1e-9);
  });
});

describe("electrical loads: sorting & combined totals", () => {
  test("sorts active consumers by fuelLph descending, then totalWatts descending", () => {
    const vehicle = withConsumers([
      "fog_rear",
      "position",
      "fog_front",
      "low_beam",
      "fanActive",
      "rearDefroster",
      "airConditioning",
      "reverseGear",
      "brakeLights",
    ]);
    const summary = evaluateElectricalLoads(vehicle);
    assert.deepEqual(
      summary.active.map((c) => c.id),
      [
        "airConditioning", // 0.45 L/h, 1400 W
        "rearDefroster",   // 0.13 L/h, 240 W
        "fanActive",       // 0.06 L/h, 120 W (beats low_beam & fog_front on totalWatts)
        "low_beam",        // 0.06 L/h, 110 W
        "fog_front",       // 0.06 L/h, 110 W
        "brakeLights",     // 0.03 L/h, 63 W (sorts between fog_front and reverseGear)
        "reverseGear",     // 0.02 L/h, 42 W
        "position",        // 0.01 L/h, 25 W (beats fog_rear on totalWatts)
        "fog_rear",        // 0.01 L/h, 21 W
      ],
    );
  });

  test("sums all 12 accessories cleanly without floating-point drift", () => {
    const summary = evaluateElectricalLoads(withConsumers(ELECTRICAL_CONSUMER_IDS));
    assert.equal(summary.active.length, 12);
    assert.equal(summary.electricalWatts, 1191);
    assert.equal(summary.mechanicalWatts, 1100);
    assert.equal(summary.totalWatts, 2291);
    assert.equal(summary.extraFuelLph, 0.91);
    assert.equal(summary.ecoRatio, 0.91);
    assert.equal(summary.severity, "high");
  });
});

describe("electrical loads: voltage and amps calculation", () => {
  test("uses live batteryVolts when greater than 6 V", () => {
    const vehicle = withConsumer("rearDefroster", withVehicle({ batteryVolts: 14.4 }));
    const summary = evaluateElectricalLoads(vehicle);
    assert.equal(summary.voltage, 14.4);
    assert.ok(Math.abs(summary.amps - 240 / 14.4) < 1e-9);
  });

  test("falls back to NOMINAL_VOLTAGE when batteryVolts is null, <= 6 V, or non-finite", () => {
    for (const batteryVolts of [null, 0, 5.9, 6, -12, Number.NaN, Number.POSITIVE_INFINITY]) {
      const vehicle = withConsumer("rearDefroster", withVehicle({ batteryVolts }));
      const summary = evaluateElectricalLoads(vehicle);
      assert.equal(summary.voltage, NOMINAL_VOLTAGE, `batteryVolts=${String(batteryVolts)}`);
      assert.ok(Math.abs(summary.amps - 240 / NOMINAL_VOLTAGE) < 1e-9);
    }
  });
});

describe("electrical loads: ecoRatio clamping and severity bands", () => {
  test("ecoRatioFor clamps cleanly to [0, 1]", () => {
    assert.equal(ecoRatioFor(-0.5), 0);
    assert.equal(ecoRatioFor(0), 0);
    assert.equal(ecoRatioFor(0.25), 0.25);
    assert.equal(ecoRatioFor(ECOMETER_MAX_LPH), 1);
    assert.equal(ecoRatioFor(1.45), 1);
    assert.equal(ecoRatioFor(Number.NaN), 0);
  });

  test("loadSeverityFor matches idle / low / medium / high thresholds", () => {
    assert.equal(loadSeverityFor(0), "idle");
    assert.equal(loadSeverityFor(-0.1), "idle");
    assert.equal(loadSeverityFor(0.01), "low");
    assert.equal(loadSeverityFor(0.25), "low");
    assert.equal(loadSeverityFor(0.26), "medium");
    assert.equal(loadSeverityFor(0.6), "medium");
    assert.equal(loadSeverityFor(0.61), "high");
    assert.equal(loadSeverityFor(1.2), "high");
  });

  test("evaluateElectricalLoads hits every severity band with real vehicle combinations", () => {
    assert.equal(evaluateElectricalLoads(PARKED_VEHICLE).severity, "idle");

    // rearDefroster (0.13) + low_beam (0.06) + fanActive (0.06) = 0.25 → low
    const low = evaluateElectricalLoads(withConsumers(["rearDefroster", "low_beam", "fanActive"]));
    assert.equal(low.extraFuelLph, 0.25);
    assert.equal(low.severity, "low");

    // airConditioning (0.45) + rearDefroster (0.13) + reverseGear (0.02) = 0.60 → medium
    const medium = evaluateElectricalLoads(withConsumers(["airConditioning", "rearDefroster", "reverseGear"]));
    assert.equal(medium.extraFuelLph, 0.6);
    assert.equal(medium.severity, "medium");

    // airConditioning (0.45) + rearDefroster (0.13) + low_beam (0.06) = 0.64 → high
    const high = evaluateElectricalLoads(withConsumers(["airConditioning", "rearDefroster", "low_beam"]));
    assert.equal(high.extraFuelLph, 0.64);
    assert.equal(high.severity, "high");
  });
});

describe("electrical loads: CAN total engine fuel & share of current burn", () => {
  test("computes shareOfTotalPct at idle with A/C active (0.45 / 1.10 → 41%)", () => {
    const vehicle = withConsumer("airConditioning", withVehicle({ fuelRateLph: 1.1 }));
    const summary = evaluateElectricalLoads(vehicle);
    assert.equal(summary.totalEngineFuelLph, 1.1);
    assert.equal(summary.shareOfTotalPct, 41);
  });

  test("caps shareOfTotalPct at 100% when estimated accessory draw exceeds live engine burn", () => {
    const vehicle = withConsumers(["airConditioning", "rearDefroster"], withVehicle({ fuelRateLph: 0.4 }));
    const summary = evaluateElectricalLoads(vehicle);
    assert.equal(summary.totalEngineFuelLph, 0.4);
    assert.equal(summary.shareOfTotalPct, 100);
  });

  test("reports 0% share when engine fuel flow is known and no accessories are active", () => {
    const summary = evaluateElectricalLoads(withVehicle({ fuelRateLph: 0.75 }));
    assert.equal(summary.totalEngineFuelLph, 0.75);
    assert.equal(summary.shareOfTotalPct, 0);
  });

  test("returns null total and share when fuelRateLph is null, negative, or non-finite", () => {
    for (const fuelRateLph of [null, -0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const vehicle = withConsumer("airConditioning", withVehicle({ fuelRateLph }));
      const summary = evaluateElectricalLoads(vehicle);
      assert.equal(summary.totalEngineFuelLph, null, `fuelRateLph=${String(fuelRateLph)}`);
      assert.equal(summary.shareOfTotalPct, null, `fuelRateLph=${String(fuelRateLph)}`);
    }
  });

  test("returns null share during engine overrun fuel cut (0.0 L/h) while accessories are active", () => {
    const vehicle = withConsumers(["brakeLights", "airConditioning"], withVehicle({ fuelRateLph: 0.0 }));
    const summary = evaluateElectricalLoads(vehicle);
    assert.equal(summary.totalEngineFuelLph, 0);
    assert.equal(summary.shareOfTotalPct, null);
  });
});

describe("electrical loads: i18n coverage", () => {
  test("every consumer id and fuel summary key has a translation in both en and it", () => {
    assert.equal(Object.keys(ELECTRICAL_CONSUMERS).length, ELECTRICAL_CONSUMER_IDS.length);
    for (const id of ELECTRICAL_CONSUMER_IDS) {
      const key = `car.telemetry.electrical.consumer.${id}` as TranslationKey;
      for (const locale of ["en", "it"] as const) {
        assert.ok(getMessage(locale, key), `${key} missing in ${locale}`);
      }
    }
    for (const key of ["car.telemetry.electrical.totalFuel", "car.telemetry.electrical.shareOfTotal"] as const) {
      for (const locale of ["en", "it"] as const) {
        assert.ok(getMessage(locale, key), `${key} missing in ${locale}`);
      }
    }
  });
});
