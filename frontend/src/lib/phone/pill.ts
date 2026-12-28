import type { BluetoothActionError } from "@/lib/bluetooth-action";
import type { BluetoothCall, BluetoothCalls } from "@/types/bluetooth";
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

export function shouldShowCallPill(
  view: NavId,
  calls: BluetoothCalls,
  overlayActive = false,
): boolean {
  return callPillVariant(calls) !== null && (view !== "phone" || overlayActive);
}

/** Ring locally only while the phone is not sending its own ringtone in-band. */
export function shouldPlayChime(calls: BluetoothCalls): boolean {
  return calls.calls.some((call) => call.state === "incoming") && !calls.inBandRing;
}

export function isCallInProgress(calls: BluetoothCalls): boolean {
  return calls.calls.length > 0 || calls.voiceAssistant.active;
}

export interface PillCalls {
  /** The call on the pill's main row. */
  primary: BluetoothCall | null;
  /** A second caller ringing while another call is up (the "waiting" variant). */
  waiting: BluetoothCall | null;
}

const isOutgoing = (call: BluetoothCall) => call.state === "dialing" || call.state === "alerting";

/** Which calls the pill shows, for the variant `callPillVariant` picks. */
export function pillCalls(calls: BluetoothCalls): PillCalls {
  const list = calls.calls;
  switch (callPillVariant(calls)) {
    case null:
      return { primary: null, waiting: null };
    case "incoming":
      return { primary: list.find((call) => call.state === "incoming") ?? null, waiting: null };
    case "outgoing":
      return { primary: list.find(isOutgoing) ?? null, waiting: null };
    case "active":
    case "waiting": {
      const inUse =
        list.find((call) => call.id === calls.activeCallId && (call.state === "active" || isOutgoing(call))) ??
        list.find((call) => call.state === "active") ??
        list.find(isOutgoing) ??
        list.find((call) => call.state === "held") ??
        null;
      return { primary: inUse, waiting: list.find((call) => call.state === "waiting") ?? null };
    }
  }
}

/**
 * The call the in-call screen centres on: the one the driver picked from the
 * list while it exists, else a ringing call (its answer buttons must be in
 * reach), else the call in use.
 */
export function inCallFocus(calls: BluetoothCalls, selectedId: string | null): BluetoothCall | null {
  const list = calls.calls;
  const selected = selectedId ? list.find((call) => call.id === selectedId) : undefined;
  if (selected) return selected;
  const ringing = list.find((call) => call.state === "incoming" || call.state === "waiting");
  if (ringing) return ringing;
  return pillCalls(calls).primary ?? list[0] ?? null;
}

/**
 * The call the in-call screen's End and Mute act on: the call in use, even while
 * a second call is ringing and holds the centre focus (a waiting call has no
 * `hangup`, so binding End to the focus would hide it).
 */
export function callInUse(calls: BluetoothCalls): BluetoothCall | null {
  return pillCalls(calls).primary;
}

/**
 * The error line the pill shows: a failed call action (no device row) while the
 * pill is up. Everything else belongs to the phone app's own notices.
 */
export function pillActionError(error: BluetoothActionError | null, visible: boolean): string | null {
  if (!visible || !error || error.deviceId != null || error.origin !== "call") return null;
  return error.message;
}
