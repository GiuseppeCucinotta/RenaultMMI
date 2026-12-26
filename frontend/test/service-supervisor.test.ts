import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import {
  ServiceSupervisor,
  type ManagedChildProcess,
  type ServiceSpec,
  type SupervisorLogger,
} from "../electron/service-supervisor.js";

const SILENT_LOGGER: SupervisorLogger = {
  log: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for: ${label}`);
    await sleep(10);
  }
}

class FakeChild extends EventEmitter implements ManagedChildProcess {
  readonly pid: number;
  killed = false;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly signals: Array<NodeJS.Signals | number | undefined> = [];
  autoExitOnSigterm = true;
  exitDelayMs = 0;

  constructor(pid: number) {
    super();
    this.pid = pid;
  }

  kill(signal?: NodeJS.Signals | number): boolean {
    this.killed = true;
    this.signals.push(signal);
    if (signal === "SIGKILL" || (this.autoExitOnSigterm && (!signal || signal === "SIGTERM"))) {
      const sig = typeof signal === "string" ? signal : "SIGTERM";
      if (this.exitDelayMs > 0 && signal !== "SIGKILL") {
        setTimeout(() => this.finishExit(null, sig), this.exitDelayMs);
      } else {
        queueMicrotask(() => this.finishExit(null, sig));
      }
    }
    return true;
  }

  finishExit(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.exitCode !== null || this.signalCode !== null) return;
    this.exitCode = code;
    this.signalCode = signal;
    this.stdin.end();
    this.stdout.end();
    this.stderr.end();
    this.emit("exit", code, signal);
  }
}

function makeHarness(
  specs: ServiceSpec[],
  overrides: {
    healthyPorts?: Set<number>;
    autoExitOnSigterm?: boolean;
    exitDelayMs?: number;
    maxConsecutiveCrashes?: number;
    baseBackoffMs?: number;
    maxBackoffMs?: number;
    shutdownGraceMs?: number;
    readyTimeoutMs?: number;
  } = {},
) {
  let nextPid = 1000;
  const spawned: Array<{ name: string; entry: string; child: FakeChild }> = [];
  const healthyPorts = overrides.healthyPorts ?? new Set<number>();

  const supervisor = new ServiceSupervisor(specs, {
    logger: SILENT_LOGGER,
    fileExists: () => true,
    readyPollMs: 10,
    readyTimeoutMs: overrides.readyTimeoutMs ?? 400,
    baseBackoffMs: overrides.baseBackoffMs ?? 20,
    maxBackoffMs: overrides.maxBackoffMs ?? 80,
    stableUptimeMs: 100,
    maxConsecutiveCrashes: overrides.maxConsecutiveCrashes ?? 3,
    shutdownGraceMs: overrides.shutdownGraceMs ?? 80,
    probeHealth: async (port) => healthyPorts.has(port),
    spawn: (_cmd, args) => {
      const entry = String(args[0]);
      const match = specs.find((s) => s.entry === entry);
      const child = new FakeChild(nextPid++);
      child.autoExitOnSigterm = overrides.autoExitOnSigterm ?? true;
      child.exitDelayMs = overrides.exitDelayMs ?? 0;
      spawned.push({ name: match?.name ?? entry, entry, child });
      return child;
    },
  });

  return { supervisor, spawned, healthyPorts };
}

test("boots stage 0 and waits for health before starting stage 1", async () => {
  const specs: ServiceSpec[] = [
    { name: "settings", entry: "/dist/settings/index.js", port: 4400, env: {}, stage: 0, waitForReady: true },
    { name: "trip", entry: "/dist/trip/index.js", port: 4500, env: {}, stage: 1 },
    { name: "jukebox", entry: "/dist/jukebox/index.js", port: 4100, env: {}, stage: 1 },
  ];
  const { supervisor, spawned, healthyPorts } = makeHarness(specs);

  const boot = supervisor.startAll();
  await waitFor(() => spawned.length === 1, "settings spawned");
  assert.deepEqual(
    spawned.map((s) => s.name),
    ["settings"],
    "stage 1 must not start before stage 0 is healthy",
  );

  // Mark settings healthy -> stage 1 starts immediately.
  healthyPorts.add(4400);
  await boot;

  assert.deepEqual(
    spawned.map((s) => s.name),
    ["settings", "trip", "jukebox"],
  );
  assert.equal(supervisor.getSnapshot().settings.status, "ready");
  await supervisor.stopAll();
});

test("serialises concurrent restarts so two processes for one service never overlap", async () => {
  const specs: ServiceSpec[] = [
    { name: "jukebox", entry: "/dist/jukebox/index.js", port: 4100, env: {}, stage: 1 },
  ];
  const { supervisor, spawned, healthyPorts } = makeHarness(specs, { exitDelayMs: 30 });
  healthyPorts.add(4100);

  await supervisor.startAll();
  assert.equal(spawned.length, 1);
  const first = spawned[0].child;

  // Trigger three rapid restarts while the first child takes 30ms to exit.
  await Promise.all([
    supervisor.restart("jukebox"),
    supervisor.restart("jukebox"),
    supervisor.restart("jukebox"),
  ]);

  assert.notEqual(first.signalCode, null, "old process exited before replacement started");
  // First spawn + 1 restart + 1 coalesced follow-up restart = 3 total (never concurrent).
  assert.equal(spawned.length, 3);
  assert.notEqual(spawned[1].child.signalCode, null, "intermediate child exited cleanly");
  assert.equal(spawned[2].child.exitCode, null, "final child is alive");

  await supervisor.stopAll();
});

test("restarts unexpectedly crashed services with backoff and opens circuit breaker", async () => {
  const specs: ServiceSpec[] = [
    { name: "bluetooth", entry: "/dist/bluetooth/index.js", port: 4200, env: {}, stage: 1 },
  ];
  const { supervisor, spawned } = makeHarness(specs, {
    maxConsecutiveCrashes: 2,
    baseBackoffMs: 15,
    maxBackoffMs: 40,
  });

  await supervisor.startAll();
  assert.equal(spawned.length, 1);

  // Crash #1 -> restarts after backoff
  spawned[0].child.finishExit(1, null);
  await waitFor(() => spawned.length === 2, "first crash respawn");

  // Crash #2 -> restarts after backoff
  spawned[1].child.finishExit(1, null);
  await waitFor(() => spawned.length === 3, "second crash respawn");

  // Crash #3 (> maxConsecutiveCrashes=2) -> circuit breaker opens, stops respawning
  spawned[2].child.finishExit(1, null);
  await waitFor(() => supervisor.getSnapshot().bluetooth.status === "failed", "circuit breaker open");
  await sleep(80);
  assert.equal(spawned.length, 3, "no further automatic restarts after circuit breaker");

  // Explicit restart (e.g. dev rebuild) clears the circuit breaker.
  await supervisor.restart("bluetooth");
  assert.equal(spawned.length, 4);
  assert.equal(supervisor.getSnapshot().bluetooth.crashCount, 0);
  await supervisor.stopAll();
});

test("stopAll shuts down stages in reverse order and escalates SIGTERM to SIGKILL", async () => {
  const specs: ServiceSpec[] = [
    { name: "settings", entry: "/dist/settings/index.js", port: 4400, env: {}, stage: 0, waitForReady: true },
    { name: "trip", entry: "/dist/trip/index.js", port: 4500, env: {}, stage: 1 },
  ];
  const { supervisor, spawned, healthyPorts } = makeHarness(specs, {
    autoExitOnSigterm: false,
    shutdownGraceMs: 40,
  });
  healthyPorts.add(4400);

  await supervisor.startAll();
  const settingsChild = spawned.find((s) => s.name === "settings")!.child;
  const tripChild = spawned.find((s) => s.name === "trip")!.child;

  const exitOrder: string[] = [];
  settingsChild.once("exit", () => exitOrder.push("settings"));
  tripChild.once("exit", () => exitOrder.push("trip"));

  await supervisor.stopAll();

  assert.deepEqual(exitOrder, ["trip", "settings"], "stage 1 shuts down before stage 0");
  assert.deepEqual(tripChild.signals, ["SIGTERM", "SIGKILL"]);
  assert.deepEqual(settingsChild.signals, ["SIGTERM", "SIGKILL"]);
  assert.equal(supervisor.getSnapshot().trip.status, "stopped");
  assert.equal(supervisor.getSnapshot().settings.status, "stopped");
});
