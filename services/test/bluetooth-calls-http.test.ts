import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createSilentLogger } from "../shared/logger.js";
import { ArtworkService } from "../bluetooth-service/artwork.js";
import { CallManager, NOOP_CALL_AUDIO } from "../bluetooth-service/calls.js";
import type { BluetoothConfig } from "../bluetooth-service/config.js";
import { PhoneManager } from "../bluetooth-service/phone.js";
import type { AgentPort, BluezPort } from "../bluetooth-service/ports.js";
import { BluetoothService } from "../bluetooth-service/service.js";
import { FakeTelephony } from "../bluetooth-service/telephony/fake.js";
import type { BluetoothState } from "../bluetooth-service/types.js";
import { device, FakeAgent, FakeBluez, player } from "./fake-bluez.js";
import { apiGet, apiPost, sleep } from "./support.js";

const PHONE = "/org/bluez/hci0/dev_60_06_E3_15_F2_B7";

async function withService(
  run: (ctx: { base: string; fake: FakeTelephony; bluez: FakeBluez }) => Promise<void>,
  options: { devTelephony?: boolean; connected?: boolean; idleTimeoutMs?: number; fakeAsDefault?: boolean } = {},
): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calls-http-"));
  const config: BluetoothConfig = {
    port: 0,
    artworkDir: dir,
    showAllDevices: false,
    phonebookDir: dir,
    devTelephony: options.devTelephony ?? false,
  };
  const fake = new FakeTelephony();
  const bluez = new FakeBluez();
  bluez.devices = [device({ path: PHONE, alias: "Test Phone", paired: true })];
  const logger = createSilentLogger();
  const manager = new PhoneManager({
    config,
    logger,
    bluez: bluez as unknown as BluezPort,
    agent: new FakeAgent() as unknown as AgentPort,
    artworkFactory: (b, dirPath) => new ArtworkService(b, dirPath, () => null),
    telephony: fake,
    calls: new CallManager({
      telephony: fake,
      audio: NOOP_CALL_AUDIO,
      settingsPath: path.join(dir, "call-settings.json"),
      logger,
    }),
    phonebookPort: null,
    autoReconnect: false,
  });
  const service = new BluetoothService(config, {
    logger,
    manager,
    installProcessHandlers: false,
    settings: { autoSuspend: options.idleTimeoutMs !== undefined, idleTimeoutMs: options.idleTimeoutMs ?? 0 },
  });
  await service.start();
  if (options.connected) bluez.markConnected(PHONE);
  try {
    await run({ base: `http://127.0.0.1:${service.port}`, fake, bluez });
  } finally {
    await service.stop();
  }
}

test("POST /api/calls answer -> 200 and the state shows the call active", async () => {
  await withService(async ({ base, fake }) => {
    const id = fake.simulateIncoming("+391234");
    const res = await apiPost<BluetoothState>(`${base}/api/calls`, { action: "answer", callId: id });
    assert.equal(res.status, 200);
    assert.equal(res.body.calls.calls[0]?.state, "active");
  });
});

test("answer on an active call -> 409; unknown callId -> 404; bogus action -> 400", async () => {
  await withService(async ({ base, fake }) => {
    const id = fake.simulateIncoming("+391234");
    fake.remoteAnswer(id);
    assert.equal((await apiPost(`${base}/api/calls`, { action: "answer", callId: id })).status, 409);
    assert.equal((await apiPost(`${base}/api/calls`, { action: "answer", callId: "nope" })).status, 404);
    assert.equal((await apiPost(`${base}/api/calls`, { action: "bogus" })).status, 400);
  });
});

test("dial while two calls are up -> 409", async () => {
  await withService(async ({ base, fake }) => {
    fake.remoteAnswer(fake.simulateIncoming("111"));
    fake.simulateIncoming("222");
    const res = await apiPost(`${base}/api/calls`, { action: "dial", number: "333" });
    assert.equal(res.status, 409);
  });
});

test("digits, volume and delta are forwarded", async () => {
  await withService(async ({ base, fake }) => {
    fake.remoteAnswer(fake.simulateIncoming("111"));
    assert.equal((await apiPost(`${base}/api/calls`, { action: "dtmf", digits: "12#" })).status, 200);
    assert.deepEqual(fake.invocations.find((i) => i.verb === "sendTones")?.args, ["12#"]);
    const res = await apiPost<BluetoothState>(`${base}/api/calls`, { action: "volume", volume: 10 });
    assert.equal(res.body.calls.volume, 10);
    const res2 = await apiPost<BluetoothState>(`${base}/api/calls`, { action: "volume", delta: 5 });
    assert.equal(res2.body.calls.volume, 15);
  });
});

