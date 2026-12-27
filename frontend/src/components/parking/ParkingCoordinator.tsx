import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { parkingSettingsFromValues } from "@shared/parking-audio";

import { useBluetoothContext } from "@/context/bluetooth";
import { useSettingsContext } from "@/context/settings";
import { useVehicle } from "@/hooks/useVehicle";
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
  reducedMotion: boolean;
}

/**
 * Global coordinator mounted inside `App`:
 *  - Opens Park Assist automatically on `reverseGear` rising edge (with hysteresis & speed dismiss).
 *  - Opens manually when the driver taps the Home `parking` tile.
 *  - Drives the customizable Web Audio `ParkingBeeper` (muted automatically during phone calls).
 *  - Applies temporary entertainment audio ducking while maneuvering (never touching system volume).
 */
export function ParkingCoordinator({
  manualOpenRequest,
  reducedMotion,
}: ParkingCoordinatorProps) {
  const vehicle = useVehicle();
  const { values: settingsValues } = useSettingsContext();
  const { state: bluetoothState } = useBluetoothContext();

  const settings = useMemo(
    () => parkingSettingsFromValues(settingsValues.vehicle),
    [settingsValues.vehicle],
  );
  const callInProgress = isCallInProgress(bluetoothState.calls);

  const [lifecycle, setLifecycle] = useState<ParkingLifecycleState>(INITIAL_PARKING_LIFECYCLE);
  const [sessionMuted, setSessionMuted] = useState(false);
  const beeperRef = useRef<ParkingBeeper | null>(null);
  const lastManualReqRef = useRef(manualOpenRequest);
  const prevReverseRef = useRef(vehicle.reverseGear);
  const stopEngageChimeRef = useRef<(() => void) | null>(null);

  // Manual open from Home tile
  useEffect(() => {
    if (manualOpenRequest === lastManualReqRef.current) return;
    lastManualReqRef.current = manualOpenRequest;
    setLifecycle((prev) => openParkingManually(prev));
  }, [manualOpenRequest]);

  // Reset per-session mute when Park Assist closes
  useEffect(() => {
    if (!lifecycle.open) setSessionMuted(false);
  }, [lifecycle.open]);

  // Observe reverse gear + vehicle speed for automatic open/close
  useEffect(() => {
    setLifecycle((prev) =>
      reduceParkingVehicle(prev, {
        reverseGear: vehicle.reverseGear,
        speedKmh: vehicle.speedKmh,
        autoOpen: settings.autoOpen,
        nowMs: Date.now(),
      }),
    );
  }, [vehicle.reverseGear, vehicle.speedKmh, settings.autoOpen]);

  // Hold-timeout timer when exiting reverse gear
  useEffect(() => {
    if (!lifecycle.open || lifecycle.holdUntilMs === null) return;
    const delay = Math.max(0, lifecycle.holdUntilMs - Date.now());
    const timer = window.setTimeout(() => {
      setLifecycle((prev) => expireParkingHold(prev, Date.now()));
    }, delay + 16);
    return () => window.clearTimeout(timer);
  }, [lifecycle.open, lifecycle.holdUntilMs]);

  const sensors = useMemo(
    () => summarizeParkingSensors(vehicle.parkingSensors),
    [vehicle.parkingSensors],
  );

  // Entertainment audio ducking while Park Assist is open
  useEffect(() => {
    const shouldDuck = lifecycle.open && settings.audioDucking && !callInProgress;
    void window.entertainmentAudio
      ?.setDucking(shouldDuck, settings.audioDuckingPct)
      .catch(() => undefined);
    return () => {
      if (shouldDuck) {
        void window.entertainmentAudio?.setDucking(false).catch(() => undefined);
      }
    };
  }, [lifecycle.open, settings.audioDucking, settings.audioDuckingPct, callInProgress]);

  // Acoustic PDC beeper
  useEffect(() => {
    if (!beeperRef.current) beeperRef.current = new ParkingBeeper();
    const soundActive =
      lifecycle.open && settings.soundEnabled && !sessionMuted && !callInProgress;

    beeperRef.current.update({
      active: soundActive,
      closestCm: sensors.closestCm,
      soundType: settings.soundType,
      pitchSemitones: settings.soundPitchSemitones,
      volumePct: settings.soundVolumePct,
    });
  }, [
    lifecycle.open,
    settings.soundEnabled,
    settings.soundType,
    settings.soundPitchSemitones,
    settings.soundVolumePct,
    sessionMuted,
    callInProgress,
    sensors.closestCm,
  ]);

  // Play a short confirmation beep in the selected sound pack on reverse engagement
  useEffect(() => {
    const wasReverse = prevReverseRef.current;
    prevReverseRef.current = vehicle.reverseGear;

    if (
      !wasReverse &&
      vehicle.reverseGear &&
      !sensors.hasObstacle &&
      settings.soundEnabled &&
      !sessionMuted &&
      !callInProgress
    ) {
      stopEngageChimeRef.current?.();
      stopEngageChimeRef.current = playEngagementChime({
        soundType: settings.soundType,
        pitchSemitones: settings.soundPitchSemitones,
        volumePct: settings.soundVolumePct,
      });
    }
  }, [
    vehicle.reverseGear,
    sensors.hasObstacle,
    settings.soundEnabled,
    settings.soundType,
    settings.soundPitchSemitones,
    settings.soundVolumePct,
    sessionMuted,
    callInProgress,
  ]);

  useEffect(() => {
    return () => {
      stopEngageChimeRef.current?.();
      stopEngageChimeRef.current = null;
      beeperRef.current?.dispose();
      beeperRef.current = null;
    };
  }, []);

  const handleClose = useCallback(() => {
    setLifecycle((prev) => closeParkingManually(prev));
  }, []);

  const handleToggleMute = useCallback(() => {
    setSessionMuted((muted) => !muted);
  }, []);

  return (
    <ParkingOverlay
      open={lifecycle.open}
      vehicle={vehicle}
      sensors={sensors}
      guidelinesDefault={settings.guidelinesDefault}
      soundMuted={!settings.soundEnabled || sessionMuted}
      onToggleSoundMuted={handleToggleMute}
      reducedMotion={reducedMotion}
      onClose={handleClose}
    />
  );
}
