import { useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";

import { useSettingsContext } from "@/context/settings";
import { useI18n } from "@/i18n";
import { vehicleScene, type VehicleState } from "@/lib/car/vehicle";
import type { ParkingSensorsSummary } from "@/lib/parking/sensors";
import { resolveCarQuality } from "@/lib/wireframe/quality";
import type { RenderStyle } from "@/lib/wireframe/style";
import { ParkingCameraPane } from "./ParkingCameraPane";
import { ParkingRail, type ParkingViewLayout } from "./ParkingRail";
import { ParkingTopDownPane } from "./ParkingTopDownPane";

export interface ParkingOverlayProps {
  open: boolean;
  vehicle: VehicleState;
  sensors: ParkingSensorsSummary;
  guidelinesDefault: boolean;
  soundMuted: boolean;
  onToggleSoundMuted: () => void;
  reducedMotion: boolean;
  onClose: () => void;
}

/**
 * Full-screen edge-to-edge (1920×480) Park Assist overlay.
 *
 * Mounts above the normal MMI shell + Navbar (`z-30`, below `PowerLifecycleOverlay`
 * and `SettingsSync`), leaving `CallPill` free to float if a phone call is active.
 */
export function ParkingOverlay({
  open,
  vehicle,
  sensors,
  guidelinesDefault,
  soundMuted,
  onToggleSoundMuted,
  reducedMotion,
  onClose,
}: ParkingOverlayProps) {
  const { t } = useI18n();
  const { values: settingsValues } = useSettingsContext();
  const [showGuidelines, setShowGuidelines] = useState(guidelinesDefault);
  const [showZones, setShowZones] = useState(true);
  const [layout, setLayout] = useState<ParkingViewLayout>("split");
  const [brightnessPct, setBrightnessPct] = useState(100);
  const [contrastPct, setContrastPct] = useState(100);

  // Sync guidelines default whenever Park Assist freshly opens.
  useEffect(() => {
    if (open) {
      setShowGuidelines(guidelinesDefault);
      setLayout("split");
    }
  }, [open, guidelinesDefault]);

  // Escape dismisses Park Assist cleanly.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const scene = useMemo(() => vehicleScene(vehicle), [vehicle]);
  const renderStyle: RenderStyle =
    settingsValues.system?.carModelStyle === "solid" ? "solid" : "wireframe";
  const quality = resolveCarQuality(
    typeof settingsValues.system?.graphicsQuality === "string"
      ? settingsValues.system.graphicsQuality
      : import.meta.env.VITE_CAR_QUALITY,
  );

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="parking-overlay"
          role="dialog"
          aria-modal="true"
          aria-label={t("parking.title")}
          initial={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 1.02 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.99 }}
          transition={{ duration: reducedMotion ? 0.12 : 0.22, ease: [0.22, 1, 0.36, 1] }}
          className="fixed inset-0 z-30 flex h-screen w-screen overflow-hidden bg-[#050608]"
        >
          <ParkingRail
            soundMuted={soundMuted}
            onToggleSoundMuted={onToggleSoundMuted}
            showGuidelines={showGuidelines}
            onToggleGuidelines={() => setShowGuidelines((v) => !v)}
            showZones={showZones}
            onToggleZones={() => setShowZones((v) => !v)}
            layout={layout}
            onToggleLayout={() => setLayout((cur) => (cur === "split" ? "sensors" : "split"))}
            brightnessPct={brightnessPct}
            contrastPct={contrastPct}
            onBrightnessChange={setBrightnessPct}
            onContrastChange={setContrastPct}
            onResetCameraTuning={() => {
              setBrightnessPct(100);
              setContrastPct(100);
            }}
            onClose={onClose}
          />

          <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
            <ParkingTopDownPane
              scene={scene}
              sensors={sensors}
              steeringAngleDeg={vehicle.steeringAngleDeg}
              reverseGear={vehicle.reverseGear}
              showZones={showZones}
              showGuidelines={showGuidelines}
              renderStyle={renderStyle}
              quality={quality}
              expanded={layout === "sensors"}
            />

            {layout === "split" && (
              <ParkingCameraPane
                active={open}
                steeringAngleDeg={vehicle.steeringAngleDeg}
                sensors={sensors}
                showGuidelines={showGuidelines}
                showZones={showZones}
                brightnessPct={brightnessPct}
                contrastPct={contrastPct}
              />
            )}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
