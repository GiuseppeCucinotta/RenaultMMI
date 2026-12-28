import { defineConfig, mergeConfig } from "vite";
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { createRequire } from "node:module";
import electron from "vite-plugin-electron";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const ROOT = process.cwd();
const esmodule = true;

const require = createRequire(path.join(ROOT, "package.json"));
// vite-plugin-electron does not declare `electron` as a dependency or a peer:
// it resolves the binary from its own location with a bare require, which no
// package manager can wire up (pnpm's isolated node_modules makes it impossible
// by construction). Resolve the package from this workspace directly.
const ELECTRON_BINARY = require("electron") as string;

interface ElectronOnstartArgs {
  reload: () => void;
  startup: (
    argv?: string[],
    options?: import("node:child_process").SpawnOptions,
    customElectronPkg?: string,
  ) => Promise<void>;
}

const ELECTRON_SHUTDOWN_TIMEOUT_MS = 6_000;

let electronChild: ChildProcess | null = null;
let electronLaunched = false;
let restartInFlight: Promise<void> | null = null;
let pendingRestart = false;
let shuttingDownVite = false;
let hooksInstalled = false;

function waitForElectronExit(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(forceKill);
      child.off("exit", done);
      child.off("error", done);
      resolve();
    };
    const forceKill = setTimeout(() => {
      if (settled || child.exitCode !== null || child.signalCode !== null) return;
      try {
        child.kill("SIGKILL");
      } catch {
        // already dead
      }
      done();
    }, ELECTRON_SHUTDOWN_TIMEOUT_MS);
    forceKill.unref();

    child.once("exit", done);
    child.once("error", done);
    try {
      child.kill("SIGTERM");
    } catch {
      done();
    }
  });
}

function installShutdownHooks(): void {
  if (hooksInstalled) return;
  hooksInstalled = true;

  const stopAndExit = async (code: number): Promise<void> => {
    if (shuttingDownVite) return;
    shuttingDownVite = true;
    const child = electronChild;
    electronChild = null;
    if (child) {
      child.removeAllListeners("exit");
      await waitForElectronExit(child);
    }
    process.exit(code);
  };

  process.once("SIGTERM", () => void stopAndExit(0));
  process.once("SIGINT", () => void stopAndExit(0));
  process.once("exit", () => {
    if (electronChild && electronChild.exitCode === null && electronChild.signalCode === null) {
      try {
        electronChild.kill("SIGTERM");
      } catch {
        // ignore
      }
    }
  });
}

/**
 * Spawns (or cleanly restarts) Electron.
 *
 * Unlike `vite-plugin-electron`'s built-in `startup()` — which sends SIGTERM
 * via `treeKillSync` without waiting for exit — this awaits the previous
 * Electron process's `exit` event so `before-quit` can stop all 5 local
 * services and free every loopback port before the replacement boots.
 */
function launchOrRestartElectron(): Promise<void> {
  if (shuttingDownVite) return Promise.resolve();
  installShutdownHooks();

  if (restartInFlight) {
    pendingRestart = true;
    return restartInFlight;
  }

  const run = (async () => {
    do {
      pendingRestart = false;
      if (shuttingDownVite) return;

      const previous = electronChild;
      electronChild = null;
      if (previous) {
        previous.removeAllListeners("exit");
        console.log("[dev] main process changed — waiting for Electron to shut down services");
        await waitForElectronExit(previous);
      }

      if (shuttingDownVite) return;

      electronLaunched = true;
      const child = spawn(ELECTRON_BINARY, [".", "--no-sandbox"], {
        stdio: "inherit",
      });
      electronChild = child;
      (process as unknown as { electronApp?: ChildProcess }).electronApp = child;

      child.once("exit", (code) => {
        if (electronChild !== child) return;
        electronChild = null;
        if (!shuttingDownVite) {
          process.exit(code ?? 0);
        }
      });
    } while (pendingRestart && !shuttingDownVite);
  })().finally(() => {
    restartInFlight = null;
  });

  restartInFlight = run;
  return run;
}

const SHARED_ALIAS = {
  "@": path.resolve(ROOT, "./src"),
  "@shared": path.resolve(ROOT, "../services/shared"),
  "@services": path.resolve(ROOT, "../services"),
};

function buildMainProcesses() {
  // Preload entry, mirroring the `electronSimple` helper config so it keeps
  // producing `dist-electron/preload.mjs` with sandbox-compatible CJS output.
  const preload = {
    onstart(args: ElectronOnstartArgs): void {
      if (!electronLaunched) {
        void launchOrRestartElectron();
        return;
      }
      if (electronChild) {
        args.reload();
      }
    },
    vite: mergeConfig(
      {
        resolve: { alias: SHARED_ALIAS },
        build: {
          rollupOptions: {
            input: path.join(ROOT, "electron/preload.ts"),
            output: {
              format: "cjs",
              inlineDynamicImports: true,
              entryFileNames: `[name].${esmodule ? "mjs" : "js"}`,
              chunkFileNames: `[name].${esmodule ? "mjs" : "js"}`,
              assetFileNames: "[name].[ext]",
            },
          },
        },
      },
      {},
    ),
  };

  const main = {
    entry: "electron/main.ts",
    vite: {
      resolve: { alias: SHARED_ALIAS },
    },
    onstart(): void {
      void launchOrRestartElectron();
    },
  };

  return electron([main, preload]);
}

export default defineConfig({
  resolve: {
    alias: SHARED_ALIAS,
  },
  plugins: [
    react(),
    tailwindcss(),
    buildMainProcesses(),
  ],
});
