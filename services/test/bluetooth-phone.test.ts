import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createSilentLogger } from "../shared/logger.js";
import { waitFor } from "./support.js";
import { PhoneManager } from "../bluetooth-service/phone.js";
import type { AgentPort, BluezPort } from "../bluetooth-service/ports.js";
import type { PhonebookPort } from "../bluetooth-service/phonebook/port.js";
import { staticConnectivityPrefs } from "../bluetooth-service/settings-client.js";
import { ArtworkService } from "../bluetooth-service/artwork.js";

/** No session bus in tests: cover art stays idle instead of leaking a socket. */
const buslessArtwork = (bluez: BluezPort, cacheDir: string): ArtworkService =>
  new ArtworkService(bluez, cacheDir, () => null);
import { device, FakeAgent, FakeBluez, player } from "./fake-bluez.js";
import { FakeTelephony } from "../bluetooth-service/telephony/fake.js";

const PHONE = "/org/bluez/hci0/dev_60_06_E3_15_F2_B7";
const OTHER = "/org/bluez/hci0/dev_40_A2_DB_B9_7F_F7";

function harness(options: { devices?: ReturnType<typeof device>[] } = {}) {
  const bluez = new FakeBluez();
  const agent = new FakeAgent();
  bluez.devices = options.devices ?? [device({ path: PHONE, alias: "Test Phone", paired: true })];
  const manager = new PhoneManager({
    config: {
      port: 0,
      artworkDir: "/tmp/renault-mmi-test-artwork",
      showAllDevices: false,
      phonebookDir: fs.mkdtempSync(path.join(os.tmpdir(), "phone-test-")),
      devTelephony: false,
    },
    telephony: null,
    phonebookPort: null,
    autoReconnect: false,
    logger: createSilentLogger(),
    bluez: bluez as unknown as BluezPort,
    agent: agent as unknown as AgentPort,
    artworkFactory: buslessArtwork,
  });
  const states: number[] = [];
  manager.on("state", () => states.push(1));
  /**
   * Every test that starts the manager must stop it: the OBEX session bus and
   * an in-flight pairing timer both keep the event loop alive.
   */
  const stop = (): Promise<void> => manager.stop();
  return { bluez, agent, manager, states, stop };
}

/* ------------------------------- state mapping ----------------------------- */

test("start exposes the adapter, the paired list and whether prompts work", async () => {
  const { manager, agent, bluez } = harness();
  await manager.start();
  await agent.register();

  const state = manager.getState();
  assert.equal(state.available, true);
  assert.equal(state.adapter.pairable, true, "the car makes itself pairable");
  assert.equal(state.adapter.discovering, false);
  assert.equal(state.devices.length, 1);
  assert.equal(state.devices[0]?.name, "Test Phone");
  assert.equal(state.devices[0]?.paired, true);
  assert.equal(state.devices[0]?.connected, false);
  assert.equal(state.calls.supported, false);
  assert.equal(state.calls.calls.length, 0);
  assert.equal(manager.canPrompt(), true);
  assert.equal(bluez.pairable, true);
  await manager.stop();
  assert.equal(agent.unregistered, true);
});

test("a connected phone with a player populates the media slice", async () => {
  const { manager, bluez, stop } = harness();
  await manager.start();
  bluez.markConnected(PHONE, player(PHONE));

  const state = manager.getState();
  assert.equal(state.media.deviceId, PHONE, "media belongs to the active phone");
  assert.equal(state.media.track?.title, "Something");
  assert.equal(state.media.status, "paused");
  assert.equal(state.devices[0]?.primary, true);
  await stop();
});

test("media is empty while no phone is connected", async () => {
  const { manager, stop } = harness();
  await manager.start();
  const state = manager.getState();
  assert.equal(state.media.deviceId, null);
  assert.equal(state.media.status, "none");
  assert.equal(state.media.track, null);
  await stop();
});

