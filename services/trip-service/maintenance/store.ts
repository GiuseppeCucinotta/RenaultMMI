/**
 * Where maintenance items and the last odometer reading are kept: two tables of the trip database
 * (migration 2 in `store/schema.ts`). No rules here — those are `model.ts`.
 */

import type { DatabaseSync } from "node:sqlite";

import type { MaintenanceItem, MaintenanceKind } from "./model.js";

interface ItemRow {
  id: number | bigint;
  kind: string;
  due_date: string | null;
  due_km: number | null;
  repeat_months: number | bigint | null;
  repeat_km: number | null;
  last_done_date: string | null;
  last_done_km: number | null;
}

const whole = (value: number | bigint | null) => (value === null ? null : Number(value));

function toItem(row: ItemRow): MaintenanceItem {
  return {
    id: Number(row.id),
    kind: row.kind as MaintenanceKind,
    dueDate: row.due_date,
    dueKm: row.due_km,
    repeatMonths: whole(row.repeat_months),
    repeatKm: row.repeat_km,
    lastDoneDate: row.last_done_date,
    lastDoneKm: row.last_done_km,
  };
}

export class MaintenanceStore {
  constructor(private readonly db: DatabaseSync) {}

  list(): MaintenanceItem[] {
    return (this.db.prepare("SELECT * FROM maintenance_items ORDER BY id").all() as unknown as ItemRow[]).map(toItem);
  }

  get(id: number): MaintenanceItem | null {
    const row = this.db.prepare("SELECT * FROM maintenance_items WHERE id = ?").get(id) as unknown as ItemRow | undefined;
    return row ? toItem(row) : null;
  }

  hasKind(kind: MaintenanceKind): boolean {
    return this.db.prepare("SELECT 1 FROM maintenance_items WHERE kind = ?").get(kind) !== undefined;
  }

  insert(item: Omit<MaintenanceItem, "id">, at: number): MaintenanceItem {
    const result = this.db
      .prepare(
        `INSERT INTO maintenance_items
           (kind, due_date, due_km, repeat_months, repeat_km, last_done_date, last_done_km, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(item.kind, item.dueDate, item.dueKm, item.repeatMonths, item.repeatKm, item.lastDoneDate, item.lastDoneKm, at, at);
    return { ...item, id: Number(result.lastInsertRowid) };
  }

  save(item: MaintenanceItem, at: number): void {
    this.db
      .prepare(
        `UPDATE maintenance_items
           SET due_date = ?, due_km = ?, repeat_months = ?, repeat_km = ?, last_done_date = ?, last_done_km = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(item.dueDate, item.dueKm, item.repeatMonths, item.repeatKm, item.lastDoneDate, item.lastDoneKm, at, item.id);
  }

  remove(id: number): boolean {
    return Number(this.db.prepare("DELETE FROM maintenance_items WHERE id = ?").run(id).changes) > 0;
  }

  /** The last odometer reading anything reported, or `null` when nothing ever has. */
  odometerKm(): number | null {
    const row = this.db.prepare("SELECT km FROM vehicle_odometer WHERE id = 1").get() as { km: number } | undefined;
    return row ? row.km : null;
  }

  setOdometerKm(km: number, at: number): void {
    this.db
      .prepare(
        `INSERT INTO vehicle_odometer (id, km, updated_at) VALUES (1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET km = excluded.km, updated_at = excluded.updated_at`,
      )
      .run(km, at);
  }
}
