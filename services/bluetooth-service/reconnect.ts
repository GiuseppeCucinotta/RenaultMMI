import { EventEmitter } from "node:events";
import { createLogger, errorMessage, type Logger } from "../shared/logger.js";
import { classifyDeviceKind, type BluezDeviceSnapshot } from "./devices.js";
import type { BluezDevicePort, EventPort } from "./ports.js";

export interface ReconnectState {
  status: "idle" | "searching" | "done";
  /** Display name of the phone currently being tried. */
  target: string | null;
}

export interface AutoReconnectOptions {
  bluez: Pick<BluezDevicePort, "getDevices" | "connectDevice"> & EventPort;
  /** Address (uppercase) -> epoch ms of the phone's last connection. */
  lastConnected: () => Promise<Record<string, number>>;
  primaryWindowMs?: number;
  retryEveryMs?: number;
  fallbackWindowMs?: number;
  /** Whether auto-reconnect is allowed to run (default true). */
  enabled?: boolean;
  logger?: Logger;
}

const defaultLogger = createLogger("bluetooth:reconnect");

/**
 * One reconnect round once BlueZ is first available: the last phone gets the
 * primary window (retried every `retryEveryMs`), then every other paired + trusted phone gets
 * one attempt plus retries within the fallback window. Ends on the first
 * `device-connected` from BlueZ, whoever caused it, or when the list runs out.
 */
export class AutoReconnect extends EventEmitter {
  private readonly bluez: AutoReconnectOptions["bluez"];
  private readonly lastConnected: AutoReconnectOptions["lastConnected"];
  private readonly primaryWindowMs: number;
  private readonly retryEveryMs: number;
  private readonly fallbackWindowMs: number;
  private readonly logger: Logger;

  private state: ReconnectState = { status: "idle", target: null };
  private candidates: BluezDeviceSnapshot[] = [];
  private index = 0;
  private elapsed = 0;
  private pending = false;
  private warned = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private listening = false;
  private enabled: boolean;
  /** Bumped by every start()/stop(); an async step that sees a change bails out. */
  private generation = 0;

  constructor(options: AutoReconnectOptions) {
    super();
    this.bluez = options.bluez;
    this.lastConnected = options.lastConnected;
    this.primaryWindowMs = options.primaryWindowMs ?? 30_000;
    this.retryEveryMs = options.retryEveryMs ?? 5_000;
    this.fallbackWindowMs = options.fallbackWindowMs ?? 10_000;
    this.enabled = options.enabled ?? true;
    this.logger = options.logger ?? defaultLogger;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.stop();
  }

  getState(): ReconnectState {
    return this.state;
  }

  async start(): Promise<void> {
    this.stop();
    if (!this.enabled) return;
    const generation = this.generation;
    this.pending = false;
    if (!this.listening) {
      this.listening = true;
      this.bluez.on("device-connected", () => {
        if (this.running) this.finish();
      });
    }
    if (this.bluez.getDevices().some((device) => device.connected)) {
      this.set({ status: "done", target: null });
      return;
    }
    const last = await this.lastConnected().catch((error: unknown) => {
      this.logger.warn(`could not read last-connected times: ${errorMessage(error)}`);
      return {} as Record<string, number>;
    });
    if (generation !== this.generation) return;
    if (this.bluez.getDevices().some((device) => device.connected)) {
      this.set({ status: "done", target: null });
      return;
    }
    const rank = (device: BluezDeviceSnapshot): number => last[device.address.toUpperCase()] ?? -1;
    this.candidates = this.bluez
      .getDevices()
      // Paired, trusted *phones* only (design §6.6): never page a headset or a laptop.
      .filter(
        (device) =>
          device.paired && device.trusted && !device.blocked && classifyDeviceKind(device.classOfDevice) === "phone",
      )
      .sort((a, b) => rank(b) - rank(a));
    if (this.candidates.length === 0) {
      this.set({ status: "done", target: null });
      return;
    }
    this.running = true;
    this.index = 0;
    this.elapsed = 0;
    this.warned.clear();
    this.beginPhase();
  }

  stop(): void {
    this.generation += 1;
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.state.status === "searching") this.set({ status: "idle", target: null });
  }

  private windowMs(): number {
    return this.index === 0 ? this.primaryWindowMs : this.fallbackWindowMs;
  }

  private beginPhase(): void {
    const device = this.candidates[this.index];
    this.elapsed = 0;
    this.set({ status: "searching", target: device.alias || device.name || device.address });
    this.attempt(device);
    this.schedule();
  }

  private schedule(): void {
    this.timer = setTimeout(() => this.tick(), this.retryEveryMs);
    this.timer.unref?.();
  }

  private tick(): void {
    if (!this.running) return;
    this.elapsed += this.retryEveryMs;
    if (this.elapsed >= this.windowMs()) {
      this.index += 1;
      if (this.index >= this.candidates.length) {
        this.finish();
        return;
      }
      this.beginPhase();
      return;
    }
    this.attempt(this.candidates[this.index]);
    this.schedule();
  }

  private attempt(device: BluezDeviceSnapshot): void {
    if (this.pending) return;
    this.pending = true;
    const generation = this.generation;
    this.bluez
      .connectDevice(device.path)
      .catch((error: unknown) => {
        if (this.warned.has(device.path)) return;
        this.warned.add(device.path);
        this.logger.warn(`reconnect to ${device.alias || device.address} failed: ${errorMessage(error)}`);
      })
      .finally(() => {
        if (generation === this.generation) this.pending = false;
      });
  }

  private finish(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.set({ status: "done", target: null });
  }

  private set(next: ReconnectState): void {
    if (this.state.status === next.status && this.state.target === next.target) return;
    this.state = next;
    this.emit("state", next);
  }
}
