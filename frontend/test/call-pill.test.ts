import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { IDLE_BLUETOOTH_STATE } from "../src/data/bluetooth.mock";
import { CHIME_PATTERN, canScheduleRing, chimeCycle } from "../src/lib/phone/chime";
import { callerInitials } from "../src/lib/phone/format";
import { pillCalls } from "../src/lib/phone/pill";
import type { BluetoothCall, BluetoothCalls } from "../src/types/bluetooth";

const base: BluetoothCalls = { ...IDLE_BLUETOOTH_STATE.calls, supported: true };
const call = (state: BluetoothCall["state"], id: string): BluetoothCall => ({
  id,
  number: "+39 333 000 0000",
  contactName: null,
  state,
  multiparty: false,
  startedAt: null,
  actions: [],
});
const withCalls = (activeCallId: string | null, ...list: BluetoothCall[]): BluetoothCalls => ({
  ...base,
  activeCallId,
  calls: list,
});

describe("pillCalls", () => {
  it("shows nothing without calls", () => {
    assert.deepEqual(pillCalls(base), { primary: null, waiting: null });
  });

  it("puts the ringing call in the main row when it is the only one", () => {
    const ringing = call("incoming", "in");
    assert.deepEqual(pillCalls(withCalls("in", ringing)), { primary: ringing, waiting: null });
  });

  it("shows the outgoing call while it is dialing", () => {
    const active = call("active", "a");
    const dialing = call("alerting", "d");
    assert.equal(pillCalls(withCalls("a", active, dialing)).primary, dialing);
  });

  it("keeps the call in use on the main row and the waiting caller below", () => {
    const active = call("active", "a");
    const waiting = call("waiting", "w");
    assert.deepEqual(pillCalls(withCalls("a", active, waiting)), { primary: active, waiting });
  });

  it("follows activeCallId between two calls and falls back to a held call", () => {
    const held = call("held", "h");
    const active = call("active", "a");
    assert.equal(pillCalls(withCalls("a", held, active)).primary, active);
    assert.equal(pillCalls(withCalls(null, held)).primary, held);
  });
});

describe("callerInitials", () => {
  it("takes the first letter of the first two words", () => {
    assert.equal(callerInitials("Mario Rossi"), "MR");
    assert.equal(callerInitials("nicolò de luca"), "ND");
    assert.equal(callerInitials("  Luca  "), "L");
  });

  it("falls back to # for a number or an unknown caller", () => {
    assert.equal(callerInitials(null), "#");
    assert.equal(callerInitials("+39 333 000"), "#");
  });
});

describe("chime", () => {
  it("rings two 880 Hz tones separated by a gap", () => {
    const [first, second] = chimeCycle(10);
    assert.equal(CHIME_PATTERN.frequencyHz, 880);
    assert.equal(first!.start, 10);
    assert.ok(first!.stop > first!.start);
    assert.ok(Math.abs(second!.start - first!.stop - CHIME_PATTERN.gapSeconds) < 1e-9);
    assert.ok(Math.abs(second!.stop - second!.start - (first!.stop - first!.start)) < 1e-9);
  });

  it("fits one cycle inside the repeat period, with silence before the next", () => {
    const tones = chimeCycle(0);
    assert.equal(tones.length, 2);
    assert.ok(tones[1]!.stop < CHIME_PATTERN.periodSeconds / 2);
    assert.ok(CHIME_PATTERN.gain > 0 && CHIME_PATTERN.gain <= 0.25, "modest gain");
  });

  it("schedules a ring only on a running context", () => {
    // A suspended context has a frozen clock: queued cycles would all fire at once on resume.
    assert.equal(canScheduleRing("running"), true);
    assert.equal(canScheduleRing("suspended"), false);
    assert.equal(canScheduleRing("closed"), false);
  });
});
