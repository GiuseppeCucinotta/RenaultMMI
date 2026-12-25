import type { Locale, TranslationKey } from "@/i18n";
import { dueParts, formatKm, type DuePart, type MaintenanceEntry, type MaintenanceKind, type MaintenanceStatus } from "@/lib/car/maintenance";

type Translate = (key: TranslationKey, params?: Record<string, string | number>) => string;

export const KIND_LABEL: Record<MaintenanceKind, TranslationKey> = {
  service: "car.maintenance.kind.service",
  timing_belt: "car.maintenance.kind.timing_belt",
  brake_fluid: "car.maintenance.kind.brake_fluid",
  coolant: "car.maintenance.kind.coolant",
  battery: "car.maintenance.kind.battery",
  road_tax: "car.maintenance.kind.road_tax",
  insurance: "car.maintenance.kind.insurance",
  inspection: "car.maintenance.kind.inspection",
};

/** Late is the car's red; soon is the accent; the rest stays quiet. */
export const STATUS_TONE: Record<MaintenanceStatus, string> = {
  overdue: "text-red-400",
  soon: "text-warm-500",
  ok: "text-warm-100/50",
  unset: "text-warm-100/30",
};

const UNIT: Record<"day" | "month" | "year", [TranslationKey, TranslationKey]> = {
  day: ["car.maintenance.unit.day", "car.maintenance.unit.days"],
  month: ["car.maintenance.unit.month", "car.maintenance.unit.months"],
  year: ["car.maintenance.unit.year", "car.maintenance.unit.years"],
};

/** "3 months", "1 day": a count of days, months or years in words. */
export function amountText(unit: "day" | "month" | "year", count: number, t: Translate): string {
  return t(UNIT[unit][count === 1 ? 0 : 1], { count });
}

export function kmText(km: number, t: Translate, locale: Locale): string {
  return t("car.maintenance.unit.km", { km: formatKm(km, locale) });
}

function partText(part: DuePart, t: Translate, locale: Locale): string {
  if (part.unit === "today") return t("car.maintenance.due.today");
  const amount = part.unit === "km" ? kmText(part.count, t, locale) : amountText(part.unit, part.count, t);
  return t(part.late ? "car.maintenance.due.late" : "car.maintenance.due.in", { amount });
}

/** How an entry stands, in words: "in 3 months · in 4,200 km", "12 days late", "no deadline". */
export function dueText(entry: Pick<MaintenanceEntry, "daysLeft" | "kmLeft">, t: Translate, locale: Locale): string {
  const parts = dueParts(entry);
  if (parts.length === 0) return t("car.maintenance.due.none");
  return parts.map((part) => partText(part, t, locale)).join(" · ");
}
