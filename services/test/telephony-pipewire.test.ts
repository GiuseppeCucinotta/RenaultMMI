import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createSilentLogger } from "../shared/logger.js";
import { ArtworkService } from "../bluetooth-service/artwork.js";
import { CallManager, NOOP_CALL_AUDIO } from "../bluetooth-service/calls.js";
import { PhoneManager } from "../bluetooth-service/phone.js";
import type { AgentPort, BluezPort } from "../bluetooth-service/ports.js";
import { UnsupportedError } from "../bluetooth-service/telephony/port.js";
import { PipewireTelephony, type TelephonyBus } from "../bluetooth-service/telephony/pipewire.js";
import { PipewireCallAudio } from "../bluetooth-service/telephony/pw-audio.js";
import { device, FakeAgent, FakeBluez } from "./fake-bluez.js";

const AG_IFACE = "org.pipewire.Telephony.AudioGateway1";
const TRANSPORT_IFACE = "org.pipewire.Telephony.AudioGatewayTransport1";
const CALL_IFACE = "org.pipewire.Telephony.Call1";
const AG = "/org/pipewire/Telephony/ag1";
const CALL = `${AG}/call1`;

type Props = Record<string, unknown>;
type Ifaces = Record<string, Props>;

/** In-memory `org.pipewire.Telephony` object tree with the ObjectManager/Properties signals. */
class FakeTelephonyBus implements TelephonyBus {
  objects: Record<string, Ifaces> = {};
  calls: { path: string; iface: string; method: string; args: unknown[] }[] = [];
  bytes: { path: string; iface: string; prop: string; value: number }[] = [];
  closed = false;
  private added: ((path: string, ifaces: Ifaces) => void)[] = [];
  private removed: ((path: string, ifaces: string[]) => void)[] = [];
  private changed: ((path: string, iface: string, changed: Props) => void)[] = [];
  private owners: ((owner: string | null) => void)[] = [];

  async getManagedObjects(): Promise<Record<string, Ifaces>> {
    return structuredClone(this.objects);
  }
  onInterfacesAdded(fn: (path: string, ifaces: Ifaces) => void): void {
    this.added.push(fn);
  }
  onInterfacesRemoved(fn: (path: string, ifaces: string[]) => void): void {
    this.removed.push(fn);
  }
  onPropertiesChanged(fn: (path: string, iface: string, changed: Props) => void): void {
    this.changed.push(fn);
  }
  onServiceOwnerChanged(fn: (owner: string | null) => void): void {
    this.owners.push(fn);
  }
  async call(path: string, iface: string, method: string, ...args: unknown[]): Promise<void> {
    this.calls.push({ path, iface, method, args });
  }
  async setByte(path: string, iface: string, prop: string, value: number): Promise<void> {
    this.bytes.push({ path, iface, prop, value });
  }
  close(): void {
    this.closed = true;
  }

  /* ------------------------------ phone side ------------------------------ */

  add(path: string, ifaces: Ifaces): void {
    this.objects[path] = { ...(this.objects[path] ?? {}), ...structuredClone(ifaces) };
    for (const fn of this.added) fn(path, structuredClone(ifaces));
  }
  remove(path: string): void {
    const ifaces = Object.keys(this.objects[path] ?? {});
    delete this.objects[path];
    for (const fn of this.removed) fn(path, ifaces);
  }
  set(path: string, iface: string, changed: Props): void {
    Object.assign(this.objects[path][iface], changed);
    for (const fn of this.changed) fn(path, iface, { ...changed });
  }
  /** `NameOwnerChanged` for `org.pipewire.Telephony`: `null` = PipeWire went away. */
  setOwner(owner: string | null): void {
    for (const fn of this.owners) fn(owner);
  }
}

function gateway(address: string, codec = 2, state = "idle"): Ifaces {
  return {
    [AG_IFACE]: { Address: address, SpeakerVolume: 10, MicrophoneVolume: 10 },
    [TRANSPORT_IFACE]: { State: state, Codec: codec },
  };
}

