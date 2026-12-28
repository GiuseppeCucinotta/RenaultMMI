import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Compass, Route } from "lucide-react";

import {
  buildTileUrl,
  planWebMercatorRoute,
  type MapTilePlacement,
  type MapViewportBox,
} from "@shared/map-tiles";
import { TRIP_MAP_VIEWPORT } from "@/constants/trip";
import { useI18n, type TranslationKey } from "@/i18n";
import {
  buildRouteHeatmap,
  formatClock,
  formatConsumptionValue,
  formatScaleBar,
  niceScaleBarMeters,
  type ProjectedRoute,
  type RouteHeatmapModel,
} from "@/lib/trip-view";
import { cn } from "@/lib/utils";
import type {
  ConsumptionUnit,
  RouteMapMode,
  TripCoordinates,
  TripStage,
} from "@/types/trip";

export type RouteMapTileStyle = "osm-light" | "dark" | "raw";

export interface RouteMapProps {
  coordinates: TripCoordinates | null;
  stages?: readonly TripStage[];
  activeStageId?: number | null;
  mapMode: RouteMapMode;
  onMapModeChange: (mode: RouteMapMode) => void;
  scrubIndex?: number | null;
  consumptionUnit: ConsumptionUnit;
  /** `trip-service` base URL when live; uses local disk-cached `/api/map/tiles/:z/:x/:y`. */
  serviceBaseUrl?: string | null;
  /** Controls whether the warm dark invert filter is applied to tiles (default `"osm-light"`). */
  tileStyle?: RouteMapTileStyle;
  /** Cache-busting version/namespace token for tile URLs (defaults to `tileStyle`). */
  tileNamespace?: string;
  /** Incrementing key that clears failed tile states so offline tiles retry cleanly. */
  tileRetryKey?: number;
  loading?: boolean;
  className?: string;
}

const MAP_PADDING = TRIP_MAP_VIEWPORT.padding;
/** Direct OpenStreetMap fallback used only in browser-only mock mode (no `trip-service`). */
const MOCK_TILE_URL_TEMPLATE = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";

const TILE_STYLE_FILTERS: Record<RouteMapTileStyle, string | undefined> = {
  "osm-light":
    "grayscale(1) invert(1) sepia(0.32) hue-rotate(-12deg) brightness(0.76) contrast(1.18)",
  dark: undefined,
  raw: undefined,
};

const MAP_MODES: readonly { id: RouteMapMode; labelKey: TranslationKey }[] = [
  { id: "route", labelKey: "trip.history.mapMode.route" },
  { id: "speed", labelKey: "trip.history.mapMode.speed" },
  { id: "consumption", labelKey: "trip.history.mapMode.consumption" },
];

type TileLoadState = "loaded" | "error";

interface RouteMapTilesProps {
  viewport: MapViewportBox;
  tiles: readonly MapTilePlacement[];
  tileUrlTemplate: string;
  tileStyle: RouteMapTileStyle;
  retryToken: string;
  onLoadedChange: (hasLoaded: boolean) => void;
}

function clearErroredTiles(prev: Record<string, TileLoadState>): Record<string, TileLoadState> {
  let changed = false;
  const next: Record<string, TileLoadState> = {};
  for (const [url, state] of Object.entries(prev)) {
    if (state === "error") {
      changed = true;
    } else {
      next[url] = state;
    }
  }
  return changed ? next : prev;
}

/**
 * Memoized map tile layer aligned 1:1 with the route SVG via shared Web
 * Mercator coordinates.
 *
 * Strictly decoupled from `mapMode` and `scrubIndex` so switching heatmaps or
 * dragging along `TripProfileStrip` never re-renders or re-requests map tiles
 * on Raspberry Pi 5. Failed/offline tiles stay transparent, revealing the dark
 * radar coordinate grid underneath, and automatically retry when the browser
 * regains connectivity (`online` event) or when selection / `tileRetryKey`
 * changes.
 */
