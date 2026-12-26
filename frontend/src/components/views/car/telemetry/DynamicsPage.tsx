import { memo, useId } from "react";
import { useReducedMotion } from "framer-motion";

import { useSmoothedValues } from "@/hooks/useSmoothedValues";
import { useI18n, type TranslationKey } from "@/i18n";
import {
  analyzeWheelSpeeds,
  classifyWheel,
  estimateGear,
  formatSteeringAngle,
  steeringRoadAngleDeg,
  WHEEL_DIFF_BADGE_THRESHOLD_KMH,
  WHEEL_IDS,
  type GearDisplay,
  type WheelId,
  type WheelTone,
} from "@/lib/car/dynamics";
import { NO_READING, type VehicleState } from "@/lib/car/vehicle";
import { clamp } from "@/lib/math";
import { arcPath, polarPoint } from "@/lib/svg-geometry";
import { cn } from "@/lib/utils";

import { PedalMeter, SectionLabel } from "./primitives";

export interface DynamicsPageProps {
  vehicle: VehicleState;
}

const WHEEL_LABEL: Record<WheelId, TranslationKey> = {
  fl: "car.telemetry.dynamics.wheel.fl",
  fr: "car.telemetry.dynamics.wheel.fr",
  rl: "car.telemetry.dynamics.wheel.rl",
  rr: "car.telemetry.dynamics.wheel.rr",
};

const WHEEL_CARD_TONE: Record<WheelTone, string> = {
  unavailable: "border-warm-200/12 bg-warm-950/80",
  normal: "border-warm-200/12 bg-warm-950/80",
  slower: "border-warm-200/20 bg-warm-950/80",
  faster: "border-warm-500/45 bg-warm-900/80",
  slip: "border-red-400/50 bg-red-950/75",
};

const WHEEL_SPEED_TONE: Record<WheelTone, string> = {
  unavailable: "text-warm-100/30",
  normal: "text-warm-50",
  slower: "text-warm-50",
  faster: "text-warm-200",
  slip: "text-red-300",
};

const STEER_RING_TICKS = [-135, -90, -45, 0, 45, 90, 135, 180] as const;
const STEER_CX = 90;
const STEER_CY = 90;
const STEER_RING_R = 80;
const STEER_RIM_R = 59;
const STEER_THROTTLE_EPSILON = [0.25, 0.4] as const;

const STEER_TICK_GEOMETRY = STEER_RING_TICKS.map((tickDeg) => {
  const isTop = tickDeg === 0;
  const isCardinal = tickDeg % 90 === 0;
  const inner = polarPoint(
    STEER_CX,
    STEER_CY,
    STEER_RING_R - (isTop ? 7 : isCardinal ? 5.5 : 3.5),
    tickDeg,
  );
  const outer = polarPoint(STEER_CX, STEER_CY, STEER_RING_R + (isTop ? 2 : 0), tickDeg);
  return { tickDeg, isTop, isCardinal, inner, outer };
});

function gearTone(gear: GearDisplay): string {
  if (gear === "R") return "text-red-400 [text-shadow:0_0_10px_rgba(248,113,113,0.5)]";
  if (gear === "N") return "text-warm-100/40";
  return "text-warm-500 [text-shadow:0_0_10px_rgba(218,140,5,0.45)]";
}

const SteeringStaticLayer = memo(function SteeringStaticLayer({
  plateGradId,
  hubGradId,
}: {
  plateGradId: string;
  hubGradId: string;
}) {
  return (
    <>
      <defs>
        <radialGradient id={plateGradId} cx="50%" cy="46%" r="54%">
          <stop offset="0%" stopColor="rgba(68, 44, 2, 0.22)" />
          <stop offset="75%" stopColor="rgba(20, 13, 2, 0.36)" />
          <stop offset="100%" stopColor="rgba(12, 8, 1, 0)" />
        </radialGradient>
        <radialGradient id={hubGradId} cx="50%" cy="38%" r="62%">
          <stop offset="0%" stopColor="rgba(46, 30, 5, 0.96)" />
          <stop offset="100%" stopColor="rgba(16, 10, 2, 0.94)" />
        </radialGradient>
      </defs>

      {/* Subtle warm cockpit backing */}
      <circle cx={STEER_CX} cy={STEER_CY} r={STEER_RING_R - 2} fill={`url(#${plateGradId})`} />

      {/* Outer degree reference ring */}
      <circle
        cx={STEER_CX}
        cy={STEER_CY}
        r={STEER_RING_R}
        fill="none"
        stroke="rgba(253, 234, 200, 0.12)"
        strokeWidth={1.2}
      />

      {/* Degree ticks on outer ring */}
      {STEER_TICK_GEOMETRY.map(({ tickDeg, isTop, isCardinal, inner, outer }) => (
        <line
          key={tickDeg}
          x1={inner.x}
          y1={inner.y}
          x2={outer.x}
          y2={outer.y}
          stroke={
            isTop
              ? "var(--warm-500)"
              : isCardinal
                ? "rgba(253, 234, 200, 0.38)"
                : "rgba(253, 234, 200, 0.2)"
          }
          strokeWidth={isTop ? 2 : isCardinal ? 1.4 : 1}
          strokeLinecap="round"
        />
      ))}
    </>
  );
});

