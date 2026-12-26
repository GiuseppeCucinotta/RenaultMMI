import { formatSignedDb, TONE_MAX_DB, TONE_MIN_DB, type AudioDspState } from "@shared/audio-dsp";

import { Card, CardContent } from "@/components/ui/card";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { useI18n, type TranslationKey } from "@/i18n";
import { cn } from "@/lib/utils";

export interface ToneSectionProps {
  dsp: AudioDspState;
  onChangeTone: (field: "toneBass" | "toneMid" | "toneTreble", value: number) => void;
  onToggleLoudness: (enabled: boolean) => void;
}

const TONE_CONTROLS: readonly {
  field: "toneBass" | "toneMid" | "toneTreble";
  labelKey: TranslationKey;
  hintKey: TranslationKey;
}[] = [
  {
    field: "toneBass",
    labelKey: "settings.subpages.audioDsp.bass",
    hintKey: "settings.subpages.audioDsp.bassHint",
  },
  {
    field: "toneMid",
    labelKey: "settings.subpages.audioDsp.mid",
    hintKey: "settings.subpages.audioDsp.midHint",
  },
  {
    field: "toneTreble",
    labelKey: "settings.subpages.audioDsp.treble",
    hintKey: "settings.subpages.audioDsp.trebleHint",
  },
];

/**
 * Simple Bass / Mid / Treble tone trims (horizontal ShadCN Sliders) + Loudness switch.
 * Values sum cleanly on top of the 7-band Equalizer without overwriting its preset.
 */
export function ToneSection({ dsp, onChangeTone, onToggleLoudness }: ToneSectionProps) {
  const { t } = useI18n();

  return (
    <div className="flex h-full min-h-0 items-center gap-6">
      <div className="flex min-w-0 flex-1 flex-col gap-5">
        {TONE_CONTROLS.map((control) => {
          const value = dsp[control.field];
          const active = value !== 0;

          return (
            <div key={control.field} className="flex flex-col gap-2">
              <div className="flex items-baseline justify-between gap-4">
                <div className="flex items-baseline gap-3 min-w-0">
                  <span className="text-base font-medium tracking-wide text-warm-50">
                    {t(control.labelKey)}
                  </span>
                  <span className="truncate text-xs text-warm-100/45">{t(control.hintKey)}</span>
                </div>
                <span
                  className={cn(
                    "min-w-16 text-right text-sm font-medium [font-variant-numeric:tabular-nums]",
                    active ? "text-warm-400" : "text-warm-100/60",
                  )}
                >
                  {formatSignedDb(value)}
                </span>
              </div>

              <div className="relative flex items-center py-1">
                {/* 0 dB center tick */}
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute left-1/2 top-1/2 h-3.5 w-px -translate-x-1/2 -translate-y-1/2 bg-white/25"
                />
                <Slider
                  value={[value]}
                  min={TONE_MIN_DB}
                  max={TONE_MAX_DB}
                  step={1}
                  aria-label={t(control.labelKey)}
                  aria-valuetext={formatSignedDb(value)}
                  onValueChange={([next]) => onChangeTone(control.field, next)}
                  trackClassName="bg-white/12 data-[orientation=horizontal]:h-2"
                  rangeClassName="bg-warm-500"
                  thumbClassName="size-5 border-warm-400 bg-warm-50 shadow-[0_0_12px_rgba(244,158,10,0.45)]"
                />
              </div>
            </div>
          );
        })}
      </div>

      <Card className="w-72 shrink-0 gap-4 rounded-2xl border-white/10 bg-white/[0.03] py-5 shadow-none">
        <CardContent className="flex flex-col gap-4 px-5">
          <div
            role="button"
            tabIndex={0}
            onClick={() => onToggleLoudness(!dsp.loudness)}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onToggleLoudness(!dsp.loudness);
              }
            }}
            className="flex cursor-pointer items-center justify-between gap-4 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/70"
          >
            <span className="text-base font-medium tracking-wide text-warm-50">
              {t("settings.subpages.audioDsp.loudness")}
            </span>
            <Switch
              checked={dsp.loudness}
              aria-label={t("settings.subpages.audioDsp.loudness")}
              onClick={(event) => {
                event.stopPropagation();
                onToggleLoudness(!dsp.loudness);
              }}
            />
          </div>

          <p className="text-xs leading-relaxed text-warm-100/55">
            {t("settings.subpages.audioDsp.loudnessHelp")}
          </p>

          <p className="border-t border-white/10 pt-3 text-xs leading-relaxed text-warm-300/70">
            {t("settings.subpages.audioDsp.toneSummingNote")}
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
