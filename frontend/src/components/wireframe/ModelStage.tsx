import { useEffect, useRef, useState, type ReactNode } from "react";
import { useReducedMotion } from "framer-motion";

import { isModelId } from "@/lib/wireframe/props";
import { cn } from "@/lib/utils";
import { mountModel } from "@/wireframe/stage";

export interface ModelStageProps {
  /** Which model, by its id; an id nobody knows shows `fallback`. */
  model: string | undefined;
  /** What the picture is, for a screen reader. */
  label: string;
  /** Shown instead when the model is unknown or the browser cannot draw it. */
  fallback?: ReactNode;
  className?: string;
}

/**
 * An amber wireframe model idling in its box: it fills its parent, moves slightly, holds still when
 * the system asks for reduced motion or the page is hidden, and is not interactive.
 */
export function ModelStage({ model, label, fallback = null, className }: ModelStageProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const reducedMotion = Boolean(useReducedMotion());
  const [failed, setFailed] = useState<string | null>(null);
  const known = isModelId(model) ? model : null;

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas || !known) return;
    let handle;
    try {
      handle = mountModel(canvas, known);
    } catch {
      setFailed(known);                              // no WebGL here: the fallback stands in
      return;
    }
    const stage = handle;
    const fit = () => stage.resize(host.clientWidth, host.clientHeight);
    const sync = () => stage.setRunning(!reducedMotion && !document.hidden);
    const observer = new ResizeObserver(fit);
    observer.observe(host);
    document.addEventListener("visibilitychange", sync);
    fit();
    sync();
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", sync);
      stage.dispose();
    };
  }, [known, reducedMotion]);

  if (!known || failed === known) return <>{fallback}</>;
  return (
    <div ref={hostRef} role="img" aria-label={label} className={cn("pointer-events-none relative", className)}>
      <canvas key={known} ref={canvasRef} className="block h-full w-full" />
    </div>
  );
}
