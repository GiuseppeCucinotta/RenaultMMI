import { memo, useId, useMemo, useState } from "react";
import { Check, Fuel, Plus, X } from "lucide-react";

import { Stepper } from "@/components/ui/stepper";
import { SectionLabel, StatusPill } from "@/components/ui/telemetry-primitives";
import { useDragToScroll } from "@/hooks/useDragToScroll";
import { useI18n } from "@/i18n";
import { buildSparklinePaths, latestSparklinePoint } from "@/lib/svg-geometry";
import {
  formatDateTime,
  formatLiters,
  formatMoney,
  formatPricePerLiter,
  stepFuelLiters,
  stepFuelPrice,
} from "@/lib/trip-view";
import { cn } from "@/lib/utils";
import type { FuelEventRecord, FuelPriceRecord } from "@/types/trip";
import { DEFAULT_TANK_LITERS } from "@/lib/car/vehicle";

export interface RefuelsPanelProps {
  events: FuelEventRecord[];
  prices: FuelPriceRecord[];
  currency: string;
  onConfirmRefuel: (eventId: number, pricePerLiter: number) => Promise<boolean>;
  onAddManualRefuel: (litersAdded: number, pricePerLiter: number) => Promise<boolean>;
}

type EditorState =
  | { kind: "none" }
  | { kind: "confirm"; event: FuelEventRecord; price: number }
  | { kind: "manual"; liters: number; price: number };

const SPARK_WIDTH = 360;
const SPARK_HEIGHT = 96;
const QUICK_PRICES = [1.65, 1.75, 1.85, 1.95] as const;

const SCROLL_LIST =
  "min-h-0 flex-1 overflow-y-auto touch-pan-y cursor-grab active:cursor-grabbing " +
  "[scrollbar-width:none] [&::-webkit-scrollbar]:hidden " +
  "[mask-image:linear-gradient(to_bottom,#000_calc(100%-2.25rem),transparent)] pb-6";

