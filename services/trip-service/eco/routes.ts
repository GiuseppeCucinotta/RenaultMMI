/**
 * HTTP routes for EcoTrainer² (`/api/eco/*`).
 *
 * Thin handlers only: validate params, delegate to {@link EcoTracker}, and send JSON.
 */

import {
  HttpError,
  requireMethod,
  sendJson,
  type RouteContext,
  type RouteTable,
} from "../../shared/service-http.js";
import { isPeriodPreset, type PeriodPreset } from "../trip/buckets.js";
import type { EcoTracker } from "./tracker.js";

export interface EcoRouteDeps {
  tracker: EcoTracker;
}

function readPreset(ctx: RouteContext): PeriodPreset | undefined {
  const raw = ctx.url.searchParams.get("preset");
  if (raw === null || raw === "") return undefined;
  if (!isPeriodPreset(raw)) throw new HttpError(400, `unknown period preset "${raw}"`);
  return raw;
}

function optionalTimestamp(ctx: RouteContext, key: string): number | undefined {
  const raw = ctx.url.searchParams.get(key);
  if (raw === null || raw === "") return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    throw new HttpError(400, `${key} must be an epoch millisecond timestamp`);
  }
  return parsed;
}

function tripIdFrom(ctx: RouteContext, index: number): number {
  const raw = ctx.parts[index];
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    throw new HttpError(400, `invalid trip id "${raw ?? ""}"`);
  }
  return id;
}

export function createEcoRoutes(deps: EcoRouteDeps): RouteTable {
  return {
    eco: (ctx) => {
      requireMethod(ctx, "GET");
      const sub = ctx.parts[2];

      if (sub === "session") {
        if (ctx.parts[3] !== undefined) {
          throw new HttpError(404, `unknown eco session sub-resource "${ctx.parts[3]}"`);
        }
        sendJson(ctx.res, 200, deps.tracker.buildSessionReport());
        return;
      }

      if (sub === "live") {
        if (ctx.parts[3] !== undefined) {
          throw new HttpError(404, `unknown eco live sub-resource "${ctx.parts[3]}"`);
        }
        sendJson(ctx.res, 200, deps.tracker.buildLiveResponse());
        return;
      }

      if (sub === "overview") {
        if (ctx.parts[3] !== undefined) {
          throw new HttpError(404, `unknown eco overview sub-resource "${ctx.parts[3]}"`);
        }
        const preset = readPreset(ctx);
        const from = optionalTimestamp(ctx, "from");
        const to = optionalTimestamp(ctx, "to");
        if ((from === undefined) !== (to === undefined)) {
          throw new HttpError(400, "from and to must be provided together");
        }
        if (from !== undefined && to !== undefined && to <= from) {
          throw new HttpError(400, "to must be after from");
        }
        sendJson(ctx.res, 200, deps.tracker.buildOverviewReport({ preset, from, to }));
        return;
      }

      if (sub === "trips") {
        const tripId = tripIdFrom(ctx, 3);
        if (ctx.parts[4] !== undefined) {
          throw new HttpError(404, `unknown eco trip sub-resource "${ctx.parts[4]}"`);
        }
        const report = deps.tracker.buildTripReport(tripId);
        if (!report) throw new HttpError(404, `trip ${tripId} not found`);
        sendJson(ctx.res, 200, report);
        return;
      }

      throw new HttpError(404, `unknown eco sub-resource "${sub ?? ""}"`);
    },
  };
}
