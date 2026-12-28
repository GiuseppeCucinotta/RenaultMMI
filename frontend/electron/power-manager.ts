import { EventEmitter } from "node:events";
import type { VehicleState } from "@shared/vehicle-types";
import {
  createInitialPowerState,
  deriveVehiclePowerEvents,
  reducePowerLifecycle,
  type BootMode,
  type PowerEvent,
  type PowerLifecycleState,
} from "../src/lib/power/lifecycle";

/** Default auto-standby timeout in production after entering Goodbye (25 s). */
export const DEFAULT_GOODBYE_TIMEOUT_MS = 25_000;

export interface PowerManagerOptions {
  /** Initial boot phase (`"running"` by default). */
  bootMode?: BootMode;
  /**
   * Automatically transition from `"goodbye"` to `"standby"` after this many ms.
   * Disabled when `0` (default) so tests and dev sessions remain predictable.
   */
  goodbyeTimeoutMs?: number;
  /**
   * Optional delay after entering `"standby"` before firing `onDeepStandbyTimeout`.
   * Disabled when `0` (default).
   */
  deepStandbyTimeoutMs?: number;
  /** Called when transitioning into `"standby"` (e.g. blank backlight, suspend services). */
  onEnterStandby?: () => Promise<void> | void;
  /** Called when leaving `"standby"` (e.g. restore backlight, wake services). */
  onExitStandby?: () => Promise<void> | void;
  /** Called on every fresh `"goodbye"` entry (e.g. flush active trip stage). */
  onEnterGoodbye?: () => Promise<void> | void;
  /** Called if the system stays in `"standby"` for `deepStandbyTimeoutMs`. */
  onDeepStandbyTimeout?: () => Promise<void> | void;
  /** Optional error sink for hook failures (defaults to `console.error`). */
  onHookError?: (hookName: string, error: unknown) => void;
}

function normalizeTimeoutMs(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return 0;
  return Math.round(value);
}

/**
 * Authoritative main-process owner of the vehicle power lifecycle state machine.
 *
 * Mirrors `EntertainmentVolumeController`: pure Node (`EventEmitter`, no Electron
 * runtime imports), broadcasts `"state"` on every transition, serializes async
 * hardware/service hooks without letting a hook failure wedge the state machine,
 * and manages Goodbye -> Standby and Deep-Standby timers cleanly.
 */
export class PowerManager extends EventEmitter {
  private state: PowerLifecycleState;
  private readonly goodbyeTimeoutMs: number;
  private readonly deepStandbyTimeoutMs: number;
  private readonly onEnterStandby?: () => Promise<void> | void;
  private readonly onExitStandby?: () => Promise<void> | void;
  private readonly onEnterGoodbye?: () => Promise<void> | void;
  private readonly onDeepStandbyTimeout?: () => Promise<void> | void;
  private readonly onHookError: (hookName: string, error: unknown) => void;

  private goodbyeTimer: ReturnType<typeof setTimeout> | null = null;
  private deepStandbyTimer: ReturnType<typeof setTimeout> | null = null;
  private hookQueue: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(options: PowerManagerOptions = {}) {
    super();
    this.state = createInitialPowerState(options.bootMode ?? "running");
    this.goodbyeTimeoutMs = normalizeTimeoutMs(options.goodbyeTimeoutMs);
    this.deepStandbyTimeoutMs = normalizeTimeoutMs(options.deepStandbyTimeoutMs);
    this.onEnterStandby = options.onEnterStandby;
    this.onExitStandby = options.onExitStandby;
    this.onEnterGoodbye = options.onEnterGoodbye;
    this.onDeepStandbyTimeout = options.onDeepStandbyTimeout;
    this.onHookError =
      options.onHookError ??
      ((hookName, error) => {
        console.error(
          `[power] ${hookName} hook failed:`,
          error instanceof Error ? error.message : error,
        );
      });

    if (this.state.phase === "standby") {
      this.armDeepStandbyTimer();
    }
  }

  getState(): PowerLifecycleState {
    return this.state;
  }

  onStateChanged(listener: (state: PowerLifecycleState) => void): () => void {
    this.on("state", listener);
    return () => {
      this.off("state", listener);
    };
  }

