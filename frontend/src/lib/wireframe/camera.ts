/** Camera poses and transitions around the car (pure). */
import type { Vec3 } from "./types";

export interface CameraPose {
  position: Vec3;
  target: Vec3;
}

export type PresetId = "front34" | "side" | "rear34" | "top";

const CAR_CENTRE: Vec3 = [0, 0.65, 0];

export const PRESETS: Record<PresetId, CameraPose> = {
  front34: { position: [3.0, 1.45, 3.6], target: CAR_CENTRE },
  side: { position: [4.7, 0.95, 0], target: CAR_CENTRE },
  rear34: { position: [-3.0, 1.5, -3.6], target: CAR_CENTRE },
  top: { position: [0.01, 6.4, 0], target: CAR_CENTRE }, // the car lies along the wide panel, nose to the left
};

const PITCH_MIN = (-10 * Math.PI) / 180;
const PITCH_MAX = (85 * Math.PI) / 180;

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const lerp = (a: Vec3, b: Vec3, t: number): Vec3 => add(a, scale(sub(b, a), t));

function slerpDir(a: Vec3, b: Vec3, t: number): Vec3 {
  const ua = scale(a, 1 / len(a));
  const ub = scale(b, 1 / len(b));
  const dot = Math.min(1, Math.max(-1, ua[0] * ub[0] + ua[1] * ub[1] + ua[2] * ub[2]));
  const omega = Math.acos(dot);
  if (omega < 1e-6) return lerp(ua, ub, t);
  const s = Math.sin(omega);
  return add(scale(ua, Math.sin((1 - t) * omega) / s), scale(ub, Math.sin(t * omega) / s));
}

/** Above and outboard of an opening, looking at it: the owner's "view above the door". */
export function aboveOpening(center: Vec3, outward: Vec3): CameraPose {
  const o = scale(outward, 1 / (len(outward) || 1));
  return { position: add(add(center, scale(o, 2.2)), [0, 2.6, 0]), target: center };
}

/** Target lerps; the position swings on a sphere around it, so the path never cuts through the car. */
export function lerpPose(a: CameraPose, b: CameraPose, t: number): CameraPose {
  if (t <= 0) return { position: [...a.position], target: [...a.target] };
  if (t >= 1) return { position: [...b.position], target: [...b.target] };
  const target = lerp(a.target, b.target, t);
  const da = sub(a.position, a.target);
  const db = sub(b.position, b.target);
  const r = len(da) + (len(db) - len(da)) * t;
  return { position: add(target, scale(slerpDir(da, db, t), r)), target };
}

/** Yaw around the vertical through the target, pitch clamped to [-10°, 85°]. */
export function orbitPose(p: CameraPose, dYaw: number, dPitch: number): CameraPose {
  const d = sub(p.position, p.target);
  const r = len(d);
  const yaw = Math.atan2(d[0], d[2]) + dYaw;
  const pitch = Math.min(PITCH_MAX, Math.max(PITCH_MIN, Math.asin(d[1] / r) + dPitch));
  const h = r * Math.cos(pitch);
  return { position: add(p.target, [h * Math.sin(yaw), r * Math.sin(pitch), h * Math.cos(yaw)]), target: [...p.target] };
}
