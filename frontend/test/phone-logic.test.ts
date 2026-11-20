import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { IDLE_BLUETOOTH_STATE } from "../src/data/bluetooth.mock";
import { MOCK_CONTACTS } from "../src/data/phone.mock";
import { createLatestGate } from "../src/lib/phone/latest-gate";
import { formatCallDuration, formatRecentTime } from "../src/lib/phone/format";
import { reduceMockCalls } from "../src/lib/phone/mock-calls";
import {
  callPillVariant,
  isCallInProgress,
  shouldPlayChime,
  shouldShowCallPill,
} from "../src/lib/phone/pill";
import { searchContacts, uniqueNumberMatch } from "../src/lib/phone/search";
import type { BluetoothCall, BluetoothCalls } from "../src/types/bluetooth";

const base: BluetoothCalls = { ...IDLE_BLUETOOTH_STATE.calls, supported: true, canDial: true };
const call = (state: BluetoothCall["state"], id = "c1"): BluetoothCall => ({
  id,
  number: "+39 333 000 0000",
  contactName: null,
  state,
  multiparty: false,
  startedAt: null,
  actions: [],
});
const withCalls = (...list: BluetoothCall[]): BluetoothCalls => ({ ...base, calls: list });

describe("search", () => {
  it("is accent and case insensitive on word prefixes", () => {
    assert.equal(searchContacts(MOCK_CONTACTS, "nico")[0]?.name, "Nicolò Rossi");
    assert.equal(searchContacts(MOCK_CONTACTS, "ROSS")[0]?.name, "Nicolò Rossi");
    assert.equal(searchContacts(MOCK_CONTACTS, "olò").length, 0);
    assert.equal(searchContacts(MOCK_CONTACTS, "").length, MOCK_CONTACTS.length);
  });

  it("matches digits inside numbers", () => {
    assert.equal(searchContacts(MOCK_CONTACTS, "1234")[0]?.name, "Nicolò Rossi");
  });

  it("uniqueNumberMatch needs 3 digits and a single contact", () => {
    assert.equal(uniqueNumberMatch(MOCK_CONTACTS, "12"), null);
    assert.equal(uniqueNumberMatch(MOCK_CONTACTS, "1234")?.name, "Nicolò Rossi");
    assert.equal(uniqueNumberMatch(MOCK_CONTACTS, "555"), null);
  });
});

describe("call pill", () => {
  it("is hidden in the phone app and shown elsewhere during a call", () => {
    const calls = withCalls(call("active"));
    assert.equal(shouldShowCallPill("phone", calls), false);
    assert.equal(shouldShowCallPill("home", calls), true);
    assert.equal(shouldShowCallPill("home", base), false);
  });

  it("picks the variant", () => {
    assert.equal(callPillVariant(base), null);
    assert.equal(callPillVariant(withCalls(call("incoming"))), "incoming");
    assert.equal(callPillVariant(withCalls(call("active"), call("waiting", "c2"))), "waiting");
    assert.equal(callPillVariant(withCalls(call("dialing"))), "outgoing");
    assert.equal(callPillVariant(withCalls(call("alerting"))), "outgoing");
    assert.equal(callPillVariant(withCalls(call("held"))), "active");
  });

  it("chimes only while ringing without in-band audio", () => {
    assert.equal(shouldPlayChime(withCalls(call("incoming"))), true);
    assert.equal(shouldPlayChime({ ...withCalls(call("incoming")), inBandRing: true }), false);
    assert.equal(shouldPlayChime(withCalls(call("active"))), false);
  });

  it("counts the voice assistant as a call in progress", () => {
    assert.equal(isCallInProgress(base), false);
    assert.equal(isCallInProgress({ ...base, voiceAssistant: { active: true } }), true);
    assert.equal(isCallInProgress(withCalls(call("held"))), true);
  });
});

describe("format", () => {
  it("formats call durations", () => {
    assert.equal(formatCallDuration(7_000), "0:07");
    assert.equal(formatCallDuration(192_000), "3:12");
    assert.equal(formatCallDuration(3_723_000), "1:02:03");
  });

  it("formats recent times", () => {
    const now = new Date(2026, 5, 15, 12, 0).getTime();
    assert.equal(formatRecentTime(new Date(2026, 5, 15, 10, 42).getTime(), now, "en"), "10:42");
    assert.equal(formatRecentTime(new Date(2026, 5, 14, 23, 0).getTime(), now, "en"), "yesterday");
    assert.equal(formatRecentTime(new Date(2026, 5, 14, 23, 0).getTime(), now, "it"), "ieri");
    assert.match(formatRecentTime(new Date(2026, 5, 1, 9, 0).getTime(), now, "en"), /Jun/);
  });
});

describe("mock calls", () => {
  it("runs incoming -> answer -> hangup", () => {
    const ringing = reduceMockCalls(base, { action: "simulate-incoming", number: "+39 1" }, 1000);
    assert.equal(ringing.calls[0]?.state, "incoming");
    assert.deepEqual(ringing.calls[0]?.actions, ["answer", "reject"]);
    const active = reduceMockCalls(ringing, { action: "answer" }, 2000);
    assert.equal(active.calls[0]?.state, "active");
    assert.equal(active.calls[0]?.startedAt, 2000);
    assert.equal(active.activeCallId, active.calls[0]?.id);
    const ended = reduceMockCalls(active, { action: "hangup" }, 3000);
    assert.deepEqual(ended.calls, []);
    assert.equal(ended.activeCallId, null);
    assert.equal(ended.canDial, true);
  });

  it("holds the active call when a second one is answered", () => {
    const active = reduceMockCalls(
      reduceMockCalls(base, { action: "simulate-incoming", number: "1" }, 1),
      { action: "answer" },
      2,
    );
    const waiting = reduceMockCalls(active, { action: "simulate-incoming", number: "2" }, 3);
    assert.equal(waiting.calls[1]?.state, "waiting");
    const swapped = reduceMockCalls(waiting, { action: "hold-and-answer" }, 4);
    assert.deepEqual(swapped.calls.map((c) => c.state), ["held", "active"]);
    const back = reduceMockCalls(swapped, { action: "swap" }, 5);
    assert.deepEqual(back.calls.map((c) => c.state), ["active", "held"]);
  });
});

describe("latest gate", () => {
  it("rejects an older id once a newer one began", () => {
    const gate = createLatestGate();
    const first = gate.begin();
    const second = gate.begin();
    assert.equal(gate.isCurrent(first), false);
    assert.equal(gate.isCurrent(second), true);
  });

  it("invalidate rejects every in-flight id", () => {
    const gate = createLatestGate();
    const id = gate.begin();
    gate.invalidate();
    assert.equal(gate.isCurrent(id), false);
  });
});
