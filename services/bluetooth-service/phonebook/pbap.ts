/**
 * PBAP over obexd (session bus): the one real {@link PhonebookPort}.
 *
 * Every pull opens its own `pbap` session and removes it in `finally`, so a
 * failed or abandoned pull never leaves a session open on the phone. The bus
 * is opened lazily on the first pull (never at construction) and released by
 * {@link PbapClient.close}. All obexd D-Bus code stays in this file.
 */
import fsp from "node:fs/promises";
import * as dbus from "dbus-next";
import type { MessageBus } from "dbus-next";
import { errorMessage, type Logger } from "../../shared/logger.js";
import type { ObexBusFactory } from "../artwork.js";
import { logger as defaultLogger } from "../logger.js";
import type { PhonebookPort, PhonebookVersion } from "./port.js";

const OBEX_SERVICE = "org.bluez.obex";
const OBEX_CLIENT_PATH = "/org/bluez/obex";
const OBEX_CLIENT_IFACE = "org.bluez.obex.Client1";
const PBAP_IFACE = "org.bluez.obex.PhonebookAccess1";
const TRANSFER_IFACE = "org.bluez.obex.Transfer1";
const PROPERTIES_IFACE = "org.freedesktop.DBus.Properties";

const PULL_TIMEOUT_MS = 60_000;
const TRANSFER_POLL_MS = 250;
const VCARD_FIELDS = ["VERSION", "FN", "N", "ORG", "TEL", "UID", "X-IRMC-CALL-DATETIME"];

type PbapFolder = "pb" | "cch";

export interface PbapClientOptions {
  logger?: Logger;
  /** Per-pull budget, session setup included. Tests shorten it. */
  timeoutMs?: number;
  /** Transfer1 status poll interval. Tests shorten it. */
  pollMs?: number;
}

/** A variant's payload, or the raw value when it is not wrapped. */
function unwrap(value: unknown): unknown {
  return value instanceof dbus.Variant ? value.value : (value as { value?: unknown } | null)?.value ?? value;
}

function propString(props: unknown, key: string): string | null {
  if (props == null || typeof props !== "object") return null;
  const raw = (props as Record<string, unknown>)[key];
  if (raw == null) return null;
  const value = unwrap(raw);
  return typeof value === "string" ? value : value == null ? null : String(value);
}

export class PbapClient implements PhonebookPort {
  private readonly busFactory: ObexBusFactory;
  private readonly logger: Logger;
  private readonly timeoutMs: number;
  private readonly pollMs: number;
  private bus: MessageBus | null = null;
  private closed = false;

  constructor(busFactory: ObexBusFactory, options: PbapClientOptions = {}) {
    this.busFactory = busFactory;
    this.logger = options.logger ?? defaultLogger;
    this.timeoutMs = options.timeoutMs ?? PULL_TIMEOUT_MS;
    this.pollMs = options.pollMs ?? TRANSFER_POLL_MS;
  }

  pullVersion(address: string): Promise<PhonebookVersion | null> {
    return this.withSession(address, "pb", (bus, session) => this.readVersion(bus, session));
  }

  pullContacts(address: string): Promise<string> {
    return this.withSession(address, "pb", (bus, session, deadline) => this.pullAll(bus, session, deadline));
  }

  pullCallHistory(address: string): Promise<string> {
    return this.withSession(address, "cch", (bus, session, deadline) => this.pullAll(bus, session, deadline));
  }

  /** Releases the bus. Pulls in flight reject; a later pull reopens it. */
  close(): void {
    this.closed = true;
    const bus = this.bus;
    this.bus = null;
    if (!bus) return;
    try {
      bus.disconnect();
    } catch {
      // already gone
    }
  }

  /* ------------------------------- internals ------------------------------ */

  private openBus(): MessageBus {
    this.closed = false;
    if (this.bus) return this.bus;
    let bus: MessageBus | null = null;
    try {
      bus = this.busFactory();
    } catch (error) {
      throw new Error(`no OBEX session bus: ${errorMessage(error)}`);
    }
    if (!bus) throw new Error("no OBEX session bus (is obexd running?)");
    bus.on("error", (error: unknown) => {
      this.logger.warn(`obex bus error (phonebook): ${errorMessage(error)}`);
      // Drop the broken connection; the next pull opens a fresh one.
      if (this.bus === bus) this.close();
    });
    this.bus = bus;
    return bus;
  }

  private async call(bus: MessageBus, fields: {
    path: string;
    interface: string;
    member: string;
    signature?: string;
    body?: unknown[];
  }): Promise<dbus.Message> {
    const reply = await bus.call(
      new dbus.Message({
        destination: OBEX_SERVICE,
        type: dbus.MessageType.METHOD_CALL,
        ...fields,
      }),
    );
    if (!reply) throw new Error("no reply from obexd");
    return reply;
  }

