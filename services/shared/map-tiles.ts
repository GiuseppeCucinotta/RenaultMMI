/**
 * Pure Web Mercator (EPSG:3857) projection and XYZ tile placement helpers.
 *
 * Shared between `frontend/` (`RouteMap.tsx`) and `services/trip-service/`
 * (`TilePrefetcher`) so the background offline cache fetches the **exact**
 * tiles the UI renders — zero drift, zero Node-only imports.
 */

export const TILE_SIZE = 256;
export const MAX_MERCATOR_LAT = 85.05112877980659;
export const EARTH_CIRCUMFERENCE_M = 40_075_016.68557849;

export const DEFAULT_MIN_TILE_ZOOM = 3;
export const DEFAULT_MAX_TILE_ZOOM = 16;
export const DEFAULT_SINGLE_POINT_ZOOM = 15;
/** Safety cap for {@link tilesForRadius} to prevent OOM on bogus radii/zooms. */
export const DEFAULT_MAX_RADIUS_TILES = 10_000;

const TILE_SUBDOMAINS = ["a", "b", "c"] as const;

export interface GeoCoord {
  lat: number;
  lon: number;
}

export interface TileCoord {
  z: number;
  x: number;
  y: number;
}

export interface MapViewportBox {
  width: number;
  height: number;
  padding: number;
}

export interface MapPoint2D {
  x: number;
  y: number;
}

export interface MapTilePlacement extends TileCoord {
  /** Left edge in viewport coordinates (may be negative at the left border). */
  left: number;
  /** Top edge in viewport coordinates (may be negative at the top border). */
  top: number;
  /** Rendered width and height in viewport coordinates (always square). */
  size: number;
  /** Stable React key (`z/x/y` + tile column for wrapped antimeridian cases). */
  key: string;
}

export interface WebMercatorProjectedRoute {
  /** SVG `points` attribute: `x,y x,y …`. */
  path: string;
  points: MapPoint2D[];
  start: MapPoint2D;
  end: MapPoint2D;
  /** Metres covered by one viewport unit at the viewport centre latitude. */
  metersPerUnit: number;
}

export interface WebMercatorPlan {
  projected: WebMercatorProjectedRoute;
  tiles: MapTilePlacement[];
  /** Integer XYZ zoom level used for the tiles. */
  zoom: number;
  /** Continuous fit zoom level before rounding to `zoom`. */
  exactZoom: number;
  centerLat: number;
  centerLon: number;
}

export interface WebMercatorPlanOptions {
  /**
   * Subset of points to fit the viewport to (e.g. an active stage on a
   * multi-leg trip). All valid `points` are still projected into the resulting frame.
   */
  fitPoints?: readonly GeoCoord[];
  minZoom?: number;
  maxZoom?: number;
  defaultZoom?: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function roundTenth(value: number): number {
  return Math.round(value * 10) / 10;
}

function isValidGeoCoord(point: GeoCoord): boolean {
  return Number.isFinite(point.lat) && Number.isFinite(point.lon);
}

/** Projects `(lat, lon)` to unit Web Mercator `[0, 1] × [0, 1]`. */
export function latLonToUnitMercator(lat: number, lon: number): { u: number; v: number } {
  const clampedLat = clamp(lat, -MAX_MERCATOR_LAT, MAX_MERCATOR_LAT);
  const sinLat = Math.sin((clampedLat * Math.PI) / 180);
  const u = (lon + 180) / 360;
  const v = 0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI);
  return { u, v };
}