function harness(options: { address?: string | null } = {}) {
  const bus = new FakeTelephonyBus();
  let address: string | null = options.address === undefined ? "AA:BB" : options.address;
  const telephony = new PipewireTelephony({
    busFactory: () => bus,
    address: () => address,
    logger: createSilentLogger(),
  });
  let changes = 0;
  telephony.on("changed", () => changes++);
  return {
    bus,
    telephony,
    changes: () => changes,
    setAddress: (next: string | null) => {
      address = next;
    },
  };
}

test("gateway for the primary phone becomes available with msbc capabilities", async () => {
  const { bus, telephony, changes } = harness();
  bus.objects[AG] = gateway("aa:bb", 2);
  await telephony.start();
  assert.equal(telephony.isAvailable(), true);
  const caps = telephony.capabilities();
  assert.equal(caps.codec, "msbc");
  assert.equal(caps.voiceRecognition, false);
  assert.equal(caps.dtmf, true);
  assert.equal(caps.multiparty, true);
  assert.equal(caps.speakerVolume, true);
  assert.ok(changes() >= 1);
  await telephony.stop();
  assert.equal(bus.closed, true);
  assert.equal(telephony.isAvailable(), false);
});

test("codec bytes map to cvsd and lc3-swb, transport state to transportActive", async () => {
  const { bus, telephony } = harness();
  await telephony.start();
  bus.add(AG, gateway("AA:BB", 1, "idle"));
  assert.equal(telephony.capabilities().codec, "cvsd");
  assert.equal(telephony.transportActive(), false);
  bus.set(AG, TRANSPORT_IFACE, { Codec: 3, State: "active" });
  assert.equal(telephony.capabilities().codec, "lc3-swb");
  assert.equal(telephony.transportActive(), true);
  await telephony.stop();
});

test("a gateway for another phone is ignored", async () => {
  const { bus, telephony, changes } = harness();
  await telephony.start();
  const before = changes();
  bus.add("/org/pipewire/Telephony/ag2", gateway("CC:DD"));
  bus.add("/org/pipewire/Telephony/ag2/call1", {
    [CALL_IFACE]: { State: "incoming", LineIdentification: "+39111", Name: "", Multiparty: false },
  });
  assert.equal(telephony.isAvailable(), false);
  assert.deepEqual(telephony.calls(), []);
  assert.equal(telephony.capabilities().speakerVolume, false);
  assert.equal(changes(), before);
  await telephony.stop();
});

test("the tracked gateway follows the primary phone on refresh", async () => {
  const { bus, telephony, changes, setAddress } = harness({ address: null });
  bus.objects[AG] = gateway("AA:BB");
  await telephony.start();
  assert.equal(telephony.isAvailable(), false);
  const before = changes();
  setAddress("AA:BB");
  telephony.refresh();
  assert.equal(telephony.isAvailable(), true);
  assert.equal(changes(), before + 1);
  telephony.refresh();
  assert.equal(changes(), before + 1, "no change, no event");
  setAddress(null);
  telephony.refresh();
  assert.equal(telephony.isAvailable(), false);
  assert.equal(changes(), before + 2);
  await telephony.stop();
});

test("Call1 objects map to calls and follow PropertiesChanged", async () => {
  const { bus, telephony, changes } = harness();
  bus.objects[AG] = gateway("AA:BB");
  await telephony.start();

  let before = changes();
  bus.add(CALL, { [CALL_IFACE]: { State: "incoming", LineIdentification: "+39333", Name: "", Multiparty: false } });
  assert.equal(changes(), before + 1);
  assert.deepEqual(telephony.calls(), [
    { id: CALL, number: "+39333", name: null, state: "incoming", multiparty: false },
  ]);

  before = changes();
  bus.set(CALL, CALL_IFACE, { State: "active" });
  assert.equal(changes(), before + 1);
  assert.equal(telephony.calls()[0].state, "active");

  before = changes();
  bus.set(CALL, CALL_IFACE, { State: "disconnected" });
  assert.equal(changes(), before + 1);
  assert.deepEqual(telephony.calls(), []);

  before = changes();
  bus.remove(CALL);
  assert.equal(changes(), before + 1);
  assert.deepEqual(telephony.calls(), []);

  before = changes();
  bus.remove(AG);
  assert.equal(changes(), before + 1);
  assert.equal(telephony.isAvailable(), false);
  await telephony.stop();
});