test("a disconnected phone never leaks into the media slice", async () => {
  const { manager, bluez, stop } = harness();
  await manager.start();
  bluez.markConnected(PHONE, player(PHONE));
  assert.equal(manager.getState().media.deviceId, PHONE);

  bluez.simulateDisconnection(PHONE);
  const state = manager.getState();
  assert.equal(state.media.deviceId, null);
  assert.equal(state.media.track, null);
  await stop();
});

test("BlueZ disappearing resets the phone list and the media slice", async () => {
  const { manager, bluez, stop } = harness();
  await manager.start();
  bluez.markConnected(PHONE, player(PHONE));

  bluez.available = false;
  bluez.emit("bluez-unavailable");

  const state = manager.getState();
  assert.equal(state.available, false);
  assert.equal(state.media.deviceId, null);
  assert.equal(state.devices.length, 0);
  await stop();
});

/* --------------------------------- scanning -------------------------------- */

test("starting a scan makes the car discoverable and pairable", async () => {
  const { manager, bluez, stop } = harness();
  await manager.start();

  await manager.scanAction("start");
  assert.equal(bluez.discovering, true);
  assert.equal(bluez.discoverable, true);
  assert.equal(manager.getState().discovering, true);

  await manager.scanAction("stop");
  assert.equal(bluez.discovering, false);
  assert.equal(bluez.discoverable, false);
  await stop();
});

test("scan actions validate their action name", async () => {
  const { manager, stop } = harness();
  await manager.start();
  await assert.rejects(() => manager.scanAction("explode"), /Unknown scan action/);
  await stop();
});

test("refresh asks BlueZ for a resync instead of scanning", async () => {
  const { manager, bluez, stop } = harness();
  await manager.start();
  await manager.scanAction("refresh");
  assert.equal(bluez.resyncs, 1);
  assert.equal(bluez.discovering, false);
  await stop();
});

/* ------------------------------ phone actions ------------------------------ */

test("connecting an unpaired phone starts pairing and trusts it after", async () => {
  const { manager, bluez, stop } = harness({
    devices: [device({ path: PHONE, paired: false, alias: "New Phone" })],
  });
  await manager.start();

  await manager.phoneAction("connect", PHONE);

  assert.deepEqual(bluez.pairCalls, [PHONE]);
  assert.deepEqual(bluez.trustedCalls, [{ path: PHONE, trusted: true }]);
  assert.equal(manager.getState().devices[0]?.paired, true);
  assert.equal(manager.getState().devices[0]?.connected, true);
  await stop();
});

test("connecting an already-paired phone only connects its profiles", async () => {
  const { manager, bluez, stop } = harness({ devices: [device({ path: PHONE, paired: true })] });
  await manager.start();

  await manager.phoneAction("connect", PHONE);
  assert.deepEqual(bluez.pairCalls, [], "no re-pairing");
  assert.deepEqual(bluez.connectedCalls, [PHONE]);
  await stop();
});

test("untrust and forget reach BlueZ", async () => {
  const { manager, bluez, stop } = harness({ devices: [device({ path: PHONE, paired: true })] });
  await manager.start();

  await manager.phoneAction("untrust", PHONE);
  assert.deepEqual(bluez.trustedCalls[bluez.trustedCalls.length - 1], { path: PHONE, trusted: false });

  await manager.phoneAction("forget", PHONE);
  assert.deepEqual(bluez.forgotten, [PHONE]);
  assert.equal(manager.getState().devices.length, 0);
  await stop();
});

test("phone actions reject unknown actions and unknown devices", async () => {
  const { manager, stop } = harness();
  await manager.start();
  await assert.rejects(() => manager.phoneAction("levitate", PHONE), /Unknown phone action/);
  await assert.rejects(
    () => manager.phoneAction("connect", "/org/bluez/hci0/dev_00_00_00_00_00_00"),
    /Unknown device/,
  );
  await stop();
});

