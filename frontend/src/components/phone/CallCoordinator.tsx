import { useEffect } from "react";
import { useBluetoothContext } from "@/context/bluetooth";
import { startChime } from "@/lib/phone/chime";
import { isCallInProgress, shouldPlayChime } from "@/lib/phone/pill";

/**
 * Side effects of a call, owned by the main window (design §6.4): tells Electron
 * main to pause/resume the entertainment source, and rings the local fallback
 * chime while a call is incoming and the phone is not ringing in-band.
 * Renders nothing.
 */
export function CallCoordinator() {
  const { state, mode } = useBluetoothContext();
  const inProgress = isCallInProgress(state.calls);
  const ringing = shouldPlayChime(state.calls);

  useEffect(() => {
    // Wait for the first real state: an idle placeholder mid-call (renderer
    // reload) would otherwise resume the music for a moment.
    if (mode === "loading") return;
    const api = window.entertainmentAudio;
    if (!api) return;
    // Idempotent in main, so the next change re-sends the full truth.
    api.setInterrupted(inProgress).catch((error: unknown) => {
      console.error("[call] setInterrupted failed", error);
    });
  }, [inProgress, mode]);

  useEffect(() => (ringing ? startChime() : undefined), [ringing]);

  return null;
}