test("PipeWire going away clears the mirror: no ghost call, no gateway", async () => {
  const { bus, telephony, changes } = harness();
  bus.objects[AG] = gateway("AA:BB", 2, "active");
  bus.objects[CALL] = { [CALL_IFACE]: { State: "incoming", LineIdentification: "+39333", Name: "", Multiparty: false } };
  await telephony.start();
  assert.equal(telephony.calls().length, 1);

  const before = changes();
  bus.objects = {}; // the process died: its objects are gone, no InterfacesRemoved is sent
  bus.setOwner(null);
  assert.equal(changes(), before + 1);
  assert.equal(telephony.isAvailable(), false);
  assert.deepEqual(telephony.calls(), []);
  assert.equal(telephony.transportActive(), false);
  await telephony.stop();
});

test("a restarted PipeWire is re-read and reused agN paths carry no stale calls", async () => {
  const { bus, telephony } = harness();
  bus.objects[AG] = gateway("AA:BB", 2, "active");
  bus.objects[CALL] = { [CALL_IFACE]: { State: "active", LineIdentification: "+39333", Name: "", Multiparty: false } };
  await telephony.start();
  assert.equal(telephony.calls().length, 1);

  // Crash, then the new instance exports the same gateway path, without calls.
  bus.objects = {};
  bus.setOwner(null);
  bus.objects[AG] = gateway("AA:BB", 2, "idle");
  bus.setOwner(":1.99");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(telephony.isAvailable(), true, "the new instance's objects are read back");
  assert.deepEqual(telephony.calls(), []);
  assert.equal(telephony.transportActive(), false);

  // InterfacesAdded for the reused path merges into a clean entry.
  bus.add(AG, gateway("AA:BB", 1, "idle"));
  assert.deepEqual(telephony.calls(), []);
  assert.equal(telephony.capabilities().codec, "cvsd");
  await telephony.stop();
});

test("a new owner without a prior loss still drops the old instance's objects", async () => {
  const { bus, telephony } = harness();
  bus.objects[AG] = gateway("AA:BB");
  bus.objects[CALL] = { [CALL_IFACE]: { State: "incoming", LineIdentification: "1", Name: "", Multiparty: false } };
  await telephony.start();
  bus.objects = { [AG]: gateway("AA:BB") };
  bus.setOwner(":1.100");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(telephony.isAvailable(), true);
  assert.deepEqual(telephony.calls(), []);
  await telephony.stop();
});

test("removing a gateway drops every object below it", async () => {
  const { bus, telephony } = harness();
  bus.objects[AG] = gateway("AA:BB");
  await telephony.start();
  bus.add(CALL, { [CALL_IFACE]: { State: "incoming", LineIdentification: "+39333", Name: "", Multiparty: false } });
  assert.equal(telephony.calls().length, 1);

  bus.remove(AG); // only the gateway is announced: call1 is never removed on its own
  assert.equal(telephony.isAvailable(), false);
  bus.add(AG, gateway("AA:BB"));
  assert.equal(telephony.isAvailable(), true);
  assert.deepEqual(telephony.calls(), [], "the orphaned call went with its gateway");
  await telephony.stop();
});

test("verbs hit the right interface", async () => {
  const { bus, telephony } = harness();
  bus.objects[AG] = gateway("AA:BB");
  bus.objects[CALL] = { [CALL_IFACE]: { State: "incoming", LineIdentification: "+39333", Name: "Ada" } };
  await telephony.start();
  const [call] = telephony.calls();
  assert.equal(call.name, "Ada");

  await telephony.answer(call.id);
  await telephony.hangup(call.id);
  await telephony.dial("+39123");
  await telephony.hangupAll();
  await telephony.holdAndAnswer();
  await telephony.releaseAndAnswer();
  await telephony.swap();
  await telephony.merge();
  await telephony.sendTones("1");
  await telephony.setSpeakerVolume(15);

  assert.deepEqual(bus.calls, [
    { path: CALL, iface: CALL_IFACE, method: "Answer", args: [] },
    { path: CALL, iface: CALL_IFACE, method: "Hangup", args: [] },
    { path: AG, iface: AG_IFACE, method: "Dial", args: ["+39123"] },
    { path: AG, iface: AG_IFACE, method: "HangupAll", args: [] },
    { path: AG, iface: AG_IFACE, method: "HoldAndAnswer", args: [] },
    { path: AG, iface: AG_IFACE, method: "ReleaseAndAnswer", args: [] },
    { path: AG, iface: AG_IFACE, method: "SwapCalls", args: [] },
    { path: AG, iface: AG_IFACE, method: "CreateMultiparty", args: [] },
    { path: AG, iface: AG_IFACE, method: "SendTones", args: ["1"] },
  ]);
  assert.deepEqual(bus.bytes, [{ path: AG, iface: AG_IFACE, prop: "SpeakerVolume", value: 15 }]);
  await assert.rejects(() => telephony.answer("/org/pipewire/Telephony/ag9/call1"));
  await telephony.stop();
});

