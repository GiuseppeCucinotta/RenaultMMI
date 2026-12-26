import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useSettingsContext } from "@/context/settings";
import { useEntertainmentVolume } from "@/hooks/useEntertainmentVolume";
import {
  ENTERTAINMENT_VOLUME_MAX,
  VOLUME_OSD_HIDE_DELAY_MS,
} from "@/constants/entertainment";
import { OSD_ANCHOR_CLASS, OSD_MOTION, OSD_SURFACE_CLASS } from "@/constants/osd";
import { cn } from "@/lib/utils";
import { OsdVolumeBar } from "@/components/OsdVolumeBar";

interface VolumeIndicatorProps {
  /** True while a call is up: the call pill owns the OSD then (design §7.1). */
  suppressed?: boolean;
}

/**
 * Car-style volume overlay. Fades in at the bottom-center whenever the
 * entertainment volume value changes and auto-hides after a short delay.
 * Deliberately does not pop up on first mount or on source switches, nor while
 * it is suppressed.
 */
export function VolumeIndicator({ suppressed = false }: VolumeIndicatorProps) {
  const { volume } = useEntertainmentVolume();
  const { values: settingsValues } = useSettingsContext();
  const [visible, setVisible] = useState(false);
  const previousVolumeRef = useRef<number | null>(null);
  const hideTimerRef = useRef<number | null>(null);

  const rawDurationSec = Number(settingsValues.display?.osdDurationSec);
  const hideDelayMs =
    Number.isFinite(rawDurationSec) && rawDurationSec > 0
      ? rawDurationSec * 1000
      : VOLUME_OSD_HIDE_DELAY_MS;

  useEffect(() => {
    if (previousVolumeRef.current === null) {
      previousVolumeRef.current = volume;
      return;
    }
    if (volume === previousVolumeRef.current) return;
    previousVolumeRef.current = volume;
    if (suppressed) return;

    setVisible(true);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(
      () => setVisible(false),
      hideDelayMs,
    );
  }, [volume, suppressed, hideDelayMs]);

  // A call taking over hides a pending overlay for good, not just until it ends.
  useEffect(() => {
    if (!suppressed) return;
    setVisible(false);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
  }, [suppressed]);

  useEffect(
    () => () => {
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    },
    [],
  );

  return (
    <div className={OSD_ANCHOR_CLASS}>
      <AnimatePresence>
        {visible && !suppressed && (
          <motion.div
            {...OSD_MOTION}
            role="status"
            aria-live="polite"
            className={cn(OSD_SURFACE_CLASS, "flex items-center px-6 py-4")}
          >
            <OsdVolumeBar label="Entertainment" value={volume} max={ENTERTAINMENT_VOLUME_MAX} />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