/* --------------------------- one phone at a time --------------------------- */

test("the last connected phone wins and the previous one is disconnected", async () => {
  const { manager, bluez, stop } = harness({
    devices: [
      device({ path: PHONE, alias: "First Phone", paired: true, connected: true }),
      device({ path: OTHER, alias: "Second Phone", paired: true }),
    ],
  });
  await manager.start();
  assert.equal(manager.getState().media.deviceId, PHONE, "the first phone is primary");

  // The second phone connects: it must take over and the first must be dropped.
  bluez.markConnected(OTHER, player(OTHER));
  // The takeover disconnects the previous phone asynchronously.
  await waitFor(() => manager.getState().media.deviceId === OTHER);

  const state = manager.getState();
  const second = state.devices.find((candidate) => candidate.id === OTHER);
  const first = state.devices.find((candidate) => candidate.id === PHONE);
  assert.equal(second?.primary, true, "the newcomer becomes primary");
  assert.equal(first?.connected, false, "the previous phone is disconnected");
  assert.equal(state.media.deviceId, OTHER, "media follows the primary phone");
  await stop();
});

/* --------------------------------- pairing --------------------------------- */

test("pairing a phone publishes a confirmation prompt with the code", async () => {
  const { manager, agent, stop } = harness({
    devices: [device({ path: PHONE, alias: "Prompted Phone" })],
  });
  await manager.start();
  await agent.register();

  agent.raisePrompt("confirmation", PHONE, "4321");
  const pairing = manager.getState().pairing;
  assert.equal(pairing.stage, "awaiting-confirmation");
  assert.equal(pairing.deviceId, PHONE);
  assert.equal(pairing.deviceName, "Prompted Phone", "the prompt names the phone");
  assert.equal(pairing.method, "confirm");
  assert.equal(pairing.passkey, "4321");

  await manager.pairingAction("confirm", PHONE);
  assert.deepEqual(agent.confirms, [true]);
  await stop();
});

test("rejecting a prompt answers BlueZ with a rejection", async () => {
  const { manager, agent, stop } = harness({ devices: [device({ path: PHONE })] });
  await manager.start();
  await agent.register();

  agent.raisePrompt("confirmation", PHONE);
  await manager.pairingAction("reject", PHONE);
  assert.equal(agent.rejections, 1);
  await stop();
});

test("a passkey prompt accepts the digits typed on the car screen", async () => {
  const { manager, agent, stop } = harness({ devices: [device({ path: PHONE })] });
  await manager.start();
  await agent.register();

  agent.raisePrompt("passkey", PHONE);
  assert.equal(manager.getState().pairing.method, "passkey-entry");

  await manager.pairingAction("submit", PHONE, "006789");
  assert.deepEqual(agent.passkeys, ["006789"]);
  await stop();
});

test("confirming updates the published state over SSE as well", async () => {
  const { manager, agent, stop } = harness({ devices: [device({ path: PHONE })] });
  await manager.start();
  await agent.register();

  const stages: string[] = [];
  manager.on("state", (state: { pairing: { stage: string } }) => stages.push(state.pairing.stage));

  agent.raisePrompt("confirmation", PHONE, "481923");
  await manager.pairingAction("confirm", PHONE);

  assert.ok(
    stages.includes("pairing"),
    `the state stream must leave awaiting-confirmation (saw: ${stages.join(", ")})`,
  );
  await stop();
});

test("rejecting the prompt also clears it from the state", async () => {
  const { manager, agent, stop } = harness({ devices: [device({ path: PHONE })] });
  await manager.start();
  await agent.register();

  agent.raisePrompt("confirmation", PHONE, "481923");
  await manager.pairingAction("reject", PHONE);

  assert.notEqual(manager.getState().pairing.stage, "awaiting-confirmation");
  assert.equal(agent.rejections, 1);
  await stop();
});

