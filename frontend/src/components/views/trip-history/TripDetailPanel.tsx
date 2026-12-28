import { useEffect, useState } from "react";
import { ChevronRight, GitMerge, Leaf, Pencil, Scissors, Trash2 } from "lucide-react";

import { SectionLabel } from "@/components/ui/telemetry-primitives";
import { useDragToScroll } from "@/hooks/useDragToScroll";
import { useI18n } from "@/i18n";
import { ecoToneForGrade, formatEcoScore } from "@/lib/eco-view";
import {
  formatClock,
  formatConsumptionValue,
  formatDateTime,
  formatDistanceKm,
  formatLiters,
  formatMoney,
  formatSeconds,
  movingRatioPct,
} from "@/lib/trip-view";
import { cn } from "@/lib/utils";
import type { EcoGrade } from "@/types/eco";
import type { ConsumptionUnit, TripDetail, TripStage } from "@/types/trip";

export interface TripDetailPanelProps {
  detail: TripDetail;
  consumptionUnit: ConsumptionUnit;
  currency: string;
  activeStageId: number | null;
  onSelectStage: (stageId: number | null) => void;
  onSplitAt: (stageId: number) => void;
  onMergeWithNext?: () => void;
  onRename: () => void;
  onDelete: () => void;
  ecoScore?: number | null;
  ecoGrade?: EcoGrade | null;
  onOpenEco?: (tripId: number) => void;
  className?: string;
}

const STAGES_SCROLL =
  "min-h-0 flex-1 overflow-y-auto touch-pan-y cursor-grab active:cursor-grabbing " +
  "[scrollbar-width:none] [&::-webkit-scrollbar]:hidden";

/**
 * Right detail column of Trip History:
 *  - Title + safe two-tap actions (Rename, Merge with next, Delete completed trip)
 *  - Clean telemetry grid (consumption, fuel, avg/max speed, cost + €/km, time, odometer)
 *  - Compositor-only Moving vs Idle ratio bar (`transform: scaleX`)
 *  - Interactive Stages list: tap highlights leg on map; non-first stages offer two-tap Split
 */