test("setVoiceRecognition throws UnsupportedError", async () => {
  const { bus, telephony } = harness();
  bus.objects[AG] = gateway("AA:BB");
  await telephony.start();
  await assert.rejects(() => telephony.setVoiceRecognition(true), UnsupportedError);
  assert.equal(telephony.voiceRecognitionActive(), false);
  await telephony.stop();
});

test("no bus → unavailable, no throw", async () => {
  for (const busFactory of [() => null, () => { throw new Error("no session bus"); }]) {
    const telephony = new PipewireTelephony({
      busFactory,
      address: () => "AA:BB",
      logger: createSilentLogger(),
    });
    await telephony.start();
    assert.equal(telephony.isAvailable(), false);
    assert.deepEqual(telephony.calls(), []);
    assert.equal(telephony.capabilities().codec, null);
    await telephony.stop();
  }
});

test("a failing GetManagedObjects leaves the adapter unavailable but listening", async () => {
  const { bus, telephony } = harness();
  bus.getManagedObjects = async () => {
    throw new Error("org.freedesktop.DBus.Error.ServiceUnknown");
  };
  await telephony.start();
  assert.equal(telephony.isAvailable(), false);
  bus.add(AG, gateway("AA:BB"));
  assert.equal(telephony.isAvailable(), true);
  await telephony.stop();
});

