import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useReducedMotion } from "framer-motion";

import { useSmoothedValues } from "@/hooks/useSmoothedValues";
import { useI18n } from "@/i18n";
import {
  arcPath,
  EMPTY_SPORT_PEAKS,
  formatSportValue,
  GAUGE_END_DEG,
  GAUGE_START_DEG,
  gaugeAngle,
  gaugeTicks,
  nextSportPeaks,
  polarPoint,
  SPORT_GAUGES,
  sportOutput,
  stableRoundedValue,
  tickLabelEmphasis,
  type GaugeSpec,
  type SportPeaks,
} from "@/lib/car/sport";
import type { VehicleState } from "@/lib/car/vehicle";
import { cn } from "@/lib/utils";

export interface SportDisplaysPageProps {
  vehicle: VehicleState;
}

interface SportGaugeProps {
  label: string;
  peakLabel: string;
  spec: GaugeSpec;
  value: number | null;
  peak: number | null;
  available: boolean;
}

const DIAL_SIZE = 320;
const DIAL_CX = 160;
const DIAL_CY = 160;
const OUTER_HAIRLINE_R = 146;
const TRACK_R = 135;
const TICK_OUTER_R = 125;
const MAJOR_TICK_INNER_R = 112;
const MINOR_TICK_INNER_R = 118;
const LABEL_R = 91;
const HUB_R = 57;

const AMBER_GLOW = { filter: "drop-shadow(0 0 7px rgba(218, 140, 5, 0.5))" };
const LABEL_GLOW = {
  filter: "drop-shadow(0 0 7px rgba(250, 171, 35, 0.95)) drop-shadow(0 0 14px rgba(218, 140, 5, 0.6))",
};
const RED_GLOW = {
  filter: "drop-shadow(0 0 7px rgba(248, 113, 113, 0.9)) drop-shadow(0 0 14px rgba(239, 68, 68, 0.55))",
};