const SteeringWheelArt = memo(function SteeringWheelArt({ hubGradId }: { hubGradId: string }) {
  return (
    <>
      {/* Three spokes */}
      <path
        d="M -54 -4 L -18 -7 L -18 8 L -53 10 Z"
        fill="rgba(34, 22, 4, 0.92)"
        stroke="rgba(253, 234, 200, 0.2)"
        strokeWidth={1.2}
        strokeLinejoin="round"
      />
      <path
        d="M 54 -4 L 18 -7 L 18 8 L 53 10 Z"
        fill="rgba(34, 22, 4, 0.92)"
        stroke="rgba(253, 234, 200, 0.2)"
        strokeWidth={1.2}
        strokeLinejoin="round"
      />
      <path
        d="M -11 16 L -8 54 L 8 54 L 11 16 Z"
        fill="rgba(34, 22, 4, 0.92)"
        stroke="rgba(253, 234, 200, 0.2)"
        strokeWidth={1.2}
        strokeLinejoin="round"
      />
      {/* Bottom spoke sport cutout */}
      <path
        d="M -4.2 28 L -3.2 47 L 3.2 47 L 4.2 28 Z"
        fill="rgba(12, 8, 2, 0.9)"
        stroke="rgba(253, 234, 200, 0.1)"
        strokeWidth={0.8}
      />

      {/* Steering wheel outer rim */}
      <circle
        cx={0}
        cy={0}
        r={STEER_RIM_R}
        fill="none"
        stroke="rgba(32, 21, 5, 0.95)"
        strokeWidth={11}
      />
      <circle
        cx={0}
        cy={0}
        r={STEER_RIM_R + 5.2}
        fill="none"
        stroke="rgba(253, 234, 200, 0.28)"
        strokeWidth={1.2}
      />
      <circle
        cx={0}
        cy={0}
        r={STEER_RIM_R - 5.2}
        fill="none"
        stroke="rgba(253, 234, 200, 0.16)"
        strokeWidth={1}
      />

      {/* 12-o'clock motorsport top-dead-center stripe + soft translucent halo (zero filter pass) */}
      <rect
        x={-6.5}
        y={-(STEER_RIM_R + 7)}
        width={13}
        height={14}
        rx={3}
        fill="var(--warm-500)"
        fillOpacity={0.26}
      />
      <rect
        x={-4.5}
        y={-(STEER_RIM_R + 5.5)}
        width={9}
        height={11}
        rx={2}
        fill="var(--warm-500)"
      />

      {/* Center airbag hub */}
      <circle
        cx={0}
        cy={2}
        r={19}
        fill={`url(#${hubGradId})`}
        stroke="rgba(253, 234, 200, 0.28)"
        strokeWidth={1.3}
      />
      <circle
        cx={0}
        cy={2}
        r={6}
        fill="none"
        stroke="rgba(218, 140, 5, 0.45)"
        strokeWidth={1.2}
      />
    </>
  );
});

