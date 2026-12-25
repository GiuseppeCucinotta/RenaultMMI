/**
 * `/api/maintenance` and `/api/odometer`.
 *
 * Thin, like the trip routes: read the request, let `model.ts` decide, store, answer the whole list.
 * Every change answers the list as it now stands, so the screen never has to work anything out.
 */

import { HttpError, requireInteger, sendJson, type RouteContext, type RouteTable } from "../../shared/service-http.js";
import {
  calendarDate, completeItem, describeList, isMaintenanceKind, MaintenanceInputError, newItem, patchItem, readOdometer,
  readPatch, type MaintenanceItem, type MaintenanceList,
} from "./model.js";
import type { MaintenanceStore } from "./store.js";

export interface MaintenanceRouteDeps {
  store: MaintenanceStore;
  /** The present instant; tests pin it. */
  now: () => Date;
  /** Called after anything changed, so open screens hear about it. */
  changed: () => void;
}

/** The list as it stands right now. Also what the service state is summarised from. */
export function currentMaintenance(deps: Pick<MaintenanceRouteDeps, "store" | "now">): MaintenanceList {
  return describeList(deps.store.list(), calendarDate(deps.now()), deps.store.odometerKm());
}

/** Runs a model function, turning what it refuses into a 400. */
function checked<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof MaintenanceInputError) throw new HttpError(400, error.message);
    throw error;
  }
}

function requireItem(deps: MaintenanceRouteDeps, raw: unknown): MaintenanceItem {
  const id = requireInteger(raw, "id", 1);
  const item = deps.store.get(id);
  if (!item) throw new HttpError(404, `maintenance item ${id} not found`);
  return item;
}

async function change(ctx: RouteContext, deps: MaintenanceRouteDeps): Promise<void> {
  const body = await ctx.body();
  const at = deps.now();
  const today = calendarDate(at);
  switch (body.action) {
    case "add": {
      if (!isMaintenanceKind(body.kind)) throw new HttpError(400, "unknown maintenance kind");
      if (deps.store.hasKind(body.kind)) throw new HttpError(409, `${body.kind} is already on the list`);
      deps.store.insert(newItem(body.kind, today, deps.store.odometerKm()), at.getTime());
      break;
    }
    case "update": {
      const item = requireItem(deps, body.id);
      deps.store.save(patchItem(item, checked(() => readPatch(body))), at.getTime());
      break;
    }
    case "done": {
      const item = requireItem(deps, body.id);
      deps.store.save(completeItem(item, today, deps.store.odometerKm()), at.getTime());
      break;
    }
    case "remove": {
      deps.store.remove(requireItem(deps, body.id).id);
      break;
    }
    default:
      throw new HttpError(400, "action must be add, update, done or remove");
  }
  deps.changed();
  sendJson(ctx.res, 200, currentMaintenance(deps));
}

export function createMaintenanceRoutes(deps: MaintenanceRouteDeps): RouteTable {
  return {
    maintenance: (ctx) => {
      if (ctx.parts[2] !== undefined) throw new HttpError(404, `unknown maintenance sub-resource "${ctx.parts[2]}"`);
      if (ctx.method === "GET") return sendJson(ctx.res, 200, currentMaintenance(deps));
      if (ctx.method === "POST") return change(ctx, deps);
      throw new HttpError(405, "GET or POST required");
    },

    // The odometer has no source on the car yet (§7 of AGENTS.md): a telemetry sample that carries
    // one updates it, and until an adapter exists this route is the only other way in.
    odometer: async (ctx) => {
      if (ctx.method === "GET") return sendJson(ctx.res, 200, { km: deps.store.odometerKm() });
      if (ctx.method !== "POST") throw new HttpError(405, "GET or POST required");
      const body = await ctx.body();
      deps.store.setOdometerKm(checked(() => readOdometer(body.km)), deps.now().getTime());
      deps.changed();
      sendJson(ctx.res, 200, currentMaintenance(deps));
    },
  };
}