  /**
   * Reduces one {@link PowerEvent}, updates timers, emits `"state"` when changed,
   * and awaits any queued lifecycle hooks triggered by this transition.
   */
  dispatch(event: PowerEvent): Promise<PowerLifecycleState> {
    if (this.disposed) return Promise.resolve(this.state);

    const prev = this.state;
    const next = reducePowerLifecycle(prev, event);
    if (next === prev) {
      return Promise.resolve(this.state);
    }

    this.state = next;
    this.updateTimers(prev, next);
    this.emit("state", next);

    const tasks: Array<{ name: string; fn: () => Promise<void> | void }> = [];
    if (prev.phase === "standby" && next.phase !== "standby" && this.onExitStandby) {
      tasks.push({ name: "onExitStandby", fn: this.onExitStandby });
    }
    if (
      next.phase === "goodbye" &&
      (prev.phase !== "goodbye" || next.sequenceId !== prev.sequenceId) &&
      this.onEnterGoodbye
    ) {
      tasks.push({ name: "onEnterGoodbye", fn: this.onEnterGoodbye });
    }
    if (prev.phase !== "standby" && next.phase === "standby" && this.onEnterStandby) {
      tasks.push({ name: "onEnterStandby", fn: this.onEnterStandby });
    }

    if (tasks.length === 0) {
      return Promise.resolve(next);
    }

    const work = this.enqueueHook(async () => {
      for (const task of tasks) {
        await this.runHook(task.name, task.fn);
      }
    });

    return work.then(() => next);
  }

  /**
   * Derives rising-edge power events from vehicle telemetry (`engineRunning`,
   * `door_fl`, `reverseGear`) and dispatches them in order.
   */
  async observeVehicle(
    previous: VehicleState,
    next: VehicleState,
  ): Promise<PowerLifecycleState> {
    if (this.disposed) return this.state;
    const events = deriveVehiclePowerEvents(previous, next, this.state.phase);
    for (const event of events) {
      await this.dispatch(event);
    }
    return this.state;
  }

  /** Cancels pending timers and detaches listeners. Safe to call repeatedly. */
  dispose(): void {
    this.disposed = true;
    this.clearGoodbyeTimer();
    this.clearDeepStandbyTimer();
    this.removeAllListeners();
  }

  private updateTimers(prev: PowerLifecycleState, next: PowerLifecycleState): void {
    const leftGoodbye = prev.phase === "goodbye" && next.phase !== "goodbye";
    const enteredGoodbye =
      next.phase === "goodbye" &&
      (prev.phase !== "goodbye" || next.sequenceId !== prev.sequenceId);

    if (leftGoodbye || enteredGoodbye) {
      this.clearGoodbyeTimer();
    }
    if (enteredGoodbye) {
      this.armGoodbyeTimer();
    }

    const leftStandby = prev.phase === "standby" && next.phase !== "standby";
    const enteredStandby = prev.phase !== "standby" && next.phase === "standby";

    if (leftStandby) {
      this.clearDeepStandbyTimer();
    }
    if (enteredStandby) {
      this.armDeepStandbyTimer();
    }
  }

  private armGoodbyeTimer(): void {
    if (this.disposed || this.goodbyeTimeoutMs <= 0) return;
    this.clearGoodbyeTimer();
    this.goodbyeTimer = setTimeout(() => {
      this.goodbyeTimer = null;
      if (this.disposed || this.state.phase !== "goodbye") return;
      void this.dispatch({ type: "standby" });
    }, this.goodbyeTimeoutMs);
  }

  private clearGoodbyeTimer(): void {
    if (this.goodbyeTimer !== null) {
      clearTimeout(this.goodbyeTimer);
      this.goodbyeTimer = null;
    }
  }

  private armDeepStandbyTimer(): void {
    if (this.disposed || this.deepStandbyTimeoutMs <= 0) return;
    this.clearDeepStandbyTimer();
    this.deepStandbyTimer = setTimeout(() => {
      this.deepStandbyTimer = null;
      if (this.disposed || this.state.phase !== "standby") return;
      const hook = this.onDeepStandbyTimeout;
      if (!hook) return;
      void this.enqueueHook(() => this.runHook("onDeepStandbyTimeout", hook));
    }, this.deepStandbyTimeoutMs);
  }

  private clearDeepStandbyTimer(): void {
    if (this.deepStandbyTimer !== null) {
      clearTimeout(this.deepStandbyTimer);
      this.deepStandbyTimer = null;
    }
  }

  private enqueueHook(operation: () => Promise<void>): Promise<void> {
    const next = this.hookQueue.then(operation);
    this.hookQueue = next.catch(() => undefined);
    return next;
  }

  private async runHook(name: string, fn: () => Promise<void> | void): Promise<void> {
    try {
      await fn();
    } catch (error) {
      this.onHookError(name, error);
    }
  }
}
