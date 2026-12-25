import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { getMessage } from "@/i18n";
import {
  dueParts, formatDate, formatKm, MAINTENANCE_KINDS, MaintenanceInputError, overdueCount, shiftDate, shiftNumber, startValue,
} from "@/lib/car/maintenance";
import {
  applyMaintenanceChange, mockList, parseMockState, seedMaintenance, setMockOdometer,
} from "@/lib/car/maintenance-mock";
import { dueText, KIND_LABEL } from "@/components/views/car/maintenance/wording";

const TODAY = "2026-12-11";
const say = (locale: "en" | "it") => (key: string, params: Record<string, string | number> = {}) =>
  Object.entries(params).reduce((text, [name, value]) => text.replace(`{${name}}`, String(value)), getMessage(locale, key) ?? key);

describe("how far away something is", () => {
  test("nothing due says nothing", () => {
    assert.deepEqual(dueParts({ daysLeft: null, kmLeft: null }), []);
  });

  test("days up to two months, then whole months, then whole years — never more than is left", () => {
    const unit = (daysLeft: number) => {
      const [part] = dueParts({ daysLeft, kmLeft: null });
      return `${part.late ? "late " : ""}${part.count} ${part.unit}`;
    };
    assert.equal(unit(0), "0 today");
    assert.equal(unit(1), "1 day");
    assert.equal(unit(59), "59 day");
    assert.equal(unit(60), "1 month");
    assert.equal(unit(365), "11 month");
    assert.equal(unit(366), "12 month");
    assert.equal(unit(729), "23 month");
    assert.equal(unit(731), "2 year");
    assert.equal(unit(1826), "4 year");
    assert.equal(unit(1827), "5 year");
    assert.equal(unit(-1), "late 1 day");
    assert.equal(unit(-100), "late 3 month");
  });

  test("the date comes first, the distance after it, each late on its own", () => {
    assert.deepEqual(dueParts({ daysLeft: 12, kmLeft: -340 }), [
      { unit: "day", count: 12, late: false }, { unit: "km", count: 340, late: true },
    ]);
  });

  test("in words, in both languages", () => {
    const entry = { daysLeft: 95, kmLeft: 4200 };
    assert.equal(dueText(entry, say("en"), "en"), "in 3 months · in 4,200 km");
    assert.equal(dueText(entry, say("it"), "it"), "tra 3 mesi · tra 4.200 km");
    assert.equal(dueText({ daysLeft: -1, kmLeft: null }, say("en"), "en"), "1 day late");
    assert.equal(dueText({ daysLeft: -1, kmLeft: null }, say("it"), "it"), "in ritardo di 1 giorno");
    assert.equal(dueText({ daysLeft: 0, kmLeft: null }, say("it"), "it"), "oggi");
    assert.equal(dueText({ daysLeft: null, kmLeft: null }, say("en"), "en"), "no deadline");
  });

  test("every kind has a name in both languages", () => {
    for (const kind of MAINTENANCE_KINDS) {
      for (const locale of ["en", "it"] as const) assert.ok(getMessage(locale, KIND_LABEL[kind]), `${kind} in ${locale}`);
    }
  });

  test("dates and distances are written the way the language writes them", () => {
    assert.equal(formatDate("2027-01-31", "en"), "Jan 31, 2027");
    assert.equal(formatDate("2027-01-31", "it"), "31 gen 2027");
    assert.equal(formatDate("soon", "en"), "soon");
    assert.equal(formatKm(84_000.4, "en"), "84,000");
    assert.equal(formatKm(84_000.4, "it"), "84.000");
  });

  test("only what is overdue is a problem for the status line", () => {
    assert.equal(overdueCount(null), 0);
    assert.equal(overdueCount({ summary: { overdue: 2, soon: 5 } }), 2);
  });
});

