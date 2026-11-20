import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createSilentLogger } from "../shared/logger.js";
import { ArtworkService } from "../bluetooth-service/artwork.js";
import { CallManager, NOOP_CALL_AUDIO } from "../bluetooth-service/calls.js";
import type { BluetoothConfig } from "../bluetooth-service/config.js";
import type { PhonebookPort, PhonebookVersion } from "../bluetooth-service/phonebook/port.js";
import { PhoneManager } from "../bluetooth-service/phone.js";
import type { AgentPort, BluezPort } from "../bluetooth-service/ports.js";
import { BluetoothService } from "../bluetooth-service/service.js";
import { FakeTelephony } from "../bluetooth-service/telephony/fake.js";
import type { BluetoothState, CallRecord, Contact } from "../bluetooth-service/types.js";
import { device, FakeAgent, FakeBluez } from "./fake-bluez.js";
import { apiGet, apiPost, waitFor } from "./support.js";

const PHONE = "/org/bluez/hci0/dev_60_06_E3_15_F2_B7";
const ADDRESS = "60:06:E3:15:F2:B7";

function card(uid: string, name: string, tel: string): string {
  return `BEGIN:VCARD\r\nVERSION:3.0\r\nUID:${uid}\r\nFN:${name}\r\nTEL;TYPE=CELL:${tel}\r\nEND:VCARD\r\n`;
}

function call(kind: "RECEIVED" | "DIALED" | "MISSED", tel: string, stamp: string): string {
  return `BEGIN:VCARD\r\nVERSION:3.0\r\nTEL:${tel}\r\nX-IRMC-CALL-DATETIME;${kind}:${stamp}\r\nEND:VCARD\r\n`;
}

class FakePhonebookPort implements PhonebookPort {
  version: PhonebookVersion | null = { databaseId: "db", primaryCounter: "1" };
  contactsText = card("u1", "Mario Rossi", "+39 333 1234567") + card("u2", "Anna Bianchi", "+39 347 7654321");
  historyText = call("MISSED", "+393331234567", "20261120T101500") + call("DIALED", "+390000000", "20261120T091500");
  addresses: string[] = [];
  contactPulls = 0;
  historyPulls = 0;

  async pullVersion(address: string): Promise<PhonebookVersion | null> {
    this.addresses.push(address);
    return this.version;
  }
  async pullContacts(): Promise<string> {
    this.contactPulls += 1;
    return this.contactsText;
  }
  async pullCallHistory(): Promise<string> {
    this.historyPulls += 1;
    return this.historyText;
  }
}

interface Ctx {
  base: string;
  port: FakePhonebookPort;
  fake: FakeTelephony;
  bluez: FakeBluez;
  dir: string;
  state: () => Promise<BluetoothState>;
}

