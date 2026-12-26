/**
 * Builds the service bundles into `services/dist/<name>/index.js`.
 *
 * Uses vite-plugin-electron's programmatic `build()` so the services get the
 * exact same Node bundling rules as the Electron main process (node builtins
 * external, package dependencies bundled) without launching anything.
 *
 * `node scripts/build.mjs --watch` builds all bundles in parallel once, signals
 * readiness (`[services] ready` + IPC `{ type: "services-ready" }`), and keeps
 * watching without deleting output directories under Linux `inotify`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite-plugin-electron";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// vite-plugin-electron decides ESM vs CJS from the cwd package.json.
process.chdir(root);

const watch = process.argv.includes("--watch");

// dbus-next requires the optional, uninstalled `x11` package from a code path it
// expects to be null; without the alias the bundler hoists it to a top-level
// import and the bluetooth service dies at load. See scripts/x11-stub.mjs.
const X11_STUB = path.join(root, "scripts", "x11-stub.mjs");

// dbus-next also requires the optional native `usocket` package inside a
// try/catch for unix:path= sockets, expecting to fall back to
// net.createConnection. Bundling `usocket` pulls in `bindings`, whose
// Error.prepareStackTrace references `__filename` and aborts ESM with code 7.
const USOCKET_STUB = path.join(root, "scripts", "usocket-stub.mjs");

const services = [
  { name: "jukebox", entry: "jukebox-service/index.ts" },
  { name: "bluetooth", entry: "bluetooth-service/index.ts" },
  { name: "settings", entry: "settings-service/index.ts" },
  { name: "trip", entry: "trip-service/index.ts" },
  { name: "vehicle", entry: "vehicle-service/index.ts" },
];

const distRoot = path.join(root, "dist");
mkdirSync(distRoot, { recursive: true });

// The bundles are ESM. The packaged app copies `dist/` to `resources/services`,
// outside any workspace, so the module marker has to travel with them or Node
// parses `index.js` as CommonJS.
writeFileSync(
  path.join(distRoot, "package.json"),
  `${JSON.stringify({ type: "module" }, null, 2)}\n`,
);

const watchers = [];

async function buildService({ name, entry }) {
  const outDir = path.join(distRoot, name);
  mkdirSync(outDir, { recursive: true });

  const result = await build({
    entry: { index: path.join(root, entry) },
    vite: {
      logLevel: "warn",
      resolve: {
        alias: {
          x11: X11_STUB,
          usocket: USOCKET_STUB,
          "@shared": path.join(root, "shared"),
        },
      },
      build: {
        outDir,
        // Never wipe directories during watch mode: deleting and recreating
        // `services/dist/<name>` breaks Linux inotify watchers in Electron.
        emptyOutDir: !watch,
        minify: false,
        watch: watch ? {} : null,
        // Node 22 does not include `node:sqlite` in `module.builtinModules` even
        // though the builtin exists at runtime, so keep it external explicitly.
        rollupOptions: {
          external: ["node:sqlite"],
        },
      },
    },
  });

  if (watch && result && typeof result.on === "function") {
    watchers.push(result);
    await new Promise((resolve, reject) => {
      let settled = false;
      result.on("event", (event) => {
        if (event.code === "ERROR") {
          console.error(`[services] ${name}: build failed`, event.error);
          if (!settled) {
            settled = true;
            reject(event.error);
          }
        } else if (event.code === "BUNDLE_END") {
          if (!settled) {
            settled = true;
            console.log(`[services] ${name}: built`);
            resolve();
          } else {
            console.log(`[services] ${name}: rebuilt`);
          }
        }
      });
    });
  } else {
    console.log(`[services] ${name}: built`);
  }
}

await Promise.all(services.map((svc) => buildService(svc)));

if (watch) {
  console.log(`[services] ready — watching ${services.length} bundles in services/dist`);
  if (typeof process.send === "function") {
    process.send({ type: "services-ready" });
  }

  const closeWatchers = async () => {
    await Promise.all(
      watchers.map((watcher) =>
        typeof watcher.close === "function" ? watcher.close().catch(() => undefined) : undefined,
      ),
    );
    process.exit(0);
  };
  process.once("SIGTERM", () => void closeWatchers());
  process.once("SIGINT", () => void closeWatchers());
} else {
  console.log(`[services] built ${services.length} bundles in services/dist`);
}
