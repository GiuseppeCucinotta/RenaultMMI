import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ArtworkService } from "../bluetooth-service/artwork.js";
import { PhoneManager } from "../bluetooth-service/phone.js";
import type { AgentPort, BluezPort } from "../bluetooth-service/ports.js";
import { BluetoothService } from "../bluetooth-service/service.js";
import {
  findBluezSinkInputIds,
  parseBluezSinkFromShortList,
  setBluetoothVolume,
  type PactlRunner,
} from "../bluetooth-service/volume.js";
import { createSilentLogger } from "../shared/logger.js";
import { device, FakeAgent, FakeBluez, player } from "./fake-bluez.js";
import { ALBUM_ID, withJukeboxService } from "./jukebox-harness.js";
import { apiPost } from "./support.js";

const PIPEWIRE_SINK_INPUTS = `
Sink Input #41
\tDriver: PipeWire
\tSink: 42
\tProperties:
\t\tnode.name = "mpv"
\t\tapplication.name = "mpv"
\t\tmedia.name = "01-track.mp3"

Sink Input #44
\tDriver: PipeWire
\tSink: 42
\tProperties:
\t\tnode.name = "bluez_input.11_22_33_44_55_66.2"
\t\tmedia.name = "Other Phone"
\t\tdevice.string = "11:22:33:44:55:66"
\t\tapi.bluez5.profile = "a2dp-source"

Sink Input #47
\tDriver: PipeWire
\tSink: 42
\tProperties:
\t\tnode.name = "bluez_input.60_06_E3_15_F2_B7.2"
\t\tmedia.name = "Driver iPhone"
\t\tdevice.string = "60:06:E3:15:F2:B7"
\t\tapi.bluez5.address = "60:06:E3:15:F2:B7"
\t\tapi.bluez5.profile = "a2dp-source"

Sink Input #48
\tDriver: PipeWire
\tSink: 42
\tProperties:
\t\tnode.name = "bluez_input.60_06_E3_15_F2_B7.0"
\t\tmedia.name = "Driver iPhone HFP"
\t\tdevice.string = "60:06:E3:15:F2:B7"
\t\tapi.bluez5.profile = "headset-audio-gateway"
`;

const SINKS_SHORT = [
  "42\talsa_output.platform-107c701400.hdmi.hdmi-stereo\tPipeWire\ts32le 2ch 48000Hz\tRUNNING",
  "55\tbluez_output.11_22_33_44_55_66.1\tPipeWire\ts16le 2ch 44100Hz\tSUSPENDED",
  "61\tbluez_output.60_06_E3_15_F2_B7.1\tPipeWire\ts16le 2ch 44100Hz\tRUNNING",
].join("\n");

/* -------------------------------------------------------------------------- */
/* PipeWire / pactl parsing and targeting                                     */
/* -------------------------------------------------------------------------- */

test("findBluezSinkInputIds finds only the target phone's A2DP sink-input and ignores HFP/other phones", () => {
  assert.deepEqual(findBluezSinkInputIds(PIPEWIRE_SINK_INPUTS, "60:06:e3:15:f2:b7"), ["47"]);
  assert.deepEqual(findBluezSinkInputIds(PIPEWIRE_SINK_INPUTS, "11_22_33_44_55_66"), ["44"]);
  assert.deepEqual(findBluezSinkInputIds(PIPEWIRE_SINK_INPUTS, "AA:BB:CC:DD:EE:FF"), []);
  assert.deepEqual(findBluezSinkInputIds(PIPEWIRE_SINK_INPUTS, null), []);

  // Also matches loopback streams referencing the MAC in media.name / application.name / device.string.
  const loopbackOutput = `
Sink Input #90
\tProperties:
\t\tnode.name = "loopback-stream"
\t\tmedia.name = "bluez_input.aa:bb:cc:dd:ee:ff.a2dp-source"
\t\tapplication.name = "PipeWire"
`;
  assert.deepEqual(findBluezSinkInputIds(loopbackOutput, "AA:BB:CC:DD:EE:FF"), ["90"]);
});

