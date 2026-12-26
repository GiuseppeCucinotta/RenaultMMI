/**
 * Pure presentation and geometry helpers for Trip Computer and Trip History.
 *
 * Zero hooks, zero DOM, zero network — every formatting, semantic-tone, tank-range,
 * chart geometry, heatmap segmentation, and profile-scrubbing rule lives here and
 * is unit-tested in `frontend/test/trip-view.test.ts`.
 *
 * Reuses shared primitives from `@/lib/math`, `@/lib/svg-geometry`, `@/lib/car/vehicle`
 * and calibrated constants from `services/shared/vehicle-types.ts`.
 */

import { DEFAULT_TANK_LITERS, fuelLevelPercent } from "@/lib/car/vehicle";
import { clamp, isFiniteReading, NO_READING } from "@/lib/math";
import type { Point2D } from "@/lib/svg-geometry";
import type {
  BucketGranularity,
  ConsumptionUnit,
  RouteMapMode,
  TripCardKey,
  TripChartMode,
  TripCoordinate,
  TripMetric,
  TripMode,
  TripSeries,
  TripSeriesBucket,
  TripStage,
  TripTrend,
} from "@/types/trip";

export function isTripDataLoading(mode: TripMode, isInitialLoading: boolean): boolean {
  return mode === "loading" || isInitialLoading;
}

/* -------------------------------------------------------------------------- */
/* Money, units, semantic trends                                              */
/* -------------------------------------------------------------------------- */

/** ISO 4217 codes are three uppercase letters; metric units never are. */
export function isCurrencyUnit(unit: string): boolean {
  return /^[A-Z]{3}$/.test(unit);
}

/**
 * Words the signed change in the metric's own unit.
 *
 * Money goes through `Intl` so it matches the card's own formatting; a plain
 * number plus the unit the service chose covers everything else. `null` means
 * there is nothing honest to say — either no comparison period, or no delta.
 */
export function formatDelta(metric: TripMetric): string | null {
  const { trend, unit } = metric;
  if (!trend.comparable || trend.delta === null) return null;

  const magnitude = Math.abs(trend.delta);
  const sign = trend.delta > 0 ? "+" : "-";

  if (isCurrencyUnit(unit)) {
    try {
      return (
        sign +
        new Intl.NumberFormat(undefined, { style: "currency", currency: unit }).format(magnitude)
      );
    } catch {
      return `${sign}${magnitude.toFixed(2)} ${unit}`;
    }
  }

  const digits = unit === "km" ? 1 : 2;
  const unitLabel =
    unit === "l_per_100km" ? "l/100km" : unit === "km_per_l" ? "km/l" : unit;
  return `${sign}${magnitude.toFixed(digits)} ${unitLabel}`;
}

/** Percentage change against the previous period, e.g. `"+14%"`, `"-7%"`, or `null`. */
export function formatDeltaPercent(metric: TripMetric): string | null {
  const { trend } = metric;
  if (!trend.comparable || !isFiniteReading(trend.delta) || !isFiniteReading(trend.previousValue)) {
    return null;
  }
  if (trend.previousValue <= 0) return null;
  const pct = Math.round((trend.delta / trend.previousValue) * 100);
  if (pct === 0) return null;
  return `${pct > 0 ? "+" : ""}${pct}%`;
}

/** The arrow a card should draw. A non-comparable trend never draws one. */
export function arrowDirection(trend: TripTrend): "up" | "down" | "none" {
  if (!trend.comparable) return "none";
  return trend.direction === "neutral" ? "none" : trend.direction;
}

export type TrendTone = "positive" | "negative" | "neutral";

/**
 * Semantic polarity of a metric's trend:
 * - `avgConsumption`: lower is better for `l_per_100km`, higher is better for `km_per_l`.
 * - `spent` & `liters`: lower is favorable, higher is unfavorable.
 * - `distance`: always informational (`neutral`).
 */
export function trendTone(card: TripCardKey, metric: TripMetric): TrendTone {
  const dir = arrowDirection(metric.trend);
  if (dir === "none" || card === "distance") return "neutral";
  if (card === "avgConsumption") {
    const higherIsBetter = metric.unit === "km_per_l";
    return (dir === "up") === higherIsBetter ? "positive" : "negative";
  }
  return dir === "down" ? "positive" : "negative";
}

