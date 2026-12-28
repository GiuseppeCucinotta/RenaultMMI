import { useEffect, useRef, useState } from "react";

import { Z_DIMMER } from "@/constants/layers";
import { useSettingsContext } from "@/context/settings";
import { useVehicleSelector } from "@/hooks/useVehicle";
import { useI18n, type Locale } from "@/i18n";
import { clamp } from "@/lib/math";
import { applyServiceLifecycle, setBrightness } from "@/services/system";

type BrightnessMode = "manual" | "night_lights" | "dash_dimmer";
type AmbientGlow = "off" | "low" | "normal";

const MIN_BRIGHTNESS_PCT = 20;
const MAX_BRIGHTNESS_PCT = 100;
const MAX_SOFTWARE_DIM_OPACITY = 0.8;

function resolveEffectiveBrightness(
  mode: BrightnessMode,
  brightness: number,
  nightDimLevel: number,
  lowBeam: boolean,
  dashDimmer: number | null,
): number {
  if (mode === "dash_dimmer") {
    if (dashDimmer !== null && Number.isFinite(dashDimmer)) {
      const normalized = clamp(dashDimmer, 0, 255) / 255;
      return Math.round(MIN_BRIGHTNESS_PCT + normalized * (MAX_BRIGHTNESS_PCT - MIN_BRIGHTNESS_PCT));
    }
    return Math.round(clamp(brightness, MIN_BRIGHTNESS_PCT, MAX_BRIGHTNESS_PCT));
  }
  if (mode === "night_lights" && lowBeam) {
    return Math.round(clamp(nightDimLevel, MIN_BRIGHTNESS_PCT, MAX_BRIGHTNESS_PCT));
  }
  return Math.round(clamp(brightness, MIN_BRIGHTNESS_PCT, MAX_BRIGHTNESS_PCT));
}

/**
 * Global side-effects bridge for live settings, mounted once inside `<App />`.
 *
 * - Pushes `system.language` changes to `I18nProvider` without overriding Debug `LanguagePanel`.
 * - Computes effective display brightness (manual / headlights / CAN `0x645` dash dimmer),
 *   applies hardware backlight when available, and falls back to a smooth black scrim otherwise.
 * - Publishes `display.ambientGlow` onto `document.documentElement.dataset.ambientGlow`.
 * - Pushes `system.autoSuspendServices` + `system.idleTimeoutMinutes` to Electron main.
 */
export function SettingsSync() {
  const { mode, values } = useSettingsContext();
  const { setLocale } = useI18n();

  const vehicleLighting = useVehicleSelector((v) => ({
    lowBeam: v.lights.low_beam,
    dashDimmer: v.dashDimmer,
  }));

  // 1. Language sync — only push on initial service hydration or subsequent setting changes.
  const rawLang = values.system?.language;
  const settingsLocale: Locale | null = rawLang === "it" || rawLang === "en" ? rawLang : null;
  const lastSyncedLocaleRef = useRef<Locale | null>(null);

  useEffect(() => {
    if (mode === "loading" || settingsLocale === null) return;
    if (lastSyncedLocaleRef.current === null) {
      lastSyncedLocaleRef.current = settingsLocale;
      if (mode === "service") {
        setLocale(settingsLocale);
      }
      return;
    }
    if (settingsLocale !== lastSyncedLocaleRef.current) {
      lastSyncedLocaleRef.current = settingsLocale;
      setLocale(settingsLocale);
    }
  }, [mode, settingsLocale, setLocale]);

  // 2. Display brightness & software dimming fallback.
  const rawBrightnessMode = values.display?.brightnessMode;
  const brightnessMode: BrightnessMode =
    rawBrightnessMode === "night_lights" || rawBrightnessMode === "dash_dimmer"
      ? rawBrightnessMode
      : "manual";
  const brightness =
    typeof values.display?.brightness === "number" && Number.isFinite(values.display.brightness)
      ? values.display.brightness
      : 85;
  const nightDimLevel =
    typeof values.display?.nightDimLevel === "number" &&
    Number.isFinite(values.display.nightDimLevel)
      ? values.display.nightDimLevel
      : 45;

  const effectivePercent = resolveEffectiveBrightness(
    brightnessMode,
    brightness,
    nightDimLevel,
    vehicleLighting.lowBeam,
    vehicleLighting.dashDimmer,
  );

  const [hardwareBacklight, setHardwareBacklight] = useState(true);

  useEffect(() => {
    let cancelled = false;
    void setBrightness(effectivePercent)
      .then((result) => {
        if (!cancelled) {
          setHardwareBacklight(result.hardware);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setHardwareBacklight(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [effectivePercent]);

  // 3. Ambient glow attribute on <html>.
  const rawAmbientGlow = values.display?.ambientGlow;
  const ambientGlow: AmbientGlow =
    rawAmbientGlow === "off" || rawAmbientGlow === "low" ? rawAmbientGlow : "normal";

  useEffect(() => {
    document.documentElement.dataset.ambientGlow = ambientGlow;
  }, [ambientGlow]);

  // 4. Background service lifecycle (auto-suspend + idle timeout) in service mode.
  const autoSuspend = values.system?.autoSuspendServices !== false;
  const rawIdleMinutes = values.system?.idleTimeoutMinutes;
  const idleTimeoutMinutes =
    typeof rawIdleMinutes === "number" && Number.isFinite(rawIdleMinutes) && rawIdleMinutes >= 1
      ? Math.round(rawIdleMinutes)
      : 5;

  const lastLifecycleRef = useRef<{ autoSuspend: boolean; idleTimeoutMs: number } | null>(null);

  useEffect(() => {
    if (mode !== "service") return;
    const idleTimeoutMs = idleTimeoutMinutes * 60_000;
    const prev = lastLifecycleRef.current;
    if (prev && prev.autoSuspend === autoSuspend && prev.idleTimeoutMs === idleTimeoutMs) {
      return;
    }
    lastLifecycleRef.current = { autoSuspend, idleTimeoutMs };
    void applyServiceLifecycle({ autoSuspend, idleTimeoutMs }).catch((error: unknown) => {
      console.error("[settings] applyServiceLifecycle failed", error);
    });
  }, [mode, autoSuspend, idleTimeoutMinutes]);

  const overlayOpacity = hardwareBacklight
    ? 0
    : clamp((100 - effectivePercent) / 100, 0, MAX_SOFTWARE_DIM_OPACITY);

  if (overlayOpacity <= 0) return null;

  return (
    <div
      aria-hidden="true"
      data-testid="software-dimmer-overlay"
      className={`pointer-events-none fixed inset-0 ${Z_DIMMER} bg-black transition-opacity duration-300`}
      style={{ opacity: overlayOpacity }}
    />
  );
}
