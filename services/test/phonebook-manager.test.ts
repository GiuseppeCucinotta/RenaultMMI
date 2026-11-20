import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createSilentLogger } from "../shared/logger.js";
import { PhonebookManager } from "../bluetooth-service/phonebook/manager.js";
import type { PhonebookPort, PhonebookVersion } from "../bluetooth-service/phonebook/port.js";
import { emptyCache, PhonebookStore } from "../bluetooth-service/phonebook/store.js";
import { shouldPullContacts } from "../bluetooth-service/phonebook/sync.js";
import { waitFor } from "./support.js";

const ADDR = "AA:BB:CC:DD:EE:01";

function card(uid: string, name: string, tel: string): string {
  return `BEGIN:VCARD\r\nVERSION:3.0\r\nUID:${uid}\r\nFN:${name}\r\nTEL;TYPE=CELL:${tel}\r\nEND:VCARD\r\n`;
}

function call(kind: "RECEIVED" | "DIALED" | "MISSED", tel: string, stamp: string): string {
  return `BEGIN:VCARD\r\nVERSION:3.0\r\nTEL:${tel}\r\nX-IRMC-CALL-DATETIME;${kind}:${stamp}\r\nEND:VCARD\r\n`;
}

class FakePhonebookPort implements PhonebookPort {
  version: PhonebookVersion | null = { databaseId: "db", primaryCounter: "1" };
  contactsText = card("u1", "Mario Rossi", "+39 333 1234567");
  historyText = "";
  fail = false;
  hang: Promise<void> | null = null;
  contactPulls = 0;
  historyPulls = 0;

  async pullVersion(): Promise<PhonebookVersion | null> {
    if (this.fail) throw new Error("refused");
    return this.version;
  }
  async pullContacts(): Promise<string> {
    this.contactPulls += 1;
    if (this.hang) await this.hang;
    if (this.fail) throw new Error("refused");
    return this.contactsText;
  }
  async pullCallHistory(): Promise<string> {
    this.historyPulls += 1;
    if (this.fail) throw new Error("refused");
    return this.historyText;
  }
}

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "phonebook-"));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

function make(port: FakePhonebookPort | null, subdir = "cache") {
  const store = new PhonebookStore(path.join(dir, subdir));
  const manager = new PhonebookManager({ store, port, logger: createSilentLogger(), clock: () => 1000 });
  return { store, manager };
}

describe("shouldPullContacts", () => {
  it("truth table", () => {
    const a = { databaseId: "d", primaryCounter: "1" };
    assert.equal(shouldPullContacts(a, { ...a }, true), false);
    assert.equal(shouldPullContacts(a, { ...a, primaryCounter: "2" }, true), true);
    assert.equal(shouldPullContacts(a, null, true), true);
    assert.equal(shouldPullContacts(a, { ...a }, false), true);
  });
});