const RouteMapTiles = memo(function RouteMapTiles({
  viewport,
  tiles,
  tileUrlTemplate,
  tileStyle,
  retryToken,
  onLoadedChange,
}: RouteMapTilesProps) {
  const [tileStates, setTileStates] = useState<Record<string, TileLoadState>>({});

  useEffect(() => {
    setTileStates({});
  }, [tileUrlTemplate]);

  useEffect(() => {
    setTileStates(clearErroredTiles);
  }, [retryToken]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleOnline = () => {
      setTileStates(clearErroredTiles);
    };
    window.addEventListener("online", handleOnline);
    return () => window.removeEventListener("online", handleOnline);
  }, []);

  const markTile = useCallback((url: string, state: TileLoadState) => {
    setTileStates((prev) => (prev[url] === state ? prev : { ...prev, [url]: state }));
  }, []);

  const hasLoaded = useMemo(
    () =>
      tiles.some((tile) => tileStates[buildTileUrl(tileUrlTemplate, tile)] === "loaded"),
    [tiles, tileUrlTemplate, tileStates],
  );

  useEffect(() => {
    onLoadedChange(hasLoaded);
  }, [hasLoaded, onLoadedChange]);

  const filter = TILE_STYLE_FILTERS[tileStyle];

  return (
    <svg
      viewBox={`0 0 ${viewport.width} ${viewport.height}`}
      preserveAspectRatio="xMidYMid meet"
      aria-hidden="true"
      data-testid="trip-map-tiles"
      className="pointer-events-none absolute inset-0 h-full w-full"
      style={filter ? { filter } : undefined}
    >
      {tiles.map((tile) => {
        const href = buildTileUrl(tileUrlTemplate, tile);
        const state = tileStates[href];
        if (state === "error") return null;
        return (
          <image
            key={tile.key}
            href={href}
            x={tile.left}
            y={tile.top}
            width={tile.size + 0.5}
            height={tile.size + 0.5}
            preserveAspectRatio="none"
            className={cn(
              "transition-opacity duration-200 motion-reduce:transition-none",
              state === "loaded" ? "opacity-100" : "opacity-0",
            )}
            onLoad={() => markTile(href, "loaded")}
            onError={() => markTile(href, "error")}
          />
        );
      })}
    </svg>
  );
});

interface RouteMapSvgProps {
  viewport: MapViewportBox;
  projected: ProjectedRoute;
  heatmap: RouteHeatmapModel;
  mapMode: RouteMapMode;
  activeStageId: number | null;
  hasMapTiles: boolean;
  scaleBarWidth: number;
  scaleBarLabel: string;
  ariaLabel: string;
}

/**
 * Memoized SVG route/heatmap canvas.
 * Separated from both the tile layer and the live scrub beacon so dragging
 * along `TripProfileStrip` never re-renders hundreds of heatmap segments.
 */