  /** CreateSession → Select → `run` → RemoveSession, all inside one timeout. */
  private async withSession<T>(
    address: string,
    folder: PbapFolder,
    run: (bus: MessageBus, session: string, deadline: number) => Promise<T>,
  ): Promise<T> {
    const bus = this.openBus();
    const deadline = Date.now() + this.timeoutMs;
    let session: string | null = null;

    const work = (async () => {
      try {
        const reply = await this.call(bus, {
          path: OBEX_CLIENT_PATH,
          interface: OBEX_CLIENT_IFACE,
          member: "CreateSession",
          signature: "sa{sv}",
          body: [address, { Target: new dbus.Variant("s", "pbap") }],
        });
        session = String(reply.body[0]);
        await this.call(bus, {
          path: session,
          interface: PBAP_IFACE,
          member: "Select",
          signature: "ss",
          body: ["int", folder],
        });
        return await run(bus, session, deadline);
      } finally {
        if (session !== null) await this.removeSession(bus, session);
      }
    })();

    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`PBAP ${folder} pull timed out after ${this.timeoutMs / 1000} s`)),
        this.timeoutMs,
      );
      timer.unref();
    });
    try {
      return await Promise.race([work, timeout]);
    } catch (error) {
      if (this.closed) throw new Error("PBAP client closed");
      throw error;
    } finally {
      clearTimeout(timer);
      // A timed-out pull still settles (and removes its session) later; never leak its rejection.
      work.catch(() => undefined);
    }
  }

  private async removeSession(bus: MessageBus, session: string): Promise<void> {
    try {
      await this.call(bus, {
        path: OBEX_CLIENT_PATH,
        interface: OBEX_CLIENT_IFACE,
        member: "RemoveSession",
        signature: "o",
        body: [session],
      });
    } catch {
      // The session may already be gone with the device.
    }
  }

  /**
   * PBAP 1.2 folder version. obexd fills `DatabaseIdentifier`/`PrimaryCounter`
   * from the application parameters of a response, so a cheap `GetSize` runs
   * first; a phone without PBAP 1.2 simply leaves them unset (→ `null`).
   */
  private async readVersion(bus: MessageBus, session: string): Promise<PhonebookVersion | null> {
    try {
      await this.call(bus, { path: session, interface: PBAP_IFACE, member: "GetSize" });
    } catch (error) {
      this.logger.warn(`PBAP GetSize failed: ${errorMessage(error)}`);
    }
    const reply = await this.call(bus, {
      path: session,
      interface: PROPERTIES_IFACE,
      member: "GetAll",
      signature: "s",
      body: [PBAP_IFACE],
    });
    const props = reply.body[0];
    const databaseId = propString(props, "DatabaseIdentifier");
    const primaryCounter = propString(props, "PrimaryCounter");
    if (!databaseId || !primaryCounter) return null;
    return { databaseId, primaryCounter };
  }

  /** `PullAll` into an obexd-chosen temporary file, read it, delete it. */
  private async pullAll(bus: MessageBus, session: string, deadline: number): Promise<string> {
    const reply = await this.call(bus, {
      path: session,
      interface: PBAP_IFACE,
      member: "PullAll",
      signature: "sa{sv}",
      body: [
        "",
        {
          Format: new dbus.Variant("s", "vcard30"),
          Fields: new dbus.Variant("as", VCARD_FIELDS),
        },
      ],
    });
    const transfer = String(reply.body[0]);
    const filename = propString(reply.body[1], "Filename");
    if (!filename) throw new Error("obexd reported no transfer file");
    try {
      await this.waitForTransfer(bus, transfer, propString(reply.body[1], "Status"), filename, deadline);
      return await fsp.readFile(filename, "utf8");
    } finally {
      await fsp.rm(filename, { force: true }).catch(() => undefined);
    }
  }

  /**
   * Polls `Transfer1.Status` until `complete` / `error`. obexd removes the
   * transfer object as soon as it finishes, so a vanished object counts as
   * complete only when the file is still there (obexd deletes it on failure).
   */
  private async waitForTransfer(
    bus: MessageBus,
    transfer: string,
    initial: string | null,
    filename: string,
    deadline: number,
  ): Promise<void> {
    let last = initial;
    for (;;) {
      if (last === "complete") return;
      if (last === "error") throw new Error("PBAP transfer failed");
      if (this.closed) throw new Error("PBAP client closed");
      if (Date.now() > deadline) throw new Error(`PBAP transfer timed out (last status: ${last ?? "unknown"})`);
      try {
        const reply = await this.call(bus, {
          path: transfer,
          interface: PROPERTIES_IFACE,
          member: "Get",
          signature: "ss",
          body: [TRANSFER_IFACE, "Status"],
        });
        const status = unwrap(reply.body[0]);
        last = typeof status === "string" ? status : String(status);
      } catch {
        try {
          await fsp.access(filename);
          return;
        } catch {
          throw new Error(`PBAP transfer ended before completing (last status: ${last ?? "unknown"})`);
        }
      }
      if (last !== "complete" && last !== "error") {
        await new Promise((resolve) => setTimeout(resolve, this.pollMs).unref());
      }
    }
  }
}
