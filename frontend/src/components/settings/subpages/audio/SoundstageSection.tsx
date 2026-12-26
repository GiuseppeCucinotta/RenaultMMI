import { useCallback, useRef, useState, type PointerEvent } from "react";
import {
  cabinPointerToSoundstage,
  cabinSoundstageToPercent,
  computeSpeakerWeights,
  detectSoundstagePreset,
  SOUNDSTAGE_PRESETS,
  STAGE_MAX,
  STAGE_MIN,
  type AudioDspState,
  type SoundstagePresetId,
} from "@shared/audio-dsp";

import audioPositionImg from "@/assets/audioPosition.jpeg";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { useI18n, type TranslationKey } from "@/i18n";
import { cn } from "@/lib/utils";

export interface SoundstageSectionProps {
  dsp: AudioDspState;
  onChangeStage: (balance: number, fader: number) => void;
}

const FOCUS_PRESETS: readonly { id: SoundstagePresetId; labelKey: TranslationKey }[] = [
  { id: "all", labelKey: "settings.subpages.audioDsp.focus.all" },
  { id: "driver", labelKey: "settings.subpages.audioDsp.focus.driver" },
  { id: "front", labelKey: "settings.subpages.audioDsp.focus.front" },
  { id: "rear", labelKey: "settings.subpages.audioDsp.focus.rear" },
];

/**
 * Interactive upright 2D listening position over the Grand Modus cabin image
 * (`audioPosition.jpeg` — front pointing up, driver front-left), blended
 * borderlessly into the dark stage using full subpage height (~336px), paired
 * with quick seat focus buttons and horizontal ShadCN Balance & Fader sliders.
 */
