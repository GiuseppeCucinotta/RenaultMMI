import { useCallback, useEffect, useMemo, useRef, type ComponentType } from "react";
import {
  Bell,
  ChevronLeft,
  Gamepad2,
  Guitar,
  Piano,
  Play,
  Radio,
  RotateCcw,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  DEFAULT_PARKING_SETTINGS,
  PARKING_PITCH_MAX,
  PARKING_PITCH_MIN,
  PARKING_SOUND_IDS,
  PARKING_VOLUME_MAX,
  PARKING_VOLUME_MIN,
  parkingSettingsFromValues,
  parkingSoundResetPatch,
  type ParkingSoundId,
} from "@shared/parking-audio";

import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { useSettingsContext } from "@/context/settings";
import { useI18n, type TranslationKey } from "@/i18n";
import { previewParkingSound } from "@/lib/parking/sound-engine";
import { cn } from "@/lib/utils";
import type { SettingsSubpageProps } from "./registry";

const PACK_ICON: Record<ParkingSoundId, ComponentType<{ className?: string }>> = {
  oem_beep: Radio,
  soft_chime: Bell,
  piano: Piano,
  guitar: Guitar,
  arcade: Gamepad2,
};

const TEST_CADENCES: readonly { id: "far" | "mid" | "near"; distanceCm: number; pulses: number; accent: string }[] = [
  { id: "far", distanceCm: 120, pulses: 2, accent: "border-warm-500/40 text-warm-300 hover:bg-warm-500/15" },
  { id: "mid", distanceCm: 70, pulses: 3, accent: "border-orange-500/45 text-orange-300 hover:bg-orange-500/15" },
  { id: "near", distanceCm: 25, pulses: 5, accent: "border-red-500/50 text-red-300 hover:bg-red-500/15" },
];

function formatPitch(semitones: number): string {
  if (semitones === 0) return "0 st";
  return `${semitones > 0 ? "+" : ""}${semitones} st`;
}

/**
 * Vehicle → Parking Sound subpage (`parking-sound`).
 *
 * Lets the driver pick the PDC acoustic signature (`oem_beep`, `soft_chime`,
 * `piano`, `guitar`, `arcade`), adjust semitone pitch & independent volume,
 * and audition each cadence live directly inside Settings.
 */