export function TripDetailPanel({
  detail,
  consumptionUnit,
  currency,
  activeStageId,
  onSelectStage,
  onSplitAt,
  onMergeWithNext,
  onRename,
  onDelete,
  ecoScore,
  ecoGrade,
  onOpenEco,
  className,
}: TripDetailPanelProps) {
  const { t } = useI18n();
  const stagesRef = useDragToScroll<HTMLOListElement>();
  const [confirmAction, setConfirmAction] = useState<
    { kind: "merge" } | { kind: "delete" } | { kind: "split"; stageId: number } | null
  >(null);

  // Reset pending two-tap confirmations whenever the selected trip changes.
  useEffect(() => {
    setConfirmAction(null);
  }, [detail.id]);

  const { stats } = detail;
  const movingPct = movingRatioPct(stats.movingSeconds, stats.idleSeconds);
  const costPerKm =
    detail.fuelCost !== null && detail.totalDistanceKm > 0
      ? detail.fuelCost / detail.totalDistanceKm
      : null;

  const odoText =
    detail.startOdometerKm !== null && detail.endOdometerKm !== null
      ? `${Math.round(detail.startOdometerKm).toLocaleString()} → ${Math.round(detail.endOdometerKm).toLocaleString()} km`
      : "--";

  const canDelete = detail.status !== "active";

  return (
    <section
      className={cn(
        "flex min-h-0 flex-col justify-between gap-3 border-l border-warm-200/10 pl-5",
        className,
      )}
    >
      {/* Header: Trip title/date + contextual safe actions */}
      <div className="flex shrink-0 items-start justify-between gap-2 border-b border-warm-200/10 pb-2.5">
        <div className="min-w-0">
          <h2 className="truncate text-lg font-medium tracking-wide text-warm-50">
            {detail.title ?? formatDateTime(detail.startTime)}
          </h2>
          <p className="text-xs tabular-nums text-warm-100/45">
            {formatClock(detail.startTime)} → {detail.endTime ? formatClock(detail.endTime) : t("trip.history.active")}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            aria-label={t("trip.history.rename")}
            onClick={() => {
              setConfirmAction(null);
              onRename();
            }}
            className="flex h-9 w-9 items-center justify-center rounded-full text-warm-100/55 transition-colors hover:bg-warm-100/[0.06] hover:text-warm-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80"
          >
            <Pencil className="h-4 w-4" strokeWidth={1.8} />
          </button>

          {onMergeWithNext ? (
            confirmAction?.kind === "merge" ? (
              <button
                type="button"
                onClick={() => {
                  setConfirmAction(null);
                  onMergeWithNext();
                }}
                className="flex h-9 items-center gap-1 rounded-full border border-warm-500/50 bg-warm-500/20 px-3 text-xs font-medium text-warm-200"
              >
                <GitMerge className="h-3.5 w-3.5" strokeWidth={2} />
                <span>{t("trip.history.confirmMerge")}</span>
              </button>
            ) : (
              <button
                type="button"
                aria-label={t("trip.history.merge")}
                onClick={() => setConfirmAction({ kind: "merge" })}
                className="flex h-9 w-9 items-center justify-center rounded-full text-warm-100/55 transition-colors hover:bg-warm-100/[0.06] hover:text-warm-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80"
              >
                <GitMerge className="h-4 w-4" strokeWidth={1.8} />
              </button>
            )
          ) : null}

          {canDelete ? (
            confirmAction?.kind === "delete" ? (
              <button
                type="button"
                onClick={() => {
                  setConfirmAction(null);
                  onDelete();
                }}
                className="flex h-9 items-center gap-1 rounded-full border border-red-400/55 bg-red-500/20 px-3 text-xs font-medium text-red-300"
              >
                <Trash2 className="h-3.5 w-3.5" strokeWidth={2} />
                <span>{t("trip.history.confirmDelete")}</span>
              </button>
            ) : (
              <button
                type="button"
                aria-label={t("trip.history.delete")}
                onClick={() => setConfirmAction({ kind: "delete" })}
                className="flex h-9 w-9 items-center justify-center rounded-full text-warm-100/45 transition-colors hover:bg-red-500/10 hover:text-red-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400/80"
              >
                <Trash2 className="h-4 w-4" strokeWidth={1.8} />
              </button>
            )
          ) : null}
        </div>
      </div>

      {/* Telemetry stats grid */}
      <dl className="grid shrink-0 grid-cols-2 gap-x-4 gap-y-2.5">
        <StatCell
          label={t("trip.computer.card.avgConsumption")}
          value={formatConsumptionValue(stats.avgConsumptionLPer100km, consumptionUnit)}
          accent
        />
        <StatCell label={t("trip.computer.card.liters")} value={formatLiters(detail.totalFuelLiters)} />
        <StatCell
          label={t("trip.history.stats.avgSpeed")}
          value={stats.avgSpeedKmh === null ? "--" : `${stats.avgSpeedKmh.toFixed(1)} km/h`}
        />
        <StatCell
          label={t("trip.history.stats.maxSpeed")}
          value={stats.maxSpeedKmh === null ? "--" : `${Math.round(stats.maxSpeedKmh)} km/h`}
        />
        <StatCell
          label={t("trip.history.stats.cost")}
          value={
            detail.fuelCost === null
              ? "--"
              : `${formatMoney(detail.fuelCost, currency)}${costPerKm !== null ? ` · ${formatMoney(costPerKm, currency)}/km` : ""}`
          }
        />
        <StatCell label={t("trip.history.stats.odometer")} value={odoText} />
      </dl>

      {/* Moving vs Idle ratio bar (compositor-only scaleX) */}
      <div className="flex shrink-0 flex-col gap-1.5 border-t border-warm-200/10 pt-2.5">
        <div className="flex items-center justify-between text-xs tabular-nums">
          <span className="text-warm-100/75">
            {t("trip.history.stats.moving")} {formatSeconds(stats.movingSeconds)}
            {movingPct !== null ? ` (${movingPct}%)` : ""}
          </span>
          <span className="text-warm-100/45">
            {t("trip.history.stats.idle")} {formatSeconds(stats.idleSeconds)}
          </span>
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-warm-100/12">
          <div
            className="h-full origin-left rounded-full bg-gradient-to-r from-warm-500 to-warm-300 transition-transform duration-300"
            style={{ transform: `scaleX(${((movingPct ?? 0) / 100).toFixed(4)})` }}
          />
        </div>
      </div>

      {/* EcoTrainer² score & one-tap jump */}
      {onOpenEco ? (
        <button
          type="button"
          onClick={() => onOpenEco(detail.id)}
          className="group flex shrink-0 items-center justify-between gap-2 rounded-xl border border-emerald-400/20 bg-emerald-500/[0.06] px-3 py-2 text-left transition-colors hover:border-emerald-400/40 hover:bg-emerald-500/12 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/80"
        >
          <span className="flex items-center gap-2 text-xs font-medium text-emerald-300">
            <Leaf className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
            <span>{t("trip.history.openEco")}</span>
          </span>
          <span className="flex items-center gap-1.5 text-xs tabular-nums">
            {ecoScore !== null && ecoScore !== undefined ? (
              <span
                className={cn(
                  "rounded-full border px-2 py-0.5 font-medium",
                  ecoToneForGrade(ecoGrade).pill,
                )}
              >
                {formatEcoScore(ecoScore)}/100
              </span>
            ) : null}
            <ChevronRight className="h-3.5 w-3.5 text-emerald-300/70 transition-transform group-hover:translate-x-0.5" />
          </span>
        </button>
      ) : null}

      {/* Expandable multi-leg stages list */}
      {detail.stages.length > 1 ? (
        <div className="flex min-h-0 flex-1 flex-col gap-1.5 border-t border-warm-200/10 pt-2">
          <div className="flex items-center justify-between">
            <SectionLabel>{t("trip.history.legs", { count: detail.stages.length })}</SectionLabel>
            {activeStageId !== null ? (
              <button
                type="button"
                onClick={() => onSelectStage(null)}
                className="text-[11px] text-warm-300 hover:text-warm-200"
              >
                {t("trip.history.allLegs")}
              </button>
            ) : null}
          </div>

          <ol ref={stagesRef} className={cn(STAGES_SCROLL, "flex flex-col gap-1")} data-testid="trip-legs">
            {detail.stages.map((stage) => (
              <StageRow
                key={stage.id}
                stage={stage}
                selected={activeStageId === stage.id}
                confirmingSplit={confirmAction?.kind === "split" && confirmAction.stageId === stage.id}
                onSelect={() => onSelectStage(activeStageId === stage.id ? null : stage.id)}
                onRequestSplit={() => setConfirmAction({ kind: "split", stageId: stage.id })}
                onConfirmSplit={() => {
                  setConfirmAction(null);
                  onSplitAt(stage.id);
                }}
              />
            ))}
          </ol>
        </div>
      ) : null}
    </section>
  );
}

