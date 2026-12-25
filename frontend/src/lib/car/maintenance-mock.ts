/**
 * The maintenance list without a service (pure): what the browser shows when nothing answers on the
 * trip port. The same rules as the service — it calls the service's own model — over a state small
 * enough to keep in `localStorage`.
 */
import {
  addMonths, completeItem, describeList, isMaintenanceKind, MaintenanceInputError, newItem, patchItem, readOdometer, readPatch,
  type MaintenanceItem, type MaintenanceList,
} from "../../../../services/trip-service/maintenance/model";
import { shiftDate, type MaintenanceChange } from "./maintenance";

export interface MaintenanceMockState {
  items: MaintenanceItem[];
  odometerKm: number | null;
  nextId: number;
}

/** A car with a few things on its list, none of them late: enough to see the screen work. */
export function seedMaintenance(today: string): MaintenanceMockState {
  const odometerKm = 84_000;
  const seed = (id: number, kind: MaintenanceItem["kind"], dueDate: string | null, dueKm: number | null): MaintenanceItem => ({
    ...newItem(kind, today, odometerKm), id, dueDate, dueKm,
  });
  return {
    odometerKm,
    nextId: 5,
    items: [
      seed(1, "service", addMonths(today, 5), odometerKm + 6_500),
      seed(2, "insurance", shiftDate(today, "day", 20), null),
      seed(3, "road_tax", addMonths(today, 2), null),
      seed(4, "timing_belt", addMonths(today, 26), odometerKm + 36_000),
    ],
  };
}

export function mockList(state: MaintenanceMockState, today: string): MaintenanceList {
  return describeList(state.items, today, state.odometerKm);
}

function find(state: MaintenanceMockState, id: number): MaintenanceItem {
  const item = state.items.find((candidate) => candidate.id === id);
  if (!item) throw new MaintenanceInputError(`maintenance item ${id} not found`);
  return item;
}

const replace = (state: MaintenanceMockState, next: MaintenanceItem): MaintenanceMockState => ({
  ...state,
  items: state.items.map((item) => (item.id === next.id ? next : item)),
});

/** The state after one change. Throws `MaintenanceInputError` for what the service would refuse. */
export function applyMaintenanceChange(state: MaintenanceMockState, change: MaintenanceChange, today: string): MaintenanceMockState {
  switch (change.action) {
    case "add": {
      if (!isMaintenanceKind(change.kind)) throw new MaintenanceInputError("unknown maintenance kind");
      if (state.items.some((item) => item.kind === change.kind)) throw new MaintenanceInputError(`${change.kind} is already on the list`);
      const item = { ...newItem(change.kind, today, state.odometerKm), id: state.nextId };
      return { ...state, items: [...state.items, item], nextId: state.nextId + 1 };
    }
    case "update":
      return replace(state, patchItem(find(state, change.id), readPatch({ ...change })));
    case "done":
      return replace(state, completeItem(find(state, change.id), today, state.odometerKm));
    case "remove":
      find(state, change.id);
      return { ...state, items: state.items.filter((item) => item.id !== change.id) };
  }
}

export function setMockOdometer(state: MaintenanceMockState, km: unknown): MaintenanceMockState {
  return { ...state, odometerKm: readOdometer(km) };
}

/** A stored state read back: anything that is not one (an older shape, a hand-edited value) is dropped. */
export function parseMockState(raw: string | null): MaintenanceMockState | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<MaintenanceMockState>;
    const sound = Array.isArray(value.items) && value.items.every((item) => isMaintenanceKind(item?.kind) && Number.isInteger(item?.id))
      && Number.isInteger(value.nextId) && (value.odometerKm === null || typeof value.odometerKm === "number");
    return sound ? (value as MaintenanceMockState) : null;
  } catch {
    return null;
  }
}
