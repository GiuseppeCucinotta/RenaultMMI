import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { CAR_SECTIONS } from "@/components/views/car/sections";
import { getMessage } from "@/i18n";
import {
  activeSection, duplicateSectionIds, partTones, sectionRail, shownOpen, stageTarget, toneChanges, viewPose,
  type CarSectionMeta,
} from "@/lib/car/sections";
import { driveAt, VEHICLE_PRESET_IDS, VEHICLE_PRESETS } from "@/lib/car/simulate";
import {
  fuelLevelPercent, issueParts, NO_READING, normalizeVehicle, openOpenings, PARKED_VEHICLE, READOUT_IDS, VEHICLE_LIGHT_IDS,
  vehicleIssues, vehicleReadouts, vehicleScene, type VehicleState,
} from "@/lib/car/vehicle";
import { PRESETS } from "@/lib/wireframe/camera";
import { LIGHT_IDS, OPENING_IDS, SUBJECTS } from "@/lib/wireframe/manifest";
import { stagePixelRatio, stageSupersample } from "@/lib/wireframe/props";
import { QUALITY, QUALITY_TIERS } from "@/lib/wireframe/quality";

const SECTIONS: CarSectionMeta[] = [
  { id: "overview", labelKey: "k.overview", stage: { view: { subject: "overview" } } },
  { id: "doors", labelKey: "k.doors", stage: { view: { subject: "doors" } } },
  { id: "side", labelKey: "k.side", stage: { view: { preset: "side" }, highlight: ["wheel_fl"] } },
  { id: "diagnostics", labelKey: "k.diagnostics", stage: null },
];

const with_ = (change: Partial<VehicleState>): VehicleState => ({ ...PARKED_VEHICLE, ...change });

describe("car sections: which one is up", () => {
  test("the section asked for is the active one", () => {
    assert.equal(activeSection(SECTIONS, "doors")?.id, "doors");
  });

  test("an unknown id, or none, falls back to the first section", () => {
    assert.equal(activeSection(SECTIONS, "nope")?.id, "overview");
    assert.equal(activeSection(SECTIONS, null)?.id, "overview");
  });

  test("an empty list has no active section", () => {
    assert.equal(activeSection([], "doors"), null);
    assert.deepEqual(sectionRail([], "doors", (key) => key), []);
  });

  test("the rail lists every section in order, translated, with exactly one active", () => {
    const rail = sectionRail(SECTIONS, "side", (key) => key.toUpperCase());
    assert.deepEqual(rail.map((item) => item.id), ["overview", "doors", "side", "diagnostics"]);
    assert.deepEqual(rail.map((item) => item.label), ["K.OVERVIEW", "K.DOORS", "K.SIDE", "K.DIAGNOSTICS"]);
    assert.deepEqual(rail.filter((item) => item.active).map((item) => item.id), ["side"]);
  });

  test("the rail marks the fallback section when the id is unknown", () => {
    const rail = sectionRail(SECTIONS, "nope", (key) => key);
    assert.deepEqual(rail.filter((item) => item.active).map((item) => item.id), ["overview"]);
  });

  test("a repeated id is reported once", () => {
    assert.deepEqual(duplicateSectionIds(SECTIONS), []);
    assert.deepEqual(duplicateSectionIds([...SECTIONS, SECTIONS[1], SECTIONS[1]]), ["doors"]);
  });
});

