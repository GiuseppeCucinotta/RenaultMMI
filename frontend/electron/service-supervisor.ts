import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { existsSync } from "node:fs";
import type { Readable, Writable } from "node:stream";

export type ServiceStatus =
  | "stopped"
  | "starting"
  | "ready"
  | "restarting"
  | "backoff"
  | "stopping"
  | "failed";

export interface ServiceSpec {
  readonly name: string;
  readonly entry: string;
  readonly port: number;
  readonly env: Record<string, string | undefined>;
  /** Lower stages boot first (and shut down last). */
  readonly stage: number;
  /** When true, later stages wait until `/api/health` answers (up to `readyTimeoutMs`). */
  readonly waitForReady?: boolean;
}

export interface ServiceSnapshot {
  readonly name: string;
  readonly port: number;
  readonly stage: number;
  readonly status: ServiceStatus;
  readonly pid: number | null;
  readonly crashCount: number;
  readonly startedAt: number | null;
  readonly readyAt: number | null;
}

/** Narrow child-process contract so unit tests can inject fake processes. */
export interface ManagedChildProcess {
  readonly pid?: number | undefined;
  readonly killed: boolean;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  readonly stdin: Writable | null;
  readonly stdout: Readable | null;
  readonly stderr: Readable | null;
  kill(signal?: NodeJS.Signals | number): boolean;
  once(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
  once(event: "error", listener: (error: Error) => void): this;
  off(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
  off(event: "error", listener: (error: Error) => void): this;
}

export type SpawnServiceFn = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
) => ManagedChildProcess;

export type HealthProbeFn = (port: number) => Promise<boolean>;

export interface SupervisorLogger {
  log(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

export interface ServiceSupervisorOptions {
  /** Executable used to run service bundles. Defaults to `process.execPath`. */
  readonly execPath?: string;
  readonly baseEnv?: NodeJS.ProcessEnv;
  readonly spawn?: SpawnServiceFn;
  readonly fileExists?: (entry: string) => boolean;
  readonly probeHealth?: HealthProbeFn;
  readonly now?: () => number;
  readonly logger?: SupervisorLogger;
  /** Forward child stdout lines prefixed with `[svc:<name>]` (useful in dev). */
  readonly forwardStdout?: boolean;
  /** Forward child stderr lines prefixed with `[svc:<name>]`. Defaults to true. */
  readonly forwardStderr?: boolean;
  readonly readyPollMs?: number;
  readonly readyTimeoutMs?: number;
  readonly baseBackoffMs?: number;
  readonly maxBackoffMs?: number;
  readonly stableUptimeMs?: number;
  readonly maxConsecutiveCrashes?: number;
  readonly shutdownGraceMs?: number;
  readonly missingBundleRetryMs?: number;
  readonly missingBundleTimeoutMs?: number;
}

interface ManagedService {
  readonly spec: ServiceSpec;
  status: ServiceStatus;
  child: ManagedChildProcess | null;
  generation: number;
  startedAt: number | null;
  readyAt: number | null;
  crashCount: number;
  backoffTimer: NodeJS.Timeout | null;
  restartInFlight: Promise<void> | null;
  pendingRestart: boolean;
  stderrTail: string;
}

const DEFAULT_READY_POLL_MS = 150;
const DEFAULT_READY_TIMEOUT_MS = 8_000;
const DEFAULT_BASE_BACKOFF_MS = 500;
const DEFAULT_MAX_BACKOFF_MS = 15_000;
const DEFAULT_STABLE_UPTIME_MS = 30_000;
const DEFAULT_MAX_CONSECUTIVE_CRASHES = 8;
const DEFAULT_SHUTDOWN_GRACE_MS = 3_500;
const DEFAULT_MISSING_BUNDLE_RETRY_MS = 500;
const DEFAULT_MISSING_BUNDLE_TIMEOUT_MS = 30_000;
const HEALTH_REQUEST_TIMEOUT_MS = 800;

async function defaultProbeHealth(port: number): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HEALTH_REQUEST_TIMEOUT_MS);
  timer.unref();
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: controller.signal,
    });
    if (!response.ok) return false;
    await response.arrayBuffer().catch(() => undefined);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function defaultSpawn(
  command: string,
  args: readonly string[],
  options: SpawnOptions,
): ManagedChildProcess {
  return nodeSpawn(command, [...args], options) as unknown as ChildProcess;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref();
  });
}