test("setBluetoothVolume targets PipeWire A2DP Sink sink-input via set-sink-input-volume", async () => {
  const calls: string[][] = [];
  const runPactl: PactlRunner = async (args) => {
    calls.push(args);
    if (args[0] === "list" && args[1] === "sink-inputs") {
      return { ok: true, stdout: PIPEWIRE_SINK_INPUTS };
    }
    if (args[0] === "set-sink-input-volume") {
      return { ok: true, stdout: "" };
    }
    return { ok: false, stdout: "" };
  };

  const ok = await setBluetoothVolume(30.4, "60:06:E3:15:F2:B7", { runPactl });
  assert.equal(ok, true);
  assert.deepEqual(calls, [
    ["list", "sink-inputs"],
    ["set-sink-input-volume", "47", "30%"],
  ]);

  // Clamping out-of-range volume percentages.
  calls.length = 0;
  assert.equal(await setBluetoothVolume(140, "60:06:E3:15:F2:B7", { runPactl }), true);
  assert.deepEqual(calls[1], ["set-sink-input-volume", "47", "100%"]);
  calls.length = 0;
  assert.equal(await setBluetoothVolume(-15, "60:06:E3:15:F2:B7", { runPactl }), true);
  assert.deepEqual(calls[1], ["set-sink-input-volume", "47", "0%"]);
});

test("setBluetoothVolume falls back to bluez_output sink via set-sink-volume when no sink-input matches", async () => {
  const calls: string[][] = [];
  const runPactl: PactlRunner = async (args) => {
    calls.push(args);
    if (args[0] === "list" && args[1] === "sink-inputs") {
      return { ok: true, stdout: "" };
    }
    if (args[0] === "list" && args[1] === "sinks" && args[2] === "short") {
      return { ok: true, stdout: SINKS_SHORT };
    }
    if (args[0] === "set-sink-volume") {
      return { ok: true, stdout: "" };
    }
    return { ok: false, stdout: "" };
  };

  const ok = await setBluetoothVolume(65, "60:06:E3:15:F2:B7", { runPactl });
  assert.equal(ok, true);
  assert.deepEqual(calls, [
    ["list", "sink-inputs"],
    ["list", "sinks", "short"],
    ["set-sink-volume", "bluez_output.60_06_E3_15_F2_B7.1", "65%"],
  ]);

  assert.equal(
    parseBluezSinkFromShortList("7\tbluez_sink.AA_BB_CC_DD_EE_FF.a2dp_sink\tmodule\ts16le\tRUNNING", "aa:bb:cc:dd:ee:ff"),
    "bluez_sink.AA_BB_CC_DD_EE_FF.a2dp_sink",
  );
});

test("never touches unrelated Bluetooth devices when MAC is null, empty, or mismatched", async () => {
  const calls: string[][] = [];
  const runPactl: PactlRunner = async (args) => {
    calls.push(args);
    if (args[0] === "list" && args[1] === "sink-inputs") {
      return { ok: true, stdout: PIPEWIRE_SINK_INPUTS };
    }
    if (args[0] === "list" && args[1] === "sinks") {
      return { ok: true, stdout: SINKS_SHORT };
    }
    return { ok: true, stdout: "" };
  };

  assert.equal(await setBluetoothVolume(50, null, { runPactl }), false);
  assert.equal(await setBluetoothVolume(50, "   ", { runPactl }), false);
  assert.deepEqual(calls, [], "must not invoke pactl at all without a phone address");

  assert.equal(await setBluetoothVolume(50, "DE:AD:BE:EF:00:01", { runPactl }), false);
  assert.deepEqual(
    calls,
    [
      ["list", "sink-inputs"],
      ["list", "sinks", "short"],
    ],
    "must never call set-sink-input-volume or set-sink-volume for an unmatched MAC",
  );
});

/* -------------------------------------------------------------------------- */
/* Non-waking POST /api/volume while suspended                                */
/* -------------------------------------------------------------------------- */