/**
 * Splits a backend-formatted metric (`"27.43 km/l"`, `"15,54 €"`, `"€15.54"`, `"--"`)
 * into a hero numeric token and a lighter unit/currency token for two-weight instrument display.
 */
export function splitMetricDisplay(formatted: string): { value: string; unit: string } {
  const trimmed = formatted.trim();
  if (!trimmed || trimmed === NO_READING) return { value: NO_READING, unit: "" };

  // Suffix form: "642.4 km", "5.90 l/100km", "68,94 €"
  const suffixMatch = trimmed.match(/^([-+]?[\d.,\s]+?)\s+([^\d\s].*)$/);
  if (suffixMatch) {
    return { value: suffixMatch[1].trim(), unit: suffixMatch[2].trim() };
  }

  // Prefix currency form: "€68.94", "$15.54", "£12.00"
  const prefixMatch = trimmed.match(/^([^\d\s+-]+)\s*([\d.,\s]+)$/);
  if (prefixMatch) {
    return { value: prefixMatch[2].trim(), unit: prefixMatch[1].trim() };
  }

  return { value: trimmed, unit: "" };
}

/** Formats consumption according to user preference (`l_per_100km` vs `km_per_l`). */
export function formatConsumptionValue(
  lPer100km: number | null,
  unit: ConsumptionUnit | string,
): string {
  if (!isFiniteReading(lPer100km) || lPer100km <= 0) return NO_READING;
  if (unit === "km_per_l") {
    return `${(100 / lPer100km).toFixed(1)} km/l`;
  }
  return `${lPer100km.toFixed(2)} l/100km`;
}

/* -------------------------------------------------------------------------- */
/* Live tank & estimated range (vehicle-service integration)                  */
/* -------------------------------------------------------------------------- */

export interface LiveTankEstimate {
  percent: number | null;
  liters: number | null;
  estimatedRangeKm: number | null;
}

/**
 * Derives live fuel tank percentage, litres, and estimated remaining range from
 * `vehicle-service`'s `fuelLevelRaw` (`0x5C5`) using the calibrated Grand Modus
 * `DEFAULT_TANK_LITERS` (50 L) and the selected period's average consumption.
 */
export function estimateLiveTank(
  fuelLevelRaw: number | null,
  avgConsumptionLPer100km: number | null,
  tankLiters = DEFAULT_TANK_LITERS,
): LiveTankEstimate {
  const percent = fuelLevelPercent(fuelLevelRaw);
  if (percent === null || tankLiters <= 0) {
    return { percent: null, liters: null, estimatedRangeKm: null };
  }
  const liters = Math.round((percent / 100) * tankLiters * 10) / 10;
  const estimatedRangeKm =
    isFiniteReading(avgConsumptionLPer100km) && avgConsumptionLPer100km > 0
      ? Math.round((liters / avgConsumptionLPer100km) * 100)
      : null;
  return { percent, liters, estimatedRangeKm };
}

/* -------------------------------------------------------------------------- */
/* Dates and durations                                                        */
/* -------------------------------------------------------------------------- */