describe("PhonebookManager", () => {
  it("cache is published before the pull finishes", async () => {
    const port = new FakePhonebookPort();
    const { store, manager } = make(port);
    await store.save(ADDR, {
      ...emptyCache(),
      syncedAt: 1,
      contacts: [{ uid: "c1", name: "Cached Person", numbers: [{ number: "111", label: "home" }] }],
    });
    let release!: () => void;
    port.hang = new Promise<void>((r) => (release = r));
    await manager.setActivePhone(ADDR);
    assert.equal(manager.getSummary().status, "syncing");
    assert.deepEqual(manager.getContacts().map((c) => c.name), ["Cached Person"]);
    release();
    await waitFor(() => manager.getSummary().status === "ready");
    assert.deepEqual(manager.getContacts().map((c) => c.name), ["Mario Rossi"]);
  });

  it("matching versions skip the contacts pull but always pull call history", async () => {
    const port = new FakePhonebookPort();
    const { manager } = make(port);
    await manager.setActivePhone(ADDR);
    await waitFor(() => manager.getSummary().status === "ready");
    assert.equal(port.contactPulls, 1);
    await manager.setActivePhone(null);
    await manager.setActivePhone(ADDR);
    await waitFor(() => port.historyPulls === 2 && manager.getSummary().status === "ready");
    assert.equal(port.contactPulls, 1);
    await manager.forceSync();
    assert.equal(port.contactPulls, 2);
  });

  it("a failed pull keeps the cache and reports the error", async () => {
    const port = new FakePhonebookPort();
    const { manager } = make(port);
    await manager.setActivePhone(ADDR);
    await waitFor(() => manager.getSummary().status === "ready");
    port.fail = true;
    await assert.rejects(manager.forceSync(), /refused/);
    const s = manager.getSummary();
    assert.equal(s.status, "error");
    assert.equal(s.error, "refused");
    assert.equal(manager.getContacts().length, 1);
  });

  it("a failing background sync never rejects setActivePhone", async () => {
    const port = new FakePhonebookPort();
    port.fail = true;
    const { manager } = make(port);
    await manager.setActivePhone(ADDR);
    await waitFor(() => manager.getSummary().status === "error");
  });

  it("favorites survive a resync and bump the revision", async () => {
    const port = new FakePhonebookPort();
    const { manager, store } = make(port);
    await manager.setActivePhone(ADDR);
    await waitFor(() => manager.getSummary().status === "ready");
    const before = manager.getSummary().revision;
    await manager.setFavorite("u1", true);
    assert.ok(manager.getSummary().revision > before);
    await manager.forceSync();
    assert.equal(manager.getContacts()[0]?.favorite, true);
    assert.deepEqual((await store.load(ADDR)).favorites, ["u1"]);
    await assert.rejects(manager.setFavorite("nope", true), { status: 404 });
  });

  it("recents are newest first and capped at 100", async () => {
    const port = new FakePhonebookPort();
    let text = "";
    for (let i = 0; i < 120; i++) {
      const mm = String(i % 60).padStart(2, "0");
      const hh = String(Math.floor(i / 60)).padStart(2, "0");
      text += call("RECEIVED", "+39 333 1234567", `20240101T${hh}${mm}00Z`);
    }
    text += call("MISSED", "", "20240102T000000Z");
    port.historyText = text;
    const { manager } = make(port);
    await manager.setActivePhone(ADDR);
    await waitFor(() => manager.getSummary().status === "ready");
    const recents = manager.getRecents();
    assert.equal(recents.length, 100);
    for (let i = 1; i < recents.length; i++) assert.ok(recents[i - 1]!.at >= recents[i]!.at);
    assert.equal(recents[0]?.contactKey, "u1");
    assert.equal(recents[0]?.name, "Mario Rossi");
  });

  it("unmatched recents keep their own name; unsupported without a port; null clears", async () => {
    const port = new FakePhonebookPort();
    port.historyText = call("DIALED", "0612345", "20240101T100000Z");
    const { manager } = make(port);
    await manager.setActivePhone(ADDR);
    await waitFor(() => manager.getSummary().status === "ready");
    assert.equal(manager.getRecents()[0]?.contactKey, null);
    await manager.setActivePhone(null);
    assert.equal(manager.getSummary().status, "idle");
    assert.equal(manager.getContacts().length, 0);

    const none = make(null, "other").manager;
    await none.setActivePhone(ADDR);
    assert.equal(none.getSummary().status, "unsupported");
  });

  it("an old phone's result never lands on the new phone", async () => {
    const port = new FakePhonebookPort();
    const { manager } = make(port);
    let release!: () => void;
    port.hang = new Promise<void>((r) => (release = r));
    await manager.setActivePhone(ADDR);
    await manager.setActivePhone(null);
    release();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(manager.getSummary().status, "idle");
    assert.equal(manager.getContacts().length, 0);
  });

  it("A to B switch with a slow load never leaks A's data into B", async () => {
    const B = "AA:BB:CC:DD:EE:02";
    const port = new FakePhonebookPort();
    const { manager, store } = make(port);
    await manager.setActivePhone(ADDR);
    await waitFor(() => manager.getSummary().status === "ready");
    await manager.setFavorite("u1", true);

    const realLoad = store.load.bind(store);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    store.load = async (address: string) => {
      await gate;
      return realLoad(address);
    };
    port.version = { databaseId: "other", primaryCounter: "9" };
    port.contactsText = card("b1", "Luca Verdi", "+39 340 999");
    const switching = manager.setActivePhone(B);
    assert.equal(manager.getContacts().length, 0);
    assert.equal(manager.resolveName("3331234567"), null);
    const forced = manager.forceSync();
    const favorited = assert.rejects(manager.setFavorite("u1", true), { status: 404 });
    release();
    await favorited;
    await switching;
    await forced;
    await waitFor(() => manager.getSummary().status === "ready");
    assert.deepEqual(manager.getContacts().map((c) => c.name), ["Luca Verdi"]);
    const saved = await store.load(B);
    assert.deepEqual(saved.favorites, []);
    assert.equal(saved.version?.databaseId, "other");
    assert.deepEqual(saved.contacts.map((c) => c.name), ["Luca Verdi"]);
  });

  it("refreshRecents overlapping a slow sync: the newer recents win", async () => {
    const port = new FakePhonebookPort();
    const { manager } = make(port);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let n = 0;
    port.pullCallHistory = async () => {
      n += 1;
      if (n === 1) {
        await gate;
        return call("RECEIVED", "111", "20240101T100000Z");
      }
      return call("DIALED", "222", "20240102T100000Z");
    };
    await manager.setActivePhone(ADDR);
    await waitFor(() => n === 1);
    const refreshed = manager.refreshRecents();
    release();
    await refreshed;
    await waitFor(() => manager.getSummary().status === "ready");
    assert.deepEqual(manager.getRecents().map((r) => r.number), ["222"]);
  });

  it("resolveName uses suffix matching", async () => {
    const port = new FakePhonebookPort();
    const { manager } = make(port);
    await manager.setActivePhone(ADDR);
    await waitFor(() => manager.getSummary().status === "ready");
    assert.equal(manager.resolveName("3331234567"), "Mario Rossi");
    assert.equal(manager.resolveName("3330000000"), null);
  });

  it("initials: two words, number-only name gives #", async () => {
    const port = new FakePhonebookPort();
    port.contactsText = card("a", "anna maria bianchi", "1") + card("b", "+39 333 1", "+39 333 1");
    const { manager } = make(port);
    await manager.setActivePhone(ADDR);
    await waitFor(() => manager.getSummary().status === "ready");
    const byName = Object.fromEntries(manager.getContacts().map((c) => [c.name, c.initials]));
    assert.equal(byName["anna maria bianchi"], "AM");
    assert.equal(byName["+39 333 1"], "#");
  });
});