const RouteMapSvg = memo(function RouteMapSvg({
  viewport,
  projected,
  heatmap,
  mapMode,
  activeStageId,
  hasMapTiles,
  scaleBarWidth,
  scaleBarLabel,
  ariaLabel,
}: RouteMapSvgProps) {
  const { width, height, padding } = viewport;

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="xMidYMid meet"
      role="img"
      aria-label={ariaLabel}
      data-testid="trip-map"
      className="relative z-10 h-full w-full"
    >
      {/* Subtle instrument coordinate grid (full strength in offline radar fallback) */}
      <g
        stroke="var(--warm-100)"
        strokeOpacity={hasMapTiles ? 0.02 : 0.055}
        strokeWidth={1}
      >
        {[0.25, 0.5, 0.75].map((ratio) => (
          <line key={`v-${ratio}`} x1={width * ratio} x2={width * ratio} y1={0} y2={height} />
        ))}
        {[0.33, 0.66].map((ratio) => (
          <line key={`h-${ratio}`} x1={0} x2={width} y1={height * ratio} y2={height * ratio} />
        ))}
      </g>

      {/* Route rendering: dark casing + halo polyline in plain route mode, colored segments in heatmap mode */}
      {mapMode === "route" && activeStageId === null ? (
        <>
          {hasMapTiles ? (
            <polyline
              points={projected.path}
              fill="none"
              stroke="#0d0904"
              strokeOpacity={0.78}
              strokeWidth={6.5}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          ) : null}
          <polyline
            points={projected.path}
            fill="none"
            stroke="var(--warm-500)"
            strokeOpacity={0.24}
            strokeWidth={7.5}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          <polyline
            points={projected.path}
            fill="none"
            stroke="var(--warm-400)"
            strokeWidth={2.8}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        </>
      ) : (
        <g strokeLinecap="round">
          {hasMapTiles
            ? heatmap.segments.map((seg, index) =>
                seg.inActiveStage ? (
                  <line
                    key={`c-${index}`}
                    x1={seg.x1}
                    y1={seg.y1}
                    x2={seg.x2}
                    y2={seg.y2}
                    stroke="#0d0904"
                    strokeWidth={6.2}
                    strokeOpacity={0.75}
                  />
                ) : null,
              )
            : null}
          {heatmap.segments.map((seg, index) => (
            <line
              key={index}
              x1={seg.x1}
              y1={seg.y1}
              x2={seg.x2}
              y2={seg.y2}
              stroke={seg.color}
              strokeWidth={seg.inActiveStage ? 3.2 : 2}
              strokeOpacity={seg.inActiveStage ? 0.96 : 0.24}
            />
          ))}
        </g>
      )}

      {/* Stage transition markers on multi-leg trips */}
      {heatmap.stageMarkers.map((marker) => {
        const isSelected = activeStageId === marker.stageId;
        return (
          <g key={marker.stageId} transform={`translate(${marker.point.x}, ${marker.point.y})`}>
            <circle
              r={isSelected ? 8 : 6.5}
              fill="#1a1103"
              stroke={isSelected ? "#fff7ea" : "var(--warm-400)"}
              strokeWidth={1.6}
            />
            <text
              y={3}
              textAnchor="middle"
              className="fill-warm-100 text-[8.5px] font-semibold tabular-nums"
            >
              {marker.stageNumber}
            </text>
          </g>
        );
      })}

      {/* Start marker */}
      <g transform={`translate(${projected.start.x}, ${projected.start.y})`}>
        <circle r={9.5} fill="#0d0904" fillOpacity={hasMapTiles ? 0.6 : 0} />
        <circle r={9} fill="var(--warm-500)" fillOpacity={0.24} />
        <circle r={4.5} fill="var(--warm-400)" stroke="#1a1103" strokeWidth={1.5} />
      </g>

      {/* End marker */}
      <g transform={`translate(${projected.end.x}, ${projected.end.y})`}>
        <circle r={9.5} fill="#0d0904" fillOpacity={hasMapTiles ? 0.6 : 0} />
        <circle r={9} fill="#fff7ea" fillOpacity={0.2} />
        <circle r={4.5} fill="#fff7ea" stroke="var(--warm-500)" strokeWidth={2} />
      </g>

      {/* Scale bar */}
      <g transform={`translate(${padding}, ${height - padding + 6})`}>
        {hasMapTiles ? (
          <rect
            x={-6}
            y={-9}
            width={scaleBarWidth + 56}
            height={18}
            rx={9}
            fill="#0d0904"
            fillOpacity={0.55}
          />
        ) : null}
        <line
          x1={0}
          x2={scaleBarWidth}
          y1={0}
          y2={0}
          className="stroke-warm-100/65"
          strokeWidth={2}
        />
        <line x1={0} x2={0} y1={-3} y2={3} className="stroke-warm-100/65" strokeWidth={1.5} />
        <line
          x1={scaleBarWidth}
          x2={scaleBarWidth}
          y1={-3}
          y2={3}
          className="stroke-warm-100/65"
          strokeWidth={1.5}
        />
        <text x={scaleBarWidth + 7} y={3.5} className="fill-warm-100/75 text-[10px] tabular-nums">
          {scaleBarLabel}
        </text>
      </g>
    </svg>
  );
});