/** `DD/MM/YYYY`, the component order the design reference uses. */
export function formatDay(timestamp: number): string {
  const date = new Date(timestamp);
  const day = String(date.getDate()).padStart(2, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  return `${day}/${month}/${date.getFullYear()}`;
}

/** `DD/MM` compact day label for chart axis ticks. */
export function formatShortDay(timestamp: number): string {
  const date = new Date(timestamp);
  const day = String(date.getDate()).padStart(2, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  return `${day}/${month}`;
}

/** `DD/MM/YYYY - DD/MM/YYYY`, as printed in the period pill. */
export function formatRange(from: number, to: number): string {
  return `${formatDay(from)} - ${formatDay(to)}`;
}

/** `HH:MM`, in the local zone the trip was recorded in. */
export function formatClock(timestamp: number): string {
  const date = new Date(timestamp);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** `DD/MM HH:MM`, the list-row timestamp. */
export function formatDateTime(timestamp: number): string {
  return `${formatShortDay(timestamp)} ${formatClock(timestamp)}`;
}

/** Bucket label appropriate to the series granularity. */
export function formatBucketLabel(
  start: number,
  granularity: BucketGranularity,
  end?: number,
): string {
  if (granularity === "hour") return formatClock(start);
  if (granularity === "week" && end !== undefined) {
    return `${formatShortDay(start)}–${formatShortDay(Math.max(start, end - 1))}`;
  }
  return formatShortDay(start);
}

/**
 * `2h 05m` / `45m`, from a start and end.
 *
 * An open trip reports `activeLabel` instead of a duration that keeps growing
 * while the user reads it.
 */
export function formatDuration(start: number, end: number | null, activeLabel: string): string {
  if (end === null) return activeLabel;
  return formatSeconds(Math.max(0, Math.round((end - start) / 1000)));
}

/** `2h 05m` / `45m`, from a number of seconds. */
export function formatSeconds(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours > 0 ? `${hours}h ${String(rest).padStart(2, "0")}m` : `${rest}m`;
}

/** Percentage of trip time spent moving (`0..100`), or `null` when both durations are 0. */
export function movingRatioPct(movingSeconds: number, idleSeconds: number): number | null {
  const total = Math.max(0, movingSeconds) + Math.max(0, idleSeconds);
  if (total <= 0) return null;
  return Math.round((Math.max(0, movingSeconds) / total) * 100);
}

/* -------------------------------------------------------------------------- */
/* Numbers & fuel steppers                                                    */
/* -------------------------------------------------------------------------- */

export function formatDistanceKm(km: number): string {
  return `${km.toFixed(km < 100 ? 1 : 0)} km`;
}

export function formatLiters(liters: number): string {
  return `${liters.toFixed(2)} l`;
}

export function formatMoney(value: number, currency = "EUR"): string {
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(value);
  } catch {
    return `${value.toFixed(2)} ${currency}`;
  }
}

export function formatPricePerLiter(value: number, currency = "EUR"): string {
  try {
    return `${new Intl.NumberFormat(undefined, {
      style: "currency",
      currency,
      minimumFractionDigits: 3,
      maximumFractionDigits: 3,
    }).format(value)}/L`;
  } catch {
    return `${value.toFixed(3)} ${currency}/L`;
  }
}

export function stepFuelPrice(current: number, steps: 1 | -1): number {
  const next = Math.round((current + steps * 0.01) * 100) / 100;
  return clamp(next, 0.1, 10);
}

export function stepFuelLiters(current: number, steps: 1 | -1): number {
  const next = Math.round((current + steps) * 10) / 10;
  return clamp(next, 1, 100);
}

/* -------------------------------------------------------------------------- */
/* Trip Computer chart geometry                                               */
/* -------------------------------------------------------------------------- */

export interface TripChartViewport {
  width: number;
  height: number;
  padLeft: number;
  padRight: number;
  padTop: number;
  padBottom: number;
}

export interface TripChartBar {
  index: number;
  key: number;
  x: number;
  y: number;
  width: number;
  height: number;
  centerX: number;
  hitX: number;
  hitWidth: number;
  primaryValue: number | null;
  bucket: TripSeriesBucket;
  consumption: number | null;
  label: string;
}

export interface TripChartAxisTick {
  position: number;
  label: string;
}

export interface TripChartModel {
  bars: TripChartBar[];
  /** Smooth SVG path for the consumption overlay (only populated in `"consumption"` mode). */
  linePath: string;
  /** Area polygon SVG path under the consumption overlay. */
  areaPath: string;
  /** Vertex positions for plotted consumption dots. */
  lineDots: { index: number; x: number; y: number; value: number }[];
  baselineY: number;
  plotTop: number;
  plotLeft: number;
  plotRight: number;
  averageValue: number | null;
  averageY: number | null;
  peakValue: number;
  yTicks: TripChartAxisTick[];
  xTicks: TripChartAxisTick[];
}

/** Per-bucket consumption in the user's unit (`l_per_100km` or `km_per_l`), or `null` on idle buckets. */
export function bucketConsumption(
  bucket: TripSeriesBucket,
  unit: ConsumptionUnit | string,
): number | null {
  if (bucket.distanceKm <= 0 || bucket.liters <= 0) return null;
  const lPer100 = (bucket.liters / bucket.distanceKm) * 100;
  return unit === "km_per_l" ? 100 / lPer100 : lPer100;
}

/** Smooth monotonic-clamped cubic Bezier path through `points`, keeping control points within y-bounds. */
function buildSmoothCurvePath(points: readonly Point2D[], minY: number, maxY: number): string {
  if (points.length === 0) return "";
  if (points.length === 1) return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  const segments = [`M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`];
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = clamp(p1.y + (p2.y - p0.y) / 6, minY, maxY);
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = clamp(p2.y - (p3.y - p1.y) / 6, minY, maxY);
    segments.push(
      `C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`,
    );
  }
  return segments.join(" ");
}

/** Builds complete pure SVG geometry for all 4 Trip Computer chart modes. */
export function buildTripChartModel(
  series: TripSeries,
  mode: TripChartMode,
  unit: ConsumptionUnit | string,
  viewport: TripChartViewport,
): TripChartModel | null {
  const { buckets, granularity } = series;
  if (buckets.length === 0) return null;

  const plotLeft = viewport.padLeft;
  const plotRight = viewport.width - viewport.padRight;
  const plotTop = viewport.padTop;
  const baselineY = viewport.height - viewport.padBottom;
  const plotWidth = Math.max(1, plotRight - plotLeft);
  const plotHeight = Math.max(1, baselineY - plotTop);
  const slot = plotWidth / buckets.length;
  const barWidth = clamp(slot * 0.52, 4, 34);

  const consumptions = buckets.map((bucket) => bucketConsumption(bucket, unit));

  const barSourceValues = buckets.map((bucket) => {
    switch (mode) {
      case "cost":
        return bucket.cost ?? 0;
      case "liters":
        return bucket.liters;
      case "distance":
      case "consumption":
      default:
        return bucket.distanceKm;
    }
  });

  const maxBarRaw = Math.max(...barSourceValues, 0);
  const maxBar = maxBarRaw > 0 ? maxBarRaw * 1.12 : 1;

  const validConsumptions = consumptions.filter((v): v is number => v !== null);
  const maxConsumptionRaw = validConsumptions.length > 0 ? Math.max(...validConsumptions) : 0;
  const maxConsumption = maxConsumptionRaw > 0 ? maxConsumptionRaw * 1.15 : 1;

  const bars: TripChartBar[] = buckets.map((bucket, index) => {
    const raw = barSourceValues[index];
    const ratio = clamp(raw / maxBar, 0, 1);
    const h = raw > 0 ? Math.max(3, ratio * plotHeight) : 0;
    const hitX = plotLeft + index * slot;
    const centerX = hitX + slot / 2;
    return {
      index,
      key: bucket.start,
      x: centerX - barWidth / 2,
      y: baselineY - h,
      width: barWidth,
      height: h,
      centerX,
      hitX,
      hitWidth: slot,
      primaryValue: mode === "consumption" ? consumptions[index] : raw > 0 ? raw : null,
      bucket,
      consumption: consumptions[index],
      label: formatBucketLabel(bucket.start, granularity, bucket.end),
    };
  });

  // Consumption smooth overlay in combo mode
  const lineDots: { index: number; x: number; y: number; value: number }[] = [];
  let linePath = "";
  let areaPath = "";
  if (mode === "consumption" && validConsumptions.length > 0) {
    for (let i = 0; i < buckets.length; i += 1) {
      const value = consumptions[i];
      if (value === null) continue;
      const x = bars[i].centerX;
      const y = baselineY - clamp(value / maxConsumption, 0, 1) * plotHeight;
      lineDots.push({ index: i, x, y, value });
    }
    linePath = buildSmoothCurvePath(lineDots, plotTop, baselineY);
    if (lineDots.length >= 2) {
      const first = lineDots[0];
      const last = lineDots[lineDots.length - 1];
      areaPath = `${linePath} L ${last.x.toFixed(1)} ${baselineY.toFixed(1)} L ${first.x.toFixed(1)} ${baselineY.toFixed(1)} Z`;
    }
  }

  // Average reference line on active metric
  const nonZeroValues =
    mode === "consumption"
      ? validConsumptions
      : barSourceValues.filter((value) => value > 0);
  const averageValue =
    nonZeroValues.length > 0
      ? nonZeroValues.reduce((sum, v) => sum + v, 0) / nonZeroValues.length
      : null;
  const scaleMax = mode === "consumption" ? maxConsumption : maxBar;
  const averageY =
    averageValue !== null
      ? baselineY - clamp(averageValue / scaleMax, 0, 1) * plotHeight
      : null;

  const peakValue = mode === "consumption" ? maxConsumptionRaw : maxBarRaw;
  const formatTick = (v: number): string => {
    if (v <= 0) return "0";
    if (mode === "consumption" || mode === "liters" || mode === "cost") {
      return v >= 100 ? Math.round(v).toString() : v.toFixed(1);
    }
    return v >= 10 ? Math.round(v).toString() : v.toFixed(1);
  };

  const yTicks: TripChartAxisTick[] = [
    { position: plotTop, label: formatTick(scaleMax) },
    { position: plotTop + plotHeight / 2, label: formatTick(scaleMax / 2) },
    { position: baselineY, label: "0" },
  ];

  // Evenly pick up to 5 readable X-axis labels
  const tickCount = Math.min(buckets.length, 5);
  const xTicks: TripChartAxisTick[] = [];
  if (tickCount === 1) {
    xTicks.push({ position: bars[0].centerX, label: formatBucketLabel(buckets[0].start, granularity) });
  } else {
    const used = new Set<number>();
    for (let i = 0; i < tickCount; i += 1) {
      const idx = Math.round((i / (tickCount - 1)) * (buckets.length - 1));
      if (used.has(idx)) continue;
      used.add(idx);
      xTicks.push({
        position: bars[idx].centerX,
        label: formatBucketLabel(buckets[idx].start, granularity),
      });
    }
  }

  return {
    bars,
    linePath,
    areaPath,
    lineDots,
    baselineY,
    plotTop,
    plotLeft,
    plotRight,
    averageValue,
    averageY,
    peakValue,
    yTicks,
    xTicks,
  };
}

/* -------------------------------------------------------------------------- */
/* Map projection & heatmap                                                   */
/* -------------------------------------------------------------------------- */

export interface MapViewport {
  width: number;
  height: number;
  padding: number;
}

export interface ProjectedRoute {
  /** SVG `points` attribute: `x,y x,y …`. */
  path: string;
  points: Point2D[];
  start: Point2D;
  end: Point2D;
  /** How many metres one viewport unit covers, for the scale bar. */
  metersPerUnit: number;
}

/**
 * Projects stored coordinates into a viewport.
 *
 * Equirectangular over the route's own bounding box: latitude is scaled by `cos(lat)`
 * so the route is not stretched, and the aspect ratio is preserved by taking the
 * tighter of the two scales. Returns `null` when there is nothing to draw.
 */
export function projectRoute(
  points: readonly TripCoordinate[],
  viewport: MapViewport,
): ProjectedRoute | null {
  if (points.length === 0) return null;

  const minLat = Math.min(...points.map((point) => point.lat));
  const maxLat = Math.max(...points.map((point) => point.lat));
  const minLon = Math.min(...points.map((point) => point.lon));
  const maxLon = Math.max(...points.map((point) => point.lon));

  const innerWidth = Math.max(1, viewport.width - viewport.padding * 2);
  const innerHeight = Math.max(1, viewport.height - viewport.padding * 2);

  const centerLat = (minLat + maxLat) / 2;
  const latScale = Math.max(0.05, Math.cos((centerLat * Math.PI) / 180));

  const spanY = Math.max(1, (maxLat - minLat) * 111_320);
  const spanX = Math.max(1, (maxLon - minLon) * 111_320 * latScale);
  const scale = Math.min(innerWidth / spanX, innerHeight / spanY);

  const renderedWidth = spanX * scale;
  const renderedHeight = spanY * scale;
  const offsetX = viewport.padding + (innerWidth - renderedWidth) / 2;
  const offsetY = viewport.padding + (innerHeight - renderedHeight) / 2;

  const rounded: Point2D[] = points.map((point) => ({
    x: Math.round((offsetX + (point.lon - minLon) * 111_320 * latScale * scale) * 10) / 10,
    y: Math.round((offsetY + renderedHeight - (point.lat - minLat) * 111_320 * scale) * 10) / 10,
  }));

  return {
    path: rounded.map((point) => `${point.x},${point.y}`).join(" "),
    points: rounded,
    start: rounded[0],
    end: rounded[rounded.length - 1],
    metersPerUnit: scale > 0 ? 1 / scale : 0,
  };
}

/**
 * A round distance for the scale bar.
 * Rounds *up* to the next nice value so the bar never claims to represent more
 * distance than it draws.
 */
export function niceScaleBarMeters(metersPerUnit: number, targetUnits = 120): number {
  const target = metersPerUnit * targetUnits;
  const candidates = [50, 100, 250, 500, 1000, 2000, 5000, 10_000, 25_000, 50_000];
  return candidates.find((value) => value >= target) ?? candidates[candidates.length - 1];
}

export function formatScaleBar(meters: number): string {
  return meters >= 1000 ? `${meters / 1000} km` : `${meters} m`;
}

export interface RouteHeatSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: string;
  inActiveStage: boolean;
}