export function ParkingSoundSubpage({ onBack, title }: SettingsSubpageProps) {
  const { t } = useI18n();
  const { values, setValue, setValues } = useSettingsContext();
  const stopPreviewRef = useRef<(() => void) | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  const settings = useMemo(() => parkingSettingsFromValues(values.vehicle), [values.vehicle]);

  // Make the dimmed configuration grid truly inert when PDC sound is disabled so
  // keyboard focus cannot land on or activate dimmed controls.
  useEffect(() => {
    if (bodyRef.current) {
      bodyRef.current.inert = !settings.soundEnabled;
    }
  }, [settings.soundEnabled]);

  const stopPreview = useCallback(() => {
    stopPreviewRef.current?.();
    stopPreviewRef.current = null;
  }, []);

  useEffect(() => stopPreview, [stopPreview]);

  const playPreview = useCallback(
    (overrides?: Partial<{ soundType: ParkingSoundId; pitchSemitones: number; volumePct: number; distanceCm: number; pulses: number }>) => {
      stopPreview();
      stopPreviewRef.current = previewParkingSound({
        soundType: overrides?.soundType ?? settings.soundType,
        pitchSemitones: overrides?.pitchSemitones ?? settings.soundPitchSemitones,
        volumePct: overrides?.volumePct ?? settings.soundVolumePct,
        distanceCm: overrides?.distanceCm ?? 85,
        pulses: overrides?.pulses ?? 1,
      });
    },
    [settings.soundPitchSemitones, settings.soundType, settings.soundVolumePct, stopPreview],
  );

  const handleToggleEnabled = useCallback(
    (enabled: boolean) => {
      void setValue("vehicle", "parkingSoundEnabled", enabled);
      if (!enabled) stopPreview();
    },
    [setValue, stopPreview],
  );

  const handleSelectPack = useCallback(
    (soundType: ParkingSoundId) => {
      void setValue("vehicle", "parkingSoundType", soundType);
      playPreview({ soundType, distanceCm: 85, pulses: 2 });
    },
    [playPreview, setValue],
  );

  const handlePitchChange = useCallback(
    (next: number[]) => {
      const pitch = next[0] ?? 0;
      void setValue("vehicle", "parkingSoundPitch", pitch);
    },
    [setValue],
  );

  const handlePitchCommit = useCallback(
    (next: number[]) => {
      const pitch = next[0] ?? 0;
      playPreview({ pitchSemitones: pitch, distanceCm: 85, pulses: 1 });
    },
    [playPreview],
  );

  const handleVolumeChange = useCallback(
    (next: number[]) => {
      const volume = next[0] ?? DEFAULT_PARKING_SETTINGS.soundVolumePct;
      void setValue("vehicle", "parkingSoundVolume", volume);
    },
    [setValue],
  );

  const handleVolumeCommit = useCallback(
    (next: number[]) => {
      const volume = next[0] ?? DEFAULT_PARKING_SETTINGS.soundVolumePct;
      playPreview({ volumePct: volume, distanceCm: 85, pulses: 1 });
    },
    [playPreview],
  );

  const isDefault =
    settings.soundEnabled === DEFAULT_PARKING_SETTINGS.soundEnabled &&
    settings.soundType === DEFAULT_PARKING_SETTINGS.soundType &&
    settings.soundPitchSemitones === DEFAULT_PARKING_SETTINGS.soundPitchSemitones &&
    settings.soundVolumePct === DEFAULT_PARKING_SETTINGS.soundVolumePct;

  const handleReset = useCallback(() => {
    stopPreview();
    void setValues("vehicle", parkingSoundResetPatch());
  }, [setValues, stopPreview]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col pl-8 pr-2">
      {/* Header */}
      <header className="mb-4 flex shrink-0 items-center justify-between gap-4 border-b border-white/10 pb-3">
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            data-settings-focusable
            aria-label={t("settings.subpages.back")}
            onClick={onBack}
            className="flex size-9 shrink-0 items-center justify-center rounded-full border border-white/10 bg-white/5 text-warm-100/80 transition-colors hover:border-warm-500/50 hover:bg-warm-500/10 hover:text-warm-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80"
          >
            <ChevronLeft className="size-5" />
          </button>
          <h2 className="min-w-0 truncate text-xl font-medium tracking-wide text-warm-50">
            {title}
          </h2>
        </div>

        <div className="flex shrink-0 items-center gap-4">
          <label className="flex items-center gap-2.5 text-sm text-warm-100/80">
            {settings.soundEnabled ? (
              <Volume2 className="size-4 text-warm-400" />
            ) : (
              <VolumeX className="size-4 text-warm-100/40" />
            )}
            <span>{t("settings.subpages.parkingSound.enabled")}</span>
            <Switch
              data-settings-focusable
              checked={settings.soundEnabled}
              onClick={() => handleToggleEnabled(!settings.soundEnabled)}
              aria-label={t("settings.subpages.parkingSound.enabled")}
            />
          </label>

          <Button
            type="button"
            data-settings-focusable
            variant="outline"
            size="sm"
            disabled={isDefault}
            onClick={handleReset}
            className="gap-1.5 border-white/15 bg-white/5 text-warm-100/80 hover:border-warm-500/50 hover:bg-warm-500/10 hover:text-warm-50 disabled:opacity-35"
          >
            <RotateCcw className="size-3.5" />
            {t("settings.subpages.parkingSound.reset")}
          </Button>
        </div>
      </header>

      {/* Main two-column studio body */}
      <div
        ref={bodyRef}
        aria-disabled={!settings.soundEnabled}
        className={cn(
          "grid min-h-0 flex-1 grid-cols-12 gap-6 transition-opacity duration-200",
          !settings.soundEnabled && "pointer-events-none opacity-45",
        )}
      >
        {/* Left: Sound pack cards */}
        <section className="col-span-7 flex min-h-0 flex-col gap-2.5">
          <div className="flex items-baseline justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-[0.2em] text-warm-100/50">
              {t("settings.subpages.parkingSound.soundType")}
            </h3>
            <span className="text-xs text-warm-100/40">
              {t("settings.subpages.parkingSound.tapToPreview")}
            </span>
          </div>

          <div className="grid flex-1 grid-cols-2 gap-3">
            {PARKING_SOUND_IDS.map((id, index) => {
              const Icon = PACK_ICON[id];
              const selected = settings.soundType === id;
              const labelKey = `settings.subpages.parkingSound.pack.${id}` as TranslationKey;
              const descKey = `settings.subpages.parkingSound.packDesc.${id}` as TranslationKey;
              const isLastOdd = index === PARKING_SOUND_IDS.length - 1 && PARKING_SOUND_IDS.length % 2 === 1;

              return (
                <button
                  key={id}
                  type="button"
                  data-settings-focusable={settings.soundEnabled ? "" : undefined}
                  disabled={!settings.soundEnabled}
                  aria-pressed={selected}
                  onClick={() => handleSelectPack(id)}
                  className={cn(
                    "group flex items-center gap-3.5 rounded-2xl border px-4 py-3 text-left transition-all",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80",
                    isLastOdd && "col-span-2",
                    selected
                      ? "border-warm-500/75 bg-warm-500/15 shadow-[0_0_24px_rgba(245,158,11,0.14)]"
                      : "border-white/10 bg-white/[0.03] hover:border-white/25 hover:bg-white/[0.06]",
                  )}
                >
                  <div
                    className={cn(
                      "flex size-11 shrink-0 items-center justify-center rounded-xl border transition-colors",
                      selected
                        ? "border-warm-400/60 bg-warm-500/20 text-warm-300"
                        : "border-white/10 bg-white/5 text-warm-100/55 group-hover:text-warm-200",
                    )}
                  >
                    <Icon className="size-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div
                      className={cn(
                        "truncate text-base font-semibold tracking-tight",
                        selected ? "text-warm-200" : "text-warm-50",
                      )}
                    >
                      {t(labelKey)}
                    </div>
                    <div className="truncate text-xs text-warm-100/50">{t(descKey)}</div>
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* Right: Pitch, Volume, Cadence test */}
        <section className="col-span-5 flex min-h-0 flex-col justify-between rounded-2xl border border-white/10 bg-white/[0.03] p-5">
          <div className="space-y-5">
            {/* Pitch */}
            <div
              data-settings-focusable={settings.soundEnabled ? "" : undefined}
              data-settings-row-kind="slider"
              tabIndex={settings.soundEnabled ? 0 : -1}
              className="-m-1 space-y-2.5 rounded-xl p-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80"
            >
              <button
                type="button"
                tabIndex={-1}
                aria-hidden="true"
                data-settings-step="down"
                disabled={!settings.soundEnabled || settings.soundPitchSemitones <= PARKING_PITCH_MIN}
                onClick={() => {
                  const next = Math.max(PARKING_PITCH_MIN, settings.soundPitchSemitones - 1);
                  void setValue("vehicle", "parkingSoundPitch", next);
                  playPreview({ pitchSemitones: next, distanceCm: 85, pulses: 1 });
                }}
                className="sr-only"
              />
              <button
                type="button"
                tabIndex={-1}
                aria-hidden="true"
                data-settings-step="up"
                disabled={!settings.soundEnabled || settings.soundPitchSemitones >= PARKING_PITCH_MAX}
                onClick={() => {
                  const next = Math.min(PARKING_PITCH_MAX, settings.soundPitchSemitones + 1);
                  void setValue("vehicle", "parkingSoundPitch", next);
                  playPreview({ pitchSemitones: next, distanceCm: 85, pulses: 1 });
                }}
                className="sr-only"
              />
              <div className="flex items-baseline justify-between">
                <span className="text-sm font-medium text-warm-100/85">
                  {t("settings.subpages.parkingSound.pitch")}
                </span>
                <span className="font-mono text-sm font-semibold tabular-nums text-warm-300">
                  {formatPitch(settings.soundPitchSemitones)}
                </span>
              </div>
              <Slider
                value={[settings.soundPitchSemitones]}
                min={PARKING_PITCH_MIN}
                max={PARKING_PITCH_MAX}
                step={1}
                disabled={!settings.soundEnabled}
                onValueChange={handlePitchChange}
                onValueCommit={handlePitchCommit}
                aria-label={t("settings.subpages.parkingSound.pitch")}
              />
              <div className="flex justify-between text-[11px] uppercase tracking-wider text-warm-100/35">
                <span>{t("settings.subpages.parkingSound.pitchLow")}</span>
                <span>{t("settings.subpages.parkingSound.pitchMid")}</span>
                <span>{t("settings.subpages.parkingSound.pitchHigh")}</span>
              </div>
            </div>

            {/* Volume */}
            <div
              data-settings-focusable={settings.soundEnabled ? "" : undefined}
              data-settings-row-kind="slider"
              tabIndex={settings.soundEnabled ? 0 : -1}
              className="-m-1 space-y-2.5 rounded-xl p-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80"
            >
              <button
                type="button"
                tabIndex={-1}
                aria-hidden="true"
                data-settings-step="down"
                disabled={!settings.soundEnabled || settings.soundVolumePct <= PARKING_VOLUME_MIN}
                onClick={() => {
                  const next = Math.max(PARKING_VOLUME_MIN, settings.soundVolumePct - 5);
                  void setValue("vehicle", "parkingSoundVolume", next);
                  playPreview({ volumePct: next, distanceCm: 85, pulses: 1 });
                }}
                className="sr-only"
              />
              <button
                type="button"
                tabIndex={-1}
                aria-hidden="true"
                data-settings-step="up"
                disabled={!settings.soundEnabled || settings.soundVolumePct >= PARKING_VOLUME_MAX}
                onClick={() => {
                  const next = Math.min(PARKING_VOLUME_MAX, settings.soundVolumePct + 5);
                  void setValue("vehicle", "parkingSoundVolume", next);
                  playPreview({ volumePct: next, distanceCm: 85, pulses: 1 });
                }}
                className="sr-only"
              />
              <div className="flex items-baseline justify-between">
                <span className="text-sm font-medium text-warm-100/85">
                  {t("settings.subpages.parkingSound.volume")}
                </span>
                <span className="font-mono text-sm font-semibold tabular-nums text-warm-300">
                  {settings.soundVolumePct}%
                </span>
              </div>
              <Slider
                value={[settings.soundVolumePct]}
                min={PARKING_VOLUME_MIN}
                max={PARKING_VOLUME_MAX}
                step={5}
                disabled={!settings.soundEnabled}
                onValueChange={handleVolumeChange}
                onValueCommit={handleVolumeCommit}
                aria-label={t("settings.subpages.parkingSound.volume")}
              />
            </div>
          </div>

          {/* Live cadence tester */}
          <div className="space-y-2 border-t border-white/10 pt-3.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.18em] text-warm-100/50">
              <Play className="size-3.5 text-warm-400" />
              {t("settings.subpages.parkingSound.testCadence")}
            </div>
            <div className="grid grid-cols-3 gap-2">
              {TEST_CADENCES.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  data-settings-focusable={settings.soundEnabled ? "" : undefined}
                  disabled={!settings.soundEnabled}
                  onClick={() =>
                    playPreview({
                      distanceCm: item.distanceCm,
                      pulses: item.pulses,
                    })
                  }
                  className={cn(
                    "flex flex-col items-center justify-center rounded-xl border bg-white/[0.03] px-2 py-2 text-center transition-colors",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80",
                    item.accent,
                  )}
                >
                  <span className="text-xs font-semibold">
                    {t(`settings.subpages.parkingSound.test.${item.id}` as TranslationKey)}
                  </span>
                  <span className="font-mono text-[11px] opacity-70">{item.distanceCm} cm</span>
                </button>
              ))}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
