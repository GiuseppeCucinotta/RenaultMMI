import { AlertTriangle, Lightbulb, Sparkles } from "lucide-react";

import { SectionLabel } from "@/components/ui/telemetry-primitives";
import { useDragToScroll } from "@/hooks/useDragToScroll";
import { useI18n, type TranslationKey } from "@/i18n";
import {
  ecoToneForGrade,
  formatEcoScore,
  formatImpactMetric,
  impactSeverityTone,
} from "@/lib/eco-view";
import { cn } from "@/lib/utils";
import type {
  EcoCoachScope,
  EcoImpactFactor,
  EcoOverviewReport,
  EcoSessionReport,
  EcoTip,
  EcoTripReport,
} from "@/types/eco";

export interface EcoCoachPanelProps {
  scope: EcoCoachScope;
  onSelectScope: (scope: EcoCoachScope) => void;
  session: EcoSessionReport | null;
  tripReport: EcoTripReport | null;
  overview: EcoOverviewReport | null;
}

const SCOPES: readonly { id: EcoCoachScope; labelKey: TranslationKey }[] = [
  { id: "session", labelKey: "eco.coach.scope.session" },
  { id: "trip", labelKey: "eco.coach.scope.trip" },
  { id: "period", labelKey: "eco.coach.scope.period" },
];

const SCROLL_LIST =
  "flex min-h-0 flex-1 cursor-grab touch-pan-y flex-col gap-2.5 overflow-y-auto pr-1 active:cursor-grabbing " +
  "[scrollbar-width:none] [&::-webkit-scrollbar]:hidden pb-4";

/**
 * Consumption impact diagnostics & actionable coaching tips ("Analisi"):
 *  - Header scope switcher (Current Session | Selected Trip | Period)
 *  - Left half: Ranked consumption drivers ("Cosa ha impattato il consumo")
 *  - Right half: Prioritized driving coaching tips ("Come migliorare")
 */
