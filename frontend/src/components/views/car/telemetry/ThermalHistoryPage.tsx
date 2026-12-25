import { useId, useMemo } from "react";
import { motion, useReducedMotion } from "framer-motion";

import { useSmoothedValues } from "@/hooks/useSmoothedValues";
import { useTelemetryHistory } from "@/hooks/useTelemetryHistory";
import { useI18n, type TranslationKey } from "@/i18n";
import {
  batteryStatus,
  buildSparklinePaths,
  COOLANT_PROGRESS_MAX_C,
  COOLANT_PROGRESS_MIN_C,
  coolantProgress,
  coolantStatus,
  HISTORY_CAPACITY,
  intakeStatus,
  latestSparklinePoint,
  sparklineY,
  type BatteryStatus,
  type CoolantStatus,
  type IntakeStatus,
} from "@/lib/car/telemetry-history";
import { NO_READING, type VehicleState } from "@/lib/car/vehicle";
import { cn } from "@/lib/utils";

const CHART_WIDTH = 220;
const CHART_HEIGHT = 110;
const COOLANT_REF_C = 90;
const COOLANT_REF_PCT =
  ((COOLANT_REF_C - COOLANT_PROGRESS_MIN_C) / (COOLANT_PROGRESS_MAX_C - COOLANT_PROGRESS_MIN_C)) * 100;

const COOLANT_LABEL: Record<CoolantStatus, TranslationKey> = {
  unknown: "car.telemetry.thermal.coolant.unknown",
  cold: "car.telemetry.thermal.coolant.cold",
  optimal: "car.telemetry.thermal.coolant.optimal",
  hot: "car.telemetry.thermal.coolant.hot",
};

const INTAKE_LABEL: Record<IntakeStatus, TranslationKey> = {
  unknown: "car.telemetry.thermal.intake.unknown",
  normal: "car.telemetry.thermal.intake.normal",
  warm: "car.telemetry.thermal.intake.warm",
};

const BATTERY_LABEL: Record<BatteryStatus, TranslationKey> = {
  unknown: "car.telemetry.thermal.battery.unknown",
  low: "car.telemetry.thermal.battery.low",
  ok: "car.telemetry.thermal.battery.ok",
  high: "car.telemetry.thermal.battery.high",
  charging: "car.telemetry.thermal.battery.charging",
  alternatorLow: "car.telemetry.thermal.battery.alternatorLow",
  overvoltage: "car.telemetry.thermal.battery.overvoltage",
};

const COOLANT_PILL_TONE: Record<CoolantStatus, string> = {
  unknown: "border-warm-100/15 bg-warm-100/5 text-warm-100/45",
  cold: "border-sky-300/30 bg-sky-300/10 text-sky-300/80",
  optimal: "border-warm-500/35 bg-warm-500/12 text-warm-500",
  hot: "border-red-400/40 bg-red-400/12 text-red-400",
};

const COOLANT_BAR_TONE: Record<CoolantStatus, string> = {
  unknown: "bg-warm-100/20",
  cold: "bg-sky-300/80",
  optimal: "bg-warm-500",
  hot: "bg-red-400",
};

const INTAKE_PILL_TONE: Record<IntakeStatus, string> = {
  unknown: "border-warm-100/15 bg-warm-100/5 text-warm-100/45",
  normal: "border-warm-500/35 bg-warm-500/12 text-warm-500",
  warm: "border-amber-400/40 bg-amber-400/12 text-amber-300",
};

const BATTERY_PILL_TONE: Record<BatteryStatus, string> = {
  unknown: "border-warm-100/15 bg-warm-100/5 text-warm-100/45",
  low: "border-red-400/40 bg-red-400/12 text-red-400",
  ok: "border-warm-100/20 bg-warm-100/8 text-warm-100/75",
  high: "border-warm-500/35 bg-warm-500/12 text-warm-500",
  charging: "border-warm-500/35 bg-warm-500/12 text-warm-500",
  alternatorLow: "border-red-400/40 bg-red-400/12 text-red-400",
  overvoltage: "border-red-400/40 bg-red-400/12 text-red-400",
};

const formatReading = (value: number | null, decimals = 0): string =>
  value === null ? NO_READING : value.toFixed(decimals);

interface SparklineCardProps {
  label: string;
  readout: string;
  unit: string;
  missing?: boolean;
  windowLabel?: string;
  values: readonly (number | null)[];
  min: number;
  max: number;
  referenceValue?: number;
  reducedMotion: boolean;
  revealDelay?: number;
}

const CHART_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];
const SPARK_GLOW = { filter: "drop-shadow(0 0 4px rgba(218, 140, 5, 0.45))" };
const REVEAL_INITIAL = { width: 0 };
const REVEAL_TARGET = { width: CHART_WIDTH };
const BEACON_PING_STYLE = { animationDuration: "2.6s" };