async function withService(run: (ctx: Ctx) => Promise<void>): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "phonebook-http-"));
  const config: BluetoothConfig = {
    port: 0,
    artworkDir: dir,
    showAllDevices: false,
    phonebookDir: path.join(dir, "phonebook"),
    devTelephony: false,
  };
  const port = new FakePhonebookPort();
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
    phonebookPort: port,
    autoReconnect: false,
  });
  const service = new BluetoothService(config, {
    logger,
    manager,
    installProcessHandlers: false,
    settings: { autoSuspend: false, idleTimeoutMs: 0 },
  });
  await service.start();
  const base = `http://127.0.0.1:${service.port}`;
  try {
    await run({
      base,
      port,
      fake,
      bluez,
      dir,
      state: async () => (await apiGet<BluetoothState>(`${base}/api/state`)).body,
    });
  } finally {
    await service.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function connectAndSync(ctx: Ctx): Promise<void> {
  ctx.bluez.markConnected(PHONE);
  await waitFor(async () => (await ctx.state()).phonebook.status === "ready", "phonebook ready");
}

test("connecting a phone syncs contacts and the state carries the summary", async () => {
  await withService(async (ctx) => {
    const idle = await ctx.state();
    assert.deepEqual(idle.phonebook, { status: "idle", contacts: 0, revision: idle.phonebook.revision, error: null });

    await connectAndSync(ctx);
    const state = await ctx.state();
    assert.equal(state.phonebook.contacts, 2);
    assert.equal(state.phonebook.error, null);
    assert.ok(state.phonebook.revision > idle.phonebook.revision);
    assert.deepEqual(ctx.port.addresses, [ADDRESS]);
    // The connection is recorded for auto-reconnect.
    await waitFor(() => fs.existsSync(path.join(ctx.dir, "phonebook", "index.json")), "index.json");
    const index = JSON.parse(fs.readFileSync(path.join(ctx.dir, "phonebook", "index.json"), "utf8"));
    assert.equal(typeof index[ADDRESS], "number");

    // Disconnecting clears the active phone.
    await ctx.bluez.disconnectDevice(PHONE);
    await waitFor(async () => (await ctx.state()).phonebook.status === "idle", "phonebook idle");
    assert.equal((await ctx.state()).phonebook.contacts, 0);
  });
});

test("GET /api/contacts and /api/recents return the lists with the revision", async () => {
  await withService(async (ctx) => {
    const none = await apiGet<{ revision: number; contacts: Contact[] }>(`${ctx.base}/api/contacts`);
    assert.equal(none.status, 200);
    assert.deepEqual(none.body.contacts, []);
    const noRecents = await apiGet<{ revision: number; recents: CallRecord[] }>(`${ctx.base}/api/recents`);
    assert.equal(noRecents.status, 200);
    assert.deepEqual(noRecents.body.recents, []);

    await connectAndSync(ctx);
    const { revision } = (await ctx.state()).phonebook;
    const contacts = await apiGet<{ revision: number; contacts: Contact[] }>(`${ctx.base}/api/contacts`);
    assert.equal(contacts.body.revision, revision);
    assert.deepEqual(
      contacts.body.contacts.map((c) => c.name),
      ["Anna Bianchi", "Mario Rossi"],
    );
    assert.equal(contacts.body.contacts[1]?.key, "u1");
    assert.equal(contacts.body.contacts[1]?.initials, "MR");

    const recents = await apiGet<{ revision: number; recents: CallRecord[] }>(`${ctx.base}/api/recents`);
    assert.equal(recents.body.revision, revision);
    assert.equal(recents.body.recents.length, 2);
    assert.equal(recents.body.recents[0]?.direction, "missed");
    assert.equal(recents.body.recents[0]?.name, "Mario Rossi");
    assert.equal(recents.body.recents[0]?.contactKey, "u1");
    assert.equal(recents.body.recents[1]?.contactKey, null);

    assert.equal((await apiPost(`${ctx.base}/api/contacts`, {})).status, 405);
    assert.equal((await apiPost(`${ctx.base}/api/recents`, {})).status, 405);
  });
});

test("favorites add/remove; unknown key → 404; bad action → 400", async () => {
  await withService(async (ctx) => {
    await connectAndSync(ctx);
    const before = (await ctx.state()).phonebook.revision;
    const add = await apiPost(`${ctx.base}/api/favorites`, { action: "add", contactKey: "u1" });
    assert.equal(add.status, 200);
    assert.ok((await ctx.state()).phonebook.revision > before);
    let contacts = (await apiGet<{ contacts: Contact[] }>(`${ctx.base}/api/contacts`)).body.contacts;
    assert.equal(contacts.find((c) => c.key === "u1")?.favorite, true);

    assert.equal((await apiPost(`${ctx.base}/api/favorites`, { action: "remove", contactKey: "u1" })).status, 200);
    contacts = (await apiGet<{ contacts: Contact[] }>(`${ctx.base}/api/contacts`)).body.contacts;
    assert.equal(contacts.find((c) => c.key === "u1")?.favorite, false);

    assert.equal((await apiPost(`${ctx.base}/api/favorites`, { action: "add", contactKey: "nope" })).status, 404);
    assert.equal((await apiPost(`${ctx.base}/api/favorites`, { action: "toggle", contactKey: "u1" })).status, 400);
    assert.equal((await apiPost(`${ctx.base}/api/favorites`, { action: "add" })).status, 400);
    assert.equal((await apiGet(`${ctx.base}/api/favorites`)).status, 405);
  });
});

test("an incoming call is named from the phonebook", async () => {
  await withService(async (ctx) => {
    await connectAndSync(ctx);
    ctx.fake.simulateIncoming("0039 333 123 4567");
    await waitFor(async () => (await ctx.state()).calls.calls.length === 1, "incoming call");
    assert.equal((await ctx.state()).calls.calls[0]?.contactName, "Mario Rossi");
  });
});

test("a finished call refreshes recents", async () => {
  await withService(async (ctx) => {
    await connectAndSync(ctx);
    const pulls = ctx.port.historyPulls;
    const id = ctx.fake.simulateIncoming("+393331234567");
    ctx.fake.remoteAnswer(id);
    ctx.fake.remoteHangup(id);
    await waitFor(() => ctx.port.historyPulls === pulls + 1, "call history pull");
  });
});

test("POST /api/contacts/sync forces a contacts pull even with matching versions", async () => {
  await withService(async (ctx) => {
    await connectAndSync(ctx);
    assert.equal(ctx.port.contactPulls, 1);
    const res = await apiPost(`${ctx.base}/api/contacts/sync`, {});
    assert.equal(res.status, 200);
    assert.equal(ctx.port.contactPulls, 2);
    assert.equal((await ctx.state()).phonebook.status, "ready");
    assert.equal((await apiGet(`${ctx.base}/api/contacts/sync`)).status, 405);
    assert.equal((await apiPost(`${ctx.base}/api/contacts/other`, {})).status, 404);
  });
});
