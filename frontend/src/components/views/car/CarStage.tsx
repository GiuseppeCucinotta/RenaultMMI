import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { useReducedMotion } from "framer-motion";

import { useShellPaused } from "@/context/shell-pause";
import { partTones, toneChanges, type StageTarget } from "@/lib/car/sections";
import type { VehicleScene } from "@/lib/car/vehicle";
import {
  LIGHT_IDS,
  OPENING_IDS,
  SENSOR_IDS,
  type PartId,
  type SensorBand,
  type SensorId,
} from "@/lib/wireframe/manifest";
import { stageSupersample } from "@/lib/wireframe/props";
import { resolveCarQuality, type QualityTier } from "@/lib/wireframe/quality";
import type { Tone } from "@/lib/wireframe/state";
import type { RenderStyle } from "@/lib/wireframe/style";
import { cn } from "@/lib/utils";
import { WireframeCar } from "@/wireframe/WireframeCar";

export interface CarStageProps {
  /**
   * Where the camera goes and what stands out. A new object flies the camera there, so the owner
   * must keep it stable between renders. `null` leaves the car as it is (the stage is hidden).
   */
  target: StageTarget | null;
  /** What the car itself is doing: open doors, lit lamps. */
  scene: VehicleScene;
  /** Parts to show as a problem, whatever the section makes stand out. */
  problems: readonly PartId[];
  /** What the picture is, for a screen reader. */
  label: string;
  /** Shown instead when the browser cannot draw the model. */
  fallback?: ReactNode;
  /** The step down if the Raspberry Pi cannot hold `high`. */
  quality?: QualityTier;
  /** Amber wireframe or shaded solid silver bodywork. */
  renderStyle?: RenderStyle;
  /** Optional parking sensor bands (`sensor_rear_1..4`) to light on the 3D model. */
  sensors?: Partial<Record<SensorId, SensorBand | null>>;
  /** Pause the render loop while the stage is hidden. */
  paused?: boolean;
  className?: string;
}

const DEFAULT_CAR_QUALITY = resolveCarQuality(import.meta.env.VITE_CAR_QUALITY);

/**
 * The owner's car, live, filling its box: one model for the whole Car app. Sections move its
 * camera and choose what stands out; the vehicle state opens its doors, lights its lamps and marks
 * what is wrong. A finger (or a pressed button) turns it unless the section's picture is `still`;
 * there is no wheel handling.
 *
 * Thin lines break up and stair-step at one canvas pixel per screen pixel, so the car is drawn
 * larger than it is shown (`stageSupersample`: twice over at `high`) and scaled down.
 */
export function CarStage({
  target,
  scene,
  problems,
  label,
  fallback = null,
  quality = DEFAULT_CAR_QUALITY,
  renderStyle = "wireframe",
  sensors,
  paused = false,
  className,
}: CarStageProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const carRef = useRef<WireframeCar | null>(null);
  const placed = useRef(false);
  const tones = useRef<Map<PartId, Tone>>(new Map());
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const shellPaused = useShellPaused();
  const effectivePaused = paused || shellPaused;
  const reducedMotion = Boolean(useReducedMotion());
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const turnable = target !== null && !target.still;

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas) return;
    let car: WireframeCar;
    try {
      car = new WireframeCar(canvas);
    } catch {
      setFailed(true);                                // no WebGL here: the fallback stands in
      return;
    }
    let alive = true;
    carRef.current = car;
    car.setQuality(quality);
    car.setSupersample(stageSupersample(window.devicePixelRatio, quality));
    // a hidden stage measures 0 × 0: keep the last real size instead of collapsing the picture
    const fit = () => {
      if (host.clientWidth > 0 && host.clientHeight > 0) car.resize(host.clientWidth, host.clientHeight);
    };
    const observer = new ResizeObserver(fit);
    observer.observe(host);
    fit();
    car.load(new URL("models/grand_modus.glb", document.baseURI).href).then(
      () => {
        if (alive) setReady(true);
      },
      (err: unknown) => {
        console.error("car model:", err);
        if (alive) setFailed(true);
      },
    );
    return () => {
      alive = false;
      observer.disconnect();
      carRef.current = null;
      placed.current = false;
      tones.current = new Map();
      setReady(false);
      car.dispose();
    };
  }, [quality]);

  useEffect(() => {
    carRef.current?.setPaused(effectivePaused);
  }, [effectivePaused, quality]);

  useEffect(() => {
    carRef.current?.setRenderStyle(renderStyle);
  }, [renderStyle, quality]);

  useEffect(() => {
    const car = carRef.current;
    if (!ready || !car || !target) return;
    // the first view is simply there; later ones are flown to, unless motion is unwelcome
    if (placed.current && !reducedMotion) car.flyTo(target.pose);
    else car.setPose(target.pose);
    placed.current = true;
  }, [ready, target, reducedMotion]);

  const highlight = target?.highlight;
  useEffect(() => {
    const car = carRef.current;
    if (!ready || !car || !highlight) return;
    const next = partTones(highlight, problems);
    for (const [id, tone] of toneChanges(tones.current, next)) car.setHighlight([id], tone);
    tones.current = next;
  }, [ready, highlight, problems]);

  useEffect(() => {
    const car = carRef.current;
    if (!ready || !car) return;
    for (const id of OPENING_IDS) car.setOpen(id, scene.open[id]);
    for (const id of LIGHT_IDS) car.setLight(id, scene.lights[id]);
    car.setSteer(scene.steerRadians);
  }, [ready, scene]);

  useEffect(() => {
    const car = carRef.current;
    if (!ready || !car) return;
    for (const id of SENSOR_IDS) {
      car.setSensorBand(id, sensors?.[id] ?? null);
    }
  }, [ready, sensors]);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!turnable || (event.pointerType === "mouse" && event.button !== 0)) return;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const from = drag.current;
    if (!from || from.id !== event.pointerId) return;
    carRef.current?.orbit(event.clientX - from.x, event.clientY - from.y);
    drag.current = { id: from.id, x: event.clientX, y: event.clientY };
  };
  const endDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };

  if (failed) return <>{fallback}</>;
  return (
    <div
      ref={hostRef}
      role="img"
      aria-label={label}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      className={cn("relative select-none", turnable && "cursor-grab touch-none active:cursor-grabbing", className)}
    >
      <canvas
        ref={canvasRef}
        className={cn("block h-full w-full transition-opacity duration-500", ready ? "opacity-100" : "opacity-0")}
      />
    </div>
  );
}