function StatCell({
  label,
  value,
  accent = false,
}: {
  label: string;
  value: string;
  accent?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <SectionLabel as="dt" className="text-[10px]">
        {label}
      </SectionLabel>
      <dd
        className={cn(
          "truncate text-sm tabular-nums",
          accent ? "font-medium text-warm-300" : "text-warm-50",
        )}
      >
        {value}
      </dd>
    </div>
  );
}

function StageRow({
  stage,
  selected,
  confirmingSplit,
  onSelect,
  onRequestSplit,
  onConfirmSplit,
}: {
  stage: TripStage;
  selected: boolean;
  confirmingSplit: boolean;
  onSelect: () => void;
  onRequestSplit: () => void;
  onConfirmSplit: () => void;
}) {
  const { t } = useI18n();
  const canSplit = stage.stageNumber > 1;

  return (
    <li
      className={cn(
        "flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-xs transition-colors",
        selected ? "bg-warm-500/15" : "bg-warm-100/[0.03] hover:bg-warm-100/[0.06]",
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        className="flex min-w-0 flex-1 items-baseline gap-2.5 text-left tabular-nums focus-visible:outline-none"
      >
        <span className={cn("font-medium", selected ? "text-warm-300" : "text-warm-100/45")}>
          #{stage.stageNumber}
        </span>
        <span className="text-warm-100/65">{formatClock(stage.startTime)}</span>
        <span className="text-warm-50">{formatDistanceKm(stage.distanceKm)}</span>
        <span className="text-warm-100/50">{formatLiters(stage.fuelLiters)}</span>
      </button>

      {canSplit ? (
        confirmingSplit ? (
          <button
            type="button"
            onClick={onConfirmSplit}
            className="flex items-center gap-1 rounded-full border border-warm-500/50 bg-warm-500/20 px-2 py-0.5 text-[11px] font-medium text-warm-200"
          >
            <Scissors className="h-3 w-3" strokeWidth={2} />
            <span>{t("trip.history.confirmSplit")}</span>
          </button>
        ) : (
          <button
            type="button"
            aria-label={t("trip.history.split")}
            onClick={onRequestSplit}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-warm-100/45 transition-colors hover:text-warm-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80"
          >
            <Scissors className="h-3.5 w-3.5" strokeWidth={1.8} />
          </button>
        )
      ) : null}
    </li>
  );
}