describe("car sections: how the car is shown", () => {
  test("a view is a subject of the model, a stock view or any pose", () => {
    const pose = { position: [1, 2, 3], target: [0, 0, 0] } as const;
    assert.deepEqual(viewPose({ subject: "tyres" }), SUBJECTS.tyres.view);
    assert.deepEqual(viewPose({ preset: "rear34" }), PRESETS.rear34);
    assert.deepEqual(viewPose({ pose: { position: [...pose.position], target: [...pose.target] } }), pose);
  });

  test("a subject brings its own parts to make stand out", () => {
    const target = stageTarget({ view: { subject: "doors" } });
    assert.deepEqual(target.pose, SUBJECTS.doors.view);
    assert.deepEqual(target.highlight, SUBJECTS.doors.parts);
  });

  test("a section's own highlight wins over the subject's, and an empty one means nothing stands out", () => {
    assert.deepEqual(stageTarget({ view: { subject: "doors" }, highlight: ["tailgate"] }).highlight, ["tailgate"]);
    assert.deepEqual(stageTarget({ view: { subject: "doors" }, highlight: [] }).highlight, []);
  });

  test("a stock view or a bare pose highlights nothing by itself", () => {
    assert.deepEqual(stageTarget({ view: { preset: "side" } }).highlight, []);
  });

  test("a panel can move the camera: what stands out follows the subject being looked at", () => {
    const spec = { view: { subject: "lights_front" } } as const;
    const rear = stageTarget(spec, { subject: "lights_rear" });
    assert.deepEqual(rear.pose, SUBJECTS.lights_rear.view);
    assert.deepEqual(rear.highlight, SUBJECTS.lights_rear.parts);

    const side = stageTarget(spec, { preset: "side" });
    assert.deepEqual(side.pose, PRESETS.side);
    assert.deepEqual(side.highlight, []);
  });

  test("a section that chose what stands out keeps its choice wherever the panel points the camera", () => {
    const quiet = { view: { subject: "lights_front" }, highlight: [] } as const;
    assert.deepEqual(stageTarget(quiet, { subject: "lights_rear" }).highlight, []);
    const tyre = { view: { preset: "side" }, highlight: ["wheel_fl"] } as const;
    assert.deepEqual(stageTarget(tyre, { subject: "tyres" }).highlight, ["wheel_fl"]);
    assert.deepEqual(stageTarget(tyre, { subject: "tyres" }).pose, SUBJECTS.tyres.view);
  });

  test("the car can be turned by hand unless the section's picture is still", () => {
    assert.equal(stageTarget({ view: { preset: "side" } }).still, false);
    assert.equal(stageTarget({ view: { preset: "side" }, still: true }).still, true);
    assert.equal(stageTarget({ view: { preset: "side" }, still: true }, { preset: "top" }).still, true);
  });

  test("a section can hold something open on the model, whatever the car reports", () => {
    assert.deepEqual(stageTarget({ view: { preset: "side" } }).open, []);
    assert.deepEqual(stageTarget({ view: { preset: "side" }, open: ["bonnet"] }).open, ["bonnet"]);
    const car = { ...PARKED_VEHICLE.open, door_fl: true };
    assert.equal(shownOpen(car, []), car, "nothing held: the car's own state, untouched");
    assert.deepEqual(shownOpen(car, ["bonnet"]), { ...car, bonnet: true });
    assert.equal(car.bonnet, false, "the car's state is not written to");
  });

  test("a problem shows over a part that merely stands out", () => {
    const tones = partTones(["door_fl", "door_fr"], ["door_fr", "tailgate"]);
    assert.deepEqual([...tones], [["door_fl", "accent"], ["door_fr", "warning"], ["tailgate", "warning"]]);
  });

  test("changing tones touches only the parts that differ, and puts back the ones that drop out", () => {
    const before = partTones(["door_fl", "door_fr"], ["tailgate"]);
    const after = partTones(["door_fr"], ["door_fr", "bonnet"]);
    assert.deepEqual(
      toneChanges(before, after).sort(),
      [["bonnet", "warning"], ["door_fl", "normal"], ["door_fr", "warning"], ["tailgate", "normal"]],
    );
    assert.deepEqual(toneChanges(after, after), []);
    assert.deepEqual(toneChanges(new Map(), new Map()), []);
  });

  test("the car is drawn larger than it is shown, by exactly what a stage's pixel ratio asks for", () => {
    assert.equal(stageSupersample(1, "high"), 2, "the 1:1 panel of the car: twice over");
    assert.equal(stageSupersample(1, "low"), 1);
    for (const tier of QUALITY_TIERS) {
      for (const dpr of [1, 1.5, 2, 3]) {
        const drawn = Math.min(dpr, QUALITY[tier].pixelRatioCap) * stageSupersample(dpr, tier);
        assert.ok(Math.abs(drawn - stagePixelRatio(dpr, tier)) < 1e-9, `${tier} at ${dpr}`);
      }
    }
  });
});

