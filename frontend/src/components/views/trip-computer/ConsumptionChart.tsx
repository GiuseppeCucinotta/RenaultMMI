import { memo, useEffect, useId, useMemo, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { X } from "lucide-react";

import { SectionLabel } from "@/components/ui/telemetry-primitives";
import { useI18n, type TranslationKey } from "@/i18n";
import {
  buildTripChartModel,
  formatConsumptionValue,
  formatDistanceKm,
  formatLiters,
  formatMoney,
  type TripChartModel,
} from "@/lib/trip-view";
import { cn } from "@/lib/utils";
import type { ConsumptionUnit, TripChartMode, TripSeries } from "@/types/trip";

export interface ConsumptionChartProps {
  series: TripSeries;
  chartMode: TripChartMode;
  onChartModeChange: (mode: TripChartMode) => void;
  consumptionUnit: ConsumptionUnit;
  currency: string;
  className?: string;
}

const CHART_VIEWPORT = {
  width: 760,
  height: 215,
  padLeft: 10,
  padRight: 44,
  padTop: 14,
  padBottom: 24,
} as const;

const CHART_MODES: readonly { id: TripChartMode; labelKey: TranslationKey }[] = [
  { id: "consumption", labelKey: "trip.computer.chartMode.consumption" },
  { id: "distance", labelKey: "trip.computer.chartMode.distance" },
  { id: "cost", labelKey: "trip.computer.chartMode.cost" },
  { id: "liters", labelKey: "trip.computer.chartMode.liters" },
];

const REVEAL_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];
const REVEAL_INITIAL = { width: 0 };
const REVEAL_TARGET = { width: CHART_VIEWPORT.width };

interface TripChartPlotProps {
  model: TripChartModel;
  chartMode: TripChartMode;
  selectedIndex: number | null;
  onSelectBucket: (index: number) => void;
  reducedMotion: boolean;
  revealKey: string;
  ariaLabel: string;
}

/**
 * Memoized SVG chart canvas decoupled from header readouts.
 * Uses cheap two-pass SVG halo strokes (zero CSS `drop-shadow` filters) for Pi 5 performance.
 */
