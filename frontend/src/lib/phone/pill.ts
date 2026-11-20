import type { BluetoothCalls } from "@/types/bluetooth";
import type { NavId } from "@/types/navigation";

export type PillVariant = "incoming" | "waiting" | "outgoing" | "active";

export function callPillVariant(calls: BluetoothCalls): PillVariant | null {
  const list = calls.calls;
  if (list.some((call) => call.state === "waiting")) return "waiting";
  if (list.some((call) => call.state === "incoming")) return "incoming";
  if (list.some((call) => call.state === "dialing" || call.state === "alerting")) return "outgoing";
  if (list.some((call) => call.state === "active" || call.state === "held")) return "active";
  return null;
}

export function shouldShowCallPill(view: NavId, calls: BluetoothCalls): boolean {
  return callPillVariant(calls) !== null && view !== "phone";
}

/** Ring locally only while the phone is not sending its own ringtone in-band. */
export function shouldPlayChime(calls: BluetoothCalls): boolean {
  return calls.calls.some((call) => call.state === "incoming") && !calls.inBandRing;
}

export function isCallInProgress(calls: BluetoothCalls): boolean {
  return calls.calls.length > 0 || calls.voiceAssistant.active;
}
