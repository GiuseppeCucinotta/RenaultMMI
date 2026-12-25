/** Dev-only: every model a screen can show, side by side (`?only=phone`, `?still=1`, `?tier=high`). */
import { isModelId, MODEL_IDS } from "@/lib/wireframe/props";
import { QUALITY_TIERS, type QualityTier } from "@/lib/wireframe/quality";

import { mountModel } from "./stage";

const params = new URLSearchParams(location.search);
const only = params.get("only");
const tier = QUALITY_TIERS.find((t) => t === params.get("tier")) ?? ("high" satisfies QualityTier);
const grid = document.getElementById("grid")!;

for (const id of MODEL_IDS.filter((m) => !isModelId(only) || m === only)) {
  const figure = document.createElement("figure");
  const box = document.createElement("div");
  const canvas = document.createElement("canvas");
  const caption = document.createElement("figcaption");
  caption.textContent = id;
  box.append(canvas);
  figure.append(box, caption);
  grid.append(figure);
  const stage = mountModel(canvas, id, tier);
  stage.resize(box.clientWidth, box.clientHeight);
  stage.setRunning(params.get("still") !== "1");
}
