import { constants as fsConstants } from "node:fs";
import { access, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { BrightnessResult } from "../src/types/system-api";

export const BACKLIGHT_MIN_PERCENT = 15;
export const BACKLIGHT_MAX_PERCENT = 100;
const DEFAULT_BACKLIGHT_ROOT = "/sys/class/backlight";

/** Last non-zero raw brightness remembered per sysfs backlight directory for `bl_power` fallback. */
const savedBrightnessByDevice = new Map<string, number>();

export interface DisplayPowerResult {
  hardware: boolean;
  on: boolean;
}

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
      savedBrightnessByDevice.set(dir, scaled);
      return { hardware: true, appliedPercent };
    } catch {
      // Unreadable or unwritable sysfs device; try next backlight entry.
    }
  }

  return { hardware: false, appliedPercent };
}

/**
 * Switches hardware backlight power on (`bl_power = "0"`) or off (`bl_power = "1"`)
 * for Standby / Wake transitions.
 *
 * If the sysfs device does not expose a writable `bl_power` node, falls back to
 * writing `brightness = 0` when blanking and restoring the last non-zero raw
 * brightness when waking.
 */
export async function setDisplayPower(
  on: boolean,
  backlightRoot = DEFAULT_BACKLIGHT_ROOT,
): Promise<DisplayPowerResult> {
  let entries: string[];
  try {
    entries = (await readdir(backlightRoot)).sort();
  } catch {
    return { hardware: false, on };
  }

  for (const entry of entries) {
    const dir = path.join(backlightRoot, entry);
    const blPowerPath = path.join(dir, "bl_power");

    // Verify `bl_power` already exists before writing so we never create a
    // synthetic file in a backlight directory that lacks a `bl_power` node.
    try {
      await access(blPowerPath, fsConstants.F_OK);
      await writeFile(blPowerPath, on ? "0" : "1", "utf8");
      return { hardware: true, on };
    } catch {
      // `bl_power` missing or not writable; fall back to `brightness` below.
    }

    const brightnessPath = path.join(dir, "brightness");
    const maxPath = path.join(dir, "max_brightness");
    try {
      const rawCurrent = await readFile(brightnessPath, "utf8");
      const currentBrightness = Number.parseInt(rawCurrent.trim(), 10);

      if (!on) {
        if (Number.isFinite(currentBrightness) && currentBrightness > 0) {
          savedBrightnessByDevice.set(dir, currentBrightness);
        }
        await writeFile(brightnessPath, "0", "utf8");
        return { hardware: true, on: false };
      }

      let restore = savedBrightnessByDevice.get(dir);
      if (restore === undefined || !Number.isFinite(restore) || restore <= 0) {
        if (Number.isFinite(currentBrightness) && currentBrightness > 0) {
          restore = currentBrightness;
        } else {
          const rawMax = await readFile(maxPath, "utf8");
          const maxBrightness = Number.parseInt(rawMax.trim(), 10);
          if (!Number.isFinite(maxBrightness) || maxBrightness <= 0) continue;
          restore = scaleBrightnessValue(BACKLIGHT_MAX_PERCENT, maxBrightness);
        }
      }

      await writeFile(brightnessPath, String(restore), "utf8");
      savedBrightnessByDevice.delete(dir);
      return { hardware: true, on: true };
    } catch {
      // Unreadable or unwritable sysfs device; try next backlight entry.
    }
  }

  return { hardware: false, on };
}