/** Inverse of {@link latLonToUnitMercator} for the latitude axis. */
export function unitMercatorYToLat(v: number): number {
  const clampedV = clamp(v, 0, 1);
  const n = Math.PI - 2 * Math.PI * clampedV;
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

/** Projects `(lat, lon)` to world pixel coordinates at `zoom`. */
export function latLonToWorldPx(lat: number, lon: number, zoom: number): MapPoint2D {
  const worldSize = TILE_SIZE * Math.pow(2, zoom);
  const { u, v } = latLonToUnitMercator(lat, lon);
  return { x: u * worldSize, y: v * worldSize };
}

/**
 * Computes a Web Mercator viewport fit, projected SVG route coordinates, and
 * the exact list of XYZ map tiles covering `viewport`.
 *
 * Filters out non-finite (`NaN`/`Infinity`) coordinates before computing bounds
 * and returns `null` when fewer than 2 valid points remain (or when the viewport
 * dimensions are invalid).
 */
export function planWebMercatorRoute(
  points: readonly GeoCoord[],
  viewport: MapViewportBox,
  options: WebMercatorPlanOptions = {},
): WebMercatorPlan | null {
  if (
    !Number.isFinite(viewport.width) ||
    !Number.isFinite(viewport.height) ||
    viewport.width <= 0 ||
    viewport.height <= 0
  ) {
    return null;
  }

  const validPoints = points.filter(isValidGeoCoord);
  if (validPoints.length < 2) return null;

  const minZoom = options.minZoom ?? DEFAULT_MIN_TILE_ZOOM;
  const maxZoom = options.maxZoom ?? DEFAULT_MAX_TILE_ZOOM;
  const defaultZoom = options.defaultZoom ?? DEFAULT_SINGLE_POINT_ZOOM;

  const validFitPoints = options.fitPoints?.filter(isValidGeoCoord);
  const fitSource =
    validFitPoints && validFitPoints.length > 0 ? validFitPoints : validPoints;

  let minU = Number.POSITIVE_INFINITY;
  let maxU = Number.NEGATIVE_INFINITY;
  let minV = Number.POSITIVE_INFINITY;
  let maxV = Number.NEGATIVE_INFINITY;

  for (const point of fitSource) {
    const { u, v } = latLonToUnitMercator(point.lat, point.lon);
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }

  const padding = Number.isFinite(viewport.padding) ? Math.max(0, viewport.padding) : 0;
  const innerWidth = Math.max(1, viewport.width - padding * 2);
  const innerHeight = Math.max(1, viewport.height - padding * 2);
  const spanU = Math.max(0, maxU - minU);
  const spanV = Math.max(0, maxV - minV);

  let exactZoom: number;
  if (spanU < 1e-9 && spanV < 1e-9) {
    exactZoom = clamp(defaultZoom, minZoom, maxZoom);
  } else {
    const scaleX = spanU > 1e-12 ? innerWidth / (spanU * TILE_SIZE) : Number.POSITIVE_INFINITY;
    const scaleY = spanV > 1e-12 ? innerHeight / (spanV * TILE_SIZE) : Number.POSITIVE_INFINITY;
    const rawZoom = Math.log2(Math.min(scaleX, scaleY));
    exactZoom = Number.isFinite(rawZoom)
      ? clamp(rawZoom, minZoom, maxZoom)
      : clamp(defaultZoom, minZoom, maxZoom);
  }

  // Round rather than ceil so we avoid 4x tile explosions and tiny downscaled street labels.
  const tileZoom = clamp(Math.round(exactZoom), minZoom, maxZoom);
  const centerU = (minU + maxU) / 2;
  const centerV = (minV + maxV) / 2;
  const worldScale = TILE_SIZE * Math.pow(2, exactZoom);
  const halfW = viewport.width / 2;
  const halfH = viewport.height / 2;

  const projectedPoints: MapPoint2D[] = validPoints.map((point) => {
    const { u, v } = latLonToUnitMercator(point.lat, point.lon);
    return {
      x: roundTenth(halfW + (u - centerU) * worldScale),
      y: roundTenth(halfH + (v - centerV) * worldScale),
    };
  });

  const centerLat = unitMercatorYToLat(centerV);
  const centerLon = centerU * 360 - 180;
  const cosLat = Math.max(0.05, Math.cos((centerLat * Math.PI) / 180));
  const metersPerUnit = (EARTH_CIRCUMFERENCE_M * cosLat) / worldScale;

  const tileCountPerAxis = Math.pow(2, tileZoom);
  const uLeft = centerU - halfW / worldScale;
  const uRight = centerU + halfW / worldScale;
  const vTop = centerV - halfH / worldScale;
  const vBottom = centerV + halfH / worldScale;

  const minTx = Math.floor(uLeft * tileCountPerAxis);
  const maxTx = Math.floor(uRight * tileCountPerAxis);
  const minTy = Math.max(0, Math.floor(vTop * tileCountPerAxis));
  const maxTy = Math.min(tileCountPerAxis - 1, Math.floor(vBottom * tileCountPerAxis));
  const renderedTileSize = worldScale / tileCountPerAxis;

  const tiles: MapTilePlacement[] = [];
  for (let ty = minTy; ty <= maxTy; ty += 1) {
    const top = halfH + (ty / tileCountPerAxis - centerV) * worldScale;
    if (top >= viewport.height || top + renderedTileSize <= 0) continue;

    for (let tx = minTx; tx <= maxTx; tx += 1) {
      const left = halfW + (tx / tileCountPerAxis - centerU) * worldScale;
      if (left >= viewport.width || left + renderedTileSize <= 0) continue;
      const wrappedX = ((tx % tileCountPerAxis) + tileCountPerAxis) % tileCountPerAxis;
      tiles.push({
        z: tileZoom,
        x: wrappedX,
        y: ty,
        left,
        top,
        size: renderedTileSize,
        key: `${tileZoom}/${wrappedX}/${ty}@${tx}`,
      });
    }
  }

  return {
    projected: {
      path: projectedPoints.map((p) => `${p.x},${p.y}`).join(" "),
      points: projectedPoints,
      start: projectedPoints[0],
      end: projectedPoints[projectedPoints.length - 1],
      metersPerUnit,
    },
    tiles,
    zoom: tileZoom,
    exactZoom,
    centerLat,
    centerLon,
  };
}

/**
 * Generates deduplicated XYZ tile coordinates covering a square radius around
 * `(centerLat, centerLon)` across the given zoom levels, capped at `maxTiles`
 * (default 10 000) to protect memory against huge radii at high zoom levels.
 *
 * Used by the home-area pre-warmer and the `map:prefetch` CLI.
 */
export function tilesForRadius(
  centerLat: number,
  centerLon: number,
  radiusKm: number,
  zooms: readonly number[],
  maxTiles = DEFAULT_MAX_RADIUS_TILES,
): TileCoord[] {
  if (
    !Number.isFinite(centerLat) ||
    !Number.isFinite(centerLon) ||
    !Number.isFinite(radiusKm) ||
    radiusKm <= 0 ||
    !Number.isFinite(maxTiles) ||
    maxTiles <= 0
  ) {
    return [];
  }

  const limit = Math.floor(maxTiles);
  const clampedLat = clamp(centerLat, -MAX_MERCATOR_LAT, MAX_MERCATOR_LAT);
  const dLat = radiusKm / 111.32;
  const dLon = Math.min(
    180,
    radiusKm / (111.32 * Math.max(0.1, Math.cos((clampedLat * Math.PI) / 180))),
  );

  const northLat = clamp(clampedLat + dLat, -MAX_MERCATOR_LAT, MAX_MERCATOR_LAT);
  const southLat = clamp(clampedLat - dLat, -MAX_MERCATOR_LAT, MAX_MERCATOR_LAT);
  const westLon = centerLon - dLon;
  const eastLon = centerLon + dLon;

  const nw = latLonToUnitMercator(northLat, westLon);
  const se = latLonToUnitMercator(southLat, eastLon);

  const seen = new Set<string>();
  const result: TileCoord[] = [];

  for (const rawZoom of zooms) {
    if (result.length >= limit) break;
    const z = Math.round(rawZoom);
    if (!Number.isInteger(z) || z < 0 || z > 18) continue;
    const n = Math.pow(2, z);
    const minTx = Math.floor(nw.u * n);
    const maxTx = Math.floor(se.u * n);
    const minTy = Math.max(0, Math.floor(nw.v * n));
    const maxTy = Math.min(n - 1, Math.floor(se.v * n));

    for (let ty = minTy; ty <= maxTy; ty += 1) {
      if (result.length >= limit) break;
      for (let tx = minTx; tx <= maxTx; tx += 1) {
        if (result.length >= limit) break;
        const x = ((tx % n) + n) % n;
        const key = `${z}/${x}/${ty}`;
        if (seen.has(key)) continue;
        seen.add(key);
        result.push({ z, x, y: ty });
      }
    }
  }

  return result;
}

/**
 * Substitutes `{s}`, `{z}`, `{x}`, `{y}` placeholders in a tile URL template.
 * `{s}` deterministically selects from `["a", "b", "c"]` based on `(x + y) % 3`.
 */
export function buildTileUrl(template: string, tile: TileCoord): string {
  const idx = (((tile.x + tile.y) % TILE_SUBDOMAINS.length) + TILE_SUBDOMAINS.length) % TILE_SUBDOMAINS.length;
  const subdomain = TILE_SUBDOMAINS[idx];
  return template
    .replace(/\{s\}/g, subdomain)
    .replace(/\{z\}/g, String(tile.z))
    .replace(/\{x\}/g, String(tile.x))
    .replace(/\{y\}/g, String(tile.y));
}
