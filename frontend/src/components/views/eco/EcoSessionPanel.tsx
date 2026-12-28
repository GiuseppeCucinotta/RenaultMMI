import { ChevronRight, Flame, Gauge, Leaf, Sparkles, Wind } from "lucide-react";

import { SectionLabel } from "@/components/ui/telemetry-primitives";
import { useI18n, type TranslationKey } from "@/i18n";
import {
  ecoToneForScore,
  formatCutoffKm,
  formatEcoScore,
  formatImpactMetric,
} from "@/lib/eco-view";
import { formatConsumptionValue, formatDistanceKm } from "@/lib/trip-view";
import { cn } from "@/lib/utils";
import type {
  EcoLiveSnapshot,
  EcoPillarId,
  EcoSessionReport,
  EcoTimelinePoint,
} from "@/types/eco";
import type { ConsumptionUnit } from "@/types/trip";
import { EcoScoreArc } from "./EcoScoreArc";

export interface EcoSessionPanelProps {
  session: EcoSessionReport | null;
  liveSnapshot: EcoLiveSnapshot | null;
  consumptionUnit: ConsumptionUnit;
  onOpenCoach: () => void;
}

/**
 * Single-drive ("Sessione") live & recent dashboard sized for 1920×480:
 *  - Left: Hero EcoScore gauge + live cut-off / driving pulse + free km KPI
 *  - Center: 2×2 pillar indicator cards (Acceleration, Anticipation & Cut-off, Shifting, Smoothness)
 *  - Right: Session efficiency & cut-off timeline chart + top impact / coaching priority card
 */