export interface RouteStageMarker {
  stageId: number;
  stageNumber: number;
  point: Point2D;
}

export interface RouteHeatmapModel {
  segments: RouteHeatSegment[];
  stageMarkers: RouteStageMarker[];
  minValue: number | null;
  maxValue: number | null;
  hasSpeedData: boolean;
  hasConsumptionData: boolean;
}

function lerpChannel(a: number, b: number, t: number): number {
  return Math.round(a + (b - a) * t);
}

function interpolateHex(hexA: [number, number, number], hexB: [number, number, number], t: number): string {
  const clamped = clamp(t, 0, 1);
  const r = lerpChannel(hexA[0], hexB[0], clamped);
  const g = lerpChannel(hexA[1], hexB[1], clamped);
  const b = lerpChannel(hexA[2], hexB[2], clamped);
  return `rgb(${r}, ${g}, ${b})`;
}

const RGB_SKY: [number, number, number] = [56, 189, 248];
const RGB_EMERALD: [number, number, number] = [52, 211, 153];
const RGB_AMBER: [number, number, number] = [244, 158, 10];
const RGB_CORAL: [number, number, number] = [248, 113, 113];
const ROUTE_AMBER = "#da8c05";

/** Maps a normalized `[0..1]` heat value to a 3-stop palette (`speed` or `consumption`). */
export function heatmapColor(ratio: number, mode: Exclude<RouteMapMode, "route">): string {
  const t = clamp(ratio, 0, 1);
  const low = mode === "speed" ? RGB_SKY : RGB_EMERALD;
  if (t <= 0.5) return interpolateHex(low, RGB_AMBER, t * 2);
  return interpolateHex(RGB_AMBER, RGB_CORAL, (t - 0.5) * 2);
}

