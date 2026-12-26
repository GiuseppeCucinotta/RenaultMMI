/**
 * Reads Bluetooth connectivity preferences from the Settings service over HTTP.
 *
 * Mirrors `trip-service/settings/client.ts`: zero cross-service imports,
 * dependency-free 15 s polling, tolerant field-by-field parsing, and graceful
 * fallback to the last known values when `settings-service` is down or booting.
 */
import { errorMessage, type Logger } from "../shared/logger.js";

/** Category id inside `/api/values/<category>`. */
export const CONNECTIVITY_CATEGORY = "connectivity";

/** Field ids inside the `connectivity` settings category, named once. */
export const CONNECTIVITY_SETTINGS_FIELDS = {
  autoReconnect: "autoReconnect",
  autoSyncPhonebook: "autoSyncPhonebook",
  showAllDevices: "showAllDevices",
} as const;

export const DEFAULT_SETTINGS_POLL_MS = 15_000;
export const DEFAULT_SETTINGS_PORT = 4400;

export interface ConnectivityPreferences {
  autoReconnect: boolean;
  autoSyncPhonebook: boolean;
  showAllDevices: boolean;
}

export const DEFAULT_CONNECTIVITY_PREFS: ConnectivityPreferences = {
  autoReconnect: true,
  autoSyncPhonebook: true,
  showAllDevices: false,
};

export interface ConnectivityPrefsPort {
  get(): ConnectivityPreferences;
  subscribe(listener: (prefs: ConnectivityPreferences) => void): () => void;
  dispose(): void;
}

type RawValues = Record<string, unknown>;

function asBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function prefsEqual(a: ConnectivityPreferences, b: ConnectivityPreferences): boolean {
  return (
    a.autoReconnect === b.autoReconnect &&
    a.autoSyncPhonebook === b.autoSyncPhonebook &&
    a.showAllDevices === b.showAllDevices
  );
}

/** Resolves the settings-service base URL from `SETTINGS_BASE_URL` or `SETTINGS_PORT`. */
export function resolveSettingsBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.SETTINGS_BASE_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, "");
  const port = Number(env.SETTINGS_PORT ?? DEFAULT_SETTINGS_PORT);
  const resolvedPort = Number.isFinite(port) && port > 0 ? port : DEFAULT_SETTINGS_PORT;
  return `http://127.0.0.1:${resolvedPort}`;
}

/**
 * Maps settings wire values onto typed Bluetooth connectivity preferences.
 *
 * Tolerant by design: missing or non-boolean fields fall back to `base`
 * field-by-field so schema changes never break the Bluetooth service.
 */
export function connectivityPrefsFromValues(
  values: RawValues,
  base: ConnectivityPreferences = DEFAULT_CONNECTIVITY_PREFS,
): ConnectivityPreferences {
  return {
    autoReconnect:
      asBoolean(values[CONNECTIVITY_SETTINGS_FIELDS.autoReconnect]) ?? base.autoReconnect,
    autoSyncPhonebook:
      asBoolean(values[CONNECTIVITY_SETTINGS_FIELDS.autoSyncPhonebook]) ?? base.autoSyncPhonebook,
    showAllDevices:
      asBoolean(values[CONNECTIVITY_SETTINGS_FIELDS.showAllDevices]) ?? base.showAllDevices,
  };
}

/** In-memory preferences provider, used by tests and as the backing store for HTTP polling. */
export class StaticConnectivityPrefsProvider implements ConnectivityPrefsPort {
  private current: ConnectivityPreferences;
  private readonly listeners = new Set<(prefs: ConnectivityPreferences) => void>();

  constructor(initial: ConnectivityPreferences = DEFAULT_CONNECTIVITY_PREFS) {
    this.current = { ...initial };
  }

  get(): ConnectivityPreferences {
    return this.current;
  }

  set(next: ConnectivityPreferences): void {
    if (prefsEqual(this.current, next)) return;
    this.current = { ...next };
    for (const listener of this.listeners) {
      listener(this.current);
    }
  }

  subscribe(listener: (prefs: ConnectivityPreferences) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  dispose(): void {
    this.listeners.clear();
  }
}

export interface HttpConnectivityPrefsOptions {
  baseUrl?: string;
  logger?: Logger;
  pollIntervalMs?: number;
  initial?: ConnectivityPreferences;
}

export class HttpConnectivityPrefsClient implements ConnectivityPrefsPort {
  private readonly store: StaticConnectivityPrefsProvider;
  private readonly baseUrl: string;
  private readonly logger: Logger | undefined;
  private readonly pollIntervalMs: number;
  private timer: NodeJS.Timeout | null = null;

  constructor(options: HttpConnectivityPrefsOptions = {}) {
    this.baseUrl = (options.baseUrl ?? resolveSettingsBaseUrl()).replace(/\/+$/, "");
    this.logger = options.logger;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_SETTINGS_POLL_MS;
    this.store = new StaticConnectivityPrefsProvider(
      options.initial ?? DEFAULT_CONNECTIVITY_PREFS,
    );
  }

  get(): ConnectivityPreferences {
    return this.store.get();
  }

  subscribe(listener: (prefs: ConnectivityPreferences) => void): () => void {
    return this.store.subscribe(listener);
  }

  dispose(): void {
    this.stop();
    this.store.dispose();
  }

  /** Starts polling. The first load happens immediately. */
  start(): void {
    if (this.timer) return;
    void this.load();
    this.timer = setInterval(() => void this.load(), this.pollIntervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One refresh. Never throws: a settings outage keeps the current preferences. */
  async load(): Promise<ConnectivityPreferences> {
    try {
      const response = await fetch(`${this.baseUrl}/api/values/${CONNECTIVITY_CATEGORY}`);
      if (!response.ok) throw new Error(`status ${response.status}`);
      const body = (await response.json()) as { values?: RawValues };
      const prefs = connectivityPrefsFromValues(body.values ?? {}, this.store.get());
      this.apply(prefs);
      return prefs;
    } catch (error) {
      this.logger?.warn(
        `settings unavailable (${errorMessage(error)}): keeping current connectivity preferences`,
      );
      return this.store.get();
    }
  }

  /** Pushes values in without HTTP, for tests. */
  apply(prefs: ConnectivityPreferences): void {
    this.store.set(prefs);
  }
}

export function staticConnectivityPrefs(
  prefs?: Partial<ConnectivityPreferences>,
): StaticConnectivityPrefsProvider {
  return new StaticConnectivityPrefsProvider({
    ...DEFAULT_CONNECTIVITY_PREFS,
    ...prefs,
  });
}
