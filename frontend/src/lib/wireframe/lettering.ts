/** What is printed on a model, drawn as strokes (pure): the few figures and capitals the models need. */

import type { Vec3 } from "./types";

type Pt = readonly [number, number];

interface Glyph {
  /** How wide it is, the height of a capital being 1. */
  w: number;
  strokes: readonly (readonly Pt[])[];
}

/** Part of an ellipse, from one angle to another (degrees, anticlockwise when `to` is the larger). */
function arc(cx: number, cy: number, rx: number, ry: number, from: number, to: number, n = 8): Pt[] {
  return Array.from({ length: n + 1 }, (_, i): Pt => {
    const a = ((from + ((to - from) * i) / n) * Math.PI) / 180;
    return [cx + rx * Math.cos(a), cy + ry * Math.sin(a)];
  });
}

const GLYPHS: Record<string, Glyph> = {
  "1": { w: 0.46, strokes: [[[0.06, 0.74], [0.32, 1], [0.32, 0]]] },
  "2": { w: 0.6, strokes: [[...arc(0.3, 0.72, 0.26, 0.28, 165, -35), [0.04, 0], [0.58, 0]]] },
  "3": { w: 0.58, strokes: [[...arc(0.28, 0.75, 0.23, 0.25, 150, -90), ...arc(0.28, 0.25, 0.27, 0.25, 90, -150).slice(1)]] },
  "4": { w: 0.64, strokes: [[[0.46, 0], [0.46, 1], [0.02, 0.3], [0.62, 0.3]]] },
  "5": { w: 0.6, strokes: [[[0.52, 1], [0.12, 1], [0.08, 0.56], ...arc(0.28, 0.3, 0.28, 0.3, 125, -150)]] },
  "6": { w: 0.6, strokes: [[...arc(0.38, 0.6, 0.35, 0.4, 60, 180), ...arc(0.3, 0.3, 0.27, 0.3, 180, -180, 14)]] },
  S: { w: 0.6, strokes: [[...arc(0.3, 0.75, 0.25, 0.25, 30, 270), ...arc(0.3, 0.25, 0.27, 0.25, 90, -150).slice(1)]] },
  R: { w: 0.62, strokes: [[[0.06, 0], [0.06, 1], [0.34, 1], ...arc(0.34, 0.75, 0.22, 0.25, 90, -90).slice(1), [0.06, 0.5]], [[0.3, 0.5], [0.58, 0]]] },
  C: { w: 0.64, strokes: [arc(0.34, 0.5, 0.3, 0.5, 45, 315, 12)] },
  M: { w: 0.8, strokes: [[[0.06, 0], [0.06, 1], [0.4, 0.3], [0.74, 1], [0.74, 0]]] },
  O: { w: 0.7, strokes: [arc(0.35, 0.5, 0.3, 0.5, 0, 360, 16)] },
  D: { w: 0.66, strokes: [[[0.06, 0], [0.06, 1], [0.26, 1], ...arc(0.26, 0.5, 0.34, 0.5, 90, -90).slice(1), [0.06, 0]]] },
  E: { w: 0.56, strokes: [[[0.5, 1], [0.06, 1], [0.06, 0], [0.5, 0]], [[0.06, 0.52], [0.42, 0.52]]] },
};

/** The space between two characters, the height of a capital being 1. */
const GAP = 0.18;

/** Every character there is a drawing for. */
export const LETTERS: readonly string[] = Object.keys(GLYPHS);

/** How wide a line of text is when its capitals are `size` high. */
export function textWidth(text: string, size: number): number {
  let w = Math.max(0, text.length - 1) * GAP;
  for (const ch of text) w += glyph(ch).w;
  return w * size;
}

/**
 * A line of text as loose strokes (x y z of both ends, one after the other), upright in the plane at
 * `centre[2]` and centred on `centre`, its capitals `size` high. A character with no drawing is a mistake.
 */
export function lettering(text: string, size: number, centre: Vec3): number[] {
  const pairs: number[] = [];
  let x = centre[0] - textWidth(text, size) / 2;
  const y = centre[1] - size / 2;
  for (const ch of text) {
    const g = glyph(ch);
    for (const stroke of g.strokes) {
      for (let i = 0; i < stroke.length - 1; i++) {
        pairs.push(x + stroke[i][0] * size, y + stroke[i][1] * size, centre[2], x + stroke[i + 1][0] * size, y + stroke[i + 1][1] * size, centre[2]);
      }
    }
    x += (g.w + GAP) * size;
  }
  return pairs;
}

function glyph(ch: string): Glyph {
  const g = GLYPHS[ch];
  if (!g) throw new Error(`lettering: no drawing for "${ch}"`);
  return g;
}
