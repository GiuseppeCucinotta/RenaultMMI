import { useEffect, useRef, useState } from "react";

import { stepSmoothedValue } from "@/lib/car/sport";

export interface SmoothedValuesOptions {
  /** Exponential smoothing time constant in milliseconds (default `155`). */
  tauMs?: number;
  /** Snap tolerance per channel before stopping the animation loop (default `0.05`). */
  epsilon?: number;
  /** Jump straight to targets without animation (e.g. `prefers-reduced-motion`). */
  instant?: boolean;
}

/**
 * Smoothly interpolates a fixed-length tuple of numbers toward `targets` on `requestAnimationFrame`,
 * automatically stopping the loop once every channel settles (0% idle CPU).
 */
export function useSmoothedValues<T extends readonly number[]>(
  targets: T,
  { tauMs = 155, epsilon = 0.05, instant = false }: SmoothedValuesOptions = {},
): readonly number[] {
  const [values, setValues] = useState<readonly number[]>(() => [...targets]);
  const currentRef = useRef<number[]>([...targets]);
  const targetsRef = useRef<readonly number[]>(targets);
  targetsRef.current = targets;

  const rafRef = useRef(0);
  const lastRef = useRef(0);

  // Trigger the animation loop whenever any target diverges from the current displayed value.
  const targetKey = targets.join(",");

  useEffect(() => {
    const nextTargets = targetsRef.current;

    if (instant) {
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
      currentRef.current = [...nextTargets];
      setValues([...nextTargets]);
      return;
    }

    const needsWork = nextTargets.some(
      (target, i) => Math.abs(target - (currentRef.current[i] ?? target)) > epsilon,
    );
    if (!needsWork || rafRef.current) return;

    lastRef.current = 0;
    const tick = (now: number) => {
      const dt = lastRef.current ? now - lastRef.current : 16;
      lastRef.current = now;

      const latest = targetsRef.current;
      let allSettled = true;
      const stepped = latest.map((target, i) => {
        const result = stepSmoothedValue(currentRef.current[i] ?? target, target, dt, tauMs, epsilon);
        if (!result.settled) allSettled = false;
        return result.value;
      });

      currentRef.current = stepped;
      setValues(stepped);

      if (allSettled) {
        rafRef.current = 0;
      } else {
        rafRef.current = requestAnimationFrame(tick);
      }
    };

    rafRef.current = requestAnimationFrame(tick);
  }, [targetKey, tauMs, epsilon, instant]);

  useEffect(() => {
    return () => {
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
    };
  }, []);

  return instant ? targets : values;
}
