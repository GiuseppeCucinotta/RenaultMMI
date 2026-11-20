import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { CallManager } from "../bluetooth-service/calls.js";
import { FakeTelephony } from "../bluetooth-service/telephony/fake.js";
import type { CallAudioPort } from "../bluetooth-service/telephony/port.js";
import { createSilentLogger } from "../shared/logger.js";

class FakeAudio implements CallAudioPort {
  muted: boolean[] = [];
  async setMicrophoneMuted(muted: boolean): Promise<void> {
    this.muted.push(muted);
  }
}

async function harness(options: { resolveName?: (n: string) => string | null; settingsPath?: string } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "calls-test-"));
  const settingsPath = options.settingsPath ?? path.join(dir, "nested", "call.json");
  const telephony = new FakeTelephony();
  const audio = new FakeAudio();
  const time = { now: 1000 };
  const make = () =>
    new CallManager({
      telephony,
      audio,
      settingsPath,
      clock: () => time.now,
      resolveName: options.resolveName,
      logger: createSilentLogger(),
    });
  const manager = make();
  await manager.start();
  return { manager, telephony, audio, time, settingsPath, make, dir };
}

const status = (code: number) => (e: unknown) => (e as { status?: number }).status === code;

test("no telephony → unsupported and every action 501", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "calls-test-"));
  const manager = new CallManager({
    telephony: null,
    audio: new FakeAudio(),
    settingsPath: path.join(dir, "c.json"),
    logger: createSilentLogger(),
  });
  await manager.start();
  assert.equal(manager.getState().supported, false);
  assert.equal(manager.getState().volume, 20);
  await assert.rejects(manager.run({ action: "dial", number: "1" }), status(501));
  await manager.stop();
});

test("incoming call is published with actions and resolved name", async () => {
  const { manager, telephony } = await harness({ resolveName: (n) => (n === "+39333" ? "Mario" : null) });
  const id = telephony.simulateIncoming("+39333");
  const state = manager.getState();
  assert.equal(state.calls[0]!.state, "incoming");
  assert.equal(state.calls[0]!.contactName, "Mario");
  assert.deepEqual(state.calls[0]!.actions, ["answer", "reject"]);
  assert.equal(state.activeCallId, id);
  assert.equal(state.canDial, false);
});

test("getState hands out fresh objects", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "calls-test-"));
  const manager = new CallManager({ telephony: null, audio: new FakeAudio(), settingsPath: path.join(dir, "c.json") });
  const a = manager.getState();
  const b = manager.getState();
  assert.notEqual(a.capabilities, b.capabilities);
  assert.notEqual(a.voiceAssistant, b.voiceAssistant);
});

test("answer stamps startedAt from the clock", async () => {
  const { manager, telephony, time } = await harness();
  telephony.simulateIncoming("+39333");
  await manager.run({ action: "answer" });
  assert.equal(manager.getState().calls[0]!.startedAt, 1000);
  time.now = 5000;
  telephony.setTransportActive(true);
  assert.equal(manager.getState().calls[0]!.startedAt, 1000);
});

test("answer on an active call is 409, unknown callId is 404", async () => {
  const { manager, telephony } = await harness();
  const id = telephony.simulateIncoming("+39333");
  await manager.run({ action: "answer", callId: id });
  await assert.rejects(manager.run({ action: "answer", callId: id }), status(409));
  await assert.rejects(manager.run({ action: "hangup", callId: "nope" }), status(404));
});

test("dial validates the number", async () => {
  const { manager, telephony } = await harness();
  await assert.rejects(manager.run({ action: "dial", number: "abc" }), status(400));
  await manager.run({ action: "dial", number: "+39 333 12" });
  assert.deepEqual(telephony.invocations.at(-1), { verb: "dial", args: ["+3933312"] });
});

test("dtmf requires digits 0-9*#", async () => {
  const { manager, telephony } = await harness();
  const id = telephony.simulateIncoming("+39333");
  await manager.run({ action: "answer", callId: id });
  await assert.rejects(manager.run({ action: "dtmf", digits: "12a" }), status(400));
  await manager.run({ action: "dtmf", digits: "1#" });
  assert.deepEqual(telephony.invocations.at(-1), { verb: "sendTones", args: ["1#"] });
});

test("volume persists and maps to HFP", async () => {
  const { manager, telephony, settingsPath, make } = await harness();
  await manager.run({ action: "volume", volume: 30 });
  assert.deepEqual(telephony.invocations.at(-1), { verb: "setSpeakerVolume", args: [15] });
  assert.equal(make().getState().volume, 30);
  await manager.run({ action: "volume", delta: -40 });
  assert.equal(manager.getState().volume, 0);
  assert.equal(JSON.parse(await fs.readFile(settingsPath, "utf8")).volume, 0);
});

test("the call volume is re-sent when the phone becomes available again", async () => {
  const { manager, telephony } = await harness();
  const sent = () => telephony.invocations.filter((i) => i.verb === "setSpeakerVolume");
  assert.deepEqual(sent(), [{ verb: "setSpeakerVolume", args: [10] }], "applied once at start");
  telephony.setAvailable(false);
  assert.equal(sent().length, 1, "nothing to send to while unavailable");
  telephony.setAvailable(true);
  assert.deepEqual(sent(), [
    { verb: "setSpeakerVolume", args: [10] },
    { verb: "setSpeakerVolume", args: [10] },
  ]);
  telephony.simulateIncoming("+39333");
  assert.equal(sent().length, 2, "ordinary changes do not re-send");
  await manager.stop();
});

