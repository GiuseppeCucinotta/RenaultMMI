import { useEffect, useRef } from "react";
import { useBluetoothContext } from "@/context/bluetooth";
import { useSettingsContext } from "@/context/settings";
import { startChime } from "@/lib/phone/chime";
import { interruptionCommand } from "@/lib/phone/interruption";
import { isCallInProgress, shouldPlayChime } from "@/lib/phone/pill";

/**
 * Side effects of a call, owned by the main window (design §6.4): tells Electron
 * main to pause/resume the entertainment source, and rings the local fallback
 * chime while a call is incoming and the phone is not ringing in-band.
 * Renders nothing.
 */
interface CallCoordinatorProps {
  /** Suppress local ringtone chime while display/system is in Standby. */
  suppressed?: boolean;
}

export function CallCoordinator({ suppressed = false }: CallCoordinatorProps) {
  const { state, mode } = useBluetoothContext();
  const { values: settingsValues } = useSettingsContext();
  const inProgress = isCallInProgress(state.calls);
  const carRingtoneEnabled = settingsValues.audio?.carRingtone !== false;
  const ringing = !suppressed && carRingtoneEnabled && shouldPlayChime(state.calls);
  const lastSentRef = useRef<boolean | null>(null);

  useEffect(() => {
    // Only service-mode state is real: a loading placeholder or a transient
    // mock fallback mid-call (renderer reload, one failed probe) must not
    // resume the music over a live call.
    const command = interruptionCommand(mode, inProgress, lastSentRef.current);
    if (command === null) return;
    const api = window.entertainmentAudio;
    if (!api) return;
    lastSentRef.current = command;
    api.setInterrupted(command).catch((error: unknown) => {
      console.error("[call] setInterrupted failed", error);
      // Forget the failed send so the next change re-sends the full truth.
      if (lastSentRef.current === command) lastSentRef.current = null;
    });
  }, [inProgress, mode]);

  useEffect(() => (ringing ? startChime() : undefined), [ringing]);

  return null;
}
