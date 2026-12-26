/** Quality tiers and the level of detail that fits the car's size on screen (pure). */
import type { BloomRes, GridDensity } from "./style";

export type QualityTier = "high" | "medium" | "low";
export const QUALITY_TIERS: readonly QualityTier[] = ["high", "medium", "low"];

/** `medium` is the starting point for the Raspberry Pi 5; `low` drops the glow altogether. */
export const QUALITY: Record<QualityTier, { pixelRatioCap: number; bloomRes: BloomRes; gridDensity: GridDensity }> = {
  high: { pixelRatioCap: 1.5, bloomRes: "half", gridDensity: "full" },
  medium: { pixelRatioCap: 1, bloomRes: "quarter", gridDensity: "full" },
  low: { pixelRatioCap: 1, bloomRes: "off", gridDensity: "half" },
};

/** How much of the drawing is worth showing: a small car gets half the grid and no small details. */
export type DetailLevel = "small" | "medium" | "large";

export function detailLevel(canvasHeightPx: number): DetailLevel {
  if (canvasHeightPx < 300) return "small";
  return canvasHeightPx < 600 ? "medium" : "large";
}

const ORDER: GridDensity[] = ["off", "half", "full"];

/** The section grid at a detail level: never denser than the style asks for. */
export function gridAt(level: DetailLevel, wanted: GridDensity): GridDensity {
  const cap: GridDensity = level === "small" ? "half" : "full";
  return ORDER[Math.min(ORDER.indexOf(cap), ORDER.indexOf(wanted))];
}

/** Small details (lamp internals, defroster, badges) only read from the medium size up. */
export function detailLinesAt(level: DetailLevel): boolean {
  return level !== "small";
}

/** Avoid stacking 4x MSAA on top of supersampling (16x samples/pixel on Pi 5 VideoCore VII). */
export function bloomMsaaSamples(tier: QualityTier, supersample: number): number {
  return supersample > 1 || tier !== "high" ? 0 : 4;
}

/** Validate a quality tier string (e.g. from `VITE_CAR_QUALITY`), defaulting to `"high"`. */
export function resolveCarQuality(raw: string | undefined): QualityTier {
  if (raw && (QUALITY_TIERS as readonly string[]).includes(raw)) return raw as QualityTier;
  return "high";
}