const TripChartPlot = memo(function TripChartPlot({
  model,
  chartMode,
  selectedIndex,
  onSelectBucket,
  reducedMotion,
  revealKey,
  ariaLabel,
}: TripChartPlotProps) {
  const uid = useId();
  const barGradId = `${uid}-bar`;
  const barActiveGradId = `${uid}-bar-active`;
  const areaGradId = `${uid}-area`;
  const clipId = `${uid}-clip`;

  const hasSelection = selectedIndex !== null;
  const selectedBar = selectedIndex !== null ? model.bars[selectedIndex] : null;
  const selectedDot =
    selectedIndex !== null ? model.lineDots.find((dot) => dot.index === selectedIndex) : null;

  return (
    <svg
      viewBox={`0 0 ${CHART_VIEWPORT.width} ${CHART_VIEWPORT.height}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={ariaLabel}
      className="min-h-0 w-full flex-1 select-none"
    >
      <defs>
        <linearGradient id={barGradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--warm-400)" stopOpacity={chartMode === "consumption" ? 0.34 : 0.75} />
          <stop offset="100%" stopColor="var(--warm-500)" stopOpacity={chartMode === "consumption" ? 0.08 : 0.18} />
        </linearGradient>
        <linearGradient id={barActiveGradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--warm-300)" stopOpacity={0.95} />
          <stop offset="100%" stopColor="var(--warm-500)" stopOpacity={0.35} />
        </linearGradient>
        <linearGradient id={areaGradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--warm-500)" stopOpacity={0.26} />
          <stop offset="100%" stopColor="var(--warm-500)" stopOpacity={0.01} />
        </linearGradient>
        <clipPath id={clipId}>
          <motion.rect
            key={revealKey}
            x={0}
            y={0}
            height={CHART_VIEWPORT.height}
            initial={reducedMotion ? REVEAL_TARGET : REVEAL_INITIAL}
            animate={REVEAL_TARGET}
            transition={{ duration: reducedMotion ? 0 : 0.42, ease: REVEAL_EASE }}
          />
        </clipPath>
      </defs>

      {/* Horizontal guide lines + right-aligned Y-axis scale ticks */}
      {model.yTicks.map((tick) => (
        <g key={`${tick.position}-${tick.label}`}>
          <line
            x1={model.plotLeft}
            x2={model.plotRight}
            y1={tick.position}
            y2={tick.position}
            stroke="var(--warm-100)"
            strokeOpacity={tick.position === model.baselineY ? 0.2 : 0.08}
            strokeWidth={1}
            vectorEffect="non-scaling-stroke"
          />
          <text
            x={CHART_VIEWPORT.width - 4}
            y={tick.position + 3.5}
            textAnchor="end"
            className="fill-warm-100/40 text-[10px] tabular-nums"
          >
            {tick.label}
          </text>
        </g>
      ))}

      {/* Dashed period average reference line */}
      {model.averageY !== null ? (
        <line
          x1={model.plotLeft}
          x2={model.plotRight}
          y1={model.averageY}
          y2={model.averageY}
          stroke="var(--warm-200)"
          strokeOpacity={0.32}
          strokeWidth={1}
          strokeDasharray="4 4"
          vectorEffect="non-scaling-stroke"
        />
      ) : null}

      {/* Vertical inspection guide on selected bucket */}
      {selectedBar ? (
        <line
          x1={selectedBar.centerX}
          x2={selectedBar.centerX}
          y1={model.plotTop}
          y2={model.baselineY}
          stroke="var(--warm-300)"
          strokeOpacity={0.4}
          strokeWidth={1}
          strokeDasharray="2 3"
          vectorEffect="non-scaling-stroke"
        />
      ) : null}

      <g clipPath={`url(#${clipId})`}>
        {/* Bars */}
        {model.bars.map((bar) => {
          const isSelected = bar.index === selectedIndex;
          return (
            <rect
              key={bar.key}
              x={bar.x}
              y={bar.y}
              width={bar.width}
              height={bar.height}
              rx={3}
              data-bucket-distance={bar.bucket.distanceKm}
              fill={`url(#${isSelected ? barActiveGradId : barGradId})`}
              fillOpacity={hasSelection && !isSelected ? 0.42 : 1}
            />
          );
        })}

        {/* Smooth consumption area + two-pass halo stroke (no CSS filter on Pi 5) */}
        {chartMode === "consumption" && model.areaPath ? (
          <path d={model.areaPath} fill={`url(#${areaGradId})`} stroke="none" />
        ) : null}
        {chartMode === "consumption" && model.linePath ? (
          <>
            <path
              d={model.linePath}
              fill="none"
              stroke="var(--warm-500)"
              strokeOpacity={0.22}
              strokeWidth={5.5}
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
            <path
              d={model.linePath}
              fill="none"
              stroke="var(--warm-400)"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          </>
        ) : null}

        {/* Subtle dots along consumption curve */}
        {chartMode === "consumption"
          ? model.lineDots.map((dot) => {
              const isSelected = dot.index === selectedIndex;
              return (
                <circle
                  key={dot.index}
                  cx={dot.x}
                  cy={dot.y}
                  r={isSelected ? 4.5 : 2.2}
                  fill={isSelected ? "#fff7ea" : "var(--warm-300)"}
                  fillOpacity={hasSelection && !isSelected ? 0.45 : 0.9}
                />
              );
            })
          : null}

        {/* Outer halo ring on inspected point */}
        {selectedDot ? (
          <circle
            cx={selectedDot.x}
            cy={selectedDot.y}
            r={8}
            fill="none"
            stroke="var(--warm-300)"
            strokeOpacity={0.55}
            strokeWidth={1.5}
          />
        ) : null}
      </g>

      {/* Readable X-axis date ticks */}
      {model.xTicks.map((tick) => (
        <text
          key={`${tick.position}-${tick.label}`}
          x={tick.position}
          y={CHART_VIEWPORT.height - 6}
          textAnchor="middle"
          className="fill-warm-100/40 text-[10px] tabular-nums"
        >
          {tick.label}
        </text>
      ))}

      {/* Full-height invisible touch columns for effortless bucket inspection */}
      {model.bars.map((bar) => (
        <rect
          key={`hit-${bar.key}`}
          x={bar.hitX}
          y={model.plotTop}
          width={bar.hitWidth}
          height={model.baselineY - model.plotTop}
          fill="transparent"
          className="cursor-pointer"
          onClick={() => onSelectBucket(bar.index)}
        />
      ))}
    </svg>
  );
});

/**
 * Interactive Trip Computer chart with 4 metric modes, period average line,
 * and tap-to-inspect Bucket Inspector.
 */
export function ConsumptionChart({
  series,
  chartMode,
  onChartModeChange,
  consumptionUnit,
  currency,
  className,
}: ConsumptionChartProps) {
  const { t } = useI18n();
  const reducedMotion = Boolean(useReducedMotion());
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);

  // Clear inspected bucket whenever the period window or series changes.
  useEffect(() => {
    setSelectedIndex(null);
  }, [series.from, series.to, series.buckets.length]);

  const model = useMemo(
    () => buildTripChartModel(series, chartMode, consumptionUnit, CHART_VIEWPORT),
    [series, chartMode, consumptionUnit],
  );

  const toggleBucket = (index: number) => {
    setSelectedIndex((current) => (current === index ? null : index));
  };

  if (!model || series.empty) {
    return (
      <div
        data-testid="trip-chart-empty"
        className={cn(
          "flex flex-col items-center justify-center gap-2 rounded-xl border border-warm-200/10 bg-warm-100/[0.02] px-6 text-center",
          className,
        )}
      >
        <p className="text-xl tracking-wide text-warm-100/55">{t("trip.computer.noData")}</p>
        <p className="text-sm text-warm-100/35">{t("trip.computer.noDataHint")}</p>
      </div>
    );
  }

  const inspected = selectedIndex !== null ? model.bars[selectedIndex] : null;
  const avgFormatted =
    model.averageValue === null
      ? "--"
      : chartMode === "consumption"
        ? `${model.averageValue.toFixed(2)} ${consumptionUnit === "km_per_l" ? "km/l" : "l/100km"}`
        : chartMode === "distance"
          ? formatDistanceKm(model.averageValue)
          : chartMode === "liters"
            ? formatLiters(model.averageValue)
            : formatMoney(model.averageValue, currency);

  return (
    <div className={cn("flex min-h-0 flex-col gap-2.5", className)} data-testid="trip-chart">
      {/* Top bar: either Bucket Inspector (when a bar is tapped) or Average + Mode Switcher */}
      <div className="flex min-h-11 shrink-0 items-center justify-between gap-3">
        {inspected ? (
          <div
            data-testid="trip-bucket-inspector"
            className="flex min-h-10 min-w-0 flex-1 items-center gap-4 rounded-lg border border-warm-500/30 bg-warm-500/[0.08] px-3 py-1.5 text-sm tabular-nums"
          >
            <span className="font-medium text-warm-300 whitespace-nowrap">{inspected.label}</span>
            <span className="text-warm-50 whitespace-nowrap">
              {formatDistanceKm(inspected.bucket.distanceKm)}
            </span>
            <span className="text-warm-100/75 whitespace-nowrap">
              {formatConsumptionValue(
                inspected.bucket.distanceKm > 0
                  ? (inspected.bucket.liters / inspected.bucket.distanceKm) * 100
                  : null,
                consumptionUnit,
              )}
            </span>
            <span className="text-warm-100/60 whitespace-nowrap">
              {formatLiters(inspected.bucket.liters)}
            </span>
            {inspected.bucket.cost !== null ? (
              <span className="text-warm-200 whitespace-nowrap">
                {formatMoney(inspected.bucket.cost, currency)}
              </span>
            ) : null}
            <button
              type="button"
              aria-label={t("trip.computer.clearInspect")}
              onClick={() => setSelectedIndex(null)}
              className="ml-auto flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-warm-100/55 hover:text-warm-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80"
            >
              <X className="h-4 w-4" strokeWidth={2} />
            </button>
          </div>
        ) : (
          <div className="flex min-w-0 items-center gap-3">
            <SectionLabel>{t("trip.computer.chartAverage", { value: avgFormatted })}</SectionLabel>
            <span className="text-xs text-warm-100/35">·</span>
            <span className="truncate text-xs text-warm-100/35">
              {t("trip.computer.tapToInspect")}
            </span>
          </div>
        )}

        <div
          role="group"
          aria-label={t("trip.computer.chartModeLabel")}
          className="flex shrink-0 items-center gap-1 rounded-full border border-warm-200/12 bg-warm-100/[0.03] p-1"
        >
          {CHART_MODES.map((entry) => {
            const active = entry.id === chartMode;
            return (
              <button
                key={entry.id}
                type="button"
                aria-pressed={active}
                onClick={() => onChartModeChange(entry.id)}
                className={cn(
                  "flex h-10 shrink-0 items-center justify-center rounded-full px-4 text-sm tracking-wide transition-colors whitespace-nowrap",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80",
                  active
                    ? "bg-warm-500/20 font-medium text-warm-300"
                    : "text-warm-100/50 hover:text-warm-100",
                )}
              >
                {t(entry.labelKey)}
              </button>
            );
          })}
        </div>
      </div>

      <TripChartPlot
        model={model}
        chartMode={chartMode}
        selectedIndex={selectedIndex}
        onSelectBucket={toggleBucket}
        reducedMotion={reducedMotion}
        revealKey={`${series.from}-${series.to}-${chartMode}`}
        ariaLabel={t("trip.computer.graphLabel")}
      />
    </div>
  );
}
