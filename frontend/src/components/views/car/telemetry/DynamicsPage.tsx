import { useId } from "react";
import { useReducedMotion } from "framer-motion";

import { useSmoothedValues } from "@/hooks/useSmoothedValues";
import { useI18n, type TranslationKey } from "@/i18n";
import {
  analyzeWheelSpeeds,
  estimateGear,
  formatSteeringAngle,
  steeringRoadAngleDeg,
  WHEEL_DIFF_BADGE_THRESHOLD_KMH,
  WHEEL_IDS,
  type GearDisplay,
  type WheelId,
} from "@/lib/car/dynamics";
import { arcPath, polarPoint } from "@/lib/car/sport";
import { NO_READING, type VehicleState } from "@/lib/car/vehicle";
import { cn } from "@/lib/utils";

export interface DynamicsPageProps {
  vehicle: VehicleState;
}

const WHEEL_LABEL: Record<WheelId, TranslationKey> = {
  fl: "car.telemetry.dynamics.wheel.fl",
  fr: "car.telemetry.dynamics.wheel.fr",
  rl: "car.telemetry.dynamics.wheel.rl",
  rr: "car.telemetry.dynamics.wheel.rr",
};

const STEER_RING_TICKS = [-135, -90, -45, 0, 45, 90, 135, 180] as const;
const STEER_CX = 90;
const STEER_CY = 90;
const STEER_RING_R = 80;
const STEER_RIM_R = 59;

const AMBER_GLOW = { filter: "drop-shadow(0 0 6px rgba(244, 158, 10, 0.6))" };
const GEAR_AMBER_GLOW = { filter: "drop-shadow(0 0 8px rgba(218, 140, 5, 0.48))" };
const GEAR_RED_GLOW = { filter: "drop-shadow(0 0 8px rgba(248, 113, 113, 0.55))" };

