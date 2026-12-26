import { SectionLabel } from "@/components/ui/telemetry-primitives";
import { useI18n } from "@/i18n";
import {
  formatDelta,
  formatDeltaPercent,
  splitMetricDisplay,
  trendTone,
  type TrendTone,
} from "@/lib/trip-view";
import { cn } from "@/lib/utils";
import type { TripCardKey, TripMetric } from "@/types/trip";
import { TrendArrow } from "./TrendArrow";

export interface MetricCardProps {
  metricKey: TripCardKey;
  label: string;
  metric: TripMetric;
  /** Highlights this tile when its metric is currently plotted on the chart. */
  active?: boolean;
  onSelect?: () => void;
  className?: string;
}

const DELTA_TONE: Record<TrendTone, string> = {
  positive: "text-emerald-400/90",
  negative: "text-amber-400/90",
  neutral: "text-warm-200/75",
};

/**
 * Instrument-cluster KPI tile: crisp two-weight typography (`warm-50` hero value +
 * muted unit), semantic trend delta + percent, and interactive focus indicator that
 * links each metric directly to the chart beside it.
 */
export function MetricCard({
  metricKey,
  label,
  metric,
  active = false,
  onSelect,
  className,
}: MetricCardProps) {
  const { t } = useI18n();
  const delta = formatDelta(metric);
  const deltaPct = formatDeltaPercent(metric);
  const tone = trendTone(metricKey, metric);
  const hasValue = metric.value !== null;
  const { value, unit } = splitMetricDisplay(metric.formatted);

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={active}
      data-testid={`trip-metric-${metricKey}`}
      className={cn(
        "group relative flex min-h-0 min-w-0 flex-col justify-between rounded-xl px-4 py-3 text-left transition-colors duration-200",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80",
        active ? "bg-warm-500/[0.08]" : "bg-transparent hover:bg-warm-100/[0.03]",
        className,
      )}
    >
      {/* Active left accent bar */}
      <span
        aria-hidden="true"
        className={cn(
          "absolute inset-y-3 left-0 w-[3px] rounded-full transition-opacity duration-200",
          active
            ? "bg-warm-500 opacity-100 shadow-[0_0_8px_rgba(218,140,5,0.65)]"
            : "bg-warm-100/15 opacity-0 group-hover:opacity-60",
        )}
      />

      <div className="flex items-center justify-between gap-2">
        <SectionLabel className={cn(active && "text-warm-300/85")}>{label}</SectionLabel>
        <TrendArrow direction={metric.trend.direction} tone={tone} />
      </div>

      <div className="flex min-w-0 items-baseline gap-1.5 whitespace-nowrap">
        <span
          className={cn(
            "text-4xl font-light leading-none tabular-nums tracking-tight",
            hasValue ? "text-warm-50" : "text-warm-100/25",
          )}
        >
          {value}
        </span>
        {unit ? <span className="text-base text-warm-100/45">{unit}</span> : null}
      </div>

      <div className="flex h-4 items-center gap-2 text-xs tabular-nums">
        {delta ? (
          <>
            <span className={cn("font-medium", DELTA_TONE[tone])}>{delta}</span>
            {deltaPct ? <span className="text-warm-100/40">({deltaPct})</span> : null}
          </>
        ) : (
          <span className="text-warm-100/35">{t("trip.computer.noComparison")}</span>
        )}
      </div>
    </button>
  );
}
