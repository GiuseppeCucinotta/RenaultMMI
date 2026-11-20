import type { BluetoothMode } from "@/types/bluetooth";

/** What the bluetooth hook does with one health probe. */
export type BluetoothProbeOutcome = "load-service" | "fall-back-to-mock" | "keep";

/**
 * The hook's mode transition for one probe. A failed probe while still
 * `loading` falls back to mock too, so a plain browser with no service gets the
 * mock data instead of waiting forever; the 5 s re-probe moves it to `service`
 * once the service answers.
 */
export function bluetoothProbeOutcome(current: BluetoothMode, healthy: boolean): BluetoothProbeOutcome {
  if (healthy) return current === "service" ? "keep" : "load-service";
  return current === "mock" ? "keep" : "fall-back-to-mock";
}
