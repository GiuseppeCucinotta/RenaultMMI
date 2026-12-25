import { framingDistance, stageSupersample, type ModelId } from "@/lib/wireframe/props";
import type { QualityTier } from "@/lib/wireframe/quality";

import { PropStage } from "./props/PropStage";
import { WireframeCar } from "./WireframeCar";

/** A model idling on a canvas, whichever it is: what a screen needs to show one. */
export interface ModelHandle {
  resize(w: number, h: number): void;
  /** Stopped, the model holds still and costs nothing. */
  setRunning(on: boolean): void;
  dispose(): void;
}

/** The car seen whole from the front three-quarters, far enough to turn round inside the picture. */
const CAR_RADIUS_M = 2.2;
const CAR_CENTRE = [0, 0.65, 0] as const;
const CAR_FROM = [0.63, 0.17, 0.76] as const;        // unit direction from the car to the camera

/** Put a model on a canvas. Throws when the browser has no WebGL: the caller shows something else. */
/**
 * `tier` trades looks for speed: `high` (the default) draws every model at twice the size it is shown, for
 * clean thin lines; `medium` is the step down for the Raspberry Pi if that proves too much, `low` the floor.
 */
export function mountModel(canvas: HTMLCanvasElement, id: ModelId, tier: QualityTier = "high"): ModelHandle {
  if (id !== "car") {
    const stage = new PropStage(canvas, tier);
    stage.show(id);
    return stage;
  }
  const car = new WireframeCar(canvas);
  car.setQuality(tier);
  car.setSupersample(stageSupersample(window.devicePixelRatio, tier));
  let alive = true;
  let running = false;
  void car.load(new URL("models/grand_modus.glb", document.baseURI).href).then(() => {
    if (alive) car.setAutoRotate(running);
  }).catch((err: unknown) => console.error("car model:", err));
  return {
    resize(w, h) {
      car.resize(w, h);
      const d = framingDistance(CAR_RADIUS_M, 30, w / Math.max(1, h));
      car.setPose({ position: [CAR_CENTRE[0] + CAR_FROM[0] * d, CAR_CENTRE[1] + CAR_FROM[1] * d, CAR_CENTRE[2] + CAR_FROM[2] * d], target: [...CAR_CENTRE] });
    },
    setRunning(on) {
      running = on;
      car.setAutoRotate(on);
    },
    dispose() {
      alive = false;
      car.dispose();
    },
  };
}
