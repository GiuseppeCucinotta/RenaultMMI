/** The small animated models shown beside a screen (pure): which exist, how they idle, how they are framed. */

import { QUALITY, type QualityTier } from "./quality";
import type { BloomRes } from "./style";

export const PROP_IDS = ["screen", "speaker", "phone", "fuel_pump", "circuit", "radio", "audio_rig"] as const;
export type PropId = (typeof PROP_IDS)[number];

/** Every model a screen can ask for by name: the props and the car itself. */
export const MODEL_IDS = [...PROP_IDS, "car"] as const;
export type ModelId = (typeof MODEL_IDS)[number];

export function isModelId(id: unknown): id is ModelId {
  return typeof id === "string" && (MODEL_IDS as readonly string[]).includes(id);
}

/**
 * How many canvas pixels a small stage draws per CSS pixel. A model in a small box is all thin lines, so
 * it is drawn larger than the screen shows it and scaled down: twice over for `high` (three canvas
 * pixels at most), one and a half times for `medium`, never for `low`. Lines keep their width on screen.
 */
export function stagePixelRatio(devicePixelRatio: number, tier: QualityTier): number {
  const dpr = Math.max(1, devicePixelRatio);
  if (tier === "low") return 1;
  return tier === "high" ? Math.min(3, dpr * 2) : Math.min(2, dpr * 1.5);
}

/** The same thing as a factor on top of the renderer's own pixel ratio: what `WireframeCar.setSupersample` takes. */
export function stageSupersample(devicePixelRatio: number, tier: QualityTier): number {
  const dpr = Math.max(1, devicePixelRatio);
  return stagePixelRatio(dpr, tier) / Math.min(dpr, QUALITY[tier].pixelRatioCap);
}

/** The glow of a small stage, as a share of what it draws: the oversampling pays for a finer one. */
export function stageBloomRes(tier: QualityTier): BloomRes {
  return tier === "low" ? "quarter" : "half";
}

/** Props move slowly: 30 pictures a second is plenty, and half the work for the Pi. */
export const PROP_FRAME_MS = 1000 / 30;

/**
 * Whether to draw now. A stage that is not running (reduced motion, hidden page) still draws once,
 * so it shows its model at rest instead of nothing.
 */
export function frameDue(sinceLastMs: number, running: boolean, drawnOnce: boolean): boolean {
  if (!drawnOnce) return true;
  return running && sinceLastMs >= PROP_FRAME_MS - 1;
}

/** 0 … 1, again and again every `period` seconds. */
export function loop(t: number, period: number): number {
  return (((t % period) + period) % period) / period;
}

/** 0 → 1 → 0, smoothly, every `period` seconds. */
export function pulse(t: number, period: number): number {
  return 0.5 - 0.5 * Math.cos((2 * Math.PI * t) / period);
}

export interface Sway {
  yaw: number;
  pitch: number;
  lift: number;
}

/**
 * How a model drifts while nothing happens: a slow turn to and fro, a slight nod, a slight bob.
 * Three unrelated periods, so the movement does not visibly repeat. Radians and model units.
 */
export function idleSway(t: number): Sway {
  return {
    yaw: 0.30 * Math.sin((2 * Math.PI * t) / 11),
    pitch: 0.05 * Math.sin((2 * Math.PI * t) / 7.3 + 1.1),
    lift: 0.03 * Math.sin((2 * Math.PI * t) / 5.1 + 0.4),
  };
}

/** How far the camera stands so a sphere of `radius` fits the picture, whichever way it is narrower. */
export function framingDistance(radius: number, fovDeg: number, aspect: number, margin = 1.08): number {
  const half = (fovDeg * Math.PI) / 360;
  const narrow = aspect >= 1 ? half : Math.atan(Math.tan(half) * aspect);
  return (radius * margin) / Math.sin(narrow);
}

/** The point a fraction `u` (0 … 1) of the way along a polyline. */
export function pointAlong(points: readonly (readonly [number, number, number])[], u: number): [number, number, number] {
  const lengths = points.slice(1).map((p, i) => Math.hypot(p[0] - points[i][0], p[1] - points[i][1], p[2] - points[i][2]));
  let left = Math.min(1, Math.max(0, u)) * lengths.reduce((a, b) => a + b, 0);
  for (let i = 0; i < lengths.length; i++) {
    if (left <= lengths[i] || i === lengths.length - 1) {
      const k = lengths[i] > 0 ? Math.min(1, left / lengths[i]) : 0;
      const a = points[i];
      const b = points[i + 1];
      return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
    }
    left -= lengths[i];
  }
  return [points[0][0], points[0][1], points[0][2]];
}
