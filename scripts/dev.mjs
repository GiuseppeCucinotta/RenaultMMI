/**
 * Root development orchestrator (`pnpm dev`).
 *
 * Replaces the old `services build && concurrently "services watch" "frontend dev"`
 * chain, which built every service twice and raced the watcher's initial build
 * against Electron booting and attaching `fs.watch`.
 *
 * Flow:
 *  1. Start `services/scripts/build.mjs --watch` (builds all 5 bundles once in
 *     parallel and stays watching without wiping output dirs).
 *  2. Wait for the `{ type: "services-ready" }` IPC signal so every bundle is
 *     settled on disk before Electron launches.
 *  3. Launch `pnpm --filter modus-infotainment dev` (Vite + Electron).
 *  4. On Ctrl+C / SIGTERM, shut down the app first (waiting for Electron to
 *     stop every service child and release all loopback ports), then close the
 *     services watcher cleanly.
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SERVICES_BUILD = path.join(REPO_ROOT, "services", "scripts", "build.mjs");

const COLOR_RESET = "\x1b[0m";
const COLOR_BLUE = "\x1b[34m";
const COLOR_GREEN = "\x1b[32m";

function pipeLines(stream, label, color, target) {
  if (!stream) return;
  let buffer = "";
  const prefix = `${color}[${label}]${COLOR_RESET} `;
  stream.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    let nl = buffer.indexOf("\n");
    while (nl !== -1) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      target.write(`${prefix}${line}\n`);
      nl = buffer.indexOf("\n");
    }
  });
  stream.on("end", () => {
    if (buffer.length > 0) {
      target.write(`${prefix}${buffer}\n`);
      buffer = "";
    }
  });
}

function waitForExit(child, timeoutMs = 7000) {
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.off("exit", finish);
      resolve();
    };
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // already dead
      }
      finish();
    }, timeoutMs);
    timer.unref();
    child.once("exit", finish);
  });
}

let appChild = null;
let shuttingDown = false;

const servicesChild = spawn(process.execPath, [SERVICES_BUILD, "--watch"], {
  cwd: REPO_ROOT,
  stdio: ["ignore", "pipe", "pipe", "ipc"],
  env: { ...process.env, FORCE_COLOR: "1" },
});
pipeLines(servicesChild.stdout, "services", COLOR_BLUE, process.stdout);
pipeLines(servicesChild.stderr, "services", COLOR_BLUE, process.stderr);

async function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;

  // Shut down Vite + Electron first so Electron's before-quit cleanly stops
  // all service children and releases every port before we exit.
  if (appChild && appChild.exitCode === null && appChild.signalCode === null) {
    try {
      appChild.kill("SIGTERM");
    } catch {
      // ignore
    }
    await waitForExit(appChild, 7000);
  }

  if (servicesChild.exitCode === null && servicesChild.signalCode === null) {
    try {
      servicesChild.kill("SIGTERM");
    } catch {
      // ignore
    }
    await waitForExit(servicesChild, 3000);
  }

  process.exit(exitCode);
}

process.once("SIGINT", () => void shutdown(0));
process.once("SIGTERM", () => void shutdown(0));

const servicesReady = new Promise((resolve, reject) => {
  servicesChild.on("message", (msg) => {
    if (msg && typeof msg === "object" && msg.type === "services-ready") {
      resolve();
    }
  });
  servicesChild.once("exit", (code, signal) => {
    if (!shuttingDown) {
      reject(new Error(`services watcher exited before ready (code=${code}, signal=${signal})`));
    }
  });
});

try {
  await servicesReady;
} catch (error) {
  console.error(`[dev] ${error instanceof Error ? error.message : String(error)}`);
  await shutdown(1);
}

if (!shuttingDown) {
  const pnpmCmd = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
  appChild = spawn(pnpmCmd, ["--filter", "modus-infotainment", "dev"], {
    cwd: REPO_ROOT,
    stdio: ["inherit", "pipe", "pipe"],
    env: { ...process.env, FORCE_COLOR: "1" },
  });
  pipeLines(appChild.stdout, "app", COLOR_GREEN, process.stdout);
  pipeLines(appChild.stderr, "app", COLOR_GREEN, process.stderr);

  appChild.once("exit", (code) => {
    if (!shuttingDown) void shutdown(code ?? 0);
  });

  servicesChild.once("exit", (code) => {
    if (!shuttingDown) {
      console.error(`[dev] services watcher exited unexpectedly (code=${code})`);
      void shutdown(code ?? 1);
    }
  });
}