export function EcoCoachPanel({
  scope,
  onSelectScope,
  session,
  tripReport,
  overview,
}: EcoCoachPanelProps) {
  const { t } = useI18n();
  const impactsRef = useDragToScroll<HTMLDivElement>();
  const tipsRef = useDragToScroll<HTMLDivElement>();

  const activeData =
    scope === "session"
      ? session
      : scope === "trip"
        ? tripReport
        : overview;

  const impacts: readonly EcoImpactFactor[] = activeData?.impacts ?? [];
  const tips: readonly EcoTip[] = activeData?.tips ?? [];
  const overall = activeData?.scores.overall ?? null;
  const grade = activeData?.grade ?? "insufficient";
  const tone = ecoToneForGrade(grade);

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col gap-3" data-testid="eco-coach-panel">
      {/* Top scope switcher + summary pill */}
      <header className="flex min-h-11 shrink-0 items-center justify-between gap-4 border-b border-warm-200/10 pb-2.5">
        <div
          role="group"
          aria-label={t("eco.coach.scopeLabel")}
          className="flex items-center gap-1 rounded-full border border-warm-200/12 bg-warm-100/[0.03] p-1"
        >
          {SCOPES.map((entry) => {
            const active = scope === entry.id;
            return (
              <button
                key={entry.id}
                type="button"
                aria-pressed={active}
                onClick={() => onSelectScope(entry.id)}
                className={cn(
                  "flex h-9 items-center justify-center rounded-full px-4 text-sm tracking-wide transition-colors whitespace-nowrap",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/80",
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

        <div className="flex items-center gap-2.5 text-xs tabular-nums text-warm-100/60">
          {scope === "trip" && tripReport?.title ? (
            <span className="max-w-[260px] truncate text-warm-100/80">{tripReport.title}</span>
          ) : null}
          <span
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium",
              tone.pill,
            )}
          >
            <span>EcoScore {formatEcoScore(overall)}</span>
            {overall !== null ? <span className="opacity-70">/100</span> : null}
          </span>
        </div>
      </header>

      {/* Split columns: Impacts left, Actionable Tips right */}
      <div className="grid min-h-0 flex-1 grid-cols-2 gap-6">
        {/* Consumption impact breakdown */}
        <section className="flex min-h-0 flex-col gap-2.5">
          <div className="flex shrink-0 items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-warm-400" strokeWidth={1.8} />
            <SectionLabel>{t("eco.coach.impactsTitle")}</SectionLabel>
          </div>

          <div ref={impactsRef} className={SCROLL_LIST} data-testid="eco-impacts-list">
            {impacts.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-1.5 rounded-2xl border border-warm-200/8 bg-warm-100/[0.02] p-6 text-center">
                <Sparkles className="h-6 w-6 text-emerald-400/70" />
                <p className="text-sm text-warm-100/70">{t("eco.coach.noImpacts")}</p>
              </div>
            ) : (
              impacts.map((factor) => {
                const sev = impactSeverityTone(factor.severity);
                const ratio = Math.min(1, Math.max(0.06, factor.sharePct / 100));
                const metricText = formatImpactMetric(factor.detailValue, factor.detailUnit, {
                  events: t("eco.unit.events"),
                  min: t("eco.unit.min"),
                });
                return (
                  <div
                    key={factor.id}
                    className="flex shrink-0 flex-col gap-2 rounded-2xl border border-warm-200/10 bg-warm-100/[0.025] px-4 py-3"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <span className="truncate text-sm font-medium text-warm-50">
                        {t(`eco.impact.${factor.id}` as TranslationKey)}
                      </span>
                      <div className="flex shrink-0 items-center gap-2 text-xs tabular-nums">
                        <span className="text-warm-100/55">{metricText}</span>
                        <span
                          className={cn(
                            "rounded-full border px-2 py-0.5 font-medium",
                            sev.badge,
                          )}
                        >
                          {factor.sharePct}%
                        </span>
                      </div>
                    </div>

                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-warm-100/10">
                      <div
                        className={cn("h-full origin-left rounded-full", sev.bar)}
                        style={{ transform: `scaleX(${ratio.toFixed(4)})` }}
                      />
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>

        {/* Actionable coaching tips */}
        <section className="flex min-h-0 flex-col gap-2.5 border-l border-warm-200/10 pl-6">
          <div className="flex shrink-0 items-center gap-2">
            <Lightbulb className="h-4 w-4 text-emerald-400" strokeWidth={1.8} />
            <SectionLabel>{t("eco.coach.tipsTitle")}</SectionLabel>
          </div>

          <div ref={tipsRef} className={SCROLL_LIST} data-testid="eco-tips-list">
            {tips.length === 0 ? (
              <div className="flex flex-1 items-center justify-center rounded-2xl border border-warm-200/8 bg-warm-100/[0.02] p-6 text-center text-sm text-warm-100/50">
                {t("eco.coach.noTips")}
              </div>
            ) : (
              tips.map((tip) => (
                <article
                  key={tip.id}
                  className="flex shrink-0 flex-col gap-1.5 rounded-2xl border border-warm-200/10 bg-warm-100/[0.025] px-4 py-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="truncate text-sm font-medium text-warm-50">
                      {t(`eco.tip.${tip.id}.title` as TranslationKey)}
                    </h3>
                    {tip.potentialSavingPct > 0 ? (
                      <span className="shrink-0 rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2.5 py-0.5 text-xs font-medium tabular-nums text-emerald-300">
                        {t("eco.coach.savingBadge", { pct: tip.potentialSavingPct })}
                      </span>
                    ) : (
                      <span className="shrink-0 rounded-full border border-teal-400/35 bg-teal-500/12 px-2.5 py-0.5 text-xs font-medium text-teal-200">
                        {t("eco.coach.greatBadge")}
                      </span>
                    )}
                  </div>
                  <p className="text-xs leading-relaxed text-warm-100/60">
                    {t(`eco.tip.${tip.id}.body` as TranslationKey)}
                  </p>
                </article>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
