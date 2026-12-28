import { useEffect, useState } from "react";
import {
  CarFront,
  Columns2,
  Contrast,
  FlipHorizontal2,
  GitFork,
  Home,
  Radar,
  RotateCcw,
  Sun,
  Volume2,
  VolumeX,
} from "lucide-react";

import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";

export type ParkingViewLayout = "split" | "sensors";

export interface ParkingRailProps {
  soundMuted: boolean;
  onToggleSoundMuted: () => void;
  showGuidelines: boolean;
  onToggleGuidelines: () => void;
  showZones: boolean;
  onToggleZones: () => void;
  layout: ParkingViewLayout;
  onToggleLayout: () => void;
  brightnessPct: number;
  contrastPct: number;
  mirrored?: boolean;
  onBrightnessChange: (value: number) => void;
  onContrastChange: (value: number) => void;
  onToggleMirrored?: () => void;
  onResetCameraTuning: () => void;
  onClose: () => void;
}

interface RailButtonProps {
  label: string;
  active?: boolean;
  disabled?: boolean;
  accent?: "amber" | "red";
  onClick: () => void;
  children: React.ReactNode;
}

function RailButton({
  label,
  active = false,
  disabled = false,
  accent = "amber",
  onClick,
  children,
}: RailButtonProps) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={label}
      aria-pressed={active}
      title={label}
      onClick={onClick}
      className={cn(
        "relative flex h-14 w-16 items-center justify-center rounded-2xl border transition-all duration-150",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80 active:scale-95",
        "disabled:pointer-events-none disabled:opacity-35",
        active
          ? accent === "red"
            ? "border-red-500/50 bg-red-500/15 text-red-300"
            : "border-warm-500/55 bg-warm-500/15 text-warm-300 shadow-[0_0_16px_rgba(245,158,11,0.18)]"
          : "border-white/8 bg-white/[0.03] text-warm-100/55 hover:border-white/20 hover:bg-white/[0.08] hover:text-warm-100",
      )}
    >
      {/* BMW-inspired vertical active indicator pill on the left edge */}
      {active && (
        <span
          aria-hidden="true"
          className={cn(
            "absolute left-1.5 top-1/2 h-5 w-1 -translate-y-1/2 rounded-full",
            accent === "red" ? "bg-red-400" : "bg-warm-400",
          )}
        />
      )}
      {children}
    </button>
  );
}

/**
 * Slim full-height left vertical toolbar inspired by BMW Parking Assist,
 * modernized in RenaultMMI dark glass & warm amber styling.
 */