test("a phone that connects on its own dismisses a lingering prompt", async () => {
  const { manager, agent, bluez, stop } = harness({ devices: [device({ path: PHONE })] });
  await manager.start();
  await agent.register();

  agent.raisePrompt("passkey", PHONE);
  assert.equal(manager.getState().pairing.method, "passkey-entry");

  // The user taps "Pair" on the handset: it connects without the car answering.
  bluez.markConnected(PHONE);

  assert.notEqual(
    manager.getState().pairing.stage,
    "awaiting-confirmation",
    "a connected phone must not leave the modal up",
  );
  await stop();
});

test("answering with code digits dismisses the prompt too", async () => {
  const { manager, agent, stop } = harness({ devices: [device({ path: PHONE })] });
  await manager.start();
  await agent.register();

  agent.raisePrompt("passkey", PHONE);
  await manager.pairingAction("submit", PHONE, "654321");

  assert.notEqual(manager.getState().pairing.stage, "awaiting-confirmation");
  assert.deepEqual(agent.passkeys, ["654321"]);
  await stop();
});

test("an out-of-range pairing code is ignored, not sent to BlueZ", async () => {
  const { manager, agent, stop } = harness({ devices: [device({ path: PHONE })] });
  await manager.start();
  await agent.register();

  agent.raisePrompt("passkey", PHONE);
  await manager.pairingAction("submit", PHONE, "12");
  assert.deepEqual(agent.passkeys, [], "too short to be a real code");
  await stop();
});

test("pairing an unknown device fails with a reason instead of hanging", async () => {
  const { manager, stop } = harness();
  await manager.start();

  const pairing = await manager.pairingAction(
    "pair",
    "/org/bluez/hci0/dev_00_00_00_00_00_00",
  );
  assert.equal(pairing.stage, "failed");
  assert.equal(pairing.error, "unknown-device");
  await stop();
});

test("pairing failures map to the reason the UI shows", async (t) => {
  const cases: { name: string; error: string; expected: string }[] = [
    {
      name: "user rejects on the phone",
      error: "org.bluez.Error.AuthenticationRejected",
      expected: "rejected",
    },
    {
      name: "wrong PIN typed on the phone",
      error: "org.bluez.Error.AuthenticationFailed",
      expected: "failed",
    },
    {
      name: "the phone never answers",
      error: "org.bluez.Error.AuthenticationTimeout",
      expected: "timeout",
    },
    {
      name: "the adapter is not ready",
      error: "org.bluez.Error.NotReady",
      expected: "unavailable",
    },
  ];

  for (const scenario of cases) {
    await t.test(scenario.name, async () => {
      const { manager, bluez, stop } = harness({ devices: [device({ path: PHONE })] });
      bluez.failWith = Object.assign(new Error(scenario.error.split(".").pop()), {
        type: scenario.error,
      });
      await manager.start();

      await manager.pairingAction("pair", PHONE);
      const pairing = manager.getState().pairing;
      assert.equal(pairing.stage, "failed");
      assert.equal(pairing.error, scenario.expected);
      await stop();
    });
  }
});

test("a pairing action name is validated", async () => {
  const { manager, stop } = harness();
  await manager.start();
  await assert.rejects(() => manager.pairingAction("summon"), /unknown pairing action/);
  await stop();
});

/* ---------------------------------- calls ---------------------------------- */

test("call actions report that calling is not implemented yet", async () => {
  const { manager, stop } = harness();
  await manager.start();
  await assert.rejects(
    () => manager.callAction({ action: "dial", number: "123" }),
    /not available on this system yet/,
  );
  assert.equal(manager.getState().calls.supported, false);
  await stop();
});

/* --------------------------------- health ---------------------------------- */

