/**
 * Maintenance and deadlines: the rules, with no I/O (pure).
 *
 * An item is one thing the car needs done again and again — a service, the timing belt, the road
 * tax — due on a date, at an odometer reading, or whichever comes first. The service stores items
 * and answers them with their state worked out here; the renderer's browser mock imports this same
 * file by relative path, so the rules have one home. **Keep it free of Node imports**, or the
 * renderer build breaks.
 *
 * Dates are calendar dates (`YYYY-MM-DD`) in the car's local time: a deadline is a day, not an
 * instant, and must not move when the clock changes zone.
 */

export const MAINTENANCE_KINDS = [
  "service", "timing_belt", "brake_fluid", "coolant", "battery", "road_tax", "insurance", "inspection",
] as const;
export type MaintenanceKind = (typeof MAINTENANCE_KINDS)[number];

/** How often something comes round: every so many months, every so many km, or whichever is first. */
export interface MaintenancePlan {
  repeatMonths: number | null;
  repeatKm: number | null;
}

/**
 * What a new item starts from. Round, cautious figures to be corrected by the owner on the screen —
 * not the manufacturer's schedule.
 */
export const MAINTENANCE_CATALOGUE: Record<MaintenanceKind, MaintenancePlan> = {
  service: { repeatMonths: 12, repeatKm: 15_000 },
  timing_belt: { repeatMonths: 60, repeatKm: 120_000 },
  brake_fluid: { repeatMonths: 24, repeatKm: null },
  coolant: { repeatMonths: 48, repeatKm: null },
  battery: { repeatMonths: 48, repeatKm: null },
  road_tax: { repeatMonths: 12, repeatKm: null },
  insurance: { repeatMonths: 12, repeatKm: null },
  inspection: { repeatMonths: 24, repeatKm: null },
};

export interface MaintenanceItem extends MaintenancePlan {
  id: number;
  kind: MaintenanceKind;
  /** The day it is due, or `null` when it is due by distance only. */
  dueDate: string | null;
  /** The odometer reading it is due at, or `null` when it is due by date only. */
  dueKm: number | null;
  lastDoneDate: string | null;
  lastDoneKm: number | null;
}

/** `overdue`: past its day or its reading. `soon`: within the warning. `unset`: nothing to go by. */
export type MaintenanceStatus = "overdue" | "soon" | "ok" | "unset";

export interface MaintenanceEntry extends MaintenanceItem {
  /** Days until the due date (negative once past); `null` without a date. */
  daysLeft: number | null;
  /** Kilometres until the due reading (negative once past); `null` without one or without an odometer. */
  kmLeft: number | null;
  status: MaintenanceStatus;
}

export interface MaintenanceSummary {
  overdue: number;
  soon: number;
}

/** What `GET /api/maintenance` answers, and every change to it. */
export interface MaintenanceList {
  today: string;
  /** The car's odometer as far as the service knows, or `null` when nothing has reported one. */
  odometerKm: number | null;
  /** Most urgent first. */
  items: MaintenanceEntry[];
  /** The kinds not on the list yet. */
  available: MaintenanceKind[];
  summary: MaintenanceSummary;
}

/** What the owner may change on an item. A key left out is left alone; `null` clears it. */
export interface MaintenancePatch {
  dueDate?: string | null;
  dueKm?: number | null;
  repeatMonths?: number | null;
  repeatKm?: number | null;
}

/** An item is `soon` from this many days, or this many kilometres, before it is due. */
export const SOON_DAYS = 30;
export const SOON_KM = 1000;

export const LIMITS = {
  km: { min: 0, max: 2_000_000 },
  repeatMonths: { min: 1, max: 240 },
  repeatKm: { min: 500, max: 500_000 },
} as const;

/** Something in a request that cannot be stored; the message says what. */
export class MaintenanceInputError extends Error {}

export function isMaintenanceKind(value: unknown): value is MaintenanceKind {
  return typeof value === "string" && (MAINTENANCE_KINDS as readonly string[]).includes(value);
}

// ---------------------------------------------------------------- calendar dates

const DAY_MS = 86_400_000;
const pad = (value: number, width = 2) => String(value).padStart(width, "0");

