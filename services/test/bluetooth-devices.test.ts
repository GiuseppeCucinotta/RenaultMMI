import assert from "node:assert/strict";
import { test } from "node:test";
import {
  capabilitiesOf,
  classifyDeviceKind,
  isPhoneCandidate,
  isPhoneDevice,
  majorClass,
  toAdapterSnapshot,
  UUID_A2DP_SINK,
  UUID_A2DP_SOURCE,
  UUID_HANDSFREE,
  UUID_HANDSFREE_AG,
  UUID_MESSAGE_ACCESS,
  UUID_PHONEBOOK_ACCESS,
} from "../bluetooth-service/devices.js";
import {
  connectivityPrefsFromValues,
  DEFAULT_CONNECTIVITY_PREFS,
  resolveSettingsBaseUrl,
} from "../bluetooth-service/settings-client.js";
import { device } from "./fake-bluez.js";

/* ------------------------------- classification ---------------------------- */

test("class of device majors map to the right kind", () => {
  assert.equal(classifyDeviceKind(0x5a020c), "phone"); // smart phone
  assert.equal(classifyDeviceKind(0x240404), "audio"); // wearable headset
  assert.equal(classifyDeviceKind(0x240408), "audio"); // hands-free kit
  assert.equal(classifyDeviceKind(0x10010c), "computer"); // laptop
  assert.equal(classifyDeviceKind(0x000000), "other");
  assert.equal(classifyDeviceKind(null), "other");
  assert.equal(majorClass(0x5a020c), 0x02);
});

/* ------------------------------- phone filter ------------------------------ */

test("paired devices are always listed, whatever they are", () => {
  const laptop = device({ path: "/org/bluez/hci0/dev_AA", paired: true, classOfDevice: 0x10010c });
  assert.equal(isPhoneCandidate(laptop), true);
  assert.equal(isPhoneDevice(laptop), false, "paired laptop is still not a phone device");

  const headset = device({
    path: "/org/bluez/hci0/dev_BB",
    paired: true,
    classOfDevice: 0x240404,
    uuids: [UUID_A2DP_SINK, UUID_HANDSFREE],
  });
  assert.equal(isPhoneCandidate(headset), true);
  assert.equal(isPhoneDevice(headset), false, "paired headset is never treated as a phone device");
});

test("rejects Amazon Echo / Alexa, BT speakers, headsets, laptops, and peripherals", () => {
  const alexa = device({
    path: "/org/bluez/hci0/dev_AA",
    alias: "Echo Dot-123",
    // MAJOR_AUDIO_VIDEO (0x04) + Audio/Rendering service bits (0x240414)
    classOfDevice: 0x240414,
    uuids: [UUID_A2DP_SINK, UUID_HANDSFREE],
  });
  const alexaDualRole = device({
    path: "/org/bluez/hci0/dev_A2",
    alias: "Echo Show",
    classOfDevice: 0x2c0414,
    uuids: [UUID_A2DP_SINK, UUID_A2DP_SOURCE, UUID_HANDSFREE, UUID_HANDSFREE_AG],
  });
  const speaker = device({
    path: "/org/bluez/hci0/dev_BB",
    alias: "JBL Flip",
    classOfDevice: 0x240414,
    uuids: [UUID_A2DP_SINK],
  });
  const headset = device({
    path: "/org/bluez/hci0/dev_CC",
    alias: "AirPods",
    classOfDevice: 0x240404,
    uuids: [UUID_A2DP_SINK, UUID_HANDSFREE],
  });
  const laptop = device({
    path: "/org/bluez/hci0/dev_DD",
    alias: "MacBook",
    classOfDevice: 0x10010c,
    uuids: [UUID_A2DP_SOURCE, UUID_HANDSFREE_AG],
  });
  const keyboard = device({
    path: "/org/bluez/hci0/dev_EE",
    alias: "BT Keyboard",
    classOfDevice: 0x000540, // MAJOR_PERIPHERAL
    uuids: [],
  });
  const printer = device({
    path: "/org/bluez/hci0/dev_F1",
    alias: "DeskJet",
    classOfDevice: 0x000680, // MAJOR_IMAGING
    uuids: [],
  });

  assert.equal(isPhoneCandidate(alexa), false, "Echo / Alexa must be rejected");
  assert.equal(isPhoneCandidate(alexaDualRole), false, "dual-role Echo with AV major must be rejected");
  assert.equal(isPhoneCandidate(speaker), false, "BT speaker must be rejected");
  assert.equal(isPhoneCandidate(headset), false, "headset must be rejected");
  assert.equal(isPhoneCandidate(laptop), false, "laptop must be rejected");
  assert.equal(isPhoneCandidate(keyboard), false, "peripheral must be rejected");
  assert.equal(isPhoneCandidate(printer), false, "imaging device must be rejected");
});

