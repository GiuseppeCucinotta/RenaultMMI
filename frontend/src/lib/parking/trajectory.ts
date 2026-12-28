/**
 * Pure Ackermann steering-trajectory geometry for the Renault Grand Modus.
 *
 * Computes both:
 *  1. Perspective rear-camera SVG guidelines (left/right vehicle corridor curves,
 *     centre spine, and `0.5 m / 1.0 m / 2.0 m` distance cross-bars) bending live
 *     with `steeringAngleDeg` (`0x0C2`, negative = left, positive = right).
 *  2. Top-down SVG path arcs extending behind (reverse) or ahead of (forward)
 *     the car in the 3D top-down pane.
 */
import { STEERING_RATIO } from "@/lib/car/vehicle";
import { clamp } from "@/lib/math";

/** Renault Grand Modus Phase 2 physical dimensions (metres, matching `tools/car-model/model/spec.py`). */
export const GRAND_MODUS_GEOMETRY = {
  wheelbaseM: 2.575,
  bodyWidthM: 1.72,
  rearOverhangM: 0.657,
  frontOverhangM: 0.802,
  /** Approximate rear-camera mounting height above ground (tailgate handle). */
  cameraHeightM: 0.78,
  /** Downward camera pitch in degrees. */
  cameraPitchDeg: 22,
  /** Horizontal camera field of view in degrees. */
  cameraHFovDeg: 118,
  /** Maximum road-wheel steering angle in degrees (~35°). */
  maxRoadWheelDeg: 35,
} as const;

export interface Point2D {
  x: number;
  y: number;
}

export interface DistanceCrossbar {
  distanceM: number;
  left: Point2D;
  right: Point2D;
  tone: "danger" | "warn" | "safe";
}

export interface CameraGuidelines {
  leftTrack: Point2D[];
  rightTrack: Point2D[];
  centerLine: Point2D[];
  crossbars: DistanceCrossbar[];
  /** Road-wheel steer angle in degrees (`negative = left`, `positive = right`). */
  roadWheelDeg: number;
  /** Instantaneous turning radius in metres, or `null` when going straight. */
  turningRadiusM: number | null;
}

export interface TopDownGuidelines {
  leftTrack: Point2D[];
  rightTrack: Point2D[];
  centerLine: Point2D[];
  direction: "reverse" | "forward";
}

export interface ViewportSize {
  width: number;
  height: number;
}

const DEG_TO_RAD = Math.PI / 180;
const STRAIGHT_EPSILON_RAD = 0.008;

/**
 * Converts CAN steering-wheel angle (`negative = left, positive = right`) to
 * clamped road-wheel angle in radians (`negative = left, positive = right`).
 */
export function steeringToRoadWheelRad(steeringAngleDeg: number): number {
  if (!Number.isFinite(steeringAngleDeg) || steeringAngleDeg === 0) return 0;
  const roadDeg = clamp(
    steeringAngleDeg / STEERING_RATIO,
    -GRAND_MODUS_GEOMETRY.maxRoadWheelDeg,
    GRAND_MODUS_GEOMETRY.maxRoadWheelDeg,
  );
  return roadDeg * DEG_TO_RAD;
}

/**
 * Samples a ground-plane point `(x, z)` along the car's rigid-body Ackermann arc
 * about the true rear-axle Instantaneous Center of Curvature (ICC) at rear-axle
 * travel distance `sMeters >= 0`.
 *
 * Coordinate convention (rear-axle origin, `+X` right, `+Z` forward):
 *  - `lateralOffsetM`: `-W/2` = car's left side, `+W/2` = car's right side
 *  - `bumperZFromRearAxleM`: `-rearOverhangM` for the rear bumper,
 *    `wheelbaseM + frontOverhangM` for the front bumper
 *  - `roadRad`: negative = left turn, positive = right turn
 *  - Returned `x`: lateral offset from initial vehicle centerline (`+x` = right)
 *  - Returned `z`: positive longitudinal distance away from the bumper (behind
 *    the rear bumper when `reverse === true`, ahead of the front bumper when
 *    `reverse === false`).
 */
