import { useMemo } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";

import carWireframe from "@/assets/modus_wireframe.png";
import { CarStage } from "@/components/views/car/CarStage";
import { useI18n } from "@/i18n";
import type { StageTarget } from "@/lib/car/sections";
import type { VehicleScene } from "@/lib/car/vehicle";
import type { ParkingSensorsSummary } from "@/lib/parking/sensors";
import {
  buildTopDownGuidelines,
  pointsToSvgPath,
} from "@/lib/parking/trajectory";
import type { PartId, SensorBand, SensorId } from "@/lib/wireframe/manifest";
import type { QualityTier } from "@/lib/wireframe/quality";
import type { RenderStyle } from "@/lib/wireframe/style";
import { cn } from "@/lib/utils";

export interface ParkingTopDownPaneProps {
  scene: VehicleScene;
  sensors: ParkingSensorsSummary;
  steeringAngleDeg: number;
  reverseGear: boolean;
  showZones: boolean;
  showGuidelines: boolean;
  renderStyle: RenderStyle;
  quality: QualityTier;
  reducedMotion?: boolean;
  expanded?: boolean;
}

/**
 * Overhead camera poses facing the nose UP (`+Z` up, `-Z` rear down, car right on screen right).
 *
 * `WireframeCar` uses a 30° vertical FOV (`2 * 12.5 * tan(15°) = 6.70 m` full vertical span at
 * ground plane `y = 0`).
 *  - Reverse pose (`target Z = -0.90 m`): car sits in upper-middle (`y = 31..320`), leaving
 *    `2.23 m` behind the rear bumper (`y = 320..480`) for all 4 sensors + reverse trajectory.
 *  - Forward pose (`target Z = +0.90 m`): car glides smoothly downward (`y = 160..449`), leaving
 *    `2.23 m` ahead of the front bumper (`y = 0..160`) for forward maneuvering trajectory.
 */
const PARKING_TOP_REVERSE_TARGET: StageTarget = {
  pose: { position: [0, 12.5, -0.95], target: [0, 0, -0.9] },
  highlight: [],
  open: [],
  still: true,
};

const PARKING_TOP_FORWARD_TARGET: StageTarget = {
  pose: { position: [0, 12.5, 0.85], target: [0, 0, 0.9] },
  highlight: [],
  open: [],
  still: true,
};

const EMPTY_SENSORS: Record<SensorId, SensorBand | null> = {
  sensor_rear_1: null,
  sensor_rear_2: null,
  sensor_rear_3: null,
  sensor_rear_4: null,
};

const EMPTY_PROBLEMS: readonly PartId[] = [];

const TOP_SVG_SIZE = 480;
/** Ground-plane scale matching `WireframeCar` 30° vertical FOV at `y = 12.5 m`. */
const TOP_PX_PER_METER = TOP_SVG_SIZE / (2 * 12.5 * Math.tan((15 * Math.PI) / 180));
const REAR_BUMPER_Y = 320;
const FRONT_BUMPER_Y = 160;

/** Computes a directional chevron SVG path at the tip of a polyline. */
function tipArrowPath(points: readonly { x: number; y: number }[], size = 10): string {
  if (points.length < 2) return "";
  const tip = points[points.length - 1];
  const prev = points[points.length - 2];
  const angle = Math.atan2(tip.y - prev.y, tip.x - prev.x);
  const spread = 2.45; // ~140° chevron wings
  const lx = Math.round((tip.x + Math.cos(angle + spread) * size) * 10) / 10;
  const ly = Math.round((tip.y + Math.sin(angle + spread) * size) * 10) / 10;
  const rx = Math.round((tip.x + Math.cos(angle - spread) * size) * 10) / 10;
  const ry = Math.round((tip.y + Math.sin(angle - spread) * size) * 10) / 10;
  return `M${lx} ${ly} L${tip.x} ${tip.y} L${rx} ${ry}`;
}

/**
 * Full-height center-left panel: uncluttered top-down 3D Grand Modus with all 4
 * individual rear PDC sensor zones and bumper-aligned Ackermann steering arcs.
 */