test("health details describe the phone, not the mpv side", async () => {
  const { manager, bluez, stop } = harness();
  await manager.start();
  bluez.markConnected(PHONE, player(PHONE));

  const health = manager.healthDetails();
  assert.equal(health.bluezAvailable, true);
  assert.equal(health.connected, true);
  assert.equal(health.adapterPowered, true);
  assert.equal(health.pairedDevices, 1);
  assert.equal(health.visibleDevices, 1);
  assert.equal(health.pairingStage, "idle");
  assert.equal(health.callsSupported, false);
  await stop();
});

test("health reports that prompts are unavailable when the agent is not registered", async () => {
  const { manager, stop } = harness();
  await manager.start();
  assert.equal(manager.canPrompt(), false);
  assert.equal(manager.healthDetails().pairingPrompt, false);
  await stop();
});

/* ------------------------------ boot ordering ------------------------------ */

function bootHarness() {
  const bluez = new FakeBluez();
  bluez.available = false;
  bluez.connect = async () => undefined; // bluetoothd is not up yet at service start
  const fake = new FakeTelephony();
  const manager = new PhoneManager({
    config: {
      port: 0,
      artworkDir: "/tmp/renault-mmi-test-artwork",
      showAllDevices: false,
      phonebookDir: fs.mkdtempSync(path.join(os.tmpdir(), "phone-boot-")),
      devTelephony: false,
    },
    telephony: fake,
    phonebookPort: null,
    logger: createSilentLogger(),
    bluez: bluez as unknown as BluezPort,
    agent: new FakeAgent() as unknown as AgentPort,
    artworkFactory: buslessArtwork,
  });
  return { bluez, fake, manager };
}

const settle = async () => {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

test("auto-reconnect starts on the first BlueZ availability, not on an empty list at start", async () => {
  const { bluez, manager } = bootHarness();
  await manager.start();
  await settle();
  assert.deepEqual(bluez.connectAttempts, []);
  assert.equal(manager.getState().reconnect.status, "idle");

  // bluetoothd comes up and reports the paired phone.
  bluez.devices = [device({ path: PHONE, alias: "Test Phone", paired: true, trusted: true })];
  bluez.available = true;
  bluez.emit("changed");
  await waitFor(() => bluez.connectAttempts.length === 1, "auto-reconnect attempt");
  assert.deepEqual(bluez.connectAttempts, [PHONE]);
  assert.equal(manager.getState().reconnect.status, "done");

  // Later changes never start a second round.
  bluez.simulateDisconnection(PHONE);
  bluez.emit("changed");
  await settle();
  assert.deepEqual(bluez.connectAttempts, [PHONE]);
  await manager.stop();
});

test("a telephony start that never settles does not hold up pairing readiness", async () => {
  const { bluez, fake, manager } = bootHarness();
  bluez.available = true;
  fake.start = () => new Promise<void>(() => undefined); // a dead session bus never answers
  const started = await Promise.race([
    manager.start().then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 200)),
  ]);
  assert.equal(started, true, "start() resolved without waiting for telephony");
  assert.equal(bluez.pairable, true, "the car is pairable");
  await manager.stop();
});

/* -------------------------- runtime preferences ---------------------------- */