function SparklineCard({
  label,
  readout,
  unit,
  missing = false,
  windowLabel,
  values,
  min,
  max,
  referenceValue,
  reducedMotion,
  revealDelay = 0,
}: SparklineCardProps) {
  const uid = useId();
  const gradientId = `${uid}-grad`;
  const fadeMaskId = `${uid}-fade`;
  const fadeGradId = `${uid}-fade-grad`;
  const revealClipId = `${uid}-reveal`;

  const paths = useMemo(
    () =>
      buildSparklinePaths(values, {
        width: CHART_WIDTH,
        height: CHART_HEIGHT,
        min,
        max,
        capacity: HISTORY_CAPACITY,
      }),
    [values, min, max],
  );
  const tip = useMemo(
    () =>
      latestSparklinePoint(values, {
        width: CHART_WIDTH,
        height: CHART_HEIGHT,
        min,
        max,
        capacity: HISTORY_CAPACITY,
      }),
    [values, min, max],
  );
  const refY =
    referenceValue !== undefined ? sparklineY(referenceValue, CHART_HEIGHT, min, max) : null;

  return (
    <div className="flex min-h-0 min-w-0 flex-col gap-2">
      <div className="flex shrink-0 items-baseline justify-between gap-2">
        <span className="truncate text-xs uppercase tracking-[0.18em] text-warm-100/50">
          {label}
        </span>
        {windowLabel && (
          <span className="shrink-0 text-xs tabular-nums tracking-wider text-warm-100/40">
            {windowLabel}
          </span>
        )}
      </div>

      <div className="flex shrink-0 items-baseline gap-1.5 whitespace-nowrap">
        <span
          className={cn(
            "text-2xl font-light tabular-nums tracking-tight",
            missing ? "text-warm-100/30" : "text-warm-50",
          )}
        >
          {readout}
        </span>
        <span className="text-sm text-warm-100/50">{unit}</span>
      </div>

      <div className="relative min-h-0 flex-1">
        <svg
          aria-hidden="true"
          viewBox={`0 -6 ${CHART_WIDTH} ${CHART_HEIGHT + 12}`}
          preserveAspectRatio="none"
          className="h-full w-full overflow-visible"
        >
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--warm-500)" stopOpacity={0.3} />
              <stop offset="100%" stopColor="var(--warm-500)" stopOpacity={0.02} />
            </linearGradient>
            {/* Soft left-edge dissolve so old 60 s history fades out gracefully */}
            <linearGradient id={fadeGradId} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#000000" />
              <stop offset="14%" stopColor="#ffffff" />
              <stop offset="100%" stopColor="#ffffff" />
            </linearGradient>
            <mask id={fadeMaskId}>
              <rect x={0} y={-8} width={CHART_WIDTH} height={CHART_HEIGHT + 16} fill={`url(#${fadeGradId})`} />
            </mask>
            <clipPath id={revealClipId}>
              <motion.rect
                x={0}
                y={-8}
                height={CHART_HEIGHT + 16}
                initial={reducedMotion ? REVEAL_TARGET : REVEAL_INITIAL}
                animate={REVEAL_TARGET}
                transition={{ duration: reducedMotion ? 0 : 0.48, delay: reducedMotion ? 0 : revealDelay, ease: CHART_EASE }}
              />
            </clipPath>
          </defs>

          {refY !== null && (
            <line
              x1={0}
              y1={refY}
              x2={CHART_WIDTH}
              y2={refY}
              stroke="var(--warm-200)"
              strokeOpacity={0.28}
              strokeWidth={1}
              strokeDasharray="4 4"
              vectorEffect="non-scaling-stroke"
            />
          )}

          {/* Subtle gliding live-level guide line following the latest sample */}
          {tip && (
            <line
              x1={0}
              y1={0}
              x2={CHART_WIDTH}
              y2={0}
              stroke="var(--warm-500)"
              strokeOpacity={0.22}
              strokeWidth={1}
              strokeDasharray="2 4"
              vectorEffect="non-scaling-stroke"
              style={{
                transform: `translateY(${tip.y}px)`,
                transition: reducedMotion ? "none" : "transform 280ms cubic-bezier(0.22, 1, 0.36, 1)",
              }}
            />
          )}

          <line
            x1={0}
            y1={CHART_HEIGHT}
            x2={CHART_WIDTH}
            y2={CHART_HEIGHT}
            stroke="var(--warm-100)"
            strokeOpacity={0.18}
            strokeWidth={1}
            vectorEffect="non-scaling-stroke"
          />

          <g clipPath={`url(#${revealClipId})`} mask={`url(#${fadeMaskId})`}>
            {paths.fill && <path d={paths.fill} fill={`url(#${gradientId})`} stroke="none" />}

            {paths.stroke && (
              <path
                d={paths.stroke}
                fill="none"
                stroke="var(--warm-500)"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
                style={SPARK_GLOW}
              />
            )}
          </g>
        </svg>

        {/* Live beacon dot: pure CSS ping ring runs on compositor, never resets on React re-renders */}
        {tip && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2"
            style={{
              left: `${(tip.x / CHART_WIDTH) * 100}%`,
              top: `${((tip.y + 6) / (CHART_HEIGHT + 12)) * 100}%`,
              transition: reducedMotion
                ? "none"
                : "top 280ms cubic-bezier(0.22, 1, 0.36, 1), left 280ms cubic-bezier(0.22, 1, 0.36, 1)",
            }}
          >
            {!reducedMotion && (
              <span
                className="absolute inset-0 animate-ping rounded-full border border-warm-400/50 opacity-50"
                style={BEACON_PING_STYLE}
              />
            )}
            <span className="relative block h-2 w-2 rounded-full bg-warm-50 shadow-[0_0_6px_#fff7ea,0_0_12px_rgba(244,158,10,0.85)]" />
          </div>
        )}

        {referenceValue !== undefined && refY !== null && (
          <span
            aria-hidden="true"
            style={{ top: `${((refY + 6) / (CHART_HEIGHT + 12)) * 100}%` }}
            className="pointer-events-none absolute right-0 -translate-y-full pb-0.5 text-[10px] tabular-nums text-warm-100/35"
          >
            {referenceValue}°
          </span>
        )}
      </div>
    </div>
  );
}

