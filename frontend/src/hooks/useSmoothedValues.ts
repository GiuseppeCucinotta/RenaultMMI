import { useEffect, useRef, useState } from "react";

import { stepSmoothedValue } from "@/lib/math";

const DEFAULT_EPSILON = 0.05;

export interface SmoothedValuesOptions {
  /** Exponential smoothing time constant in milliseconds (default `155`). */
  tauMs?: number;
  /** Snap tolerance (shared or per-channel) before stopping the animation loop (default `0.05`). */
  epsilon?: number | readonly number[];
  /** Jump straight to targets without animation (e.g. `prefers-reduced-motion`). */
  instant?: boolean;
  /** Optional React render throttle in frames per second while physics continues smoothly. */
  maxFps?: number;
}

/** Resolves the snap tolerance for channel `index` from a scalar or per-channel epsilon option. */
export function epsilonFor(
  epsilon: number | readonly number[] | undefined,
  index: number,
): number {
  if (typeof epsilon === "number") return epsilon;
  if (epsilon !== undefined) {
    const value = epsilon[index];
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return DEFAULT_EPSILON;
}

function sameNumbers(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (!Object.is(a[i], b[i])) return false;
  }
  return true;
}

/**
 * Smoothly interpolates a fixed-length tuple of numbers toward `targets` on `requestAnimationFrame`,
 * automatically stopping the loop once every channel settles (0% idle CPU).
 */
export function useSmoothedValues<T extends readonly number[]>(
  targets: T,
  { tauMs = 155, epsilon = DEFAULT_EPSILON, instant = false, maxFps }: SmoothedValuesOptions = {},
): readonly number[] {
  const [values, setValues] = useState<readonly number[]>(() => [...targets]);
  const currentRef = useRef<number[]>([...targets]);

  const stableTargetsRef = useRef<readonly number[]>(targets);
  if (!sameNumbers(stableTargetsRef.current, targets)) {
    stableTargetsRef.current = targets;
  }
  const stableTargets = stableTargetsRef.current;

  const targetsRef = useRef<readonly number[]>(stableTargets);
  targetsRef.current = stableTargets;

  const epsilonRef = useRef<number | readonly number[]>(epsilon);
  epsilonRef.current = epsilon;

  const rafRef = useRef(0);
  const lastRef = useRef(0);
  const lastEmitRef = useRef(0);

  useEffect(() => {
    const nextTargets = stableTargets;

    if (instant) {
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
      if (!sameNumbers(currentRef.current, nextTargets)) {
        const snapped = [...nextTargets];
        currentRef.current = snapped;
        setValues(snapped);
      }
      return;
    }

    const needsWork =
      currentRef.current.length !== nextTargets.length ||
      nextTargets.some(
        (target, i) =>
          Math.abs(target - (currentRef.current[i] ?? target)) > epsilonFor(epsilonRef.current, i),
      );
    if (!needsWork || rafRef.current) return;

    const minEmitMs =
      maxFps !== undefined && Number.isFinite(maxFps) && maxFps > 0 ? 1000 / maxFps : 0;

    lastRef.current = 0;
    lastEmitRef.current = 0;

    const tick = (now: number) => {
      const dt = lastRef.current ? now - lastRef.current : 16;
      lastRef.current = now;

      const latest = targetsRef.current;
      const eps = epsilonRef.current;
      let allSettled = true;
      const stepped = latest.map((target, i) => {
        const result = stepSmoothedValue(
          currentRef.current[i] ?? target,
          target,
          dt,
          tauMs,
          epsilonFor(eps, i),
        );
        if (!result.settled) allSettled = false;
        return result.value;
      });

      currentRef.current = stepped;

      if (
        allSettled ||
        minEmitMs <= 0 ||
        lastEmitRef.current === 0 ||
        now - lastEmitRef.current >= minEmitMs
      ) {
        lastEmitRef.current = now;
        setValues(stepped);
      }

      if (allSettled) {
        rafRef.current = 0;
      } else {
        rafRef.current = requestAnimationFrame(tick);
      }
    };

    rafRef.current = requestAnimationFrame(tick);
  }, [stableTargets, tauMs, maxFps, instant]);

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