function SteeringWheelGraphic({
  angleDeg,
  ariaLabel,
}: {
  angleDeg: number;
  ariaLabel: string;
}) {
  const uid = useId();
  const plateGradId = `${uid}-plate`;
  const hubGradId = `${uid}-hub`;

  const clampedArc = clamp(angleDeg, -170, 170);
  const deflectionArc =
    Math.abs(clampedArc) >= 1 ? arcPath(STEER_CX, STEER_CY, STEER_RING_R, 0, clampedArc) : "";

  return (
    <svg
      viewBox="0 0 180 180"
      className="h-[152px] w-[152px] shrink-0 overflow-visible"
      role="img"
      aria-label={ariaLabel}
    >
      <SteeringStaticLayer plateGradId={plateGradId} hubGradId={hubGradId} />

      {/* Live steering deflection arc on the outer degree ring (double-stroke glow, zero filter pass) */}
      {deflectionArc && (
        <>
          <path
            d={deflectionArc}
            fill="none"
            stroke="var(--warm-500)"
            strokeOpacity={0.26}
            strokeWidth={6.5}
            strokeLinecap="round"
          />
          <path
            d={deflectionArc}
            fill="none"
            stroke="var(--warm-500)"
            strokeWidth={2.5}
            strokeLinecap="round"
          />
        </>
      )}

      {/* Rotating steering wheel */}
      <g transform={`translate(${STEER_CX} ${STEER_CY}) rotate(${angleDeg.toFixed(2)})`}>
        <SteeringWheelArt hubGradId={hubGradId} />
      </g>
    </svg>
  );
}

const ChassisHFrame = memo(function ChassisHFrame() {
  return (
    <svg
      viewBox="0 0 240 280"
      preserveAspectRatio="none"
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 h-full w-full"
    >
      {/* Subtle top-down car silhouette */}
      <rect
        x={84}
        y={34}
        width={72}
        height={212}
        rx={28}
        fill="rgba(253, 234, 200, 0.025)"
        stroke="rgba(253, 234, 200, 0.1)"
        strokeWidth={1.2}
      />
      {/* Front direction chevron */}
      <path
        d="M 112 52 L 120 44 L 128 52"
        fill="none"
        stroke="rgba(218, 140, 5, 0.45)"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* Front axle, rear axle, and longitudinal centerline */}
      <line
        x1={66}
        y1={76}
        x2={174}
        y2={76}
        stroke="rgba(253, 234, 200, 0.2)"
        strokeWidth={1.6}
        strokeLinecap="round"
      />
      <line
        x1={66}
        y1={204}
        x2={174}
        y2={204}
        stroke="rgba(253, 234, 200, 0.2)"
        strokeWidth={1.6}
        strokeLinecap="round"
      />
      <line
        x1={120}
        y1={76}
        x2={120}
        y2={204}
        stroke="rgba(253, 234, 200, 0.16)"
        strokeWidth={1.4}
        strokeDasharray="4 4"
      />
      {/* Differential nodes */}
      <circle cx={120} cy={76} r={3.5} fill="rgba(218, 140, 5, 0.55)" />
      <circle cx={120} cy={204} r={3} fill="rgba(253, 234, 200, 0.28)" />
    </svg>
  );
});

/**
 * Page 5 of Car → Telemetry: Dynamics & Chassis.
 * Displays live steering-wheel angle & road-wheel angle, estimated JR5 gear,
 * European-order pedals (Clutch | Brake | Throttle), and 4-corner ABS wheel speeds.
 */