/**
 * Car → Telemetry Page 3: Thermal & Engine Health summary above three 60-second live sparklines.
 * Subscribes to the 1 Hz ring buffer via `useTelemetryHistory()` so only this page re-renders when
 * new samples arrive.
 */
export function ThermalHistoryPage({ vehicle }: { vehicle: VehicleState }) {
  const { t } = useI18n();
  const reducedMotion = Boolean(useReducedMotion());
  const history = useTelemetryHistory();

  const coolant = coolantStatus(vehicle.coolantTempC);
  const coolantPct = Math.round(coolantProgress(vehicle.coolantTempC) * 100);
  const intake = intakeStatus(vehicle.intakeTempC);
  const battery = batteryStatus(vehicle.batteryVolts, vehicle.rpm, vehicle.engineRunning);

  const [smoothRpm, smoothFuel, smoothLoad, smoothCoolant] = useSmoothedValues(
    [
      vehicle.rpm,
      vehicle.fuelRateLph ?? 0,
      vehicle.engineLoadPct ?? 0,
      vehicle.coolantTempC ?? 0,
    ],
    { tauMs: 140, epsilon: 0.05, instant: reducedMotion },
  );

  const rpmSeries = useMemo(() => history.map((s) => s.rpm), [history]);
  const fuelSeries = useMemo(() => history.map((s) => s.fuelRateLph), [history]);
  const loadSeries = useMemo(() => history.map((s) => s.engineLoadPct), [history]);
  const coolantSeries = useMemo(() => history.map((s) => s.coolantTempC), [history]);

  const showFuelRate = vehicle.fuelRateLph !== null || fuelSeries.some((v) => v !== null);

  const coolantReadout = formatReading(vehicle.coolantTempC !== null ? smoothCoolant : null);
  const intakeReadout = formatReading(vehicle.intakeTempC);
  const batteryReadout = formatReading(vehicle.batteryVolts, 1);
  const rpmReadout = formatReading(smoothRpm);
  const fuelRateReadout = formatReading(vehicle.fuelRateLph !== null ? smoothFuel : null, 1);
  const loadReadout = formatReading(vehicle.engineLoadPct !== null ? smoothLoad : null);

  const batteryAlert =
    battery === "low" || battery === "alternatorLow" || battery === "overvoltage";

  return (
    <div className="flex h-full flex-col justify-between gap-5 py-1">
      {/* Top row: 3-column Thermal & Engine Health */}
      <dl className="grid shrink-0 grid-cols-3 gap-5">
        {/* Coolant */}
        <div className="flex min-w-0 flex-col gap-1.5">
          <dt className="truncate text-sm uppercase tracking-[0.2em] text-warm-100/50">
            {t("car.telemetry.coolantTemp")}
          </dt>
          <dd className="flex items-baseline gap-1.5 whitespace-nowrap">
            <span
              className={cn(
                "text-4xl font-light tabular-nums tracking-tight",
                coolant === "unknown"
                  ? "text-warm-100/30"
                  : coolant === "hot"
                    ? "text-red-400"
                    : coolant === "cold"
                      ? "text-sky-300/80"
                      : "text-warm-50",
              )}
            >
              {coolantReadout}
            </span>
            <span className="text-lg text-warm-100/50">°C</span>
          </dd>
          <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-warm-100/10">
            <div
              style={{ width: `${coolantPct}%` }}
              className={cn(
                "h-full rounded-full transition-[width] duration-300",
                COOLANT_BAR_TONE[coolant],
              )}
            />
            <span
              aria-hidden="true"
              style={{ left: `${COOLANT_REF_PCT}%` }}
              className="absolute inset-y-0 w-px bg-warm-100/35"
            />
          </div>
          <div className="pt-0.5">
            <span
              className={cn(
                "inline-flex max-w-full items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-medium tracking-wide",
                COOLANT_PILL_TONE[coolant],
              )}
            >
              <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" />
              <span className="truncate">{t(COOLANT_LABEL[coolant])}</span>
            </span>
          </div>
        </div>

        {/* Intake air */}
        <div className="flex min-w-0 flex-col gap-1.5">
          <dt className="truncate text-sm uppercase tracking-[0.2em] text-warm-100/50">
            {t("car.telemetry.intakeTemp")}
          </dt>
          <dd className="flex items-baseline gap-1.5 whitespace-nowrap">
            <span
              className={cn(
                "text-4xl font-light tabular-nums tracking-tight",
                intake === "unknown" ? "text-warm-100/30" : "text-warm-50",
              )}
            >
              {intakeReadout}
            </span>
            <span className="text-lg text-warm-100/50">°C</span>
          </dd>
          <div className="mt-auto pt-0.5">
            <span
              className={cn(
                "inline-flex max-w-full items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-medium tracking-wide",
                INTAKE_PILL_TONE[intake],
              )}
            >
              <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" />
              <span className="truncate">{t(INTAKE_LABEL[intake])}</span>
            </span>
          </div>
        </div>

        {/* Battery / Alternator */}
        <div className="flex min-w-0 flex-col gap-1.5">
          <dt className="truncate text-sm uppercase tracking-[0.2em] text-warm-100/50">
            {t("car.telemetry.battery")}
          </dt>
          <dd className="flex items-baseline gap-1.5 whitespace-nowrap">
            <span
              className={cn(
                "text-4xl font-light tabular-nums tracking-tight",
                battery === "unknown"
                  ? "text-warm-100/30"
                  : batteryAlert
                    ? "text-red-400"
                    : "text-warm-50",
              )}
            >
              {batteryReadout}
            </span>
            <span className="text-lg text-warm-100/50">V</span>
          </dd>
          <div className="mt-auto pt-0.5">
            <span
              className={cn(
                "inline-flex max-w-full items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-medium tracking-wide",
                BATTERY_PILL_TONE[battery],
              )}
            >
              <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" />
              <span className="truncate">{t(BATTERY_LABEL[battery])}</span>
            </span>
          </div>
        </div>
      </dl>

      {/* Bottom row: 3 Live 60s Sparklines */}
      <div className="grid min-h-0 flex-1 grid-cols-3 gap-5 border-t border-warm-100/10 pt-3.5">
        <SparklineCard
          label={t("car.telemetry.rpm")}
          readout={rpmReadout}
          unit="rpm"
          windowLabel={t("car.telemetry.thermal.window")}
          values={rpmSeries}
          min={0}
          max={5000}
          reducedMotion={reducedMotion}
          revealDelay={0}
        />
        {showFuelRate ? (
          <SparklineCard
            label={t("car.telemetry.fuelRate")}
            readout={fuelRateReadout}
            unit="L/h"
            missing={vehicle.fuelRateLph === null}
            values={fuelSeries}
            min={0}
            max={18}
            reducedMotion={reducedMotion}
            revealDelay={0.07}
          />
        ) : (
          <SparklineCard
            label={t("car.telemetry.engineLoad")}
            readout={loadReadout}
            unit="%"
            missing={vehicle.engineLoadPct === null}
            values={loadSeries}
            min={0}
            max={100}
            reducedMotion={reducedMotion}
            revealDelay={0.07}
          />
        )}
        <SparklineCard
          label={t("car.telemetry.coolantTemp")}
          readout={coolantReadout}
          unit="°C"
          missing={vehicle.coolantTempC === null}
          values={coolantSeries}
          min={40}
          max={115}
          referenceValue={COOLANT_REF_C}
          reducedMotion={reducedMotion}
          revealDelay={0.14}
        />
      </div>
    </div>
  );
}