function SportGauge({
  label,
  peakLabel,
  spec,
  value,
  peak,
  available,
}: SportGaugeProps) {
  const uid = useId();
  const dialPlateId = `${uid}-plate`;
  const hubPlateId = `${uid}-hub`;
  const needleGradId = `${uid}-needle`;

  const ticks = useMemo(() => gaugeTicks(spec), [spec]);
  const ratedAngle = gaugeAngle(spec.rated, spec.max);
  const activeValue = available && value !== null ? value : 0;
  const valueAngle = gaugeAngle(activeValue, spec.max);
  const overRated = available && value !== null && value > spec.rated;

  const outerHairline = useMemo(
    () => arcPath(DIAL_CX, DIAL_CY, OUTER_HAIRLINE_R, GAUGE_START_DEG, GAUGE_END_DEG),
    [],
  );
  const baseTrack = useMemo(
    () => arcPath(DIAL_CX, DIAL_CY, TRACK_R, GAUGE_START_DEG, ratedAngle),
    [ratedAngle],
  );
  const redTrack = useMemo(
    () => arcPath(DIAL_CX, DIAL_CY, TRACK_R, ratedAngle, GAUGE_END_DEG),
    [ratedAngle],
  );

  const amberArcEnd = Math.min(valueAngle, ratedAngle);
  const amberActiveArc = available && activeValue > 0
    ? arcPath(DIAL_CX, DIAL_CY, TRACK_R, GAUGE_START_DEG, amberArcEnd)
    : "";
  const redActiveArc = overRated
    ? arcPath(DIAL_CX, DIAL_CY, TRACK_R, ratedAngle, valueAngle)
    : "";

  const ratedMarkInner = polarPoint(DIAL_CX, DIAL_CY, TRACK_R - 6, ratedAngle);
  const ratedMarkOuter = polarPoint(DIAL_CX, DIAL_CY, TRACK_R + 6, ratedAngle);

  const hasPeak = peak !== null && peak > 0;
  const peakAngle = hasPeak ? gaugeAngle(peak, spec.max) : GAUGE_START_DEG;
  const peakOverRated = hasPeak && peak > spec.rated;
  const peakInner = hasPeak ? polarPoint(DIAL_CX, DIAL_CY, TRACK_R - 5, peakAngle) : null;
  const peakOuter = hasPeak ? polarPoint(DIAL_CX, DIAL_CY, TRACK_R + 7, peakAngle) : null;
  const peakDot = hasPeak ? polarPoint(DIAL_CX, DIAL_CY, OUTER_HAIRLINE_R + 1, peakAngle) : null;

  const stableIntRef = useRef<number | null>(null);
  const stabilizedInt = stableRoundedValue(stableIntRef.current, available ? value : null);
  stableIntRef.current = stabilizedInt;
  const displayValue = formatSportValue(stabilizedInt);
  const displayPeak = formatSportValue(peak);

  return (
    <div className="flex h-full min-h-0 min-w-0 items-center justify-center">
      <div className="relative aspect-square h-full max-h-[304px] max-w-[304px]">
        <svg
          viewBox={`0 0 ${DIAL_SIZE} ${DIAL_SIZE}`}
          className="h-full w-full overflow-visible"
          role="img"
          aria-label={`${label}: ${displayValue} ${spec.unit}`}
        >
          <defs>
            <radialGradient id={dialPlateId} cx="50%" cy="48%" r="54%">
              <stop offset="0%" stopColor="rgba(68, 44, 2, 0.24)" />
              <stop offset="72%" stopColor="rgba(22, 14, 2, 0.44)" />
              <stop offset="100%" stopColor="rgba(12, 8, 1, 0.05)" />
            </radialGradient>
            <radialGradient id={hubPlateId} cx="50%" cy="42%" r="60%">
              <stop offset="0%" stopColor="rgba(40, 26, 4, 0.88)" />
              <stop offset="100%" stopColor="rgba(14, 9, 2, 0.82)" />
            </radialGradient>
            <linearGradient id={needleGradId} x1="0" y1="0" x2="0" y2="-130" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor={overRated ? "rgba(248, 113, 113, 0.25)" : "rgba(218, 140, 5, 0.25)"} />
              <stop offset="55%" stopColor={overRated ? "#f87171" : "#f49e0a"} />
              <stop offset="100%" stopColor={overRated ? "#fecaca" : "#fff7ea"} />
            </linearGradient>
          </defs>

          {/* Subtle translucent dial face */}
          <circle cx={DIAL_CX} cy={DIAL_CY} r={TICK_OUTER_R + 6} fill={`url(#${dialPlateId})`} />

          {/* Outer precision hairline */}
          <path
            d={outerHairline}
            fill="none"
            stroke="rgba(253, 234, 200, 0.1)"
            strokeWidth={1}
            strokeLinecap="round"
          />

          {/* Background track (normal + rated-to-max zone) */}
          <path
            d={baseTrack}
            fill="none"
            stroke="rgba(253, 234, 200, 0.12)"
            strokeWidth={7}
            strokeLinecap="butt"
          />
          <path
            d={redTrack}
            fill="none"
            stroke="rgba(248, 113, 113, 0.3)"
            strokeWidth={7}
            strokeLinecap="butt"
          />

          {/* Active glowing arc */}
          {amberActiveArc && (
            <path
              d={amberActiveArc}
              fill="none"
              stroke="var(--warm-500)"
              strokeWidth={7}
              strokeLinecap="butt"
              style={AMBER_GLOW}
            />
          )}
          {redActiveArc && (
            <path
              d={redActiveArc}
              fill="none"
              stroke="#f87171"
              strokeWidth={7}
              strokeLinecap="butt"
              style={RED_GLOW}
            />
          )}

          {/* Rated peak boundary notch */}
          <line
            x1={ratedMarkInner.x}
            y1={ratedMarkInner.y}
            x2={ratedMarkOuter.x}
            y2={ratedMarkOuter.y}
            stroke="rgba(248, 113, 113, 0.72)"
            strokeWidth={1.6}
            strokeLinecap="round"
          />

          {/* Major & minor tick marks + BMW F10 6WB dynamic scale labels */}
          {ticks.map((tick) => {
            const emphasis = tick.major
              ? tickLabelEmphasis(tick.value, activeValue, spec.step, available)
              : null;
            const outer = polarPoint(DIAL_CX, DIAL_CY, TICK_OUTER_R, tick.angleDeg);
            const majorInnerR = emphasis ? MAJOR_TICK_INNER_R - emphasis.focus * 2.5 : MAJOR_TICK_INNER_R;
            const inner = polarPoint(
              DIAL_CX,
              DIAL_CY,
              tick.major ? majorInnerR : MINOR_TICK_INNER_R,
              tick.angleDeg,
            );
            const passed = available && tick.value < activeValue - 1e-6;
            const focus = emphasis?.focus ?? 0;
            const stroke = tick.overRated
              ? tick.major
                ? `rgba(248, 113, 113, ${(0.55 + focus * 0.45).toFixed(2)})`
                : "rgba(248, 113, 113, 0.35)"
              : focus > 0.18
                ? `rgba(255, 250, 238, ${(0.5 + focus * 0.5).toFixed(2)})`
                : passed
                  ? tick.major ? "rgba(253, 234, 200, 0.2)" : "rgba(253, 234, 200, 0.1)"
                  : tick.major ? "rgba(253, 234, 200, 0.42)" : "rgba(253, 234, 200, 0.18)";

            const labelPos = emphasis
              ? polarPoint(DIAL_CX, DIAL_CY, LABEL_R - emphasis.focus * 3, tick.angleDeg)
              : null;
            const labelColor = tick.overRated
              ? emphasis && emphasis.focus > 0.2 ? "#ffe4e6" : "#f87171"
              : emphasis && emphasis.focus > 0.15 ? "#ffffff" : "#fdeac8";

            return (
              <g key={tick.value}>
                <line
                  x1={outer.x}
                  y1={outer.y}
                  x2={inner.x}
                  y2={inner.y}
                  stroke={stroke}
                  strokeWidth={tick.major ? 2 + focus * 1.1 : 1.15}
                  strokeLinecap="round"
                  style={focus > 0.35 ? (tick.overRated ? RED_GLOW : AMBER_GLOW) : undefined}
                />
                {labelPos && emphasis && (
                  <text
                    x={labelPos.x}
                    y={labelPos.y}
                    fill={labelColor}
                    fillOpacity={emphasis.opacity}
                    fontSize={12 * emphasis.scale}
                    fontWeight={emphasis.focus > 0.25 ? 700 : 500}
                    textAnchor="middle"
                    dominantBaseline="central"
                    style={{
                      fontVariantNumeric: "tabular-nums",
                      ...(emphasis.focus > 0.15 ? (tick.overRated ? RED_GLOW : LABEL_GLOW) : undefined),
                    }}
                  >
                    {tick.value}
                  </text>
                )}
              </g>
            );
          })}

          {/* Peak-hold marker on the ring */}
          {peakInner && peakOuter && peakDot && (
            <g style={peakOverRated ? RED_GLOW : AMBER_GLOW}>
              <line
                x1={peakInner.x}
                y1={peakInner.y}
                x2={peakOuter.x}
                y2={peakOuter.y}
                stroke={peakOverRated ? "#f87171" : "#fff7ea"}
                strokeWidth={2.2}
                strokeLinecap="round"
              />
              <circle
                cx={peakDot.x}
                cy={peakDot.y}
                r={2.2}
                fill={peakOverRated ? "#f87171" : "#faab23"}
              />
            </g>
          )}

          {/* Tapered pointer needle driven at 60 fps by the smoothed value */}
          <g transform={`translate(${DIAL_CX} ${DIAL_CY})`}>
            <g
              transform={`rotate(${valueAngle})`}
              style={{ opacity: available ? 1 : 0.35 }}
            >
              <polygon
                points="-3.4,0 -0.95,-125 0,-132 0.95,-125 3.4,0"
                fill={`url(#${needleGradId})`}
                style={available ? (overRated ? RED_GLOW : AMBER_GLOW) : undefined}
              />
            </g>
          </g>

          {/* Center medallion framing the digital readout */}
          <circle
            cx={DIAL_CX}
            cy={DIAL_CY}
            r={HUB_R}
            fill={`url(#${hubPlateId})`}
            stroke={available ? "rgba(218, 140, 5, 0.28)" : "rgba(253, 234, 200, 0.12)"}
            strokeWidth={1.2}
          />
        </svg>

        {/* Centered fixed-box digital readout + unit (calm, jitter-free for driving) */}
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="flex w-[98px] flex-col items-center justify-center text-center">
            <span
              className={cn(
                "block w-full text-center text-5xl font-light leading-none tabular-nums tracking-tight transition-colors duration-200",
                !available ? "text-warm-100/30" : overRated ? "text-red-400" : "text-warm-50",
              )}
            >
              {displayValue}
            </span>
            <span className="mt-1 text-sm font-medium tracking-[0.18em] text-warm-100/50">
              {spec.unit}
            </span>
          </div>
        </div>

        {/* Lower open notch: gauge title & session peak */}
        <div className="pointer-events-none absolute inset-x-0 bottom-3 flex flex-col items-center gap-0.5">
          <span className="text-xs uppercase tracking-[0.22em] text-warm-100/60">
            {label}
          </span>
          <span className="flex items-baseline gap-1.5 text-xs tabular-nums">
            <span className="uppercase tracking-[0.16em] text-warm-100/35">{peakLabel}</span>
            <span className={cn(hasPeak ? (peakOverRated ? "text-red-400/90" : "text-warm-300/90") : "text-warm-100/30")}>
              {displayPeak}
              {hasPeak ? ` ${spec.unit}` : ""}
            </span>
          </span>
        </div>
      </div>
    </div>
  );
}

