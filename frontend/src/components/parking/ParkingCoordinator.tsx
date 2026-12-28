import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { parkingSettingsFromValues, type ParkingSettings } from "@shared/parking-audio";

import { useBluetoothContext } from "@/context/bluetooth";
import { useSettingsContext } from "@/context/settings";
import { dispatchPowerEvent, usePowerLifecycle } from "@/hooks/usePowerLifecycle";
import { getVehicle, useVehicle, useVehicleSelector } from "@/hooks/useVehicle";
import {
  closeParkingManually,
  expireParkingHold,
  INITIAL_PARKING_LIFECYCLE,
  openParkingManually,
  reduceParkingVehicle,
  type ParkingLifecycleState,
} from "@/lib/parking/lifecycle";
import { summarizeParkingSensors } from "@/lib/parking/sensors";
import { ParkingBeeper, playEngagementChime } from "@/lib/parking/sound-engine";
import { isCallInProgress } from "@/lib/phone/pill";
import { ParkingOverlay } from "./ParkingOverlay";

export interface ParkingCoordinatorProps {
  /** Monotonic counter bumped by the Home `parking` tile to open Park Assist manually. */
  manualOpenRequest: number;
  /** Optional monotonic counter to close Park Assist externally. */
  manualCloseRequest?: number;
  reducedMotion: boolean;
  /** Notifies the host whenever Park Assist opens or closes. */
  onOpenChange?: (open: boolean) => void;
}

type DuckingAudioApi = EntertainmentAudioApi & {
  setDuckingSource?: (
    source: string,
    active: boolean,
    attenuationPct?: number,
  ) => Promise<EntertainmentVolumeState>;
};

function applyParkingDucking(active: boolean, attenuationPct?: number): void {
  const api = window.entertainmentAudio as DuckingAudioApi | undefined;
  if (!api) return;
  if (typeof api.setDuckingSource === "function") {
    void api.setDuckingSource("parking", active, attenuationPct).catch(() => undefined);
  } else {
    void api.setDucking(active, attenuationPct).catch(() => undefined);
  }
}

interface ParkingActiveSessionProps {
  open: boolean;
  settings: ParkingSettings;
  soundMuted: boolean;
  callInProgress: boolean;
  reducedMotion: boolean;
  onToggleSoundMuted: () => void;
  onClose: () => void;
  onExited: () => void;
}

/**
 * Mounted ONLY while Park Assist is active (or finishing its exit fade).
 * Keeps full `useVehicle()` telemetry & `ParkingBeeper` isolated from the idle
 * `ParkingCoordinator`, guaranteeing zero re-renders on normal driving CAN ticks.
 */
function ParkingActiveSession({
  open,
  settings,
  soundMuted,
  callInProgress,
  reducedMotion,
  onToggleSoundMuted,
  onClose,
  onExited,
}: ParkingActiveSessionProps) {
  const vehicle = useVehicle();
  const beeperRef = useRef<ParkingBeeper | null>(null);

  const sensors = useMemo(
    () => summarizeParkingSensors(vehicle.parkingSensors),
    [vehicle.parkingSensors],
  );

  // Acoustic PDC beeper (muted automatically during phone calls)
  useEffect(() => {
    if (!beeperRef.current) beeperRef.current = new ParkingBeeper();
    const soundActive = open && !soundMuted && !callInProgress;

    beeperRef.current.update({
      active: soundActive,
      closestCm: sensors.closestCm,
      soundType: settings.soundType,
      pitchSemitones: settings.soundPitchSemitones,
      volumePct: settings.soundVolumePct,
    });
  }, [
    open,
    soundMuted,
    callInProgress,
    sensors.closestCm,
    settings.soundType,
    settings.soundPitchSemitones,
    settings.soundVolumePct,
  ]);

  useEffect(() => {
    return () => {
      beeperRef.current?.dispose();
      beeperRef.current = null;
    };
  }, []);

  return (
    <ParkingOverlay
      open={open}
      vehicle={vehicle}
      sensors={sensors}
      guidelinesDefault={settings.guidelinesDefault}
      soundMuted={soundMuted}
      onToggleSoundMuted={onToggleSoundMuted}
      reducedMotion={reducedMotion}
      onClose={onClose}
      onExited={onExited}
    />
  );
}

