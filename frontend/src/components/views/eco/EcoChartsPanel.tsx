import { useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Activity, Leaf, TrendingUp, X } from "lucide-react";

import { SectionLabel } from "@/components/ui/telemetry-primitives";
import { useI18n, type TranslationKey } from "@/i18n";
import {
  buildAreaPath,
  buildLinePath,
  formatOffsetTime,
  indexFromPointerX,
  summarizeCanCorrelation,
  type ChartCoord,
} from "@/lib/eco-charts";
import {
  ecoToneForGrade,
  ecoToneForScore,
  formatCutoffKm,
  formatEcoScore,
} from "@/lib/eco-view";
import { formatConsumptionValue, formatDistanceKm } from "@/lib/trip-view";
import { cn } from "@/lib/utils";
import type {
  EcoChartsMode,
  EcoOverviewReport,
  EcoPeriodPreset,
  EcoSessionReport,
  EcoTimelinePoint,
  EcoTrendPoint,
  EcoTripReport,
} from "@/types/eco";
import type { ConsumptionUnit } from "@/types/trip";

export interface EcoChartsPanelProps {
  session: EcoSessionReport | null;
  tripReport: EcoTripReport | null;
  overview: EcoOverviewReport | null;
  preset: EcoPeriodPreset;
  onSelectPreset: (preset: EcoPeriodPreset) => void;
  consumptionUnit: ConsumptionUnit;
  onSelectTrip?: (tripId: number) => void;
}

type TelemetrySource = "session" | "trip";
type TelemetryChannelId = "consumption" | "throttle" | "speed" | "rpm" | "score";
type TrendSubMode = "ecoVsFuel" | "pillars";

const PRESETS: readonly { id: EcoPeriodPreset; labelKey: TranslationKey }[] = [
  { id: "7d", labelKey: "trip.computer.preset.7d" },
  { id: "30d", labelKey: "trip.computer.preset.30d" },
  { id: "90d", labelKey: "trip.computer.preset.90d" },
  { id: "all", labelKey: "trip.computer.preset.all" },
];

const CHANNEL_META: readonly {
  id: TelemetryChannelId;
  color: string;
  chipActive: string;
  labelKey: TranslationKey;
}[] = [
  {
    id: "consumption",
    color: "#f59e0b",
    chipActive: "border-warm-400/50 bg-warm-500/18 text-warm-200",
    labelKey: "eco.charts.channel.consumption",
  },
  {
    id: "throttle",
    color: "#fb7185",
    chipActive: "border-rose-400/50 bg-rose-500/18 text-rose-200",
    labelKey: "eco.charts.channel.throttle",
  },
  {
    id: "speed",
    color: "#38bdf8",
    chipActive: "border-sky-400/50 bg-sky-500/18 text-sky-200",
    labelKey: "eco.charts.channel.speed",
  },
  {
    id: "rpm",
    color: "#c084fc",
    chipActive: "border-purple-400/50 bg-purple-500/18 text-purple-200",
    labelKey: "eco.charts.channel.rpm",
  },
  {
    id: "score",
    color: "#34d399",
    chipActive: "border-emerald-400/50 bg-emerald-500/18 text-emerald-200",
    labelKey: "eco.charts.channel.score",
  },
];

const PILLAR_SERIES = [
  { key: "acceleration", color: "#fb7185", labelKey: "eco.pillar.acceleration" },
  { key: "anticipation", color: "#34d399", labelKey: "eco.pillar.anticipation" },
  { key: "shifting", color: "#c084fc", labelKey: "eco.pillar.shifting" },
  { key: "smoothness", color: "#38bdf8", labelKey: "eco.pillar.smoothness" },
] as const;

const CHART_W = 920;
const CHART_H = 264;
const PAD_L = 42;
const PAD_R = 42;
const PAD_T = 18;
const PAD_B = 28;
const PLOT_W = CHART_W - PAD_L - PAD_R;
const PLOT_H = CHART_H - PAD_T - PAD_B;

/**
 * Interactive CAN-reconstructed cross-telemetry & multi-trip trend charts ("Grafici"):
 *  - Mode 1 ("Telemetria CAN"): multi-channel overlay (Consumption, Throttle %, Speed, RPM, EcoScore)
 *    over emerald fuel cut-off bands and harsh-event markers, with finger scrubbing and live CAN inspector.
 *  - Mode 2 ("Andamento"): multi-trip EcoScore + Cut-off vs real fuel consumption (or 4-pillar evolution).
 */