function attachLinePrefixer(
  stream: Readable | null,
  prefix: string,
  write: (line: string) => void,
  onChunk?: (text: string) => void,
): void {
  if (!stream) return;
  let buffer = "";
  stream.on("data", (chunk: Buffer | string) => {
    const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
    onChunk?.(text);
    buffer += text;
    let newlineIndex = buffer.indexOf("\n");
    while (newlineIndex !== -1) {
      const line = buffer.slice(0, newlineIndex).replace(/\r$/, "");
      buffer = buffer.slice(newlineIndex + 1);
      if (line.trim().length > 0) write(`${prefix} ${line}`);
      newlineIndex = buffer.indexOf("\n");
    }
  });
  stream.on("end", () => {
    const tail = buffer.trim();
    if (tail.length > 0) write(`${prefix} ${tail}`);
    buffer = "";
  });
}

function isProcessExited(child: ManagedChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

/**
 * Owns the full lifecycle of the local Node service processes for both dev and
 * production:
 *  - ordered staged boot (waiting on `/api/health` for foundational services),
 *  - per-service generation tokens + serialised restarts (preventing duplicate
 *    processes and port races during dev rebuilds),
 *  - exponential-backoff crash supervision with a circuit breaker, and
 *  - deterministic reverse-stage shutdown that waits for every child to release
 *    its port before Electron exits.
 */
export class ServiceSupervisor {
  private readonly services = new Map<string, ManagedService>();
  private readonly execPath: string;
  private readonly baseEnv: NodeJS.ProcessEnv;
  private readonly spawnFn: SpawnServiceFn;
  private readonly fileExists: (entry: string) => boolean;
  private readonly probeHealth: HealthProbeFn;
  private readonly now: () => number;
  private readonly logger: SupervisorLogger;
  private readonly forwardStdout: boolean;
  private readonly forwardStderr: boolean;
  private readonly readyPollMs: number;
  private readonly readyTimeoutMs: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly stableUptimeMs: number;
  private readonly maxConsecutiveCrashes: number;
  private readonly shutdownGraceMs: number;
  private readonly missingBundleRetryMs: number;
  private readonly missingBundleTimeoutMs: number;

  private shuttingDown = false;
  private stopAllPromise: Promise<void> | null = null;

  constructor(specs: readonly ServiceSpec[], options: ServiceSupervisorOptions = {}) {
    this.execPath = options.execPath ?? process.execPath;
    this.baseEnv = options.baseEnv ?? process.env;
    this.spawnFn = options.spawn ?? defaultSpawn;
    this.fileExists = options.fileExists ?? existsSync;
    this.probeHealth = options.probeHealth ?? defaultProbeHealth;
    this.now = options.now ?? Date.now;
    this.logger = options.logger ?? console;
    this.forwardStdout = options.forwardStdout ?? false;
    this.forwardStderr = options.forwardStderr ?? true;
    this.readyPollMs = options.readyPollMs ?? DEFAULT_READY_POLL_MS;
    this.readyTimeoutMs = options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS;
    this.baseBackoffMs = options.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS;
    this.maxBackoffMs = options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
    this.stableUptimeMs = options.stableUptimeMs ?? DEFAULT_STABLE_UPTIME_MS;
    this.maxConsecutiveCrashes = options.maxConsecutiveCrashes ?? DEFAULT_MAX_CONSECUTIVE_CRASHES;
    this.shutdownGraceMs = options.shutdownGraceMs ?? DEFAULT_SHUTDOWN_GRACE_MS;
    this.missingBundleRetryMs = options.missingBundleRetryMs ?? DEFAULT_MISSING_BUNDLE_RETRY_MS;
    this.missingBundleTimeoutMs =
      options.missingBundleTimeoutMs ?? DEFAULT_MISSING_BUNDLE_TIMEOUT_MS;

    for (const spec of specs) {
      if (this.services.has(spec.name)) {
        throw new Error(`duplicate service spec "${spec.name}"`);
      }
      this.services.set(spec.name, {
        spec,
        status: "stopped",
        child: null,
        generation: 0,
        startedAt: null,
        readyAt: null,
        crashCount: 0,
        backoffTimer: null,
        restartInFlight: null,
        pendingRestart: false,
        stderrTail: "",
      });
    }
  }

  getSnapshot(): Record<string, ServiceSnapshot> {
    const out: Record<string, ServiceSnapshot> = {};
    for (const [name, managed] of this.services) {
      out[name] = {
        name,
        port: managed.spec.port,
        stage: managed.spec.stage,
        status: managed.status,
        pid: managed.child?.pid ?? null,
        crashCount: managed.crashCount,
        startedAt: managed.startedAt,
        readyAt: managed.readyAt,
      };
    }
    return out;
  }

  /**
   * Boots every service stage-by-stage (ascending `stage`). Services in a stage
   * with `waitForReady: true` are awaited on `/api/health` (bounded by
   * `readyTimeoutMs`) before the next stage starts.
   */
  async startAll(): Promise<void> {
    if (this.shuttingDown) return;

    const stages = [...new Set([...this.services.values()].map((s) => s.spec.stage))].sort(
      (a, b) => a - b,
    );

    for (const stage of stages) {
      if (this.shuttingDown) return;
      const members = [...this.services.values()].filter((s) => s.spec.stage === stage);
      for (const managed of members) {
        this.ensureStarted(managed);
      }
      const gated = members.filter((s) => s.spec.waitForReady);
      if (gated.length > 0) {
        await Promise.all(
          gated.map(async (managed) => {
            const ok = await this.waitForReady(managed.spec.name, this.readyTimeoutMs);
            if (!ok && !this.shuttingDown) {
              this.logger.warn(
                `[supervisor] ${managed.spec.name} did not report healthy within ${this.readyTimeoutMs}ms — continuing startup`,
              );
            }
          }),
        );
      }
    }
  }

  /** Ensures a single service is started (recovering from `stopped`, `backoff`, or `failed`). */
  start(name: string): void {
    if (this.shuttingDown) return;
    const managed = this.services.get(name);
    if (!managed) return;
    this.ensureStarted(managed);
  }

  /**
   * Restarts one service cleanly: waits for the previous process to exit before
   * spawning its replacement. Concurrent restart requests coalesce into at most
   * one follow-up restart, so two instances of the same service can never run
   * at once.
   */
  restart(name: string): Promise<void> {
    if (this.shuttingDown) return Promise.resolve();
    const managed = this.services.get(name);
    if (!managed) return Promise.resolve();

    if (managed.restartInFlight) {
      managed.pendingRestart = true;
      return managed.restartInFlight;
    }

    const run = (async () => {
      do {
        managed.pendingRestart = false;
        if (this.shuttingDown) return;
        this.logger.log(`[supervisor] restarting ${name}`);
        this.clearBackoffTimer(managed);
        managed.generation += 1;
        managed.status = "restarting";
        managed.readyAt = null;

        const existing = managed.child;
        managed.child = null;
        if (existing) {
          await this.terminateAndWait(name, existing);
        }

        if (this.shuttingDown) {
          managed.status = "stopped";
          return;
        }

        managed.crashCount = 0;
        this.launch(managed);
      } while (managed.pendingRestart && !this.shuttingDown);
    })().finally(() => {
      managed.restartInFlight = null;
    });

    managed.restartInFlight = run;
    return run;
  }

  /** Polls `/api/health` for `name` until healthy or `timeoutMs` elapses. */
  async waitForReady(name: string, timeoutMs = this.readyTimeoutMs): Promise<boolean> {
    const managed = this.services.get(name);
    if (!managed) return false;
    const currentStatus = (): ServiceStatus => managed.status;
    if (currentStatus() === "ready") return true;

    const deadline = this.now() + timeoutMs;
    while (!this.shuttingDown && this.now() < deadline) {
      const status = currentStatus();
      if (status === "ready") return true;
      if (status === "failed" || status === "stopped") return false;
      if (managed.child && !isProcessExited(managed.child)) {
        const ok = await this.probeHealth(managed.spec.port);
        if (ok) {
          if (currentStatus() === "starting") {
            managed.status = "ready";
            managed.readyAt = this.now();
          }
          return true;
        }
      }
      await sleep(this.readyPollMs);
    }
    return currentStatus() === "ready";
  }

  /**
   * Stops every managed service in reverse stage order, waiting for every child
   * process to exit (escalating `SIGTERM` -> `SIGKILL` after `shutdownGraceMs`).
   * Idempotent: concurrent callers share the same shutdown promise.
   */
  stopAll(): Promise<void> {
    if (this.stopAllPromise) return this.stopAllPromise;
    this.shuttingDown = true;

    this.stopAllPromise = (async () => {
      const stages = [...new Set([...this.services.values()].map((s) => s.spec.stage))].sort(
        (a, b) => b - a,
      );

      for (const stage of stages) {
        const members = [...this.services.values()].filter((s) => s.spec.stage === stage);
        await Promise.all(
          members.map(async (managed) => {
            this.clearBackoffTimer(managed);
            managed.pendingRestart = false;
            managed.generation += 1;
            managed.status = "stopping";
            const child = managed.child;
            managed.child = null;
            if (child) {
              await this.terminateAndWait(managed.spec.name, child);
            }
            managed.status = "stopped";
            managed.readyAt = null;
            managed.startedAt = null;
          }),
        );
      }
    })();

    return this.stopAllPromise;
  }

  /* -------------------------------- internals ------------------------------- */

  private ensureStarted(managed: ManagedService): void {
    if (this.shuttingDown) return;
    if (managed.restartInFlight) return;
    if (
      (managed.status === "starting" || managed.status === "ready") &&
      managed.child &&
      !isProcessExited(managed.child)
    ) {
      return;
    }
    this.clearBackoffTimer(managed);
    managed.crashCount = 0;
    managed.generation += 1;
    this.launch(managed);
  }

  private launch(managed: ManagedService, missingWaitUntil?: number): void {
    if (this.shuttingDown) return;
    const { spec } = managed;
    const gen = managed.generation;

    if (!this.fileExists(spec.entry)) {
      const deadline = missingWaitUntil ?? this.now() + this.missingBundleTimeoutMs;
      if (this.now() >= deadline) {
        this.logger.error(`[supervisor] ${spec.name}: bundle ${spec.entry} never appeared`);
        managed.status = "failed";
        return;
      }
      managed.status = "starting";
      managed.backoffTimer = setTimeout(() => {
        managed.backoffTimer = null;
        if (this.shuttingDown || managed.generation !== gen) return;
        this.launch(managed, deadline);
      }, this.missingBundleRetryMs);
      managed.backoffTimer.unref();
      return;
    }

    const childEnv: NodeJS.ProcessEnv = {
      ...this.baseEnv,
      ...spec.env,
      ELECTRON_RUN_AS_NODE: "1",
      SERVICE_PARENT_WATCH: "1",
    };

    managed.status = "starting";
    managed.startedAt = this.now();
    managed.readyAt = null;
    managed.stderrTail = "";

    let child: ManagedChildProcess;
    try {
      child = this.spawnFn(this.execPath, [spec.entry], {
        env: childEnv,
        stdio: ["pipe", this.forwardStdout ? "pipe" : "ignore", "pipe"],
      });
    } catch (error) {
      this.logger.error(
        `[supervisor] ${spec.name}: spawn threw:`,
        error instanceof Error ? error.message : error,
      );
      this.handleUnexpectedExit(managed, gen, null, null);
      return;
    }

    managed.child = child;
    const prefix = `[svc:${spec.name}]`;

    if (this.forwardStdout) {
      attachLinePrefixer(child.stdout, prefix, (line) => this.logger.log(line));
    }
    attachLinePrefixer(
      child.stderr,
      prefix,
      (line) => {
        if (this.forwardStderr) this.logger.error(line);
      },
      (chunk) => {
        managed.stderrTail = (managed.stderrTail + chunk).slice(-2000);
      },
    );

    child.once("error", (error) => {
      if (this.shuttingDown || managed.generation !== gen) return;
      this.logger.error(`[supervisor] ${spec.name}: process error:`, error.message);
      if (managed.child === child) managed.child = null;
      this.handleUnexpectedExit(managed, gen, null, null);
    });

    child.once("exit", (code, signal) => {
      if (this.shuttingDown || managed.generation !== gen) return;
      if (managed.child === child) managed.child = null;
      this.handleUnexpectedExit(managed, gen, code, signal);
    });

    void this.monitorStartupReadiness(managed, gen);
  }

  private async monitorStartupReadiness(managed: ManagedService, gen: number): Promise<void> {
    const deadline = this.now() + this.readyTimeoutMs;
    while (!this.shuttingDown && managed.generation === gen && this.now() < deadline) {
      if (!managed.child || isProcessExited(managed.child)) return;
      const ok = await this.probeHealth(managed.spec.port);
      if (this.shuttingDown || managed.generation !== gen) return;
      if (ok) {
        managed.status = "ready";
        managed.readyAt = this.now();
        return;
      }
      await sleep(this.readyPollMs);
    }
  }

  private handleUnexpectedExit(
    managed: ManagedService,
    gen: number,
    code: number | null,
    signal: NodeJS.Signals | null,
  ): void {
    if (this.shuttingDown || managed.generation !== gen) return;

    const stableForMs = managed.readyAt !== null ? this.now() - managed.readyAt : 0;
    if (managed.readyAt !== null && stableForMs >= this.stableUptimeMs) {
      managed.crashCount = 0;
    }

    managed.readyAt = null;
    managed.crashCount += 1;

    const reason = signal ? `signal ${signal}` : `code ${code ?? "unknown"}`;
    const tail = managed.stderrTail.trim();
    this.logger.error(
      `[supervisor] ${managed.spec.name} exited unexpectedly (${reason}, crash #${managed.crashCount})` +
        (tail && !this.forwardStderr ? `\n${tail}` : ""),
    );

    if (managed.crashCount > this.maxConsecutiveCrashes) {
      managed.status = "failed";
      this.logger.error(
        `[supervisor] ${managed.spec.name} exceeded ${this.maxConsecutiveCrashes} consecutive crashes — circuit breaker open`,
      );
      return;
    }

    const delayMs = Math.min(
      this.maxBackoffMs,
      Math.round(this.baseBackoffMs * Math.pow(2, managed.crashCount - 1)),
    );
    managed.status = "backoff";
    this.logger.warn(`[supervisor] restarting ${managed.spec.name} in ${delayMs}ms`);

    managed.backoffTimer = setTimeout(() => {
      managed.backoffTimer = null;
      if (this.shuttingDown || managed.generation !== gen) return;
      this.launch(managed);
    }, delayMs);
    managed.backoffTimer.unref();
  }

  private terminateAndWait(name: string, child: ManagedChildProcess): Promise<void> {
    if (isProcessExited(child)) return Promise.resolve();

    return new Promise<void>((resolve) => {
      let finished = false;
      const done = (): void => {
        if (finished) return;
        finished = true;
        clearTimeout(killTimer);
        clearTimeout(giveUpTimer);
        child.off("exit", done);
        child.off("error", done);
        resolve();
      };

      const killTimer = setTimeout(() => {
        if (finished || isProcessExited(child)) return;
        this.logger.warn(`[supervisor] ${name} did not exit after SIGTERM — sending SIGKILL`);
        try {
          child.kill("SIGKILL");
        } catch {
          done();
        }
      }, this.shutdownGraceMs);

      // Safety cap so a zombie process can never block shutdown forever.
      const giveUpTimer = setTimeout(done, this.shutdownGraceMs + 1_500);

      child.once("exit", done);
      child.once("error", done);

      try {
        child.stdin?.end();
      } catch {
        // stdin already closed
      }
      try {
        if (!child.killed) child.kill("SIGTERM");
      } catch {
        done();
      }
    });
  }

  private clearBackoffTimer(managed: ManagedService): void {
    if (managed.backoffTimer) {
      clearTimeout(managed.backoffTimer);
      managed.backoffTimer = null;
    }
  }
}