describe("the editor's steps", () => {
  test("a date steps by a day, a month or a year, and a month's end stays in its month", () => {
    assert.equal(shiftDate("2026-12-31", "day", 1), "2027-01-01");
    assert.equal(shiftDate("2027-03-01", "day", -1), "2027-02-28");
    assert.equal(shiftDate("2027-01-31", "month", 1), "2027-02-28");
    assert.equal(shiftDate("2027-01-31", "month", -2), "2026-11-30");
    assert.equal(shiftDate("2028-02-29", "year", 1), "2029-02-28");
  });

  test("a number steps along its grid, from wherever it was, and stops at what the service accepts", () => {
    assert.equal(shiftNumber("dueKm", 99_000, 1), 99_500);
    assert.equal(shiftNumber("dueKm", 99_300, 1), 99_500);
    assert.equal(shiftNumber("dueKm", 99_300, -1), 99_000);
    assert.equal(shiftNumber("dueKm", 0, -1), 0);
    assert.equal(shiftNumber("dueKm", 2_000_000, 1), 2_000_000);
    assert.equal(shiftNumber("repeatMonths", 1, -1), 1);
    assert.equal(shiftNumber("repeatMonths", 240, 1), 240);
    assert.equal(shiftNumber("repeatKm", 1000, -1), 1000);
    assert.equal(shiftNumber("repeatKm", 15_000, 1), 16_000);
  });

  test("a field switched on starts one interval away", () => {
    const item = { repeatMonths: 24, repeatKm: 15_000 };
    assert.equal(startValue("dueDate", item, TODAY, 84_000), "2028-12-11");
    assert.equal(startValue("dueKm", item, TODAY, 84_210), 99_500);
    assert.equal(startValue("dueKm", { repeatMonths: null, repeatKm: null }, TODAY, null), 10_000);
    assert.equal(startValue("dueDate", { repeatMonths: null, repeatKm: null }, TODAY, null), "2027-12-11");
    assert.equal(startValue("repeatMonths", item, TODAY, null), 12);
    assert.equal(startValue("repeatKm", item, TODAY, null), 10_000);
  });
});

describe("the list without a service", () => {
  test("the seed shows the screen working and cries no wolf", () => {
    const list = mockList(seedMaintenance(TODAY), TODAY);
    assert.equal(list.items.length, 4);
    assert.equal(list.summary.overdue, 0);
    assert.ok(list.summary.soon >= 1);
    assert.equal(list.odometerKm, 84_000);
  });

  test("it changes by the same rules as the service", () => {
    let state = seedMaintenance(TODAY);
    state = applyMaintenanceChange(state, { action: "add", kind: "battery" }, TODAY);
    const battery = state.items.find((item) => item.kind === "battery")!;
    assert.deepEqual([battery.id, battery.dueDate, state.nextId], [5, "2030-12-11", 6]);

    state = applyMaintenanceChange(state, { action: "update", id: battery.id, dueDate: "2026-12-01" }, TODAY);
    assert.equal(mockList(state, TODAY).summary.overdue, 1);
    state = applyMaintenanceChange(state, { action: "done", id: battery.id }, TODAY);
    assert.deepEqual([mockList(state, TODAY).summary.overdue, state.items.find((item) => item.id === battery.id)!.dueDate], [0, "2030-12-01"]);

    state = setMockOdometer(state, 200_000);
    assert.ok(mockList(state, TODAY).summary.overdue >= 2, "the service and the belt are long past");
    state = applyMaintenanceChange(state, { action: "remove", id: battery.id }, TODAY);
    assert.ok(mockList(state, TODAY).available.includes("battery"));
  });

  test("what the service would refuse is refused, and changes nothing", () => {
    const state = seedMaintenance(TODAY);
    const refused = [
      () => applyMaintenanceChange(state, { action: "add", kind: "service" }, TODAY),
      () => applyMaintenanceChange(state, { action: "add", kind: "flux_capacitor" }, TODAY),
      () => applyMaintenanceChange(state, { action: "update", id: 1, dueKm: -5 }, TODAY),
      () => applyMaintenanceChange(state, { action: "done", id: 99 }, TODAY),
      () => applyMaintenanceChange(state, { action: "remove", id: 99 }, TODAY),
      () => setMockOdometer(state, "far"),
    ];
    for (const attempt of refused) assert.throws(attempt, MaintenanceInputError);
    assert.deepEqual(state, seedMaintenance(TODAY));
  });

  test("a stored state is read back whole, and anything else is dropped", () => {
    const state = seedMaintenance(TODAY);
    assert.deepEqual(parseMockState(JSON.stringify(state)), state);
    for (const junk of [null, "", "{", "[]", '{"items":[{"id":1,"kind":"wings"}],"nextId":2,"odometerKm":null}', '{"items":[],"odometerKm":null}']) {
      assert.equal(parseMockState(junk), null, String(junk));
    }
  });
});
