/**
 * Per-phone contacts and call history: publishes the cache at once, then syncs in the background.
 * Every async continuation is guarded by the address (and epoch) it started for, so a slow phone A
 * can never land its result on phone B.
 */
import { EventEmitter } from "node:events";
import { HttpError } from "@shared/service-http.js";
import { errorMessage, type Logger } from "@shared/logger.js";
import { numbersMatch } from "./numbers.js";
import type { PhonebookPort } from "./port.js";
import { emptyCache, type PhoneCache, type PhonebookStore } from "./store.js";
import { shouldPullContacts } from "./sync.js";
import { contactKey, parseCallHistory, parseVCards, type NumberLabel } from "./vcard.js";

export interface Contact {
  key: string;
  name: string;
  initials: string;
  favorite: boolean;
  numbers: { number: string; label: NumberLabel }[];
}

export interface CallRecord {
  direction: "in" | "out" | "missed";
  number: string;
  contactKey: string | null;
  name: string | null;
  at: number;
}

export interface PhonebookSummary {
  status: "idle" | "syncing" | "ready" | "error" | "unsupported";
  contacts: number;
  revision: number;
  error: string | null;
}

export interface PhonebookManagerOptions {
  store: PhonebookStore;
  port: PhonebookPort | null;
  clock?: () => number;
  /** Automatically pull contacts/recents when a phone connects (default true). */
  autoSync?: boolean;
  logger?: Logger;
}

const MAX_RECENTS = 100;

type SyncMode = "auto" | "full" | "recents";

function initialsOf(name: string): string {
  if (!/\p{L}/u.test(name)) return "#";
  return name
    .split(/\s+/)
    .filter((w) => w !== "")
    .slice(0, 2)
    .map((w) => Array.from(w)[0] ?? "")
    .join("")
    .toUpperCase();
}

export class PhonebookManager extends EventEmitter {
  private readonly store: PhonebookStore;
  private readonly port: PhonebookPort | null;
  private readonly clock: () => number;
  private readonly logger: Logger | undefined;
  private readonly collator = new Intl.Collator(undefined, { sensitivity: "base" });

  private address: string | null = null;
  private epoch = 0;
  private cache: PhoneCache = emptyCache();
  private status: PhonebookSummary["status"] = "idle";
  private error: string | null = null;
  private revision = 0;
  private autoSync: boolean;
  private syncTail: Promise<void> = Promise.resolve();
  /** Resolves once the current address's cache is in memory; mutating calls wait on it. */
  private loaded: Promise<void> = Promise.resolve();

  constructor(options: PhonebookManagerOptions) {
    super();
    this.store = options.store;
    this.port = options.port;
    this.clock = options.clock ?? Date.now;
    this.autoSync = options.autoSync ?? true;
    this.logger = options.logger;
  }

  isAutoSync(): boolean {
    return this.autoSync;
  }

  setAutoSync(enabled: boolean): void {
    this.autoSync = enabled;
  }

  async setActivePhone(address: string | null): Promise<void> {
    const epoch = (this.epoch += 1);
    this.address = address;
    this.error = null;

    if (address === null) {
      this.cache = emptyCache();
      this.status = "idle";
      this.publish();
      return;
    }

    // Never report the previous phone's data under the new address while loading.
    this.cache = emptyCache();
    this.status = this.port ? (this.autoSync ? "syncing" : "idle") : "unsupported";
    this.publish();
    const loaded = this.store.load(address).then((cache) => {
      if (epoch !== this.epoch) return;
      this.cache = cache;
      if (this.port && !this.autoSync) {
        this.status = cache.syncedAt !== null || cache.contacts.length > 0 ? "ready" : "idle";
      }
      this.publish();
    });
    this.loaded = loaded;
    await loaded;
    if (epoch !== this.epoch) return;
    if (this.port && this.autoSync) void this.enqueueSync(address, epoch, "auto").catch(() => undefined);
  }

  getSummary(): PhonebookSummary {
    return {
      status: this.status,
      contacts: this.cache.contacts.length,
      revision: this.revision,
      error: this.error,
    };
  }

