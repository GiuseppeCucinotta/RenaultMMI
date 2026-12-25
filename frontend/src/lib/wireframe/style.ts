/** Styling for the car model (pure). Colours: the amber scale of DESIGN.md (HSL 38°). */

/** How the same model is drawn: amber lines over a see-through body, or a lit silver car. */
export type RenderStyle = "wireframe" | "solid";
export const RENDER_STYLES: readonly RenderStyle[] = ["wireframe", "solid"];

export type WireRole = "edges" | "grid" | "opening" | "detail" | "zone";
export type BloomRes = "full" | "half" | "quarter" | "off";
export type GridDensity = "full" | "half" | "off";

export interface WireStyle {
  edgeOpacity: number;
  gridOpacity: number;
  openingOpacity: number;
  detailOpacity: number;
  edgeWidthPx: number;
  gridWidthPx: number;
  /** Amber glow where the body turns away from the camera. The spike used 0.9: the owner wants it softer. */
  rimStrength: number;
  bloomStrength: number;
  bloomRes: BloomRes;
  gridDensity: GridDensity;
}

export const AMBER = {
  400: "#faab23", // hsl(38 96% 56%)
  500: "#f59f0a", // hsl(38 92% 50%)
  600: "#db8c06", // hsl(38 95% 44%)
} as const;

export const DEFAULT_STYLE: WireStyle = {
  edgeOpacity: 0.85,
  gridOpacity: 0.36,
  openingOpacity: 0.45,
  detailOpacity: 0.55,
  edgeWidthPx: 1.6,
  gridWidthPx: 1.0,
  rimStrength: 0.35,
  bloomStrength: 0.4,
  bloomRes: "half",
  gridDensity: "full",
};

/** The glb names its line sets `edges`, `grid_a`, `grid_b`, `opening`, `detail`; anything else is not a line set. */
export function parseLineRole(wireRole: unknown): { role: WireRole; gridSet?: "a" | "b" } | null {
  if (wireRole === "grid_a") return { role: "grid", gridSet: "a" };
  if (wireRole === "grid_b") return { role: "grid", gridSet: "b" };
  if (wireRole === "edges" || wireRole === "opening" || wireRole === "detail" || wireRole === "zone") return { role: wireRole };
  return null;
}

export function roleStyle(role: WireRole, s: WireStyle): { color: string; opacity: number; widthPx: number } {
  switch (role) {
    case "edges":
      return { color: AMBER[400], opacity: s.edgeOpacity, widthPx: s.edgeWidthPx };
    case "grid":
      return { color: AMBER[500], opacity: s.gridOpacity, widthPx: s.gridWidthPx };
    case "opening":
      return { color: AMBER[500], opacity: s.openingOpacity, widthPx: s.edgeWidthPx * 0.8 };
    case "detail":
      return { color: AMBER[500], opacity: s.detailOpacity, widthPx: s.gridWidthPx };
    case "zone":
      return { color: AMBER[400], opacity: 0.9, widthPx: s.edgeWidthPx };
  }
}

export function gridSetVisible(set: "a" | "b", density: GridDensity): boolean {
  return density === "full" || (density === "half" && set === "a");
}

export function bloomScale(res: BloomRes): number {
  return { full: 1, half: 0.5, quarter: 0.25, off: 0 }[res];
}

// ---------------------------------------------------------------- solid style

/**
 * One surface material of the solid car. `color` is the base colour (sRGB hex); `gloss` is how much
 * of the studio it mirrors (clear coat, glass); `metal` is the broad sparkle of metallic paint;
 * `emissive` is how much it glows by itself. `sharp` says whether the mirror image is in focus (1,
 * for glass) or blurred (0, for curved painted panels, whose mesh is too coarse for a true mirror).
 */
export interface SolidLook {
  color: string;
  gloss: number;
  sharp: number;
  metal: number;
  emissive: number;
}

const UNKNOWN_SOLID: SolidLook = { color: "#8a8d90", gloss: 0.2, sharp: 0, metal: 0, emissive: 0 };

/** Keyed by the glb's material names. The owner's car is silver; the rest is kept quiet and dark. */
export const SOLID_LOOKS: Record<string, SolidLook> = {
  paint: { color: "#a9aeb3", gloss: 0.55, sharp: 0, metal: 0.5, emissive: 0 },
  glass: { color: "#090c10", gloss: 0.55, sharp: 1, metal: 0, emissive: 0 },
  trim: { color: "#141516", gloss: 0.12, sharp: 0, metal: 0, emissive: 0 },
  dark: { color: "#070707", gloss: 0.03, sharp: 0, metal: 0, emissive: 0 },
  lens: { color: "#c9c9c6", gloss: 0.9, sharp: 1, metal: 0.3, emissive: 0.05 },
  tyre: { color: "#0e0e0f", gloss: 0.04, sharp: 0, metal: 0, emissive: 0 },
  rim: { color: "#b4b8bc", gloss: 0.5, sharp: 0, metal: 0.7, emissive: 0 },
  disc: { color: "#63676b", gloss: 0.5, sharp: 0, metal: 0.6, emissive: 0 },
  plate: { color: "#d8d8d2", gloss: 0.25, sharp: 0, metal: 0, emissive: 0 },
  reflector: { color: "#c9cdd1", gloss: 0.9, sharp: 1, metal: 0.7, emissive: 0.04 },
  lamp: { color: "#9aa0a6", gloss: 0.9, sharp: 1, metal: 0.7, emissive: 0 },
  lens_indicator: { color: "#c9c9c6", gloss: 0.9, sharp: 1, metal: 0.3, emissive: 0.05 },
  lens_amber: { color: "#c9781a", gloss: 0.8, sharp: 1, metal: 0.2, emissive: 0.10 },
  lens_red: { color: "#b01616", gloss: 0.8, sharp: 1, metal: 0.2, emissive: 0.10 },
  sensor: { color: "#3a3c3f", gloss: 0.2, sharp: 0, metal: 0, emissive: 0 },
  chrome: { color: "#d4d7da", gloss: 1.0, sharp: 1, metal: 0.9, emissive: 0 },
  zone: { color: "#f59e0b", gloss: 0, sharp: 0, metal: 0, emissive: 0.6 },
};

export function solidLook(material: string): SolidLook {
  return SOLID_LOOKS[material] ?? UNKNOWN_SOLID;
}

/**
 * What a line set looks like in a render style. In the solid car only the panel gaps and small
 * details are drawn, dark and thin; the section grid belongs to the wireframe alone.
 */
export function lineLook(
  role: WireRole,
  s: WireStyle,
  render: RenderStyle,
): { color: string; opacity: number; widthPx: number; visible: boolean; glow: boolean } {
  if (render === "wireframe") return { ...roleStyle(role, s), visible: true, glow: true };
  const visible = role === "edges" || role === "detail" || role === "zone";
  return { color: "#1b1c1e", opacity: role === "edges" ? 0.75 : 0.5, widthPx: role === "edges" ? 1.3 : 1.0, visible, glow: false };
}
