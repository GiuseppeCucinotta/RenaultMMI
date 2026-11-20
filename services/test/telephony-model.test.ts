import assert from "node:assert/strict";
import { test } from "node:test";
import type { TelephonyCallState } from "../bluetooth-service/telephony/port.js";
import { allowedActions, canDial, pickActiveCallId } from "../bluetooth-service/telephony/model.js";

const caps = { dtmf: true, multiparty: true, voiceRecognition: false, speakerVolume: true, codec: "msbc" as const };
const c = (id: string, state: TelephonyCallState, multiparty = false) => ({ id, number: "+39333", name: null, state, multiparty });

test("a lone incoming call can be answered or rejected", () => {
  assert.deepEqual(allowedActions(c("1", "incoming"), [c("1", "incoming")], caps), ["answer", "reject"]);
});
test("a waiting call offers hold-and-answer, release-and-answer and reject", () => {
  const all = [c("1", "active"), c("2", "waiting")];
  assert.deepEqual(allowedActions(all[1]!, all, caps), ["hold-and-answer", "release-and-answer", "reject"]);
});
test("dialing and alerting calls can only be hung up", () => {
  assert.deepEqual(allowedActions(c("1", "dialing"), [c("1", "dialing")], caps), ["hangup"]);
  assert.deepEqual(allowedActions(c("1", "alerting"), [c("1", "alerting")], caps), ["hangup"]);
});
test("active + held gives swap and merge on the active call", () => {
  const all = [c("1", "active"), c("2", "held")];
  assert.deepEqual(allowedActions(all[0]!, all, caps), ["hangup", "dtmf", "swap", "merge"]);
  assert.deepEqual(allowedActions(all[1]!, all, caps), ["hangup", "swap"]);
});
test("capabilities gate dtmf and merge", () => {
  const all = [c("1", "active"), c("2", "held")];
  assert.deepEqual(allowedActions(all[0]!, all, { ...caps, dtmf: false, multiparty: false }), ["hangup", "swap"]);
});
test("canDial: idle, or one active call with multiparty", () => {
  assert.equal(canDial([], caps), true);
  assert.equal(canDial([c("1", "active")], caps), true);
  assert.equal(canDial([c("1", "active")], { ...caps, multiparty: false }), false);
  assert.equal(canDial([c("1", "active"), c("2", "held")], caps), false);
  assert.equal(canDial([c("1", "incoming")], caps), false);
});
test("pickActiveCallId prefers the active call over incoming/held", () => {
  assert.equal(pickActiveCallId([c("2", "held"), c("1", "active")]), "1");
  assert.equal(pickActiveCallId([c("1", "incoming")]), "1");
  assert.equal(pickActiveCallId([]), null);
});
test("an incoming call while another call exists offers hold/release/reject", () => {
  const all = [c("1", "active"), c("2", "incoming")];
  assert.deepEqual(allowedActions(all[1]!, all, caps), ["hold-and-answer", "release-and-answer", "reject"]);
});
test("a lone held call offers hangup and swap", () => {
  assert.deepEqual(allowedActions(c("1", "held"), [c("1", "held")], caps), ["hangup", "swap"]);
});
test("pickActiveCallId prefers a non-multiparty active call, then falls back", () => {
  assert.equal(pickActiveCallId([c("1", "active", true), c("2", "active")]), "2");
  assert.equal(pickActiveCallId([c("1", "active", true), c("2", "held")]), "1");
  assert.equal(pickActiveCallId([c("1", "incoming"), c("2", "dialing")]), "2");
  assert.equal(pickActiveCallId([c("1", "incoming"), c("2", "alerting")]), "2");
});