/** The calendar date of an instant, in the local time of whoever runs this. */
export function calendarDate(at: Date): string {
  return `${pad(at.getFullYear(), 4)}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

function parts(date: string): [number, number, number] | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const check = new Date(Date.UTC(year, month - 1, day));
  const real = check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day;
  return real ? [year, month, day] : null;
}

/** A real day written `YYYY-MM-DD` (so not the 30th of February). */
export function isCalendarDate(value: unknown): value is string {
  return typeof value === "string" && parts(value) !== null;
}

const dayNumber = (date: string) => {
  const [year, month, day] = parts(date)!;
  return Math.round(Date.UTC(year, month - 1, day) / DAY_MS);
};

/** Whole days from `from` to `to`; negative when `to` is earlier. */
export function daysBetween(from: string, to: string): number {
  return dayNumber(to) - dayNumber(from);
}

/** The same day `months` later, or the last day of that month when it has no such day (31 Jan → 28 Feb). */
export function addMonths(date: string, months: number): string {
  const [year, month, day] = parts(date)!;
  const first = new Date(Date.UTC(year, month - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return `${pad(first.getUTCFullYear(), 4)}-${pad(first.getUTCMonth() + 1)}-${pad(Math.min(day, last))}`;
}

// ---------------------------------------------------------------- state

/** How an item stands today, at this odometer reading. */
export function describeItem(item: MaintenanceItem, today: string, odometerKm: number | null): MaintenanceEntry {
  const daysLeft = item.dueDate === null ? null : daysBetween(today, item.dueDate);
  const kmLeft = item.dueKm === null || odometerKm === null ? null : Math.round(item.dueKm - odometerKm);
  let status: MaintenanceStatus = "ok";
  if (daysLeft === null && kmLeft === null) status = "unset";
  else if ((daysLeft !== null && daysLeft < 0) || (kmLeft !== null && kmLeft < 0)) status = "overdue";
  else if ((daysLeft !== null && daysLeft <= SOON_DAYS) || (kmLeft !== null && kmLeft <= SOON_KM)) status = "soon";
  return { ...item, daysLeft, kmLeft, status };
}

const RANK: Record<MaintenanceStatus, number> = { overdue: 0, soon: 1, ok: 2, unset: 3 };

/** How close an entry is, days and kilometres on one scale (the warning distances are worth the same). */
function closeness(entry: MaintenanceEntry): number {
  const byDate = entry.daysLeft ?? Number.POSITIVE_INFINITY;
  const byKm = entry.kmLeft === null ? Number.POSITIVE_INFINITY : (entry.kmLeft * SOON_DAYS) / SOON_KM;
  return Math.min(byDate, byKm);
}

/** The whole list as the screen shows it: every item with its state, most urgent first. */
export function describeList(items: readonly MaintenanceItem[], today: string, odometerKm: number | null): MaintenanceList {
  const entries = items
    .map((item) => describeItem(item, today, odometerKm))
    .sort((a, b) => RANK[a.status] - RANK[b.status] || closeness(a) - closeness(b) || a.id - b.id);
  const listed = new Set(items.map((item) => item.kind));
  return {
    today,
    odometerKm,
    items: entries,
    available: MAINTENANCE_KINDS.filter((kind) => !listed.has(kind)),
    summary: {
      overdue: entries.filter((entry) => entry.status === "overdue").length,
      soon: entries.filter((entry) => entry.status === "soon").length,
    },
  };
}

// ---------------------------------------------------------------- changes

const roundKm = (km: number) => Math.round(km);

/** A new item of a kind: one interval from today, and from the odometer when there is a reading. */
export function newItem(kind: MaintenanceKind, today: string, odometerKm: number | null): Omit<MaintenanceItem, "id"> {
  const plan = MAINTENANCE_CATALOGUE[kind];
  return {
    kind,
    ...plan,
    dueDate: plan.repeatMonths === null ? null : addMonths(today, plan.repeatMonths),
    dueKm: plan.repeatKm === null || odometerKm === null ? null : roundKm(odometerKm + plan.repeatKm),
    lastDoneDate: null,
    lastDoneKm: null,
  };
}

function wholeNumber(value: unknown, field: string, limits: { min: number; max: number }): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < limits.min || value > limits.max) {
    throw new MaintenanceInputError(`${field} must be a number from ${limits.min} to ${limits.max}`);
  }
  return Math.round(value);
}

/** A patch out of a request body: only the known keys, each checked. Throws `MaintenanceInputError`. */
export function readPatch(raw: Record<string, unknown>): MaintenancePatch {
  const patch: MaintenancePatch = {};
  if ("dueDate" in raw) {
    if (raw.dueDate !== null && !isCalendarDate(raw.dueDate)) throw new MaintenanceInputError("dueDate must be a day written YYYY-MM-DD");
    patch.dueDate = raw.dueDate;
  }
  if ("dueKm" in raw) patch.dueKm = raw.dueKm === null ? null : wholeNumber(raw.dueKm, "dueKm", LIMITS.km);
  if ("repeatMonths" in raw) {
    patch.repeatMonths = raw.repeatMonths === null ? null : wholeNumber(raw.repeatMonths, "repeatMonths", LIMITS.repeatMonths);
  }
  if ("repeatKm" in raw) patch.repeatKm = raw.repeatKm === null ? null : wholeNumber(raw.repeatKm, "repeatKm", LIMITS.repeatKm);
  return patch;
}

/** An odometer reading out of a request body. Throws `MaintenanceInputError`. */
export function readOdometer(value: unknown): number {
  return wholeNumber(value, "km", LIMITS.km);
}

export function patchItem(item: MaintenanceItem, patch: MaintenancePatch): MaintenanceItem {
  return { ...item, ...patch };
}

/**
 * The item after it has been done today. What comes next depends on what it is:
 *  - with a distance interval it follows the **use** of the car — the next one is an interval from
 *    today and from the present reading (a service done late moves the next one later);
 *  - with a time interval only it is a **fixed deadline** — the next one is an interval after the
 *    old due date, however early or late it was dealt with (road tax paid on the 20th is still due
 *    on the 31st next year);
 *  - with no interval it is done for good: nothing is due any more.
 */
export function completeItem(item: MaintenanceItem, today: string, odometerKm: number | null): MaintenanceItem {
  let dueDate: string | null = null;
  if (item.repeatMonths !== null) {
    if (item.repeatKm === null && item.dueDate !== null) {
      dueDate = addMonths(item.dueDate, item.repeatMonths);
      for (let step = 2; daysBetween(today, dueDate) <= 0; step += 1) dueDate = addMonths(item.dueDate, item.repeatMonths * step);
    } else {
      dueDate = addMonths(today, item.repeatMonths);
    }
  }
  const from = odometerKm ?? item.dueKm;
  const dueKm = item.repeatKm === null || from === null ? null : roundKm(from + item.repeatKm);
  return { ...item, dueDate, dueKm, lastDoneDate: today, lastDoneKm: odometerKm === null ? null : roundKm(odometerKm) };
}
