import { useCallback, useMemo, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ChevronLeft, RotateCcw } from "lucide-react";
import {
  audioDspFromValues,
  detectMatchingEqPreset,
  eqPresetPatch,
  type EqBandId,
  type NamedEqPresetId,
} from "@shared/audio-dsp";

import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useSettingsContext } from "@/context/settings";
import { useI18n } from "@/i18n";
import { SETTINGS_TRANSITION_TOKENS } from "@/lib/settings-transitions";
import type { SettingsSubpageProps } from "./registry";
import { EqualizerSection } from "./audio/EqualizerSection";
import { SoundstageSection } from "./audio/SoundstageSection";
import { ToneSection } from "./audio/ToneSection";

const AUDIO_DSP_TABS = ["tone", "equalizer", "position"] as const;
type AudioDspTab = (typeof AUDIO_DSP_TABS)[number];

const TAB_SLIDE_OFFSET_PX = 36;

/**
 * Advanced Audio subpage (`audio-dsp`):
 *  - Tone: simple Bass / Mid / Treble horizontal ShadCN Sliders + Loudness switch
 *  - Equalizer: presets + 7 vertical ShadCN Sliders
 *  - Listening Position: horizontal 2D Grand Modus cabin drag pad (`audioPosition.jpeg`) + Balance/Fader ShadCN Sliders
 *
 * Persists all values through `settings-service` (`audio` category), which live-feeds
 * `jukebox-service` and `cd-service` (`mpv` lavfi DSP filters).
 */
