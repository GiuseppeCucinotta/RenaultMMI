/**
 * The browser's stand-in for the trip service's maintenance list: kept in `localStorage`, so two
 * tabs (the app and the debug panel) share it and a reload keeps it. Electron never gets here — the
 * service is always up there.
 */
import { calendarDate } from "../../../services/trip-service/maintenance/model";
import type { MaintenanceChange, MaintenanceList } from "@/lib/car/maintenance";
import {
  applyMaintenanceChange, mockList, parseMockState, seedMaintenance, setMockOdometer, type MaintenanceMockState,
} from "@/lib/car/maintenance-mock";

export const MOCK_MAINTENANCE_KEY = "mmi.mock.maintenance";

const today = () => calendarDate(new Date());

function read(): MaintenanceMockState {
  return parseMockState(window.localStorage.getItem(MOCK_MAINTENANCE_KEY)) ?? seedMaintenance(today());
}

function write(state: MaintenanceMockState): MaintenanceList {
  window.localStorage.setItem(MOCK_MAINTENANCE_KEY, JSON.stringify(state));
  return mockList(state, today());
}

export const mockMaintenance = {
  load: (): MaintenanceList => mockList(read(), today()),
  change: (change: MaintenanceChange): MaintenanceList => write(applyMaintenanceChange(read(), change, today())),
  setOdometer: (km: number): MaintenanceList => write(setMockOdometer(read(), km)),
};
