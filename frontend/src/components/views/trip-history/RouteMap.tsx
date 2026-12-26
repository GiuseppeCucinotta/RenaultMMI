import { memo, useMemo } from "react";
import { Compass, Route } from "lucide-react";

import { TRIP_MAP_VIEWPORT } from "@/constants/trip";
import { useI18n, type TranslationKey } from "@/i18n";
import {
  buildRouteHeatmap,
  formatClock,
  formatConsumptionValue,
  formatScaleBar,
  niceScaleBarMeters,
  projectRoute,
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

export interface RouteMapProps {
  coordinates: TripCoordinates | null;
  stages?: readonly TripStage[];
  activeStageId?: number | null;
  mapMode: RouteMapMode;
  onMapModeChange: (mode: RouteMapMode) => void;
  scrubIndex?: number | null;
  consumptionUnit: ConsumptionUnit;
  loading?: boolean;
  className?: string;
}

const { width: WIDTH, height: HEIGHT, padding: PADDING } = TRIP_MAP_VIEWPORT;

const MAP_MODES: readonly { id: RouteMapMode; labelKey: TranslationKey }[] = [
  { id: "route", labelKey: "trip.history.mapMode.route" },
  { id: "speed", labelKey: "trip.history.mapMode.speed" },
  { id: "consumption", labelKey: "trip.history.mapMode.consumption" },
];

interface RouteMapSvgProps {
  projected: ProjectedRoute;
  heatmap: RouteHeatmapModel;
  mapMode: RouteMapMode;
  activeStageId: number | null;
  scaleBarWidth: number;
  scaleBarLabel: string;
  ariaLabel: string;
}

/**
 * Memoized SVG route/heatmap canvas.
 * Separated from the live scrub beacon so dragging along `TripProfileStrip` never
 * re-renders hundreds of heatmap segments on Raspberry Pi 5.
 */
const RouteMapSvg = memo(function RouteMapSvg({
  projected,
  heatmap,
  mapMode,
  activeStageId,
  scaleBarWidth,
  scaleBarLabel,
  ariaLabel,
}: RouteMapSvgProps) {
  return (
    <svg
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      preserveAspectRatio="xMidYMid meet"
      role="img"
      aria-label={ariaLabel}
      data-testid="trip-map"
      className="h-full w-full"
    >
      {/* Subtle instrument coordinate grid */}
      <g stroke="var(--warm-100)" strokeOpacity={0.05} strokeWidth={1}>
        {[0.25, 0.5, 0.75].map((ratio) => (
          <line key={`v-${ratio}`} x1={WIDTH * ratio} x2={WIDTH * ratio} y1={0} y2={HEIGHT} />
        ))}
        {[0.33, 0.66].map((ratio) => (
          <line key={`h-${ratio}`} x1={0} x2={WIDTH} y1={HEIGHT * ratio} y2={HEIGHT * ratio} />
        ))}
      </g>

      {/* Route rendering: two-pass halo polyline in plain route mode, colored segments in heatmap mode */}
      {mapMode === "route" && activeStageId === null ? (
        <>
          <polyline
            points={projected.path}
            fill="none"
            stroke="var(--warm-500)"
            strokeOpacity={0.22}
            strokeWidth={7}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          <polyline
            points={projected.path}
            fill="none"
            stroke="var(--warm-400)"
            strokeWidth={2.6}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        </>
      ) : (
        <g strokeLinecap="round">
          {heatmap.segments.map((seg, index) => (
            <line
              key={index}
              x1={seg.x1}
              y1={seg.y1}
              x2={seg.x2}
              y2={seg.y2}
              stroke={seg.color}
              strokeWidth={seg.inActiveStage ? 3.2 : 2}
              strokeOpacity={seg.inActiveStage ? 0.95 : 0.22}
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
        <circle r={9} fill="var(--warm-500)" fillOpacity={0.22} />
        <circle r={4.5} fill="var(--warm-400)" stroke="#1a1103" strokeWidth={1.5} />
      </g>

      {/* End marker */}
      <g transform={`translate(${projected.end.x}, ${projected.end.y})`}>
        <circle r={9} fill="#fff7ea" fillOpacity={0.18} />
        <circle r={4.5} fill="#fff7ea" stroke="var(--warm-500)" strokeWidth={2} />
      </g>

      {/* Scale bar */}
      <g transform={`translate(${PADDING}, ${HEIGHT - PADDING + 4})`}>
        <line
          x1={0}
          x2={scaleBarWidth}
          y1={0}
          y2={0}
          className="stroke-warm-100/45"
          strokeWidth={2}
        />
        <line x1={0} x2={0} y1={-3} y2={3} className="stroke-warm-100/45" strokeWidth={1.5} />
        <line
          x1={scaleBarWidth}
          x2={scaleBarWidth}
          y1={-3}
          y2={3}
          className="stroke-warm-100/45"
          strokeWidth={1.5}
        />
        <text x={scaleBarWidth + 7} y={3.5} className="fill-warm-100/55 text-[10px] tabular-nums">
          {scaleBarLabel}
        </text>
      </g>
    </svg>
  );
});

/**
 * Interactive trajectory map with Route / Speed Heatmap / Consumption Heatmap overlays,
 * stage highlight support, and a decoupled compositor-driven scrub beacon.
 */
export function RouteMap({
  coordinates,
  stages = [],
  activeStageId = null,
  mapMode,
  onMapModeChange,
  scrubIndex = null,
  consumptionUnit,
  loading = false,
  className,
}: RouteMapProps) {
  const { t } = useI18n();

  const projected = useMemo(
    () => projectRoute(coordinates?.points ?? [], TRIP_MAP_VIEWPORT),
    [coordinates],
  );

  const heatmap = useMemo(
    () =>
      projected && coordinates
        ? buildRouteHeatmap(projected, coordinates.points, mapMode, stages, activeStageId)
        : null,
    [projected, coordinates, mapMode, stages, activeStageId],
  );

  if (loading) {
    return (
      <div
        className={cn(
          "flex items-center justify-center gap-3 rounded-xl border border-warm-200/10 bg-warm-100/[0.02] text-sm text-warm-100/45",
          className,
        )}
      >
        <span className="h-2 w-2 rounded-full bg-warm-500 animate-pulse" />
        <span>{t("trip.history.loading")}</span>
      </div>
    );
  }

  if (!projected || !heatmap || !coordinates) {
    return (
      <div
        data-testid="trip-map-empty"
        className={cn(
          "flex flex-col items-center justify-center gap-2 rounded-xl border border-warm-200/10 bg-warm-100/[0.02] px-6 text-center",
          className,
        )}
      >
        <Route className="h-6 w-6 text-warm-100/25" strokeWidth={1.6} />
        <p className="text-base text-warm-100/45">
          {coordinates ? t("trip.history.noRoute") : t("trip.history.selectTrip")}
        </p>
      </div>
    );
  }

  const scaleBarMeters = niceScaleBarMeters(projected.metersPerUnit);
  const scaleBarWidth = scaleBarMeters / projected.metersPerUnit;
  const scaleBarLabel = formatScaleBar(scaleBarMeters);

  const validScrub =
    scrubIndex !== null && scrubIndex >= 0 && scrubIndex < projected.points.length
      ? {
          point: projected.points[scrubIndex],
          coord: coordinates.points[scrubIndex],
        }
      : null;

  return (
    <div
      className={cn(
        "relative overflow-hidden rounded-xl border border-warm-200/12 bg-warm-950/35",
        className,
      )}
    >
      {/* Memoized base map + heatmap */}
      <RouteMapSvg
        projected={projected}
        heatmap={heatmap}
        mapMode={mapMode}
        activeStageId={activeStageId}
        scaleBarWidth={scaleBarWidth}
        scaleBarLabel={scaleBarLabel}
        ariaLabel={t("trip.history.mapLabel")}
      />

      {/* Decoupled live scrub beacon overlay (preserves exact viewBox alignment without re-rendering heatmap) */}
      {validScrub ? (
        <svg
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          preserveAspectRatio="xMidYMid meet"
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full"
        >
          <g
            style={{
              transform: `translate3d(${validScrub.point.x}px, ${validScrub.point.y}px, 0)`,
            }}
          >
            <circle r={12} fill="var(--warm-400)" fillOpacity={0.28} />
            <circle r={5.5} fill="#fff7ea" stroke="var(--warm-500)" strokeWidth={2.2} />
          </g>
        </svg>
      ) : null}

      {/* Top-left overlay mode pills */}
      <div
        role="group"
        aria-label={t("trip.history.mapModeLabel")}
        className="absolute top-2.5 left-2.5 flex items-center gap-1 rounded-full border border-warm-200/15 bg-black/55 p-1 backdrop-blur-sm"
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
          className="pointer-events-none absolute top-2.5 right-2.5 flex items-center gap-2.5 rounded-full border border-warm-500/40 bg-black/70 px-3 py-1 text-xs tabular-nums text-warm-50 backdrop-blur-sm"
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
          className="pointer-events-none absolute top-2.5 right-3 flex items-center gap-1 text-[11px] font-medium tracking-widest text-warm-100/35"
        >
          <Compass className="h-3.5 w-3.5" strokeWidth={1.8} />
          <span>N</span>
        </div>
      )}

      {/* Bottom-right heatmap color scale legend */}
      {mapMode !== "route" && heatmap.minValue !== null && heatmap.maxValue !== null ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute right-3 bottom-2.5 flex items-center gap-2 rounded-full bg-black/50 px-2.5 py-1 text-[10px] tabular-nums text-warm-100/70 backdrop-blur-sm"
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
    </div>
  );
}