test("a phone that appears after start gets the persisted volume", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "calls-test-"));
  const settingsPath = path.join(dir, "call.json");
  await fs.writeFile(settingsPath, JSON.stringify({ volume: 30 }));
  const telephony = new FakeTelephony();
  telephony.available = false;
  const manager = new CallManager({ telephony, audio: new FakeAudio(), settingsPath, logger: createSilentLogger() });
  await manager.start();
  assert.deepEqual(telephony.invocations, []);
  telephony.setAvailable(true);
  assert.deepEqual(telephony.invocations, [{ verb: "setSpeakerVolume", args: [15] }]);
  await manager.stop();
});

test("mute toggles the microphone and resets when calls end", async () => {
  const { manager, telephony, audio } = await harness();
  let ended = 0;
  manager.on("call-ended", () => ended++);
  const id = telephony.simulateIncoming("+39333");
  await manager.run({ action: "answer" });
  await manager.run({ action: "mute" });
  // The call appearing applies the (unmuted) state first, then the press.
  assert.deepEqual(audio.muted, [false, true]);
  assert.equal(manager.getState().muted, true);
  telephony.remoteHangup(id);
  assert.equal(manager.getState().muted, false);
  assert.deepEqual(audio.muted, [false, true, false]);
  assert.equal(ended, 1);
});

test("phone loss clears calls and resets mute", async () => {
  const { manager, telephony } = await harness();
  telephony.simulateIncoming("+39333");
  await manager.run({ action: "answer" });
  await manager.run({ action: "mute" });
  telephony.setAvailable(false);
  const state = manager.getState();
  assert.equal(state.supported, false);
  assert.deepEqual(state.calls, []);
  assert.equal(state.muted, false);
});

test("inBandRing follows the transport while ringing", async () => {
  const { manager, telephony } = await harness();
  telephony.simulateIncoming("+39333");
  telephony.setTransportActive(true);
  assert.equal(manager.getState().inBandRing, true);
  await manager.run({ action: "answer" });
  assert.equal(manager.getState().inBandRing, false);
});

test("hold and resume alias swap", async () => {
  const { manager, telephony } = await harness();
  const a = telephony.simulateIncoming("1");
  await manager.run({ action: "answer", callId: a });
  await manager.run({ action: "dial", number: "2" });
  telephony.remoteAnswer(telephony.calls().find((c) => c.state === "dialing")!.id);
  await manager.run({ action: "hold" });
  assert.equal(telephony.invocations.at(-1)!.verb, "swap");
  await manager.run({ action: "resume" });
  assert.equal(telephony.invocations.filter((i) => i.verb === "swap").length, 2);
});

test("isBusy during a call and a voice session", async () => {
  const { manager, telephony } = await harness();
  assert.equal(manager.isBusy(), false);
  await manager.setVoiceAssistant(true);
  assert.equal(manager.isBusy(), true);
  await manager.setVoiceAssistant(false);
  assert.equal(manager.isBusy(), false);
  telephony.simulateIncoming("1");
  assert.equal(manager.isBusy(), true);
});

test("a failing microphone port leaves muted false", async () => {
  const { manager, telephony, audio } = await harness();
  audio.setMicrophoneMuted = async () => {
    throw new Error("mic busy");
  };
  telephony.simulateIncoming("1");
  await manager.run({ action: "answer" });
  await assert.rejects(manager.run({ action: "mute" }), /mic busy/);
  assert.equal(manager.getState().muted, false);
});

test("a mute pressed before the uplink exists is re-applied when the SCO transport comes up", async () => {
  const { manager, telephony, audio } = await harness();
  await manager.run({ action: "dial", number: "+39333" });
  assert.deepEqual(audio.muted, [false], "a new call starts from an applied unmute");
  await manager.run({ action: "mute" }); // dialing: no HFP node yet, the port no-ops
  assert.deepEqual(audio.muted, [false, true]);
  telephony.setTransportActive(true);
  assert.deepEqual(audio.muted, [false, true, true], "the mute reaches the node that just appeared");
  assert.equal(manager.getState().muted, true);
});

test("the transport reappearing mid-call re-applies the current mute state", async () => {
  const { manager, telephony, audio } = await harness();
  const id = telephony.simulateIncoming("+39333");
  telephony.setTransportActive(true);
  await manager.run({ action: "answer", callId: id });
  audio.muted = [];
  telephony.setTransportActive(false);
  assert.deepEqual(audio.muted, [], "a teardown applies nothing");
  telephony.setTransportActive(true);
  assert.deepEqual(audio.muted, [false], "an unmuted call re-asserts unmute on the new node");
});

test("every new call re-applies unmute, clearing a route mute WirePlumber restored", async () => {
  const { manager, telephony, audio } = await harness();
  const first = telephony.simulateIncoming("1");
  await manager.run({ action: "answer", callId: first });
  await manager.run({ action: "mute" });
  telephony.remoteHangup(first); // the unmute may find no node: SCO already gone
  audio.muted = [];
  telephony.simulateIncoming("2");
  assert.deepEqual(audio.muted, [false]);
  assert.equal(manager.getState().muted, false);
});

test("the SCO transport coming up without any call applies nothing", async () => {
  const { telephony, audio } = await harness();
  telephony.setTransportActive(true);
  assert.deepEqual(audio.muted, []);
});