export function sampleGroundArcPoint(
  sMeters: number,
  lateralOffsetM: number,
  roadRad: number,
  options: {
    reverse: boolean;
    bumperZFromRearAxleM: number;
  },
): { x: number; z: number } {
  if (Math.abs(roadRad) < STRAIGHT_EPSILON_RAD) {
    return { x: lateralOffsetM, z: sMeters };
  }
  const { reverse, bumperZFromRearAxleM } = options;
  const radius = GRAND_MODUS_GEOMETRY.wheelbaseM / Math.tan(roadRad);
  // Rigid-body CCW rotation in (+X right, +Z forward) about ICC (radius, 0):
  // - Reverse + steer right (radius > 0): rear swings right (+X) and back (-Z) => +s / radius.
  // - Forward + steer right (radius > 0): nose swings right (+X) and forward (+Z) => -s / radius.
  const deltaTheta = (reverse ? 1 : -1) * (sMeters / radius);
  const dx0 = lateralOffsetM - radius;
  const dz0 = bumperZFromRearAxleM;
  const cosT = Math.cos(deltaTheta);
  const sinT = Math.sin(deltaTheta);

  const x = radius + dx0 * cosT - dz0 * sinT;
  const zFromAxle = dx0 * sinT + dz0 * cosT;
  const z = reverse ? bumperZFromRearAxleM - zFromAxle : zFromAxle - bumperZFromRearAxleM;
  return { x, z };
}

/**
 * Projects a ground-plane point `(x, z)` (metres behind the rear bumper, `y = 0`)
 * into a 2D SVG viewport for a standard mirrored rear-view camera.
 */
function projectRearCameraPoint(
  xMeters: number,
  zMeters: number,
  viewport: ViewportSize,
): Point2D {
  const pitch = GRAND_MODUS_GEOMETRY.cameraPitchDeg * DEG_TO_RAD;
  const cosP = Math.cos(pitch);
  const sinP = Math.sin(pitch);

  // Camera coordinate frame: +Z forward out of lens, +Y up, +X right on screen.
  // Ground point in car-camera world: (x, -cameraHeightM, z).
  const yWorld = -GRAND_MODUS_GEOMETRY.cameraHeightM;
  const zCam = Math.max(0.15, zMeters * cosP - yWorld * sinP);
  const yCam = zMeters * sinP + yWorld * cosP;

  const halfFovRad = (GRAND_MODUS_GEOMETRY.cameraHFovDeg * 0.5) * DEG_TO_RAD;
  const focalPx = (viewport.width * 0.5) / Math.tan(halfFovRad);

  const sx = viewport.width * 0.5 + (xMeters * focalPx) / zCam;
  const sy = viewport.height * 0.42 - (yCam * focalPx) / zCam;

  return {
    x: Math.round(sx * 10) / 10,
    y: Math.round(sy * 10) / 10,
  };
}

/**
 * Builds perspective dynamic rear-camera guidelines for the given steering angle
 * and SVG viewport.
 */
export function buildCameraGuidelines(
  steeringAngleDeg: number,
  viewport: ViewportSize,
  samples = 24,
): CameraGuidelines {
  const roadRad = steeringToRoadWheelRad(steeringAngleDeg);
  const halfW = GRAND_MODUS_GEOMETRY.bodyWidthM * 0.5;
  const minDist = 0.42;
  const maxDist = 3.2;
  const rearArc = {
    reverse: true,
    bumperZFromRearAxleM: -GRAND_MODUS_GEOMETRY.rearOverhangM,
  };

  const leftTrack: Point2D[] = [];
  const rightTrack: Point2D[] = [];
  const centerLine: Point2D[] = [];

  for (let i = 0; i <= samples; i += 1) {
    const s = minDist + ((maxDist - minDist) * i) / samples;
    const lp = sampleGroundArcPoint(s, -halfW, roadRad, rearArc);
    const rp = sampleGroundArcPoint(s, halfW, roadRad, rearArc);
    const cp = sampleGroundArcPoint(s, 0, roadRad, rearArc);
    leftTrack.push(projectRearCameraPoint(lp.x, lp.z, viewport));
    rightTrack.push(projectRearCameraPoint(rp.x, rp.z, viewport));
    centerLine.push(projectRearCameraPoint(cp.x, cp.z, viewport));
  }

  const barSpecs: readonly { distanceM: number; tone: DistanceCrossbar["tone"] }[] = [
    { distanceM: 0.55, tone: "danger" },
    { distanceM: 1.2, tone: "warn" },
    { distanceM: 2.2, tone: "safe" },
  ];

  const crossbars: DistanceCrossbar[] = barSpecs.map(({ distanceM, tone }) => {
    const lp = sampleGroundArcPoint(distanceM, -halfW, roadRad, rearArc);
    const rp = sampleGroundArcPoint(distanceM, halfW, roadRad, rearArc);
    return {
      distanceM,
      left: projectRearCameraPoint(lp.x, lp.z, viewport),
      right: projectRearCameraPoint(rp.x, rp.z, viewport),
      tone,
    };
  });

  const turningRadiusM =
    Math.abs(roadRad) < STRAIGHT_EPSILON_RAD
      ? null
      : Math.round((GRAND_MODUS_GEOMETRY.wheelbaseM / Math.tan(roadRad)) * 100) / 100;

  return {
    leftTrack,
    rightTrack,
    centerLine,
    crossbars,
    roadWheelDeg: Math.round((roadRad / DEG_TO_RAD) * 10) / 10,
    turningRadiusM,
  };
}

