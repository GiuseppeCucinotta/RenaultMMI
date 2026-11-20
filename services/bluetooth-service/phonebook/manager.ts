/**
 * Per-phone contacts and call history: publishes the cache at once, then syncs in the background.
 * Every async continuation is guarded by the address (and epoch) it started for, so a slow phone A
 * can never land its result on phone B.
 */
import { EventEmitter } from "node:events";
import { HttpError } from "../../shared/service-http.js";
import { errorMessage, type Logger } from "../../shared/logger.js";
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
  logger?: Logger;
}

const MAX_RECENTS = 100;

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
  private syncTail: Promise<void> = Promise.resolve();

  constructor(options: PhonebookManagerOptions) {
    super();
    this.store = options.store;
    this.port = options.port;
    this.clock = options.clock ?? Date.now;
    this.logger = options.logger;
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

    const cache = await this.store.load(address);
    if (epoch !== this.epoch) return;
    this.cache = cache;
    this.status = this.port ? "syncing" : "unsupported";
    this.publish();
    if (this.port) void this.enqueueSync(address, epoch, false).catch(() => undefined);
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
    const address = this.address;
    if (address === null || !this.port) return;
    this.status = "syncing";
    this.error = null;
    this.publish(false);
    await this.enqueueSync(address, this.epoch, true);
  }

  async refreshRecents(): Promise<void> {
    const address = this.address;
    const port = this.port;
    if (address === null || !port) return;
    const epoch = this.epoch;
    const recents = parseCallHistory(await port.pullCallHistory(address));
    if (epoch !== this.epoch) return;
    this.cache = { ...this.cache, recents };
    this.publish();
    await this.store.save(address, this.cache);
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
  private enqueueSync(address: string, epoch: number, full: boolean): Promise<void> {
    const run = this.syncTail.then(() => this.sync(address, epoch, full));
    this.syncTail = run.catch(() => undefined);
    return run;
  }

  private async sync(address: string, epoch: number, full: boolean): Promise<void> {
    const port = this.port;
    if (!port || epoch !== this.epoch) return;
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
