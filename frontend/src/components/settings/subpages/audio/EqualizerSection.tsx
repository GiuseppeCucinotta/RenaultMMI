import { useMemo } from "react";
import {
  EQ_BANDS,
  EQ_MAX_DB,
  EQ_MIN_DB,
  EQ_PRESET_IDS,
  formatSignedDb,
  type AudioDspState,
  type EqBandId,
  type EqPresetId,
  type NamedEqPresetId,
} from "@shared/audio-dsp";

import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { useI18n, type TranslationKey } from "@/i18n";
import { cn } from "@/lib/utils";

export interface EqualizerSectionProps {
  dsp: AudioDspState;
  onSelectPreset: (presetId: NamedEqPresetId) => void;
  onChangeBand: (bandId: EqBandId, bandIndex: number, value: number) => void;
}

const PRESET_LABEL_KEYS: Record<EqPresetId, TranslationKey> = {
  flat: "settings.subpages.audioDsp.preset.flat",
  vocal: "settings.subpages.audioDsp.preset.vocal",
  rock: "settings.subpages.audioDsp.preset.rock",
  electronic: "settings.subpages.audioDsp.preset.electronic",
  jazz: "settings.subpages.audioDsp.preset.jazz",
  custom: "settings.subpages.audioDsp.preset.custom",
};

/** Builds a smooth quadratic SVG path through the 7 normalized EQ band points. */
function buildEqCurvePath(bands: readonly number[]): string {
  const count = bands.length;
  if (count === 0) return "";
  const points = bands.map((db, idx) => {
    const x = ((idx + 0.5) / count) * 100;
    const norm = (EQ_MAX_DB - db) / (EQ_MAX_DB - EQ_MIN_DB);
    const y = 8 + norm * 84;
    return { x, y };
  });

  let d = `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const midX = ((p0.x + p1.x) / 2).toFixed(2);
    const midY = ((p0.y + p1.y) / 2).toFixed(2);
    d += ` Q ${p0.x.toFixed(2)} ${p0.y.toFixed(2)}, ${midX} ${midY}`;
  }
  const last = points[points.length - 1];
  d += ` T ${last.x.toFixed(2)} ${last.y.toFixed(2)}`;
  return d;
}

/**
 * 7-band graphic Equalizer built with vertical ShadCN `<Slider orientation="vertical" />`
 * controls, preset pills (Flat, Vocal, Rock, Electronic, Jazz + auto Custom), and a live
 * smooth amber response curve behind the bars.
 */
export function EqualizerSection({ dsp, onSelectPreset, onChangeBand }: EqualizerSectionProps) {
  const { t } = useI18n();
  const curvePath = useMemo(() => buildEqCurvePath(dsp.bands), [dsp.bands]);

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      {/* Preset selector bar */}
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {EQ_PRESET_IDS.map((presetId) => {
          const active = dsp.eqPreset === presetId;
          const isCustom = presetId === "custom";
          return (
            <Button
              key={presetId}
              type="button"
              size="sm"
              variant="ghost"
              disabled={isCustom && !active}
              aria-pressed={active}
              onClick={() => {
                if (!isCustom) onSelectPreset(presetId);
              }}
              className={cn(
                "h-8 rounded-full border px-4 text-xs font-medium tracking-wide transition-colors",
                active
                  ? "border-warm-400/70 bg-warm-500 text-black hover:bg-warm-400 hover:text-black"
                  : "border-white/10 bg-white/[0.04] text-warm-100/75 hover:border-white/20 hover:bg-white/[0.08] hover:text-warm-50",
                isCustom && !active && "border-dashed opacity-35",
              )}
            >
              {t(PRESET_LABEL_KEYS[presetId])}
            </Button>
          );
        })}
      </div>

      {/* 7 vertical ShadCN Slider bars */}
      <div className="relative flex min-h-0 flex-1 flex-col rounded-2xl border border-white/10 bg-white/[0.025] px-7 py-3">
        {/* Background 0 dB hairline + live smooth EQ response curve */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-7 bottom-9 top-9 overflow-hidden"
        >
          <span className="absolute inset-x-0 top-1/2 h-px border-t border-dashed border-white/15" />
          <svg
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            className="h-full w-full"
          >
            <path
              d={curvePath}
              fill="none"
              stroke="rgba(244, 158, 10, 0.28)"
              strokeWidth="2.5"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
        </div>

        {/* Scale labels along the left margin */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute left-2 top-9 text-[10px] text-warm-100/30 [font-variant-numeric:tabular-nums]"
        >
          +10
        </span>
        <span
          aria-hidden="true"
          className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[10px] text-warm-100/35 [font-variant-numeric:tabular-nums]"
        >
          0
        </span>
        <span
          aria-hidden="true"
          className="pointer-events-none absolute bottom-9 left-2 text-[10px] text-warm-100/30 [font-variant-numeric:tabular-nums]"
        >
          -10
        </span>

        <div className="relative z-10 grid h-full min-h-0 grid-cols-7 gap-2">
          {EQ_BANDS.map((band, idx) => {
            const db = dsp.bands[idx];
            const active = db !== 0;

            return (
              <div
                key={band.id}
                className="flex h-full min-h-0 flex-col items-center justify-between gap-1.5"
              >
                <span
                  className={cn(
                    "text-xs font-medium [font-variant-numeric:tabular-nums]",
                    active ? "text-warm-400" : "text-warm-100/50",
                  )}
                >
                  {formatSignedDb(db, false)}
                </span>

                <div className="flex min-h-0 w-full flex-1 items-center justify-center py-1">
                  <Slider
                    orientation="vertical"
                    value={[db]}
                    min={EQ_MIN_DB}
                    max={EQ_MAX_DB}
                    step={1}
                    aria-label={band.label}
                    aria-valuetext={formatSignedDb(db)}
                    onValueChange={([next]) => onChangeBand(band.id, idx, next)}
                    className="h-full px-3"
                    trackClassName="bg-white/12 data-[orientation=vertical]:w-2"
                    rangeClassName="bg-warm-500"
                    thumbClassName="size-5 border-warm-400 bg-warm-50 shadow-[0_0_12px_rgba(244,158,10,0.45)]"
                  />
                </div>

                <span className="text-[11px] tracking-wide text-warm-100/60">{band.label}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
