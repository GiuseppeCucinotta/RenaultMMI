/**
 * The maintenance rules, with no service around them: what "overdue" and "soon" mean, the order of
 * the list, and — the part that is easy to get wrong — what is due next once something is done.
 */

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  addMonths, calendarDate, completeItem, daysBetween, describeItem, describeList, isCalendarDate, MAINTENANCE_CATALOGUE,
  MAINTENANCE_KINDS, MaintenanceInputError, newItem, patchItem, readOdometer, readPatch, SOON_DAYS, SOON_KM,
  type MaintenanceItem,
} from "../trip-service/maintenance/model.js";

const TODAY = "2026-12-11";

function item(change: Partial<MaintenanceItem> = {}): MaintenanceItem {
  return {
    id: 1, kind: "service", dueDate: null, dueKm: null, repeatMonths: null, repeatKm: null,
    lastDoneDate: null, lastDoneKm: null, ...change,
  };
}

describe("calendar dates", () => {
  test("a date is a real day written YYYY-MM-DD", () => {
    assert.ok(isCalendarDate("2028-02-29"));
    for (const bad of ["2027-02-29", "2026-13-01", "2026-1-5", "11/12/2026", "", null, 20261211]) {
      assert.equal(isCalendarDate(bad), false, String(bad));
    }
  });

  test("the local day of an instant, not the UTC one", () => {
    assert.equal(calendarDate(new Date(2026, 11, 11, 0, 5)), "2026-12-11");
    assert.equal(calendarDate(new Date(2026, 11, 11, 23, 55)), "2026-12-11");
  });

  test("days between two dates, across a leap day and backwards", () => {
    assert.equal(daysBetween("2026-12-11", "2026-12-11"), 0);
    assert.equal(daysBetween("2028-02-28", "2028-03-01"), 2);
    assert.equal(daysBetween("2026-12-11", "2026-12-01"), -10);
  });

  test("months later is the same day, or the month's last when it has no such day", () => {
    assert.equal(addMonths("2026-12-11", 12), "2027-12-11");
    assert.equal(addMonths("2027-01-31", 1), "2027-02-28");
    assert.equal(addMonths("2027-11-30", 3), "2028-02-29");
    assert.equal(addMonths("2026-12-11", 2), "2027-02-11");
  });
});

describe("how an item stands", () => {
  test("nothing to go by is unset — a reading it cannot be compared with included", () => {
    assert.equal(describeItem(item(), TODAY, 80_000).status, "unset");
    const byKm = describeItem(item({ dueKm: 90_000 }), TODAY, null);
    assert.deepEqual([byKm.status, byKm.kmLeft], ["unset", null]);
  });

  test("by date: fine, then soon from the warning on, overdue the day after it was due", () => {
    const on = (dueDate: string) => describeItem(item({ dueDate }), TODAY, null);
    assert.deepEqual([on("2027-06-01").status, on("2027-06-01").daysLeft], ["ok", 172]);
    assert.equal(on(addMonths(TODAY, 1)).status, "ok", "31 days away");
    assert.equal(daysBetween(TODAY, "2027-01-10"), SOON_DAYS);
    assert.equal(on("2027-01-10").status, "soon");
    assert.deepEqual([on(TODAY).status, on(TODAY).daysLeft], ["soon", 0], "due today is not late yet");
    assert.deepEqual([on("2026-12-10").status, on("2026-12-10").daysLeft], ["overdue", -1]);
  });

  test("by distance: the same, against the odometer", () => {
    const at = (odometerKm: number) => describeItem(item({ dueKm: 90_000 }), TODAY, odometerKm);
    assert.deepEqual([at(80_000).status, at(80_000).kmLeft], ["ok", 10_000]);
    assert.equal(at(90_000 - SOON_KM - 1).status, "ok");
    assert.equal(at(90_000 - SOON_KM).status, "soon");
    assert.equal(at(90_000).status, "soon");
    assert.deepEqual([at(90_001).status, at(90_001).kmLeft], ["overdue", -1]);
  });

  test("with both, whichever is worse decides", () => {
    const both = item({ dueDate: "2027-06-01", dueKm: 90_000 });
    assert.equal(describeItem(both, TODAY, 80_000).status, "ok");
    assert.equal(describeItem(both, TODAY, 89_500).status, "soon");
    assert.equal(describeItem(both, "2027-06-02", 80_000).status, "overdue");
    assert.equal(describeItem(both, "2027-06-02", null).status, "overdue", "no odometer: the date still counts");
  });
});

describe("the list", () => {
  const items = [
    item({ id: 1, kind: "service", dueDate: "2027-09-01", dueKm: 95_000 }),
    item({ id: 2, kind: "road_tax", dueDate: "2026-11-30" }),
    item({ id: 3, kind: "insurance", dueDate: "2026-12-20" }),
    item({ id: 4, kind: "battery" }),
    item({ id: 5, kind: "timing_belt", dueKm: 84_600 }),
    item({ id: 6, kind: "inspection", dueDate: "2027-03-01" }),
  ];

  test("most urgent first: late, then soon (days and kilometres on one scale), then the rest, unset last", () => {
    const list = describeList(items, TODAY, 84_000);
    assert.deepEqual(list.items.map((entry) => entry.kind), ["road_tax", "insurance", "timing_belt", "inspection", "service", "battery"]);
    assert.deepEqual(list.items.map((entry) => entry.status), ["overdue", "soon", "soon", "ok", "ok", "unset"]);
    assert.deepEqual(list.summary, { overdue: 1, soon: 2 });
    assert.deepEqual([list.today, list.odometerKm], [TODAY, 84_000]);
  });

  test("what can still be added is every kind not on it", () => {
    assert.deepEqual(describeList(items, TODAY, null).available, ["brake_fluid", "coolant"]);
    assert.deepEqual(describeList([], TODAY, null).available, [...MAINTENANCE_KINDS]);
    assert.deepEqual(describeList([], TODAY, null).summary, { overdue: 0, soon: 0 });
  });
});