export function SoundstageSection({ dsp, onChangeStage }: SoundstageSectionProps) {
  const { t } = useI18n();
  const padRef = useRef<HTMLDivElement>(null);
  const activePointerRef = useRef<number | null>(null);
  const [dragging, setDragging] = useState(false);

  const { leftPct, topPct } = cabinSoundstageToPercent(dsp.balance, dsp.fader);
  const speakers = computeSpeakerWeights(dsp.balance, dsp.fader);
  const activePreset = detectSoundstagePreset(dsp.balance, dsp.fader);

  const updateFromPointer = useCallback(
    (clientX: number, clientY: number) => {
      const pad = padRef.current;
      if (!pad) return;
      const rect = pad.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const normX = (clientX - rect.left) / rect.width;
      const normY = (clientY - rect.top) / rect.height;
      const next = cabinPointerToSoundstage(normX, normY);
      if (next.balance !== dsp.balance || next.fader !== dsp.fader) {
        onChangeStage(next.balance, next.fader);
      }
    },
    [dsp.balance, dsp.fader, onChangeStage],
  );

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    activePointerRef.current = event.pointerId;
    setDragging(true);
    event.currentTarget.setPointerCapture(event.pointerId);
    updateFromPointer(event.clientX, event.clientY);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (activePointerRef.current !== event.pointerId) return;
    updateFromPointer(event.clientX, event.clientY);
  };

  const endPointer = (event: PointerEvent<HTMLDivElement>) => {
    if (activePointerRef.current !== event.pointerId) return;
    activePointerRef.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const formatBalance = (val: number) => {
    if (val === 0) return t("settings.subpages.audioDsp.center");
    return val < 0
      ? `${t("settings.subpages.audioDsp.balanceLeft")} ${Math.abs(val)}`
      : `${t("settings.subpages.audioDsp.balanceRight")} ${val}`;
  };

  const formatFader = (val: number) => {
    if (val === 0) return t("settings.subpages.audioDsp.center");
    return val > 0
      ? `${t("settings.subpages.audioDsp.faderFront")} ${val}`
      : `${t("settings.subpages.audioDsp.faderRear")} ${Math.abs(val)}`;
  };

  return (
    <div className="flex h-full min-h-0 items-center gap-10">
      {/* Tall upright Grand Modus 2D Cabin Pad using full subpage height (~336px) */}
      <div className="flex h-full shrink-0 items-center py-0.5">
        <div
          ref={padRef}
          role="application"
          aria-label={t("settings.subpages.audioDsp.cabinAlt")}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endPointer}
          onPointerCancel={endPointer}
          className="relative aspect-[3/4] h-full max-h-[340px] cursor-grab select-none touch-none overflow-hidden rounded-3xl active:cursor-grabbing"
        >
          {/* Upright cabin image gently zoomed to trim empty margins and feathered smoothly into the stage */}
          <img
            src={audioPositionImg}
            alt={t("settings.subpages.audioDsp.cabinAlt")}
            draggable={false}
            className="pointer-events-none h-full w-full scale-[1.06] object-cover brightness-[1.14] contrast-[1.08] [mask-image:radial-gradient(ellipse_94%_96%_at_50%_50%,#000_76%,transparent_100%)] [-webkit-mask-image:radial-gradient(ellipse_94%_96%_at_50%_50%,#000_76%,transparent_100%)]"
          />

          {/* Soft acoustic amber spotlight illuminating the focused seats */}
          <div
            aria-hidden="true"
            style={{
              background: `radial-gradient(circle at ${leftPct}% ${topPct}%, rgba(244, 158, 10, 0.38) 0%, rgba(244, 158, 10, 0.14) 24%, transparent 52%)`,
            }}
            className="pointer-events-none absolute inset-0 mix-blend-screen"
          />

          {/* Subtle crosshair reference axes centered between front & rear seats */}
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-6 left-1/2 w-px -translate-x-1/2 bg-white/15"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-4 top-[60%] h-px bg-white/15"
          />

          {/* Dynamic 4-door speaker glow indicators (FL top-left, FR top-right, RL bottom-left, RR bottom-right) */}
          {(
            [
              { id: "fl", weight: speakers.fl, pos: "left-3 top-[36%]" },
              { id: "fr", weight: speakers.fr, pos: "right-3 top-[36%]" },
              { id: "rl", weight: speakers.rl, pos: "bottom-[14%] left-3" },
              { id: "rr", weight: speakers.rr, pos: "bottom-[14%] right-3" },
            ] as const
          ).map((spk) => (
            <span
              key={spk.id}
              aria-hidden="true"
              style={{
                opacity: 0.22 + spk.weight * 0.78,
                transform: `scale(${0.75 + spk.weight * 0.45})`,
              }}
              className={cn(
                "pointer-events-none absolute size-3 rounded-full border border-warm-200/80 bg-warm-400 shadow-[0_0_14px_rgba(244,158,10,0.95)] transition-[opacity,transform] duration-150",
                spk.pos,
              )}
            />
          ))}

          {/* Glowing listening sweet-spot crosshair puck */}
          <div
            aria-hidden="true"
            style={{ left: `${leftPct}%`, top: `${topPct}%` }}
            className={cn(
              "pointer-events-none absolute -translate-x-1/2 -translate-y-1/2",
              !dragging && "transition-[left,top] duration-150 ease-out",
            )}
          >
            <span className="absolute left-1/2 top-1/2 size-20 -translate-x-1/2 -translate-y-1/2 rounded-full border border-warm-400/45 bg-warm-500/12" />
            <span className="absolute left-1/2 top-1/2 size-11 -translate-x-1/2 -translate-y-1/2 rounded-full border border-warm-300/80 bg-warm-500/22" />
            <span className="relative block size-4 rounded-full border-2 border-warm-50 bg-warm-500 shadow-[0_0_18px_rgba(244,158,10,1)]" />
          </div>
        </div>
      </div>

      {/* Right column: quick seat focus + Balance & Fader ShadCN Sliders */}
      <div className="flex min-w-0 flex-1 flex-col justify-center gap-6">
        <div className="flex flex-col gap-2">
          <span className="text-xs uppercase tracking-[0.18em] text-warm-100/45">
            {t("settings.subpages.audioDsp.focusLabel")}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {FOCUS_PRESETS.map((item) => {
              const active = activePreset === item.id;
              return (
                <Button
                  key={item.id}
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-pressed={active}
                  onClick={() => {
                    const target = SOUNDSTAGE_PRESETS[item.id];
                    onChangeStage(target.balance, target.fader);
                  }}
                  className={cn(
                    "h-9 rounded-full border px-4 text-xs font-medium tracking-wide transition-colors",
                    active
                      ? "border-warm-400/70 bg-warm-500 text-black hover:bg-warm-400 hover:text-black"
                      : "border-white/10 bg-white/[0.04] text-warm-100/75 hover:border-white/20 hover:bg-white/[0.08] hover:text-warm-50",
                  )}
                >
                  {t(item.labelKey)}
                </Button>
              );
            })}
          </div>
        </div>

        {/* Balance ShadCN Slider */}
        <div className="flex flex-col gap-2">
          <div className="flex items-baseline justify-between gap-4">
            <span className="text-base font-medium tracking-wide text-warm-50">
              {t("settings.subpages.audioDsp.balance")}
            </span>
            <span
              className={cn(
                "text-sm font-medium [font-variant-numeric:tabular-nums]",
                dsp.balance !== 0 ? "text-warm-400" : "text-warm-100/60",
              )}
            >
              {formatBalance(dsp.balance)}
            </span>
          </div>

          <div className="flex items-center gap-3">
            <span className="w-8 text-xs uppercase tracking-wider text-warm-100/45">
              {t("settings.subpages.audioDsp.balanceLeft")}
            </span>
            <div className="relative flex flex-1 items-center py-1">
              <span
                aria-hidden="true"
                className="pointer-events-none absolute left-1/2 top-1/2 h-3.5 w-px -translate-x-1/2 -translate-y-1/2 bg-white/25"
              />
              <Slider
                value={[dsp.balance]}
                min={STAGE_MIN}
                max={STAGE_MAX}
                step={1}
                aria-label={t("settings.subpages.audioDsp.balance")}
                aria-valuetext={formatBalance(dsp.balance)}
                onValueChange={([next]) => onChangeStage(next, dsp.fader)}
                trackClassName="bg-white/12 data-[orientation=horizontal]:h-2"
                rangeClassName="bg-warm-500"
                thumbClassName="size-5 border-warm-400 bg-warm-50 shadow-[0_0_12px_rgba(244,158,10,0.45)]"
              />
            </div>
            <span className="w-8 text-right text-xs uppercase tracking-wider text-warm-100/45">
              {t("settings.subpages.audioDsp.balanceRight")}
            </span>
          </div>
        </div>

        {/* Fader ShadCN Slider */}
        <div className="flex flex-col gap-2">
          <div className="flex items-baseline justify-between gap-4">
            <span className="text-base font-medium tracking-wide text-warm-50">
              {t("settings.subpages.audioDsp.fader")}
            </span>
            <span
              className={cn(
                "text-sm font-medium [font-variant-numeric:tabular-nums]",
                dsp.fader !== 0 ? "text-warm-400" : "text-warm-100/60",
              )}
            >
              {formatFader(dsp.fader)}
            </span>
          </div>

          <div className="flex items-center gap-3">
            <span className="w-8 text-xs uppercase tracking-wider text-warm-100/45">
              {t("settings.subpages.audioDsp.faderRear")}
            </span>
            <div className="relative flex flex-1 items-center py-1">
              <span
                aria-hidden="true"
                className="pointer-events-none absolute left-1/2 top-1/2 h-3.5 w-px -translate-x-1/2 -translate-y-1/2 bg-white/25"
              />
              <Slider
                value={[dsp.fader]}
                min={STAGE_MIN}
                max={STAGE_MAX}
                step={1}
                aria-label={t("settings.subpages.audioDsp.fader")}
                aria-valuetext={formatFader(dsp.fader)}
                onValueChange={([next]) => onChangeStage(dsp.balance, next)}
                trackClassName="bg-white/12 data-[orientation=horizontal]:h-2"
                rangeClassName="bg-warm-500"
                thumbClassName="size-5 border-warm-400 bg-warm-50 shadow-[0_0_12px_rgba(244,158,10,0.45)]"
              />
            </div>
            <span className="w-8 text-right text-xs uppercase tracking-wider text-warm-100/45">
              {t("settings.subpages.audioDsp.faderFront")}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
