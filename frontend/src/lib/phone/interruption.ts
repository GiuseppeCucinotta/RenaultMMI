import type { BluetoothMode } from "@/types/bluetooth";

/**
 * What `CallCoordinator` tells Electron main about the music interruption:
 * `true`/`false` to send, `null` to send nothing.
 *
 * Only service-mode state is real call state. `loading` and `mock` (a failed
 * probe falls back to an idle mock) never send anything: with the service
 * unreachable, keeping the music paused is the safe side, and the next service
 * frame sends the truth. `lastSent` (null before the first send) suppresses
 * duplicates.
 */
export function interruptionCommand(
  mode: BluetoothMode,
  inProgress: boolean,
  lastSent: boolean | null,
): boolean | null {
  if (mode !== "service") return null;
  return inProgress === lastSent ? null : inProgress;
}