export function DynamicsPage({ vehicle }: DynamicsPageProps) {
  const { t } = useI18n();
  const reducedMotion = Boolean(useReducedMotion());

  const [smoothSteer, smoothThrottle] = useSmoothedValues(
    [vehicle.steeringAngleDeg, vehicle.pedals.throttlePct],
    { tauMs: 90, epsilon: STEER_THROTTLE_EPSILON, instant: reducedMotion },
  );

  const gear = estimateGear(vehicle);
  const roadDeg = steeringRoadAngleDeg(smoothSteer);
  const wheelAnalysis = analyzeWheelSpeeds(vehicle.wheelSpeedsKmh);
  const showDiffBadge =
    wheelAnalysis.available && wheelAnalysis.maxDeltaKmh > WHEEL_DIFF_BADGE_THRESHOLD_KMH;
  const cardTransition = reducedMotion ? "transition-none" : "transition-colors duration-150";

  return (
    <div className="grid h-full min-h-0 grid-cols-[1.05fr_0.9fr_1.15fr] items-stretch gap-5 overflow-hidden py-1">
      {/* Left column — Steering + Gear */}
      <section className="flex min-h-0 min-w-0 flex-col justify-between">
        <div className="flex items-center justify-between gap-2">
          <SectionLabel>{t("car.telemetry.dynamics.steering")}</SectionLabel>
        </div>

        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2">
          <SteeringWheelGraphic
            angleDeg={smoothSteer}
            ariaLabel={`${t("car.telemetry.dynamics.steering")}: ${formatSteeringAngle(smoothSteer)}`}
          />

          <div className="flex flex-col items-center gap-0.5 text-center">
            <span className="text-2xl font-light leading-none tabular-nums tracking-tight text-warm-50">
              {formatSteeringAngle(smoothSteer)}
            </span>
            <span className="text-xs tabular-nums text-warm-100/50">
              {t("car.telemetry.dynamics.roadAngle")} {formatSteeringAngle(roadDeg, 1)}
            </span>
          </div>
        </div>

        <div className="flex shrink-0 items-baseline justify-between border-t border-warm-200/10 pt-2.5">
          <SectionLabel>{t("car.telemetry.dynamics.gear")}</SectionLabel>
          <span
            className={cn(
              "text-4xl font-medium leading-none tabular-nums transition-colors duration-150",
              gearTone(gear),
            )}
          >
            {gear}
          </span>
        </div>
      </section>

      {/* Middle column — 3 Live Pedals (European order: Clutch | Brake | Throttle) */}
      <section className="flex min-h-0 min-w-0 flex-col border-x border-warm-200/10 px-2.5">
        <SectionLabel className="shrink-0">{t("car.telemetry.dynamics.pedals")}</SectionLabel>

        <div className="mt-3 grid min-h-0 flex-1 grid-cols-3 gap-1.5">
          <PedalMeter
            mode="binary"
            tone="sky"
            label={t("car.telemetry.dynamics.clutch")}
            active={vehicle.pedals.clutch}
            reducedMotion={reducedMotion}
          />
          <PedalMeter
            mode="binary"
            tone="red"
            label={t("car.telemetry.dynamics.brake")}
            active={vehicle.pedals.brake}
            reducedMotion={reducedMotion}
          />
          <PedalMeter
            mode="analog"
            tone="amber"
            label={t("car.telemetry.dynamics.throttle")}
            valuePct={smoothThrottle}
            ariaValueNow={vehicle.pedals.throttlePct}
            reducedMotion={reducedMotion}
          />
        </div>
      </section>

      {/* Right column — 4 ABS Wheel Speeds */}
      <section className="flex min-h-0 min-w-0 flex-col">
        <div className="flex shrink-0 items-center justify-between gap-2">
          <SectionLabel>{t("car.telemetry.dynamics.wheels")}</SectionLabel>

          {showDiffBadge && (
            <span
              className={cn(
                "shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium leading-none tabular-nums ring-1",
                wheelAnalysis.slipDetected
                  ? "bg-red-500/15 text-red-400 ring-red-400/40"
                  : "bg-warm-500/15 text-warm-300 ring-warm-500/35",
              )}
            >
              {t("car.telemetry.dynamics.slip", {
                delta: wheelAnalysis.maxDeltaKmh.toFixed(1),
              })}
            </span>
          )}
        </div>

        <div className="relative mt-3 grid min-h-0 flex-1 grid-cols-2 grid-rows-2 gap-x-7 gap-y-5 py-1">
          <ChassisHFrame />

          {WHEEL_IDS.map((id) => {
            const wheel = classifyWheel(wheelAnalysis, id);
            return (
              <div
                key={id}
                className={cn(
                  "relative z-10 flex min-h-0 min-w-0 flex-col justify-between rounded-lg border px-2.5 py-2.5",
                  cardTransition,
                  WHEEL_CARD_TONE[wheel.tone],
                )}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-medium uppercase tracking-[0.18em] text-warm-100/55">
                    {t(WHEEL_LABEL[id])}
                  </span>
                  {wheel.showDelta && (
                    <span
                      className={cn(
                        "text-[10px] font-medium tabular-nums",
                        wheel.tone === "slip"
                          ? "text-red-400"
                          : wheel.delta > 0
                            ? "text-warm-300"
                            : "text-warm-100/45",
                      )}
                    >
                      {wheel.delta > 0 ? `+${wheel.delta.toFixed(1)}` : wheel.delta.toFixed(1)}
                    </span>
                  )}
                </div>

                <div className="flex flex-col">
                  <span
                    className={cn(
                      "text-2xl font-light leading-none tabular-nums tracking-tight",
                      WHEEL_SPEED_TONE[wheel.tone],
                    )}
                  >
                    {wheel.speed === null ? NO_READING : wheel.speed.toFixed(1)}
                  </span>
                  <span className="mt-1 text-[11px] leading-none text-warm-100/40">km/h</span>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