export function EcoSessionPanel({
  session,
  liveSnapshot,
  consumptionUnit,
  onOpenCoach,
}: EcoSessionPanelProps) {
  const { t } = useI18n();

  if (!session || (!session.hasData && !liveSnapshot)) {
    return (
      <div className="flex h-full flex-1 flex-col items-center justify-center gap-2 text-center">
        <Leaf className="h-10 w-10 text-emerald-400/50" strokeWidth={1.6} />
        <p className="text-xl text-warm-100/75">{t("eco.empty.title")}</p>
        <p className="max-w-md text-sm text-warm-100/45">{t("eco.empty.body")}</p>
      </div>
    );
  }

  const { scores, grade, stats, impacts, tips, timeline } = session;

  const pillars: {
    id: EcoPillarId;
    score: number | null;
    icon: typeof Gauge;
    detail: string;
  }[] = [
    {
      id: "acceleration",
      score: scores.acceleration,
      icon: Flame,
      detail:
        stats.harshAccelCount === 0
          ? t("eco.pillarDetail.accelClean")
          : t("eco.pillarDetail.harshEvents", { count: stats.harshAccelCount }),
    },
    {
      id: "anticipation",
      score: scores.anticipation,
      icon: Wind,
      detail: t("eco.pillarDetail.cutoffShare", {
        km: formatCutoffKm(stats.cutoffDistanceKm),
        pct: stats.cutoffPct,
      }),
    },
    {
      id: "shifting",
      score: scores.shifting,
      icon: Gauge,
      detail:
        stats.rpmOptimalPct !== null
          ? t("eco.pillarDetail.rpmOptimal", { pct: stats.rpmOptimalPct })
          : t("eco.pillarDetail.noRpm"),
    },
    {
      id: "smoothness",
      score: scores.smoothness,
      icon: Sparkles,
      detail: t("eco.pillarDetail.idleShare", { pct: stats.idlePct }),
    },
  ];

  const topImpact = impacts[0] ?? null;
  const topTip = tips[0] ?? null;

  return (
    <div className="flex h-full min-h-0 flex-1 gap-6" data-testid="eco-session-panel">
      {/* Left: Hero EcoScore + Cut-off highlight */}
      <div className="flex w-[300px] shrink-0 flex-col items-center justify-between py-2">
        <EcoScoreArc
          score={scores.overall}
          grade={grade}
          size="lg"
          caption={
            stats.distanceKm > 0
              ? `${formatDistanceKm(stats.distanceKm)} · ${formatConsumptionValue(stats.avgConsumptionLPer100km, consumptionUnit)}`
              : undefined
          }
          className="my-auto"
        />

        {/* Cut-off free km KPI strip */}
        <div className="flex w-full items-center justify-between rounded-2xl border border-emerald-400/20 bg-emerald-500/[0.07] px-4 py-2.5">
          <div className="flex items-center gap-2">
            <Leaf className="h-4 w-4 shrink-0 text-emerald-400" strokeWidth={2} />
            <div className="flex flex-col">
              <span className="text-[10px] uppercase tracking-[0.18em] text-emerald-300/75">
                {t("eco.cutoff.label")}
              </span>
              <span className="text-sm font-medium tabular-nums text-emerald-300">
                {formatCutoffKm(stats.cutoffDistanceKm)}
              </span>
            </div>
          </div>
          <span className="text-right text-xs tabular-nums text-emerald-200/75">
            {t("eco.cutoff.freePct", { pct: stats.cutoffPct })}
          </span>
        </div>
      </div>

      {/* Center: 4 individual EcoScore pillars */}
      <div className="grid w-[450px] shrink-0 grid-cols-2 grid-rows-2 gap-3 border-l border-warm-200/10 pl-6">
        {pillars.map((pillar) => {
          const Icon = pillar.icon;
          const tone = ecoToneForScore(pillar.score);
          const ratio = pillar.score !== null ? Math.min(1, Math.max(0, pillar.score / 100)) : 0;

          return (
            <div
              key={pillar.id}
              data-testid={`eco-pillar-${pillar.id}`}
              className="flex min-h-0 flex-col justify-between rounded-2xl border border-warm-200/10 bg-warm-100/[0.025] p-4"
            >
              <div className="flex items-center justify-between gap-2">
                <SectionLabel className="text-[11px]">
                  {t(`eco.pillar.${pillar.id}` as TranslationKey)}
                </SectionLabel>
                <Icon className={cn("h-4 w-4 shrink-0", tone.text)} strokeWidth={1.8} />
              </div>

              <div className="my-1 flex items-baseline gap-1.5 tabular-nums">
                <span className={cn("text-4xl font-light leading-none", tone.text)}>
                  {formatEcoScore(pillar.score)}
                </span>
                <span className="text-xs text-warm-100/35">/100</span>
              </div>

              <div className="flex flex-col gap-1.5">
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-warm-100/10">
                  <div
                    className={cn(
                      "h-full origin-left rounded-full transition-transform duration-500 ease-out",
                      tone.bar,
                    )}
                    style={{ transform: `scaleX(${ratio.toFixed(4)})` }}
                  />
                </div>
                <span className="truncate text-xs tabular-nums text-warm-100/55">
                  {pillar.detail}
                </span>
              </div>
            </div>
          );
        })}
      </div>

      {/* Right: Session profile timeline + top impact/tip preview */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col justify-between gap-3 border-l border-warm-200/10 pl-6">
        {/* Session driving-efficiency timeline */}
        <div className="flex min-h-0 flex-1 flex-col justify-between rounded-2xl border border-warm-200/10 bg-warm-100/[0.02] p-4">
          <div className="flex items-center justify-between gap-2">
            <SectionLabel>{t("eco.session.profileTitle")}</SectionLabel>
            <div className="flex items-center gap-3 text-[11px] text-warm-100/45">
              <span className="flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-emerald-400" />
                {t("eco.session.legendCutoff")}
              </span>
              <span className="flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-warm-400" />
                {t("eco.session.legendModerate")}
              </span>
            </div>
          </div>

          <SessionTimelineChart points={timeline} emptyLabel={t("eco.session.profileEmpty")} />
        </div>

        {/* Priority coaching + main consumption driver CTA */}
        <button
          type="button"
          onClick={onOpenCoach}
          className="group flex shrink-0 flex-col gap-2 rounded-2xl border border-warm-200/12 bg-warm-100/[0.03] p-4 text-left transition-colors hover:border-emerald-400/35 hover:bg-emerald-500/[0.05] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/80"
        >
          <div className="flex items-center justify-between gap-2">
            <SectionLabel>{t("eco.session.priorityTitle")}</SectionLabel>
            <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-300">
              <span>{t("eco.session.openCoach")}</span>
              <ChevronRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
            </span>
          </div>

          {topTip ? (
            <p className="line-clamp-2 text-sm text-warm-50">
              {t(`eco.tip.${topTip.id}.title` as TranslationKey)}
              {topTip.potentialSavingPct > 0 ? (
                <span className="ml-2 inline-flex rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium tabular-nums text-emerald-300">
                  -{topTip.potentialSavingPct}%
                </span>
              ) : null}
            </p>
          ) : (
            <p className="text-sm text-warm-100/50">{t("eco.coach.noTips")}</p>
          )}

          {topImpact ? (
            <p className="truncate text-xs tabular-nums text-warm-100/50">
              {t("eco.session.mainDriver")}:{" "}
              <span className="text-warm-200">
                {t(`eco.impact.${topImpact.id}` as TranslationKey)}
              </span>{" "}
              (
              {formatImpactMetric(topImpact.detailValue, topImpact.detailUnit, {
                events: t("eco.unit.events"),
                min: t("eco.unit.min"),
              })}
              )
            </p>
          ) : null}
        </button>
      </div>
    </div>
  );
}

function SessionTimelineChart({
  points,
  emptyLabel,
}: {
  points: readonly EcoTimelinePoint[];
  emptyLabel: string;
}) {
  if (points.length < 2) {
    return (
      <div className="flex flex-1 items-center justify-center text-xs text-warm-100/40">
        {emptyLabel}
      </div>
    );
  }

  return (
    <div className="mt-3 flex min-h-0 flex-1 items-end gap-1.5 pt-2" aria-hidden="true">
      {points.map((pt, idx) => {
        const heightPct = Math.max(12, Math.min(100, pt.score));
        const isCutoff = pt.cutoffPct >= 30 || pt.state === "cutoff";
        const isHeavy = pt.state === "heavy" || pt.score < 50;
        const barColor = isCutoff
          ? "bg-gradient-to-t from-emerald-500/85 to-emerald-300"
          : isHeavy
            ? "bg-gradient-to-t from-red-500/80 to-amber-400"
            : pt.score >= 70
              ? "bg-gradient-to-t from-teal-500/75 to-teal-300/90"
              : "bg-gradient-to-t from-warm-500/75 to-warm-300/90";

        return (
          <div
            key={`${pt.offsetSeconds}-${idx}`}
            className="flex h-full min-w-0 flex-1 flex-col justify-end"
          >
            <div
              className={cn("w-full rounded-t-sm transition-all duration-300", barColor)}
              style={{ height: `${heightPct}%` }}
            />
          </div>
        );
      })}
    </div>
  );
}