/**
 * Global coordinator mounted inside `App`:
 *  - Opens Park Assist automatically on `reverseGear` (with hysteresis & speed dismiss).
 *  - Opens/closes manually via request counters from the shell.
 *  - Coordinates cleanly with the Power Lifecycle (dismissing Welcome on reverse; force-closing
 *    behind Standby/Goodbye so no camera, WebGL, ducking, or beeping stays alive).
 *  - Subscribes narrowly to vehicle state while closed (zero re-renders on driving ticks).
 *  - Applies temporary entertainment audio ducking while maneuvering without race spikes.
 */
export function ParkingCoordinator({
  manualOpenRequest,
  manualCloseRequest,
  reducedMotion,
  onOpenChange,
}: ParkingCoordinatorProps) {
  const power = usePowerLifecycle();
  const { values: settingsValues } = useSettingsContext();
  const { state: bluetoothState } = useBluetoothContext();

  const settings = useMemo(
    () => parkingSettingsFromValues(settingsValues.vehicle),
    [settingsValues.vehicle],
  );
  const callInProgress = isCallInProgress(bluetoothState.calls);
  const blockedByPower = power.phase === "standby" || power.phase === "goodbye";

  const [lifecycle, setLifecycle] = useState<ParkingLifecycleState>(INITIAL_PARKING_LIFECYCLE);
  const isOpen = lifecycle.open && !blockedByPower;

  // Keep the session mounted just long enough for the exit animation to finish.
  const [keepSessionMounted, setKeepSessionMounted] = useState(false);

  // Per-session sound override (`null` = follow Settings default; boolean = user toggled).
  const [sessionSoundOverride, setSessionSoundOverride] = useState<boolean | null>(null);

  // Narrow vehicle subscriptions: while closed, speed selector always returns 0 so
  // driving telemetry ticks never trigger a coordinator re-render.
  const reverseGear = useVehicleSelector((v) => v.reverseGear);
  const speedKmh = useVehicleSelector((v) => (isOpen ? v.speedKmh : 0));

  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;
  const lastManualOpenRef = useRef(manualOpenRequest);
  const lastManualCloseRef = useRef(manualCloseRequest ?? 0);
  const prevReverseWhileRunningRef = useRef(reverseGear && power.phase === "running");
  const stopEngageChimeRef = useRef<(() => void) | null>(null);
  const wasDuckedRef = useRef(false);

  const effectiveSoundEnabled = sessionSoundOverride ?? settings.soundEnabled;
  const soundMuted = !effectiveSoundEnabled;

  // Keep active session mounted while open or finishing its exit animation.
  useEffect(() => {
    if (isOpen) {
      setKeepSessionMounted(true);
    } else if (blockedByPower) {
      setKeepSessionMounted(false);
    }
  }, [isOpen, blockedByPower]);

  // Notify parent on open state changes.
  useEffect(() => {
    onOpenChange?.(isOpen);
  }, [isOpen, onOpenChange]);

  // Dismiss Welcome curtain immediately if reverse gear engages so Park Assist is visible.
  useEffect(() => {
    if (power.phase === "welcome" && reverseGear) {
      dispatchPowerEvent({ type: "force_running" });
    }
  }, [power.phase, reverseGear]);

  // Force Park Assist closed during Standby or Goodbye.
  useEffect(() => {
    if (!blockedByPower) return;
    stopEngageChimeRef.current?.();
    stopEngageChimeRef.current = null;
    setLifecycle(INITIAL_PARKING_LIFECYCLE);
  }, [blockedByPower]);

  // Boot-registered capture-phase Escape listener takes priority over later-mounted
  // subpage listeners (e.g. hidden Settings `SubpageHost`) when Park Assist is open.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !isOpenRef.current) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      setLifecycle((prev) => closeParkingManually(prev));
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  // Manual open from Home tile
  useEffect(() => {
    if (manualOpenRequest === lastManualOpenRef.current) return;
    lastManualOpenRef.current = manualOpenRequest;
    if (blockedByPower) return;
    setLifecycle((prev) => openParkingManually(prev));
  }, [manualOpenRequest, blockedByPower]);

  // External manual close request
  useEffect(() => {
    if (manualCloseRequest === undefined || manualCloseRequest === lastManualCloseRef.current) {
      return;
    }
    lastManualCloseRef.current = manualCloseRequest;
    setLifecycle((prev) => closeParkingManually(prev));
  }, [manualCloseRequest]);

  // Reset per-session sound override when Park Assist closes
  useEffect(() => {
    if (!isOpen) setSessionSoundOverride(null);
  }, [isOpen]);

  // Observe reverse gear + vehicle speed for automatic open/close (monotonic clock)
  useEffect(() => {
    if (power.phase !== "running") return;
    setLifecycle((prev) =>
      reduceParkingVehicle(prev, {
        reverseGear,
        speedKmh,
        autoOpen: settings.autoOpen,
        nowMs: performance.now(),
      }),
    );
  }, [power.phase, reverseGear, speedKmh, settings.autoOpen]);

  // Hold-timeout timer when exiting reverse gear (monotonic clock)
  useEffect(() => {
    if (!isOpen || lifecycle.holdUntilMs === null) return;
    const delay = Math.max(0, lifecycle.holdUntilMs - performance.now());
    const timer = window.setTimeout(() => {
      setLifecycle((prev) => expireParkingHold(prev, performance.now()));
    }, delay + 16);
    return () => window.clearTimeout(timer);
  }, [isOpen, lifecycle.holdUntilMs]);

  // Entertainment audio ducking while Park Assist is open.
  // Never depends on `callInProgress` (EntertainmentVolumeController owns interrupted vs ducked)
  // and never emits `false` in the dependency cleanup (avoids volume spikes during slider drags).
  const shouldDuck = isOpen && settings.audioDucking && power.phase === "running";
  useEffect(() => {
    if (!shouldDuck && !wasDuckedRef.current) return;
    wasDuckedRef.current = shouldDuck;
    applyParkingDucking(shouldDuck, settings.audioDuckingPct);
  }, [shouldDuck, settings.audioDuckingPct]);

  // Release ducking and stop any chime strictly on unmount.
  useEffect(() => {
    return () => {
      stopEngageChimeRef.current?.();
      stopEngageChimeRef.current = null;
      if (wasDuckedRef.current) {
        wasDuckedRef.current = false;
        applyParkingDucking(false);
      }
    };
  }, []);

  // Play a short confirmation chime on reverse engagement only when Park Assist is
  // actually opening (`autoOpen` or already open) and the system is `running`.
  const reverseWhileRunning = reverseGear && power.phase === "running";
  useEffect(() => {
    const wasReverse = prevReverseWhileRunningRef.current;
    prevReverseWhileRunningRef.current = reverseWhileRunning;

    if (
      !wasReverse &&
      reverseWhileRunning &&
      (settings.autoOpen || lifecycle.open) &&
      effectiveSoundEnabled &&
      !callInProgress
    ) {
      const hasObstacle = summarizeParkingSensors(getVehicle().parkingSensors).hasObstacle;
      if (!hasObstacle) {
        stopEngageChimeRef.current?.();
        stopEngageChimeRef.current = playEngagementChime({
          soundType: settings.soundType,
          pitchSemitones: settings.soundPitchSemitones,
          volumePct: settings.soundVolumePct,
        });
      }
    }
  }, [
    reverseWhileRunning,
    settings.autoOpen,
    lifecycle.open,
    effectiveSoundEnabled,
    callInProgress,
    settings.soundType,
    settings.soundPitchSemitones,
    settings.soundVolumePct,
  ]);

  const handleClose = useCallback(() => {
    setLifecycle((prev) => closeParkingManually(prev));
  }, []);

  const handleToggleMute = useCallback(() => {
    setSessionSoundOverride((prev) => !(prev ?? settings.soundEnabled));
  }, [settings.soundEnabled]);

  const handleExited = useCallback(() => {
    if (!isOpenRef.current) {
      setKeepSessionMounted(false);
    }
  }, []);

  const showSession = !blockedByPower && (isOpen || keepSessionMounted);
  if (!showSession) return null;

  return (
    <ParkingActiveSession
      open={isOpen}
      settings={settings}
      soundMuted={soundMuted}
      callInProgress={callInProgress}
      reducedMotion={reducedMotion}
      onToggleSoundMuted={handleToggleMute}
      onClose={handleClose}
      onExited={handleExited}
    />
  );
}
