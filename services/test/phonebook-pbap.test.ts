import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import * as dbus from "dbus-next";
import type { MessageBus } from "dbus-next";
import { createSilentLogger } from "../shared/logger.js";
import { PbapClient } from "../bluetooth-service/phonebook/pbap.js";

const ADDR = "AA:BB:CC:DD:EE:01";
const SESSION = "/org/bluez/obex/client/session7";
const TRANSFER = `${SESSION}/transfer1`;

interface Sent {
  path: string;
  member: string;
  body: unknown[];
}

/** A scripted obexd: answers by member, writes the pulled file like obexd's temp file. */
class FakeObexBus extends EventEmitter {
  sent: Sent[] = [];
  disconnected = false;
  file = "";
  payload = "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Ada\r\nEND:VCARD\r\n";
  statuses: string[] = ["active", "complete"];
  version: Record<string, dbus.Variant> = {
    DatabaseIdentifier: new dbus.Variant("s", "0123ABCD"),
    PrimaryCounter: new dbus.Variant("s", "42"),
    Folder: new dbus.Variant("s", "/telecom/pb"),
  };
  hangCreate = false;
  /** Status Get fails (object gone) once the statuses run out. */
  vanish = false;

  constructor(private readonly dir: string) {
    super();
  }

  async call(message: dbus.Message): Promise<dbus.Message> {
    const body = (message.body ?? []) as unknown[];
    this.sent.push({ path: message.path ?? "", member: message.member ?? "", body });
    const reply = (b: unknown[]) => ({ body: b }) as unknown as dbus.Message;
    switch (message.member) {
      case "CreateSession":
        if (this.hangCreate) return new Promise(() => undefined);
        return reply([SESSION]);
      case "Select":
      case "RemoveSession":
        return reply([]);
      case "GetSize":
        return reply([3]);
      case "GetAll":
        return reply([this.version]);
      case "PullAll":
        this.file = path.join(this.dir, `obex-client${this.sent.length}`);
        fs.writeFileSync(this.file, this.payload);
        return reply([
          TRANSFER,
          { Filename: new dbus.Variant("s", this.file), Status: new dbus.Variant("s", "queued") },
        ]);
      case "Get": {
        const next = this.statuses.shift();
        if (next === undefined) throw new Error("org.freedesktop.DBus.Error.UnknownObject");
        if (next === "error") fs.rmSync(this.file, { force: true });
        return reply([new dbus.Variant("s", next)]);
      }
      default:
        throw new Error(`unexpected ${message.member}`);
    }
  }

  disconnect(): void {
    this.disconnected = true;
  }

  members(): string[] {
    return this.sent.map((m) => m.member);
  }
}

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "pbap-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function client(bus: FakeObexBus | null, timeoutMs = 2000) {
  let opened = 0;
  const pbap = new PbapClient(
    () => {
      opened += 1;
      return bus as unknown as MessageBus | null;
    },
    { logger: createSilentLogger(), timeoutMs, pollMs: 1 },
  );
  return { pbap, opened: () => opened };
}

describe("PbapClient", () => {
  it("pulls the contacts through a pbap session, then deletes the file and removes the session", async () => {
    const bus = new FakeObexBus(dir);
    const { pbap, opened } = client(bus);
    assert.equal(opened(), 0, "the bus is never opened at construction");

    const text = await pbap.pullContacts(ADDR);
    assert.equal(text, bus.payload);
    assert.equal(opened(), 1);
    assert.deepEqual(bus.members(), ["CreateSession", "Select", "PullAll", "Get", "Get", "RemoveSession"]);

    const create = bus.sent[0]!;
    assert.equal(create.body[0], ADDR);
    assert.equal((create.body[1] as Record<string, dbus.Variant>).Target?.value, "pbap");
    assert.deepEqual(bus.sent[1]!.body, ["int", "pb"]);
    const pull = bus.sent[2]!;
    assert.equal(pull.path, SESSION);
    assert.equal(pull.body[0], "", "obexd chooses the temporary file");
    const filters = pull.body[1] as Record<string, dbus.Variant>;
    assert.equal(filters.Format?.value, "vcard30");
    assert.deepEqual(filters.Fields?.value, ["VERSION", "FN", "N", "ORG", "TEL", "UID", "X-IRMC-CALL-DATETIME"]);
    assert.deepEqual(bus.sent.at(-1)!.body, [SESSION]);
    assert.equal(fs.existsSync(bus.file), false, "the temporary file is deleted");

    pbap.close();
    assert.equal(bus.disconnected, true);
  });

  it("call history selects the cch folder", async () => {
    const bus = new FakeObexBus(dir);
    await client(bus).pbap.pullCallHistory(ADDR);
    assert.deepEqual(bus.sent[1]!.body, ["int", "cch"]);
  });

  it("reads the PBAP 1.2 folder version, or null without counters", async () => {
    const bus = new FakeObexBus(dir);
    const { pbap } = client(bus);
    assert.deepEqual(await pbap.pullVersion(ADDR), { databaseId: "0123ABCD", primaryCounter: "42" });
    assert.deepEqual(bus.members(), ["CreateSession", "Select", "GetSize", "GetAll", "RemoveSession"]);
    bus.version = { Folder: new dbus.Variant("s", "/telecom/pb") };
    assert.equal(await pbap.pullVersion(ADDR), null);
  });

  it("a failed transfer rejects, and still removes the session and the file", async () => {
    const bus = new FakeObexBus(dir);
    bus.statuses = ["active", "error"];
    await assert.rejects(client(bus).pbap.pullContacts(ADDR), /transfer failed/);
    assert.equal(bus.members().at(-1), "RemoveSession");
    assert.equal(fs.existsSync(bus.file), false);
  });

  it("a transfer object that vanished counts as complete only while the file exists", async () => {
    const bus = new FakeObexBus(dir);
    bus.statuses = ["active"];
    assert.equal(await client(bus).pbap.pullContacts(ADDR), bus.payload);
  });

  it("no session bus → every pull rejects with a clear error", async () => {
    const { pbap } = client(null);
    await assert.rejects(pbap.pullContacts(ADDR), /no OBEX session bus/);
    await assert.rejects(pbap.pullVersion(ADDR), /no OBEX session bus/);
  });

  it("a pull that never answers times out", async () => {
    const bus = new FakeObexBus(dir);
    bus.hangCreate = true;
    await assert.rejects(client(bus, 50).pbap.pullCallHistory(ADDR), /timed out/);
  });
});
