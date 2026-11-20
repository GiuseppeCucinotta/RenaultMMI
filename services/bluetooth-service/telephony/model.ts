import type { CallAction } from "../types.js";
import type { TelephonyCall, TelephonyCapabilities } from "./port.js";

/** Which actions the UI may offer for `call`, given every call and the phone's capabilities. */
export function allowedActions(
  call: TelephonyCall,
  all: TelephonyCall[],
  caps: TelephonyCapabilities,
): CallAction[] {
  const others = all.filter((other) => other.id !== call.id);
  switch (call.state) {
    case "incoming":
    case "waiting":
      return others.length > 0 ? ["hold-and-answer", "release-and-answer", "reject"] : ["answer", "reject"];
    case "dialing":
    case "alerting":
      return ["hangup"];
    case "active": {
      const hasHeld = others.some((other) => other.state === "held");
      const actions: CallAction[] = ["hangup"];
      if (caps.dtmf) actions.push("dtmf");
      if (hasHeld) actions.push("swap");
      if (hasHeld && caps.multiparty) actions.push("merge");
      return actions;
    }
    case "held":
      return ["hangup", "swap"];
  }
}

export function pickActiveCallId(all: TelephonyCall[]): string | null {
  const found =
    all.find((c) => c.state === "active" && !c.multiparty) ??
    all.find((c) => c.state === "active") ??
    all.find((c) => c.state === "dialing" || c.state === "alerting") ??
    all.find((c) => c.state === "incoming");
  return found?.id ?? null;
}

export function canDial(all: TelephonyCall[], caps: TelephonyCapabilities): boolean {
  if (all.length === 0) return true;
  return all.length === 1 && all[0]!.state === "active" && caps.multiparty;
}