test("showAllDevices preference updates visible devices and BlueZ live (env override wins)", async () => {
  const echo = device({
    path: OTHER,
    alias: "Echo Dot",
    paired: false,
    classOfDevice: 0x240414, // MAJOR_AUDIO_VIDEO
    uuids: ["0000110b-0000-1000-8000-00805f9b34fb"],
  });
  const prefs = staticConnectivityPrefs({ showAllDevices: false });
  const bluez = new FakeBluez();
  bluez.devices = [device({ path: PHONE, alias: "Test Phone", paired: true }), echo];
  const manager = new PhoneManager({
    config: {
      port: 0,
      artworkDir: "/tmp/renault-mmi-test-artwork",
      showAllDevices: false,
      phonebookDir: fs.mkdtempSync(path.join(os.tmpdir(), "phone-prefs-")),
      devTelephony: false,
    },
    telephony: null,
    phonebookPort: null,
    autoReconnect: false,
    preferences: prefs,
    logger: createSilentLogger(),
    bluez: bluez as unknown as BluezPort,
    agent: new FakeAgent() as unknown as AgentPort,
    artworkFactory: buslessArtwork,
  });

  await manager.start();
  assert.deepEqual(
    manager.getState().devices.map((d) => d.id),
    [PHONE],
    "Echo is hidden by default",
  );

  prefs.set({ ...prefs.get(), showAllDevices: true });
  assert.equal(bluez.showAllDevices, true);
  assert.equal(manager.getState().devices.length, 2, "Echo appears when showAllDevices is enabled");

  prefs.set({ ...prefs.get(), showAllDevices: false });
  assert.equal(bluez.showAllDevices, false);
  assert.deepEqual(
    manager.getState().devices.map((d) => d.id),
    [PHONE],
    "Echo disappears again when showAllDevices is turned off",
  );
  await manager.stop();

  // Env override (`config.showAllDevices: true`) keeps showAllDevices on even if settings says false.
  const envBluez = new FakeBluez();
  envBluez.devices = [echo];
  const envPrefs = staticConnectivityPrefs({ showAllDevices: false });
  const envManager = new PhoneManager({
    config: {
      port: 0,
      artworkDir: "/tmp/renault-mmi-test-artwork",
      showAllDevices: true,
      phonebookDir: fs.mkdtempSync(path.join(os.tmpdir(), "phone-prefs-env-")),
      devTelephony: false,
    },
    telephony: null,
    phonebookPort: null,
    autoReconnect: false,
    preferences: envPrefs,
    logger: createSilentLogger(),
    bluez: envBluez as unknown as BluezPort,
    agent: new FakeAgent() as unknown as AgentPort,
    artworkFactory: buslessArtwork,
  });
  await envManager.start();
  assert.equal(envBluez.showAllDevices, true);
  assert.equal(envManager.getState().devices.length, 1);
  await envManager.stop();
});

test("autoReconnect preference skips auto-reconnect when false", async () => {
  const bluez = new FakeBluez();
  bluez.devices = [device({ path: PHONE, alias: "Test Phone", paired: true, trusted: true })];
  const prefs = staticConnectivityPrefs({ autoReconnect: false });
  const manager = new PhoneManager({
    config: {
      port: 0,
      artworkDir: "/tmp/renault-mmi-test-artwork",
      showAllDevices: false,
      phonebookDir: fs.mkdtempSync(path.join(os.tmpdir(), "phone-reconnect-pref-")),
      devTelephony: false,
    },
    telephony: null,
    phonebookPort: null,
    preferences: prefs,
    logger: createSilentLogger(),
    bluez: bluez as unknown as BluezPort,
    agent: new FakeAgent() as unknown as AgentPort,
    artworkFactory: buslessArtwork,
  });

  await manager.start();
  await settle();
  assert.deepEqual(bluez.connectAttempts, [], "no reconnect attempt when autoReconnect is false");
  assert.equal(manager.getState().reconnect.status, "idle");
  await manager.stop();
});

