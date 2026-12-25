import { useEffect, useId, useMemo, useState } from "react";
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
const LABEL_R = 93;
const HUB_R = 57;

const AMBER_GLOW = { filter: "drop-shadow(0 0 7px rgba(218, 140, 5, 0.5))" };
const LABEL_GLOW = { filter: "drop-shadow(0 0 6px rgba(250, 171, 35, 0.72))" };
const RED_GLOW = { filter: "drop-shadow(0 0 7px rgba(248, 113, 113, 0.55))" };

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

  const displayValue = formatSportValue(available ? value : null);
  const displayPeak = formatSportValue(peak);

  return (
    <div className="flex h-full min-h-0 min-w-0 items-center justify-center">
      <div className="relative aspect-square h-full max-h-[322px] max-w-[322px]">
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
              ? tick.major ? "rgba(248, 113, 113, 0.88)" : "rgba(248, 113, 113, 0.45)"
              : focus > 0.25
                ? `rgba(255, 247, 234, ${(0.55 + focus * 0.45).toFixed(2)})`
                : passed
                  ? tick.major ? "rgba(253, 234, 200, 0.34)" : "rgba(253, 234, 200, 0.16)"
                  : tick.major ? "rgba(253, 234, 200, 0.58)" : "rgba(253, 234, 200, 0.24)";

            const labelPos = emphasis
              ? polarPoint(DIAL_CX, DIAL_CY, LABEL_R - emphasis.focus * 2, tick.angleDeg)
              : null;
            const labelColor = tick.overRated
              ? emphasis && emphasis.focus > 0.3 ? "#fecaca" : "#f87171"
              : emphasis && emphasis.focus > 0.2 ? "#fff7ea" : "#fdeac8";

            return (
              <g key={tick.value}>
                <line
                  x1={outer.x}
                  y1={outer.y}
                  x2={inner.x}
                  y2={inner.y}
                  stroke={stroke}
                  strokeWidth={tick.major ? 2 + focus * 0.7 : 1.15}
                  strokeLinecap="round"
                />
                {labelPos && emphasis && (
                  <text
                    x={labelPos.x}
                    y={labelPos.y}
                    fill={labelColor}
                    fillOpacity={emphasis.opacity}
                    fontSize={12 * emphasis.scale}
                    fontWeight={emphasis.focus > 0.35 ? 600 : 500}
                    textAnchor="middle"
                    dominantBaseline="central"
                    style={{
                      fontVariantNumeric: "tabular-nums",
                      ...(emphasis.focus > 0.2 ? (tick.overRated ? RED_GLOW : LABEL_GLOW) : undefined),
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

        {/* Centered digital readout + unit */}
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <span
            className={cn(
              "text-5xl font-light leading-none tabular-nums tracking-tight",
              !available ? "text-warm-100/30" : overRated ? "text-red-400" : "text-warm-50",
            )}
          >
            {displayValue}
          </span>
          <span className="mt-1 text-sm font-medium tracking-[0.18em] text-warm-100/50">
            {spec.unit}
          </span>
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
    () => sportOutput({ rpm: vehicle.rpm, engineLoadPct: vehicle.engineLoadPct }),
    [vehicle.rpm, vehicle.engineLoadPct],
  );
  const [smoothKw, smoothNm] = useSmoothedValues(
    [
      output.available && output.powerKw !== null ? output.powerKw : 0,
      output.available && output.torqueNm !== null ? output.torqueNm : 0,
    ],
    { tauMs: 165, epsilon: 0.04, instant: reducedMotion },
  );
  const [peaks, setPeaks] = useState<SportPeaks>(EMPTY_SPORT_PEAKS);

  useEffect(() => {
    setPeaks((current) => nextSportPeaks(current, output));
  }, [output]);

  const displayedPeaks = nextSportPeaks(peaks, output);
  const peakLabel = t("car.telemetry.sport.peak");

  return (
    <div className="relative h-full w-full">
      <div className="grid h-full grid-cols-2 items-center gap-6">
        <SportGauge
          label={t("car.telemetry.sport.power")}
          peakLabel={peakLabel}
          spec={SPORT_GAUGES.power}
          value={output.available ? smoothKw : null}
          peak={displayedPeaks.powerKw}
          available={output.available}
        />
        <SportGauge
          label={t("car.telemetry.sport.torque")}
          peakLabel={peakLabel}
          spec={SPORT_GAUGES.torque}
          value={output.available ? smoothNm : null}
          peak={displayedPeaks.torqueNm}
          available={output.available}
        />
      </div>

      {!output.available && (
        <p className="pointer-events-none absolute inset-x-0 bottom-0 text-center text-xs uppercase tracking-[0.18em] text-warm-100/40">
          {t("car.telemetry.sport.noLoad")}
        </p>
      )}
    </div>
  );
}