/**
 * Interactive trajectory map with offline-first background tiles (cached in
 * SQLite by `trip-service`, automatic fallback to the dark radar grid),
 * Route / Speed / Consumption heatmap overlays, stage auto-fit, and a decoupled
 * compositor-driven scrub beacon.
 */
export function RouteMap({
  coordinates,
  stages = [],
  activeStageId = null,
  mapMode,
  onMapModeChange,
  scrubIndex = null,
  consumptionUnit,
  serviceBaseUrl = null,
  tileStyle = "osm-light",
  tileNamespace,
  tileRetryKey = 0,
  loading = false,
  className,
}: RouteMapProps) {
  const { t } = useI18n();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [boxSize, setBoxSize] = useState<{ width: number; height: number }>({
    width: TRIP_MAP_VIEWPORT.width,
    height: TRIP_MAP_VIEWPORT.height,
  });
  const [hasMapTiles, setHasMapTiles] = useState(false);

  // Measure ONE persistent outer box across loading / empty / active states so
  // ResizeObserver never detaches and tiles stay edge-to-edge without letterboxing.
  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;

    const applySize = (width: number, height: number) => {
      const w = Math.round(width);
      const h = Math.round(height);
      if (w < 64 || h < 64) return;
      setBoxSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
    };

    const initial = node.getBoundingClientRect();
    applySize(initial.width, initial.height);

    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect) applySize(rect.width, rect.height);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const viewport: MapViewportBox = useMemo(
    () => ({ width: boxSize.width, height: boxSize.height, padding: MAP_PADDING }),
    [boxSize],
  );

  const validPoints = useMemo(
    () =>
      (coordinates?.points ?? []).filter(
        (pt) => Number.isFinite(pt.lat) && Number.isFinite(pt.lon),
      ),
    [coordinates],
  );

  // Auto-fit to the active stage's points when a leg is selected on a multi-stage trip.
  const fitPoints = useMemo(() => {
    if (activeStageId === null || validPoints.length === 0) return undefined;
    const stage = stages.find((entry) => entry.id === activeStageId);
    if (!stage) return undefined;
    const end = stage.endTime ?? Number.POSITIVE_INFINITY;
    const subset = validPoints.filter(
      (pt) => pt.timestamp >= stage.startTime && pt.timestamp <= end,
    );
    return subset.length > 0 ? subset : undefined;
  }, [activeStageId, validPoints, stages]);

  const plan = useMemo(
    () => planWebMercatorRoute(validPoints, viewport, { fitPoints }),
    [validPoints, viewport, fitPoints],
  );

  const projected = plan?.projected ?? null;

  const heatmap = useMemo(
    () =>
      projected && validPoints.length > 0
        ? buildRouteHeatmap(projected, validPoints, mapMode, stages, activeStageId)
        : null,
    [projected, validPoints, mapMode, stages, activeStageId],
  );

  const cacheVersion = encodeURIComponent(tileNamespace ?? tileStyle);
  const tileUrlTemplate = useMemo(
    () =>
      serviceBaseUrl
        ? `${serviceBaseUrl.replace(/\/+$/, "")}/api/map/tiles/{z}/{x}/{y}?v=${cacheVersion}`
        : MOCK_TILE_URL_TEMPLATE,
    [serviceBaseUrl, cacheVersion],
  );

  // Reset loaded state whenever loading begins or the route / tile source changes
  // so stale vignettes or attributions never flash over the offline radar grid.
  useEffect(() => {
    setHasMapTiles(false);
  }, [loading, coordinates, tileUrlTemplate]);

  const retryToken = `${coordinates?.tripId ?? "none"}:${validPoints.length}:${activeStageId ?? "all"}:${tileRetryKey}`;

  const isReady = !loading && Boolean(plan && projected && heatmap && coordinates);

  const scaleBarMeters = projected ? niceScaleBarMeters(projected.metersPerUnit) : 0;
  const scaleBarWidth = projected ? scaleBarMeters / projected.metersPerUnit : 0;
  const scaleBarLabel = projected ? formatScaleBar(scaleBarMeters) : "";

  const validScrub =
    projected &&
    scrubIndex !== null &&
    scrubIndex >= 0 &&
    scrubIndex < projected.points.length &&
    scrubIndex < validPoints.length
      ? {
          point: projected.points[scrubIndex],
          coord: validPoints[scrubIndex],
        }
      : null;

  return (
    <div
      ref={containerRef}
      data-testid={!loading && !isReady ? "trip-map-empty" : undefined}
      className={cn(
        "relative overflow-hidden rounded-xl border",
        isReady
          ? "border-warm-200/12 bg-warm-950/35"
          : "flex flex-col items-center justify-center border-warm-200/10 bg-warm-100/[0.02]",
        className,
      )}
    >
      {loading ? (
        <div className="flex items-center justify-center gap-3 text-sm text-warm-100/45">
          <span className="h-2 w-2 rounded-full bg-warm-500 animate-pulse" />
          <span>{t("trip.history.loading")}</span>
        </div>
      ) : !plan || !projected || !heatmap || !coordinates ? (
        <div className="flex flex-col items-center justify-center gap-2 px-6 text-center">
          <Route className="h-6 w-6 text-warm-100/25" strokeWidth={1.6} />
          <p className="text-base text-warm-100/45">
            {coordinates ? t("trip.history.noRoute") : t("trip.history.selectTrip")}
          </p>
        </div>
      ) : (
        <>
          {/* Memoized map tile layer (auto-falls back to radar grid if offline) */}
          <RouteMapTiles
            viewport={viewport}
            tiles={plan.tiles}
            tileUrlTemplate={tileUrlTemplate}
            tileStyle={tileStyle}
            retryToken={retryToken}
            onLoadedChange={setHasMapTiles}
          />

          {/* Subtle warm vignette blending map edges into the RenaultMMI cabin frame */}
          {hasMapTiles ? (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-[5]"
              style={{
                background:
                  "radial-gradient(ellipse at center, transparent 58%, rgba(13, 9, 4, 0.52) 100%)",
              }}
            />
          ) : null}

          {/* Memoized route + heatmap SVG */}
          <RouteMapSvg
            viewport={viewport}
            projected={projected}
            heatmap={heatmap}
            mapMode={mapMode}
            activeStageId={activeStageId}
            hasMapTiles={hasMapTiles}
            scaleBarWidth={scaleBarWidth}
            scaleBarLabel={scaleBarLabel}
            ariaLabel={t("trip.history.mapLabel")}
          />

          {/* Decoupled live scrub beacon overlay (preserves exact viewBox alignment without re-rendering map/heatmap) */}
          {validScrub ? (
            <svg
              viewBox={`0 0 ${viewport.width} ${viewport.height}`}
              preserveAspectRatio="xMidYMid meet"
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 z-20 h-full w-full"
            >
              <g
                style={{
                  transform: `translate3d(${validScrub.point.x}px, ${validScrub.point.y}px, 0)`,
                }}
              >
                <circle r={12} fill="var(--warm-400)" fillOpacity={0.32} />
                <circle r={5.5} fill="#fff7ea" stroke="var(--warm-500)" strokeWidth={2.2} />
              </g>
            </svg>
          ) : null}

          {/* Top-left overlay mode pills */}
          <div
            role="group"
            aria-label={t("trip.history.mapModeLabel")}
            className="absolute top-2.5 left-2.5 z-30 flex items-center gap-1 rounded-full border border-warm-200/15 bg-black/60 p-1 backdrop-blur-sm"
          >
            {MAP_MODES.map((entry) => {
              const disabled =
                (entry.id === "speed" && !heatmap.hasSpeedData) ||
                (entry.id === "consumption" && !heatmap.hasConsumptionData);
              const active = mapMode === entry.id;
              return (
                <button
                  key={entry.id}
                  type="button"
                  disabled={disabled}
                  aria-pressed={active}
                  onClick={() => onMapModeChange(entry.id)}
                  className={cn(
                    "flex h-10 shrink-0 items-center justify-center rounded-full px-3.5 text-sm tracking-wide transition-colors whitespace-nowrap",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80",
                    active
                      ? "bg-warm-500/25 font-medium text-warm-200"
                      : "text-warm-100/55 hover:text-warm-50",
                    disabled && "cursor-not-allowed opacity-30",
                  )}
                >
                  {t(entry.labelKey)}
                </button>
              );
            })}
          </div>

          {/* Top-right: either live scrub readout pill OR subtle North indicator */}
          {validScrub ? (
            <div
              data-testid="trip-scrub-readout"
              className="pointer-events-none absolute top-2.5 right-2.5 z-30 flex items-center gap-2.5 rounded-full border border-warm-500/40 bg-black/75 px-3 py-1 text-xs tabular-nums text-warm-50 backdrop-blur-sm"
            >
              <span className="text-warm-300">{formatClock(validScrub.coord.timestamp)}</span>
              {validScrub.coord.speedKmh !== null ? (
                <span>{Math.round(validScrub.coord.speedKmh)} km/h</span>
              ) : null}
              {validScrub.coord.consumptionLPer100km !== null ? (
                <span className="text-warm-100/70">
                  {formatConsumptionValue(validScrub.coord.consumptionLPer100km, consumptionUnit)}
                </span>
              ) : null}
            </div>
          ) : (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute top-2.5 right-3 z-30 flex items-center gap-1 rounded-full bg-black/40 px-2 py-0.5 text-[11px] font-medium tracking-widest text-warm-100/45 backdrop-blur-xs"
            >
              <Compass className="h-3.5 w-3.5" strokeWidth={1.8} />
              <span>N</span>
            </div>
          )}

          {/* Bottom-right: heatmap color scale legend and/or OSM attribution */}
          <div className="pointer-events-none absolute right-3 bottom-2.5 z-30 flex items-center gap-2">
            {mapMode !== "route" && heatmap.minValue !== null && heatmap.maxValue !== null ? (
              <div
                aria-hidden="true"
                className="flex items-center gap-2 rounded-full bg-black/60 px-2.5 py-1 text-[10px] tabular-nums text-warm-100/75 backdrop-blur-sm"
              >
                <span>
                  {mapMode === "speed"
                    ? `${Math.round(heatmap.minValue)} km/h`
                    : formatConsumptionValue(heatmap.minValue, consumptionUnit)}
                </span>
                <span
                  className={cn(
                    "h-1.5 w-16 rounded-full",
                    mapMode === "speed"
                      ? "bg-gradient-to-r from-sky-400 via-warm-400 to-red-400"
                      : "bg-gradient-to-r from-emerald-400 via-warm-400 to-red-400",
                  )}
                />
                <span>
                  {mapMode === "speed"
                    ? `${Math.round(heatmap.maxValue)} km/h`
                    : formatConsumptionValue(heatmap.maxValue, consumptionUnit)}
                </span>
              </div>
            ) : null}

            {hasMapTiles ? (
              <span
                data-testid="trip-map-attribution"
                className="rounded-full bg-black/50 px-2 py-0.5 text-[9px] tracking-wide text-warm-100/45 backdrop-blur-xs"
              >
                {t("trip.history.mapAttribution")}
              </span>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