/**
 * Page 2 of Car → Telemetry: twin 270° Sport Displays for instantaneous power (kW) and torque (Nm).
 *
 * All torque-curve math and session peak-hold state live strictly inside this component so nothing
 * is computed while the page is unmounted.
 */
export function SportDisplaysPage({ vehicle }: SportDisplaysPageProps) {
  const { t } = useI18n();
  const reducedMotion = Boolean(useReducedMotion());

  const output = useMemo(
    () =>
      sportOutput({
        rpm: vehicle.rpm,
        engineLoadPct: vehicle.engineLoadPct,
        fuelRateLph: vehicle.fuelRateLph,
        pedals: vehicle.pedals,
        engineRunning: vehicle.engineRunning,
      }),
    [vehicle.rpm, vehicle.engineLoadPct, vehicle.fuelRateLph, vehicle.pedals, vehicle.engineRunning],
  );
  const throttlePct = Number.isFinite(vehicle.pedals.throttlePct)
    ? Math.min(100, Math.max(0, vehicle.pedals.throttlePct))
    : 0;
  const brakePressed = vehicle.pedals.brake;

  const [peaks, setPeaks] = useState<SportPeaks>(EMPTY_SPORT_PEAKS);

  useEffect(() => {
    setPeaks((current) => nextSportPeaks(current, output));
  }, [output]);

  const displayedPeaks = nextSportPeaks(peaks, output);
  const [smoothKw, smoothNm, smoothThrottle, smoothPeakKw, smoothPeakNm] = useSmoothedValues(
    [
      output.available && output.powerKw !== null ? output.powerKw : 0,
      output.available && output.torqueNm !== null ? output.torqueNm : 0,
      throttlePct,
      displayedPeaks.powerKw ?? 0,
      displayedPeaks.torqueNm ?? 0,
    ],
    { tauMs: 165, epsilon: 0.04, instant: reducedMotion },
  );
  const clampedThrottle = Math.min(100, Math.max(0, smoothThrottle));
  const peakLabel = t("car.telemetry.sport.peak");

  return (
    <div className="flex h-full w-full flex-col justify-between">
      <div className="grid min-h-0 flex-1 grid-cols-2 items-center gap-6">
        <SportGauge
          label={t("car.telemetry.sport.power")}
          peakLabel={peakLabel}
          spec={SPORT_GAUGES.power}
          value={output.available ? smoothKw : null}
          peak={displayedPeaks.powerKw !== null ? smoothPeakKw : null}
          available={output.available}
        />
        <SportGauge
          label={t("car.telemetry.sport.torque")}
          peakLabel={peakLabel}
          spec={SPORT_GAUGES.torque}
          value={output.available ? smoothNm : null}
          peak={displayedPeaks.torqueNm !== null ? smoothPeakNm : null}
          available={output.available}
        />
      </div>

      <div className="flex h-[22px] shrink-0 items-center justify-center gap-5 px-2 text-[11px] leading-none">
        {!output.available && (
          <span className="uppercase tracking-[0.16em] text-warm-100/40">
            {t("car.telemetry.sport.noLoad")}
          </span>
        )}

        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2">
            <span className="uppercase tracking-[0.16em] text-warm-100/45">
              {t("car.telemetry.sport.throttle")}
            </span>
            <div
              className="h-1.5 w-24 overflow-hidden rounded-full bg-warm-100/10"
              role="progressbar"
              aria-label={t("car.telemetry.sport.throttle")}
              aria-valuenow={Math.round(throttlePct)}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <div
                className="h-full rounded-full bg-gradient-to-r from-warm-500/80 to-warm-300"
                style={{
                  width: `${clampedThrottle.toFixed(1)}%`,
                  boxShadow: clampedThrottle > 1 ? "0 0 8px rgba(244, 158, 10, 0.55)" : undefined,
                }}
              />
            </div>
            <span className="w-8 text-right tabular-nums text-warm-100/70">
              {Math.round(clampedThrottle)}%
            </span>
          </div>

          <span
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 uppercase tracking-[0.16em] transition-colors duration-100",
              brakePressed
                ? "border-red-400/60 bg-red-500/20 text-red-400 shadow-[0_0_8px_rgba(248,113,113,0.35)]"
                : "border-warm-100/12 bg-warm-950/35 text-warm-100/35",
            )}
            aria-pressed={brakePressed}
          >
            <span
              className={cn(
                "h-1.5 w-1.5 rounded-full transition-colors duration-100",
                brakePressed ? "bg-red-400" : "bg-warm-100/25",
              )}
              aria-hidden="true"
            />
            {t("car.telemetry.sport.brake")}
          </span>
        </div>
      </div>
    </div>
  );
}