describe("a new item", () => {
  test("is due one interval from today, and from the odometer when there is a reading", () => {
    assert.deepEqual(newItem("service", TODAY, 84_000), {
      kind: "service", repeatMonths: 12, repeatKm: 15_000, dueDate: "2027-12-11", dueKm: 99_000, lastDoneDate: null, lastDoneKm: null,
    });
    assert.equal(newItem("service", TODAY, null).dueKm, null, "no reading: by date only until there is one");
    assert.deepEqual([newItem("road_tax", TODAY, 84_000).dueDate, newItem("road_tax", TODAY, 84_000).dueKm], ["2027-12-11", null]);
  });

  test("every kind has a plan that gives it a deadline", () => {
    for (const kind of MAINTENANCE_KINDS) {
      const plan = MAINTENANCE_CATALOGUE[kind];
      assert.ok(plan.repeatMonths !== null || plan.repeatKm !== null, kind);
      assert.notEqual(describeItem({ id: 1, ...newItem(kind, TODAY, 84_000) }, TODAY, 84_000).status, "unset", kind);
    }
  });
});

describe("changing an item", () => {
  test("a patch keeps the known keys, rounds numbers and lets null clear", () => {
    assert.deepEqual(readPatch({ action: "update", id: 3, dueDate: "2027-01-31", dueKm: 90_000.4, repeatKm: null, colour: "red" }), {
      dueDate: "2027-01-31", dueKm: 90_000, repeatKm: null,
    });
    assert.deepEqual(readPatch({}), {});
    assert.deepEqual(patchItem(item({ dueKm: 90_000, repeatKm: 15_000 }), { dueKm: null }), item({ repeatKm: 15_000 }));
  });

  test("what cannot be stored is refused, saying which field", () => {
    const refused: [Record<string, unknown>, RegExp][] = [
      [{ dueDate: "2027-02-30" }, /dueDate/], [{ dueDate: 20270131 }, /dueDate/],
      [{ dueKm: -1 }, /dueKm/], [{ dueKm: "90000" }, /dueKm/], [{ dueKm: 3_000_000 }, /dueKm/],
      [{ repeatMonths: 0 }, /repeatMonths/], [{ repeatMonths: 500 }, /repeatMonths/], [{ repeatKm: 10 }, /repeatKm/],
    ];
    for (const [raw, field] of refused) {
      assert.throws(() => readPatch(raw), (error: unknown) => error instanceof MaintenanceInputError && field.test(error.message), JSON.stringify(raw));
    }
    assert.equal(readOdometer(84_000.6), 84_001);
    for (const bad of [-5, Number.NaN, "84000", null, 5_000_000]) assert.throws(() => readOdometer(bad), MaintenanceInputError);
  });
});

describe("once it is done", () => {
  test("something that follows the car's use starts again from today and from the present reading", () => {
    const service = item({ dueDate: "2026-10-01", dueKm: 82_000, repeatMonths: 12, repeatKm: 15_000 });
    assert.deepEqual(completeItem(service, TODAY, 84_300), {
      ...service, dueDate: "2027-12-11", dueKm: 99_300, lastDoneDate: TODAY, lastDoneKm: 84_300,
    });
  });

  test("a fixed deadline keeps its day, however early or late it was dealt with", () => {
    const tax = item({ kind: "road_tax", dueDate: "2027-01-31", repeatMonths: 12 });
    assert.equal(completeItem(tax, "2027-01-20", null).dueDate, "2028-01-31", "paid early");
    assert.equal(completeItem(tax, "2027-02-05", null).dueDate, "2028-01-31", "paid late");
    assert.equal(completeItem(tax, "2029-03-01", null).dueDate, "2030-01-31", "forgotten for years: the next one still to come");
    assert.equal(completeItem(tax, "2028-01-31", null).dueDate, "2029-01-31", "on the very day of the next one");
    const leap = item({ kind: "insurance", dueDate: "2028-02-29", repeatMonths: 12 });
    assert.equal(completeItem(leap, "2029-03-05", null).dueDate, "2030-02-28", "the 29th where there is none");
  });

  test("a fixed deadline with no date yet starts from today", () => {
    assert.equal(completeItem(item({ kind: "inspection", repeatMonths: 24 }), TODAY, null).dueDate, "2028-12-11");
  });

  test("by distance without an odometer, the next reading is counted from the old one", () => {
    const belt = item({ kind: "timing_belt", dueKm: 120_000, repeatKm: 120_000 });
    assert.deepEqual(
      [completeItem(belt, TODAY, null).dueKm, completeItem(belt, TODAY, null).lastDoneKm, completeItem(belt, TODAY, null).dueDate],
      [240_000, null, null],
    );
    assert.equal(completeItem(item({ repeatKm: 15_000 }), TODAY, null).dueKm, null, "nothing to count from");
  });

  test("with no interval it is done for good", () => {
    const once = completeItem(item({ dueDate: "2026-12-01", dueKm: 80_000 }), TODAY, 84_000);
    assert.deepEqual([once.dueDate, once.dueKm, once.lastDoneDate], [null, null, TODAY]);
    assert.equal(describeItem(once, TODAY, 84_000).status, "unset");
  });
});
