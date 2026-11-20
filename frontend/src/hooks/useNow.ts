import { useEffect, useState } from "react";

/**
 * Wall clock that re-renders every `intervalMs` while `enabled` (a live call
 * timer, relative times in a list). Idle, it holds the last value.
 */
export function useNow(intervalMs: number, enabled = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [enabled, intervalMs]);
  return now;
}
