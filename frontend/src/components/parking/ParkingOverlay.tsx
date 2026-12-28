import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";

import { Z_PARKING } from "@/constants/layers";
import { useSettingsContext } from "@/context/settings";
import { useI18n } from "@/i18n";
import { vehicleScene, type VehicleState } from "@/lib/car/vehicle";
import type { ParkingSensorsSummary } from "@/lib/parking/sensors";
import { cn } from "@/lib/utils";
import { resolveCarQuality } from "@/lib/wireframe/quality";
import type { RenderStyle } from "@/lib/wireframe/style";
import { ParkingCameraPane } from "./ParkingCameraPane";
import { ParkingRail, type ParkingViewLayout } from "./ParkingRail";
import { ParkingTopDownPane } from "./ParkingTopDownPane";

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface ParkingOverlayProps {
  open: boolean;
  vehicle: VehicleState;
  sensors: ParkingSensorsSummary;
  guidelinesDefault: boolean;
  soundMuted: boolean;
  onToggleSoundMuted: () => void;
  reducedMotion: boolean;
  onClose: () => void;
  /** Called once the exit animation has completed so the host can unmount the live session. */
  onExited?: () => void;
}

/**
 * Full-screen edge-to-edge (1920×480) Park Assist overlay.
 *
 * Mounts above in-app modals (`Z_PARKING`, below `Z_OSD` and `PowerLifecycleOverlay`),
 * leaving `CallPill` free to float if a phone call is active.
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
  onExited,
}: ParkingOverlayProps) {
  const { t } = useI18n();
  const { values: settingsValues } = useSettingsContext();
  const [showGuidelines, setShowGuidelines] = useState(guidelinesDefault);
  const [showZones, setShowZones] = useState(true);
  const [layout, setLayout] = useState<ParkingViewLayout>("split");
  const [brightnessPct, setBrightnessPct] = useState(100);
  const [contrastPct, setContrastPct] = useState(100);
  const [mirrored, setMirrored] = useState(true);
  const dialogRef = useRef<HTMLDivElement>(null);
  const wasOpenRef = useRef(false);

  // Initialize guidelines & layout strictly on false -> true transitions so changing
  // `guidelinesDefault` while Park Assist is open never resets the user's chosen layout.
  useEffect(() => {
    const freshlyOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (freshlyOpened) {
      setShowGuidelines(guidelinesDefault);
      setLayout("split");
    }
  }, [open, guidelinesDefault]);

  // Capture-phase Escape dismissal + modal Tab focus trap while open.
  useEffect(() => {
    if (!open) return;

    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const focusFrame = window.requestAnimationFrame(() => {
      const dialog = dialogRef.current;
      if (!dialog) return;
      const firstFocusable = dialog.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
      (firstFocusable ?? dialog).focus({ preventScroll: true });
    });

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        onClose();
        return;
      }

      if (event.key !== "Tab") return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusables = Array.from(
        dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      ).filter((el) => el.getClientRects().length > 0 && el.getAttribute("aria-hidden") !== "true");

      if (focusables.length === 0) {
        event.preventDefault();
        dialog.focus({ preventScroll: true });
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const activeEl = document.activeElement;

      if (event.shiftKey) {
        if (activeEl === first || !dialog.contains(activeEl)) {
          event.preventDefault();
          last.focus({ preventScroll: true });
        }
      } else if (activeEl === last || !dialog.contains(activeEl)) {
        event.preventDefault();
        first.focus({ preventScroll: true });
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.cancelAnimationFrame(focusFrame);
      window.removeEventListener("keydown", onKeyDown, true);
      if (previouslyFocused && previouslyFocused.isConnected) {
        previouslyFocused.focus({ preventScroll: true });
      }
    };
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
    <AnimatePresence onExitComplete={onExited}>
      {open && (
        <motion.div
          ref={dialogRef}
          key="parking-overlay"
          role="dialog"
          aria-modal="true"
          aria-label={t("parking.title")}
          tabIndex={-1}
          initial={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 1.02 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.99 }}
          transition={{ duration: reducedMotion ? 0.12 : 0.22, ease: [0.22, 1, 0.36, 1] }}
          className={cn(
            "fixed inset-0 flex h-screen w-screen overflow-hidden bg-[#050608] outline-none",
            Z_PARKING,
          )}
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
            mirrored={mirrored}
            onBrightnessChange={setBrightnessPct}
            onContrastChange={setContrastPct}
            onToggleMirrored={() => setMirrored((m) => !m)}
            onResetCameraTuning={() => {
              setBrightnessPct(100);
              setContrastPct(100);
              setMirrored(true);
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
              reducedMotion={reducedMotion}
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
                mirrored={mirrored}
              />
            )}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
