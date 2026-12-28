import { useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useReducedMotion } from "framer-motion";

import { SettingsContext } from "@/context/settings";
import { useShellPaused } from "@/context/shell-pause";
import { isModelId } from "@/lib/wireframe/props";
import { resolveCarQuality, type QualityTier } from "@/lib/wireframe/quality";
import { cn } from "@/lib/utils";
import { mountModel, type ModelHandle } from "@/wireframe/stage";

export interface ModelStageProps {
  /** Which model, by its id; an id nobody knows shows `fallback`. */
  model: string | undefined;
  /** What the picture is, for a screen reader. */
  label: string;
  /** Shown instead when the model is unknown or the browser cannot draw it. */
  fallback?: ReactNode;
  /** Optional quality override; defaults to `system.graphicsQuality` when inside `<SettingsProvider>`. */
  quality?: QualityTier;
  /** Pause the WebGL animation loop without disposing the context (e.g. while covered by a subpage). */
  paused?: boolean;
  className?: string;
}

/**
 * An amber wireframe model idling in its box: it fills its parent, moves slightly, holds still when
 * the system asks for reduced motion, `paused` is true, or the page is hidden, and is not interactive.
 */
export function ModelStage({ model, label, fallback = null, quality, paused = false, className }: ModelStageProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<ModelHandle | null>(null);
  const shellPaused = useShellPaused();
  const effectivePaused = paused || shellPaused;
  const pausedRef = useRef(effectivePaused);
  pausedRef.current = effectivePaused;
  const settings = useContext(SettingsContext);
  const reducedMotion = Boolean(useReducedMotion());
  const [failed, setFailed] = useState<string | null>(null);
  const known = isModelId(model) ? model : null;
  const effectiveQuality =
    quality ??
    resolveCarQuality(
      typeof settings?.values.system?.graphicsQuality === "string"
        ? settings.values.system.graphicsQuality
        : undefined,
    );

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas || !known) return;
    let handle: ModelHandle;
    try {
      handle = mountModel(canvas, known, effectiveQuality);
    } catch {
      setFailed(known);                              // no WebGL here: the fallback stands in
      return;
    }
    stageRef.current = handle;
    const fit = () => {
      if (host.clientWidth > 0 && host.clientHeight > 0) {
        handle.resize(host.clientWidth, host.clientHeight);
      }
    };
    const sync = () => handle.setRunning(!pausedRef.current && !reducedMotion && !document.hidden);
    const observer = new ResizeObserver(fit);
    observer.observe(host);
    document.addEventListener("visibilitychange", sync);
    fit();
    sync();
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", sync);
      stageRef.current = null;
      handle.dispose();
    };
  }, [known, reducedMotion, effectiveQuality]);

  useEffect(() => {
    stageRef.current?.setRunning(!effectivePaused && !reducedMotion && !document.hidden);
  }, [effectivePaused, reducedMotion]);

  if (!known || failed === known) return <>{fallback}</>;
  return (
    <div ref={hostRef} role="img" aria-label={label} className={cn("pointer-events-none relative", className)}>
      <canvas key={`${known}:${effectiveQuality}`} ref={canvasRef} className="block h-full w-full" />
    </div>
  );
}