test("accepts phones by MAJOR_PHONE or CoD-less phone-role UUIDs only", () => {
  const iphone = device({
    path: "/org/bluez/hci0/dev_01",
    alias: "iPhone",
    classOfDevice: 0x5a020c, // MAJOR_PHONE
    uuids: [],
  });
  const codlessHfpAg = device({
    path: "/org/bluez/hci0/dev_02",
    alias: "Pixel",
    classOfDevice: null,
    uuids: [UUID_HANDSFREE_AG],
  });
  const codlessPbap = device({
    path: "/org/bluez/hci0/dev_03",
    alias: "Galaxy",
    classOfDevice: null,
    uuids: [UUID_PHONEBOOK_ACCESS],
  });
  const codlessMap = device({
    path: "/org/bluez/hci0/dev_04",
    alias: "OnePlus",
    classOfDevice: null,
    uuids: [UUID_MESSAGE_ACCESS],
  });
  const codlessA2dpSource = device({
    path: "/org/bluez/hci0/dev_05",
    alias: "Android",
    classOfDevice: null,
    uuids: [UUID_A2DP_SOURCE],
  });
  const codlessEcho = device({
    path: "/org/bluez/hci0/dev_06",
    alias: "Echo CoD-less",
    classOfDevice: null,
    uuids: [UUID_A2DP_SOURCE, UUID_A2DP_SINK],
  });
  const codlessSpeaker = device({
    path: "/org/bluez/hci0/dev_07",
    alias: "Speaker CoD-less",
    classOfDevice: null,
    uuids: [UUID_A2DP_SINK, UUID_HANDSFREE],
  });
  const codlessSourceAndHfpHf = device({
    path: "/org/bluez/hci0/dev_08",
    alias: "Transceiver",
    classOfDevice: null,
    uuids: [UUID_A2DP_SOURCE, UUID_HANDSFREE],
  });
  const audioServiceBitOnly = device({
    path: "/org/bluez/hci0/dev_09",
    alias: "Audio Bit Only",
    classOfDevice: 0x200000, // SERVICE_BIT_AUDIO with major 0x00
    uuids: [],
  });
  const mystery = device({
    path: "/org/bluez/hci0/dev_10",
    classOfDevice: null,
    uuids: [],
  });

  assert.equal(isPhoneCandidate(iphone), true, "MAJOR_PHONE is accepted");
  assert.equal(isPhoneCandidate(codlessHfpAg), true, "CoD-less phone with HFP-AG is accepted");
  assert.equal(isPhoneCandidate(codlessPbap), true, "CoD-less phone with PBAP is accepted");
  assert.equal(isPhoneCandidate(codlessMap), true, "CoD-less phone with MAP is accepted");
  assert.equal(isPhoneCandidate(codlessA2dpSource), true, "CoD-less phone with A2DP_SOURCE only is accepted");
  assert.equal(isPhoneCandidate(codlessEcho), false, "CoD-less device with A2DP_SOURCE + A2DP_SINK is rejected");
  assert.equal(isPhoneCandidate(codlessSpeaker), false, "CoD-less device with A2DP_SINK + HFP HF is rejected");
  assert.equal(isPhoneCandidate(codlessSourceAndHfpHf), false, "CoD-less device with A2DP_SOURCE + HFP HF is rejected");
  assert.equal(isPhoneCandidate(audioServiceBitOnly), false, "SERVICE_BIT_AUDIO alone must never match");
  assert.equal(isPhoneCandidate(mystery), false, "an unclassified device with no UUIDs is rejected");
});