function stageIdForTimestamp(timestamp: number, stages: readonly TripStage[]): number | null {
  if (stages.length === 0) return null;
  for (const stage of stages) {
    const end = stage.endTime ?? Number.POSITIVE_INFINITY;
    if (timestamp >= stage.startTime && timestamp <= end) return stage.id;
  }
  // Fallback to closest stage start if GPS timestamps drifted slightly from stage bounds
  let best = stages[0];
  let bestDiff = Math.abs(timestamp - best.startTime);
  for (let i = 1; i < stages.length; i += 1) {
    const diff = Math.abs(timestamp - stages[i].startTime);
    if (diff < bestDiff) {
      best = stages[i];
      bestDiff = diff;
    }
  }
  return best.id;
}

/**
 * Produces colored route segments and stage stop markers for `RouteMap`.
 * Pure and memoizable so scrubbing never recomputes segment colors.
 */
export function buildRouteHeatmap(
  projected: ProjectedRoute,
  coordinates: readonly TripCoordinate[],
  mode: RouteMapMode,
  stages: readonly TripStage[] = [],
  activeStageId: number | null = null,
): RouteHeatmapModel {
  const speeds = coordinates
    .map((point) => point.speedKmh)
    .filter((v): v is number => isFiniteReading(v));
  const consumptions = coordinates
    .map((point) => point.consumptionLPer100km)
    .filter((v): v is number => isFiniteReading(v) && v > 0);

  const hasSpeedData = speeds.length >= 2;
  const hasConsumptionData = consumptions.length >= 2;

  const activeMetricValues = mode === "speed" ? speeds : mode === "consumption" ? consumptions : [];
  const minValue = activeMetricValues.length > 0 ? Math.min(...activeMetricValues) : null;
  const maxValue = activeMetricValues.length > 0 ? Math.max(...activeMetricValues) : null;
  const span = minValue !== null && maxValue !== null ? Math.max(0.1, maxValue - minValue) : 1;

  const segments: RouteHeatSegment[] = [];
  const count = Math.min(projected.points.length, coordinates.length);

  for (let i = 0; i < count - 1; i += 1) {
    const p1 = projected.points[i];
    const p2 = projected.points[i + 1];
    const c1 = coordinates[i];
    const c2 = coordinates[i + 1];

    let color = ROUTE_AMBER;
    if (mode !== "route" && minValue !== null) {
      const v1 = mode === "speed" ? c1.speedKmh : c1.consumptionLPer100km;
      const v2 = mode === "speed" ? c2.speedKmh : c2.consumptionLPer100km;
      const sample =
        isFiniteReading(v1) && isFiniteReading(v2)
          ? (v1 + v2) / 2
          : isFiniteReading(v1)
            ? v1
            : isFiniteReading(v2)
              ? v2
              : null;
      if (sample !== null) {
        color = heatmapColor((sample - minValue) / span, mode);
      }
    }

    const segStageId =
      activeStageId !== null ? stageIdForTimestamp(c1.timestamp, stages) : null;
    segments.push({
      x1: p1.x,
      y1: p1.y,
      x2: p2.x,
      y2: p2.y,
      color,
      inActiveStage: activeStageId === null || segStageId === activeStageId,
    });
  }

  // Stage waypoint markers (stages 2..N mark layover boundaries on multi-leg trips)
  const stageMarkers: RouteStageMarker[] = [];
  if (stages.length > 1 && count > 0) {
    for (let s = 1; s < stages.length; s += 1) {
      const stage = stages[s];
      let bestIndex = 0;
      let bestDiff = Number.POSITIVE_INFINITY;
      for (let i = 0; i < count; i += 1) {
        const diff = Math.abs(coordinates[i].timestamp - stage.startTime);
        if (diff < bestDiff) {
          bestDiff = diff;
          bestIndex = i;
        }
      }
      stageMarkers.push({
        stageId: stage.id,
        stageNumber: stage.stageNumber,
        point: projected.points[bestIndex],
      });
    }
  }

  return {
    segments,
    stageMarkers,
    minValue,
    maxValue,
    hasSpeedData,
    hasConsumptionData,
  };
}