export function ParkingTopDownPane({
  scene,
  sensors,
  steeringAngleDeg,
  reverseGear,
  showZones,
  showGuidelines,
  renderStyle,
  quality,
  reducedMotion,
  expanded = false,
}: ParkingTopDownPaneProps) {
  const { t } = useI18n();
  const osReducedMotion = Boolean(useReducedMotion());
  const effectiveReducedMotion = reducedMotion ?? osReducedMotion;

  const stageTarget = reverseGear ? PARKING_TOP_REVERSE_TARGET : PARKING_TOP_FORWARD_TARGET;

  const topGuidelines = useMemo(
    () =>
      buildTopDownGuidelines(steeringAngleDeg, {
        reverse: reverseGear,
        bumperCenter: {
          x: TOP_SVG_SIZE * 0.5,
          y: reverseGear ? REAR_BUMPER_Y : FRONT_BUMPER_Y,
        },
        pxPerMeter: TOP_PX_PER_METER,
        lengthMeters: 2.0,
      }),
    [reverseGear, steeringAngleDeg],
  );

  const leftTrackPath = useMemo(
    () => pointsToSvgPath(topGuidelines.leftTrack),
    [topGuidelines.leftTrack],
  );
  const rightTrackPath = useMemo(
    () => pointsToSvgPath(topGuidelines.rightTrack),
    [topGuidelines.rightTrack],
  );

  const corridorPath = useMemo(() => {
    if (topGuidelines.leftTrack.length === 0 || topGuidelines.rightTrack.length === 0) return "";
    const rightRev = topGuidelines.rightTrack
      .slice()
      .reverse()
      .map((p) => `L${p.x} ${p.y}`)
      .join(" ");
    return `${leftTrackPath} ${rightRev} Z`;
  }, [leftTrackPath, topGuidelines.leftTrack.length, topGuidelines.rightTrack]);

  const arrowPath = useMemo(() => tipArrowPath(topGuidelines.centerLine, 11), [topGuidelines]);

  const pathColor =
    showZones && sensors.closestBand === "near"
      ? "#ef4444"
      : showZones && sensors.closestBand === "mid"
        ? "#f97316"
        : "#22c55e";

  return (
    <section
      aria-label={t("parking.topDown.label")}
      className={cn(
        "relative flex h-full overflow-hidden border-r border-white/10 bg-linear-to-b from-[#0f1014] via-[#090a0d] to-[#060608]",
        expanded ? "flex-1" : "w-[36%] min-w-[360px] shrink-0",
      )}
    >
      {/* Subtle parking bay backdrop */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-35"
        style={{
          backgroundImage:
            "radial-gradient(circle at 50% 42%, rgba(245,158,11,0.12), transparent 62%), linear-gradient(to right, transparent 19%, rgba(255,255,255,0.08) 19.5%, transparent 20%, transparent 80%, rgba(255,255,255,0.08) 80.5%, transparent 81%)",
        }}
      />

      {/* Top-down trajectory overlay (square 480×480 viewBox + overflow-visible locks 1:1 to height like Three.js FOV) */}
      <AnimatePresence mode="wait">
        {showGuidelines && (
          <motion.svg
            key={reverseGear ? "rev" : "fwd"}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: effectiveReducedMotion ? 0.08 : 0.28 }}
            viewBox={`0 0 ${TOP_SVG_SIZE} ${TOP_SVG_SIZE}`}
            preserveAspectRatio="xMidYMid meet"
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 z-10 h-full w-full overflow-visible"
          >
            {/* Translucent swept corridor */}
            <path d={corridorPath} fill={pathColor} fillOpacity="0.09" />

            {/* Outer left & right predicted wheel tracks (double-stroke glow, zero SVG blur) */}
            <path
              d={leftTrackPath}
              fill="none"
              stroke={pathColor}
              strokeWidth="9"
              strokeOpacity="0.22"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d={leftTrackPath}
              fill="none"
              stroke={pathColor}
              strokeWidth="3.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d={rightTrackPath}
              fill="none"
              stroke={pathColor}
              strokeWidth="9"
              strokeOpacity="0.22"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d={rightTrackPath}
              fill="none"
              stroke={pathColor}
              strokeWidth="3.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />

            {/* Centre direction spine + chevron arrowhead */}
            <path
              d={pointsToSvgPath(topGuidelines.centerLine)}
              fill="none"
              stroke="#f59e0b"
              strokeWidth="2"
              strokeDasharray="6 6"
              strokeOpacity="0.7"
            />
            <path
              d={arrowPath}
              fill="none"
              stroke={pathColor}
              strokeWidth="3"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </motion.svg>
        )}
      </AnimatePresence>

      {/* Full-height 3D Grand Modus + individual sensor bands */}
      <div className="pointer-events-none absolute inset-0 z-20">
        <CarStage
          target={stageTarget}
          scene={scene}
          sensors={showZones ? sensors.bands : EMPTY_SENSORS}
          problems={EMPTY_PROBLEMS}
          renderStyle={renderStyle}
          quality={quality}
          label={t("parking.topDown.label")}
          className="h-full w-full"
          fallback={
            <img
              src={carWireframe}
              alt={t("car.wireframeAlt")}
              className="mx-auto my-auto h-4/5 object-contain opacity-85"
            />
          }
        />
      </div>
    </section>
  );
}
