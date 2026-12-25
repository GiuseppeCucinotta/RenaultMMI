/** What the car is showing — lamps, highlights, sensor bands — turned into looks for its lines and surfaces (pure). */
import type { SensorBand } from "./manifest";
import type { RenderStyle } from "./style";

/** How a part stands out: not at all, as the thing being talked about, or as a problem. */
export type Tone = "normal" | "accent" | "warning";

export const TONE_COLOR: Record<Exclude<Tone, "normal">, string> = { accent: "#fcd34d", warning: "#ef4444" };
/** A parking-sensor band gets hotter as the obstacle gets closer. */
export const BAND_COLOR: Record<SensorBand, string> = { far: "#f59e0b", mid: "#f97316", near: "#ef4444" };
/** Full lock of the front wheels (about 35°). */
export const MAX_STEER_RAD = 0.61;

export interface PartShow {
  /** 0 = lamp off … 1 = fully lit. Only lights have a level. */
  level: number;
  tone: Tone;
  /** Set on a sensor band: which one it is. */
  band?: SensorBand;
}

export interface SurfaceShow {
  /** Solid style: added to the material's own glow. */
  emissiveBoost: number;
  /** Solid style: a colour washed over the surface, and how much of it. */
  tint: string | null;
  tintAmount: number;
  /** Wireframe style: a translucent fill instead of the invisible occluder. */
  fill: { color: string; opacity: number } | null;
}

export function clampLevel(level: number): number {
  return Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0;
}

export function clampSteer(radians: number): number {
  return Number.isFinite(radians) ? Math.min(MAX_STEER_RAD, Math.max(-MAX_STEER_RAD, radians)) : 0;
}

/** The colour a lamp shines in, from the material of its lens (`lens_indicator`: clear plastic, amber light). */
export function lampColor(material: string): string {
  if (material === "lens_red") return "#ef4444";
  if (material === "lens_amber" || material === "lens_indicator") return "#f59e0b";
  return "#fff4d6";
}

export function surfaceShow(p: PartShow, material: string, render: RenderStyle): SurfaceShow {
  const none: SurfaceShow = { emissiveBoost: 0, tint: null, tintAmount: 0, fill: null };
  if (p.band) {
    const color = BAND_COLOR[p.band];
    return render === "solid" ? { ...none, emissiveBoost: 0.5, tint: color, tintAmount: 0.9 } : { ...none, fill: { color, opacity: 0.5 } };
  }
  // a problem shows over everything; a lit lamp keeps its own light even while it is being pointed at
  if (p.tone !== "warning" && p.level > 0) {
    // a clear lens over a coloured bulb takes the bulb's colour while it is lit
    const bulb = material === "lens_indicator" ? { tint: lampColor(material), tintAmount: 0.75 * p.level } : {};
    return render === "solid"
      ? { ...none, emissiveBoost: 1.5 * p.level, ...bulb }
      : { ...none, fill: { color: lampColor(material), opacity: 0.15 + 0.45 * p.level } };
  }
  if (p.tone !== "normal") {
    const color = TONE_COLOR[p.tone];
    const strong = p.tone === "warning";
    return render === "solid"
      ? { ...none, tint: color, tintAmount: strong ? 0.6 : 0.45 }
      : { ...none, fill: { color, opacity: strong ? 0.3 : 0.16 } };
  }
  return none;
}

/** A colour that replaces the line's own (null = keep it) and a factor on its opacity and width. */
export function lineShow(p: PartShow, material: string): { color: string | null; boost: number } {
  if (p.band) return { color: BAND_COLOR[p.band], boost: 1 };
  if (p.tone !== "warning" && p.level > 0) return { color: lampColor(material), boost: 1 + 0.4 * p.level };
  if (p.tone !== "normal") return { color: TONE_COLOR[p.tone], boost: 1.4 };
  return { color: null, boost: 1 };
}

/** Wireframe only: a highlighted part shows through whatever is in front of it (a wheel under the body, seen from above). */
export function showsThrough(p: PartShow, render: RenderStyle): boolean {
  return render === "wireframe" && p.tone !== "normal" && !p.band;
}

/** Nothing on screen is changing, so the next frame would be identical: skip drawing it. */
export function isIdle(a: { dirty: boolean; flying: boolean; autoRotate: boolean; openingsMoving: boolean; benchmarking: boolean }): boolean {
  return !(a.dirty || a.flying || a.autoRotate || a.openingsMoving || a.benchmarking);
}

/** Normalised device coordinates (−1…1, z in clip space) → CSS pixels on the canvas. */
export function toScreen(ndc: [number, number, number], width: number, height: number): { x: number; y: number; visible: boolean } {
  const visible = ndc.every(Number.isFinite) && Math.abs(ndc[0]) <= 1 && Math.abs(ndc[1]) <= 1 && ndc[2] > -1 && ndc[2] < 1;
  return { x: ((ndc[0] + 1) / 2) * width, y: ((1 - ndc[1]) / 2) * height, visible };
}