test("the showAll escape hatch reveals non-phones and CoD-less devices", () => {
  const hidden = device({
    path: "/org/bluez/hci0/dev_EE",
    classOfDevice: null,
    uuids: [],
    name: "Mystery Phone",
  });
  const alexa = device({
    path: "/org/bluez/hci0/dev_E2",
    classOfDevice: 0x240414,
    uuids: [UUID_A2DP_SINK, UUID_HANDSFREE],
    name: "Echo Dot",
  });
  assert.equal(isPhoneCandidate(hidden), false);
  assert.equal(isPhoneCandidate(hidden, { showAll: true }), true);
  assert.equal(isPhoneCandidate(alexa), false);
  assert.equal(isPhoneCandidate(alexa, { showAll: true }), true);
});

test("blocked devices never appear", () => {
  const blocked = device({ path: "/org/bluez/hci0/dev_FF", paired: true, blocked: true });
  assert.equal(isPhoneCandidate(blocked), false);
  assert.equal(isPhoneCandidate(blocked, { showAll: true }), false);
});

/* ------------------------------- capabilities ------------------------------ */

test("capabilities come from UUIDs, CoD service bits and the media player", () => {
  const caps = capabilitiesOf({
    uuids: ["0000110b-0000-1000-8000-00805f9b34fb", "0000111f-0000-1000-8000-00805f9b34fb"],
    classOfDevice: 0x5a020c,
    batteryPercent: 55,
    hasMediaPlayer: true,
  });
  assert.deepEqual(caps, {
    audio: true,
    remoteControl: true,
    handsFree: true,
    battery: true,
  });
});

test("a device with no profiles reports no capabilities", () => {
  const caps = capabilitiesOf({
    uuids: [],
    classOfDevice: null,
    batteryPercent: null,
    hasMediaPlayer: false,
  });
  assert.deepEqual(caps, {
    audio: false,
    remoteControl: false,
    handsFree: false,
    battery: false,
  });
});

/* ---------------------------------- adapter -------------------------------- */

test("adapter snapshot narrows raw BlueZ properties", () => {
  const snapshot = toAdapterSnapshot("/org/bluez/hci0", {
    Alias: "renault-mmi",
    Address: "00:11:22:33:44:55",
    Powered: true,
    Discoverable: false,
    Pairable: true,
    Discovering: true,
  });
  assert.deepEqual(snapshot, {
    path: "/org/bluez/hci0",
    name: "renault-mmi",
    address: "00:11:22:33:44:55",
    powered: true,
    discoverable: false,
    pairable: true,
    discovering: true,
  });
});

test("adapter snapshot falls back to Name and tolerates missing properties", () => {
  const snapshot = toAdapterSnapshot("/org/bluez/hci0", { Name: "hci0" });
  assert.equal(snapshot.name, "hci0");
  assert.equal(snapshot.powered, false);
  assert.equal(snapshot.address, null);
});

/* --------------------------- connectivity settings ------------------------- */

test("connectivityPrefsFromValues parses booleans and falls back field-by-field", () => {
  assert.deepEqual(connectivityPrefsFromValues({}), DEFAULT_CONNECTIVITY_PREFS);

  assert.deepEqual(
    connectivityPrefsFromValues({
      autoReconnect: false,
      autoSyncPhonebook: false,
      showAllDevices: true,
    }),
    {
      autoReconnect: false,
      autoSyncPhonebook: false,
      showAllDevices: true,
    },
  );

  // Partial update preserves custom base values and ignores non-booleans.
  const base = { autoReconnect: false, autoSyncPhonebook: true, showAllDevices: true };
  assert.deepEqual(
    connectivityPrefsFromValues(
      {
        autoReconnect: "yes",
        autoSyncPhonebook: false,
        showAllDevices: 0,
        unrelatedField: true,
      },
      base,
    ),
    {
      autoReconnect: false,
      autoSyncPhonebook: false,
      showAllDevices: true,
    },
  );
});

test("resolveSettingsBaseUrl honours SETTINGS_BASE_URL, SETTINGS_PORT and defaults to 4400", () => {
  assert.equal(resolveSettingsBaseUrl({}), "http://127.0.0.1:4400");
  assert.equal(resolveSettingsBaseUrl({ SETTINGS_PORT: "4455" }), "http://127.0.0.1:4455");
  assert.equal(
    resolveSettingsBaseUrl({ SETTINGS_BASE_URL: "http://127.0.0.1:4499/" }),
    "http://127.0.0.1:4499",
  );
});