test("CallManager pushes the persisted volume to a gateway that appears after start", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-calls-"));
  const { bus, telephony } = harness();
  const manager = new CallManager({
    telephony,
    audio: NOOP_CALL_AUDIO,
    settingsPath: path.join(dir, "call-settings.json"),
    logger: createSilentLogger(),
  });
  await manager.start();
  assert.deepEqual(bus.bytes, []);
  bus.add(AG, gateway("AA:BB"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(bus.bytes, [{ path: AG, iface: AG_IFACE, prop: "SpeakerVolume", value: 10 }]);
  bus.set(AG, TRANSPORT_IFACE, { State: "active" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(bus.bytes.length, 1, "a property change on the same gateway does not re-send");
  await manager.stop();
});

test("switching the tracked gateway re-sends the last speaker volume to the new one", async () => {
  const { bus, telephony, setAddress } = harness();
  const AG2 = "/org/pipewire/Telephony/ag2";
  bus.objects[AG] = gateway("AA:BB");
  bus.objects[AG2] = gateway("CC:DD");
  await telephony.start();
  await telephony.setSpeakerVolume(12);
  setAddress("CC:DD");
  telephony.refresh();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(bus.bytes, [
    { path: AG, iface: AG_IFACE, prop: "SpeakerVolume", value: 12 },
    { path: AG2, iface: AG_IFACE, prop: "SpeakerVolume", value: 12 },
  ]);
  await telephony.stop();
});

/* ------------------------------ microphone mute ----------------------------- */

const PW_DUMP = JSON.stringify([
  { id: 30, type: "PipeWire:Interface:Client", info: { props: {} } },
  {
    id: 71,
    type: "PipeWire:Interface:Node",
    info: {
      props: {
        "media.class": "Audio/Source",
        "api.bluez5.address": "AA:BB",
        "api.bluez5.profile": "headset-head-unit",
      },
    },
  },
  {
    id: 72,
    type: "PipeWire:Interface:Node",
    info: {
      props: {
        "media.class": "Audio/Sink",
        "api.bluez5.address": "CC:DD",
        "api.bluez5.profile": "headset-head-unit",
      },
    },
  },
  {
    id: 73,
    type: "PipeWire:Interface:Node",
    info: {
      props: {
        "media.class": "Audio/Sink",
        "api.bluez5.address": "AA:BB",
        "api.bluez5.profile": "a2dp-sink",
      },
    },
  },
  {
    id: 74,
    type: "PipeWire:Interface:Node",
    info: {
      props: {
        "media.class": "Audio/Sink",
        "api.bluez5.address": "aa:bb",
        "api.bluez5.profile": "headset-head-unit",
      },
    },
  },
]);

test("PipewireCallAudio picks the bluez HFP sink of the phone", async () => {
  const runs: { cmd: string; args: string[] }[] = [];
  const audio = new PipewireCallAudio({
    address: () => "AA:BB",
    run: async (cmd, args) => {
      runs.push({ cmd, args });
      return cmd === "pw-dump" ? PW_DUMP : "";
    },
    logger: createSilentLogger(),
  });
  await audio.setMicrophoneMuted(true);
  await audio.setMicrophoneMuted(false);
  assert.deepEqual(runs, [
    { cmd: "pw-dump", args: [] },
    { cmd: "wpctl", args: ["set-mute", "74", "1"] },
    { cmd: "pw-dump", args: [] },
    { cmd: "wpctl", args: ["set-mute", "74", "0"] },
  ]);
});

test("PipewireCallAudio resolves without wpctl when no node or phone is found", async () => {
  const runs: string[] = [];
  const run = async (cmd: string) => {
    runs.push(cmd);
    return cmd === "pw-dump" ? PW_DUMP : "";
  };
  await new PipewireCallAudio({ address: () => "EE:FF", run, logger: createSilentLogger() }).setMicrophoneMuted(true);
  await new PipewireCallAudio({ address: () => null, run, logger: createSilentLogger() }).setMicrophoneMuted(true);
  assert.deepEqual(runs, ["pw-dump"]);
});

test("PipewireCallAudio rejects when wpctl fails, so the mute is not published", async () => {
  const audio = new PipewireCallAudio({
    address: () => "AA:BB",
    run: async (cmd) => {
      if (cmd === "wpctl") throw new Error("wpctl: not found");
      return PW_DUMP;
    },
    logger: createSilentLogger(),
  });
  await assert.rejects(() => audio.setMicrophoneMuted(true), /wpctl/);
});

/* ------------------------------ PhoneManager wiring ------------------------- */

test("PhoneManager refreshes the PipeWire adapter when the primary phone changes", async () => {
  const PHONE = "/org/bluez/hci0/dev_60_06_E3_15_F2_B7";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-phone-"));
  const bluez = new FakeBluez();
  bluez.devices = [device({ path: PHONE, alias: "Test Phone", paired: true })];
  const bus = new FakeTelephonyBus();
  bus.objects[AG] = gateway("60:06:E3:15:F2:B7");
  const telephony = new PipewireTelephony({
    busFactory: () => bus,
    address: () => bluez.getActiveDevice()?.address ?? null,
    logger: createSilentLogger(),
  });
  const manager = new PhoneManager({
    config: { port: 0, artworkDir: dir, showAllDevices: false, phonebookDir: dir, devTelephony: false },
    logger: createSilentLogger(),
    bluez: bluez as unknown as BluezPort,
    agent: new FakeAgent() as unknown as AgentPort,
    artworkFactory: (b, d) => new ArtworkService(b, d, () => null),
    telephony,
    // Never let the default PipewireCallAudio spawn pw-dump from a test.
    callAudio: NOOP_CALL_AUDIO,
    phonebookPort: null,
    autoReconnect: false,
  });
  await manager.start();
  assert.equal(manager.getState().calls.supported, false);
  bluez.markConnected(PHONE);
  assert.equal(telephony.isAvailable(), true);
  assert.equal(manager.getState().calls.supported, true);
  await manager.stop();
  assert.equal(bus.closed, true);
});
