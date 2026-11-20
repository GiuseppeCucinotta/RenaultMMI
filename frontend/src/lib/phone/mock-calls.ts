import type {
  BluetoothCall,
  BluetoothCalls,
  CallActionRequest,
} from "@/types/bluetooth";
// Pure modules shared with the service so the action rule table has one home.
import {
  allowedActions,
  canDial,
  pickActiveCallId,
} from "../../../../services/bluetooth-service/telephony/model";
import type {
  TelephonyCall,
  TelephonyCapabilities,
} from "../../../../services/bluetooth-service/telephony/port";

/**
 * The driver's requests plus the phone's side of a call (the mock's stand-in for
 * the service's dev route): ring, the remote party answering, the remote hang-up.
 */
export type MockCallRequest =
  | CallActionRequest
  | { action: "simulate-incoming"; number: string; name?: string }
  | { action: "remote-answer" | "remote-hangup"; callId?: string };

function toRaw(call: BluetoothCall): TelephonyCall {
  return {
    id: call.id,
    number: call.number,
    name: call.contactName,
    state: call.state,
    multiparty: call.multiparty,
  };
}

function capsOf(calls: BluetoothCalls): TelephonyCapabilities {
  return {
    dtmf: calls.capabilities.dtmf,
    multiparty: calls.capabilities.multiparty,
    voiceRecognition: calls.capabilities.voiceAssistant,
    speakerVolume: true,
    codec: null,
  };
}

/** Recompute the derived fields (`actions`, `activeCallId`, `canDial`) from the call list. */
function finish(base: BluetoothCalls, list: BluetoothCall[]): BluetoothCalls {
  const raw = list.map(toRaw);
  const caps = capsOf(base);
  return {
    ...base,
    muted: list.length === 0 ? false : base.muted,
    calls: list.map((call) => ({ ...call, actions: allowedActions(toRaw(call), raw, caps) })),
    activeCallId: pickActiveCallId(raw),
    canDial: canDial(raw, caps),
  };
}

function resolveTarget(list: BluetoothCall[], action: string, callId?: string): BluetoothCall | undefined {
  if (callId) return list.find((call) => call.id === callId);
  switch (action) {
    case "answer":
    case "reject":
    case "hold-and-answer":
    case "release-and-answer":
      return list.find((call) => call.state === "incoming" || call.state === "waiting");
    case "swap":
      return list.find((call) => call.state === "active") ?? list.find((call) => call.state === "held");
    default: {
      const id = pickActiveCallId(list.map(toRaw));
      return list.find((call) => call.id === id);
    }
  }
}

/**
 * Browser-mode stand-in for the telephony service: applies one request to the
 * call list. The rule table is the service's own, imported, not copied.
 */
export function reduceMockCalls(
  calls: BluetoothCalls,
  req: MockCallRequest,
  now: number,
): BluetoothCalls {
  const list = calls.calls;

  if (req.action === "simulate-incoming") {
    const incoming: BluetoothCall = {
      id: `/mock/call/${now}`,
      number: req.number,
      contactName: req.name ?? null,
      state: list.length > 0 ? "waiting" : "incoming",
      multiparty: false,
      startedAt: null,
      actions: [],
    };
    return finish(calls, [...list, incoming]);
  }

  if (req.action === "remote-answer") {
    // Only an outgoing call can be answered by the other side; an incoming
    // one is the driver's to answer.
    const outgoing = (call: BluetoothCall) => call.state === "dialing" || call.state === "alerting";
    const target = req.callId ? list.find((call) => call.id === req.callId) : list.find(outgoing);
    if (!target || !outgoing(target)) return calls;
    return finish(
      calls,
      list.map((call) =>
        call.id === target.id
          ? { ...call, state: "active", startedAt: call.startedAt ?? now }
          : call.state === "active"
            ? { ...call, state: "held" }
            : call,
      ),
    );
  }

  if (req.action === "remote-hangup") {
    const target = req.callId ? list.find((call) => call.id === req.callId) : list[0];
    if (!target) return calls;
    return finish(calls, list.filter((call) => call.id !== target.id));
  }

  switch (req.action) {
    case "dial": {
      const number = (req.number ?? "").replace(/\s+/g, "");
      if (!number || !calls.canDial) return calls;
      const outgoing: BluetoothCall = {
        id: `/mock/call/${now}`,
        number,
        contactName: null,
        state: "alerting",
        multiparty: false,
        startedAt: null,
        actions: [],
      };
      return finish(calls, [...list, outgoing]);
    }
    case "mute":
      return list.length === 0 ? calls : { ...calls, muted: true };
    case "unmute":
      return { ...calls, muted: false };
    case "volume": {
      const next =
        typeof req.volume === "number" ? req.volume : calls.volume + (req.delta ?? 0);
      return { ...calls, volume: Math.min(30, Math.max(0, Math.round(next))) };
    }
    default:
      break;
  }

  const action = req.action === "hold" || req.action === "resume" ? "swap" : req.action;
  const target = resolveTarget(list, action, req.callId);
  if (!target || !target.actions.includes(action as BluetoothCall["actions"][number])) return calls;

  const activate = (call: BluetoothCall): BluetoothCall => ({
    ...call,
    state: "active",
    startedAt: call.startedAt ?? now,
  });

  switch (action) {
    case "answer":
      return finish(calls, list.map((call) => (call.id === target.id ? activate(call) : call)));
    case "reject":
    case "hangup":
      return finish(calls, list.filter((call) => call.id !== target.id));
    case "hold-and-answer":
      return finish(
        calls,
        list.map((call) =>
          call.id === target.id ? activate(call) : call.state === "active" ? { ...call, state: "held" } : call,
        ),
      );
    case "release-and-answer":
      return finish(
        calls,
        list
          .filter((call) => call.id === target.id || (call.state !== "active" && call.state !== "held"))
          .map((call) => (call.id === target.id ? activate(call) : call)),
      );
    case "swap":
      return finish(
        calls,
        list.map((call) =>
          call.state === "active"
            ? { ...call, state: "held" }
            : call.state === "held"
              ? { ...call, state: "active" }
              : call,
        ),
      );
    case "merge":
      return finish(
        calls,
        list.map((call) =>
          call.state === "active" || call.state === "held"
            ? { ...call, state: "active", multiparty: true }
            : call,
        ),
      );
    default:
      return calls;
  }
}