test("POST /api/volume on a suspended JukeboxService stores volume without waking or respawning mpv", async () => {
  await withJukeboxService(async ({ service, base, mpvFactory }) => {
    await apiPost(`${base}/api/play`, { albumId: ALBUM_ID });
    assert.equal(mpvFactory.instances.length, 1);

    await apiPost(`${base}/api/settings`, { suspended: true });
    assert.equal(service.suspended, true);
    assert.equal(mpvFactory.instances[0].running, false);

    const res = await apiPost<{ ok: boolean; volume: number }>(`${base}/api/volume`, { volume: 35 });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { ok: true, volume: 35 });
    assert.equal(service.suspended, true, "/api/volume must not wake a suspended jukebox");
    assert.equal(mpvFactory.instances.length, 1, "mpv must not be respawned while suspended");

    // On explicit resume, the stored volume is applied to the freshly spawned mpv.
    await apiPost(`${base}/api/settings`, { suspended: false });
    assert.equal(service.suspended, false);
    assert.equal(mpvFactory.instances.length, 2);
    const fresh = mpvFactory.instances[1];
    assert.match(fresh.args.join(" "), /--volume=35/);
    assert.deepEqual(
      fresh.callsTo("volume").map((call) => call.args[0]),
      [35],
    );
  });
});

test("POST /api/volume on a suspended BluetoothService defers applying volume until resumed", async () => {
  const PHONE = "/org/bluez/hci0/dev_60_06_E3_15_F2_B7";
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bt-vol-test-"));
  const bluez = new FakeBluez();
  const agent = new FakeAgent();
  bluez.devices = [device({ path: PHONE, alias: "Driver Phone", paired: true })];

  const config = {
    port: 0,
    artworkDir: path.join(tmpDir, "artwork"),
    showAllDevices: false,
    phonebookDir: path.join(tmpDir, "phonebook"),
    devTelephony: false,
  };

  const manager = new PhoneManager({
    config,
    telephony: null,
    phonebookPort: null,
    autoReconnect: false,
    logger: createSilentLogger(),
    bluez: bluez as unknown as BluezPort,
    agent: agent as unknown as AgentPort,
    artworkFactory: (client, cacheDir) => new ArtworkService(client, cacheDir, () => null),
  });

  const volumeCalls: number[] = [];
  manager.setVolume = async (percent: number) => {
    volumeCalls.push(percent);
    return manager.getState();
  };

  const service = new BluetoothService(config, {
    logger: createSilentLogger(),
    manager,
    settingsBaseUrl: null,
    settings: { autoSuspend: false },
    installProcessHandlers: false,
  });

  await service.start();
  try {
    const base = `http://127.0.0.1:${service.port}`;

    // 1. With a connected phone: volume set during suspend is deferred and applied on resume.
    bluez.markConnected(PHONE, player(PHONE));
    await apiPost(`${base}/api/settings`, { suspended: true });
    assert.equal(service.suspended, true);

    const volSuspended = await apiPost<{ ok: boolean; volume: number }>(`${base}/api/volume`, {
      volume: 42,
    });
    assert.equal(volSuspended.status, 200);
    assert.deepEqual(volSuspended.body, { ok: true, volume: 42 });
    assert.equal(service.suspended, true, "/api/volume must not wake a suspended bluetooth service");
    assert.deepEqual(volumeCalls, [], "must not invoke pactl while suspended");

    await apiPost(`${base}/api/settings`, { suspended: false });
    assert.equal(service.suspended, false);
    assert.deepEqual(volumeCalls, [42], "deferred volume is applied on resume when a phone is connected");

    // 2. Without a connected phone: deferred volume is not applied on resume.
    volumeCalls.length = 0;
    bluez.simulateDisconnection(PHONE);
    await apiPost(`${base}/api/settings`, { suspended: true });
    await apiPost(`${base}/api/volume`, { volume: 20 });
    assert.equal(service.suspended, true);
    await apiPost(`${base}/api/settings`, { suspended: false });
    assert.deepEqual(volumeCalls, []);
  } finally {
    await service.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
