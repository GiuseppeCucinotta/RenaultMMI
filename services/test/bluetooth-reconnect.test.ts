import assert from "node:assert/strict";
import { test } from "node:test";
import { createSilentLogger } from "../shared/logger.js";
import { AutoReconnect } from "../bluetooth-service/reconnect.js";
import { device, FakeBluez } from "./fake-bluez.js";

const A = "/org/bluez/hci0/dev_AA_AA_AA_AA_AA_AA";
const B = "/org/bluez/hci0/dev_BB_BB_BB_BB_BB_BB";
const C = "/org/bluez/hci0/dev_CC_CC_CC_CC_CC_CC";
const paired = { paired: true, trusted: true };

function setup(t: import("node:test").TestContext, last: Record<string, number>) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const bluez = new FakeBluez();
  const calls: string[] = [];
  // Connect attempts that never succeed unless the test says so.
  bluez.connectDevice = async (path: string) => {
    calls.push(path);
    throw new Error("page timeout");
  };
  const reconnect = new AutoReconnect({
    bluez,
    lastConnected: async () => last,
    logger: createSilentLogger(),
  });
  return { bluez, calls, reconnect };
}

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

async function advance(t: import("node:test").TestContext, ms: number): Promise<void> {
  for (let elapsed = 0; elapsed < ms; elapsed += 1000) {
    t.mock.timers.tick(1000);
    await flush();
  }
}

test("retries the last phone every 5 s for 30 s, then falls back in recency order", async (t) => {
  const { bluez, calls, reconnect } = setup(t, {
    "AA:AA:AA:AA:AA:AA": 100,
    "BB:BB:BB:BB:BB:BB": 300,
    "CC:CC:CC:CC:CC:CC": 200,
  });
  bluez.addDevice(device({ path: A, ...paired }));
  bluez.addDevice(device({ path: B, ...paired }));
  bluez.addDevice(device({ path: C, ...paired }));
  await reconnect.start();
  await flush();
  assert.equal(reconnect.getState().status, "searching");
  assert.deepEqual(calls, [B]);
  await advance(t, 29_000);
  assert.deepEqual(calls, [B, B, B, B, B, B]);
  await advance(t, 1_000);
  assert.deepEqual(calls.slice(6), [C]);
  await advance(t, 5_000);
  assert.deepEqual(calls.slice(6), [C, C]);
  await advance(t, 5_000);
  assert.deepEqual(calls.slice(8), [A]);
  reconnect.stop();
});

test("stops as soon as any phone connects", async (t) => {
  const { bluez, calls, reconnect } = setup(t, { "AA:AA:AA:AA:AA:AA": 1 });
  bluez.addDevice(device({ path: A, ...paired }));
  await reconnect.start();
  await advance(t, 12_000);
  const before = calls.length;
  bluez.emit("device-connected", A);
  assert.equal(reconnect.getState().status, "done");
  await advance(t, 60_000);
  assert.equal(calls.length, before);
});

test("one round only", async (t) => {
  const { bluez, calls, reconnect } = setup(t, {});
  bluez.addDevice(device({ path: A, ...paired }));
  await reconnect.start();
  await advance(t, 30_000);
  assert.equal(reconnect.getState().status, "done");
  const total = calls.length;
  await advance(t, 120_000);
  assert.equal(calls.length, total);
});

test("a phone already connected at start means nothing to do", async (t) => {
  const { bluez, calls, reconnect } = setup(t, {});
  bluez.addDevice(device({ path: A, ...paired, connected: true }));
  bluez.addDevice(device({ path: B, ...paired }));
  await reconnect.start();
  assert.equal(reconnect.getState().status, "done");
  await advance(t, 60_000);
  assert.deepEqual(calls, []);
});

test("untrusted or unpaired devices are never tried", async (t) => {
  const { bluez, calls, reconnect } = setup(t, {});
  bluez.addDevice(device({ path: A, paired: true, trusted: false }));
  bluez.addDevice(device({ path: B, paired: false, trusted: true }));
  await reconnect.start();
  await advance(t, 60_000);
  assert.deepEqual(calls, []);
  assert.equal(reconnect.getState().status, "done");
});

function deferredSetup(t: import("node:test").TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const bluez = new FakeBluez();
  const calls: string[] = [];
  bluez.connectDevice = async (path: string) => {
    calls.push(path);
    throw new Error("page timeout");
  };
  let release: (value: Record<string, number>) => void = () => undefined;
  const gate = new Promise<Record<string, number>>((resolve) => {
    release = resolve;
  });
  const reconnect = new AutoReconnect({ bluez, lastConnected: () => gate, logger: createSilentLogger() });
  return { bluez, calls, reconnect, release };
}

test("stop() while lastConnected is unresolved means no attempt is ever made", async (t) => {
  const { bluez, calls, reconnect, release } = deferredSetup(t);
  bluez.addDevice(device({ path: A, ...paired }));
  const started = reconnect.start();
  reconnect.stop();
  release({});
  await started;
  await advance(t, 60_000);
  assert.deepEqual(calls, []);
  assert.equal(reconnect.getState().status, "idle");
});

test("a phone that connected while lastConnected was pending ends the run as done", async (t) => {
  const { bluez, calls, reconnect, release } = deferredSetup(t);
  bluez.addDevice(device({ path: A, ...paired }));
  const started = reconnect.start();
  bluez.devices[0].connected = true;
  release({});
  await started;
  await advance(t, 60_000);
  assert.deepEqual(calls, []);
  assert.equal(reconnect.getState().status, "done");
});

test("a quick stop then start still makes its first attempt despite a pending connect", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const bluez = new FakeBluez();
  const calls: string[] = [];
  bluez.connectDevice = async (path: string) => {
    calls.push(path);
    return new Promise<void>(() => undefined); // never settles
  };
  const reconnect = new AutoReconnect({ bluez, lastConnected: async () => ({}), logger: createSilentLogger() });
  bluez.addDevice(device({ path: A, ...paired }));
  await reconnect.start();
  await flush();
  assert.equal(calls.length, 1);
  reconnect.stop();
  await reconnect.start();
  await flush();
  assert.equal(calls.length, 2);
  reconnect.stop();
});

test("only phones are tried: a paired, trusted headset or computer is skipped", async (t) => {
  const { bluez, calls, reconnect } = setup(t, {
    "AA:AA:AA:AA:AA:AA": 300,
    "BB:BB:BB:BB:BB:BB": 200,
    "CC:CC:CC:CC:CC:CC": 100,
  });
  bluez.addDevice(device({ path: A, ...paired, classOfDevice: 0x240404 })); // audio/video: wearable headset
  bluez.addDevice(device({ path: B, ...paired, classOfDevice: 0x5a010c })); // computer: laptop
  bluez.addDevice(device({ path: C, ...paired })); // phone
  await reconnect.start();
  await flush();
  assert.deepEqual(calls, [C]);
  await advance(t, 60_000);
  assert.ok(calls.every((path) => path === C));
  reconnect.stop();
});