export function EcoChartsPanel({
  session,
  tripReport,
  overview,
  preset,
  onSelectPreset,
  consumptionUnit,
  onSelectTrip,
}: EcoChartsPanelProps) {
  const { t } = useI18n();
  const [mode, setMode] = useState<EcoChartsMode>("telemetry");
  const [source, setSource] = useState<TelemetrySource>("session");
  const [trendSub, setTrendSub] = useState<TrendSubMode>("ecoVsFuel");
  const [activeChannels, setActiveChannels] = useState<Record<TelemetryChannelId, boolean>>({
    consumption: true,
    throttle: true,
    speed: true,
    rpm: false,
    score: false,
  });
  const [scrubTelemetryIdx, setScrubTelemetryIdx] = useState<number | null>(null);
  const [scrubTrendIdx, setScrubTrendIdx] = useState<number | null>(null);

  const telemetryPoints = useMemo<readonly EcoTimelinePoint[]>(() => {
    if (source === "trip" && tripReport && tripReport.timeline.length > 0) {
      return tripReport.timeline;
    }
    return session?.timeline ?? [];
  }, [source, session, tripReport]);

  const activeStats = source === "trip" && tripReport ? tripReport.stats : session?.stats ?? null;
  const trendPoints = useMemo<readonly EcoTrendPoint[]>(
    () => overview?.trend ?? [],
    [overview],
  );

  const correlation = useMemo(
    () => summarizeCanCorrelation(telemetryPoints),
    [telemetryPoints],
  );

  const toggleChannel = (id: TelemetryChannelId) => {
    setActiveChannels((prev) => {
      const enabledCount = Object.values(prev).filter(Boolean).length;
      if (prev[id] && enabledCount <= 1) return prev; // Keep at least one channel visible
      return { ...prev, [id]: !prev[id] };
    });
  };

  const validTelemetryIdx =
    scrubTelemetryIdx !== null && scrubTelemetryIdx < telemetryPoints.length
      ? scrubTelemetryIdx
      : null;
  const validTrendIdx =
    scrubTrendIdx !== null && scrubTrendIdx < trendPoints.length ? scrubTrendIdx : null;

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col gap-3" data-testid="eco-charts-panel">
      {/* Top control bar */}
      <header className="flex min-h-11 shrink-0 items-center justify-between gap-3 border-b border-warm-200/10 pb-2.5">
        {/* Primary chart mode switcher */}
        <div
          role="group"
          aria-label={t("eco.charts.modeLabel")}
          className="flex shrink-0 items-center gap-1 rounded-full border border-warm-200/12 bg-warm-100/[0.03] p-1"
        >
          <button
            type="button"
            aria-pressed={mode === "telemetry"}
            onClick={() => setMode("telemetry")}
            className={cn(
              "inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-sm tracking-wide transition-colors whitespace-nowrap",
              mode === "telemetry"
                ? "bg-emerald-500/20 font-medium text-emerald-300"
                : "text-warm-100/55 hover:text-warm-100",
            )}
          >
            <Activity className="h-3.5 w-3.5" strokeWidth={2} />
            <span>{t("eco.charts.mode.telemetry")}</span>
          </button>
          <button
            type="button"
            aria-pressed={mode === "trend"}
            onClick={() => setMode("trend")}
            className={cn(
              "inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-sm tracking-wide transition-colors whitespace-nowrap",
              mode === "trend"
                ? "bg-emerald-500/20 font-medium text-emerald-300"
                : "text-warm-100/55 hover:text-warm-100",
            )}
          >
            <TrendingUp className="h-3.5 w-3.5" strokeWidth={2} />
            <span>{t("eco.charts.mode.trend")}</span>
          </button>
        </div>

        {/* Contextual controls (channel toggles OR period + trend sub-mode) */}
        {mode === "telemetry" ? (
          <div className="flex min-w-0 items-center gap-2 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {/* Session vs Selected Trip toggle */}
            <div className="flex shrink-0 items-center gap-0.5 rounded-full border border-warm-200/10 bg-warm-100/[0.025] p-0.5 text-xs">
              {(["session", "trip"] as const).map((src) => {
                const disabled = src === "trip" && (!tripReport || tripReport.timeline.length < 2);
                const active = source === src;
                return (
                  <button
                    key={src}
                    type="button"
                    disabled={disabled}
                    onClick={() => {
                      setSource(src);
                      setScrubTelemetryIdx(null);
                    }}
                    className={cn(
                      "rounded-full px-2.5 py-1 transition-colors whitespace-nowrap disabled:opacity-35",
                      active ? "bg-warm-500/20 font-medium text-warm-200" : "text-warm-100/50 hover:text-warm-100",
                    )}
                  >
                    {t(`eco.section.${src}` as TranslationKey)}
                  </button>
                );
              })}
            </div>

            {/* Channel overlay chips */}
            <div className="flex shrink-0 items-center gap-1.5">
              {CHANNEL_META.map((ch) => {
                const on = activeChannels[ch.id];
                return (
                  <button
                    key={ch.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggleChannel(ch.id)}
                    className={cn(
                      "inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors whitespace-nowrap",
                      on
                        ? ch.chipActive
                        : "border-warm-200/12 bg-warm-100/[0.02] text-warm-100/45 hover:text-warm-100/75",
                    )}
                  >
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: on ? ch.color : "rgba(255,244,230,0.28)" }}
                    />
                    <span>{t(ch.labelKey)}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="flex shrink-0 items-center gap-2.5">
            {/* Trend view switcher */}
            <div className="flex items-center gap-0.5 rounded-full border border-warm-200/12 bg-warm-100/[0.03] p-0.5 text-xs">
              <button
                type="button"
                aria-pressed={trendSub === "ecoVsFuel"}
                onClick={() => setTrendSub("ecoVsFuel")}
                className={cn(
                  "rounded-full px-3 py-1.5 transition-colors whitespace-nowrap",
                  trendSub === "ecoVsFuel"
                    ? "bg-warm-500/20 font-medium text-warm-200"
                    : "text-warm-100/50 hover:text-warm-100",
                )}
              >
                {t("eco.charts.trend.ecoVsFuel")}
              </button>
              <button
                type="button"
                aria-pressed={trendSub === "pillars"}
                onClick={() => setTrendSub("pillars")}
                className={cn(
                  "rounded-full px-3 py-1.5 transition-colors whitespace-nowrap",
                  trendSub === "pillars"
                    ? "bg-warm-500/20 font-medium text-warm-200"
                    : "text-warm-100/50 hover:text-warm-100",
                )}
              >
                {t("eco.charts.trend.pillars")}
              </button>
            </div>

            {/* Period selector */}
            <div className="flex items-center gap-0.5 rounded-full border border-warm-200/12 bg-warm-100/[0.03] p-0.5">
              {PRESETS.map((entry) => {
                const active = preset === entry.id;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      onSelectPreset(entry.id);
                      setScrubTrendIdx(null);
                    }}
                    className={cn(
                      "rounded-full px-3 py-1.5 text-xs transition-colors whitespace-nowrap",
                      active
                        ? "bg-emerald-500/20 font-medium text-emerald-300"
                        : "text-warm-100/55 hover:text-warm-100",
                    )}
                  >
                    {t(entry.labelKey)}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </header>

      {/* Main split: Interactive SVG Chart (left) + Synchronized Inspector / Correlation (right) */}
      {mode === "telemetry" ? (
        <div className="flex min-h-0 flex-1 gap-5">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col rounded-2xl border border-warm-200/10 bg-warm-100/[0.02] p-3">
            <CanTelemetryChart
              points={telemetryPoints}
              channels={activeChannels}
              scrubIndex={validTelemetryIdx}
              onScrubChange={setScrubTelemetryIdx}
              emptyLabel={t("eco.charts.emptyTelemetry")}
              cutoffLabel={t("eco.cutoff.label")}
              harshLabel={t("eco.charts.harshMarker")}
            />
          </div>

          <TelemetryInspector
            points={telemetryPoints}
            scrubIndex={validTelemetryIdx}
            onClearScrub={() => setScrubTelemetryIdx(null)}
            correlation={correlation}
            cutoffDistanceKm={activeStats?.cutoffDistanceKm ?? 0}
            cutoffPct={activeStats?.cutoffPct ?? 0}
            consumptionUnit={consumptionUnit}
          />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 gap-5">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col rounded-2xl border border-warm-200/10 bg-warm-100/[0.02] p-3">
            <TripTrendChart
              points={trendPoints}
              subMode={trendSub}
              scrubIndex={validTrendIdx}
              onScrubChange={setScrubTrendIdx}
              emptyLabel={t("eco.charts.emptyTrend")}
            />
          </div>

          <TrendInspector
            points={trendPoints}
            overview={overview}
            scrubIndex={validTrendIdx}
            onClearScrub={() => setScrubTrendIdx(null)}
            consumptionUnit={consumptionUnit}
            onSelectTrip={onSelectTrip}
          />
        </div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* CAN Multi-Channel Telemetry Chart (Touch-Scrubbable)                       */
/* -------------------------------------------------------------------------- */

function CanTelemetryChart({
  points,
  channels,
  scrubIndex,
  onScrubChange,
  emptyLabel,
  cutoffLabel,
  harshLabel,
}: {
  points: readonly EcoTimelinePoint[];
  channels: Record<TelemetryChannelId, boolean>;
  scrubIndex: number | null;
  onScrubChange: (index: number | null) => void;
  emptyLabel: string;
  cutoffLabel: string;
  harshLabel: string;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const draggingRef = useRef(false);

  const chartGeometry = useMemo(() => {
    if (points.length < 2) return null;

    const maxCons = Math.max(
      12,
      ...points.map((p) => (typeof p.instantLPer100km === "number" ? p.instantLPer100km : 0)),
    );
    const maxSpeed = Math.max(100, ...points.map((p) => p.speedKmh));
    const maxRpm = Math.max(4000, ...points.map((p) => p.rpm ?? 0));

    const xAt = (i: number) => PAD_L + (i / (points.length - 1)) * PLOT_W;
    const yNorm = (ratio: number) => PAD_T + (1 - Math.min(1, Math.max(0, ratio))) * PLOT_H;

    const consCoords: (ChartCoord | null)[] = points.map((p, i) =>
      typeof p.instantLPer100km === "number"
        ? { x: xAt(i), y: yNorm(p.instantLPer100km / maxCons) }
        : null,
    );
    const throttleCoords: (ChartCoord | null)[] = points.map((p, i) =>
      typeof p.throttlePct === "number"
        ? { x: xAt(i), y: yNorm(p.throttlePct / 100) }
        : null,
    );
    const speedCoords: (ChartCoord | null)[] = points.map((p, i) => ({
      x: xAt(i),
      y: yNorm(p.speedKmh / maxSpeed),
    }));
    const rpmCoords: (ChartCoord | null)[] = points.map((p, i) =>
      typeof p.rpm === "number" ? { x: xAt(i), y: yNorm(p.rpm / maxRpm) } : null,
    );
    const scoreCoords: (ChartCoord | null)[] = points.map((p, i) => ({
      x: xAt(i),
      y: yNorm(p.score / 100),
    }));

    const stepW = PLOT_W / Math.max(1, points.length - 1);

    return {
      maxCons: Math.ceil(maxCons),
      maxSpeed: Math.ceil(maxSpeed / 10) * 10,
      stepW,
      xAt,
      consCoords,
      throttleCoords,
      speedCoords,
      rpmCoords,
      scoreCoords,
      consLine: buildLinePath(consCoords),
      consArea: buildAreaPath(consCoords, PAD_T + PLOT_H),
      throttleLine: buildLinePath(throttleCoords),
      speedLine: buildLinePath(speedCoords),
      rpmLine: buildLinePath(rpmCoords),
      scoreLine: buildLinePath(scoreCoords),
    };
  }, [points]);

  if (!chartGeometry) {
    return (
      <div className="flex flex-1 items-center justify-center text-sm text-warm-100/45">
        {emptyLabel}
      </div>
    );
  }

  const updateScrub = (clientX: number) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return;
    const idx = indexFromPointerX(
      clientX,
      rect.left,
      rect.width,
      points.length,
      PAD_L / CHART_W,
      PAD_R / CHART_W,
    );
    onScrubChange(idx);
  };

  const handlePointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    draggingRef.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    updateScrub(event.clientX);
  };

  const handlePointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (!draggingRef.current) return;
    updateScrub(event.clientX);
  };

  const handlePointerUp = () => {
    draggingRef.current = false;
  };

  const scrubX = scrubIndex !== null ? chartGeometry.xAt(scrubIndex) : null;
  const lastIdx = points.length - 1;
  const midIdx = Math.floor(lastIdx / 2);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Compact legend strip */}
      <div className="mb-1 flex shrink-0 items-center justify-between px-1 text-[11px] text-warm-100/45">
        <div className="flex items-center gap-3">
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-xs bg-emerald-500/30 ring-1 ring-emerald-400/50" />
            <span>{cutoffLabel}</span>
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-rose-400" />
            <span>{harshLabel}</span>
          </span>
        </div>
        <span className="tabular-nums text-warm-100/40">
          {channels.consumption ? `0–${chartGeometry.maxCons} l/100` : ""}
          {channels.consumption && channels.throttle ? " · " : ""}
          {channels.throttle ? "0–100%" : ""}
        </span>
      </div>

      <svg
        ref={svgRef}
        viewBox={`0 0 ${CHART_W} ${CHART_H}`}
        preserveAspectRatio="none"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        data-testid="eco-can-chart"
        className="h-full min-h-0 w-full flex-1 cursor-crosshair touch-none select-none"
      >
        <defs>
          <linearGradient id="eco-cons-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#f59e0b" stopOpacity="0.26" />
            <stop offset="100%" stopColor="#f59e0b" stopOpacity="0.01" />
          </linearGradient>
        </defs>

        {/* Horizontal gridlines */}
        {[0, 0.25, 0.5, 0.75, 1].map((t) => {
          const y = PAD_T + t * PLOT_H;
          return (
            <line
              key={t}
              x1={PAD_L}
              y1={y}
              x2={PAD_L + PLOT_W}
              y2={y}
              stroke="rgba(255, 244, 230, 0.08)"
              strokeWidth={1}
            />
          );
        })}

        {/* Emerald cut-off background bands */}
        {points.map((pt, i) => {
          if (pt.cutoffPct < 25) return null;
          const cx = chartGeometry.xAt(i);
          const x = Math.max(PAD_L, cx - chartGeometry.stepW * 0.48);
          const right = Math.min(PAD_L + PLOT_W, cx + chartGeometry.stepW * 0.48);
          const opacity = Math.min(0.28, 0.09 + (pt.cutoffPct / 100) * 0.2);
          return (
            <rect
              key={`cut-${pt.offsetSeconds}-${i}`}
              x={x}
              y={PAD_T}
              width={Math.max(4, right - x)}
              height={PLOT_H}
              rx={3}
              fill={`rgba(52, 211, 153, ${opacity.toFixed(2)})`}
            />
          );
        })}

        {/* Harsh acceleration / braking top markers */}
        {points.map((pt, i) => {
          if (!pt.harshEvent) return null;
          const cx = chartGeometry.xAt(i);
          return (
            <circle
              key={`harsh-${pt.offsetSeconds}-${i}`}
              cx={cx}
              cy={PAD_T + 5}
              r={3.5}
              fill="#fb7185"
            />
          );
        })}

        {/* Consumption area + line */}
        {channels.consumption && chartGeometry.consArea ? (
          <path d={chartGeometry.consArea} fill="url(#eco-cons-fill)" />
        ) : null}
        {channels.consumption && chartGeometry.consLine ? (
          <path
            d={chartGeometry.consLine}
            fill="none"
            stroke="#f59e0b"
            strokeWidth={2.5}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ) : null}

        {/* Speed line */}
        {channels.speed && chartGeometry.speedLine ? (
          <path
            d={chartGeometry.speedLine}
            fill="none"
            stroke="#38bdf8"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity={0.85}
          />
        ) : null}

        {/* RPM dashed line */}
        {channels.rpm && chartGeometry.rpmLine ? (
          <path
            d={chartGeometry.rpmLine}
            fill="none"
            stroke="#c084fc"
            strokeWidth={1.8}
            strokeDasharray="5 4"
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity={0.85}
          />
        ) : null}

        {/* Throttle line */}
        {channels.throttle && chartGeometry.throttleLine ? (
          <path
            d={chartGeometry.throttleLine}
            fill="none"
            stroke="#fb7185"
            strokeWidth={2.2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ) : null}

        {/* Local EcoScore line */}
        {channels.score && chartGeometry.scoreLine ? (
          <path
            d={chartGeometry.scoreLine}
            fill="none"
            stroke="#34d399"
            strokeWidth={2.2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ) : null}

        {/* Left Y-axis labels (Consumption or %) */}
        <text x={PAD_L - 6} y={PAD_T + 4} textAnchor="end" fontSize="10" fill="rgba(255,244,230,0.45)">
          {channels.consumption ? `${chartGeometry.maxCons}` : "100"}
        </text>
        <text
          x={PAD_L - 6}
          y={PAD_T + PLOT_H / 2 + 3}
          textAnchor="end"
          fontSize="10"
          fill="rgba(255,244,230,0.35)"
        >
          {channels.consumption ? `${Math.round(chartGeometry.maxCons / 2)}` : "50"}
        </text>
        <text
          x={PAD_L - 6}
          y={PAD_T + PLOT_H + 3}
          textAnchor="end"
          fontSize="10"
          fill="rgba(255,244,230,0.35)"
        >
          0
        </text>

        {/* Right Y-axis labels (Throttle % / Speed km/h) */}
        <text
          x={PAD_L + PLOT_W + 6}
          y={PAD_T + 4}
          textAnchor="start"
          fontSize="10"
          fill="rgba(255,244,230,0.45)"
        >
          {channels.throttle ? "100%" : `${chartGeometry.maxSpeed}`}
        </text>
        <text
          x={PAD_L + PLOT_W + 6}
          y={PAD_T + PLOT_H / 2 + 3}
          textAnchor="start"
          fontSize="10"
          fill="rgba(255,244,230,0.35)"
        >
          {channels.throttle ? "50%" : `${Math.round(chartGeometry.maxSpeed / 2)}`}
        </text>

        {/* X-axis elapsed time markers */}
        {[0, midIdx, lastIdx].map((idx) => (
          <text
            key={`x-${idx}`}
            x={chartGeometry.xAt(idx)}
            y={CHART_H - 6}
            textAnchor={idx === 0 ? "start" : idx === lastIdx ? "end" : "middle"}
            fontSize="10"
            fill="rgba(255,244,230,0.4)"
          >
            {formatOffsetTime(points[idx].offsetSeconds)}
          </text>
        ))}

        {/* Scrub vertical crosshair & active markers */}
        {scrubX !== null && scrubIndex !== null ? (
          <g>
            <line
              x1={scrubX}
              y1={PAD_T}
              x2={scrubX}
              y2={PAD_T + PLOT_H}
              stroke="rgba(255, 244, 230, 0.65)"
              strokeWidth={1.5}
              strokeDasharray="3 3"
            />
            {channels.consumption && chartGeometry.consCoords[scrubIndex] ? (
              <circle
                cx={chartGeometry.consCoords[scrubIndex]!.x}
                cy={chartGeometry.consCoords[scrubIndex]!.y}
                r={4.5}
                fill="#f59e0b"
                stroke="#09090b"
                strokeWidth={1.5}
              />
            ) : null}
            {channels.throttle && chartGeometry.throttleCoords[scrubIndex] ? (
              <circle
                cx={chartGeometry.throttleCoords[scrubIndex]!.x}
                cy={chartGeometry.throttleCoords[scrubIndex]!.y}
                r={4.5}
                fill="#fb7185"
                stroke="#09090b"
                strokeWidth={1.5}
              />
            ) : null}
            {channels.speed && chartGeometry.speedCoords[scrubIndex] ? (
              <circle
                cx={chartGeometry.speedCoords[scrubIndex]!.x}
                cy={chartGeometry.speedCoords[scrubIndex]!.y}
                r={4}
                fill="#38bdf8"
                stroke="#09090b"
                strokeWidth={1.5}
              />
            ) : null}
            {channels.rpm && chartGeometry.rpmCoords[scrubIndex] ? (
              <circle
                cx={chartGeometry.rpmCoords[scrubIndex]!.x}
                cy={chartGeometry.rpmCoords[scrubIndex]!.y}
                r={4}
                fill="#c084fc"
                stroke="#09090b"
                strokeWidth={1.5}
              />
            ) : null}
            {channels.score && chartGeometry.scoreCoords[scrubIndex] ? (
              <circle
                cx={chartGeometry.scoreCoords[scrubIndex]!.x}
                cy={chartGeometry.scoreCoords[scrubIndex]!.y}
                r={4.5}
                fill="#34d399"
                stroke="#09090b"
                strokeWidth={1.5}
              />
            ) : null}
          </g>
        ) : null}
      </svg>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Telemetry Right Inspector / CAN Correlation Card                           */
/* -------------------------------------------------------------------------- */

function TelemetryInspector({
  points,
  scrubIndex,
  onClearScrub,
  correlation,
  cutoffDistanceKm,
  cutoffPct,
  consumptionUnit,
}: {
  points: readonly EcoTimelinePoint[];
  scrubIndex: number | null;
  onClearScrub: () => void;
  correlation: ReturnType<typeof summarizeCanCorrelation>;
  cutoffDistanceKm: number;
  cutoffPct: number;
  consumptionUnit: ConsumptionUnit;
}) {
  const { t } = useI18n();
  const pt = scrubIndex !== null ? points[scrubIndex] : null;

  if (pt) {
    const scoreTone = ecoToneForScore(pt.score);
    return (
      <aside className="flex w-[310px] shrink-0 flex-col justify-between rounded-2xl border border-warm-200/12 bg-warm-100/[0.03] p-4">
        <div className="flex items-center justify-between gap-2 border-b border-warm-200/10 pb-2">
          <div>
            <SectionLabel className="text-[10px]">{t("eco.charts.inspectorTitle")}</SectionLabel>
            <p className="text-base font-medium tabular-nums text-warm-50">
              t = {formatOffsetTime(pt.offsetSeconds)}
            </p>
          </div>
          <button
            type="button"
            onClick={onClearScrub}
            aria-label={t("trip.computer.clearInspect")}
            className="flex h-8 w-8 items-center justify-center rounded-full border border-warm-200/15 text-warm-100/60 hover:text-warm-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <dl className="grid grid-cols-2 gap-x-3 gap-y-2.5 text-sm tabular-nums">
          <InspectorStat
            label={t("eco.charts.channel.consumption")}
            value={
              pt.instantLPer100km !== null && pt.instantLPer100km !== undefined
                ? formatConsumptionValue(pt.instantLPer100km, consumptionUnit)
                : "--"
            }
            accentClass="text-warm-300"
          />
          <InspectorStat
            label={t("eco.charts.channel.throttle")}
            value={
              pt.throttlePct !== null && pt.throttlePct !== undefined
                ? `${Math.round(pt.throttlePct)}%`
                : "--"
            }
            accentClass="text-rose-300"
          />
          <InspectorStat
            label={t("eco.charts.channel.speed")}
            value={`${Math.round(pt.speedKmh)} km/h`}
            accentClass="text-sky-300"
          />
          <InspectorStat
            label={t("eco.charts.channel.rpm")}
            value={pt.rpm !== null && pt.rpm !== undefined ? `${Math.round(pt.rpm)}` : "--"}
            accentClass="text-purple-300"
          />
          <InspectorStat
            label={t("eco.cutoff.label")}
            value={`${pt.cutoffPct}%`}
            accentClass={pt.cutoffPct >= 25 ? "text-emerald-400" : "text-warm-100/65"}
          />
          <InspectorStat
            label={t("eco.charts.channel.score")}
            value={`${pt.score}/100`}
            accentClass={scoreTone.text}
          />
        </dl>

        <div className="flex items-center justify-between border-t border-warm-200/10 pt-2 text-xs tabular-nums text-warm-100/55">
          <span>
            {t("eco.charts.brakeShare")}: {pt.brakePct ?? 0}%
          </span>
          {pt.peakAccelMps2 !== undefined && pt.peakAccelMps2 > 0 ? (
            <span>+{pt.peakAccelMps2.toFixed(1)} m/s²</span>
          ) : null}
        </div>
      </aside>
    );
  }

  return (
    <aside className="flex w-[310px] shrink-0 flex-col justify-between rounded-2xl border border-warm-200/10 bg-warm-100/[0.025] p-4">
      <div className="flex flex-col gap-0.5 border-b border-warm-200/10 pb-2">
        <SectionLabel className="text-[10px]">{t("eco.charts.correlationTitle")}</SectionLabel>
        <p className="text-xs text-warm-100/50">{t("eco.charts.scrubHint")}</p>
      </div>

      {/* 3 cross-referenced CAN fuel buckets: Heavy throttle vs Gentle cruise vs Cut-off */}
      <div className="flex flex-col gap-2.5 text-xs tabular-nums">
        <div className="flex items-center justify-between rounded-xl border border-rose-400/20 bg-rose-500/[0.06] px-3 py-2">
          <div className="flex flex-col">
            <span className="text-rose-200/85">{t("eco.charts.corrLoad")}</span>
            <span className="text-[11px] text-warm-100/45">{t("eco.charts.corrLoadSub")}</span>
          </div>
          <div className="text-right">
            <span className="block text-sm font-medium text-rose-300">
              {correlation.loadConsumptionL100 !== null
                ? formatConsumptionValue(correlation.loadConsumptionL100, consumptionUnit)
                : "--"}
            </span>
            {correlation.loadMultiplier !== null ? (
              <span className="text-[11px] text-rose-200/75">
                {correlation.loadMultiplier.toFixed(1).replace(".", ",")}×
              </span>
            ) : null}
          </div>
        </div>

        <div className="flex items-center justify-between rounded-xl border border-warm-200/10 bg-warm-100/[0.03] px-3 py-2">
          <span className="text-warm-100/75">{t("eco.charts.corrCruise")}</span>
          <span className="text-sm font-medium text-warm-200">
            {correlation.cruiseConsumptionL100 !== null
              ? formatConsumptionValue(correlation.cruiseConsumptionL100, consumptionUnit)
              : "--"}
          </span>
        </div>

        <div className="flex items-center justify-between rounded-xl border border-emerald-400/20 bg-emerald-500/[0.07] px-3 py-2">
          <div className="flex items-center gap-1.5 text-emerald-300">
            <Leaf className="h-3.5 w-3.5 shrink-0" />
            <span>{t("eco.charts.corrCutoff")}</span>
          </div>
          <div className="text-right">
            <span className="block text-sm font-medium text-emerald-300">
              {correlation.cutoffConsumptionL100 !== null
                ? formatConsumptionValue(correlation.cutoffConsumptionL100, consumptionUnit)
                : "0,0"}
            </span>
            <span className="text-[11px] text-emerald-200/70">
              {formatCutoffKm(cutoffDistanceKm)} ({cutoffPct}%)
            </span>
          </div>
        </div>
      </div>

      {/* Peaks footer */}
      <div className="flex items-center justify-between border-t border-warm-200/10 pt-2 text-[11px] tabular-nums text-warm-100/50">
        <span>
          {t("eco.charts.peakThrottle")}:{" "}
          {correlation.peakThrottlePct !== null ? `${correlation.peakThrottlePct}%` : "--"}
        </span>
        <span>
          {t("eco.charts.peakRpm")}:{" "}
          {correlation.peakRpm !== null ? `${correlation.peakRpm}` : "--"}
        </span>
      </div>
    </aside>
  );
}

/* -------------------------------------------------------------------------- */
/* Multi-Trip Trend Chart (EcoScore + Cut-off vs Consumption / 4 Pillars)     */
/* -------------------------------------------------------------------------- */

function TripTrendChart({
  points,
  subMode,
  scrubIndex,
  onScrubChange,
  emptyLabel,
}: {
  points: readonly EcoTrendPoint[];
  subMode: TrendSubMode;
  scrubIndex: number | null;
  onScrubChange: (index: number | null) => void;
  emptyLabel: string;
}) {
  const { t } = useI18n();
  const svgRef = useRef<SVGSVGElement>(null);
  const draggingRef = useRef(false);

  const geom = useMemo(() => {
    if (points.length === 0) return null;

    const slotW = PLOT_W / Math.max(1, points.length);
    const barW = Math.min(34, Math.max(10, slotW * 0.56));
    const cxAt = (i: number) => PAD_L + slotW * (i + 0.5);
    const yScore = (score: number) => PAD_T + (1 - Math.min(100, Math.max(0, score)) / 100) * PLOT_H;

    const validCons = points
      .map((p) => p.avgConsumptionLPer100km)
      .filter((v): v is number => v !== null && Number.isFinite(v) && v > 0);
    const maxCons = Math.max(8, ...(validCons.length > 0 ? validCons : [8])) * 1.15;
    const minCons = Math.max(0, Math.min(...(validCons.length > 0 ? validCons : [4])) * 0.75);
    const spanCons = Math.max(2, maxCons - minCons);

    const consCoords: (ChartCoord | null)[] = points.map((p, i) =>
      p.avgConsumptionLPer100km !== null && p.avgConsumptionLPer100km > 0
        ? {
            x: cxAt(i),
            y: PAD_T + (1 - (p.avgConsumptionLPer100km - minCons) / spanCons) * PLOT_H,
          }
        : null,
    );

    const pillarPaths = PILLAR_SERIES.map((series) => {
      const coords: (ChartCoord | null)[] = points.map((p, i) => {
        const val = p[series.key];
        return val !== null ? { x: cxAt(i), y: yScore(val) } : null;
      });
      return { ...series, coords, path: buildLinePath(coords) };
    });

    return {
      barW,
      cxAt,
      yScore,
      consCoords,
      consLine: buildLinePath(consCoords),
      maxCons: Math.ceil(maxCons),
      minCons: Math.floor(minCons),
      pillarPaths,
    };
  }, [points]);

  if (!geom) {
    return (
      <div className="flex flex-1 items-center justify-center text-sm text-warm-100/45">
        {emptyLabel}
      </div>
    );
  }

  const updateScrub = (clientX: number) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return;
    const idx = indexFromPointerX(
      clientX,
      rect.left,
      rect.width,
      points.length,
      PAD_L / CHART_W,
      PAD_R / CHART_W,
    );
    onScrubChange(idx);
  };

  const handlePointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    draggingRef.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    updateScrub(event.clientX);
  };

  const handlePointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (!draggingRef.current) return;
    updateScrub(event.clientX);
  };

  const handlePointerUp = () => {
    draggingRef.current = false;
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Legend */}
      <div className="mb-1 flex shrink-0 items-center justify-between px-1 text-[11px] text-warm-100/50">
        {subMode === "ecoVsFuel" ? (
          <div className="flex items-center gap-4">
            <span className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-xs bg-emerald-400/70" />
              <span>EcoScore</span>
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-warm-400" />
              <span>{t("eco.charts.channel.consumption")}</span>
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-xs bg-emerald-300" />
              <span>{t("eco.cutoff.label")} %</span>
            </span>
          </div>
        ) : (
          <div className="flex items-center gap-3.5">
            {PILLAR_SERIES.map((series) => (
              <span key={series.key} className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: series.color }} />
                <span>{t(series.labelKey)}</span>
              </span>
            ))}
          </div>
        )}
        <span className="tabular-nums text-warm-100/40">
          {points.length} {t("eco.charts.tripsUnit")}
        </span>
      </div>

      <svg
        ref={svgRef}
        viewBox={`0 0 ${CHART_W} ${CHART_H}`}
        preserveAspectRatio="none"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        data-testid="eco-trend-chart"
        className="h-full min-h-0 w-full flex-1 cursor-crosshair touch-none select-none"
      >
        {/* Gridlines (0, 25, 50, 75, 100) */}
        {[0, 25, 50, 75, 100].map((v) => {
          const y = geom.yScore(v);
          return (
            <g key={v}>
              <line
                x1={PAD_L}
                y1={y}
                x2={PAD_L + PLOT_W}
                y2={y}
                stroke="rgba(255, 244, 230, 0.08)"
                strokeWidth={1}
              />
              {v % 50 === 0 ? (
                <text
                  x={PAD_L - 6}
                  y={y + 3}
                  textAnchor="end"
                  fontSize="10"
                  fill="rgba(255,244,230,0.4)"
                >
                  {v}
                </text>
              ) : null}
            </g>
          );
        })}

        {subMode === "ecoVsFuel" ? (
          <>
            {/* EcoScore bars + inner cut-off base bar */}
            {points.map((pt, i) => {
              const cx = geom.cxAt(i);
              const topY = geom.yScore(pt.overall);
              const baseY = PAD_T + PLOT_H;
              const h = Math.max(4, baseY - topY);
              const cutH = Math.min(h, (pt.cutoffPct / 100) * PLOT_H);
              const tone = ecoToneForGrade(pt.grade);
              const selected = scrubIndex === i;

              return (
                <g key={pt.tripId}>
                  <rect
                    x={cx - geom.barW / 2}
                    y={topY}
                    width={geom.barW}
                    height={h}
                    rx={5}
                    fill={tone.stroke}
                    opacity={scrubIndex === null || selected ? 0.36 : 0.16}
                  />
                  {cutH > 2 ? (
                    <rect
                      x={cx - geom.barW / 2}
                      y={baseY - cutH}
                      width={geom.barW}
                      height={cutH}
                      rx={3}
                      fill="#34d399"
                      opacity={scrubIndex === null || selected ? 0.75 : 0.3}
                    />
                  ) : null}
                </g>
              );
            })}

            {/* Consumption overlaid curve */}
            {geom.consLine ? (
              <path
                d={geom.consLine}
                fill="none"
                stroke="#f59e0b"
                strokeWidth={2.6}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ) : null}
            {geom.consCoords.map((coord, i) =>
              coord ? (
                <circle
                  key={`c-${points[i].tripId}`}
                  cx={coord.x}
                  cy={coord.y}
                  r={scrubIndex === i ? 5.5 : 3.5}
                  fill="#f59e0b"
                  stroke="#09090b"
                  strokeWidth={1.5}
                />
              ) : null,
            )}

            {/* Right Y-axis consumption scale */}
            <text
              x={PAD_L + PLOT_W + 6}
              y={PAD_T + 4}
              textAnchor="start"
              fontSize="10"
              fill="rgba(245,158,11,0.75)"
            >
              {geom.maxCons} l
            </text>
            <text
              x={PAD_L + PLOT_W + 6}
              y={PAD_T + PLOT_H + 3}
              textAnchor="start"
              fontSize="10"
              fill="rgba(245,158,11,0.55)"
            >
              {geom.minCons} l
            </text>
          </>
        ) : (
          <>
            {/* 4 Pillars evolution lines */}
            {geom.pillarPaths.map((series) => (
              <g key={series.key}>
                {series.path ? (
                  <path
                    d={series.path}
                    fill="none"
                    stroke={series.color}
                    strokeWidth={2.2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                ) : null}
                {series.coords.map((c, idx) =>
                  c ? (
                    <circle
                      key={`${series.key}-${idx}`}
                      cx={c.x}
                      cy={c.y}
                      r={scrubIndex === idx ? 4.5 : 2.8}
                      fill={series.color}
                      stroke="#09090b"
                      strokeWidth={1.2}
                    />
                  ) : null,
                )}
              </g>
            ))}
          </>
        )}

        {/* X-axis trip labels (sparse so they never collide) */}
        {points.map((pt, i) => {
          const step = Math.max(1, Math.ceil(points.length / 6));
          if (i !== 0 && i !== points.length - 1 && i % step !== 0) return null;
          const short = pt.label.length > 10 ? `${pt.label.slice(0, 9)}…` : pt.label;
          return (
            <text
              key={`lbl-${pt.tripId}`}
              x={geom.cxAt(i)}
              y={CHART_H - 6}
              textAnchor="middle"
              fontSize="10"
              fill={scrubIndex === i ? "rgba(255,244,230,0.9)" : "rgba(255,244,230,0.4)"}
            >
              {short}
            </text>
          );
        })}

        {/* Active trip crosshair */}
        {scrubIndex !== null ? (
          <line
            x1={geom.cxAt(scrubIndex)}
            y1={PAD_T}
            x2={geom.cxAt(scrubIndex)}
            y2={PAD_T + PLOT_H}
            stroke="rgba(255, 244, 230, 0.5)"
            strokeWidth={1.2}
            strokeDasharray="3 3"
          />
        ) : null}
      </svg>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Trend Right Inspector                                                      */
/* -------------------------------------------------------------------------- */

function TrendInspector({
  points,
  overview,
  scrubIndex,
  onClearScrub,
  consumptionUnit,
  onSelectTrip,
}: {
  points: readonly EcoTrendPoint[];
  overview: EcoOverviewReport | null;
  scrubIndex: number | null;
  onClearScrub: () => void;
  consumptionUnit: ConsumptionUnit;
  onSelectTrip?: (tripId: number) => void;
}) {
  const { t } = useI18n();
  const pt = scrubIndex !== null ? points[scrubIndex] : null;

  if (pt) {
    const tone = ecoToneForGrade(pt.grade);
    return (
      <aside className="flex w-[310px] shrink-0 flex-col justify-between rounded-2xl border border-warm-200/12 bg-warm-100/[0.03] p-4">
        <div className="flex items-start justify-between gap-2 border-b border-warm-200/10 pb-2">
          <div className="min-w-0">
            <SectionLabel className="text-[10px]">{t("eco.section.trip")}</SectionLabel>
            <p className="truncate text-sm font-medium text-warm-50">{pt.label}</p>
          </div>
          <button
            type="button"
            onClick={onClearScrub}
            aria-label={t("trip.computer.clearInspect")}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-warm-200/15 text-warm-100/60 hover:text-warm-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <dl className="grid grid-cols-2 gap-x-3 gap-y-2.5 text-sm tabular-nums">
          <InspectorStat label="EcoScore" value={`${pt.overall}/100`} accentClass={tone.text} />
          <InspectorStat
            label={t("trip.computer.card.avgConsumption")}
            value={formatConsumptionValue(pt.avgConsumptionLPer100km, consumptionUnit)}
            accentClass="text-warm-300"
          />
          <InspectorStat
            label={t("eco.cutoff.label")}
            value={`${formatCutoffKm(pt.cutoffDistanceKm)} (${pt.cutoffPct}%)`}
            accentClass="text-emerald-300"
          />
          <InspectorStat
            label={t("trip.computer.card.distance")}
            value={formatDistanceKm(pt.distanceKm)}
          />
          <InspectorStat
            label={t("eco.pillar.acceleration")}
            value={formatEcoScore(pt.acceleration)}
            accentClass={ecoToneForScore(pt.acceleration).text}
          />
          <InspectorStat
            label={t("eco.pillar.anticipation")}
            value={formatEcoScore(pt.anticipation)}
            accentClass={ecoToneForScore(pt.anticipation).text}
          />
        </dl>

        {onSelectTrip ? (
          <button
            type="button"
            onClick={() => onSelectTrip(pt.tripId)}
            className="mt-1 flex h-9 w-full items-center justify-center rounded-xl border border-emerald-400/35 bg-emerald-500/12 text-xs font-medium text-emerald-300 transition-colors hover:bg-emerald-500/20"
          >
            {t("eco.charts.openTripDetail")}
          </button>
        ) : null}
      </aside>
    );
  }

  const avgTone = ecoToneForGrade(overview?.grade);
  return (
    <aside className="flex w-[310px] shrink-0 flex-col justify-between rounded-2xl border border-warm-200/10 bg-warm-100/[0.025] p-4">
      <div className="flex flex-col gap-0.5 border-b border-warm-200/10 pb-2">
        <SectionLabel className="text-[10px]">{t("eco.trip.periodAvg")}</SectionLabel>
        <p className="text-xs text-warm-100/50">{t("eco.charts.tapTripHint")}</p>
      </div>

      <dl className="grid grid-cols-2 gap-x-3 gap-y-3 text-sm tabular-nums">
        <InspectorStat
          label="EcoScore"
          value={
            overview?.scores.overall !== null && overview?.scores.overall !== undefined
              ? `${overview.scores.overall}/100`
              : "--"
          }
          accentClass={avgTone.text}
        />
        <InspectorStat
          label={t("trip.computer.card.avgConsumption")}
          value={formatConsumptionValue(
            overview?.stats.avgConsumptionLPer100km ?? null,
            consumptionUnit,
          )}
          accentClass="text-warm-300"
        />
        <InspectorStat
          label={t("eco.cutoff.label")}
          value={formatCutoffKm(overview?.stats.cutoffDistanceKm ?? 0)}
          accentClass="text-emerald-300"
        />
        <InspectorStat
          label={t("eco.cutoff.label") + " %"}
          value={`${overview?.stats.cutoffPct ?? 0}%`}
          accentClass="text-emerald-300"
        />
      </dl>

      <div className="flex items-center justify-between border-t border-warm-200/10 pt-2 text-[11px] tabular-nums text-warm-100/50">
        <span>
          {t("eco.pillar.acceleration")}: {formatEcoScore(overview?.scores.acceleration)}
        </span>
        <span>
          {t("eco.pillar.anticipation")}: {formatEcoScore(overview?.scores.anticipation)}
        </span>
      </div>
    </aside>
  );
}

function InspectorStat({
  label,
  value,
  accentClass,
}: {
  label: string;
  value: string;
  accentClass?: string;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="truncate text-[10px] uppercase tracking-[0.16em] text-warm-100/45">{label}</dt>
      <dd className={cn("truncate font-medium", accentClass ?? "text-warm-50")}>{value}</dd>
    </div>
  );
}