/** Memoized fuel-price sparkline built with shared `lib/svg-geometry` (two-pass halo, no CSS filter). */
const FuelPriceSparkline = memo(function FuelPriceSparkline({
  prices,
  ariaLabel,
}: {
  prices: readonly FuelPriceRecord[];
  ariaLabel: string;
}) {
  const uid = useId();
  const gradId = `${uid}-grad`;

  const { paths, tip, minPrice, maxPrice } = useMemo(() => {
    const values = prices.map((record) => record.pricePerLiter);
    if (values.length === 0) {
      return { paths: { stroke: "", fill: "" }, tip: null, minPrice: 0, maxPrice: 1 };
    }
    const min = Math.min(...values);
    const max = Math.max(...values);
    const pad = Math.max(0.05, (max - min) * 0.2);
    const low = Math.max(0, min - pad);
    const high = max + pad;
    return {
      paths: buildSparklinePaths(values, {
        width: SPARK_WIDTH,
        height: SPARK_HEIGHT,
        min: low,
        max: high,
        align: "stretch",
      }),
      tip: latestSparklinePoint(values, {
        width: SPARK_WIDTH,
        height: SPARK_HEIGHT,
        min: low,
        max: high,
        align: "stretch",
      }),
      minPrice: min,
      maxPrice: max,
    };
  }, [prices]);

  return (
    <div className="flex flex-col gap-1.5">
      <svg
        viewBox={`0 -6 ${SPARK_WIDTH} ${SPARK_HEIGHT + 12}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={ariaLabel}
        className="h-24 w-full overflow-visible"
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--warm-500)" stopOpacity={0.28} />
            <stop offset="100%" stopColor="var(--warm-500)" stopOpacity={0.02} />
          </linearGradient>
        </defs>

        <line
          x1={0}
          x2={SPARK_WIDTH}
          y1={SPARK_HEIGHT}
          y2={SPARK_HEIGHT}
          stroke="var(--warm-100)"
          strokeOpacity={0.16}
          strokeWidth={1}
          vectorEffect="non-scaling-stroke"
        />

        {paths.fill ? <path d={paths.fill} fill={`url(#${gradId})`} stroke="none" /> : null}
        {paths.stroke ? (
          <>
            <path
              d={paths.stroke}
              fill="none"
              stroke="var(--warm-500)"
              strokeOpacity={0.22}
              strokeWidth={5}
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
            <path
              d={paths.stroke}
              fill="none"
              stroke="var(--warm-400)"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          </>
        ) : null}

        {tip ? (
          <>
            <circle cx={tip.x} cy={tip.y} r={6} fill="var(--warm-500)" fillOpacity={0.28} />
            <circle cx={tip.x} cy={tip.y} r={3} fill="#fff7ea" />
          </>
        ) : null}
      </svg>

      {prices.length > 1 ? (
        <div className="flex items-center justify-between text-xs tabular-nums text-warm-100/40">
          <span>min {minPrice.toFixed(3)}</span>
          <span>max {maxPrice.toFixed(3)}</span>
        </div>
      ) : null}
    </div>
  );
});

/**
 * Refuels & Fuel Prices view inside Trip Computer.
 *
 * Lets the driver confirm detected refuels with a touch-first `Stepper` (zero keyboard),
 * log manual refuels, and track fuel price evolution against the calibrated 50 L Grand Modus tank.
 */
export function RefuelsPanel({
  events,
  prices,
  currency,
  onConfirmRefuel,
  onAddManualRefuel,
}: RefuelsPanelProps) {
  const { t } = useI18n();
  const scrollRef = useDragToScroll<HTMLDivElement>();
  const latestPrice = prices.length > 0 ? prices[prices.length - 1] : null;
  const previousPrice = prices.length > 1 ? prices[prices.length - 2] : null;
  const defaultPrice = latestPrice?.pricePerLiter ?? 1.8;

  const [editor, setEditor] = useState<EditorState>({ kind: "none" });
  const [saving, setSaving] = useState(false);

  const sortedEvents = useMemo(
    () =>
      [...events].sort((a, b) => {
        if (a.confirmed !== b.confirmed) return a.confirmed ? 1 : -1;
        return b.timestamp - a.timestamp;
      }),
    [events],
  );

  const stepperLabels = {
    less: t("car.maintenance.editor.less"),
    more: t("car.maintenance.editor.more"),
  };

  const openConfirm = (event: FuelEventRecord) => {
    setEditor({ kind: "confirm", event, price: Math.round(defaultPrice * 100) / 100 });
  };

  const openManual = () => {
    setEditor({ kind: "manual", liters: 35, price: Math.round(defaultPrice * 100) / 100 });
  };

  const submitEditor = async () => {
    if (editor.kind === "none" || saving) return;
    setSaving(true);
    try {
      const ok =
        editor.kind === "confirm"
          ? await onConfirmRefuel(editor.event.id, editor.price)
          : await onAddManualRefuel(editor.liters, editor.price);
      if (ok) setEditor({ kind: "none" });
    } finally {
      setSaving(false);
    }
  };

  const priceDelta =
    latestPrice && previousPrice
      ? latestPrice.pricePerLiter - previousPrice.pricePerLiter
      : null;

  return (
    <div className="flex h-full min-h-0 gap-7" data-testid="trip-refuels-panel">
      {/* Left column: detected & manual refuel events */}
      <div className="flex min-h-0 w-[55%] shrink-0 flex-col">
        <div className="flex h-9 shrink-0 items-center justify-between border-b border-warm-200/10 pb-2.5">
          <SectionLabel>{t("trip.computer.refuels.listTitle")}</SectionLabel>
          <span className="text-xs tabular-nums text-warm-100/45">
            {t("trip.computer.refuels.count", { count: events.length })}
          </span>
        </div>

        {sortedEvents.length === 0 ? (
          <div className="flex min-h-0 flex-1 flex-col justify-center gap-2">
            <p className="text-2xl tracking-wide text-warm-100/75">
              {t("trip.computer.refuels.emptyTitle")}
            </p>
            <p className="text-base text-warm-100/45">{t("trip.computer.refuels.emptyBody")}</p>
          </div>
        ) : (
          <div ref={scrollRef} className={SCROLL_LIST}>
            {sortedEvents.map((event) => {
              const isEditing = editor.kind === "confirm" && editor.event.id === event.id;
              return (
                <div
                  key={event.id}
                  className={cn(
                    "flex items-center justify-between gap-4 border-b border-warm-200/8 px-2 py-3.5 transition-colors",
                    isEditing && "rounded-lg bg-warm-500/10",
                  )}
                >
                  <div className="flex min-w-0 flex-col gap-1">
                    <div className="flex items-center gap-2.5">
                      <span className="text-xl font-light tabular-nums text-warm-50">
                        +{formatLiters(event.litersAdded)}
                      </span>
                      <StatusPill
                        label={
                          event.confirmed
                            ? t(`trip.computer.refuels.source.${event.source}`)
                            : t("trip.computer.refuels.pendingBadge")
                        }
                        toneClassName={
                          event.confirmed
                            ? "border-warm-100/15 bg-warm-100/5 text-warm-100/60"
                            : "border-warm-500/45 bg-warm-500/15 text-warm-300"
                        }
                      />
                    </div>
                    <div className="flex items-center gap-2 text-xs tabular-nums text-warm-100/45">
                      <span>{formatDateTime(event.timestamp)}</span>
                      {event.levelBeforeL !== null && event.levelAfterL !== null ? (
                        <>
                          <span>·</span>
                          <span>
                            {Math.round(event.levelBeforeL)} → {Math.round(event.levelAfterL)} l
                          </span>
                        </>
                      ) : null}
                    </div>
                  </div>

                  {!event.confirmed ? (
                    <button
                      type="button"
                      onClick={() => openConfirm(event)}
                      className={cn(
                        "flex h-10 shrink-0 items-center gap-1.5 rounded-full border border-warm-500/50 bg-warm-500/15 px-4 text-sm font-medium text-warm-200 transition-colors",
                        "hover:bg-warm-500/25 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80",
                      )}
                    >
                      <Fuel className="h-4 w-4" strokeWidth={1.8} />
                      <span>{t("trip.computer.refuels.setPrice")}</span>
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}

        <footer className="flex h-12 shrink-0 items-center border-t border-warm-200/10 pt-2">
          <button
            type="button"
            onClick={openManual}
            className="flex h-10 items-center gap-2 rounded-full px-3 text-base text-warm-400 transition-colors hover:bg-warm-500/10 hover:text-warm-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80"
          >
            <Plus className="h-5 w-5" strokeWidth={2} />
            <span>{t("trip.computer.refuels.addManual")}</span>
          </button>
        </footer>
      </div>

      {/* Right column: either touch Stepper editor OR Fuel Price History & full-tank estimate */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col justify-between border-l border-warm-200/10 pl-7">
        {editor.kind !== "none" ? (
          <div className="flex h-full flex-col justify-between gap-3">
            <div className="flex items-center justify-between">
              <SectionLabel>
                {editor.kind === "confirm"
                  ? t("trip.computer.refuels.confirmTitle")
                  : t("trip.computer.refuels.manualTitle")}
              </SectionLabel>
              <button
                type="button"
                aria-label={t("phone.app.close")}
                onClick={() => setEditor({ kind: "none" })}
                className="flex h-9 w-9 items-center justify-center rounded-full text-warm-100/50 hover:text-warm-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80"
              >
                <X className="h-5 w-5" strokeWidth={2} />
              </button>
            </div>

            <div className="flex flex-col gap-4">
              {editor.kind === "manual" ? (
                <div className="flex items-center justify-between gap-4">
                  <SectionLabel>{t("trip.computer.refuels.litersLabel")}</SectionLabel>
                  <Stepper
                    value={`${editor.liters.toFixed(0)} l`}
                    width="w-24"
                    labels={stepperLabels}
                    onStep={(steps) =>
                      setEditor((current) =>
                        current.kind === "manual"
                          ? { ...current, liters: stepFuelLiters(current.liters, steps) }
                          : current,
                      )
                    }
                  />
                </div>
              ) : (
                <div className="flex items-baseline justify-between">
                  <SectionLabel>{t("trip.computer.refuels.detectedLiters")}</SectionLabel>
                  <span className="text-2xl font-light tabular-nums text-warm-50">
                    +{formatLiters(editor.event.litersAdded)}
                  </span>
                </div>
              )}

              <div className="flex items-center justify-between gap-4">
                <SectionLabel>{t("trip.computer.refuels.priceLabel")}</SectionLabel>
                <Stepper
                  value={formatPricePerLiter(editor.price, currency)}
                  width="w-36"
                  labels={stepperLabels}
                  onStep={(steps) =>
                    setEditor((current) =>
                      current.kind === "none"
                        ? current
                        : { ...current, price: stepFuelPrice(current.price, steps) },
                    )
                  }
                />
              </div>

              <div className="flex items-center gap-2">
                {QUICK_PRICES.map((presetPrice) => (
                  <button
                    key={presetPrice}
                    type="button"
                    onClick={() =>
                      setEditor((current) =>
                        current.kind === "none" ? current : { ...current, price: presetPrice },
                      )
                    }
                    className={cn(
                      "flex-1 rounded-full border py-1.5 text-xs tabular-nums transition-colors",
                      Math.abs(editor.price - presetPrice) < 0.005
                        ? "border-warm-500/60 bg-warm-500/20 text-warm-200"
                        : "border-warm-200/12 text-warm-100/55 hover:border-warm-200/25 hover:text-warm-50",
                    )}
                  >
                    {presetPrice.toFixed(2)}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between gap-4 border-t border-warm-200/10 pt-3">
              <div className="flex flex-col">
                <SectionLabel>{t("trip.computer.refuels.estimatedTotal")}</SectionLabel>
                <span className="text-2xl font-light tabular-nums text-warm-300">
                  {formatMoney(
                    (editor.kind === "confirm" ? editor.event.litersAdded : editor.liters) *
                      editor.price,
                    currency,
                  )}
                </span>
              </div>

              <button
                type="button"
                disabled={saving}
                onClick={() => void submitEditor()}
                className={cn(
                  "flex h-11 items-center gap-2 rounded-full bg-warm-500 px-6 text-base font-medium text-warm-950 transition-colors",
                  "hover:bg-warm-400 active:scale-[0.98] disabled:opacity-50",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-300",
                )}
              >
                <Check className="h-5 w-5" strokeWidth={2.2} />
                <span>{t("trip.computer.refuels.save")}</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="flex h-full flex-col justify-between gap-4">
            <div className="flex flex-col gap-1.5">
              <SectionLabel>{t("trip.computer.refuels.latestPrice")}</SectionLabel>
              <div className="flex items-baseline gap-3">
                <span className="text-5xl font-light leading-none tabular-nums tracking-tight text-warm-50">
                  {latestPrice ? latestPrice.pricePerLiter.toFixed(3) : "--"}
                </span>
                <span className="text-lg text-warm-100/45">{currency}/L</span>
                {priceDelta !== null && Math.abs(priceDelta) >= 0.001 ? (
                  <span
                    className={cn(
                      "text-sm tabular-nums",
                      priceDelta < 0 ? "text-emerald-400" : "text-amber-400",
                    )}
                  >
                    {priceDelta > 0 ? "+" : ""}
                    {priceDelta.toFixed(3)}
                  </span>
                ) : null}
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <SectionLabel>{t("trip.computer.refuels.priceTrend")}</SectionLabel>
              {prices.length > 0 ? (
                <FuelPriceSparkline
                  prices={prices}
                  ariaLabel={t("trip.computer.refuels.priceTrend")}
                />
              ) : (
                <p className="py-6 text-sm text-warm-100/40">
                  {t("trip.computer.refuels.noPrices")}
                </p>
              )}
            </div>

            <div className="grid grid-cols-2 gap-4 border-t border-warm-200/10 pt-3">
              <div className="flex flex-col gap-0.5">
                <SectionLabel>
                  {t("trip.computer.refuels.fullTank", { liters: DEFAULT_TANK_LITERS })}
                </SectionLabel>
                <span className="text-xl font-light tabular-nums text-warm-50">
                  {latestPrice
                    ? formatMoney(latestPrice.pricePerLiter * DEFAULT_TANK_LITERS, currency)
                    : "--"}
                </span>
              </div>
              <div className="flex flex-col gap-0.5">
                <SectionLabel>{t("trip.computer.refuels.avgPrice")}</SectionLabel>
                <span className="text-xl font-light tabular-nums text-warm-100/80">
                  {prices.length > 0
                    ? formatPricePerLiter(
                        prices.reduce((sum, p) => sum + p.pricePerLiter, 0) / prices.length,
                        currency,
                      )
                    : "--"}
                </span>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