describe("the vehicle state", () => {
  test("a parked car shows everything shut and every lamp off", () => {
    const scene = vehicleScene(PARKED_VEHICLE);
    assert.deepEqual(Object.keys(scene.open).sort(), [...OPENING_IDS].sort());
    assert.deepEqual(Object.keys(scene.lights).sort(), [...LIGHT_IDS].sort());
    assert.ok(Object.values(scene.open).every((open) => !open));
    assert.ok(Object.values(scene.lights).every((level) => level === 0));
  });

  test("an open door and a lit lamp reach the model, and nothing else changes", () => {
    const state = with_({
      open: { ...PARKED_VEHICLE.open, door_rl: true },
      lights: { ...PARKED_VEHICLE.lights, low_beam: true },
    });
    const scene = vehicleScene(state);
    assert.deepEqual(openOpenings(state), ["door_rl"]);
    assert.equal(scene.open.door_rl, true);
    assert.equal(scene.lights.low_beam, 1);
    assert.equal(Object.values(scene.lights).filter((level) => level > 0).length, 1);
  });

  test("reverse lamps follow the gear, brake lamps follow the brake pedal, and steering drives the front wheels", () => {
    const rev = vehicleScene(with_({ reverseGear: true }));
    assert.equal(rev.lights.reverse, 1);
    assert.equal(rev.lights.brake, 0);
    assert.equal(rev.steerRadians, 0);

    const brakingAndLeft = vehicleScene(with_({
      pedals: { throttlePct: 0, brake: true, clutch: false },
      steeringAngleDeg: -160,
    }));
    assert.equal(brakingAndLeft.lights.brake, 1);
    assert.ok(brakingAndLeft.steerRadians > 0, "negative CAN steering angle (left) maps to positive left-turn radians");
  });

  test("fuelLevelPercent maps CAN FUEL_LEVEL_RAW into 0..100% or null when absent", () => {
    assert.equal(fuelLevelPercent(null), null);
    assert.equal(fuelLevelPercent(0), 0);
    assert.equal(fuelLevelPercent(28), 50);
    assert.equal(fuelLevelPercent(56), 100);
    assert.equal(fuelLevelPercent(90), 100);
    assert.equal(fuelLevelPercent(-5), 0);
  });

  test("every lamp the car reports is a lamp of the model", () => {
    for (const id of VEHICLE_LIGHT_IDS) assert.ok((LIGHT_IDS as readonly string[]).includes(id), id);
  });
});

describe("what is wrong with the car", () => {
  test("a parked car has nothing wrong, whatever is open, lit, pulled or unfastened", () => {
    assert.deepEqual(vehicleIssues(PARKED_VEHICLE), []);
    assert.deepEqual(vehicleIssues(VEHICLE_PRESETS.allOpen), [], "an open door on a parked car is a state, not a fault");
    assert.deepEqual(vehicleIssues(with_({ lights: { ...PARKED_VEHICLE.lights, high_beam: true, fog_rear: true } })), []);
  });

  test("moving with something open is one problem each, shown on its own part", () => {
    const issues = vehicleIssues(with_({ speedKmh: 30, open: { ...PARKED_VEHICLE.open, door_fr: true, tailgate: true, bonnet: true } }));
    assert.equal(issues.length, 3);
    assert.deepEqual(issueParts(issues), ["bonnet", "door_fr", "tailgate"]);
  });

  test("the belt and the handbrake are the instrument cluster's business: giving the car speed alone is no problem", () => {
    assert.deepEqual(vehicleIssues(with_({ speedKmh: 12 })), []);
    assert.deepEqual(vehicleIssues(with_({ speedKmh: 120, seatbelt: false, parkingBrake: true })), []);
  });
});

describe("live readings", () => {
  test("every reading is listed once, in order", () => {
    assert.deepEqual(vehicleReadouts(PARKED_VEHICLE).map((readout) => readout.id), [...READOUT_IDS]);
  });

  test("a reading nobody reports is a dash, never a zero", () => {
    const parked = Object.fromEntries(vehicleReadouts(PARKED_VEHICLE).map((r) => [r.id, r.value]));
    assert.deepEqual(parked, {
      rpm: "0", speed: "0", engineLoad: NO_READING, coolantTemp: NO_READING, intakeTemp: NO_READING, battery: NO_READING,
    });
  });

  test("whole numbers, except the battery to a tenth of a volt", () => {
    const state = with_({ rpm: 2249.6, speedKmh: 50.4, engineLoadPct: 0, coolantTempC: -4.5, intakeTempC: 28, batteryVolts: 14 });
    const shown = Object.fromEntries(vehicleReadouts(state).map((r) => [r.id, `${r.value} ${r.unit}`]));
    assert.deepEqual(shown, {
      rpm: "2250 rpm", speed: "50 km/h", engineLoad: "0 %", coolantTemp: "-5 °C", intakeTemp: "28 °C", battery: "14.0 V",
    });
  });
});

