import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { BrightnessResult } from "../src/types/system-api";

export const BACKLIGHT_MIN_PERCENT = 15;
export const BACKLIGHT_MAX_PERCENT = 100;
const DEFAULT_BACKLIGHT_ROOT = "/sys/class/backlight";

/** Clamps display brightness percent to 15..100 so the car display can never black out. */
export function clampBrightnessPercent(percent: number): number {
  if (!Number.isFinite(percent)) return BACKLIGHT_MAX_PERCENT;
  return Math.max(BACKLIGHT_MIN_PERCENT, Math.min(BACKLIGHT_MAX_PERCENT, Math.round(percent)));
}

/** Scales a clamped percentage to an integer hardware brightness value in `1..maxBrightness`. */
export function scaleBrightnessValue(percent: number, maxBrightness: number): number {
  const clamped = clampBrightnessPercent(percent);
  if (!Number.isFinite(maxBrightness) || maxBrightness <= 0) return 0;
  const maxInt = Math.round(maxBrightness);
  return Math.max(1, Math.min(maxInt, Math.round((clamped / 100) * maxInt)));
}

/**
 * Applies screen brightness to the first writable `/sys/class/backlight/*`
 * device on Linux (e.g. Raspberry Pi 5). Falls back cleanly with
 * `{ hardware: false, appliedPercent }` on desktop dev machines or when
 * backlight sysfs nodes are read-only.
 */
export async function setBacklightBrightness(
  percent: number,
  backlightRoot = DEFAULT_BACKLIGHT_ROOT,
): Promise<BrightnessResult> {
  const appliedPercent = clampBrightnessPercent(percent);

  let entries: string[];
  try {
    entries = (await readdir(backlightRoot)).sort();
  } catch {
    return { hardware: false, appliedPercent };
  }

  for (const entry of entries) {
    const dir = path.join(backlightRoot, entry);
    const maxPath = path.join(dir, "max_brightness");
    const brightnessPath = path.join(dir, "brightness");

    try {
      const rawMax = await readFile(maxPath, "utf8");
      const maxBrightness = Number.parseInt(rawMax.trim(), 10);
      if (!Number.isFinite(maxBrightness) || maxBrightness <= 0) continue;

      const scaled = scaleBrightnessValue(appliedPercent, maxBrightness);
      await writeFile(brightnessPath, String(scaled), "utf8");
      return { hardware: true, appliedPercent };
    } catch {
      // Unreadable or unwritable sysfs device; try next backlight entry.
    }
  }

  return { hardware: false, appliedPercent };
}