describe("PhonebookStore", () => {
  it("survives a corrupt file and writes atomically (no *.tmp left)", async () => {
    const sub = path.join(dir, "nested", "store");
    const store = new PhonebookStore(sub);
    await store.save(ADDR, { ...emptyCache(), favorites: ["x"] });
    const file = path.join(sub, "AA_BB_CC_DD_EE_01.json");
    assert.deepEqual((await store.load(ADDR)).favorites, ["x"]);
    await fs.writeFile(file, "{not json", "utf8");
    assert.deepEqual(await store.load(ADDR), emptyCache());
    await Promise.all([store.save(ADDR, emptyCache()), store.save(ADDR, { ...emptyCache(), favorites: ["y"] })]);
    assert.deepEqual((await store.load(ADDR)).favorites, ["y"]);
    assert.ok((await fs.readdir(sub)).every((f) => !f.endsWith(".tmp")));
  });

  it("recordConnected / lastConnected round-trip", async () => {
    const store = new PhonebookStore(path.join(dir, "idx"));
    assert.deepEqual(await store.lastConnected(), {});
    await store.recordConnected("A", 5);
    await store.recordConnected("B", 7);
    await store.recordConnected("A", 9);
    assert.deepEqual(await store.lastConnected(), { A: 9, B: 7 });
  });
});
