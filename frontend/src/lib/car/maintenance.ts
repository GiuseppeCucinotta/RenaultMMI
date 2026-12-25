/**
 * Maintenance on the screen (pure): how a deadline is worded, and the small steps the editor makes.
 *
 * What is due, when, and what "overdue" means is the trip service's business
 * (`services/trip-service/maintenance/model.ts`); that file is imported here by relative path so the
 * browser mock runs the very same rules. Nothing below decides a state — it only words one.
 */
import {
  addMonths, isCalendarDate, LIMITS,
  type MaintenanceEntry, type MaintenanceItem, type MaintenanceList, type MaintenancePatch,
} from "../../../../services/trip-service/maintenance/model";

export {
  MAINTENANCE_KINDS, MaintenanceInputError,
  type MaintenanceEntry, type MaintenanceItem, type MaintenanceKind, type MaintenanceList, type MaintenancePatch,
  type MaintenanceStatus,
} from "../../../../services/trip-service/maintenance/model";

/** One change to the list, as `POST /api/maintenance` takes it. */
export type MaintenanceChange =
  | { action: "add"; kind: string }
  | ({ action: "update"; id: number } & MaintenancePatch)
  | { action: "done"; id: number }
  | { action: "remove"; id: number };

// ---------------------------------------------------------------- wording

/** How far away something is, in the one unit worth saying: "in 3 months", "1 200 km late", "today". */
export interface DuePart {
  unit: "today" | "day" | "month" | "year" | "km";
  count: number;
  late: boolean;
}

const DAYS_A_MONTH = 30.44;

function timePart(daysLeft: number): DuePart {
  if (daysLeft === 0) return { unit: "today", count: 0, late: false };
  const days = Math.abs(daysLeft);
  const late = daysLeft < 0;
  if (days < 60) return { unit: "day", count: days, late };
  const months = Math.floor(days / DAYS_A_MONTH);
  if (months < 24) return { unit: "month", count: months, late };
  return { unit: "year", count: Math.floor(months / 12), late };
}

/** What to say about an entry: its date first, then its distance. Empty when nothing is due. */
export function dueParts(entry: Pick<MaintenanceEntry, "daysLeft" | "kmLeft">): DuePart[] {
  const parts: DuePart[] = [];
  if (entry.daysLeft !== null) parts.push(timePart(entry.daysLeft));
  if (entry.kmLeft !== null) parts.push({ unit: "km", count: Math.abs(entry.kmLeft), late: entry.kmLeft < 0 });
  return parts;
}

/** A calendar date for reading: `31 Jan 2027` / `31 gen 2027`. */
export function formatDate(date: string, locale: string): string {
  if (!isCalendarDate(date)) return date;
  const [year, month, day] = date.split("-").map(Number);
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
    .format(new Date(Date.UTC(year, month - 1, day)));
}

/** A distance with the locale's grouping, no unit: `84,000` / `84.000`. */
export function formatKm(km: number, locale: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 0, useGrouping: true }).format(Math.round(km));
}

/** How many problems the list adds to the car's status line: what is overdue. Due soon is not one. */
export function overdueCount(list: Pick<MaintenanceList, "summary"> | null): number {
  return list?.summary.overdue ?? 0;
}

// ---------------------------------------------------------------- the editor's steps

export type DateUnit = "day" | "month" | "year";

/** A date one step along: a day, a month or a year (a month's end stays in its month). */
export function shiftDate(date: string, unit: DateUnit, steps: number): string {
  if (unit === "month") return addMonths(date, steps);
  if (unit === "year") return addMonths(date, 12 * steps);
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + steps)).toISOString().slice(0, 10);
}

export const STEP = { dueKm: 500, repeatMonths: 1, repeatKm: 1000 } as const;
const RANGE = { dueKm: LIMITS.km, repeatMonths: LIMITS.repeatMonths, repeatKm: LIMITS.repeatKm } as const;
export type NumberField = keyof typeof STEP;

/** A number field one step along, kept on the step's grid and inside what the service accepts. */
export function shiftNumber(field: NumberField, value: number, steps: number): number {
  const { min, max } = RANGE[field];
  const step = STEP[field];
  const on = steps > 0 ? Math.floor(value / step) : Math.ceil(value / step);      // off the grid: to the next line first
  const next = (on + steps) * step;
  return Math.min(max, Math.max(Math.ceil(min / step) * step, next));
}

/**
 * What a field starts from when it is switched on: one interval from today for the date, one from the
 * odometer (on the step's grid) for the reading, and round figures for the intervals.
 */
export function startValue(
  field: "dueDate" | NumberField,
  item: Pick<MaintenanceItem, "repeatMonths" | "repeatKm">,
  today: string,
  odometerKm: number | null,
): string | number {
  if (field === "dueDate") return addMonths(today, item.repeatMonths ?? 12);
  if (field === "repeatMonths") return 12;
  if (field === "repeatKm") return 10_000;
  return shiftNumber("dueKm", (odometerKm ?? 0) + (item.repeatKm ?? 10_000), 0);
}