export function ParkingRail({
  soundMuted,
  onToggleSoundMuted,
  showGuidelines,
  onToggleGuidelines,
  showZones,
  onToggleZones,
  layout,
  onToggleLayout,
  brightnessPct,
  contrastPct,
  mirrored = true,
  onBrightnessChange,
  onContrastChange,
  onToggleMirrored,
  onResetCameraTuning,
  onClose,
}: ParkingRailProps) {
  const { t } = useI18n();
  const [tuningOpen, setTuningOpen] = useState(false);

  // Close the camera tuning popover automatically when switching to sensors-only view.
  useEffect(() => {
    if (layout === "sensors") setTuningOpen(false);
  }, [layout]);

  const tuningModified = brightnessPct !== 100 || contrastPct !== 100 || !mirrored;
  const cameraVisible = layout === "split";

  return (
    <aside className="relative z-30 flex h-full w-[86px] shrink-0 flex-col items-center justify-between border-r border-white/10 bg-[#09090B]/92 py-4 backdrop-blur-md">
      {/* Top: Home / Close */}
      <div className="flex flex-col items-center gap-3">
        <button
          type="button"
          aria-label={t("parking.rail.close")}
          title={t("parking.rail.close")}
          onClick={onClose}
          className="flex h-14 w-16 items-center justify-center rounded-2xl border border-white/15 bg-white/[0.06] text-warm-100 transition-all hover:border-warm-500/60 hover:bg-warm-500/15 hover:text-warm-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80 active:scale-95"
        >
          <Home className="size-7" />
        </button>
        <div className="h-px w-10 bg-white/10" aria-hidden="true" />
      </div>

      {/* Middle: BMW-style Parking toggles */}
      <div className="flex flex-col items-center gap-2.5">
        <RailButton
          label={soundMuted ? t("parking.rail.unmute") : t("parking.rail.mute")}
          active={!soundMuted}
          onClick={onToggleSoundMuted}
        >
          {soundMuted ? <VolumeX className="size-6" /> : <Volume2 className="size-6" />}
        </RailButton>

        <RailButton
          label={t("parking.rail.guidelines")}
          active={showGuidelines}
          onClick={onToggleGuidelines}
        >
          <GitFork className="size-6 rotate-180" />
        </RailButton>

        <RailButton
          label={t("parking.rail.zones")}
          active={showZones}
          onClick={onToggleZones}
        >
          <Radar className="size-6" />
        </RailButton>

        <RailButton
          label={t("parking.rail.cameraTuning")}
          disabled={!cameraVisible}
          active={cameraVisible && (tuningOpen || tuningModified)}
          onClick={() => setTuningOpen((open) => !open)}
        >
          <div className="flex items-center gap-0.5">
            <Sun className="size-5" />
            <Contrast className="size-4 opacity-80" />
          </div>
        </RailButton>

        <RailButton
          label={layout === "split" ? t("parking.rail.viewSensors") : t("parking.rail.viewSplit")}
          active={layout === "sensors"}
          onClick={onToggleLayout}
        >
          {layout === "split" ? <Columns2 className="size-6" /> : <CarFront className="size-6" />}
        </RailButton>
      </div>

      {/* Floating camera brightness/contrast/mirror popover */}
      {cameraVisible && tuningOpen && (
        <div
          role="dialog"
          aria-label={t("parking.rail.cameraTuning")}
          className="absolute bottom-6 left-[96px] z-40 w-72 rounded-2xl border border-white/15 bg-[#09090B]/95 p-4 shadow-2xl backdrop-blur-xl"
        >
          <div className="mb-3 flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-[0.18em] text-warm-200/80">
              {t("parking.rail.cameraTuning")}
            </span>
            <button
              type="button"
              disabled={!tuningModified}
              onClick={onResetCameraTuning}
              className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-warm-300 transition-colors hover:bg-warm-500/15 disabled:opacity-35"
            >
              <RotateCcw className="size-3.5" />
              {t("parking.tuning.reset")}
            </button>
          </div>

          <div className="space-y-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs text-warm-100/80">
                <span className="flex items-center gap-1.5">
                  <Sun className="size-3.5 text-warm-400" />
                  {t("parking.tuning.brightness")}
                </span>
                <span className="font-mono tabular-nums text-warm-300">{brightnessPct}%</span>
              </div>
              <Slider
                value={[brightnessPct]}
                min={50}
                max={150}
                step={5}
                onValueChange={(vals) => onBrightnessChange(vals[0] ?? 100)}
                aria-label={t("parking.tuning.brightness")}
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs text-warm-100/80">
                <span className="flex items-center gap-1.5">
                  <Contrast className="size-3.5 text-warm-400" />
                  {t("parking.tuning.contrast")}
                </span>
                <span className="font-mono tabular-nums text-warm-300">{contrastPct}%</span>
              </div>
              <Slider
                value={[contrastPct]}
                min={50}
                max={150}
                step={5}
                onValueChange={(vals) => onContrastChange(vals[0] ?? 100)}
                aria-label={t("parking.tuning.contrast")}
              />
            </div>

            {onToggleMirrored && (
              <div className="flex items-center justify-between border-t border-white/10 pt-3 text-xs text-warm-100/80">
                <span className="flex items-center gap-1.5 font-mono">
                  <FlipHorizontal2 className="size-3.5 text-warm-400" />
                  <span aria-hidden="true">L ⇄ R</span>
                </span>
                <Switch
                  checked={mirrored}
                  onClick={onToggleMirrored}
                  aria-label={`${t("parking.camera.label")} L ⇄ R`}
                />
              </div>
            )}
          </div>
        </div>
      )}
    </aside>
  );
}