test("autoSyncPhonebook=false skips auto PBAP pull on connect, while manual sync still works", async () => {
  let versionPulls = 0;
  let contactPulls = 0;
  const fakePort: PhonebookPort = {
    async pullVersion() {
      versionPulls += 1;
      return { databaseId: "db", primaryCounter: "1" };
    },
    async pullContacts() {
      contactPulls += 1;
      return "BEGIN:VCARD\r\nVERSION:3.0\r\nUID:u1\r\nFN:Mario Rossi\r\nTEL:3331234\r\nEND:VCARD\r\n";
    },
    async pullCallHistory() {
      return "";
    },
  };

  const bluez = new FakeBluez();
  bluez.devices = [device({ path: PHONE, alias: "Test Phone", paired: true })];
  const prefs = staticConnectivityPrefs({ autoSyncPhonebook: false });
  const manager = new PhoneManager({
    config: {
      port: 0,
      artworkDir: "/tmp/renault-mmi-test-artwork",
      showAllDevices: false,
      phonebookDir: fs.mkdtempSync(path.join(os.tmpdir(), "phone-pb-pref-")),
      devTelephony: false,
    },
    telephony: null,
    phonebookPort: fakePort,
    autoReconnect: false,
    preferences: prefs,
    logger: createSilentLogger(),
    bluez: bluez as unknown as BluezPort,
    agent: new FakeAgent() as unknown as AgentPort,
    artworkFactory: buslessArtwork,
  });

  await manager.start();
  bluez.markConnected(PHONE);
  await settle();

  assert.equal(versionPulls, 0, "no automatic PBAP version pull on connect");
  assert.equal(contactPulls, 0, "no automatic PBAP contact pull on connect");
  assert.equal(manager.getState().phonebook.status, "idle");

  // Manual sync (`POST /api/contacts/sync`) still works!
  await manager.syncContacts();
  assert.equal(versionPulls, 1);
  assert.equal(contactPulls, 1);
  assert.equal(manager.getState().phonebook.status, "ready");
  assert.equal(manager.getContacts().contacts.length, 1);
  await manager.stop();
});

test("connecting a phone never disconnects non-phone devices (headsets, keyboards)", async () => {
  const HEADSET = "/org/bluez/hci0/dev_33_33_33_33_33_33";
  const KEYBOARD = "/org/bluez/hci0/dev_44_44_44_44_44_44";
  const { manager, bluez, stop } = harness({
    devices: [
      device({
        path: HEADSET,
        alias: "Sony WH-1000XM5",
        paired: true,
        connected: true,
        classOfDevice: 0x240404, // MAJOR_AUDIO_VIDEO wearable headset
        uuids: ["0000110b-0000-1000-8000-00805f9b34fb", "0000110e-0000-1000-8000-00805f9b34fb"],
      }),
      device({
        path: KEYBOARD,
        alias: "Keychron",
        paired: true,
        connected: true,
        classOfDevice: 0x000540, // MAJOR_PERIPHERAL
        uuids: [],
      }),
      device({ path: PHONE, alias: "First Phone", paired: true, connected: true }),
      device({ path: OTHER, alias: "Second Phone", paired: true }),
    ],
  });

  await manager.start();
  assert.equal(manager.getState().media.deviceId, PHONE, "the phone is primary, not the headset");

  // Second phone connects: first phone is disconnected, headset and keyboard stay connected!
  bluez.markConnected(OTHER, player(OTHER));
  await waitFor(() => manager.getState().media.deviceId === OTHER);

  assert.equal(bluez.getDevice(PHONE)?.connected, false, "the previous phone is disconnected");
  assert.equal(bluez.getDevice(OTHER)?.connected, true, "the new phone is connected");
  assert.equal(bluez.getDevice(HEADSET)?.connected, true, "connected headphones must never be disconnected");
  assert.equal(bluez.getDevice(KEYBOARD)?.connected, true, "connected peripherals must never be disconnected");
  await stop();
});

test("connected headphones alone are never treated as the active primary phone", async () => {
  const HEADSET = "/org/bluez/hci0/dev_55_55_55_55_55_55";
  const { manager, bluez, stop } = harness({
    devices: [
      device({
        path: HEADSET,
        alias: "AirPods",
        paired: true,
        connected: true,
        classOfDevice: 0x240404,
        uuids: ["0000110b-0000-1000-8000-00805f9b34fb", "0000110e-0000-1000-8000-00805f9b34fb"],
      }),
    ],
  });

  await manager.start();
  assert.equal(manager.getState().media.deviceId, null, "headset is not treated as an active phone");
  assert.equal(bluez.getDevice(HEADSET)?.connected, true, "headset stays connected");
  await stop();
});
