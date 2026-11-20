/**
 * Per-phone phonebook cache: `<dir>/<ADDRESS with ":" → "_">.json` plus `<dir>/index.json`
 * (last connection per address). Writes are atomic (tmp in the same dir → rename) and serialised;
 * the directory is created here, not assumed (the TripStore lesson).
 */
import fs from "node:fs/promises";
import path from "node:path";
import type { ParsedCallRecord, ParsedContact } from "./vcard.js";
import type { PhonebookVersion } from "./port.js";

export interface PhoneCache {
  version: PhonebookVersion | null;
  contacts: ParsedContact[];
  recents: ParsedCallRecord[];
  favorites: string[];
  syncedAt: number | null;
}

export function emptyCache(): PhoneCache {
  return { version: null, contacts: [], recents: [], favorites: [], syncedAt: null };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeCache(raw: unknown): PhoneCache {
  if (!isObject(raw)) return emptyCache();
  const version =
    isObject(raw.version) &&
    typeof raw.version.databaseId === "string" &&
    typeof raw.version.primaryCounter === "string"
      ? { databaseId: raw.version.databaseId, primaryCounter: raw.version.primaryCounter }
      : null;
  return {
    version,
    contacts: Array.isArray(raw.contacts) ? (raw.contacts as ParsedContact[]) : [],
    recents: Array.isArray(raw.recents) ? (raw.recents as ParsedCallRecord[]) : [],
    favorites: Array.isArray(raw.favorites)
      ? raw.favorites.filter((k): k is string => typeof k === "string")
      : [],
    syncedAt: typeof raw.syncedAt === "number" ? raw.syncedAt : null,
  };
}

export class PhonebookStore {
  private chain: Promise<unknown> = Promise.resolve();
  private sequence = 0;

  constructor(private readonly dir: string) {}

  private fileFor(address: string): string {
    return path.join(this.dir, `${address.replace(/[^0-9A-Za-z]/g, "_")}.json`);
  }

  private get indexFile(): string {
    return path.join(this.dir, "index.json");
  }

  /** Missing or corrupt file → an empty cache. Never throws. */
  async load(address: string): Promise<PhoneCache> {
    await this.chain.catch(() => undefined);
    try {
      return normalizeCache(JSON.parse(await fs.readFile(this.fileFor(address), "utf8")));
    } catch {
      return emptyCache();
    }
  }

  save(address: string, cache: PhoneCache): Promise<void> {
    const snapshot = JSON.stringify(cache);
    return this.enqueue(() => this.writeAtomic(this.fileFor(address), snapshot));
  }

  recordConnected(address: string, at: number): Promise<void> {
    return this.enqueue(async () => {
      const index = await this.readIndex();
      index[address] = at;
      await this.writeAtomic(this.indexFile, JSON.stringify(index));
    });
  }

  async lastConnected(): Promise<Record<string, number>> {
    await this.chain.catch(() => undefined);
    return this.readIndex();
  }

  private async readIndex(): Promise<Record<string, number>> {
    try {
      const parsed: unknown = JSON.parse(await fs.readFile(this.indexFile, "utf8"));
      if (!isObject(parsed)) return {};
      const out: Record<string, number> = {};
      for (const [k, v] of Object.entries(parsed)) if (typeof v === "number") out[k] = v;
      return out;
    } catch {
      return {};
    }
  }

  /** One write at a time; a failure rejects its caller but never poisons the chain. */
  private enqueue(task: () => Promise<void>): Promise<void> {
    const run = this.chain.catch(() => undefined).then(task);
    this.chain = run;
    return run;
  }

  private async writeAtomic(file: string, payload: string): Promise<void> {
    const tmp = path.join(this.dir, `.${path.basename(file)}.${process.pid}.${(this.sequence += 1)}.tmp`);
    await fs.mkdir(this.dir, { recursive: true });
    try {
      await fs.writeFile(tmp, payload, "utf8");
      await fs.rename(tmp, file);
    } catch (error) {
      await fs.rm(tmp, { force: true }).catch(() => undefined);
      throw error;
    }
  }
}