test("voice assistant: 409 without a connected phone, 200 with one, 501 when the capability is false", async () => {
  await withService(async ({ base }) => {
    assert.equal((await apiPost(`${base}/api/voice-assistant`, { action: "activate" })).status, 409);
  });
  await withService(
    async ({ base, fake }) => {
      const res = await apiPost<BluetoothState>(`${base}/api/voice-assistant`, { action: "activate" });
      assert.equal(res.status, 200);
      assert.equal(res.body.calls.voiceAssistant.active, true);
      assert.equal((await apiPost(`${base}/api/voice-assistant`, { action: "bogus" })).status, 400);
      fake.caps = { ...fake.caps, voiceRecognition: false };
      assert.equal((await apiPost(`${base}/api/voice-assistant`, { action: "activate" })).status, 501);
    },
    { connected: true },
  );
});

test("dev telephony route is 404 unless devTelephony", async () => {
  await withService(async ({ base }) => {
    const res = await apiPost(`${base}/api/dev/telephony`, { action: "incoming", number: "1" });
    assert.equal(res.status, 404);
  });
});

test("incoming via the dev route shows up in /api/state", async () => {
  await withService(
    async ({ base }) => {
      const res = await apiPost(`${base}/api/dev/telephony`, { action: "incoming", number: "+39555", name: "Ada" });
      assert.equal(res.status, 200);
      const state = await apiGet<BluetoothState>(`${base}/api/state`);
      assert.equal(state.body.calls.calls[0]?.state, "incoming");
      assert.equal(state.body.calls.calls[0]?.contactName, "Ada");
      const bad = await apiPost(`${base}/api/dev/telephony`, { action: "nope" });
      assert.equal(bad.status, 400);
    },
    { devTelephony: true },
  );
});

test("the service does not auto-suspend during a call", async () => {
  await withService(
    async ({ base, fake }) => {
      fake.remoteAnswer(fake.simulateIncoming("111"));
      await sleep(150);
      const health = await apiGet<{ suspended: boolean }>(`${base}/api/health`);
      assert.equal(health.body.suspended, false);
    },
    { idleTimeoutMs: 50 },
  );
});

test("a telephony start failure does not stop Bluetooth booting", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calls-boot-"));
  const bluez = new FakeBluez();
  const agent = new FakeAgent();
  const fake = new FakeTelephony();
  fake.start = async () => {
    throw new Error("no bus");
  };
  const manager = new PhoneManager({
    config: { port: 0, artworkDir: dir, showAllDevices: false, phonebookDir: dir, devTelephony: false },
    logger: createSilentLogger(),
    bluez: bluez as unknown as BluezPort,
    agent: agent as unknown as AgentPort,
    artworkFactory: (b, d) => new ArtworkService(b, d, () => null),
    telephony: fake,
    phonebookPort: null,
    autoReconnect: false,
  });
  await manager.start();
  assert.equal(manager.getState().available, true);
  assert.equal(bluez.pairable, true);
  await manager.stop();
});

/* ------------------- request-triggered resume (no music replay) ------------------- */

async function suspendWhilePlaying(base: string, bluez: FakeBluez): Promise<string[]> {
  const plays: string[] = [];
  bluez.play = async (playerPath?: string) => {
    plays.push(String(playerPath));
  };
  bluez.markConnected(PHONE, player(PHONE, { status: "playing" }));
  const before = await apiGet<BluetoothState>(`${base}/api/state`);
  assert.equal(before.body.media.status, "playing");
  // The driver switched to jukebox/CD: Electron suspends the Bluetooth source.
  const suspended = await apiPost<{ suspended: boolean }>(`${base}/api/settings`, { suspended: true });
  assert.equal(suspended.body.suspended, true);
  return plays;
}

test("a call request waking a suspended service does not restart the phone's music", async () => {
  await withService(async ({ base, bluez }) => {
    const plays = await suspendWhilePlaying(base, bluez);
    const res = await apiPost(`${base}/api/calls`, { action: "dial", number: "+39123" });
    assert.equal(res.status, 200);
    const health = await apiGet<{ suspended: boolean }>(`${base}/api/health`);
    assert.equal(health.body.suspended, false, "the request still wakes the service");
    assert.deepEqual(plays, [], "no AVRCP play on a request-triggered resume");
  });
});

test("switching the source back (settings resume) still replays the phone's music", async () => {
  await withService(async ({ base, bluez }) => {
    const plays = await suspendWhilePlaying(base, bluez);
    const res = await apiPost<{ suspended: boolean }>(`${base}/api/settings`, { suspended: false });
    assert.equal(res.body.suspended, false);
    assert.equal(plays.length, 1);
  });
});