describe("a state that crossed a process boundary", () => {
  test("a well-formed state comes back as it is", () => {
    for (const id of VEHICLE_PRESET_IDS) assert.deepEqual(normalizeVehicle(VEHICLE_PRESETS[id]), VEHICLE_PRESETS[id]);
    assert.deepEqual(normalizeVehicle(JSON.parse(JSON.stringify(VEHICLE_PRESETS.driving))), VEHICLE_PRESETS.driving);
  });

  test("anything that is not a state is a parked car", () => {
    for (const junk of [undefined, null, 3, "car", [], {}]) assert.deepEqual(normalizeVehicle(junk), PARKED_VEHICLE);
  });

  test("bad fields fall back one by one, unknown ones are dropped", () => {
    const state = normalizeVehicle({
      open: { door_fl: true, door_fr: "yes", sunroof: true },
      lights: null,
      climate: { airConditioning: true, fanActive: "high", heatedSeats: true },
      parkingBrake: false,
      speedKmh: -30,
      rpm: Number.NaN,
      coolantTempC: "hot",
      batteryVolts: 12.4,
      wings: 2,
    });
    assert.deepEqual(state, with_({
      open: { ...PARKED_VEHICLE.open, door_fl: true },
      climate: { ...PARKED_VEHICLE.climate, airConditioning: true },
      parkingBrake: false,
      speedKmh: 0,
      batteryVolts: 12.4,
    }));
  });
});

describe("made-up cars for the debug panel", () => {
  test("the presets are what their names say", () => {
    assert.equal(VEHICLE_PRESETS.parked, PARKED_VEHICLE);
    assert.deepEqual(vehicleIssues(VEHICLE_PRESETS.driving), [], "a normal drive has nothing wrong");
    assert.ok(vehicleReadouts(VEHICLE_PRESETS.driving).every((readout) => readout.value !== NO_READING));
    assert.deepEqual(openOpenings(VEHICLE_PRESETS.allOpen), [...OPENING_IDS]);
  });

  test("a drive changes only the readings, keeps them plausible, and the same moment gives the same car", () => {
    const start = with_({ open: { ...PARKED_VEHICLE.open, tailgate: true }, seatbelt: true });
    for (let seconds = 0; seconds < 120; seconds += 0.25) {
      const car = driveAt(start, seconds);
      assert.deepEqual(car.open, start.open);
      assert.deepEqual(car.lights, start.lights);
      assert.equal(car.seatbelt, true);
      assert.equal(car.engineRunning, true);
      assert.ok(car.speedKmh > 0 && car.speedKmh < 130, `speed ${car.speedKmh}`);
      assert.ok(car.rpm >= 800 && car.rpm <= 4000, `rpm ${car.rpm}`);
      assert.ok(car.engineLoadPct! >= 0 && car.engineLoadPct! <= 100, `load ${car.engineLoadPct}`);
      assert.ok(car.batteryVolts! > 13 && car.batteryVolts! < 15);
      assert.ok(car.fuelRateLph !== null && car.fuelRateLph >= 0 && car.fuelRateLph < 20);
      assert.ok(car.wheelSpeedsKmh !== null);
    }
    assert.deepEqual(driveAt(start, 42.5), driveAt(start, 42.5));
    assert.notDeepEqual(driveAt(start, 3), driveAt(start, 9));
  });
});

describe("the sections the Car app ships", () => {
  test("every id is used once", () => {
    assert.ok(CAR_SECTIONS.length > 0);
    assert.deepEqual(duplicateSectionIds(CAR_SECTIONS), []);
  });

  test("every section has a name in both languages", () => {
    for (const section of CAR_SECTIONS) {
      for (const locale of ["en", "it"] as const) {
        assert.ok(getMessage(locale, section.labelKey), `${section.id} has no ${locale} name`);
      }
    }
  });

  test("every section shows something: the car, a panel, or both", () => {
    for (const section of CAR_SECTIONS) {
      assert.ok(section.stage !== null || section.Panel !== undefined, `${section.id} would be an empty screen`);
      if (section.stage) assert.ok(stageTarget(section.stage).pose, section.id);
    }
  });
});