function gearTone(gear: GearDisplay): string {
  if (gear === "R") return "text-red-400";
  if (gear === "N") return "text-warm-100/40";
  return "text-warm-500";
}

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

  const clampedArc = Math.max(-170, Math.min(170, angleDeg));
  const deflectionArc = Math.abs(clampedArc) >= 1
    ? arcPath(STEER_CX, STEER_CY, STEER_RING_R, 0, clampedArc)
    : "";

  return (
    <svg
      viewBox="0 0 180 180"
      className="h-[152px] w-[152px] shrink-0 overflow-visible"
      role="img"
      aria-label={ariaLabel}
    >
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
      {STEER_RING_TICKS.map((tickDeg) => {
        const isTop = tickDeg === 0;
        const isCardinal = tickDeg % 90 === 0;
        const inner = polarPoint(STEER_CX, STEER_CY, STEER_RING_R - (isTop ? 7 : isCardinal ? 5.5 : 3.5), tickDeg);
        const outer = polarPoint(STEER_CX, STEER_CY, STEER_RING_R + (isTop ? 2 : 0), tickDeg);
        return (
          <line
            key={tickDeg}
            x1={inner.x}
            y1={inner.y}
            x2={outer.x}
            y2={outer.y}
            stroke={isTop ? "var(--warm-500)" : isCardinal ? "rgba(253, 234, 200, 0.38)" : "rgba(253, 234, 200, 0.2)"}
            strokeWidth={isTop ? 2 : isCardinal ? 1.4 : 1}
            strokeLinecap="round"
          />
        );
      })}

      {/* Live steering deflection arc on the outer degree ring */}
      {deflectionArc && (
        <path
          d={deflectionArc}
          fill="none"
          stroke="var(--warm-500)"
          strokeWidth={2.5}
          strokeLinecap="round"
          style={AMBER_GLOW}
        />
      )}

      {/* Rotating steering wheel */}
      <g transform={`translate(${STEER_CX} ${STEER_CY}) rotate(${angleDeg})`}>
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

        {/* 12-o'clock motorsport top-dead-center stripe */}
        <rect
          x={-4.5}
          y={-(STEER_RIM_R + 5.5)}
          width={9}
          height={11}
          rx={2}
          fill="var(--warm-500)"
          style={AMBER_GLOW}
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
      </g>
    </svg>
  );
}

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
    { tauMs: 90, instant: reducedMotion },
  );

  const gear = estimateGear(vehicle);
  const roadDeg = steeringRoadAngleDeg(smoothSteer);
  const wheelAnalysis = analyzeWheelSpeeds(vehicle.wheelSpeedsKmh);
  const throttlePct = Math.max(0, Math.min(100, smoothThrottle));
  const showDiffBadge =
    wheelAnalysis.available && wheelAnalysis.maxDeltaKmh > WHEEL_DIFF_BADGE_THRESHOLD_KMH;
  const barTransition = reducedMotion ? "transition-none" : "transition-all duration-150 ease-out";

  return (
    <div className="grid h-full min-h-0 grid-cols-[1.05fr_0.9fr_1.15fr] items-stretch gap-5 overflow-hidden py-1">
      {/* Left column — Steering + Gear */}
      <section className="flex min-h-0 min-w-0 flex-col justify-between">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-xs uppercase tracking-[0.2em] text-warm-100/50">
            {t("car.telemetry.dynamics.steering")}
          </span>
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
          <span className="text-xs uppercase tracking-[0.2em] text-warm-100/50">
            {t("car.telemetry.dynamics.gear")}
          </span>
          <span
            className={cn(
              "text-4xl font-medium leading-none tabular-nums transition-colors duration-150",
              gearTone(gear),
            )}
            style={
              gear === "R" ? GEAR_RED_GLOW : gear !== "N" ? GEAR_AMBER_GLOW : undefined
            }
          >
            {gear}
          </span>
        </div>
      </section>

      {/* Middle column — 3 Live Pedals (European order: Clutch | Brake | Throttle) */}
      <section className="flex min-h-0 min-w-0 flex-col border-x border-warm-200/10 px-2.5">
        <span className="shrink-0 truncate text-xs uppercase tracking-[0.2em] text-warm-100/50">
          {t("car.telemetry.dynamics.pedals")}
        </span>

        <div className="mt-3 grid min-h-0 flex-1 grid-cols-3 gap-1.5">
          {/* Clutch */}
          <div className="flex min-h-0 min-w-0 flex-col items-center gap-2">
            <div className="flex h-5 items-center justify-center">
              <span
                className={cn(
                  "h-2 w-2 rounded-full",
                  barTransition,
                  vehicle.pedals.clutch
                    ? "bg-sky-300 shadow-[0_0_8px_rgba(56,189,248,0.85)]"
                    : "bg-warm-100/15",
                )}
              />
            </div>

            <div
              role="meter"
              aria-label={t("car.telemetry.dynamics.clutch")}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={vehicle.pedals.clutch ? 100 : 0}
              className={cn(
                "relative min-h-0 w-10 flex-1 overflow-hidden rounded-lg border bg-warm-100/[0.04]",
                barTransition,
                vehicle.pedals.clutch ? "border-sky-400/50" : "border-warm-200/12",
              )}
            >
              <div className="pointer-events-none absolute inset-x-1.5 top-1/4 h-px bg-warm-100/10" />
              <div className="pointer-events-none absolute inset-x-1.5 top-1/2 h-px bg-warm-100/10" />
              <div className="pointer-events-none absolute inset-x-1.5 top-3/4 h-px bg-warm-100/10" />
              <div
                className={cn(
                  "absolute inset-x-0 bottom-0 bg-gradient-to-t from-sky-600/80 via-sky-400/85 to-sky-300",
                  barTransition,
                  vehicle.pedals.clutch
                    ? "h-full opacity-100 shadow-[0_0_14px_rgba(56,189,248,0.45)]"
                    : "h-0 opacity-0",
                )}
              />
            </div>

            <span
              className={cn(
                "max-w-full truncate text-[11px] tracking-normal transition-colors duration-150",
                vehicle.pedals.clutch ? "text-sky-300" : "text-warm-100/55",
              )}
            >
              {t("car.telemetry.dynamics.clutch")}
            </span>
          </div>

          {/* Brake */}
          <div className="flex min-h-0 min-w-0 flex-col items-center gap-2">
            <div className="flex h-5 items-center justify-center">
              <span
                className={cn(
                  "h-2 w-2 rounded-full",
                  barTransition,
                  vehicle.pedals.brake
                    ? "bg-red-400 shadow-[0_0_9px_rgba(248,113,113,0.9)]"
                    : "bg-warm-100/15",
                )}
              />
            </div>

            <div
              role="meter"
              aria-label={t("car.telemetry.dynamics.brake")}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={vehicle.pedals.brake ? 100 : 0}
              className={cn(
                "relative min-h-0 w-10 flex-1 overflow-hidden rounded-lg border bg-warm-100/[0.04]",
                barTransition,
                vehicle.pedals.brake ? "border-red-400/60" : "border-warm-200/12",
              )}
            >
              <div className="pointer-events-none absolute inset-x-1.5 top-1/4 h-px bg-warm-100/10" />
              <div className="pointer-events-none absolute inset-x-1.5 top-1/2 h-px bg-warm-100/10" />
              <div className="pointer-events-none absolute inset-x-1.5 top-3/4 h-px bg-warm-100/10" />
              <div
                className={cn(
                  "absolute inset-x-0 bottom-0 bg-gradient-to-t from-red-600/90 via-red-500/95 to-red-400",
                  barTransition,
                  vehicle.pedals.brake
                    ? "h-full opacity-100 shadow-[0_0_16px_rgba(248,113,113,0.6)]"
                    : "h-0 opacity-0",
                )}
              />
            </div>

            <span
              className={cn(
                "max-w-full truncate text-[11px] tracking-normal transition-colors duration-150",
                vehicle.pedals.brake ? "text-red-400" : "text-warm-100/55",
              )}
            >
              {t("car.telemetry.dynamics.brake")}
            </span>
          </div>

          {/* Throttle */}
          <div className="flex min-h-0 min-w-0 flex-col items-center gap-2">
            <div className="flex h-5 items-center justify-center">
              <span
                className={cn(
                  "text-xs font-medium leading-none tabular-nums",
                  throttlePct >= 1 ? "text-warm-300" : "text-warm-100/35",
                )}
              >
                {Math.round(throttlePct)}%
              </span>
            </div>

            <div
              role="meter"
              aria-label={t("car.telemetry.dynamics.throttle")}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(vehicle.pedals.throttlePct)}
              className={cn(
                "relative min-h-0 w-10 flex-1 overflow-hidden rounded-lg border bg-warm-100/[0.04]",
                throttlePct >= 1 ? "border-warm-500/45" : "border-warm-200/12",
              )}
            >
              <div className="pointer-events-none absolute inset-x-1.5 top-1/4 h-px bg-warm-100/10" />
              <div className="pointer-events-none absolute inset-x-1.5 top-1/2 h-px bg-warm-100/10" />
              <div className="pointer-events-none absolute inset-x-1.5 top-3/4 h-px bg-warm-100/10" />
              <div
                className={cn(
                  "absolute inset-x-0 bottom-0 bg-gradient-to-t from-warm-600/85 via-warm-500 to-amber-300",
                  throttlePct >= 1 && "shadow-[0_0_14px_rgba(244,158,10,0.5)]",
                )}
                style={{ height: `${throttlePct}%` }}
              >
                {throttlePct >= 2 && (
                  <div className="h-0.5 w-full bg-warm-50/85" />
                )}
              </div>
            </div>

            <span
              className={cn(
                "max-w-full truncate text-[11px] tracking-normal transition-colors duration-150",
                throttlePct >= 1 ? "text-warm-300" : "text-warm-100/55",
              )}
            >
              {t("car.telemetry.dynamics.throttle")}
            </span>
          </div>
        </div>
      </section>

      {/* Right column — 4 ABS Wheel Speeds */}
      <section className="flex min-h-0 min-w-0 flex-col">
        <div className="flex shrink-0 items-center justify-between gap-2">
          <span className="truncate text-xs uppercase tracking-[0.2em] text-warm-100/50">
            {t("car.telemetry.dynamics.wheels")}
          </span>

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
          {/* Center chassis & axle H-frame connecting FL, FR, RL, RR */}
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

          {WHEEL_IDS.map((id) => {
            const speed = wheelAnalysis.available ? wheelAnalysis.speeds[id] : null;
            const delta = wheelAnalysis.available ? wheelAnalysis.deltas[id] : 0;
            const isSlippingWheel = wheelAnalysis.slipDetected && Math.abs(delta) >= 1.2;
            const isFasterWheel = !isSlippingWheel && wheelAnalysis.available && delta >= 0.4;
            const isSlowerWheel = !isSlippingWheel && wheelAnalysis.available && delta <= -0.4;
            const showWheelDelta = wheelAnalysis.available && Math.abs(delta) >= 0.4;

            return (
              <div
                key={id}
                className={cn(
                  "relative z-10 flex min-h-0 min-w-0 flex-col justify-between rounded-lg border px-2.5 py-2.5 backdrop-blur-[2px]",
                  barTransition,
                  isSlippingWheel
                    ? "border-red-400/50 bg-red-500/[0.1]"
                    : isFasterWheel
                      ? "border-warm-500/45 bg-warm-500/[0.08]"
                      : isSlowerWheel
                        ? "border-warm-200/20 bg-warm-950/60"
                        : "border-warm-200/12 bg-warm-950/55",
                )}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-medium uppercase tracking-[0.18em] text-warm-100/55">
                    {t(WHEEL_LABEL[id])}
                  </span>
                  {showWheelDelta && (
                    <span
                      className={cn(
                        "text-[10px] font-medium tabular-nums",
                        isSlippingWheel
                          ? "text-red-400"
                          : delta > 0
                            ? "text-warm-300"
                            : "text-warm-100/45",
                      )}
                    >
                      {delta > 0 ? `+${delta.toFixed(1)}` : delta.toFixed(1)}
                    </span>
                  )}
                </div>

                <div className="flex flex-col">
                  <span
                    className={cn(
                      "text-2xl font-light leading-none tabular-nums tracking-tight",
                      speed === null
                        ? "text-warm-100/30"
                        : isSlippingWheel
                          ? "text-red-300"
                          : isFasterWheel
                            ? "text-warm-200"
                            : "text-warm-50",
                    )}
                  >
                    {speed === null ? NO_READING : speed.toFixed(1)}
                  </span>
                  <span className="mt-1 text-[11px] leading-none text-warm-100/40">
                    km/h
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