  getContacts(): Contact[] {
    const favorites = new Set(this.cache.favorites);
    return this.cache.contacts
      .map((c) => {
        const key = contactKey(c);
        return {
          key,
          name: c.name,
          initials: initialsOf(c.name),
          favorite: favorites.has(key),
          numbers: c.numbers.map((n) => ({ number: n.number, label: n.label })),
        };
      })
      .sort((a, b) => this.collator.compare(a.name, b.name));
  }

  getRecents(): CallRecord[] {
    const contacts = this.cache.contacts;
    return this.cache.recents
      .filter((r) => r.number !== "")
      .sort((a, b) => b.at - a.at)
      .slice(0, MAX_RECENTS)
      .map((r) => {
        const match = contacts.find((c) => c.numbers.some((n) => numbersMatch(n.number, r.number)));
        return {
          direction: r.direction,
          number: r.number,
          contactKey: match ? contactKey(match) : null,
          name: match ? match.name : r.name,
          at: r.at,
        };
      });
  }

  async setFavorite(key: string, on: boolean): Promise<void> {
    await this.loaded;
    const address = this.address;
    if (address === null || !this.cache.contacts.some((c) => contactKey(c) === key)) {
      throw new HttpError(404, `unknown contact "${key}"`);
    }
    const has = this.cache.favorites.includes(key);
    if (has === on) return;
    this.cache = {
      ...this.cache,
      favorites: on ? [...this.cache.favorites, key] : this.cache.favorites.filter((k) => k !== key),
    };
    this.publish();
    await this.store.save(address, this.cache);
  }

  async forceSync(): Promise<void> {
    await this.loaded;
    const address = this.address;
    if (address === null || !this.port) return;
    const epoch = this.epoch;
    this.status = "syncing";
    this.error = null;
    this.publish(false);
    await this.enqueueSync(address, epoch, "full");
  }

  async refreshRecents(): Promise<void> {
    await this.loaded;
    const address = this.address;
    if (address === null || !this.port) return;
    await this.enqueueSync(address, this.epoch, "recents");
  }

  resolveName(number: string): string | null {
    const match = this.cache.contacts.find((c) => c.numbers.some((n) => numbersMatch(n.number, number)));
    return match ? match.name : null;
  }

  /* ------------------------------- internals ------------------------------ */

  private publish(bump = true): void {
    if (bump) this.revision += 1;
    this.emit("state");
  }

  /** Background errors become `status: "error"`; `forceSync` callers still see the rejection. */
  private enqueueSync(address: string, epoch: number, mode: SyncMode): Promise<void> {
    const run = this.syncTail.then(() => this.sync(address, epoch, mode));
    this.syncTail = run.catch(() => undefined);
    return run;
  }

  private async sync(address: string, epoch: number, mode: SyncMode): Promise<void> {
    const port = this.port;
    if (!port || epoch !== this.epoch) return;
    if (mode === "recents") {
      // Recents only: queued with the full syncs so the last pull to start is the last to land.
      const recents = parseCallHistory(await port.pullCallHistory(address));
      if (epoch !== this.epoch) return;
      this.cache = { ...this.cache, recents };
      this.publish();
      await this.store.save(address, this.cache);
      return;
    }
    const full = mode === "full";
    try {
      const remote = await port.pullVersion(address);
      if (epoch !== this.epoch) return;
      const pull =
        full || shouldPullContacts(this.cache.version, remote, this.cache.syncedAt !== null);
      const contacts = pull ? parseVCards(await port.pullContacts(address)) : null;
      if (epoch !== this.epoch) return;
      const recents = parseCallHistory(await port.pullCallHistory(address));
      if (epoch !== this.epoch) return;

      this.cache = {
        ...this.cache,
        version: contacts ? remote : this.cache.version,
        contacts: contacts ?? this.cache.contacts,
        recents,
        syncedAt: this.clock(),
      };
      this.status = "ready";
      this.error = null;
      this.publish();
      await this.store.save(address, this.cache);
    } catch (error) {
      if (epoch !== this.epoch) return;
      this.logger?.warn(`phonebook sync for ${address} failed: ${errorMessage(error)}`);
      this.status = "error";
      this.error = errorMessage(error);
      this.publish(false);
      throw error;
    }
  }
}