export function AudioAdvancedSubpage({ onBack, title }: SettingsSubpageProps) {
  const { t } = useI18n();
  const { values, setValue, setValues } = useSettingsContext();
  const reducedMotion = Boolean(useReducedMotion());
  const [tab, setTab] = useState<AudioDspTab>("tone");
  const [tabDirection, setTabDirection] = useState<-1 | 0 | 1>(0);

  const dsp = useMemo(() => audioDspFromValues(values.audio), [values.audio]);

  const handleTabChange = useCallback(
    (nextRaw: string) => {
      const next = nextRaw as AudioDspTab;
      const prevIdx = AUDIO_DSP_TABS.indexOf(tab);
      const nextIdx = AUDIO_DSP_TABS.indexOf(next);
      if (nextIdx === -1 || nextIdx === prevIdx) return;
      setTabDirection(nextIdx > prevIdx ? 1 : -1);
      setTab(next);
    },
    [tab],
  );

  const handleChangeTone = useCallback(
    (field: "toneBass" | "toneMid" | "toneTreble", next: number) => {
      void setValue("audio", field, next);
    },
    [setValue],
  );

  const handleToggleLoudness = useCallback(
    (enabled: boolean) => {
      void setValue("audio", "loudness", enabled);
    },
    [setValue],
  );

  const handleSelectPreset = useCallback(
    (presetId: NamedEqPresetId) => {
      void setValues("audio", eqPresetPatch(presetId));
    },
    [setValues],
  );

  const handleChangeBand = useCallback(
    (bandId: EqBandId, bandIndex: number, next: number) => {
      const updated = [...dsp.bands];
      updated[bandIndex] = next;
      const matchedPreset = detectMatchingEqPreset(updated);
      void setValues("audio", { [bandId]: next, eqPreset: matchedPreset });
    },
    [dsp.bands, setValues],
  );

  const handleChangeStage = useCallback(
    (balance: number, fader: number) => {
      void setValues("audio", { balance, fader });
    },
    [setValues],
  );

  const isSectionDefault = useMemo(() => {
    if (tab === "tone") {
      return dsp.toneBass === 0 && dsp.toneMid === 0 && dsp.toneTreble === 0 && !dsp.loudness;
    }
    if (tab === "equalizer") {
      return dsp.eqPreset === "flat" && dsp.bands.every((b) => b === 0);
    }
    return dsp.balance === 0 && dsp.fader === 0;
  }, [tab, dsp]);

  const handleResetSection = useCallback(() => {
    if (tab === "tone") {
      void setValues("audio", { toneBass: 0, toneMid: 0, toneTreble: 0, loudness: false });
      return;
    }
    if (tab === "equalizer") {
      void setValues("audio", eqPresetPatch("flat"));
      return;
    }
    void setValues("audio", { balance: 0, fader: 0 });
  }, [tab, setValues]);

  const tabVariants = useMemo(
    () => ({
      enter: (dir: -1 | 0 | 1) => ({
        opacity: 0,
        x: reducedMotion ? 0 : dir * TAB_SLIDE_OFFSET_PX,
      }),
      center: { opacity: 1, x: 0 },
      exit: (dir: -1 | 0 | 1) => ({
        opacity: 0,
        x: reducedMotion ? 0 : -dir * TAB_SLIDE_OFFSET_PX,
      }),
    }),
    [reducedMotion],
  );

  return (
    <Tabs
      value={tab}
      onValueChange={handleTabChange}
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col gap-3 pl-8 pr-2"
    >
      {/* Single unified header row: Back + title + Tabs + Reset maximizes vertical space for EQ & cabin map. */}
      <header className="flex shrink-0 items-center justify-between gap-4 border-b border-white/10 pb-2.5">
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
            {title ?? t("settings.subpages.audioDsp.title")}
          </h2>

          <span aria-hidden="true" className="mx-1 h-5 w-px shrink-0 bg-white/10" />

          <TabsList className="h-9 rounded-full border border-white/10 bg-[#09090B]/50 p-0.5">
            <TabsTrigger
              value="tone"
              className="rounded-full px-4 text-sm text-warm-100/65 transition-colors duration-200 data-[state=active]:bg-warm-500 data-[state=active]:text-black"
            >
              {t("settings.subpages.audioDsp.tabs.tone")}
            </TabsTrigger>
            <TabsTrigger
              value="equalizer"
              className="rounded-full px-4 text-sm text-warm-100/65 transition-colors duration-200 data-[state=active]:bg-warm-500 data-[state=active]:text-black"
            >
              {t("settings.subpages.audioDsp.tabs.equalizer")}
            </TabsTrigger>
            <TabsTrigger
              value="position"
              className="rounded-full px-4 text-sm text-warm-100/65 transition-colors duration-200 data-[state=active]:bg-warm-500 data-[state=active]:text-black"
            >
              {t("settings.subpages.audioDsp.tabs.position")}
            </TabsTrigger>
          </TabsList>
        </div>

        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={isSectionDefault}
          onClick={handleResetSection}
          className="h-9 shrink-0 rounded-full border border-white/10 bg-white/[0.03] px-4 text-xs font-medium tracking-wide text-warm-100/75 hover:border-warm-500/40 hover:bg-warm-500/10 hover:text-warm-300 disabled:opacity-30"
        >
          <RotateCcw data-icon="inline-start" />
          {t("settings.subpages.audioDsp.reset")}
        </Button>
      </header>

      <div className="relative min-h-0 flex-1 overflow-hidden">
        <AnimatePresence mode="wait" initial={false} custom={tabDirection}>
          <motion.div
            key={tab}
            role="tabpanel"
            custom={tabDirection}
            initial="enter"
            animate="center"
            exit="exit"
            variants={tabVariants}
            transition={{
              duration: reducedMotion ? SETTINGS_TRANSITION_TOKENS.reducedDuration : 0.18,
              ease: SETTINGS_TRANSITION_TOKENS.ease,
            }}
            style={{ willChange: "transform, opacity" }}
            className="h-full min-h-0 w-full"
          >
            {tab === "tone" && (
              <ToneSection
                dsp={dsp}
                onChangeTone={handleChangeTone}
                onToggleLoudness={handleToggleLoudness}
              />
            )}
            {tab === "equalizer" && (
              <EqualizerSection
                dsp={dsp}
                onSelectPreset={handleSelectPreset}
                onChangeBand={handleChangeBand}
              />
            )}
            {tab === "position" && (
              <SoundstageSection dsp={dsp} onChangeStage={handleChangeStage} />
            )}
          </motion.div>
        </AnimatePresence>
      </div>
    </Tabs>
  );
}