/**
 * Builds top-down predicted trajectory arcs for the 3D top-down car pane.
 * `bumperCenter` specifies the active bumper centre in SVG units and `pxPerMeter`
 * scales metres to SVG pixels so the arcs align cleanly with the Grand Modus body.
 */
export function buildTopDownGuidelines(
  steeringAngleDeg: number,
  options: {
    reverse: boolean;
    bumperCenter: Point2D;
    pxPerMeter: number;
    lengthMeters?: number;
    samples?: number;
  },
): TopDownGuidelines {
  const { reverse, bumperCenter, pxPerMeter, lengthMeters = 2.1, samples = 18 } = options;
  const roadRad = steeringToRoadWheelRad(steeringAngleDeg);
  const halfW = GRAND_MODUS_GEOMETRY.bodyWidthM * 0.5;
  // In the top-down view, the car nose points UP (-Y) and the rear points DOWN (+Y).
  // Reversing extends DOWN (+Y); moving forward extends UP (-Y).
  const ySign = reverse ? 1 : -1;
  const arcOptions = {
    reverse,
    bumperZFromRearAxleM: reverse
      ? -GRAND_MODUS_GEOMETRY.rearOverhangM
      : GRAND_MODUS_GEOMETRY.wheelbaseM + GRAND_MODUS_GEOMETRY.frontOverhangM,
  };

  const leftTrack: Point2D[] = [];
  const rightTrack: Point2D[] = [];
  const centerLine: Point2D[] = [];

  for (let i = 0; i <= samples; i += 1) {
    const s = (lengthMeters * i) / samples;
    const lp = sampleGroundArcPoint(s, -halfW, roadRad, arcOptions);
    const rp = sampleGroundArcPoint(s, halfW, roadRad, arcOptions);
    const cp = sampleGroundArcPoint(s, 0, roadRad, arcOptions);
    leftTrack.push({
      x: Math.round((bumperCenter.x + lp.x * pxPerMeter) * 10) / 10,
      y: Math.round((bumperCenter.y + ySign * lp.z * pxPerMeter) * 10) / 10,
    });
    rightTrack.push({
      x: Math.round((bumperCenter.x + rp.x * pxPerMeter) * 10) / 10,
      y: Math.round((bumperCenter.y + ySign * rp.z * pxPerMeter) * 10) / 10,
    });
    centerLine.push({
      x: Math.round((bumperCenter.x + cp.x * pxPerMeter) * 10) / 10,
      y: Math.round((bumperCenter.y + ySign * cp.z * pxPerMeter) * 10) / 10,
    });
  }

  return {
    leftTrack,
    rightTrack,
    centerLine,
    direction: reverse ? "reverse" : "forward",
  };
}

/** Formats a point list into an SVG `d` path string (`M x y L x y …`). */
export function pointsToSvgPath(points: readonly Point2D[]): string {
  if (points.length === 0) return "";
  return points
    .map((pt, idx) => `${idx === 0 ? "M" : "L"}${pt.x} ${pt.y}`)
    .join(" ");
}