/* -------------------------------------------------------------------------- */
/* Route speed/consumption profile strip (reuses shared svg-geometry)         */
/* -------------------------------------------------------------------------- */

export interface RouteProfileSeries {
  values: (number | null)[];
  min: number;
  max: number;
  hasData: boolean;
}

/** Extracts a scalar series for `buildSparklinePaths` (`@/lib/svg-geometry`) from GPS coordinates. */
export function buildRouteProfileSeries(
  coordinates: readonly TripCoordinate[],
  mode: RouteMapMode,
): RouteProfileSeries {
  const useConsumption = mode === "consumption";
  const values = coordinates.map((point) => {
    const raw = useConsumption ? point.consumptionLPer100km : point.speedKmh;
    return isFiniteReading(raw) && raw >= 0 ? raw : null;
  });
  const finite = values.filter((v): v is number => v !== null);
  if (finite.length < 2) {
    return { values, min: 0, max: 1, hasData: false };
  }
  const min = useConsumption ? Math.max(0, Math.floor(Math.min(...finite) * 0.85)) : 0;
  const maxRaw = Math.max(...finite);
  const max = Math.max(min + 1, Math.ceil(maxRaw * 1.1));
  return { values, min, max, hasData: true };
}

/** Maps a horizontal `[0..1]` pointer ratio onto a valid coordinate index. */
export function pointIndexAtRatio(count: number, ratio: number): number | null {
  if (count <= 0) return null;
  if (count === 1) return 0;
  return Math.round(clamp(ratio, 0, 1) * (count - 1));
}
